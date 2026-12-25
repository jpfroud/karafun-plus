'use strict';
// Constantes et petites aides du planificateur (scheduler.js et ses parties
// dans lib/scheduler/).
const crypto = require('crypto');
const { TimefoldBridge } = require('../../solver/bridge');
const { PLAYED_LIMIT } = require('../../song-repeats');

const DEFAULTS = {
  gap: 4,               // espacement visé entre deux chanteurs d'une même table
  cap: 2,               // reculs max pendant une attente
  protectTop: 5,        // les N prochains ne bougent jamais
  requirePresence: false, // confirmation « je suis là » obligatoire quand on approche
  // « File d'attente » (line.js), mode par défaut : une seule file, la plus
  // ancienne attente d'abord. Coupé par le bar : les trois modes par tours
  // ci-dessous (rotation.js#_pick). Une soirée reprise d'une version sans ce
  // réglage le prend à cette valeur : le nouveau mode s'active avec la mise à jour.
  waitLine: true,
  // Avance d'une demande dans la file d'attente, en minutes (0 à
  // LINE_HEAD_START_MAX) : une première chanson, ou un retour après une
  // pause, passe comme après cette attente, pas plus.
  lineHeadStartMin: 45,
  // Alternance des tables dans la file d'attente (line.js#_lineChoose) : la
  // table qui vient de chanter laisse passer le premier passage d'une autre
  // table, si son attente a commencé au plus LINE_TABLE_TURN_SONGS chanson
  // après, et si cela sépare vraiment deux passages d'une même table. Coupée
  // par le bar : seule l'attente compte, hors table arrivée d'un coup.
  lineTableTurn: true,
  // Premiers passages d'abord dans la file d'attente : une première chanson
  // de la soirée passe avant ceux qui ont déjà chanté, sans limite (la règle 1
  // des modes par tours), au lieu de passer comme après `lineHeadStartMin`
  // minutes d'attente. Coupé d'origine : le 18 décembre 2026, c'est cette
  // règle qui a fait attendre des habitués plus de 100 minutes.
  lineFirstFirst: false,
  tableRotation: false,  // parts égales entre tables (sinon au prorata des chanteurs)
  weightedTables: false, // compromis : part proportionnelle à la racine du nombre de chanteurs
  interleaveArrivals: true, // une table arrivée d'un coup est intercalée avec la rotation en cours
  // Premiers passages de suite au plus devant une personne qui a déjà chanté
  // et attend son tour (rotation.js#_pick, règle 1 ; réglage du bar, 1 à 50) ;
  // 0 : sans limite, les nouveaux passent tous d'abord.
  firstRunMax: 0,
  // Un duo où l'on n'est qu'invité compte comme son passage, même avant son
  // premier titre (rotation.js#_pick ; case du bar décochée, comme avant le
  // 1er décembre 2026). Par défaut, son premier titre reste un premier passage.
  guestIsTurn: false,
  roundAppearanceCap: 2, // passages sur scène max par personne et par tour (0 : sans limite)
  spacingSongs: 3,      // autres chansons voulues entre deux passages d'une même personne
  presenceWindow: 3,    // on demande la confirmation dans les N prochains
  defaultSlotSec: 240,  // durée moyenne d'un passage avant mesure réelle
  defaultSongGapSec: 10, // temps entre deux titres avant mesure réelle (médiane de 9 s les 23 et 24 octobre)
  solverEnabled: false,  // activé par le serveur quand le solveur Java est empaqueté
  solverSettleMs: 1000,  // regroupement des changements rapprochés avant Timefold
  continuousSolver: true, // file inchangée : Timefold continue de chercher un meilleur ordre
  solverRefinePauseMs: 2000, // pause entre deux passes d'optimisation continue
};

// Niveau de bonus → facteur de fréquence. +2 : une fois et demie plus de
// passages ; -3 : un tour sur deux. Le niveau 0 est neutre.
const BONUS_WEIGHTS = Object.freeze({ '-3': 0.5, '-2': 2 / 3, '-1': 0.8, 0: 1, 1: 1.25, 2: 1.5, 3: 2 });
const bonusWeight = level => BONUS_WEIGHTS[String(Number(level) || 0)] || 1;
// File d'attente (line.js) : minutes d'avance (bonus) ou de retard (malus) par
// niveau, et plus longue avance qu'une demande peut recevoir du bar.
const LINE_BONUS_MIN = 10;
const LINE_HEAD_START_MAX = 120;
// Alternance des tables de la file d'attente : écart d'attente, en chansons,
// jusqu'auquel le passage d'une autre table passe avant celui de la table
// qui vient de chanter. Une seule : mesuré sur trois soirées rejouées (15
// octobre, 18 et 19 décembre 2026), un écart plus grand ne séparait pas plus
// de passages d'une même table les 18 et 19 décembre, et le 15 octobre (une
// table de huit chanteurs sur seize) il faisait voir cinq fois de plus
// quelqu'un chanter deux fois pendant une attente, pour un seul passage séparé.
const LINE_TABLE_TURN_SONGS = 1;
// Bonus étalé (rotation.js#_pick, `early`) : place gardée, en chansons, entre
// les derniers passages d'un bonus dans son tour, même si l'espacement réglé
// (spacingSongs) est plus bas. Règle fixe, pas la valeur par défaut de
// l'option : son pendant Java est QueueScore.BONUS_SPREAD_MIN_SPACING.
const BONUS_SPREAD_MIN_SPACING = 3;
// Premier titre d'une personne qui n'a été qu'invitée en duo (rotation.js#_pick,
// cycle des premiers passages en « Chacun son tour ») : sa table a été servie
// par le duo d'un autre ; doublé par GUEST_FIRST_RUN premiers passages de
// suite de personnes arrivées après sa demande, il n'attend plus la fin du
// cycle (demande du gérant des 30 novembre et 1er décembre 2026 : sinon chaque
// table qui arrive le repoussait).
const GUEST_FIRST_RUN = 2;
const HISTORY_LIMIT = 120;
// « Pas prêt » : au plus cinq chansons de report pour un même passage.
// « Pas prêt » : un titre laisse passer au plus DEFER_MAX chansons en tout.
const DEFER_MAX = 5;
const DEFER_MIN_SLOT_SEC = 180;   // durée minimale d'une chanson pour le délai de secours
const DEFER_SLOTS_PER_SONG = 2;   // délai de secours : deux chansons par place laissée
const DEFER_GRACE_MS = 120000;
const SONG_GAP_MAX_SEC = 60;      // écart entre deux titres plus long : anormal (pause, panne), pas mesuré
const SONG_GAP_SAMPLES = 20;      // écarts gardés pour la médiane
const SONG_GAP_MIN_SAMPLES = 3;   // en dessous : valeur par défaut
const DUET_JOIN_MAX = 5;          // demandes de duo en attente sur un même titre
// Une même demande retirée ou refusée, puis renvoyée, fait sonner à chaque fois
// le téléphone de l'auteur : deux envois par personne et par titre, en dix
// minutes (choix du gérant, 25 décembre 2026) ; un duo rouvert repart de zéro.
const DUET_SENDS_MAX = 2;
const DUET_SENDS_MS = 10 * 60000;
const INBOX_MAX = 10;             // messages gardés par personne
const INBOX_TTL_MS = 30 * 60 * 1000; // un message plus ancien n'est plus montré
const CONFIRM_MS = 30 * 60 * 1000; // durée d'un « Je suis là »
const VIEW_CACHE_MAX = 8;         // prévisions gardées par état (arguments distincts)
const EPS = 1e-9;

const id = () => crypto.randomBytes(6).toString('hex');
const token = () => crypto.randomBytes(16).toString('hex');
const overlaps = (a, b) => a.some(x => b.includes(x));
// Score « 0hard/-1500medium/-30soft » : gain réel si le niveau dur ou moyen
// progresse (le niveau doux ne mesure que la stabilité de l'ordre).
const parseSolverScore = text => {
  const match = /(-?\d+)hard\/(-?\d+)medium\/(-?\d+)soft/.exec(String(text || ''));
  return match ? match.slice(1, 3).map(Number) : null;
};
const solverScoreGain = (seedScore, score) => {
  const before = parseSolverScore(seedScore), after = parseSolverScore(score);
  if (!before || !after) return false;
  return after[0] > before[0] || (after[0] === before[0] && after[1] > before[1]);
};
const plainSolverError = message => message == null ? null :
  String(message).replace(/\bTimefold\b/gi, 'd’optimisation').replace(/^\w+(Exception|Error): /, '');

// Annonces gardées l'une derrière l'autre derrière le prochain annoncé
// (`then`, Scheduler#_behindCopy), au plus, sans compter les titres retirés de
// KaraFun (`pulled`) : presence.js, staff.js, passages.js, night-state.js.
const BEHIND_MAX = 4;

// Refus motivé d'une invitation à un duo (plan du 8 novembre, B1) : les trois
// réponses toutes faites de la page, dans leur ordre, avec leur texte français
// pour la note du bar. Ces codes entrent dans le journal et les exports
// (`duo.answered`) : ils ne changent plus après la livraison.
const DECLINE_REASONS = Object.freeze({
  unfamiliar: 'Je ne la connais pas bien',
  tooHard: 'Trop dur pour moi',
  notNow: 'Pas cette fois, merci !',
});
// Petit mot de l'invitée : 80 points de code au plus, comptés comme la page.
const DECLINE_TEXT_MAX = 80;
// Corps de requête jusqu'à 900 Ko : le texte est borné avant tout calcul.
const DECLINE_INPUT_MAX = 1000;
// Caractères de format retirés, sauf l'anti-liant et le liant (langues,
// émojis) et les étiquettes d'un drapeau ; contrôles et demi-caractères isolés ;
// caractères blancs qui ne sont pas des espaces.
const DECLINE_STRIP = /(?![‌‍\u{E0020}-\u{E007F}])\p{Cf}|[\p{Cc}\p{Cs}ᅟᅠㅤﾠ⠀]/gu;
const DECLINE_VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

// Coupe à `max` points de code sur une limite de caractère affiché (graphème),
// sans casser un émoji ; sans Intl.Segmenter, par points de code.
function cutCodePoints(text, max) {
  const chars = [...text];
  if (chars.length <= max) return text;
  if (typeof Intl.Segmenter !== 'function') return chars.slice(0, max).join('');
  let out = '';
  let count = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    const size = [...segment].length;
    if (count + size > max) break;
    out += segment;
    count += size;
  }
  return out;
}

// Texte court écrit par une personne, nettoyé, ou null : jamais d'erreur,
// jamais de conversion. Le petit mot d'un refus (B1) et la note d'un appel
// de duo (20 décembre 2026) : une seule règle, 80 points de code au plus.
function shortText(message) {
  if (typeof message !== 'string') return null;
  let text = message.slice(0, DECLINE_INPUT_MAX).normalize('NFC');
  text = text.replace(/\s/gu, ' ').replace(DECLINE_STRIP, '');
  text = text.replace(/(\p{M}{4})\p{M}+/gu, '$1');
  text = text.replace(/ {2,}/g, ' ').trim();
  text = cutCodePoints(text, DECLINE_TEXT_MAX).replace(/ +$/, '');
  return text && DECLINE_VISIBLE.test(text) ? text : null;
}

// Raison d'un refus (B1) : `why`, code connu ou null ; `message`, petit mot
// nettoyé ou null. Fonction pure, qui ne lève jamais.
function declineWhy(decline) {
  const { reason, message } = decline && typeof decline === 'object' ? decline : {};
  const why = typeof reason === 'string' && Object.hasOwn(DECLINE_REASONS, reason) ? reason : null;
  return { why, message: shortText(message) };
}

// Niveau d'un duo ouvert ou d'une candidature (demande du 6 décembre 2026) :
// à quel point la personne connaît la chanson, 1 « Un peu », 2 « Moyen »,
// 3 « Beaucoup ». Toute autre valeur (page en cache, sauvegarde abîmée) :
// pas de niveau. Fonction pure, qui ne lève jamais.
const DUET_LEVEL_WORDS = Object.freeze({ 1: 'un peu', 2: 'moyen', 3: 'beaucoup' });
function duetLevel(value) {
  if ([1, 2, 3].includes(value)) return value;
  return typeof value === 'string' && /^[123]$/.test(value) ? Number(value) : null;
}

module.exports = { DUET_SENDS_MAX, DUET_SENDS_MS, DECLINE_REASONS, DECLINE_TEXT_MAX, declineWhy, shortText, duetLevel, DUET_LEVEL_WORDS, cutCodePoints, crypto, TimefoldBridge, PLAYED_LIMIT, DEFAULTS, BEHIND_MAX, BONUS_WEIGHTS, bonusWeight, LINE_BONUS_MIN, LINE_HEAD_START_MAX, LINE_TABLE_TURN_SONGS, BONUS_SPREAD_MIN_SPACING, GUEST_FIRST_RUN, HISTORY_LIMIT, DEFER_MAX, DEFER_MIN_SLOT_SEC, DEFER_SLOTS_PER_SONG, DEFER_GRACE_MS, SONG_GAP_MAX_SEC, SONG_GAP_SAMPLES, SONG_GAP_MIN_SAMPLES, DUET_JOIN_MAX, INBOX_MAX, INBOX_TTL_MS, CONFIRM_MS, VIEW_CACHE_MAX, EPS, id, token, overlaps, parseSolverScore, solverScoreGain, plainSolverError };
