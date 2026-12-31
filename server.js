'use strict';
/*
 * File karaoké équitable — serveur local à lancer sur le PC qui fait tourner KaraFun.
 *
 *   node server.js --code 123456        (KaraFun réel, code de la télécommande)
 *   node server.js --demo               (faux KaraFun intégré, pour essayer)
 *   KARAOKE_MODE=server node server.js  (mode serveur : Linux derrière un relais HTTPS)
 *   KARAOKE_MODE=server node server.js --print-staff-url   (lien du bar, puis sortie)
 *   KARAOKE_MODE=server node server.js --rotate-staff-key  (nouvelle clé, appliquée au redémarrage)
 *
 * Les clients scannent le QR de leur table et voient tout sur leur téléphone.
 * Le programme décide de l'ordre et n'envoie à KaraFun que la chanson suivante.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { createServerUpdate, compareVersions, NOT_OFFERED } = require('./server-update');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');
const QRCode = require('qrcode');

// Version affichée au bar : celle du kit publié (build-info.json écrit par
// PREPARER-KIT-BAR.ps1), sinon ce que git ou package.json disent des sources.
function readBuildInfo() {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8').replace(/^\uFEFF/, ''));
    if (typeof info.version === 'string' && info.version) {
      return { version: info.version.slice(0, 40), commit: String(info.commit || '').slice(0, 7) || null,
        builtAt: Number.isFinite(Date.parse(info.builtAt)) ? info.builtAt : null };
    }
  } catch (_) { /* pas de kit publié : version de développement */ }
  // Sources : dernière version publiée avant ce commit (tags) ; sans tag, package.json.
  let version = null, commit = null;
  try {
    const found = execFileSync('git', ['describe', '--tags', '--long', '--always', '--abbrev=7', '--match', 'v[0-9]*'],
      { cwd: __dirname, timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    [, version = null, commit = null] = /^(?:(v.+)-\d+-g)?([0-9a-f]{7})/.exec(found) || [];
  } catch (_) { /* pas de dépôt git */ }
  if (!version) {
    version = 'version inconnue';
    try { version = `v${JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version}`; }
    catch (_) { /* copie partielle : la version ne doit jamais empêcher le démarrage */ }
  }
  return { version, commit, builtAt: null };
}
const BUILD = readBuildInfo();
const STARTED_AT = Date.now();
// Identifie ce démarrage : une alerte fermée au bar revient après un redémarrage.
const BOOT_ID = crypto.randomBytes(6).toString('hex');
const { Scheduler, DEFER_MAX, SONG_GAP_MIN_SAMPLES, DEFAULTS: SCHED_DEFAULTS } = require('./scheduler');
const { duetLevel, LINE_HEAD_START_MAX, RETIRED_OPTIONS } = require('./lib/scheduler/common');
// Réglages que le bar ne choisit plus ; `gap` et `cap` servent encore à la file, à leur valeur d'origine.
const CLOSED_SETTINGS = Object.freeze([...RETIRED_OPTIONS, 'gap', 'cap']);
const { KaraFunBridge, BATTLE_MOD, isBattleItem, maskCode, nameRefusal, unknownSettingsSupport } = require('./karafun');
const { analyzeState } = require('./karafun-state');
const { TableAccess } = require('./table-access');
const { SoloInvitations } = require('./solo-invitations');
const { PrivateEvent, clientKey } = require('./private-event');
const { Catalog, catalogBases } = require('./catalog');
const { BattleVote, VOTE_DURATION_MS, COOLDOWN_MS, REJECTED_COOLDOWN_MS, MIN_VOTERS } = require('./battle-vote');
const { NightStateStore, snapshotNight, restoreNight, FULL_RESTORE_SINCE, PHONE_LIMIT_MAX } = require('./night-state');
const { DEFAULT_REPEAT_MIN, songNotice, queueRepeats } = require('./song-repeats');
const { Lyrics } = require('./lyrics');
const { SpotifyLink, SpotifyAutomation, OPTION_DEFAULTS: SPOTIFY_DEFAULTS } = require('./spotify');
const { EveningJournal, validEveningId, exportFileName, errorTrace, openingLabel } = require('./evening-journal');
const { eveningOver, eveningEndAction, firstActivityOf, closingMorning, safeTimeZone, lastSignsOf } = require('./evening-bounds');
const { computeStats, insights, exportEvening, citedIds, playedTitles, songTotals } = require('./evening-stats');
const { DEFAULTS: SONG_DEFAULTS, TRACK, rangesFrom, normalizeSettings, validateField, songTracksOf, guideVoicesOf, liveFromStatus,
  settingsFromLive, neutralTarget, catchUpCommands } = require('./song-settings');
const stageProgress = require('./stage-progress');
const { writeSmallFile } = require('./lib/durable-write');
const { createStaticFiles, KARAFUN_READER } = require('./lib/static-files');
const { createBarIdentity } = require('./lib/bar-identity');
const { createHosted } = require('./lib/hosted');
const { createLastingQr } = require('./lib/lasting-qr');
const { createSongAllowance } = require('./lib/song-allowance');
const { createReport } = require('./lib/report');
const { createRemoteWatch, CALM_MS } = require('./lib/remote-watch');
const { fromError, fromPage, fromKaraFun, isInternal, createPageQuota } = require('./lib/bugs');
const { eveningIn, eveningRecord } = require('./evening-record');
const assist = require('./lib/assist');
const { createClientLink } = require('./lib/client-link');
const { createFirstSteps } = require('./lib/first-steps');
const { createStaffPhones } = require('./lib/staff-phones');
const { createRoomScreens, roomView, COOKIE: SCREEN_COOKIE } = require('./lib/room-screen');
const { createNextEvening } = require('./lib/next-evening');
const { createSungSongs } = require('./lib/sung-songs');
const { createPasskeys } = require('./lib/passkeys');
const leftSongs = require('./lib/left-songs');
const onePerson = require('./lib/one-person');
const { createPhoneAlerts, readHeader: alertsHeader, digest: tokenDigest } = require('./lib/phone-alerts');

// ------------------------------------------------------------------ paramètres
const argv = process.argv.slice(2);
const arg = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : def; };
// Options reconnues, avec l'aide de --help. Une faute de frappe (« --dmeo »)
// refuse le démarrage : ignorée, elle lançait la vraie file du bar.
const OPTIONS = {
  code: ['<chiffres>', 'code de la télécommande KaraFun (gardé d’un démarrage à l’autre)'],
  demo: ['', 'faux KaraFun intégré, pour essayer ; rien n’est écrit dans data/'],
  'song-seconds': ['<secondes>', 'durée des chansons de la démo (45)'],
  solver: ['', 'sans effet, accepté pour les anciens lanceurs'],
  port: ['<port>', 'page du bar (3000, ou la variable PORT)'],
  'public-port': ['<port>', 'pages des clients (le port du bar + 1)'],
  'no-open': ['', 'n’ouvre pas la page du bar dans le navigateur'],
  'one-night': ['<dossier>', 'soirée unique : tout est écrit dans ce dossier, rien dans data/ ni journal/ (start-one-night.js)'],
  server: ['', 'mode serveur : Linux derrière un relais HTTPS (ou KARAOKE_MODE=server)'],
  'print-staff-url': ['', 'mode serveur : écrit le lien de la page du bar, puis s’arrête'],
  'rotate-staff-key': ['', 'mode serveur : nouvelle clé du bar, appliquée au redémarrage'],
  help: ['', 'cette aide'],
};
function optionsHelp() {
  const rows = Object.entries(OPTIONS).map(([name, [value, text]]) => [`--${name}${value ? ` ${value}` : ''}`, text]);
  const width = Math.max(...rows.map(([name]) => name.length));
  return `Usage : node server.js [options]\n\n${rows.map(([name, text]) => `  ${name.padEnd(width)}  ${text}`).join('\n')}\n\n` +
    'Les variables KARAOKE_* du mode serveur sont décrites dans DEPLOIEMENT-SERVEUR.md.\n';
}
// Message de refus de la première option inconnue, ou null. La plus proche est
// proposée : mêmes lettres dans un autre ordre, ou début commun d'au moins trois lettres.
function unknownOption(args) {
  const wrong = args.find(text => text.startsWith('--') && !Object.hasOwn(OPTIONS, text.slice(2)));
  if (!wrong) return null;
  const typed = wrong.slice(2).toLowerCase(), letters = text => [...text].sort().join('');
  const near = Object.keys(OPTIONS).find(name => letters(name) === letters(typed)) ||
    Object.keys(OPTIONS).find(name => typed.length >= 3 && name.startsWith(typed.slice(0, 3)));
  return `Option inconnue : ${wrong.slice(0, 80)}.${near ? ` Voulais-tu dire --${near} ?` : ''} Toutes les options : node server.js --help\n`;
}
const PORT = parseInt(arg('port', process.env.PORT || 3000), 10);
// Le tunnel ou le relais HTTPS des clients pointe ici, jamais vers le port du
// bar ; en mode serveur, seul le relais de KARAOKE_STAFF_URL vise PORT.
const PUBLIC_PORT = parseInt(arg('public-port', process.env.PUBLIC_PORT || PORT + 1), 10);
const DEMO = !!arg('demo', false);
const NO_OPEN = !!arg('no-open', false);
// Soirée unique : start-one-night.js donne un dossier temporaire, qu'il efface à
// la sortie. data/ et journal/ y sont créés ; ceux du programme ne servent pas.
const ONE_NIGHT = arg('one-night', null);
const STORE = typeof ONE_NIGHT === 'string' ? path.resolve(ONE_NIGHT) : path.join(__dirname);

// ------------------------------------------------------------------ mode serveur
// Serveur Linux derrière un relais HTTPS (--server ou KARAOKE_MODE=server) :
// configuration et clé du bar vérifiées avant tout effet de bord (journal/,
// data/), adresses HTTPS des QR fixées par l'environnement, aucun droit pour
// la boucle locale (le relais y arrive aussi). Sans lui : mode PC inchangé, mais
// une variable du mode serveur fixée sans lui refuse le démarrage (pcSetup).
const SERVER_MODE = !!arg('server', false) || String(process.env.KARAOKE_MODE || '').trim() === 'server';
const DEFAULT_TRUSTED_PROXIES = '127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7';
const STAFF_KEY_FORMAT = /^[A-Za-z0-9_-]{22,}$/;

// Configuration du mode serveur lue dans `env`, sans lecture de fichier.
// Une variable vide ou faite d'espaces est absente. Lève la raison du premier
// contrôle en échec, dans l'ordre des contrôles.
function readServerConfig(env) {
  const value = name => String(env[name] ?? '').trim() || null;
  const quoted = text => text.slice(0, 80);
  const mode = value('KARAOKE_MODE');
  if (mode !== null && mode !== 'server') {
    throw new Error(`KARAOKE_MODE vaut « ${quoted(mode)} » : seule la valeur server est reconnue (retire la variable pour le mode PC).`);
  }
  const origin = (name, purpose, example) => {
    const text = value(name);
    if (text === null) throw new Error(`${name} manque : indique l’adresse HTTPS ${purpose}, par exemple ${example}.`);
    let url;
    try { url = normalizeBaseUrl(text); } catch (error) { throw new Error(`${name} invalide : ${error.message}`); }
    if (!url.startsWith('https://')) throw new Error(`${name} doit commencer par https://.`);
    return url;
  };
  const publicUrl = origin('KARAOKE_PUBLIC_URL', 'des QR clients', 'https://chant.exemple.fr');
  const staffUrl = origin('KARAOKE_STAFF_URL', 'de la page du bar', 'https://bar.exemple.fr');
  if (publicUrl === staffUrl) {
    throw new Error('KARAOKE_STAFF_URL doit différer de KARAOKE_PUBLIC_URL : la page du bar n’est jamais servie par l’adresse des clients.');
  }
  const address = name => {
    const text = value(name);
    if (text === null) return '127.0.0.1';
    if (!net.isIP(text)) throw new Error(`${name} invalide (« ${quoted(text)} ») : indique une adresse IP, par exemple 127.0.0.1 ou 0.0.0.0.`);
    return text;
  };
  const bind = address('KARAOKE_BIND');
  const publicBind = address('KARAOKE_PUBLIC_BIND');
  const header = value('KARAOKE_CLIENT_IP_HEADER');
  if (header !== null && !/^[A-Za-z0-9-]{1,64}$/.test(header)) {
    throw new Error(`KARAOKE_CLIENT_IP_HEADER invalide (« ${quoted(header)} ») : indique un nom d’en-tête HTTP, par exemple x-real-ip.`);
  }
  const proxies = value('KARAOKE_TRUSTED_PROXIES') || DEFAULT_TRUSTED_PROXIES;
  const proxiesError = text => new Error(`KARAOKE_TRUSTED_PROXIES invalide (« ${quoted(text)} ») : indique des blocs CIDR séparés par des virgules, par exemple 172.16.0.0/12.`);
  const trustedProxies = new net.BlockList();
  const kept = proxies.split(',').map(entry => entry.trim()).filter(Boolean);
  if (!kept.length) throw proxiesError(proxies);
  for (const entry of kept) {
    const slash = entry.lastIndexOf('/');
    const ip = slash > 0 ? entry.slice(0, slash) : '';
    const prefix = entry.slice(slash + 1);
    const family = net.isIP(ip);
    if (!family || !/^\d{1,3}$/.test(prefix) || Number(prefix) > (family === 4 ? 32 : 128)) throw proxiesError(entry);
    trustedProxies.addSubnet(ip, Number(prefix), family === 4 ? 'ipv4' : 'ipv6');
  }
  const keyFile = value('KARAOKE_STAFF_KEY_FILE');
  return { bind, publicBind, publicUrl, staffUrl, staffKeyFile: keyFile === null ? null : path.resolve(keyFile),
    clientIpHeader: header === null ? null : header.toLowerCase(), trustedProxies, trustedProxiesText: kept.join(',') };
}

// Clé du bar du mode serveur : celle de KARAOKE_STAFF_KEY_FILE, sinon
// <dataDir>/staff-key, créée une seule fois (0600) puis réutilisée. Le
// contenu d'un fichier de clé n'est jamais cité dans une raison de refus.
function loadStaffKey(config, dataDir) {
  const reason = error => error.code || error.message;
  const keyOf = text => String(text).replace(/^\uFEFF/, '').trim();
  if (config.staffKeyFile) {
    let text;
    try { text = fs.readFileSync(config.staffKeyFile, 'utf8'); }
    catch (error) { throw new Error(`KARAOKE_STAFF_KEY_FILE illisible (${config.staffKeyFile} : ${reason(error)}).`); }
    const key = keyOf(text);
    if (!STAFF_KEY_FORMAT.test(key)) {
      throw new Error('La clé de KARAOKE_STAFF_KEY_FILE doit compter au moins 22 caractères parmi A-Z, a-z, 0-9, - et _.');
    }
    return { key, source: 'KARAOKE_STAFF_KEY_FILE' };
  }
  const file = path.join(dataDir, 'staff-key');
  const read = missingAllowed => {
    try { return fs.readFileSync(file, 'utf8'); } catch (error) {
      if (missingAllowed && error.code === 'ENOENT') return null;
      throw new Error(`data/staff-key illisible (${reason(error)}).`);
    }
  };
  let text = read(true);
  if (text === null) {
    const key = crypto.randomBytes(16).toString('base64url');
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, key + '\n', { mode: 0o600, flag: 'wx' });
      return { key, source: 'data/staff-key, créée à ce démarrage' };
    } catch (error) {
      if (error.code !== 'EEXIST') throw new Error(`data/staff-key impossible à créer (${reason(error)}).`);
    }
    // Deux démarrages simultanés : la clé écrite par l'autre est gardée.
    text = read(false);
  }
  const key = keyOf(text);
  if (!STAFF_KEY_FORMAT.test(key)) {
    throw new Error('data/staff-key ne contient pas une clé valable (au moins 22 caractères parmi A-Z, a-z, 0-9, - et _) : remplace-la avec node server.js --rotate-staff-key.');
  }
  return { key, source: 'data/staff-key' };
}

// Seule l'empreinte de la clé du bar est écrite au journal.
function staffKeyFingerprint(key) {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
}

// Nouvelle clé du bar dans <dataDir>/staff-key (0600), écrite à côté puis
// renommée : un lecteur voit l'ancienne clé ou la nouvelle, jamais un morceau.
// L'ancienne clé n'est pas lue (elle peut être abîmée). Lève la raison.
function rotateStaffKey(dataDir) {
  const key = crypto.randomBytes(16).toString('base64url');
  // Dans un conteneur, le numéro de processus se répète d'un lancement à l'autre.
  const temporary = path.join(dataDir, `staff-key.${process.pid}.tmp`);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    fs.writeFileSync(temporary, key + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, path.join(dataDir, 'staff-key'));
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch (_) { /* rien à retirer */ }
    throw new Error(`data/staff-key impossible à écrire (${error.code || error.message}).`);
  }
  return key;
}

// Commandes ponctuelles du mode serveur : null sans --print-staff-url ni
// --rotate-staff-key, sinon { code, stdout, stderr } à écrire avant de sortir.
// Ne sort jamais du processus et n'écrit rien au journal.
function staffKeyCommand(argv, env, dataDir) {
  const print = argv.includes('--print-staff-url');
  const rotate = argv.includes('--rotate-staff-key');
  if (!print && !rotate) return null;
  const refuse = reason => ({ code: 1, stdout: '', stderr: `Commande impossible : ${reason}\n` });
  const done = text => ({ code: 0, stdout: `${text}\n`, stderr: '' });
  if (print && rotate) return refuse('choisis --print-staff-url ou --rotate-staff-key, pas les deux.');
  const mode = String(env.KARAOKE_MODE ?? '').trim();
  let config;
  try {
    // Valeur inconnue, même avec --server : refusée d'abord par readServerConfig (son premier contrôle).
    if (mode && mode !== 'server') readServerConfig(env);
    if (!argv.includes('--server') && mode !== 'server') {
      return refuse('--print-staff-url et --rotate-staff-key ne servent qu’en mode serveur (--server ou KARAOKE_MODE=server).');
    }
    config = readServerConfig(env);
  } catch (error) { return refuse(error.message); }
  if (print) {
    let keyInfo;
    try { keyInfo = loadStaffKey(config, dataDir); } catch (error) { return refuse(error.message); }
    return done(`${config.staffUrl}/staff?key=${keyInfo.key}`);
  }
  if (config.staffKeyFile) {
    return refuse('la clé du bar vient de KARAOKE_STAFF_KEY_FILE ; change ce fichier, puis redémarre la file.');
  }
  let key;
  try { key = rotateStaffKey(dataDir); } catch (error) { return refuse(error.message); }
  return done(`Nouvelle clé du bar écrite dans data/staff-key (empreinte ${staffKeyFingerprint(key)}). ` +
    'Redémarre la file pour l’appliquer, puis donne aux gérants le lien de --print-staff-url : l’ancien lien ne marche plus.');
}

function serverSetup(env, dataDir) {
  try {
    const config = readServerConfig(env);
    return { config, keyInfo: loadStaffKey(config, dataDir) };
  } catch (error) { return { error }; }
}
// Variables propres au mode serveur, dans l'ordre des contrôles de readServerConfig.
const SERVER_VARIABLES = ['KARAOKE_PUBLIC_URL', 'KARAOKE_STAFF_URL', 'KARAOKE_BIND', 'KARAOKE_PUBLIC_BIND',
  'KARAOKE_CLIENT_IP_HEADER', 'KARAOKE_TRUSTED_PROXIES', 'KARAOKE_STAFF_KEY_FILE', 'KARAOKE_UPDATE_DIR', 'KARAOKE_HOST_DIR'];
// Mode PC : une variable du mode serveur fixée sans lui (KARAOKE_MODE oubliée
// ou mal écrite, --server=1) refuse le démarrage. Sinon le serveur partirait
// en silence en mode PC : clé du bar à l'écran, droits de la boucle locale.
function pcSetup(env) {
  const stray = SERVER_VARIABLES.find(name => String(env[name] ?? '').trim());
  if (!stray) return { config: null, keyInfo: null };
  return { error: new Error(`${stray} est fixée sans le mode serveur : ajoute KARAOKE_MODE=server (ou --server), ou retire les variables KARAOKE_* pour le mode PC.`) };
}
if (argv.includes('--help') || argv.includes('-h')) {
  fs.writeSync(1, optionsHelp());
  process.exit(0);
}
// Commande ponctuelle : réponse puis sortie, avant journal/ et sans port ouvert
// (écritures synchrones, aussi vers un tube sous Windows).
const command = staffKeyCommand(argv, process.env, path.join(__dirname, 'data'));
if (command) {
  if (command.stdout) fs.writeSync(1, command.stdout);
  if (command.stderr) fs.writeSync(2, command.stderr);
  process.exit(command.code);
}
// Une valeur inconnue de KARAOKE_MODE refuse le démarrage dans les deux modes.
const SETUP = (String(process.env.KARAOKE_MODE || '').trim() || SERVER_MODE) ?
  serverSetup(process.env, path.join(__dirname, 'data')) : pcSetup(process.env);
if (SETUP.error) {
  fs.writeSync(2, `Impossible de démarrer : ${SETUP.error.message}\n`);
  process.exit(1);
}
const UNKNOWN_OPTION = unknownOption(argv);
if (UNKNOWN_OPTION) {
  fs.writeSync(2, UNKNOWN_OPTION);
  process.exit(2);
}
if (ONE_NIGHT && (ONE_NIGHT === true || SETUP.config)) {
  fs.writeSync(2, 'Impossible de démarrer : --one-night attend un dossier, et ne va pas avec le mode serveur.\n');
  process.exit(1);
}
const SERVER = SETUP.config;
// Mode hébergé (KARAOKE_HOST_DIR) : réglages déposés par l'hébergeur, qui met
// aussi l'application à jour : le bar ne le fait plus lui-même.
const hosted = createHosted({ directory: SERVER ? process.env.KARAOKE_HOST_DIR : null, disk: fs, log: line => appLog(line) });
const serverUpdate = createServerUpdate({ directory: SERVER && !hosted.enabled ? process.env.KARAOKE_UPDATE_DIR : null, version: BUILD.version });
const STAFF_KEY_INFO = SETUP.keyInfo;
// En-têtes de sécurité de toutes les réponses (send), dans les deux modes,
// jamais écrasés par un appel. Aucune page n'en encadre une autre, sauf le cadre
// de lecture de KaraFun (KARAFUN_READER, sendFile), ni n'a de
// <base> ou d'objet. Le mode PC parle HTTP : pas de Strict-Transport-Security.
// Une page porte en plus sa politique complète (pagePolicy, sendFile).
const SECURITY_HEADERS = Object.freeze({ ...(SERVER ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': 'frame-ancestors \'none\'; base-uri \'none\'; object-src \'none\'' });

const CODE_FILE = path.join(STORE, 'data', 'last-karafun-code.json');
function rememberedCode() {
  try {
    const saved = JSON.parse(fs.readFileSync(CODE_FILE, 'utf8'));
    return { code: String(saved.code || '').replace(/\D/g, ''), answered: saved.answered !== false, ever: saved.ever !== false,
      released: ['bar', 'host'].includes(saved.released) ? saved.released : null, hostEvening: saved.hostEvening === true,
      hostClosedAt: Number.isFinite(saved.hostClosedAt) ? saved.hostClosedAt : null };
  } catch (error) { return { code: '', answered: false, ever: error.code !== 'ENOENT' }; } // abîmé : un code avait été saisi
}
const REMEMBERED = rememberedCode();
let CODE = String(arg('code', '') || REMEMBERED.code).replace(/\D/g, '');
// Ce code a-t-il déjà relié KaraFun, et un code l'a-t-il déjà fait ? Un code
// jamais vu qui ne répond pas est sans doute faux ; sinon KaraFun est fermé.
// Fichier d'une version d'avant, sans ces champs : oui, donc rien ne change.
let codeAnswered = !!CODE && CODE === REMEMBERED.code && REMEMBERED.answered;
let anyCodeAnswered = REMEMBERED.ever;
// KaraFun lâché : 'bar' (« Déconnecter KaraFun », respecté jusqu'à
// « Reconnecter » ou « Connecter ») ou 'host' (soirée fermée chez l'hébergeur,
// repris quand elle rouvre) ; null sinon. Gardé avec le code : un redémarrage ne
// reconnecte pas. Un autre code donné au lancement est un nouveau choix.
let karafunReleased = CODE === REMEMBERED.code && (REMEMBERED.released !== 'host' || hosted.enabled) ? REMEMBERED.released || null : null;
// Une soirée est ouverte chez l'hébergeur ; gardé aussi, pour voir au démarrage
// une fermeture faite pendant que l'application était arrêtée.
let hostEvening = REMEMBERED.hostEvening === true;
// Fin de la dernière soirée de l'hébergeur, pour dire « finie » plutôt que « pas
// encore ouverte » pendant EVENING_JUST_ENDED_MS (eveningJustEnded).
let hostClosedAt = REMEMBERED.hostClosedAt ?? null, hostFollowed = false;
const LOG_DIR = path.join(STORE, 'journal');
fs.mkdirSync(LOG_DIR, { recursive: true });
// Mode serveur : clé persistante (lien du bar stable). Mode PC : tirée à chaque démarrage.
const STAFF_KEY = SERVER ? STAFF_KEY_INFO.key : crypto.randomBytes(16).toString('base64url');
const TABLE_FILE = path.join(STORE, 'data', 'tables.json');
const BATTLE_FILE = path.join(STORE, 'data', 'battle-vote.json');
// Options par défaut du bar (barDefaults) ; jamais lu ni écrit en démo.
const DEFAULT_OPTIONS_FILE = path.join(STORE, 'data', 'default-options.json');
const PHOTO_DIR = path.join(STORE, 'data', 'photos');
const nightStore = DEMO ? null : new NightStateStore(path.join(STORE, 'data', 'soiree'));
const RUNTIME_FILE = path.join(STORE, 'data', `runtime-${PORT}.json`);
const STOP_KEY = crypto.randomBytes(24).toString('base64url');
let shuttingDown = false;
let activeMutations = 0; // requêtes déjà commencées, y compris leurs attentes réseau
const personShareCodes = new Map();
const SOLO_COOKIE = 'karaoke_solo_device';
// Un prénom par téléphone aux tables ordinaires (demande du gérant du
// 18 décembre 2026 : à une table, ceux qui restaient se servaient des places
// des partis). Le navigateur se reconnaît à son cookie, posé à sa première
// inscription ou reprise ; chaque personne garde l'empreinte du téléphone qui
// la gère (`deviceHash`). Un téléphone gère une personne, sauf accord du bar,
// qui choisit combien au plus (phoneLimits) en répondant à la demande du
// téléphone (phoneRequests, une par téléphone).
const DEVICE_COOKIE = 'karaoke_device';
const phoneLimits = new Map();   // empreinte du téléphone → personnes permises (2 et plus)
const phoneRequests = new Map(); // empreinte du téléphone → sa demande au bar
// Les titres annoncés à toute la salle (Battle, duo ouvert) doivent avoir été
// reçus du catalogue KaraFun par ce serveur, et non inventés dans une requête
// cliente : leur texte est celui du catalogue (catalogSong, catalogChoice). Il en va
// de même des vignettes : seule une image https reçue du catalogue est
// montrée aux téléphones, jamais une adresse envoyée par l'un d'eux.
const battleCatalogSongs = new Map();
const catalogCovers = new Map(); // songId → adresse https de la vignette
// Durées données par le catalogue ou la recherche de KaraFun (barre de lecture).
const catalogDurations = new Map(); // songId → secondes
// Mode Battle de chaque titre (catalogBattleMod, catalog.js), pour syncBattle.
const catalogBattleMods = new Map(); // songId → mode
function coverUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 500) return null;
  let url;
  try { url = new URL(value.startsWith('//') ? `https:${value}` : value); } catch (_) { return null; }
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
}
function rememberBattleSongs(songs) {
  for (const song of songs || []) {
    const songId = Number(song?.songId);
    const title = String(song?.title || '').trim();
    const artist = String(song?.artist || '').trim();
    if (song && typeof song === 'object') song.img = coverUrl(song.img);
    const battleMod = song?.battleMod;
    if (battleMod) delete song.battleMod; // rien de plus pour les téléphones
    if (!Number.isSafeInteger(songId) || songId <= 0 || !title || title.length > 100 || artist.length > 80) continue;
    battleCatalogSongs.delete(songId);
    battleCatalogSongs.set(songId, { songId, title, artist });
    if (battleCatalogSongs.size > 10000) battleCatalogSongs.delete(battleCatalogSongs.keys().next().value);
    // Une liste sans image ou sans durée (catalog.js rend null) garde celle
    // déjà connue ; une nouvelle valeur fiable la remplace.
    if (song.img) { catalogCovers.delete(songId); catalogCovers.set(songId, song.img); }
    if (catalogCovers.size > 10000) catalogCovers.delete(catalogCovers.keys().next().value);
    const duration = stageProgress.trustedDuration(song.duration);
    if (duration) { catalogDurations.delete(songId); catalogDurations.set(songId, duration); }
    if (catalogDurations.size > 10000) catalogDurations.delete(catalogDurations.keys().next().value);
    if (battleMod) { catalogBattleMods.delete(songId); catalogBattleMods.set(songId, battleMod); }
    if (catalogBattleMods.size > 10000) catalogBattleMods.delete(catalogBattleMods.keys().next().value);
  }
  return songs;
}
// Titre choisi par un téléphone : sa vignette vient du catalogue ; sa durée,
// non vérifiée, n'est gardée que bornée comme pour la barre de lecture.
const withCover = song => song && typeof song === 'object' ?
  { ...song, img: catalogCovers.get(Number(song.songId)) || null, duration: stageProgress.clientDuration(Number(song.duration)) } : song;
// Titre `song` tel que le catalogue l'a donné à ce serveur (numéro, titre,
// artiste), quel que soit le texte de la requête ; inconnu : erreur `message`.
function catalogSong(song, message) {
  const seen = battleCatalogSongs.get(Number(song?.songId));
  if (!seen) throw new Error(message);
  return { ...seen };
}
// Titre choisi par un téléphone (sa liste, une invitation, un duo ouvert) :
// un numéro que ce serveur a reçu du catalogue prend le texte du catalogue,
// borné ensuite par Scheduler#chooseSong comme tout titre ; inconnu, il garde
// celui de la requête, ou il est refusé avec `refusal`. `certify` marque le
// titre rangé par l'ordonnanceur (`catalogText`) : gardée avec la soirée
// (snapshotNight copie les titres tels quels), la marque laisse annoncer ce
// titre à toute la salle après un redémarrage, catalogue en mémoire vide.
function catalogChoice(song, refusal = null) {
  const seen = battleCatalogSongs.get(Number(song?.songId));
  if (!seen && refusal) throw new Error(refusal);
  return { song: withCover(seen ? { ...song, ...seen } : song),
    certify: stored => { if (seen && stored) stored.catalogText = true; return stored; } };
}
// Titre de la liste au texte du catalogue : marqué à l'ajout (catalogChoice),
// ou identique à celui que le catalogue a donné à ce serveur (ajouté avant
// que ce serveur ne le reçoive, ou par une version d'avant la marque) une
// fois rangé dans une liste : rememberBattleSongs garde des titres et des
// artistes plus longs que Scheduler#chooseSong. Pour les mêmes bornes, un
// ordonnanceur à part, vide, range le texte du catalogue comme tout titre.
function catalogText(song) {
  if (song?.catalogText === true) return true;
  const seen = battleCatalogSongs.get(Number(song?.songId));
  if (!seen) return false;
  const probe = new Scheduler();
  const listed = probe.join({ tableId: 'Comptoir', name: 'Catalogue' });
  probe.chooseSong(listed, seen);
  return listed.song.title === song.title && listed.song.artist === song.artist;
}
function certifiedBattleSongs(songs) {
  if (!Array.isArray(songs) || songs.length < 1 || songs.length > 3) {
    throw new Error('Propose entre un et trois titres du catalogue pour la Battle.');
  }
  return songs.map(song => catalogSong(song, 'Retrouve ce titre dans le catalogue avant de proposer la Battle.'));
}

const sched = new Scheduler();
// Journal de soirée (data/soirees/<id>/), en mémoire en démo. Écriture au
// mieux : un disque plein est signalé mais n'arrête jamais la file.
// `citedIds` (evening-stats.js) : les personnes qu'une ligne cite, pour la
// réparation et le découpage des soirées fusionnées (A4).
const journal = new EveningJournal({ dir: DEMO ? null : path.join(STORE, 'data', 'soirees'), fs, app: BUILD, boot: BOOT_ID,
  citedIds, onError: error => appLog(`Journal de soirée indisponible : ${error.message}. La file continue.`) });
// Résumé d'une soirée close ou d'un morceau découpé (summary.json), le même
// pour « Supprimer toutes les tables », la réparation et le découpage.
const summarizeEvening = ({ meta, events }) => computeStats({ meta, events, now: Date.now() });
// Morceau d'une soirée découpée (meta.split, A4, « Fin des morceaux ») : une
// personne absente de son meta.roster n'y entre que si une ligne du morceau
// l'inscrit (person.joined, reportée ou non) ou la cite. Sinon les personnes
// de la veille restées en mémoire y reviendraient (« N inscrits »). Une
// soirée jamais découpée garde la règle d'avant : toute personne nommée en
// mémoire y entre, même si sa ligne person.joined manque au journal.
const pieceMeta = () => {
  const meta = journal.current?.meta;
  return meta && meta.split !== null && typeof meta.split === 'object' && !Array.isArray(meta.split) ? meta : null;
};
const inRoster = (meta, personId) => Object.hasOwn(meta.roster || {}, personId);
const inscribes = (event, personId) => event.ev === 'person.joined' && event.personId === personId;
// Prénoms et noms de tables : seulement dans meta.json, jamais dans les lignes.
// `type` : la ligne écrite avec ces champs (règle des morceaux découpés).
function journalNames(fields = {}, type = null) {
  const ids = [fields.personId, ...(Array.isArray(fields.ids) ? fields.ids : []), ...(Array.isArray(fields.personIds) ? fields.personIds : [])];
  const piece = pieceMeta();
  const line = piece && typeof type === 'string' ? { ...fields, ev: type } : null;
  const cited = line ? citedIds(line) : [];
  for (const pid of ids) {
    const person = typeof pid === 'string' && sched.people.get(pid);
    if (!person) continue;
    if (piece && !inRoster(piece, person.id) && !(line && (inscribes(line, person.id) || cited.includes(person.id)))) continue;
    journal.person(person.id, { name: person.name, tableId: person.tableId });
  }
  const table = fields.tableId != null && sched.table(fields.tableId, false);
  if (table) journal.table(table.id, { name: table.name, individual: table.individual });
}
// Prénom provisoire (QR ouvert sans prénom) : pas au journal ; le premier vrai
// prénom l'y inscrit (person.joined), même après un redémarrage. Dans un
// morceau découpé, seulement les personnes déjà dans son meta.roster, ou
// qu'une de ses lignes inscrit ou cite (journalNames).
function journalRoster() {
  for (const t of sched.tables.values()) if (t.id !== trialTableId()) journal.table(t.id, { name: t.name, individual: t.individual });
  const piece = pieceMeta();
  let known = null;
  if (piece) {
    known = new Set();
    for (const event of journal.current.events) {
      if (event?.ev === 'person.joined' && typeof event.personId === 'string') known.add(event.personId);
      for (const pid of citedIds(event)) known.add(pid);
    }
  }
  for (const person of sched.people.values()) {
    if (person.nameRequired || inTrial(person.id)) continue;
    if (piece && !inRoster(piece, person.id) && !known.has(person.id)) continue;
    journal.person(person.id, { name: person.name, tableId: person.tableId });
  }
}
// Essai du guide « Premiers pas » : sa table, ses personnes (sa chanson peut finir
// après leur départ) et la scène qu'elles occupent. `trialTableId` attend le guide.
let trialTableId = () => null;
let trialOnStage = false;
const trialPeople = new Set();
const isTrialTable = id => id != null && id === trialTableId();
function inTrial(pid) {
  const person = sched.people.get(pid);
  return person && !person.withdrawnAt ? isTrialTable(person.tableId) : trialPeople.has(pid);
}
const onlyTrial = ids => ids.length > 0 && ids.every(inTrial);
function trialEvent(type, fields) {
  if (type.startsWith('stage.')) return trialOnStage;
  const ids = [fields?.personId, fields?.ownerId, ...(Array.isArray(fields?.ids) ? fields.ids : [])].filter(id => typeof id === 'string');
  return ids.length ? onlyTrial(ids) : isTrialTable(fields?.tableId);
}
// Passage noté sur scène ; celui de l'essai ne reste pas dans « Derniers passages ».
function recordStage(sel, at) {
  const entry = sched.recordStage(sel, at);
  if (entry && onlyTrial(sel.ids)) sched.stageHistory = sched.stageHistory.filter(item => item !== entry);
}

// ------------------------------------------------------------------ « Déjà chantées »
// Une chanson compte après 30 secondes sur scène (décision du propriétaire du
// 28 décembre 2026) : passée tout de suite, elle n'a pas été chantée.
const SUNG_MIN_MS = 30 * 1000;
// Listes d'un passage : { personne: empreinte de son téléphone à elle }, celui de
// son inscription (`homePhone`), quel que soit celui qui la gère ce soir. Une
// seule personne par téléphone : la première inscrite encore là ; une place sans
// prénom, ouverte puis laissée, ne compte pas.
function sungPhones(ids) {
  const phones = {};
  for (const pid of ids) {
    const p = sched.people.get(pid);
    if (!p?.homePhone || inTrial(pid)) continue;
    if (fillsList(p)) phones[pid] = p.homePhone;
  }
  return phones;
}
const fillsList = p => !!p.homePhone && [...sched.people.values()].find(o => o === p || (o.homePhone === p.homePhone && !o.withdrawnAt && !o.nameRequired)) === p;
// Le prénom que garde sa liste, pour « Habitués » ; vide tant qu'elle n'en a pas donné.
const sungName = p => p && !p.nameRequired ? p.name : '';
// Sa n-ième soirée ici, celle-ci comprise ; null : rien n'est gardé d'elle.
const eveningsOf = p => p.nameRequired || inTrial(p.id) || !fillsList(p) ? null : sungSongs.evenings(p.homePhone);
// Listes d'un titre sur scène, relevées tant que ses chanteurs sont là : une table
// partie ou la fin de soirée les efface avant la fin de leur chanson.
function keepSungPhones(tr) {
  const kept = Object.entries(tr.sungPhones || {}).filter(([pid]) => tr.sel.ids.includes(pid));
  const here = sungPhones(tr.sel.ids);
  tr.sungPhones = { ...Object.fromEntries(kept), ...here };
  tr.sungNames = { ...tr.sungNames, ...Object.fromEntries(Object.keys(here).map(pid => [pid, sungName(sched.people.get(pid))])) };
}
// Accorde les listes avec qui a chanté ce passage (`ids`) : `sung.done` garde, par
// personne, sa liste et la ligne que la chanson y a remplacée. Le bar corrige un duo
// après la chanson : les listes suivent ; qui a chanté puis est parti garde la
// sienne. Une panne du disque ne va pas plus loin.
function settleSung(sung, ids, phones = sungPhones(ids), names = {}) {
  try {
    const singers = Object.keys(sung.done).filter(pid => ids.includes(pid)).map(pid => sung.done[pid].phone);
    for (const [pid, { phone, before }] of Object.entries(sung.done)) {
      if (ids.includes(pid)) continue;
      sungSongs.undo(phone, sung.song.songId, sung.song.at, before, singers);
      delete sung.done[pid];
    }
    for (const [pid, phone] of Object.entries(phones)) {
      if (!sung.done[pid]) sung.done[pid] = { phone, before: sungSongs.add(phone, sung.song, sungName(sched.people.get(pid)) || names[pid]) };
    }
  } catch (error) { sungSongs.report('écriture impossible', error); }
}
// Titre fini, ou soirée qui se ferme pendant lui. Le texte est celui de KaraFun, lu
// sur scène (`tr.stageSong`), jamais celui qu'un téléphone a envoyé.
function noteSung(tr, entry = null) {
  if (!sungSongs.enabled() || !tr.stageSong || tr.cancelled || restartCopyPending(tr) || Date.now() - tr.startedAt < SUNG_MIN_MS) return;
  const sung = { song: { ...tr.stageSong, at: tr.startedAt }, done: {} };
  keepSungPhones(tr);
  settleSung(sung, tr.sel.ids, tr.sungPhones, tr.sungNames);
  for (const id of tr.sel.ids) { const p = sched.people.get(id); if (p?.alsoPhone) linkAlso(p); }
  if (entry) entry.sung = sung;
}
// Le téléphone d'où cette personne s'inscrit : sa liste, pour toute la soirée.
function setHomePhone(req, res, person) {
  if (!sungSongs.enabled()) return;
  const hash = ensureDeviceCookie(req, res);
  if (lentPhones.has(hash)) {
    // « Ce n'est pas toi ? » : ni sa liste ni son prénom habituel. Le sien, donné ensuite : c'était lui.
    if (person.nameRequired || !sameName(person, { name: sungSongs.ownName(hash) })) { borrowers.add(person.id); return; }
    lentPhones.delete(hash);
    borrowers.delete(person.id);
  }
  person.homePhone = hash;
  noteHome(person, true);
}
// `joined` : elle vient de s'inscrire ; sa liste commence là, même si elle ne chante pas.
function noteHome(person, joined = false) {
  if (!person.homePhone || inTrial(person.id) || !fillsList(person)) return;
  demoRegulars?.claim(sungName(person), person.homePhone);
  sungSongs.visit(person.homePhone, sungName(person), joined);
}
// L'icône de l'écran d'accueil d'un iPhone a ses propres témoins, et un QR personnel peut
// se rouvrir dans un autre navigateur : la même personne, donc la même liste. Sans liste
// encore, sa première chanson la créera (noteSung). Rien si ce navigateur a déjà une
// liste, ou si l'un des deux ne garde rien.
function followHome(req, res, p) {
  if (!sungSongs.enabled() || !p.homePhone || p.nameRequired || p.handed || inTrial(p.id)) return;
  const hash = ensureDeviceCookie(req, res);
  if (hash !== p.homePhone) { p.alsoPhone = hash; linkAlso(p); }
}
function linkAlso(p) {
  const { alsoPhone: hash, homePhone } = p;
  if (!hash || !homePhone) return;
  try {
    if (!sungSongs.keeps(hash) || !sungSongs.keeps(homePhone) || sungSongs.listsOf(hash).length) { delete p.alsoPhone; return; }
    const secret = sungSongs.secretOf(homePhone);
    if (secret) { sungSongs.link(secret, hash); delete p.alsoPhone; }
  } catch (error) { sungSongs.report('écriture impossible', error); }
}

const sungLinkError = () => new Error('Ce lien ne mène à aucune liste. Refais-le depuis ton ancien téléphone.');
// Liste et lien personnels : le témoin du téléphone suffit, rien de la soirée ne change.
const sungRoute = act => async (req, res, body) => {
  res.nightAlreadySaved = true;
  try { return await act(req, res, body); } catch (error) { throw sungError(error); }
};
const sungAct = act => { try { return act(); } catch (error) { throw sungError(error); } };
function sungError(error) {
  if (!/^(E[A-Z0-9]+|UNKNOWN)$/.test(error?.code)) return error; // refus ; le disque dit EACCES, ENOSPC…
  sungSongs.report('lecture ou écriture impossible', error);
  return Object.assign(new Error('Ta liste ne répond pas pour le moment. Réessaie dans un instant.'), { status: 503 });
}
// « Habitués » : les fiches que la page du bar lit et réunit. Une fiche se désigne par
// son `id`, ou une personne de ce soir par le sien (`person`). Le journal dit le geste,
// jamais de qui.
function regularRef({ id, person } = {}) {
  if (person === undefined || person === null || person === '') return { id: String(id || '') };
  const p = sched.people.get(String(person));
  if (!p || eveningsOf(p) === null) throw Object.assign(new Error('Rien n’est gardé pour cette personne.'), { status: 409 });
  return { hash: p.homePhone, name: p.name };
}
function regularName(value) {
  const name = String(value || '').replace(/\s+/g, ' ').trim();
  if (!name) throw new Error('Indique un prénom.');
  if (name.length > Scheduler.NAME_MAX) throw new Error(`Prénom limité à ${Scheduler.NAME_MAX} caractères.`);
  return name;
}
async function regularAct(res, act, done = '') {
  res.nightAlreadySaved = true; // rien de la soirée n'a changé
  if (!sungSongs.enabled()) throw new Error('Cette soirée ne garde pas les habitués.');
  try {
    const out = await act();
    if (done) appLog(`Habitués : ${done}.`);
    return out || { ok: true };
  } catch (error) {
    if (error.regular || !error.code) throw error;
    sungSongs.report('lecture ou écriture impossible', error);
    throw Object.assign(new Error('Les fiches des habitués ne répondent pas pour le moment. Réessaie dans un instant.'), { status: 503 });
  }
}
// La liste, et les personnes de ce soir qui n'y sont pas encore : on peut les réunir à une fiche.
async function regularsView() {
  const { people, damaged } = await sungSongs.everyone();
  const known = new Map(people.map(row => [row.id, row]));
  // Inscrit ce soir, même déjà parti : revenu dès que sa ligne dit « 2e soirée ».
  for (const p of sched.people.values()) {
    if (!(eveningsOf(p) > 1)) continue;
    for (const id of sungSongs.listsOf(p.homePhone)) if (known.has(id)) known.get(id).back = true;
  }
  const tonight = [...sched.people.values()].filter(p => !p.withdrawnAt && eveningsOf(p) !== null &&
    !sungSongs.listsOf(p.homePhone).some(id => known.has(id))).map(p => ({ person: p.id, name: p.name }));
  return { people, tonight, damaged };
}

function journalEvent(type, fields = {}) {
  // QR ouvert sans prénom (peut-être abandonné) : rien au journal tant que la
  // personne ne s'est pas vraiment inscrite. Les statistiques l'ignorent.
  if (typeof fields?.personId === 'string' && sched.people.get(fields.personId)?.nameRequired) return null;
  // Essai du guide : au journal, mais hors des statistiques et du rapport.
  if (type === 'person.joined' && isTrialTable(fields.tableId)) trialPeople.add(fields.personId);
  if (trialEvent(type, fields)) fields = { ...fields, trial: true };
  else try { journalNames(fields, type); } catch (_) { /* noms au mieux */ }
  if (type === 'defer.requested') deferNoted?.set(fields.ownerId, fields.entryId);
  else if (type === 'defer.ended') deferNoted?.delete(fields.ownerId);
  return journal.append(type, fields);
}
sched.onEvent = journalEvent;
// « Duos uniquement » : un duo ouvert sans partenaire ne part pas (lib/scheduler/duets.js, _openHeld).
sched.duoOnlyRule = () => !!settings.duoOnly;
// Un duo d'invitation qui devient un appel (« Changer de partenaire », refus
// en « Duos uniquement ») n'annonce à toute la salle qu'un titre au texte du
// catalogue, comme « Chercher un duo » (openDuetSong).
sched.openCallRule = song => catalogText(song);
// Règles en vigueur, notées au début de chaque soirée.
function journalRules() {
  return { waitLine: true, lineHeadStartMin: sched.opts.lineHeadStartMin,
    lineTableTurn: sched.opts.lineTableTurn !== false, lineFirstFirst: sched.opts.lineFirstFirst === true,
    requirePresence: !!sched.opts.requirePresence,
    roundAppearanceCap: sched.opts.roundAppearanceCap, spacingSongs: sched.opts.spacingSongs,
    auto: !!settings.auto, autoPlay: !!settings.autoPlay, pushDelaySec: settings.pushDelaySec,
    presenceGraceSec: settings.presenceGraceSec, presenceMaxSkips: settings.presenceMaxSkips, duoOnly: !!settings.duoOnly,
    onePersonPerPhone: phoneRule() };
}
const lyrics = new Lyrics();
// Paroles : au plus LYRICS_PER_MINUTE demandes par table (ou pour le bar).
const LYRICS_PER_MINUTE = 20;
const lyricsHits = new Map();
function lyricsAllowed(who, now = Date.now()) {
  const recent = (lyricsHits.get(who) || []).filter(at => now - at < 60000);
  const allowed = recent.length < LYRICS_PER_MINUTE;
  if (allowed) recent.push(now);
  if (recent.length) lyricsHits.set(who, recent); else lyricsHits.delete(who);
  return allowed;
}
// Spotify : réglages et jeton gardés dans data/ (en démo, en mémoire seulement).
const spotify = new SpotifyLink({ file: DEMO ? null : path.join(STORE, 'data', 'spotify.json'),
  log: message => appLog(message) });
const spotifyAutomation = new SpotifyAutomation();
const access = new TableAccess();
// QR de table imprimés une seule fois : une liste à part de la soirée, vide tant
// que le bar ne l'a pas remplie.
const lastingQr = createLastingQr({ file: path.join(STORE, 'data', 'qr-tables.json'), disk: fs, persistent: !DEMO, log: line => appLog(line) });
const soloInvitations = new SoloInvitations();
// Événement privé (bar privatisé) : un seul QR qui inscrit chaque navigateur.
const privateEvent = new PrivateEvent();
const battleVote = new BattleVote({
  saved: !DEMO && fs.existsSync(BATTLE_FILE) ? JSON.parse(fs.readFileSync(BATTLE_FILE, 'utf8')) : null,
  onChange(event) {
    journalBattle(event);
    if (!DEMO) writeSmallFile(BATTLE_FILE, JSON.stringify(battleVote.serialize()), { disk: fs });
    if (event === 'requested') {
      const title = battleVote.ballot?.selectedSong?.title;
      sched.note(`La salle demande une Battle collective${title ? ` sur « ${title} »` : ''} : elle sera ajoutée après le prochain passage annoncé.`, 'battle');
    }
    else if (event === 'staff-launch') {
      const title = battleVote.ballot?.selectedSong?.title;
      sched.note(`Le bar lance une Battle${title ? ` sur « ${title} »` : ''} : elle sera ajoutée après le prochain passage annoncé.`, 'battle');
    }
    else if (event === 'proposed') {
      const minutes = battleVote.voteDurationMs / 60000;
      sched.note(`Un vote pour une Battle collective est ouvert pendant ${minutes} minute${minutes > 1 ? 's' : ''}.`, 'battle');
    }
    else if (event === 'quorum') sched.note('Vote Battle terminé : pas assez de votants. Prochain vote après la pause.', 'battle');
    else if (event === 'expired' || event === 'rejected') sched.note('Vote Battle terminé sans majorité pour la Battle. Prochain vote après la pause.', 'battle');
    else if (event === 'done' || event === 'dismissed') sched.note('Demande Battle traitée par le bar. Pause entre les votes.', 'battle');
    else if (event === 'automation-failed') {
      const failure = battleVote.automation?.failure;
      sched.note(`Battle à préparer par le bar${failure ? ` : ${failure}` : '.'}`, 'battle');
    }
    if (!DEMO) setImmediate(() => saveNight());
  },
});
// Votes Battle dans le journal : chaque proposition une fois, chaque votant
// une fois, chaque décision une fois.
const journaledBallots = new Map(); // ballotId → votants déjà notés
// Votants déjà notés pour ce scrutin. Après un redémarrage, le scrutin est
// rechargé depuis data/battle-vote.json et la soirée reprise contient déjà
// sa proposition et ses votes : ils sont relus dans son journal, jamais
// réécrits.
function journaledVoters(b) {
  if (journaledBallots.has(b.id)) return journaledBallots.get(b.id);
  const known = (journal.id ? journal.read(journal.id)?.events || [] : []).filter(e => e.ballotId === b.id);
  const voters = new Set(known.filter(e => e.ev === 'battle.vote').map(e => e.voterId));
  journaledBallots.set(b.id, voters);
  if (journaledBallots.size > 50) journaledBallots.delete(journaledBallots.keys().next().value);
  if (!known.some(e => e.ev === 'battle.proposed')) {
    journalEvent('battle.proposed', { ballotId: b.id, proposerId: b.proposerId || null,
      songs: (b.songs || [b.suggestedSong]).filter(Boolean).map(song => ({ songId: song.songId, title: song.title })),
      eligible: b.eligiblePersonIds.length, threshold: b.threshold, closesAt: b.closesAt });
  }
  return voters;
}
function journalBattle(event) {
  const b = battleVote.ballot;
  if (b && !['staff', 'external'].includes(b.mode)) {
    const voters = journaledVoters(b);
    for (const [voterId, choice] of Array.isArray(b.votes) ? b.votes : []) {
      if (voters.has(voterId)) continue;
      voters.add(voterId);
      journalEvent('battle.vote', { ballotId: b.id, voterId, choice });
    }
  }
  if (['requested', 'quorum', 'expired', 'rejected'].includes(event) && b) {
    const votes = b.votes || [];
    journalEvent('battle.decided', { ballotId: b.id, outcome: event === 'requested' ? 'approved' : event, closedBy: b.closedBy || null,
      voters: votes.length, yes: votes.filter(([, answer]) => answer === 'yes' || String(answer).startsWith('song:')).length,
      eligible: b.eligiblePersonIds.length, songId: b.selectedSong?.songId || null });
  } else if (event === 'staff-launch' && b) {
    journalEvent('battle.staffLaunch', { ballotId: b.id, songId: b.selectedSong?.songId || null, title: b.selectedSong?.title || '' });
  } else if (event === 'external' && b) journalEvent('battle.external', { ballotId: b.id, songId: battleVote.automation?.songId || null });
  else if (event === 'done' || event === 'dismissed') journalEvent('battle.resolved', { ballotId: b?.id || null, outcome: event });
  else if (event === 'cooldown-reset') journalEvent('battle.cooldownLifted', {});
  else if (/^automation-(sending|mode|queued|playing|after|resuming|released|failed|manual)$/.test(event)) {
    // Mode demandé à KaraFun (envoi, puis passage d'une copie normale en
    // Battle) : une Battle confirmée ensuite se distingue de celle faite par
    // le bar dans KaraFun.
    const status = event.slice(11), automation = battleVote.automation;
    journalEvent('battle.automation', { ballotId: automation?.ballotId || null, status,
      songId: automation?.songId || null,
      ...(status === 'sending' && automation?.sentMod ? { mod: automation.sentMod } : {}),
      ...(status === 'mode' ? { queueId: automation?.modeTarget || null, mod: { id: automation?.modeId ?? null, caption: automation?.modeCaption || '' } } : {}),
      ...(status === 'failed' ? { failure: automation?.failure || null } : {}) });
  }
}
if (DEMO) {
  sched.opts.defaultSlotSec = parseInt(arg('song-seconds', 45), 10) + 1;
  // Le faux KaraFun enchaîne ses titres sans écart.
  sched.opts.defaultSongGapSec = 0;
}
let bridge = null;
let fake = null;
const SONG_SECONDS = parseInt(arg('song-seconds', 45), 10);
// Réglages du bar à leur valeur d'usine, celle de l'installation.
// « Remettre les options par défaut » (Plus › Fin de soirée) et la nouvelle
// soirée automatique reviennent aux options par défaut du bar : celles-ci,
// avec par-dessus les réglages que le bar a enregistrés (barDefaults) ;
// « Revenir aux réglages d'usine » revient à celles-ci. Avec les règles de la
// file, de la Battle et de Spotify, sans toucher au code de la télécommande,
// à la connexion Spotify, à l'adresse des QR, à l'événement privé, aux tables
// ni à la file. « Supprimer toutes les tables » garde les réglages du bar.
// En démo, la lecture automatique est cochée : la soirée montrée avance seule.
const DEFAULT_SETTINGS = Object.freeze({ auto: true, autoPlay: DEMO,
  // La chanson suivante est choisie le plus tard possible (pour tenir compte des derniers arrivés),
  // mais assez tôt pour que KaraFun la charge : `pushDelaySec` après le début de la chanson en cours.
  pushDelaySec: DEMO ? Math.max(1, Math.round(SONG_SECONDS / 3)) : 45, playDelaySec: 8,
  // Alerte « titre déjà chanté » : fenêtre en minutes, 0 pour la couper.
  repeatWarnMin: DEFAULT_REPEAT_MIN,
  // « Je suis là » : délai une fois la scène libre, puis nombre de passages
  // manqués avant de retirer le titre et de prévenir le bar.
  presenceGraceSec: 30, presenceMaxSkips: 3,
  // Durée maximale d'un titre ajouté par un client, en secondes (null : pas
  // de limite, réglage par défaut). Voir maxSongLimit et assertSongLength.
  maxSongSec: null,
  // Réglages de titre (tonalité, tempo, voix) depuis les téléphones des
  // chanteurs : le bar peut les couper, comme « Personnaliser la chanson en
  // cours » dans KaraFun. Gardé par « Supprimer toutes les tables ».
  singerSongSettings: true,
  // Duos uniquement : les clients n'ajoutent que des duos (soirée chargée,
  // plus de monde sur scène par heure). Les titres déjà choisis restent.
  duoOnly: false,
  // « Nouvelle soirée automatique le matin » (A2, « Interrupteur ») : actif
  // par défaut, gardé avec la soirée, remis par « Options par défaut ».
  autoNewEvening: true,
  // Un prénom par téléphone aux tables ordinaires (18 décembre 2026) : coupé
  // par défaut, un téléphone y inscrit plusieurs personnes comme avant ;
  // activé, au-delà d'une, l'accord du bar (requirePhoneRoom). Gardé par
  // « Supprimer toutes les tables », remis par « Options par défaut » et par
  // la nouvelle soirée automatique. Le bar voit les téléphones qui gèrent
  // plusieurs personnes dans les deux cas (phoneShares).
  onePersonPerPhone: false });
const settings = { ...DEFAULT_SETTINGS, baseUrl: SERVER ? SERVER.publicUrl : null,
  // Heure de fermeture du bar (horodatage), annoncée aux clients. L'ajout de
  // titres reste toujours possible ; à l'heure, plus d'envoi ni de
  // lancement, titres chargés retirés, Spotify relancé (closingBlocksStart).
  closingAt: null,
  // Spotify a repris en fin de file : la lecture automatique attend que le
  // bar lance lui-même le titre suivant (« Lecture »), puis se rétablit.
  autoPlayHeld: false,
  queueClearPending: false };
// Les options du bar à leur valeur d'usine, rangées par propriétaire : la
// base des options par défaut du bar (barDefaults), que lisent « Remettre les
// options par défaut » (settings-reset) et la nouvelle soirée automatique
// (clearEvening, by 'auto'). L'envoi automatique est à part : il ne se
// rallume que si rien ne l'interdit (autoResumeBlocked).
const ROTATION_OPTIONS = Object.freeze(['requirePresence', 'lineHeadStartMin', 'lineTableTurn', 'lineFirstFirst']);
function defaultOptions() {
  const { auto, ...rest } = DEFAULT_SETTINGS;
  return { auto, settings: rest, rotation: Object.fromEntries(ROTATION_OPTIONS.map(key => [key, SCHED_DEFAULTS[key]])),
    battle: { battleCooldownMin: COOLDOWN_MS / 60000, battleRejectedCooldownMin: REJECTED_COOLDOWN_MS / 60000,
      battleVoteMin: VOTE_DURATION_MS / 60000, battleMinVoters: MIN_VOTERS } };
}
// Réglages Battle en vigueur, sous les noms que la page du bar lit et règle,
// et la méthode qui écrit chacun.
const battleOptions = () => ({ battleCooldownMin: battleVote.cooldownMs / 60000, battleRejectedCooldownMin: battleVote.rejectedCooldownMs / 60000,
  battleVoteMin: battleVote.voteDurationMs / 60000, battleMinVoters: battleVote.minVoters });
const BATTLE_SETTERS = Object.freeze({ battleCooldownMin: 'setCooldownMinutes', battleRejectedCooldownMin: 'setRejectedCooldownMinutes',
  battleVoteMin: 'setVoteMinutes', battleMinVoters: 'setMinVoters' });
// Options par défaut à deux niveaux (demande du gérant du 21 décembre 2026).
// Réglages d'usine : defaultOptions() et SPOTIFY_DEFAULTS, ceux du code.
// Options par défaut du bar : les réglages d'usine, avec par-dessus ceux que
// le bar a enregistrés (« Enregistrer comme options par défaut »), rangés
// dans DEFAULT_OPTIONS_FILE : seulement les écarts à l'usine au moment de
// l'enregistrement, si bien qu'une valeur d'usine changée par une version
// suivante s'applique pour le reste. « Remettre les options par défaut » et
// la nouvelle soirée automatique y reviennent ; « Revenir aux réglages
// d'usine » efface le fichier. Hors de `settings` et de la sauvegarde de
// soirée (night-state.js) : une soirée reprise garde ses propres réglages.
// Exclus, car remis à chaque nouvelle soirée quoi qu'il arrive : les envoi
// et lecture automatiques, « Duos uniquement » et l'heure de fermeture.
const DEFAULT_OPTION_GROUPS = Object.freeze({
  settings: Object.freeze(['pushDelaySec', 'playDelaySec', 'repeatWarnMin', 'presenceGraceSec', 'presenceMaxSkips', 'maxSongSec',
    'singerSongSettings', 'autoNewEvening', 'onePersonPerPhone']),
  rotation: ROTATION_OPTIONS, battle: Object.freeze(Object.keys(BATTLE_SETTERS)), spotify: Object.freeze(Object.keys(SPOTIFY_DEFAULTS)) });
const DEFAULT_OPTION_KEYS = Object.freeze(Object.values(DEFAULT_OPTION_GROUPS).flat());
// Valeurs permises de chaque option : les bornes de POST /api/staff/settings
// et de spotify.js#setOptions (un essai compare les deux côtés à chaque
// borne). Une valeur du fichier hors de ces bornes est écartée.
const optionInt = (min, max) => value => Number.isInteger(value) && value >= min && value <= max;
const optionBool = value => typeof value === 'boolean';
const DEFAULT_OPTION_CHECKS = Object.freeze({
  pushDelaySec: optionInt(0, 180), playDelaySec: optionInt(0, 30), repeatWarnMin: optionInt(0, 240),
  presenceGraceSec: optionInt(10, 300), presenceMaxSkips: optionInt(1, 10),
  maxSongSec: value => value === null || stageProgress.validMaxSong(value),
  singerSongSettings: optionBool, autoNewEvening: optionBool, onePersonPerPhone: optionBool,
  requirePresence: optionBool,
  lineHeadStartMin: optionInt(0, LINE_HEAD_START_MAX), lineTableTurn: optionBool, lineFirstFirst: optionBool,
  battleCooldownMin: optionInt(1, 120), battleRejectedCooldownMin: optionInt(1, 120), battleVoteMin: optionInt(1, 120),
  battleMinVoters: optionInt(1, 100),
  autoResume: optionBool, autoPause: optionBool, resumeDelaySec: optionInt(0, 300), pauseLeadSec: optionInt(0, 10) });
const DEFAULT_OPTIONS_UNREADABLE = 'Options par défaut illisibles : les réglages d’usine s’appliquent. ' +
  'Enregistre de nouveau tes options par défaut, ou reviens aux réglages d’usine.';
// Valeur montrée au journal du serveur, sur 40 caractères au plus.
const shownOption = value => { const text = String(JSON.stringify(value)); return text.length > 40 ? `${text.slice(0, 40)}…` : text; };
const factoryOptions = () => {
  const defaults = { ...defaultOptions(), spotify: SPOTIFY_DEFAULTS };
  return Object.fromEntries(Object.entries(DEFAULT_OPTION_GROUPS).flatMap(([group, keys]) => keys.map(key => [key, defaults[group][key]])));
};
// Lu une fois au démarrage, avant la soirée (startNight). Valeur invalide ou
// inconnue : écartée, une ligne au journal du serveur. Fichier illisible :
// réglages d'usine et erreur montrée au bar (defaultOptionsState), jusqu'au
// prochain enregistrement ou au retour à l'usine.
function loadBarOptions() {
  const loaded = { options: {}, savedAt: null, error: null, turns: false };
  if (DEMO || !fs.existsSync(DEFAULT_OPTIONS_FILE)) return loaded;
  let data = null, problem = null;
  try { data = JSON.parse(fs.readFileSync(DEFAULT_OPTIONS_FILE, 'utf8')); }
  catch (error) { problem = `lecture impossible : ${error.message}`; }
  if (!problem && data?.version !== 1) problem = `version ${shownOption(data?.version)} inconnue`;
  if (!problem && (!data.options || typeof data.options !== 'object' || Array.isArray(data.options))) problem = 'options absentes';
  if (problem) {
    appLog(`Options par défaut illisibles (data/default-options.json, ${problem}) : réglages d’usine utilisés.`);
    return { ...loaded, error: DEFAULT_OPTIONS_UNREADABLE };
  }
  const options = {};
  for (const [key, value] of Object.entries(data.options)) {
    if (CLOSED_SETTINGS.includes(key)) continue;
    if (Object.hasOwn(DEFAULT_OPTION_CHECKS, key) && DEFAULT_OPTION_CHECKS[key](value)) options[key] = value;
    else appLog(`Options par défaut : « ${key.slice(0, 40)} » écarté (${shownOption(value)}), réglage d’usine utilisé.`);
  }
  return { options, savedAt: typeof data.savedAt === 'string' ? data.savedAt.slice(0, 40) : null, error: null,
    turns: data.options.waitLine === false };
}
const barOptions = loadBarOptions();
// Nom et logo du bar, montrés aux participants ; « Nouvelle soirée » les garde.
const barIdentity = createBarIdentity({ file: path.join(STORE, 'data', 'bar.json'), disk: fs, persistent: !DEMO, log: appLog,
  initialName: hosted.barName, appName: hosted.appName });
// « Prochain karaoké », annoncé entre deux soirées ; ni démonstration, ni soirée unique.
const nextEvening = createNextEvening({ file: path.join(STORE, 'data', 'prochain-karaoke.json'), disk: fs, log: appLog,
  enabled: () => !DEMO && !ONE_NIGHT && !hosted.oneNight(), zone: () => eveningZone() });
// Notifications des téléphones dont la page ne tourne plus ; oubliés à la fin de la soirée.
const phoneAlerts = createPhoneAlerts({ file: path.join(STORE, 'data', 'phone-alerts.json'), disk: fs, persistent: !DEMO, log: appLog,
  views: alertViews, site: phoneBase, icon: () => barIdentity.icon(192) });
// « Déjà chantées » : les chansons de chaque téléphone, d'une soirée à l'autre ;
// pas en soirée unique, où rien n'est gardé.
const sungOptions = { dir: path.join(STORE, 'data', 'deja-chantees'), log: appLog,
  enabled: () => !ONE_NIGHT && !hosted.oneNight(), zone: () => eveningZone() };
let sungSongs = createSungSongs({ ...sungOptions, disk: fs, ...(DEMO ? { enabled: () => false } : {}) });
// Soirée fictive : des fiches fictives, en mémoire, neuves à chaque soirée (main, clearEvening).
let demoRegulars = null;
function startDemoRegulars() {
  demoRegulars = require('./lib/demo-regulars').createDemoRegulars(sungOptions);
  sungSongs = demoRegulars.sungSongs;
  for (const tr of tracked) delete tr.sungPhones; // un titre encore sur scène n'y ajoute rien
}
// « On te reconnaît la prochaine fois » : clé gardée par le téléphone du chanteur.
const passkeys = createPasskeys({ base: phoneBase });
// Clés des téléphones du bar ; en mode serveur, la clé du bar ne change pas.
const staffPhones = SERVER ? null : createStaffPhones({ file: path.join(STORE, 'data', 'staff-phones.json'), disk: fs, persistent: !DEMO, log: appLog });
const roomScreens = createRoomScreens({ file: path.join(STORE, 'data', 'ecrans.json'), disk: fs, persistent: !DEMO, log: appLog });
// Guide « Premiers pas » : il s'ouvre seul tant que rien n'a jamais servi ici.
const firstSteps = createFirstSteps({ file: path.join(STORE, 'data', 'premiers-pas.json'), disk: fs, persistent: !DEMO, log: appLog,
  // Tables d'une première ouverture : la 1 et « En solo » (loadTables).
  fresh: () => !anyCodeAnswered && !CODE && !sched.people.size && [...sched.tables.keys()].every(id => id === '1' || id === 'Comptoir') && !journal.list().some(evening => evening.people > 0),
  trial: { create: createTrialTable, facts: trialFacts, remove: removeTrialTable } });
trialTableId = () => firstSteps.trialTable();
// Rapport d'état (lib/report.js), pour l'hébergeur ou le suivi à distance ; null en
// mode PC, et en démonstration hors du mode hébergé.
const report = hosted.enabled || (SERVER && !DEMO) ? createReport({ file: path.join(STORE, 'data', 'suivi.json'), disk: fs, persistent: !DEMO, log: line => appLog(line) }) : null;
// Suivi à distance (lib/remote-watch.js) : un bar sur son propre serveur, jamais
// chez un hébergeur ; éteint tant que le bar ne l'a pas accepté.
const remoteWatch = report && !hosted.enabled ? createRemoteWatch({ kept: report.remote, version: BUILD.version, report: () => staffReport(),
  update: serverUpdate, blocked: installBlocked, launch: launchUpdate, log: line => appLog(line) }) : null;
// Chansons permises par l'hébergeur hors d'une soirée ; sans son réglage, aucune limite.
const songAllowance = createSongAllowance({ file: path.join(STORE, 'data', 'chansons-permises.json'), disk: fs, persistent: !DEMO, log: line => appLog(line),
  limit: () => hosted.songAllowance() });
// Lien de l'hébergeur en bas de « Ma table » ; le bar peut le retirer.
const clientLink = createClientLink({ file: path.join(STORE, 'data', 'lien-chanteurs.json'), disk: fs, persistent: !DEMO, log: line => appLog(line),
  link: () => hosted.clientLink() });
let trialOpened = null; // table d'essai dont un téléphone a ouvert la page
// Options par défaut du bar, dans la forme de defaultOptions(), Spotify en plus.
function barDefaults() {
  const defaults = { ...defaultOptions(), spotify: { ...SPOTIFY_DEFAULTS } };
  for (const [group, keys] of Object.entries(DEFAULT_OPTION_GROUPS)) {
    for (const key of keys) if (Object.hasOwn(barOptions.options, key)) defaults[group][key] = barOptions.options[key];
  }
  return defaults;
}
// Les mêmes options, ce soir : les valeurs que note le journal.
function currentOptions() {
  const state = journalSettingsState();
  return Object.fromEntries(DEFAULT_OPTION_KEYS.map(key => [key, DEFAULT_OPTION_GROUPS.spotify.includes(key) ? spotify.config[key] : state[key]]));
}
// Pour la page du bar : date de l'enregistrement, options du bar qui
// diffèrent de l'usine, options de ce soir qui diffèrent des options par
// défaut (elles y reviendront à la nouvelle soirée), erreur de lecture.
function defaultOptionsState() {
  const factory = factoryOptions();
  const defaults = { ...factory, ...barOptions.options };
  const now = currentOptions();
  return { savedAt: barOptions.savedAt, changed: DEFAULT_OPTION_KEYS.filter(key => defaults[key] !== factory[key]),
    differs: DEFAULT_OPTION_KEYS.filter(key => now[key] !== defaults[key]), error: barOptions.error };
}
// « Enregistrer comme options par défaut » : les options de ce soir qui
// diffèrent de l'usine, écrites par fichier temporaire puis renommage ;
// aucun écart : fichier retiré. La mémoire ne change qu'une fois le disque
// écrit ; en démo, rien sur le disque. Rend les clés enregistrées.
function saveBarOptions() {
  const factory = factoryOptions();
  const now = currentOptions();
  const options = {};
  for (const key of DEFAULT_OPTION_KEYS) {
    if (now[key] === factory[key]) continue;
    // Hors des bornes de la page (fichier Battle écrit à la main, par
    // exemple) : jamais relue, donc jamais enregistrée.
    if (!DEFAULT_OPTION_CHECKS[key](now[key])) {
      appLog(`Options par défaut : « ${key} » non enregistré (${shownOption(now[key])}), hors des bornes de la page du bar.`);
      continue;
    }
    options[key] = now[key];
  }
  const savedAt = Object.keys(options).length ? new Date().toISOString() : null;
  if (!DEMO) {
    try {
      if (savedAt) writeSmallFile(DEFAULT_OPTIONS_FILE, JSON.stringify({ version: 1, savedAt, options }, null, 2), { disk: fs });
      else forgetDefaultOptionsFile();
    } catch (error) {
      throw new Error(`Options par défaut non enregistrées : écriture impossible (${error.code || error.message}).`);
    }
  }
  Object.assign(barOptions, { options, savedAt, error: null });
  return Object.keys(options);
}
function forgetDefaultOptionsFile() {
  try { fs.unlinkSync(DEFAULT_OPTIONS_FILE); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
// « Revenir aux réglages d'usine » : le fichier est effacé d'abord ;
// impossible : erreur, rien ne change.
function forgetBarOptions() {
  if (!DEMO) {
    try { forgetDefaultOptionsFile(); }
    catch (error) {
      throw new Error(`Réglages d’usine non remis : le fichier des options par défaut ne peut pas être supprimé (${error.code || error.message}).`);
    }
  }
  Object.assign(barOptions, { options: {}, savedAt: null, error: null });
}
// Options par défaut appliquées d'un coup (nouvelle soirée automatique,
// démarrage sans sauvegarde de soirée) : réglages et rotation en mémoire ;
// Battle et Spotify réécrits seulement s'ils changent. Chaque réglage Battle
// revient en mémoire même quand son écriture échoue ; Spotify reste tel quel
// (spotify.js#setOptions). Rend les erreurs, que l'appelant note.
function assignDefaultOptions(defaults) {
  Object.assign(settings, defaults.settings);
  Object.assign(sched.opts, defaults.rotation);
  const battleNow = battleOptions();
  let battleError = null, spotifyError = null;
  for (const [key, value] of Object.entries(defaults.battle)) {
    if (battleNow[key] === value) continue;
    try { battleVote[BATTLE_SETTERS[key]](value); } catch (error) { battleError ||= error; }
  }
  if (Object.entries(defaults.spotify).some(([key, value]) => spotify.config[key] !== value)) {
    try { spotify.setOptions({ ...defaults.spotify }); } catch (error) { spotifyError = error.message; }
  }
  return { battleError, spotifyError };
}
const queueClearRemovalRequests = new Map();
let curKey = null, curSince = 0;
// Barre de lecture : horloge du titre sur scène (stage-progress.js), gardée
// dans la sauvegarde pour qu'un redémarrage ne remette pas le titre à zéro.
let stageClock = null;
// Demandes « Je suis là » en cours. Scène vide : une personne muette dix
// secondes, on demande aussi à la suivante, quatre au plus à la fois ; pendant
// une chanson, à une seule de plus, 45 s avant sa fin.
const PRESENCE_STEP_MS = 10000, PRESENCE_MAX = 4, PRESENCE_AHEAD_MS = 45000;
// Fin d'une chanson : temps gardé au prochain, demandé pendant elle, même si le
// suivant est déjà là. C'est là que les gens regardent leur téléphone.
const PRESENCE_END_MS = 25000;
let presenceAsked = new Map();   // demande ouverte (presenceKey) → son heure
let presenceEarly = [];          // passages demandés, ou déjà là, derrière le prochain
let presenceLate = [];           // { ids, entryId, dueAt, counted } : laissés derrière avant la fin de leur délai
let presenceFreeSince = null;    // la scène est libre et rien n'y va, depuis
const presenceCounted = new Map(); // personne → sa dernière absence { entryId, at, serial }
let pending = null;     // chanson envoyée à KaraFun, en attente de confirmation
let restartOp = null;   // « Relancer depuis le début » en cours (copie du titre puis Suivant)
let tracked = [];       // nos chansons présentes dans KaraFun
let idleSince = null;
let idleQueueId = null;
let emptySince = null;  // transition après Suivant : KaraFun peut ignorer un ajout immédiat
let hadNativeQueue = false;
let recoveredPending = false;
let persistenceError = null;
// Envoi coupé par KaraFun (droits perdus, souvent après une reconnexion) :
// il reprend seul dès que les droits reviennent, sauf décision du bar.
let permissionPause = false;
// Fin de soirée en direct (A2, « État vivant ») : tout ce qu'elle garde d'une
// vérification à l'autre, jamais sauvegardé (sauf clockJump, recopié par
// l'enveloppe de la sauvegarde). hold : envois retenus ; checking : une
// vérification attend son tour (setImmediate) ; morning : M du morceau en
// cours ; series : exceptions de la garde ; delay : retard de la remise à
// zéro ; keepLock : découpage impossible déjà constaté ; refusedCut : coupure
// refusée par le journal ({ id, cut }), ni retentée ni attendue ; logged :
// lignes écrites une seule fois. forgetEveningEnd() remet chaque champ.
function freshEveningEnd() {
  return { hold: false, checking: false, morning: null, series: null, delay: null, clockJump: false, keepLock: null,
    repairFailed: false, refusedCut: null, logged: new Set() };
}
const eveningEnd = freshEveningEnd();
function forgetEveningEnd() { Object.assign(eveningEnd, freshEveningEnd()); }
// Base de l'horloge de la dernière vérification (A2, « Saut d'horloge ») :
// heure murale et temps écoulé depuis le démarrage du système, veille comprise.
// Hors de l'état vivant : aucune remise à zéro ne l'efface.
let eveningClock = null;
const uptimeMs = () => os.uptime() * 1000;
const CLOCK_JUMP_MS = 15 * 60000;
let curQueueId = null;      // titre en cours noté dans le journal (stage.started)
let curBattle = false;      // la scène en cours est une Battle
let songGap = null;         // { since, clean } : écart entre deux titres en cours de mesure (measureSongGap)
let phaseKey = null;        // dernier état karaoke.phase noté
let lastSampleAt = 0;       // dernier relevé queue.sample
const seenJournal = new Map(); // personne → dernier person.seen noté

function saveNight({ required = false, replaceBoth = false } = {}) {
  if (!nightStore) return true;
  try {
    const snapshot = snapshotNight({ scheduler: sched, access, settings, pending, tracked,
      soloInvitations, privateEvent, transfers: transferSnapshot(), phones: phonesSnapshot(), stageClock,
      photoDir: PHOTO_DIR, evening: journal.snapshot() });
    // Base de l'horloge dans l'enveloppe, hors de la soirée (A2, « Saut d'horloge »).
    const clock = { uptime: uptimeMs(), clockJump: eveningEnd.clockJump === true };
    nightStore.save(snapshot, { clock });
    if (replaceBoth) nightStore.save(snapshot, { force: true, clock });
    persistenceError = null;
    return true;
  } catch (error) {
    persistenceError = error.message;
    setAuto(false);
    appLog(`ERREUR sauvegarde de soirée : ${error.message}. Envoi automatique suspendu.`);
    if (required) throw error;
    return false;
  }
}

function rememberCode() {
  if (DEMO || !CODE) return;
  writeSmallFile(CODE_FILE, JSON.stringify({ code: CODE, answered: codeAnswered, ever: anyCodeAnswered,
    ...(karafunReleased ? { released: karafunReleased } : {}), ...(hostEvening ? { hostEvening } : {}),
    ...(hostClosedAt ? { hostClosedAt } : {}) }), { disk: fs });
}
function noteCodeAnswered() {
  if (codeAnswered || !CODE || !bridge?.ready || bridge.code !== CODE) return;
  codeAnswered = anyCodeAnswered = true;
  rememberCode();
}

// Le texte reçu (prénom, titre de KaraFun, message d'erreur) est écrit sur une
// seule ligne : ses retours à la ligne (\r, \n, U+2028, U+2029) et les autres
// caractères de contrôle (C0 et C1 sauf la tabulation : Échap des séquences de
// curseur, NEL…) sont retirés. Sinon il pourrait forger une ligne du journal,
// datée comme les vraies, ou déplacer le curseur de la console qui le montre.
// Le \n reste une alternative à part : CodeQL y reconnaît le nettoyage.
function logText(msg) {
  return String(msg).replace(/\r|\n|\u2028|\u2029|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}
// `kept` : ce que garde le fichier quand la ligne affichée porte un secret.
function appLog(msg, kept = msg) {
  const line = `${new Date().toISOString()} ${logText(kept)}`;
  console.log(logText(msg));
  try { fs.appendFileSync(path.join(LOG_DIR, `serveur-${line.slice(0, 10)}.log`), line + '\n'); } catch (e) { /* */ }
}

// Arrêt propre : ARRETER.bat (`'stop'`) ou signal du système (`'SIGTERM'`,
// `'SIGINT'`, `'SIGHUP'`, deux modes). Un second appel ne fait rien.
function stopHelper(reason = 'stop') {
  if (shuttingDown) return;
  shuttingDown = true;
  journalEvent('app.stopped', { reason });
  saveNight();
  remoteWatch?.stop();
  report?.flush();
  appLog(reason === 'stop' ? 'Arrêt de la file karaoké demandé par le bar.' : `Arrêt de la file karaoké (signal ${reason}).`);
  try { bridge?.disconnect(); bridge?.releaseIdentity(); } catch (_) { /* arrêt en cours */ }
  try { fake?.close(); } catch (_) { /* arrêt en cours */ }
  removeOwnRuntime();
  server.close();
  publicServer.close();
  setTimeout(() => process.exit(0), 500).unref();
}

// État de GET /readyz (deux modes), lu dans les variables du module sans
// rien calculer : jamais de texte d'erreur, de code KaraFun, de clé, de prénom
// ni de nom de table. Phases KaraFun rendues telles quelles : retry, stopped,
// idle ; toute autre phase sans données (discovering, opening, waiting-*,
// ready, ou une phase inconnue) devient 'connecting'.
const KARAFUN_PHASES_AS_IS = new Set(['retry', 'stopped', 'idle']);
function readiness() {
  const phase = bridge && !bridge.ready ? bridge.connectionState().phase : null;
  const karafun = !bridge ? 'no-code' : bridge.ready ? 'connected' : KARAFUN_PHASES_AS_IS.has(phase) ? phase : 'connecting';
  // Il n'y a plus d'optimiseur. L'agent de mise à jour déjà installé sur les
  // serveurs (deploy/update-agent.py) refuse pourtant une version qui ne répond
  // pas 'available' : la réponse reste celle qu'il attend.
  const solver = DEMO ? 'off' : 'available';
  const persistence = !nightStore ? 'off' : persistenceError !== null ? 'error' : 'ok';
  return { ok: karafun === 'connected' && persistence !== 'error', mode: SERVER ? 'server' : 'pc', karafun, solver, persistence };
}

function updateBlockedReason() {
  if (persistenceError !== null) return 'La sauvegarde de la soirée doit être réparée avant la mise à jour.';
  if (activeMutations || pending || restartOp || playStarting || spotifyBusy || spotifyWork ||
      restartSweepUntil() !== null || battleVote.automation?.status === 'sending') {
    return 'Une action KaraFun ou Spotify est en cours. Réessaie dans un instant.';
  }
  return null;
}

// Installation demandée par le suivi à distance : seulement au vrai calme. La
// soirée peut être encore ouverte ; c'est l'activité qui décide, jugée ici, jamais
// par le service. Une horloge qui a reculé n'est pas un calme.
function installBlocked() {
  if (persistenceError !== null) return 'unsaved';
  if (serverUpdate.isBusy() || updateBlockedReason()) return 'busy';
  let current;
  try { ({ current } = analyze()); } catch (_) { return 'busy'; } // KaraFun illisible
  return current || !(Date.now() - (report.lastAt() ?? STARTED_AT) >= CALM_MS) ? 'activity' : null;
}

// La file enregistrée, puis la demande à l'agent de l'hôte : le bouton du bar et le
// suivi à distance passent par ici.
function launchUpdate({ version = null, id = null, blockedReason = updateBlockedReason() }) {
  saveNight({ required: true });
  serverUpdate.request(blockedReason, { version, ...(id ? { id } : {}) });
}

function updateRequiresConfirmation() {
  const { current, q } = analyze();
  return !!(current || q.length || sched.Q.length || [...sched.people.values()].some(person => !person.withdrawnAt));
}

// Soirée gardée en mémoire jusqu'à « Nouvelle soirée », même quand plus
// personne n'est inscrit : une version antérieure à FULL_RESTORE_SINCE ne la
// reprendrait pas entière (night-state.js dit ce que chaque version ajoute).
// Seulement l'état de l'application : un titre mis directement dans KaraFun,
// qui reste après « Nouvelle soirée », n'en fait pas partie.
function nightInMemory() {
  return sched.people.size > 0 || sched.Q.length > 0 || sched.playedSongs.length > 0 || tracked.length > 0;
}

function updateState() {
  return { ...serverUpdate.view(updateBlockedReason()), requiresConfirmation: updateRequiresConfirmation(),
    // Plus ancienne version proposée tant qu'une soirée est en mémoire (voir la route).
    fullRestoreSince: FULL_RESTORE_SINCE, nightInMemory: nightInMemory(),
    // Mode serveur, KARAOKE_REPAIR non vide dans deploy/.env (A6) : l'agent
    // refuse « Vérifier et mettre à jour » sans nommer la ligne en trop, et la
    // carte « Mise à jour » le dit sous son bouton.
    repairOff: !!SERVER && !repairSwitch(process.env).enabled };
}

function saveTables() {
  if (DEMO) return;
  const data = { version: 1, baseUrl: settings.baseUrl, tables: [...sched.tables.values()].map(t => ({
    id: t.id, name: t.name, headcount: t.headcount, individual: t.individual, secret: access.get(t.id),
  })) };
  // Ce fichier abîmé, la file refuse de démarrer : forcé sur le disque.
  writeSmallFile(TABLE_FILE, JSON.stringify(data, null, 2), { disk: fs });
}

// Toute table dont le bar peut montrer le QR accepte des inscriptions tout de
// suite : sans nombre de places, elle reçoit celui des QR imprimés, sinon 4,
// comme sur la page du bar (« Personnes »). Un nombre donné par le bar ne bouge
// pas ; « En solo » n'en a pas.
const FACTORY_PLACES = 4;
const usualPlaces = () => lastingQr.places() || FACTORY_PLACES;
function seat(table) {
  if (table.individual || table.headcount != null) return false;
  table.headcount = usualPlaces();
  return true;
}

function loadTables() {
  if (DEMO || !fs.existsSync(TABLE_FILE)) {
    seat(sched.table('1')); access.issue('1'); saveTables(); return;
  }
  const data = JSON.parse(fs.readFileSync(TABLE_FILE, 'utf8'));
  if (data.version !== 1 || !Array.isArray(data.tables)) throw new Error('Fichier des tables invalide');
  // Mode serveur : l'adresse vient de KARAOKE_PUBLIC_URL ; une ancienne
  // valeur du fichier, même refusée aujourd'hui, ne bloque pas le démarrage.
  settings.baseUrl = SERVER ? SERVER.publicUrl : normalizeBaseUrl(data.baseUrl);
  for (const row of data.tables) {
    const id = TableAccess.key(row.id);
    if (row.headcount !== null && (!Number.isInteger(row.headcount) || row.headcount < 1 || row.headcount > 40)) {
      throw new Error(`Effectif invalide pour ${id}`);
    }
    const t = sched.table(id);
    if (row.name) {
      const name = String(row.name).replace(/\s+/g, ' ').trim();
      if (name.length > 40) throw new Error(`Nom de table invalide pour ${id}`);
      t.name = name;
    }
    t.headcount = row.headcount;
    t.individual = !!row.individual;
    access.restore(id, row.secret);
  }
}

// Le QR commun aux personnes venues seules reste disponible sans préparation
// du bar. L'identifiant historique ne change pas : les QR déjà imprimés
// continuent à fonctionner pendant une soirée restaurée.
function ensureSoloGroup() {
  let solo = sched.table('Comptoir', false);
  if (solo && !solo.individual && sched.tableSingers(solo.id).length) return;
  if (!solo) solo = sched.table('Comptoir');
  if (!solo.name || solo.name === 'Comptoir') solo.name = 'En solo';
  solo.individual = true;
  if (!access.get(solo.id)) access.issue(solo.id);
  saveTables();
}

// ------------------------------------------------------------------ KaraFun : lecture de l'état
function analyze() {
  if (!bridge || !bridge.ready) return analyzeState();
  return analyzeState(bridge.queue, bridge.status);
}

// Ce que montrent les pages. Lien coupé sans que personne l'ait voulu : la
// dernière file vue dans KaraFun, jusqu'à son retour ; analyze(), qui décide de
// tout le reste, la dit vide. Oubliée quand le bar ou l'hébergeur déconnecte
// KaraFun (le bar a pu s'en servir), avec un autre code et à la nouvelle soirée.
// KaraFun fermé rend à chaque essai de connexion une session vide, close
// aussitôt : une lecture qui n'a pas tenu 10 s rend la file d'avant.
let lastSeen = null; // { code, queue, status }
let seenBefore = null, seenSince = null;
function noteSeenKaraFun(b) {
  if (!b.ready) {
    if (seenSince != null && Date.now() - seenSince < 10000 && seenBefore) lastSeen = seenBefore;
    seenSince = null;
    return;
  }
  if (seenSince == null) { seenSince = Date.now(); seenBefore = lastSeen; }
  lastSeen = { code: b.code, queue: b.queue, status: b.status };
}
function forgetSeenKaraFun() { lastSeen = seenBefore = null; }
function shownState() {
  if (bridge?.ready || !lastSeen || lastSeen.code !== bridge?.code) return analyze();
  return analyzeState(lastSeen.queue, lastSeen.status);
}

// Titre ou Battle « Hors rotation », que KaraFun ne montre plus (KaraFunBridge#_noteHidden).
const hiddenInKaraFun = ({ queueId }) => !!bridge.hiddenQueueIds?.has(String(queueId));

function isOnStage(tr, current) {
  if (!current) return false;
  if (current.queueId != null && tr.queueId != null) return current.queueId === tr.queueId;
  return Number(current.songId) === tr.sel.song.songId;
}

// La demande « Je suis là » suit le prochain titre réel. Le simple numéro
// d'un ticket dans Q n'est pas suffisant : un ticket peut être sans chanson,
// et readyView masque justement les chanteurs qui n'ont pas encore confirmé.
function presenceCandidate({ current, upcoming } = analyze()) {
  if (!sched.opts.requirePresence || settings.queueClearPending) return null;
  // Relance en cours : la copie du titre sur scène n'est pas un passage.
  if (restartOp) return null;
  if (upcoming.length) {
    const first = tracked.find(tr => !tr.cancelled && !tr.pulled && String(tr.queueId) === String(upcoming[0].queueId));
    return first ? { ...first.sel, source: 'karafun' } : null;
  }
  if (pending && !pending.cancelled) return { ...pending.sel, source: 'envoi' };
  // Après la fermeture, le prochain passage prévu ne sera pas envoyé : ne pas
  // demander sa présence (ni le sauter faute de réponse).
  if (closingBlocksStart(current)) return null;
  const onStage = tracked.find(tr => isOnStage(tr, current));
  const excluded = onStage?.sel.ids || [];
  // Priorité du bar pour une personne encore sur scène : elle passe juste
  // après (reservePresenceNext) ; sa présence sera demandée à sa sortie.
  if (sched.reservedNext?.byStaff && excluded.includes(sched.reservedNext.personId)) return null;
  // Rien ne déplace le prochain réservé : la notification « Je suis là »
  // vise donc la bonne personne.
  // Chansons permises toutes prises : rien ne part, personne n'est demandé.
  if (songRoom() <= 0) return null;
  const planned = sched.presenceView(excluded).find(turn => !turn.future && turn.song);
  return planned ? { ...planned, source: 'helper' } : null;
}

function presenceMissing(candidate) {
  if (!candidate) return [];
  const selectionConfirmed = candidate.source !== 'helper' && candidate.presenceConfirmed;
  // Un duo est présent dès que l'un des deux a confirmé.
  const people = candidate.ids.map(pid => sched.people.get(pid)).filter(p => p && !p.withdrawnAt);
  if (selectionConfirmed || people.some(p => sched._confirmedRecently(p))) return [];
  return people.map(p => p.id);
}

// Ce qui distingue une demande de la précédente : le titre et ses manques. Un
// passage laissé derrière avant la fin de son délai (presenceLate) a déjà sa
// nouvelle demande : la compter absente ensuite ne le refait pas sonner.
const isLate = entryId => presenceLate.some(late => late.entryId === entryId && !late.counted);
const presenceKey = turn => `${turn.song?.entryId || ''}:${sched.presenceSkipsOf(sched.people.get(turn.ids[0])) + (isLate(turn.song?.entryId) ? 1 : 0)}`;

// Plus rien ne partira (option décochée, vidage, fermeture du bar, chansons
// permises toutes prises) : personne n'est demandé, ni compté absent.
const presenceClosed = current => !sched.opts.requirePresence || settings.queueClearPending || closingBlocksStart(current) || songRoom() <= 0;

// Toutes les demandes ouvertes, la première d'abord : { turn, early, missing }.
function presenceQuestions(first = presenceCandidate()) {
  const out = [], seen = new Set();
  const put = (turn, early) => {
    const missing = presenceMissing(turn).filter(pid => !seen.has(pid));
    missing.forEach(pid => seen.add(pid));
    if (missing.length) out.push({ turn, early, missing });
  };
  if (first) put(first, false);
  if (presenceClosed(analyze().current)) return out;
  for (const late of presenceLate) if (lateStands(late)) put(late.turn, false);
  if (out.length && first?.source === 'helper') {
    for (const turn of presenceEarly) if (sched.people.get(turn.ids[0])?.song?.entryId === turn.song.entryId) put(turn, true);
  }
  return out;
}

const lateStands = ({ entryId, turn }) => {
  const p = sched.people.get(turn.ids[0]);
  return !!p && !p.withdrawnAt && p.song?.entryId === entryId && !sched.isDeferred(p) && !sched.confirmedForTurn(turn.ids);
};

// Une absence ne se compte que pour une demande restée ouverte tout son délai
// sur un téléphone, et pas plus souvent qu'à raison d'un délai par passage de la
// file tant que rien n'est chanté : plusieurs demandes à la fois ne retirent
// pas un titre plus vite qu'une demande après l'autre.
function absenceCounts(turn, now) {
  const last = presenceCounted.get(turn.ids[0]);
  if (turn.ids.every(pid => withoutPhone(sched.people.get(pid)))) return false;
  return !last || last.entryId !== turn.song.entryId || last.serial !== sched.appearanceSerial ||
    now - last.at >= settings.presenceGraceSec * 1000 * sched.presenceView().filter(v => !v.future).length;
}
function countAbsence(turn, now, options) {
  presenceCounted.set(turn.ids[0], { entryId: turn.song.entryId, at: now, serial: sched.appearanceSerial });
  return sched.skipUnconfirmed(turn.ids[0], settings.presenceMaxSkips, options);
}

// Laissé derrière une personne présente : ses trente secondes continuent. Sans
// réponse à leur terme, son absence est comptée ; il reste le prochain.
function countLateAbsences(now, current, first) {
  if (presenceClosed(current)) presenceLate = [];
  for (const late of presenceLate) {
    if (late.counted || !lateStands(late)) continue;
    // Comme pour la demande ordinaire (presenceMoves) : la file ne peut pas conclure.
    if (bridge?.unreadable || !bridge?.ready || !settings.auto) late.dueAt = now + settings.presenceGraceSec * 1000;
    if (now < late.dueAt) continue;
    if (absenceCounts(late.turn, now)) countAbsence(late.turn, now, { passed: true });
    late.counted = true;
  }
  // Gardé jusqu'à ce que la demande ordinaire lui revienne : elle ne s'efface
  // pas sur son téléphone pendant que l'autre titre se charge.
  presenceLate = presenceLate.filter(late => lateStands(late) && !(late.counted && (current || first?.ids[0] === late.turn.ids[0])));
}

// Rien ne joue, rien ne part, et la file enverrait : elle peut conclure.
const presenceMoves = () => presenceFreeSince !== null && settings.auto && !settings.queueClearPending && !battleHoldsQueue() &&
  !recoveredPending && !!bridge?.ready;

// Demandé pendant une chanson, qui vient de finir : c'est son tour maintenant.
const presenceTurnNow = turn => presenceFreeSince !== null && (presenceAsked.get(presenceKey(turn)) ?? Infinity) < presenceFreeSince;

// Le prochain ne répond pas depuis dix secondes, ou depuis PRESENCE_END_MS
// après une chanson, et quelqu'un d'autre est là :
// la mieux placée des personnes présentes chante, lui juste après elle.
function letPresentPass(presence, missing, now) {
  if (presence?.source !== 'helper' || !missing.length || !presenceMoves()) return false;
  const askedAt = presenceAsked.get(presenceKey(presence));
  if (askedAt === undefined || now - askedAt < PRESENCE_STEP_MS || (presenceTurnNow(presence) && now - presenceFreeSince < PRESENCE_END_MS)) return false;
  const here = sched.presenceFollowers(presence.ids, [], PRESENCE_MAX - 1).find(turn => sched.confirmedForTurn(turn.ids));
  if (!here) return false;
  sched.letPresentPass(presence.ids[0], here.ids[0]);
  presenceLate.push({ entryId: presence.song.entryId, turn: { ids: [...presence.ids], song: presence.song, source: 'helper' },
    dueAt: Math.max(askedAt, presenceFreeSince) + settings.presenceGraceSec * 1000, counted: false });
  return true;
}

// Ouvre les demandes du moment et note au journal celles qui sont neuves.
function askPresence(presence, missing, current, stageIds, now) {
  presenceEarly = [];
  const near = presenceMoves() || (!!current && settings.auto && !battleHoldsQueue() && !bridge?.unreadable &&
    songEndsAt(current, now) - now <= PRESENCE_AHEAD_MS);
  if (presence?.source === 'helper' && missing.length && near) {
    let last = presenceAsked.get(presenceKey(presence)) ?? now;
    for (const turn of sched.presenceFollowers(presence.ids, stageIds, current ? 1 : PRESENCE_MAX - 1)) {
      const here = sched.confirmedForTurn(turn.ids);
      const askedAt = presenceAsked.get(presenceKey(turn));
      if (!here && askedAt === undefined && now - last < PRESENCE_STEP_MS) break;
      presenceEarly.push({ ...turn, source: 'helper' });
      if (here) break; // quelqu'un est là : inutile de déranger plus de monde
      last = Math.max(last, askedAt ?? now);
    }
  }
  const open = new Map();
  for (const { turn, missing: personIds } of presenceQuestions(presence)) {
    const key = presenceKey(turn);
    // Message de KaraFun illisible : chaque délai repart de zéro après lui.
    open.set(key, bridge?.unreadable || lastSyncBlind ? now : presenceAsked.get(key) ?? now);
    if (!presenceAsked.has(key)) journalEvent('presence.asked', { personIds, entryId: turn.song?.entryId || null, source: turn.source });
  }
  presenceAsked = open;
}

// Le prochain passage n'a pas confirmé alors que la scène est libre depuis
// `presenceGraceSec` (ou depuis la demande, si rien ne jouait) : la soirée
// continue avec le passage suivant, et ce titre revient juste après lui.
// Message de KaraFun illisible : la scène vue peut être figée, KaraFun chante
// peut-être. Rien n'est sauté (ni un report « Pas prêt » levé, plus bas) :
// comme scène occupée, le délai repart de zéro à la première vue lisible où
// la scène est libre (presenceFreeSince).
function skipAbsentIfDue(presence, missing, now) {
  if (!sched.opts.requirePresence || presence?.source !== 'helper' || !missing.length || !presenceMoves()) return false;
  // Passage repoussé (« Pas prêt ») en tête de la file, scène libre : plus
  // personne d'autre ne peut chanter (la prévision ne le met devant qu'ainsi).
  // Ce n'est pas une absence : comme le repli de Scheduler#select, son report
  // prend fin et il devient le prochain annoncé ; la demande « Je suis là »
  // commence alors. Sinon il était compté absent pendant son report, et son
  // titre retiré au bout de trois manques (relecture, passe 9 ; déjà sur main).
  if (sched.isDeferred(sched.people.get(presence.ids[0]))) {
    return !!sched.releaseAloneDeferral();
  }
  const key = presenceKey(presence);
  if (now - Math.max(presenceAsked.get(key) ?? now, presenceFreeSince) < settings.presenceGraceSec * 1000) return false;
  presenceAsked.delete(key);
  if (!absenceCounts(presence, now)) return sched.letPresentPass(presence.ids[0]);
  const result = countAbsence(presence, now);
  if (result) appLog(`Présence non confirmée : ${presence.name || presence.label || presence.ids[0]} ${result.removed ? 'retiré' : 'passe après le titre suivant'}.`);
  return !!result;
}

function restore(tr, reason) {
  // L'ajout dans KaraFun avait réservé un passage, mais personne n'a chanté.
  // Annuler le crédit physique complet avant de remettre le titre en attente.
  sched.rollbackUnplayed(tr.sel);
  const owner = sched.people.get(tr.sel.ids[0]);
  if (!owner) return;
  // Une autre chanson peut avoir été ajoutée pendant que la première était
  // déjà chez KaraFun : ne jamais écraser cette liste. Même retour en tête
  // que « Pas prêt » (Scheduler#putBackFirst) ; à la différence de
  // requeueUnplayed, le ticket prend la 4e place (ci-dessous) et le titre
  // revient aussi à une personne marquée partie, qui le retrouve si le bar
  // la réactive.
  sched.putBackFirst(owner, tr.sel.song);
  for (const pid of (tr.sel.consumedIds || tr.sel.ids)) {
    const p = sched.people.get(pid);
    if (!p) continue;
    const i = sched.Q.indexOf(pid);
    if (i >= 0) { sched.Q.splice(i, 1); sched.Q.splice(Math.min(3, sched.Q.length), 0, pid); }
  }
  sched.note(`« ${tr.sel.song.title} » (${shownLabel(tr.sel)}) ${reason} : garde sa chanson et reprend la 4e place`, 'staff');
}

// Titre retiré de KaraFun pour être chanté plus tard (« Pas prêt », partenaire
// d'un duo improvisé qui vient de monter sur scène, « Priorité » du bar avant
// lui) : son passage n'a pas eu lieu, le titre revient en tête de la liste de
// son chanteur et son ticket reprend sa place. Un report « Pas prêt »
// s'applique ensuite ; après une priorité, il repasse juste après elle, ou
// reprend la tête si elle ne tient plus, l'annonce qui le suivait juste
// derrière lui (Scheduler#returnFromKaraFun).
function restorePulled(tr) {
  if (tr.pulled?.reason === 'priority') {
    const forP = sched.people.get(tr.pulled.forId || '');
    const forAt = Number.isFinite(tr.pulled.forAt) ? tr.pulled.forAt : null;
    const still = !!sched.returnFromKaraFun(tr.sel, { forId: forP?.id || null, forAt,
      changeId: typeof tr.pulled.changeId === 'string' ? tr.pulled.changeId : null,
      cutoff: forAt ?? tr.pulled.at, busyIds: sendingSingers() });
    // Une priorité donnée pendant le retrait passe d'abord : le titre attend
    // celle de son geste, juste derrière elle dans la chaîne des annonces
    // (Scheduler#yieldToPriority, `dormant`) ; si elle a pris fin pendant le
    // retrait (« Pas prêt »), juste derrière la priorité donnée depuis. Le
    // journal nomme l'annonce qui le précède vraiment (relecture, passe 20).
    let ahead = null;
    for (let prev = sched.reservedNext, link = prev?.then; link && !still && forP && !ahead; prev = link, link = link.then) {
      if (link.pulled && link.personId === tr.sel.ids[0] && link.forId === forP.id) ahead = prev;
    }
    const aheadP = ahead && sched.people.get(ahead.personId);
    // Le bar a donné « Priorité » au titre suivant de son chanteur pendant le
    // retrait : le titre revenu part à la place de cette priorité (Scheduler#
    // _insertPulled ne le compte pas deux fois ; relecture, passe 21).
    let ownLine = null;
    for (let link = sched.reservedNext; link && !still && !ahead && !ownLine; link = link.then) {
      if (link.byStaff && link.personId === tr.sel.ids[0]) ownLine = link;
    }
    const owner = ownLine && sched.people.get(ownLine.personId);
    sched.note(`« ${tr.sel.song.title} » (${shownLabel(tr.sel)}) retiré de KaraFun : ` + (owner ?
      `il passe à la place de la priorité donnée depuis à ${owner.name}, sans perdre son tour` : still ?
      `il repasse juste après ${forP.name} (priorité du bar), sans perdre son tour` : aheadP?.id === forP?.id && aheadP ?
      `il repasse juste après ${forP.name} (priorité du bar), qui passe après la priorité donnée depuis, sans perdre son tour` : aheadP ?
      `la priorité de ${forP.name} a pris fin, il repasse juste après ${aheadP.name}${ahead.byStaff ? ' (priorité du bar)' : ''}, sans perdre son tour` :
      `la priorité ${forP ? `de ${forP.name} ` : ''}ne tient plus, il reprend sa place sans perdre son tour`), 'skip');
    return;
  }
  sched.requeueUnplayed(tr.sel);
  if (!tr.pulled) {
    sched.note(tr.unpulled?.reason === 'duo' ?
      `« ${tr.sel.song.title} » (${shownLabel(tr.sel)}) retiré de KaraFun malgré l’annulation du duo : il revient en tête de la liste de son chanteur.` :
      `« ${tr.sel.song.title} » (${shownLabel(tr.sel)}) retiré de KaraFun juste avant le changement de l’heure de fermeture : il revient dans la liste de son chanteur.`, 'skip');
    return;
  }
  const { reason } = tr.pulled;
  // Fermeture : les téléphones l'apprennent une fois le titre vraiment sorti,
  // car KaraFun peut refuser le retrait. Il revient dans la liste de son
  // auteur : l'invitée d'un duo l'apprend avec le nom de l'auteur.
  if (reason === 'closing') {
    const [ownerId, ...guests] = tr.sel.ids;
    sched.notify(ownerId, 'closingPulled', { title: tr.sel.song.title });
    const ownerName = sched.people.get(ownerId)?.name || tr.sel.names?.[0] || '';
    for (const pid of guests) sched.notify(pid, 'closingPulled', { title: tr.sel.song.title, name: ownerName });
  }
  sched.note(reason === 'closing' ?
    `« ${tr.sel.song.title} » (${shownLabel(tr.sel)}) retiré de KaraFun : il passerait après la fermeture. Il repartira s’il passe de nouveau avant l’heure, par exemple si le bar la décale.` :
    reason === 'duo' ?
    `« ${tr.sel.song.title} » (${shownLabel(tr.sel)}) retiré de KaraFun après le duo improvisé : il repassera plus tard` :
    `« ${tr.sel.song.title} » (${shownLabel(tr.sel)}) retiré de KaraFun : ${passageNames(tr.sel)} laisse passer la chanson suivante`, 'skip');
}

// La file ne commande rien d'elle-même à KaraFun : message illisible (la vue
// peut être figée), ou nom de la file pas encore accepté (KaraFun refuse alors
// toute commande, alors que sa file et la scène se lisent). Un retrait demandé
// entre-temps est noté, et sync() l'envoie ensuite.
function commandsHeld() { return !!(bridge?.unreadable || bridge?.awaitingName); }

// Retire de KaraFun un titre pas encore chanté pour le rechanter plus tard.
// `extra` : `forId`, personne de la priorité du bar qui passe avant lui ; la
// route note ensuite `forAt`, l'heure d'annonce de cette priorité, et
// `changeId`, son geste (Scheduler#returnFromKaraFun).
const pullDisconnected = () => new Error('KaraFun est déconnecté : réessaie dans un instant ou demande au bar.');
function pullFromKaraFun(tr, reason, extra = {}) {
  if (!bridge?.ready) throw pullDisconnected();
  // Message de KaraFun illisible : la scène vue peut être figée, et KaraFun a pu
  // lancer ce titre. Le retrait est noté sans être envoyé : il part à la
  // première vue lisible (sync), et un titre alors sur scène continue. Nom de
  // la file pas encore accepté : de même, dès qu'il l'est.
  if (commandsHeld()) {
    tr.pulled = { reason, at: Date.now(), ...extra };
    tr.removeRequestedAt = 0;
    return;
  }
  bridge.remove(tr.queueId);
  tr.pulled = { reason, at: Date.now(), ...extra };
  tr.removeRequestedAt = Date.now();
}
const PULL_ALERT_MS = 45000; // KaraFun garde un titre à retirer : le bar est prévenu
const BATTLE_ACK_MS = 15000; // attente de l'accusé d'un ajout Battle ; aucun second envoi
const BATTLE_SETTLE_MS = 1500; // état de la file KaraFun confirmé sur cette durée (trames arrivées en deux temps)
const PULL_LATE_MS = 20000; // un retrait envoyé (renvoyé toutes les 20 s) peut encore aboutir

// Départ de la Battle selon le suivi : sur scène (`playing`), retirée un
// instant de la file de KaraFun avant qu'il annonce sa lecture (`queued` qui
// patiente), ou déjà nommée par KaraFun hors de sa file pendant son chargement
// et son annonce, y compris une Battle montée à la main au bar, sans numéro
// de suivi (relecture du 1er décembre 2026). Pendant ce départ, elle compte
// encore comme en tête de KaraFun pour Spotify et pour le lien des
// téléphones, ce lien y compris KaraFun déconnecté (coupure, redémarrage de
// l'application) : le suivi garde alors son dernier état. Une Battle encore
// dans la file ne part pas : KaraFun nomme aussi le titre de tête qu'il
// annonce ou a chargé, qui attend « Lecture ».
function battleStarting() {
  const state = battleVote.automation;
  if (state?.status === 'playing' || (state?.status === 'queued' && !!state.missingSince)) return true;
  if (!['queued', 'manual', 'failed'].includes(state?.status)) return false;
  const named = bridge?.status?.current || bridge?.status?.songPlaying;
  if (!named || (bridge.queue || []).some(item => String(item.queueId) === String(named.queueId))) return false;
  return (isBattleItem(named) ||
    (state.queueId != null && named.queueId != null && String(named.queueId) === String(state.queueId)));
}

// `reserved` : un passage est déjà annoncé (une priorité du bar l'est) ; une
// Battle en attente d'une place le laisse partir d'abord.
function battleHoldsQueue(reserved = !!sched.reservedNext) {
  const state = battleVote.automation?.status;
  return !!state && !['released', 'resuming'].includes(state) &&
    !(state === 'waiting' && reserved);
}

// Titre normal devant une Battle pas encore lancée (en pause, ou en tête de
// la file de KaraFun, la Battle derrière lui) : « Lecture » et la lecture
// automatique le traitent comme hors Battle (signalé le 30 novembre 2026 : la
// Battle arrivée derrière un titre prévu bloquait sa lecture). Pas pendant le
// départ de la Battle (battleStarting), ni pendant la lecture d'un titre :
// « Lecture » le dit alors (relecture du 1er décembre 2026). Une copie sans
// le mode Battle du titre de la Battle n'en est pas un : le bar la passe en
// mode Battle dans KaraFun ou la retire.
function songBeforeBattle({ current, upcoming }) {
  const state = battleVote.automation;
  if (!state || !['waiting', 'queued', 'manual', 'failed'].includes(state.status) || battleStarting()) return false;
  if (current && /^(playing|play)$/i.test(String(bridge?.status?.state || ''))) return false;
  const item = current || upcoming[0];
  if (!item || isBattleItem(item)) return false;
  return tracked.some(tr => !tr.cancelled && String(tr.queueId) === String(item.queueId)) ||
    Number(item.songId) !== Number(state.songId);
}

// Ce qui retient l'envoi du prochain titre de la file vers KaraFun (sync()),
// en dehors de la file de KaraFun elle-même et des délais, ou null :
// KaraFun déconnecté, nom de la file pas encore accepté (le titre serait
// refusé), message de KaraFun illisible (la file ne voit plus ce
// qu'elle enverrait), relance, vidage, envoi interrompu à vérifier, Battle
// qui garde la file, droit d'ajout retiré par KaraFun, envoi automatique
// coupé (par le bar, après une sauvegarde impossible ou un envoi en échec),
// chansons permises par l'hébergeur toutes prises.
// Le retrait d'un titre chargé pour une priorité (priorityPullCheck) suit la
// même règle avec `reserved` : sans envoi ensuite, KaraFun resterait vide.
// `freed` : places qu'un retrait va rendre (priorityPullCheck).
function sendStop(reserved = !!sched.reservedNext, freed = 0) {
  if (!bridge?.ready) return 'offline';
  // Fin de soirée due (A2) : juste après KaraFun absent, pour qu'aucune autre
  // raison ne la masque, envoi automatique coupé compris.
  if (eveningEndHolds()) return 'evening-end';
  if (bridge.awaitingName) return 'name';
  if (bridge.unreadable) return 'unreadable';
  if (restartOp) return 'restart';
  if (settings.queueClearPending) return 'clear';
  if (recoveredPending) return 'unconfirmed';
  if (songRoom(freed) <= 0) return 'allowance';
  if (battleHoldsQueue(reserved)) return 'battle';
  if (bridge.permissions?.addToQueue === false) return 'refused';
  if (!settings.auto) return persistenceError !== null ? 'save' : 'auto';
  return null;
}

// ---- chansons permises par l'hébergeur (lib/song-allowance.js)
// Chansons que l'application peut encore envoyer ; Infinity sans limite. Celles
// envoyées et pas commencées gardent leur place jusqu'à leur départ ou leur retrait
// (`freed` : celles qu'un retrait va rendre).
const songRoom = (freed = 0) => songAllowance.limited() ? songAllowance.room(songsSent() - freed) : Infinity;
let testsSent = []; // heure des titres d'essai du bar que KaraFun n'a pas encore montrés
let testsSeen = new Set();
function songsSent() {
  const { current, q } = analyze(), battle = battleVote.automation, now = Date.now();
  const counted = stageKey(current) === curKey; // titre sur scène déjà passé par countSongStarted
  const battleSent = !!battle && battle.sentAt != null && ['sending', 'queued', 'failed'].includes(battle.status);
  return tracked.filter(tr => !tr.startedAt).length + (pending ? 1 : 0) + (battleSent ? 1 : 0) +
    q.filter(item => item.singer === TEST_SINGER && !(counted && (item === current || String(item.queueId) === String(current?.queueId)))).length +
    testsSent.filter(at => now - at < 15000).length;
}
function noteTestsSeen(q) {
  if (!testsSent.length) return;
  for (const item of q) {
    const id = String(item.queueId);
    if (item.singer !== TEST_SINGER || testsSeen.has(id)) continue;
    testsSeen.add(id);
    testsSent.shift();
  }
}
// Un titre monte sur scène : il compte s'il vient de l'application. Pas un titre
// ni une Battle ajoutés dans KaraFun, pas la relance d'un titre déjà compté.
function countSongStarted(current) {
  if (!songAllowance.limited()) return;
  const key = countedAs(current, tracked.find(item => isOnStage(item, current)));
  if (key) songAllowance.started(key);
}
// Ce qui reconnaît un titre de l'application dans le compte ; null pour un autre.
function countedAs(item, tr) {
  const id = String(item.queueId ?? ''), battle = battleVote.automation;
  const ours = tr || item.singer === TEST_SINGER ||
    (battle?.sentAt != null && [battle.queueId, battle.plainId, battle.modeTarget].some(sent => sent != null && String(sent) === id));
  return ours ? tr?.sel.song.entryId || `${id}:${item.songId}` : null;
}
// Limite atteinte (soirée fermée, essai fini) alors que le prochain titre est déjà
// dans KaraFun : il y garde sa place et ne part ni seul, ni par « Lecture ».
function allowanceHoldsHead({ upcoming }) {
  const head = upcoming[0];
  if (!head || !songAllowance.limited()) return false;
  const key = countedAs(head, tracked.find(item => String(item.queueId) === String(head.queueId)));
  return !!key && songAllowance.over(key);
}
// Même phrase que le bloc de la page du bar (staff.html, allowanceEnd).
function allowanceRefusal() {
  const { max, left } = songAllowance.view();
  if (left > 0) return 'La dernière chanson d’essai est déjà dans KaraFun. La file est gardée, elle reprend dès que la soirée est ouverte.';
  if (max === 0) return 'La file est gardée. Elle repart dès que la soirée est ouverte.';
  return `${max === 1 ? 'Ta chanson d’essai est passée.' : `Tes ${max} chansons d’essai sont passées.`} La file est gardée, elle reprend dès que la soirée est ouverte.`;
}

// Attente de la fin de soirée (A2, « Rien vers KaraFun tant qu'elle attend ») :
// la seule lecture d'eveningEnd.hold (sendStop, journalOutlook, lecture
// automatique, Battle approuvée).
function eveningEndHolds() { return eveningEnd.hold === true; }

// Envoi automatique : la seule écriture de settings.auto (A2, X1). Rallumé,
// quel qu'en soit le chemin, il lève pour de bon la suspension de la fin de
// soirée automatique (settings.autoClose.autoStopped).
function setAuto(on) {
  settings.auto = !!on;
  if (settings.auto && settings.autoClose?.autoStopped === true) settings.autoClose = { ...settings.autoClose, autoStopped: false };
}

// Raison qui interdit de rallumer l'envoi automatique sans le geste du bar
// (A2, « Reprise de l'envoi »), ou null. Seul l'interrupteur du bar passe outre.
function autoResumeBlocked() {
  if (persistenceError !== null) return 'la sauvegarde est impossible';
  if (recoveredPending) return 'un envoi interrompu est à vérifier dans KaraFun';
  if (bridge?.permissions?.addToQueue === false) return 'KaraFun refuse l’ajout de titres';
  if (settings.autoClose?.autoStopped === true) return 'la fin de soirée automatique l’a suspendu, à réactiver depuis son bandeau';
  return null;
}

// KaraFun a ajouté le titre de la Battle en chanson normale : le mode demandé
// n'existe pas pour ce titre. Soirée du 10 octobre, « Sarà perché ti amo »
// (un duo) : la demande portait le mode « Battle » des titres à une voix,
// alors que sa Battle se fait sur une voix (numéro 2, « Angela Brambati ») ;
// le bar l'a passé en mode Battle dans KaraFun et la Battle a eu lieu. La
// page fait de même, une seule fois, avec le mode tiré des voix du titre.
// Rien n'est retiré de KaraFun d'office : sans mode connu, ou si KaraFun ne
// suit pas, le bar s'en charge et la Battle est reconnue dès qu'il l'a fait.
const battleTitle = () => battleVote.ballot?.selectedSong?.title || 'ce titre';
const plainBattleCopy = title => `KaraFun a ajouté « ${title} » en chanson normale, sans le mode Battle. ` +
  'Passe ce titre en mode Battle dans KaraFun (la page reconnaîtra la Battle), ou retire-le et touche « Ne pas lancer cette fois »';
const plainBattleOnStage = title => `KaraFun a lancé « ${title} » en chanson normale, sans le mode Battle : ` +
  'laisse-le finir ou passe au titre suivant, puis touche « Ne pas lancer cette fois »';
// Échec d'une copie normale : consigne selon qu'elle attend ou passe déjà.
function failPlainBattleCopy(copyId, current, reason = '') {
  const onStage = current && String(current.queueId) === String(copyId);
  const text = (onStage ? plainBattleOnStage : plainBattleCopy)(battleTitle());
  battleVote.updateAutomation('failed', reason ? `${text} (${String(reason).replace(/[.!?\s]+$/, '')})` : text);
}
function switchPlainBattleCopy(copy, current) {
  const state = battleVote.automation;
  const sent = state.sentMod || BATTLE_MOD;
  const mod = copy.battleMod;
  if ((current && String(current.queueId) === String(copy.queueId)) ||
      !mod || (Number(mod.id) === Number(sent.id) && mod.caption === sent.caption)) {
    failPlainBattleCopy(copy.queueId, current);
    return;
  }
  try {
    bridge.setBattleMode(copy.queueId, mod);
  } catch (error) {
    failPlainBattleCopy(copy.queueId, current, error.message);
    return;
  }
  battleVote.noteModeSwitch(copy.queueId, mod);
  sched.note(`KaraFun a ajouté « ${battleTitle()} » sans le mode Battle : la page le passe en mode Battle sur la voix « ${mod.caption} ».`, 'battle');
}
// Réponse de KaraFun au passage en mode Battle : un refus fait échouer tout
// de suite, avec sa raison ; une réponse positive attend la file de KaraFun.
function battleModeAnswer(answer) {
  const state = battleVote.automation;
  if (answer?.ok !== false || state?.status !== 'sending' || state.modeTarget !== String(answer.queueId)) return;
  failPlainBattleCopy(answer.queueId, analyze().current, `KaraFun : ${answer.message}`);
}

// Événements du pont KaraFun que la file suit. Ils tournent hors de
// l'écouteur du WebSocket (setImmediate) : chacun a son filet.
function wireBridge(b) {
  if (report) b.on('refused', type => noteBug(fromKaraFun(type)));
  // État illisible : sync(), juste après, le dit au bar.
  b.on('change', () => { try { noteSeenKaraFun(b); } catch (_) { /* la dernière file lue reste */ } });
  b.on('change', () => setImmediate(safeSync));
  b.on('change', () => shielded('Code KaraFun qui a marché non retenu', noteCodeAnswered));
  b.on('add-options-refused', add => setImmediate(() => shielded('Nouvel envoi sans réglages non traité', () => resendWithoutOptions(add))));
  b.on('battle-mode-answer', answer => setImmediate(() => shielded('Réponse de KaraFun au mode Battle non traitée', () => battleModeAnswer(answer))));
}

// Raison d'une erreur pour le journal, sans rien convertir d'imprévu.
const errorReason = error => (typeof error?.message === 'string' ? error.message : 'erreur inconnue');
// Filet d'une suite d'événement du pont : l'erreur est notée dans le journal
// du serveur au lieu d'arrêter la file.
function shielded(label, run) {
  try { run(); } catch (error) { appLog(`${label} : ${errorReason(error)}`); }
}

// Filet de la synchronisation avec KaraFun lancée en arrière-plan (événements
// du pont, minuterie de 2 s, relance 300 ms après une commande du bar ou
// « Connecter »), et de celle d'un geste dans une requête (syncAfterChange,
// avec les lectures de KaraFun de la route, routeRead) : une valeur imprévue
// qui ferait échouer sync() ne doit jamais arrêter le serveur. Pendant la
// panne, la file ne pilote plus KaraFun. Elle est notée (noteSyncFailure)
// une fois pour le bar et dans le journal du serveur,
// avec l'endroit du code (fichier et ligne, sans le dossier d'installation :
// la première ligne de la pile qui en a, pas une fonction de Node comme
// Number()), puis une ligne par minute au plus ; la synchronisation suivante
// réessaie. Son retour est annoncé au bar, qui pilotait KaraFun à la main, et
// noté dans le journal, après une mise à jour complète seulement : pas quand
// sync() s'arrête tôt (KaraFun pas prêt, mise à jour du serveur en cours), ni
// pendant une alerte « message de KaraFun illisible » ou tant que KaraFun n'a
// pas accepté le nom de la file, où elle ne pilote toujours pas KaraFun
// d'elle-même : il l'est ensuite.
const SYNC_FAILURE_LOG_EVERY_MS = 60000;
let syncFailure = null; // { count, loggedAt } pendant une panne
function safeSync() {
  try {
    sync();
  } catch (error) {
    noteSyncFailure(error);
    return;
  }
  if (syncFailure && bridge?.ready && !commandsHeld() && !serverUpdate.isBusy()) {
    appLog(`Synchronisation avec KaraFun rétablie après ${syncFailure.count} échec${syncFailure.count > 1 ? 's' : ''}.`);
    sched.note('Mise à jour avec KaraFun rétablie : la file pilote de nouveau KaraFun.', 'info');
    syncFailure = null;
  }
}
// Panne de la mise à jour (safeSync), ou de la lecture de KaraFun dans une
// route (routeRead) : notée une fois pour le bar et dans le journal, puis une
// ligne par minute au plus.
function noteSyncFailure(error) {
  const reason = errorReason(error), now = Date.now();
  if (!syncFailure) {
    syncFailure = { count: 1, loggedAt: now };
    noteBug(fromError(error));
    const lines = typeof error?.stack === 'string' ? error.stack.split('\n') : [];
    const where = lines.map(line => /^\s+at .*?([\w.-]+\.js:\d+)/.exec(line)?.[1]).find(Boolean);
    appLog(`Synchronisation avec KaraFun interrompue : ${reason}${where ? ` (${where})` : ''}`);
    sched.note(`La mise à jour avec KaraFun a échoué (${reason}) : la file ne pilote plus KaraFun et réessaie seule. Pilote dans KaraFun en attendant.`, 'error');
  } else {
    syncFailure.count++;
    if (now - syncFailure.loggedAt >= SYNC_FAILURE_LOG_EVERY_MS) {
      syncFailure.loggedAt = now;
      appLog(`Synchronisation avec KaraFun toujours en échec (${syncFailure.count} essais) : ${reason}`);
    }
  }
}

// État de la requête POST en cours (enveloppe des routes), le temps de son
// traitement : { finished }. Une minuterie lancée pendant la requête en
// hérite ; la requête finie, elle ne la couvre plus.
const routeRequest = new AsyncLocalStorage();

// Synchronisation après un geste du bar ou d'un téléphone, dans les routes.
// Le geste est déjà fait quand sync() échoue : pendant la panne qu'absorbe le
// filet (safeSync, même avis au bar, même journal, une ligne par minute au
// plus), la route finit normalement et rend sa réponse, au lieu d'une erreur
// technique qui ferait croire au bar le geste refusé, et le refaire ;
// l'enveloppe compte l'activité et enregistre la soirée comme pour une
// réussite. La file transmet le geste à KaraFun quand la mise à jour
// reprend. Ce que la route relit ensuite de KaraFun passe par routeRead.
// Hors requête (minuteries, essais qui appellent un traitement
// directement), l'erreur remonte, comme avec sync().
function syncAfterChange() {
  const request = routeRequest.getStore();
  if (!request || request.finished) return sync();
  safeSync();
}

// Lecture de l'état de KaraFun dans une route, sous le même filet. La panne
// qui fait échouer sync() fait souvent échouer aussi cette lecture (même état
// de KaraFun) : relue après le geste (avis de titre déjà chanté, lien de la
// Battle, choix Spotify noté), elle refaisait de la route une erreur alors que
// le geste était fait. Dans une requête, la route continue sans elle
// (`fallback`), panne notée comme par safeSync. Une lecture qui décide du
// geste reste nue, faite avant tout changement : la route est alors refusée
// sans rien changer. Hors requête, l'erreur remonte, comme avec
// syncAfterChange.
function routeRead(read, fallback = null) {
  const request = routeRequest.getStore();
  if (!request || request.finished) return read();
  try { return read(); }
  catch (error) { noteSyncFailure(error); return fallback; }
}

function syncBattle({ current, upcoming, q }, now) {
  let state = battleVote.automation;
  const native = [current, ...q].filter(Boolean).find(item => isBattleItem(item) &&
    item.queueId != null && String(item.queueId) !== String(state?.queueId || ''));
  if (!settings.queueClearPending && native && state?.status === 'manual' &&
      Number(native.songId) === state.songId) {
    battleVote.confirmManualAutomation(native.queueId);
    sched.note('KaraFun confirme la Battle manuelle : la fin sera détectée automatiquement.', 'battle');
    state = battleVote.automation;
  } else if (!settings.queueClearPending && native &&
      (!state || state.status === 'released' || state.status === 'manual' ||
        (state.status === 'waiting' && Number(native.songId) !== state.songId))) {
    battleVote.observeExternalBattle(native);
    sched.note('Battle ajoutée dans KaraFun : lancement et reprise du titre suivant réservés au bar.', 'battle');
    state = battleVote.automation;
  }
  if (!state || state.status === 'released') return;
  const matches = q.filter(item => Number(item.songId) === state.songId && isBattleItem(item));
  if (state.status === 'waiting') {
    if (matches.length === 1) {
      battleVote.confirmAutomation(matches[0].queueId);
      sched.note('Battle reconnue dans KaraFun : le bar laisse les téléphones rejoindre avant le départ.', 'battle');
    } else if (matches.length > 1) {
      battleVote.updateAutomation('failed', 'Plusieurs Battles identiques sont dans KaraFun. Vérifie la file.');
    } else if (!state.songId) {
      battleVote.updateAutomation('failed', 'Le vote ne contient pas de titre KaraFun compatible.');
    } else if (settings.auto && !commandsHeld() &&
        (bridge.protocol !== 'kcs' || bridge.raw?.configuration) &&
        !upcoming.length && !pending && !recoveredPending && !settings.queueClearPending &&
        !sched.reservedNext && bridge.permissions?.addToQueue !== false && !closingBlocksStart(current, 0, now) &&
        !eveningEndHolds() && songRoom() > 0) {
      // Le passage suivant déjà garanti garde sa place. Une Battle approuvée
      // attend qu'il ait chanté avant d'occuper la prochaine case libre.
      // Mode Battle que KaraFun donne à ce titre : dans sa file, sinon dans
      // son catalogue (voix d'un duo, voix nommées) ; à défaut « Battle ».
      const mod = bridge.battleModForSong(state.songId, catalogBattleMods.get(state.songId));
      battleVote.beginAutomation(q.map(item => String(item.queueId)), { sentMod: mod });
      try {
        bridge.addBattle(state.songId, current ? 1 : 0, mod);
        sched.note('Titre Battle envoyé à KaraFun : attente de la confirmation du mode Battle.', 'battle');
      } catch (error) {
        battleVote.updateAutomation('failed', error.message);
      }
    }
  } else if (state.status === 'sending' || state.status === 'failed') {
    const fresh = q.filter(item => !state.before.includes(String(item.queueId)) &&
      Number(item.songId) === state.songId);
    const battles = fresh.filter(isBattleItem);
    // Notre ajout sans le mode Battle : même titre, apparu depuis l'envoi, et
    // aucun passage de la file. La trame KCS ne porte pas le nom « Battle
    // collective » (seulement le mode) : le nom ne permettait pas de le
    // reconnaître sur le vrai KaraFun (soirée du 10 octobre).
    const plain = fresh.filter(item => !isBattleItem(item) &&
      !tracked.some(tr => String(tr.queueId) === String(item.queueId)) &&
      !(pending && Number(pending.sel.song.songId) === state.songId));
    if (battles.length === 1) {
      // Confirmée par KaraFun, même après un échec : le bar a pu passer la
      // copie en mode Battle dans KaraFun lui-même.
      battleVote.confirmAutomation(battles[0].queueId);
      sched.note('KaraFun confirme le mode Battle : la pause entre votes commence.', 'battle');
    } else if (battles.length > 1) {
      if (state.status !== 'failed') battleVote.updateAutomation('failed', 'Plusieurs Battles identiques sont apparues dans KaraFun.');
    } else if (state.status === 'sending' && plain.length === 1 && state.modeTarget == null &&
        now - (state.plainId === String(plain[0].queueId) ? state.plainSince : state.sentAt) <= BATTLE_ACK_MS) {
      // Copie attribuée seulement si elle reste sans mode Battle 1,5 s, apparue
      // pendant l'attente de l'accusé (comptée depuis l'ajout ; une copie déjà
      // notée, depuis qu'elle l'a été) : une trame Battle incomplète ou un
      // suivi resté « sending » après une coupure ne compte pas. Message de
      // KaraFun illisible : pas de passage en mode Battle d'après une vue
      // peut-être figée (la trame illisible portait peut-être ce mode).
      if (state.plainId !== String(plain[0].queueId)) battleVote.notePlainCopy(plain[0].queueId);
      else if (now - state.plainSince >= BATTLE_SETTLE_MS && !commandsHeld()) switchPlainBattleCopy(plain[0], current);
    } else if (state.status === 'sending' && now - (state.modeSentAt ?? state.sentAt) > BATTLE_ACK_MS && !bridge.queueUnreadable) {
      // Pas de seconde commande : un accusé tardif pourrait créer un doublon.
      // File de KaraFun illisible : la Battle y est peut-être, l'échec attend
      // une file lisible (comme l'envoi d'un titre, dans sync()).
      if (state.modeTarget != null && plain.some(item => String(item.queueId) === state.modeTarget)) {
        failPlainBattleCopy(state.modeTarget, current);
      } else battleVote.updateAutomation('failed', 'KaraFun n’a pas confirmé l’ajout Battle. Vérifie sa file avant d’agir.');
    }
  } else if (state.status === 'queued' || state.status === 'playing') {
    // « Hors rotation », elle attend encore dans KaraFun, comme un titre.
    const queueHasBattle = q.some(item => String(item.queueId) === state.queueId) || hiddenInKaraFun(state);
    const statusId = bridge.status?.current?.queueId || bridge.status?.songPlaying?.queueId;
    // Battle crue partie que KaraFun garde dans sa file, rien sur scène :
    // l'état « lecture » vu à la fin du titre d'avant n'était qu'une
    // transition (KaraFun garde le titre de tête, qui attend « Lecture » ;
    // soirée du 17 décembre 2026). Confirmé sur BATTLE_SETTLE_MS, elle attend
    // de nouveau le bar, qui la lance depuis sa page.
    const heldBack = state.status === 'playing' && !current && queueHasBattle && !bridge.unreadable;
    if (!heldBack) delete state.heldSince;
    else state.heldSince ??= now;
    if (current && String(current.queueId) === state.queueId && state.status === 'queued') {
      battleVote.updateAutomation('playing');
    } else if (heldBack && now - state.heldSince >= BATTLE_SETTLE_MS) {
      delete state.heldSince;
      battleVote.automationHeldBack();
      sched.note('KaraFun garde la Battle dans sa file sans la lancer : « Lancer la Battle » la lance.', 'battle');
    } else if (bridge.unreadable) {
      // Message de KaraFun illisible : l'état vu peut être figé, et KaraFun
      // retire de sa file la Battle qu'il lance avant de l'annoncer. Rien n'est
      // conclu (ni Battle finie, ni attente de son retour) avant une vue lisible.
      // Sa sortie de la file reste datée : les téléphones gardent le lien
      // « Rejoindre la Battle » (battleStarting).
      if (!queueHasBattle && state.status === 'queued' && !state.missingSince) {
        state.missingSince = now;
        battleVote._changed('automation-missing');
      }
    } else if (!queueHasBattle && String(statusId || '') !== state.queueId) {
      // QueueEvent peut arriver avant StatusEvent. Si le titre prêt disparaît
      // momentanément de la file, patienter avant de conclure qu'il est fini.
      if (state.status === 'queued' && !state.missingSince) {
        state.missingSince = now;
        battleVote._changed('automation-missing');
      } else if (state.status === 'playing' || now - state.missingSince >= BATTLE_SETTLE_MS) {
        battleVote.updateAutomation('after');
        sched.note('Battle terminée : le prochain titre attend le lancement manuel du bar.', 'battle');
      }
    } else if (state.missingSince) {
      state.missingSince = null;
      battleVote._changed('automation-found');
    }
  } else if (state.status === 'after' && current && !isBattleItem(current) && String(current.queueId) !== String(state.queueId) &&
      String(bridge.status?.current?.queueId ?? bridge.status?.songPlaying?.queueId ?? '') === String(current.queueId)) {
    // Titre suivant lancé directement dans KaraFun : la Battle est finie, la
    // file reprend (sinon elle restait retenue et le vote suivant bloqué).
    // KaraFun doit nommer ce titre comme joué : un état « lecture » sans
    // titre (transition) ferait passer le premier de la file pour la scène.
    battleVote.updateAutomation('released');
  } else if (state.status === 'resuming') {
    // Message de KaraFun illisible : pas de « Lecture » d'après une vue
    // peut-être figée ; le bar lance le titre dans KaraFun, ou la reprise
    // attend un message lisible (ou le nom de la file accepté).
    if (current && !isBattleItem(current)) {
      battleVote.updateAutomation('released');
    } else if (!state.resumePlaySentAt && upcoming.length && !current && !commandsHeld() && !allowanceHoldsHead({ upcoming })) {
      const first = upcoming[0];
      if (!isBattleItem(first)) {
        try {
          bridge.play();
          state.resumePlaySentAt = now;
          battleVote._changed('automation-resume-play');
        } catch (error) { sched.note(`Reprise Battle à relancer : ${error.message}`, 'battle'); }
      }
    } else if (state.resumePlaySentAt && !state.resumePlayRetryAt && now - state.resumePlaySentAt >= BATTLE_SETTLE_MS &&
        now - state.resumePlaySentAt <= RESTART_START_TIMEOUT_MS && bridge.status?.kcsState === 3 && upcoming.length &&
        !current && !commandsHeld() && !isBattleItem(upcoming[0]) && !allowanceHoldsHead({ upcoming })) {
      // « Lecture » arrivée pendant le chargement du titre : KaraFun l'ignore
      // et garde le titre chargé, en pause (état 3, vu le 25 décembre 2026).
      // Le bar a déjà donné son accord : elle repart, une seule fois, et jamais
      // longtemps après son geste (titre resté là, application relancée).
      try {
        bridge.play();
        state.resumePlayRetryAt = now;
        battleVote._changed('automation-resume-play');
      } catch (error) { sched.note(`Reprise Battle à relancer : ${error.message}`, 'battle'); }
    }
  }
}

// ------------------------------------------------------------------ relancer depuis le début
// La télécommande KaraFun n'a pas de commande vérifiée pour revenir au début
// d'un titre. La relance utilise donc les commandes déjà employées par la
// file : une copie du titre est ajoutée juste après lui, puis « Suivant » la
// fait jouer. Le passage n'est ni terminé ni compté deux fois : son suivi
// passe à la copie. Si KaraFun ne place pas la copie juste après le titre en
// cours, ou si la relance échoue ensuite, la copie est retirée et le titre
// en cours garde son suivi.
const RESTART_ADD_TIMEOUT_MS = 15000;    // délai pour voir la copie dans KaraFun
const RESTART_PLAY_NUDGE_MS = 2500;      // « Lecture » si KaraFun reste à l'arrêt après Suivant
const RESTART_START_TIMEOUT_MS = 20000;  // délai pour voir la copie sur scène
const RESTART_SWEEP_MS = 60000;          // copie tardive retirée pendant ce délai
let lastRestartCopy = null;
let restartSweep = null; // { songId, singer, before, until } : copies tardives à retirer
let restartAwaitingPlay = null; // copie prête après une relance inachevée : { copyQueueId, title }

// Titre suivi pas encore joué : jamais commencé, ou copie d'une relance ⏮
// restée prête à jouer après un départ manqué (`awaitingPlay`, gardé avec le
// suivi dans la sauvegarde de la soirée) : son suivi garde le début du titre
// relancé. « Vider toutes les chansons », « Parti », « Table partie » et
// « Supprimer toutes les tables » retirent cette copie comme un titre à venir.
// Pendant la relance elle-même, la copie reste : c'est le titre en cours qui
// continue. Elle porte déjà son repère (syncRestart), pour qu'un arrêt brutal
// du serveur pendant la relance, qui oublie la relance, la laisse prête.
function notYetPlayed(tr) {
  if (restartOp?.copyQueueId != null && String(tr.queueId) === restartOp.copyQueueId) return false;
  return !tr.startedAt || tr.awaitingPlay === true;
}

// Copie d'une relance ⏮ pas encore vue jouer : prête après un départ manqué,
// ou celle de la relance en cours. Elle garde le début du titre relancé
// (`startedAt`) sans avoir commencé : ni verdict ni rattrapage d'après lui.
function restartCopyPending(tr) {
  return tr.awaitingPlay === true || (restartOp?.copyQueueId != null && String(tr.queueId) === restartOp.copyQueueId);
}

// Fin de la pause de l'alerte d'un message illisible (`pausedAt`) : les délais
// de la relance reprennent là où ils en étaient. À la première vue lisible
// (syncRestart), ou quand KaraFun est perdu (sync) : la pause ne gèle pas ⏮
// et la mise à jour du serveur jusqu'à son retour.
function resumeRestartDeadlines(now) {
  if (restartOp?.pausedAt != null) {
    restartOp.at += now - restartOp.pausedAt;
    delete restartOp.pausedAt;
  }
  if (restartSweep?.pausedAt != null) {
    restartSweep.until += now - restartSweep.pausedAt;
    delete restartSweep.pausedAt;
  }
}

// Fin du retrait des copies tardives encore à venir, sinon null. La pause de
// l'alerte d'un message illisible (`pausedAt`, syncRestart) y compte déjà :
// syncRestart ne la reporte qu'à son passage suivant, et ⏮ ou la page du bar
// peuvent la lire avant.
function restartSweepUntil(now = Date.now()) {
  const sweep = restartSweep;
  if (!sweep) return null;
  const until = sweep.until + (sweep.pausedAt != null ? Math.max(0, now - sweep.pausedAt) : 0);
  return now <= until ? until : null;
}

function startRestart() {
  if (!bridge?.ready) throw new Error('KaraFun est déconnecté. Reconnecte-le avant de relancer le titre.');
  // Message de KaraFun illisible : la copie ne se verrait peut-être pas dans
  // une file figée, et la relance conclurait à tort que rien n'a été passé.
  if (bridge.unreadable) throw new Error('Un message de KaraFun est illisible : relance le titre depuis KaraFun.');
  if (restartOp) throw new Error('La relance du titre est déjà en cours.');
  // Une copie d'un essai raté peut encore arriver : impossible de la
  // distinguer d'une nouvelle copie du même titre.
  const sweepUntil = restartSweepUntil();
  if (sweepUntil !== null) {
    throw new Error(`La relance précédente vient d’échouer : vérifie la file de KaraFun. Nouvel essai possible dans ${Math.ceil((sweepUntil - Date.now()) / 1000)} s, ou utilise le bouton de KaraFun.`);
  }
  restartSweep = null; // délai écoulé : la nouvelle copie ne doit pas être prise pour une copie tardive
  if (pending) throw new Error('Un titre est en cours d’envoi à KaraFun. Réessaie dans un instant.');
  const { current, q } = analyze();
  if (!current) throw new Error('Aucun titre en cours à relancer.');
  if (isBattleItem(current)) throw new Error('Une Battle se relance depuis KaraFun.');
  const songId = Number(current.songId);
  if (!Number.isSafeInteger(songId) || songId <= 0) {
    throw new Error('KaraFun ne donne pas l’identifiant de ce titre : relance-le depuis KaraFun.');
  }
  const tr = tracked.find(item => isOnStage(item, current));
  // Titre suivi : le nom recalculé (prénom seul pour un soliste), sous lequel
  // la copie est aussi reconnue. Ligne non suivie : le nom vu dans KaraFun,
  // sans le groupe individuel, comme la carte Scène l'affiche.
  const singer = tr ? shownLabel(tr.sel) : withoutSoloGroup(String(current.singer || ''));
  // Le titre en cours compte parmi les titres d'avant la copie, même absent de
  // la file reçue : vu ensuite sur scène hors de la file, il ne passe pas pour
  // sa propre copie (syncRestart), et le retrait des copies tardives l'épargne.
  const before = q.map(item => String(item.queueId));
  if (current.queueId != null && !before.includes(String(current.queueId))) before.push(String(current.queueId));
  restartOp = { songId, singer, title: tr?.sel.song.title || current.title || 'le titre',
    before, at: Date.now(), phase: 'adding',
    originalQueueId: current.queueId, trackedQueueId: tr ? tr.queueId : null };
  // La copie garde les réglages du titre (ceux de la file, sinon l'état en
  // direct d'un titre ajouté dans KaraFun).
  // Pistes vocales du titre connues : volumes seulement pour celles-là.
  const songSettings = tr ? tr.sel.song.settings || null : settingsFromLive(liveFromStatus(bridge.status), songDefaults());
  const tracksAvailable = liveFromStatus(bridge.status)?.tracks || songTracksOf(current);
  try { restartOp.sentSettings = bridge.add(songId, singer, 1, songSettings, { tracksAvailable }) || null; }
  catch (error) { restartOp = null; throw error; }
  sched.note(`Le bar relance « ${restartOp.title} » depuis le début.`, 'stage');
}

const restartCopies = (op, q) => q.filter(item => !op.before.includes(String(item.queueId)) &&
  Number(item.songId) === op.songId && String(item.singer || '') === op.singer &&
  !tracked.some(tr => String(tr.queueId) === String(item.queueId)));

// Copie arrivée après l'abandon de la relance : elle rejouerait le titre.
function sweepRestartCopies({ current, q }, now) {
  const sweep = restartSweep;
  if (!sweep) return;
  if (now > sweep.until) { restartSweep = null; return; }
  for (const copy of restartCopies(sweep, q)) {
    if (String(current?.queueId) === String(copy.queueId)) continue; // déjà sur scène : ne pas couper
    sweep.before.push(String(copy.queueId));
    try {
      bridge.remove(copy.queueId).then(answer => sched.note(`Copie tardive de « ${sweep.title} » ${answer.ok ? 'retirée de KaraFun.' : `: ${answer.message}`}`,
        answer.ok ? 'stage' : 'error'));
    }
    catch (error) { appLog(`Retrait KaraFun en attente : ${error.message}`); sweep.before.pop(); }
  }
}

// Personne partie de la soirée : marquée partie, ou retirée avec sa table ou
// la remise à zéro.
const personGone = id => !sched.people.get(id) || !!sched.people.get(id).withdrawnAt;

// Copie d'une relance ⏮ restée prête (`awaitingPlay`) alors que des gestes du
// bar l'ont laissée pendant la relance (c'était le titre en cours qui
// continuait), ou reprise après un arrêt brutal du serveur qui a oublié la
// relance : réglée comme à l'échec de la relance (abandonRestart). Vidage en
// attente ou auteur parti : elle part comme un titre à venir, et les invités
// restés apprennent l'annulation du duo ; invités partis : ils la quittent,
// leur passage chanté gardé (leaveSentDuet `started`).
function settleReadyCopy(tr) {
  const title = tr.sel.song.title;
  const left = personGone(tr.sel.ids[0]);
  if (settings.queueClearPending || left) {
    tr.cancelled = true;
    tr.removeRequestedAt = 0;
    const guests = left ? tr.sel.ids.slice(1).filter(id => !personGone(id)) : [];
    const ownerName = left ? sched.people.get(tr.sel.ids[0])?.name || tr.sel.names?.[0] || '' : '';
    for (const gid of guests) sched.notify(gid, 'duoCancelled', { name: ownerName, title });
    sched.note(settings.queueClearPending ? `La copie prête de « ${title} » part avec le vidage de la file.` :
      !guests.length ? `La copie prête de « ${title} » sort de KaraFun : ses chanteurs sont partis.` :
      `La copie prête de « ${title} » sort de KaraFun : ${ownerName ? `${ownerName} n’est plus là, ` : ''}le duo est annulé.`, 'staff');
    return;
  }
  for (const gid of tr.sel.ids.slice(1).filter(personGone)) sched.leaveSentDuet(tr.sel, gid, { by: 'staff', started: true });
}

function abandonRestart(op, { current, upcoming, q }, message, now) {
  restartOp = null;
  const copyId = op.copyQueueId;
  // Le titre relancé continue s'il est encore dans la file, ou sur scène même
  // absent de la file reçue (KaraFun envoie sa file et son état séparément) :
  // sinon le bar le croyait remplacé par un autre.
  const originalLive = (current?.queueId != null && String(current.queueId) === String(op.originalQueueId)) ||
    q.some(item => String(item.queueId) === String(op.originalQueueId));
  if (copyId && !originalLive && !current && String(upcoming[0]?.queueId) === copyId) {
    const tr = tracked.find(item => String(item.queueId) === copyId);
    // Vidage demandé pendant la relance, ou auteur du titre parti entre-temps
    // (« Parti », « Table partie », remise à zéro, qui laissent la copie d'une
    // relance en cours) : la copie, désormais à venir, part comme un titre à
    // venir (son retrait part à la synchronisation suivante). Comme pour un
    // titre à venir (removeLeaversTracks), le départ de l'auteur d'un duo
    // l'annule, et ses invités restés l'apprennent. Sinon la copie, restée
    // prête, ne partait plus : le départ suivant d'un invité la laisse dans
    // KaraFun au nom de son auteur (keepSentDuosOfLeavers).
    const left = !!tr && personGone(tr.sel.ids[0]);
    if (settings.queueClearPending || left) {
      // Comme la copie prête (plus bas), elle garde son repère de copie pas
      // encore jouée (`awaitingPlay`, posé quand le suivi lui est passé) : si
      // KaraFun la lance quand même, elle continue, et sa durée repart de son
      // lancement (sync).
      if (tr) { tr.cancelled = true; tr.removeRequestedAt = 0; }
      const guests = left ? tr.sel.ids.slice(1).filter(id => !personGone(id)) : [];
      const ownerName = left ? sched.people.get(tr.sel.ids[0])?.name || tr.sel.names?.[0] || '' : '';
      for (const gid of guests) sched.notify(gid, 'duoCancelled', { name: ownerName, title: tr.sel.song.title });
      sched.note(`${message} ${settings.queueClearPending ? 'La copie du titre part avec le vidage de la file.' :
        !guests.length ? 'La copie du titre sort de KaraFun : ses chanteurs sont partis.' :
        `La copie du titre sort de KaraFun : ${ownerName ? `${ownerName} n’est plus là, ` : ''}le duo est annulé.`}`, 'error');
      return;
    }
    // Suivant a bien retiré le titre : la copie prête à jouer garde le suivi,
    // et sa durée repartira de son lancement. Son repère (`awaitingPlay`) est
    // gardé avec le suivi : un redémarrage ne la fait pas passer pour jouée.
    // Une version plus ancienne l'ignorerait et prendrait la copie pour un
    // titre déjà joué (gardée par la remise à zéro, son attente comptée comme
    // la durée d'une chanson) : le retour vers elle pendant une soirée est
    // refusé (FULL_RESTORE_SINCE, night-state.js).
    if (tr) tr.awaitingPlay = true;
    restartAwaitingPlay = { copyQueueId: copyId, title: op.title };
    sched.note(`${message} La copie du titre est prête : lance la lecture dans KaraFun.`, 'error');
    return;
  }
  if (copyId) {
    const tr = tracked.find(item => String(item.queueId) === copyId);
    // Le suivi revient au titre relancé, déjà commencé : plus une copie à jouer.
    if (tr && op.trackedQueueId != null) { tr.queueId = op.trackedQueueId; delete tr.awaitingPlay; }
    if (lastRestartCopy === copyId) lastRestartCopy = null;
  }
  // La copie (même tardive) ne doit jamais rejouer le titre après lui.
  restartSweep = { songId: op.songId, singer: op.singer, title: op.title,
    before: op.before.filter(id => id !== copyId), until: now + RESTART_SWEEP_MS };
  sweepRestartCopies({ current, q }, now);
  sched.note(`${message} ${originalLive ? 'Le titre en cours continue.' : current ?
    'Un autre titre joue maintenant : vérifie la file de KaraFun.' : 'Vérifie la file de KaraFun.'}`, 'error');
}

// Copie de la relance vue sur scène : la relance a réussi.
function concludeRestart(op, now, alertJustEnded) {
  const tr = tracked.find(item => String(item.queueId) === op.copyQueueId);
  if (tr) {
    tr.startedAt = now; // la durée mesurée repart de la relance
    delete tr.awaitingPlay; // copie jouée
    // Lancée pendant l'alerte d'un message illisible, vue à sa fin : en pleine
    // chanson, rien n'y est rattrapé (catchUpSongSettings).
    if (alertJustEnded) tr.liveChecked = String(tr.queueId);
  }
  restartOp = null;
  sched.note(`« ${op.title} » repart du début.`, 'stage');
}

function syncRestart({ current, upcoming, q }, now, alertJustEnded = false) {
  // Message de KaraFun illisible : relance en cours et retrait des copies
  // tardives en pause, sans commande ni conclusion, leurs délais avec eux.
  // KaraFun a pu ajouter la copie sans qu'elle se voie dans une file figée :
  // « rien n'a été passé » serait faux, et la copie retirée à tort. Chaque
  // délai garde sa propre pause (`pausedAt`) : une relance demandée après
  // l'alerte, avant ce passage, n'a pas été en pause. Seule conclusion
  // pendant l'alerte : la copie déjà vue sur scène, que seul KaraFun a pu y
  // mettre (état lisible pendant l'alerte de la file seule, ou état figé sur
  // elle). Conclue après l'alerte, la copie finie entre-temps passait pour une
  // relance ratée.
  if (bridge.unreadable) {
    if (restartOp?.copyQueueId != null && String(current?.queueId) === restartOp.copyQueueId) concludeRestart(restartOp, now, false);
    // `alertPaused` : repère de l'alerte elle-même, que la reprise des délais
    // (resumeRestartDeadlines, aussi à une coupure de KaraFun) n'efface pas.
    if (restartOp) { restartOp.pausedAt ??= now; restartOp.alertPaused = true; }
    if (restartSweep) restartSweep.pausedAt ??= now;
    return;
  }
  // Première vue lisible après l'alerte, même si une coupure de KaraFun en a
  // déjà repris les délais (« Reconnecter », perte) : le titre relancé a-t-il
  // fini pendant elle, sorti de la file de KaraFun et de la scène (le KaraFun
  // du bar ne liste pas toujours dans sa file le titre qu'il joue, surtout
  // juste après « Suivant » ou « Lecture ») ? Décidé à cette vue, pas plus
  // tard : fini après l'alerte, le titre laisse la relance comme sans elle.
  if (restartOp?.alertPaused) {
    const id = String(restartOp.originalQueueId);
    const statusId = (bridge.status?.current || bridge.status?.songPlaying || {}).queueId;
    restartOp.endedDuringAlert = !q.some(item => String(item.queueId) === id) &&
      String(current?.queueId) !== id && String(statusId) !== id;
    delete restartOp.alertPaused;
  }
  resumeRestartDeadlines(now);
  sweepRestartCopies({ current, q }, now);
  const waiting = restartAwaitingPlay;
  if (waiting) {
    const live = String(current?.queueId) === waiting.copyQueueId;
    // Copie suivie lancée : la boucle de sync la compte (`awaitingPlay`), même
    // après un redémarrage. Une copie non suivie est seulement annoncée ici.
    if (live && !tracked.some(item => String(item.queueId) === waiting.copyQueueId)) {
      sched.note(`« ${waiting.title} » repart du début.`, 'stage');
    }
    if (live || !q.some(item => String(item.queueId) === waiting.copyQueueId)) restartAwaitingPlay = null;
  }
  const op = restartOp;
  if (!op) return;
  const state = { current, upcoming, q };
  const playing = copyId => String(current?.queueId) === copyId;
  if (op.phase === 'adding') {
    // Le titre a pu finir seul pendant l'ajout : la copie joue déjà, même
    // absente de la dernière file reçue (KaraFun envoie sa file et son état
    // séparément ; pendant l'alerte d'une file illisible, la file vue est
    // figée) : vue sur scène, elle compte.
    const outOfQueue = !!current && !q.some(item => String(item.queueId) === String(current.queueId));
    const copies = restartCopies(op, outOfQueue ? [...q, current] : q);
    const started = copies.find(copy => playing(String(copy.queueId)));
    // Le titre a quitté la file mais KaraFun l'annonce encore en lecture :
    // attendre son état suivant avant de choisir entre Lecture et Suivant, au
    // plus le délai de l'ajout (une file qui ne le liste jamais ne retient pas
    // la relance tout le titre).
    if ((outOfQueue && !started) || !copies.length) {
      if (now - op.at > RESTART_ADD_TIMEOUT_MS) abandonRestart(op, state, 'KaraFun n’a pas confirmé la relance du titre : rien n’a été passé.', now);
      return;
    }
    const copy = started || copies[0];
    // Un autre titre sur scène (lancé dans KaraFun pendant l'alerte d'un
    // message illisible, où le bar pilote KaraFun) : « Suivant » le couperait,
    // et le suivi du titre relancé passerait à la copie. La relance ne porte
    // que sur le titre demandé, encore en cours, ou sur une scène libre ;
    // annulée, sa copie est retirée (sweepRestartCopies).
    if (!started && current && String(current.queueId) !== String(op.originalQueueId)) {
      abandonRestart(op, state, 'Le titre a changé dans KaraFun pendant la relance : relance annulée.', now);
      return;
    }
    // Titre relancé fini pendant l'alerte, ni sa copie ni un autre titre sur
    // scène : KaraFun s'est arrêté après lui. Le KaraFun du bar annonce alors le
    // titre suivant (état 1 de KCS), le charge (état 2), puis attend « Lecture »
    // (état 3) : la copie en tête, « Lecture » rejouerait tout le titre, des
    // minutes après sa fin. La relance est annulée, et sa copie retirée. Pendant
    // un chargement (`loadWait`), elle attend l'état suivant, au plus
    // RESTART_START_TIMEOUT_MS, et le passage du titre avec elle (boucle des
    // titres suivis, dans sync) : la copie a pu être lancée dans KaraFun pendant
    // l'alerte, où le bar le pilote, et la relance conclut quand elle se voit sur
    // scène. Sans alerte, ce cas reste la relance (plus bas).
    if (!started && !current && op.endedDuringAlert) {
      op.loadWait = bridge.status?.kcsState === 2 && now - op.at <= RESTART_START_TIMEOUT_MS;
      if (op.loadWait) return;
      abandonRestart(op, state, 'Le titre est fini pendant l’alerte de KaraFun : relance annulée.', now);
      return;
    }
    if (!started && (copies.length > 1 || String(upcoming[0]?.queueId) !== String(copy.queueId))) {
      // Sans place juste après le titre en cours, « Suivant » lancerait un autre titre.
      abandonRestart(op, state, 'KaraFun n’a pas placé la copie juste après le titre en cours : relance annulée. Utilise le bouton de KaraFun.', now);
      return;
    }
    const tr = op.trackedQueueId != null && tracked.find(item => String(item.queueId) === String(op.trackedQueueId));
    if (tr) {
      tr.queueId = copy.queueId;
      // Copie pas encore jouée (notYetPlayed l'ignore pendant la relance) :
      // repère gardé avec le suivi dans la sauvegarde. Après un arrêt brutal
      // du serveur, la relance oubliée, la copie est une copie prête : lancée,
      // elle repart du début (sync) ; les gestes du bar la retirent.
      tr.awaitingPlay = true;
      // Nouvel élément de KaraFun : ses réglages sont ceux envoyés avec la copie.
      if (op.sentSettings) tr.sentSettings = op.sentSettings;
      else delete tr.sentSettings;
    }
    op.copyQueueId = String(copy.queueId);
    lastRestartCopy = op.copyQueueId;
    op.phase = 'skipping';
    op.at = now;
    if (!started && !current) {
      // Le titre a fini seul et KaraFun attend : la copie est en tête, il
      // suffit de la lancer (« Suivant » risquerait de la passer).
      try { bridge.play(); op.playSentAt = now; } catch (_) { /* nouvel essai plus bas */ }
    } else if (!started) {
      try { bridge.next(); }
      catch (error) { abandonRestart(op, state, `Relance interrompue : ${error.message}.`, now); return; }
    }
  }
  if (playing(op.copyQueueId)) {
    concludeRestart(op, now, alertJustEnded);
    return;
  }
  // Après « Suivant », un autre titre sur scène (lancé dans KaraFun pendant
  // l'alerte) : comme pendant l'ajout, la relance est annulée et sa copie
  // retirée ; « Lecture » la rejouerait après lui.
  if (current && String(current.queueId) !== String(op.originalQueueId)) {
    abandonRestart(op, state, 'Le titre a changé dans KaraFun pendant la relance : relance annulée.', now);
    return;
  }
  if (!current && String(upcoming[0]?.queueId) === op.copyQueueId && !op.playSentAt && now - op.at > RESTART_PLAY_NUDGE_MS) {
    try { bridge.play(); op.playSentAt = now; } catch (_) { /* nouvel essai au prochain passage */ }
  }
  if (now - op.at > RESTART_START_TIMEOUT_MS) abandonRestart(op, state, 'La relance n’a pas démarré.', now);
}

// ------------------------------------------------------------------ réglages de titre
// Tonalité, tempo, voix guide et chœurs (song-settings.js). Le réglage est un
// champ de l'entrée du titre : il part avec elle dans les options d'ajout,
// remplace les options du titre déjà chargé dans KaraFun
// (SetQueueItemOptionsRequest), puis il est rattrapé une seule fois au début
// du titre si KaraFun ne l'a pas appliqué (Pitch, Tempo, TrackVolume). Ce que
// le titre ne règle pas revient alors à sa valeur neutre : rien ne passe
// d'un titre au suivant.
const songRanges = () => rangesFrom(bridge?.raw?.configuration);
// Valeurs par défaut de ce KaraFun (chœurs à 53 au bar), relevées par le pont.
const songDefaults = () => bridge?.songSettingsDefaults?.() || { ...SONG_DEFAULTS };
const kfItemOf = tr => bridge?.queue?.find(item => String(item.queueId) === String(tr.queueId)) || null;
// Chaque titre est isolé du précédent : à son chargement, la file vise les
// valeurs neutres (song-settings.js, neutralTarget), complétées par ses
// réglages. `loadedLive` : dernier état vu du titre chargé ; `previousLoaded` :
// celui du titre d'avant (ses chœurs décident s'ils sont remis par défaut).
let loadedLive = null, previousLoaded = null;
// Numéro de l'état de KaraFun : il change à chaque nouvel état reçu
// (StatusEvent), pour savoir si KaraFun a parlé depuis une demande.
let statusSeen = null, statusNumber = 0;
function statusSeq() {
  const status = bridge?.status || null;
  if (status !== statusSeen) { statusSeen = status; statusNumber++; }
  return statusNumber;
}
// Titre que KaraFun a vraiment chargé : état 3 (prêt, avant « Lecture »),
// 4 (lecture) ou 5 (pause) de la télécommande KCS. À l'état 1, KaraFun
// annonce déjà le titre suivant sans l'avoir chargé (pistes vides, ou celles
// d'un autre titre) ; à l'état 2, il le charge encore : leurs valeurs ne
// disent rien des réglages appliqués. Sans numéro d'état (ancienne
// télécommande), seule la lecture compte.
function loadedQueueId() {
  const status = bridge?.status;
  const item = status?.current || status?.songPlaying;
  if (item?.queueId == null) return null;
  const loaded = Number.isInteger(status.kcsState) ? [3, 4, 5].includes(status.kcsState)
    : /^(playing|paused)$/.test(String(status.state || ''));
  const voices = songTracksOf(item);
  if (!loaded || (voices?.length && !(Array.isArray(status.tracks) && status.tracks.length))) return null;
  return String(item.queueId);
}
function songSettingsError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// Titre `entryId` encore à venir : chargé dans KaraFun sans avoir commencé,
// en cours d'envoi, ou dans la liste de son chanteur. `started` : refus si
// le titre a déjà commencé. `ids` : auteur du titre puis partenaire de duo.
function songSettingsTarget(entryId, started) {
  const key = String(entryId || '');
  const missing = () => songSettingsError('Ce titre n’est plus prévu : il a peut-être déjà été chanté ou retiré.', 'NO_SONG');
  if (!key) throw missing();
  const { current } = analyze();
  const tr = tracked.find(item => item.sel.song?.entryId === key && !item.cancelled);
  if (tr) {
    // Copie prête d'une relance ⏮ : pas encore jouée (notYetPlayed), réglable
    // comme un titre chargé, bien qu'elle garde le début du titre relancé.
    if (!notYetPlayed(tr) || isOnStage(tr, current)) throw songSettingsError(started, 'SONG_STARTED');
    if (tr.pulled || tr.absent) throw new Error('Ce titre est en train de sortir de KaraFun. Réessaie dans un instant.');
    return { where: 'karafun', ids: tr.sel.ids, song: tr.sel.song, tr };
  }
  if (pending && !pending.cancelled && pending.sel.song.entryId === key) {
    // Après une reprise sur disque, l'envoi garde sa propre copie du titre.
    const owner = sched.people.get(pending.sel.ids[0]);
    const listed = owner && sched.songsOf(owner).find(song => song.entryId === key);
    return { where: 'sending', ids: pending.sel.ids, song: pending.sel.song,
      copies: listed && listed !== pending.sel.song ? [listed] : [] };
  }
  for (const owner of sched.people.values()) {
    const song = sched.songsOf(owner).find(item => item.entryId === key);
    if (song) return { where: 'list', ids: [owner.id, ...(song.duet?.partnerId ? [song.duet.partnerId] : [])], song };
  }
  throw missing();
}

// Réglages reçus d'une page : sans la clé `guideVoices` (page gardée en cache
// d'avant les voix guides par voix), les autres voix guides du titre restent ;
// sur un duo (`target.ids`), la voix 2 suit toujours la voix guide, comme sur
// ces pages (et comme à la reprise d'une ancienne sauvegarde, legacyDuoVoice) :
// sans voix guide (remise par défaut), plus de voix 2.
// Les pages actuelles envoient toujours la clé ({} quand il n'y en a plus).
function songSettingsInput(input, { song, ids }) {
  if (input != null && (typeof input !== 'object' || Array.isArray(input) || 'guideVoices' in input)) return input;
  const voices = { ...song?.settings?.guideVoices };
  if (ids?.length > 1) {
    delete voices[TRACK.LEAD_B];
    if (input?.guide != null) voices[TRACK.LEAD_B] = input.guide;
  }
  if (!Object.keys(voices).length) return input;
  return { ...(input || {}), guideVoices: voices };
}

// Enregistre les réglages sur le titre, puis les applique selon où il en est.
// Rend 'list' (au prochain envoi), 'sending' (dès l'accusé de KaraFun),
// 'karafun' (envoyés), 'start' (au début du titre, ou au retour de KaraFun)
// ou 'unreadable' : message de KaraFun illisible ou nom de la file refusé
// (commandsHeld), titre déjà dans KaraFun ou en cours d'envoi. Ils ne partent
// alors qu'à la fin de l'alerte, si le titre n'a pas commencé ; lancé pendant
// l'alerte, il n'est pas rattrapé (catchUpSongSettings) : le téléphone renvoie
// au bar, qui le règle dans KaraFun.
function applySongSettings(target, values, fields) {
  sched.setSongSettings(target.song, values);
  for (const copy of target.copies || []) sched.setSongSettings(copy, values);
  const held = !!bridge?.ready && commandsHeld(); // comme pushQueueItemSettings
  let applied = 'list';
  if (target.where === 'sending') { pending.settingsChanged = true; applied = held ? 'unreadable' : 'sending'; }
  else if (target.where === 'karafun') {
    target.tr.settingsDirty = true;
    delete target.tr.liveChecked; // déjà chargé par KaraFun : rattrapage refait si besoin
    applied = pushQueueItemSettings(target.tr) ? 'karafun' : held ? 'unreadable' : 'start';
  }
  journalEvent('song.settings', { ...fields, personId: target.ids[0], entryId: target.song.entryId, where: target.where, settings: values });
  return applied;
}

// Titre déjà chargé dans KaraFun : ses options y sont remplacées, avec le nom
// que KaraFun affiche (la file reconnaît ses titres par lui) et son mode.
// false : envoi en attente du retour de KaraFun, ou droit « Gérer la file
// d'attente » refusé (le rattrapage au début du titre prendra le relais).
// Envoyées : le rattrapage attend un état de KaraFun reçu depuis
// (`statusAtOptions`), car KaraFun a pu les appliquer au titre chargé.
// Message de KaraFun illisible : en attente aussi (`settingsDirty` gardé),
// jusqu'à la première vue lisible, si le titre n'a pas commencé ; tirées
// d'une file figée, ses options écraseraient ce que le bar règle dans KaraFun.
// Nom de la file pas encore accepté : en attente de même.
function pushQueueItemSettings(tr) {
  const item = bridge?.ready && !commandsHeld() ? kfItemOf(tr) : null;
  if (!item) return false;
  tr.settingsDirty = false;
  if (bridge.permissions?.manageQueue === false) return false;
  try {
    const sent = bridge.setQueueItemOptions(tr.queueId, { singer: item.singer || tr.sel.label, mod: item.options?.mod || null,
      settings: tr.sel.song.settings || null, sent: tr.sentSettings || null, current: item.options || null,
      tracksAvailable: songTracksOf(item) });
    if (sent) tr.sentSettings = sent;
    tr.statusAtOptions = statusSeq();
    return true;
  } catch (error) {
    appLog(`Réglages de « ${tr.sel.song.title} » non envoyés à KaraFun : ${error.message}`);
    return false;
  }
}

// Titre chargé ou sur scène : ce que KaraFun n'a pas appliqué (options
// d'ajout ou du titre ignorées) est envoyé une seule fois, pour ce titre de
// KaraFun, ainsi que les valeurs neutres de ce que le titre ne règle pas
// (un KaraFun peut garder celles du titre précédent). Un réglage en direct
// fait ensuite n'est pas « rattrapé » une seconde fois. Message de KaraFun
// illisible : rien n'est rattrapé ni remis à ce titre pendant l'alerte. Vu
// sur scène pendant elle, ou pour la première fois à sa fin (alertJustEnded,
// sync), il ne l'est pas non plus après elle, en pleine chanson : ses options
// vues peuvent être figées, et le bar le règle dans KaraFun (un réglage fait
// pendant l'alerte répond « pas encore envoyé », applySongSettings).
// Seulement chargé, il l'est à la fin de l'alerte, avant la musique, comme une
// copie de relance ⏮ pas encore lancée (restartCopyPending), qui garde le début
// du titre relancé. De même pendant un conflit de nom (commandsHeld).
function catchUpSongSettings(tr) {
  const mark = String(tr.queueId);
  if (tr.liveChecked === mark) return;
  if (commandsHeld()) {
    if (tr.startedAt && !restartCopyPending(tr)) tr.liveChecked = mark;
    return;
  }
  // Options du titre tout juste envoyées : comparer à un état reçu depuis,
  // au plus tard celui de la lecture. Refusées par KaraFun : sans attendre.
  if (tr.statusAtOptions != null) {
    if (tr.statusAtOptions === statusSeq() && bridge.settingsSupport?.queueItemOptions !== 'refused') return;
    delete tr.statusAtOptions;
  }
  const live = liveFromStatus(bridge.status);
  if (live?.queueId != null && String(live.queueId) !== mark) return; // état de KaraFun pas encore à jour
  tr.liveChecked = mark;
  // Valeurs neutres complétées par les options du titre dans KaraFun : une
  // tonalité réglée par le bar dans KaraFun même est gardée (comme pour un
  // titre ajouté directement dans KaraFun). Les réglages du titre priment.
  // Titre vu pour la première fois déjà en lecture (application redémarrée,
  // télécommande reconnectée) : ses seuls réglages, jamais de valeur neutre
  // en pleine chanson. Battle : voir checkUntrackedSettings.
  const item = kfItemOf(tr);
  const neutral = !isBattleItem(item) && seenLoadingLive(mark) ? startNeutral(mark, item?.options || null) : null;
  const commands = catchUpCommands({ settings: tr.sel.song.settings || null, sent: tr.sentSettings || null, live,
    tracksAvailable: live?.tracks || songTracksOf(item), ranges: songRanges(), defaults: songDefaults(), neutral });
  applyStartCommands(commands, live, { title: tr.sel.song.title, entryId: tr.sel.song.entryId || null, queueId: tr.queueId });
}

// Chanson d'un titre de KaraFun (titre ou quiz) : compare deux états du même numéro.
const loadedSongOf = item => String(item?.songId ?? item?.quizId ?? item?.title ?? '');

// Dernier état vu du titre chargé ; le précédent est gardé au changement.
// true : ce titre vient d'être chargé (premier état vu pour lui) et cette
// application l'a vu annoncé ou se charger (états 1 à 3, voir
// KaraFunBridge.seenLoading). Un titre vu pour la première fois déjà en
// lecture (application redémarrée, ou télécommande reconnectée, en pleine
// chanson) n'en est pas un : ses réglages en direct ne sont pas remis. Sans
// numéro d'état (ancienne télécommande), après un titre déjà vu dans la
// même session. Autre session (coupure, « Reconnecter », KaraFun relancé qui
// renumérote sa file depuis 1) : même titre seulement s'il garde son numéro
// et sa chanson, jamais remis pour autant ; vu se charger seulement s'il
// l'est de nouveau (état 3, ou vu annoncé dans cette session). Sinon nouveau
// titre, sans titre d'avant connu.
function noteLoadedLive(loadedId) {
  const live = loadedId ? liveFromStatus(bridge.status) : null;
  if (!live || String(live.queueId) !== loadedId) return false;
  const session = bridge.statusSession ?? null;
  const song = loadedSongOf(bridge.status?.current || bridge.status?.songPlaying);
  const sameSession = loadedLive?.session === session;
  const fresh = loadedLive?.queueId !== loadedId || (!sameSession && loadedLive.song !== song);
  const kcsState = bridge.status?.kcsState;
  const seenNow = !Number.isInteger(kcsState) ? !!loadedLive && sameSession : kcsState === 3 || bridge.seenLoading(loadedId);
  if (loadedLive && fresh) previousLoaded = sameSession ? loadedLive : null;
  // Vu se charger : décidé au premier état vu du titre, gardé ensuite dans
  // la même session.
  const seenLoading = fresh ? seenNow : sameSession ? loadedLive.seenLoading : loadedLive.seenLoading && seenNow;
  loadedLive = { queueId: loadedId, song, backing: live.backing, seenLoading, session };
  return fresh && seenLoading;
}

// Le titre `queueId` est le titre chargé, et cette application l'a vu se
// charger : ses valeurs neutres peuvent être visées (voir noteLoadedLive).
const seenLoadingLive = queueId => loadedLive?.queueId === queueId && !!loadedLive.seenLoading;

// Valeurs neutres du titre `queueId` qui se charge, avec ses options KaraFun
// pour un titre ajouté directement dans KaraFun.
function startNeutral(queueId, options = null) {
  const previous = loadedLive?.queueId === queueId ? previousLoaded : null;
  return neutralTarget({ backingDefault: bridge?.observedDefaults?.backing ?? null, previousBacking: previous?.backing ?? null, options });
}

const signedValue = n => (n > 0 ? `+${n}` : String(n));
// Voix guide nommée comme sur les pages : « voix guide » pour un titre qui
// n'en a qu'une, sinon « voix 1 », « voix 2 »… dans l'ordre des pistes.
function voiceLabel(type, tracks) {
  const voices = guideVoicesOf([...(guideVoicesOf(tracks) || [TRACK.LEAD_A]), type]);
  return voices.length > 1 ? `voix ${voices.indexOf(type) + 1}` : 'voix guide';
}
const resetLabel = (command, live) => command.kind === 'pitch' ? `tonalité ${signedValue(live.pitch)}`
  : command.kind === 'tempo' ? `tempo ${signedValue(live.tempo)} %`
    : command.type === TRACK.BACKING ? `chœurs ${live.backing}` : `${voiceLabel(command.type, live.tracks)} ${live.voices?.[command.type]}`;
// Champ d'une commande pour le journal : 'guide' (voix 1) ou 'guideVoices.6'…
const trackField = type => type === TRACK.BACKING ? 'backing' : type === TRACK.LEAD_A ? 'guide' : `guideVoices.${type}`;
const commandField = command => command.kind !== 'track' ? command.kind : trackField(command.type);

// Commandes du début d'un titre : réglages du titre rattrapés
// (song.settingsCaughtUp) et valeurs neutres rétablies (song.settingsReset).
// Sans le droit « Personnaliser la chanson en cours », un seul avis au bar.
function applyStartCommands(commands, live, { title, entryId, queueId }) {
  if (!commands.length) return;
  const own = commands.filter(command => !command.neutral);
  if (bridge.permissions?.manageVolumes === false) {
    if (own.length) sched.note(`KaraFun n’a pas appliqué les réglages de « ${title} » et ne laisse pas ${bridge.username} personnaliser la chanson en cours : règle-la dans KaraFun.`, 'error');
    else {
      const left = commands.map(command => resetLabel(command, live)).join(', ');
      sched.note(`Le réglage du titre précédent est peut-être resté sur « ${left} » : KaraFun ne laisse pas l’application personnaliser la chanson en cours.`, 'error');
    }
    return;
  }
  const caught = new Set(), reset = new Set();
  for (const command of commands) {
    try {
      if (command.kind === 'pitch') bridge.setPitch(command.value);
      else if (command.kind === 'tempo') bridge.setTempo(command.value);
      else bridge.setTrackVolume(command.type, command.value);
      (command.neutral ? reset : caught).add(commandField(command));
    } catch (error) { appLog(`Réglage de « ${title} » non rattrapé : ${error.message}`); }
  }
  if (caught.size) journalEvent('song.settingsCaughtUp', { entryId, queueId, fields: [...caught] });
  if (reset.size) journalEvent('song.settingsReset', { entryId, queueId, fields: [...reset] });
}

// Titre ajouté directement dans KaraFun, tout juste chargé : mêmes valeurs
// neutres, complétées par ses propres options KaraFun, une seule fois. Un
// titre suivi qui cesse de l'être en cours de route (relance ⏮ : le suivi
// passe sur la copie) n'est pas concerné. Une Battle garde le réglage de
// KaraFun (le bar ne la règle pas en direct non plus). Message de KaraFun
// illisible : rien n'est remis pendant l'alerte (voir catchUpSongSettings) ;
// chargé pendant elle, le titre l'est à sa fin s'il n'est encore que chargé
// (sync, `untrackedResetDue`), jamais en pleine chanson.
function checkUntrackedSettings(loadedId) {
  if (commandsHeld() || tracked.some(tr => String(tr.queueId) === loadedId)) return;
  const live = liveFromStatus(bridge.status);
  const item = bridge.status?.current || bridge.status?.songPlaying;
  if (isBattleItem(item)) return;
  const options = bridge.queue?.find(row => String(row.queueId) === loadedId)?.options || item.options || null;
  const commands = catchUpCommands({ settings: null, live, tracksAvailable: live.tracks || songTracksOf(item), ranges: songRanges(),
    defaults: songDefaults(), neutral: startNeutral(loadedId, options) });
  applyStartCommands(commands, live, { title: item.title || 'le titre', entryId: null, queueId: item.queueId });
}

// KaraFun a répondu Error à un ajout qui portait des réglages : le titre
// n'est pas dans sa file. Il repart aussitôt sans eux (le pont ne les met
// plus à l'ajout) ; ils seront rattrapés au début du titre. Une seule fois.
function resendWithoutOptions(add) {
  if (!bridge?.ready) return;
  const same = (songId, singer) => Number(songId) === Number(add?.songId) && singer === add?.singer;
  try {
    if (pending && !pending.cancelled && !recoveredPending && pending.sentSettings && same(pending.sel.song.songId, pending.sel.label)) {
      delete pending.sentSettings;
      pending.at = Date.now();
      pending.attempts++;
      bridge.add(pending.sel.song.songId, pending.sel.label);
      sched.note(`KaraFun refuse les réglages de titre à l’ajout : « ${pending.sel.song.title} » repart sans eux ; ils seront appliqués au début du titre.`, 'error');
    } else if (restartOp?.phase === 'adding' && restartOp.sentSettings && same(restartOp.songId, restartOp.singer)) {
      restartOp.sentSettings = null;
      restartOp.at = Date.now();
      bridge.add(restartOp.songId, restartOp.singer, 1);
    } else return;
    saveNight();
  } catch (error) { appLog(`Nouvel envoi sans réglages impossible : ${error.message}`); }
}

// Piste réglée en direct : 'guide' (voix 1), 'backing', ou le type d'une
// autre voix guide (6, 7…) ; null si inconnue.
const liveTrackType = track => track === 'guide' ? TRACK.LEAD_A : track === 'backing' ? TRACK.BACKING
  : guideVoicesOf([typeof track === 'string' || typeof track === 'number' ? Number(track) : NaN])[0] ?? null;

// Titre en cours, réglé en direct par le bar (POST /api/staff/kf), visé par
// son `queueId`. Pour un titre de la file, la valeur est aussi gardée sur le
// titre : une relance ⏮ la reprend. Chaque voix guide se règle seule, en solo
// comme en duo.
function liveSongSetting(body) {
  if (!bridge?.ready) throw new Error('KaraFun est déconnecté. Reconnecte-le avant de régler le titre en cours.');
  const { current } = analyze();
  if (!current) throw new Error('Aucun titre en cours à régler.');
  const type = body.action === 'track' ? liveTrackType(body.track) : null;
  const field = body.action !== 'track' ? body.action : type === TRACK.BACKING ? 'backing' : type != null ? 'guide' : null;
  if (!field) throw new Error('Piste vocale inconnue.');
  // La page du bar vise le titre qu'elle affiche : s'il a changé entre-temps,
  // le réglage n'est ni envoyé ni gardé sur le nouveau titre.
  if (body.queueId != null && String(current.queueId) !== String(body.queueId)) throw new Error('Le titre a changé : réglage non envoyé.');
  const value = validateField(field, body.value, songRanges());
  const tr = tracked.find(item => isOnStage(item, current));
  const tracks = liveFromStatus(bridge.status)?.tracks || songTracksOf(current);
  if (field === 'guide' && tracks && !tracks.includes(type)) {
    throw new Error(type === TRACK.LEAD_A ? 'Ce titre n’a pas de voix guide.' : 'Ce titre n’a pas cette voix guide.');
  }
  if (field === 'backing' && tracks && !tracks.includes(TRACK.BACKING)) throw new Error('Ce titre n’a pas de chœurs.');
  // Page du bar d'avant les voix une à une (sans queueId) : sur un duo de la
  // file, sa voix guide règle aussi la voix 2, comme avant.
  const duoVoice = body.queueId == null && type === TRACK.LEAD_A && tr?.sel.ids.length > 1 &&
    (!tracks || tracks.includes(TRACK.LEAD_B));
  if (field === 'pitch') bridge.setPitch(value);
  else if (field === 'tempo') bridge.setTempo(value);
  else bridge.setTrackVolume(type, value);
  if (duoVoice) bridge.setTrackVolume(TRACK.LEAD_B, value);
  if (tr) {
    const next = { ...(tr.sel.song.settings || {}) };
    if (type != null && type !== TRACK.BACKING && type !== TRACK.LEAD_A) next.guideVoices = { ...next.guideVoices, [type]: value };
    else next[field] = value;
    if (duoVoice) next.guideVoices = { ...next.guideVoices, [TRACK.LEAD_B]: value };
    if ((field === 'pitch' || field === 'tempo') && value === 0) delete next[field]; // tonalité ou tempo d'origine
    sched.setSongSettings(tr.sel.song, Object.keys(next).length ? next : null);
    // Réglé en direct : rien à rattraper, même avant l'écho de KaraFun.
    tr.liveChecked = String(tr.queueId);
  }
  journalEvent('song.settings', { by: 'staff', where: 'live', personId: tr?.sel.ids[0] || null, entryId: tr?.sel.song.entryId || null,
    queueId: current.queueId ?? null, field: type == null ? field : trackField(type), value });
  return { ok: true, field: type == null ? field : trackField(type), value };
}

// Chœurs par défaut relevés sur le KaraFun du bar (KaraFunBridge
// observedDefaults) : gardés dans les réglages sauvegardés avec une empreinte
// du code KaraFun, jamais le code ; repris au redémarrage pour ce code
// seulement, au lieu d'être réappris de chœurs qu'un KaraFun « collant »
// garderait d'un titre réglé en direct. Une valeur provisoire (pas encore
// confirmée par une remise de KaraFun au chargement, jamais chez un KaraFun
// collant) est gardée comme telle : « Nouvelle soirée » l'oublie.
const karafunKey = code => crypto.createHash('sha256').update(`karafun:${code}`).digest('hex').slice(0, 16);
function rememberKaraFunDefaults() {
  const backing = bridge?.observedDefaults?.backing;
  if (!Number.isInteger(backing) || !bridge.code) return;
  const code = karafunKey(bridge.code), provisional = bridge.provisionalDefaults === true;
  const saved = settings.karafunDefaults;
  if (saved?.code === code && saved.backing === backing && (saved.provisional === true) === provisional) return;
  settings.karafunDefaults = provisional ? { code, backing, provisional } : { code, backing };
  saveNight();
}
function restoreKaraFunDefaults() {
  const saved = settings.karafunDefaults;
  if (bridge?.code && saved?.code === karafunKey(bridge.code)) bridge.restoreDefaults(saved);
}

// ------------------------------------------------------------------ synchronisation avec KaraFun
// Synchronisation précédente faite pendant l'alerte d'un message illisible,
// même suivie d'une coupure de KaraFun : la suivante, lisible, voit d'un coup
// ce que KaraFun a fait entre-temps. Remis à faux seulement à la fin d'une
// synchronisation lisible complète : si elle échoue en route, la suivante
// voit encore la fin de l'alerte.
let lastSyncBlind = false;
// Titre ajouté directement dans KaraFun, chargé pendant l'alerte : sa remise
// à zéro (checkUntrackedSettings) attend la première vue lisible.
let untrackedResetDue = null;
// Titres apparus dans KaraFun sans passer par la file pendant qu'elle le suit
// (ni ses envois, ni une Battle, ni la copie d'une relance ⏮, même arrivée
// après l'abandon de la relance, pendant le retrait des copies tardives, ni
// l'essai du bar) : ajout du bar dans KaraFun, ou d'un invité de la
// télécommande dont les droits n'ont pas été retirés. Le titre de la Battle en
// préparation ou en cours ne compte pas non plus, même sans le mode Battle :
// KaraFun peut l'ajouter en chanson normale le temps que la page le passe en
// mode Battle (syncBattle), et le bar peut l'ajouter lui-même. Les titres déjà
// là à la première vue de KaraFun ne comptent pas. Les trois derniers restent
// pour l'alerte du bar.
const TEST_SINGER = 'Test file karaoké';
const FOREIGN_KEPT = 3;
let seenQueueIds = null;
let foreignSongs = [];
function noteForeignSongs({ current, q }, now) {
  const first = !seenQueueIds;
  if (first) seenQueueIds = new Set();
  const battle = battleVote.automation;
  const battleSongId = battle?.songId && !['after', 'resuming', 'released'].includes(battle.status) ? Number(battle.songId) : null;
  for (const item of current && !q.includes(current) ? [...q, current] : q) {
    const queueId = String(item.queueId);
    if (item.queueId == null || seenQueueIds.has(queueId)) continue;
    // Envoi pas encore rattaché : la passe suivante le reconnaît.
    if (pending && Number(item.songId) === pending.sel.song.songId && item.singer === pending.sel.label) continue;
    seenQueueIds.add(queueId);
    if (first || isBattleItem(item) || Number(item.songId) === battleSongId || item.singer === TEST_SINGER || tracked.some(tr => String(tr.queueId) === queueId) ||
        queueId === lastRestartCopy || (restartOp && (queueId === restartOp.copyQueueId || restartCopies(restartOp, [item]).length)) ||
        (restartSweep && Number(item.songId) === restartSweep.songId && String(item.singer || '') === restartSweep.singer)) continue;
    foreignSongs = [...foreignSongs, { queueId, title: item.title || '', artist: item.artist || '',
      singer: withoutSoloGroup(item.singer || ''), at: now }].slice(-FOREIGN_KEPT);
    journalEvent('karafun.foreignSong', { queueId, songId: Number(item.songId) || null, title: item.title || '', artist: item.artist || '' });
    appLog(`Titre ajouté dans KaraFun sans passer par la file : « ${item.title || '?'} »`);
  }
}
function sync() {
  // Une installation ne commande jamais KaraFun, même lors du contrôle de la
  // nouvelle image. L'agent hôte libère ce verrou après validation ou retour arrière.
  // L'écart entre deux titres en cours de mesure compterait cette attente.
  if (serverUpdate.isBusy()) {
    if (songGap) songGap.clean = false;
    return;
  }
  noteDeferrals();
  if (!bridge || !bridge.ready) {
    if (alertReconnect && reconnectLost()) alertReconnect = false;
    // KaraFun perdu pendant l'alerte d'un message illisible : la pause des
    // délais de la relance finit ici (syncRestart n'est plus appelé).
    resumeRestartDeadlines(Date.now());
    notePhase('unknown', 'offline');
    if (songGap) songGap.clean = false;
    return;
  }
  // KaraFun envoie sa file et la lecture avant de répondre au nom de la file :
  // la première passe attend cette réponse (une fraction de seconde, 8 s au
  // plus). Rien ne partirait avant, et cette passe jugerait trop tôt ce qu'elle
  // peut rattraper. Nom refusé : elle suit la scène, sans rien commander
  // (commandsHeld), jusqu'à ce que KaraFun l'accepte.
  if (bridge.awaitingName && bridge.nameConflictSince == null) return;
  // Première vue complète de KaraFun après « Reconnecter » depuis l'alerte.
  alertReconnect = false;
  rememberKaraFunDefaults();
  // Droits d'un participant sans nom, reçus avant que KaraFun accepte celui de
  // la file (rightsPending) : ils ne disent rien des siens.
  if (settings.auto && bridge.permissions?.addToQueue === false && !bridge.rightsPending) {
    setAuto(false);
    permissionPause = true;
    const name = bridge.username || 'FileKaraoke';
    sched.note(`KaraFun refuse l’ajout de titres pour ${name} : dans KaraFun, clique sur « Télécommande », ouvre « Participants » et coche ${name}. L’envoi reprendra seul ensuite.`, 'error');
  } else if (permissionPause && bridge.permissions && bridge.permissions.addToQueue !== false) {
    permissionPause = false;
    const blocked = autoResumeBlocked();
    if (!blocked) {
      setAuto(true);
      sched.note('Droits KaraFun retrouvés : envoi automatique réactivé.', 'staff');
    } else sched.note(`Droits KaraFun retrouvés ; envoi automatique laissé coupé : ${blocked}.`, 'staff');
  }
  // Fin de soirée (A2, « Dans sync() ») : calcul sans effet. Due, elle retient
  // les envois de cette passe et lance la vérification hors de la passe.
  if (!DEMO) syncEveningEnd();
  const { current, upcoming, q } = analyze();
  const qids = new Set(q.map(it => it.queueId));
  const now = Date.now();
  // Un titre a démarré, quel que soit le lancement (bar, KaraFun, Battle) :
  // la lecture automatique suspendue en fin de file se rétablit.
  if (current && settings.autoPlayHeld) releaseAutoPlay();
  syncBattle({ current, upcoming, q }, now);
  if (q.length) { hadNativeQueue = true; emptySince = null; }
  else if (hadNativeQueue && emptySince === null) emptySince = now;

  // Message de KaraFun illisible (alerte rouge) : la file suit encore ce
  // qu'elle lit, mais ne pilote plus KaraFun d'elle-même d'après ce qu'elle
  // ne voit plus : ni envoi (sendStop, qui refuse aussi le retrait pour une
  // priorité), ni lecture automatique (playKaraFun la revérifie), ni retrait
  // qu'elle déciderait seule (fermeture, vidage, nouvel essai d'un retrait,
  // accusé d'un envoi annulé), ni suite d'une relance ⏮ (syncRestart), ni
  // mode Battle ou reprise après Battle (syncBattle), ni réglage de titre
  // rattrapé ou envoyé (catchUpSongSettings, pushQueueItemSettings ; la
  // réponse au réglage le dit, applySongSettings), ni pause ou relance de
  // Spotify (karaokeOutlook, « blind »). Elle ne conclut pas non plus d'après
  // la scène figée : ni verdict d'un titre suivi pas encore commencé sorti de
  // la file (boucle plus bas), ni passage sauté faute de « Je suis là »
  // (skipAbsentIfDue). Les gestes du bar et des chanteurs, eux, partent, sauf
  // ⏮, le retrait de « Pas prêt » (deferTurn) et « ▶ Lancer le prochain
  // titre » après une Battle, refusés. Les retraits qu'ils demandent (titre du
  // partenaire d'un duo improvisé, « Parti », « Table partie », « Supprimer
  // toutes les tables » : pullFromKaraFun, removeLeaversTracks, clearEvening)
  // sont notés et partent à la première vue lisible (boucle plus bas) ; un
  // titre alors sur scène continue et compte comme chanté, sans réglage
  // rattrapé en pleine chanson (`alertJustEnded`).
  // Nom de la file refusé par KaraFun (conflit de nom) : la vue est bonne, les
  // passages se suivent et se concluent normalement ; seules les commandes
  // attendent (`held`), KaraFun les refusant toutes.
  const blind = !!bridge.unreadable, held = commandsHeld();
  const alertJustEnded = lastSyncBlind && !blind;
  if (blind) lastSyncBlind = true;
  if (pending) {
    // File de KaraFun illisible : le titre envoyé peut ne se voir que sur
    // scène, dans un état lisible (titre en cours hors de la file figée).
    const seen = bridge.queueUnreadable && current && !q.includes(current) ? [...q, current] : q;
    const matches = seen.filter(it => !pending.before.has(it.queueId) && Number(it.songId) === pending.sel.song.songId && it.singer === pending.sel.label);
    const hit = recoveredPending && matches.length !== 1 ? null : matches[0];
    if (hit) {
      // Envoi détaché avant ses suites (passage compté, journal, suivi) : si
      // l'une échoue, le filet (safeSync) relance sync(), qui ne retrouve plus
      // cet envoi et ne compte pas le passage une seconde fois.
      const done = pending;
      pending = null;
      recoveredPending = false;
      if (done.cancelled) {
        if (isOnStage({ queueId: hit.queueId, sel: done.sel }, current)) {
          // L'accusé et le début de lecture peuvent arriver dans le même
          // événement. Ne pas arrêter un morceau déjà sur scène. Envoi de la
          // soirée close : il ne compte pas dans la nouvelle.
          if (!done.previousEvening) {
            sched.commit(done.sel);
            journalTurnSent(done, hit.queueId, now);
            if (settings.queueClearPending || done.cancelledByClear) dropClearedTickets(done.sel);
          }
          tracked.push({ queueId: hit.queueId, sel: done.sel, addedAt: now, startedAt: now,
            // Vu sur scène pour la première fois à la fin de l'alerte d'un
            // message illisible : en pleine chanson, rien n'y est rattrapé.
            ...(alertJustEnded ? { liveChecked: String(hit.queueId) } : {}),
            ...(done.sentSettings ? { sentSettings: done.sentSettings } : {}) });
          recordStage(done.sel, now);
          sched.note(`« ${done.sel.song.title} » a commencé sur scène pendant le retrait ; elle continue.`, 'stage');
        } else {
          // Suivi sans commit() : s'il passe malgré tout sur scène, le
          // passage sera compté à ce moment-là (plus bas). Message de KaraFun
          // illisible : la scène vue peut être figée, KaraFun a pu le lancer ;
          // le retrait part à la première vue lisible (boucle plus bas).
          tracked.push({ queueId: hit.queueId, sel: done.sel,
            addedAt: now, startedAt: null, cancelled: true, removeRequestedAt: held ? 0 : now,
            ...(done.previousEvening ? {} : { uncommitted: true }),
            ...(done.cancelledByClear ? { cancelledByClear: true } : {}) });
          if (!held) {
            try { bridge.remove(hit.queueId); }
            catch (error) { appLog(`Retrait KaraFun en attente : ${error.message}`); }
          }
          sched.note(held ? `« ${done.sel.song.title} » sera retirée de KaraFun après le départ du chanteur, à la fin de l’alerte KaraFun` :
            `« ${done.sel.song.title} » : retrait demandé à KaraFun après le départ du chanteur`, 'staff');
        }
      } else {
        sched.commit(done.sel);
        journalTurnSent(done, hit.queueId, now);
        const sent = { queueId: hit.queueId, sel: done.sel, addedAt: Date.now(), startedAt: null,
          ...(done.sentSettings ? { sentSettings: done.sentSettings } : {}),
          // Réglé pendant l'envoi : appliqué dès maintenant (boucle plus bas).
          ...(done.settingsChanged ? { settingsDirty: true } : {}) };
        tracked.push(sent);
        appLog(`Envoyé à KaraFun : ${done.sel.label} — ${done.sel.song.title} (queueId ${hit.queueId})`);
        // Duo improvisé noté pendant l'envoi : ce titre repassera plus tard.
        // Message de KaraFun illisible : la scène vue peut être figée, et KaraFun
        // a pu lancer ce titre. pullFromKaraFun note alors le retrait sans
        // l'envoyer ; il part à la première vue lisible (boucle plus bas), et un
        // titre alors sur scène continue.
        if (done.pullOnAck && (blind || !isOnStage(sent, current))) {
          try { pullFromKaraFun(sent, done.pullOnAck); }
          catch (error) { sched.note(`Retrait KaraFun à vérifier : ${error.message}`, 'error'); }
        }
      }
    } else if (!recoveredPending && now - pending.at > 15000 && !bridge.queueUnreadable) {
      // Une réponse manquante ne prouve pas que KaraFun a refusé l'ajout.
      // Le renvoyer créerait un doublon si la première commande arrive tard.
      // File de KaraFun illisible : le titre y est peut-être, l'attente
      // continue jusqu'à la prochaine file lisible.
      recoveredPending = true;
      journalEvent('send.unconfirmed', { entryId: pending.sel.song.entryId || null, ids: pending.sel.ids });
      sched.note(`KaraFun n'a pas confirmé « ${pending.sel.song.title} » (${shownLabel(pending.sel)}). Vérifie sa file avant de reprendre l'envoi automatique.`, 'error');
      appLog('Ajout KaraFun sans confirmation : envoi automatique suspendu, aucune seconde commande envoyée.');
    }
  }

  syncRestart({ current, upcoming, q }, now, alertJustEnded);
  noteTestsSeen(q);
  if (!blind) noteForeignSongs({ current, q }, now);

  // Une remise à zéro peut avoir été demandée pendant une déconnexion. Au
  // retour de KaraFun, retirer aussi les titres ajoutés hors de cette page.
  // Leur queueId n'est connu qu'après un QueueEvent frais.
  if (settings.queueClearPending && !held) {
    const known = new Set(tracked.map(tr => String(tr.queueId)));
    for (const item of upcoming) {
      const queueId = String(item.queueId);
      // La copie d'une relance ⏮ en cours d'un titre ajouté dans KaraFun reste,
      // comme celle d'un titre suivi : c'est le titre en cours qui continue.
      if (known.has(queueId) || queueId === restartOp?.copyQueueId ||
          now - (queueClearRemovalRequests.get(queueId) || 0) < 20000) continue;
      try { bridge.remove(item.queueId); queueClearRemovalRequests.set(queueId, now); }
      catch (error) { appLog(`Retrait KaraFun en attente : ${error.message}`); }
    }
    const stillUpcoming = new Set(upcoming.map(item => String(item.queueId)));
    for (const queueId of queueClearRemovalRequests.keys()) {
      if (!stillUpcoming.has(queueId)) queueClearRemovalRequests.delete(queueId);
    }
  }

  // Fermeture : un titre retiré qui tient de nouveau avant l'heure (heure
  // décalée, chanson plus courte) reste dans KaraFun. Décidé avant les
  // renvois de retrait et les alertes, avec la même estimation que le
  // retrait plus bas. Un retrait déjà envoyé peut encore aboutir : le titre
  // retourne alors au chanteur. Plus tard, c'est un choix du bar dans KaraFun.
  upcoming.forEach((item, ahead) => {
    const tr = tracked.find(x => String(x.queueId) === String(item.queueId));
    if (tr?.pulled?.reason !== 'closing' || tr.cancelled || closingBlocksStart(current, ahead, now)) return;
    tr.unpulled = { reason: tr.pulled.reason, at: now };
    tr.pulled = null;
    tr.removeRequestedAt = 0;
  });
  // Titre chargé par KaraFun (état 3, avant la musique) : ses réglages
  // peuvent déjà être rattrapés.
  const loadedId = loadedQueueId();
  const freshLoad = noteLoadedLive(loadedId);
  // Titre ajouté directement dans KaraFun, chargé pendant l'alerte d'un message
  // illisible : sa remise à zéro attend la première vue lisible, s'il n'est
  // alors que chargé (checkUntrackedSettings, plus bas).
  if (freshLoad && held) untrackedResetDue = loadedId;
  const untrackedDue = !held && untrackedResetDue != null && untrackedResetDue === loadedId &&
    String(current?.queueId) !== loadedId;
  // Titre sur le lecteur de KaraFun (annoncé, chargé ou lancé), d'après son état.
  const statusId = bridge.status && (bridge.status.current || bridge.status.songPlaying || {}).queueId;
  for (const tr of tracked.slice()) {
    const onStage = isOnStage(tr, current);
    // Copie prête d'une relance ⏮ face aux gestes faits pendant la relance, ou
    // après un arrêt brutal (settleReadyCopy) ; pas pendant l'alerte d'un
    // message illisible, où la scène vue peut être figée, ni déjà sortie de
    // KaraFun (son passage se clôt plus bas, sans rien à annoncer).
    if (!blind && !onStage && tr.awaitingPlay && !tr.cancelled && notYetPlayed(tr) &&
      (qids.has(tr.queueId) || statusId === tr.queueId)) settleReadyCopy(tr);
    // Titre annulé mais sur scène : KaraFun l'a lancé avant son retrait, ou
    // malgré lui (retrait jamais envoyé, pendant l'alerte d'un message
    // illisible ou sans KaraFun, ou arrivé trop tard). Ne jamais interrompre la
    // chanson effectivement en lecture : il continue et compte comme chanté,
    // après un vidage (même arrêté, ou suivi d'une nouvelle soirée), la remise
    // à zéro, « Parti », « Table partie » ou l'accusé d'un envoi annulé.
    if (tr.cancelled && onStage) {
      const clearProtected = settings.queueClearPending || tr.cancelledByClear;
      tr.cancelled = false;
      delete tr.cancelledByClear;
      // Accusé tardif d'un envoi annulé, lancé quand même : il compte comme
      // passage, comme l'accusé arrivé directement sur scène.
      if (tr.uncommitted) {
        delete tr.uncommitted;
        sched.commit(tr.sel);
        journalTurnSent({ sel: tr.sel, at: tr.addedAt }, tr.queueId, now);
        if (clearProtected) dropClearedTickets(tr.sel);
      }
    }
    if ((tr.cancelled || tr.pulled) && qids.has(tr.queueId) && !onStage && !held &&
        now - (tr.removeRequestedAt || 0) >= 20000) {
      // Premier envoi d'un retrait noté pendant l'alerte (plus haut) : son délai
      // d'avertissement (« retrait ignoré », PULL_ALERT_MS) part d'ici.
      if (tr.pulled && !tr.removeRequestedAt) tr.pulled.at = now;
      tr.removeRequestedAt = now;
      try { bridge.remove(tr.queueId); }
      catch (error) { appLog(`Retrait KaraFun en attente : ${error.message}`); }
    }
    if (onStage && tr.pulled) {
      // KaraFun a lancé le titre avant de le retirer : il est chanté maintenant.
      // Une priorité du bar passe alors juste après lui, comme sans retrait.
      sched.dropDeferral(tr.sel.ids[0], tr.sel.song.entryId);
      const forP = tr.pulled.reason === 'priority' ? sched.people.get(tr.pulled.forId || '') : null;
      sched.note(`« ${tr.sel.song.title} » a commencé avant son retrait de KaraFun ; il continue${forP ? `, ${forP.name} passe juste après` : ''}.`, 'stage');
      tr.pulled = null;
    } else if (tr.pulled && tr.removeRequestedAt && qids.has(tr.queueId) && !tr.pulled.alerted &&
        now - tr.pulled.at >= PULL_ALERT_MS && !bridge.queueUnreadable) {
      // Retrait ignoré : rien d'autre ne part tant que ce titre attend en tête.
      // File de KaraFun illisible : le titre n'est peut-être plus que dans la
      // file figée, l'avis attend une file lisible. Un retrait noté pendant
      // l'alerte d'un message illisible, pas encore envoyé (removeRequestedAt
      // à 0), n'est pas ignoré : son délai part de son envoi (plus haut).
      tr.pulled.alerted = true;
      const forP = tr.pulled.reason === 'priority' ? sched.people.get(tr.pulled.forId || '') : null;
      sched.note(tr.pulled.reason === 'closing' ?
        `KaraFun n’a pas retiré « ${tr.sel.song.title} » (${shownLabel(tr.sel)}), qui passerait après la fermeture : retire-le dans KaraFun. Il ne sera pas lancé automatiquement tant qu’il passerait après l’heure.` :
        forP ? `KaraFun n’a pas retiré « ${tr.sel.song.title} » (${shownLabel(tr.sel)}) pour la priorité de ${forP.name} : retire-le dans KaraFun, ou lance-le ; ${forP.name} passera juste après lui.` :
        `KaraFun n’a pas retiré « ${tr.sel.song.title} » (${shownLabel(tr.sel)}) : retire-le dans KaraFun, ou lance-le si ${passageNames(tr.sel)} est prêt.`, 'error');
    }
    // Copie d'une relance ⏮ pas encore jouée (`awaitingPlay` : prête, annulée à
    // l'échec de la relance, ou restée d'une relance qu'un arrêt brutal du
    // serveur a oubliée), lancée : la durée mesurée repart de son lancement.
    // Vue ici même après un redémarrage, ou pendant une alerte de la file seule
    // (syncRestart attend alors la fin de l'alerte). Celle de la relance en
    // cours est conclue avant (syncRestart, concludeRestart).
    if (onStage && tr.awaitingPlay) {
      delete tr.awaitingPlay;
      tr.startedAt = Date.now();
      // Une relance, pas un nouveau passage (changement de scène plus bas),
      // même après un redémarrage, qui a oublié la copie en mémoire.
      lastRestartCopy = String(tr.queueId);
      if (alertJustEnded) tr.liveChecked = String(tr.queueId);
      sched.note(`« ${tr.sel.song.title} » repart du début.`, 'stage');
    }
    if (onStage && !tr.stageSong) {
      tr.stageSong = { songId: current.songId, title: String(current.title || '').slice(0, 100), artist: String(current.artist || '').slice(0, 80) };
    }
    if (onStage && !tr.startedAt) {
      tr.startedAt = Date.now();
      // Vu sur scène pour la première fois à la fin de l'alerte d'un message
      // illisible : lancé pendant elle, il est déjà en pleine chanson, et le bar
      // l'a réglé dans KaraFun. Rien n'y est rattrapé (catchUpSongSettings).
      if (alertJustEnded) tr.liveChecked = String(tr.queueId);
      recordStage(tr.sel, tr.startedAt);
      sched.note(`Sur scène : ${shownLabel(tr.sel)} — « ${tr.sel.song.title} »`, 'stage');
    }
    const usable = !tr.cancelled && !tr.pulled && !tr.absent;
    // Réglé pendant l'envoi, ou KaraFun revenu : les options du titre de
    // KaraFun d'abord, tant qu'il n'a pas commencé (même déjà chargé).
    if (usable && tr.settingsDirty && notYetPlayed(tr)) pushQueueItemSettings(tr);
    if (usable && (onStage || loadedId === String(tr.queueId))) catchUpSongSettings(tr);
    // QueueEvent et StatusEvent ne sont pas atomiques. Quand l'ancienne chanson
    // est encore dans status.current, attendre le second message avant de
    // conclure qu'elle a disparu (notamment après le bouton Suivant natif).
    // Message de KaraFun illisible : la scène vue peut être figée, et KaraFun
    // retire de sa file le titre qu'il lance. Un titre pas encore commencé qui
    // en sort a peut-être été lancé : son verdict (passé dans KaraFun, annulé,
    // absent, retiré) attend une vue lisible, où un titre sur scène est compté
    // normalement (plus haut) et un titre disparu reçoit son verdict. Sa
    // sortie de la file, vue pendant l'alerte (état seul illisible), est datée
    // (`goneAt`) : le délai d'un retrait annulé qui aboutit quand même
    // (PULL_LATE_MS) se compte depuis elle, comme sans alerte, et non depuis la
    // fin de l'alerte, qui ferait perdre son titre au chanteur.
    const gone = !qids.has(tr.queueId) && !onStage && statusId !== tr.queueId;
    if (!gone) delete tr.goneAt;
    else if (blind && (!tr.startedAt || restartCopyPending(tr))) tr.goneAt ??= now;
    // « Rotation des chanteurs » activée dans KaraFun : le titre y attend « Hors
    // rotation », ni passé ni retiré. Son verdict attend qu'elle soit désactivée ;
    // il ne retient pas l'envoi des suivants (staleTracked).
    else if (hiddenInKaraFun(tr)) {
      if (!tr.hiddenNoted && !tr.cancelled) {
        tr.hiddenNoted = true;
        sched.note(`« ${tr.sel.song.title} » (${shownLabel(tr.sel)}) attend « Hors rotation » dans KaraFun, où la « Rotation des chanteurs » vient d’être activée. Il revient dans la file quand tu la désactives.`, 'error');
      }
    }
    // Titre d'une relance ⏮ fini pendant l'alerte, sa copie en chargement à sa
    // fin (`loadWait`, syncRestart) : son passage attend l'état suivant de
    // KaraFun, et se clôt avec la relance ou passe à la copie lancée.
    else if (!restartOp?.loadWait || String(tr.queueId) !== String(restartOp.trackedQueueId)) {
      const unpulledLate = !!tr.unpulled && (tr.goneAt ?? now) - tr.unpulled.at < PULL_LATE_MS;
      if (!tr.startedAt) {
        journalEvent('turn.unsent', { entryId: tr.sel.song.entryId || null, ids: tr.sel.ids, queueId: tr.queueId,
          reason: tr.cancelled ? 'cancelled' : tr.absent ? 'absent' : tr.pulled ? `pulled-${tr.pulled.reason}` :
            unpulledLate ? `pulled-${tr.unpulled.reason}` : 'skipped-in-karafun' });
      }
      // Titre annulé mais vu sur scène (retrait arrivé trop tard, copie d'une
      // relance ⏮ retirée) : il a été chanté, son passage se clôt (plus bas).
      if (tr.cancelled && !tr.startedAt) {
        // Un accusé tardif d'un envoi annulé peut avoir été suivi sans
        // `commit()` : il n'a alors aucun crédit à rendre.
        if (tr.sel.turnCredit) sched.rollbackUnplayed(tr.sel);
        sched.note(`Retrait KaraFun confirmé : « ${tr.sel.song.title} »`, 'staff');
      }
      else if (tr.startedAt) {
        // Copie d'une relance ⏮ retirée sans avoir rejoué (prête ou annulée) :
        // sa durée compterait depuis le début du titre relancé, attente
        // comprise, et fausserait la durée moyenne d'un passage (heures
        // estimées, fermeture), jusque dans la soirée suivante après la remise
        // à zéro. Son passage se clôt sans mesure.
        if (!tr.cancelled && !restartCopyPending(tr)) sched.recordSlot((Date.now() - tr.startedAt) / 1000);
        sched.songEnded(tr.sel.ids);
        noteSung(tr, sched.endStage(tr.sel));
      }
      else if (tr.absent) restore(tr, 'retirée (absent à l\'appel)');
      // Retrait de fermeture annulé, mais déjà envoyé à KaraFun : il aboutit.
      else if (tr.pulled || unpulledLate) restorePulled(tr);
      else {
        sched.rollbackUnplayed(tr.sel, { requeue: true });
        // Le titre n'est pas renvoyé : un duo sort de la liste de son auteur
        // et rend les lignes qu'il avait sorties de l'ordre fixé, comme un duo
        // défait avant l'envoi (Scheduler#_guestLeft). Sinon l'invitée,
        // gardée devant un geste, passait derrière lui (relecture, passe 7).
        sched._guestLeft(tr.sel.song?.duet);
        sched.note(`« ${tr.sel.song.title} » (${shownLabel(tr.sel)}) a été passée dans KaraFun avant la lecture : elle ne sera pas renvoyée automatiquement`, 'skip');
      }
      tracked = tracked.filter(x => x !== tr);
      sched.version++;
    }
  }
  settleReturns();
  settleSame();
  if (freshLoad || untrackedDue) checkUntrackedSettings(loadedId);
  if (!held) untrackedResetDue = null;

  // Le même événement QueueEvent peut confirmer un solo promis puis libérer
  // immédiatement la place pour la Battle, ou confirmer le premier titre
  // après Battle. Éviter d'attendre le prochain balayage de deux secondes.
  // Le titre qui démarre compte d'abord : une Battle ne prend pas sa place.
  // Une relance n'est pas un nouveau passage du titre.
  if (current && stageKey(current) !== curKey && String(current.queueId) !== lastRestartCopy) countSongStarted(current);
  syncBattle({ current, upcoming, q }, now);

  if (settings.queueClearPending && !upcoming.length && !pending && !bridge.queueUnreadable &&
      !tracked.some(tr => tr.cancelled && !isOnStage(tr, current))) {
    settings.queueClearPending = false;
    queueClearRemovalRequests.clear();
    sched.note('File vidée dans KaraFun : les nouveaux choix peuvent être envoyés.', 'staff');
  }

  const key = stageKey(current);
  if (key !== curKey) {
    if (curKey !== null) journalEvent('stage.ended', { queueId: curQueueId, playedSec: Math.round((now - curSince) / 1000) });
    measureSongGap(curKey !== null && !curBattle, current, now);
    curKey = key; curSince = Date.now();
    curQueueId = current?.queueId ?? null;
    curBattle = !!current && isBattleItem(current);
    trialOnStage = trialStage();
    // Une relance n'est pas un nouveau passage du titre.
    if (current && String(current.queueId) !== lastRestartCopy) {
      if (!trialOnStage) {
        settings.launchReminderDone = journal.startedAt;
        sched.recordPlayed(current, curSince);
      }
      journalStageStarted(current);
    } else if (current) journalEvent('stage.restarted', { queueId: current.queueId ?? null });
  }
  syncStageClock(current, key, now);
  // Dès qu'un titre est sur scène, le nom annoncé pour le passage suivant
  // reste fixe. L'envoi physique à KaraFun peut attendre le délai configuré.
  if (!upcoming.length && !pending && !settings.queueClearPending && !battleHoldsQueue()) {
    if (sched.opts.requirePresence) {
      const onStage = tracked.find(tr => isOnStage(tr, current));
      sched.reservePresenceNext(onStage?.sel.ids || []);
    } else if (current) sched.reserveNext();
  }
  let presence = presenceCandidate({ current, upcoming });
  presenceFreeSince = current || upcoming.length || pending || bridge?.unreadable ? null : presenceFreeSince ?? now;
  countLateAbsences(now, current, presence);
  if (letPresentPass(presence, presenceMissing(presence), now) || skipAbsentIfDue(presence, presenceMissing(presence), now)) {
    const onStage = tracked.find(tr => isOnStage(tr, current));
    sched.reservePresenceNext(onStage?.sel.ids || []);
    presence = presenceCandidate({ current, upcoming });
  }
  const missingNow = presenceMissing(presence);
  const awaitingPresence = missingNow.length > 0;
  askPresence(presence, missingNow, current, tracked.find(tr => isOnStage(tr, current))?.sel.ids || [], now);
  const canPush = !current || Date.now() - curSince >= settings.pushDelaySec * 1000;
  // Heure de fermeture : nos titres déjà chargés qui commenceraient après
  // sont retirés de KaraFun (ils reviennent s'ils tiennent de nouveau avant
  // l'heure), et rien d'autre n'est envoyé. Le titre en cours finit normalement.
  upcoming.forEach((item, ahead) => {
    const tr = tracked.find(x => String(x.queueId) === String(item.queueId));
    if (held || !tr || tr.cancelled || tr.pulled || tr.absent || tr.startedAt || !closingBlocksStart(current, ahead, now)) return;
    try {
      pullFromKaraFun(tr, 'closing'); noteClosingStop();
    }
    catch (error) { appLog(`Retrait KaraFun (fermeture) en attente : ${error.message}`); }
  });
  const closingHold = closingBlocksStart(current, upcoming.length, now);
  if (closingHold && settings.auto && !pending && sched.readyView().some(turn => turn.song)) noteClosingStop();
  const staleTracked = tracked.some(tr => !qids.has(tr.queueId) && !hiddenInKaraFun(tr));
  const emptySettled = emptySince === null || now - emptySince >= 1000;
  // Prochain passage annoncé dont le duo attend une réponse (duo ouvert,
  // invitation, demandes de duo) : pendant la chanson en cours, son envoi
  // attend, au plus tard 30 s avant sa fin estimée (duoAnswerHold).
  const duoHold = duoAnswerHold(current, upcoming, now);
  if (!sendStop() && !awaitingPresence && !duoHold && !staleTracked && upcoming.length === 0 && canPush && emptySettled && !closingHold) {
    if (!pending) {
      // Après un échec, la chanson du chanteur peut avoir changé : le choix
      // actuel de l'ordonnanceur prévaut au moment de la nouvelle tentative.
      // Envoi réel (`sending`) : un duo ouvert qui a des candidats sans choix
      // de son auteur y prend le meilleur (Scheduler#_settleOpenCall).
      const sel = sched.select({ stageFree: !current, sending: true });
      if (sel) {
        pending = { sel, before: qids, at: now, attempts: 1, retryAt: null };
        try {
          // La commande distante n'a pas d'accusé immédiat : conserver la
          // tentative sur disque avant de l'envoyer pour éviter un doublon.
          saveNight({ required: true });
          // Réglages du titre dans les options d'ajout (chaque voix guide la sienne).
          const sentSettings = bridge.add(sel.song.songId, sel.label, undefined, sel.song.settings || null);
          if (sentSettings) pending.sentSettings = sentSettings;
        } catch (e) { pending = null; setAuto(false); appLog(`ERREUR envoi : ${e.message}`); }
      } else pending = null;
    }
  }

  // Lancement automatique si KaraFun est à l'arrêt avec une chanson prête
  if (!current && upcoming.length && bridge.ready) {
    const first = upcoming[0];
    const firstQueueId = first.queueId == null ? null : String(first.queueId);
    if (idleQueueId !== firstQueueId) { idleQueueId = firstQueueId; idleSince = Date.now(); }
    else if (!idleSince) idleSince = Date.now();
    const owner = firstQueueId === null ? null : tracked.find(tr => String(tr.queueId) === firstQueueId);
    if (settings.autoPlay && !held && headCanStart({ current, upcoming }, owner) && Date.now() - idleSince >= settings.playDelaySec * 1000) {
      if (closingBlocksStart(null)) noteClosingStop();
      else {
        idleSince = Date.now() + 20000;
        playKaraFun({ queueId: firstQueueId }).then(played => { if (!played) idleSince = null; })
          .catch(error => appLog(`Lancement automatique impossible : ${error.message}`));
      }
    }
  } else { idleSince = null; idleQueueId = null; }
  const blocker = journalOutlook({ current, upcoming, awaitingPresence }, now);
  if (songGap && (bridge.awaitingName || !SONG_GAP_KEEPERS.has(blocker))) songGap.clean = false;
  // Synchronisation complète : la fin de l'alerte a été traitée (alertJustEnded).
  lastSyncBlind = blind;
  saveNight();
}

// Le titre en tête de KaraFun peut partir, lancé seul (sync) ou par le bar
// (launchReminder) : ni vidage, ni fin de soirée due, ni limite atteinte, ni
// Battle qui garde la file, et ses chanteurs sont là (« Je suis là » compris quand il est demandé).
function headCanStart(queue, owner) {
  return !settings.queueClearPending && !eveningEndHolds() && !allowanceHoldsHead(queue) &&
    (!battleVote.automation || battleVote.automation.status === 'released' || songBeforeBattle(queue)) &&
    !!owner && !owner.cancelled && !owner.pulled && !owner.absent && owner.sel.ids.every(pid => sched.people.has(pid)) &&
    (!sched.opts.requirePresence || !!owner.sel.presenceConfirmed || sched.confirmedForTurn(owner.sel.ids));
}

// « Tout est prêt : lance Alice » : la première chanson de la soirée attend et
// la lecture automatique, coupée chaque soir, ne la lancera pas. Fini dès qu'un
// titre monte sur scène (sync) ou que le bar le ferme : settings.launchReminderDone
// garde le début de la soirée, comme startReminderDone. La table d'essai du
// guide « Premiers pas » n'est pas la soirée.
function launchReminder() {
  if (settings.launchReminderDone === journal.startedAt || settings.autoPlay || !bridge?.ready || commandsHeld() || restartOp) return null;
  const { current, upcoming } = analyze(), head = upcoming[0];
  if (current || head?.queueId == null || closingBlocksStart(null)) return null;
  const owner = tracked.find(tr => String(tr.queueId) === String(head.queueId));
  if (!headCanStart({ current, upcoming }, owner) || onTrialTable(owner)) return null;
  return { at: journal.startedAt, name: passageNames(owner.sel), title: owner.sel.song.title, held: !!settings.autoPlayHeld };
}

// Écart entre deux titres (heures estimées, heure de fermeture) : de la fin
// d'un titre au début du suivant, quand un titre attendait. Il commence quand
// un titre (pas une Battle) quitte la scène et finit au début du suivant (ni
// une Battle ni la copie d'une relance). Il n'est pas gardé si autre chose
// que le lancement du titre suivant a retenu la scène entre-temps : toute
// cause hors de SONG_GAP_KEEPERS (file vide, fermeture, Battle, envoi coupé
// par le bar, vidage, relance…), une déconnexion de KaraFun, ou plus d'une
// minute (Scheduler#recordSongGap).
// Il n'est pas sauvegardé : un arrêt de l'application l'oublie. Un titre qui
// en remplace un autre sans scène libre vue entre les deux n'est pas mesuré.
function measureSongGap(songEnded, current, now) {
  if (songGap?.clean && current && !isBattleItem(current) && String(current.queueId) !== lastRestartCopy) {
    sched.recordSongGap((now - songGap.since) / 1000);
  }
  songGap = songEnded && !current ? { since: now, clean: true } : null;
}
// Seules causes d'une scène libre (journalOutlook) qui laissent mesurer
// l'écart : lancement du titre suivant, « Je suis là » attendu, envoi à
// KaraFun, lecture lancée par le bar ou par KaraFun lui-même.
const SONG_GAP_KEEPERS = new Set(['loading', 'awaiting-presence', 'sending', 'push-delay', 'autoplay-off']);

// ------------------------------------------------------------------ barre de lecture
const stageKey = current => current ? String(current.queueId != null ? current.queueId : `${current.songId}|${current.title}`) : null;

// Départ : début de notre titre sur scène (sauvegardé, remis à l'heure par
// une relance), sinon son apparition sur scène. Pauses et tempo de KaraFun
// pris à chaque balayage. KaraFun déconnecté (sync() s'arrête avant) :
// l'horloge attend son retour.
function syncStageClock(current, key, now) {
  if (!current) {
    // KaraFun annonce un autre état (titre fini, suivant en chargement).
    if (bridge.status?.state) stageClock = null;
    return;
  }
  if (stageClock?.key !== key) {
    const tr = tracked.find(item => isOnStage(item, current));
    stageClock = stageProgress.startClock(key, tr?.startedAt || curSince || now);
  }
  stageProgress.observeClock(stageClock, now, { paused: stageProgress.pausedOf(bridge.status),
    rate: stageProgress.rateOf(liveFromStatus(bridge.status)?.tempo), position: stageProgress.protocolPosition(bridge.status) });
}

// Durée du titre sur scène : démo, catalogue, puis téléphone (bornée).
// Une Battle n'a pas de durée sûre (phase d'inscription, chanteurs alternés).
// `trustedOnly` : sans la durée envoyée par un téléphone (décisions de
// fermeture). `fromStart` : titre tout juste monté sur scène, horloge pas
// encore relevée dans ce passage de sync() : position comptée depuis son début.
function stageProgressView(current, kind, now, { trustedOnly = false, fromStart = false } = {}) {
  const tr = tracked.find(item => isOnStage(item, current));
  const synced = stageClock && stageClock.key === stageKey(current);
  if (!synced && !fromStart) return null;
  // Horloge provisoire lue comme syncStageClock le fera (pause, tempo,
  // position) : la décision de fermeture ne change pas une fois relevée.
  const clock = synced ? stageClock : stageProgress.startClock(stageKey(current), tr?.startedAt || now);
  if (!synced) stageProgress.observeClock(clock, now, { paused: stageProgress.pausedOf(bridge.status),
    rate: stageProgress.rateOf(liveFromStatus(bridge.status)?.tempo), position: stageProgress.protocolPosition(bridge.status) });
  const durationSec = kind === 'battle' ? null : stageProgress.stageDuration({ demoSec: fake ? SONG_SECONDS : null,
    catalogSec: catalogDurations.get(Number(tr?.sel.song.songId ?? current.songId)),
    clientSec: trustedOnly ? null : tr?.sel.song.duration });
  return stageProgress.clockView(clock, now, durationSec);
}

// ------------------------------------------------------------------ journal de soirée
function journalTurnSent(sent, queueId, now) {
  const sel = sent.sel;
  journalEvent('turn.sent', { entryId: sel.song.entryId || null, ids: sel.ids, ownerId: sel.ids[0], kind: sel.kind || null,
    queueId, sentAt: sent.at, ackMs: Math.max(0, now - sent.at), newRound: !!(sel.roundResets || sel.newPersonRound),
    presenceConfirmed: !!sel.presenceConfirmed, deferralReleased: !!sel.deferralReleasedTo });
  journalSample(now);
}

function journalStageStarted(current) {
  const tr = tracked.find(item => isOnStage(item, current));
  const duration = Number(tr?.sel.song.duration ?? current.duration);
  report?.active({ song: !trialOnStage });
  journalEvent('stage.started', { queueId: current.queueId ?? null, songId: Number(current.songId) || null,
    title: tr?.sel.song.title || current.title || '', artist: tr?.sel.song.artist || current.artist || '',
    durationSec: duration > 0 ? duration : null,
    source: tr ? 'queue' : isBattleItem(current) ? 'battle' : 'native',
    ...(tr ? { entryId: tr.sel.song.entryId || null, ids: tr.sel.ids, ownerId: tr.sel.ids[0], kind: tr.sel.kind || null } : {}) });
}

// Ce qui retient la soirée quand rien ne joue (cause des temps morts).
function notePhase(phase, blocker = null) {
  const key = `${phase}|${blocker || ''}`;
  if (key === phaseKey) return;
  phaseKey = key;
  journalEvent('karaoke.phase', { phase, blocker });
}

// « Pas prêt » en cours, d'après l'état de la file. `defer.requested` et
// `defer.ended` disent le geste ; le reste changeait sans une ligne : report
// rendu par un passage non chanté ou un geste annulé (`resumed`), effacé par un
// autre geste (`dropped`), arrivé au bout de son temps (`expired`). Sans elles,
// personne ne peut refaire la soirée. Lit la file, n'y change rien.
let deferNoted = null; // chanteur → titre reporté, selon le journal ; null avant la première lecture
function noteDeferrals(now = Date.now()) {
  const running = new Map();
  for (const p of sched.people.values()) {
    if (p.deferral && !p.deferral.afterPriority && !p.withdrawnAt && now < p.deferral.until) running.set(p.id, p.deferral);
  }
  // Au démarrage : les reports relus dans la sauvegarde ont déjà leur ligne.
  if (!deferNoted) { deferNoted = new Map([...running].map(([id, d]) => [id, d.entryId])); return; }
  for (const [ownerId, entryId] of [...deferNoted]) {
    if (running.get(ownerId)?.entryId === entryId) continue;
    const p = sched.people.get(ownerId);
    // Titre parti, retiré ou personne partie : sa propre ligne le dit déjà.
    if (!p || p.withdrawnAt || !sched.songsOf(p).some(song => song.entryId === entryId)) { deferNoted.delete(ownerId); continue; }
    journalEvent('defer.ended', { ownerId, entryId, how: p.deferral?.entryId === entryId ? 'expired' : 'dropped' });
  }
  for (const [ownerId, d] of running) {
    if (deferNoted.has(ownerId)) continue;
    journalEvent('defer.requested', { ownerId, personIds: [...(d.ids || [ownerId])], entryId: d.entryId, songs: 0, total: d.total, remaining: d.remaining, until: d.until, resumed: true });
  }
}

// Le bar retire un titre déjà chez KaraFun : sans cette ligne, sa sortie
// (`turn.unsent`) ressemblait à un titre perdu.
function journalPulled(tr) {
  journalEvent('staff.pulled', { queueId: tr.queueId, entryId: tr.sel.song.entryId || null, ids: tr.sel.ids });
}

function readyTurns() {
  return sched.presenceView().filter(turn => !turn.future && turn.song);
}

function journalOutlook({ current, upcoming, awaitingPresence }, now) {
  let blocker = null;
  if (!current) {
    const head = upcoming[0] && tracked.find(tr => String(tr.queueId) === String(upcoming[0].queueId));
    if (eveningEndHolds()) blocker = 'evening-end'; // en tête : aucune autre cause ne la masque (A2)
    else if (settings.queueClearPending) blocker = 'queue-clear';
    else if (restartOp) blocker = 'restart';
    else if (closingBlocksStart(null, 0, now)) blocker = 'closing';
    else if (recoveredPending) blocker = 'recovered-pending';
    else if (permissionPause) blocker = 'permission';
    else if (allowanceHoldsHead({ upcoming }) || (!upcoming.length && !pending && songRoom() <= 0 && readyTurns().length)) blocker = 'song-allowance';
    // Titre devant la Battle (songBeforeBattle) : il peut partir, l'attente
    // a sa cause ordinaire (relecture du 1er décembre 2026).
    else if (battleHoldsQueue() && !songBeforeBattle({ current, upcoming })) blocker = 'battle-hold';
    else if (upcoming.length) {
      blocker = settings.autoPlayHeld ? 'autoplay-held' : !settings.autoPlay ? 'autoplay-off' :
        head && sched.opts.requirePresence && !head.sel.presenceConfirmed && !sched.confirmedForTurn(head.sel.ids) ? 'awaiting-presence' : 'loading';
    } else if (pending) blocker = 'sending';
    else if (awaitingPresence) blocker = 'awaiting-presence';
    else if (readyTurns().length) blocker = settings.auto ? 'push-delay' : 'auto-off';
    else blocker = 'empty';
  }
  notePhase(current ? 'singing' : blocker === 'empty' ? 'silent' : 'between', blocker);
  if (now - lastSampleAt >= 5 * 60000) journalSample(now);
  return blocker;
}

// Relevé de la file : titres prêts, demandes et personnes présentes.
function journalSample(now = Date.now()) {
  lastSampleAt = now;
  // Présentes : ni parties, ni places « Solo N » encore sans prénom.
  const active = [...sched.people.values()].filter(countsAsPresent);
  journalEvent('queue.sample', { ready: readyTurns().length,
    songsListed: active.reduce((n, p) => n + sched.songsOf(p).length, 0),
    demanding: active.filter(p => sched.songsOf(p).length).length,
    // « Pas prêt » seulement, pas un titre retiré pour une priorité du bar.
    deferred: sched._deferredOwners().filter(pid => !sched.people.get(pid).deferral.afterPriority).length, present: active.length, inKaraFun: tracked.filter(tr => !tr.startedAt).length });
}

// Personne présente pour les comptes (relevé du journal, tuile du bar, effectif
// de la page) : pas marquée partie, et déjà un prénom (une place « Solo N »
// ouverte par un QR n'est encore personne).
function countsAsPresent(p) {
  return !p.withdrawnAt && !p.nameRequired;
}

// Dernier signe de vie d'un téléphone : au plus un par personne toutes les 5 min.
function noteSeen(person, now = Date.now()) {
  if (!person || person.nameRequired || now - (seenJournal.get(person.id) || 0) < 5 * 60000) return;
  seenJournal.set(person.id, now);
  journalEvent('person.seen', { personId: person.id });
}

// Clôture de la soirée : résumé écrit avant la remise à zéro.
function closeEvening(by, fields = {}, { reason = null, at = null } = {}) {
  report?.ended(journalNow());
  return journal.close({ by, reason, at, fields, summarize: summarizeEvening });
}

// ------------------------------------------------------- fin de soirée (A2)
// Vérification checkEveningEnd(now, appel) : au démarrage, avant chaque
// connexion à KaraFun, chaque minute, et lancée par sync() quand son calcul
// sans effet trouve une clôture due. Jamais en démo, sauf par un essai.
const EVENING_RULE = 'Vérifie la file, puis « Supprimer toutes les tables » si la soirée précédente est encore là.';
const DELAY_TEXTS = {
  update: 'une mise à jour est en cours. Aucun titre n’est envoyé à KaraFun d’ici là. Attends la fin de la mise à jour ; si elle dure, préviens le mainteneur.',
  unreadable: 'un message de KaraFun est illisible (alerte KaraFun). Aucun titre n’est envoyé à KaraFun d’ici là, et la fin de soirée ' +
    `reprendra seule à la fin de l’alerte. ${EVENING_RULE}`,
  sending: `KaraFun n’a pas confirmé le dernier titre envoyé. Aucun titre n’est envoyé à KaraFun d’ici là. ${EVENING_RULE}`,
  restart: `KaraFun n’a pas fini de relancer le titre en cours. Aucun titre n’est envoyé à KaraFun d’ici là. ${EVENING_RULE}`,
  save: 'la sauvegarde est impossible (alerte « Sauvegarde impossible »). La nouvelle soirée commencera seule dès que la sauvegarde ' +
    'remarchera : libère de la place sur le disque, ou préviens le mainteneur.',
};
const CHECK_CALLS = { startup: 'démarrage', minute: 'minute', connectKaraFun: 'connectKaraFun', sync: 'sync' };
const DUE_ACTIONS = new Set(['reset', 'split', 'wait']);

// Heures et dates des notes et du journal du serveur, au fuseau de la soirée.
const eveningZone = (meta = journal.current?.meta) => safeTimeZone(meta?.timezone).zone;
const eveningHhmm = (t, zone = eveningZone()) =>
  new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(t);
const eveningDay = (t, zone = eveningZone()) =>
  new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: zone }).format(t);
const eveningStamp = (t, zone = eveningZone()) => `${eveningDay(t, zone)} ${eveningHhmm(t, zone)} (${new Date(t).toISOString()})`;

const EVENING_DAY_MS = 24 * 3600000;
function logEveningOnce(key, line) {
  if (eveningEnd.logged.has(key)) return;
  eveningEnd.logged.add(key);
  appLog(line);
}

// Saut d'horloge (A2) : l'heure murale a avancé de plus de 15 min de plus que
// le temps écoulé depuis le démarrage du système (veille comprise). La soirée
// en cours ne peut plus être que découpée, jusqu'à la prochaine remise à zéro
// ou au prochain découpage, redémarrage compris (enveloppe de la sauvegarde).
function noteClockJump(minutes) {
  if (eveningEnd.clockJump) return;
  eveningEnd.clockJump = true;
  appLog(`Fin de soirée : horloge du PC avancée de ${minutes} min, la soirée en cours ne sera que découpée.`);
}
function followClock(now) {
  const up = uptimeMs();
  const base = eveningClock;
  if (base && up >= base.uptime) {
    const ahead = (now - base.wall) - (up - base.uptime);
    if (ahead > CLOCK_JUMP_MS) noteClockJump(Math.round(ahead / 60000));
  }
  eveningClock = { wall: now, uptime: up };
}
// Dernier `t` du morceau en cours (clockBehindOf, à chaque sync()), relevé
// au fil des lignes ajoutées : le journal n'y fait que des ajouts, et un
// découpage ou une nouvelle soirée donne un autre tableau, relu en entier.
const latestSeen = { events: null, length: 0, t: -Infinity };
function latestEventAt(events) {
  if (latestSeen.events !== events || events.length < latestSeen.length) Object.assign(latestSeen, { events, length: 0, t: -Infinity });
  for (let i = latestSeen.length; i < events.length; i++) {
    const e = events[i];
    if (e && Number.isFinite(e.t) && e.t > latestSeen.t) latestSeen.t = e.t;
  }
  latestSeen.length = events.length;
  return latestSeen.t;
}

// Heure du PC reculée (A2) : sous la plus grande heure du morceau en cours.
// 24 h au plus, rien n'est clos tant qu'elle dure ; au-delà, comme après un
// saut, la soirée en cours ne sera que découpée. Une ligne, une fois (le
// texte n'est fait que pour cette ligne).
function clockBehindOf(events, now) {
  const latest = latestEventAt(events);
  if (!(latest > now)) return false;
  const minutes = () => Math.round((latest - now) / 60000);
  if (latest - now <= EVENING_DAY_MS) {
    const key = `recul ${journal.id}`;
    if (!eveningEnd.logged.has(key)) {
      const day = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', timeZone: eveningZone() }).format(latest);
      logEveningOnce(key, `Fin de soirée : horloge du PC reculée de ${minutes()} min, rien n’est clos avant le ${day} à ${eveningHhmm(latest)}.`);
    }
    return true;
  }
  const key = `recul long ${journal.id}`;
  if (!eveningEnd.logged.has(key)) logEveningOnce(key, `Fin de soirée : horloge du PC reculée de ${minutes()} min, la soirée en cours ne sera que découpée.`);
  eveningEnd.clockJump = true;
  return false;
}

// Mémoire de la soirée pour « quelque chose à clore » (A1).
function eveningMemory() {
  let songs = 0;
  for (const p of sched.people.values()) songs += sched.songsOf(p).length;
  const sent = tracked.filter(tr => !tr.cancelled).length + (pending && !pending.cancelled ? 1 : 0);
  return { tables: [...sched.tables.values()], people: [...sched.people.values()], songs, sent };
}

// Décision de la fin de soirée sur le morceau en cours (A2, « Décision
// pure »), sans effet. withMorning : garder le M du morceau (« Avant le matin »).
function eveningEndDecision(now, { withMorning = false } = {}) {
  const cur = journal.current;
  if (!cur) return null;
  const { meta, events } = cur;
  const state = eveningMemory();
  const over = eveningOver({ events, state, startedAt: meta.startedAt, split: meta.split, now, timeZone: meta.timezone });
  if (withMorning) {
    const first = over ? over.firstActivityAt : firstActivityOf({ events, state, startedAt: meta.startedAt, split: meta.split });
    eveningEnd.morning = first == null ? null : closingMorning(first, safeTimeZone(meta.timezone).zone);
  }
  const connected = !!bridge?.ready;
  const clockBehind = clockBehindOf(events, now); // avant clockJump : un recul de plus de 24 h en est un
  // Marque durable (A2) : coupure du morceau en cours de moins de 24 h dont
  // le bandeau et la règle d'envoi ne sont pas encore faits (splitHandledAt).
  const cut = meta.split?.cut;
  const startupCut = Number.isFinite(cut) && cut !== settings.splitHandledAt && now - cut < EVENING_DAY_MS;
  const decision = eveningEndAction({
    over, startupCut, busy: serverUpdate.isBusy(), sending: connected && !!pending && !recoveredPending,
    restarting: connected && !!restartOp, blind: !!bridge?.unreadable || alertReconnect, saveError: persistenceError !== null,
    clockJump: eveningEnd.clockJump === true, clockBehind, banner: settings.autoClose || null,
    enabled: settings.autoNewEvening !== false, splitAllowed: !!journal.repairEnabled && !eveningEnd.repairFailed,
    startedAt: meta.startedAt, split: meta.split || null, now });
  return { ...decision, over };
}

// Une seule garde (A2) : une exception est rattrapée, l'attente cesse et
// l'appelant continue. origin : 'check' (calcul) ou l'exécutant en cours.
function guardEveningEnd(call, run, origin = 'check', now = Date.now()) {
  try {
    const out = run();
    // Une réussite clôt la série du calcul ; celle d'un exécutant ne se clôt
    // qu'à la fin réussie d'un exécutant.
    if (eveningEnd.series && (eveningEnd.series.origin === 'check' || origin !== 'check')) eveningEnd.series = null;
    return out;
  } catch (error) {
    eveningEnd.hold = false;
    eveningEndFailed(error, call, origin, now);
    return null;
  }
}

function eveningEndFailed(error, call, origin, now = Date.now()) {
  const message = String(error !== null && typeof error === 'object' && 'message' in error ? error.message : error);
  if (!eveningEnd.series || eveningEnd.series.message !== message) {
    eveningEnd.series = { message, origin: origin === 'check' ? 'check' : 'executor', call, since: now, cut: false, noted: false };
  }
  const series = eveningEnd.series;
  if (series.cut) return; // même série, déjà coupée : ni recoupe ni note
  const startup = call === 'startup';
  let effect = null;
  if (!startup && settings.autoNewEvening === false) effect = 'rien n’est coupé (nouvelle soirée automatique coupée)';
  else if (!startup && Number.isFinite(eveningEnd.morning) && now < eveningEnd.morning) {
    effect = `rien n’est coupé (aucune fin possible avant ${eveningHhmm(eveningEnd.morning)})`;
  }
  if (effect) {
    if (series.noted) return;
    series.noted = true;
  } else {
    series.cut = true;
    // Coupure pour de bon : un envoi en pause des droits KaraFun ne repart
    // pas à leur retour.
    setAuto(false);
    permissionPause = false;
    effect = 'envoi automatique coupé, alerte au bar';
  }
  const trace = errorTrace(error);
  appLog(`Fin de soirée : vérification en échec (${trace.name}${trace.code ? `, code ${trace.code}` : ''}, appel : ` +
    `${CHECK_CALLS[call] || call}) : ${effect}. Pile : ${trace.stack}`);
  sched.note(series.cut ? 'Fin de soirée automatique en panne : envoi automatique coupé. Préviens le mainteneur.'
    : `Fin de soirée automatique en panne : ${effect}.`, 'error');
}

// Calcul de sync() (A2, « Dans sync() ») : sans effet, sauf l'attente.
function syncEveningEnd(now = Date.now()) {
  if (settings.autoNewEvening === false || eveningEnd.keepLock) { eveningEnd.hold = false; return; }
  const decision = guardEveningEnd('sync', () => eveningEndDecision(now), 'check', now);
  if (!decision) return;
  // Exécutant en échec (série ouverte) : l'attente cesse et l'envoi continue
  // (A2, « Une seule garde ») ; la vérification de la minute le retente.
  const failing = eveningEnd.series?.origin === 'executor';
  eveningEnd.hold = DUE_ACTIONS.has(decision.action) && !refusedSplit(decision) && !failing;
  if (eveningEnd.hold || decision.action === 'keep') scheduleEveningCheck('sync');
}

// Découpage déjà refusé par le journal pour ce morceau et cette coupure :
// tous ses refus durent jusqu'au prochain démarrage (A2, runAutoSplit).
function refusedSplit(decision) {
  const refused = eveningEnd.refusedCut;
  return decision.action === 'split' && !!refused && refused.id === journal.id && refused.cut === decision.over?.at;
}

// Une seule vérification à la fois, hors de la requête en cours.
function scheduleEveningCheck(call) {
  if (eveningEnd.checking) return;
  eveningEnd.checking = true;
  routeRequest.exit(() => setImmediate(() => { eveningEnd.checking = false; checkEveningEnd(Date.now(), call); }));
}

function checkEveningEnd(now = Date.now(), call = 'minute') {
  followClock(now);
  const decision = guardEveningEnd(call, () => eveningEndDecision(now, { withMorning: true }), 'check', now);
  if (!decision) return null;
  // Interrupteur coupé (A2) : une note par matin le dit, gardée avec le jour
  // de la vérification (la soirée non close passe plusieurs matins).
  const today = settings.autoNewEvening === false && decision.over ? `matin ${eveningDay(now)}` : null;
  if (today && !eveningEnd.logged.has(today)) {
    eveningEnd.logged.add(today);
    sched.note(`Soirée du ${eveningDay(decision.over.firstActivityAt)} non close : nouvelle soirée automatique coupée.`, 'staff');
  }
  switch (decision.action) {
    case 'reset': return guardEveningEnd(call, () => runAutoReset(decision, now), 'runAutoReset', now) && decision;
    case 'split':
      if (refusedSplit(decision)) { eveningEnd.hold = false; return decision; }
      return guardEveningEnd(call, () => runAutoSplit(decision, now), 'runAutoSplit', now) && decision;
    case 'keep': return guardEveningEnd(call, () => keepMixedEvening(decision, now), 'holdPreviousEvening', now) && decision;
    case 'banner': return guardEveningEnd(call, () => holdPreviousEvening(now), 'holdPreviousEvening', now) && decision;
    case 'expire':
      delete settings.autoClose;
      eveningEnd.hold = false;
      saveNight();
      return decision;
    case 'wait':
      eveningEnd.hold = true;
      noteEveningDelay(decision, now);
      // Sauvegarde en panne : retentée à chaque vérification, car sync() ne
      // sauvegarde qu'avec KaraFun connecté ; réussie, la fin suit à la prochaine.
      if (decision.reason === 'save') saveNight();
      return decision;
    default:
      eveningEnd.hold = false;
      endEveningDelay(now);
      return decision;
  }
}

// Retard de la remise à zéro (A2, « Ce qui retarde ») : une ligne par
// raison, l'alerte et la note des 2 h, puis la fin et la durée.
function noteEveningDelay({ reason, delayed, over }, now) {
  const delay = eveningEnd.delay;
  if (!delay || delay.reason !== reason) {
    appLog(`Fin de soirée : remise à zéro de la soirée ${journal.id} retardée (${reason}), fin de soirée à ${eveningStamp(over.at)}.`);
    eveningEnd.delay = { reason, at: over.at, since: delay?.since ?? now, alerted: !!delay?.alerted };
  }
  if (delayed && !eveningEnd.delay.alerted) {
    eveningEnd.delay.alerted = true;
    sched.note(`Nouvelle soirée automatique en retard depuis ${eveningHhmm(over.at)} : ${DELAY_TEXTS[reason]}`, 'error');
  }
}
function endEveningDelay(now) {
  const delay = eveningEnd.delay;
  if (!delay) return;
  appLog(`Fin de soirée : retard de la soirée ${journal.id} terminé après ${Math.max(0, Math.round((now - delay.since) / 60000))} min.`);
  eveningEnd.delay = null;
}

// Alerte de fin de soirée du bar (A2, « Alerte du bar ») : lue dans
// eveningEnd à chaque état, jamais sauvegardée, sans aucun calcul qui
// pourrait faire échouer /api/staff/state.
function eveningIssue() {
  const { series, keepLock, delay } = eveningEnd;
  const offOutsideStartup = series && series.call !== 'startup' && settings.autoNewEvening === false;
  if (series?.cut && !offOutsideStartup) return { kind: 'check-failed', reason: null, since: series.since };
  if (eveningEnd.repairFailed) return { kind: 'repair-failed', reason: null, since: eveningEnd.repairFailed };
  if (keepLock) return { kind: keepLock.kind, reason: null, since: keepLock.since };
  if (delay?.alerted) return { kind: 'delayed', reason: delay.reason, since: delay.at };
  return null;
}

// Ouverture d'une soirée archivée (X1, openedAt) : celle de son résumé,
// jamais avant sa première activité ; sans résumé, cette première activité.
function openedAtOf(summary, firstActivityAt) {
  const opened = summary?.evening?.openedAt;
  if (!Number.isFinite(opened)) return Number.isFinite(firstActivityAt) ? firstActivityAt : null;
  return Number.isFinite(firstActivityAt) ? Math.max(opened, firstActivityAt) : opened;
}

// Personnes encore inscrites dont la dernière activité est d'avant `cut`
// (A2, « Dernière activité d'une personne »), avec leurs titres dans la file
// et ceux encore à venir dans KaraFun.
function previousPeople(cut) {
  const cur = journal.current;
  const signs = lastSignsOf(cur?.events || []);
  const first = firstActivityOf({ events: cur?.events, state: eveningMemory(), startedAt: cur?.meta.startedAt, split: cur?.meta.split });
  const { current } = analyze();
  const rows = [];
  for (const p of sched.people.values()) {
    if (p.withdrawnAt || p.nameRequired) continue;
    const seen = Number.isFinite(p.lastSeen) && first != null && p.lastSeen > first ? p.lastSeen : -Infinity;
    const last = Math.max(p.joinedAt ?? -Infinity, p.lastActionAt ?? -Infinity, seen, p.lastSungAt ?? -Infinity, signs.get(p.id) ?? -Infinity);
    if (!(last < cut)) continue;
    const inKaraFun = tracked.filter(tr => !tr.cancelled && notYetPlayed(tr) && !isOnStage(tr, current) && tr.sel.ids.includes(p.id)).length +
      (pending && !pending.cancelled && pending.sel.ids.includes(p.id) ? 1 : 0);
    rows.push({ id: p.id, queued: sched.songsOf(p).length, inKaraFun });
  }
  return rows;
}

// Personnes d'avant la coupure du bandeau du découpage (X1, previousEvening) :
// rangées par table puis par prénom, avec leurs titres (file et KaraFun) ;
// vide, et rien de calculé, sans ce bandeau.
function previousEvening() {
  const banner = settings.autoClose;
  if (banner?.kind !== 'split' || !Number.isFinite(banner.closedAt)) return [];
  const order = new Map([...sched.tables.keys()].map((id, i) => [id, i]));
  const rank = row => order.get(row.tableId) ?? order.size;
  return previousPeople(banner.closedAt).map(row => {
    const p = sched.people.get(row.id);
    return { id: p.id, name: p.name, tableId: p.tableId, table: sched.table(p.tableId, false)?.name || p.tableId,
      titles: row.queued + row.inKaraFun, inKaraFun: row.inKaraFun };
  }).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'fr'));
}

// Bandeau X1 que la page affichait (même `at`, et la sorte attendue) : sinon
// 409, BANNER_CLOSED sans bandeau, BANNER_CHANGED pour un autre (A2, X1).
function shownBanner(at, { kind = null, closed, changed }) {
  const banner = settings.autoClose;
  const refuse = (message, code) => Object.assign(new Error(message), { status: 409, code });
  if (!banner) throw refuse(closed, 'BANNER_CLOSED');
  if (typeof at !== 'number' || at !== banner.at || (kind && banner.kind !== kind)) throw refuse(changed, 'BANNER_CHANGED');
  return banner;
}

// Rappel du début de soirée : les réglages de KaraFun que la file ne voit pas
// (« Démarrer en pause », QR code). Rend le début de la soirée tant que le bar
// n'a pas répondu « C'est bon » (settings.startReminderDone, sauvegardé avec
// la soirée) : un redémarrage le garde fermé, la soirée suivante le ramène.
// Le début, et non l'identifiant : une soirée découpée garde le sien.
// Jamais en démo : le faux KaraFun n'a rien à régler.
const startReminder = () => DEMO || settings.startReminderDone === journal.startedAt ? null : journal.startedAt;

// Remise à zéro automatique (A2) : le chemin du bouton, daté de C.
function runAutoReset({ over }, now) {
  endEveningDelay(now);
  const result = clearEvening({ by: 'auto', reason: 'morning', at: over.at, firstActivityAt: over.firstActivityAt, now });
  routeRequest.exit(() => setImmediate(safeSync));
  return result;
}

// Règle d'envoi après un découpage (A2) : des personnes d'avant C ont encore
// des titres, l'envoi automatique est coupé (envoi suspendu par les droits
// KaraFun compris), et la lecture automatique si l'un est à venir dans KaraFun.
function holdPreviousTitles(cut) {
  const previous = previousPeople(cut);
  const withTitles = previous.filter(row => row.queued + row.inKaraFun > 0);
  const stopAuto = (!!settings.auto || permissionPause) && withTitles.length > 0;
  if (stopAuto) { setAuto(false); permissionPause = false; }
  if (withTitles.some(row => row.inKaraFun > 0)) { settings.autoPlay = false; settings.autoPlayHeld = false; }
  return { previous, stopAuto, titles: previous.reduce((n, row) => n + row.queued + row.inKaraFun, 0) };
}

// Découpage en direct (A2, « Soirée reprise après C ») : le journal ouvert
// est coupé à C, rien n'est retiré de la mémoire ni de KaraFun.
function runAutoSplit({ over }, now) {
  const cut = over.at;
  const zone = eveningZone();
  const before = journal.id;
  report?.ended(journalNow(), { open: true });
  const result = journal.splitAt(cut, { summarize: summarizeEvening });
  if (!result || result.refused) {
    if (result) eveningEnd.refusedCut = { id: before, cut };
    const key = `refus ${before} ${cut}`;
    if (!eveningEnd.logged.has(key)) {
      eveningEnd.logged.add(key);
      appLog(`Fin de soirée : recoupe refusée (${result?.refused || 'aucune soirée'}) pour la soirée ${before} à ${eveningStamp(cut, zone)}.`);
    }
    eveningEnd.hold = false;
    return null;
  }
  if (result.error) appLog(`Fin de soirée : découpage de la soirée ${before} écrit avec une erreur (${errorTrace(result.error).name}).`);
  endEveningDelay(now);
  forgetEveningEnd();
  announceSplit({ previousId: result.id, summary: result.summary, cut, now, firstActivityAt: over.firstActivityAt, zone });
  routeRequest.exit(() => setImmediate(safeSync));
  return result;
}

// Bandeau et règle d'envoi d'un découpage fait (en direct ou au démarrage).
function announceSplit({ previousId, summary, cut, now, firstActivityAt, zone = eveningZone() }) {
  const { previous, stopAuto, titles } = holdPreviousTitles(cut);
  const openedAt = openedAtOf(summary, firstActivityAt);
  settings.autoClose = { kind: 'split', at: now, closedAt: cut, eveningId: previousId, openedAt,
    titles: Number.isInteger(summary?.global?.songs) ? summary.global.songs : null,
    singers: Number.isInteger(summary?.global?.sang) ? summary.global.sang : null, autoStopped: stopAuto, privateEvent: false };
  settings.splitHandledAt = cut;
  const n = previous.length;
  sched.note(`Soirée du ${eveningDay(openedAt ?? cut, zone)} archivée à part.` +
    (n ? ` ${n} personne${n > 1 ? 's' : ''} de cette soirée-là ${n > 1 ? 'sont encore inscrites' : 'est encore inscrite'}.` : '') +
    (stopAuto ? ' Envoi automatique suspendu.' : ''), stopAuto ? 'error' : 'staff');
  appLog(`Fin de soirée : découpage à ${eveningStamp(now, zone)} : soirée ${previousId} archivée à part (fin ${eveningStamp(cut, zone)}), ` +
    `soirée ${journal.id} continue ; ${n} personne${n > 1 ? 's' : ''} et ${titles} titre${titles > 1 ? 's' : ''} d’avant la coupure ` +
    `encore là ; envoi automatique ${stopAuto ? 'suspendu' : 'inchangé'}.`);
  saveNight();
}

// Coupure faite par la réparation de ce démarrage, ou en direct avant une
// sauvegarde qui n'a pas suivi (A2, « Marque durable ») : bandeau du
// découpage, soirée archivée meta.split.previous avec son résumé, et règle
// d'envoi ; rien n'est recoupé.
function holdPreviousEvening(now) {
  const { split } = journal.current.meta;
  const previousId = validEveningId(split.previous) ? split.previous : null;
  eveningEnd.hold = false;
  announceSplit({ previousId, summary: previousId ? journal.summary(previousId) : null, cut: split.cut, now, firstActivityAt: null });
  return true;
}

// Découpage nécessaire mais impossible (A2, « Découpage impossible ») : la
// soirée reste telle quelle, l'envoi est coupé une fois par démarrage.
function keepMixedEvening(decision, now) {
  eveningEnd.hold = false;
  if (eveningEnd.keepLock) return decision;
  const kind = eveningEnd.repairFailed ? 'repair-failed' : 'split-off';
  eveningEnd.keepLock = { kind, since: now };
  setAuto(false);
  permissionPause = false; // pas de reprise au retour des droits KaraFun
  appLog(`Fin de soirée : découpage coupé (${kind === 'split-off' ? 'KARAOKE_REPAIR=off' : 'réparation du démarrage en échec'}) ` +
    `pour la soirée ${journal.id}, fin de soirée à ${eveningStamp(decision.over.at)} : envoi automatique coupé.`);
  if (kind === 'split-off') {
    sched.note('La soirée précédente n’a pas été close : la séparation automatique des soirées est coupée (dépannage du mainteneur). ' +
      `${EVENING_RULE} Envoi automatique coupé : réactive-le une fois la file vérifiée.`, 'error');
  }
  return decision;
}

// Données affichées par la page des statistiques : prénoms résolus au bar.
function eveningData(param) {
  const id = !param || param === 'current' ? journal.id : String(param);
  if (!id || (id !== journal.id && !validEveningId(id))) return null;
  return journal.read(id);
}

function statsView(saved) {
  const live = !!saved.current;
  const stats = computeStats({ meta: saved.meta, events: saved.events, now: Date.now(), live });
  const people = {}, tables = {};
  for (const [id, row] of Object.entries(saved.meta.roster || {})) people[id] = row.name || '?';
  for (const [id, row] of Object.entries(saved.meta.tables || {})) tables[id] = row.name || id;
  const nameOf = id => people[id] || 'Inconnu';
  const tableName = id => tables[id] || (/^\d+$/.test(String(id)) ? `Table ${id}` : String(id));
  // Qui a clos la soirée (A5) : meta.closedBy, sinon le by de sa ligne
  // evening.closed ; 'auto' fait dire « soirée close automatiquement à HH:MM »
  // (endedAt, C) sous le titre de la page.
  const closedBy = typeof saved.meta.closedBy === 'string' ? saved.meta.closedBy : stats.evening.closedBy;
  return { evening: { id: saved.meta.eveningId, startedAt: stats.evening.startedAt, endedAt: stats.evening.endedAt, current: live,
    truncated: !!saved.truncated, closedBy }, names: { people, tables }, stats, insights: insights(stats, { nameOf, tableName }),
    generatedAt: Date.now(), journalError: live ? journal.lastError : null };
}

// Titres les plus joués, toutes soirées confondues (demande du 20 décembre
// 2026) : des titres et des comptes, aucun prénom. Une soirée close ne change
// plus : ses passages sont gardés en mémoire, sous sa fin et l'état de sa
// réparation (qui peut la réécrire), et son résumé n'est lu qu'une fois par
// démarrage. Le résumé n'est cru que s'il a le format des statistiques et une
// liste de passages ; sinon la soirée est relue dans son journal, et si rien
// ne se lit elle est comptée à part (« illisible »). La soirée en cours est
// recalculée à chaque demande.
const songPassages = new Map();
function eveningPassages(row) {
  if (row.current) {
    const saved = journal.read(row.id);
    return saved ? playedTitles(computeStats({ meta: saved.meta, events: saved.events, now: Date.now(), live: true }).timeline.stages) : null;
  }
  const stamp = `${row.endedAt}|${row.repair}|${row.split}`;
  const kept = songPassages.get(row.id);
  if (kept?.stamp === stamp) return kept.passages;
  const summary = journal.summary(row.id);
  let stages = summary?.format === 'karaoke-evening-stats' && Array.isArray(summary.timeline?.stages) ? summary.timeline.stages : null;
  if (!stages) {
    const saved = journal.read(row.id);
    if (saved) stages = computeStats({ meta: saved.meta, events: saved.events, now: Date.now(), live: false }).timeline.stages;
  }
  if (!stages) return null;
  const passages = playedTitles(stages);
  songPassages.set(row.id, { stamp, passages });
  return passages;
}
// Une soirée par tour de boucle : la file et les téléphones passent entre
// deux lectures (des centaines de soirées au fil des mois), et deux demandes
// en même temps partagent le même calcul. Ne rejette jamais à cause d'une
// soirée : celle qui lève est comptée illisible.
let songStatsRun = null;
function songStats() {
  songStatsRun ||= (async () => {
    const rows = journal.list(), evenings = [];
    for (const row of rows) {
      let passages = null;
      try { passages = eveningPassages(row); } catch (_) { passages = null; }
      // `at` : l'ouverture de la soirée, celle du menu « Soirée » des statistiques.
      evenings.push({ id: row.id, at: row.openedAt ?? row.startedAt ?? null, passages });
      await new Promise(resolve => setImmediate(resolve));
    }
    const listed = new Set(rows.map(row => row.id));
    for (const id of [...songPassages.keys()]) if (!listed.has(id)) songPassages.delete(id);
    return { ...songTotals(evenings), generatedAt: Date.now() };
  })().finally(() => { songStatsRun = null; });
  return songStatsRun;
}

// Page du bar refusée, le plus souvent par un lien d'avant : quoi faire, sans adresse
// ni clé. Mode PC : le QR change à chaque démarrage. Mode serveur : mot de passe du
// bar ou connexion de l'hébergeur, qui n'a pas toujours de QR.
const STAFF_PAGE_REFUSED = SERVER ? 'Réservé au bar. Rouvre la page du bar en te connectant comme la première fois.' :
  'Réservé au bar. Rescanne le QR de la page du bar, ou ouvre-la sur le PC du karaoké.';

function statsRoute(p, u, req, res) {
  if (!isStaff(req, u)) return send(res, 403, p === '/stats' ? STAFF_PAGE_REFUSED : { error: 'Réservé au bar' },
    p === '/stats' ? 'text/plain; charset=utf-8' : undefined);
  if (p === '/stats') return sendFile(res, 'stats.html', 'text/html; charset=utf-8');
  if (p === '/api/staff/stats/evenings') return send(res, 200, { current: journal.id, evenings: journal.list() });
  // Réponse différée : ses deux issues répondent ici (un rejet rendu au
  // gestionnaire des requêtes, hors de son try, arrêterait la file).
  if (p === '/api/staff/stats/songs') {
    return songStats().then(data => send(res, 200, data), () => send(res, 500, { error: 'Titres joués illisibles pour le moment.' }));
  }
  const param = u.searchParams.get('evening');
  const saved = eveningData(param);
  if (!saved) return send(res, 404, { error: 'Soirée introuvable.' });
  if (p === '/api/staff/stats') return send(res, 200, statsView(saved));
  const names = u.searchParams.get('names') === '1';
  const data = exportEvening({ meta: saved.meta, events: saved.events, now: Date.now(), live: !!saved.current, names, app: BUILD });
  // Nom du fichier : l'ouverture de la soirée, la même que le menu des
  // statistiques (A5), d'après l'identifiant demandé et validé, jamais celui
  // écrit dans meta.json.
  const id = saved.current ? journal.id : String(param);
  const filename = exportFileName({ id, openedAt: journal.openedAt(id), timeZone: saved.meta.timezone, names });
  return send(res, 200, JSON.stringify(data, null, 1), 'application/json; charset=utf-8',
    { 'Content-Disposition': `attachment; filename="${filename}"` });
}

// ------------------------------------------------------------------ duo improvisé noté au bar
// Passage visé par le bar : titre suivi dans KaraFun (`queueId`), ou entrée
// des derniers passages (`stageEntryId`), qui garde le reçu après la chanson.
function staffDuoTarget(body, missing = 'Passage introuvable : il a peut-être déjà été effacé des derniers passages.') {
  if (body.stageEntryId != null && body.stageEntryId !== '') {
    const entry = sched.stageHistory.find(item => String(item.id) === String(body.stageEntryId));
    if (!entry) throw new Error(missing);
    const tr = entry.endedAt || !entry.entryId ? null : tracked.find(item => item.sel.song?.entryId === entry.entryId) || null;
    return { tr, entry };
  }
  const tr = tracked.find(item => String(item.queueId) === String(body.queueId));
  if (!tr) throw new Error(missing);
  const entryId = tr.sel.song?.entryId;
  const entry = entryId ? [...sched.stageHistory].reverse().find(item => !item.endedAt && item.entryId === entryId) || null : null;
  return { tr, entry };
}
const staffDuoRecord = target => target.tr?.sel.staffDuo || target.entry?.staffDuo || null;

// L'invité a rechanté (ou un autre de ses titres est parti dans KaraFun)
// depuis le duo : son tour a déjà été recompté, l'annulation n'est plus juste.
function staffDuoTooLate(record) {
  const pid = record.partnerId;
  const pulled = new Set((record.pulled || []).map(item => item.entryId).filter(Boolean));
  const sangAgain = sched.stageHistory.some(item => item.at >= record.at && item.entryId !== record.entryId &&
    item.ids.includes(pid));
  const sentAgain = tracked.some(item => !item.cancelled && item.sel.ids.includes(pid) && (item.addedAt || 0) >= record.at &&
    item.sel.song?.entryId !== record.entryId && !pulled.has(item.sel.song?.entryId));
  return sangAgain || sentAgain ? `Trop tard : ${sched.people.get(pid)?.name || 'ce chanteur'} a déjà rechanté` : null;
}

// Défait le duo noté : crédits, passage, derniers passages et titres de
// l'invité retirés de KaraFun (gardés s'ils y sont encore). Renvoie la
// phrase à ajouter au message du bar.
function undoStaffDuo(target, record) {
  // Titres encore dans KaraFun, lus avant tout changement : KaraFun illisible
  // (panne de la mise à jour), l'annulation est refusée sans rien défaire,
  // au lieu de lever à moitié faite.
  const inKaraFun = new Set(analyze().upcoming.map(item => String(item.queueId)));
  const partner = sched.people.get(record.partnerId);
  sched.staffUncountPartner(record, target.tr?.sel || null, tracked.map(item => item.sel));
  if (target.tr) {
    const sel = target.tr.sel;
    const index = sel.ids.indexOf(record.partnerId);
    if (index > 0) { sel.ids.splice(index, 1); sel.names.splice(index, 1); }
    sel.kind = record.kindBefore || 'solo';
    if (record.labelBefore) sel.label = record.labelBefore;
  }
  if (target.entry) {
    sched.setStagePeople(target.entry, target.entry.ids.filter(pid => pid !== record.partnerId), record.kindBefore || 'solo');
    delete target.entry.staffDuo;
    if (target.entry.sung) settleSung(target.entry.sung, target.entry.ids);
  }
  const kept = [], back = [];
  for (const item of record.pulled || []) {
    const tr = item.entryId ? tracked.find(x => x.sel.song?.entryId === item.entryId) : null;
    if (tr?.pulled?.reason === 'duo' && inKaraFun.has(String(tr.queueId))) {
      // Un retrait jamais envoyé (noté pendant l'alerte d'un message illisible)
      // ne peut plus aboutir : rien à rendre si le titre disparaît ensuite.
      if (tr.removeRequestedAt) tr.unpulled = { reason: 'duo', at: Date.now() };
      tr.pulled = null;
      tr.removeRequestedAt = 0;
      kept.push(item.title);
    } else if (!tr && pending?.pullOnAck === 'duo' && pending.sel.song?.entryId === item.entryId) {
      delete pending.pullOnAck;
      kept.push(item.title);
    } else if (!tr || tr.pulled) back.push(item.title);
  }
  const name = partner?.name || 'ce chanteur';
  const list = titles => titles.map(title => `« ${title} »`).join(', ');
  return (kept.length ? ` ${list(kept)} de ${name} reste dans KaraFun.` : '') +
    (back.length ? ` ${list(back)} est de nouveau en tête de la liste de ${name}.` : '');
}

// Pour la page du bar : partenaire noté et annulation encore possible.
function staffDuoView(record) {
  if (!record) return null;
  const late = staffDuoTooLate(record);
  return { partnerId: record.partnerId, partnerName: sched.people.get(record.partnerId)?.name || '?',
    at: record.at, canUndo: !late, reason: late };
}

// ------------------------------------------------------------------ vues
const fmtSong = (s) => s ? { entryId: s.entryId || null, songId: s.songId, title: s.title, artist: s.artist, img: coverUrl(s.img), duration: s.duration || null,
  settings: s.settings || null,
  // Duo ouvert (« Qui veut chanter en duo avec moi ? ») : pas encore de
  // partenaire ; `note`, ce que son auteur dit chercher (texte libre nettoyé
  // par Scheduler#openDuet, lu par toute la salle : toujours rendu en texte).
  duet: s.duet?.state === 'open' ? { state: 'open', kind: 'duo', ...(s.duet.note ? { note: s.duet.note } : {}) } :
    s.duet ? { partnerName: sched.people.get(s.duet.partnerId)?.name || 'Un chanteur', state: s.duet.state, kind: s.duet.kind || 'duo',
    // Invitation en attente : vue ou non sur le téléphone de l'invité.
    ...(s.duet.state === 'pending' ? { seen: !!s.duet.seenAt } : {}),
    // Duo né d'un appel : « Chanter seul » plutôt qu'« Annuler duo ».
    ...(s.duet.call ? { call: true } : {}) } : null } : null;
// Titre d'une personne que le téléphone gère (tablePeople) : un duo né d'un
// appel nomme aussi les personnes écartées de l'appel (`excludedNames` :
// invitation refusée, partenaire retiré ou remplacé, candidat refusé), que
// « Changer de partenaire » cite parmi celles qui ne pourront plus postuler
// (relecture de 281cf3b) : prénom et table (passageLabel, « Max · Table 3 »),
// un prénom n'étant unique qu'à sa table (relecture de e375fe2), et alors le
// partenaire aussi (`partnerLabel`), pour que la phrase ne mêle pas « Léa » et
// « Léa · Table 3 » (relecture de 4c6c2af). Jamais dans la file publique, sur
// une autre table ni pour un autre téléphone de la table (fmtSong).
const fmtTableSong = (s) => {
  const out = fmtSong(s);
  const ids = Array.isArray(s?.duet?.call?.excludedIds) ? s.duet.call.excludedIds : [];
  const names = ids.filter(pid => pid !== s.duet.partnerId).map(pid => sched.passageLabel([pid])).filter(Boolean);
  if (out?.duet && names.length) {
    out.duet.excludedNames = names;
    const partner = s.duet.partnerId ? sched.passageLabel([s.duet.partnerId]) : '';
    if (partner) out.duet.partnerLabel = partner;
  }
  return out;
};

// Nom affiché d'un passage suivi : recalculé à partir de ses personnes
// (Scheduler#passageLabel), jamais repris du texte enregistré, si bien
// qu'une soirée commencée avant la mise à jour s'affiche au nouveau format.
// `sel.label` reste le nom envoyé à KaraFun : il sert seulement à y
// reconnaître le titre. Une personne qui n'est plus dans la soirée : le texte
// enregistré, sans le groupe individuel.
function shownLabel(sel) {
  const ids = Array.isArray(sel?.ids) ? sel.ids : [];
  if (ids.length && ids.every(pid => sched.people.has(String(pid)))) return sched.passageLabel(ids);
  return withoutSoloGroup(sel?.label || '');
}
// Prénoms d'un passage envoyé : ceux d'aujourd'hui (prénom changé, soliste
// homonyme numéroté à la reprise), sinon ceux notés à l'envoi.
function passageNames(sel) {
  return (sel?.ids || []).map((pid, i) => sched.people.get(String(pid))?.name || sel.names?.[i]).filter(Boolean).join(' & ');
}

// Ligne de KaraFun que l'application ne suit pas (ajoutée à la main, ou
// envoyée avant la mise à jour puis perdue) : le nom du groupe individuel
// (« Léa · En solo », « Léa & Max · En solo + Table 4 ») est retiré à
// l'affichage. Le nom actuel du groupe compte, et son nom par défaut.
function withoutSoloGroup(singer) {
  const text = String(singer || '');
  const cut = text.lastIndexOf(' · ');
  if (cut < 0) return text;
  const solo = new Set(['En solo', ...[...sched.tables.values()].filter(t => t.individual).map(t => t.name)]);
  const parts = text.slice(cut + 3).split(' + ');
  const kept = parts.filter(part => !solo.has(part.trim()));
  if (kept.length === parts.length) return text;
  return kept.length ? `${text.slice(0, cut)} · ${kept.join(' + ')}` : text.slice(0, cut);
}

// Chanteurs d'un passage avec leur table (`individual` : groupe des
// solistes, dont le nom ne s'affiche jamais à côté d'un prénom).
function singersOf(ids = []) {
  return ids.map(pid => sched.people.get(pid)).filter(Boolean).map(p => {
    const table = sched.table(p.tableId, false);
    return { id: p.id, name: p.name, table: table?.name || '', individual: !!table?.individual };
  });
}

function describe(item, byQid) {
  const tr = byQid.get(item.queueId);
  return {
    singers: tr ? singersOf(tr.sel.ids) : [],
    ours: !!tr, queueId: item.queueId || null,
    singer: tr ? shownLabel(tr.sel) : withoutSoloGroup(item.singer || (isBattleItem(item) ? 'Battle collective' : '')),
    // Pour nos titres, le catalogue KaraFun choisi par le chanteur fait foi.
    title: (tr && tr.sel.song.title) || item.title || '', artist: (tr && tr.sel.song.artist) || item.artist || '',
    img: coverUrl(tr ? tr.sel.song.img : item.img),
    kind: tr?.sel.kind || (isBattleItem(item) ? 'battle' : null),
    ids: tr ? tr.sel.ids : [], photos: tr ? tr.sel.ids.filter(pid => (sched.people.get(pid) || {}).photo).map(pid => `/photo/${pid}`) : [],
  };
}

// Chaque personne inscrite (même sans chanson) a une voix pour la Battle. Un
// QR ouvert sans prénom ne compte pas : il empêcherait le vote de se clore.
function battleElectorate() {
  return [...sched.people.values()].filter(person => !person.withdrawnAt && !person.nameRequired).map(person => person.id);
}
// Vote Battle ouvert : les personnes arrivées depuis (table, bar, QR solo,
// événement privé) ou qui viennent de saisir leur prénom votent aussi.
// Appelé après chaque action (routes POST) et avant chaque vote.
function syncBattleElectorate() {
  if (battleVote.ballot?.phase === 'voting') battleVote.admit(battleElectorate());
}

// Duo déjà chargé dans KaraFun, vu par l'une de ses deux personnes : rôle et
// retrait encore possible (pas commencé, pas en train de sortir de KaraFun).
function sentDuo(tr, p, current) {
  if (tr.sel.ids.length < 2) return {};
  const owner = sched.people.get(tr.sel.ids[0]);
  const guest = sched.people.get(tr.sel.ids[1]);
  return { duo: { role: tr.sel.ids[0] === p.id ? 'owner' : 'guest', ownerId: tr.sel.ids[0],
    ownerName: owner?.name || tr.sel.names?.[0] || '', guestName: guest?.name || tr.sel.names?.[1] || '' },
  canLeave: !tr.cancelled && !tr.pulled && !tr.absent && !tr.startedAt && !isOnStage(tr, current) };
}

// Lien « Rejoindre la Battle » des téléphones : la télécommande KaraFun du
// bar (le code saisi au bar), seulement tant qu'une Battle, suivie par
// l'application ou ajoutée dans KaraFun, est en tête de KaraFun une fois la
// scène libre (KaraFun montre alors son QR) ou sur scène : pas pendant le
// titre d'avant, qui garde les clients sur la page jusqu'au QR.
// Jamais avant (vote, envoi), ni après, ni en démo ou sans code. Au départ de
// la Battle (`battleStarting`), et KaraFun déconnecté pendant qu'elle passe,
// le suivi garde le lien, sans quoi un téléphone croirait la Battle finie.
// KaraFun déconnecté, sa file n'est plus lue (`analyze` la rend vide).
function battleJoinUrl() {
  if (DEMO || !CODE) return null;
  // Relu après un vote (routeRead) : sans lien si KaraFun ne se lit plus.
  const view = routeRead(analyze);
  if (!view) return null;
  const { current, upcoming } = view;
  return isBattleItem(current) || (!current && isBattleItem(upcoming[0])) || battleStarting() ? `https://www.karafun.fr/${CODE}` : null;
}

// Personnes présentes et nommées parmi celles que gère le téléphone qui
// demande (`managed`) : seules elles rejoignent un duo ouvert ou la Battle.
function presentManaged(managed) {
  return [...(managed || [])].map(pid => sched.people.get(pid)).filter(p => p && !p.withdrawnAt && !p.nameRequired);
}

// Vue Battle d'un téléphone (état et réponses des routes de la table) : sans
// le suivi de l'ajout à KaraFun ni ses consignes, que seule la page du bar
// lit ; électeurs et votants de sa table, ou de la personne seule sur un
// groupe individuel (« En solo »). `joinUrl` : « Rejoindre la Battle ». Il
// porte le code de la télécommande KaraFun du bar : seul un téléphone qui
// gère une personne présente et nommée (`managed`, presentManaged) le reçoit,
// jamais une lecture de la table avec le seul secret de son QR, qui reste le
// même d'une soirée à l'autre (et s'ouvre de partout en mode serveur).
function battleForPhone(battle, tableId, person, managed) {
  const out = { ...battle };
  delete out.automation;
  out.joinUrl = presentManaged(managed).length ? battleJoinUrl() : null;
  const individual = !!sched.table(tableId, false)?.individual;
  const shown = id => individual ? id === person?.id : sched.people.get(id)?.tableId === tableId;
  out.eligiblePersonIds = (battle.eligiblePersonIds || []).filter(shown);
  out.votedPersonIds = (battle.votedPersonIds || []).filter(shown);
  return out;
}

// Premier passage de la soirée (règle 1, rotation.js#_pick), montré à toute
// la salle (demande du 30 novembre 2026 : « Ah, c'est la première fois qu'il
// chante ») : personne du passage n'avait chanté un de ses titres avant lui ;
// un duo où l'on était invité ne compte pas (1er décembre 2026). Envoyé à
// KaraFun (`sent`), il compte déjà pour son auteur.
function firstPassage(sel, sent) {
  const owners = new Set(sel.consumedIds || sel.ids.slice(0, 1));
  return sel.ids.every(pid => {
    const p = sched.people.get(pid);
    return !!p && (p.sung || 0) === (sent && owners.has(pid) ? 1 : 0);
  });
}

// « Léa accepte de chanter… » : montré tant que ce duo est à venir, plus une fois
// commencé, retiré ou défait.
const DUO_AGREED = new Set(['duoAccepted', 'duoAdded', 'joinAccepted', 'openAccepted', 'openAutoChosen']);
function duoAhead(p, { name, title }) {
  const isIt = (ids, song) => ids.includes(p.id) && song?.title === title && ids.some(id => id !== p.id && sched.people.get(id)?.name === name);
  return [...sched.people.values()].some(owner => sched.songsOf(owner).some(song => song.duet?.state === 'accepted' && isIt([owner.id, song.duet.partnerId], song))) ||
    [...tracked.filter(tr => !tr.cancelled && notYetPlayed(tr)), pending].some(sent => !!sent && isIt(sent.sel.ids, sent.sel.song));
}

// `managed` : personnes gérées par le téléphone qui demande, seules à
// recevoir leurs messages (voir Scheduler#notify).
function publicState(person, tableId, managed = null) {
  const { current, upcoming } = shownState();
  const presence = presenceCandidate();
  const presenceOpen = presenceQuestions(presence);
  const presenceMissingIds = new Set(presenceMissing(presence));
  const presenceOf = new Map(presenceOpen.flatMap(ask => ask.missing.map(pid => [pid, ask])));
  const presenceEntries = new Set(presenceOpen.map(({ turn }) => turn.song?.entryId));
  const byQid = new Map(tracked.map(tr => [tr.queueId, tr]));
  // Durée moyenne d'un titre, et d'un début de titre au suivant (écart
  // mesuré entre deux titres compris) : chaque passage prévu en tient compte.
  const slot = sched.avgSlotSec() * 1000, gap = sched.songGapSec() * 1000, step = slot + gap;
  const curTr = current ? tracked.find(tr => isOnStage(tr, current)) : null;
  // Heure de fermeture fixée : heures affichées, repère et arrêt partent de la
  // même fin de scène (stageFreeAt) ; sinon, le passage moyen. Écart compris.
  // Chansons permises par l'hébergeur : pas d'heure pour celles qui n'ont plus de place.
  const room = songRoom();
  const paused = room <= 0 && ((!upcoming.length && !pending) || allowanceHoldsHead({ upcoming }));
  // KaraFun lâché par le bar, ou soirée fermée : aucune heure ne tient non plus.
  const timeless = paused || !!karafunReleased;
  const firstFreeAt = !current ? Date.now() : closingAt() != null ? stageFreeAt(current)
    : (curTr && curTr.startedAt) ? curTr.startedAt + step : Date.now() + slot / 2 + gap;
  const stage = current ? describe(current, byQid) : null;
  if (stage) stage.progress = stageProgressView(current, stage.kind, Date.now());
  const queue = upcoming.map((it, i) => ({ ...describe(it, byQid),
    source: 'karafun', pos: i + 1, eta: timeless ? null : firstFreeAt + i * step,
    waitingPresence: i === 0 && presence?.source === 'karafun' && presenceMissingIds.size > 0,
    name: byQid.has(it.queueId) ? passageNames(byQid.get(it.queueId).sel) :
      withoutSoloGroup(it.singer || (isBattleItem(it) ? 'Battle collective' : 'KaraFun')),
    song: fmtSong(byQid.get(it.queueId)?.sel.song || it), table: byQid.has(it.queueId) ? sched.passageTables(byQid.get(it.queueId).sel.ids).join(' + ') : '',
    // Pistes vocales du titre annoncées par KaraFun (4 chœurs, 5, 6… voix guides).
    tracks: songTracksOf(it),
    isNew: byQid.has(it.queueId) && firstPassage(byQid.get(it.queueId).sel, true),
  }));
  if (pending) queue.push({ source: 'envoi', ours: true, queueId: null,
    pos: queue.length + 1, eta: timeless ? null : firstFreeAt + queue.length * step,
    singer: shownLabel(pending.sel), name: passageNames(pending.sel),
    title: pending.sel.song.title, artist: pending.sel.song.artist,
    ids: pending.sel.ids, kind: pending.sel.kind, song: fmtSong(pending.sel.song), singers: singersOf(pending.sel.ids),
    table: sched.passageTables(pending.sel.ids).join(' + '), isNew: firstPassage(pending.sel, false) });
  // La file affichée montre aussi les titres dont la présence sera demandée
  // plus tard. Seul le prochain reçoit l'alerte et bloque l'envoi réel.
  const ready = sched.presenceView(pending ? (pending.sel.consumedIds || pending.sel.ids) : [], pending ? pending.sel : null);
  for (const [i, v] of ready.entries()) queue.push({ source: 'helper', ours: true, queueId: null,
    pos: queue.length + 1, eta: i < room && !timeless ? firstFreeAt + queue.length * step : null,
    singer: v.label, name: v.name, title: v.song.title, artist: v.song.artist,
    id: v.ids[0], ids: v.ids, kind: v.kind, song: fmtSong(v.song), table: v.table, tableId: v.tableId,
    singers: singersOf(v.ids),
    qi: v.qi, over: v.over, cap: v.cap, confirmed: v.confirmed, future: !!v.future,
    waitingPresence: presenceEntries.has(v.entryId),
    isNew: !v.future && firstPassage(v, false),
    guaranteed: !v.future && sched.reservedNext?.personId === v.ids[0],
    // Titre retiré de KaraFun pour une priorité du bar : pas un « Pas prêt ».
    deferred: !v.future && sched.isDeferred(sched.people.get(v.ids[0])) &&
      !sched.people.get(v.ids[0]).deferral.afterPriority });
  // « 1re fois » dans l'ordre affiché : une personne qui chante un de ses
  // titres plus haut (sur scène, envoi en cours, titre prévu avant) n'a plus
  // son premier passage plus bas (relecture du 1er décembre 2026). Un duo où
  // elle n'est qu'invitée, plus haut, ne le lui prend pas, comme dans la file
  // d'attente. L'auteur d'un passage est son premier chanteur.
  const counted = ids => ids.slice(0, 1);
  const seen = new Set(counted(stage?.ids || []));
  for (const item of queue) {
    if (item.isNew && (item.ids || []).some(pid => seen.has(pid))) item.isNew = false;
    for (const pid of counted(item.ids || [])) seen.add(pid);
  }
  // Heure de fermeture : titres qui passeront encore avant elle (la moitié
  // d'un titre moyen avant l'heure).
  const closing = closingView(queue, firstFreeAt, slot, step);
  if (closing) for (const item of queue) item.afterClosing = item.eta !== null && !(Number.isFinite(item.eta) && item.eta + slot / 2 <= closing.at);
  // « Pas prêt » : un titre déjà chargé dans KaraFun, ou le prochain passage
  // encore à envoyer, peut être repoussé par ses chanteurs.
  // Personne → titre concerné, tant que ce titre peut encore laisser passer
  // une chanson (DEFER_MAX par titre pour toute la soirée).
  // Sans autre passage prêt à chanter avant lui, un report laisserait la
  // scène vide : « Pas prêt » n'est pas proposé (deferAlone l'explique).
  const deferrable = new Map(), deferAlone = new Set();
  const allowDefer = (ids, song) => {
    if (sched.deferredSongsOf(song) >= DEFER_MAX) return;
    if (othersCanPass(ids, ready)) ids.forEach(id => deferrable.set(id, song));
    else ids.forEach(id => deferAlone.add(id));
  };
  for (const tr of tracked) {
    if (!tr.cancelled && !tr.pulled && !tr.absent && !tr.startedAt && !isOnStage(tr, current)) allowDefer(tr.sel.ids, tr.sel.song);
  }
  const firstHelper = ready.find(v => !v.future && !sched.isDeferred(sched.people.get(v.ids[0])));
  if (firstHelper) allowDefer(firstHelper.ids, firstHelper.song);
  if (pending) pending.sel.ids.forEach(id => deferrable.delete(id));
  const deferralOf = pid => {
    const active = sched.deferralFor(pid);
    if (active) return { remaining: active.remaining, total: active.total,
      canDeferMore: active.total < DEFER_MAX && othersCanPass(sched.people.get(active.ownerId)?.deferral?.ids || [pid], ready) };
    // Titre en train de sortir de KaraFun : pas d'autre report avant son retour.
    const pulling = tracked.find(tr => tr.pulled?.reason === 'defer' && tr.sel.ids.includes(pid));
    const owner = pulling && sched.people.get(pulling.sel.ids[0]);
    return owner?.deferral ? { remaining: owner.deferral.remaining, total: owner.deferral.total,
      pendingRemoval: true, canDeferMore: false } : null;
  };
  const sentJoinRequests = sched.duetJoinRequestsByPerson();
  // Invitations reçues, sauf celle dont le titre part déjà dans KaraFun : elle
  // expirera à son accusé (on ne peut plus l'accepter).
  const sending = sendingEntryId();
  const invitesFor = p => sched.duetInvites(p).filter(inv => inv.entryId !== sending).map(inv => ({ entryId: inv.entryId,
    fromName: sched.people.get(inv.fromId)?.name || 'Un chanteur', song: fmtSong(inv.song) }));
  const next = queue[0] || null;
  const nextEta = next?.eta || null;
  const confirmedForPage = p => !!sched._confirmedRecently(p) ||
    tracked.some(tr => tr.sel.ids.includes(p.id) && tr.sel.presenceConfirmed);
  const needsPresence = p => presenceOf.has(p.id) &&
    !(stage?.ours && stage.ids.includes(p.id));
  // Le téléphone annonce chaque demande, même sans avoir vu la précédente
  // s'effacer (`presenceAsk`) ; `presenceEarly` : elle peut passer plus tôt, si
  // le prochain ne répond pas.
  // `presenceNow` : la chanson est finie, son tour est là ; le téléphone sonne
  // une seconde fois.
  const presenceFields = p => {
    if (!needsPresence(p)) return {};
    const { turn, early } = presenceOf.get(p.id), key = presenceKey(turn);
    if (early) return { presenceAsk: key, presenceEarly: true };
    return presence?.source === 'helper' && turn === presence && presenceTurnNow(turn) ? { presenceAsk: `${key}:now`, presenceNow: true } : { presenceAsk: key };
  };
  const waiting = sched.Q.map(pid => sched.people.get(pid)).filter(p => p && !p.song && !tracked.some(tr => tr.sel.ids.includes(p.id)))
    .map(p => ({ id: p.id, name: p.name, table: sched.table(p.tableId, false)?.name || '' }));

  const bar = barIdentity.view();
  const out = {
    now: Date.now(),
    ...(bar ? { bar } : {}),
    karafun: { connected: !!(bridge && bridge.connected), ready: !!(bridge && bridge.ready), demo: DEMO,
      ...(karafunReleased ? { released: true } : {}) },
    ...(paused ? { paused: true } : {}),
    // Un écran de salle est allumé : la page des chanteurs le dit.
    ...(roomScreens.live() ? { roomScreen: true } : {}),
    stage, next, nextEta, queue, waiting, internalCount: sched.Q.length, closing,
    catalogAvailable: !!(CODE && bridge?.ready),
    guaranteed: sched.reservedNext ? 1 : 0,
    avgSlotMin: Math.round(sched.avgSlotSec() / 6) / 10,
    // Temps entre deux titres compté dans les heures estimées (diagnostic du bar).
    songGapSec: Math.round(sched.songGapSec()), songGapMeasured: sched.songGapSamples.length >= SONG_GAP_MIN_SAMPLES,
    rules: { protectTop: sched.opts.protectTop, requirePresence: sched.opts.requirePresence,
      // File d'attente (mode par défaut), pour la phrase qui explique l'ordre
      // aux clients ; son avance suit, mais leur page ne l'affiche plus
      // (décision du gérant du 19 décembre 2026). Ses deux réglages aussi :
      // la phrase dit que les tables alternent, et « 1re fois » que ce
      // passage est prioritaire quand les premiers passages passent d'abord.
      // Jamais les bonus : ils restent au bar.
      // `waitLine` : toujours vrai, lu par une page ouverte avant la v4.4.0.
      waitLine: true, lineHeadStartMin: sched.opts.lineHeadStartMin,
      lineTableTurn: sched.opts.lineTableTurn !== false, lineFirstFirst: sched.opts.lineFirstFirst === true,
      // Durée maximale des titres (secondes, null : pas de limite).
      maxSongSec: maxSongLimit(), duoOnly: !!settings.duoOnly },
    log: sched.log.slice(-30).reverse(),
    v: sched.version,
    // « registered » : personnes qui pourraient voter. En dessous du minimum
    // de votants, les téléphones ne proposent pas de Battle.
    battle: { ...battleVote.view(), registered: battleElectorate().length },
    // Réglages de titre : interrupteur du bar (et télécommande qui les
    // connaît), plages de KaraFun, valeurs par défaut.
    songSettings: { enabled: settings.singerSongSettings !== false && bridge?.songSettingsAvailable?.() !== false,
      ranges: songRanges(), defaults: songDefaults() },
  };

  // Duos ouverts des autres (« Qui veut chanter en duo avec moi ? ») : seules
  // les personnes présentes et nommées gérées par ce téléphone peuvent les
  // rejoindre, jamais leur auteur ; sans elles, rien n'est envoyé. Tous, du
  // plus récent au plus ancien, sauf celui dont le titre part déjà dans
  // KaraFun (en solo) : c'est le seul moyen de les rejoindre, et en « Duos
  // uniquement » un duo retenu n'est pas dans la file. La page replie
  // l'affichage (client.html, renderInfos).
  // `applicants` : candidatures reçues (chaque téléphone retrouve les
  // siennes dans sentJoinRequests). Une personne écartée de l'appel (refus,
  // retrait, partenaire remplacé : Scheduler#_reopenCall ; candidat refusé :
  // Scheduler#answerDuetJoin) ne le voit pas.
  const volunteers = presentManaged(managed);
  if (volunteers.length) {
    out.openDuets = sched.openDuets().filter(open => open.entryId !== sending).map(open => ({
      ownerId: open.owner.id, ownerName: open.owner.name, ownerLabel: sched.passageLabel([open.owner.id]),
      entryId: open.entryId, openedAt: open.openedAt, ...(open.note ? { note: open.note } : {}),
      ...(sched._joinRequests(open.song).length ? { applicants: sched._joinRequests(open.song).length } : {}),
      song: { songId: open.song.songId, title: open.song.title, artist: open.song.artist, img: coverUrl(open.song.img), duration: open.song.duration || null },
      volunteerIds: volunteers.filter(p => p.id !== open.owner.id && !sched._excludedFrom(open.song, p.id)).map(p => p.id) }))
      .filter(open => open.volunteerIds.length);
  }

  const guestDuosOf = person => {
    const duos = [];
    for (const owner of sched.people.values()) for (const song of sched.songsOf(owner)) {
      if (song.duet?.partnerId === person.id && song.duet.state === 'accepted') {
        // `reopens` : s'en retirer rouvre l'appel (duo né d'un appel, ou
        // « Duos uniquement » sur un titre du catalogue), pas un solo.
        duos.push({ entryId: song.entryId, ownerId: owner.id, fromName: owner.name, song: fmtSong(song),
          ...(sched._mayReopen(song, song.duet, 'left') ? { reopens: true } : {}) });
      }
    }
    return duos;
  };

  out.people = [...sched.people.values()].filter(p => !tableId || p.tableId === tableId)
    .map(p => ({ id: p.id, name: p.name,
    table: sched.table(p.tableId, false)?.name || p.tableId, tableId: p.tableId,
    busy: false }));

  const tid = person ? person.tableId : (tableId ? String(tableId) : null);
  if (tid) {
    // La file commune reste publique, mais les personnes sans titre et le
    // journal des actions des autres tables ne concernent pas ce téléphone.
    out.page = pageTold(PHONE_PAGE);
    const hostLink = clientLink.shown();
    if (hostLink) out.hostLink = hostLink;
    const next = nextEvening.at({ singing: true });
    if (next) out.nextEvening = next;
    out.waiting = out.waiting.filter(item => sched.people.get(item.id)?.tableId === tid);
    delete out.log;
    if (paused && !closing?.passed) out.closing = null; // aucun titre promis avant l'heure
    out.battle = battleForPhone(out.battle, tid, person, managed);
  }
  if (tid) {
    const t = sched.table(tid, false);
    out.table = t ? { id: t.id, name: t.name, headcount: t.headcount, individual: t.individual,
      count: sched.tableSingers(t.id).length, activeCount: sched.tableSingers(t.id).filter(countsAsPresent).length } :
      { id: tid, name: /^\d+$/.test(tid) ? `Table ${tid}` : tid, headcount: null, count: 0, activeCount: 0 };
    if (t?.individual) {
      out.people = out.people.filter(item => item.id === person?.id);
      out.waiting = [];
      // Seules les personnes qui ont demandé un code de reprise au bar (ou
      // sur leur ancien téléphone) apparaissent dans ce parcours temporaire.
      // Personne partie sur ce téléphone (un doublon), ou place encore sans
      // prénom ni titre (un QR montré par le bar, ouvert sur ce nouveau
      // téléphone) : la reprise reste ouverte. La route filtre ensuite selon
      // le téléphone actuel de cette place.
      out.recoveryPeople = person && !person.withdrawnAt && !disposablePlaceholder(person) ? [] : sched.tableSingers(tid).filter(p => !p.withdrawnAt &&
        personShareCodes.get(p.id)?.expiresAt > Date.now() && personShareCodes.get(p.id).attempts < 5)
        .map(p => ({ id: p.id, name: p.name }));
    }
    out.tablePeople = sched.tableSingers(tid).filter(p => !t?.individual || p.id === person?.id)
      .map(p => ({ id: p.id, name: p.name,
      ...(p.nameRequired ? { nameRequired: true } : {}),
      // Venu par le QR de l'événement privé : son adresse ne garde pas ce QR,
      // le téléphone conseille de le rescanner depuis la même application.
      ...(t?.individual && p.viaEvent ? { viaEvent: true } : {}),
      active: !p.withdrawnAt,
      // Personnes écartées d'un appel : pour le seul téléphone qui gère l'auteur.
      songs: sched.songsOf(p).map(managed?.has(p.id) ? fmtTableSong : fmtSong),
      confirmed: confirmedForPage(p),
      needConfirm: needsPresence(p), ...presenceFields(p),
      ...(invites => ({ invite: invites[0] ? { fromName: invites[0].fromName, song: invites[0].song } : null, invites }))(invitesFor(p)),
      guestDuos: guestDuosOf(p),
      // Demandes de duo reçues sur ses titres, et envoyées à d'autres.
      // Titre en cours d'envoi : la demande expirera à son accusé.
      // Sur un duo ouvert (`open`), ce sont des candidatures : niveau et
      // table du candidat, pour que l'auteur choisisse.
      joinRequests: sched.duetJoinRequestsFor(p).filter(r => !(pending && !pending.cancelled && pending.sel.song.entryId === r.entryId))
        .map(r => ({ entryId: r.entryId, fromId: r.fromId, fromName: r.fromName, song: fmtSong(r.song),
          ...(r.song.duet?.state === 'open' ? { open: true, fromLabel: sched.passageLabel([r.fromId]), at: r.at } : {}),
          ...(duetLevel(r.level) ? { level: duetLevel(r.level) } : {}) })),
      sentJoinRequests: (sentJoinRequests.get(p.id) || []).map(r => ({ ownerId: r.ownerId, ownerName: r.ownerName,
        entryId: r.entryId, song: fmtSong(r.song), seen: !!r.seenAt,
        ...(r.song.duet?.state === 'open' ? { open: true } : {}), ...(duetLevel(r.level) ? { level: duetLevel(r.level) } : {}) })),
      ...(deferral => ({ deferral, canDefer: !p.withdrawnAt && deferrable.has(p.id) && !deferral,
        deferAlone: !p.withdrawnAt && !deferral && deferAlone.has(p.id) }))(deferralOf(p.id)),
      duet: p.duet?.state === 'open' ? { state: 'open' } : p.duet ? { partnerName: sched.people.get(p.duet.partnerId)?.name || 'Un chanteur',
        state: p.duet.state } : p.duetOf ? { partnerName: sched.people.get(p.duetOf)?.name || 'Un chanteur',
        state: 'accepted', asPartner: true } : null,
      ...(managed?.has(p.id) ? { inbox: sched.inboxOf(p).filter(n => !DUO_AGREED.has(n.kind) || duoAhead(p, n.params)).map(n => ({ id: n.id, kind: n.kind, params: n.params, at: n.at })) } : {}),
      // Réglages de titre : seul l'auteur du titre les change, avant son début.
      // `lock` dit pourquoi le téléphone ne peut plus : 'duo' (partenaire),
      // 'started' (commencé ou sur scène), 'leaving' (sort de KaraFun). La
      // copie prête d'une relance ⏮ se règle encore, comme au bar
      // (notYetPlayed, songSettingsTarget).
      inKaraFun: tracked.filter(tr => tr.sel.ids.includes(p.id)).map(tr => {
        const lock = tr.sel.ids[0] !== p.id ? 'duo' : !notYetPlayed(tr) || isOnStage(tr, current) ? 'started'
          : tr.cancelled || tr.pulled || tr.absent ? 'leaving' : null;
        return { title: tr.sel.song.title, artist: tr.sel.song.artist,
          songId: tr.sel.song.songId, img: coverUrl(tr.sel.song.img), queueId: tr.queueId, stage: !!(stage && stage.queueId === tr.queueId),
          entryId: tr.sel.song.entryId || null, settings: tr.sel.song.settings || null, tracks: songTracksOf(kfItemOf(tr)),
          canAdjust: !lock, lock, ...sentDuo(tr, p, current) };
      }).concat(pending && pending.sel.ids.includes(p.id) ? [(lock => ({ title: pending.sel.song.title, artist: pending.sel.song.artist,
        songId: pending.sel.song.songId, img: coverUrl(pending.sel.song.img), queueId: null, stage: false, sending: true,
        entryId: pending.sel.song.entryId || null, settings: pending.sel.song.settings || null, canAdjust: !lock, lock }))(
        pending.sel.ids[0] !== p.id ? 'duo' : pending.cancelled ? 'leaving' : null)] : []),
    }));
  }

  if (person) {
    // La dernière activité ne bouge que sur une page visible : /api/state
    // note les signes de vie (une page cachée continue d'interroger).
    const i = sched.Q.indexOf(person.id);
    const mine = queue.find(v => v.ids?.includes(person.id)) || null;
    const onStageNow = !!(stage && stage.ours && stage.ids.includes(person.id));
    const upNext = !!(next && next.ours && next.ids.includes(person.id));
    const owner = person.duetOf ? sched.people.get(person.duetOf) : null;
    const partner = person.duet ? sched.people.get(person.duet.partnerId) : null;
    out.me = {
      id: person.id, name: person.name, tableId: person.tableId, photo: person.photo ? `/photo/${person.id}` : null,
      // Prénom provisoire (« Solo 3 ») : la page demande d'abord le vrai prénom.
      nameRequired: !!person.nameRequired,
      song: fmtSong(person.song), songs: sched.songsOf(person).map(fmtSong),
      inKaraFun: out.tablePeople?.find(p => p.id === person.id)?.inKaraFun || [],
      sung: person.sung, inQueue: i >= 0,
      pos: mine ? mine.pos : null, eta: mine ? mine.eta : null, guaranteed: mine ? mine.guaranteed : false,
      over: person.over, onStage: onStageNow, upNext,
      ...(invites => ({ invite: invites[0] ? { fromName: invites[0].fromName, song: invites[0].song } : null, invites }))(invitesFor(person)),
      guestDuos: guestDuosOf(person),
      duet: partner ? { partnerName: partner.name, state: person.duet.state } : (owner ? { partnerName: owner.name, state: 'accepted', asPartner: true, song: fmtSong(owner.song) } : null),
      confirmed: confirmedForPage(person),
      needConfirm: needsPresence(person),
      mates: sched.table(person.tableId, false)?.individual ? [] :
        sched.tableSingers(person.tableId).filter(p => p.id !== person.id).map(p => { const v = queue.find(x => x.ids?.includes(p.id)); return { id: p.id, name: p.name, pos: v ? v.pos : null, busy: false }; }),
    };
  }
  return out;
}

// Quelqu'un est inscrit, hors table d'essai : le guide ne s'ouvre pas seul.
const guestsHere = () => [...sched.people.values()].some(p => !p.withdrawnAt && !p.nameRequired && p.tableId !== firstSteps.trialTable());
// Table d'essai du guide « Premiers pas » : une table ordinaire, retirée avec
// sa chanson à la fin de l'étape.
function createTrialTable() {
  let id = 'Essai';
  for (let n = 2; sched.table(id, false) || sched.tableNamed(Scheduler.tableName(id)) || lastingQr.has(id); n++) id = `Essai ${n}`;
  if (sched.tables.size >= Scheduler.TABLE_LIMIT) {
    throw Object.assign(new Error('Toutes les tables sont prises : touche « Plus tard », ou marque partie une table vide.'), { status: 409, code: 'TABLE_LIMIT' });
  }
  sched.setHeadcount(id, 4, 'staff'); // sans places, un téléphone ne peut rien inscrire
  access.issue(id);
  trialOpened = null; // même nom que la précédente, autre QR
  saveTables();
  return id;
}
const onTrialTable = (tr, id = firstSteps.trialTable()) => !!id && !!tr && tr.sel.ids.some(pid => sched.people.get(pid)?.tableId === id);
function trialStage(id = firstSteps.trialTable()) {
  const { current } = analyze();
  return !!current && onTrialTable(tracked.find(item => isOnStage(item, current)), id);
}
function trialFacts(id) {
  if (!sched.table(id, false) || !access.get(id)) return null;
  const people = sched.tableSingers(id).filter(p => !p.nameRequired), ids = new Set(people.map(p => p.id));
  const ours = tr => !!tr && !tr.cancelled && tr.sel.ids.some(pid => ids.has(pid));
  const sent = tracked.filter(ours), started = trialStage(id);
  return { url: access.url(phoneBase(), id), arrived: trialOpened === id || people.length > 0, started,
    loaded: started || sent.some(tr => tr.queueId != null),
    chosen: started || sent.length > 0 || ours(pending) || people.some(p => sched.songsOf(p).length > 0) };
}
async function removeTrialTable(id) {
  const playing = trialStage(id);
  await handlers['POST /api/staff/table-left'](null, null, { id });
  if (playing && bridge?.ready) bridge.next();
}

// ------------------------- rapport pour l'hébergeur et le suivi à distance
const journalNow = () => journal.current ? { id: journal.id, meta: journal.current.meta, events: journal.current.events } : { id: null, events: [] };
// Gestes que la page d'un client ou du bar envoie toute seule : pas une activité.
const AUTOMATIC_POSTS = new Set(['/api/staff/karafun-page', '/api/table/alerts', '/api/table/notice/ack', '/api/table/duet/seen', '/api/table/phone/link', '/api/table/sung/look', '/api/table/known/ask', '/api/table/known/look', '/api/staff/phone-keep']);
const automaticPost = (p, body) => AUTOMATIC_POSTS.has(p) || (p === '/api/staff/first-steps' && body?.action === 'phone');
let karafunSeen = false; // KaraFun a été connecté depuis le dernier code ou la dernière déconnexion voulue
// Pépins (lib/bugs.js) : sans rapport, rien. Ne lève jamais.
function requireRemoteWatch() {
  if (remoteWatch) return remoteWatch;
  throw Object.assign(new Error('Le suivi à distance n’existe que pour un bar installé sur son propre serveur.'), { status: 409 });
}
function noteBug(bug) { if (report && bug) try { report.bug(bug); } catch (_) { /* un pépin perdu ne gêne pas la soirée */ } }
const pageQuota = createPageQuota();
// Erreur d'une page du bar ou des clients : ni clé, ni jeton, ni geste. Une
// demande de trop est refusée avant d'être lue.
async function pageError(req, res) {
  const page = req.socket.localPort === PUBLIC_PORT ? 'singer' : 'bar';
  if (!pageQuota(page)) { req.resume(); return send(res, 429, { error: 'Trop de demandes.' }); }
  const body = await readBody(req, 1024);
  const bug = body?.page === page ? fromPage(body, req.headers['user-agent']) : null;
  noteBug(bug);
  return send(res, bug ? 200 : 400, bug ? { ok: true } : { error: 'Demande refusée.' });
}
// Relevé d'une soirée (evening-record.js), ou null : soirée partie, démonstration,
// ou espace d'un seul soir, dont rien n'est gardé.
function staffEveningRecord(id) {
  if (DEMO || ONE_NIGHT || hosted.oneNight() || !/^[0-9a-f]{16}$/.test(id)) return null;
  const now = journalNow(), open = report.evening(now), startedAt = report.startOf(id);
  const make = (evening, complete) => evening && eveningRecord(evening, { id, complete, app: BUILD });
  const live = now.id && eveningIn(now, { id, startedAt });
  if (live) return make(live, open?.id !== id);
  if (startedAt === null) return null;
  // Rangée depuis : le journal clos qui couvre son début.
  for (const row of journal.list()) {
    if (row.current || !(row.startedAt <= startedAt) || !(row.endedAt === null || row.endedAt >= startedAt)) continue;
    const saved = journal.read(row.id), found = saved && eveningIn({ id: row.id, meta: saved.meta, events: saved.events }, { id, startedAt });
    if (found) return make(found, true);
  }
  return null;
}
function watchFailures() {
  if (bridge?.ready) karafunSeen = true;
  else if (!bridge || karafunReleased) karafunSeen = false;
  report.watch({ 'karafun-lost': karafunSeen && !bridge.ready, 'sync-failed': !!syncFailure, 'save-failed': persistenceError !== null,
    'evening-end-failed': !!eveningEnd.series, 'spotify-failed': spotify.connected && spotify.health.state === 'error' });
}
function reportAlerts() {
  return [...(bridge?.settingsIssues() || []).map(issue => issue.key), ...(bridge?.permissionWarning ? ['permission'] : []),
    ...(persistenceError !== null ? ['persistence'] : []), ...(recoveredPending ? ['recovered'] : []),
    ...(syncFailure ? ['sync'] : []), ...(eveningIssue() ? ['evening'] : [])];
}
// Personnes, tables et titres du moment, sans la table d'essai. Un duo est un
// seul titre, celui de son auteur ; « En solo » n'est pas une table.
function reportCounts(current) {
  const people = [...sched.people.values()].filter(p => p.tableId !== firstSteps.trialTable());
  const here = people.filter(countsAsPresent);
  const { songCount, sentCount } = songCounts(people, current);
  return { present: here.length, waiting: songCount + sentCount,
    tables: new Set(here.map(p => p.tableId).filter(id => sched.table(id, false) && !sched.table(id, false).individual)).size };
}
// Construit de mémoire : ni disque, ni calcul demandé au solveur. Un message de
// KaraFun illisible laisse les valeurs inconnues à null.
function staffReport() {
  const state = readiness(), ready = !!bridge?.ready;
  let current = null, playing = null, live = { present: null, waiting: null, tables: null };
  try { ({ current } = analyze()); playing = ready ? !!current : null; } catch (_) { /* KaraFun illisible */ }
  try { live = reportCounts(current); } catch (_) { /* même cause */ }
  const factory = factoryOptions(), tonight = currentOptions();
  const right = key => bridge.rightsPending ? null : bridge.permissions?.[key];
  const update = hosted.enabled ? null : serverUpdate.view();
  return report.build({ startedAt: STARTED_AT, version: BUILD.version, mode: state.mode, karafun: state.karafun, persistence: state.persistence,
    playing, live, journal: journalNow(), closingAt: closingAt(), assist: hosted.enabled, order: remoteWatch?.order(),
    update: update && { possible: update.versionChoice === true, phase: update.phase, offers: (update.versions || []).map(item => item.version) },
    options: DEFAULT_OPTION_KEYS.map(key => ({ key, value: tonight[key], factory: factory[key],
      barDefault: Object.hasOwn(barOptions.options, key) ? barOptions.options[key] : factory[key] })),
    tonight: settings, firstSteps: firstSteps.report(), alerts: reportAlerts(),
    songAllowance: songAllowance.report(), nextEvening: nextEvening.at(),
    ...(hosted.enabled ? { karafunPages: bridge?.pagesReport?.({ evening: hosted.access().evening }) } : {}),
    tells: ready ? { askOptions: bridge.preferences?.askOptions, singerRotation: bridge.preferences?.singerRotation,
      rights: Object.fromEntries(['viewQueue', 'addToQueue', 'manageQueue', 'managePlayback', 'manageVolumes'].map(key => [key, right(key)])) } : null });
}

// Soliste déplacé par le bar qu'aucun téléphone ne gère encore.
const withoutPhone = p => !!p && !p.withdrawnAt && !!p.movedFrom && !!sched.table(p.tableId, false)?.individual &&
  !(Array.isArray(p.soloDeviceHashes) && p.soloDeviceHashes.length);

function staffState(req) {
  // Avant la vue de la connexion, qui dit si une page du bar est en train de lire.
  const karafunPage = bridge?.pageRequest?.() ?? null;
  const pub = publicState(null, null);
  const presenceNames = ids => ids.map(pid => sched.people.get(pid)?.name).filter(Boolean);
  const presenceOpen = presenceQuestions();
  const presencePending = presenceNames(presenceOpen.flatMap(ask => ask.missing));
  // Déjà là, pendant que le prochain n'a pas répondu.
  const presenceHere = presenceOpen.length ? presenceNames(presenceEarly.filter(turn => sched.confirmedForTurn(turn.ids)).flatMap(turn => turn.ids)) : [];
  // Mode serveur : aucune adresse du Wi-Fi n'est proposée au bar.
  const ips = SERVER ? [] : lanAddresses();
  const latestManual = sched.manualChanges.at(-1);
  // Lignes placées par le bar (gestes encore valables) : repère dans la file.
  const placed = new Set(sched.manualChanges.map(change => change.personId));
  // Personnes présentes par téléphone, pour le repère « même téléphone ».
  const phoneMates = new Map();
  for (const p of sched.people.values()) {
    if (p.deviceHash && !p.withdrawnAt) phoneMates.set(p.deviceHash, [...(phoneMates.get(p.deviceHash) || []), p]);
  }
  const repeats = queueRepeats(pub.queue, sched.playedSongs, Date.now(), repeatWindowMs());
  const { current } = analyze();
  const shownStage = shownState().current;
  const stageTr = tracked.find(tr => isOnStage(tr, shownStage)) || null;
  const kfSettings = bridge?.songSettingsState?.() || null;
  // « Priorité » : titre chargé que le retrait sortirait de KaraFun, et chanteurs du titre en cours.
  const pullTr = priorityPullTarget();
  const pullStage = pullTr ? stageSingers({ current }) : [];
  return {
    ...pub,
    // Fin de soirée (A2, X1) : alerte lue dans l'état vivant, raison qui
    // retient le rallumage de l'envoi, bandeau et interrupteur.
    eveningIssue: eveningIssue(), autoBlocked: autoResumeBlocked(), autoClose: settings.autoClose || null,
    autoNewEvening: settings.autoNewEvening !== false, previousEvening: previousEvening(), startReminder: startReminder(), launchReminder: launchReminder(), turnsNotice: settings.turnsNotice === 'show',
    firstSteps: firstSteps.view({ busy: guestsHere() }), staffPhones: staffPhones?.count() ?? null,
    // Options par défaut du bar : date, écarts à l'usine, écarts de ce soir.
    defaultOptions: defaultOptionsState(),
    // Nom et logo du bar, ou null ; barError quand leur fichier est illisible.
    bar: barIdentity.view(), barError: barIdentity.error(),
    // Logo d'avant ses icônes, ou qui vient de changer : la page du bar les dessine.
    ...(barIdentity.iconMissing() ? { barIconMissing: true } : {}),
    // Mode hébergé : réservé au bar, absent sinon.
    ...(hosted.enabled ? { hosted: { ...hosted.view(), finished: eveningJustEnded() } } : {}),
    ...(clientLink.view() ? { clientLink: clientLink.view() } : {}),
    ...(nextEvening.view() ? { nextEvening: nextEvening.view() } : {}),
    ...(songAllowance.limited() ? { songAllowance: songAllowance.view(songsSent()) } : {}),
    // Suivi à distance : absent en mode PC et chez un hébergeur. Jamais son jeton.
    ...(remoteWatch ? { suivi: remoteWatch.view() } : {}),
    // Soirée unique, sur ce PC ou chez l'hébergeur : rien ne sera gardé.
    ...(ONE_NIGHT || hosted.oneNight() ? { oneNight: true } : {}),
    // Réglages de titre pour le bar : droits et fonctions confirmées par
    // KaraFun, dernier avis, et titre en cours en direct (pistes comprises).
    songSettings: { ...pub.songSettings,
      permissions: kfSettings?.permissions || { manageVolumes: null, manageQueue: null },
      support: kfSettings?.support || unknownSettingsSupport(),
      notices: kfSettings?.notices || {},
      notice: kfSettings?.notice || null,
      available: kfSettings?.available ?? null,
      live: current && kfSettings?.live ? { ...kfSettings.live, entryId: stageTr?.sel.song.entryId || null,
        title: stageTr?.sel.song.title || current.title || '', settings: stageTr?.sel.song.settings || null } : null },
    // Duo noté au bar sur le titre en cours : la page propose de le corriger.
    stage: pub.stage && stageTr?.sel.staffDuo ? { ...pub.stage, staffDuo: staffDuoView(stageTr.sel.staffDuo) } : pub.stage,
    // Repères réservés au bar : titres en double, « Je suis là » manqués.
    // « trop long » (tooLongSec) : titre pas encore envoyé, au-delà de la durée maximale.
    // `afterPriority` : titre retiré de KaraFun pour une priorité, qui repasse
    // juste après elle ; `leaving` : titre de la file qui sort de KaraFun.
    queue: pub.queue.map((line, index) => {
      const owner = line.source === 'helper' ? sched.people.get(line.id) : null;
      // Le titre attend sa priorité en report (elle est en tête) ou dans la
      // chaîne des annonces (une priorité plus récente passe devant elle).
      let pulledLink = false;
      for (let link = sched.reservedNext?.then; link && owner && !pulledLink; link = link.then) {
        pulledLink = !!link.pulled && link.personId === owner.id && owner.song?.entryId === line.song?.entryId;
      }
      const skips = owner && owner.song?.entryId === line.song?.entryId ? sched.presenceSkipsOf(owner) : 0;
      const tooLong = owner ? tooLongSec(line.song) : null;
      const placedByBar = !!owner && !line.future && placed.has(owner.id) && sched.manualOrder.includes(owner.id);
      const afterPriority = !!owner && !line.future && ((sched.isDeferred(owner) && !!owner.deferral.afterPriority) || pulledLink);
      const leaving = line.source === 'karafun' && line.ours ?
        tracked.find(tr => String(tr.queueId) === String(line.queueId) && tr.pulled)?.pulled.reason || null : null;
      return repeats[index] || skips || tooLong || placedByBar || afterPriority || leaving ? { ...line, ...(repeats[index] ? { repeat: repeats[index] } : {}),
        ...(skips ? { presenceSkips: skips } : {}), ...(tooLong ? { tooLongSec: tooLong } : {}),
        ...(placedByBar ? { placed: true } : {}), ...(afterPriority ? { afterPriority: true } : {}),
        ...(leaving ? { leaving } : {}) } : line;
    }),
    // « Priorité » : titre déjà chargé dans KaraFun que la page propose de
    // retirer pour faire passer la personne prioritaire avant lui.
    // `lineIds` : lignes de la file (personne de la ligne) pour qui le serveur
    // accepterait ce retrait (priorityPullRefusal) ; la page ne pose la
    // question qu'à elles.
    priorityPull: pullTr ? { queueId: pullTr.queueId, title: pullTr.sel.song.title, name: passageNames(pullTr.sel), ids: [...pullTr.sel.ids],
      lineIds: pub.queue.filter(line => line.source === 'helper' && !line.future && !priorityPullRefusal(line, pullTr, pullStage))
        .map(line => line.id) } : null,
    // Durée maximale : titres de la file qu'un retrait groupé enlèverait.
    tooLong: { limitSec: maxSongLimit(), count: tooLongEntries().length },
    battle: { ...battleVote.view(), registered: battleElectorate().length },
    // Demandes de duo encore sans réponse de l'auteur du titre. Sur un appel
    // ouvert, ce sont des candidatures (`open`), avec le niveau annoncé par la
    // personne qui postule (`level`, 1 à 3) : le bar ne les lit pas comme des
    // « Duo ? » (revue transversale).
    joinRequests: [...sched.duetJoinRequestsByPerson()].flatMap(([requesterId, rows]) => rows.map(row => ({
      ownerId: row.ownerId, ownerName: row.ownerName, requesterId,
      requesterName: sched.people.get(requesterId)?.name || '', entryId: row.entryId, title: row.song.title,
      at: sched._joinRequests(row.song).find(item => item.fromId === requesterId)?.at || null, seenAt: row.seenAt,
      ...(row.song.duet?.state === 'open' ? { open: true } : {}), ...(row.level ? { level: row.level } : {}) }))),
    // Invitations de duo envoyées par l'auteur d'un titre, encore sans réponse
    // de l'invitée (vue ou pas encore vue sur son téléphone).
    duoInvites: [...sched.people.values()].filter(owner => !owner.withdrawnAt).flatMap(owner => sched.songsOf(owner)
      .filter(song => song.duet?.state === 'pending').map(song => ({ ownerId: owner.id, ownerName: owner.name,
        partnerId: song.duet.partnerId, partnerName: sched.people.get(song.duet.partnerId)?.name || '',
        entryId: song.entryId, title: song.title, seenAt: song.duet.seenAt || null }))),
    // Duos ouverts encore sans partenaire ; `held` : « Duos uniquement », le
    // titre ne part pas tant que personne ne l'a rejoint. Celui dont le titre
    // part déjà dans KaraFun (en solo) n'est plus à pourvoir, comme chez les clients.
    // `waiting` (duo retenu seulement) : titres suivants de son auteur, qui
    // attendent derrière lui (_openHeld) et ne sont donc pas dans la file
    // affichée, duos compris ; la page du bar les montre sur cette ligne pour
    // les retirer. `artist` : deux titres peuvent porter le même nom ; `note` :
    // ce que l'auteur dit chercher (demandes du gérant du 20 décembre 2026).
    openDuets: sched.openDuets().filter(open => open.entryId !== sendingEntryId()).map(open => {
      const held = sched._openHeld(open.song);
      const songs = sched.songsOf(open.owner);
      return { ownerId: open.owner.id, ownerName: open.owner.name,
        table: sched.passageTables([open.owner.id]).join(' + '), entryId: open.entryId, title: open.song.title,
        artist: open.song.artist || '', openedAt: open.openedAt, held, ...(open.note ? { note: open.note } : {}),
        ...(held ? { waiting: songs.slice(songs.indexOf(open.song) + 1).map(song => ({ entryId: song.entryId, title: song.title,
          artist: song.artist || '', duo: song.duet?.state || null,
          partnerName: song.duet?.partnerId ? sched.people.get(song.duet.partnerId)?.name || '' : '' })) } : {}) };
    }),
    // Gestes encore valables, du plus récent au plus ancien : le plus récent
    // s'annule toujours, même après d'autres changements de la file.
    manualChanges: sched.manualChanges.slice().reverse().map((change, index) => ({
      id: change.id, kind: change.kind, name: change.name,
      from: change.from, to: change.to, at: change.at,
      canUndo: index === 0,
      unavailableReason: index > 0 ? 'Annule d’abord les interventions plus récentes.' : null,
    })),
    priorityUndo: latestManual?.kind === 'priority' ? { available: true, name: latestManual.name } : null,
    presencePending, ...(presenceHere.length ? { presenceHere } : {}),
    // « Je suis là » manqué plusieurs fois : titre retiré, le bar vérifie.
    maybeGone: [...sched.people.values()].filter(p => p.maybeGone && !p.withdrawnAt).map(p => ({
      // Un soliste est nommé par son seul prénom (jamais « En solo »).
      id: p.id, name: p.name, table: sched.table(p.tableId, false)?.individual ? '' : sched.table(p.tableId, false)?.name || '',
      title: p.maybeGone.title, skips: p.maybeGone.skips, at: p.maybeGone.at })),
    // Téléphones qui gèrent plusieurs personnes présentes, règle active ou
    // non (demande du 18 décembre 2026) : ceux dont le bar vérifie qui monte
    // sur scène. Une liste d'identifiants par téléphone, dans l'ordre d'arrivée.
    phoneShares: [...phoneMates.values()].filter(group => group.length > 1).map(group => group.map(p => p.id)),
    // Téléphones qui demandent à gérer une personne de plus (un prénom par
    // téléphone) : le bar accepte en choisissant combien au plus, ou refuse.
    phoneRequests: [...phoneRequests].filter(([, request]) => phoneRule() && request.status === 'pending' && sched.table(request.tableId, false))
      .map(([hash, request]) => ({ id: request.id, tableId: request.tableId, table: sched.table(request.tableId, false).name,
        name: request.name, kind: request.kind, at: request.at, managed: requestPeople(hash, request).map(p => p.name), limit: phoneLimit(hash) })),
    // Panne de la mise à jour avec KaraFun (safeSync) : la file ne pilote plus
    // KaraFun tant qu'elle dure ; la page du bar le dit en haut, pas seulement au journal.
    persistenceError, recoveredPending, syncFailing: !!syncFailure, queueClearPending: !!settings.queueClearPending,
    removalPending: tracked.filter(tr => tr.cancelled).length,
    log: sched.log.slice(-120).reverse(),
    settings: { ...settings, requirePresence: sched.opts.requirePresence,
      // File d'attente (mode par défaut), son avance et ses deux réglages.
      waitLine: true, lineHeadStartMin: sched.opts.lineHeadStartMin,
      lineTableTurn: sched.opts.lineTableTurn !== false, lineFirstFirst: sched.opts.lineFirstFirst === true,
      ...battleOptions() },
    solver: sched.planStatus(),
    app: { ...BUILD, mode: SERVER ? 'server' : 'pc' }, bootId: BOOT_ID,
    update: updateState(),
    stageHistory: stageHistoryView(),
    spotify: spotify.view(spotifyRedirect(req)),
    restarting: !!restartOp,
    // Alerte d'un message illisible, KaraFun connecté : ⏮ est refusé avec son
    // remède (startRestart), sans compte à rebours figé sur le bouton.
    restartRetryAt: bridge?.ready && bridge.unreadable ? null : restartSweepUntil(),
    soloInvitations: soloInvitations.view(),
    privateEvent: privateEventView(),
    // Combien de tables ont un QR imprimé une seule fois ; leurs adresses se
    // lisent à part (/api/staff/lasting-qr). Un soir sans suite n'en a pas.
    ...(ONE_NIGHT || hosted.oneNight() ? {} : { lastingQr: lastingQr.view() }),
    roomScreens: { linked: roomScreens.linked(), live: roomScreens.live(), url: `${phoneBase()}/ecran` },
    phoneBase: phoneBase(), ips, port: PORT, staffKey: STAFF_KEY,
    // « Nouvelle table » (C2) : numéro et limite donnés par le serveur.
    nextTableId: sched.nextTableId(), tableLimit: Scheduler.TABLE_LIMIT,
    tables: [...sched.tables.values()].map(t => ({ ...t,
      url: access.get(t.id) ? access.url(phoneBase(), t.id) : null,
      qrUrl: access.get(t.id) ? `/qr/${encodeURIComponent(t.id)}.svg` : null,
      count: sched.tableSingers(t.id).length,
      activeCount: sched.tableSingers(t.id).filter(countsAsPresent).length,
      inQueue: sched.tableSingers(t.id).filter(p => sched.Q.includes(p.id)).length,
      ...songCounts(sched.tableSingers(t.id), current) })),
    people: [...sched.people.values()].map(p => ({ id: p.id, name: p.name, tableId: p.tableId,
      sung: p.sung, inQueue: sched.Q.includes(p.id), lastSeen: p.lastSeen,
      // Dernière activité sur son téléphone (page visible ou action), à
      // comparer à `now` (heure du serveur). Réservé au bar.
      lastActiveAt: Math.max(Number(p.lastSeen) || 0, Number(p.lastActionAt) || 0) || null,
      joinedAt: p.joinedAt, nameRequired: !!p.nameRequired, viaEvent: !!p.viaEvent,
      active: !p.withdrawnAt, songCount: sched.songsOf(p).length, sentCount: songCounts([p], current).sentCount,
      // Soliste déplacé par le bar qu'aucun téléphone ne gère encore (C2) :
      // repère « sans téléphone » de « Solistes ».
      noPhone: withoutPhone(p),
      privateNote: p.privateNote || '', bonus: p.bonus || 0,
      // Autres personnes présentes gérées par le même téléphone (accord du bar).
      phoneMates: p.deviceHash && !p.withdrawnAt ? (phoneMates.get(p.deviceHash) || []).filter(o => o !== p).map(o => o.name) : [],
      appearances: (p.sung || 0) + (p.duetGuestCount || 0),
      // Solos et duos montés sur scène ce soir, heure du dernier de chaque
      // (infobulle de la file du bar).
      stages: p.stageCount ? { solo: p.stageCount.solo || 0, duo: p.stageCount.duo || 0,
        soloAt: p.stageCount.soloAt || null, duoAt: p.stageCount.duoAt || null } : null,
      presenceSkips: sched.presenceSkipsOf(p), presenceRetry: sched._isPresenceRetry(p),
      photoUrl: p.photo ? `/photo/${p.id}` : null, evenings: eveningsOf(p) ?? undefined })),
    regulars: sungSongs.enabled(),
    pending: pending ? { label: shownLabel(pending.sel), title: pending.sel.song.title } : null,
    tracked: tracked.map(tr => ({ queueId: tr.queueId, label: tr.sel.label, title: tr.sel.song.title,
      ids: tr.sel.ids, startedAt: tr.startedAt,
      // Copie prête d'une relance ⏮ : la remise à zéro la retire comme un titre à
      // venir. Pas celle de la relance en cours, qui reste (notYetPlayed).
      ...(tr.awaitingPlay && notYetPlayed(tr) ? { awaitingPlay: true } : {}) })),
    kf: bridge ? bridge.snapshot() : null,
    foreignSongs,
    karafunPage, code: CODE, kfReleased: karafunReleased, kfCode: { answered: codeAnswered, ever: anyCodeAnswered },
  };
}

// Écran de salle (lib/room-screen.js) : la même réponse pour tous les écrans,
// gardée deux secondes ou jusqu'au prochain changement de la file.
const SCREEN_KEEP_MS = 2000, SCREEN_SILENT_MS = 10 * 60000;
let screenKept = null, karafunGoneAt = null; // première lecture d'un écran sans KaraFun
function screenBody() {
  const now = Date.now();
  karafunGoneAt = bridge?.ready ? null : Math.min(karafunGoneAt ?? now, now);
  if (!screenKept || screenKept.version !== sched.version || now < screenKept.at || now - screenKept.at >= SCREEN_KEEP_MS) {
    const event = privateEventView();
    const view = roomView(publicState(null, null), { time: at => eveningHhmm(at), closed: hosted.access().open === false, nextEvening: nextEvening.at({ late: true }),
      silent: karafunGoneAt !== null && now - karafunGoneAt >= SCREEN_SILENT_MS });
    const body = JSON.stringify({ state: 'on', page: pageTold(SCREEN_PAGE), ...view,
      qr: event.url && !view.over ? `/api/ecran/qr.svg?v=${tokenDigest(event.url).slice(0, 8)}` : null });
    // Lue après la vue : la calculer peut faire avancer la version.
    screenKept = { at: now, version: sched.version, body };
  }
  return screenKept.body;
}
function setScreenCookie(req, res, token) {
  // 400 jours : le plus que garde un navigateur. Renouvelé à chaque ouverture de la page.
  res.setHeader('Set-Cookie', `${SCREEN_COOKIE}=${token}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Strict${SERVER || req.socket.localPort === PUBLIC_PORT ? '; Secure' : ''}`);
}
// GET /api/ecran, GET /api/ecran/qr.svg et POST /api/ecran/code, sur les deux
// ports : seuls le témoin de l'écran et l'accord du bar y donnent accès.
async function screenRequest(req, res, p) {
  const token = cookieValue(req, SCREEN_COOKIE);
  if (req.method === 'POST' && p === '/api/ecran/code') {
    const { token: kept, ...answer } = roomScreens.ask(token, eventClient(req));
    if (answer.state === 'busy') return send(res, 429, { ...answer, page: pageTold(SCREEN_PAGE) }, undefined, { 'Retry-After': '60' });
    setScreenCookie(req, res, kept);
    return send(res, 200, { ...answer, page: pageTold(SCREEN_PAGE) });
  }
  if (req.method !== 'GET' || !['/api/ecran', '/api/ecran/qr.svg'].includes(p)) return send(res, 404, { error: 'Introuvable' });
  const found = roomScreens.read(token);
  if (p === '/api/ecran/qr.svg') {
    const { url } = privateEventView();
    if (found.state !== 'on' || !url) return send(res, 403, { error: 'Réservé à l’écran de salle' });
    return send(res, 200, await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }), 'image/svg+xml');
  }
  if (found.state === 'on') return send(res, 200, screenBody());
  return send(res, found.state === 'code' ? 200 : 403, { ...found, page: pageTold(SCREEN_PAGE) });
}

// Titre de la file actuellement chanté (null si rien de la file n'est sur scène).
function onStageEntryId() {
  const { current } = analyze();
  return tracked.find(tr => tr.startedAt && isOnStage(tr, current))?.sel.song?.entryId || null;
}

// Derniers passages réellement montés sur scène, du plus récent au plus
// ancien, avec les repères privés du bar pour reconnaître les personnes.
function stageHistoryView() {
  const live = onStageEntryId();
  return sched.stageHistory.slice(-20).reverse().map(item => ({
    id: item.id, at: item.at, endedAt: item.endedAt, title: item.title, artist: item.artist,
    kind: item.kind, onStage: !item.endedAt && !!live && item.entryId === live, staffDuo: staffDuoView(item.staffDuo),
    people: item.ids.map((pid, index) => {
      const p = sched.people.get(pid);
      const table = sched.table(p?.tableId || item.tableIds?.[index] || '', false);
      return { id: pid, name: p?.name || item.names[index] || '?',
        table: table?.name || '', individual: !!table?.individual,
        privateNote: p?.privateNote || '', active: !!p && !p.withdrawnAt,
        photoUrl: p?.photo ? `/photo/${pid}` : null, appearances: p ? (p.sung || 0) + (p.duetGuestCount || 0) : null };
    }),
  }));
}

// L'historique ne peut restaurer que la file du helper. Une évolution de la
// lecture ou de l'ordre natif KaraFun rend le dernier état manuel périmé.
// Empreinte d'un changement manuel noté pendant une panne de la lecture de
// KaraFun (routeRead) : aucune file ne donne une empreinte nulle, l'annulation
// reprend donc l'ordre comme après un autre changement. Elle a la forme
// attendue : la soirée enregistrée se reprend (night-state.js), là où null la
// faisait refuser et empêchait le serveur de redémarrer.
const NATIVE_UNREAD = '0'.repeat(64);
function priorityNativeFingerprint() {
  const live = analyze();
  // Certaines versions annoncent le titre avant de lui attribuer un queueId.
  // Le statut varie pendant une même chanson : il n'appartient pas à l'identité.
  const identity = item => item ? [item.queueId ?? null, item.songId ?? null,
    item.title || '', item.singer || ''] : null;
  const value = JSON.stringify({
    current: identity(live.current),
    upcoming: live.upcoming.map(identity),
    pending: pending?.sel.song?.entryId || null,
    tracked: tracked.map(item => [item.queueId, item.sel.song?.entryId, item.startedAt || null]),
  });
  return crypto.createHash('sha256').update(value).digest('hex');
}

// ------------------------------------------------------------------ réseau local
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
    }
  }
  const score = (ip) => (/^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return out.sort((a, b) => score(a.address) - score(b.address));
}
function phoneBase() {
  if (SERVER) return SERVER.publicUrl;
  if (settings.baseUrl) return settings.baseUrl.replace(/\/$/, '');
  const ip = (lanAddresses()[0] || {}).address || 'localhost';
  return `http://${ip}:${PORT}`;
}

// Adresse de la page du bar pour un téléphone. Mode PC : toujours celle du
// Wi-Fi, car l'adresse publique mène au port des clients, fermé au bar.
function staffBase() {
  if (SERVER) return SERVER.staffUrl;
  const base = phoneBase(), own = lanAddresses().map(({ address }) => `http://${address}:${PORT}`);
  return own.length && !own.includes(base) ? own[0] : base;
}

// Appelée aussi pendant le chargement du module, par readServerConfig (section
// « mode serveur ») : elle ne lit que son argument, car une const ou un let de
// module déclaré après cette section n'est pas encore initialisé à ce moment-là.
function normalizeBaseUrl(value) {
  if (value == null || String(value).trim() === '') return null;
  let url;
  try { url = new URL(String(value).trim()); }
  catch { throw new Error('Adresse invalide : indique une origine HTTPS, par exemple https://chant.exemple.fr.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Indique seulement l’adresse de base, sans chemin, paramètres ni identifiants.');
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const parts = host.split('.').map(Number);
  const privateIp = parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
    (parts[0] === 10 || parts[0] === 127 || (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || (parts[0] === 169 && parts[1] === 254));
  if (url.protocol === 'http:' && host !== 'localhost' && host !== '::1' && !privateIp) {
    throw new Error('Une adresse accessible depuis Internet doit utiliser HTTPS.');
  }
  if (url.protocol === 'https:' && (host === 'localhost' || host.endsWith('.localhost') ||
      host.endsWith('.local') || host.endsWith('.lan') || host === '::1' || privateIp)) {
    throw new Error('Pour les mobiles sans Wi-Fi, utilise un vrai nom de domaine public HTTPS.');
  }
  return url.origin;
}

// ------------------------------------------------------------------ HTTP
const PUB = path.join(__dirname, 'public');
// Empreinte d'une page : ouverte avant une mise à jour, elle se recharge quand
// elle change (client.html, renewPage ; ecran.js).
const pagePrint = files => {
  const hash = crypto.createHash('sha256');
  for (const file of files) hash.update(fs.readFileSync(path.join(PUB, file)));
  return hash.digest('hex').slice(0, 12);
};
const PHONE_PAGE = pagePrint(['client.html', 'client-i18n.js', 'alerts.js', 'next-evening.js', 'app.css']);
const SCREEN_PAGE = pagePrint(['ecran.html', 'ecran.js', 'next-evening.js']);
// Dite une minute après le démarrage : sur le serveur d'un bar, la porte d'entrée
// redémarre juste après l'application (deploy/update-agent.py), et une page
// rechargée à cet instant resterait sur l'erreur du navigateur.
const pageTold = print => process.uptime() < 60 ? null : print;
// JSON compressé (gzip) quand le navigateur l'accepte, ce que font tous les
// navigateurs : à 400 invités, une lecture de téléphone (toutes les 4 s, pages
// cachées comprises) pèse environ 240 Ko en clair, dix fois moins compressée,
// par le Wi-Fi du bar comme par le tunnel. Niveau le plus rapide, calcul hors
// du fil principal (environ 0,6 ms, plus 0,3 ms sur le fil principal, pour
// 240 Ko), en un seul passage pour une sortie jusqu'à 64 Ko ; une petite
// réponse part en clair.
const GZIP_MIN_LENGTH = 1024;
function acceptsGzip(req) {
  return String(req?.headers?.['accept-encoding'] || '').split(',').some(part => {
    const [coding, q] = part.split(/;\s*q=/).map(text => text.trim().toLowerCase());
    return coding === 'gzip' && (q === undefined || Number(q) > 0);
  });
}
// Le type de chaque réponse s'écrit là où elle part : CodeQL y voit qu'un texte
// d'erreur n'est jamais lu comme une page.
const responseHeaders = (extra = {}) => ({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...extra, ...SECURITY_HEADERS });
const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => {
  const headers = { 'Content-Type': type, ...responseHeaders(extra) };
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  if (!type.startsWith('application/json') || data.length < GZIP_MIN_LENGTH || !acceptsGzip(res.req)) {
    res.writeHead(code, headers);
    return res.end(data);
  }
  zlib.gzip(data, { level: zlib.constants.Z_BEST_SPEED, chunkSize: 64 * 1024 }, (error, zipped) => {
    res.writeHead(code, error ? headers : { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    res.end(error ? data : zipped);
  });
};
// Fichiers de public/ que tout le monde peut lire, comme la page des chanteurs :
// son style, ses textes, les annonces partagées avec le serveur, le service
// worker de ses notifications (portée /t/ donnée par la page, sans
// Service-Worker-Allowed), son icône sur l'écran d'accueil ; et la préparation
// du logo de la page du bar.
const JAVASCRIPT = 'text/javascript; charset=utf-8';
const GUIDE_IMAGES = ['code', 'fenetre', 'options', 'pause', 'qr-ecran', 'telecommande', 'mac-code', 'mac-fenetre', 'mac-lecture', 'mac-qr-ecran', 'mac-telecommande',
  'stage-code', 'stage-fenetre', 'stage-options',
  'stage-participants', 'stage-pause', 'stage-permissions', 'stage-qr-ecran', 'stage-rotation', 'stage-telecommande'];
// Fiche des réglages de KaraFun, à imprimer (scripts/fiche-karafun.js).
const SETTINGS_SHEETS = { '/fiche-karafun.pdf': 'application/pdf', '/fiche-karafun-stage.pdf': 'application/pdf' };
const OPEN_FILES = { ...SETTINGS_SHEETS, '/app.css': 'text/css; charset=utf-8', '/client-i18n.js': JAVASCRIPT, '/alerts.js': JAVASCRIPT, '/bar-logo.js': JAVASCRIPT, '/ecran.js': JAVASCRIPT, '/next-evening.js': JAVASCRIPT,
  '/first-steps.js': JAVASCRIPT, '/first-steps.css': 'text/css; charset=utf-8',
  ...Object.fromEntries(GUIDE_IMAGES.map(name => [`/guide/${name}.webp`, 'image/webp'])),
  '/sw.js': JAVASCRIPT, '/manifest.webmanifest': 'application/manifest+json; charset=utf-8',
  '/icon-180.png': 'image/png', '/icon-192.png': 'image/png', '/icon-512.png': 'image/png', '/badge.png': 'image/png' };
// Lecteur de QR des téléphones sans le leur (iPhone) : le paquet npm `qr`, que
// la page des chanteurs ne charge que pour scanner.
const QR_READER = { '/qr/decode.js': 'qr/decode.js', '/qr/index.js': 'qr' };
const staticFile = createStaticFiles();
// Application posée sur l'écran d'accueil : elle porte le nom et le logo du bar,
// dans la page pour l'iPhone, qui les lit sans attendre un script, dans le
// manifeste pour Android. Rien d'autre n'y change : ce qui l'identifie sur
// Android reste l'adresse d'où elle vient. La page du bar prend le logo, et garde
// son propre nom : les deux icônes se distinguent sur le même téléphone.
const APP_TITLE = '<meta name="apple-mobile-web-app-title" content="Karaoké">';
const barIcon = src => barIdentity.icon(Number(/\d+/.exec(src)[0])) || src;
function withBarIcon(file, buf) {
  if (!['client.html', 'staff.html', 'manifest.webmanifest'].includes(file) || !barIdentity.icon(180)) return buf;
  return Buffer.from(buf.toString('utf8').replace(/(?<=(?:href=|"src": )")\/icon-\d+\.png(?=")/g, barIcon));
}
function withBarName(file, buf) {
  if (file !== 'client.html' && file !== 'manifest.webmanifest') return buf;
  const app = barIdentity.app();
  if (!app) return buf;
  if (file === 'manifest.webmanifest') return Buffer.from(JSON.stringify({ ...JSON.parse(buf.toString('utf8')), name: app.name, short_name: app.icon }));
  const title = app.icon.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  return Buffer.from(buf.toString('utf8').replace(APP_TITLE, () => APP_TITLE.replace('Karaoké', () => title)));
}
// Page du bar en mode assistance : elle le sait avant son premier affichage.
const STAFF_BODY = '<body class="staff"';
const withAssist = (buf, mode) => mode ? Buffer.from(buf.toString('utf8').replace(STAFF_BODY, () => `${STAFF_BODY} data-assist="${mode}"`)) : buf;
// Avec un rapport : la page dit ses erreurs (public/page-errors.js), chargé avant ses
// autres scripts, sans ligne de plus : celles des erreurs restent celles du fichier.
// Ailleurs, et en assistance, la page reste telle quelle.
const PAGE_ERRORS = { 'staff.html': 'bar', 'client.html': 'singer' };
const withPageErrors = (file, buf, mode) => !report || mode || !PAGE_ERRORS[file] ? buf :
  Buffer.from(buf.toString('utf8').replace('<title>', () => `<script src="/page-errors.js" data-page="${PAGE_ERRORS[file]}"></script><title>`));
const sendFile = (res, file, type, code = 200, { assist: mode = null } = {}) => fs.readFile(path.resolve(PUB, file), (err, buf) => {
  if (err) return send(res, 404, 'Introuvable', 'text/plain');
  const { raw, gzip, policy } = staticFile(mode ? `${mode}-${file}` : file, withPageErrors(file, withAssist(withBarName(file, withBarIcon(file, buf)), mode), mode)), zipped = acceptsGzip(res.req);
  // Icônes : gardées un jour par le téléphone, qui les montre à chaque notification.
  const kept = type.startsWith('image/') ? { 'Cache-Control': 'public, max-age=86400' } : {};
  res.writeHead(code, { 'Content-Type': type, ...responseHeaders(kept), Vary: 'Accept-Encoding', ...(zipped ? { 'Content-Encoding': 'gzip' } : {}),
    ...(policy ? { 'Content-Security-Policy': policy } : {}),
    // Le seul fichier qu'une page encadre : la page du bar.
    ...(file === KARAFUN_READER ? { 'X-Frame-Options': 'SAMEORIGIN' } : {}) });
  res.end(zipped ? gzip : raw);
});

// Logo du bar et ses icônes, publics comme la page : leur adresse change avec eux.
const isBarImage = p => p.startsWith('/logo/') || p.startsWith('/bar-icon/');
function sendBarImage(res, p) {
  const logo = barIdentity.iconFile(p) || barIdentity.logo(p.slice('/logo/'.length));
  // Page ouverte avant un changement de logo, posée ensuite sur l'écran d'accueil :
  // l'icône de maintenant, jamais une icône vide.
  const [, size] = !logo && /^\/bar-icon\/[a-f0-9]{16}-(180|192|512)\.png$/.exec(p) || [];
  if (size) return send(res, 302, '', 'text/plain; charset=utf-8', { Location: barIdentity.icon(size) || `/icon-${size}.png` });
  return logo ? send(res, 200, logo.buf, logo.type, { 'Cache-Control': 'public, max-age=31536000, immutable' })
    : send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
}

function readBody(req, limit = 900 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Trop volumineux')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('JSON invalide')); } });
    req.on('error', reject);
  });
}

// Mode PC : en-tête Host de la boucle locale (localhost, 127.0.0.1 ou [::1],
// au port du bar, sans port quand c'est 80, que le navigateur n'écrit pas),
// ou aucun. Le nom se compare sans la casse.
function loopbackHost(host) {
  if (host === undefined) return true;
  const m = typeof host === 'string' && /^(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i.exec(host);
  return !!m && (m[2] === undefined ? PORT === 80 : Number(m[2]) === PORT);
}
// Connexion de la boucle locale au port du bar (mode PC), quel que soit son Host.
function loopbackPeer(req) {
  if (SERVER) return false;
  const a = req.socket.remoteAddress || '';
  return req.socket.localPort === PORT && (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1');
}
// Mode serveur : le relais HTTPS arrive par la boucle locale, qui ne donne
// aucun droit. Mode PC : la boucle locale du port du bar, avec un Host de la
// boucle locale : une page dont le nom pointe vers 127.0.0.1 (rebinding DNS)
// n'a ni la clé du bar ni le catalogue.
function isLocal(req) {
  return loopbackPeer(req) && loopbackHost(req.headers.host);
}
// Requête de la page du bar elle-même, pour le catalogue de la boucle locale :
// Sec-Fetch-Site absent, same-origin ou none (adresse tapée), et Origin
// absente ou celle de la page du bar (http:, hôte admis par loopbackHost).
// Une page d'un autre site ouverte sur le PC du bar envoie un Host de la
// boucle locale ; same-site est une page de localhost à un autre port.
function fromBarPage(req) {
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && loopbackHost(url.host);
  } catch (_) { return false; }
}
function isStaff(req, u) {
  // Le tunnel arrive depuis 127.0.0.1 : la prise publique reste interdite au bar,
  // même avec la clé. Sinon son proxy serait pris pour un navigateur local.
  if (req.socket.localPort === PUBLIC_PORT) return false;
  const supplied = u.searchParams.get('key') || req.headers['x-staff-key'];
  if (typeof supplied !== 'string') return false;
  const actual = Buffer.from(STAFF_KEY), candidate = Buffer.from(supplied);
  return (candidate.length === actual.length && crypto.timingSafeEqual(candidate, actual)) || !!staffPhones?.has(supplied);
}

// Caddy pose ce marqueur uniquement après le mot de passe des gérants et
// l'efface sur le domaine clients. Il ouvre la session de la page, jamais
// directement l'API. Un hôte ou un relais non prévu ne reçoit aucun secret.
function authenticatedStaffEntry(req) {
  return req.headers['x-karaoke-staff-entry'] === '1' && staffRelay(req);
}
// Relais de confiance de la page du bar, sur son port et avec son hôte.
function staffRelay(req) {
  if (!SERVER || req.socket.localPort !== PORT || req.headers.host !== new URL(SERVER.staffUrl).host) return false;
  const remote = req.socket.remoteAddress || '';
  return !!net.isIP(remote) && SERVER.trustedProxies.check(remote, net.isIPv6(remote) ? 'ipv6' : 'ipv4');
}

function redirectStaffEntry(res) {
  return send(res, 303, '', 'text/plain; charset=utf-8', { Location: `/staff?key=${encodeURIComponent(STAFF_KEY)}` });
}

// ------------------------------------------------------- mode assistance
// Requête que l'hébergeur présente pour quelqu'un qui aide le bar (en-tête
// X-Karaoke-Assist, lib/assist.js) : la valeur de l'en-tête, retenue dans les
// mêmes conditions que la page du bar ; null ailleurs, où il est ignoré.
function assistHeader(req) {
  const value = req.headers['x-karaoke-assist'];
  return hosted.enabled && value !== undefined && staffRelay(req) ? value : null;
}
// Envoyée par la page elle-même : c'est l'hébergeur qui reconnaît la personne,
// sans clé, donc la page d'un autre site ne doit pas pouvoir agir à sa place.
function fromAssistPage(req) {
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined) return site === 'same-origin';
  return req.headers.origin === undefined || req.headers.origin === new URL(SERVER.staffUrl).origin;
}
// Traite toute la requête : rien de ce qui suit dans le routeur n'est atteint.
// L'en-tête remplace la clé du bar, et l'entrée X-Karaoke-Staff-Entry.
async function assistRequest(req, res, u, mode) {
  const p = u.pathname;
  if (!assist.MODES.includes(mode)) return send(res, 403, assist.HEADER_REFUSED);
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (p === '/' || (p === '/staff' && u.searchParams.has('key'))) return send(res, 303, '', 'text/plain; charset=utf-8', { Location: '/staff' });
    if (p === '/staff') return sendFile(res, 'staff.html', 'text/html; charset=utf-8', 200, { assist: mode });
    if (assist.FILES.includes(p)) return sendFile(res, p.slice(1), OPEN_FILES[p]);
    if (isBarImage(p)) return sendBarImage(res, p);
    if (p === '/api/staff/state') return send(res, 200, assist.stateFor(staffState(req), mode));
  }
  if (mode === 'view') return send(res, 403, assist.VIEW_REFUSED);
  const refuse = () => send(res, 403, req.method === 'POST' ? { ok: false, message: assist.ACT_REFUSED.error, code: assist.ACT_REFUSED.code } : assist.ACT_REFUSED);
  if (req.method !== 'POST' || !assist.gestureOf(p) || !Object.hasOwn(handlers, `POST ${p}`) || !fromAssistPage(req)) return refuse();
  return assistGesture(req, res, p, refuse);
}
async function assistGesture(req, res, p, refuse) {
  const secrets = () => ({ code: CODE, secrets: [STAFF_KEY, bridge?.username, ...[...sched.tables.keys()].map(id => access.get(id)),
    ...[...sched.people.values()].flatMap(person => [person.token, person.privateNote])] });
  let done = false, gesture = assist.gestureOf(p);
  try {
    const body = assist.gestureBody(p, await readBody(req), { tableExists: id => !!sched.table(TableAccess.key(id ?? ''), false) });
    if (!body) return refuse();
    if (gesture === 'kf') gesture = `kf:${body.action}`;
    if (serverUpdate.isBusy()) return send(res, 503, { ok: false, message: 'Mise à jour en cours. Réessaie dans quelques instants.', code: 'SERVER_UPDATING' });
    const out = await runAction(p, handlers[`POST ${p}`], req, res, body, null);
    done = out?.ok !== false;
    return send(res, 200, assist.answerOf(out, secrets()));
  } catch (error) {
    return send(res, errorStatus(error), assist.answerError(error, secrets()));
  } finally {
    // L'auteur et le geste, jamais son contenu ; pas une activité du bar.
    journalEvent('staff.assist', { by: 'assistance', action: gesture, done });
    if (done) sched.note(`Geste fait par l’assistance, à la place du bar (${gesture}).`, 'staff');
  }
}

// Page du bar seule (pas l'API, ni /print, /stats ou /qr) : en mode serveur, /staff sans
// paramètre key sert la coquille sans secret, qui relit la clé gardée par l'onglet.
// Une clé fausse ou vide reste refusée, et le port clients aussi.
function staffPageAllowed(req, u) {
  if (isStaff(req, u)) return true;
  return !!SERVER && req.socket.localPort !== PUBLIC_PORT && !u.searchParams.has('key');
}

function decodePhoto(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 400 * 1024) return null;
  return { type: m[1], buf };
}

function tableByAccess(id, secret) {
  const key = TableAccess.key(id);
  if (!access.verify(key, secret)) {
    const e = new Error('Lien de table invalide ou périmé. Scanne le QR code affiché à ta table.');
    e.code = 'TABLE_ACCESS'; throw e;
  }
  const t = sched.table(key, false);
  if (!t) {
    const e = new Error('Cette table n’est plus ouverte.'); e.code = 'TABLE_CLOSED'; throw e;
  }
  return t;
}

// Le bar, vu quand le karaoké est fermé : son nom, son logo et la prochaine date.
function closedBar() {
  const bar = barIdentity.view(), next = nextEvening.at({ late: true });
  return next ? { name: null, logo: null, ...bar, next } : bar;
}

const EVENING_JUST_ENDED_MS = 12 * 60 * 60 * 1000; // « fini pour ce soir », puis « pas encore commencé »
// Une vraie soirée de l'hébergeur, pas un essai fait avant elle (followHostEvening,
// que la minuterie n'a peut-être pas encore passé : `hostEvening`).
const eveningJustEnded = () => hosted.access().open === false &&
  (hostEvening || (hostClosedAt !== null && Date.now() - hostClosedAt < EVENING_JUST_ENDED_MS));

// QR de table imprimé une seule fois, scanné : l'accès du soir à sa table. La
// table s'ouvre au premier scan ; partie, elle se rouvre neuve et les liens des
// clients d'avant restent morts. Rien d'autre ne crée de table : ni la lecture
// de la page (aperçu de lien, robot), ni un nom hors de la liste.
function openLastingTable(req, res, body) {
  res.nightAlreadySaved = true; // rien n'a changé, sauf une table ouverte plus bas
  const id = lastingQr.find(body.table, body.token);
  if (id === null) {
    const wait = lastingQr.refuse(eventClient(req));
    if (wait) throw Object.assign(new Error('Trop d’essais : réessaie dans une minute.'), { code: 'TABLE_SCAN_BUSY', retryAfter: wait });
    throw Object.assign(new Error('Ce QR ne sert plus. Demande le nouveau QR au bar.'), { code: 'TABLE_ACCESS', place: devicePlace(req, res) });
  }
  if (hosted.access().open === false) {
    const bar = closedBar(), finished = eveningJustEnded();
    throw Object.assign(new Error(finished ? 'Le karaoké est fini pour ce soir.' : 'Le karaoké n’a pas encore commencé.'),
      { code: 'NOT_OPEN', status: 409, bar, next: bar?.next, finished });
  }
  let table = sched.table(id, false);
  if (!table || !access.get(id)) {
    if (!table && sched.tables.size >= Scheduler.TABLE_LIMIT) {
      throw Object.assign(new Error('Toutes les tables sont prises ce soir : demande au bar.'), { code: 'TABLE_LIMIT', status: 409 });
    }
    if (!table) {
      // Nom donné ce soir à une autre table : jamais deux fois le même.
      const base = Scheduler.tableName(id);
      let name = base;
      for (let n = 2; sched.tableNamed(name); n++) name = `${base} (${n})`;
      table = sched.table(id);
      table.name = name;
    }
    seat(table);
    if (!access.get(id)) access.issue(id);
    sched.version++;
    saveTables();
    res.nightAlreadySaved = false;
  }
  return { url: `/t/${encodeURIComponent(id)}/${access.get(id)}` };
}

// Page « Imprimer » : les adresses des QR qui restent, pour le bar seulement.
function lastingQrView() {
  return { ...lastingQr.view(), tables: lastingQr.list().map(({ id, name, path: route }) =>
    ({ id, name, url: phoneBase() + route, qrUrl: `/qr-fixe/${encodeURIComponent(id)}.svg` })) };
}
function requireLastingEvenings() {
  if (ONE_NIGHT || hosted.oneNight()) {
    throw Object.assign(new Error('Soirée unique : rien n’est gardé, ces QR ne serviraient qu’une fois.'), { status: 409, code: 'ONE_NIGHT' });
  }
}

// Jetons des personnes que la page dit gérer (« x-person-tokens »). Une liste
// mal formée ne donne aucun accès.
function pageTokens(req) {
  try {
    const parsed = JSON.parse(String(req.headers['x-person-tokens'] || '[]'));
    return Array.isArray(parsed) ? parsed.filter(token => typeof token === 'string').slice(0, 40) : [];
  } catch (_) { return []; }
}

// Le code KaraFun reste sur le serveur, sauf pendant une Battle : le lien
// « Rejoindre la Battle » le donne aux téléphones qui gèrent une personne
// présente et nommée (battleForPhone), et les droits des invités de la
// télécommande KaraFun limitent seuls ce qu'il ouvre. Seules les pages venues
// d'un QR de table peuvent demander une recherche ou un catalogue ; le bar
// utilise sa clé. Sur le PC, la boucle locale du port du bar garde son accès historique.
function catalogReader(req, u) {
  if (isStaff(req, u)) return { kind: 'staff' };
  if (isLocal(req) && fromBarPage(req)) return { kind: 'pc-local' };
  const id = req.headers['x-table-id'], secret = req.headers['x-table-access'];
  if (typeof id !== 'string' || !id || typeof secret !== 'string' || !secret) {
    const e = new Error('Scanne le QR code de ta table pour consulter le catalogue.');
    e.code = 'TABLE_ACCESS';
    throw e;
  }
  const table = tableByAccess(id, secret);
  if (!table.individual) return { kind: 'table', id: table.id };
  // Le téléphone actuel de sa place, ou le navigateur d'où elle a été continuée
  // ailleurs (openPhoneLink) : il la gère toujours, jeton à l'appui.
  const owner = soloDeviceOwner(req);
  if (owner?.tableId === table.id && !owner.withdrawnAt &&
      (currentSoloDevice(req, owner) || pageTokens(req).some(token => sched.person(token) === owner))) {
    return { kind: 'solo', id: owner.soloKeyHash || owner.id };
  }
  const invitation = req.headers['x-solo-invitation'];
  requireSoloInvitation(table, invitation);
  return { kind: 'solo', id: SoloInvitations.digest(invitation) };
}

// Un QR divulgué ne peut pas envoyer des recherches sans fin vers KaraFun.
// Le budget est par table (ou par téléphone solo), avec un plafond commun :
// 60 téléphones peuvent lancer chacun quelques recherches dans la même minute,
// y compris derrière une unique adresse IP de Wi-Fi. Les sélections identiques
// sont partagées brièvement entre téléphones après vérification du QR.
const CATALOG_READ_WINDOW_MS = 60 * 1000;
const CATALOG_GLOBAL_PER_MINUTE = 180;
const CATALOG_TABLE_PER_MINUTE = 90;
const CATALOG_SOLO_PER_MINUTE = 30;
const CATALOG_MAX_ACTIVE = 6;
const CATALOG_MAX_QUEUED = 60;
const catalogGlobalBudget = { tokens: CATALOG_GLOBAL_PER_MINUTE, at: Date.now() };
const catalogActorBudgets = new Map();
const catalogReadCache = new Map();
const catalogQueue = [];
let catalogActive = 0;
function catalogBusyError(retryAfter = 1) {
  const e = new Error('Beaucoup de recherches en ce moment. Réessaie dans quelques secondes.');
  e.code = 'CATALOG_BUSY';
  e.retryAfter = retryAfter;
  return e;
}
function refillCatalogBudget(budget, maximum, now) {
  budget.tokens = Math.min(maximum, budget.tokens + Math.max(0, now - budget.at) * maximum / CATALOG_READ_WINDOW_MS);
  budget.at = now;
}
function reserveCatalogRead(reader) {
  if (reader.kind === 'staff' || reader.kind === 'pc-local') return;
  const now = Date.now();
  const key = `${reader.kind}:${reader.id}`;
  const maximum = reader.kind === 'solo' ? CATALOG_SOLO_PER_MINUTE : CATALOG_TABLE_PER_MINUTE;
  if (!catalogActorBudgets.has(key)) catalogActorBudgets.set(key, { tokens: maximum, at: now });
  const actor = catalogActorBudgets.get(key);
  refillCatalogBudget(catalogGlobalBudget, CATALOG_GLOBAL_PER_MINUTE, now);
  refillCatalogBudget(actor, maximum, now);
  if (catalogGlobalBudget.tokens < 1 || actor.tokens < 1) {
    throw catalogBusyError(Math.max(1, Math.ceil(Math.max(
      (1 - catalogGlobalBudget.tokens) * CATALOG_READ_WINDOW_MS / CATALOG_GLOBAL_PER_MINUTE,
      (1 - actor.tokens) * CATALOG_READ_WINDOW_MS / maximum) / 1000)));
  }
  catalogGlobalBudget.tokens -= 1;
  actor.tokens -= 1;
  if (catalogActorBudgets.size > 512) {
    for (const [id, value] of catalogActorBudgets) if (now - value.at > CATALOG_READ_WINDOW_MS) catalogActorBudgets.delete(id);
  }
}
function runCatalogWork(load) {
  if (catalogActive >= CATALOG_MAX_ACTIVE && catalogQueue.length >= CATALOG_MAX_QUEUED) {
    throw catalogBusyError(5);
  }
  return new Promise((resolve, reject) => {
    const run = () => {
      catalogActive++;
      Promise.resolve().then(load).then(resolve, reject).finally(() => {
        catalogActive--;
        const next = catalogQueue.shift();
        if (next) { clearTimeout(next.timer); next.run(); }
      });
    };
    if (catalogActive < CATALOG_MAX_ACTIVE) run();
    else {
      const ticket = { run, timer: null };
      ticket.timer = setTimeout(() => {
        const at = catalogQueue.indexOf(ticket);
        if (at >= 0) { catalogQueue.splice(at, 1); reject(catalogBusyError(5)); }
      }, 15000);
      catalogQueue.push(ticket);
    }
  });
}
// Hébergeur qui compte les lectures de KaraFun : ses bars partagent une adresse.
// Une liste sert alors une heure, une recherche dix minutes.
const LIST_SHARED_MS = 60 * 60 * 1000, SEARCH_SHARED_MS = 10 * 60 * 1000;
const catalogTtl = (alone, shared) => hosted.karafunPages?.() ? shared : alone;
async function readCatalog(reader, key, ttlMs, load) {
  // Le bar garde toujours sa recherche même si les clients remplissent la file.
  if (reader.kind === 'staff' || reader.kind === 'pc-local') return load();
  const now = Date.now();
  const cacheKey = `${CODE}|${key}`;
  const cached = catalogReadCache.get(cacheKey);
  if (cached && now < cached.until) return cached.promise;
  if (catalogActive >= CATALOG_MAX_ACTIVE && catalogQueue.length >= CATALOG_MAX_QUEUED) throw catalogBusyError(5);
  reserveCatalogRead(reader);
  const item = { until: Infinity, promise: null };
  item.promise = runCatalogWork(load).then(value => { item.until = Date.now() + ttlMs; return value; });
  catalogReadCache.delete(cacheKey);
  catalogReadCache.set(cacheKey, item);
  item.promise.catch(() => { if (catalogReadCache.get(cacheKey) === item) catalogReadCache.delete(cacheKey); });
  if (catalogReadCache.size > 512) catalogReadCache.delete(catalogReadCache.keys().next().value);
  return item.promise;
}

function catalogBusy(res, error) {
  if (error.code !== 'CATALOG_BUSY') return false;
  send(res, 429, { error: error.message, code: error.code }, undefined,
    { 'Retry-After': String(error.retryAfter) });
  return true;
}

function cookieValue(req, name) {
  const raw = String(req.headers.cookie || '').split(';').map(part => part.trim())
    .find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
  return raw && /^[A-Za-z0-9_-]{32}$/.test(raw) ? raw : null;
}
const cookieDigest = value => value ? crypto.createHash('sha256').update(value).digest('hex') : null;
const cookieHash = (req, name) => cookieDigest(cookieValue(req, name));
const newCookie = () => crypto.randomBytes(24).toString('base64url');

// Les deux témoins d'un téléphone, posés ou renouvelés pour un an avec la
// réponse : celui de la place prise (`name`), et celui de l'autre sorte de
// place, à table ou en solo, qui n'y désigne personne. Ils gardent leur valeur
// d'une soirée à l'autre : l'application posée sur l'écran d'accueil d'un
// iPhone a reçu une copie de ceux de Safari et ne verra pas les suivants
// (devicePlace). Rend l'empreinte du premier. En démonstration, ils ne durent qu'une
// demi-journée, et celui qu'une vraie soirée a posé à la même adresse reste tel quel.
const phoneCookieSec = () => demoRegulars ? 12 * 3600 : 365 * 24 * 3600;
function setPhoneCookies(req, res, name, value = cookieValue(req, name) || newCookie()) {
  const other = name === SOLO_COOKIE ? DEVICE_COOKIE : SOLO_COOKIE;
  const lines = new Map([res.getHeader('Set-Cookie') || []].flat().map(line => [line.split('=', 1)[0], line]));
  const put = (key, kept) => demoRegulars && kept === cookieValue(req, key) ? null : lines.set(key, `${key}=${kept}; Path=/; Max-Age=${phoneCookieSec()}; HttpOnly; SameSite=Lax${SERVER || req.socket.localPort === PUBLIC_PORT ? '; Secure' : ''}`);
  put(name, value);
  if (!lines.has(other)) put(other, cookieValue(req, other) || newCookie());
  if (lines.size) res.setHeader('Set-Cookie', [...lines.values()]);
  return cookieDigest(value);
}

function soloCookieHash(req) {
  return cookieHash(req, SOLO_COOKIE);
}

// Téléphone d'une table ordinaire : son cookie, neuf s'il n'en a pas (un seul
// par réponse).
function ensureDeviceCookie(req, res) {
  res.deviceHash ||= setPhoneCookies(req, res, DEVICE_COOKIE);
  return res.deviceHash;
}

// Personnes présentes gérées par un téléphone : ses fiches des tables
// ordinaires, celles qu'il a menées dans un autre navigateur et, vu de sa
// propre page, sa place « En solo » nommée, même passée à une table par le bar ;
// une fois chacune (une personne déplacée en solo par le bar garde les deux).
function phonePeople(hash, req = null) {
  const present = [...sched.people.values()].filter(p => !p.withdrawnAt);
  const people = new Set(hash ? present.filter(p => p.deviceHash === hash || phoneSharers.get(p.token)?.includes(hash)) : []);
  const solo = req ? activeSoloDeviceOwner(req) || present.find(p => currentSoloDevice(req, p)) : null;
  if (solo && !solo.nameRequired) people.add(solo);
  return [...people];
}

// Règle « un prénom par téléphone » active (réglage du bar) : sinon, pas de
// limite, ni refus ni demande ; le téléphone de chacun reste noté (deviceHash).
const phoneRule = () => settings.onePersonPerPhone === true;
const phoneLimit = hash => !phoneRule() ? Infinity : (hash && phoneLimits.get(hash)) || 1;

// Une personne de plus sur ce téléphone (inscription, ajout, reprise) : au-delà
// de ce que le bar permet, PHONE_LIMIT (`target` : la personne reprise, qui
// ne compte pas si ce téléphone la gère déjà ; `leaving` : la place qu'elle remplace).
function requirePhoneRoom(req, hash, target = null, leaving = null) {
  const managed = phonePeople(hash, req).filter(p => p !== target && p !== leaving);
  if (managed.length < phoneLimit(hash)) return;
  const names = joinNames(managed.map(p => p.name));
  const error = new Error(target
    ? `Ce téléphone gère déjà ${names} : pour gérer aussi ${target.name}, demande l’accord du bar.`
    : `Ce téléphone gère déjà ${names}. Chacun s’inscrit avec son propre téléphone ; pour quelqu’un sans téléphone, demande l’accord du bar.`);
  error.code = 'PHONE_LIMIT'; error.status = 409;
  throw error;
}

// Personnes d'un téléphone vues par le bar, sans la requête du téléphone :
// ses fiches des tables, plus sa place « En solo » notée avec sa demande.
function requestPeople(hash, request) {
  const people = phonePeople(hash);
  const solo = request?.soloId ? sched.people.get(request.soloId) : null;
  if (solo && !solo.withdrawnAt && !solo.nameRequired && !people.includes(solo)) people.push(solo);
  return people;
}

const phoneRequestView = request => request ? { name: request.name, kind: request.kind, status: request.status,
  ...(request.limit ? { limit: request.limit } : {}) } : null;

// Ce que la page d'une table ordinaire sait de son téléphone : qui il gère,
// combien il peut en gérer, et où en est sa demande au bar.
function phoneView(req) {
  if (!phoneRule()) return null;
  const hash = cookieHash(req, DEVICE_COOKIE);
  return { managed: phonePeople(hash, req).map(p => p.name), limit: phoneLimit(hash),
    request: phoneRequestView(hash ? phoneRequests.get(hash) : null) };
}

// Page sans mémoire sur un téléphone qui gère déjà quelqu'un à cette table :
// l'iPhone ouvre ainsi l'icône posée sur l'écran d'accueil, où il ne copie que
// les témoins (25 décembre 2026). Ses personnes lui sont rendues, celles que
// ce même témoin désigne déjà au bar ; à une table, aussi celle que le bar y a
// fait passer depuis « En solo » : une reprise à la table efface ce témoin-là
// (claimPerson). Un QR d'invitation, de reprise ou d'événement suit son propre
// chemin.
function devicePeople(req, table) {
  const hash = cookieHash(req, DEVICE_COOKIE);
  const solo = table.individual ? soloDeviceOwner(req) : null;
  return [...sched.people.values()].filter(p => p.tableId === table.id && !p.withdrawnAt && !p.nameRequired &&
    (table.individual ? p === solo && currentSoloDevice(req, p) : (!!hash && p.deviceHash === hash) || currentSoloDevice(req, p)));
}

// Page qui ne trouve personne (lien mort, ou table quittée), ouverte par un
// téléphone inscrit ailleurs ce soir : l'application posée sur l'écran
// d'accueil garde l'adresse du jour où elle l'a été. Adresse de sa place, la
// dernière vue s'il en a plusieurs, selon la même règle que devicePeople : ce
// témoin y gère déjà quelqu'un.
function devicePlace(req, res) {
  const [person] = [...sched.tables.values()].flatMap(table => access.get(table.id) ? devicePeople(req, table) : [])
    .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  if (!person) return null;
  setPhoneCookies(req, res, sched.table(person.tableId, false).individual ? SOLO_COOKIE : DEVICE_COOKIE);
  return `/t/${encodeURIComponent(person.tableId)}/${access.get(person.tableId)}`;
}

// Même téléphone, autre navigateur (demande du gérant du 25 décembre 2026) :
// sur iPhone, Brave et quelques autres ne posent pas l'icône de l'écran
// d'accueil. Leur page donne un lien `?suite=`, que Safari ouvre : il gère
// alors les mêmes personnes au lieu de les inscrire une seconde fois, et
// l'autre navigateur les garde. Chacun garde aussi ses témoins : une icône
// posée un autre soir y retrouve sa place, et un lien envoyé à quelqu'un ne
// mêle pas leurs téléphones au-delà de la soirée, sauf s'il en pose l'icône sur son
// iPhone (followHome) : rien ne la distingue de celle du même téléphone. Un seul lien à la fois, une
// demi-heure, en mémoire seulement ; ouvert, il sert encore une minute, pour
// une réponse perdue en route.
const phoneLinks = new Map(); // empreinte du code → { tokens, from, expiresAt }
const PHONE_LINK_AGAIN_MS = 60 * 1000;
// Jeton d'une personne → navigateurs qui l'ont menée ailleurs et la gèrent
// toujours : elle y compte encore (« un prénom par téléphone »). Une reprise
// change le jeton : ils l'oublient.
const phoneSharers = new Map();
function createPhoneLink(req, table, given) {
  const solo = table.individual ? soloDeviceOwner(req) : null;
  const tokens = (Array.isArray(given) ? given.slice(0, 40) : []).filter(token => {
    const p = typeof token === 'string' ? sched.person(token) : null;
    return p?.tableId === table.id && !p.withdrawnAt && !p.nameRequired && (!table.individual || p === solo);
  });
  if (!tokens.length) {
    throw Object.assign(new Error('Ce navigateur ne peut pas transmettre ta place. Demande un QR de reprise au bar.'), { code: 'NO_PERSON' });
  }
  for (const [key, link] of phoneLinks) if (link.expiresAt <= Date.now() || link.tokens.some(token => tokens.includes(token))) phoneLinks.delete(key);
  const code = crypto.randomBytes(16).toString('base64url');
  phoneLinks.set(cookieDigest(code), { tokens, from: cookieHash(req, DEVICE_COOKIE), expiresAt: Date.now() + TRANSFER_LINK_MS });
  return { code };
}

// Lien ouvert : { names }, ses personnes encore là, gérées d'ici aussi ;
// { lost }, lien mort ; { kept }, qui ce navigateur gère déjà quand les deux ne
// tiennent pas ensemble : une seule place « En solo », ou plus de personnes que
// le bar n'en permet à l'un de ces navigateurs (« un prénom par téléphone »). Le
// lien n'a alors pas servi.
function openPhoneLink(req, res, code) {
  const link = phoneLinks.get(cookieDigest(code)), now = Date.now();
  const people = link?.expiresAt > now ? link.tokens.map(token => sched.person(token)).filter(p => p && !p.withdrawnAt) : [];
  if (!people.length) return { lost: true };
  const isSolo = p => !!sched.table(p.tableId, false)?.individual;
  const hash = cookieHash(req, DEVICE_COOKIE);
  const others = phonePeople(hash, req).filter(p => !people.includes(p));
  const tooMany = others.length + people.length > Math.max(phoneLimit(hash), phoneLimit(link.from));
  if (others.length && (tooMany || (people.some(isSolo) && others.some(p => p.soloDeviceHashes?.includes(soloCookieHash(req)))))) {
    return { kept: others.map(p => p.name) };
  }
  link.expiresAt = Math.min(link.expiresAt, now + PHONE_LINK_AGAIN_MS);
  for (const p of people) {
    // Le navigateur du dernier lien ouvert la gère toujours, comme celui qui donne celui-ci.
    const sharers = [p.deviceHash, link.from].filter(Boolean);
    if (isSolo(p)) takeSoloPlace(req, res, p, soloDeviceOwner(req));
    else p.deviceHash = ensureDeviceCookie(req, res);
    if (sharers.length) phoneSharers.set(p.token, [...new Set([...(phoneSharers.get(p.token) || []), ...sharers])].slice(-SOLO_DEVICE_HISTORY));
  }
  // La réponse se compose avec les témoins de ce navigateur, neufs compris.
  const cookies = res.getHeader('Set-Cookie');
  if (cookies) req.headers.cookie = [cookies].flat().map(line => line.split(';', 1)[0]).join('; ');
  sched.version++;
  try { saveNight({ required: true }); } catch (_) { throw phoneSaveError(); }
  return { names: people.map(p => p.name) };
}

// « Demander au bar » : ajouter une personne sans téléphone (`name`) ou en
// reprendre une déjà inscrite (`personId`). Une demande par téléphone, la
// nouvelle remplace l'ancienne ; inutile tant qu'il reste de la place.
function requestPhoneRoom(req, res, body) {
  const t = tableByAccess(body.table, body.access);
  if (t.individual) throw new Error('En solo, chacun s’inscrit avec son propre téléphone.');
  let name, person = null;
  if (body.personId !== undefined) {
    person = sched.people.get(String(body.personId));
    if (!person || person.tableId !== t.id || person.withdrawnAt) throw new Error('Chanteur indisponible à cette table.');
    name = person.name;
  } else name = sched.validName(body.name, t.id);
  // Rien ne change tant que ce téléphone a de la place (sans empreinte, il ne
  // gère ici que son soliste éventuel) : ni cookie, ni sauvegarde.
  res.nightAlreadySaved = true;
  const known = cookieHash(req, DEVICE_COOKIE);
  const managed = phonePeople(known, req).filter(p => p !== person);
  if (managed.length < phoneLimit(known)) return { room: true };
  const before = { cookie: res.getHeader('Set-Cookie'), version: sched.version };
  const hash = ensureDeviceCookie(req, res);
  const previous = phoneRequests.get(hash);
  // Sa place « En solo » compte aussi, mais la page du bar ne voit pas ce
  // cookie : elle est notée avec la demande (requestPeople).
  const seen = phonePeople(hash);
  const solo = managed.find(p => !seen.includes(p)) || null;
  const request = { id: crypto.randomBytes(8).toString('hex'), tableId: t.id, name, kind: person ? 'claim' : 'add',
    personId: person?.id || null, soloId: solo?.id || null, at: Date.now(), status: 'pending' };
  phoneRequests.set(hash, request);
  sched.version++;
  // Jamais de demande annoncée au téléphone que le disque n'a pas gardée.
  try { saveNight({ required: true }); }
  catch (_) {
    if (previous) phoneRequests.set(hash, previous); else phoneRequests.delete(hash);
    sched.version = before.version;
    if (before.cookie === undefined) res.removeHeader('Set-Cookie');
    else res.setHeader('Set-Cookie', before.cookie);
    throw phoneSaveError();
  }
  journalEvent('phone.requested', { tableId: t.id, kind: request.kind, managed: managed.length });
  return { request: phoneRequestView(request) };
}

// « Annuler la demande », ou demande déjà répondue que la page efface.
function cancelPhoneRequest(req, res, body) {
  tableByAccess(body.table, body.access);
  res.nightAlreadySaved = true;
  const hash = cookieHash(req, DEVICE_COOKIE);
  const request = hash ? phoneRequests.get(hash) : undefined;
  if (!request) return { ok: true };
  const version = sched.version;
  phoneRequests.delete(hash);
  sched.version++;
  try { saveNight({ required: true }); }
  catch (_) { phoneRequests.set(hash, request); sched.version = version; throw phoneSaveError(); }
  return { ok: true };
}

// Écriture impossible : le téléphone réessaie (même réponse que le suivi d'une personne déplacée).
function phoneSaveError() {
  const error = new Error('Sauvegarde impossible : réessaie dans un instant.');
  error.status = 503;
  return error;
}

// Réponse du bar : `limit`, le nombre de personnes que ce téléphone pourra
// gérer au plus, au-dessus de celles qu'il gère déjà.
function answerPhoneRequest(body, granted) {
  const found = [...phoneRequests].find(([, request]) => request.id === String(body.id || '') && request.status === 'pending');
  if (!found) throw new Error('Cette demande n’attend plus de réponse : la page est peut-être à recharger.');
  const [hash, request] = found;
  const managed = requestPeople(hash, request);
  if (granted) {
    const limit = Number(body.limit);
    if (!Number.isInteger(limit) || limit <= managed.length || limit > PHONE_LIMIT_MAX) {
      throw new Error(`Choisis entre ${managed.length + 1} et ${PHONE_LIMIT_MAX} personnes pour ce téléphone.`);
    }
    phoneLimits.set(hash, limit);
    request.limit = limit;
  }
  request.status = granted ? 'granted' : 'refused';
  const holder = managed.length ? `du téléphone qui gère ${joinNames(managed.map(p => p.name))}` : 'd’un téléphone';
  sched.note(granted ? `Demande ${holder} (${sched.table(request.tableId, false)?.name || request.tableId}) : jusqu’à ${request.limit} personnes, accordé par le bar`
    : `Demande ${holder} pour ${request.name} : refusée par le bar`);
  if (granted) journalEvent('phone.granted', { tableId: request.tableId, kind: request.kind, limit: request.limit });
  else journalEvent('phone.refused', { tableId: request.tableId, kind: request.kind });
  return { ok: true };
}

// Téléphones dans la sauvegarde de la soirée : empreintes seulement.
const phonesSnapshot = () => ({ limits: [...phoneLimits], requests: [...phoneRequests] });
function restorePhones(phones) {
  phoneLimits.clear();
  phoneRequests.clear();
  for (const [hash, limit] of phones?.limits || []) phoneLimits.set(hash, limit);
  for (const [hash, request] of phones?.requests || []) phoneRequests.set(hash, request);
}

function soloDeviceOwner(req) {
  const hash = soloCookieHash(req);
  if (!hash) return null;
  return [...sched.people.values()].find(person =>
    sched.table(person.tableId, false)?.individual &&
    Array.isArray(person.soloDeviceHashes) && person.soloDeviceHashes.includes(hash)) || null;
}

// Place solo qui empêche ce navigateur d'en reprendre une autre : une personne
// marquée partie ne la retient plus (son doublon, par exemple), une personne
// présente oui. Créer une place reste refusé même après un départ
// (soloDeviceOwner) : la personne partie peut être réactivée par le bar.
function activeSoloDeviceOwner(req) {
  const owner = soloDeviceOwner(req);
  return owner && !owner.withdrawnAt ? owner : null;
}

// Reprise d'un profil par ce navigateur : il quitte sa place partie, qui
// revient sans téléphone si le bar la réactive (jamais deux places actives
// pour un navigateur), ou la place sans prénom d'un QR personnel, qui reste
// à son papier. Le téléphone actuel est le dernier de la liste : à sa
// place, une empreinte qu'aucun navigateur n'envoie, pour qu'un ancien
// téléphone écarté par un transfert ne redevienne pas le téléphone actuel.
function releaseSoloDevice(req, owner) {
  const hash = soloCookieHash(req);
  if (!hash || !Array.isArray(owner.soloDeviceHashes)) return;
  const current = owner.soloDeviceHashes.at(-1) === hash;
  owner.soloDeviceHashes = owner.soloDeviceHashes.filter(saved => saved !== hash);
  if (current && owner.soloDeviceHashes.length) owner.soloDeviceHashes.push(crypto.randomBytes(32).toString('hex'));
  if (!owner.soloDeviceHashes.length) delete owner.soloDeviceHashes;
}

// Personne notée partie, sur une page restée ouverte ou un autre navigateur : la
// suite, jamais une impasse.
function personLeftError(person) {
  const error = new Error(sched.table(person.tableId, false)?.individual
    ? 'Tu es noté parti. Si tu es là, demande un nouveau QR au bar.'
    : 'Tu es noté parti. Si tu es là, touche « Je suis toujours là » sur la page de ta table.');
  error.code = 'PERSON_LEFT';
  return error;
}

// Geste sur des places, écrit tout de suite ou défait en entier : rien n'est annoncé
// au téléphone que le disque n'a pas gardé.
function placeDurably(res, work) {
  const people = [...sched.people.values()].map(p => [p, { ...p }]);
  const before = { byToken: [...sched.byToken], codes: [...personShareCodes], requests: [...phoneRequests],
    log: sched.log.slice(), version: sched.version, invitations: soloInvitations.serialize(), cookie: res.getHeader('Set-Cookie') };
  const refill = (map, entries) => { map.clear(); for (const [key, value] of entries) map.set(key, value); };
  try {
    const out = work();
    saveNight({ required: true });
    res.nightAlreadySaved = true;
    return out;
  } catch (error) {
    for (const [p, saved] of people) {
      for (const key of Object.keys(p)) if (!Object.hasOwn(saved, key)) delete p[key];
      Object.assign(p, saved);
    }
    refill(sched.people, people.map(([p]) => [p.id, p]));
    refill(sched.byToken, before.byToken);
    refill(personShareCodes, before.codes);
    refill(phoneRequests, before.requests);
    soloInvitations.restore(before.invitations);
    sched.log = before.log;
    if (sched.version !== before.version) sched.version = before.version;
    if (before.cookie === undefined) res.removeHeader('Set-Cookie');
    else res.setHeader('Set-Cookie', before.cookie);
    throw error;
  }
}

// Personne de retour, par le bar ou par elle-même : même fiche, même historique
// de passages ; ses titres suivent (giveSongsBack).
function revivePerson(p, by) {
  const t = sched.table(p.tableId, false);
  p.withdrawnAt = null;
  if (p.leftSongs) p.leftSongs = { ...p.leftSongs, backAt: Date.now(), backTurn: sched._waitSerial() };
  sched.note(`${t.individual ? `${p.name} revient` : `${p.name} revient à ${t.name}`} ; son historique de passages est conservé`, by);
}
// Ses titres d'avant le départ reviennent, dans leur ordre et avec l'attente déjà faite.
// Les règles d'un ajout s'appliquent ; un duo revient seul, son partenaire a pu choisir
// autre chose. Un titre que KaraFun n'a pas encore rendu attend ici (`p.leftSongs`) :
// joué quand même, il est oublié ; rendu, il reprend la tête (settleReturns).
function giveSongsBack(p) {
  const left = p.leftSongs, out = { back: [], alone: [], lost: [] };
  if (!left || p.withdrawnAt || left.backAt == null) return out;
  const busy = item => (pending && pending.sel.ids[0] === p.id && pending.sel.song.songId === item.songId ? pending : null) ||
    tracked.find(tr => tr.sel.ids[0] === p.id && tr.sel.song.songId === item.songId);
  const played = item => sched.stageHistory.some(entry => entry.entryId === item.entryId);
  const waiting = [], before = sched.songsOf(p).length, since = p.readySince;
  let first = 0;
  for (const item of left.songs) {
    if (played(item)) continue;
    // Encore dans KaraFun : rendu, il revient ; laissé à KaraFun, il y sera chanté.
    const sent = busy(item);
    if (sent) { if (sent.cancelled) waiting.push(item); continue; }
    try {
      if (item.duet) assertDuoAllowed();
      assertSongLength(p, [item], 'song');
      const choice = catalogChoice(item);
      sched.chooseSong(p, choice.song, 'append');
      const added = sched.songsOf(p).at(-1);
      choice.certify(added);
      if (item.settings) added.settings = { ...item.settings };
      if (left.late) sched.reorderSongs(p, added.entryId, first++);
      out.back.push(item.title);
      if (item.duet) out.alone.push(item.title);
    } catch (error) {
      if (error.code !== 'ALREADY_LISTED') out.lost.push(item.title);
    }
  }
  // Un titre choisi après le retour a déjà sa propre attente, commencée plus tard : la
  // sienne d'avant la remplace, sauf s'il a chanté depuis.
  if (out.back.length && (!before || (left.late && since >= left.backAt - left.waited && p.lastAppearanceTurn <= left.backTurn))) leftSongs.giveWait(sched, p, left);
  if (waiting.length) p.leftSongs = { ...left, songs: waiting, late: true };
  else delete p.leftSongs;
  return out;
}
// Titres rendus par KaraFun après le retour de leur chanteur.
function settleReturns() {
  for (const p of sched.people.values()) if (p.leftSongs && !p.withdrawnAt) giveSongsBack(p);
}
// Ce que la page dit du retour ; la soirée est écrite avec les titres.
function returnedSongs(p) {
  const { back, alone, lost } = giveSongsBack(p);
  if (back.length) syncAfterChange();
  return { songs: back.length, ...(alone.length ? { alone } : {}), ...(lost.length ? { lost } : {}) };
}
const tableRoom = (t, leaving = null) => t.individual || sched.tableSingers(t.id).filter(person => !person.withdrawnAt && person !== leaving).length < t.headcount;
const tableFullError = () => Object.assign(new Error('Table complète. Demande au bar d’ajouter une place.'), { code: 'TABLE_FULL' });

// Rescanner un QR du bar, c'est être de retour (demande du propriétaire du 30 décembre
// 2026). Seul le téléphone actuel de la personne passe ici. `invitation` : un QR
// individuel neuf, qui sert et devient sa clé personnelle.
function comeBack(res, p, invitation = null) {
  placeDurably(res, () => {
    revivePerson(p, 'info');
    p.lastActionAt = Date.now();
    if (!invitation) return;
    soloInvitations.consume(invitation, p.tableId);
    p.soloKeyHash = SoloInvitations.digest(invitation);
    delete p.soloKeyRevoked;
  });
  journalEvent('person.reactivated', { personId: p.id });
  res.nightAlreadySaved = false;
  return { id: p.id, token: p.token, ...returnedSongs(p), nameRequired: !!p.nameRequired, returned: true, ...(p.nameRequired ? {} : { name: p.name }) };
}

// Une personne de ce soir n'a rien en route : ni titre dans KaraFun ou sur scène, ni voix
// dans une Battle. Un reçu rendu par KaraFun remettrait ses compteurs d'avant.
const settled = p => !liveReceipts().some(sel => sel.ids.includes(p.id)) && !(p.leftSongs && !p.withdrawnAt) &&
  !(battleVote.ballot && (battleVote.ballot.proposerId === p.id || battleVote.ballot.votes?.some(([voter]) => voter === p.id)));
// `other` et `p` sont la même personne (lib/one-person.js) : tout de suite, ou dès que leurs
// titres sont sortis de KaraFun (`p.sameAs`, settleSame). Les titres d'`other` passent par
// les règles d'un retour.
const foldedTokens = new Map(); // jeton d'une fiche disparue → son prénom, pour dire à sa page où elle est passée
function makeOne(p, other) {
  if (!settled(p) || !settled(other)) { p.sameAs = [...new Set([...(p.sameAs || []), other.id])]; return false; }
  // Ce qui l'attendait, elle, attend désormais `p`.
  const waiting = [...(p.sameAs || []), ...(other.sameAs || [])].filter(id => id !== p.id && id !== other.id);
  if (waiting.length) p.sameAs = [...new Set(waiting)]; else delete p.sameAs;
  for (const one of sched.people.values()) if (one !== p && one.sameAs?.includes(other.id)) one.sameAs = [...new Set(one.sameAs.map(id => id === other.id ? p.id : id))];
  const photo = other.photo, name = other.name, now = Date.now(), backTurn = sched._waitSerial();
  if (!other.withdrawnAt) leavePerson(other, 'self');
  // L'attente rendue ci-dessous remet la place d'`other` : son propre dernier passage reste.
  const lastTurn = sched._linePlaceTurn(p);
  let wait = onePerson.waitOf(sched, p), lost = [];
  if (other.leftSongs) {
    const left = { ...other.leftSongs, backAt: now, backTurn, late: true }, place = now - left.waited, theirs = {};
    leftSongs.giveWait(sched, theirs, left);
    // Celle des deux qui attendait d'abord garde ses titres en tête.
    left.late = !wait || place < wait.place;
    if (left.late) wait = { place, turn: theirs.placeTurn || 0, ...theirs };
    p.leftSongs = left;
    ({ lost = [] } = giveSongsBack(p) || {});
    delete p.leftSongs;
  }
  p.placeTurn = Math.max(lastTurn, sched._linePlaceTurn(p));
  foldedTokens.set(other.token, name);
  if (foldedTokens.size > SAME_MAX) foldedTokens.delete(foldedTokens.keys().next().value);
  onePerson.fold(sched, p, other, wait);
  p.photo ||= photo;
  personShareCodes.delete(other.id);
  sched.note(name === p.name ? `${p.name} : ses deux inscriptions sont réunies` : `${name} et ${p.name} : la même personne, une seule inscription`, 'info');
  if (lost.length) sched.note(`${p.name} : à rechoisir, ${lost.map(title => `« ${title} »`).join(', ')}`, 'info');
  return true;
}
function settleSame() {
  for (const p of [...sched.people.values()]) {
    if (!p.sameAs || p.withdrawnAt || !sched.people.has(p.id)) continue;
    const ids = p.sameAs;
    delete p.sameAs;
    for (const id of ids) { const other = sched.people.get(id); if (other && other !== p) makeOne(p, other); }
  }
}

// Prénom d'une personne partie ce soir d'ici, refusé (même à une table qui compte
// encore les personnes parties, donc complète) : la page demande si c'est elle, au lieu de renvoyer
// vers le bar.
const goneRival = (t, name, mine = null) => {
  const wanted = Scheduler.nameKey(String(name || '').replace(/\s+/g, ' ').trim());
  return sched.nameRivals(t.id, mine?.id).find(p => p.withdrawnAt && p.tableId === t.id && Scheduler.nameKey(p.name) === wanted) || null;
};
function sayGone(error, t, name, mine = null) {
  const p = error.code === 'NAME_TAKEN' ? goneRival(t, name, mine) : null;
  if (p) error.gone = p.name;
  return error;
}
// Oui : ce navigateur reprend sa place de ce soir, même historique et mêmes titres ; la
// place neuve disparaît. Ce qu'elle chante va toujours à sa liste, que ce navigateur ne
// montre pas : il n'a rien prouvé (`handed`).
function takeBack(req, res, t, mine, name) {
  const p = goneRival(t, name, mine);
  if (!p) throw Object.assign(new Error('Cette personne est déjà revenue. Donne ton prénom avec l’initiale de ton nom, ou demande au bar.'), { code: 'NAME_TAKEN' });
  if (t.individual ? !mine?.nameRequired : !!mine) throw Object.assign(new Error('Demande un nouveau QR au bar.'), { code: 'SOLO_INVITATION' });
  return takePlace(req, res, t, mine, p);
}
// La place d'une personne passe à ce navigateur ; partie, elle revient. `known` : sa clé l'a
// prouvé, sa liste suit.
function takePlace(req, res, t, mine, p, { known = false, home = known, invitation = null } = {}) {
  const gone = !!p.withdrawnAt, hash = ensureDeviceCookie(req, res);
  if (!t.individual) requirePhoneRoom(req, hash, p);
  if (gone && !tableRoom(t)) throw tableFullError();
  if (gone && (mine?.viaEvent || p.viaEvent) && PrivateEvent.full(sched.people.values())) throw privateEventFullError();
  placeDurably(res, () => {
    if (mine) dropPlaceholder(mine);
    if (gone) revivePerson(p, 'info'); else sched.note(`${p.name} est maintenant géré depuis un autre téléphone`, 'info');
    personShareCodes.delete(p.id);
    sched.byToken.delete(p.token);
    p.token = crypto.randomBytes(16).toString('hex');
    sched.byToken.set(p.token, p.id);
    if (!known && p.homePhone && p.homePhone !== hash) p.handed = true; else delete p.handed;
    // Reconnu : la même liste, désormais par ce navigateur.
    if (home && ![...sched.people.values()].some(other => other !== p && other.homePhone === hash)) { p.homePhone = hash; delete p.alsoPhone; }
    if (t.individual) {
      delete p.soloDeviceHashes; delete p.deviceHash;
      bindSoloDevice(req, res, p);
      if (mine?.soloKeyHash) { p.soloKeyHash = mine.soloKeyHash; delete p.soloKeyRevoked; }
      if (mine?.viaEvent) p.viaEvent = true;
      if (invitation) { soloInvitations.consume(invitation, t.id); p.soloKeyHash = SoloInvitations.digest(invitation); delete p.soloKeyRevoked; }
    } else { delete p.soloDeviceHashes; p.deviceHash = hash; phoneRequests.delete(hash); }
    p.lastActionAt = Date.now();
  });
  if (gone) journalEvent('person.reactivated', { personId: p.id });
  journalEvent('person.transferred', { personId: p.id });
  res.nightAlreadySaved = false;
  return { id: p.id, token: p.token, ...(gone ? returnedSongs(p) : { songs: 0 }), returned: true, name: p.name };
}

// ------------------------------------------------------------------ « On te reconnaît la prochaine fois »
// La personne à qui est la liste de ce téléphone, parmi celles qu'il gère. Reprise par
// code ou par « C'est toi ? » (`handed`), elle n'est peut-être pas à lui.
// Sur un téléphone prêté, la première personne de la soirée est la sienne, même partie. Partie
// d'une table et inscrite à une autre, elle a deux fiches du même prénom.
const sameName = (one, other) => Scheduler.nameKey(one.name) === Scheduler.nameKey(other.name);
const firstAt = hash => [...sched.people.values()].find(p => !p.nameRequired && !inTrial(p.id) && p.homePhone === hash) || null;
const listOwner = (people, hash) => !hash ? null : people.find(p => !p.withdrawnAt && !p.nameRequired && !p.handed && !inTrial(p.id) && fillsList(p) && sameName(firstAt(p.homePhone), p) &&
  !sungSongs.keysAt(p.homePhone).some(key => sched.people.has(key.who) && !sameName(sched.people.get(key.who), p)) &&
  (p.homePhone === hash || p.alsoPhone === hash || sungSongs.listsOf(hash).some(id => sungSongs.listsOf(p.homePhone).includes(id)))) || null;
// Sa place de ce soir : une clé mène à une liste, que d'autres peuvent partager. Il faut donc
// une personne inscrite d'un téléphone que cette clé a fait reconnaître, et que ce soit
// elle : la même que la dernière fois, le même prénom, ou la seule de ces téléphones.
function keyPlace(key, t, mine = null) {
  // Elle a déjà servi à cette personne.
  if (mine && key.who === mine.id) return null;
  const near = [...sched.people.values()].filter(p => p !== mine && !p.nameRequired && !inTrial(p.id) && key.phones.includes(p.homePhone));
  const named = near.filter(p => key.name && sameName(p, key)), last = near.find(p => p.id === key.who);
  const p = (last && !last.withdrawnAt ? last : null) || named.find(one => !one.withdrawnAt) || last || (named.length ? named.at(-1) : near.length === 1 ? near[0] : null);
  // Partie d'une autre table : elle s'inscrit ici, avec son prénom (`t` nul : où qu'elle soit).
  return p && (!t || !p.withdrawnAt || p.tableId === t.id) && sched.table(p.tableId, false) ? p : null;
}
// Par un nom ou parce que cette clé vient de lui servir ; sinon, la seule personne d'un
// téléphone, peut-être prêté.
const keySure = (key, p) => p.id === key.who || (!!key.name && sameName(key, p));
// Sa clé a déjà fait reconnaître ce navigateur, et elle est ce soir dans un autre : scanner
// un QR suffit, sans prénom ni téléphone à montrer. Jamais par une réunion faite au bar.
function provenBack(req, t, mine = null) {
  const hash = cookieHash(req, DEVICE_COOKIE);
  if (!hash || lentPhones.has(hash) || !passkeys.site() || phonePeople(hash, req).some(p => p !== mine)) return null;
  for (const key of sungSongs.keysAt(hash)) {
    const p = keyPlace(key, t, mine);
    if (p && p.homePhone !== hash && keySure(key, p)) return { key, p };
  }
  return null;
}
function takeProven(req, res, t, mine, { key, p }, invitation = null) {
  const at = sched.table(p.tableId, false), here = at === t;
  sungAct(() => sungSongs.servedKey(key.id, p.id, p.name));
  return { ...takePlace(req, res, at, mine, p, { known: true, invitation: here ? invitation : null }), nameRequired: false,
    ...(here ? {} : { place: `/t/${encodeURIComponent(at.id)}/${access.get(at.id)}` }) };
}
// ------------------------------------------------------------------ Il scanne, il est inscrit
// Un navigateur qui a déjà servi à s'inscrire ici scanne un QR (demande du propriétaire du
// 31 décembre 2026) : sa place de ce soir passe là où est ce QR ; sans place, il est inscrit
// à son prénom habituel. Seulement sur un scan que dit la page, et jamais en soirée fictive,
// en soirée unique, à la table d'essai, ni pour qui ne garde rien.
const lentPhones = new Set(); // téléphones dont on a dit ce soir « Ce n'est pas toi ? »
const borrowers = new Set(); // personnes inscrites ensuite sur ces téléphones
const arrivals = new Map(); // personne arrivée ainsi → de quoi remettre comme avant (undoArrival)
const directHash = (req, t) => {
  const hash = cookieHash(req, DEVICE_COOKIE);
  return hash && !DEMO && !isTrialTable(t.id) && sungSongs.enabled() && sungSongs.keeps(hash) ? hash : null;
};
// Qui arrive : { p }, sa personne de ce soir ; { name }, à inscrire ; ou null. Reprise par
// code (`handed`), une personne n'est peut-être pas à lui : elle ne bouge pas toute seule.
function whoArrives(req, t) {
  const hash = directHash(req, t);
  if (!hash) return null;
  const here = phonePeople(hash, req).filter(p => !p.nameRequired && !inTrial(p.id)), lent = lentPhones.has(hash);
  // Prêté : l'emprunteur, s'il est seul dessus ; rendu, on ne sait pas qui le tient.
  if (lent) return here.length === 1 && borrowers.has(here[0].id) ? { p: here[0] } : null;
  const own = here.find(p => p.homePhone === hash && !p.handed);
  if (own) return { p: own };
  const gone = [...sched.people.values()].filter(p => p.withdrawnAt && !p.nameRequired && !p.handed && !inTrial(p.id) && p.homePhone === hash &&
    sched.table(p.tableId, false) && (p.deviceHash === hash || currentSoloDevice(req, p))).at(-1);
  if (gone) return { p: gone };
  // Venue d'un autre navigateur à lui ; jamais quelqu'un qu'il a ajouté sans téléphone.
  if (here.length === 1 && here[0].homePhone && !here[0].handed) return { p: here[0] };
  const name = here.length ? '' : sungSongs.ownName(hash);
  return name ? { name } : null;
}
// Celles que ce téléphone est seul à gérer, à la même table : elles suivent si la table a la place.
const companions = (req, p) => sched.table(p.tableId, false)?.individual ? [] :
  phonePeople(cookieHash(req, DEVICE_COOKIE), req).filter(one => one !== p && one.tableId === p.tableId && !one.nameRequired && !one.handed &&
    (!one.homePhone || one.homePhone === cookieHash(req, DEVICE_COOKIE)) && !phoneSharers.get(one.token)?.length);
const freePlaces = t => t.individual ? Infinity : t.headcount == null ? 0 : t.headcount - sched.tableSingers(t.id).length;
const moveLater = () => Object.assign(new Error('Une chanson est déjà dans KaraFun : ta place suivra juste après.'), { code: 'MOVE_LATER', status: 409 });
// Pourquoi `ids` ne peut pas passer à `t` tout de suite ; null : rien ne l'empêche.
// `name` : celui qu'elle prendrait. Partie, elle est contrôlée comme si elle était revenue.
function arrivalRefusal(t, p, ids, { back = false, name = '' } = {}) {
  if (!t.individual && t.headcount == null) return Object.assign(new Error('Le bar doit d’abord indiquer le nombre de personnes à cette table.'), { code: 'NEED_HEADCOUNT' });
  if (!back && freePlaces(t) < 1) return tableFullError();
  if (pending?.sel.ids.some(id => ids.includes(id))) return moveLater();
  const now = { name: p.name, withdrawnAt: p.withdrawnAt };
  Object.assign(p, { name: name || p.name, withdrawnAt: null });
  let refused;
  try { refused = sched.moveRefusal(ids, t.id, { from: p.tableId, receipts: liveReceipts(), stay: true }); } finally { Object.assign(p, now); }
  if (!refused) return null;
  return refused.code === 'MOVE_DUO_SENT' ? moveLater() : Object.assign(new Error(refused.message), { code: refused.code, status: 409 });
}
// Ce que la page fait d'un scan : 'ready', elle entre ; 'wait', la table ne peut pas encore
// l'accueillir ; 'later', une de ses chansons est en route ; ''.
function directView(req, t, owned) {
  if (t.individual || owned.some(p => !p.nameRequired)) return '';
  const proven = directHash(req, t) && provenBack(req, t);
  if (proven) return proven.p.withdrawnAt && !tableRoom(t) ? 'wait' : 'ready';
  const who = whoArrives(req, t);
  if (!who || (who.p?.withdrawnAt && who.p.tableId === t.id)) return '';
  if (!who.p) return freePlaces(t) >= 1 ? 'ready' : 'wait';
  const refused = who.p.tableId === t.id ? null : arrivalRefusal(t, who.p, [who.p.id]);
  return !refused || refused.code === 'NAME_TAKEN' ? 'ready' : refused.code === 'MOVE_LATER' ? 'later' : 'wait';
}
// `p` passe à `t`, avec ses chansons, ses passages et son attente. `name` : son prénom, à
// préciser quand un autre le porte déjà là-bas. `invitation`, `event` : le QR « En solo ».
function moveArrival(req, res, t, p, { name = '', invitation = null, event = false, seat = null } = {}) {
  const hash = ensureDeviceCookie(req, res), from = sched.table(p.tableId, false), near = companions(req, p), wasGone = !!p.withdrawnAt;
  const taken = error => Object.assign(error, error.code === 'NAME_TAKEN' ? { me: true } : {});
  const clean = name && !sameName({ name }, p) ? name : '';
  if (clean) { try { sched.validName(clean, t.id, p.id); } catch (error) { throw taken(error); } }
  if (event && (!p.viaEvent || wasGone) && PrivateEvent.full(sched.people.values())) throw privateEventFullError();
  let people = !t.individual && freePlaces(t) > near.length ? [p, ...near] : [p];
  const refusal = () => arrivalRefusal(t, p, people.map(one => one.id), { name: clean });
  let refused = refusal();
  if (refused && people.length > 1) { people = [p]; refused = refusal(); }
  // Même texte que pour une inscription.
  if (refused?.code === 'NAME_TAKEN') try { sched.validName(p.name, t.id, p.id); } catch (error) { refused = error; }
  if (refused) throw taken(refused);
  const before = { hash, from: from.id, instance: from.instance, ids: people.map(one => one.id), to: t.id, at: Date.now(), gone: wasGone, name: p.name, movedFrom: p.movedFrom,
    kept: Object.fromEntries(['soloKeyHash', 'soloKeyRevoked', 'soloDeviceHashes', 'viaEvent', 'deviceHash'].map(key => [key, p[key]])) };
  if (wasGone) revivePerson(p, 'info');
  if (clean) p.name = sched.validName(clean, t.id, p.id);
  sched.moveToTable(before.ids, t.id, { from: from.id, by: 'self', receipts: liveReceipts() });
  for (const one of people) {
    one.movedFrom.self = true;
    if (!t.individual) one.deviceHash = hash;
    phoneAlerts.follow(alertsHeader(req.headers['x-alerts'])?.id, one.id, { table: t.id, access: access.get(t.id) });
  }
  phoneRequests.delete(hash);
  if (t.individual) {
    bindSoloDevice(req, res, p);
    if (invitation) { soloInvitations.consume(invitation, t.id); p.soloKeyHash = SoloInvitations.digest(invitation); delete p.soloKeyRevoked; }
    else if (seat?.soloKeyHash) { p.soloKeyHash = seat.soloKeyHash; delete p.soloKeyRevoked; }
    if (event) p.viaEvent = true;
  }
  p.lastActionAt = Date.now();
  arrivals.set(p.id, before);
  if (wasGone) journalEvent('person.reactivated', { personId: p.id });
  const songs = wasGone ? returnedSongs(p) : {};
  syncAfterChange();
  // Le disque refuse : le même scan, refait, la trouve déjà là. À la place d'une place sans
  // prénom (`seat`), rien à refaire : ce téléphone ne tient plus que la sienne.
  if (seat) { saveNight(); res.nightAlreadySaved = true; } // refusé : le bar voit l'erreur
  else try { saveNight({ required: true }); } catch (_) { throw phoneSaveError(); }
  const stay = near.filter(one => !people.includes(one)).map(one => one.name);
  return { ...songs, ...arrived(p), moved: true, ...(people.length > 1 ? { others: people.slice(1).map(one => ({ id: one.id, token: one.token })) } : {}),
    ...(stay.length ? { stay, table: from.name } : {}) };
}
const arrived = p => ({ id: p.id, token: p.token, nameRequired: false, returned: true, name: p.name });
// La place provisoire `seat` part ; le geste est refusé : elle revient, avec son code.
function replacing(seat, act) {
  if (!seat) return act();
  const code = personShareCodes.get(seat.id);
  dropPlaceholder(seat);
  try { return act(); } catch (error) {
    sched.people.set(seat.id, seat);
    sched.byToken.set(seat.token, seat.id);
    if (code) personShareCodes.set(seat.id, code);
    throw error;
  }
}
// Sa place de ce soir, d'ici ou d'un autre navigateur que sa clé a fait reconnaître ; null : aucune.
function arriveHere(req, res, t, mine, qr = {}) {
  if (isTrialTable(t.id)) return null;
  const proven = provenBack(req, t, mine);
  if (proven) {
    const back = takeProven(req, res, t, mine, proven, qr.invitation || null);
    if (proven.p.tableId === t.id) return back;
    // Refus de cette table : sa page reste là où elle était.
    try { return { ...back, place: undefined, ...moveArrival(req, res, t, proven.p, qr) }; }
    catch (error) { if (error.status === 503) throw error; return back; }
  }
  const who = whoArrives(req, t);
  if (!who?.p) return null;
  if (who.p.tableId !== t.id) {
    // Deux groupes « En solo » : elle reste dans le sien, et ce QR n'a pas servi.
    if (t.individual && sched.table(who.p.tableId, false).individual) return { ...arrived(who.p), place: `/t/${encodeURIComponent(who.p.tableId)}/${access.get(who.p.tableId)}` };
    return replacing(mine, () => moveArrival(req, res, t, who.p, { ...qr, seat: mine }));
  }
  if (who.p.withdrawnAt) return null;
  who.p.lastActionAt = Date.now();
  return arrived(who.p);
}
// Place « En solo » qui vient de s'ouvrir : son prénom habituel, sans rien demander.
// Refusé (pris, événement complet) : la fenêtre du prénom, avec la raison.
function nameArrival(req, res, t, place) {
  const p = sched.people.get(place.id), name = whoArrives(req, t)?.name;
  if (!p?.nameRequired || !name) return place;
  try {
    if (p.viaEvent && PrivateEvent.full(sched.people.values())) throw privateEventFullError();
    sched.rename(p, name);
  } catch (error) { return { ...place, refused: error.message, code: error.code }; }
  noteHome(p, true);
  arrivals.set(p.id, { hash: cookieHash(req, DEVICE_COOKIE) || p.homePhone, to: t.id, at: Date.now() });
  res.nightAlreadySaved = false;
  syncAfterChange();
  return arrived(p);
}
// QR d'une table.
function scanTable(req, res, body) {
  const t = tableByAccess(body.table, body.access);
  const refused = () => Object.assign(new Error('Ton téléphone n’a pas été reconnu. Donne ton prénom.'), { code: 'KEY_REFUSED' });
  if (t.individual) throw refused();
  const back = arriveHere(req, res, t, null);
  if (back) return back;
  const name = whoArrives(req, t)?.name;
  if (!name) throw refused();
  return joinArrival(req, res, t, name);
}
function joinArrival(req, res, t, name) {
  if (t.headcount == null) throw arrivalRefusal(t, {}, []);
  let made;
  try { made = joinPersonDurably(req, res, t, { name }); }
  catch (error) { throw sayGone(error, t, name); }
  const p = sched.people.get(made.id);
  arrivals.set(p.id, { hash: p.homePhone, to: t.id, at: Date.now() });
  return arrived(p);
}
// Son prénom donné par la page de `t` : inscrit ailleurs ce soir depuis ce téléphone, sa
// place y passe, jamais une deuxième personne. `me` : le sien est pris, il le précise (« Léa »,
// puis « Léa B. ») ; un tout autre prénom est quelqu'un d'autre.
function sameArrival(req, t, body) {
  const typed = Scheduler.nameKey(String(body.name || '').replace(/\s+/g, ' ').trim()), more = body.me === true && !lentPhones.has(cookieHash(req, DEVICE_COOKIE));
  const who = body.noPhone === true || t.individual && !body.solo ? null : directHash(req, t) && [...new Set([whoArrives(req, t)?.p,
    ...phonePeople(directHash(req, t), req).filter(p => (p.homePhone === directHash(req, t) || borrowers.has(p.id)) && !p.handed)])].filter(Boolean)
    .find(p => p.tableId !== t.id && !p.nameRequired && (typed === Scheduler.nameKey(p.name) || (more && typed.startsWith(`${Scheduler.nameKey(p.name)} `))));
  if (who && !borrowers.has(who.id)) lentPhones.delete(directHash(req, t));
  return who || null;
}
// « Ce n'est pas toi ? » : tant qu'elle n'a rien fait ici, tout redevient comme avant le scan.
const arrivalOpen = (p, hash) => {
  const was = arrivals.get(p.id);
  return was && was.hash === hash && was.to === p.tableId && !p.withdrawnAt && !p.nameRequired &&
    (was.from ? !sched.stageHistory.some(entry => entry.startedAt > was.at && was.ids.some(id => entry.ids.includes(id))) : withoutHistory(p)) ? was : null;
};
function undoArrival(req, res, body) {
  const p = personAtTable(body), t = sched.table(p.tableId, false), was = arrivalOpen(p, cookieHash(req, DEVICE_COOKIE));
  const late = () => Object.assign(new Error('Trop tard pour revenir en arrière. Vois avec le bar.'), { code: 'TOO_LATE', status: 409 });
  if (!was) throw late();
  const seat = t.individual ? { soloKeyHash: p.soloKeyHash, viaEvent: p.viaEvent } : null;
  if (was.from) {
    const from = sched.table(was.from, false), ids = was.ids.filter(id => sched.people.get(id)?.tableId === t.id && !sched.people.get(id).withdrawnAt);
    if (!from || from.instance !== was.instance) throw late();
    // Son prénom d'avant y a été pris depuis : elle garde celui d'ici.
    let refused = arrivalRefusal(from, p, ids, { back: true, name: was.name }), name = was.name;
    if (refused?.code === 'NAME_TAKEN' && p.name !== was.name) { refused = arrivalRefusal(from, p, ids, { back: true }); name = p.name; }
    if (refused) throw refused;
    p.name = name;
    sched.moveToTable(ids, from.id, { from: t.id, by: 'self', receipts: liveReceipts() });
    for (const id of ids) sched.people.get(id).movedFrom.self = true;
    if (was.movedFrom) p.movedFrom = was.movedFrom; else delete p.movedFrom;
    for (const [key, value] of Object.entries(was.kept)) if (value === undefined) delete p[key]; else p[key] = value;
    if (was.gone) leavePerson(p, 'self');
  } else forgetEventPerson(p);
  arrivals.delete(p.id);
  lentPhones.add(was.hash);
  let place = null;
  if (seat) {
    place = sched.join({ tableId: t.id, name: placeholderName(t.id), nameRequired: true });
    if (seat.soloKeyHash) place.soloKeyHash = seat.soloKeyHash;
    if (seat.viaEvent) place.viaEvent = true;
    bindSoloDevice(req, res, place);
  }
  syncAfterChange();
  return { ok: true, ...(place ? { id: place.id, token: place.token } : {}) };
}

// Son téléphone a servi à une autre personne, depuis passée dans un autre navigateur : aucune
// clé à créer, mais c'est peut-être lui (réinscrit sous un autre prénom).
const lentHere = (p, hash) => !!hash && p.homePhone === hash && !p.withdrawnAt && !p.nameRequired && !p.handed && !p.apart && !p.sameAs && !inTrial(p.id) &&
  sungSongs.keysAt(hash).some(key => { const who = sched.people.get(key.who); return !!who && who !== p && who.homePhone !== hash; });
const hasSung = p => sched.stageHistory.some(entry => entry.endedAt && entry.ids.includes(p.id));
// Ce que la page en sait : rien d'une clé, seulement s'il y a lieu d'en parler.
function knownView(req, owned, t) {
  if (!sungSongs.enabled() || !(DEMO || passkeys.site())) return null;
  const hash = cookieHash(req, DEVICE_COOKIE), offer = sameOffers.get(hash);
  // « JP, c'est toi ? » attend sa réponse : son téléphone vient de le prouver.
  const asked = offer && offer.until > Date.now() && owned.find(person => person.id === offer.person);
  if (asked) return { person: asked.id, name: asked.name, ask: offer.name };
  const p = listOwner(owned, hash);
  if (p) {
    if (!sungSongs.keeps(hash) || !sungSongs.keeps(p.homePhone)) return null;
    const sang = hasSung(p), at = sungSongs.keyAt(hash) || sungSongs.keyAt(p.homePhone) && 'elsewhere';
    // Une autre clé de ce bar est peut-être dans son téléphone (« Déjà fait dans un autre
    // navigateur ? »). Elle a dit non : plus rien à proposer ce soir.
    const others = !p.apart && !p.sameAs && (sungSongs.otherKey(passkeys.site()?.id, hash, p.homePhone) || sungSongs.keysAt(hash).some(key => keyPlace(key, null, p)));
    return { person: p.id, name: p.name, ...(at ? { key: at } : {}), ...(others ? { others: true } : {}), ...(p.apart ? { apart: true } : {}), ...(sang ? { sang: true } : {}),
      ...(sang || sched.songsOf(p).length || pending?.sel.ids.includes(p.id) || tracked.some(tr => tr.sel.ids.includes(p.id)) ? { ready: true } : {}) };
  }
  if (!passkeys.site()) return null;
  const lent = owned.find(person => lentHere(person, hash));
  if (lent && sungSongs.keeps(hash)) return { person: lent.id, name: lent.name, others: true, lent: true };
  if (owned.some(person => !person.nameRequired)) return null;
  // Navigateur inconnu ; ou connu, mais sa place est tenue par un autre.
  const find = sungSongs.listsOf(hash).length ? sungSongs.keysAt(hash).some(key => keyPlace(key, t)) : sungSongs.anyKey(passkeys.site().id);
  return find ? { find: true } : null;
}
// Sa page, son téléphone, et sa liste à elle : sinon rien n'est créé.
function knownPerson(req, body, finding = false) {
  const p = personAtTable(body, { passive: true }), hash = cookieHash(req, DEVICE_COOKIE);
  if (!(listOwner([p], hash) || (finding && lentHere(p, hash))) || !sungSongs.keeps(hash) || !sungSongs.keeps(p.homePhone)) {
    throw Object.assign(new Error('Ce téléphone ne peut pas être reconnu pour cette personne.'), { code: 'KEY_REFUSED' });
  }
  return { p, hash, owner: `${hash}:${p.id}` };
}
function keepKnown(req, body) {
  const { p, hash, owner } = knownPerson(req, body);
  const key = passkeys.attempt(eventClient(req) || '', () => passkeys.accept(owner, body.credential));
  if (!sungSongs.addKey(p.homePhone, key, p.name, { by: hash, who: p.id })) throw Object.assign(new Error('Le bar ne garde rien de toi.'), { code: 'KEY_REFUSED' });
  if (hash !== p.homePhone) sungSongs.useKey(key.id, hash);
  return { ok: true };
}
// Reconnu : ce navigateur rejoint sa liste, puis sa place de ce soir s'il en a une : celle
// où il est encore inscrit, où qu'elle soit, ou celle d'ici s'il en a été noté parti. Ce
// navigateur avait déjà quelqu'un, ou sa propre liste : c'est la même personne. Un autre
// prénom se confirme d'abord (`ask`, puis sameKnown) : ce téléphone a pu être prêté.
const sameOffers = new Map(); // empreinte du téléphone → { key, person, other, until }
const SAME_MS = 10 * 60000, SAME_MAX = 200;
function findKnown(req, res, body) {
  const t = tableByAccess(body.table, body.access), mine = body.personId ? personAtTable(body, { passive: true }) : null;
  const me = mine && !mine.nameRequired ? mine : null;
  if (me) knownPerson(req, body, true);
  const hash = ensureDeviceCookie(req, res);
  const key = sungAct(() => passkeys.attempt(eventClient(req) || '', () => passkeys.check(body.credential, sungSongs.keyById)));
  res.nightAlreadySaved = true; // rien de la soirée n'a encore changé
  const here = sungAct(() => sungSongs.nameOf(hash)), kept = sungAct(() => sungSongs.keyName(key.id)), apart = !sungAct(() => sungSongs.sameList(key.id, hash));
  if (me) {
    const other = keyPlace(key, null, me), name = other?.name || (apart ? kept : me.name);
    const answer = joinOrAsk(hash, key, me, other, name, other && !keySure(key, other) ? key.name || kept : '');
    if (answer.same) res.nightAlreadySaved = false;
    return { ...answer, name: me.name };
  }
  // La personne de ce navigateur ce soir, peut-être partie.
  const first = firstAt(hash), prior = first && ([...sched.people.values()].filter(p => p.homePhone === hash && !p.nameRequired && sameName(p, first)).find((p, i, all) => !p.withdrawnAt || i === all.length - 1));
  const busy = phonePeople(hash, req).some(p => p !== mine);
  let p = busy ? null : keyPlace(key, t, mine), other = p && prior !== p ? prior : null;
  // Sa clé ne mène à personne ce soir, mais il était inscrit ici, depuis ce navigateur.
  if (!p && !busy && prior?.withdrawnAt && prior.tableId === t.id) p = prior;
  const at = p && sched.table(p.tableId, false);
  if (!at || (t.individual && !mine)) {
    if (!sungAct(() => sungSongs.useKey(key.id, hash))) return { name: '' };
    lentPhones.delete(hash); // il vient de le prouver
    const name = sungSongs.nameOf(hash);
    return name && !busy && !(t.individual && !mine) ? { name, ...knownJoin(req, res, t, mine, key.name || name) } : { name };
  }
  const named = other?.name || (apart && (p === prior ? kept : here)) || p.name, ask = !sameName({ name: named }, p);
  // Sa liste d'abord : sa place ne bouge pas si le disque refuse.
  if (!ask && !sungAct(() => sungSongs.useKey(key.id, hash, p.name))) return { name: '' };
  const back = takePlace(req, res, at, mine, p, { known: true, home: !ask });
  const more = joinOrAsk(hash, key, p, other, named);
  return { ...back, ...more, ...(at === t ? {} : { place: `/t/${encodeURIComponent(at.id)}/${access.get(at.id)}` }) };
}
// Personne ce soir : sa clé suffit, il est inscrit à son prénom, ou le refus de cette table.
function knownJoin(req, res, t, mine, name) {
  try {
    if (!mine) return joinArrival(req, res, t, name);
    if (mine.viaEvent && PrivateEvent.full(sched.people.values())) throw privateEventFullError();
    sched.rename(mine, name);
  } catch (error) {
    if (error.status === 503) throw error;
    return { refused: error.message, ...(error.gone ? { gone: error.gone } : {}) };
  }
  setHomePhone(req, res, mine);
  arrivals.set(mine.id, { hash: mine.homePhone, to: t.id, at: Date.now() });
  res.nightAlreadySaved = false;
  syncAfterChange();
  return arrived(mine);
}
// `own` : `other` est peut-être quelqu'un à qui il a prêté son téléphone. « Non » mène alors
// au prénom de sa clé : sa liste, ou la question.
function joinOrAsk(hash, key, p, other, name, own = '') {
  if (name && !sameName({ name }, p)) {
    sameOffers.delete(hash);
    sameOffers.set(hash, { key: key.id, person: p.id, other: other?.id || '', name, own, until: Date.now() + SAME_MS });
    if (sameOffers.size > SAME_MAX) sameOffers.delete(sameOffers.keys().next().value);
    return { ask: name };
  }
  joinKnown(hash, key.id, p, other);
  return { same: true };
}
// Faux : ce soir, il faut attendre la fin d'une chanson.
// Une seule personne : ses listes d'abord (« Séparer » les défait au bar), puis ce soir.
function joinKnown(hash, id, p, other) {
  sungAct(() => {
    for (const phone of new Set([hash, p.homePhone || hash])) if (!sungSongs.useKey(id, phone, p.name)) throw Object.assign(new Error('On ne te retrouve pas sur ce téléphone. Donne ton prénom.'), { code: 'KEY_UNKNOWN' });
    sungSongs.servedKey(id, p.id, p.name);
  });
  delete p.apart;
  // Elle est désormais dans ce navigateur, même reprise d'un autre avant sa réponse.
  if (![...sched.people.values()].some(one => one !== p && one !== other && one.homePhone === hash)) { p.homePhone = hash; delete p.alsoPhone; }
  if (!other || other === p) return true;
  const now = makeOne(p, other);
  syncAfterChange();
  return now;
}
// « JP, c'est toi ? » : oui, ou non, et rien n'est redemandé ce soir.
function sameKnown(req, body) {
  const { p, hash } = samePerson(req, body), offer = sameOffers.get(hash);
  if (body.yes !== true) {
    if (offer.own && !sameName({ name: offer.own }, p)) { sameOffers.set(hash, { ...offer, other: '', name: offer.own, own: '' }); return { ok: true }; }
    if (offer.own) joinKnown(hash, offer.key, p, null);
    sameOffers.delete(hash);
    p.apart = true;
    return { ok: true };
  }
  if (offer.until <= Date.now()) throw Object.assign(new Error('Trop de temps a passé. Recommence.'), { code: 'KEY_REFUSED' });
  const now = joinKnown(hash, offer.key, p, sched.people.get(offer.other) || null);
  sameOffers.delete(hash);
  return { ok: true, joined: offer.name, ...(now ? {} : { later: true }) };
}
// Sa page, et la question posée à ce navigateur : il gère cette personne.
function samePerson(req, body) {
  const p = personAtTable(body, { passive: true }), hash = cookieHash(req, DEVICE_COOKIE);
  if (!hash || p.nameRequired || sameOffers.get(hash)?.person !== p.id) throw Object.assign(new Error('Trop de temps a passé. Recommence.'), { code: 'KEY_REFUSED' });
  return { p, hash };
}

// Personnes parties de cette table que ce téléphone gérait : sa page propose leur
// retour. Une reprise ailleurs a changé leur jeton et leur téléphone.
function goneHere(req, table, tokens = []) {
  const hash = cookieHash(req, DEVICE_COOKIE);
  return sched.tableSingers(table.id).filter(p => p.withdrawnAt && !p.nameRequired && !inTrial(p.id) &&
    (table.individual ? currentSoloDevice(req, p) : tokens.includes(p.token) || (!!hash && p.deviceHash === hash) || currentSoloDevice(req, p)));
}
function returnToTable(req, res, t, p) {
  if (t.individual) {
    if (p.viaEvent && PrivateEvent.full(sched.people.values())) throw privateEventFullError();
    return comeBack(res, p);
  }
  const hash = ensureDeviceCookie(req, res);
  requirePhoneRoom(req, hash, p);
  if (!tableRoom(t)) throw tableFullError();
  p.deviceHash ||= hash;
  return comeBack(res, p);
}
// « Je suis toujours là », sur sa page.
function returnPerson(req, res, body) {
  const t = tableByAccess(body.table, body.access);
  const p = sched.people.get(String(body.personId || ''));
  if (!p || p.tableId !== t.id) throw Object.assign(new Error('Chanteur inconnu à cette table.'), { code: 'NO_PERSON' });
  const mine = currentSoloDevice(req, p) || (!t.individual && (body.token === p.token || (!!p.deviceHash && p.deviceHash === cookieHash(req, DEVICE_COOKIE))));
  if (!mine) throw Object.assign(new Error('Ce téléphone ne gère pas ce chanteur. Vois avec le bar.'), { code: 'PERSON_ACCESS' });
  // Touché deux fois, ou déjà réactivé par le bar.
  if (!p.withdrawnAt) { res.nightAlreadySaved = true; return { id: p.id, token: p.token, songs: 0, returned: true, name: p.name }; }
  return returnToTable(req, res, t, p);
}
// Son prénom retapé sur la page de sa table : c'est elle qui revient.
function goneNamesake(req, table, name) {
  const wanted = Scheduler.nameKey(String(name || '').replace(/\s+/g, ' ').trim());
  return goneHere(req, table).find(p => Scheduler.nameKey(p.name) === wanted) || null;
}

// Place provisoire de ce navigateur, encore sans prénom ni titre (le QR de
// l'événement rescanné depuis une autre application) : comme une place
// partie, elle ne retient pas une reprise. La reprise la retire sans trace
// (rien au journal tant qu'il n'y a pas de prénom).
function disposablePlaceholder(person) {
  return !!person && !person.withdrawnAt && !!person.nameRequired && !sched.songsOf(person).length;
}

// Seul le téléphone actuel de cette place la retire. Une reprise d'une place
// sans prénom en détache aussitôt tous les autres navigateurs (claimPerson).
function ownDisposablePlaceholder(req, person) {
  return disposablePlaceholder(person) && currentSoloDevice(req, person);
}

// Place provisoire du QR de l'événement (sans clé personnelle) : la seule
// qu'un QR personnel neuf, ou la reprise d'une autre place sans prénom,
// retire. Celle d'un QR personnel garde ce QR (peut-être celui de quelqu'un
// d'autre) : elle ne part que pour reprendre un profil nommé (son propriétaire
// revenu sur ce navigateur, RT1).
function ownEventPlaceholder(req, person) {
  return ownDisposablePlaceholder(req, person) && !!person.viaEvent && !person.soloKeyHash;
}

// Créer une place depuis ce navigateur : refusé s'il en a déjà une, en disant
// pourquoi (personne marquée partie dont il est le téléphone actuel : un nouveau
// QR la ramène).
function refuseSoloDeviceOwner(req, owner) {
  if (owner?.withdrawnAt && currentSoloDevice(req, owner)) throw personLeftError(owner);
  if (owner) throw soloDeviceError('SOLO_DEVICE_USED');
}

function soloDeviceError(code) {
  const error = new Error(code === 'SOLO_DEVICE_USED' ?
    'Ce téléphone a déjà un prénom inscrit. Chacun utilise son propre téléphone.' :
    'Ce téléphone ne gère pas cette personne. Demande au bar un code de reprise si tu as changé de téléphone.');
  error.code = code;
  return error;
}

function requireSoloInvitation(table, token) {
  if (!soloInvitations.verify(token, table.id)) {
    const error = new Error('Demande au bar ton QR individuel pour t’inscrire. Ce lien sert à consulter la file.');
    error.code = 'SOLO_INVITATION';
    throw error;
  }
}

function requireSoloControl(req, person) {
  if (sched.table(person.tableId, false)?.individual && soloDeviceOwner(req)?.id !== person.id) {
    throw soloDeviceError('SOLO_DEVICE_ACCESS');
  }
}

// Le téléphone qui gère déjà cette personne garde son cookie (une reprise
// redemandée n'ajoute rien), comme celui qui revient un autre soir. Il en
// change si quelqu'un le connaît déjà ce soir, ou s'il vient de quitter une
// place (`left`). Au plus les 8 derniers téléphones sont gardés, l'actuel en
// dernier.
const SOLO_DEVICE_HISTORY = 8;
function bindSoloDevice(req, res, person, left = null) {
  if (currentSoloDevice(req, person)) return;
  const known = soloCookieHash(req);
  const taken = !known || left || [...sched.people.values()].some(other => other.soloDeviceHashes?.includes(known));
  const hash = setPhoneCookies(req, res, SOLO_COOKIE, taken ? newCookie() : undefined);
  person.soloDeviceHashes = [...new Set([...(person.soloDeviceHashes || []), hash])].slice(-SOLO_DEVICE_HISTORY);
}

// Ce navigateur devient le téléphone actuel d'une place « En solo ». Jamais
// deux places actives pour un navigateur : il quitte la sienne (`left`).
function takeSoloPlace(req, res, p, left) {
  if (left && left.id !== p.id && ownEventPlaceholder(req, left)) {
    // La place provisoire du QR de l'événement part, avec son code de reprise.
    dropPlaceholder(left);
  } else if (left && left.id !== p.id) {
    // Place partie, ou place sans prénom d'un QR personnel (peut-être celui
    // de quelqu'un d'autre, ouvert par erreur) : elle reste à son papier, que
    // son propriétaire rescanne.
    releaseSoloDevice(req, left);
  }
  // Place encore sans prénom reprise ailleurs (papier donné à quelqu'un
  // d'autre, autre application) : rien à protéger, ses anciens navigateurs
  // en sont détachés tout de suite et chacun peut ouvrir sa propre place.
  if (p.nameRequired && !currentSoloDevice(req, p)) delete p.soloDeviceHashes;
  bindSoloDevice(req, res, p, left);
}

// Téléphone actuel d'un solo : le dernier associé (une reprise en ajoute un).
// Les anciens restent « propriétaires » pour SOLO_DEVICE_USED, sans plus gérer.
function currentSoloDevice(req, person) {
  const last = Array.isArray(person.soloDeviceHashes) ? person.soloDeviceHashes.at(-1) : null;
  return !!last && last === soloCookieHash(req);
}

// Le QR individuel reste la clé personnelle de son chanteur pour la soirée :
// rouvert ailleurs, il retrouve cette personne, jamais une deuxième place.
// keyHolder : la personne de cette clé, même marquée partie ou revenue depuis ;
// keyTarget : la même, seulement si sa clé vit encore. Marquée partie une
// fois, la clé meurt pour de bon (soloKeyRevoked, scheduler.leave) : réactivée,
// la personne ne se reprend plus que par un QR de reprise du bar.
function keyHolder(key, table) {
  const hash = SoloInvitations.digest(key);
  if (!hash) return null;
  const digest = Buffer.from(hash, 'hex');
  return sched.tableSingers(table.id).find(person =>
    typeof person.soloKeyHash === 'string' && /^[a-f0-9]{64}$/.test(person.soloKeyHash) &&
    crypto.timingSafeEqual(Buffer.from(person.soloKeyHash, 'hex'), digest)) || null;
}
function keyTarget(key, table) {
  const holder = keyHolder(key, table);
  return holder && !holder.withdrawnAt && !holder.soloKeyRevoked ? holder : null;
}
// Personne déplacée par le bar hors de cette place « En solo » (C3), encore
// présente : son téléphone actuel (sans `key`) ou sa clé personnelle encore
// vivante la retrouve au rescan du QR, au lieu d'une seconde place. Sa clé ou
// son cookie « En solo » la désignent seuls : elle peut avoir été déplacée
// plusieurs fois depuis.
function movedSoloPerson(req, table, key = undefined) {
  if (!table.individual) return null;
  const hash = key === undefined ? null : SoloInvitations.digest(key);
  if (key !== undefined && !hash) return null;
  const digest = hash ? Buffer.from(hash, 'hex') : null;
  return [...sched.people.values()].find(person => !person.withdrawnAt &&
    person.movedFrom && person.tableId !== table.id &&
    (digest ? !person.soloKeyRevoked && typeof person.soloKeyHash === 'string' && /^[a-f0-9]{64}$/.test(person.soloKeyHash) &&
      crypto.timingSafeEqual(Buffer.from(person.soloKeyHash, 'hex'), digest) : currentSoloDevice(req, person))) || null;
}

function soloKeyRevokedError() {
  const error = new Error('Ce QR personnel n’est plus valable. Demande au bar un QR de reprise.');
  error.code = 'SOLO_KEY_REVOKED';
  return error;
}

// Prénom déjà pris par un soliste : la reprise par code (« Déjà inscrit ?
// J’ai un code ») ne vaut que si sa personne peut apparaître dans la liste de
// reprise de ce téléphone (même règle que publicState et /api/state) : place
// sans prénom ni titre dont ce navigateur est le téléphone actuel, personne
// du même groupe, pas partie. Sinon (partie, autre groupe), voir le bar.
function nameRecoverable(req, person, name) {
  const wanted = String(name || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('fr');
  const rival = sched.nameRivals(person.tableId, person.id).find(other => other.name.toLocaleLowerCase('fr') === wanted);
  return !!rival && ownDisposablePlaceholder(req, person) && rival.tableId === person.tableId && !rival.withdrawnAt;
}

function requireNamed(person) {
  if (person.nameRequired) {
    const error = new Error('Indique d’abord ton prénom.');
    error.code = 'NAME_REQUIRED';
    throw error;
  }
}

// Page visible : au plus un relevé par minute (chaque relevé change la sauvegarde).
// Exception : place encore sans prénom, sa première relecture passé la
// première seconde après l'ouverture compte tout de suite ; une invitée qui a
// vu sa fenêtre de prénom quelques secondes garde sa place (PrivateEvent.abandoned).
function touchSeen(person, now = Date.now()) {
  const last = Number(person.lastSeen) || 0;
  const opened = Number(person.joinedAt) || 0;
  const firstRead = !!person.nameRequired && last <= opened + 1000 && now > opened + 1000;
  if (firstRead || now - last >= 60000) person.lastSeen = now;
}

// Prénom provisoire unique : « Solo 1 », « Solo 2 »… le plus petit libre.
function placeholderName(tableId) {
  const taken = new Set(sched.nameRivals(tableId).map(person => person.name.toLocaleLowerCase('fr')));
  let n = 1;
  while (taken.has(`solo ${n}`)) n++;
  return `Solo ${n}`;
}

// Mode serveur : adresse du téléphone. L'en-tête KARAOKE_CLIENT_IP_HEADER (posé
// par le relais HTTPS) n'est cru que d'une connexion venue d'un proxy de
// KARAOKE_TRUSTED_PROXIES et seulement s'il porte une seule adresse IP ;
// sinon, l'adresse de la connexion. cf-connecting-ip n'a rien de particulier.
function serverClientAddress(req) {
  const socket = req.socket?.remoteAddress || '';
  if (SERVER.clientIpHeader && net.isIP(socket) &&
      SERVER.trustedProxies.check(socket, net.isIPv6(socket) ? 'ipv6' : 'ipv4')) {
    const value = String(req.headers?.[SERVER.clientIpHeader] ?? '').trim().slice(0, 64);
    if (net.isIP(value)) return value;
  }
  return socket;
}

// Appareil qui scanne le QR de l'événement. Sur le Wi-Fi : l'adresse de la
// connexion, jamais X-Forwarded-For (un en-tête que n'importe quel script peut
// inventer). Par le tunnel, tout arrive de 127.0.0.1 : l'adresse que
// Cloudflare réécrit (CF-Connecting-IP) ; sans elle, null = pas de limite par
// appareil, celle du bar seulement. L'adresse IPv4, ou le préfixe /64 d'une
// adresse IPv6 (clientKey, dans private-event.js).
// Mode serveur : même règle sur les deux ports (serverClientAddress).
function eventClient(req) {
  if (SERVER) return clientKey(serverClientAddress(req));
  if (req.socket?.localPort !== PUBLIC_PORT) return clientKey(req.socket?.remoteAddress);
  const edge = req.headers['cf-connecting-ip'];
  return typeof edge === 'string' && edge.trim() ? `cf:${clientKey(edge.slice(0, 64))}` : null;
}

// Plafond de l'événement atteint (création d'une place ou son premier
// prénom) : 403, sans nouvel essai automatique, le bar donne un QR individuel.
function privateEventFullError() {
  const error = new Error('L’événement est complet par ce QR : demande au bar un QR individuel.');
  error.code = 'PRIVATE_EVENT_FULL';
  return error;
}

// Place provisoire retirée sans trace (rien au journal tant qu'il n'y a pas
// de prénom) : son téléphone ne gère plus personne.
function dropPlaceholder(person) {
  sched.people.delete(person.id);
  sched.byToken.delete(person.token);
  personShareCodes.delete(person.id);
}

// Départ (« Je pars », « Parti » du bar) : comme la clé personnelle
// (scheduler.leave), le lien et le code de reprise en attente meurent ;
// « Réactiver » ne les ranime pas, le bar donne un nouveau QR de reprise.
// Ses titres sont gardés pour son retour (lib/left-songs.js), sauf ceux d'une soirée finie.
function leavePerson(person, by, reason = null) {
  const current = routeRead(() => analyze().current, null);
  // Parti de lui-même : ses titres déjà dans KaraFun y restent et seront chantés.
  const kept = reason || inTrial(person.id) ? null : leftSongs.keep(sched, person, by !== 'staff' ? [] :
    tracked.filter(tr => tr.sel.ids[0] === person.id && !tr.cancelled && !tr.startedAt && !isOnStage(tr, current)).map(tr => tr.sel));
  sched.leave(person, by, reason);
  if (kept) person.leftSongs = kept; else delete person.leftSongs;
  personShareCodes.delete(person.id);
}

// Personne sans aucun historique dans la soirée : jamais montée sur scène
// (ni en duo), pas comptée dans le tour en cours, aucun titre demandé
// (jamais entrée dans la file) ni en route vers KaraFun, aucun duo (titre,
// invitation, demande ou répit), aucun vote ni proposition dans la Battle en
// cours. Sa fiche peut disparaître : ni la file, ni le tour, ni l'ordre du
// bar ne la citent (la reprise de la sauvegarde refuserait une personne
// inconnue). Le tour se vérifie à part : un duo retiré de KaraFun sans être
// chanté, après une autre intervention du bar, remet les compteurs de son
// invitée à zéro mais peut la laisser dans le tour qu'il avait ouvert
// (rollbackUnplayed ; vérification de la troisième passe).
function withoutHistory(person) {
  const id = person.id;
  const ballot = battleVote.ballot;
  return !person.sung && !person.duetGuestCount && !person.lastAppearanceTurn && !sched.roundPeople.has(id) &&
    !sched.songsOf(person).length && !sched.Q.includes(id) &&
    !liveReceipts().some(sel => sel.ids?.includes(id)) &&
    !person.duet && !person.duetOf && !person.invite &&
    ![...sched.people.values()].some(owner => sched.songsOf(owner).some(song =>
      Array.isArray(song.duoRequests) && song.duoRequests.some(row => row?.fromId === id))) &&
    !(ballot && (ballot.proposerId === id || ballot.votes?.some(([voter]) => voter === id)));
}

// « Je pars » (POST /api/leave) d'une personne de l'événement privé sans
// aucun historique (troisième passe de la relecture finale) : une fiche
// partie ne garderait rien d'utile, et une boucle prénom puis départ en
// laissait une de plus à chaque tour. Comme une place provisoire, la fiche
// disparaît (son prénom se libère, elle ne compte pas dans les fiches de
// l'événement) ; son inscription est au journal, son départ y est noté comme
// par leavePerson (person.left, par elle-même, aucun titre retiré).
function forgetEventPerson(person) {
  journalEvent('person.left', { personId: person.id, by: 'self', songsDropped: 0 });
  sched.note(`${sched.personRef(person)} est parti sans titre ni passage : sa fiche est retirée`);
  dropPlaceholder(person);
  seenJournal.delete(person.id);
}

// Avant chaque création par le QR de l'événement : les places sans prénom
// abandonnées (PrivateEvent.abandoned, sans titre, sans code ni lien de
// reprise encore valable donné par le bar) partent sans trace. Une boucle
// sans cookie ne fait plus grossir la soirée ; une page qui revient après
// coup rescanne le QR de l'événement pour une nouvelle place.
function sweepAbandonedEventPlaces(now = Date.now()) {
  const shared = person => {
    const saved = personShareCodes.get(person.id);
    return !!saved && Math.max(saved.expiresAt, saved.linkExpiresAt) > now;
  };
  const abandoned = [...sched.people.values()].filter(person =>
    PrivateEvent.abandoned(person, now) && disposablePlaceholder(person) && !shared(person));
  abandoned.forEach(dropPlaceholder);
  if (abandoned.length) sched.version++;
}

// Chanteur créé à l'ouverture d'un QR (individuel ou d'événement), avant son
// prénom. Même règle que joinPersonDurably : rien n'est annoncé tant que la
// soirée n'est pas sauvegardée, et tout est défait sinon. Le ménage des places
// abandonnées se fait avant et pour lui-même : une création refusée ou non
// sauvegardée le laisse fait, avec son numéro de version (les pages le voient).
function createPlaceholderDurably(req, res, table, { invitation = null, viaEvent = false } = {}) {
  const now = Date.now();
  const client = eventClient(req);
  let person = null, admittedAt = null;
  if (viaEvent) {
    sweepAbandonedEventPlaces(now);
    // Seules les personnes nommées et présentes comptent (les parties
    // libèrent leur place, une place sans prénom ne coûte rien à la
    // prévision) ; le premier prénom d'une place revérifie ce plafond.
    // Plafond dur : 400 fiches de l'événement, pas parties ou parties
    // d'elles-mêmes (PrivateEvent.held). Un refus ne change rien et n'écrit
    // rien, pas même `version` (relecture finale fraîche) : une écriture
    // oublierait la prévision gardée, et chaque refus, ou chaque nouvel essai
    // d'un téléphone pendant une affluence, la ferait recalculer.
    const admitted = privateEvent.admit(PrivateEvent.present(sched.people.values()), client, now,
      PrivateEvent.held(sched.people.values()));
    if (admitted === 'full') throw privateEventFullError();
    if (admitted !== 'ok') {
      const busy = new Error('Trop d’inscriptions d’un coup : réessaie dans une minute.');
      busy.code = 'PRIVATE_EVENT_BUSY';
      busy.retryAfter = privateEvent.retryAfter(client, now);
      throw busy;
    }
    admittedAt = now;
  }
  const before = { log: sched.log.slice(), version: sched.version, invitations: soloInvitations.serialize(),
    cookie: res.getHeader('Set-Cookie') };
  try {
    person = sched.join({ tableId: table.id, name: placeholderName(table.id), nameRequired: true });
    if (invitation) {
      soloInvitations.consume(invitation, table.id);
      person.soloKeyHash = SoloInvitations.digest(invitation);
    }
    if (viaEvent) person.viaEvent = true;
    bindSoloDevice(req, res, person);
    setHomePhone(req, res, person);
    saveNight({ required: true });
  } catch (error) {
    if (person) {
      sched.people.delete(person.id);
      sched.byToken.delete(person.token);
    }
    if (admittedAt !== null) privateEvent.release(admittedAt, client);
    soloInvitations.restore(before.invitations);
    sched.log = before.log;
    // Version inchangée : rien de ce qu'elle couvre n'a bougé, la prévision
    // gardée reste juste (pas de réécriture, voir Scheduler#version).
    if (sched.version !== before.version) sched.version = before.version;
    if (before.cookie === undefined) res.removeHeader('Set-Cookie');
    else res.setHeader('Set-Cookie', before.cookie);
    throw error;
  }
  res.nightAlreadySaved = true;
  return { id: person.id, token: person.token, nameRequired: true };
}

// POST /api/table/solo/open : la page ouverte par un QR individuel (jamais une
// lecture GET : un aperçu de lien ne crée personne).
function openSoloInvitation(req, res, body) {
  const t = tableByAccess(body.table, body.access);
  if (!t.individual) throw new Error('Ce QR individuel n’est pas valable pour cette table.');
  const owner = soloDeviceOwner(req);
  const known = keyTarget(body.invitation, t);
  if (known) {
    // Reprise par la clé personnelle : seule une place active la bloque
    // (pas une place provisoire sans prénom de ce navigateur).
    const active = activeSoloDeviceOwner(req);
    if (active && active.id !== known.id && !ownDisposablePlaceholder(req, active)) throw soloDeviceError('SOLO_DEVICE_USED');
    // Le téléphone qui la gère rouvre son QR : la même personne.
    if (currentSoloDevice(req, known)) {
      known.lastActionAt = Date.now();
      return { id: known.id, token: known.token, nameRequired: !!known.nameRequired };
    }
    // Autre navigateur : proposer « C'est bien toi ? » ; sans prénom encore,
    // rien à confirmer, la page est reprise tout de suite.
    if (!known.nameRequired) return { recover: { id: known.id, name: known.name } };
    const claimed = claimPersonDurably({ table: body.table, access: body.access, key: body.invitation }, req, res);
    return { ...claimed, nameRequired: true, recovered: true };
  }
  // Clé d'une personne déplacée par le bar hors d'« En solo » (C3) : son
  // téléphone actuel la retrouve ; un autre navigateur apprend où elle est,
  // sans seconde place (le bar lui donne un QR de reprise).
  const moved = movedSoloPerson(req, t, body.invitation);
  if (moved) {
    if (!currentSoloDevice(req, moved)) throw personMovedError(moved, ' Demande au bar un QR de reprise.');
    // Passée à une table par son propre scan : scanner ce QR la ramène « En solo ».
    if (body.scan !== false && moved.movedFrom.self && whoArrives(req, t)?.p === moved) return moveArrival(req, res, t, moved);
    moved.lastActionAt = Date.now();
    return { id: moved.id, token: moved.token, nameRequired: false };
  }
  // QR personnel d'une personne marquée partie : rescanné sur son téléphone, elle
  // revient ; une page seulement rechargée (`scan: false`) ne la ramène pas, le bar
  // vient peut-être de la noter partie. Sur un autre navigateur, sa clé est morte :
  // le bar donne un nouveau QR, ou un QR de reprise si elle est déjà revenue.
  const holder = keyHolder(body.invitation, t);
  if (holder && currentSoloDevice(req, holder)) {
    if (holder.withdrawnAt && body.scan === false) throw personLeftError(holder);
    if (holder.withdrawnAt) return comeBack(res, holder);
    holder.lastActionAt = Date.now();
    return { id: holder.id, token: holder.token, nameRequired: !!holder.nameRequired };
  }
  if (holder?.withdrawnAt) throw personLeftError(holder);
  if (holder?.soloKeyRevoked) throw soloKeyRevokedError();
  if (!soloInvitations.verify(body.invitation, t.id)) {
    const error = new Error('Cette invitation a déjà été utilisée ou a expiré. Demande un nouveau QR individuel au bar.');
    error.code = 'SOLO_INVITATION';
    throw error;
  }
  // QR neuf sur le téléphone d'une personne partie : elle revient. Dans un autre
  // groupe « En solo », elle revient là-bas, et ce QR n'a pas servi.
  if (owner?.withdrawnAt && currentSoloDevice(req, owner)) {
    if (owner.tableId === t.id) return comeBack(res, owner, body.invitation);
    return { ...comeBack(res, owner), place: `/t/${encodeURIComponent(owner.tableId)}/${access.get(owner.tableId)}` };
  }
  // Un ancien téléphone, écarté par une reprise, n'a rien à ramener : le bar lui
  // donne une place neuve.
  const scanned = body.scan !== false, seated = owner && !owner.withdrawnAt ? owner : null;
  // Déjà « En solo » : sa page, et ce QR neuf n'a pas servi.
  if (seated && !(scanned && whoArrives(req, t)?.p === seated) && !ownEventPlaceholder(req, seated)) refuseSoloDeviceOwner(req, seated);
  if (scanned) {
    const back = arriveHere(req, res, t, seated?.nameRequired ? seated : null, { invitation: body.invitation });
    if (back) return back;
  }
  const open = () => { const place = createPlaceholderDurably(req, res, t, { invitation: body.invitation }); return scanned ? nameArrival(req, res, t, place) : place; };
  if (!seated) return open();
  // Place sans prénom ni titre de ce navigateur (QR de l'événement) : elle
  // part sans trace, jamais deux places ; elle revient si la sauvegarde
  // échoue, avec son code de reprise.
  const ownerCode = personShareCodes.get(owner.id);
  dropPlaceholder(owner);
  try {
    return open();
  } catch (error) {
    sched.people.set(owner.id, owner);
    sched.byToken.set(owner.token, owner.id);
    if (ownerCode) personShareCodes.set(owner.id, ownerCode);
    throw error;
  }
}

// POST /api/table/enter : QR de l'événement privé. Même navigateur : son
// chanteur revient. Autre navigateur : toujours un nouveau chanteur (pas de
// reprise par prénom, décision du gérant).
// Une personne inscrite (prénom donné, pas partie) dont ce navigateur est le
// téléphone actuel revient même avec un QR renouvelé ou un mode coupé : les
// inscrits gardent leur accès. Seule une nouvelle place exige le QR actif.
function enterPrivateEvent(req, res, body) {
  const t = tableByAccess(body.table, body.access);
  const found = t.individual ? soloDeviceOwner(req) : null;
  const owner = found && currentSoloDevice(req, found) ? found : null;
  const resume = () => {
    owner.lastActionAt = Date.now();
    return { id: owner.id, token: owner.token, nameRequired: !!owner.nameRequired, resumed: true };
  };
  if (owner && !owner.withdrawnAt && !owner.nameRequired) return resume();
  const scanned = body.scan !== false;
  // Déplacée par le bar hors d'« En solo » (C3) : ce navigateur, son
  // téléphone actuel, la retrouve puis la suit ; jamais une seconde place.
  const moved = owner ? null : movedSoloPerson(req, t);
  if (moved && !(scanned && moved.movedFrom.self && whoArrives(req, t)?.p === moved)) {
    moved.lastActionAt = Date.now();
    return { id: moved.id, token: moved.token, nameRequired: false, resumed: true };
  }
  // Le secret n'est donné que pour « En solo » (Comptoir, voir
  // privateEventView) : un autre groupe individuel le refuse.
  if (!t.individual || t.id !== 'Comptoir' || !privateEvent.verify(body.event)) {
    const error = new Error('Ce QR d’événement n’est plus actif. Demande au bar.');
    error.code = 'PRIVATE_EVENT';
    throw error;
  }
  if (owner) {
    if (!owner.withdrawnAt) return scanned ? nameArrival(req, res, t, resume()) : resume();
    if (body.scan === false) throw personLeftError(owner);
    if (owner.viaEvent && !owner.nameRequired && PrivateEvent.full(sched.people.values())) throw privateEventFullError();
    return comeBack(res, owner);
  }
  const back = scanned ? arriveHere(req, res, t, null, { event: true }) : null;
  if (back) return back;
  const place = createPlaceholderDurably(req, res, t, { viaEvent: true });
  return scanned ? nameArrival(req, res, t, place) : place;
}

// Vue du bar : adresse et QR seulement quand le mode est allumé.
function privateEventView() {
  const url = privateEvent.enabled && privateEvent.secret && access.get('Comptoir') ?
    `${access.url(phoneBase(), 'Comptoir')}?evenement=${privateEvent.secret}` : null;
  return { enabled: !!url, url, qrUrl: url ? '/qr-evenement.svg' : null };
}

function joinPersonDurably(req, res, table, body, photo = null) {
  const before = {
    headcount: table.headcount, log: sched.log.slice(), version: sched.version,
    invitations: soloInvitations.serialize(),
    cookie: res.getHeader('Set-Cookie'),
  };
  // Table ordinaire : une personne par téléphone, sauf accord du bar.
  const deviceHash = table.individual ? null : ensureDeviceCookie(req, res);
  if (deviceHash) requirePhoneRoom(req, deviceHash);
  const request = deviceHash ? phoneRequests.get(deviceHash) : undefined;
  let person;
  try {
    person = sched.join({ tableId: table.id, name: body.name, photo,
      headcount: body.headcount });
    // Sa demande au bar, satisfaite ou devenue inutile, s'efface.
    if (deviceHash) { person.deviceHash = deviceHash; phoneRequests.delete(deviceHash); }
    if (table.individual) {
      soloInvitations.consume(body.invitation, table.id);
      person.soloKeyHash = SoloInvitations.digest(body.invitation);
      bindSoloDevice(req, res, person);
    }
    // Ajoutée « sans téléphone » : ce qu'elle chante n'est pas à celui qui l'inscrit.
    if (body.noPhone !== true) setHomePhone(req, res, person);
    // Ne jamais annoncer une inscription que le disque n'a pas conservée :
    // sinon un QR individuel est brûlé et une place devient inaccessible.
    saveNight({ required: true });
  } catch (error) {
    if (person) {
      sched.people.delete(person.id);
      sched.byToken.delete(person.token);
    }
    table.headcount = before.headcount;
    soloInvitations.restore(before.invitations);
    if (request) phoneRequests.set(deviceHash, request);
    sched.log = before.log;
    // Inscription refusée avant tout changement (prénom déjà pris…) : la
    // version n'a pas bougé et n'est pas réécrite (prévision gardée).
    if (sched.version !== before.version) sched.version = before.version;
    if (before.cookie === undefined) res.removeHeader('Set-Cookie');
    else res.setHeader('Set-Cookie', before.cookie);
    throw error;
  }
  res.nightAlreadySaved = true;
  // Cette personne n'a pas encore de chanson : une erreur de synchronisation
  // ne doit pas transformer une inscription sauvegardée en échec côté client.
  try { sync(); } catch (error) { appLog(`Synchronisation après inscription différée : ${error.message}`); }
  return { id: person.id, token: person.token };
}

// Activité d'une personne (spec C1) : seule une action ACCEPTÉE compte. Les
// routes réclament l'activité sur le corps de la requête (un objet propre à
// chaque requête) ; le répartiteur des POST ne la note qu'après le succès du
// traitement. Un refus (prénom déjà pris ou vide, toute erreur 4xx) ne la
// touche donc jamais, quelle que soit la route.
const PENDING_ACTIVITY = Symbol('activité en attente');
function claimActivity(body, person) {
  if (body && typeof body === 'object') body[PENDING_ACTIVITY] = person;
}
function creditActivity(body) {
  const person = body && typeof body === 'object' ? body[PENDING_ACTIVITY] : null;
  if (person) person.lastActionAt = Date.now();
}

// `passive` : geste automatique de la page (accusé des messages), qui ne
// compte pas comme activité de la personne.
function personAtTable(body, { passive = false } = {}) {
  const t = tableByAccess(body.table, body.access);
  const p = sched.people.get(String(body.personId || ''));
  if (!p || p.tableId !== t.id) { const e = new Error('Chanteur inconnu à cette table.'); e.code = 'NO_PERSON'; throw e; }
  if (p.withdrawnAt) throw personLeftError(p);
  if (!body.token || body.token !== p.token) {
    const e = new Error('Ce téléphone ne gère pas ce chanteur. Demande-lui son code de partage, ou vois avec le bar.');
    e.code = 'PERSON_ACCESS'; throw e;
  }
  if (!passive) claimActivity(body, p);
  return p;
}

// Reçus tenus par le serveur (plan du 8 novembre, C2) : le titre en route
// (`pending`) et ceux suivis dans KaraFun ou sur scène (`tracked`).
// people/move les passe à moveToTable, qui réécrit leurs groupes ; une autre
// source de reçus y entre aussi (garde de test/table-move.test.js).
function liveReceipts() {
  return [pending?.sel, ...tracked.map(tr => tr.sel)].filter(Boolean);
}

// Titres d'une personne ou d'une table (C2), pour staffState comme pour les
// réponses de départ : `songCount`, ceux de la liste ; `sentCount`, ceux qui
// partent aussi au départ, dans KaraFun pas encore commencés ni annulés, et
// le titre en route, dont elle est l'auteur. Le titre sur scène n'y est pas,
// ni le duo d'un auteur d'une autre table, qui reste à cet auteur
// (keepSentDuosOfLeavers).
function songCounts(people, current = routeRead(() => analyze().current, null)) {
  const ids = new Set(people.map(person => person.id));
  const songCount = people.reduce((n, person) => n + sched.songsOf(person).length, 0);
  let sentCount = tracked.filter(tr => !tr.cancelled && notYetPlayed(tr) && !isOnStage(tr, current) &&
    ids.has(tr.sel.ids[0])).length;
  // Le titre en route reste dans la liste de son auteur jusqu'à l'accusé de
  // KaraFun (_commit) : il n'est compté qu'une fois.
  if (pending && !pending.cancelled && ids.has(pending.sel.ids[0])) {
    const author = sched.people.get(pending.sel.ids[0]);
    const entryId = pending.sel.song?.entryId;
    if (!(entryId && author && sched.songsOf(author).some(song => song.entryId === entryId))) sentCount++;
  }
  return { songCount, sentCount };
}

// Téléphone d'une personne déplacée (C3) : son jeton est valable, elle est
// présente, et son dernier déplacement part de la table présentée. Déplacée
// plusieurs fois pendant qu'il était en veille, son téléphone actuel (`req`)
// prouve qu'elle en vient ; pour « En solo », celui de sa place.
function movedFromTable(token, tableId, req) {
  const p = typeof token === 'string' && token ? sched.person(token) : null;
  const key = TableAccess.key(tableId ?? '');
  if (!p || p.withdrawnAt || !p.movedFrom || p.tableId === key) return null;
  if (p.movedFrom.tableId === key || currentSoloDevice(req, p)) return p;
  return !sched.table(key, false)?.individual && p.deviceHash && p.deviceHash === cookieHash(req, DEVICE_COOKIE) ? p : null;
}

// Source présentée encore ouverte : la même instance qu'au déplacement. Une
// table du même numéro ouverte depuis compte comme une source fermée.
function movedSourceOpen(p, tableId) {
  const key = TableAccess.key(tableId);
  const t = sched.table(key, false);
  return !!t && (p.movedFrom.tableId !== key || t.instance === p.movedFrom.instance);
}

function movedTarget(p) {
  const t = sched.table(p.tableId, false);
  return { id: t?.id || p.tableId, name: t?.name || p.tableId, individual: !!t?.individual };
}

// Ce qu'afficherait la page { table, access, people } d'un téléphone endormi
// (lib/phone-alerts.js) : une vue par table où sont les personnes qu'elle gère
// encore ; « En solo », une par personne, chacune ne voyant qu'elle. Mêmes
// droits que la page : un nouveau QR, ou une reprise ailleurs, qui change le
// jeton, coupe tout. `path` : cette page, même fermée, qui sait suivre une
// personne déplacée d'ici (followPerson).
function alertViews({ table, access: secret, people }) {
  const linked = !!sched.table(table, false) && access.verify(table, secret);
  const groups = new Map();
  for (const [id, hash] of Object.entries(people)) {
    const p = sched.people.get(id);
    if (!p || p.withdrawnAt || p.nameRequired || tokenDigest(p.token) !== hash) continue;
    if (!linked && (p.tableId === table || !p.movedFrom || movedSourceOpen(p, table))) continue;
    const view = sched.table(p.tableId, false)?.individual ? p.id : p.tableId;
    groups.set(view, [...(groups.get(view) || []), p]);
  }
  return [...groups.values()].map(owned => {
    const ids = owned.map(p => p.id);
    return { state: Object.assign(publicState(owned[0], owned[0].tableId, new Set(ids)), { managedIds: ids }),
      path: `/t/${encodeURIComponent(table)}/${secret}` };
  });
}

function personMovedError(p, advice = '') {
  const t = movedTarget(p);
  const e = new Error((t.individual ? `${p.name} est maintenant en solo.` : `${p.name} est maintenant à ${t.name}.`) + advice);
  e.code = 'PERSON_MOVED'; e.status = 409;
  return e;
}

function followRefused() {
  const e = new Error('Ce téléphone ne peut pas reprendre cette personne : demande au bar son QR de reprise.');
  e.code = 'FOLLOW_REFUSED';
  return e;
}

// Suivi d'un téléphone (C3) : la personne est tirée du seul jeton. La source
// ouverte demande son accès et, si elle est individuelle, le téléphone actuel
// de la personne ; une source fermée, rien de plus. Vers « En solo », un seul
// soliste par téléphone, et le cookie posé est sauvegardé avant la réponse.
function followPerson(body, req, res) {
  const p = movedFromTable(body.token, body.table, req);
  if (!p || (body.personId !== undefined && String(body.personId) !== p.id)) throw followRefused();
  if (movedSourceOpen(p, body.table)) {
    const source = sched.table(TableAccess.key(body.table), false);
    if (!access.verify(source.id, body.access)) throw followRefused();
    if (source.individual && !currentSoloDevice(req, p)) throw followRefused();
  }
  const target = sched.table(p.tableId, false);
  if (!target || !access.get(target.id)) throw followRefused();
  const phoneId = alertsHeader(req.headers['x-alerts'])?.id;
  if (target.individual) {
    // Un seul soliste par téléphone (« Qui le garde ? ») : les autres personnes
    // qu'il gérait, passées « En solo » elles aussi, ne le font plus sonner.
    const keep = soloist => phoneAlerts.forget(phoneId, id => id !== soloist.id && sched.people.get(id)?.tableId === target.id);
    const owner = activeSoloDeviceOwner(req);
    if (owner && owner.id !== p.id) { keep(owner); throw soloDeviceError('SOLO_DEVICE_USED'); }
    const oldHashes = p.soloDeviceHashes?.slice();
    const hadCookie = res.hasHeader('Set-Cookie');
    const oldCookie = res.getHeader('Set-Cookie');
    bindSoloDevice(req, res, p);
    try {
      saveNight({ required: true });
    } catch (error) {
      if (oldHashes) p.soloDeviceHashes = oldHashes; else delete p.soloDeviceHashes;
      if (hadCookie) res.setHeader('Set-Cookie', oldCookie); else res.removeHeader('Set-Cookie');
      const e = new Error('Sauvegarde impossible : réessaie dans un instant.');
      e.status = 503;
      throw e;
    }
    res.nightAlreadySaved = true;
    sched.version++;
    keep(p);
  }
  phoneAlerts.follow(phoneId, p.id, { table: target.id, access: access.get(target.id) });
  // Chemin de la même origine, jamais tiré de phoneBase() : en mode PC, une
  // adresse absolue peut mener à une autre origine où le jeton n'existe pas.
  return { url: `/t/${encodeURIComponent(target.id)}/${access.get(target.id)}`, personId: p.id };
}

// « Déplacer vers… » de la fenêtre Détails (C2) : forme du corps vérifiée
// avant moveToTable, refus pendant l'envoi d'un titre d'une personne déplacée,
// QR de la nouvelle table dans le même pas, puis fermeture de la source
// demandée.
function moveRequestError(field) {
  const e = new Error(`Requête invalide (${field}) : recharge la page du bar, puis refais le geste.`);
  e.code = 'BAD_REQUEST'; e.status = 400;
  return e;
}

function moveConflict(code, message) {
  const e = new Error(message);
  e.code = code; e.status = 409;
  return e;
}

const joinNames = list => list.length > 1 ? `${list.slice(0, -1).join(', ')} et ${list.at(-1)}` : (list[0] || '');

function movePeople(body) {
  if (typeof body.from !== 'string') throw moveRequestError('from');
  if ('to' in body && typeof body.to !== 'string') throw moveRequestError('to');
  if ('newTable' in body && typeof body.newTable !== 'boolean') throw moveRequestError('newTable');
  if ('closeSource' in body && typeof body.closeSource !== 'boolean') throw moveRequestError('closeSource');
  const newTable = body.newTable === true;
  if (newTable === ('to' in body)) throw moveRequestError('to');
  const to = newTable ? null : body.to;
  const ids = body.personIds;
  const receipts = liveReceipts();
  const refused = sched.moveRefusal(ids, to, { from: body.from, newTable, receipts });
  if (refused) {
    const e = new Error(refused.message);
    e.code = refused.code; e.status = refused.code === 'BAD_REQUEST' ? 400 : 409;
    throw e;
  }
  if (pending && pending.sel.ids.some(id => ids.includes(id))) {
    if (recoveredPending) {
      throw moveConflict('MOVE_UNCONFIRMED', 'Un envoi interrompu est à vérifier dans KaraFun (alerte en haut de la page) : rien n\'a été déplacé. Vérifie-le, puis refais ce déplacement.');
    }
    const singer = sched.people.get(pending.sel.ids[0])?.name || pending.sel.names?.[0] || '';
    throw moveConflict('MOVE_SENDING', `« ${pending.sel.song?.title || '?'} » de ${singer} part vers KaraFun : rien n'a été déplacé. Refais ce déplacement dans un instant.`);
  }
  const source = sched.table(TableAccess.key(body.from), false);
  if (body.closeSource === true) {
    if (source.individual) throw moveRequestError('closeSource');
    const staying = sched.tableSingers(source.id).filter(p => !p.withdrawnAt && !ids.includes(p.id));
    if (staying.length) {
      throw moveConflict('CLOSE_SOURCE_NOT_EMPTY', `${source.name} ne sera pas vide : rien n'a été déplacé. Coche toutes ses personnes, ou décoche « Fermer ${source.name} une fois vide ».`);
    }
  }
  const done = sched.moveToTable(ids, to, { from: body.from, newTable, by: 'staff', receipts });
  // Une table sans secret ferait échouer toutes les sauvegardes : son QR
  // vient dans le même pas, quoi qu'il arrive ensuite.
  if (!access.get(done.target.id)) access.issue(done.target.id);
  // Table neuve : aussi des places pour les amis, pas seulement pour les déplacés.
  if (done.target.created && !done.target.individual) {
    const table = sched.table(done.target.id, false);
    table.headcount = Math.max(table.headcount, usualPlaces());
  }
  let closed = false;
  if (body.closeSource === true) {
    soloInvitations.revokeTable(source.id);
    access.revoke(source.id);
    sched.tableLeft(source.id);
    closed = true;
  }
  saveTables();
  syncAfterChange();
  const names = done.moved.map(p => p.name);
  const where = done.target.individual ? 'en solo' : `à ${done.target.name}`;
  let message = `${joinNames(names)} ${names.length > 1 ? 'sont' : 'est'} maintenant ${where}.`;
  if (done.followers.length) {
    message += ` ${joinNames(done.followers.map(p => p.name))} (partie${done.followers.length > 1 ? 's' : ''}) sui${done.followers.length > 1 ? 'vent' : 't'} aussi.`;
  }
  if (done.renamed.length) message += done.renamed.map(r => ` ${r.before} (partie) s'appelle maintenant ${r.name}.`).join('');
  if (done.target.individual && names.length > 1) {
    message += ' Un téléphone ne garde qu\'une personne : dans « Solistes », donne un « QR de reprise » à chaque soliste marqué « sans téléphone ».';
  }
  return { ok: true, moved: done.moved, followers: done.followers, renamed: done.renamed,
    target: { id: done.target.id, name: done.target.name, individual: done.target.individual, created: done.target.created },
    source: { id: source.id, name: source.name, closed }, message };
}

const sha256 = value => crypto.createHash('sha256').update(String(value)).digest();
const TRANSFER_LINK_MS = 30 * 60 * 1000;

// Un transfert se fait par lien (QR à scanner ou message WhatsApp, SMS,
// e-mail…) ou, à défaut, par un code à 4 chiffres saisi sur la page de la
// table. Les deux servent une seule fois : le premier utilisé annule l'autre.
async function createPersonShareCode(p) {
  const code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
  const link = crypto.randomBytes(16).toString('base64url');
  const now = Date.now();
  const expiresAt = now + 10 * 60 * 1000;
  const linkExpiresAt = now + TRANSFER_LINK_MS;
  let url = null, qr = null;
  try {
    url = `${access.url(phoneBase(), p.tableId)}?reprise=${link}`;
    qr = await QRCode.toDataURL(url, { margin: 1, errorCorrectionLevel: 'M' });
  } catch (error) { url = null; appLog(`Lien de transfert indisponible : ${error.message}`); }
  // Pendant le QR, la personne a pu partir (place retirée, marquée partie) :
  // pas de code pour elle.
  if (sched.people.get(p.id) !== p || p.withdrawnAt) throw new Error('Chanteur inconnu ou parti.');
  personShareCodes.set(p.id, { hash: sha256(code), expiresAt, attempts: 0,
    linkHash: url ? sha256(link) : null, linkExpiresAt: url ? linkExpiresAt : 0 });
  return { code, expiresAt, url, qr, linkExpiresAt: url ? linkExpiresAt : null, name: p.name };
}

// Seulement les personnes encore dans la soirée (la reprise ignore les autres).
function transferSnapshot() {
  const now = Date.now();
  return [...personShareCodes].filter(([personId, saved]) => sched.people.has(personId) &&
    Math.max(saved.expiresAt, saved.linkExpiresAt) > now)
    .map(([personId, saved]) => ({ personId, hash: saved.hash.toString('hex'), expiresAt: saved.expiresAt,
      attempts: saved.attempts, linkHash: saved.linkHash ? saved.linkHash.toString('hex') : null,
      linkExpiresAt: saved.linkExpiresAt }));
}

function restoreTransfers(rows) {
  personShareCodes.clear();
  for (const row of rows) personShareCodes.set(row.personId, { hash: Buffer.from(row.hash, 'hex'),
    expiresAt: row.expiresAt, attempts: row.attempts, linkExpiresAt: row.linkExpiresAt,
    linkHash: row.linkHash ? Buffer.from(row.linkHash, 'hex') : null });
}

// Retrouve la personne visée par un lien de transfert encore valable, où
// qu'elle soit (transferPerson), ou seulement à la table du lien.
function transferPerson(link) {
  if (typeof link !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(link)) return null;
  const digest = sha256(link);
  for (const [personId, saved] of personShareCodes) {
    if (!saved.linkHash || Date.now() > saved.linkExpiresAt ||
        !crypto.timingSafeEqual(saved.linkHash, digest)) continue;
    const person = sched.people.get(personId);
    return person && !person.withdrawnAt ? person : null;
  }
  return null;
}
function transferTarget(link, table) {
  const person = transferPerson(link);
  return person?.tableId === table.id ? person : null;
}

function claimPerson(body, req, res) {
  const t = tableByAccess(body.table, body.access);
  const p = sched.people.get(String(body.personId || ''));
  if (!p || p.tableId !== t.id || p.withdrawnAt) throw new Error('Chanteur indisponible à cette table.');
  // Reprise (QR de reprise, QR personnel, code) : une place partie de ce
  // navigateur ne la bloque pas, ni une place provisoire sans prénom dont il
  // est le téléphone actuel ; une place active si.
  const goneOwner = t.individual ? soloDeviceOwner(req) : null;
  if (t.individual) {
    const owner = activeSoloDeviceOwner(req);
    if (owner && owner.id !== p.id && !(p.nameRequired ? ownEventPlaceholder(req, owner) : ownDisposablePlaceholder(req, owner))) {
      throw soloDeviceError('SOLO_DEVICE_USED');
    }
  }
  // Table ordinaire : la personne reprise compte parmi celles de ce
  // téléphone. Vérifié avant le code, dont un refus ne brûle pas d'essai.
  const deviceHash = t.individual ? null : ensureDeviceCookie(req, res);
  if (deviceHash) requirePhoneRoom(req, deviceHash, p);
  const saved = personShareCodes.get(p.id);
  if (body.key !== undefined) {
    // Même règle que l'ouverture du QR (openSoloInvitation, D2). Personne
    // marquée partie (PERSON_LEFT) : refusée avant, par claimPersonDurably,
    // seul appelant, qui résout la clé.
    if (keyTarget(body.key, t)?.id !== p.id) throw soloKeyRevokedError();
  } else if (body.link !== undefined) {
    // Le lien contient un secret de 128 bits : pas de limite de tentatives.
    if (transferTarget(body.link, t)?.id !== p.id) {
      throw new Error('Ce lien de transfert a expiré ou a déjà servi. Demande un nouveau lien ou un code au bar.');
    }
  } else {
    if (!saved || Date.now() > saved.expiresAt || saved.attempts >= 5) {
      if (saved && Date.now() > saved.linkExpiresAt) personShareCodes.delete(p.id);
      throw new Error('Code de partage expiré. Demande un nouveau code au chanteur ou au bar.');
    }
    saved.attempts++;
    const input = String(body.code || '').trim();
    if (!/^[0-9]{4}$/.test(input) || !crypto.timingSafeEqual(saved.hash, sha256(input))) {
      // Trop d'erreurs : le code est brûlé, le lien reste utilisable.
      if (saved.attempts >= 5 && Date.now() > saved.linkExpiresAt) personShareCodes.delete(p.id);
      throw new Error('Code de partage incorrect.');
    }
  }
  personShareCodes.delete(p.id);
  // Une reprise transfère la gestion : l'ancien téléphone perd immédiatement
  // le droit de modifier les chansons de cette personne.
  sched.byToken.delete(p.token);
  p.token = crypto.randomBytes(16).toString('hex');
  sched.byToken.set(p.token, p.id);
  // À une table ordinaire, la reprise écarte aussi les téléphones « En solo »
  // d'avant un déplacement (C3) : remise en solo par le bar, la personne
  // retrouverait sinon l'ancien téléphone comme téléphone actuel.
  if (!t.individual) delete p.soloDeviceHashes;
  // Son téléphone est désormais celui-ci ; en solo, le cookie « En solo » le dit.
  if (deviceHash) { p.deviceHash = deviceHash; phoneRequests.delete(deviceHash); } else delete p.deviceHash;
  if (t.individual) takeSoloPlace(req, res, p, goneOwner);
  // Reprise avant même son prénom : c'est ce téléphone-ci qui s'inscrit.
  if (p.nameRequired) setHomePhone(req, res, p);
  // Reprise par code ou par lien : peut-être le téléphone d'un ami, dont l'icône ne
  // rejoindra pas la liste de cette personne (followHome). Son QR personnel ne lève pas
  // ce doute : après « C'est toi ? », c'est celui de qui a repris la place.
  if (p.nameRequired || !p.homePhone || p.homePhone === cookieHash(req, DEVICE_COOKIE)) delete p.handed;
  else if (body.key === undefined) p.handed = true;
  p.lastActionAt = Date.now();
  journalEvent('person.transferred', { personId: p.id });
  sched.note(`${p.name} est maintenant géré depuis un autre téléphone`, 'info');
  return { id: p.id, token: p.token };
}

function claimPersonDurably(body, req, res) {
  if (body.key !== undefined) {
    // Même refus que l'ouverture du même QR (openSoloInvitation, D2) :
    // personne marquée partie, PERSON_LEFT (un nouveau QR la ramène) ; clé
    // inconnue ou morte (réactivée depuis), SOLO_KEY_REVOKED (403, QR de
    // reprise), même texte sur le téléphone.
    const table = tableByAccess(body.table, body.access);
    const holder = keyHolder(body.key, table);
    if (holder?.withdrawnAt) throw personLeftError(holder);
    const target = keyTarget(body.key, table);
    if (!target) throw soloKeyRevokedError();
    body = { ...body, personId: target.id };
  } else if (body.link !== undefined) {
    const target = transferTarget(body.link, tableByAccess(body.table, body.access));
    if (!target) throw new Error('Ce lien de transfert a expiré ou a déjà servi. Demande un nouveau lien ou un code au bar.');
    body = { ...body, personId: target.id };
  }
  const id = String(body.personId || '');
  const person = sched.people.get(id);
  const code = personShareCodes.get(id);
  const attempts = code?.attempts;
  const oldToken = person?.token;
  const oldDeviceHashes = person?.soloDeviceHashes?.slice();
  const oldPhone = person?.deviceHash;
  const oldHome = person?.homePhone;
  const oldHanded = person?.handed;
  const phoneBefore = new Map(phoneRequests);
  // Place partie que ce navigateur quitte en reprenant ce profil.
  const goneOwner = person && sched.table(person.tableId, false)?.individual ? soloDeviceOwner(req) : null;
  const goneOwnerHashes = goneOwner?.soloDeviceHashes?.slice();
  const goneOwnerCode = goneOwner ? personShareCodes.get(goneOwner.id) : undefined;
  const oldSoloInvitations = soloInvitations.serialize();
  const oldLog = sched.log.slice();
  const oldVersion = sched.version;
  const hadCookie = res.hasHeader('Set-Cookie');
  const oldCookie = res.getHeader('Set-Cookie');
  // Un code erroné continue de compter comme tentative. Le retour arrière
  // ci-dessous n'a lieu qu'après un code valide et une erreur de sauvegarde.
  const result = claimPerson(body, req, res);
  if (person && sched.table(person.tableId, false)?.individual &&
      soloInvitations.verify(body.invitation, person.tableId)) {
    soloInvitations.consume(body.invitation, person.tableId);
  }
  try {
    saveNight({ required: true });
  } catch (error) {
    sched.byToken.delete(person.token);
    person.token = oldToken;
    sched.byToken.set(oldToken, person.id);
    if (oldDeviceHashes) person.soloDeviceHashes = oldDeviceHashes;
    else delete person.soloDeviceHashes;
    if (oldPhone) person.deviceHash = oldPhone; else delete person.deviceHash;
    if (oldHome) person.homePhone = oldHome; else delete person.homePhone;
    if (oldHanded) person.handed = true; else delete person.handed;
    phoneRequests.clear();
    for (const [hash, request] of phoneBefore) phoneRequests.set(hash, request);
    if (goneOwner && goneOwner !== person) {
      goneOwner.soloDeviceHashes = goneOwnerHashes;
      // Place provisoire retirée par la reprise : elle revient telle quelle,
      // avec son code de reprise.
      if (!sched.people.has(goneOwner.id)) {
        sched.people.set(goneOwner.id, goneOwner);
        sched.byToken.set(goneOwner.token, goneOwner.id);
        if (goneOwnerCode) personShareCodes.set(goneOwner.id, goneOwnerCode);
      }
    }
    soloInvitations.restore(oldSoloInvitations);
    if (code) { code.attempts = attempts; personShareCodes.set(id, code); }
    sched.log = oldLog;
    sched.version = oldVersion;
    if (hadCookie) res.setHeader('Set-Cookie', oldCookie);
    else res.removeHeader('Set-Cookie');
    throw error;
  }
  // « C'est bien toi ? », sur son propre QR : ce navigateur retrouve aussi sa liste.
  if (body.key !== undefined) {
    const also = person.alsoPhone;
    followHome(req, res, person);
    if (person.alsoPhone !== also) { try { saveNight(); } catch (_) { /* réessayé au prochain geste */ } }
  }
  return result;
}

function repeatWindowMs() {
  return (Number(settings.repeatWarnMin) || 0) * 60000;
}

// Alerte non bloquante pour la personne qui choisit un titre déjà chanté
// récemment ou déjà prévu dans la file. `entryId` : le titre qu'elle vient
// d'ajouter, pour dire si l'autre passage est prévu avant le sien.
function repeatNotice(song, tableId, entryId = null) {
  return songNotice({ song, entryId, queue: publicState(null, tableId).queue,
    played: sched.playedSongs, now: Date.now(), windowMs: repeatWindowMs() });
}

// Titre du catalogue déjà envoyé à KaraFun (ou en route) pour cette
// personne : l'ajouter à sa liste, en solo, en duo ouvert ou en invitation,
// le ferait chanter deux fois ; revenu de KaraFun (« Pas prêt », priorité,
// fermeture), il serait deux fois dans sa liste (relecture, passe 7).
function assertNotInKaraFun(p, song) {
  const songId = Number(song?.songId);
  if ([...(pending && pending.sel.ids.includes(p.id) ? [pending.sel.song] : []),
    ...tracked.filter(tr => tr.sel.ids.includes(p.id)).map(tr => tr.sel.song)]
    .some(s => s.songId === songId)) {
    const e = new Error('Cette chanson est déjà envoyée à KaraFun pour ce chanteur.');
    e.code = 'ALREADY_IN_KARAFUN'; throw e;
  }
}

function chooseFor(p, song, mode) {
  assertDuoAllowed();
  assertSongLength(p, [song], 'song');
  assertNotInKaraFun(p, song);
  const songId = Number(song?.songId);
  // Duo en route vers KaraFun : remplacer le premier titre de son auteur, ce
  // duo, annoncerait son annulation, alors qu'il partirait pourtant à deux
  // (voir /song/remove).
  if (mode === 'replace' && pending && !pending.cancelled && pending.sel.ids.length > 1 && pending.sel.ids[0] === p.id) {
    throw new Error('Ce titre est en cours d’envoi à KaraFun. Réessaie dans un instant.');
  }
  const choice = catalogChoice(song);
  sched.chooseSong(p, choice.song, mode);
  choice.certify(sched.songsOf(p).find(item => item.songId === songId));
  // Elle, ou quelqu'un venu avec elle, a choisi : plus de retour en arrière.
  for (const [id, was] of arrivals) if (id === p.id || was.ids?.includes(p.id)) arrivals.delete(id);
  syncAfterChange();
  const added = sched.songsOf(p).find(item => item.songId === songId);
  // Avis relu après le geste (la file de KaraFun comprise) : sans lui si
  // KaraFun ne se lit plus (routeRead), le titre est ajouté.
  return added ? routeRead(() => repeatNotice(added, p.tableId, added.entryId)) : null;
}

// « Duos uniquement » : un client n'ajoute plus de solo (titre ou
// remplacement) ; duos, demandes de duo et titres déjà choisis restent.
function assertDuoAllowed() {
  if (!settings.duoOnly) return;
  const error = new Error('Ce soir, le bar ne prend que des duos : choisis un titre puis « Chanter en duo ».');
  error.code = 'DUO_ONLY';
  throw error;
}

// « Duos uniquement » : un duo accepté et encore prévu ne redevient pas un
// solo par le client (inviter puis annuler contournait la règle) : ni par
// son auteur, ni par l'invitée de la même table (duo accepté d'office). Le
// titre peut être retiré ; une invitation en attente peut être annulée. Une
// invitation d'une autre table déclinée ou quittée avant l'envoi devient un
// appel à toute la salle sur un titre du catalogue (Scheduler#_reopenCall),
// sinon elle part en solo, comme une invitation expirée ou refusée pendant
// l'envoi. Un duo ouvert, qui ne part pas sans partenaire dans ce mode, ne
// se ferme pas non plus en solo.
function assertDuoKept(p, entryId) {
  if (!settings.duoOnly) return;
  const key = entryId ? String(entryId) : null;
  const own = sched.songsOf(p).some(song => ['accepted', 'open'].includes(song.duet?.state) && (!key || song.entryId === key));
  const guest = !own && sched.guestDuetsOf(p).find(duo => !key || duo.entryId === key);
  if (!own && !(guest && sched.people.get(guest.ownerId)?.group === p.group)) return;
  const error = new Error(own ? 'Ce soir, le bar ne prend que des duos : garde ton duo ou retire ce titre.'
    : 'Ce soir, le bar ne prend que des duos : l’auteur du titre peut le retirer.');
  error.code = 'DUO_ONLY';
  throw error;
}

function confirmPresence(p) {
  if (sched.opts.requirePresence) {
    const candidate = presenceCandidate();
    const { current } = analyze();
    const currentOwner = tracked.find(tr => isOnStage(tr, current));
    if ((!candidate?.ids.includes(p.id) && !presenceQuestions(candidate).some(({ turn }) => turn.ids.includes(p.id))) || currentOwner?.sel.ids.includes(p.id)) {
      throw new Error('La présence sera demandée quand ce chanteur sera le prochain à passer.');
    }
  }
  sched.confirm(p);
  syncAfterChange();
}

// « Priorité » avant un titre déjà chargé dans KaraFun (envoyé pushDelaySec
// après le début du titre en cours, pas encore commencé). Sans retrait, la
// priorité passe juste après lui ; confirmé par le bar (« Faire passer X avant
// « titre » ? », `pullLoaded`), le titre sort de KaraFun par le même chemin
// que « Pas prêt » (pullFromKaraFun, retrait confirmé par la file réelle de
// KaraFun avant de reprendre les envois) et repasse juste après la priorité
// (restorePulled, Scheduler#yieldToPriority). Seul un titre de la file, seul
// dans la file de KaraFun, ni sur scène ni en train d'en sortir, s'y prête :
// jamais une Battle ni un titre ajouté directement dans KaraFun ; pas pendant
// un envoi, ni quand rien ne partirait ensuite vers KaraFun (sendStop, la
// règle de sync() : KaraFun déconnecté, relance, vidage, envoi automatique
// coupé…), ni si la fermeture l'empêchait ensuite de repasser. Rend le titre
// suivi `tr` et la raison d'un refus (`started` : il vient de commencer), ou null.
const PULL_KEEPS = ' : rien n’a été retiré ni avancé. « Priorité » sans retrait fait passer la personne juste après lui.';
const PULL_STOPS = {
  offline: 'KaraFun est déconnecté : rien n’a été retiré ni avancé. Réessaie une fois KaraFun reconnecté.',
  'evening-end': 'La fin de soirée automatique est en cours : rien n’a été retiré ni avancé. Attends son bandeau, puis vérifie la file.',
  name: `KaraFun n’a pas encore accepté le nom de la file et refuse ses commandes${PULL_KEEPS}`,
  unreadable: `Un message de KaraFun est illisible${PULL_KEEPS}`,
  restart: 'Le titre en cours est en train d’être relancé : rien n’a été retiré ni avancé. Réessaie dans un instant.',
  clear: 'La file est en train d’être vidée : rien n’a été retiré ni avancé.',
  unconfirmed: `Un envoi interrompu est à vérifier dans KaraFun${PULL_KEEPS}`,
  battle: `La Battle retient les envois vers KaraFun${PULL_KEEPS}`,
  refused: `KaraFun refuse l’ajout de titres${PULL_KEEPS}`,
  save: `La sauvegarde de la soirée est impossible, l’envoi automatique est suspendu${PULL_KEEPS}`,
  auto: `L’envoi automatique vers KaraFun est coupé${PULL_KEEPS}`,
  allowance: `La file attend l’ouverture de la soirée${PULL_KEEPS}`,
};
function priorityPullCheck(queueId, { current, upcoming } = analyze(), now = Date.now()) {
  const same = item => queueId != null && String(item.queueId) === String(queueId);
  const tr = tracked.find(same) || null;
  const item = upcoming.find(same) || null;
  const refuse = refusal => ({ tr, refusal });
  if (tr && (tr.startedAt || isOnStage(tr, current))) return refuse('started');
  // La priorité, annoncée par le geste, doit pouvoir partir juste après le retrait.
  const stop = sendStop(true, tr && !tr.startedAt ? 1 : 0);
  if (stop === 'offline') return refuse(PULL_STOPS.offline);
  // Fin de soirée en attente (A2) : aucun titre ne pourrait remplacer celui
  // retiré, et l'attente finit par la remise à zéro.
  if (stop === 'evening-end') return refuse(PULL_STOPS['evening-end']);
  // Déjà sur le lecteur de KaraFun (titre précédent fini, chargé ou en cours
  // de chargement, pas encore lancé) : KaraFun pourrait le garder comme titre
  // en cours après son retrait, et plus rien ne repartirait.
  const statusId = bridge?.status && (bridge.status.current || bridge.status.songPlaying || {}).queueId;
  if (tr && statusId != null && String(statusId) === String(tr.queueId)) {
    return refuse(`« ${tr.sel.song.title} » est déjà sur le lecteur de KaraFun : rien n’a été retiré ni avancé. ` +
      '« Priorité » sans retrait fait passer la personne juste après lui.');
  }
  if (isBattleItem(item)) return refuse('Une Battle chargée dans KaraFun ne sort jamais pour une priorité : rien n’a été retiré ni avancé.');
  if (pending) return refuse('Un titre part vers KaraFun en ce moment : rien n’a été retiré ni avancé. Réessaie dans un instant.');
  // Une raison de sendStop sans message ici refuse quand même : un refus
  // vide laisserait partir le retrait alors que rien ne repartirait ensuite.
  if (stop) return refuse(PULL_STOPS[stop] || `Les envois vers KaraFun sont retenus${PULL_KEEPS}`);
  const barred = bridge?.queueRefusal?.();
  if (barred) return refuse(`KaraFun refuse de retirer un titre (${barred.why})${PULL_KEEPS}`);
  if (!tr || !item || tr.cancelled || tr.pulled || tr.absent) {
    return refuse('Le titre chargé dans KaraFun a changé : rien n’a été retiré ni avancé. Touche de nouveau « Priorité ».');
  }
  if (upcoming.length > 1) {
    return refuse('D’autres titres attendent dans KaraFun : rien n’a été retiré ni avancé. « Priorité » sans retrait fait passer la personne après eux.');
  }
  if (closingBlocksStart(current, 1, now)) {
    return refuse(`Fermeture à ${hhmm(closingAt(now))} : « ${tr.sel.song.title} » ne passerait plus après la priorité. ` +
      'Rien n’a été retiré ni avancé ; « Priorité » sans retrait fait passer la personne juste après lui.');
  }
  return { tr, refusal: null };
}

// Titre que la page du bar propose de retirer pour une priorité, ou null.
function priorityPullTarget(analysis = analyze()) {
  if (analysis.upcoming.length !== 1) return null;
  const { tr, refusal } = priorityPullCheck(analysis.upcoming[0].queueId, analysis);
  return refusal ? null : tr;
}

// Vérifie le retrait demandé par le bar pour la priorité de `line` (passage
// visible de la file) : le titre que la page a nommé (`queueId`) attend
// toujours dans KaraFun, et `line` pourra partir juste après lui. Sinon rien
// n'est retiré ni avancé.
function priorityPullFor(line, queueId) {
  const { tr, refusal } = priorityPullCheck(queueId);
  const name = line?.name || 'ce chanteur';
  if (refusal === 'started') {
    throw new Error(`« ${tr.sel.song.title} » a commencé pendant ta confirmation : rien n’a été retiré de KaraFun ni avancé. ` +
      `Touche de nouveau « Priorité » pour faire passer ${name} juste après.`);
  }
  if (!line) { const e = new Error('Cette chanson n’est plus dans la file du helper.'); e.code = 'SONG_SENT'; throw e; }
  if (refusal) throw new Error(refusal);
  const refused = priorityPullRefusal(line, tr);
  if (refused) throw new Error(refused);
  return tr;
}

// Pourquoi `line` (passage visible de la file) ne peut pas passer avant le
// titre chargé `tr` en le retirant de KaraFun, ou null. Seule règle de ligne
// du retrait : priorityPullFor refuse avec ce message, et staffState n'offre
// la question qu'aux lignes sans refus (`priorityPull.lineIds`).
// `stage` : chanteurs du titre en cours.
function priorityPullRefusal(line, tr, stage = stageSingers()) {
  const name = line.name || 'ce chanteur';
  // Une personne des deux passages chanterait deux fois de suite.
  const shared = line.ids.find(pid => tr.sel.ids.includes(pid));
  if (shared) {
    return `${sched.people.get(shared)?.name || 'Cette personne'} chante déjà dans « ${tr.sel.song.title} » : rien n’a été retiré ni avancé.`;
  }
  // Une personne du titre en cours aussi : le titre chargé entre les deux
  // passages est le seul qui la sépare de son prochain.
  const singing = line.ids.find(pid => stage.includes(pid));
  if (singing) {
    return `${sched.people.get(singing)?.name || 'Cette personne'} est sur scène en ce moment : « ${tr.sel.song.title} » reste dans KaraFun, ` +
      `rien n’a été retiré ni avancé. « Priorité » sans retrait fait passer ${name} juste après lui.`;
  }
  // La priorité doit pouvoir partir juste après le retrait : sinon quelqu'un
  // d'autre partirait, et le titre retiré attendrait derrière une priorité
  // qui ne part pas. Aucun report de ses chanteurs ne la retient : le geste
  // lève le « Pas prêt » de la personne placée (staffMove) et celui d'un
  // titre retiré pour une priorité d'avant (_priorityHolds), et
  // Scheduler#_heldFor ne laisse ni celui de l'invitée d'un duo sur son
  // propre titre, ni celui du duo d'un autre où chante l'une des deux,
  // retenir une priorité du bar. Un titre passé faute de « Je suis là » ne la
  // retient pas non plus (Scheduler#_isPresenceRetry) : seule compte sa
  // confirmation, ci-dessous (relecture, passe 8).
  // « Je suis là » obligatoire : l'envoi (sync(), Scheduler#select) attend
  // la réponse de la priorité, qui ne lui est demandée qu'après le retrait ;
  // sans réponse, elle serait sautée et le titre retiré rejoué après un
  // silence. Sans retrait, elle a tout le titre chargé pour répondre. Pour
  // un duo, la réponse de l'un des deux suffit (confirmedForTurn).
  if (sched.opts.requirePresence && !sched.confirmedForTurn(line.ids)) {
    return `${name} ${line.ids.length > 1 ? 'n’ont' : 'n’a'} pas encore confirmé « Je suis là » : « ${tr.sel.song.title} » reste dans KaraFun, ` +
      `rien n’a été retiré ni avancé. « Priorité » sans retrait fait passer ${name} juste après lui.`;
  }
  return null;
}

// Chanteurs du titre suivi sur scène (aucun pour une Battle ou un titre
// ajouté directement dans KaraFun).
function stageSingers({ current } = analyze()) {
  return [...(tracked.find(tr => isOnStage(tr, current))?.sel.ids || [])];
}

// « Pas prêt » : le prochain passage de cette personne laisse passer une ou
// plusieurs chansons sans perdre son tour. Un titre déjà chargé dans KaraFun
// en est retiré, puis reprend sa place dans la file.
// « Pas prêt » : un autre passage prêt (pas lui-même repoussé) pourra-t-il
// chanter avant celui de `ids` ? `view` : prévision déjà calculée.
function othersCanPass(ids, view = null) {
  const mine = new Set(ids.map(String));
  const ahead = view || sched.presenceView(pending ? (pending.sel.consumedIds || pending.sel.ids) : [], pending ? pending.sel : null);
  return ahead.some(v => !v.future && !v.ids.some(pid => mine.has(String(pid))) && !sched.isDeferred(sched.people.get(v.ids[0])));
}
function deferAloneError() {
  const error = new Error('Personne d’autre n’attend pour chanter : ton passage ne peut pas être repoussé.');
  error.code = 'DEFER_ALONE';
  return error;
}

function deferTurn(p, songs = 1) {
  const count = songs == null ? 1 : Number(songs);
  const active = sched.deferralFor(p.id);
  if (active) {
    const owner = sched.people.get(active.ownerId);
    if (!othersCanPass(owner.deferral.ids || [owner.id])) throw deferAloneError();
    sched.deferPassage(owner.id, { entryId: active.entryId, ids: owner.deferral.ids }, count);
    syncAfterChange();
    return sched.deferralFor(p.id);
  }
  if (pending && !pending.cancelled && pending.sel.ids.includes(p.id)) {
    throw new Error('Ta chanson est en cours d’envoi à KaraFun. Réessaie dans un instant.');
  }
  const pulling = tracked.find(item => item.pulled?.reason === 'defer' && item.sel.ids.includes(p.id));
  if (pulling) throw new Error('Ton passage est déjà en train d’être repoussé. Réessaie dans un instant.');
  const { current } = analyze();
  const tr = tracked.find(item => !item.cancelled && !item.pulled && !item.absent && !item.startedAt &&
    !isOnStage(item, current) && item.sel.ids.includes(p.id));
  if (tr) {
    const owner = sched.people.get(tr.sel.ids[0]);
    if (!owner || owner.withdrawnAt) throw new Error('Chanteur inconnu ou parti.');
    // Message de KaraFun illisible : la scène vue peut être figée, et KaraFun
    // a pu lancer ce titre (« Priorité » refuse ce retrait de même). Le bar,
    // qui voit l'alerte, décide dans KaraFun ; rien n'est retiré ni repoussé.
    if (bridge?.unreadable) throw new Error('KaraFun ne dit plus ce qu’il joue : ton passage ne peut pas être repoussé pour l’instant. Demande au bar.');
    // Rien ne change dans la file si KaraFun ne peut pas retirer le titre
    // (un de ses réglages le lui interdit, que le bar voit en alerte) :
    // le report est vérifié, le titre retiré, puis le report enregistré.
    if (bridge?.queueRefusal?.()) throw new Error('KaraFun refuse de sortir ton titre : ton passage ne peut pas être repoussé pour l’instant. Demande au bar.');
    const passage = { entryId: tr.sel.song.entryId, ids: tr.sel.ids, song: tr.sel.song };
    sched.checkDeferral(owner.id, passage, count);
    if (!othersCanPass(tr.sel.ids)) throw deferAloneError();
    pullFromKaraFun(tr, 'defer');
    sched.deferPassage(owner.id, passage, count);
    syncAfterChange();
    return { ownerId: owner.id, remaining: owner.deferral?.remaining ?? count, total: owner.deferral?.total ?? count, pendingRemoval: true };
  }
  const excluded = pending ? (pending.sel.consumedIds || pending.sel.ids) : [];
  const first = sched.presenceView(excluded, pending ? pending.sel : null)
    .find(v => !v.future && !sched.isDeferred(sched.people.get(v.ids[0])));
  if (!first || !first.ids.includes(p.id)) {
    throw new Error('Tu pourras repousser ton passage quand ta chanson sera la prochaine.');
  }
  if (!othersCanPass(first.ids)) throw deferAloneError();
  // Un envoi déjà parti chantera de toute façon avant : il ne compte pas.
  sched.deferPassage(first.ids[0], first, count, { extra: pending && !pending.cancelled ? 1 : 0 });
  syncAfterChange();
  return sched.deferralFor(p.id);
}

function readyForTurn(p) {
  const pulling = tracked.find(item => item.pulled?.reason === 'defer' && item.sel.ids.includes(p.id));
  if (pulling) {
    // Le titre sort de KaraFun : il reviendra sans report.
    sched.dropDeferral(pulling.sel.ids[0], pulling.sel.song.entryId);
    sched.note(`${p.name} est prêt : son titre reprend sa place dès son retrait de KaraFun`, 'info');
  } else sched.cancelDeferral(p.id);
  syncAfterChange();
}

// ------------------------------------------------------------------ heure de fermeture
const hhmm = at => new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

// Prochaine occurrence de « HH:MM » : une heure passée de moins de trois
// heures reste ce soir (fermeture atteinte), sinon c'est le lendemain.
function nextClosing(text, now = Date.now()) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error('Indique l’heure de fermeture au format HH:MM, par exemple 02:00.');
  const at = new Date(now);
  at.setHours(Number(match[1]), Number(match[2]), 0, 0);
  while (at.getTime() <= now - 3 * 3600000) at.setDate(at.getDate() + 1);
  while (at.getTime() > now + 21 * 3600000) at.setDate(at.getDate() - 1);
  return at.getTime();
}

// Une fermeture oubliée ne bloque pas la soirée suivante.
const CLOSING_EXPIRE_MS = 6 * 3600000;
function closingAt(now = Date.now()) {
  const at = settings.closingAt;
  return Number.isFinite(at) && now - at < CLOSING_EXPIRE_MS ? at : null;
}

// Retrait de l'heure de fermeture. Celui d'« Options par défaut » est noté
// comme tel : fait après le début du dernier titre, les statistiques gardent
// l'heure de la soirée (voir evening-stats.js) ; avant, ou suivi d'un autre
// titre, il retire l'heure comme un retrait du bar.
function clearClosing(reason = null) {
  settings.closingAt = null;
  journalEvent('closing.cleared', reason ? { reason } : {});
  sched.note('Heure de fermeture retirée : la file n’a plus d’heure de fin.', 'staff');
}

// Titres qui passeront avant la fermeture : au moins la moitié du titre
// avant l'heure annoncée. Un nouveau chanteur entre dans le tour en cours
// (les titres suivants de chacun viennent après) : la file est complète
// quand ce tour ne peut plus accueillir un titre de plus. Simple repère : les
// ajouts restent possibles et la rotation décide qui passe avant l'heure.
// `slot` : durée moyenne d'un titre ; `step` : d'un début de titre au suivant.
function closingView(queue, firstFreeAt, slot, step = slot) {
  const now = Date.now();
  const at = closingAt(now);
  if (at == null) return null;
  const fits = item => Number.isFinite(item.eta) && item.eta + slot / 2 <= at;
  const fitCount = queue.filter(fits).length;
  const roundEnd = Math.max(now, firstFreeAt) + queue.filter(item => !item.future).length * step;
  return { at, passed: now >= at, full: now >= at || roundEnd + slot / 2 > at, fitCount,
    afterCount: queue.length - fitCount };
}

// Heure où la scène se libère : fin du titre en cours, sa durée moins la
// position de lecture, en temps réel selon le tempo, plus l'écart mesuré entre
// deux titres (Scheduler#songGapSec). Sinon un titre moyen (notre titre vient
// de monter sur scène si son début n'est pas encore noté), écart compris ; un
// titre qui dure plus longtemps libère la scène au plus tôt maintenant plus
// l'écart. La durée envoyée par un téléphone peut
// seulement avancer cette estimation : elle ne fait jamais retirer le titre
// d'un autre. Soirée du 10 octobre : à la fin d'un titre, « début + passage
// moyen » plaçait encore 1 min 30 de chanson devant « Hello » ; retiré pour la
// fermeture, sa chanteuse prévenue, puis renvoyé une seconde plus tard.
function stageFreeAt(current, now = Date.now()) {
  return stageFreeInfo(current, now).at;
}

// Même heure (`at`) ; `estimated` : elle vient d'un titre moyen, faute de
// durée sûre ou envoyée plus courte. Pour un titre que la file ne suit pas
// (ajouté au bar, Battle), elle glisse avec l'horloge : maintenant plus un
// demi-titre (voir duoAnswerHold).
function stageFreeInfo(current, now = Date.now()) {
  if (!current) return { at: now, estimated: false };
  const slot = sched.avgSlotSec() * 1000, gap = sched.songGapSec() * 1000;
  const live = tracked.find(tr => isOnStage(tr, current));
  const kind = isBattleItem(current) ? 'battle' : null;
  const sure = stageProgressView(current, kind, now, { trustedOnly: true, fromStart: true });
  const told = !sure?.durationSec ? stageProgressView(current, kind, now, { fromStart: true }) : null;
  const endsAt = view => now + Math.max(0, view.durationSec - view.elapsedSec) * 1000 / (view.rate > 0 ? view.rate : 1) + gap;
  const estimate = (live ? Math.max(now, (live.startedAt || now) + slot) : now + slot / 2) + gap;
  if (sure?.durationSec) return { at: endsAt(sure), estimated: false };
  if (told?.durationSec && endsAt(told) <= estimate) return { at: endsAt(told), estimated: false };
  return { at: estimate, estimated: true };
}

// Demande du 6 décembre 2026 : le duo du prochain passage (duo ouvert,
// invitation, demandes de duo) partait dans KaraFun 45 s après le début de la
// chanson en cours (`pushDelaySec`), avant que quiconque ait pu répondre, et
// la demande se fermait à l'envoi. Pendant que la chanson en cours joue, son
// envoi attend la réponse, au plus tard `DUO_HOLD_MARGIN_MS` avant sa fin
// estimée (stageFreeAt moins l'écart entre deux titres) : rien ne change sur
// scène, ni l'ordre ni les tours.
// À l'échéance, il part : avec le meilleur candidat d'un duo ouvert que la
// file prendrait à ce moment-là, sinon en solo. Scène libre : aucune retenue (une scène vide coûte plus qu'un duo).
// La marge se compte depuis la fin de la chanson, l'heure de scène libre moins
// l'écart entre deux titres : un bar qui lance les titres à la main mesure
// des écarts de 30 s et plus, et l'envoi retenu partait alors scène vide
// (relecture, passe 8, revue transversale). Fin estimée d'un titre moyen
// (`estimated`) : bornée par celle d'un titre moyen compté depuis le début de
// la chanson en cours (`curSince`). Relecture (passe 8) : sur un titre ajouté
// au bar ou une Battle, l'estimation glissait avec l'horloge et la file
// restait arrêtée.
const DUO_HOLD_MARGIN_MS = 30 * 1000;
function duoAnswerHold(current, upcoming, now = Date.now()) {
  if (!current || upcoming.length || pending) return false;
  const owner = sched.reservedNext ? sched.people.get(sched.reservedNext.personId) : null;
  if (!owner?.song || !sched.duoAwaitsAnswer(owner.song)) return false;
  return now < songEndsAt(current, now) - DUO_HOLD_MARGIN_MS;
}
// Fin de la chanson en cours, sans l'écart jusqu'à la suivante.
function songEndsAt(current, now) {
  const free = stageFreeInfo(current, now);
  const slot = sched.avgSlotSec() * 1000, gap = sched.songGapSec() * 1000;
  return (free.estimated ? Math.min(free.at, curSince + slot + gap) : free.at) - gap;
}

// Fermeture du bar : un titre qui démarrerait dans `ahead` passages (titre
// moyen et écart entre deux titres chacun) ne part vers KaraFun et ne démarre
// que si au moins la moitié d'un titre moyen passe avant l'heure, avec la même
// fin de scène que le repère des téléphones (closingView). Un
// titre en cours qui déborde repousse l'estimation ; un titre écarté revient
// s'il tient de nouveau avant l'heure (heure décalée, chanson plus courte).
// Le bar peut toujours lancer un titre lui-même.
function closingBlocksStart(current, ahead = 0, now = Date.now()) {
  const at = closingAt(now);
  if (at == null) return false;
  const slot = sched.avgSlotSec() * 1000;
  return stageFreeAt(current, now) + ahead * sched.passageSec() * 1000 + slot / 2 > at;
}
let closingNoted = null;
function noteClosingStop() {
  if (closingNoted === settings.closingAt) return;
  closingNoted = settings.closingAt;
  journalEvent('closing.reached', { closingAt: settings.closingAt });
  sched.note(`Fermeture à ${hhmm(settings.closingAt)} : plus aucun titre n’est envoyé ni lancé dans KaraFun. Spotify reprend quand la scène est libre ; « +10 min » relance la file.`, 'staff');
}

// Le titre part vers KaraFun avec ses chanteurs déjà fixés : pas de duo ajouté.
function assertNotSending(entryId) {
  if (pending && !pending.cancelled && pending.sel.song.entryId === String(entryId || '')) {
    throw new Error('Ce titre est en cours d’envoi à KaraFun : le duo n’est plus possible.');
  }
}

// Duo ouvert annoncé à toute la salle (bandeau et notification de chaque
// téléphone) : comme pour une Battle, son titre et son artiste sont ceux du
// catalogue reçu par ce serveur, jamais le texte d'une requête. Un titre du
// catalogue (`song`) prend ce texte (catalogChoice) ; un titre de sa liste
// (`entryId`) doit déjà l'avoir (catalogText : marque gardée avec la soirée,
// redémarrages compris). Sinon la demande est refusée sans rien changer :
// titre inventé, texte différent du catalogue, ou ajouté avant que ce serveur
// ne le reçoive (le client le retrouve dans le catalogue, comme pour une
// Battle). Rend l'argument de Scheduler#openDuet (`request`) et `certify`, à
// appliquer au titre que Scheduler#openDuet rend, une fois ses contrôles passés.
function openDuetSong(p, body) {
  const message = 'Retrouve ce titre dans le catalogue avant de chercher un duo.';
  if (body.song) {
    const { song, certify } = catalogChoice(body.song, message);
    return { request: { song }, certify };
  }
  const listed = sched.songsOf(p).find(item => item.entryId === String(body.entryId || ''));
  if (listed && !catalogText(listed)) throw new Error(message);
  return { request: { entryId: body.entryId }, certify: stored => stored };
}

// Titre d'une invitation de duo en route vers KaraFun : il part en solo et
// l'invitation expire à l'accusé (Scheduler#_expireInvite). L'accepter n'est
// plus possible ; la refuser ne change rien au titre. Sans titre précis, la
// seule invitation reçue est visée (comme Scheduler#answerDuet).
function sendingEntryId() {
  return pending && !pending.cancelled ? pending.sel.song.entryId : null;
}
// Ce titre part tel quel : un refus, un retrait ou un départ de l'invité n'y
// rouvre pas d'appel, que l'accusé fermerait aussitôt (Scheduler#_mayReopen ;
// relecture, passe 12). Branché ici, après la déclaration de `pending`.
sched.sendingRule = song => !!song?.entryId && song.entryId === sendingEntryId();

// Personnes d'un passage déjà parti vers KaraFun (envoi en cours, titre
// chargé pas encore commencé) : annuler un geste du bar ne leur rend pas la
// réservation d'avant ce geste, qui viserait leur titre suivant.
function sendingIds() {
  const ids = pending && !pending.cancelled ? [...(pending.sel.consumedIds || pending.sel.ids)] : [];
  for (const tr of tracked) if (!tr.cancelled && !tr.startedAt) ids.push(...(tr.sel.consumedIds || tr.sel.ids.slice(0, 1)));
  return ids;
}

// Tous les chanteurs de ces passages, invitée d'un duo comprise, sauf un
// titre qui sort de KaraFun : un titre retiré pour une priorité annulée ne
// repasse pas en tête juste après un passage où l'une de ses personnes chante
// (Scheduler#_backFirst). Sinon elle chantait deux fois de suite (relecture,
// passe 17).
function sendingSingers() {
  const ids = pending && !pending.cancelled ? [...pending.sel.ids] : [];
  for (const tr of tracked) if (!tr.cancelled && !tr.pulled && !tr.absent && !tr.startedAt) ids.push(...tr.sel.ids);
  return ids;
}
function assertInviteNotSending(guest, entryId) {
  const sending = sendingEntryId();
  if (!sending) return;
  const invites = sched.duetInvites(guest);
  const target = entryId ? String(entryId) : invites.length === 1 ? invites[0].entryId : null;
  if (target === sending) throw new Error('Trop tard : ce titre part déjà dans KaraFun en solo, l’invitation a expiré.');
}

// Duo en route vers KaraFun : ses chanteurs sont fixés jusqu'à l'accusé.
function assertDuoNotSending(entryId, personId) {
  if (pending && !pending.cancelled && pending.sel.song.entryId === entryId && pending.sel.ids.includes(personId)) {
    throw new Error('Ce titre est en cours d’envoi à KaraFun. Réessaie dans un instant.');
  }
}
// « Annuler duo » : sans titre précis, le seul duo de la personne est celui
// en cours d'envoi s'il la compte parmi ses chanteurs.
function assertDuoCancelNotSending(p, entryId) {
  if (pending && !pending.cancelled && pending.sel.ids.length > 1) {
    assertDuoNotSending(entryId ? String(entryId) : pending.sel.song.entryId, p.id);
  }
}

// Duo déjà chargé dans KaraFun : le titre reste à sa place au nom de son
// auteur, aucune commande KaraFun (voir Scheduler#leaveSentDuet).
function leaveSentDuo(tr, guestId, by) {
  const { current } = analyze();
  if (tr.startedAt || isOnStage(tr, current)) throw new Error('Trop tard : ce duo est déjà sur scène.');
  if (tr.cancelled || tr.pulled || tr.absent) throw new Error('Ce titre est en train de sortir de KaraFun. Réessaie dans un instant.');
  return sched.leaveSentDuet(tr.sel, guestId, { by });
}

// Titre en train de sortir de KaraFun (« Priorité », « Pas prêt », fermeture,
// absent à l'appel) dont le bar marque l'invitée partie : Scheduler#leaveSentDuet
// le rend à son auteur comme un duo chargé, mais sa note au bar et son avis à
// l'auteur sont ceux d'un titre qui reste dans KaraFun (« KaraFun affiche
// encore les deux noms »). Ce sont ses dernières écritures : la note dit ici
// que le titre revient à son auteur en solo, et l'avis devient celui d'un duo
// quitté avant l'envoi.
function leaveLeavingDuo(sel, gid) {
  const guestName = sched.people.get(gid)?.name || sel.names?.[sel.ids.indexOf(gid)] || '?';
  const before = sched.log.at(-1);
  const { owner } = sched.leaveSentDuet(sel, gid, { by: 'staff' });
  const note = sched.log.at(-1);
  if (note && note !== before) note.msg = `${guestName} est parti : « ${sel.song?.title || ''} », en train de sortir de KaraFun, revient à ${owner.name} en solo`;
  const notice = owner.inbox?.at(-1);
  if (notice?.kind === 'duoLeft') notice.params.sent = false;
}

// Le bar marque partis une personne ou toute une table (`ids`). Un duo déjà
// chargé dont seuls des invités partent reste dans KaraFun, au nom de son
// auteur seul ; un titre en train de sortir de KaraFun (« Priorité », « Pas
// prêt », fermeture, absent à l'appel) perd aussi ces invités, puis revient
// en solo à son auteur. Un envoi sans accusé garde son nom d'origine pour que
// KaraFun le reconnaisse. À appeler avant le départ, pour que les invités
// récupèrent leur part de tour (Scheduler#leave ne voit que les listes, pas
// ces titres suivis). Rend les titres suivis à retirer de KaraFun (ceux dont
// l'auteur part) et le nombre de duos gardés dans KaraFun en solo.
function keepSentDuosOfLeavers(ids) {
  const { current } = analyze();
  // Un titre déjà commencé n'est plus à retirer : pendant l'alerte d'une file
  // de KaraFun illisible, il reste dans la file figée après sa fin, et son
  // passage se clôt quand il la quitte. La copie d'une relance ⏮ qui attend
  // sa lecture, elle, est encore à venir (notYetPlayed).
  const upcoming = tracked.filter(tr => notYetPlayed(tr) && !isOnStage(tr, current) && tr.sel.ids.some(id => ids.has(id)));
  // Un titre dont l'auteur n'est plus là (copie prête reprise après un arrêt
  // brutal du serveur pendant sa relance, son auteur parti entre-temps) part
  // comme celui d'un auteur qui part : leaveSentDuet ne trouverait plus le duo.
  const asGuest = upcoming.filter(tr => !ids.has(tr.sel.ids[0]) && !personGone(tr.sel.ids[0]));
  let keptAsSolo = 0;
  for (const tr of asGuest) {
    if (tr.cancelled) continue;
    // Un passage déjà chanté (copie prête, `startedAt`) n'est jamais « en train
    // de sortir » : son repère `absent` ou `pulled` vient du titre relancé,
    // lancé quand même (les deux sont refusés à un titre commencé).
    const leaving = !tr.startedAt && !!(tr.pulled || tr.absent);
    // La copie prête d'une relance ⏮ (notYetPlayed) perd aussi l'invité parti :
    // elle rejouera le titre au nom de son auteur seul. Monté sur scène avec le
    // titre relancé (`startedAt`), l'invité garde ce passage, comme son auteur.
    for (const gid of tr.sel.ids.slice(1).filter(id => ids.has(id))) {
      if (leaving) leaveLeavingDuo(tr.sel, gid);
      else sched.leaveSentDuet(tr.sel, gid, { by: 'staff', started: !!tr.startedAt });
    }
    if (!leaving) keptAsSolo++;
  }
  if (pending && !pending.cancelled && !ids.has(pending.sel.ids[0])) {
    const guests = pending.sel.ids.slice(1).filter(id => ids.has(id));
    for (const gid of guests) sched.leaveSentDuet(pending.sel, gid, { by: 'staff', keepLabel: true });
    if (guests.length) keptAsSolo++;
  }
  // Un titre déjà annulé dont l'auteur est parti avant attend seulement son
  // retrait de KaraFun : rien de plus à retirer pour ce départ.
  return { upcomingTracks: upcoming.filter(tr => !asGuest.includes(tr) && (ids.has(tr.sel.ids[0]) || !tr.cancelled)), keptAsSolo };
}

// Titres déjà chargés dont l'auteur part : retirés de KaraFun. Les invités
// qui restent apprennent l'annulation du duo, comme avant l'envoi (une seule
// fois : un titre déjà annulé attend seulement son retrait de KaraFun).
function removeLeaversTracks(upcomingTracks, ids) {
  for (const tr of upcomingTracks) {
    const already = tr.cancelled;
    tr.cancelled = true;
    // Message de KaraFun illisible : la scène vue peut être figée, et KaraFun a
    // pu lancer ce titre. Le retrait part à la première vue lisible (sync), ou
    // dès que KaraFun accepte le nom de la file.
    if (commandsHeld()) tr.removeRequestedAt = 0;
    else {
      tr.removeRequestedAt = Date.now();
      try { bridge?.remove(tr.queueId); }
      catch (error) { sched.note(`Retrait KaraFun à vérifier : ${error.message}`, 'error'); }
    }
    if (already) continue;
    const ownerName = sched.people.get(tr.sel.ids[0])?.name || tr.sel.names?.[0] || '';
    for (const gid of tr.sel.ids.slice(1)) {
      if (!ids.has(gid)) sched.notify(gid, 'duoCancelled', { name: ownerName, title: tr.sel.song.title });
    }
  }
}

// ------------------------------------------------- durée maximale des titres
// Réglage du bar (coupé par défaut) : un client ne peut plus ajouter un titre,
// un duo ni une proposition de Battle plus long que la limite. Le bar, les
// titres déjà dans KaraFun et « Relancer » ne sont jamais concernés ; les
// titres déjà dans la file restent (signalés au bar, retrait groupé possible).
// Bornes partagées avec la reprise de la sauvegarde (stage-progress.js).
function maxSongLimit() {
  return stageProgress.validMaxSong(settings.maxSongSec) ? settings.maxSongSec : null;
}
// « 6:12 »
const minSec = sec => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
// Durée retenue : celle du catalogue relayé par ce serveur, sinon celle du
// téléphone, bornée comme pour la barre de lecture ; null si inconnue.
function songLengthSec(song) {
  return catalogDurations.get(Number(song?.songId)) ?? stageProgress.clientDuration(Number(song?.duration));
}
// Durée d'un titre au-delà de la limite active, sinon null (durée inconnue : accepté).
function tooLongSec(song) {
  const limit = maxSongLimit();
  const sec = limit == null ? null : songLengthSec(song);
  return sec != null && sec > limit ? sec : null;
}
function assertSongLength(p, songs, route) {
  for (const song of songs) {
    const sec = tooLongSec(song);
    if (sec == null) continue;
    const limit = maxSongLimit();
    journalEvent('songLength.refused', { personId: p.id, songId: Number(song?.songId) || null, durationSec: sec, limitSec: limit, route });
    const error = new Error(`Ce titre dure ${minSec(sec)} : le bar limite les chansons à ${minSec(limit)}.`);
    error.code = 'SONG_TOO_LONG';
    throw error;
  }
}
// Titres de la file plus longs que la limite et pas encore partis vers
// KaraFun (le titre en cours d'envoi reste).
function tooLongEntries() {
  if (maxSongLimit() == null) return [];
  const sending = sendingEntryId();
  const rows = [];
  for (const p of sched.people.values()) for (const song of sched.songsOf(p)) {
    const sec = song.entryId === sending ? null : tooLongSec(song);
    if (sec != null) rows.push({ p, song, sec });
  }
  return rows;
}

// ------------------------------------------------------------------ Spotify
// Adresse de retour de la connexion. Mode PC : ce PC. Mode serveur : la page du
// bar (KARAOKE_STAFF_URL), sauf page ouverte par la boucle locale (tunnel de
// l'administrateur) : l'adresse d'avant, qu'un bar peut avoir déclarée seule.
// L'en-tête Host choisit entre ces deux adresses ; il n'en fournit jamais une.
function spotifyRedirect(req) {
  const local = `127.0.0.1:${PORT}`;
  return `${SERVER && req?.headers?.host !== local ? SERVER.staffUrl : `http://${local}`}/spotify/callback`;
}
// spotifyBusy : passages de l'automate et pauses d'avant-titre en cours ;
// spotifyWork : passage de l'automate en cours, qu'une pause d'avant-titre attend.
let spotifyBusy = 0;
let spotifyWork = null;
// Soirée vue par Spotify. « between » : rien ne joue, mais un titre suivant
// arrive (chargé dans KaraFun, en cours d'envoi, ou prêt dans la file avec
// l'envoi automatique) : Spotify ne reprend pas entre deux chansons.
// « silent » : file vide, ou fermeture du bar (plus rien ne sera lancé).
// « battle » : rien sur scène et la Battle attend le bar, qui la lance à la
// main (prête en tête de KaraFun, suivie ou ajoutée dans KaraFun ; ou déjà
// lancée, que KaraFun retire de sa file avant d'annoncer sa lecture), puis
// relance à la main le titre suivant (Battle finie) : Spotify comble
// l'attente, comme en silence ; chaque lancement le coupe.
// « unknown » : KaraFun déconnecté. L'automate ne touche pas à Spotify ; au
// retour de KaraFun, ce qu'il voit ouvre une nouvelle période.
// « blind » : KaraFun prêt, mais un message illisible (alerte rouge, voir
// sync()) : la vue de la file peut être figée, et KaraFun jouer un titre
// qu'elle ne voit pas. Ni silence ni titre : l'automate ne touche pas à
// Spotify, le bar s'en charge. La période continue avec le choix du bar
// (« ⏸ Spotify » ou « ▶ Spotify », fait avant ou pendant l'alerte) tant que
// la scène vue (spotifyStage) ne change pas ; un autre titre, ou la scène
// libérée, en ouvre une nouvelle (SpotifyAutomation). « Reconnecter »
// demandé depuis l'alerte en fait partie jusqu'à la première vue complète de
// KaraFun (alertReconnect) : le pont n'est pas prêt entre-temps, et ce
// passage par « unknown » défaisait le choix du bar.
function karaokeOutlook() {
  if (!bridge?.ready) return alertReconnect && !reconnectLost() ? 'blind' : 'unknown';
  if (bridge.unreadable) return 'blind';
  const { current, upcoming } = analyze();
  if (current) return 'singing';
  if (closingBlocksStart(null)) return 'silent';
  if (isBattleItem(upcoming[0]) || battleStarting() || battleVote.automation?.status === 'after') return 'battle';
  if (allowanceHoldsHead({ upcoming })) return 'silent';
  if (upcoming.length || (pending && !pending.cancelled)) return 'between';
  // presenceView compte aussi les chanteurs qui doivent encore confirmer
  // « Je suis là » : la file n'est pas vide pour autant.
  if (settings.auto && !settings.queueClearPending && songRoom() > 0 && sched.presenceView().some(turn => turn.song)) return 'between';
  return 'silent';
}
// Scène vue par l'automate de Spotify : clé du titre sur scène (stageKey),
// null pour une scène libre ; undefined quand KaraFun n'est pas prêt (rien de
// vu). Pendant une alerte, un état figé ne montre aucun changement ; un état
// lisible (file seule illisible) montre les vrais.
function spotifyStage() {
  return bridge?.ready ? stageKey(analyze().current) : undefined;
}
// « Reconnecter » (ou « Connecter » avec le même code) pendant l'alerte d'un
// message de KaraFun illisible : connexion rouverte (connectKaraFun), en
// attente de la file et de l'état de KaraFun. Effacé à la première vue
// complète (sync()), ou quand la connexion rouverte est perdue (nouvel essai
// prévu, essais arrêtés, déconnexion) : KaraFun est alors déconnecté, comme
// sans alerte.
let alertReconnect = false;
const reconnectLost = () => !bridge || ['idle', 'retry', 'stopped'].includes(bridge.connectionState?.().phase);

// Spotify reprend en fin de file : la lecture automatique attend que le bar
// lance le titre suivant, le temps de redonner le micro.
function holdAutoPlay() {
  if (!settings.autoPlay) return;
  settings.autoPlay = false;
  settings.autoPlayHeld = true;
  journalEvent('autoplay.held', {});
  sched.note('Spotify a repris en fin de file : lecture automatique suspendue. Touche « Lecture » quand le micro est prêt ; elle se rétablit ensuite.', 'staff');
  saveNight();
}
function releaseAutoPlay() {
  if (!settings.autoPlayHeld) return;
  settings.autoPlayHeld = false;
  settings.autoPlay = true;
  journalEvent('autoplay.released', {});
  sched.note('Lecture automatique rétablie.', 'staff');
}

// Lancement d'un titre : Spotify est d'abord coupé, puis KaraFun démarre
// après un court silence (pauseLeadSec), pour que la salle entende la
// transition au lieu d'un fondu. Rien n'est ajouté si Spotify ne jouait pas.
// Le lancement automatique (`queueId`) revérifie la file après ce délai : un
// titre retiré entre-temps (« Pas prêt », duo, fermeture) n'est pas remplacé
// par un autre. Le bouton « Lecture » du bar lance toujours. Rend true si
// KaraFun a reçu la commande.
const SPOTIFY_PAUSE_WAIT_MS = 4000; // au-delà, KaraFun démarre sans attendre Spotify
let playStarting = null;
// « Lancer le prochain titre » après la Battle : coupure de Spotify et court
// silence en cours, qu'un second appui attend au lieu de les écourter.
let afterBattleStarting = null;
// Coupure de Spotify avant un lancement depuis l'application (« Lecture »,
// lecture automatique, titre suivant après la Battle), puis le court silence.
// Attente de la Battle : l'automate ne relance plus Spotify jusqu'au titre
// lancé, que KaraFun met quelques secondes à annoncer. Hors Battle, rien ne
// change (il ne relance jamais entre deux chansons). Rien à couper : null, et
// le lancement part aussitôt.
function pauseSpotifyBeforeStart() {
  // Avec la scène vue : sinon le passage suivant de l'automate la verrait
  // changer et rouvrirait l'attente, relancée malgré ce choix.
  if (karaokeOutlook() === 'battle') spotifyAutomation.handled('battle', spotifyStage());
  return spotify.connected && spotify.config.autoPause && !spotify.blocked ? pauseSpotifyThenWait() : null;
}
async function pauseSpotifyThenWait() {
  // Une vérification ou une relance de l'automate en cours ne fait plus
  // sauter la pause : elle part juste après, dans le même délai.
  const running = spotifyWork;
  spotifyBusy++;
  let paused = null;
  try {
    paused = await Promise.race([running ? running.then(() => spotify.pause()) : spotify.pause(),
      new Promise(resolve => setTimeout(resolve, SPOTIFY_PAUSE_WAIT_MS, 'timeout'))]);
  } catch (error) { spotify.lastError = error.message; }
  // Une pause encore en route après le délai peut croiser le prochain
  // passage de l'automate : sans effet, Spotify est déjà en pause.
  finally { spotifyBusy--; }
  const lead = Number(spotify.config.pauseLeadSec) || 0;
  if (paused === 'done' && lead > 0) await new Promise(resolve => setTimeout(resolve, lead * 1000));
}
async function playKaraFun({ queueId = null } = {}) {
  if (serverUpdate.isBusy()) return false;
  // Un appel pendant un lancement en prend le résultat. Si un lancement
  // automatique renonce, un seul « Lecture » du bar en attente lance.
  while (playStarting) {
    const running = playStarting;
    const played = await running.catch(() => false);
    if (played || queueId != null) return played;
    if (playStarting === running) playStarting = null;
  }
  const mine = (async () => {
    const pausing = pauseSpotifyBeforeStart();
    if (pausing) await pausing;
    // Une pause Spotify peut avoir attendu le réseau pendant plusieurs
    // secondes : revérifier le verrou juste avant toute commande de lecture.
    if (serverUpdate.isBusy()) return false;
    if (!bridge?.ready) throw new Error('KaraFun est déconnecté.');
    if (queueId != null) {
      // Lancement automatique : message de KaraFun illisible arrivé pendant
      // la pause de Spotify, la vue peut être figée avec notre titre en tête
      // (sync() ne l'a vérifié qu'à la décision). « Lecture » du bar, lui,
      // est un geste.
      const { current, upcoming } = analyze();
      const head = upcoming[0];
      const tr = head && tracked.find(item => String(item.queueId) === String(head.queueId));
      // Fin de soirée due ou lecture automatique coupée pendant la pause de
      // Spotify (A2) : le lancement automatique renonce.
      if (commandsHeld() || eveningEndHolds() || !settings.autoPlay || current || !head ||
          String(head.queueId) !== String(queueId) || !tr || tr.cancelled || tr.pulled || tr.absent || closingBlocksStart(null)) return false;
    }
    const seen = analyze();
    if (!seen.current && allowanceHoldsHead(seen)) {
      if (queueId != null) return false;
      throw new Error(allowanceRefusal());
    }
    bridge.play();
    return true;
  })();
  playStarting = mine;
  try { return await mine; }
  finally { if (playStarting === mine) playStarting = null; }
}

// Vérification de Spotify (appareils et lecteur). Rétabli (appareil retrouvé,
// réseau revenu, reconnexion) : l'action abandonnée de la période en cours
// repart, sauf si le bar a lui-même coupé ou lancé la musique, au plus une
// fois par 10 minutes et pas quand seul l'appel de relance échoue en 5xx
// (SpotifyAutomation.recover). Spotify en panne ou sans appareil après cet
// échec : la panne n'était pas propre à l'appel, la reprise est permise.
// Rien de repris : rien au journal ; sinon l'action reprise (pause ou relance).
async function spotifyCheck() {
  const before = spotify.health.state;
  const health = await spotify.checkHealth();
  if (health.state === 'error' || health.state === 'no-device') spotifyAutomation.checkFailed();
  const action = spotifyAutomation.failure?.action;
  if (health.state === 'ready' && (before !== 'ready' || health.adopted) && spotifyAutomation.recover()) {
    appLog(`Spotify rétabli : la ${action === 'pause' ? 'pause' : 'relance'} automatique reprend.`);
  }
  return health;
}

async function spotifyTick() {
  if (!spotify.connected || spotifyBusy) return;
  const karaoke = karaokeOutlook();
  // Fermeture atteinte, scène libre : la musique du bar revient, même si la
  // reprise automatique est coupée (une pause faite au bar reste respectée).
  const closed = karaoke === 'silent' && closingBlocksStart(null);
  const trigger = closed ? 'closing' : karaoke === 'battle' ? 'battle' : 'auto';
  const action = spotifyAutomation.step(karaoke, closed ? { ...spotify.config, autoResume: true } : spotify.config, spotifyStage());
  // Après un échec, Spotify n'est pas rappelé avant le délai ; seule la pause
  // d'un titre qui démarre passe outre (sauf si Spotify demande d'attendre).
  // Sans action : vérification toutes les minutes (ou après un échec).
  if (spotify.blocked || (spotify.waiting && action !== 'pause') || (!action && !spotify.checkDue)) return;
  spotifyBusy++;
  let release;
  spotifyWork = new Promise(resolve => { release = resolve; });
  try {
    if (!action) { await spotifyCheck(); return; }
    const result = action === 'resume' ? await spotify.resume() : await spotify.pause();
    spotifyAutomation.settle(true);
    journalEvent('spotify', { action, result: String(result || ''), trigger });
    if (result === 'done') appLog(action === 'pause' ? 'Spotify en pause : un titre démarre dans KaraFun.' :
      closed ? 'Spotify relancé : heure de fermeture.' : trigger === 'battle' ? 'Spotify relancé : la Battle attend le bar.' :
        'Spotify relancé : la file est vide.');
    // Fin de file (Spotify relancé, ou déjà en lecture) : le bar redonne le
    // micro avant le titre suivant. À la fermeture, « +10 min » relance seul.
    // Un titre lancé pendant la relance : rien à suspendre. Attente de la
    // Battle : la lecture automatique n'y lance rien (le bar lance la Battle
    // et le titre d'après), et une suspension survivrait à la Battle. Message
    // de KaraFun illisible arrivé pendant la relance (« blind ») : suspendue
    // aussi, car Spotify a bien repris en fin de file ; un titre lancé sans
    // être vu la rétablit dès qu'un état lisible le montre (sync()).
    // Chansons permises toutes prises : la file doit repartir seule ensuite.
    if (action === 'resume' && !closed && songRoom() > 0 && trigger !== 'battle' && karaokeOutlook() !== 'singing') holdAutoPlay();
  } catch (error) {
    spotifyAutomation.settle(false, error);
    journalEvent('spotify', { action, result: 'error', trigger });
    spotify.lastError = error.message;
  } finally { spotifyBusy--; spotifyWork = null; release(); }
}

// Le catalogue essaie les deux domaines KaraFun comme la recherche, en gardant
// d'une requête à l'autre celui qui a répondu : refait seulement si le code ou
// la liste des domaines change. Au bar, un des domaines refusait les sélections (HTTP 403).
// Langue des listes de KaraFun (catalogBases, catalog.js) : français, sauf KARAOKE_LANG=en.
const CATALOG_LANG = String(process.env.KARAOKE_LANG || '').trim().toLowerCase() === 'en' ? 'en' : 'fr';
let catalogApi = null;
let catalogKey = '';
const CATALOG_FAILURES = { timeout: 'délai dépassé', json: 'réponse illisible', invalid: 'réponse inattendue', network: 'réseau injoignable' };
function catalog() {
  // Démo : le faux KaraFun seulement, jamais karafun.com.
  if (!CODE || (DEMO && !fake)) throw new Error('Catalogue KaraFun indisponible sans code.');
  const bases = catalogBases(DEMO ? [fake.base] : bridge?.bases?.length ? bridge.bases : ['https://www.karafun.fr', 'https://www.karafun.com'], CATALOG_LANG);
  const key = `${CODE}|${[...bases].sort().join(' ')}`;
  if (!catalogApi || catalogKey !== key) {
    // Journal : le domaine et le statut seulement, jamais l'URL (elle contient le code).
    catalogApi = new Catalog({ bases, code: CODE, onFailure: ({ host, status, kind }) =>
      appLog(`Catalogue KaraFun : échec sur ${host} (${status ? `HTTP ${status}` : CATALOG_FAILURES[kind] || kind}).`) });
    catalogKey = key;
  }
  return catalogApi;
}

// Raison du dernier échec de la recherche, vide dès qu'elle répond : elle va au
// journal, le téléphone lit une phrase.
let searchFailure = '';

// Message montré aux téléphones quand aucun domaine KaraFun ne donne le catalogue.
function catalogPhoneError(e) {
  if (!e?.catalogUnavailable) return e.message;
  if (e.status) return 'Catalogue KaraFun indisponible pour le moment (KaraFun refuse la demande). La recherche reste possible.';
  if (e.kind === 'timeout') return 'Catalogue KaraFun indisponible pour le moment (délai dépassé). La recherche reste possible.';
  if (e.kind === 'json') return 'Catalogue KaraFun indisponible pour le moment (réponse illisible). La recherche reste possible.';
  return 'Catalogue KaraFun indisponible pour le moment (réseau injoignable). La recherche reste possible.';
}

function clearQueue() {
  const { current, upcoming } = analyze();
  const removedLocalSongs = [...sched.people.values()].reduce((sum, p) => sum + sched.songsOf(p).length, 0);
  const pendingCancelled = !!pending;
  if (pending) pending.cancelled = true;
  // Un titre déjà commencé n'est plus à retirer (alerte d'une file de KaraFun
  // illisible : il reste dans la file figée après sa fin). La copie d'une
  // relance ⏮ qui attend sa lecture est retirée comme un titre à venir
  // (notYetPlayed) : gardée, elle retiendrait le vidage, et tout envoi avec lui.
  for (const tr of tracked) {
    if (notYetPlayed(tr) && !isOnStage(tr, current)) {
      tr.cancelled = true;
      tr.removeRequestedAt = 0;
    }
  }
  const otherKaraFunSongs = upcoming.filter(item =>
    !tracked.some(tr => String(tr.queueId) === String(item.queueId))).length;
  for (const p of sched.people.values()) {
    p.song = null;
    p.backlog = [];
    p.over = 0;
    delete p.leftSongs; // celles gardées pour un retour aussi
  }
  sched._refreshDuetViews();
  sched.Q = [];
  // Le tour en cours se termine comme un tour normal : une dette (malus) reste due au tour suivant, sans compter deux fois le
  // passage que le vidage efface du tour. Les reçus des titres encore en
  // route vers KaraFun passent au même nouveau tour : un titre retiré sans
  // avoir été chanté rend alors sa part (rollbackUnplayed compare à ce reçu).
  for (const sel of liveReceipts()) {
    const credit = sel.turnCredit;
    if (!credit || credit.rolledBack) continue;
    for (const state of [credit.before, credit.after]) {
      if (!Array.isArray(state?.roundPeople) || !Array.isArray(state.roundUse)) continue;
      const people = new Set(state.roundPeople), use = new Map(state.roundUse), apps = new Map(state.roundApps || []);
      sched._resetRound(people, use, apps);
      state.roundPeople = [...people];
      state.roundUse = [...use];
      if (Array.isArray(state.roundApps)) state.roundApps = [...apps];
    }
  }
  sched._resetRound(sched.roundPeople, sched.roundUse, sched.roundApps);
  sched.invalidateManualOrder();
  sched.releaseNext();
  settings.queueClearPending = true;
  battleVote.reset();
  journalEvent('staff.queueCleared', { songs: removedLocalSongs, pendingCancelled });
  sched.note('Le bar a vidé toutes les chansons en attente ; les tables, accès et passages précédents sont conservés.', 'staff');
  // Écrire les deux générations avant toute commande distante : un crash ne
  // doit jamais recréer une file que le bar a décidé d'effacer.
  saveNight({ required: true, replaceBoth: true });
  if (bridge?.ready) syncAfterChange();
  // KaraFun absent : rien n'y a été retiré, sa file sera vidée à son retour.
  return { ok: true, removedLocalSongs, pendingCancelled,
    currentStillPlaying: !!current,
    removalPending: tracked.filter(tr => tr.cancelled).length,
    otherKaraFunSongs, awaitingKaraFun: !!settings.queueClearPending, karafunOffline: !bridge?.ready };
}

// « Arrêter le vidage » : sans KaraFun (pas de code, fermé, essais
// arrêtés), le vidage n'aurait pas de fin, et KaraFun peut garder un titre
// qu'il refuse de retirer. Le bar arrête alors d'attendre : les titres
// ajoutés directement dans KaraFun y restent. Nos titres annulés restent
// suivis et quittent KaraFun dès qu'il les montre ; l'envoi automatique
// garde son réglage.
// Tant que le vidage attend KaraFun, il protège tout titre annulé qui se
// révèle sur scène (sync()). Quand il s'arrête avant la fin, chaque titre
// encore annulé garde cette protection, y compris ceux d'une soirée
// enregistrée par une version précédente.
function keepClearStageProtection() {
  for (const tr of tracked) if (tr.cancelled) tr.cancelledByClear = true;
  if (pending?.cancelled) pending.cancelledByClear = true;
}

// Titre annulé par un vidage mais chanté : commit() remet ses chanteurs au
// bout de la file. Seul ce ticket vide part ; un chanteur qui a choisi un
// nouveau titre depuis le vidage garde sa place.
function dropClearedTickets(sel) {
  const consumed = new Set(sel.consumedIds || sel.ids);
  sched.Q = sched.Q.filter(pid => {
    const person = sched.people.get(pid);
    return !consumed.has(pid) || (!!person && sched.songsOf(person).length > 0);
  });
}

function stopQueueClear() {
  if (!settings.queueClearPending) return { ok: true, wasPending: false };
  // Écrit sur les deux générations avant tout effet. Une sauvegarde
  // impossible laisse le vidage en cours ; si une seule génération a pu être
  // écrite, elle est réécrite vidage en cours, pour qu'un redémarrage dise
  // la même chose que la page.
  keepClearStageProtection();
  settings.queueClearPending = false;
  try { saveNight({ required: true, replaceBoth: true }); }
  catch (error) {
    settings.queueClearPending = true;
    saveNight({ replaceBoth: true });
    throw error;
  }
  queueClearRemovalRequests.clear();
  journalEvent('staff.queueClearStopped', { karafunReady: !!bridge?.ready });
  sched.note('Le bar a arrêté le vidage de KaraFun : la file ne retire plus les titres ajoutés directement dans KaraFun.', 'staff');
  syncAfterChange();
  return { ok: true, wasPending: true };
}

// « Supprimer toutes les tables », et la remise à zéro automatique du matin
// (A2) par le même chemin : by 'auto', reason 'morning', datée de C (at).
// La remise à zéro automatique remet en plus toutes les options du bar à
// leur valeur d'origine (demande du gérant du 20 décembre 2026) ; le bouton
// garde les réglages du bar, « Remettre les options par défaut » est à côté.
// `closedSave` (A3, « Sauvegarde d'une soirée déjà close ») : la mémoire
// restaurée d'une soirée déjà close est remise à zéro au démarrage, sans
// clôture ni nouveau journal (journal.open en a commencé un), sans note ni
// sauvegarde ici : la première sauvegarde obligatoire de startNight suit.
function clearEvening({ by = 'staff-reset', reason = null, at = null, firstActivityAt = null, now = Date.now(), closedSave = null } = {}) {
  const auto = by === 'auto';
  // Écritures de la remise à zéro automatique hors sauvegarde de soirée
  // (tables, Battle) : une panne du disque est notée au journal du serveur et
  // la remise à zéro va au bout, soirée neuve ouverte (A2, « Sauvegarde en
  // échec ») ; le bouton, lui, rend l'erreur au bar.
  const unwritten = (file, error) => appLog(`Fin de soirée : écriture de ${file} impossible pendant la remise à zéro automatique ` +
    `(${error.code || error.name}) : remise à zéro menée à son terme.`);
  const written = (file, write) => {
    if (!auto) return write();
    try { return write(); } catch (error) { unwritten(file, error); return undefined; }
  };
  const { current, upcoming } = analyze();
  // Vidage resté en attente : ses titres annulés restent protégés s'ils
  // passent sur scène (pas ceux que la remise à zéro annule ci-dessous).
  if (settings.queueClearPending) keepClearStageProtection();
  // Clôture et résumé de la soirée qui se termine, avant tout effacement.
  const listed = [...sched.people.values()].map(p => sched.songsOf(p).length);
  const zone = eveningZone();
  const closed = closedSave ? { id: closedSave.id, summary: closedSave.summary } :
    closeEvening(by, { unsungSongs: listed.reduce((a, b) => a + b, 0), peopleWithSongs: listed.filter(Boolean).length,
      people: sched.people.size, tables: sched.tables.size, ...(auto && Number.isFinite(firstActivityAt) ? { firstActivityAt } : {}) },
    { reason, at });
  // Événement privé avec un QR (actif ou décoché) juste avant la remise à zéro (X1).
  const hadPrivateEvent = !!privateEvent.secret;
  // Même pendant une reconnexion, chaque titre envoyé reste sous suivi. On ne
  // connaît alors pas la file distante : le retrait sera tenté dès son retour.
  // La copie d'une relance ⏮ qui attend sa lecture part comme un titre à venir
  // (notYetPlayed) : gardée, elle passerait pour le prochain titre de la
  // nouvelle soirée.
  const toRemove = tracked.filter(tr => notYetPlayed(tr) && !isOnStage(tr, current));
  // L'envoi automatique attend la vérification du bar seulement si un titre
  // envoyé doit encore quitter KaraFun (ou arriver) : le titre sur scène seul
  // ne le coupe pas. La page l'annonce avant la confirmation. Remise à zéro
  // automatique : il est suspendu dans ce cas même déjà coupé, par le bar ou
  // par les droits KaraFun (A2) ; sinon les options remises par défaut, ou le
  // retour des droits, le rallumeraient sur une file de KaraFun à vérifier.
  const wasAuto = !!settings.auto;
  const stopAuto = (auto || wasAuto) && (!!pending || toRemove.length > 0);
  if (stopAuto && auto) permissionPause = false;
  let removalErrors = 0;
  let removalRequests = 0;
  for (const tr of toRemove) {
    tr.cancelled = true;
    tr.removeRequestedAt = 0;
    // Message de KaraFun illisible : la scène vue peut être figée ; le retrait
    // part à la première vue lisible (sync), comme après une reconnexion, ou
    // dès que KaraFun accepte le nom de la file.
    if (bridge?.ready && !commandsHeld()) {
      try { bridge.remove(tr.queueId); removalRequests++; tr.removeRequestedAt = Date.now(); }
      catch (error) { removalErrors++; appLog(`Retrait KaraFun non confirmé au reset : ${error.message}`); }
    }
  }
  // Un envoi encore sans accusé reste suivi uniquement pour pouvoir le retirer
  // s'il apparaît après la remise à zéro. S'il passe quand même sur scène, ce
  // passage de la soirée close ne compte pas dans la nouvelle.
  if (pending) { pending.cancelled = true; pending.previousEvening = true; }
  tracked = tracked.filter(tr => tr.cancelled || tr.startedAt || isOnStage(tr, current));
  // Les reçus de ces titres n'ont plus rien à rendre : retiré plus tard sans
  // être chanté, un titre de la soirée close rendait son tour et son cycle
  // des premiers passages aux tables rouvertes avec les mêmes numéros, qui
  // passaient pour déjà servies (relecture, passe 13).
  for (const sel of liveReceipts()) {
    if (sel.turnCredit) sel.turnCredit.rolledBack = true;
  }
  for (const tr of tracked) delete tr.uncommitted;
  for (const tr of tracked) if (tr.startedAt) { keepSungPhones(tr); noteSung(tr); }
  for (const tableId of sched.tables.keys()) access.revoke(tableId);
  soloInvitations.clear();
  privateEvent.clear();
  sched.tables.clear();
  sched.people.clear();
  sched.byToken.clear();
  sched.Q = [];
  sched.lastGroup = null;
  sched.unstartedTurn = 0;
  sched.stageEnds.clear();
  sched.roundPeople.clear();
  sched.roundApps.clear();
  sched.invalidateManualOrder();
  sched.releaseNext();
  sched.slotSamples = [];
  sched.songGapSamples = [];
  songGap = null;
  foreignSongs = [];
  forgetSeenKaraFun();
  sched.log = [];
  sched.playedSongs = [];
  // Rien de la soirée précédente ne reste : historique de scène (prénoms),
  // partage entre tables, crédits de tour et compteur de passages.
  sched.clearStageHistory([onStageEntryId()]);
  sched.roundUse.clear();
  sched.appearanceSerial = 0;
  personShareCodes.clear();
  phoneLimits.clear();
  phoneRequests.clear();
  phoneLinks.clear();
  phoneSharers.clear();
  foldedTokens.clear();
  sameOffers.clear();
  arrivals.clear();
  lentPhones.clear();
  borrowers.clear();
  phoneAlerts.clear();
  journaledBallots.clear();
  seenJournal.clear();
  written('data/battle-vote.json', () => battleVote.reset());
  // Réglages de la nouvelle soirée avant son premier événement : les règles
  // notées dans evening.started sont celles qui s'appliquent. Nouvelle soirée
  // automatique : toutes les options par défaut du bar (barDefaults,
  // assignDefaultOptions). Une écriture impossible (réglages Battle, Spotify)
  // est notée au journal du serveur et la remise à zéro va au bout (une seule
  // ligne pour les réglages Battle).
  let spotifyError = null;
  if (auto) {
    const applied = assignDefaultOptions(barDefaults());
    if (applied.battleError) unwritten('data/battle-vote.json', applied.battleError);
    spotifyError = applied.spotifyError;
    if (spotifyError) appLog(`Fin de soirée : automatismes Spotify non remis par défaut pendant la remise à zéro automatique (${spotifyError}).`);
  }
  settings.autoPlay = DEFAULT_SETTINGS.autoPlay;
  settings.autoPlayHeld = false;
  settings.closingAt = null;
  // « Duos uniquement » se décide pour une soirée chargée, comme l'heure de
  // fermeture : la suivante repart avec les solos permis.
  settings.duoOnly = false;
  // Un vidage resté en attente de KaraFun ne passe pas à la soirée suivante :
  // il retirerait ses nouveaux titres à la reconnexion.
  settings.queueClearPending = false;
  queueClearRemovalRequests.clear();
  // Chœurs par défaut relevés provisoires oubliés (sauvegarde et pont) : une
  // valeur relevée à tort ne dure jamais plus d'une soirée. Une valeur
  // confirmée par une remise de KaraFun au chargement reste pour ce KaraFun.
  if (settings.karafunDefaults?.provisional === true) delete settings.karafunDefaults;
  bridge?.forgetDefaults?.({ keepConfirmed: true });
  if (stopAuto) setAuto(false);
  // Bandeau de fin de soirée (X1) : écrit par la remise à zéro automatique,
  // effacé par le bouton ; la marque durable d'un découpage ne passe pas à la
  // soirée suivante (A2, « Marque durable »).
  delete settings.splitHandledAt;
  // Raison qui laisse l'envoi automatique coupé à la nouvelle soirée automatique.
  let autoKept = null;
  if (auto) {
    const openedAt = openedAtOf(closed?.summary, firstActivityAt);
    settings.autoClose = { kind: 'reset', at: now, closedAt: at, eveningId: closed?.id ?? null, openedAt,
      titles: Number.isInteger(closed?.summary?.global?.songs) ? closed.summary.global.songs : null,
      singers: Number.isInteger(closed?.summary?.global?.sang) ? closed.summary.global.sang : null,
      autoStopped: stopAuto, privateEvent: hadPrivateEvent, defaults: true };
    // Envoi automatique, allumé d'origine : sans titre de la veille à vérifier
    // dans KaraFun, il se rallume si rien ne l'interdit (la raison que lit
    // « Options par défaut », lue après le bandeau neuf : la suspension d'un
    // bandeau passé ne compte plus). Sinon il reste coupé et la note du bar le
    // dit ; quand KaraFun refuse l'ajout, il reprend seul au retour des droits
    // (sync). Décidé avant journal.start : la soirée neuve note l'état réel.
    if (!stopAuto) {
      const blocked = autoResumeBlocked();
      if (!blocked) { setAuto(true); permissionPause = false; }
      else if (!settings.auto) {
        autoKept = blocked;
        if (bridge?.permissions?.addToQueue === false) permissionPause = true;
      }
    }
  } else delete settings.autoClose;
  if (!closedSave) journal.start({ rules: journalRules() });
  // État vivant de la fin de soirée remis à neuf, bouton compris (A2).
  forgetEveningEnd();
  phaseKey = null; presenceAsked.clear(); presenceEarly = []; presenceLate = []; presenceCounted.clear(); lastSampleAt = 0;
  if (demoRegulars) startDemoRegulars();
  written('data/tables.json', () => ensureSoloGroup());
  journalRoster();
  restartSweep = null;
  restartAwaitingPlay = null;
  const autoState = stopAuto ? 'suspendu' : autoKept ? `laissé coupé (${autoKept})` : settings.auto && !wasAuto ? 'rallumé' : 'inchangé';
  if (closedSave) {
    appLog(`Fin de soirée : sauvegarde de la soirée ${closed.id}, déjà close${auto ? ' d’office' : ''} : mémoire remise à zéro au démarrage, ` +
      `soirée ${journal.id} ouverte ; envoi automatique ${autoState}.`);
  } else if (auto) {
    sched.note(`Nouvelle soirée automatique (${eveningHhmm(now, zone)}) : soirée du ${eveningDay(settings.autoClose.openedAt ?? at, zone)} ` +
      `archivée. Options remises par défaut${autoKept ? ` (envoi automatique laissé coupé : ${autoKept})` : ''}` +
      `${spotifyError ? `. Automatismes Spotify non remis : ${spotifyError}` : ''}.`, 'staff');
    appLog(`Fin de soirée : remise à zéro à ${eveningStamp(now, zone)} : soirée ${closed?.id ?? '?'} archivée (fin ${eveningStamp(at, zone)}), ` +
      `soirée ${journal.id} ouverte ; envoi automatique ${autoState}.`);
  } else sched.note('Nouvelle soirée : anciens accès effacés et nouvel accès « En solo » créé.', 'staff');
  // Sauvegarde en panne pendant la remise à zéro automatique : elle va au
  // bout (tables écrites), la panne reste affichée et l'envoi coupé ; la
  // sauvegarde de la soirée close, encore sur le disque, la refait au
  // démarrage (A3). Le bouton, lui, rend l'erreur au bar.
  if (!closedSave) saveNight({ required: !auto, replaceBoth: true });
  written('data/tables.json', () => saveTables());
  // Les photos ne sont plus nécessaires après deux instantanés sans personnes.
  try { for (const filename of fs.readdirSync(PHOTO_DIR)) fs.unlinkSync(path.join(PHOTO_DIR, filename)); }
  catch (_) { /* nettoyage différé : aucune photo n'est encore visible */ }
  return { ok: true, removalRequests, autoStopped: stopAuto, karafunOffline: !bridge?.ready,
    removalErrors, currentStillPlaying: !!current,
    otherKaraFunSongs: upcoming.filter(item => !tracked.some(tr => String(tr.queueId) === String(item.queueId))).length,
    removalPending: toRemove.length };
}

// Réglages notés dans le journal quand ils changent (jamais l'adresse publique).
function journalSettingsState() {
  return { auto: !!settings.auto, autoPlay: !!settings.autoPlay, pushDelaySec: settings.pushDelaySec, playDelaySec: settings.playDelaySec,
    repeatWarnMin: settings.repeatWarnMin, presenceGraceSec: settings.presenceGraceSec, presenceMaxSkips: settings.presenceMaxSkips,
    requirePresence: !!sched.opts.requirePresence,
    waitLine: true, lineHeadStartMin: sched.opts.lineHeadStartMin,
    lineTableTurn: sched.opts.lineTableTurn !== false, lineFirstFirst: sched.opts.lineFirstFirst === true,
    ...battleOptions(), baseUrl: !!settings.baseUrl,
    singerSongSettings: settings.singerSongSettings !== false, privateEvent: privateEvent.enabled,
    maxSongSec: maxSongLimit(), duoOnly: !!settings.duoOnly, autoNewEvening: settings.autoNewEvening !== false,
    onePersonPerPhone: phoneRule() };
}
function journalSettings(before) {
  const after = journalSettingsState();
  for (const [key, value] of Object.entries(after)) {
    if (before[key] !== value) journalEvent('settings.changed', { setting: key, from: before[key], to: value });
  }
}

const handlers = {
  // ---------------- clients
  'POST /api/join': async (req, res, body) => {
    const t = tableByAccess(body.table, body.access);
    if (t.individual) refuseSoloDeviceOwner(req, soloDeviceOwner(req));
    if (t.individual) requireSoloInvitation(t, body.invitation);
    if (t.headcount == null && !t.individual) {
      const e = new Error('Le bar doit d’abord indiquer le nombre de personnes à cette table.');
      e.code = 'NEED_HEADCOUNT'; throw e;
    }
    const me = sameArrival(req, t, body);
    if (me) return moveArrival(req, res, t, me, { name: body.name });
    const back = goneNamesake(req, t, body.name);
    if (back) return returnToTable(req, res, t, back);
    const photo = decodePhoto(body.photo);
    try { return joinPersonDurably(req, res, t, body, photo); }
    catch (error) { throw sayGone(error, t, body.name); }
  },
  'POST /api/song': async (req, res, body, me) => { requireNamed(me); chooseFor(me, body.song, body.mode || 'replace'); return { ok: true }; },
  // QR individuel ouvert : la personne existe dès maintenant (prénom à saisir),
  // ou le même QR rouvert ailleurs propose de récupérer ses chansons.
  'POST /api/table/solo/open': async (req, res, body) => openSoloInvitation(req, res, body),
  // QR de table imprimé une seule fois (page /q/, ou lecteur de l'application).
  'POST /api/table/scan': async (req, res, body) => openLastingTable(req, res, body),
  // QR de l'événement privé.
  'POST /api/table/enter': async (req, res, body) => enterPrivateEvent(req, res, body),
  // QR de sa table à faire scanner aux amis, depuis un téléphone de la table.
  'GET /api/table/invite': async (req, res, u) => {
    const t = tableByAccess(u.searchParams.get('table'), u.searchParams.get('access'));
    if (t.individual) throw new Error('Pas de QR à partager : chacun demande son QR individuel au bar.');
    const url = access.url(phoneBase(), t.id);
    return { url, qr: await QRCode.toDataURL(url, { margin: 1, errorCorrectionLevel: 'M' }) };
  },
  'POST /api/table/person': async (req, res, body) => {
    const t = tableByAccess(body.table, body.access);
    if (t.individual) refuseSoloDeviceOwner(req, soloDeviceOwner(req));
    if (t.individual) requireSoloInvitation(t, body.invitation);
    if (t.headcount == null && !t.individual) { const e = new Error('Effectif de la table à définir au bar.'); e.code = 'NEED_HEADCOUNT'; throw e; }
    const me = sameArrival(req, t, body);
    if (me) return moveArrival(req, res, t, me, { name: body.name });
    const back = goneNamesake(req, t, body.name);
    if (back) return returnToTable(req, res, t, back);
    try { return joinPersonDurably(req, res, t, body); }
    catch (error) { throw body.noPhone === true ? error : sayGone(error, t, body.name); }
  },
  // « JP est parti tout à l'heure. C'est toi ? » : oui.
  'POST /api/table/person/again': async (req, res, body) => {
    const t = tableByAccess(body.table, body.access), mine = body.personId ? personAtTable(body) : null;
    return takeBack(req, res, t, mine, body.name);
  },
  // « On te reconnaît la prochaine fois » : créer la clé de ce téléphone (ask, puis keep),
  // le retrouver par elle (look, puis find), la retirer.
  'POST /api/table/known/ask': sungRoute(async (req, res, body) => {
    const { p, owner } = knownPerson(req, body);
    return passkeys.ask(owner, { name: p.name, bar: barIdentity.view()?.name || '', exclude: sungSongs.keysToExclude(p.homePhone, passkeys.site()?.id) });
  }),
  'POST /api/table/known/keep': sungRoute(async (req, res, body) => keepKnown(req, body)),
  // Depuis la page d'une personne inscrite dont ce navigateur a déjà la clé : seulement les
  // autres. Sinon, sans liste : la proposition au-dessus du clavier en a besoin.
  'POST /api/table/known/look': sungRoute(async (req, res, body) => {
    tableByAccess(body.table, body.access);
    if (!body.personId) return passkeys.look();
    const { p, hash } = knownPerson(req, body, true);
    if (sungSongs.keyAt(hash) !== 'here' || lentHere(p, hash)) return passkeys.look();
    // Une des siennes sert ce soir à une autre fiche : elle aussi.
    const twin = sungSongs.keysAt(hash).filter(key => keyPlace(key, null, p)).map(key => key.id);
    return passkeys.look(sungSongs.keysToFind(passkeys.site()?.id, twin, hash, p.homePhone));
  }),
  // QR de table scanné par un navigateur qui a déjà servi ici ; « Ce n'est pas toi ? ».
  'POST /api/table/known/back': async (req, res, body) => scanTable(req, res, body),
  'POST /api/table/known/undo': async (req, res, body) => undoArrival(req, res, body),
  'POST /api/table/known/find': async (req, res, body) => {
    // Un autre site ne peut pas faire entrer ce navigateur sous le nom d'un autre.
    if (!['same-origin', undefined].includes(req.headers['sec-fetch-site'])) throw Object.assign(new Error('Ouvre ce lien dans ton navigateur.'), { code: 'KEY_REFUSED' });
    return findKnown(req, res, body);
  },
  'POST /api/table/known/same': async (req, res, body) => sameKnown(req, body),
  'POST /api/table/known/remove': sungRoute(async (req, res, body) => {
    const { p } = knownPerson(req, body);
    return { keys: sungSongs.removeKeys(p.homePhone) };
  }),
  // Icône de l'écran d'accueil d'un iPhone : ses témoins ne sont pas ceux de Safari.
  'POST /api/table/sung/icon': async (req, res, body) => {
    followHome(req, res, personAtTable(body, { passive: true }));
    return { ok: true };
  },
  'POST /api/table/person/return': async (req, res, body) => returnPerson(req, res, body),
  'POST /api/table/person/share': async (req, res, body) => createPersonShareCode(personAtTable(body)),
  'POST /api/table/person/claim': async (req, res, body) => claimPersonDurably(body, req, res),
  // Un prénom par téléphone : demander au bar d'en gérer une de plus.
  'POST /api/table/phone/request': async (req, res, body) => requestPhoneRoom(req, res, body),
  'POST /api/table/phone/request/cancel': async (req, res, body) => cancelPhoneRequest(req, res, body),
  'POST /api/table/person/follow': async (req, res, body) => followPerson(body, req, res),
  'POST /api/table/phone/link': async (req, res, body) => {
    res.nightAlreadySaved = true; // rien de la soirée n'a changé
    return createPhoneLink(req, tableByAccess(body.table, body.access), body.tokens);
  },
  // « Déjà chantées » (lib/sung-songs.js) : la liste de ce téléphone, et son lien
  // personnel, le secret derrière « # » : ni journal ni aperçu ne le reçoit.
  'GET /api/table/sung': sungRoute(async req => {
    const { songs, ...more } = sungSongs.view(cookieHash(req, DEVICE_COOKIE));
    // Texte de KaraFun : ces titres se choisissent comme ceux du catalogue.
    rememberBattleSongs(songs.filter(song => !battleCatalogSongs.has(song.songId)).map(song => ({ ...song })));
    return { songs: songs.map(song => ({ ...song, img: catalogCovers.get(song.songId) || null, duration: catalogDurations.get(song.songId) || null })), ...more };
  }),
  'GET /api/table/sung/link': sungRoute(async req => {
    const hash = cookieHash(req, DEVICE_COOKIE), secret = sungSongs.count(hash) ? sungSongs.secretOf(hash) : null;
    if (!secret) throw new Error('Ta liste est vide.');
    const url = `${phoneBase()}/deja-chantees#${secret}`;
    return { url, qr: await QRCode.toDataURL(url, { margin: 1, errorCorrectionLevel: 'M' }) };
  }),
  'POST /api/table/sung/remove': sungRoute(async (req, res, body) => { sungSongs.remove(cookieHash(req, DEVICE_COOKIE), Number(body.songId)); return { ok: true }; }),
  'POST /api/table/sung/forget': sungRoute(async (req, res, body) => { sungSongs.forget(cookieHash(req, DEVICE_COOKIE), { all: body.all === true }); return { ok: true }; }),
  // « Ce n'est pas moi » : le bar l'avait réunie à une autre liste.
  'POST /api/table/sung/split': sungRoute(async req => { sungSongs.split({ hash: cookieHash(req, DEVICE_COOKIE) }); return { ok: true }; }),
  // « Ne plus rien garder », ou `keep` : garder de nouveau.
  'POST /api/table/sung/keep': sungRoute(async (req, res, body) => {
    sungSongs[body.keep === true ? 'keep' : 'refuse'](cookieHash(req, DEVICE_COOKIE));
    return { ok: true };
  }),
  'POST /api/table/sung/look': sungRoute(async (req, res, body) => {
    const seen = sungSongs.look(body.secret);
    if (!seen) throw sungLinkError();
    return { count: seen.count, songs: seen.songs.map(({ title, artist }) => ({ title, artist })) };
  }),
  // Le geste « Retrouver mes chansons », même avant toute inscription : le témoin
  // est posé là. Un autre site ne peut pas le poser à la place de la page.
  'POST /api/table/sung/link': sungRoute(async (req, res, body) => {
    if (!['same-origin', undefined].includes(req.headers['sec-fetch-site'])) {
      throw Object.assign(new Error('Ouvre ce lien dans ton navigateur.'), { code: 'SUNG_LINK_SITE' });
    }
    if (!sungSongs.look(body.secret)) throw sungLinkError();
    const { count } = sungSongs.link(body.secret, ensureDeviceCookie(req, res));
    return { count, place: devicePlace(req, res) };
  }),
  // Notifications du téléphone (lib/phone-alerts.js) : la clé que son navigateur
  // demande, puis son abonnement. `hello` : il en reçoit une aussitôt.
  'GET /api/table/alerts/key': async () => ({ key: phoneAlerts.key() }),
  'POST /api/table/alerts': async (req, res, body) => {
    const p = personAtTable(body, { passive: true });
    res.nightAlreadySaved = true; // rien de la soirée n'a changé
    const id = phoneAlerts.add({ subscription: body.subscription, lang: body.lang, person: p.id });
    return { id, sent: body.hello === true && await phoneAlerts.hello(id, { table: p.tableId, path: new URL(access.url(phoneBase(), p.tableId)).pathname }) };
  },
  'POST /api/table/person/rename': async (req, res, body) => {
    const p = personAtTable(body), first = !!p.nameRequired;
    // Inscrit à une table ce soir, il ouvre une place « En solo » : la même personne.
    const me = first ? sameArrival(req, sched.table(p.tableId, false), { ...body, solo: true }) : null;
    if (me) {
      const t = sched.table(p.tableId, false);
      return replacing(p, () => moveArrival(req, res, t, me, { name: body.name, event: !!p.viaEvent, seat: p }));
    }
    try {
      // Prénom vérifié d'abord : à l'événement complet, le prénom déjà inscrit
      // d'une invitée (sa page rouverte ailleurs) garde NAME_TAKEN et la
      // reprise par code (recoverable), pas « complet ».
      sched.validName(body.name, p.tableId, p.id);
      // Premier prénom d'une place du QR de l'événement : elle compte alors dans
      // le plafond des personnes nommées, revérifié ici comme à la création (une
      // place ouverte avant que l'événement soit complet ne le dépasse pas).
      if (p.viaEvent && p.nameRequired && PrivateEvent.full(sched.people.values())) throw privateEventFullError();
      sched.rename(p, body.name);
    } catch (error) {
      if (error.code === 'NAME_TAKEN' && sched.table(p.tableId, false)?.individual) error.recoverable = nameRecoverable(req, p, body.name);
      throw p.nameRequired ? sayGone(error, sched.table(p.tableId, false), body.name, p) : error;
    }
    if (first && !p.homePhone && lentPhones.has(cookieHash(req, DEVICE_COOKIE))) setHomePhone(req, res, p); else noteHome(p, first);
    syncAfterChange(); return { ok: true };
  },
  'POST /api/table/confirm': async (req, res, body) => {
    const p = personAtTable(body);
    confirmPresence(p); return { ok: true };
  },
  'POST /api/table/song': async (req, res, body) => {
    const p = personAtTable(body);
    requireNamed(p);
    const notice = chooseFor(p, body.song, body.mode || 'append');
    return { ok: true, notice };
  },
  'POST /api/table/song/remove': async (req, res, body) => {
    const p = personAtTable(body);
    if (pending?.sel.ids[0] === p.id && pending.sel.song.entryId === String(body.entryId)) {
      throw new Error('Ce titre est en cours d’envoi à KaraFun. Réessaie dans un instant.');
    }
    sched.removeSong(p, body.entryId); syncAfterChange(); return { ok: true };
  },
  // Réglages de son titre (tonalité, tempo, voix guide, chœurs), tant qu'il
  // n'a pas commencé. Duo : seul l'auteur du titre règle.
  'POST /api/table/song/settings': async (req, res, body) => {
    const p = personAtTable(body);
    if (settings.singerSongSettings === false) {
      throw songSettingsError('Le bar a désactivé les réglages de titre depuis les téléphones.', 'SONG_SETTINGS_OFF');
    }
    if (bridge?.songSettingsAvailable?.() === false) {
      throw songSettingsError('Cette ancienne télécommande KaraFun ne connaît pas les réglages de titre : ils ne seraient pas appliqués.',
        'SONG_SETTINGS_UNAVAILABLE');
    }
    const target = songSettingsTarget(body.entryId, 'Ce titre a déjà commencé : seul le bar peut encore le régler.');
    if (target.ids[0] !== p.id) {
      throw target.ids.includes(p.id) ?
        songSettingsError(`${sched.people.get(target.ids[0])?.name || 'L’auteur du titre'} a choisi ce duo : les réglages se font sur son téléphone.`, 'DUO_GUEST') :
        songSettingsError('Ce titre n’est pas dans ta liste.', 'NOT_OWNER');
    }
    const values = normalizeSettings(songSettingsInput(body.settings, target), songRanges());
    return { ok: true, settings: values, applied: applySongSettings(target, values, { by: 'self' }) };
  },
  'POST /api/table/song/reorder': async (req, res, body) => {
    const p = personAtTable(body);
    const songs = sched.songsOf(p);
    const from = songs.findIndex(s => s.entryId === String(body.entryId || ''));
    const to = Number(body.toIndex);
    if (pending?.sel.ids[0] === p.id && (from === 0 || to === 0)) {
      throw new Error('Le prochain titre est en cours d’envoi à KaraFun. Réordonne les suivants ou réessaie dans un instant.');
    }
    sched.reorderSongs(p, body.entryId, body.toIndex); syncAfterChange(); return { ok: true };
  },
  'POST /api/table/duet': async (req, res, body) => {
    const p = personAtTable(body);
    requireNamed(p);
    assertSongLength(p, [body.song], 'duet');
    assertNotInKaraFun(p, body.song);
    const choice = catalogChoice(body.song);
    const duet = choice.certify(sched.inviteDuet(p, String(body.partnerId || ''), choice.song)); syncAfterChange();
    return { ok: true, notice: routeRead(() => repeatNotice(duet, p.tableId, duet.entryId)) };
  },
  // « Qui veut chanter en duo avec moi ? » : un titre du catalogue (`song`)
  // ou de sa liste pas encore envoyé (`entryId`) cherche un partenaire dans
  // toute la salle, avec le texte du catalogue (openDuetSong). Sans
  // volontaire à son tour, il part en solo. `note` : quelques mots libres et
  // facultatifs sur ce que l'auteur cherche, nettoyés par Scheduler#openDuet.
  'POST /api/table/duet/open': async (req, res, body) => {
    const p = personAtTable(body);
    requireNamed(p);
    if (body.song) { assertSongLength(p, [body.song], 'duet'); assertNotInKaraFun(p, body.song); }
    else assertNotSending(body.entryId);
    const { request, certify } = openDuetSong(p, body);
    const song = certify(sched.openDuet(p, { ...request, note: body.note })); syncAfterChange();
    return { ok: true, entryId: song.entryId, ...(body.song ? { notice: routeRead(() => repeatNotice(song, p.tableId, song.entryId)) } : {}) };
  },
  'POST /api/table/duet/open/close': async (req, res, body) => {
    const p = personAtTable(body);
    assertDuoKept(p, body.entryId);
    sched.closeOpenDuet(p, body.entryId); syncAfterChange(); return { ok: true };
  },
  // « Je chante avec … » d'une page en cache (avant le 6 décembre 2026, le
  // premier volontaire devenait l'invité) : une candidature sans niveau,
  // comme « Postuler » (POST /api/table/duet/join). Titre en route vers
  // KaraFun : il part sans elle.
  'POST /api/table/duet/open/accept': async (req, res, body) => {
    const p = personAtTable(body);
    requireNamed(p);
    // Second appui (réponse perdue) : déjà son invité, même si le duo part
    // déjà dans KaraFun, ou déjà candidat : c'est fait.
    const owner = sched.people.get(String(body.ownerId || ''));
    const song = owner && sched.songsOf(owner).find(item => item.entryId === String(body.entryId || ''));
    if (sched._joinedOpenDuet(p, song) || sched._joinRequests(song).some(row => row.fromId === p.id)) return { ok: true };
    if (song?.duet?.state !== 'open') throw new Error(song?.duet ? 'Quelqu’un a déjà rejoint ce duo.' : 'Cette demande de duo n’est plus ouverte.');
    assertNotSending(body.entryId);
    sched.requestDuetJoin(p, body.ownerId, body.entryId, body.level); syncAfterChange(); return { ok: true, applied: true };
  },
  // « Changer de partenaire » : l'auteur d'un duo laisse son partenaire et
  // cherche quelqu'un d'autre dans toute la salle, avant l'envoi du titre à
  // KaraFun ; seulement un titre au texte du catalogue (openCallRule).
  'POST /api/table/duet/open/reopen': async (req, res, body) => {
    const p = personAtTable(body);
    requireNamed(p);
    assertNotSending(body.entryId);
    sched.reopenCall(p, body.entryId); syncAfterChange(); return { ok: true };
  },
  'POST /api/table/duet/answer': async (req, res, body) => {
    const p = personAtTable(body);
    if (body.accept) requireNamed(p);
    if (body.accept) assertInviteNotSending(p, body.entryId);
    // Refus motivé (plan du 8 novembre, B2) : réponse toute faite et petit mot,
    // nettoyés par l'ordonnanceur ; une page en cache n'en envoie aucun.
    sched.answerDuet(p, !!body.accept, body.entryId, body.accept ? null : { reason: body.reason, message: body.message });
    syncAfterChange(); return { ok: true };
  },
  'POST /api/table/duet/cancel': async (req, res, body) => {
    const p = personAtTable(body);
    assertDuoCancelNotSending(p, body.entryId);
    assertDuoKept(p, body.entryId);
    sched.cancelDuet(p, body.entryId); syncAfterChange(); return { ok: true };
  },
  // Invitée qui ne chante plus un duo accepté, avant ou après son envoi.
  'POST /api/table/duet/leave': async (req, res, body) => {
    const p = personAtTable(body);
    const entryId = String(body.entryId || '');
    assertDuoNotSending(entryId, p.id);
    const tr = tracked.find(item => item.sel.song?.entryId === entryId && item.sel.ids.indexOf(p.id) > 0);
    if (tr) { leaveSentDuo(tr, p.id, 'guest'); syncAfterChange(); return { ok: true, stage: 'sent' }; }
    assertDuoKept(p, entryId);
    sched.leaveDuet(p, body.ownerId, entryId); syncAfterChange(); return { ok: true, stage: 'planned' };
  },
  // « Chanter seul » : l'auteur d'un duo déjà chargé dans KaraFun le garde en solo.
  'POST /api/table/duet/solo': async (req, res, body) => {
    const p = personAtTable(body);
    const entryId = String(body.entryId || '');
    assertDuoNotSending(entryId, p.id);
    const tr = tracked.find(item => item.sel.song?.entryId === entryId && item.sel.ids[0] === p.id && item.sel.ids.length > 1);
    if (tr) { leaveSentDuo(tr, tr.sel.ids[1], 'owner'); syncAfterChange(); return { ok: true, stage: 'sent' }; }
    assertDuoKept(p, entryId);
    sched.cancelDuet(p, entryId); syncAfterChange(); return { ok: true, stage: 'planned' };
  },
  // Messages lus sur le téléphone qui gère la personne.
  'POST /api/table/notice/ack': async (req, res, body) => {
    const p = personAtTable(body, { passive: true });
    return { ok: true, removed: sched.ackNotices(p, body.ids) };
  },
  // Demander à chanter en duo le titre prévu par une autre personne.
  'POST /api/table/duet/join': async (req, res, body) => {
    const p = personAtTable(body);
    requireNamed(p);
    assertNotSending(body.entryId);
    // Sur un duo ouvert, une candidature avec son niveau (`level`, 1 à 3).
    const result = sched.requestDuetJoin(p, body.ownerId, body.entryId, body.level); syncAfterChange();
    return { ok: true, direct: result.direct, ...(result.open ? { open: true } : {}) };
  },
  'POST /api/table/duet/join/answer': async (req, res, body) => {
    const p = personAtTable(body);
    if (body.accept) requireNamed(p);
    if (body.accept) assertNotSending(body.entryId);
    sched.answerDuetJoin(p, body.entryId, body.fromId, !!body.accept); syncAfterChange(); return { ok: true };
  },
  'POST /api/table/duet/join/cancel': async (req, res, body) => {
    const p = personAtTable(body);
    sched.cancelDuetJoin(p, body.ownerId, body.entryId); syncAfterChange(); return { ok: true };
  },
  // La fenêtre d'une demande (avec `fromId`) ou d'une invitation de duo vient
  // de s'afficher sur le téléphone qui doit répondre.
  'POST /api/table/duet/seen': async (req, res, body) => {
    const p = personAtTable(body);
    const seen = sched.markDuetSeen(p, body.entryId, body.fromId || null);
    if (seen) syncAfterChange();
    return { ok: true, seen };
  },
  // « Pas prêt » : repousser son passage d'une chanson, ou revenir.
  'POST /api/table/defer': async (req, res, body) => {
    const p = personAtTable(body);
    return { ok: true, deferral: deferTurn(p, body.songs) };
  },
  'POST /api/table/defer/cancel': async (req, res, body) => {
    const p = personAtTable(body);
    readyForTurn(p); return { ok: true };
  },
  'POST /api/table/battle/propose': async (req, res, body) => {
    const p = personAtTable(body);
    requireNamed(p);
    if (closingBlocksStart(analyze().current)) {
      const error = new Error('Le bar ferme bientôt : plus de Battle ce soir.');
      error.code = 'CLOSING';
      throw error;
    }
    const songs = certifiedBattleSongs(body.songs);
    assertSongLength(p, songs, 'battle');
    const battle = battleVote.propose({ personId: p.id, personName: p.name, eligiblePersonIds: battleElectorate(),
      songs, proposerChoice: body.proposerChoice });
    return { ok: true, battle: battleForPhone(battle, p.tableId, p, new Set([p.id])) };
  },
  'POST /api/table/battle/vote': async (req, res, body) => {
    const p = personAtTable(body);
    requireNamed(p);
    syncBattleElectorate();
    const battle = battleVote.vote({ personId: p.id, choice: body.choice });
    return { ok: true, battle: battleForPhone(battle, p.tableId, p, new Set([p.id])) };
  },
  'POST /api/duet': async (req, res, body, me) => {
    requireNamed(me);
    assertSongLength(me, [body.song], 'duet');
    assertNotInKaraFun(me, body.song);
    const choice = catalogChoice(body.song);
    choice.certify(sched.inviteDuet(me, body.partnerId, choice.song)); syncAfterChange(); return { ok: true };
  },
  'POST /api/duet/answer': async (req, res, body, me) => {
    if (body.accept) requireNamed(me);
    if (body.accept) assertInviteNotSending(me, body.entryId);
    sched.answerDuet(me, !!body.accept, body.entryId, body.accept ? null : { reason: body.reason, message: body.message });
    syncAfterChange(); return { ok: true };
  },
  'POST /api/duet/cancel': async (req, res, body, me) => {
    assertDuoCancelNotSending(me, body.entryId);
    assertDuoKept(me, body.entryId);
    sched.cancelDuet(me, body.entryId); syncAfterChange(); return { ok: true };
  },
  'POST /api/confirm': async (req, res, body, me) => { confirmPresence(me); return { ok: true }; },
  'POST /api/give': async (req, res, body, me) => { sched.giveSpot(me, body.to); syncAfterChange(); return { ok: true }; },
  'POST /api/leave': async (req, res, body, me) => {
    // Place sans prénom ni titre du QR de l'événement : supprimée, sans trace
    // (sinon chaque nouveau scan laisserait une fiche partie de plus).
    if (me.viaEvent && disposablePlaceholder(me)) { dropPlaceholder(me); sched.version++; }
    // Nommée mais sans aucun historique : supprimée aussi, départ au journal.
    else if (me.viaEvent && withoutHistory(me)) forgetEventPerson(me);
    // Sinon marquée partie ; venue par l'événement, sa fiche reste comptée
    // dans le plafond des fiches (partie d'elle-même, PrivateEvent.held).
    else leavePerson(me);
    syncAfterChange(); return { ok: true };
  },
  // Une place sans prénom n'a pas de photo (400 Ko au plus, gardés en mémoire).
  'POST /api/photo': async (req, res, body, me) => { requireNamed(me); me.photo = decodePhoto(body.photo); sched.version++; return { ok: true }; },

  // ---------------- bar
  // Un code vide est refusé : il effaçait le code retenu sans rien connecter.
  'POST /api/staff/update': async (req, res, body) => {
    if (hosted.enabled) {
      const error = new Error('Les mises à jour se font toutes seules ici.');
      error.status = 409;
      throw error;
    }
    if (!body || Array.isArray(body) || Object.keys(body).some(key => key !== 'confirmActive' && key !== 'version') ||
        ('confirmActive' in body && typeof body.confirmActive !== 'boolean') ||
        ('version' in body && (typeof body.version !== 'string' || !/^v\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(body.version)))) {
      throw new Error('Seuls la confirmation de la soirée et une version proposée sont acceptés pour la mise à jour.');
    }
    // Une version précise : seulement l'une de celles que l'agent de l'hôte
    // publie (versions.json), qu'il vérifie encore sur le dépôt officiel.
    const version = 'version' in body ? body.version : null;
    if (version !== null && !serverUpdate.offers(version)) throw new Error(NOT_OFFERED);
    // Tant qu'une soirée est en mémoire, seulement une version qui reprend
    // toute la file : une plus ancienne perdrait ou lirait mal ce que la
    // sauvegarde a gagné depuis (FULL_RESTORE_SINCE, night-state.js).
    if (version !== null && compareVersions(version, FULL_RESTORE_SINCE) < 0 && nightInMemory()) {
      const error = new Error(`Tant que la soirée n’est pas remplacée par « Nouvelle soirée », choisis une version à partir de la ${FULL_RESTORE_SINCE} : une version plus ancienne ne reprendrait pas toute la file.`);
      error.status = 409;
      throw error;
    }
    // Le refus technique prime sur la confirmation ; aucune action KaraFun
    // ou Spotify déjà lancée ne doit finir après notre instantané.
    const blockedReason = updateBlockedReason();
    const available = serverUpdate.view(blockedReason);
    if (available.enabled && !available.busy && !blockedReason && updateRequiresConfirmation() && body.confirmActive !== true) {
      const error = new Error('Une soirée est en cours. Confirme la brève interruption pour mettre à jour en conservant les tables, les chansons et l’ordre de passage.');
      error.status = 409;
      throw error;
    }
    remoteWatch?.settle(); // le résultat d'une installation du suivi, avant que celle-ci le remplace
    launchUpdate({ version, blockedReason });
    res.nightAlreadySaved = true;
    return { ok: true, update: updateState() };
  },
  // Suivi à distance : répond aussitôt, la page lit la suite dans son état.
  'POST /api/staff/suivi/link': async (req, res, body) => {
    requireRemoteWatch().link(body?.code);
    return { ok: true, suivi: remoteWatch.view() };
  },
  'POST /api/staff/suivi/unlink': async () => {
    const { saved } = requireRemoteWatch().unlink();
    return { ok: true, suivi: remoteWatch.view(),
      ...(saved ? {} : { message: 'Le suivi est arrêté, mais ce choix n’a pas pu être enregistré : il reprendrait si l’application redémarrait maintenant.' }) };
  },
  'POST /api/staff/connect': async (req, res, body) => {
    const code = String(body.code || '').replace(/\D/g, '');
    if (!code) throw new Error('Code KaraFun manquant : recopie les chiffres affichés dans la télécommande de KaraFun.');
    return connectionAnswer(connectKaraFun(code, { byBar: true }));
  },
  // La page de KaraFun, lue par une page du bar quand le serveur n'en a plus le
  // droit : `take` prend la demande de l'état, puis la réponse la rend.
  'POST /api/staff/karafun-page': async (req, res, body) => {
    res.nightAlreadySaved = true; // la soirée n'a pas changé
    if (!bridge?.pageAnswer || !(body.take === true ? bridge.takePage(body.id) : bridge.pageAnswer(body))) {
      throw Object.assign(new Error('Cette lecture n’est plus demandée.'), { status: 409 });
    }
    return { ok: true };
  },
  // « Déconnecter KaraFun » : la file reste, plus rien ne part, KaraFun garde ce
  // qu'il a. Disque plein : c'est fait, mais un redémarrage reconnecterait.
  'POST /api/staff/disconnect': async () => {
    if (!CODE) throw new Error('Aucun KaraFun à déconnecter : aucun code n’est enregistré.');
    try { releaseKaraFun('bar'); }
    catch (error) {
      appLog(`Déconnexion de KaraFun non enregistrée : ${error.message}`);
      return { ok: true, message: 'KaraFun est déconnecté, mais ce choix n’a pas pu être enregistré : il se reconnectera si l’application redémarre.' };
    }
    return { ok: true };
  },
  'POST /api/staff/settings': async (req, res, body) => {
    // Mode serveur : l'adresse des QR vient de l'environnement. Seule la même
    // adresse est acceptée (sans effet) ; sinon rien de la requête n'est appliqué.
    if (SERVER && 'baseUrl' in body) {
      let sent = null;
      try { sent = normalizeBaseUrl(body.baseUrl); } catch (_) { /* même refus qu'une autre adresse */ }
      if (sent !== SERVER.publicUrl) {
        throw new Error('L’adresse des QR vient de KARAOKE_PUBLIC_URL sur ce serveur : elle ne se change pas depuis la page du bar.');
      }
    }
    // Page restée ouverte pendant la mise à jour vers la v4.4.0 : un réglage
    // retiré n'est jamais appliqué. Demandé seul, il est refusé avec la marche
    // à suivre ; envoyé avec d'autres, il est ignoré.
    const asked = Object.keys(body);
    if (asked.length && asked.every(key => CLOSED_SETTINGS.includes(key)) && asked.some(key => !(key === 'waitLine' && body[key] === true))) {
      throw Object.assign(new Error('Ce réglage n’existe plus : la file suit toujours la plus ancienne attente. Recharge cette page.'),
        { status: 409, code: 'RETIRED_OPTION' });
    }
    const settingsBefore = journalSettingsState();
    // Valider toute la requête avant de changer un réglage : un HTTP 400 ne
    // doit jamais modifier silencieusement l'ordre de passage.
    const nextBaseUrl = 'baseUrl' in body ? normalizeBaseUrl(body.baseUrl) : settings.baseUrl;
    const nextPushDelay = 'pushDelaySec' in body ? Number(body.pushDelaySec) : settings.pushDelaySec;
    if (!Number.isInteger(nextPushDelay) || nextPushDelay < 0 || nextPushDelay > 180) {
      throw new Error('Le délai d’envoi doit être entre 0 et 180 secondes.');
    }
    const nextPlayDelay = 'playDelaySec' in body ? Number(body.playDelaySec) : settings.playDelaySec;
    if (!Number.isInteger(nextPlayDelay) || nextPlayDelay < 0 || nextPlayDelay > 30) {
      throw new Error('La pause avant lecture doit être entre 0 et 30 secondes.');
    }
    const nextBattleCooldown = 'battleCooldownMin' in body ? Number(body.battleCooldownMin) : null;
    if (nextBattleCooldown !== null && (!Number.isInteger(nextBattleCooldown) ||
        nextBattleCooldown < 1 || nextBattleCooldown > 120)) {
      throw new Error('Le délai entre Battles doit être de 1 à 120 minutes.');
    }
    const nextRejectedCooldown = 'battleRejectedCooldownMin' in body ? Number(body.battleRejectedCooldownMin) : null;
    if (nextRejectedCooldown !== null && (!Number.isInteger(nextRejectedCooldown) ||
        nextRejectedCooldown < 1 || nextRejectedCooldown > 120)) {
      throw new Error('Le délai après un refus de Battle doit être de 1 à 120 minutes.');
    }
    const nextVoteMin = 'battleVoteMin' in body ? Number(body.battleVoteMin) : null;
    if (nextVoteMin !== null && (!Number.isInteger(nextVoteMin) || nextVoteMin < 1 || nextVoteMin > 120)) {
      throw new Error('La durée du vote Battle doit être de 1 à 120 minutes.');
    }
    const nextRepeatWarn = 'repeatWarnMin' in body ? Number(body.repeatWarnMin) : settings.repeatWarnMin;
    if (!Number.isInteger(nextRepeatWarn) || nextRepeatWarn < 0 || nextRepeatWarn > 240) {
      throw new Error('L’alerte « titre déjà chanté » doit être entre 0 et 240 minutes (0 la désactive).');
    }
    const nextPresenceGrace = 'presenceGraceSec' in body ? Number(body.presenceGraceSec) : settings.presenceGraceSec;
    if (!Number.isInteger(nextPresenceGrace) || nextPresenceGrace < 10 || nextPresenceGrace > 300) {
      throw new Error('Le délai pour confirmer « Je suis là » doit être entre 10 et 300 secondes.');
    }
    const nextPresenceSkips = 'presenceMaxSkips' in body ? Number(body.presenceMaxSkips) : settings.presenceMaxSkips;
    if (!Number.isInteger(nextPresenceSkips) || nextPresenceSkips < 1 || nextPresenceSkips > 10) {
      throw new Error('Le nombre de passages manqués doit être entre 1 et 10.');
    }
    // Une valeur vide ou hors bornes est refusée, comme les autres réglages, au
    // lieu d'être ramenée en silence à une autre valeur.
    const strictInt = value => typeof value === 'string' && !value.trim() ? NaN : Number(value);
    // Avance d'une première chanson ou d'un retour dans la file d'attente.
    const nextHeadStart = 'lineHeadStartMin' in body ? strictInt(body.lineHeadStartMin) : null;
    if (nextHeadStart !== null && (!Number.isInteger(nextHeadStart) || nextHeadStart < 0 || nextHeadStart > LINE_HEAD_START_MAX)) {
      throw new Error(`L’avance dans la file d’attente doit être de 0 à ${LINE_HEAD_START_MAX} minutes.`);
    }
    // Les deux réglages de la file d'attente (line.js#_lineChoose) :
    // alternance des tables, en service d'origine, et premiers passages
    // d'abord, coupés d'origine.
    const nextTableTurn = 'lineTableTurn' in body ? body.lineTableTurn : sched.opts.lineTableTurn !== false;
    if (typeof nextTableTurn !== 'boolean') throw new Error('L’alternance des tables est en service ou non (oui ou non).');
    const nextFirstFirst = 'lineFirstFirst' in body ? body.lineFirstFirst : sched.opts.lineFirstFirst === true;
    if (typeof nextFirstFirst !== 'boolean') throw new Error('Les premiers passages passent d’abord ou non (oui ou non).');
    const nextMinVoters = 'battleMinVoters' in body ? Number(body.battleMinVoters) : null;
    if (nextMinVoters !== null && (!Number.isInteger(nextMinVoters) || nextMinVoters < 1 || nextMinVoters > 100)) {
      throw new Error('Le nombre minimal de votants doit être de 1 à 100.');
    }
    const nextSingerSettings = 'singerSongSettings' in body ? body.singerSongSettings : settings.singerSongSettings;
    if (typeof nextSingerSettings !== 'boolean') {
      throw new Error('Le réglage des titres depuis les téléphones est activé ou désactivé (oui ou non).');
    }
    const nextDuoOnly = 'duoOnly' in body ? body.duoOnly : !!settings.duoOnly;
    if (typeof nextDuoOnly !== 'boolean') throw new Error('« Duos uniquement » est activé ou désactivé (oui ou non).');
    const nextPhoneRule = 'onePersonPerPhone' in body ? body.onePersonPerPhone : phoneRule();
    if (typeof nextPhoneRule !== 'boolean') throw new Error('« Un prénom par téléphone » est activé ou désactivé (oui ou non).');
    // Durée maximale des titres : null (ou false) coupe la limite.
    const nextMaxSong = 'maxSongSec' in body ? (body.maxSongSec === null || body.maxSongSec === false ? null : Number(body.maxSongSec))
      : maxSongLimit();
    if (nextMaxSong !== null && !stageProgress.validMaxSong(nextMaxSong)) {
      throw new Error('La durée maximale des chansons doit être entre 2:00 et 15:00.');
    }
    if (body.auto && recoveredPending) throw new Error('Vérifie d’abord l’envoi interrompu dans KaraFun.');
    if (body.auto && persistenceError) throw new Error('Sauvegarde indisponible : l’envoi automatique reste suspendu.');
    if (body.auto && bridge?.permissions?.addToQueue === false) {
      throw new Error('KaraFun refuse l’ajout de titres au compte FileKaraoke. Vérifie ses permissions.');
    }
    if (nextHeadStart !== null && nextHeadStart !== sched.opts.lineHeadStartMin) {
      sched.opts.lineHeadStartMin = nextHeadStart;
      sched.note(nextHeadStart ? `File d’attente : une première chanson ou un retour passe comme après ${nextHeadStart} min d’attente` :
        'File d’attente : sans avance, dans l’ordre des demandes', 'staff');
    }
    if (nextTableTurn !== (sched.opts.lineTableTurn !== false)) {
      sched.opts.lineTableTurn = nextTableTurn;
      sched.note(nextTableTurn ? 'File d’attente : les tables alternent quand les attentes se valent' :
        'File d’attente : alternance des tables coupée, seule l’attente compte', 'staff');
    }
    if (nextFirstFirst !== (sched.opts.lineFirstFirst === true)) {
      sched.opts.lineFirstFirst = nextFirstFirst;
      sched.note(nextFirstFirst ? 'File d’attente : une première chanson de la soirée passe avant ceux qui ont déjà chanté' :
        'File d’attente : une première chanson reprend son avance, sans passer devant ceux qui attendent depuis plus longtemps', 'staff');
    }
    if ('auto' in body) {
      setAuto(!!body.auto);
      permissionPause = false;
    }
    if ('autoPlay' in body) { settings.autoPlay = !!body.autoPlay; settings.autoPlayHeld = false; }
    // « Nouvelle soirée automatique le matin » (A2, « Interrupteur ») : coupé,
    // ni remise à zéro, ni découpage, ni attente ; rallumé, la vérification
    // suivante fait ce qui est dû.
    if ('autoNewEvening' in body && !!body.autoNewEvening !== (settings.autoNewEvening !== false)) {
      settings.autoNewEvening = !!body.autoNewEvening;
      if (!settings.autoNewEvening) eveningEnd.hold = false;
      sched.note(`Nouvelle soirée automatique le matin : ${settings.autoNewEvening ? 'activée' : 'coupée'}.`, 'staff');
    }
    if ('baseUrl' in body) { settings.baseUrl = nextBaseUrl; saveTables(); }
    if ('requirePresence' in body) {
      sched.opts.requirePresence = !!body.requirePresence;
      if (!sched.opts.requirePresence) sched.clearPresenceRetries();
    }
    settings.pushDelaySec = nextPushDelay;
    settings.playDelaySec = nextPlayDelay;
    settings.repeatWarnMin = nextRepeatWarn;
    settings.presenceGraceSec = nextPresenceGrace;
    settings.presenceMaxSkips = nextPresenceSkips;
    settings.singerSongSettings = nextSingerSettings;
    if (nextDuoOnly !== !!settings.duoOnly) {
      settings.duoOnly = nextDuoOnly;
      sched.note(nextDuoOnly ? 'Duos uniquement : les clients n’ajoutent plus que des duos ; les titres déjà choisis restent.' :
        'Duos uniquement coupé : les clients peuvent de nouveau ajouter des solos.', 'staff');
    }
    if (nextPhoneRule !== phoneRule()) {
      settings.onePersonPerPhone = nextPhoneRule;
      // Règle coupée : plus rien à demander ; les demandes en cours, et les
      // réponses pas encore lues par leur téléphone, s'effacent. Les accords
      // déjà donnés restent pour une règle réactivée.
      const dropped = nextPhoneRule ? 0 : [...phoneRequests.values()].filter(request => request.status === 'pending').length;
      if (!nextPhoneRule) phoneRequests.clear();
      sched.note(nextPhoneRule ? 'Un prénom par téléphone aux tables : activé ; pour gérer une personne de plus, un téléphone demande l’accord du bar.' :
        `Un prénom par téléphone aux tables : coupé ; un téléphone peut de nouveau inscrire plusieurs personnes${dropped ? ` (${dropped} demande${dropped > 1 ? 's' : ''} en attente effacée${dropped > 1 ? 's' : ''})` : ''}.`, 'staff');
    }
    if (nextMaxSong !== maxSongLimit()) {
      settings.maxSongSec = nextMaxSong;
      const count = tooLongEntries().length;
      sched.note(nextMaxSong === null ? 'Durée des chansons : plus de limite.' :
        `Durée des chansons limitée à ${minSec(nextMaxSong)} pour les nouveaux ajouts des clients` +
        (count ? ` ; ${count} titre${count > 1 ? 's' : ''} de la file ${count > 1 ? 'dépassent' : 'dépasse'} (« Plus » › règles pour ${count > 1 ? 'les' : 'le'} retirer).` : '.'), 'staff');
    }
    if (nextBattleCooldown !== null) battleVote.setCooldownMinutes(nextBattleCooldown);
    if (nextRejectedCooldown !== null) battleVote.setRejectedCooldownMinutes(nextRejectedCooldown);
    if (nextVoteMin !== null) battleVote.setVoteMinutes(nextVoteMin);
    if (nextMinVoters !== null) battleVote.setMinVoters(nextMinVoters);
    journalSettings(settingsBefore);
    sched.version++; syncAfterChange();
    return { ok: true };
  },
  // Toutes les options du bar à leurs valeurs par défaut, pour une nouvelle
  // soirée ou après des réglages faits par quelqu'un d'autre : celles du bar
  // (barDefaults), ou celles de l'installation avec la confirmation des
  // réglages d'usine, qui efface d'abord les options du bar (impossible :
  // erreur, rien ne change). Gardés : code et connexion KaraFun, connexion et
  // appareil Spotify, adresse des QR, événement privé, tables, bonus, file et
  // soirée en cours.
  'POST /api/staff/settings-reset': async (req, res, body) => {
    const factory = body.confirmation === 'RÉGLAGES D’USINE';
    if (!factory && body.confirmation !== 'OPTIONS PAR DÉFAUT') throw new Error('Confirmation de la remise aux options par défaut manquante.');
    const kept = [];
    // L'envoi automatique ne se rallume que si rien ne l'interdit encore
    // (A2, « Reprise de l'envoi », la raison que lit aussi la page du bar).
    const autoBlocked = autoResumeBlocked();
    if (autoBlocked && !settings.auto) kept.push('auto');
    if (factory) {
      forgetBarOptions();
      appLog('Réglages d’usine remis : options par défaut du bar effacées.');
    }
    const defaults = barDefaults();
    await handlers['POST /api/staff/settings'](req, res, { ...defaults.settings, ...(autoBlocked ? {} : { auto: defaults.auto }),
      ...defaults.rotation, ...defaults.battle });
    if (settings.closingAt != null) { clearClosing('settings-reset'); sched.version++; }
    // Réglages de la file déjà remis : un échec d'écriture Spotify est
    // signalé sans annoncer une remise à zéro ratée.
    let spotifyError = null;
    try { spotify.setOptions({ ...defaults.spotify }); }
    catch (error) { spotifyError = error.message; kept.push('spotify'); }
    sched.note(`${factory ? 'Réglages d’usine remis : options par défaut du bar effacées' : 'Options remises par défaut'}` +
      `${kept.includes('auto') ? ` (envoi automatique laissé coupé : ${autoBlocked})` : ''}` +
      `${spotifyError ? `. Automatismes Spotify non remis : ${spotifyError}` : ''}.`, 'staff');
    return { ok: true, kept, ...(kept.includes('auto') ? { autoBlocked } : {}), ...(spotifyError ? { spotifyError } : {}) };
  },
  // Nom et logo du bar. Champ absent : inchangé ; logo null : retiré.
  'POST /api/staff/bar': async (req, res, body) => {
    barIdentity.save({ ...('name' in body ? { name: body.name } : {}), ...('logo' in body ? { logo: body.logo } : {}) });
    return { ok: true, bar: barIdentity.view() };
  },
  // « Prochain karaoké » : jours et heure, date et heure, en entier à chaque fois.
  'POST /api/staff/next-evening': async (req, res, body) => { nextEvening.save(body); return { ok: true, nextEvening: nextEvening.view() }; },
  // Lien de l'hébergeur en bas de « Ma table » : retiré ou remis par le bar.
  'POST /api/staff/client-link': async (req, res, body) => { clientLink.hide(body.hidden); return { ok: true }; },
  // Icônes du logo `logo`, dessinées par la page du bar.
  'POST /api/staff/bar/icons': async (req, res, body) => {
    barIdentity.saveIcons({ logo: body.logo, images: body.images });
    return { ok: true };
  },
  // « Enregistrer comme options par défaut » (Plus › Fin de soirée) : les
  // options de ce soir deviennent celles de chaque nouvelle soirée et de
  // « Remettre les options par défaut ». Toujours accepté, même sans écart.
  'POST /api/staff/settings-defaults': async (req, res, body) => {
    if (body.confirmation !== 'GARDER CES OPTIONS') throw new Error('Confirmation de l’enregistrement des options par défaut manquante.');
    const keys = saveBarOptions();
    appLog(`Options par défaut enregistrées : ${keys.length ? keys.join(', ') : 'les réglages d’usine'}.`);
    const plural = keys.length > 1 ? 's' : '';
    sched.note(keys.length ? `Options par défaut enregistrées : ${keys.length} réglage${plural} différent${plural} des réglages d’usine.`
      : 'Options par défaut enregistrées : les réglages d’usine.', 'staff');
    sched.version++;
    return { ok: true };
  },
  'POST /api/staff/table': async (req, res, body) => {
    const id = TableAccess.key(body.id);
    const existing = sched.table(id, false);
    if (id === 'Comptoir' && 'individual' in body && !body.individual) {
      throw new Error('Le groupe En solo garde ses tours individuels pendant toute la soirée.');
    }
    if (existing && 'individual' in body && existing.individual !== !!body.individual &&
        sched.tableSingers(id).length) {
      throw new Error('Le mode individuel ne peut pas changer après l’inscription de chanteurs. Crée un autre groupe.');
    }
    // 60 tables au plus, « En solo » compris (C2) : seule la création est
    // refusée, les places d'une table qui existe changent encore.
    if (!existing && sched.tables.size >= Scheduler.TABLE_LIMIT) {
      const e = new Error(`La limite de ${Scheduler.TABLE_LIMIT} tables est atteinte : marque partie une table qui n'est plus là (« Détails » → « Table partie »), puis réessaie.`);
      e.code = 'TABLE_LIMIT'; e.status = 409;
      throw e;
    }
    // « Table 7 » peut être le nom donné à une autre : jamais deux tables du
    // même nom sur la page du bar et chez les chanteurs.
    const sameName = existing ? null : sched.tableNamed(Scheduler.tableName(id));
    if (sameName) {
      throw Object.assign(new Error(`Une table s’appelle déjà « ${sameName.name} ».`), { code: 'TABLE_NAME', status: 409 });
    }
    const t = existing || sched.table(id);
    if (!access.get(t.id)) access.issue(t.id);
    if (body.headcount) sched.setHeadcount(t.id, body.headcount, 'staff');
    if ('individual' in body) t.individual = !!body.individual;
    seat(t);
    saveTables();
    return { ok: true };
  },
  // QR de table imprimés une seule fois : la liste (`names`, ou `count` tables
  // numérotées), puis un nouveau secret pour toutes. La soirée n'y gagne rien,
  // ni n'y perd : les tables ouvertes le restent.
  'POST /api/staff/lasting-qr': async (req, res, body) => {
    requireLastingEvenings();
    res.nightAlreadySaved = true;
    const first = !lastingQr.places();
    lastingQr.save({ names: body.names, count: body.count, places: body.places });
    // Première liste : une table encore vide au nombre d'usine (la 1 d'une
    // installation neuve) prend celui que le bar vient de choisir.
    const seated = first ? [...sched.tables.values()].filter(t => lastingQr.has(t.id) && t.headcount === FACTORY_PLACES && !sched.tableSingers(t.id).length) : [];
    for (const table of seated) table.headcount = usualPlaces();
    if (seated.length) { sched.version++; saveTables(); res.nightAlreadySaved = false; }
    const { count } = lastingQr.view();
    sched.note(count ? `QR à imprimer une seule fois : ${count} table${count > 1 ? 's' : ''} dans la liste.` : 'QR à imprimer une seule fois : liste vidée, ils ne marchent plus.', 'staff');
    return lastingQrView();
  },
  'POST /api/staff/lasting-qr/renew': async (req, res, body) => {
    if (body.confirmation !== 'RENOUVELER LES QR') throw new Error('Confirme le renouvellement des QR.');
    res.nightAlreadySaved = true;
    lastingQr.renew();
    sched.note('QR de table renouvelés : ceux déjà imprimés ne marchent plus.', 'staff');
    return lastingQrView();
  },
  'POST /api/staff/solo-invite': async (req, res, body) => {
    const t = sched.table(TableAccess.key(body.tableId || 'Comptoir'), false);
    if (!t?.individual || !access.get(t.id)) throw new Error('Groupe de personnes seules indisponible.');
    // « En solo » n'a pas de nombre de places : chaque QR individuel crée une place.
    const invitation = soloInvitations.issue(t.id);
    const url = `${access.url(phoneBase(), t.id)}?invitation=${invitation.token}`;
    let qr;
    try { qr = await QRCode.toDataURL(url, { margin: 1, errorCorrectionLevel: 'M' }); }
    catch (error) { soloInvitations.revoke(invitation.id); throw error; }
    // Remise à zéro pendant l'attente (A2, « Routes en attente ») : le QR
    // mènerait à une invitation qui n'existe plus.
    if (!soloInvitations.verify(invitation.token, t.id)) {
      throw Object.assign(new Error('Nouvelle soirée commencée : refais le QR individuel.'), { status: 409, code: 'NEW_EVENING' });
    }
    sched.note(`Le bar a préparé une invitation individuelle pour ${t.name}.`, 'staff');
    return { id: invitation.id, url, qr, expiresAt: invitation.expiresAt };
  },
  // Événement privé : allumer, couper (le QR imprimé reste pour le rallumer)
  // ou renouveler le QR. Le journal ne note que l'état, jamais le secret.
  'POST /api/staff/private-event': async (req, res, body) => {
    if ('enabled' in body && typeof body.enabled !== 'boolean') {
      throw new Error('L’événement privé est activé ou désactivé (oui ou non).');
    }
    const before = journalSettingsState();
    if (body.enabled === true && !privateEvent.enabled) {
      privateEvent.enable();
      sched.note('Événement privé activé : un seul QR pour tout le monde.', 'staff');
    } else if (body.enabled === false && privateEvent.enabled) {
      privateEvent.disable();
      sched.note('Événement privé coupé : son QR ne permet plus de s’inscrire.', 'staff');
    }
    if (body.rotate) {
      privateEvent.rotate();
      // Les places venues par l'ancien QR, encore sans prénom ni titre, partent
      // sans trace : leur page retombe sur « QR d'événement plus actif ».
      const dropped = [...sched.people.values()].filter(p => p.viaEvent && p.nameRequired && !sched.songsOf(p).length);
      dropped.forEach(dropPlaceholder);
      if (dropped.length) sched.version++;
      // Les personnes de l'ancien QR parties d'elles-mêmes libèrent leur fiche
      // (relecture finale fraîche, décision du gérant) : un script entrée,
      // prénom, un titre puis « Je pars » ne ferme plus le QR pour la soirée,
      // le plafond des fiches vaut pour chaque QR. Comme un départ marqué par
      // le bar (withdrawnBy « staff », sauvegardé), la fiche et son historique
      // restent. Couper puis rallumer le mode ne libère rien.
      let freed = 0;
      for (const p of sched.people.values()) {
        if (p.viaEvent && p.withdrawnAt && p.withdrawnBy === 'self') { p.withdrawnBy = 'staff'; freed++; }
      }
      sched.note(`Nouveau QR d’événement privé : l’ancien est refusé, les inscrits gardent leur accès.${freed ?
        ` Fiches libérées (parties d’elles-mêmes) : ${freed}.` : ''}`, 'staff');
    }
    journalSettings(before);
    return privateEventView();
  },
  // Écran de salle : accepter le code affiché, ouvrir ici, éteindre ou renouveler.
  'POST /api/staff/room-screen': async (req, res, body) => {
    if (body.action === 'link') {
      roomScreens.accept(body.code);
      sched.note('Écran de salle relié.', 'staff');
    } else if (body.action === 'open') {
      setScreenCookie(req, res, roomScreens.open(cookieValue(req, SCREEN_COOKIE)));
      sched.note('Écran de salle ouvert sur l’appareil du bar.', 'staff');
    } else if (body.action === 'off' || body.action === 'renew') {
      roomScreens.cut({ renew: body.action === 'renew' });
      sched.note(body.action === 'renew' ? 'Écrans de salle à relier de nouveau : leur ancien accès est coupé.' : 'Écrans de salle éteints.', 'staff');
    } else throw new Error('Geste inconnu pour l’écran de salle.');
    return { ok: true };
  },
  'POST /api/staff/solo-invite/revoke': async (req, res, body) => {
    if (!soloInvitations.revoke(String(body.id || ''))) throw new Error('Invitation inconnue ou déjà utilisée.');
    sched.note('Le bar a annulé une invitation individuelle.', 'staff');
    return { ok: true };
  },
  'POST /api/staff/table/rename': async (req, res, body) => {
    const t = sched.renameTable(TableAccess.key(body.tableId), body.name);
    saveTables(); syncAfterChange(); return { ok: true, table: { id: t.id, name: t.name } };
  },
  'POST /api/staff/tables-create': async (req, res, body) => {
    const n = Math.max(1, Math.min(60, parseInt(body.count, 10) || 10));
    // 60 tables au plus, « En solo » compris (C2) : les numéros qui manquent
    // ne sont créés que dans la place qui reste, « En solo » réservé.
    let room = Scheduler.TABLE_LIMIT - sched.tables.size - (sched.table('Comptoir', false) ? 0 : 1);
    for (let i = 1; i <= n; i++) {
      if (!sched.table(String(i), false)) { if (room <= 0) continue; room--; }
      const t = sched.table(String(i));
      if (!access.get(t.id)) access.issue(t.id);
      if (body.headcount) sched.setHeadcount(t.id, body.headcount, 'staff');
      seat(t);
    }
    const comptoir = sched.table('Comptoir');
    if (!access.get(comptoir.id)) access.issue(comptoir.id);
    sched.version++;
    saveTables();
    return { ok: true };
  },
  'POST /api/staff/table-left': async (req, res, body) => {
    const tableId = String(body.id);
    if (tableId === 'Comptoir') {
      throw new Error('Le groupe En solo reste disponible. Termine la soirée pour renouveler son QR.');
    }
    const people = sched.tableSingers(tableId);
    const ids = new Set(people.map(person => person.id));
    // Titres retirés au départ, comptés avant lui comme sur la tuile (C2).
    const counts = songCounts(people);
    // Invités de duos d'autres tables : le titre de l'auteur reste en solo.
    const { upcomingTracks, keptAsSolo } = keepSentDuosOfLeavers(ids);
    if (pending?.sel.ids.some(id => ids.has(id))) pending.cancelled = true;
    for (const tr of tracked) if (tr.startedAt) keepSungPhones(tr);
    sched.tableLeft(tableId);
    // Comme un départ (leavePerson) : leurs codes et liens de reprise meurent.
    for (const id of ids) personShareCodes.delete(id);
    soloInvitations.revokeTable(tableId);
    access.revoke(tableId);
    saveTables();
    removeLeaversTracks(upcomingTracks, ids);
    syncAfterChange();
    return { ok: true, removedFromKaraFun: upcomingTracks.length, pendingCancelled: !!pending?.cancelled,
      ...(keptAsSolo ? { keptAsSolo } : {}), songsDropped: counts.songCount + counts.sentCount };
  },
  'POST /api/staff/people/move': async (req, res, body) => movePeople(body),
  'POST /api/staff/tables-clear': async (req, res, body) => {
    if (body.confirmation !== 'SUPPRIMER TOUTES LES TABLES') {
      throw new Error('Confirme la remise à zéro de toutes les tables.');
    }
    return clearEvening();
  },
  'POST /api/staff/queue-clear': async (req, res, body) => {
    if (body.confirmation !== 'VIDER TOUTES LES CHANSONS') {
      throw new Error('Confirme le retrait de toutes les chansons en attente.');
    }
    return clearQueue();
  },
  'POST /api/staff/queue-clear-stop': async () => stopQueueClear(),
  'POST /api/staff/table-rotate': async (req, res, body) => {
    const t = sched.table(String(body.id), false);
    if (!t) throw new Error('Table inconnue.');
    access.issue(t.id); saveTables(); sched.note(`Nouveau QR pour ${t.name} : ancien lien désactivé`, 'staff');
    return { url: access.url(phoneBase(), t.id) };
  },
  'POST /api/staff/move': async (req, res, body) => {
    const provisional = pending?.sel || null;
    const excluded = provisional ? (provisional.consumedIds || provisional.ids) : [];
    const personId = String(body.personId || '');
    const toIndex = Number(body.toIndex);
    const priority = body.priority === true && toIndex === 0;
    const visible = sched.presenceView(excluded, provisional).filter(v => !v.future);
    // Titres déjà chargés dans KaraFun, pour les messages : sans eux si
    // KaraFun ne se lit plus (routeRead), le passage se déplace dans la file.
    // Le retrait d'un titre chargé (pullLoaded), lui, lit KaraFun pour décider.
    const nativeAhead = routeRead(() => analyze().upcoming.length, 0) + (pending ? 1 : 0);
    const from = visible.findIndex(v => v.ids[0] === personId);
    // « Faire passer X avant « titre chargé » ? » confirmé par le bar : rien
    // ne change si ce titre n'attend plus dans KaraFun (commencé entre-temps,
    // envoi en cours…). Le premier passage libre peut aussi passer avant lui.
    const pull = priority && body.pullLoaded === true ? priorityPullFor(visible[from], body.queueId) : null;
    if (priority && from === 0 && !pull) {
      throw new Error(nativeAhead ?
        `Ce titre est déjà le prochain passage libre. ${nativeAhead} titre${nativeAhead > 1 ? 's sont' : ' est'} déjà chargé${nativeAhead > 1 ? 's' : ''} dans KaraFun devant lui.` :
        'Ce titre est déjà le prochain passage libre.');
    }
    if (from >= 0 && from === toIndex && !pull) {
      return { ok: true, changed: false, message: 'Ce titre est déjà à cette place.' };
    }
    // Glissée parmi les passages déjà annoncés, la ligne se place juste après
    // eux (Scheduler#staffMove) : déjà là, rien ne change ni n'est noté
    // (relecture, passe 23).
    if (from >= 0 && toIndex > 0 && !pull && sched.staffMoveTarget(personId, toIndex, excluded, provisional) === from) {
      return { ok: true, changed: false, message: 'Ce titre est déjà juste après les passages déjà annoncés : seule « Priorité » passe devant eux.' };
    }
    const name = visible[from]?.name || sched.people.get(personId)?.name || 'ce chanteur';
    const passes = (visible[from]?.ids?.length || 1) > 1 ? 'passent' : 'passe'; // un duo : « Ana & Bob passent »
    // Le geste est noté avant sync() : un passage confirmé par KaraFun
    // pendant ce balayage fait avancer la ligne placée sans l'effacer. Il
    // reste annulable après tout autre changement de la file.
    const before = sched.manualOverrideState({ deferrals: true });
    if (pull) {
      // KaraFun refuse la commande : rien n'a changé, ni dans KaraFun ni dans la file.
      try { pullFromKaraFun(pull, 'priority', { forId: personId }); }
      catch (error) {
        throw new Error(`KaraFun n’a pas pu retirer « ${pull.sel.song.title} » (${String(error.message).replace(/[.!?\s]+$/, '')}) : rien n’a changé.`);
      }
    }
    // Place prise : une ligne glissée parmi les annonces gardées se place
    // juste après elles (Scheduler#staffMove, relecture, passe 22).
    const placed = sched.staffMove(personId, toIndex, excluded, provisional);
    // La priorité de ce geste (son heure d'annonce) : seule elle retient le
    // titre retiré ; une annonce plus ancienne le suivait dans KaraFun
    // (Scheduler#returnFromKaraFun, relecture, passe 17).
    if (pull && sched.reservedNext?.byStaff && sched.reservedNext.personId === personId) pull.pulled.forAt = sched.reservedNext.reservedAt;
    // Empreinte de KaraFun (annulation exacte) : sans elle, l'annulation
    // reprend l'ordre comme après un autre changement.
    const change = sched.recordManualChange({
      kind: priority ? 'priority' : 'move', personId, name,
      from: from + 1, to: placed + 1, before, native: routeRead(priorityNativeFingerprint, NATIVE_UNREAD),
    });
    // Le geste lui-même : annulé ou tombé, le titre retiré reprend la tête à
    // son retour (Scheduler#returnFromKaraFun).
    if (pull) pull.pulled.changeId = change.id;
    if (pull) {
      sched.note(`Le bar fait passer ${name} avant « ${pull.sel.song.title} » (${shownLabel(pull.sel)}) : ce titre sort de KaraFun et repasse juste après, sans perdre son tour`, 'staff');
    }
    syncAfterChange();
    journalEvent('staff.move', { personId, kind: priority ? 'priority' : 'move', from: from + 1, to: placed + 1, queue: visible.length,
      ...(pull ? { pulledEntryId: pull.sel.song.entryId || null } : {}) });
    if (pull) {
      return { ok: true, firstFreePosition: 1, pulled: { queueId: pull.queueId, title: pull.sel.song.title },
        message: `« ${pull.sel.song.title} » sort de KaraFun : ${name} ${passes} d’abord, « ${pull.sel.song.title} » juste après.` };
    }
    // Sans retrait, la priorité passe juste après notre titre déjà chargé.
    const head = priority && nativeAhead === 1 && !pending ? routeRead(() => analyze().upcoming[0]?.queueId) : null;
    const loaded = head != null ? tracked.find(tr => !tr.startedAt && !tr.pulled && !tr.cancelled &&
      String(tr.queueId) === String(head)) : null;
    return { ok: true, firstFreePosition: nativeAhead + 1,
      message: placed > toIndex ? `${name} ${passes} juste après les passages déjà annoncés : seule « Priorité » passe devant eux.` :
        loaded ? `${name} ${passes} juste après « ${loaded.sel.song.title} », déjà chargé dans KaraFun.` :
        priority && nativeAhead ?
        `Passage avancé à la première place libre, après ${nativeAhead} titre${nativeAhead > 1 ? 's' : ''} déjà chargé${nativeAhead > 1 ? 's' : ''} dans KaraFun.` : null };
  },
  'POST /api/staff/manual-change-undo': async (req, res, body) => {
    if (!body.id) throw new Error('Indique le changement manuel à annuler.');
    // Sans autre changement depuis le geste, l'ordre d'avant revient ; sinon
    // seule sa ligne retrouve le calcul, ou la place d'un geste plus ancien.
    const native = priorityNativeFingerprint();
    const exact = sched.canUndoManualChange(native);
    const change = sched.undoLastManualChange(String(body.id), native, { excludeIds: sendingIds(), busyIds: sendingSingers() });
    const older = sched.manualChanges.some(other => other.personId === change.personId);
    // Rendue parmi les passages déjà annoncés (sa place d'avant le geste,
    // Scheduler#_undoRebased, passes 22 à 26) : la réponse le dit.
    const kept = !exact && !older && sched.keptAgain(change);
    syncAfterChange();
    return { ok: true, exact, message: exact ? 'Dernier changement annulé ; ordre précédent retrouvé' : older ?
      `Dernier changement annulé : ${change.name} retrouve la place de son changement précédent` : kept ?
      `Dernier changement annulé : la file a changé depuis, ${change.name} retrouve sa place parmi les passages déjà annoncés` :
      `Dernier changement annulé : la file a changé depuis, ${change.name} retrouve sa place calculée` };
  },
  'POST /api/staff/priority-undo': async () => {
    if (sched.manualChanges.at(-1)?.kind !== 'priority') {
      throw new Error('La dernière intervention du bar n’est pas une priorité.');
    }
    sched.undoLastManualChange(null, priorityNativeFingerprint(), { excludeIds: sendingIds(), busyIds: sendingSingers() });
    syncAfterChange();
    return { ok: true };
  },
  'POST /api/staff/queue-recalculate': async () => {
    const count = sched.undoAllManualChanges(priorityNativeFingerprint(), { excludeIds: sendingIds(), busyIds: sendingSingers() });
    syncAfterChange();
    return { ok: true, undone: count };
  },
  'POST /api/staff/remove': async (req, res, body) => { sched.staffRemove(body.personId); syncAfterChange(); return { ok: true }; },
  'POST /api/staff/remove-many': async (req, res, body) => {
    const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
    const queueIds = Array.isArray(body.queueIds) ? body.queueIds.slice(0, 50).map(String) : [];
    if (!items.length && !queueIds.length) throw new Error('Coche au moins un titre à retirer.');
    // La scène, avant tout retrait : un titre de KaraFun n'est retiré que s'il
    // n'y est pas. KaraFun ne se lit plus (panne de la mise à jour,
    // routeRead) : ceux de la file partent quand même, ceux de KaraFun sont
    // signalés ignorés, à retirer dans KaraFun.
    const view = queueIds.length ? routeRead(analyze) : null;
    let removed = 0;
    const skipped = [], asked = [];
    for (const item of items) {
      const personId = String(item?.personId || '');
      const entryId = item?.entryId ? String(item.entryId) : null;
      if (pending && !pending.cancelled && pending.sel.ids[0] === personId &&
          (!entryId || pending.sel.song.entryId === entryId)) {
        skipped.push('titre en cours d’envoi à KaraFun');
        continue;
      }
      try { sched.staffRemoveEntry(personId, entryId); removed++; }
      catch (error) { skipped.push(error.message); }
    }
    for (const queueId of queueIds) {
      const tr = tracked.find(item => String(item.queueId) === queueId && !item.cancelled);
      if (!view) { skipped.push('état de KaraFun illisible : retire-le dans KaraFun'); continue; }
      if (!tr || isOnStage(tr, view.current)) { skipped.push('titre déjà sur scène ou absent de KaraFun'); continue; }
      if (!bridge) { skipped.push('KaraFun non connecté'); continue; }
      try { asked.push(bridge.remove(tr.queueId).then(answer => { if (answer.ok) journalPulled(tr); return answer; })); }
      catch (error) { skipped.push(error.message); }
    }
    syncAfterChange();
    // Titres de KaraFun : comptés une fois sortis de sa file.
    for (const answer of await Promise.all(asked)) {
      if (answer.ok) removed++;
      else skipped.push(answer.reason === 'refused' ? `KaraFun refuse : ${answer.why}` : answer.why);
    }
    return { ok: true, removed, skipped: skipped.length,
      message: `${removed} titre${removed > 1 ? 's' : ''} retiré${removed > 1 ? 's' : ''}${skipped.length ? ` ; ${skipped.length} ignoré${skipped.length > 1 ? 's' : ''} (${[...new Set(skipped)].join(', ')})` : ''}.` };
  },
  // Durée maximale (décision D9) : les titres trop longs déjà dans la file
  // restent jusqu'à ce geste du bar ; chaque personne est prévenue sur son
  // téléphone, l'invitée d'un duo aussi (au lieu de « … a annulé le duo »).
  // Les titres déjà dans KaraFun ou en cours d'envoi restent.
  'POST /api/staff/songs-too-long/remove': async () => {
    const limit = maxSongLimit();
    if (limit == null) throw new Error('Active d’abord « Limiter la durée des chansons ».');
    let removed = 0;
    const skipped = [];
    for (const { p, song, sec } of tooLongEntries()) {
      const partnerId = song.duet?.partnerId || null;
      try { sched.staffRemoveEntry(p.id, song.entryId, pid => pid !== partnerId); }
      catch (error) { skipped.push(error.message); continue; }
      removed++;
      const params = { title: song.title, length: minSec(sec), limit: minSec(limit) };
      sched.notify(p.id, 'tooLongRemoved', params);
      if (partnerId) sched.notify(partnerId, 'tooLongRemoved', { ...params, name: p.name });
    }
    journalEvent('songLength.removed', { count: removed, limitSec: limit });
    if (removed) sched.note(`Le bar a retiré ${removed} titre${removed > 1 ? 's' : ''} plus long${removed > 1 ? 's' : ''} que ${minSec(limit)} ; les personnes concernées sont prévenues.`, 'staff');
    syncAfterChange();
    return { ok: true, removed, skipped: skipped.length,
      message: `${removed} titre${removed > 1 ? 's' : ''} trop long${removed > 1 ? 's' : ''} retiré${removed > 1 ? 's' : ''}${skipped.length ? ` ; ${skipped.length} ignoré${skipped.length > 1 ? 's' : ''} (${[...new Set(skipped)].join(', ')})` : ''}.` };
  },
  // « Refaire l’ordre » ; avec des gestes du bar, « Annuler mon changement
  // et refaire l’ordre » : ils sont d'abord annulés comme par « Annuler tous les
  // changements manuels » (un « Pas prêt » levé par un déplacement, le
  // prochain annoncé d'avant une priorité reviennent), puis le calcul repart.
  // Sinon les deux « Annuler » du bar laissaient la file dans des états
  // différents (relecture, passe 8).
  'POST /api/staff/queue-optimize': async () => {
    const undone = sched.manualChanges.length;
    if (undone) sched.undoAllManualChanges(priorityNativeFingerprint(), { excludeIds: sendingIds(), busyIds: sendingSingers() });
    sched.forceReplan();
    journalEvent('staff.replan', { undone });
    syncAfterChange();
    return { ok: true, message: 'Ordre refait : chacun reprend sa place dans la file d’attente.' };
  },
  // Réglages d'un titre à venir (même déjà chargé dans KaraFun). Le titre en
  // cours se règle en direct : POST /api/staff/kf { action: 'pitch' | 'tempo' | 'track' }.
  'POST /api/staff/song/settings': async (req, res, body) => {
    const target = songSettingsTarget(body.entryId, 'Ce titre est sur scène : règle-le en direct.');
    const personId = body.personId == null ? '' : String(body.personId);
    if (personId && !target.ids.includes(personId)) {
      throw songSettingsError(`Ce titre n’est pas celui de ${sched.people.get(personId)?.name || 'cette personne'}.`, 'NOT_OWNER');
    }
    const values = normalizeSettings(songSettingsInput(body.settings, target), songRanges());
    return { ok: true, settings: values, applied: applySongSettings(target, values, { by: 'staff' }) };
  },
  // « Habitués », dans « Repères » : sa liste ne se lit qu'à la demande.
  'GET /api/staff/regulars': (req, res) => regularAct(res, regularsView),
  'GET /api/staff/regular': (req, res, u) => regularAct(res, () => sungSongs.card(regularRef(Object.fromEntries(u.searchParams)))),
  'POST /api/staff/regular/join': (req, res, body) => regularAct(res, () => sungSongs.join(regularRef(body.one), regularRef(body.other)), 'deux fiches réunies'),
  'POST /api/staff/regular/split': (req, res, body) => regularAct(res, () => sungSongs.split(regularRef({ id: body.id })), 'deux fiches séparées'),
  'POST /api/staff/regular/rename': (req, res, body) => regularAct(res, () => sungSongs.rename(regularRef(body), regularName(body.name)), 'un prénom corrigé'),
  'POST /api/staff/regular/erase': (req, res, body) => regularAct(res, () => sungSongs.discard(regularRef({ id: body.id }), Array.isArray(body.parts) ? body.parts : []), 'une fiche effacée'),
  'POST /api/staff/bonus': async (req, res, body) => {
    if (body.tableId != null && body.tableId !== '') sched.setTableBonus(TableAccess.key(body.tableId), body.level);
    else if (body.personId) sched.setPersonBonus(String(body.personId), body.level);
    else throw new Error('Choisis une table ou une personne.');
    syncAfterChange();
    return { ok: true };
  },
  'POST /api/staff/person/identify': async (req, res, body) => {
    const p = sched.setPrivateNote(body.personId, 'note' in body ? body.note : undefined);
    return { ok: true, personId: p.id };
  },
  'POST /api/staff/person/share': async (req, res, body) => {
    const p = sched.people.get(String(body.personId || ''));
    if (!p || p.withdrawnAt) throw new Error('Chanteur inconnu ou parti.');
    // Le QR mène directement à la reprise de cette personne ; le code sert
    // si le téléphone ne peut pas scanner (saisie après le QR de la table).
    return createPersonShareCode(p);
  },
  'POST /api/staff/person/leave': async (req, res, body) => {
    const p = sched.people.get(String(body.personId || ''));
    if (!p) throw new Error('Chanteur inconnu.');
    const placeholder = p.viaEvent && disposablePlaceholder(p);
    // La page du bar a confirmé « Retirer la place « Solo N » ? » sur l'état
    // qu'elle affichait : si l'invitée a donné son prénom entre-temps, rien
    // ne change. Sans ce drapeau (page d'avant la mise à jour) : comme avant.
    if (body.expectPlaceholder === true && !placeholder) {
      throw new Error('Cette place vient de recevoir un prénom : vérifie avant de la marquer partie.');
    }
    // Place « Solo N » du QR de l'événement, sans prénom ni titre : supprimée
    // sans trace, comme par /api/leave. Marquée partie, son navigateur
    // resterait lié à une fiche que le bar ne saurait pas réactiver ; il
    // rescanne le QR de l'événement et retrouve une nouvelle place.
    if (placeholder) {
      dropPlaceholder(p);
      sched.version++;
      syncAfterChange();
      return { ok: true, removedFromKaraFun: 0, pendingCancelled: false,
        message: `Place « ${p.name} » sans prénom retirée : s’il est encore là, il rescanne le QR de l’événement.` };
    }
    const counts = songCounts([p]);
    // Invitée d'un duo déjà chargé : le titre reste dans KaraFun, au nom de
    // son auteur seul.
    const { upcomingTracks, keptAsSolo } = keepSentDuosOfLeavers(new Set([p.id]));
    leavePerson(p, 'staff');
    if (pending?.sel.ids.includes(p.id)) pending.cancelled = true;
    removeLeaversTracks(upcomingTracks, new Set([p.id]));
    syncAfterChange();
    return { ok: true, removedFromKaraFun: upcomingTracks.length, pendingCancelled: !!pending?.cancelled,
      ...(keptAsSolo ? { keptAsSolo } : {}), songsDropped: counts.songCount + counts.sentCount };
  },
  // Bandeau X1 (A2) : « OK » et « Les garder » le ferment sur tous les
  // appareils, seulement s'il est celui que la page affichait.
  'POST /api/staff/auto-close/ack': async (req, res, body) => {
    shownBanner(body.at, { closed: 'Bandeau déjà fermé.', changed: 'Le bandeau a changé : rien n’a été fermé.' });
    delete settings.autoClose;
    return { ok: true };
  },
  // Guide « Premiers pas » : les deux réglages que KaraFun ne transmet pas,
  // confirmés dans le guide, valent la réponse au rappel de début de soirée.
  'POST /api/staff/first-steps': async (req, res, body) => {
    await firstSteps.act(body);
    const { checks } = firstSteps.view();
    if (body.action === 'check' && checks.pause && checks.qr) settings.startReminderDone = journal.startedAt;
    return { ok: true };
  },
  // Icône de la page du bar sur un téléphone : une clé qui marche encore après
  // un redémarrage. Mode serveur : celle du bar, qui reste la même.
  'POST /api/staff/phone-keep': async (req, res, body) => {
    if (!staffPhones) return { ok: true, key: STAFF_KEY };
    // Page ouverte avec la clé du jour, icône redemandée : la clé déjà donnée.
    const before = staffPhones.count(), key = staffPhones.keep(staffPhones.has(body.known) ? body.known : req.headers['x-staff-key']);
    if (staffPhones.count() !== before) sched.note('Un téléphone garde l’accès à la page du bar.', 'staff');
    return { ok: true, key };
  },
  'POST /api/staff/phone-forget': async () => {
    staffPhones?.forget();
    sched.note('Les téléphones du bar sont oubliés : ils devront scanner le QR de nouveau.', 'staff');
    return { ok: true };
  },
  // « C'est bon » du rappel de début de soirée : fermé sur tous les appareils,
  // seulement pour la soirée que la page affichait.
  'POST /api/staff/start-reminder/done': async (req, res, body) => {
    if (body.at !== journal.startedAt) {
      throw Object.assign(new Error('Nouvelle soirée commencée : le rappel reste affiché.'), { status: 409, code: 'NEW_EVENING' });
    }
    settings.startReminderDone = body.at;
    return { ok: true };
  },
  // La croix de « Tout est prêt » : pareil.
  'POST /api/staff/launch-reminder/done': async (req, res, body) => {
    if (body.at !== journal.startedAt) {
      throw Object.assign(new Error('Nouvelle soirée commencée : le rappel reste affiché.'), { status: 409, code: 'NEW_EVENING' });
    }
    settings.launchReminderDone = body.at;
    return { ok: true };
  },
  // « J'ai compris » du message sur les modes par tours retirés : plus jamais montré.
  'POST /api/staff/turns-notice/done': async () => {
    settings.turnsNotice = 'done';
    return { ok: true };
  },
  // « Retirer les personnes de la soirée précédente » (A2) : seulement les
  // personnes confirmées encore inactives depuis avant la coupure, par le
  // chemin de « Marquer parti » ; les autres sont gardées ou ignorées.
  'POST /api/staff/auto-close/leave-previous': async (req, res, body) => {
    const banner = shownBanner(body.at, { kind: 'split', closed: 'Bandeau déjà fermé : rien n’a été retiré.',
      changed: 'Le bandeau a changé : personne n’a été retiré.' });
    const ids = body.personIds;
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
      throw Object.assign(new Error('Requête invalide (personIds) : recharge la page du bar, puis refais le geste.'), { code: 'BAD_REQUEST' });
    }
    const still = new Set(previousPeople(banner.closedAt).map(row => row.id));
    const leavers = [], kept = [];
    let ignored = 0;
    for (const id of ids) {
      const p = sched.people.get(id);
      // Fiche « prénom à saisir » (QR individuel ouvert) : jamais d'avant la
      // coupure (previousPeople), ni une personne gardée.
      if (!p || p.withdrawnAt || p.nameRequired) ignored++;
      else if (still.has(id)) leavers.push(p);
      else kept.push(p.name);
    }
    let titles = 0;
    if (leavers.length) {
      const leaving = new Set(leavers.map(p => p.id));
      titles = leavers.reduce((n, p) => n + sched.songsOf(p).length, 0);
      const { upcomingTracks } = keepSentDuosOfLeavers(leaving);
      for (const p of leavers) leavePerson(p, 'staff', 'previous-evening');
      if (pending && !pending.cancelled && pending.sel.ids.some(id => leaving.has(id))) { pending.cancelled = true; titles++; }
      removeLeaversTracks(upcomingTracks, leaving);
      titles += upcomingTracks.length;
      syncAfterChange();
    }
    return { removed: leavers.length, titles, kept, ignored };
  },
  'POST /api/staff/stage-history/clear': async () => {
    const removed = sched.clearStageHistory([onStageEntryId()]);
    return { ok: true, removed };
  },
  // Demande d'un téléphone de gérer une personne de plus (requestPhoneRoom).
  'POST /api/staff/phone/grant': async (req, res, body) => answerPhoneRequest(body, true),
  'POST /api/staff/phone/refuse': async (req, res, body) => answerPhoneRequest(body, false),
  'POST /api/staff/person/present': async (req, res, body) => {
    const p = sched.people.get(String(body.personId || ''));
    if (!p) throw new Error('Personne introuvable.');
    // Page d'un autre appareil en retard : la personne a déjà été marquée
    // partie (ce qui ferme aussi l'alerte) ; le dire plutôt qu'un succès.
    const ref = sched.personRef(p);
    if (p.withdrawnAt) {
      return { ok: false, message: `« Parti » déjà noté pour ${ref} : ses titres ont été retirés. Si cette personne est là : « Réactiver » dans « Repères » les lui rend.` };
    }
    const dismissed = sched.dismissMaybeGone(p);
    if (dismissed) return { ok: true, message: dismissed };
    // Alerte déjà fermée (second appareil, page en retard, double appui) :
    // un passage déjà envoyé l'a peut-être fermée ; sinon, la même suite.
    const sent = liveReceipts().find(sel => sel.ids?.includes(p.id));
    if (sent) return { ok: true, message: `Alerte déjà fermée pour ${ref} : son passage « ${sent.song?.title || '?'} » est déjà dans KaraFun.` };
    return { ok: true, message: `Alerte déjà fermée pour ${ref}. ${sched.presenceFollowUp(p)}` };
  },
  'POST /api/staff/person/reactivate': async (req, res, body) => {
    const p = sched.people.get(String(body.personId || ''));
    if (!p || !p.withdrawnAt) throw new Error('Cette personne n’est pas marquée partie.');
    const t = sched.table(p.tableId, false);
    if (!t) throw new Error('La table n’est plus ouverte.');
    if (!tableRoom(t)) throw new Error('La table est pleine. Ajuste son effectif avant de réactiver cette personne.');
    revivePerson(p, 'staff');
    journalEvent('person.reactivated', { personId: p.id });
    const { songs: n } = returnedSongs(p), songs = n ? { songs: n } : {};
    // Sa clé personnelle est morte au départ : son téléphone retrouve ses
    // droits, mais une page perdue ne revient que par un QR de reprise.
    return p.soloKeyRevoked ? { ok: true, ...songs,
      message: `${p.name} revient. Son QR personnel ne sert plus : s’il a perdu sa page, donne-lui un QR de reprise.` } : { ok: true, ...songs };
  },
  // Heure de fermeture : à régler, décaler (« encore une chanson ! ») ou retirer.
  'POST /api/staff/closing': async (req, res, body) => {
    const closingBefore = settings.closingAt;
    if (body.clear) clearClosing();
    else if (body.extendMin !== undefined) {
      const minutes = Number(body.extendMin);
      if (closingAt() == null) throw new Error('Indique d’abord une heure de fermeture.');
      if (!Number.isInteger(minutes) || minutes === 0 || minutes < -60 || minutes > 180) {
        throw new Error('Décale la fermeture de -60 à +180 minutes.');
      }
      // Une fermeture déjà passée repart de maintenant.
      const base = minutes > 0 ? Math.max(settings.closingAt, Math.floor(Date.now() / 60000) * 60000) : settings.closingAt;
      settings.closingAt = base + minutes * 60000;
      sched.note(`Fermeture décalée à ${hhmm(settings.closingAt)}.`, 'staff');
    } else {
      settings.closingAt = nextClosing(body.time);
      sched.note(`Le bar ferme à ${hhmm(settings.closingAt)}.`, 'staff');
    }
    if (settings.closingAt != null) journalEvent('closing.set', { closingAt: settings.closingAt,
      deltaMin: Number.isFinite(closingBefore) ? Math.round((settings.closingAt - closingBefore) / 60000) : null });
    sched.version++;
    return { ok: true, closingAt: settings.closingAt };
  },
  // Adresse de connexion à Spotify : sa propre route, jamais choisie par un champ de la demande.
  'POST /api/staff/spotify/login': async req => ({ ok: true, url: spotify.authUrl(spotifyRedirect(req)) }),
  'POST /api/staff/spotify': async (req, res, body) => {
    const action = String(body.action || '');
    if (action === 'client') spotify.setClientId(body.clientId);
    else if (action === 'disconnect') spotify.disconnect();
    else if (action === 'device') { spotify.setDevice(body.deviceId, body.deviceName); await spotifyCheck(); }
    else if (action === 'options') spotify.setOptions({
      ...('autoResume' in body ? { autoResume: !!body.autoResume } : {}),
      ...('autoPause' in body ? { autoPause: !!body.autoPause } : {}),
      ...('resumeDelaySec' in body ? { resumeDelaySec: Number(body.resumeDelaySec) } : {}),
      ...('pauseLeadSec' in body ? { pauseLeadSec: Number(body.pauseLeadSec) } : {}) });
    else if (action === 'play' || action === 'pause') {
      // Choix du bar : l'automate ne le défait pas pendant ce silence ou ce
      // titre. Il vaut pour la scène vue au moment du geste (une période vaut
      // pour une scène, SpotifyAutomation) : un titre enchaîné sans scène
      // libre vue, que l'automate n'a pas encore vu, est celui du geste.
      // Attente de la Battle : le choix vaut pour elle, même fait juste après
      // la fin du titre d'avant, avant que l'automate l'ait vue ; hors Battle,
      // comme avant, pour la sorte de période que l'automate a vue. Pendant
      // une alerte « message illisible » (« blind »), c'est la période de la
      // scène vue au moment du geste : celle d'avant l'alerte, ou celle d'un
      // changement de scène vu pendant l'alerte (SpotifyAutomation). L'état
      // de KaraFun illisible (panne de la mise à jour, routeRead) : le choix
      // est noté quand même, pour la dernière période vue.
      const result = action === 'play' ? await spotify.resume() : await spotify.pause();
      const seen = routeRead(() => ({ karaoke: karaokeOutlook(), stage: spotifyStage() }));
      if (seen?.karaoke === 'battle' || seen?.karaoke === 'blind') spotifyAutomation.handled(seen.karaoke, seen.stage);
      else spotifyAutomation.handled(undefined, seen?.stage);
      journalEvent('spotify', { action: action === 'play' ? 'resume' : 'pause', result: String(result || ''), trigger: 'staff' });
      return { ok: true, result };
    }
    // « Vérifier Spotify » : liste des appareils, appareil repris, état du lecteur.
    else if (action === 'refresh') return { ok: true, health: await spotifyCheck() };
    else throw new Error('Action Spotify inconnue.');
    return { ok: true };
  },
  // Duo improvisé : noter le second chanteur, ou, avec `replace`, corriger
  // un duo déjà noté au bar (le précédent est d'abord annulé). Après la
  // chanson, `stageEntryId` désigne le passage dans les derniers passages.
  'POST /api/staff/duo-mark': async (req, res, body) => {
    const partnerId = String(body.partnerId || '');
    // Vérifié avant tout changement (un remplacement annule d'abord l'ancien duo).
    if (sched.people.get(partnerId)?.nameRequired) throw new Error('Cette personne n’a pas encore saisi son prénom.');
    const byEntry = body.stageEntryId != null && body.stageEntryId !== '';
    const target = byEntry ? staffDuoTarget(body) :
      staffDuoTarget({ queueId: body.queueId }, 'Choisis un passage solo encore visible dans KaraFun.');
    const { current } = analyze();
    // Titre suivi pas encore commencé (chargé ou en attente dans KaraFun) :
    // refusé, comme sur la page du bar qui n'envoie que le titre sur scène
    // (relecture finale fraîche). Noté avant son passage puis sauté, il
    // laissait le dernier passage de l'invitée au-delà du compteur des
    // passages.
    if (!byEntry && !target.tr.startedAt && !isOnStage(target.tr, current)) {
      throw new Error('Ce titre n’a pas encore commencé : note le duo pendant la chanson en cours.');
    }
    const record = staffDuoRecord(target);
    const holder = target.tr ? target.tr.sel : target.entry;
    if (body.replace && !record && holder.ids.length !== 1) throw new Error('Aucun duo noté par le bar sur ce passage.');
    if (!(body.replace && record) && (holder.ids.length !== 1 || (byEntry && !body.replace))) {
      throw new Error('Choisis un passage solo encore visible dans KaraFun.');
    }
    let previous = null, undoText = '';
    if (body.replace && record) {
      const late = staffDuoTooLate(record);
      if (late) throw new Error(late);
      const candidate = sched.people.get(partnerId), owner = sched.people.get(record.ownerId);
      if (candidate && partnerId === record.partnerId) throw new Error(`${candidate.name} est déjà noté sur ce duo.`);
      // Tout est vérifié avant d'annuler l'ancien duo : rien ne doit échouer à moitié.
      if (!candidate || candidate.withdrawnAt || partnerId === record.ownerId || !owner || owner.withdrawnAt) {
        throw new Error('Choisis un autre chanteur encore présent dans la salle.');
      }
      previous = sched.people.get(record.partnerId);
      undoText = undoStaffDuo(target, record);
    }
    const ownerId = holder.ids[0];
    // Ses titres déjà chargés dans KaraFun gardent le duo dans leur reçu : si
    // l'un est retiré sans être chanté, le duo compte toujours pour lui.
    const inFlight = tracked.filter(item => item !== target.tr && !item.startedAt && !item.cancelled &&
      !isOnStage(item, current) && item.sel.ids.includes(partnerId)).map(item => item.sel);
    // Chanson finie (plus suivie) : le duo est noté sur le titre du passage,
    // pour que le journal et les statistiques le rattachent au bon passage,
    // et l'invité compté au tour de ce passage (relevé par recordStage).
    const sel = target.tr ? target.tr.sel : { song: { entryId: target.entry?.entryId || null }, turn: target.entry?.turn };
    const partner = sched.staffCountPartner(ownerId, partnerId, sel, inFlight);
    const mark = sel.staffDuo;
    mark.kindBefore = holder.kind || 'solo';
    if (target.tr) {
      mark.labelBefore = target.tr.sel.label;
      target.tr.sel.ids.push(partner.id);
      target.tr.sel.names.push(partner.name);
      target.tr.sel.kind = 'duo';
      target.tr.sel.label = sched.passageLabel(target.tr.sel.ids);
    }
    if (target.entry) {
      sched.setStagePeople(target.entry, [...target.entry.ids, partner.id], 'duo');
      target.entry.staffDuo = mark;
      if (target.entry.sung) settleSung(target.entry.sung, target.entry.ids);
    }
    // Le partenaire du duo improvisé vient de monter sur scène : son propre
    // titre déjà chargé dans KaraFun ne doit pas passer juste après. Il est
    // retiré de KaraFun et reprend sa place dans la file, qui le fait passer
    // plus tard selon l'espacement habituel.
    // KaraFun refuse de le retirer (un de ses réglages) : il y reste, et le bar le sait.
    const barred = bridge?.queueRefusal?.();
    let moved = 0, kept = 0;
    mark.pulled = [];
    // Seuls ses propres titres : un duo d'une autre personne où il est invité
    // garde sa place.
    for (const item of tracked) {
      if (item === target.tr || item.cancelled || item.pulled || item.absent || item.startedAt ||
          isOnStage(item, current) || item.sel.ids[0] !== partner.id) continue;
      if (barred) { kept++; continue; }
      try {
        pullFromKaraFun(item, 'duo'); moved++;
        mark.pulled.push({ entryId: item.sel.song?.entryId || null, title: item.sel.song?.title || '' });
      } catch (error) { sched.note(`Titre de ${partner.name} à retirer de KaraFun : ${error.message}`, 'error'); }
    }
    if (pending && !pending.cancelled && pending.sel.ids[0] === partner.id) {
      if (barred) kept++;
      else {
        pending.pullOnAck = 'duo'; moved++;
        mark.pulled.push({ entryId: pending.sel.song?.entryId || null, title: pending.sel.song?.title || '' });
      }
    }
    if (previous) {
      sched._event?.('duo.improvisedReplaced', { ownerId, partnerId: partner.id, previousPartnerId: previous.id, entryId: mark.entryId });
    }
    syncAfterChange();
    // Pendant l'alerte d'un message illisible ou d'un conflit de nom, le
    // retrait attend sa fin (pullFromKaraFun) : le bar le sait.
    const movedText = kept ? ` Le titre suivant de ${partner.name} reste dans KaraFun, qui refuse de le retirer : ${barred.why}. ${barred.fix}` :
      !moved ? '' : commandsHeld() ?
      ` Le titre suivant de ${partner.name} quittera KaraFun à la fin de l’alerte : ${partner.name} chantera plus tard.` :
      ` Le titre suivant de ${partner.name} sort de KaraFun : ${partner.name} chantera plus tard.`;
    return { ok: true, moved, message: previous ?
      `Duo corrigé : ${partner.name} chante avec ${sched.people.get(ownerId)?.name || 'le chanteur'} à la place de ${previous.name}.${undoText}${movedText}` :
      movedText ? `Duo noté.${movedText}` : 'Duo comptabilisé' };
  },
  // Duo improvisé noté par erreur : le chanteur reprend son solo, l'invité
  // retrouve son tour et, si possible, son titre retiré de KaraFun.
  'POST /api/staff/duo-unmark': async (req, res, body) => {
    const target = staffDuoTarget(body);
    const record = staffDuoRecord(target);
    if (!record) throw new Error('Aucun duo noté par le bar sur ce passage.');
    const late = staffDuoTooLate(record);
    if (late) throw new Error(late);
    const owner = sched.people.get(record.ownerId), partner = sched.people.get(record.partnerId);
    const text = undoStaffDuo(target, record);
    sched._event?.('duo.improvisedCancelled', { ownerId: record.ownerId, partnerId: record.partnerId, entryId: record.entryId });
    syncAfterChange();
    return { ok: true, message: `Duo avec ${partner?.name || 'ce chanteur'} annulé : ${owner?.name || 'le chanteur'} chante seul ce titre.${text}` };
  },
  'POST /api/staff/battle/launch': async (req, res, body) => {
    const [song] = certifiedBattleSongs([body.song]);
    const battle = battleVote.staffLaunch({ song });
    syncAfterChange();
    return { ok: true, battle };
  },
  'POST /api/staff/battle/close': async () => {
    const battle = battleVote.closeNow();
    syncAfterChange();
    return { ok: true, battle };
  },
  // Le bar autorise une nouvelle proposition sans attendre la fin de la pause.
  'POST /api/staff/battle/reset-cooldown': async () => {
    const battle = battleVote.endCooldownNow();
    sched.note('Le bar autorise une nouvelle Battle dès maintenant.', 'battle');
    syncAfterChange();
    return { ok: true, battle };
  },
  'POST /api/staff/battle/resolve': async (req, res, body) => {
    const battle = body.outcome === 'finished' ? battleVote.finishManual() :
      battleVote.resolve({ outcome: body.outcome });
    return { ok: true, battle };
  },
  'POST /api/staff/reconcile-pending': async () => {
    if (!recoveredPending) throw new Error('Aucun envoi interrompu à vérifier.');
    if (!bridge?.ready) throw new Error('Attends la reconnexion à KaraFun pour vérifier sa file.');
    // File de KaraFun illisible : l'envoi n'y serait pas retrouvé et partirait
    // une seconde fois.
    if (bridge.queueUnreadable) {
      throw new Error('La file de KaraFun est illisible : cet envoi n’est pas vérifiable. Vérifie la file dans KaraFun, puis réessaie quand l’alerte KaraFun aura disparu.');
    }
    if (bridge.permissions?.addToQueue === false) throw new Error('Donne d’abord au compte FileKaraoke le droit d’ajouter des titres.');
    syncAfterChange();
    if (pending) {
      const { inspectRecoveredPending } = require('./night-state');
      const result = inspectRecoveredPending(pending, bridge.queue);
      if (result.state === 'ambiguous') throw new Error('Plusieurs titres correspondants dans KaraFun : retire le doublon manuellement avant de reprendre.');
      if (result.state === 'found') throw new Error('Un titre correspondant est encore en cours de rapprochement. Réessaie dans un instant.');
      pending = null;
    }
    recoveredPending = false;
    // Autre raison encore là (A2, « Reprise de l'envoi ») : l'envoi reste coupé.
    const blocked = autoResumeBlocked();
    if (!blocked) {
      setAuto(true);
      sched.note('Envoi interrompu vérifié par le bar ; envoi automatique repris.', 'staff');
    } else sched.note(`Envoi interrompu vérifié par le bar ; envoi automatique laissé coupé : ${blocked}.`, 'staff');
    journalEvent('staff.reconciled', { auto: !blocked });
    syncAfterChange();
    return { ok: true };
  },
  'POST /api/staff/kf': async (req, res, body) => {
    if (!bridge) throw new Error('KaraFun non connecté');
    if (body.action === 'play') {
      // Avant toute pause de Spotify : « Lecture » serait refusée, la salle
      // resterait sans musique.
      if (bridge.awaitingName) throw new Error(nameRefusal(bridge.username));
      const status = battleVote.automation?.status;
      if (status === 'after') {
        if (afterBattleStarting) {
          await afterBattleStarting;
          // Alerte arrivée pendant la coupure de Spotify : refusé comme le premier appui.
          if (battleVote.automation?.status === 'after' && bridge.unreadable) {
            throw new Error('Un message de KaraFun est illisible : lance le titre suivant depuis KaraFun.');
          }
          return { ok: true };
        }
        if (!bridge.ready) throw new Error('KaraFun est déconnecté. Reconnecte-le avant de reprendre après la Battle.');
        // Message de KaraFun illisible : la reprise attend une vue lisible
        // (syncBattle) ; Spotify serait coupé sans que rien ne parte. Le bar
        // lance le titre suivant dans KaraFun.
        if (bridge.unreadable) throw new Error('Un message de KaraFun est illisible : lance le titre suivant depuis KaraFun.');
        const upcoming = analyze().upcoming;
        const nextNative = !!upcoming[0] && !isBattleItem(upcoming[0]);
        const nextPending = !!pending && !pending.cancelled && !recoveredPending;
        const nextLocal = nextPending || sched.readyView().some(turn => !turn.future && turn.song);
        if (!nextNative && !nextLocal) {
          throw new Error('Aucun titre suivant. Ajoute d’abord une chanson, puis lance la reprise.');
        }
        if (nextNative ? allowanceHoldsHead(analyze()) : !nextPending && songRoom() <= 0) throw new Error(allowanceRefusal());
        if (!nextNative && !nextPending && !settings.auto) {
          throw new Error('Active l’envoi automatique à KaraFun avant de lancer le titre suivant.');
        }
        if (!nextNative && !nextPending && (recoveredPending || bridge.permissions?.addToQueue === false)) {
          throw new Error('KaraFun ne peut pas recevoir ce titre. Vérifie l’envoi interrompu et ses droits avant de reprendre.');
        }
        // Spotify a repris pendant l'attente : coupé d'abord, puis le court
        // silence, comme avant tout lancement. Un second appui pendant ce
        // temps attend ce premier, qui lance seul. Titre lancé dans KaraFun
        // entre-temps : la file a déjà repris.
        const pausing = pauseSpotifyBeforeStart();
        if (pausing) {
          afterBattleStarting = pausing;
          try { await pausing; } finally { afterBattleStarting = null; }
        }
        if (battleVote.automation?.status !== 'after') return { ok: true };
        // Alerte arrivée pendant la coupure de Spotify : refusé comme avant
        // elle, sans reprise que syncBattle lancerait seule à sa fin.
        if (bridge.unreadable) throw new Error('Un message de KaraFun est illisible : lance le titre suivant depuis KaraFun.');
        battleVote.updateAutomation('resuming');
        sched.note('Le bar lance manuellement le premier titre après la Battle.', 'battle');
        syncAfterChange();
      } else if (['queued', 'manual', 'failed'].includes(status) && !(bridge.ready && songBeforeBattle(analyze()))) {
        // Lancer la Battle depuis cette page, comme depuis KaraFun : le titre
        // Battle doit être le prochain et rien ne doit être en lecture. Un
        // titre normal devant elle se lance (ou reprend) comme hors Battle.
        if (!bridge.ready) throw new Error('KaraFun est déconnecté. Reconnecte-le avant de lancer la Battle.');
        const { current, upcoming } = analyze();
        if (current && isBattleItem(current)) throw new Error('La Battle est déjà en cours.');
        if (current) throw new Error('Un titre est en cours : la Battle pourra être lancée à sa fin.');
        if (battleStarting()) throw new Error('La Battle démarre dans KaraFun : le titre suivant attendra sa fin.');
        if (!upcoming[0] || !isBattleItem(upcoming[0])) {
          throw new Error('La Battle n’est pas le prochain titre dans KaraFun. Vérifie sa file.');
        }
        await playKaraFun();
        sched.note('Le bar lance la Battle depuis la page du bar.', 'battle');
      } else if (status === 'sending') {
        throw new Error('KaraFun n’a pas encore confirmé la Battle. Réessaie dans un instant.');
      } else if (status === 'playing') {
        throw new Error('La Battle est déjà en cours.');
      } else {
        if (bridge.ready && songRoom() <= 0) {
          const { current, upcoming } = analyze();
          if (!current && !upcoming.length && !pending) throw new Error(allowanceRefusal());
        }
        await playKaraFun();
        journalEvent('staff.play', {});
        releaseAutoPlay();
      }
    }
    else if (body.action === 'next') { bridge.next(); journalEvent('staff.next', {}); }
    else if (body.action === 'restart') startRestart();
    else if (body.action === 'reconnect') {
      if (!CODE) throw new Error('Pas de code KaraFun : saisis d’abord le code affiché dans KaraFun.');
      return connectionAnswer(connectKaraFun(CODE, { byBar: true }));
    }
    else if (body.action === 'new-name') { bridge.forceNewName(); sched._event?.('karafun.renamed', {}); }
    else if (body.action === 'dismiss-notice') bridge.dismissIdentityNotice?.();
    else if (body.action === 'absent') {
      const tr = tracked.find(x => x.queueId === body.queueId && !x.startedAt);
      if (!tr) throw new Error('Cette chanson a déjà commencé ou n\'est pas de la file');
      const asked = bridge.remove(tr.queueId);
      // Noté avant la réponse : le titre sorti de KaraFun revient aussitôt à la
      // personne (sync). Sans réponse claire, il lui reviendra s'il sort plus tard.
      tr.absent = true;
      const answer = await asked;
      if (answer.reason === 'refused') {
        tr.absent = false;
        sched.note(`« ${tr.sel.song.title} » (${tr.sel.label}) reste dans KaraFun, qui refuse de le retirer : ${answer.why}.`, 'error');
      } else journalEvent('staff.absent', { queueId: tr.queueId, entryId: tr.sel.song.entryId || null, ids: tr.sel.ids });
      if (!answer.ok) throw new Error(answer.message);
    } else if (body.action === 'remove') {
      const tr = tracked.find(x => String(x.queueId) === String(body.queueId) && !x.startedAt && !x.cancelled);
      const answer = await bridge.remove(body.queueId);
      if (!answer.ok) throw new Error(answer.message);
      if (tr) journalPulled(tr);
    }
    else if (body.action === 'test-add') {
      if (songRoom() <= 0) throw new Error(allowanceRefusal());
      bridge.add(body.songId, TEST_SINGER);
      if (songAllowance.limited()) testsSent.push(Date.now());
    }
    else if (['pitch', 'tempo', 'track'].includes(body.action)) return liveSongSetting(body);
    else throw new Error('Action inconnue');
    setTimeout(safeSync, 300);
    return { ok: true };
  },
};

// Traite un geste accepté par le routeur, puis enregistre la soirée. Rend la
// réponse du traitement, ou lève son erreur.
async function runAction(p, h, req, res, body, me) {
  let out;
  const mutation = p !== '/api/staff/update';
  if (mutation) activeMutations++;
  // Traitement dans l'état de sa requête : une panne de la mise à jour
  // avec KaraFun après le geste n'en fait pas une erreur (syncAfterChange).
  const request = { finished: false };
  try {
    // Toute action peut ajouter ou nommer une personne : un vote Battle
    // ouvert l'accueille aussitôt, même si l'action échoue ensuite.
    try { out = await routeRequest.run(request, () => h(req, res, body, me)); }
    finally {
      request.finished = true;
      // Une écriture impossible ne doit ni masquer l'erreur de l'action, ni
      // faire échouer une action réussie : le vote réessaiera.
      try { syncBattleElectorate(); }
      catch (error) { appLog(`Électorat Battle non mis à jour : ${error.message}`); }
    }
    // Seule une action acceptée compte comme activité (une action refusée
    // a levé son erreur avant d'arriver ici), y compris pendant une panne
    // de la mise à jour avec KaraFun (syncAfterChange).
    creditActivity(body);
    if (p !== '/api/table/person/claim' && !res.nightAlreadySaved) saveNight({ required: true });
    return out;
  } finally { if (mutation) activeMutations--; }
}
const FORBIDDEN = new Set(['TABLE_ACCESS', 'PERSON_ACCESS', 'PERSON_LEFT', 'SOLO_DEVICE_USED', 'SOLO_DEVICE_ACCESS', 'SOLO_INVITATION', 'SOLO_KEY_REVOKED',
  'PRIVATE_EVENT', 'PRIVATE_EVENT_FULL', 'FOLLOW_REFUSED', 'SUNG_LINK_SITE', 'KEY_REFUSED', 'KEY_UNKNOWN']);
const errorStatus = e => FORBIDDEN.has(e.code) ? 403 : [409, 503].includes(e.status) ? e.status : 400;

const server = http.createServer(async (req, res) => {
  // Cible de requête que URL ne sait pas lire (//x:99999/, http://[), deux
  // ports, sans clé : 400. Levée hors du try, l'exception deviendrait un rejet
  // non géré qui arrêterait la file.
  let u;
  try { u = new URL(req.url, 'http://x'); }
  catch (_) { return send(res, 400, 'Requête invalide', 'text/plain; charset=utf-8'); }
  const p = u.pathname;
  try {
    const assistMode = assistHeader(req);
    if (assistMode !== null) return await assistRequest(req, res, u, assistMode);
    // Sonde de vie (deux modes) : deux ports, toute adresse, aucun secret.
    if (p === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) return send(res, 200, 'ok', 'text/plain; charset=utf-8');
    if (p === '/api/ecran' || p.startsWith('/api/ecran/')) return await screenRequest(req, res, p);
    if (req.method === 'GET') {
      if (p === '/' ) {
        if (authenticatedStaffEntry(req)) return redirectStaffEntry(res);
        // Boucle locale du PC avec un autre Host : le bar a tapé une autre adresse.
        if (loopbackPeer(req) && !isLocal(req)) {
          return send(res, 403, `Adresse refusée : sur ce PC, ouvre la page du bar par http://localhost:${PORT}/. Depuis un autre appareil, ` +
            'scanne le QR de « Plus » → « Accès et QR » → « Accès du bar depuis un téléphone ».', 'text/plain; charset=utf-8');
        }
        if (!isLocal(req) || req.socket.localPort === PUBLIC_PORT) return send(res, 403, 'Scanne le QR code de ta table.', 'text/plain; charset=utf-8');
        return send(res, 302, '', 'text/plain; charset=utf-8', { Location: `/staff?key=${STAFF_KEY}` });
      }
      // Sonde de disponibilité (deux modes) : port du bar seulement, sans clé.
      if (p === '/readyz') {
        if (req.socket.localPort === PUBLIC_PORT) return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
        const state = readiness();
        return send(res, state.ok ? 200 : 503, state);
      }
      let m = /^\/t\/([^/]+)\/([A-Za-z0-9_-]{22})\/?$/.exec(p);
      if (m) {
        // Lien périmé : refusé, mais avec la même page, qui le dit, ou qui suit
        // une personne que le bar a déplacée depuis cette table fermée.
        let code = 200;
        try { tableByAccess(decodeURIComponent(m[1]), m[2]); }
        catch (error) { if (error.code !== 'TABLE_ACCESS') throw error; code = 403; }
        return sendFile(res, 'client.html', 'text/html; charset=utf-8', code);
      }
      // QR imprimé une seule fois : la page demande elle-même l'accès du soir.
      if (/^\/q\/[^/]+\/[A-Za-z0-9_-]{22}\/?$/.test(p)) return sendFile(res, 'table.html', 'text/html; charset=utf-8');
      // Lien personnel de « Déjà chantées » : une page vide de tout, le secret reste derrière « # ».
      if (p === '/deja-chantees') return sendFile(res, 'deja-chantees.html', 'text/html; charset=utf-8');
      if (/^\/[tq]\/[^/]+\/?$/.test(p)) return send(res, 403, 'Scanne le QR code de ta table.', 'text/plain; charset=utf-8');
      if (p === '/staff') {
        if (!u.searchParams.has('key') && !isStaff(req, u) && authenticatedStaffEntry(req)) return redirectStaffEntry(res);
        if (!staffPageAllowed(req, u)) return send(res, 403, STAFF_PAGE_REFUSED, 'text/plain; charset=utf-8');
        return sendFile(res, 'staff.html', 'text/html; charset=utf-8');
      }
      if (p === '/print') { if (!isStaff(req, u)) return send(res, 403, STAFF_PAGE_REFUSED, 'text/plain; charset=utf-8'); return sendFile(res, 'print.html', 'text/html; charset=utf-8'); }
      if (p === '/affiche') { if (!isStaff(req, u)) return send(res, 403, STAFF_PAGE_REFUSED, 'text/plain; charset=utf-8'); return sendFile(res, 'affiche.html', 'text/html; charset=utf-8'); }
      // Écran de salle : une page sans secret, qui montre un code tant que le bar ne l'a pas acceptée.
      if (p === '/ecran' || p === '/ecran/') return sendFile(res, 'ecran.html', 'text/html; charset=utf-8');
      // Lecture de KaraFun par la page du bar : là seulement où le serveur la demande (browserPages).
      if (p === `/${KARAFUN_READER}` && SERVER && !DEMO && req.socket.localPort !== PUBLIC_PORT) return sendFile(res, KARAFUN_READER, 'text/html; charset=utf-8');
      if (p === '/page-errors.js' && report) return sendFile(res, 'page-errors.js', JAVASCRIPT);
      if (Object.hasOwn(OPEN_FILES, p)) return sendFile(res, p.slice(1), OPEN_FILES[p]);
      if (Object.hasOwn(QR_READER, p)) return sendFile(res, require.resolve(QR_READER[p]), JAVASCRIPT);
      if (isBarImage(p)) return sendBarImage(res, p);
      if (p === '/api/state') {
        const me = sched.person(u.searchParams.get('token') || '');
        if (me && !u.searchParams.has('table')) {
          requireSoloControl(req, me);
          // Page cachée (« 0 ») : aucun signe de vie, ni affiché ni au journal.
          // Soirée du 10 octobre : des téléphones restés ouverts en arrière-plan
          // ont compté des présences jusqu'au lendemain midi.
          if (req.headers['x-page-visible'] !== '0') { touchSeen(me); noteSeen(me); }
          const view = publicState(me, me.tableId, new Set([me.id]));
          // Même règle que la lecture par table : seule la place sans prénom
          // dont ce navigateur est le téléphone actuel laisse la reprise ouverte.
          if (view.recoveryPeople && !me.withdrawnAt && !ownDisposablePlaceholder(req, me)) {
            view.recoveryPeople = view.recoveryPeople.filter(person => person.id === me.id);
          }
          view.managedIds = [me.id];
          return send(res, 200, view);
        }
        const presented = [...u.searchParams.getAll('token'), ...pageTokens(req)].slice(0, 40);
        // Personnes déplacées par le bar depuis cette table (C3), calculées
        // avant le contrôle d'accès : une source fermée, ou reprise sous le
        // même numéro, répond seulement { relocated, tableClosed: true }.
        // Une source ouverte demande son accès, et « En solo » le téléphone
        // actuel de la personne. Aucun secret dans la réponse.
        const tableParam = u.searchParams.get('table');
        const movedHere = [...new Set(presented.map(token => movedFromTable(token, tableParam, req)).filter(Boolean))];
        const closedMoves = movedHere.filter(person => !movedSourceOpen(person, tableParam));
        const relocatedView = list => list.map(person => ({ personId: person.id, name: person.name, table: movedTarget(person) }));
        if (closedMoves.length) return send(res, 200, { relocated: relocatedView(closedMoves), tableClosed: true });
        let t;
        try { t = tableByAccess(tableParam, u.searchParams.get('access')); }
        catch (error) { error.place = devicePlace(req, res); error.next = nextEvening.at({ late: true }); throw error; }
        if (t.id === firstSteps.trialTable()) trialOpened = t.id;
        // Lien venu d'un autre navigateur de ce téléphone : avant de lire qui
        // est géré d'ici, en plus de ceux que cette page présente déjà.
        const linked = u.searchParams.has('suite') ? openPhoneLink(req, res, u.searchParams.get('suite')) : null;
        const soloOwner = t.individual ? soloDeviceOwner(req) : null;
        const bare = linked?.names || (!presented.length && !['invitation', 'reprise', 'evenement'].some(name => u.searchParams.has(name)));
        const restored = bare ? devicePeople(req, t) : [];
        const owned = [...new Set([...restored, ...presented.map(token => sched.person(token))
          .filter(person => person && person.tableId === t.id && (!t.individual || person.id === soloOwner?.id))])];
        const view = publicState(owned[0] || null, t.id, new Set(owned.map(person => person.id)));
        if (restored.length) view.restored = restored.map(person => ({ id: person.id, token: person.token }));
        const place = bare && !restored.length ? devicePlace(req, res) : null;
        if (place) view.place = place;
        if (linked) view.phoneLink = linked;
        const relocated = movedHere.filter(person => !t.individual || currentSoloDevice(req, person));
        if (relocated.length) view.relocated = relocatedView(relocated);
        if (t.individual) view.soloInvitationReady = !!soloInvitations.verify(u.searchParams.get('invitation'), t.id);
        if (u.searchParams.has('reprise')) {
          const target = transferPerson(u.searchParams.get('reprise'));
          // Déplacée par le bar depuis la création du lien (C3) : la page dit
          // où elle est, au lieu d'un lien « déjà servi ».
          view.transferOffer = target?.tableId === t.id ? { personId: target.id, name: target.name,
            expiresAt: personShareCodes.get(target.id)?.linkExpiresAt || null }
            : target?.movedFrom?.tableId === t.id ? { moved: true, name: target.name, table: movedTarget(target) } : { invalid: true };
        }
        if (t.individual && soloOwner && !soloOwner.withdrawnAt && !ownDisposablePlaceholder(req, soloOwner)) {
          view.recoveryPeople = (view.recoveryPeople || []).filter(person => person.id === soloOwner.id);
        }
        view.managedIds = [...new Set(owned.map(person => person.id))];
        const folded = presented.map(token => foldedTokens.get(token)).filter(Boolean);
        if (folded.length) view.folded = [...new Set(folded)];
        if (!t.individual) view.phone = phoneView(req);
        const gone = goneHere(req, t, presented);
        if (gone.length) view.gone = gone.map(person => ({ id: person.id, name: person.name, ...(person.withdrawnBy === 'self' ? { self: true } : {}) }));
        // « Déjà chantées » : un nombre, gardé en mémoire ; la liste se lit à part.
        const sung = sungSongs.count(cookieHash(req, DEVICE_COOKIE));
        if (sung) view.sung = sung;
        if (sungSongs.enabled()) view.keeps = sungSongs.keeps(cookieHash(req, DEVICE_COOKIE));
        const known = knownView(req, owned, t);
        if (known) view.known = known;
        const direct = directView(req, t, owned), who = direct ? whoArrives(req, t) : null;
        if (direct) view.direct = direct;
        const phoneHash = cookieHash(req, DEVICE_COOKIE), came = owned.find(person => arrivalOpen(person, phoneHash));
        if (came) view.arrived = { person: came.id, name: came.name, ...(arrivals.get(came.id).from ? { moved: true } : {}) };
        if (view.keeps && !view.sung && !DEMO && owned.some(person => person.homePhone === phoneHash) && sungSongs.listsOf(phoneHash).length) view.keptName = true;
        // Inconnu ce soir, mais ce téléphone a déjà sa liste : son prénom, déjà écrit.
        const usual = who?.p ? who.p.name : view.keeps && !lentPhones.has(phoneHash) && !owned.some(person => !person.nameRequired) ? sungSongs.nameOf(phoneHash) : '';
        if (usual) view.usualName = usual;
        // Activité : sauf une page cachée (« 0 » ; la page continue d'interroger
        // en arrière-plan), pour toutes les personnes gérées par ce téléphone.
        // Sans en-tête : page gardée en cache d'avant la mise à jour, comptée.
        const visible = req.headers['x-page-visible'] !== '0';
        if (visible) for (const person of owned) { touchSeen(person); noteSeen(person); }
        const alerts = alertsHeader(req.headers['x-alerts']);
        const notified = alerts && phoneAlerts.poll(alerts, { table: t.id, access: u.searchParams.get('access'), visible,
          people: Object.fromEntries(owned.map(person => [person.id, tokenDigest(person.token)])), state: view });
        if (typeof notified === 'boolean') view.alerts = notified;
        return send(res, 200, view);
      }
      if (['/stats', '/api/staff/stats', '/api/staff/stats/evenings', '/api/staff/stats/songs', '/api/staff/stats/export'].includes(p)) {
        return statsRoute(p, u, req, res);
      }
      if (p === '/api/staff/state') { if (!isStaff(req, u)) return send(res, 403, { error: 'Réservé au bar' }); return send(res, 200, staffState(req)); }
      if (p === '/api/song/notice') {
        const table = tableByAccess(u.searchParams.get('table'), u.searchParams.get('access'));
        const song = { songId: Number(u.searchParams.get('songId')) || null,
          title: String(u.searchParams.get('title') || '').slice(0, 100),
          artist: String(u.searchParams.get('artist') || '').slice(0, 80) };
        if (!song.songId && !song.title) return send(res, 400, { error: 'Titre manquant.' });
        return send(res, 200, { notice: repeatNotice(song, table.id) });
      }
      if (p === '/api/lyrics') {
        const who = isStaff(req, u) ? 'bar' : tableByAccess(u.searchParams.get('table'), u.searchParams.get('access')).id;
        if (!lyricsAllowed(who)) return send(res, 429, { error: 'Trop de demandes de paroles : réessaie dans une minute.' });
        const title = String(u.searchParams.get('title') || '').trim().slice(0, 100);
        if (!title) return send(res, 400, { error: 'Titre manquant.' });
        const found = await lyrics.find({ songId: Number(u.searchParams.get('songId')) || null, title,
          artist: String(u.searchParams.get('artist') || '').trim().slice(0, 80) });
        return send(res, 200, { lines: found.lines, url: found.url, exact: found.exact, unavailable: !!found.unavailable });
      }
      if (p === '/spotify/callback') {
        // Retour de la connexion Spotify (spotifyRedirect). Mode PC : navigateur de ce PC seulement. Mode serveur : port du bar, par le relais HTTPS ou un tunnel SSH ; protégé par le seul state PKCE (usage unique, 10 min).
        if (SERVER) { if (req.socket.localPort === PUBLIC_PORT) return send(res, 403, 'Réservé au bar', 'text/plain; charset=utf-8'); }
        else if (!isLocal(req)) return send(res, 403, 'Connecte Spotify depuis le PC du bar.', 'text/plain; charset=utf-8');
        if (serverUpdate.isBusy()) return send(res, 503, 'Mise à jour en cours. Actualise cette page dans quelques instants pour terminer la connexion Spotify.',
          'text/plain; charset=utf-8', { 'Retry-After': '10' });
        activeMutations++;
        try {
        let message = 'Spotify est connecté. Choisis l’appareil qui joue la musique dans la page du bar.';
        try {
          if (u.searchParams.get('error')) throw new Error('Connexion Spotify annulée : relance-la depuis la page du bar.');
          await spotify.finishAuth({ code: u.searchParams.get('code'), state: u.searchParams.get('state') });
          sched.note('Spotify connecté à la file karaoké.', 'staff');
        } catch (error) { message = error.message; }
        // Jamais la clé du bar dans cette page (deux modes). En mode PC, son lien « / »
        // redirige toute requête jugée locale vers /staff?key=<clé> : un relais HTTPS
        // branché sur PORT obtient encore la clé par là, cette page seule ne l'en protège pas.
        const back = SERVER ? '/staff' : '/';
        return send(res, 200, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Spotify</title><body style="font-family:system-ui;padding:24px"><p>${message.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</p><p><a href="${back}">Revenir à la page du bar</a></p></body>`, 'text/html; charset=utf-8');
        } finally { activeMutations--; }
      }
      if (p === '/api/duo/partners') {
        const table = tableByAccess(u.searchParams.get('table'), u.searchParams.get('access'));
        // Duos déjà prévus avec chaque personne comme invitée : la page prévient
        // que le plafond de passages peut faire attendre un nouveau duo.
        const guestDuos = new Map();
        for (const owner of sched.people.values()) for (const item of sched.songsOf(owner)) {
          if (item.duet?.partnerId) guestDuos.set(item.duet.partnerId, (guestDuos.get(item.duet.partnerId) || 0) + 1);
        }
        // Un soliste est proposé sous son seul prénom : son groupe n'est pas une table.
        return send(res, 200, [...sched.people.values()].filter(person => !person.withdrawnAt && !person.nameRequired)
          .map(person => ({ id: person.id, name: person.name, tableId: person.tableId,
            ...(sched.table(person.tableId, false)?.individual ? { table: '', individual: true } :
              { table: sched.table(person.tableId, false)?.name || person.tableId }),
            sameTable: person.tableId === table.id, guestDuos: guestDuos.get(person.id) || 0 })));
      }
      if (p === '/api/search') {
        const reader = catalogReader(req, u);
        const q = String(u.searchParams.get('q') || '').trim();
        if (q.length < 2) return send(res, 200, []);
        if (!bridge) return send(res, 503, { error: 'KaraFun non connecté' });
        try {
          // Remis à vide par KaraFun lui-même, pas par une réponse gardée en mémoire.
          return send(res, 200, await readCatalog(reader, `search:${q.toLowerCase()}`, catalogTtl(15000, SEARCH_SHARED_MS),
            () => bridge.search(q).then(songs => { searchFailure = ''; return rememberBattleSongs(songs); })));
        } catch (e) {
          if (catalogBusy(res, e)) return;
          // Une ligne par panne, pas une par lettre tapée sur chaque téléphone.
          if (searchFailure !== e.message) appLog(`Recherche KaraFun : échec (${e.message}).`);
          searchFailure = e.message;
          return send(res, 502, { error: 'La recherche KaraFun ne répond pas pour le moment. Réessaie dans un instant.' });
        }
      }
      if (p === '/api/catalog/categories' || p === '/api/catalog/highlights' || p === '/api/catalog/songs') {
        const reader = catalogReader(req, u);
        try {
          const c = catalog();
          if (p.endsWith('/categories')) {
            const type = u.searchParams.get('type');
            const categories = await readCatalog(reader, `categories:${type}`, catalogTtl(120000, LIST_SHARED_MS), () => c.categories(type));
            return send(res, 200, (Array.isArray(categories) ? categories : []).map(cat => ({ ...cat, img: coverUrl(cat?.img) })));
          }
          if (p.endsWith('/highlights')) {
            const type = u.searchParams.get('type');
            return send(res, 200, await readCatalog(reader, `highlights:${type}`, catalogTtl(60000, LIST_SHARED_MS),
              () => c.highlights(type).then(rememberBattleSongs)));
          }
          const filter = u.searchParams.get('filter');
          const offset = Number(u.searchParams.get('offset') || 0);
          const page = await readCatalog(reader, `songs:${filter}:${offset}`, catalogTtl(60000, LIST_SHARED_MS), () => c.songs(filter, offset));
          rememberBattleSongs(page.songs);
          return send(res, 200, page);
        } catch (e) { if (catalogBusy(res, e)) return; return send(res, 502, { error: catalogPhoneError(e) }); }
      }
      m = /^\/photo\/([a-f0-9]+)$/.exec(p);
      if (m) { const pp = sched.people.get(m[1]); if (!pp || !pp.photo) return send(res, 404, ''); return send(res, 200, pp.photo.buf, pp.photo.type, { 'Cache-Control': 'max-age=60' }); }
      if (p === '/qr/staff.svg') {
        if (!isStaff(req, u)) return send(res, 403, 'Réservé au bar', 'text/plain; charset=utf-8');
        // « #telephone » : la page y propose son icône, une fois.
        const target = `${staffBase()}/staff?key=${STAFF_KEY}#telephone`;
        const svg = await QRCode.toString(target, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        return send(res, 200, svg, 'image/svg+xml');
      }
      if (p === '/api/staff/lasting-qr') return isStaff(req, u) ? send(res, 200, lastingQrView()) : send(res, 403, { error: 'Réservé au bar' });
      m = /^\/qr-fixe\/([^/]+)\.svg$/.exec(p);
      if (m) {
        if (!isStaff(req, u)) return send(res, 403, 'Réservé au bar', 'text/plain; charset=utf-8');
        const route = lastingQr.path(decodeURIComponent(m[1]));
        if (!route) return send(res, 404, 'QR inconnu', 'text/plain; charset=utf-8');
        const svg = await QRCode.toString(phoneBase() + route, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        return send(res, 200, svg, 'image/svg+xml');
      }
      // QR de l'événement privé, hors de /qr/<table>.svg (une table peut
      // s'appeler « evenement »). Réservé au bar, seulement mode allumé.
      if (p === '/qr-evenement.svg') {
        if (!isStaff(req, u)) return send(res, 403, 'Réservé au bar', 'text/plain; charset=utf-8');
        const { url } = privateEventView();
        if (!url) return send(res, 404, 'QR inconnu', 'text/plain; charset=utf-8');
        const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        return send(res, 200, svg, 'image/svg+xml');
      }
      m = /^\/qr\/([^/]+)\.svg$/.exec(p);
      if (m) {
        if (!isStaff(req, u)) return send(res, 403, 'Réservé au bar', 'text/plain; charset=utf-8');
        const id = decodeURIComponent(m[1]);
        if (!sched.table(id, false) || !access.get(id)) return send(res, 404, 'QR inconnu', 'text/plain; charset=utf-8');
        const target = access.url(phoneBase(), id);
        const svg = await QRCode.toString(target, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        return send(res, 200, svg, 'image/svg+xml');
      }
      // Réglages et état du bar ; route absente en mode PC.
      if (p === '/api/staff/report' && report) return isStaff(req, u) ? send(res, 200, staffReport()) : send(res, 403, { error: 'Réservé au bar' });
      // « Voir ce qui part » : le dernier rapport envoyé par le suivi à distance, mot pour mot.
      if (p === '/api/staff/suivi/dernier' && remoteWatch) {
        if (!isStaff(req, u)) return send(res, 403, { error: 'Réservé au bar' });
        const sent = remoteWatch.lastSent();
        return sent ? send(res, 200, sent, 'application/json; charset=utf-8') : send(res, 404, { error: 'Rien n’est encore parti.' });
      }
      // Une soirée sans nom ni titre, pour l'hébergeur ; route absente ailleurs.
      if (p === '/api/staff/evening-record' && hosted.enabled) {
        if (!isStaff(req, u)) return send(res, 403, { error: 'Réservé au bar' });
        const record = staffEveningRecord(u.searchParams.get('id') || '');
        return record ? send(res, 200, record) : send(res, 404, { error: 'Soirée introuvable' });
      }
      // Où en est le guide « Premiers pas », pour l'hébergeur (docs/MODE-HEBERGE.md).
      if (p === '/api/staff/first-steps') {
        if (!isStaff(req, u)) return send(res, 403, { error: 'Réservé au bar' });
        return send(res, 200, { ...firstSteps.progress(), karafun: bridge?.ready ? 'connected' : anyCodeAnswered ? 'lost' : 'never' });
      }
      if (p === '/api/staff/regulars' || p === '/api/staff/regular') {
        if (!isStaff(req, u)) return send(res, 403, { error: 'Réservé au bar' });
        return send(res, 200, await handlers[`GET ${p}`](req, res, u));
      }
      // Routes GET des téléphones déclarées avec les autres (traductions vérifiées).
      const tableGet = p.startsWith('/api/table/') && handlers[`GET ${p}`];
      if (tableGet) return send(res, 200, await tableGet(req, res, u));
      return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
    }
    if (req.method === 'POST') {
      if (p === '/internal/shutdown') {
        // Mode serveur : l'arrêt passe par le signal du système, cette route n'existe pas.
        if (SERVER) return send(res, 404, { error: 'Introuvable' });
        if (!isLocal(req) || req.socket.localPort === PUBLIC_PORT || req.headers['x-helper-stop'] !== STOP_KEY) return send(res, 403, { error: 'Arrêt réservé à ce PC.' });
        send(res, 200, { ok: true }); setTimeout(() => stopHelper('stop'), 150); return;
      }
      if (p === '/api/page-error' && report) return await pageError(req, res);
      const key = `POST ${p}`;
      const h = handlers[key];
      if (!h) return send(res, 404, { error: 'Introuvable' });
      if (p.startsWith('/api/staff/') && !isStaff(req, u)) return send(res, 403, { error: 'Réservé au bar' });
      const body = await readBody(req);
      // Contrôle après readBody (qui attend le réseau) : une autre requête
      // peut avoir accepté une mise à jour entre-temps. Les lectures restent disponibles.
      if (p !== '/api/staff/update' && serverUpdate.isBusy()) {
        return send(res, 503, { error: 'Mise à jour en cours. Réessaie dans quelques instants.', code: 'SERVER_UPDATING' },
          undefined, { 'Retry-After': '10' });
      }
      let me = null;
      if (!p.startsWith('/api/staff/') && p !== '/api/join' && !p.startsWith('/api/table/')) {
        me = sched.person(body.token || '');
        if (!me) return send(res, 401, { error: 'Session inconnue : inscris-toi à nouveau.', code: 'NO_SESSION' });
        if (me.withdrawnAt) throw personLeftError(me);
        requireSoloControl(req, me);
        claimActivity(body, me);
      }
      // Routes qui créent ou rattachent une personne : pas encore de téléphone associé.
      // `follow` (C3) fait son propre contrôle : une source fermée a son QR
      // révoqué, et « En solo » ne retrouve plus un soliste parti à une table.
      // « Déjà chantées » tient au téléphone, pas à une table : son témoin, ou le secret du lien.
      if (p.startsWith('/api/table/') && !['/api/table/person', '/api/table/person/claim', '/api/table/person/return',
        '/api/table/solo/open', '/api/table/enter', '/api/table/scan', '/api/table/person/follow',
        '/api/table/phone/request', '/api/table/phone/request/cancel', '/api/table/phone/link',
        '/api/table/sung/remove', '/api/table/sung/forget', '/api/table/sung/look', '/api/table/sung/link',
        '/api/table/sung/split', '/api/table/sung/keep', '/api/table/known/look', '/api/table/known/find', '/api/table/known/back'].includes(p)) {
        // Téléphone d'une personne déplacée depuis cette table (C3) : le refus
        // dit où elle est. Source fermée ou reprise sous le même numéro : avec
        // le jeton seul, avant le contrôle d'accès.
        const moved = movedFromTable(body.token, body.table, req);
        if (moved && !movedSourceOpen(moved, body.table)) throw personMovedError(moved);
        const table = tableByAccess(body.table, body.access);
        if (moved && (!table.individual || currentSoloDevice(req, moved))) throw personMovedError(moved);
        if (table.individual) {
          const owner = soloDeviceOwner(req);
          if (!owner || owner.id !== String(body.personId || '')) throw soloDeviceError('SOLO_DEVICE_ACCESS');
        }
      }
      const out = await runAction(p, h, req, res, body, me);
      if (report && !automaticPost(p, body)) report.active();
      return send(res, 200, out || { ok: true });
    }
    send(res, 405, 'Méthode non gérée', 'text/plain');
  } catch (e) {
    if (isInternal(e)) noteBug(fromError(e));
    // Trop d'inscriptions ou de faux QR dans la minute : 429 et le délai avant un essai utile.
    if (e.code === 'PRIVATE_EVENT_BUSY' || e.code === 'TABLE_SCAN_BUSY') {
      return send(res, 429, { error: e.message, code: e.code }, undefined, { 'Retry-After': String(Math.max(1, e.retryAfter || 1)) });
    }
    send(res, errorStatus(e), { error: e.message, code: e.code || null,
      ...(typeof e.recoverable === 'boolean' ? { recoverable: e.recoverable } : {}), ...(e.place ? { place: e.place } : {}), ...(e.bar ? { bar: e.bar } : {}), ...(e.next ? { next: e.next } : {}), ...(e.finished ? { finished: true } : {}), ...(e.gone ? { gone: e.gone } : {}), ...(e.me ? { me: true } : {}) });
  }
});
// Point d'entrée réservé au tunnel HTTPS (mode serveur : au relais HTTPS des
// clients). Lié à la boucle locale (mode serveur : KARAOKE_PUBLIC_BIND) et
// privé de tous les droits du bar, même si le proxy vient de 127.0.0.1.
const publicServer = http.createServer(server.listeners('request')[0]);
// Mode serveur : connexions gardées plus longtemps que le keepalive (50 s) du
// relais HTTPS, pour qu'il ne réutilise jamais une connexion que Node ferme.
if (SERVER) {
  for (const listener of [server, publicServer]) {
    listener.keepAliveTimeout = 65000;
    listener.headersTimeout = 66000;
  }
}

// ------------------------------------------------------------------ démarrage
// Les transitions de la connexion vont au journal du serveur ; le code de
// télécommande n'y paraît que masqué (deux derniers chiffres). Les pages de
// KaraFun lues dans l'heure (sans code ni URL) sont gardées dans data/ pour
// qu'un redémarrage de la file ne remette pas leur compteur à zéro.
// `appMode` : textes du pont (diagnostics, limite de KaraFun) selon le mode.
function karafunBridgeOptions() {
  return { logDir: LOG_DIR, bases: DEMO ? [fake.base] : undefined, log: appLog,
    identityFile: DEMO ? null : path.join(STORE, 'data', 'karafun-login.json'),
    budgetFile: DEMO ? null : path.join(STORE, 'data', 'karafun-pages.json'),
    // Hébergeur : lectures permises à ce bar, et lien de la session gardé pour un redémarrage.
    ...(hosted.enabled && !DEMO ? { hostPages: () => hosted.karafunPages(), linkFile: path.join(STORE, 'data', 'karafun-link.json') } : {}),
    // Serveur : une page du bar peut lire KaraFun à sa place. Sur le PC du bar, même adresse : inutile.
    ...(SERVER && !DEMO ? { browserPages: true } : {}),
    lockOwner: DEMO ? null : { port: PORT }, appMode: SERVER ? 'server' : 'pc' };
}

// Port du bar déjà pris (en démo, celui du faux KaraFun) : une autre fenêtre
// sur le PC, une autre instance sur le serveur.
function portInUseMessage(port = PORT) {
  return SERVER ? `Le port ${port} est déjà utilisé : une autre instance de la file tourne peut-être déjà sur ce serveur.` :
    `Le port ${port} est déjà utilisé : le programme tourne peut-être déjà dans une autre fenêtre.`;
}
function logPortInUse(port) {
  appLog(portInUseMessage(port));
  // Deux démos côte à côte : depuis les sources seulement, rien à choisir avec un kit publié.
  if (DEMO && !BUILD.builtAt) appLog('Pour une démo de plus : node server.js --demo --port <port>.');
}

function karafunBridge() {
  if (!bridge) {
    bridge = new KaraFunBridge(karafunBridgeOptions());
    wireBridge(bridge);
  }
  return bridge;
}

// Lâche KaraFun, sans toucher à la file : `by` vaut 'bar' ou 'host'.
function releaseKaraFun(by) {
  if (karafunReleased !== 'bar') karafunReleased = by; // le choix du bar l'emporte
  alertReconnect = false;
  // Le bar a pu se servir de KaraFun entre-temps : ses titres, vus au retour,
  // ne sont pas des ajouts d'invités (noteForeignSongs).
  seenQueueIds = null;
  forgetSeenKaraFun();
  bridge?.disconnect();
  if (by === 'bar') bridge?.forgetLink?.();
  journalEvent('karafun.released', { by });
  sched.note(by === 'host' ? 'Soirée fermée : KaraFun déconnecté, la file est gardée.' : 'KaraFun déconnecté par le bar : la file est gardée.', 'staff');
  appLog(`KaraFun déconnecté (${by === 'host' ? 'soirée fermée chez l’hébergeur' : 'par le bar'}).`);
  rememberCode();
}

// Mode hébergé : la soirée qui se ferme lâche KaraFun, l'accès qui rouvre le
// reprend. Sans soirée ouverte avant (premiers pas, préparation), rien ne change.
function followHostEvening() {
  if (!hosted.enabled) return;
  const { open, evening } = hosted.access();
  const missed = !hostFollowed; // fermée pendant que l'application était arrêtée : au dernier geste
  hostFollowed = true;
  if (evening && !hostEvening) { hostEvening = true; rememberCode(); }
  if (open === false && hostEvening) {
    hostEvening = false;
    hostClosedAt = (missed && report?.lastAt()) || Date.now();
    if (CODE && !karafunReleased) releaseKaraFun('host');
    else rememberCode();
  } else if (open === true && karafunReleased === 'host') connectKaraFun();
}

// Au démarrage : KaraFun repris avec le code retenu, sauf s'il a été lâché.
function startKaraFun() {
  shielded('Soirée de l’hébergeur non suivie', followHostEvening);
  if (!CODE || bridge?.code) return;
  if (!karafunReleased) { connectKaraFun(); return; }
  karafunBridge().hold(CODE);
  appLog('KaraFun reste déconnecté, comme avant le redémarrage : « Reconnecter » sur la page du bar le reprend.');
}

// `byBar` : le bar vient de cliquer (KaraFunBridge#connect).
function connectKaraFun(code = CODE, { byBar = false } = {}) {
  if (!code) { appLog('Pas de code KaraFun : saisis-le sur la page du bar.'); return 'no-code'; }
  // Fin de soirée vérifiée avant toute connexion (A2) : la file de la veille
  // ne repart pas vers KaraFun ; une exception est rattrapée par sa garde.
  if (!DEMO) checkEveningEnd(Date.now(), 'connectKaraFun');
  karafunBridge();
  karafunReleased = null;
  // Pendant l'alerte d'un message de KaraFun illisible, le même code rouvre
  // la connexion (KaraFunBridge#connect) : l'alerte continue pour Spotify
  // jusqu'à la vue de KaraFun (alertReconnect). Un autre code : un autre
  // KaraFun, déconnecté d'ici là.
  const sameCode = bridge.code === String(code).replace(/\D/g, '');
  const fromAlert = sameCode && !!bridge.connectionState?.().canReconnect;
  const result = bridge.connect(code, { byBar });
  if (!sameCode) alertReconnect = false;
  else if (fromAlert && result === 'started') alertReconnect = true;
  // Budget de l'heure épuisé et connexion prête : le pont garde son code
  // (faute de frappe probable). Le code retenu suit toujours le pont.
  const previous = CODE;
  CODE = String(bridge.code || code).replace(/\D/g, '');
  if (CODE !== previous) codeAnswered = false;
  restoreKaraFunDefaults();
  rememberCode();
  appLog(result === 'kept' ? `KaraFun (code ${maskCode(code)}) : connexion en cours ou prête, gardée.` :
    result?.ok === false ? `KaraFun (code ${maskCode(code)}) : clic sans nouvel essai. ${result.message}` :
    `Connexion à KaraFun (code ${maskCode(code)})...`);
  return result;
}

// Réponse de « Connecter » et « Reconnecter » pour la page du bar. KaraFun
// limite les essais ou budget de l'heure épuisé : { ok: false, message },
// affiché en erreur par la page du bar, sans relire la page de KaraFun.
function connectionAnswer(result) {
  setTimeout(safeSync, 300);
  if (result?.ok === false) return { ok: false, kept: false, message: result.message };
  return result === 'kept' ?
    { ok: true, kept: true, message: 'KaraFun est déjà connecté ou en train de se connecter : connexion gardée.' } :
    { ok: true, kept: false };
}

// Lignes de démarrage du mode serveur ([] en mode PC) : adresses, fuseau,
// empreinte de la clé du bar, jamais la clé ni un lien qui la porte.
function serverStartupLines(zone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (!SERVER) return [];
  return ['',
    `=== File karaoké ${BUILD.version}${BUILD.commit ? ` (${BUILD.commit})` : ''} ===`,
    'Mode                           : serveur',
    `Adresse des clients (QR)       : ${SERVER.publicUrl}  (port ${PUBLIC_PORT} sur ${SERVER.publicBind})`,
    `Adresse de la page du bar      : ${SERVER.staffUrl}  (port ${PORT} sur ${SERVER.bind})`,
    `Fuseau horaire                 : ${zone}`,
    ...(zone === 'UTC' || zone === 'Etc/UTC' ?
      ['Attention : fuseau horaire UTC. L’heure de fermeture et les heures du journal seront décalées : fixe TZ=Europe/Paris.'] : []),
    `Clé du bar                     : empreinte ${staffKeyFingerprint(STAFF_KEY)} (${STAFF_KEY_INFO.source})`,
    'Lien du bar                    : node server.js --print-staff-url',
    SERVER.clientIpHeader ? `Adresse des téléphones         : en-tête ${SERVER.clientIpHeader} des proxys ${SERVER.trustedProxiesText}` :
      'Adresse des téléphones         : adresse de la connexion (KARAOKE_CLIENT_IP_HEADER non fixée)',
    ''];
}

// Mode serveur : avertissement quand data/tables.json gardait une autre adresse
// pour les QR (ceux déjà imprimés ne mènent pas ici), sinon null. Lu avant que
// ensureSoloGroup() réécrive le fichier avec KARAOKE_PUBLIC_URL : l'écart ne se
// voit alors qu'une fois, même si le démarrage échoue ensuite (logBaseUrlWarning).
// Tant que le fichier n'est pas réécrit (démarrage refusé avant, ou « Comptoir »
// table ordinaire d'une ancienne soirée, que ensureSoloGroup() laisse), il revient.
function printedBaseUrlWarning() {
  if (!SERVER || DEMO) return null;
  let data;
  try { data = JSON.parse(fs.readFileSync(TABLE_FILE, 'utf8')); } catch (_) { return null; }
  let old;
  try { old = normalizeBaseUrl(data?.baseUrl); } catch (_) { old = String(data.baseUrl).slice(0, 200); }
  if (old === SERVER.publicUrl) return null;
  if (old === null) {
    return 'Attention : data/tables.json n’indiquait aucune adresse publique (QR du Wi-Fi local). ' +
      `Les QR déjà imprimés ne mènent pas à ce serveur. Nouveaux QR créés pour ${SERVER.publicUrl}.`;
  }
  return `Attention : data/tables.json indiquait ${old} pour les QR. ` +
    `Les QR déjà imprimés avec cette adresse ne mènent pas à ce serveur. Nouveaux QR créés pour ${SERVER.publicUrl}.`;
}
// Avertissement lu par main() et pas encore écrit : après les lignes de
// démarrage, ou juste avant de sortir si le démarrage échoue, car le fichier
// peut déjà être réécrit (l'ancienne adresse ne resterait alors nulle part).
let pendingBaseUrlWarning = null;
function logBaseUrlWarning() {
  if (pendingBaseUrlWarning) appLog(pendingBaseUrlWarning);
  pendingBaseUrlWarning = null;
}

// Réparation des soirées (A4, « Coupure ») : KARAOKE_REPAIR, valable dans les
// deux modes et hors de SERVER_VARIABLES. Lue rognée, sans tenir compte de la
// casse : off coupe ; toute autre valeur non vide coupe aussi, par prudence,
// avec un avertissement (la valeur reçue, coupée à 20 caractères) ; vide ou
// absente, la réparation est active. Rend l'état et la ligne que startNight()
// écrit à chaque démarrage.
function repairSwitch(env = process.env) {
  const value = String(env.KARAOKE_REPAIR ?? '').trim();
  if (!value) return { enabled: true, line: 'Réparation des soirées : active.' };
  if (value.toLowerCase() === 'off') {
    return { enabled: false, line: 'Réparation des soirées : coupée (KARAOKE_REPAIR=off). La remise à zéro du matin reste. ' +
      'Pour la rallumer, retire KARAOKE_REPAIR (DEPLOIEMENT-SERVEUR §18, « Couper la réparation »).' };
  }
  return { enabled: false, line: `Réparation des soirées : coupée par prudence, KARAOKE_REPAIR="${[...value].slice(0, 20).join('')}" non reconnue ` +
    '(attendu : off). Corrige la valeur, ou retire-la pour rallumer la réparation (DEPLOIEMENT-SERVEUR §18, « Couper la réparation »).' };
}

// Résultat de la réparation de la soirée en cours faite par ce démarrage
// (journal.repair, A4), null sans soirée à réparer. Gardé pour la
// vérification de démarrage, le bandeau du découpage et repairFailed (A2 et
// A3, second commit du jalon 1) : { status: 'split', current: true,
// previous: { id, cut, summary } } quand la soirée en cours a été découpée ;
// en échec (retry, failed), `current` dit si l'échec est celui de la soirée
// en cours (failedEveningOpen), sinon celui d'une soirée déjà close. La passe
// des soirées closes ne la refait jamais : un essai par démarrage.
let startupRepair = null;
const REPAIR_FAILED = new Set(['retry', 'failed']);
const REPAIR_FAILED_NOTE = 'Au démarrage, la soirée précédente n’a pas pu être séparée de celle-ci : elle est peut-être encore là. ' +
  'Envoi automatique coupé : vérifie la file, puis « Supprimer toutes les tables » si la soirée précédente est encore là. Préviens le mainteneur.';

// Réparation de la soirée en cours (A4), avant journal.open : celle que
// désigne la sauvegarde de soirée, revue à chaque démarrage. Sans soirée
// valide (installation neuve, version sans journal), rien. Ne lève jamais :
// un appel qui lève compte comme une réparation en échec.
function repairCurrentEvening(evening) {
  const id = evening?.id;
  if (!validEveningId(id)) return null;
  try {
    return journal.repair({ id, current: true, summarize: summarizeEvening, citedIds, log: appLog });
  } catch (error) {
    const trace = errorTrace(error);
    appLog(`Réparation : ${id} en échec au démarrage (${trace.name}${trace.code ? `, code ${trace.code}` : ''}) : ` +
      `soirée ouverte telle quelle. Pile : ${trace.stack || '(pile vide)'}`);
    return { id, status: 'failed', current: true, code: 'EXCEPTION' };
  }
}

// Soirée de la sauvegarde dont la réparation du démarrage a échoué : était-ce
// la soirée en cours ? journal.repair rend current: false pour une soirée
// déjà close (arrêt entre la clôture et la sauvegarde), mais aussi pour un
// échec à sa lecture, avant de savoir si elle l'est. Reprise par
// journal.open, ou relue sans clôture (ni meta.endedAt ni ligne
// evening.closed, la règle de journal.open), ou illisible, elle compte comme
// la soirée en cours.
function failedEveningOpen(result, resumed) {
  if (result.current || resumed) return true;
  const saved = journal.read(result.id);
  return !saved || !(Number.isFinite(saved.meta?.endedAt) || saved.events.some(e => e?.ev === 'evening.closed'));
}

// Soirée reprise d'une version où le bar pouvait choisir un mode par tours : la
// file d'attente prend la suite, comme si le bar l'avait choisie. Tours, places,
// titres, duos et lignes placées par le bar restent. `saved` : règles de la
// sauvegarde ; avant la v4.0.0 (sans `waitLine`), seules les deux rotations des
// tables étaient un choix. Rend vrai si le bar avait choisi un mode par tours.
function leaveTurnModes(saved) {
  const turns = saved?.waitLine === false || (saved?.waitLine === undefined && saved?.tableRotation === true);
  Object.assign(sched.opts, { gap: SCHED_DEFAULTS.gap, cap: SCHED_DEFAULTS.cap });
  if (!turns) return false;
  sched.note('Ordre de passage : la plus longue attente d’abord', 'staff');
  sched.version++;
  noticeTurnModes();
  return true;
}
// Le bar qui avait choisi un mode par tours l'apprend une seule fois.
function noticeTurnModes() {
  if (settings.turnsNotice !== 'done') settings.turnsNotice = 'show';
}

// Démarrage de la soirée (A3), d'un seul bloc synchrone, dans le rappel du
// port du bar : aucune requête n'est servie avant sa fin. Ligne d'état de la
// réparation, lecture de la sauvegarde, réparation de la soirée en cours,
// journal.open, restauration, ensureSoloGroup, inscriptions d'une soirée sans
// journal, journalRoster, puis première sauvegarde obligatoire, qui lève si
// elle échoue : le démarrage échoue alors avant toute clôture. Au second
// commit du jalon 1 : forgetEveningEnd() en tête, le saut d'horloge tiré de
// l'enveloppe juste après la lecture de la sauvegarde, et la vérification de
// démarrage à la fin (A2).
function startNight() {
  // État vivant de la fin de soirée remis à neuf, avant la ligne d'état de la
  // réparation (A2, « État vivant »).
  forgetEveningEnd();
  const repair = repairSwitch(process.env);
  journal.repairEnabled = repair.enabled;
  appLog(repair.line);
  const previousNight = nightStore?.load();
  let wasTurns = false; // soirée reprise en mode par tours (leaveTurnModes)
  // Saut d'horloge pendant l'arrêt de l'application (A2, « D'un démarrage à
  // l'autre ») : tiré de l'enveloppe lue, avant la première sauvegarde
  // obligatoire. Même démarrage du système (uptime qui continue) seulement ;
  // une enveloppe sans ces champs ou un système redémarré ne changent rien.
  const lastClock = nightStore?.lastClock || null;
  if (lastClock?.clockJump === true) eveningEnd.clockJump = true;
  else if (lastClock && uptimeMs() >= lastClock.uptime) {
    const ahead = (Date.now() - lastClock.savedAt) - (uptimeMs() - lastClock.uptime);
    if (ahead > CLOCK_JUMP_MS) noteClockJump(Math.round(ahead / 60000));
  }
  eveningClock = { wall: Date.now(), uptime: uptimeMs() };
  startupRepair = repairCurrentEvening(previousNight?.evening);
  // Démarrage sans sauvegarde de soirée (installation neuve, sauvegarde
  // perdue) : une soirée neuve, avec les options par défaut du bar, notées
  // dans evening.started. Sans options du bar, rien ne change.
  if (!previousNight && Object.keys(barOptions.options).length) {
    const { battleError, spotifyError } = assignDefaultOptions(barDefaults());
    if (battleError) appLog(`Démarrage : réglages Battle par défaut non écrits dans data/battle-vote.json (${battleError.code || battleError.message}).`);
    if (spotifyError) appLog(`Démarrage : automatismes Spotify non remis aux options par défaut (${spotifyError}).`);
  }
  // Même soirée après un redémarrage : son journal continue.
  const openingRules = journalRules();
  const resumed = journal.open({ resume: previousNight?.evening || null, rules: openingRules });
  if (startupRepair && REPAIR_FAILED.has(startupRepair.status)) {
    startupRepair = { ...startupRepair, current: failedEveningOpen(startupRepair, resumed) };
  }
  if (previousNight) {
    const recovered = restoreNight(previousNight, { scheduler: sched, access, settings,
      photoDir: PHOTO_DIR });
    // Mode serveur : l'adresse des QR reste celle de KARAOKE_PUBLIC_URL.
    if (SERVER) settings.baseUrl = SERVER.publicUrl;
    pending = recovered.pending;
    tracked = recovered.tracked;
    soloInvitations.restore(recovered.soloInvitations);
    privateEvent.restore(recovered.privateEvent);
    restoreTransfers(recovered.transfers);
    restorePhones(recovered.phones);
    stageClock = recovered.stageClock;
    recoveredPending = recovered.recoveredPending;
    appLog(`Soirée restaurée : ${sched.tables.size} tables, ${sched.people.size} personnes, ${sched.Q.length} tickets.`);
    for (const warning of recovered.warnings) appLog(`Sauvegarde de soirée réparée : ${warning}.`);
    if (recoveredPending) appLog('Envoi KaraFun interrompu : le bar doit vérifier la file avant de réactiver l’automatique.');
    wasTurns = leaveTurnModes(previousNight.scheduler?.opts);
  } else loadTables();
  if (barOptions.turns) noticeTurnModes();
  // Sauvegarde d'une soirée déjà close (A3) : arrêt entre la clôture et la
  // sauvegarde. journal.open en a commencé une nouvelle ; la mémoire restaurée
  // est remise à zéro par le chemin de clearEvening, avant toute connexion à
  // KaraFun, avec le bandeau d'une remise à zéro si elle a été close d'office.
  const closedSave = previousNight && !resumed ? closedEveningOf(previousNight.evening?.id) : null;
  if (closedSave) {
    clearEvening({ by: closedSave.by === 'auto' ? 'auto' : 'staff-reset', at: closedSave.endedAt,
      firstActivityAt: closedSave.firstActivityAt, closedSave });
  }
  // Soirée en cours en échec (A4) : ouverte telle quelle, envoi automatique
  // coupé, une note au bar (après la restauration, qui reprend les réglages
  // et le journal du bar), et l'alerte repair-failed (A2) jusqu'à la remise à
  // zéro ; jusque-là, la soirée n'est jamais découpée. Soirée déjà close en
  // échec : la note d'une soirée close, l'envoi tel quel (entrée de l'index
  // gardée par la lecture : la note de cette entrée, noteClosedRepair).
  if (startupRepair && REPAIR_FAILED.has(startupRepair.status)) {
    if (startupRepair.current) {
      setAuto(false);
      eveningEnd.repairFailed = Date.now();
      sched.note(REPAIR_FAILED_NOTE, 'error');
    } else noteClosedRepair(startupRepair.id, startupRepair);
  }
  ensureSoloGroup();
  // Tables d'une version d'avant, enregistrées sans nombre de places.
  if ([...sched.tables.values()].filter(seat).length) saveTables();
  // Soirée reprise d'une version sans journal : ses inscriptions y sont
  // reportées à leur heure, pour que les présences restent justes.
  if (previousNight && !resumed) {
    for (const p of sched.people.values()) {
      if (p.nameRequired) continue; // QR ouvert, pas encore inscrite
      journal.append('person.joined', { personId: p.id, tableId: p.tableId, restored: true }, p.joinedAt);
      if (p.withdrawnAt) journal.append('person.left', { personId: p.id, by: 'restored' }, p.withdrawnAt);
    }
  }
  journalRoster();
  // Règles changées par cette version pendant une soirée qui continue.
  if (resumed && wasTurns) journalEvent('settings.changed', { setting: 'waitLine', from: false, to: true, restored: true });
  // Soirée neuve : ses règles ont été notées avant la reprise de la
  // sauvegarde. Les écarts suivent, `restored` : aucun geste du bar.
  if (!resumed) for (const [setting, to] of Object.entries(journalRules())) {
    if (openingRules[setting] !== to) journalEvent('settings.changed', { setting, from: openingRules[setting], to, restored: true });
  }
  saveNight({ required: true, replaceBoth: !!closedSave });
  // Vérification de démarrage (A2, A3) : après la restauration et la première
  // sauvegarde obligatoire, avant toute connexion à KaraFun ; jamais en démo.
  if (!DEMO) checkEveningEnd(Date.now(), 'startup');
  if (report?.evening(journalNow())) report.failed('restarted');
}

// Soirée déjà close que désigne la sauvegarde (meta.endedAt ou ligne
// evening.closed) : qui l'a close, sa fin, sa première activité et son
// résumé ; null pour une soirée ouverte, inconnue ou illisible.
function closedEveningOf(id) {
  if (!validEveningId(id) || id === journal.id) return null;
  const saved = journal.read(id);
  if (!saved) return null;
  const line = saved.events.findLast(e => e.ev === 'evening.closed');
  const endedAt = Number.isFinite(saved.meta?.endedAt) ? saved.meta.endedAt : Number.isFinite(line?.t) ? line.t : null;
  if (endedAt === null) return null;
  return { id, by: saved.meta?.closedBy || line?.by || null, endedAt,
    firstActivityAt: Number.isFinite(line?.firstActivityAt) ? line.firstActivityAt : null, summary: journal.summary(id) };
}

// Passe des soirées closes (A4) : après la mise en écoute des deux ports,
// une soirée par tour de boucle (setImmediate), chacune réparée d'un seul
// bloc synchrone, index compris ; jamais pendant une mise à jour (isBusy :
// elle attend, puis reprend) ; aucune soirée commencée une fois l'arrêt
// demandé (shuttingDown) : les restantes sont reprises au prochain démarrage.
// Gardée en entier : une exception hors d'une soirée (liste de data/soirees,
// enchaînement, attente) l'arrête avec une ligne et sa pile, sans le message,
// et ne sort jamais d'un rappel, où elle arrêterait la file (crash). Rend une
// promesse jamais rejetée : les nombres de sa
// ligne de fin, ou null (réparation coupée, démo, arrêt, interruption).
const REPAIR_BUSY_WAIT_MS = 500;
function repairClosedEvenings() {
  return new Promise(resolve => {
    if (!journal.dir || !journal.repairEnabled) { resolve(null); return; }
    const started = Date.now();
    const counts = { verified: 0, cut: 0, failed: 0, retry: 0 };
    let queue = null;
    const step = () => {
      try {
        if (shuttingDown) { resolve(null); return; }
        if (serverUpdate.isBusy()) { setTimeout(step, REPAIR_BUSY_WAIT_MS); return; }
        if (!queue) queue = journal.repairQueue();
        const id = queue.shift();
        if (id === undefined) {
          appLog(`Réparation des soirées closes terminée : ${counts.verified} vérifiées, ${counts.cut} découpées, ` +
            `${counts.failed} en échec, ${counts.retry} à refaire ; en ${Date.now() - started} ms.`);
          resolve(counts);
          return;
        }
        // La soirée en cours (journal.id, relu à chaque étape) n'y entre
        // jamais, ni celle que startNight() vient d'essayer, en cours ou déjà
        // close : un essai par démarrage (« Échecs »), son entrée de l'index
        // la reprend au démarrage suivant.
        if (id !== journal.id && id !== startupRepair?.id) {
          const result = journal.repair({ id, summarize: summarizeEvening, citedIds, log: appLog });
          countClosedRepair(result, counts);
          noteClosedRepair(id, result);
        }
        setImmediate(step);
      } catch (error) {
        const trace = errorTrace(error);
        appLog(`Réparation des soirées closes interrompue (${trace.name}${trace.code ? `, code ${trace.code}` : ''}) : ` +
          `reprise au prochain démarrage. Pile : ${trace.stack || '(pile vide)'}`);
        resolve(null);
      }
    };
    step();
  });
}

// Bilan d'une soirée close réparée par la passe, pour sa ligne de fin :
// vérifiée (ok, split), découpée (split), en échec (failed), à refaire
// (retry, ou index illisible pour l'instant, qui fait attendre chaque soirée
// close).
function countClosedRepair(result, counts) {
  const status = result?.status;
  if (status === 'ok' || status === 'split') counts.verified++;
  if (status === 'split') counts.cut++;
  if (status === 'failed') counts.failed++;
  if (status === 'retry' || (status === 'skipped' && result.code)) counts.retry++;
}

// Note au bar d'une soirée close en échec (retry, failed), par la passe ou
// au démarrage (sauvegarde d'une soirée déjà close), nommée comme dans le
// menu des statistiques (A5), sinon par son identifiant. Une lecture du
// démarrage en échec qui a gardé l'entrée de l'index (`kept`, que seul
// startNight reçoit) se juge à cette entrée, que rien ne réessaie : ok ou
// split, aucune note ; failed, celle d'une soirée notée failed.
function noteClosedRepair(id, result) {
  const status = result?.kept ?? result?.status;
  if (!REPAIR_FAILED.has(status)) return;
  const label = openingLabel(journal.openedAt(id));
  const evening = label ? `Soirée du ${label}` : `Soirée ${id}`;
  sched.note(status === 'retry' ? `${evening} : réparation impossible pour l’instant, réessayée au prochain démarrage.` :
    `${evening} : réparation impossible, à vérifier : préviens le mainteneur.`, 'error');
}

// Fichier d'arrêt (ARRETER.bat, stop.js) et de helperRunning
// (start-evening.js) : pid, port et secret de cette file, et `starting` tant
// que son démarrage n'est pas fini (A3) : écrit dès que le port du bar est
// pris, avant startNight(), puis réécrit sans lui après les lignes de
// démarrage.
function writeRuntime({ starting = false } = {}) {
  fs.mkdirSync(path.dirname(RUNTIME_FILE), { recursive: true });
  fs.writeFileSync(RUNTIME_FILE, JSON.stringify({ pid: process.pid, port: PORT, secret: STOP_KEY, ...(starting ? { starting: true } : {}) }));
}
// Fichier d'arrêt effacé s'il est encore celui de cette file.
function removeOwnRuntime() {
  try {
    const runtime = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8'));
    if (runtime.pid === process.pid && runtime.secret === STOP_KEY) fs.unlinkSync(RUNTIME_FILE);
  } catch (_) { /* fichier déjà absent */ }
}

// Exception dans le rappel d'un des deux ports (A3) : ce que fait main().catch,
// l'avertissement de l'adresse puis « Impossible de démarrer : … », le fichier
// d'arrêt effacé s'il est encore le sien, puis la sortie, ports rendus. Une
// exception du rappel n'atteint pas main().catch, et process.exitCode seul
// laisserait vivant un processus qui écoute.
function failStart(error) {
  logBaseUrlWarning();
  appLog(`Impossible de démarrer : ${error?.message ?? error}`);
  removeOwnRuntime();
  process.exit(1);
}

// Exception sortie d'un rappel (minuterie, KaraFun, requête) ou promesse
// rejetée sans suite : l'état de la file est inconnu, elle ne continue jamais.
// Lancée sans fenêtre par KaraFun Plus.exe, elle s'arrêtait sans laisser de
// trace. La pile va au journal sans le message, qui peut citer un prénom ; la
// soirée est déjà enregistrée après chaque action.
function crash(error) {
  const trace = errorTrace(error);
  appLog(`Arrêt imprévu : ${trace.name}${trace.code ? `, code ${trace.code}` : ''}. Pile : ${trace.stack || '(pile vide)'}`);
  noteBug(fromError(error));
  try { report?.flush(); } catch (_) { /* l'arrêt continue */ }
  removeOwnRuntime();
  process.exit(1);
}

// Ordre du démarrage (A3) : contrôles de main() et faux KaraFun de la démo,
// puis le port du bar, avant toute lecture de la sauvegarde. Un second
// lancement s'arrête donc sur le port occupé avant d'avoir lu ou écrit la
// soirée.
async function main() {
  if (PUBLIC_PORT === PORT || !Number.isInteger(PUBLIC_PORT) || PUBLIC_PORT < 1 || PUBLIC_PORT > 65535) {
    throw new Error('Le port public doit être valide et différent de celui du bar.');
  }
  // Avant la soirée et ensureSoloGroup(), qui réécrit en général data/tables.json.
  pendingBaseUrlWarning = printedBaseUrlWarning();
  if (DEMO) {
    const { startFakeKaraFun } = require('./fake-karafun');
    fake = await startFakeKaraFun({ port: PORT + 1001, code: '123456', songSeconds: SONG_SECONDS, lang: CATALOG_LANG, log: appLog });
    CODE = fake.code;
    startDemoRegulars();
    appLog(`Mode démo : faux KaraFun sur ${fake.base} (chansons de ${SONG_SECONDS} s)`);
  }
  server.listen(PORT, SERVER ? SERVER.bind : '0.0.0.0', barListening);
  // Le fichier d'arrêt, écrit dès le port du bar pris, ne survit pas à la
  // sortie (port des clients déjà pris, par exemple).
  server.on('error', (e) => {
    logBaseUrlWarning();
    if (e.code === 'EADDRINUSE') logPortInUse(PORT);
    else appLog(`Erreur serveur : ${e.message}`);
    removeOwnRuntime();
    process.exit(1);
  });
  publicServer.on('error', (e) => {
    logBaseUrlWarning();
    appLog(`Port public ${PUBLIC_PORT} indisponible : ${e.message}`);
    removeOwnRuntime();
    process.exit(1);
  });
}

// Port du bar pris (A3, « Ordre du démarrage ») : le fichier d'arrêt à
// starting: true, la soirée (startNight), puis le port des clients.
function barListening() {
  try {
    writeRuntime({ starting: true });
    phoneAlerts.start(); // avant la soirée : close au démarrage, elle oublie ses téléphones
    startNight();
    publicServer.listen(PUBLIC_PORT, SERVER ? SERVER.publicBind : '127.0.0.1', clientsListening);
  } catch (error) { failStart(error); }
}

// Port des clients pris : lignes de démarrage, fichier d'arrêt sans
// starting, KaraFun, page du bar, minuteries, puis la passe des soirées
// closes. Au second commit du jalon 1 (A2) : la vérification qui précède
// connectKaraFun() et la minuterie de la minute (hors démo).
function clientsListening() {
  try {
    // Mode PC seulement : ouverte dans le navigateur de ce PC, jamais écrite
    // au journal, qui sert aux dépannages : la clé ne s'affiche que dans la
    // fenêtre de DEMARRER.bat, et le journal garde son empreinte. Depuis ce
    // PC, l'adresse sans clé mène à la page du bar (GET /). Mode serveur :
    // aucune des deux ne sert (GET / répond 403).
    const staffUrl = `http://localhost:${PORT}/staff?key=${STAFF_KEY}`;
    const localUrl = `http://localhost:${PORT}/`;
    // Mode serveur : ni la clé ni un lien qui la porte (empreinte seulement).
    if (SERVER) {
      for (const line of serverStartupLines()) appLog(line);
      logBaseUrlWarning();
    } else {
      appLog('');
      appLog(`=== File karaoké ${BUILD.version}${BUILD.commit ? ` (${BUILD.commit})` : ''} ===`);
      appLog(`Page du bar (sur ce PC)        : ${localUrl}`);
      appLog(`Adresse pour les téléphones    : QR secret à imprimer depuis ${localUrl}`);
      appLog(`QR codes à imprimer            : http://localhost:${PORT}/print`);
      appLog(`Tunnel HTTPS (clients seulement) : http://127.0.0.1:${PUBLIC_PORT}`);
      appLog(`Clé du bar (autre appareil)    : ${STAFF_KEY}  (ex. ${phoneBase()}/staff?key=${STAFF_KEY})`,
        `Clé du bar (autre appareil)    : empreinte ${staffKeyFingerprint(STAFF_KEY)} (la clé s’affiche seulement à l’écran)`);
    }
    writeRuntime();
    if (!SERVER) {
      appLog('Laisse cette fenêtre ouverte pendant la soirée. Ctrl+C pour arrêter.');
      appLog('');
    }
    if (!serverUpdate.isBusy()) startKaraFun();
    if (!SERVER && !NO_OPEN && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', staffUrl], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    // Soirée unique sur Mac (jamais essayé) : un échec laisse l'adresse affichée plus haut.
    if (ONE_NIGHT && !NO_OPEN && process.platform === 'darwin') spawn('open', [staffUrl], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    setInterval(() => {
      // La version candidate attend le contrôle de santé de l'agent hôte
      // avant de retrouver la télécommande et ses automatismes.
      if (SERVER && !serverUpdate.isBusy()) startKaraFun();
      if (hosted.enabled) shielded('Lectures de KaraFun non suivies', () => bridge?.followPages?.());
      safeSync();
    }, 2000);
    setInterval(() => { if (!serverUpdate.isBusy()) battleVote.tick(); }, 2000);
    setInterval(() => { if (!serverUpdate.isBusy()) phoneAlerts.tick().catch(error => appLog(`Notifications : ${error.message}`)); }, 1000);
    // Fin de soirée (A2) : chaque minute, KaraFun absent compris ; jamais en démo.
    if (!DEMO) setInterval(() => checkEveningEnd(Date.now(), 'minute'), 60000);
    // « Déjà chantées » : douze mois sans venir, la liste part. Une fois par jour, jamais pendant le démarrage.
    if (sungSongs.enabled()) for (const [timer, delay] of [[setTimeout, 10 * 60000], [setInterval, 24 * 3600000]]) {
      timer(() => { if (!serverUpdate.isBusy()) sungSongs.sweep(); }, delay).unref();
    }
    if (report) setInterval(watchFailures, 2000);
    remoteWatch?.start();
    setInterval(() => { if (!serverUpdate.isBusy()) spotifyTick().catch(() => {}); }, 3000);
    setImmediate(repairClosedEvenings);
  } catch (error) { failStart(error); }
}

process.on('uncaughtException', crash);
main().catch(e => {
  logBaseUrlWarning();
  if (e.code === 'EADDRINUSE') logPortInUse(e.port); else appLog(`Impossible de démarrer : ${e.message}`);
  process.exitCode = 1;
});
// Arrêt par le système (deux modes) : docker compose stop, Ctrl+C, fenêtre
// fermée. Même routine qu'ARRETER.bat, sortie en 0 ; un second signal est
// absorbé par stopHelper. Hors des bacs à sable `vm` des tests.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => stopHelper(signal));

// Mesure de couverture des tests (NODE_V8_COVERAGE, voir test/coverage.js) :
// relevé chaque seconde, pour qu'un serveur arrêté brutalement par un test
// garde ses mesures. Sans effet en soirée.
if (process.env.NODE_V8_COVERAGE) setInterval(() => require('v8').takeCoverage(), 1000).unref();
