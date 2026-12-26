'use strict';
/*
 * Rejeu d'une soirée exportée (bouton « Exporter » des statistiques, format
 * karaoke-evening v1) avec le VRAI ordonnanceur (scheduler.js) : une longue
 * attente était-elle normale, ou vient-elle d'un défaut de la rotation ?
 *
 *   node test/rejeu-soiree.js <export.json> [options]
 *
 *   (sans option)          rejeu FORCÉ : à chaque envoi réel, ce que l'ordonnanceur
 *                          aurait choisi à la réservation (pendant la chanson
 *                          précédente) et à l'envoi ; le passage RÉEL est ensuite
 *                          engagé, l'état ne dérive donc jamais de la soirée.
 *   --libre                rejeu LIBRE : l'ordonnanceur choisit qui chante. Inscriptions,
 *                          demandes, duos, retraits, réordres et départs à leurs heures
 *                          réelles ; durées jouées réelles ; délais de lancement réels du
 *                          k-ième titre ; chaque Battle jouée en réel envoyée après sa
 *                          décision à la première case libre, avec son délai, sa durée et
 *                          la reprise de la file après elle réels (une Battle ajoutée par
 *                          le bar dans KaraFun et suivie par l'application est en file dès
 *                          son arrivée, passe avant les votes en attente et remplace un
 *                          vote pas encore envoyé, comme le serveur) ; une scène réelle
 *                          jamais démarrée est signalée ; titre ou Battle joué directement
 *                          dans KaraFun, sans suivi, rejoué à son heure ; envoi à
 *                          +pushDelaySec ; rien n'est réservé ni envoyé pendant un
 *                          arrêt de l'application, KaraFun déconnecté ou un envoi
 *                          interrompu à vérifier ; sans droit d'ajout ou envoi
 *                          automatique coupé, rien n'est envoyé mais le passage suivant
 *                          reste réservé, comme sur le serveur ; rien ne part ni ne
 *                          démarre après la fin du karaoké.
 *   --solveur [jar]        avec le plan Timefold (solver/bridge.js), attendu à chaque
 *                          décision. Jar par défaut : solver/target/karafun-solver.jar,
 *                          sinon solver/karafun-solver.jar. En « File d'attente »,
 *                          Timefold n'est pas demandé, comme sur le serveur : l'en-tête
 *                          le dit.
 *   --mouvements <n>       effort de Timefold par décision, en mouvements (20000) : même
 *                          résultat sur toute machine, même chargée ; 0 = limite de temps
 *                          seule, comme au bar (résultat qui dépend de la charge). Limite
 *                          écrite dans la configuration du solveur des sources de chaque
 *                          version ; le solveur d'une version d'avant le 17 octobre 2026,
 *                          qui pouvait couper sa propre recherche, calcule chaque décision
 *                          deux fois et la meilleure réponse est gardée.
 *   --budget <ms>          plafond de temps de Timefold par décision (30000) ; avec
 *                          --mouvements 0, son temps de calcul (3000)
 *   --trace HH:MM[,HH:MM]  détail des décisions prises à ces minutes (heure de la soirée)
 *   --json <fichier>       décisions, passages, attentes et anomalies en JSON
 *   --option clé=valeur    remplace une règle de la soirée (répétable), par exemple
 *                          spacingSongs=2, roundAppearanceCap=0, interleaveArrivals=false,
 *                          pushDelaySec=30 (rejeu libre) : compare les réglages du bar.
 *                          firstRunMax=2 (réglage du bar « Nouveaux de suite au plus »,
 *                          0 par défaut) mesure la protection des habitués face aux
 *                          arrivées ; guestIsTurn=true (case du bar « Un duo où l'on
 *                          est invité ne fait pas perdre son premier titre »
 *                          décochée) rejoue la règle d'avant le 1er décembre 2026.
 *                          Les deux sont notés dans le journal et rejoués avec lui.
 *   --reference <export>   BILAN DES DÉPLACEMENTS : rejoue librement l'export de référence, puis
 *                          l'export donné, avec la version de travail des deux côtés et les
 *                          mêmes options ; colonnes « référence » et « avec gestes ». Les deux
 *                          exports ont les mêmes personnes et les mêmes titres (exports de
 *                          node test/bilan-deplacements.js --ecrire <dossier>).
 *   --gestes               refait aussi les déplacements et « Priorité » du bar (staff.move),
 *                          les déplacements de table (person.moved) et leurs annulations
 *                          à leurs heures réelles, à la même place de la file rejouée
 *                          (comme POST /api/staff/move), et leurs annulations (staff.undo,
 *                          staff.recalculate) : pour juger un changement des gestes du bar.
 *                          Sans elle, ces gestes ne sont pas rejoués (signalés).
 *   --court                résumé seulement (sans la liste des décisions ni des attentes)
 *   --soiree <k>           export qui mêle plusieurs soirées (journal de plusieurs nuits,
 *                          exporté avant sa réparation) : rejoue la k-ième (1, 2…), coupée
 *                          comme au bar (8 h, puis trois heures sans titre : evening-bounds.js,
 *                          evening-split.js), une fois, par la version de travail, avant les
 *                          deux rejeux d'un bilan ; elle part de ses lignes reportées (règles,
 *                          tables et personnes connues à la coupure). Sans --soiree, un tel
 *                          export est refusé ; un export d'une seule soirée se rejoue tel quel.
 *   --soiree liste         une ligne par soirée de l'export (numéro, ouverture, coupure,
 *                          nombre de lignes), sans rejeu
 *   --prenoms              prénoms de l'export dans le rapport, le bilan et le JSON : sortie
 *                          à garder hors du dépôt et de la PR. Sans elle, les clés S01… et
 *                          T1…, dites en tête (« Prénoms masqués ») si l'export a des prénoms
 *   --cles                 clés S01… et T1… à la place des prénoms (texte et JSON), sans la
 *                          ligne en tête : sortie à reporter dans le dépôt ou une PR
 *   --avant <rév|dossier>  BILAN AVANT/APRÈS : la même soirée rejouée librement avec
 *                          l'ordonnanceur d'une autre version (révision git du dépôt,
 *                          extraite dans .git/karafun-rejeu, ou dossier de sources)
 *                          puis avec la version de travail, mesurées toutes deux par
 *                          evening-stats.js d'aujourd'hui : attentes, passages de chacun,
 *                          équilibre (indice de Jain, part de chacun), anomalies.
 *                          Avec --solveur, le jar de l'autre version est pris dans son
 *                          dossier, ou construit par Maven pour une révision git.
 *   --solveur-avant <jar>  jar Timefold de la version « avant » ; « sans » : version
 *                          « avant » sans Timefold. Ce qu'apporte Timefold :
 *                          --avant . --solveur --solveur-avant sans
 *
 * Programmatique : const r = require('./rejeu-soiree');
 *   const ev = r.loadEvening('export.json');
 *   const res = await r.runForced(ev, { solver, moves, budget, options, until });   // ou r.runFree
 *   (`until` : rejeu forcé arrêté après cette heure, en ms)
 *   res.decisions, res.passages (attente par titre), res.analysis ; r.report(res)
 *   const cmp = await r.runCompare(ev, { before: { code: 'fd27698', solver: true },
 *     after: { solver: true }, moves, budget, options });  r.compareReport(cmp)
 *   (`code` : révision git ou dossier, version de travail par défaut ; `solver`
 *   comme ci-dessus, true = jar de cette version)
 *   Export qui mêle plusieurs soirées : r.soireesOf(exp) les décrit (--soiree
 *   liste : { k, openedAt, opening, cut, cutLabel, lines }), r.soireeOf(exp, k)
 *   rend la k-ième en export, à donner à loadEvening (--soiree k) ; `exp` :
 *   chemin ou export déjà lu (r.readExport).
 *
 * Aucune méthode de l'ordonnanceur n'est copiée ici : les choix viennent de
 * select() et reserveNext(), les explications de son ÉTAT au moment de la
 * décision (roundPeople, roundApps, roundUse, lastAppearanceTurn, readySerial…).
 * Les attentes sont calculées par evening-stats.js lui-même (computeStats,
 * définition de la page des statistiques : attente par titre, comme la
 * rotation, et sans monter sur scène par personne) sur un journal : celui de
 * la soirée, ou, en rejeu libre, le même journal où les passages rejoués
 * remplacent les passages réels, sans les gestes réels que le rejeu n'a pas pu
 * faire ni ceux qu'il ne refait pas (vidage de la file, « Pas prêt »), signalés
 * dans les notes et les avertissements. Comparées aux attentes enregistrées dans
 * l'export (une version plus ancienne de l'application peut en différer).
 *
 * Rejeu libre et serveur : comme server.js, l'heure de fermeture retient
 * ou retire un titre qui ne tiendrait plus avant l'heure ; un titre envoyé
 * suit les départs notés par le bar et les duos quittés ; une chanson
 * redemandée en « ajouter » alors qu'elle reste à chanter dans le rejeu
 * attend qu'elle quitte la liste ; chaque Battle jouée en réel (vote
 * approuvé ou lancée par le bar) est rejouée, avec son délai, sa durée et
 * le temps où elle retient la file ensuite (« after »), sauf un vote pas
 * encore envoyé que remplace une Battle ajoutée dans KaraFun (syncBattle) ;
 * un titre ou une Battle joué directement dans KaraFun occupe la scène ; une
 * scène réelle que le rejeu ne démarre jamais est signalée (alerte).
 * Rien n'est réservé ni envoyé pendant un arrêt de l'application, KaraFun
 * déconnecté ou un envoi interrompu à vérifier ; sans droit d'ajout ou envoi
 * automatique coupé, rien n'est envoyé mais le passage suivant reste
 * réservé (karaoke.phase, send.unconfirmed, settings.changed, turn.sent) ;
 * rien ne part après la fin du karaoké de la soirée réelle (evening-stats.js).
 *
 * Seul effet de bord : Date.now est remplacé par l'horloge de la soirée
 * pendant un rejeu, puis rendu. Ne parle jamais à KaraFun.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { Scheduler } = require('../scheduler');
const { BUNDLED_JAVA } = require('../solver/bridge');
const eveningStats = require('../evening-stats');
const { renameRetry } = require('../lib/durable-write');
// Découpage d'un export qui mêle plusieurs soirées (--soiree) : le calcul de la
// réparation du bar, modules purs.
const { splitPlan, karaokeOf, openingLabel } = require('../evening-journal');
const { pieceJournal } = require('../evening-split');
// Tables d'un déplacement (person.moved, C5) : la seule lecture, celle des statistiques.
const { movedTables } = eveningStats;

const ROOT = path.join(__dirname, '..');
const jarsIn = dir => [path.join(dir, 'solver', 'target', 'karafun-solver.jar'), path.join(dir, 'solver', 'karafun-solver.jar')];
const EPS = 1e-9;
// Erreur d'utilisation (fichier, option, version) : message seul, sans trace.
class UsageError extends Error {}
// Règles de la soirée qui sont des options de l'ordonnanceur.
// `firstRunMax` (« Nouveaux de suite au plus ») et `guestIsTurn` (case du duo
// invité, vraie quand elle est décochée) : réglages du bar notés dans le
// journal ; --option guestIsTurn=true rejoue l'ancien compte des duos.
// `waitLine` (« File d'attente », mode par défaut depuis la v4.0.0) et son
// avance `lineHeadStartMin` : un journal d'avant ce mode ne les note pas, la
// soirée s'est jouée dans un mode par tours et se rejoue ainsi (makeContext) ;
// --option waitLine=true la rejoue dans la file d'attente. `lineTableTurn`
// (alternance des tables) et `lineFirstFirst` (premiers passages d'abord) sont
// les deux réglages de cette file : absents du journal, ceux d'origine.
const SCHED_RULES = ['waitLine', 'lineHeadStartMin', 'lineTableTurn', 'lineFirstFirst', 'tableRotation', 'weightedTables', 'interleaveArrivals', 'roundAppearanceCap',
  'spacingSongs', 'requirePresence', 'gap', 'cap', 'firstRunMax', 'guestIsTurn'];
// Événements du journal que le rejeu sait refaire (les autres sont ignorés).
const REPLAYED = new Set(['table.opened', 'table.headcount', 'person.joined', 'song.requested',
  'duo.invited', 'duo.answered', 'duo.cancelled', 'duo.left', 'duo.joinRequested', 'duo.joinAnswered',
  'duo.joinCancelled', 'duo.openRequested', 'duo.openAccepted', 'duo.openClosed', 'duo.openReopened', 'song.removed', 'song.reordered', 'person.gaveSpot',
  'table.left', 'person.left', 'person.reactivated', 'person.bonus', 'table.bonus', 'person.transferred',
  'settings.changed']);
// Gestes qui changent la file mais que le rejeu ne refait pas : signalés.
const NOT_REPLAYED = new Set(['staff.move', 'staff.undo', 'staff.recalculate', 'defer.requested',
  'duo.improvised', 'duo.improvisedCancelled', 'duo.improvisedReplaced', 'presence.skipped',
  'turn.unsent', 'staff.queueCleared',
  'staff.absent',
  // Déplacement de table (C5) : refait seulement avec --gestes (replayMove).
  'person.moved']);
// Gestes du bar sur l'ordre de la file : rejoués seulement avec --gestes.
const STAFF_GESTURES = new Set(['staff.move', 'staff.undo', 'staff.recalculate']);
// File KaraFun du rejeu : son empreinte ne change jamais (annulation des gestes).
const REPLAY_NATIVE = '0'.repeat(64);
// Gestes sur les titres et les duos : un geste réel que le rejeu n'a pas pu
// faire (titre déjà chanté ou absent dans le rejeu) sort aussi du journal
// rejoué, sinon evening-stats.js le compterait comme fait.
const MUST_MATCH = new Set(['song.requested', 'song.removed', 'song.reordered', 'duo.answered', 'duo.cancelled',
  'duo.left', 'duo.joinRequested', 'duo.joinAnswered', 'duo.joinCancelled', 'duo.openRequested', 'duo.openAccepted',
  'duo.openClosed', 'duo.openReopened', 'person.gaveSpot']);
// Gestes non rejoués dont evening-stats.js tiendrait compte (titres vidés,
// « Pas prêt ») : hors du journal rejoué.
const NOT_IN_JOURNAL = new Set(['staff.queueCleared', 'defer.requested', 'defer.ended']);
const GAP_MS = 9500;     // fin d'un titre → début du suivant quand l'export ne dit rien
const DUO_HOLD_MARGIN_MS = 30000; // server.js : envoi d'un duo sans réponse au plus tard 30 s avant la fin estimée
// Fin de la retenue du duo du prochain passage pendant le titre `current`
// (server.js, duoAnswerHold) : DUO_HOLD_MARGIN_MS avant sa fin rejouée, sans
// l'écart entre deux titres. Fin que le serveur ne connaît pas (titre ajouté
// au bar, Battle, titre sans durée connue) : comme lui, bornée par un titre
// moyen (`slotMs`) compté depuis son début. Relecture (passe 9) : le rejeu
// retenait jusqu'à la vraie fin de ces titres, plus tard que le serveur.
function duoHoldEnd(current, slotMs) {
  const known = current.kind === 'song' && Number(current.sel?.song?.duration) > 0;
  return (known ? current.end : current.start + slotMs) - DUO_HOLD_MARGIN_MS;
}
const SONG_GAP_MS = 20000; // temps entre deux titres compté par la fermeture avant sa mesure (server.js d'avant)
const BATTLE_PRE_GAP_MS = 132000; // scène libre → début d'une Battle (téléphones qui rejoignent), sans mesure
const BATTLE_STAGE_WINDOW_MS = 60000; // écart toléré entre le « playing » d'une Battle et sa scène
const UNCONFIRMED_MS = 15000;  // tentative d'envoi → send.unconfirmed (server.js)
// Causes notées par journalOutlook (server.js), des plus prioritaires (fin de
// soirée en attente, A2) jusqu'au droit d'ajout manquant.
const BLOCKER_PRIORITY = ['evening-end', 'queue-clear', 'restart', 'closing', 'recovered-pending', 'permission'];
const SYNC_SLACK_MS = 5000;    // retard possible de sync() sur ce délai
const DEFAULT_SONG_SEC = 200;   // titre ou passage hors file sans durée connue
const DEFAULT_BATTLE_SEC = 260; // Battle sans fin notée
const ACK_MS = 100;      // accusé de KaraFun après un envoi
// Effort de Timefold par décision : un nombre de mouvements, pas un temps.
// Limité au temps, un solveur privé de processeur (machine chargée) rend
// l'ordre de départ et le bilan change d'une fois à l'autre. Sur la soirée du
// 15 octobre, 1 000 mouvements rendent déjà l'ordre de 3 s de calcul pour
// chacune des 40 demandes ; au bar, 3 s font 26 000 à 450 000 mouvements.
const SOLVER_MOVES = 20000;
const SOLVER_MOVES_MAX = 1_000_000_000;
const SOLVER_CEILING_MS = 30000; // plafond de temps (le plus haut accepté par le solveur)
const SOLVER_TIME_MS = 3000;     // budget de temps seul, comme au bar (--mouvements 0)
const SOLVER_MAIN = 'fr.karafun.plus.solver.Main';

// ------------------------------------------------------------------ horloge
// Une seule horloge par processus : deux rejeux en même temps mélangeraient
// leurs heures (et laisseraient Date.now figé), le second est donc refusé.
const clock = { now: 0, busy: false };
const realNow = Date.now; // l'heure vraie, même pendant un rejeu
async function withClock(fn) {
  if (clock.busy) throw new Error('Un rejeu est déjà en cours dans ce processus : les lancer l’un après l’autre.');
  const real = Date.now;
  clock.busy = true;
  Date.now = () => clock.now;
  try { return await fn(); } finally { Date.now = real; clock.busy = false; }
}
function timeOf(t, tz = 'Europe/Paris') {
  return new Date(t).toLocaleTimeString('fr-FR', { timeZone: tz, hour12: false });
}

// ------------------------------------------------------------------ export
// Export lu, sans rejeu : `input` est le chemin du fichier ou l'objet déjà lu.
function readExport(input) {
  let raw = input;
  if (typeof input === 'string') {
    let text;
    try { text = fs.readFileSync(input, 'utf8'); } catch (err) { throw new UsageError(`Export de soirée introuvable ou illisible : ${input} (${err.code || err.message})`); }
    try { raw = JSON.parse(text); } catch (err) { throw new UsageError(`Export de soirée illisible : ${input} n'est pas du JSON (${err.message})`); }
  }
  if (!raw || !Array.isArray(raw.events)) throw new UsageError('Export de soirée illisible : pas de liste « events ».');
  return raw;
}

// ------------------------------------------------------------------ export fusionné (--soiree)
// Un export d'un journal fusionné (plusieurs nuits sans remise à zéro, avant sa
// réparation, plan du 8 novembre, A4) mêle plusieurs soirées. Ce sont celles du
// bar : les coupures d'eveningBreaks puis les morceaux de planSplit, par
// splitPlan (evening-journal.js), le calcul de la réparation, fait une fois,
// par la version de travail, avant tout rejeu : les deux côtés d'un bilan
// rejouent la même soirée. meta tirée de l'export comme metaOf
// (test/figer-resume.js), sans prénom : evening.id, son fuseau (Europe/Paris
// s'il n'en a pas, comme les heures du rejeu), la table de chaque personne et
// les tables « En solo ». L'export d'un morceau déjà découpé au bar (lignes
// reportées en tête, comme le reconnaît computeStats) reçoit aussi son début,
// l'heure de sa première ligne reportée (pieceMeta, evening-split.js), et un
// split, comme son meta.json : une activité datée d'avant ce début (heure du
// PC reculée) y compte à ce début, et le morceau n'est pas recoupé avant
// lui (A1).
const REPLAY_ZONE = 'Europe/Paris';
function splitExport(raw) {
  const keyed = list => (Array.isArray(list) ? list : []).filter(x => typeof x?.key === 'string' && x.key !== '');
  const carried = raw.events.find(e => e?.carried === true && Number.isFinite(e.t));
  const meta = {
    eveningId: raw.evening?.id ?? null,
    timezone: raw.evening?.timezone || REPLAY_ZONE,
    ...(carried ? { startedAt: carried.t, split: {} } : {}),
    roster: Object.fromEntries(keyed(raw.people).map(p => [p.key, { tableId: typeof p.table === 'string' ? p.table : null }])),
    tables: Object.fromEntries(keyed(raw.tables).map(tb => [tb.key, { individual: !!tb.individual }])),
  };
  return splitPlan({ meta, events: raw.events, citedIds: eveningStats.citedIds });
}

// Ouverture d'une soirée de l'export, celle du menu des soirées du bar (A5) :
// karaokeOf du résumé de computeStats sur ses lignes, comme à la réparation.
// Sans aucune ligne datée, null (« ouverture inconnue ») : rien ne la date.
function openedAtOf(piece) {
  const events = pieceJournal(piece);
  const now = events.reduce((m, e) => (Number.isFinite(e?.t) ? Math.max(m, e.t) : m), -Infinity);
  if (now === -Infinity) return null;
  return karaokeOf(eveningStats.computeStats({ meta: piece.meta, events, now }), events, piece.meta).openedAt;
}

// Soirées de l'export (--soiree liste) : numéro k (à partir de 1), ouverture
// (openedAt, et son libellé du menu des soirées, opening), coupure (cut et
// cutLabel, null pour la dernière) et nombre de lignes de l'export (lines,
// sans les lignes reportées ni la clôture que le découpage ajoute).
function soireesOf(input) {
  const plan = splitExport(readExport(input));
  const n = plan.pieces.length;
  return plan.pieces.map(piece => {
    const openedAt = openedAtOf(piece);
    const cut = piece.k < n ? piece.end : null;
    return { k: piece.k, openedAt, opening: openingLabel(openedAt, plan.timeZone), cut,
      cutLabel: cut == null ? null : openingLabel(cut, plan.timeZone), lines: piece.lines.length };
  });
}

// La soirée à rejouer (--soiree), en export, pour loadEvening : un export d'une
// seule soirée tel quel (avec ou sans --soiree 1) ; d'un export qui en mêle
// plusieurs, la k-ième : ses lignes reportées, qui font son état de départ,
// ses lignes, sa clôture, ses personnes et ses tables (celles de son meta,
// pieceMeta d'evening-split.js). Les statistiques de l'export, celles de la
// soirée fusionnée, ne la décrivent pas : le rejeu n'y compare pas ses
// attentes. Sans numéro, un export fusionné est refusé, comme un numéro de
// trop : une ligne, sans pile. Seule entrée du découpage, pour --soiree comme
// pour les scripts (--reference du lot C, essai réel d'A4). `soiree` : null,
// ou un entier à partir de 1, BigInt au-delà des entiers sûrs (parseArgs).
function soireeOf(input, soiree = null) {
  if (soiree != null && !((Number.isSafeInteger(soiree) || typeof soiree === 'bigint') && soiree >= 1)) {
    throw new RangeError('soireeOf : numéro de soirée entier à partir de 1 attendu.');
  }
  const raw = readExport(input);
  const plan = splitExport(raw);
  const n = plan.pieces.length;
  if (soiree == null && n > 1) {
    const openings = plan.pieces.map(piece => `${piece.k} : ${openingLabel(openedAtOf(piece), plan.timeZone) ?? 'ouverture inconnue'}`);
    const choices = plan.pieces.map(piece => `--soiree ${piece.k}`);
    throw new UsageError(`Cet export mêle ${n} soirées (${openings.join(' ; ')}) : ajoute ${choices.slice(0, -1).join(', ')} ou ${choices.at(-1)}.`);
  }
  if (soiree != null && soiree > n) throw new UsageError(`--soiree ${soiree} : cet export n'a ${n > 1 ? `que ${n} soirées` : 'qu\'une soirée'}.`);
  if (n === 1) return raw;
  const piece = plan.pieces[Number(soiree) - 1];
  const people = new Set(Object.keys(piece.meta.roster || {}));
  const tables = new Set(Object.keys(piece.meta.tables || {}));
  const { stats: _stats, insights: _insights, ...rest } = raw;
  return { ...rest,
    people: Array.isArray(raw.people) ? raw.people.filter(p => people.has(p?.key)) : raw.people,
    tables: Array.isArray(raw.tables) ? raw.tables.filter(tb => tables.has(tb?.key)) : raw.tables,
    events: pieceJournal(piece) };
}

// `input` : chemin du fichier ou objet déjà lu.
function loadEvening(input) {
  const raw = readExport(input);
  const skipped = {};
  // Ligne dupliquée après un arrêt brutal : ignorée, comme dans evening-stats.js.
  const seen = new Set();
  const kept = raw.events
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => {
      const ok = e && typeof e.ev === 'string' && Number.isFinite(e.t) && (e.v == null || e.v === 1);
      if (!ok) skipped[e?.ev || '?'] = (skipped[e?.ev || '?'] || 0) + 1;
      if (!ok || e.seq == null) return ok;
      const key = `${e.boot || ''}:${e.seq}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  // Morceau d'une soirée découpée (A4) : ses lignes reportées, datées de son
  // début, sont son état de départ. Une ligne datée d'avant elles (heure du PC
  // reculée), écrite après elles, compte à leur heure, donc après elles, comme
  // dans evening-stats.js et au découpage (evening-split.js).
  const floor = kept.find(({ e }) => e.carried === true)?.e.t;
  const events = (floor == null ? kept : kept.map(({ e, i }) => ({ e: e.t < floor ? { ...e, t: floor } : e, i })))
    // Ordre des heures, puis des numéros d'ordre, comme evening-stats.js (une
    // horloge qui recule ne mélange pas les gestes du rejeu).
    .sort((a, b) => a.e.t - b.e.t || (Number.isFinite(a.e.seq) && Number.isFinite(b.e.seq) ? a.e.seq - b.e.seq : 0) || a.i - b.i)
    .map(({ e }) => e);
  const people = new Map();
  for (const p of raw.people || []) if (p?.key) people.set(p.key, { key: p.key, table: p.table, name: p.name || p.key });
  for (const e of events) {
    if (e.ev === 'person.joined' && !people.has(e.personId)) people.set(e.personId, { key: e.personId, table: e.tableId, name: e.personId });
  }
  const tables = new Map((raw.tables || []).filter(t => t?.key).map(t => [t.key, { key: t.key, individual: !!t.individual, name: t.name || t.key }]));
  const rules = { ...(events.find(e => e.ev === 'evening.started')?.rules || {}) };
  // Durée réellement jouée par titre et délais réels de lancement du k-ième titre :
  // depuis la fin du précédent (lecture auto) et depuis son envoi.
  const played = new Map();
  const startGaps = [];
  const battleStages = [];
  const stageRecords = [];
  {
    const open = new Map(); let last = null; let lastEnd = null; const sent = new Map();
    for (const e of events) {
      if (e.ev === 'turn.sent') sent.set(e.entryId, e.t);
      else if (e.ev === 'stage.started') {
        const q = e.queueId == null ? null : String(e.queueId);
        // Même titre noté de nouveau (redémarrage pendant la chanson, reprise
        // juste après) : un seul passage, comme evening-stats.js ; la durée
        // jouée notée à sa fin part de la reprise.
        if (q != null && (open.has(q) || last?.q === q)) {
          const st = open.get(q) || last;
          st.resumedAt = e.t;
          open.set(q, st);
          continue;
        }
        open.clear();
        last = { e, q, resumedAt: null, sec: null };
        stageRecords.push(last);
        if (e.source === 'battle') battleStages.push(last);
        open.set(q ?? `#${e.seq ?? e.t}`, last);
        if (e.source === 'queue' || (e.entryId && e.source !== 'battle')) {
          // Premier passage de la soirée : pas de fin précédente (endGap null).
          startGaps.push({ endGap: lastEnd == null ? null : e.t - lastEnd, at: e.t, sendGap: e.t - (sent.get(e.entryId) ?? e.t) });
        }
      } else if (e.ev === 'stage.restarted') {
        // « Relancer depuis le début » : la copie prolonge le même passage,
        // sous sa propre file (evening-stats.js, reopen).
        if (!last) continue;
        for (const [k, v] of open) if (v === last) open.delete(k);
        if (e.queueId != null) last.q = String(e.queueId);
        last.resumedAt = e.t;
        open.set(last.q ?? `#${last.e.seq ?? last.e.t}`, last);
      } else if (e.ev === 'stage.ended') {
        const q = e.queueId == null ? null : String(e.queueId);
        const st = (q != null && open.get(q)) || [...open.values()].at(-1);
        lastEnd = e.t;
        if (!st) continue;
        const playedSec = Number(e.playedSec);
        const endAt = Number.isFinite(playedSec) ? Math.min(e.t, (st.resumedAt ?? st.e.t) + playedSec * 1000) : e.t;
        st.sec = (endAt - st.e.t) / 1000;
        if (st.e.entryId) played.set(st.e.entryId, st.sec);
        for (const [k, v] of open) if (v === st) open.delete(k);
      }
    }
  }
  // Battles lancées par l'application (vote approuvé, ou « sans vote » du
  // bar), ou ajoutées par le bar dans KaraFun et suivies par l'application
  // (battle.external : en file dès cet instant), et jouées : chacune suivie
  // par son scrutin, de la décision à son envoi puis à son début.
  // `preGapMs` : de la scène libérée (ou de l'envoi, scène déjà libre) au
  // début ; `realStart` : son début réel ; `sec` : durée jouée ; `afterGapMs` : de sa fin à la reprise de la
  // file (server.js : « after » retient la file jusqu'au titre suivant lancé
  // par le bar, « resuming », ou directement dans KaraFun, « released » ;
  // ou jusqu'à une Battle « sans vote » du bar ou au vidage de la file, qui
  // remplacent ou effacent le suivi sans reprise notée, battle-vote.js
  // staffLaunch et reset ; sans rien de tout cela, jusqu'au bout). Une
  // Battle écartée, remplacée avant d'être jouée ou jamais jouée n'y est
  // pas. Export sans aucun suivi des Battles (version ancienne) : la Battle
  // jouée qui suit la décision, délai habituel, reprise aussitôt.
  const battles = [];
  const used = new Set();
  {
    const approved = e => (e.ev === 'battle.decided' && e.outcome === 'approved') || e.ev === 'battle.staffLaunch';
    const external = e => e.ev === 'battle.external' && e.ballotId != null &&
      events.some(x => x.ev === 'battle.automation' && x.ballotId === e.ballotId && x.status === 'playing' && x.t >= e.t);
    // Pendant « after », ni vote (propose exige « released ») ni Battle vue
    // dans KaraFun (syncBattle) : seuls ces deux gestes du bar y mettent fin.
    const replaces = e => e.ev === 'battle.staffLaunch' || e.ev === 'staff.queueCleared';
    const followed = events.some(e => e.ev === 'battle.automation');
    for (const d of events.filter(e => approved(e) || external(e))) {
      const mine = e => e.ev === 'battle.automation' && e.t >= d.t && (d.ballotId == null || e.ballotId === d.ballotId);
      // Envoi automatique, ou Battle faite à la main par le bar après un échec
      // (pas d'envoi : la file est retenue dès la décision, server.js).
      const sending = events.find(e => mine(e) && e.status === 'sending');
      const from = sending?.t ?? d.t;
      const playing = events.find(e => mine(e) && e.status === 'playing' && e.t >= from);
      if (!playing) {
        const dismissed = events.some(e => e.ev === 'battle.resolved' && e.outcome === 'dismissed' && e.ballotId === d.ballotId);
        const stage = battleStages.find(st => !used.has(st) && st.e.t >= d.t);
        if (dismissed || followed || !stage) continue;
        used.add(stage);
        battles.push({ decision: d, preGapMs: BATTLE_PRE_GAP_MS, sec: stage.sec, afterGapMs: 0, realStart: stage.e.t });
        continue;
      }
      // Sa scène : celle, hors file, qui démarre avec son « playing » (même si
      // KaraFun ne l'a pas notée comme Battle), jamais une autre plus loin.
      const stage = stageRecords.filter(st => !used.has(st) && !st.e.entryId && st.e.source !== 'queue' &&
        Math.abs(st.e.t - playing.t) <= BATTLE_STAGE_WINDOW_MS)
        .sort((a, b) => Math.abs(a.e.t - playing.t) - Math.abs(b.e.t - playing.t))[0];
      if (stage) used.add(stage);
      const freed = events.filter(e => e.ev === 'stage.ended' && e.t > from && e.t <= playing.t).at(-1)?.t ?? from;
      const after = events.find(e => mine(e) && e.status === 'after' && e.t >= playing.t);
      const resumed = after && events.find(e => e.t >= after.t &&
        ((mine(e) && ['resuming', 'released'].includes(e.status)) || (e !== d && replaces(e))));
      const ended = Number.isFinite(stage?.sec) ? stage.e.t + 1000 * stage.sec : after?.t;
      battles.push({ decision: d, preGapMs: Math.max(0, playing.t - Math.max(from, freed)), sec: stage?.sec ?? null,
        afterGapMs: !after ? 0 : resumed ? Math.max(0, resumed.t - ended) : Infinity, external: d.ev === 'battle.external',
        realStart: playing.t });
    }
  }
  // Passages hors file joués en réel (titre ou Battle ajoutés directement
  // dans KaraFun) : heure de début et durée.
  const outside = stageRecords.filter(st => !st.e.entryId && st.e.source !== 'queue' && !used.has(st))
    .map(st => ({ t: st.e.t, sec: st.sec, source: st.e.source || 'native' }));
  // Arrêts de l'application : rien ne part pendant ces intervalles (rejeu
  // libre). Comme evening-stats.js, chaque redémarrage note la durée de
  // l'arrêt (offlineMs), arrêt propre ou coupure ; sans elle (ancien
  // export), de l'arrêt noté au redémarrage. Arrêt final sans redémarrage :
  // jusqu'au bout.
  const offline = [];
  { let stoppedAt = null;
    for (const e of events) {
      if (e.ev === 'app.stopped') stoppedAt = e.t;
      else if (e.ev === 'app.started') {
        const ms = Number(e.offlineMs);
        if (Number.isFinite(ms)) { if (ms > 0) offline.push([Math.max(events[0].t, e.t - ms), e.t]); }
        else if (stoppedAt != null) offline.push([stoppedAt, e.t]);
        stoppedAt = null;
      }
    }
    if (stoppedAt != null) offline.push([stoppedAt, Infinity]); }
  // Envois impossibles (rejeu libre). Ni réservation ni envoi : application
  // arrêtée ; KaraFun déconnecté (sync() s'arrête), de la phase « offline »
  // à la phase suivante ; envoi interrompu à vérifier (un envoi attend son
  // accusé, sync() ne réserve pas), de la tentative (send.unconfirmed est
  // noté 15 s après ; envoi restauré au redémarrage : depuis celui-ci)
  // jusqu'à un accusé ou une phase scène libre d'une cause moins
  // prioritaire. Envoi seul, le serveur réservant quand même : droit
  // d'ajout manquant, jusqu'à une phase scène libre d'une cause moins
  // prioritaire ou un envoi tenté depuis ; envoi automatique coupé (règle
  // de la soirée, réglage du bar, phase « auto-off », ou laissé coupé par
  // un envoi restauré au redémarrage), jusqu'au réglage remis, une phase
  // « push-delay » ou un envoi tenté depuis. journalOutlook ne note sa
  // cause que scène libre (« singing » n'en a jamais) : une coupure faite
  // pendant un titre sans autre trace n'est vue qu'à la fin de celui-ci.
  // KaraFun joue encore ce qu'il a.
  const noReserve = [...offline], noSend = [...offline];
  { const above = k => [...BLOCKER_PRIORITY.slice(0, BLOCKER_PRIORITY.indexOf(k) + 1), 'offline'];
    const listOf = k => k === 'link' || k === 'recovered-pending' ? noReserve : noSend;
    const open = { link: null, permission: null, 'recovered-pending': null, auto: rules.auto === false ? events[0]?.t ?? 0 : null };
    const close = (k, t) => { if (open[k] != null) { listOf(k).push([open[k], t]); open[k] = null; } };
    let appStart = -Infinity, lastSent = -Infinity, unconfirmedAt = -Infinity;
    // Titres dont l'envoi a été annulé (vidage avec envoi en cours : tout
    // titre ; départ marqué par le bar ou départ d'une table : titres de ces
    // personnes) puis lancés quand même pendant un vidage en cours ou arrêté :
    // server.js ne note leur turn.sent qu'au lancement (sans vidage, aucun :
    // cancelledByClear), daté de l'accusé silencieux (uncommitted), reçu
    // après l'annulation ou dans la même milliseconde, et le titre a été
    // demandé avant elle (le vidage efface toutes les listes, le départ
    // celles de ses personnes : tout autre titre envoyé ensuite a été demandé
    // après ; un accusé reçu titre déjà sur scène note son turn.sent daté de
    // la tentative, avant l'annulation : envoi ordinaire). Cet accusé est
    // rejoué à sa date, avec le redémarrage qui a pu restaurer l'envoi entre
    // l'annulation et lui ; le lancement, lui, n'est pas une preuve d'envoi.
    const starts = [], requestedAt = new Map(), cancels = [], silentAcks = [], cancelledLaunches = new Set();
    for (const e of events) {
      if (e.ev === 'app.started') starts.push(e.t);
      else if (e.ev === 'song.requested') requestedAt.set(e.entryId, e.t);
      else if (e.ev === 'staff.queueCleared') { if (e.pendingCancelled) cancels.push([e.t, null]); }
      else if (e.ev === 'person.left') { if (e.by === 'staff') cancels.push([e.t, e.personId]); }
      else if (e.ev === 'table.left') { for (const pid of e.personIds || []) cancels.push([e.t, pid]); }
      else if (e.ev === 'turn.sent') {
        const at = Number(e.sentAt) || e.t, owner = e.ownerId ?? e.ids?.[0], asked = requestedAt.get(e.entryId) ?? -Infinity;
        const cancel = cancels.find(([t, pid]) => (pid == null || pid === owner) && asked < t && t <= at);
        if (!cancel) continue;
        cancelledLaunches.add(e);
        silentAcks.push({ t: at, silentAck: true, restart: starts.find(t => t > cancel[0] && t <= at) });
      }
    }
    for (const e of [...events, ...silentAcks].sort((a, b) => a.t - b.t)) {
      if (e.silentAck) {
        // Fin de l'envoi interrompu (le sien : rien d'autre n'est envoyé
        // avant son accusé) ; restauré par un redémarrage, il attendait
        // depuis celui-ci et laisse l'envoi automatique coupé (comme plus bas).
        close('recovered-pending', e.t);
        if (e.restart != null) { noReserve.push([e.restart, e.t]); open.auto ??= e.t; }
        lastSent = e.t;
      } else if (e.ev === 'app.started') appStart = e.t;
      else if (e.ev === 'karaoke.phase') {
        if (e.blocker === 'offline') open.link ??= e.t;
        else close('link', e.t);
        for (const k of ['permission', 'recovered-pending']) {
          if (e.blocker !== k) { if (e.blocker && !above(k).includes(e.blocker)) close(k, e.t); continue; }
          // Envoi interrompu sans send.unconfirmed depuis le redémarrage :
          // restauré par lui, en attente depuis.
          open[k] ??= k === 'recovered-pending' && unconfirmedAt < appStart ? Math.max(appStart, lastSent) : e.t;
        }
        if (e.blocker === 'auto-off') open.auto ??= e.t;
        if (e.blocker === 'push-delay') close('auto', e.t);
      } else if (e.ev === 'send.unconfirmed') {
        unconfirmedAt = e.t;
        open['recovered-pending'] ??= Math.max(lastSent, e.t - UNCONFIRMED_MS - SYNC_SLACK_MS);
      } else if (e.ev === 'settings.changed' && e.setting === 'auto') {
        if (e.to === false) open.auto ??= e.t;
        else if (e.to === true) close('auto', e.t);
      } else if (e.ev === 'turn.sent') {
        if (cancelledLaunches.has(e)) continue;
        const at = Number(e.sentAt) || e.t;
        close('recovered-pending', e.t);
        // Envoi tenté avant un redémarrage, accusé après : en attente depuis
        // le redémarrage qui a suivi la tentative, puis envoi automatique
        // laissé coupé (restoreNight ; /api/staff/settings refuse de le
        // remettre d'ici là). Non notés : la tentative elle-même, et l'envoi
        // automatique remis par « Envoi interrompu vérifié ».
        if (at < appStart) {
          noReserve.push([starts.find(t => t > at), e.t]);
          open.auto ??= e.t;
        } else for (const k of ['permission', 'auto']) if (open[k] != null && at >= open[k]) close(k, e.t);
        lastSent = e.t;
      }
    }
    for (const k in open) close(k, Infinity);
    noSend.push(...noReserve.slice(offline.length)); }
  const timezone = raw.evening?.timezone || REPLAY_ZONE;
  const realPassages = passagesFromEvents(events);
  // Attentes de evening-stats.js présentes dans l'export (vérification de la définition).
  const exportWaits = new Map();
  for (const st of raw.stats?.timeline?.stages || []) if (st.entryId && st.waitSec != null) exportWaits.set(st.entryId, st.waitSec);
  return { raw, events, people, tables, rules, played, startGaps, battles, outside, noReserve, noSend,
    timezone, realPassages, exportWaits, skipped };
}

// Passages réels, tels que evening-stats.js les reconstruit (même titre
// relancé = un passage, invitée retirée avant le lancement exclue, duo noté
// par le bar ajouté ou annulé), avec le « nouveau tour » noté à l'envoi.
function passagesFromEvents(events) {
  const newRound = new Map();
  for (const e of events) if (e.ev === 'turn.sent' && e.entryId) newRound.set(e.entryId, !!e.newRound);
  return statsOf(events).timeline.stages.map(st => ({ entryId: st.entryId || null, ids: st.ids, start: st.start,
    end: st.end ?? st.start, source: st.source, title: st.title || '', newRound: !!newRound.get(st.entryId) }));
}

// Soirée déjà chargée par loadEvening, ou chemin / export à charger.
const asEvening = evening => (evening?.events && evening.realPassages ? evening : loadEvening(evening));

// Statistiques de evening-stats.js sur un journal (gardées pour chaque
// tableau d'événements : la soirée réelle est relue plusieurs fois).
const statsCache = new WeakMap();
function statsOf(events) {
  if (!statsCache.has(events)) {
    statsCache.set(events, eveningStats.computeStats({ events, now: events.reduce((m, e) => Math.max(m, e.t), 0) }));
  }
  return statsCache.get(events);
}

// Événements qui ouvrent, ferment ou prolongent un passage sur scène.
const STAGE_SEQ = new Set(['stage.started', 'stage.ended', 'stage.restarted']);
// Événements de passage que le rejeu libre remplace par les siens.
const STAGE_EVENTS = new Set(['stage.started', 'stage.ended', 'stage.restarted', 'turn.sent', 'turn.unsent',
  'duo.improvised', 'duo.improvisedCancelled', 'duo.improvisedReplaced']);
// Journal du rejeu libre : les événements réels (demandes, duos, retraits,
// départs, connexions…) et les passages rejoués à la place des passages réels,
// avec leur envoi (la rotation compte un passage à son envoi). `skip` : gestes
// réels que le rejeu n'a pas pu faire (retrait d'un titre déjà chanté dans le
// rejeu, demande refusée). Les gestes non rejoués de NOT_IN_JOURNAL n'y sont
// pas non plus. `added` : gestes que le rejeu a faits en plus, juste après
// celui qui les a causés ; `aliases` : geste → { from, to } : après lui, les
// gestes réels sur le titre `from` visent le titre `to` (même chanson
// redemandée par « remplacer » : le rejeu chante l'ancien titre). `own` :
// gestes du rejeu lui-même, à leur heure rejouée (choix d'office de l'envoi
// rejoué), avant un passage envoyé à la même heure.
function replayJournal(ev, passages, skip = new Set(), aliases = new Map(), added = new Map(), own = []) {
  const target = new Map();
  const merged = [];
  for (const e of ev.events) {
    if (STAGE_EVENTS.has(e.ev) || NOT_IN_JOURNAL.has(e.ev) || skip.has(e)) continue;
    let x = target.has(e.entryId) ? { ...e, entryId: target.get(e.entryId) } : e;
    if (Array.isArray(x.replacedEntryIds) && x.replacedEntryIds.some(id => target.has(id))) {
      x = { ...x, replacedEntryIds: x.replacedEntryIds.map(id => target.get(id) ?? id) };
    }
    merged.push({ e: x, order: merged.length });
    for (const a of added.get(e) || []) merged.push({ e: a, order: merged.length });
    if (aliases.has(e)) target.set(aliases.get(e).from, aliases.get(e).to);
  }
  for (const e of own) merged.push({ e, order: merged.length });
  passages.forEach((st, k) => {
    const queueId = `rejeu-${k}`;
    if (st.sentAt != null && st.source === 'queue') {
      merged.push({ order: 1e9 - 1, e: { v: 1, t: st.sentAt, ev: 'turn.sent', queueId, entryId: st.entryId,
        ids: st.ids, ownerId: st.ids[0] || null } });
    }
    merged.push({ order: 1e9 + 2 * k, e: { v: 1, t: st.start, ev: 'stage.started', queueId, entryId: st.entryId,
      ids: st.ids, ownerId: st.ids[0] || null, source: st.source === 'queue' ? 'queue' : st.source, title: st.title } });
    merged.push({ order: 1e9 + 2 * k + 1, e: { v: 1, t: st.end, ev: 'stage.ended', queueId,
      playedSec: Math.round((st.end - st.start) / 1000) } });
  });
  merged.sort((a, b) => a.e.t - b.e.t || a.order - b.order);
  return merged.map(({ e }, i) => ({ ...e, seq: i + 1, boot: 'rejeu' }));
}

// Attente de chaque passage de la file, calculée par evening-stats.js sur le
// journal `events` (la soirée par défaut). Les autres passages (Battle, titre
// hors file) n'ont pas d'attente.
function computeWaits(passages, ev, events = ev.events) {
  const stats = statsOf(events);
  const waits = new Map(stats.timeline.stages.filter(st => st.entryId && st.waitSec != null).map(st => [st.entryId, st]));
  return passages.filter(st => st.source === 'queue' && st.ids.length && waits.has(st.entryId)).map(st => {
    const { waitSec, readySince } = waits.get(st.entryId);
    // Début de l'attente : celui de evening-stats.js (le temps sans titre
    // n'est pas dans waitSec).
    return { ...st, owner: st.ids[0], readyAt: readySince ?? st.start - waitSec * 1000, waitSec };
  });
}

// Plus longue attente sans monter sur scène de chaque personne (invité compris).
function stageWaitsOf(events) {
  return Object.fromEntries(statsOf(events).singers.filter(x => x.stageWaits?.n)
    .map(x => [x.id, { n: x.stageWaits.n, guestN: x.stageWaits.guestN, maxSec: x.stageWaits.maxSec, avgSec: x.stageWaits.avgSec }]));
}

// ------------------------------------------------------------------ statistiques (comme evening-stats.js)
function quantile(list, q) {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}
function summary(waitsSec) {
  const n = waitsSec.length;
  const min = x => x == null ? null : Math.round(x / 6) / 10;
  return { n, avgMin: n ? min(waitsSec.reduce((a, b) => a + b, 0) / n) : null, medianMin: min(eveningStats.median(waitsSec)),
    p90Min: min(quantile(waitsSec, 0.9)), maxMin: n ? min(Math.max(...waitsSec)) : null,
    over45: waitsSec.filter(x => x >= 2700).length, over60: waitsSec.filter(x => x >= 3600).length };
}

// ------------------------------------------------------------------ version de l'ordonnanceur
// Version de travail : ce dépôt. Une autre version (bilan avant/après) : un
// dossier de sources, ou une révision git extraite une fois par commit dans
// le dossier git du dépôt (`.git/karafun-rejeu/<sha>`, propre à l'utilisateur
// et jamais suivi ; KARAFUN_REJEU_CACHE pour un autre dossier), les 5 plus
// récentes gardées. Seuls scheduler.js et ce qu'il charge (lib/scheduler,
// solver/bridge.js, song-repeats.js) viennent de l'autre version ; le rejeu
// et la mesure (evening-stats.js) restent ceux d'aujourd'hui.
const CURRENT = { label: 'version de travail', dir: ROOT, Scheduler, extracted: false };
const codeCache = new Map();
function git(args) {
  try { return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (_) { return null; }
}
function cacheRoot() {
  let root = process.env.KARAFUN_REJEU_CACHE ? path.resolve(process.env.KARAFUN_REJEU_CACHE) : null;
  if (!root) {
    const common = git(['rev-parse', '--git-common-dir']);
    if (!common) throw new UsageError('--avant <révision> : dépôt git introuvable ; donner plutôt un dossier de sources.');
    root = path.join(path.resolve(ROOT, common), 'karafun-rejeu');
  }
  const unsafe = message => new UsageError(`Cache des versions extraites non sûr (${root}) : ${message} ; ` +
    'donner un dossier à soi avec KARAFUN_REJEU_CACHE.');
  // Parents : un dossier modifiable par d'autres sans sticky bit laisserait
  // remplacer le cache après ce contrôle (règle de StrictModes d'OpenSSH).
  // Vérifiés avant de créer quoi que ce soit, puis sur le chemin réel.
  const checkParents = from => {
    if (!process.getuid) return;
    for (let dir = from; ; dir = path.dirname(dir)) {
      const p = fs.statSync(dir);
      if ((p.uid !== process.getuid() && p.uid !== 0) || ((p.mode & 0o022) && !(p.mode & 0o1000))) {
        throw unsafe(`le dossier ${dir} peut être modifié par d'autres`);
      }
      if (dir === path.dirname(dir)) break;
    }
  };
  let existing = path.dirname(root);
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  checkParents(fs.realpathSync(existing));
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  // Le code extrait ici est exécuté : dossier à soi, que nul autre ne peut modifier.
  const st = fs.lstatSync(root);
  if (st.isSymbolicLink() || (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o022)))) {
    throw unsafe('il doit être à l\'utilisateur, sans droit d\'écriture pour les autres');
  }
  const real = fs.realpathSync(root);
  checkParents(path.dirname(real));
  return real;
}
const EXTRACTED_OK = '.rejeu-ok';
const HOUR = 3600_000;
// Extraction terminée par l'outil : marqueur au nom de la révision.
const extracted = (root, name) => {
  try { return fs.readFileSync(path.join(root, name, EXTRACTED_OK), 'utf8') === `${name}\n`; } catch (_) { return false; }
};
const ageMs = file => realNow() - fs.statSync(file).mtimeMs;
// Extraction d'une révision : index temporaire (ni l'index ni la copie de
// travail du dépôt ne bougent), dans un dossier temporaire renommé d'un coup ;
// un autre rejeu qui a fini avant garde la sienne.
function extract(root, sha, label) {
  const dir = path.join(root, sha);
  if (extracted(root, sha)) { fs.utimesSync(dir, new Date(), new Date()); return dir; }
  // Dossier sans marqueur laissé il y a plus d'une heure : abandonné.
  if (fs.existsSync(dir) && ageMs(dir) > HOUR) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  const tmp = fs.mkdtempSync(path.join(root, `${sha}.tmp-`));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, '.rejeu-index') };
    const run = args => execFileSync('git', ['-C', ROOT, ...args], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    run(['read-tree', sha]);
    run(['checkout-index', '-a', '-f', `--prefix=${tmp.split(path.sep).join('/')}/`]);
    fs.rmSync(env.GIT_INDEX_FILE, { force: true });
    fs.writeFileSync(path.join(tmp, EXTRACTED_OK), `${sha}\n`);
    // Windows peut refuser un instant le renommage d'un dossier tout juste écrit (antivirus).
    try { renameRetry(tmp, dir); } catch (err) {
      if (!extracted(root, sha)) throw err;
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    }
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    throw new UsageError(`--avant : extraction de ${label} impossible (${String(err.message).split('\n')[0]})`);
  }
  // Ménage : seulement ce que l'outil a extrait. Les 5 révisions les plus
  // récemment utilisées sont gardées ; une copie interrompue (arrêt pendant
  // l'extraction) part au bout d'une heure.
  const entries = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
  for (const d of entries) {
    if (/^[0-9a-f]{40}([0-9a-f]{24})?\.tmp-/.test(d.name) && ageMs(path.join(root, d.name)) > HOUR) {
      fs.rmSync(path.join(root, d.name), { recursive: true, force: true, maxRetries: 3 });
    }
  }
  const kept = entries.filter(d => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(d.name) && extracted(root, d.name))
    .map(d => ({ name: d.name, t: fs.statSync(path.join(root, d.name)).mtimeMs })).sort((a, b) => b.t - a.t);
  for (const old of kept.slice(5)) if (old.name !== sha) fs.rmSync(path.join(root, old.name), { recursive: true, force: true, maxRetries: 3 });
  return dir;
}
// `where` : révision git ou dossier de sources ; rien : la version de travail.
function loadCode(where) {
  if (where == null) return CURRENT;
  let dir, label, extracted = false;
  if (fs.existsSync(where) && fs.statSync(where).isDirectory()) {
    // Chemin réel : celui que require écrit dans les traces d'appels.
    label = path.resolve(where); dir = fs.realpathSync(where);
  } else {
    const sha = git(['rev-parse', '--verify', '--quiet', `${where}^{commit}`]);
    if (!sha) throw new UsageError(`--avant : « ${where} » n'est ni un dossier ni une révision git de ce dépôt.`);
    // Un sha court donné tel quel n'est pas répété.
    label = sha.startsWith(where) ? sha.slice(0, 7) : `${where} (${sha.slice(0, 7)})`; extracted = true;
    dir = extract(cacheRoot(), sha, label);
  }
  // Version déjà chargée depuis ce dossier (même cache, même révision).
  if (codeCache.has(dir)) return { ...codeCache.get(dir), label };
  const file = path.join(dir, 'scheduler.js');
  if (!fs.existsSync(file)) throw new UsageError(`--avant : pas de scheduler.js dans ${dir}`);
  let loaded;
  try { loaded = require(file); } catch (err) {
    throw new UsageError(`--avant : chargement de ${file} impossible (${String(err.message).split('\n')[0]})`);
  }
  const code = { label, dir, Scheduler: loaded.Scheduler, extracted };
  if (typeof code.Scheduler !== 'function') throw new UsageError(`--avant : ${file} n'exporte pas Scheduler`);
  codeCache.set(dir, code);
  return code;
}

// Jar plus ancien que les sources Java de sa version : les règles de Timefold
// ne seraient pas celles du code mesuré.
function staleJar(jar, dir) {
  const src = path.join(dir, 'solver', 'src');
  if (!fs.existsSync(src)) return false;
  const built = fs.statSync(jar).mtimeMs;
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).some(f =>
    f.isDirectory() ? walk(path.join(d, f.name)) : fs.statSync(path.join(d, f.name)).mtimeMs > built);
  const pom = path.join(dir, 'solver', 'pom.xml');
  return walk(src) || (fs.existsSync(pom) && fs.statSync(pom).mtimeMs > built);
}

// Construction du jar d'une autre version : au plus MVN_TIMEOUT_MS (premier
// téléchargement des dépendances compris) ; un verrou plus vieux que
// LOCK_STALE_MS (toujours plus long) a été laissé par une construction
// interrompue.
const MVN_TIMEOUT_MS = 20 * 60_000;
const LOCK_STALE_MS = 25 * 60_000;
// Reprise d'un verrou abandonné : un seul rejeu à la fois (fichier de reprise
// créé d'un coup), qui revérifie l'âge du verrou avant de le prendre. Une
// reprise interrompue (plus d'une minute) est effacée : relancer.
function takeOverLock(lock) {
  const claim = `${lock}.reprise`;
  try { fs.closeSync(fs.openSync(claim, 'wx')); } catch (err) {
    try { if (err.code === 'EEXIST' && ageMs(claim) > 60_000) fs.rmSync(claim, { force: true }); } catch (_) { /* rendue entre-temps */ }
    return false;
  }
  try {
    let age;
    try { age = ageMs(lock); } catch (_) { return false; } // rendu entre-temps : relancer
    if (age < LOCK_STALE_MS) return false;
    fs.writeFileSync(lock, '');
    return true;
  } finally { fs.rmSync(claim, { force: true }); }
}

function resolveJar(solver, code = CURRENT) {
  if (!solver) return null;
  if (typeof solver === 'string') {
    if (!fs.existsSync(solver)) throw new UsageError(`Jar Timefold introuvable : ${solver}`);
    return solver;
  }
  // Révision extraite : son solveur est construit une fois, gardé avec elle ;
  // seul un jar dont la construction a abouti (marqueur) sert.
  const built = path.join(code.dir, 'solver', '.rejeu-jar-ok');
  let jar = code.extracted && !fs.existsSync(built) ? null : jarsIn(code.dir).find(fs.existsSync);
  if (!jar && code.extracted) {
    const lock = path.join(code.dir, 'solver', '.rejeu-mvn.lock');
    const busy = () => new UsageError(`Jar Timefold de ${code.label} : construction déjà en cours (${lock}) ; relancer ensuite.`);
    try {
      try { fs.closeSync(fs.openSync(lock, 'wx')); } catch (err) {
        if (err.code !== 'EEXIST' || !takeOverLock(lock)) throw busy();
      }
      // Windows : mvn.cmd passe par le shell, chemin entre guillemets (espaces).
      const pom = path.join(code.dir, 'solver', 'pom.xml');
      const win = process.platform === 'win32';
      execFileSync('mvn', ['-q', '-B', '-DskipTests', 'package', '-f', win ? `"${pom}"` : pom],
        { stdio: ['ignore', 'pipe', 'pipe'], shell: win, timeout: MVN_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
      fs.writeFileSync(built, '');
    } catch (err) {
      if (err instanceof UsageError) throw err;
      fs.rmSync(lock, { force: true });
      // Cause : la première ligne [ERROR] de Maven qui dit quelque chose (sur
      // sa sortie standard ; « COMPILATION ERROR : » annonce la suivante), sinon
      // la première ligne de l'erreur qui ne vient pas de Java (« Picked up
      // JAVA_TOOL_OPTIONS », WARNING) : JAVA_HOME faux, mvn introuvable sous
      // Windows (cmd.exe) ; sinon la commande en échec ou mvn introuvable.
      const lines = out => String(out || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const cause = lines(err.stdout).concat(lines(err.stderr))
        .find(l => l.startsWith('[ERROR]') && !/^\[ERROR\]\s*COMPILATION ERROR\b/.test(l)) ||
        lines(err.stderr).find(l => !/^(Picked up |WARNING:)/.test(l)) || err.message.split('\n')[0];
      throw new UsageError(`Jar Timefold de ${code.label} : construction par Maven impossible (${cause}) ; ` +
        'donner --solveur-avant <jar> ou retirer --solveur.');
    }
    fs.rmSync(lock, { force: true });
    jar = jarsIn(code.dir).find(fs.existsSync);
  }
  if (!jar) {
    throw new UsageError(code === CURRENT ?
      'Jar Timefold absent (solver/target/karafun-solver.jar) : construire le solveur ou retirer --solveur.' :
      `Jar Timefold absent pour ${code.label} : le construire dans ${path.join(code.dir, 'solver')}, ou donner --solveur-avant <jar>.`);
  }
  return jar;
}

// ------------------------------------------------------------------ contexte de rejeu
function makeContext(ev, opts) {
  const code = loadCode(opts.code);
  const overrides = { ...(opts.options || {}) };
  const rules = { ...ev.rules, ...overrides };
  // Soirée d'avant la file d'attente : sans cette ligne, le code d'aujourd'hui
  // la rejouerait dans son mode par défaut, qui n'était pas le sien.
  if (rules.waitLine === undefined) rules.waitLine = false;
  const schedOpts = {};
  for (const k of SCHED_RULES) if (rules[k] !== undefined) schedOpts[k] = rules[k];
  // « Je suis là » obligatoire : ni les confirmations ni les passages laissés
  // faute de réponse ne sont rejoués ; sans cela le rejeu ne chanterait rien.
  const warnings = [];
  if (schedOpts.requirePresence) {
    schedOpts.requirePresence = false;
    warnings.push('« Je suis là » obligatoire non rejoué (confirmations, passages laissés faute de réponse) : rejeu fait sans');
  }
  const s = new code.Scheduler(schedOpts);
  for (const m of ['_maybeRequestSolver', '_scheduleRefine', '_requestSolver', 'solverContextFingerprint', 'select', 'reserveNext', 'commit']) {
    if (typeof s[m] !== 'function') throw new UsageError(`${code.label} : pas de méthode ${m}, version trop éloignée de l'outil de rejeu.`);
  }
  // Le rejeu demande lui-même le plan à chaque décision (ensurePlan) : pas de
  // calcul lancé en tâche de fond ni d'optimisation continue.
  s._maybeRequestSolver = () => false;
  s._scheduleRefine = () => {};
  s.solverBridge = null;
  // « Duos uniquement » : un duo ouvert sans partenaire ne part pas (règle
  // lue par l'ordonnanceur ; une version d'avant le duo ouvert l'ignore).
  s.duoOnlyRule = () => !!ctx.duoOnly;
  // Titre qu'un appel annonce à toute la salle (refus, retrait ou départ en
  // « Duos uniquement », « Changer de partenaire ») : celui que la soirée a
  // rouvert (duo.openReopened). Le serveur ne rouvre qu'un titre au texte du
  // catalogue, jamais pendant son envoi, ce que le journal ne dit pas
  // autrement : sans cette règle, le rejeu retenait hors de la file un refus
  // que la soirée avait laissé partir en solo (relecture, passe 12). « Duos
  // uniquement » imposé par --option là où la soirée ne l'avait pas : le
  // journal ne dit rien des titres que cette règle aurait rouverts, tous
  // peuvent l'être, comme avant. Là où elle l'avait, dès le début ou allumé en
  // cours de soirée (`recordedDuoOnly`, suivi même remplacé par --option),
  // seuls ceux du journal : une option qui ne changeait rien retenait un refus
  // parti en solo (relecture, passe 12).
  const reopenedReal = new Set(ev.events.filter(e => e.ev === 'duo.openReopened').map(e => e.entryId));
  s.openCallRule = song => (ctx.duoOnly && !ctx.recordedDuoOnly) || reopenedReal.has(ctx.rep2real.get(song?.entryId));
  const ctx = { ev, s, rules, overrides, duoOnly: !!rules.duoOnly, recordedDuoOnly: !!ev.rules.duoOnly, key2pid: new Map(), pid2key: new Map(), real2rep: new Map(), rep2real: new Map(),
    notes: [], ignored: {}, notReplayed: {}, gestures: opts.gestures ? {} : null, barGestures: [],
    decisions: [], budget: opts.budget || SOLVER_TIME_MS, moves: 0, solver: null, jar: null,
    solverDir: null, code, warnings, plans: { asked: 0, ok: 0, failed: 0, lastError: null, ceiling: 0, retried: 0, line: 0 }, unapplied: new Set(), aliases: new Map(), added: new Map(),
    // Déplacements de table (C5) : lignes déjà refaites avec leur bloc, blocs
    // refusés pour un duo dans KaraFun (refaits dès que possible), tables de
    // chaque instant données par le rejeu, titres envoyés du rejeu (reçus).
    moveDone: new Set(), pendingMoves: [], seatMoves: [], liveSels: () => [],
    requestedAt: new Map(ev.events.filter(e => e.ev === 'song.requested').map(e => [e.entryId, e.t])) };
  // Banc d'essai (test/banc-rotation.js) : il tient lui-même le solveur, à
  // l'heure du rejeu, et suit chaque étape (runFree).
  ctx.banc = opts.banc || null;
  ctx.banc?.contexte(ctx);
  const jar = resolveJar(opts.solver, code);
  if (jar) {
    const { TimefoldBridge } = require(path.join(code.dir, 'solver', 'bridge'));
    const moves = opts.moves ?? SOLVER_MOVES;
    let limited = moves ? movesLimited(code, jar, moves) : null;
    if (limited?.reason) {
      ctx.warnings.push(`limite de ${count(moves)} mouvements non appliquée (${limited.reason} dans ${code.label}) : ` +
        'Timefold limité au temps, résultat qui dépend de la charge de la machine');
      limited = null;
    }
    if (limited) { ctx.moves = moves; ctx.solverDir = limited.dir; ctx.budget = opts.budget || SOLVER_CEILING_MS; }
    // Java de la version de travail (runtime du kit s'il est là) des deux côtés.
    s.solverBridge = new TimefoldBridge({ jar, settleMs: 0, ...(fs.existsSync(BUNDLED_JAVA) ? { java: BUNDLED_JAVA } : {}),
      ...(limited ? { spawn: limited.spawn } : {}) });
    ctx.solver = s.solverBridge; ctx.jar = jar;
    // Solveur qui peut couper la recherche qu'il vient de recevoir (`racy`) :
    // chaque demande est faite deux fois et la réponse au meilleur score est
    // gardée. Avec la limite de mouvements et la même graine, une recherche
    // coupée suit le début du chemin de la recherche complète : son score ne
    // la dépasse jamais. Seconde demande en échec : la première reste.
    const solve = ctx.solver.solve.bind(ctx.solver);
    ctx.solver.solve = async (request, o) => {
      let response = await solve(request, o);
      if (limited?.racy) {
        ctx.plans.retried++;
        const again = await solve(request, o).catch(() => null);
        if (again && scoreBelow(response.score, again.score)) response = again;
      }
      ctx.solverElapsedMs = Number(response?.elapsedMs);
      return response;
    };
    if (!(code.extracted && typeof opts.solver === 'string') && staleJar(jar, code.dir)) {
      ctx.warnings.push(`jar Timefold plus ancien que ${path.join(code.dir, 'solver', 'src')} : reconstruire (mvn -q -DskipTests package -f ${path.join(code.dir, 'solver', 'pom.xml')})`);
    }
  }
  return ctx;
}

// Configuration Timefold de cette version, avec une limite de mouvements, placée
// avant le jar dans le classpath : Main la relit pour chaque budget et n'y
// change que la limite de temps, qui reste un plafond. Ni le jar ni le
// solveur du bar ne changent. Dossier privé (mkdtemp), effacé en fin de rejeu.
// `racy` : Main.java lit la recherche en cours APRÈS avoir déposé la ligne
// reçue (avant le 17 octobre 2026) ; il peut alors couper la recherche de
// cette ligne même, qui rend l'ordre de départ (rare, machine chargée).
function movesLimited(code, jar, moves) {
  const solver = path.join(code.dir, 'solver', 'src', 'main');
  let xml, main;
  try {
    main = fs.readFileSync(path.join(solver, 'java', ...SOLVER_MAIN.split('.')) + '.java', 'utf8');
    xml = fs.readFileSync(path.join(solver, 'resources', 'solverConfig.xml'), 'utf8');
  } catch (_) { return { reason: 'configuration du solveur introuvable' }; }
  // Une seule terminaison, celle du solveur, sans limite de mouvements à elle.
  if (!main.includes('createFromXmlResource("solverConfig.xml")') || xml.split('<termination>').length !== 2 ||
    !xml.includes('</termination>') || xml.includes('moveCountLimit')) return { reason: 'configuration du solveur non reconnue' };
  const put = main.indexOf('inbox.put(line)'), get = main.indexOf('active.get()');
  const racy = put < 0 || get < 0 || put < get;
  // Rejeu interrompu (Ctrl+C) : son dossier reste ; effacé un jour après.
  for (const f of fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('rejeu-timefold-'))) {
    try {
      const old = path.join(os.tmpdir(), f), st = fs.lstatSync(old);
      if (st.isDirectory() && st.uid === (process.getuid?.() ?? st.uid) && realNow() - st.mtimeMs > 24 * HOUR) {
        fs.rmSync(old, { recursive: true, force: true, maxRetries: 3 });
      }
    } catch (_) { /* effacé entre-temps */ }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rejeu-timefold-'));
  fs.writeFileSync(path.join(dir, 'solverConfig.xml'),
    xml.replace('</termination>', `  <moveCountLimit>${moves}</moveCountLimit>\n  </termination>`), { mode: 0o600 });
  const classpath = dir + path.delimiter + path.resolve(jar);
  return { dir, racy, spawn: (cmd, args, o) => {
    const k = args.indexOf('-jar');
    return spawn(cmd, k < 0 ? args : [...args.slice(0, k), '-cp', classpath, SOLVER_MAIN, ...args.slice(k + 2)], o);
  } };
}
function closeSolver(ctx) {
  if (ctx.solver) ctx.solver.close();
  // Java encore en train de s'arrêter (Windows) : le ménage suivant l'effacera.
  try { if (ctx.solverDir) fs.rmSync(ctx.solverDir, { recursive: true, force: true, maxRetries: 3 }); } catch (_) { /* gardé */ }
}
const count = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
// Score Timefold « 0hard/-32medium/-40soft » : a strictement moins bon que b.
function scoreBelow(a, b) {
  const parse = t => /^(-?\d+)hard\/(-?\d+)medium\/(-?\d+)soft$/.exec(String(t))?.slice(1).map(Number);
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  const k = x.findIndex((v, i) => v !== y[i]);
  return k >= 0 && x[k] < y[k];
}

const keyOf = (ctx, pid) => ctx.pid2key.get(pid) || pid;
// Après la boucle du rejeu, « à la fin » plutôt que l'heure de l'horloge,
// qui diffère d'une version à l'autre (même note des deux côtés du bilan).
const note = (ctx, msg) => ctx.notes.push(`${ctx.done ? 'à la fin,' : timeOf(clock.now, ctx.ev.timezone)} ${msg}`);

// Plan Timefold à jour pour l'état courant, attendu avant la décision.
async function ensurePlan(ctx) {
  const s = ctx.s;
  if (!ctx.solver) return;
  const fp = s.solverContextFingerprint();
  if (s.solverPlan && s.solverPlan.fingerprint === fp) return;
  s.solverPlan = null;
  s.solverRequestedFingerprint = null;
  // « File d'attente » (lib/scheduler/line.js) : l'ordre vient des places, le
  // serveur ne demande rien à Timefold (_maybeRequestSolver) et le rejeu non
  // plus. Décisions comptées (`line`) : l'en-tête ne doit pas laisser croire
  // que Timefold a décidé. Une version d'avant ce mode n'a pas _lineOn.
  if (s._lineOn?.()) { ctx.plans.line++; return; }
  const started = s._requestSolver(fp, { budgetMs: ctx.budget, forced: true });
  // Moins de deux titres : rien à ordonner, ce n'est pas une demande à Timefold.
  if (!started && !s.solverLastError) return;
  ctx.plans.asked++;
  // Échec ou solveur indisponible : ordre local, compté et signalé au rapport.
  ctx.solverElapsedMs = null;
  const ok = started && s.solverPromise ? await s.solverPromise.catch(() => false) : false;
  // Plafond de temps atteint avant la limite de mouvements : machine trop
  // chargée (temps du calcul rendu par le solveur, démarrage de Java exclu).
  if (ok && ctx.moves && ctx.solverElapsedMs >= ctx.budget) ctx.plans.ceiling++;
  if (ok) ctx.plans.ok++;
  else {
    ctx.plans.failed++;
    ctx.plans.lastError = s.solverLastError || ctx.solver.lastError ||
      (ctx.solver.available ? null : 'solveur indisponible') || ctx.plans.lastError;
  }
}

// Choix rendu par select()/reserveNext(), en clés de l'export.
function pickOf(ctx, sel) {
  if (!sel) return null;
  return { ids: sel.ids.map(pid => keyOf(ctx, pid)), entryId: ctx.rep2real.get(sel.song?.entryId) || sel.song?.entryId || null,
    title: sel.song?.title || '', borrowedIds: (sel.borrowedIds || []).map(pid => keyOf(ctx, pid)),
    newRound: !!(sel.roundResets || sel.newPersonRound), roundResets: sel.roundResets || 0, borrowable: !!sel.borrowable,
    owed: (sel.owed || []).map(pid => keyOf(ctx, pid)) };
}

// État de l'ordonnanceur au moment d'une décision : les candidats de la file
// et, pour chaque chanteur, ce que la rotation voit de lui.
function explain(ctx) {
  const s = ctx.s;
  const serial = s.appearanceSerial;
  const spacing = s._spacing();
  const ranks = s._activePlanRanks();
  const person = pid => {
    const p = s.people.get(pid) || {};
    const apps = s.roundApps.get(pid) || 0;
    const use = s.roundUse.get(pid) || 0;
    const last = p.lastAppearanceTurn || 0;
    // roundMember : compté dans le tour (passage ou dette) ; la rotation ne
    // compte une invitée en dette dans le duo d'un auteur neuf qu'une fois
    // montée sur scène dans ce tour (roundApps).
    return { key: keyOf(ctx, pid), roundMember: s.roundPeople.has(pid), roundApps: apps, roundUse: +use.toFixed(3),
      debt: use >= 1 - EPS && apps === 0, owed: s.roundOwed.has(pid), last, waitStart: Math.max(last, p.readySerial || 0),
      spaced: !last || last <= serial - spacing, cooldown: s.duetCooldowns.get(pid) || 0,
      appearances: (p.sung || 0) + (p.duetGuestCount || 0), table: p.tableId || null };
  };
  const candidates = [];
  s.Q.forEach((pid, at) => {
    const p = s.people.get(pid);
    if (!p || p.withdrawnAt || !p.song) return;
    const duet = p.song.duet;
    const partner = duet?.state === 'accepted' ? s.people.get(duet.partnerId) : null;
    const ids = partner && !partner.withdrawnAt ? [pid, partner.id] : [pid];
    candidates.push({ at, owner: keyOf(ctx, pid), title: p.song.title, entryId: ctx.rep2real.get(p.song.entryId) || p.song.entryId,
      singers: ids.map(person), pendingDuo: duet?.state === 'pending', table: p.tableId,
      planRank: ranks ? (ranks.get(p.song.entryId) ?? null) : null });
  });
  return { serial, spacing, lastGroup: s.lastGroup, plan: !!ranks,
    reserved: s.reservedNext ? keyOf(ctx, s.reservedNext.personId) : null,
    roundPeople: [...s.roundPeople].map(pid => keyOf(ctx, pid)), roundOwed: [...s.roundOwed].map(pid => keyOf(ctx, pid)),
    candidates };
}

// ------------------------------------------------------------------ événements extérieurs (comme server.js)
// Note d'un geste non rejoué : la raison, la personne qui l'a fait ou qu'il
// vise (invitée d'un duo, demande pour rejoindre…) et le titre.
const notReplayedNote = (e, why) => `${e.ev} non rejoué : ` +
  [why, e.personId || e.guestId || e.requesterId || e.ownerId || e.partnerId, e.entryId].filter(Boolean).join(' ');

// Titre envoyé dans le rejeu, pas encore lancé (`sel`), et gestes réels qui
// le touchent, comme server.js. Départ noté par le bar (une personne, ou toute
// une table) : l'invitée d'un duo envoyé le laisse en solo
// (keepSentDuosOfLeavers) ; le titre d'un auteur parti est retiré de KaraFun
// et son passage rendu (removeLeaversTracks, puis rollbackUnplayed). Invitée
// qui quitte le duo, ou auteur qui le chante seul : en solo (leaveSentDuo).
// En réel, avant l'envoi, ce dernier geste est un duo.cancelled de l'auteur
// (« Chanter seul » ou « Annuler duo ») : sur un duo envoyé, le serveur n'a
// que « Chanter seul ». « Je pars » tapé par la personne ne touche pas aux
// titres envoyés.
// Rend { handled } (geste fait ici) et { cancel } (titre retiré).
function sentGesture(ctx, e, sel) {
  const none = { handled: false, cancel: false };
  if (!sel) return none;
  const s = ctx.s;
  const pid = k => ctx.key2pid.get(k);
  const byOwner = e.ev === 'duo.cancelled' && e.personId && e.personId === e.ownerId;
  if (e.ev === 'duo.left' || byOwner) {
    const gid = pid(byOwner ? e.partnerId : e.guestId || e.personId);
    if (!gid || sel.song?.entryId !== ctx.real2rep.get(e.entryId) || sel.ids.indexOf(gid) < 1) return none;
    s.leaveSentDuet(sel, gid, { by: byOwner ? 'owner' : ['owner', 'staff'].includes(e.by) ? e.by : 'guest' });
    return { handled: true, cancel: false };
  }
  const ids = e.ev === 'table.left' ? (Array.isArray(e.personIds) ? e.personIds.map(pid).filter(Boolean) : s.tableSingers(e.tableId).map(p => p.id)) :
    e.ev === 'person.left' && e.by === 'staff' && pid(e.personId) ? [pid(e.personId)] : [];
  if (!sel.ids.some(id => ids.includes(id))) return none;
  if (ids.includes(sel.ids[0])) return { handled: false, cancel: true };
  for (const gid of sel.ids.slice(1).filter(id => ids.includes(id))) s.leaveSentDuet(sel, gid, { by: 'staff' });
  return none;
}

// Geste du bar (--gestes) : déplacement ou « Priorité » vers la même place
// de la file rejouée qu'au bar (rang parmi les passages déplaçables, comme
// POST /api/staff/move), noté comme par la route ; annulations comme les
// routes du bar. L'ancienne version refuse ce que son code refusait.
function replayGesture(ctx, e) {
  const s = ctx.s;
  if (e.ev === 'staff.undo') return undoGesture(ctx, e);
  if (e.ev === 'staff.recalculate') {
    ctx.barGestures.length = 0;
    return s.undoAllManualChanges(REPLAY_NATIVE);
  }
  const pid = ctx.key2pid.get(e.personId);
  const kind = e.kind === 'priority' ? 'priority' : 'move';
  // Noté même s'il n'est pas rejoué : son annulation ne doit pas en défaire un autre.
  const gesture = { pid, kind, change: null };
  ctx.barGestures.push(gesture);
  const visible = s.presenceView().filter(v => !v.future);
  const from = visible.findIndex(v => v.ids[0] === pid);
  if (from < 0) throw new Error('titre déjà parti ou absent dans le rejeu');
  const to = kind === 'priority' ? 0 : Math.min(Math.max(0, (Number(e.to) || 1) - 1), visible.length - 1);
  if (to === from) throw new Error('titre déjà à cette place dans le rejeu');
  // Comme la route : un glissement que la règle des annonces gardées ramène à
  // la place de la ligne ne change rien et n'est pas noté ; la place notée est
  // celle prise (passes 22 et 23 ; une version plus ancienne n'a ni l'un ni
  // l'autre).
  if (to > 0 && typeof s.staffMoveTarget === 'function' && s.staffMoveTarget(pid, to) === from) {
    throw new Error('titre déjà juste après les passages annoncés dans le rejeu');
  }
  const before = s.manualOverrideState({ deferrals: true });
  const placed = s.staffMove(pid, to);
  gesture.change = s.recordManualChange({ kind, personId: pid,
    name: s.people.get(pid)?.name || keyOf(ctx, pid), from: from + 1, to: (Number.isInteger(placed) ? placed : to) + 1, before, native: REPLAY_NATIVE });
}

// « Annuler » du bar : il vise le geste réel le plus récent encore en place,
// de la personne et de la sorte que le journal donne ; les gestes réels plus
// récents étaient donc déjà finis. Rejoué seulement si ce geste l'a été et
// reste le plus récent du rejeu, sinon un autre geste serait défait.
function undoGesture(ctx, e) {
  const s = ctx.s;
  const pid = e.personId == null ? undefined : ctx.key2pid.get(e.personId);
  const kind = e.kind === 'priority' || e.kind === 'move' ? e.kind : null;
  let at = ctx.barGestures.length - 1;
  while (at >= 0 && ((pid !== undefined && ctx.barGestures[at].pid !== pid) || (kind && ctx.barGestures[at].kind !== kind))) at--;
  if (at < 0) throw new Error('geste annulé absent du rejeu');
  const { change } = ctx.barGestures[at];
  ctx.barGestures.length = at;
  if (!change) throw new Error('geste annulé non rejoué');
  if (s.manualChanges?.at(-1) !== change) throw new Error('geste annulé déjà fini ou suivi d’un autre dans le rejeu');
  return s.undoLastManualChange(change.id, REPLAY_NATIVE);
}

// Déplacement de table par le bar (C5, --gestes) : les person.moved qui se
// suivent dans le journal, avec la même source, la même cible (movedTables)
// et le même auteur, sont refaits par un seul moveToTable, avec `from` à la
// source, les personnes présentes du bloc (moveToTable ajoute lui-même les
// personnes parties qui suivent) et les titres envoyés du rejeu en reçus,
// comme au serveur. Un bloc que le rejeu ne refait pas (sans --gestes,
// ancienne version sans moveToTable) sort du journal rejoué : sinon
// evening-stats.js déplacerait des personnes que le rejeu n'a pas déplacées.
function moveBlock(ctx, e) {
  const head = movedTables(e);
  const all = ctx.ev.events;
  const block = [e];
  if (!head) return block;
  for (let k = all.indexOf(e) + 1; k > 0 && k < all.length; k++) {
    const next = movedTables(all[k]);
    if (!next || next.from !== head.from || next.to !== head.to || all[k].by !== e.by) break;
    block.push(all[k]);
  }
  return block;
}
function replayMove(ctx, e) {
  if (ctx.moveDone.has(e)) return !ctx.unapplied.has(e);
  const s = ctx.s;
  const moved = movedTables(e);
  const block = moveBlock(ctx, e);
  block.forEach(x => ctx.moveDone.add(x));
  const notReplayed = why => {
    for (const x of block) ctx.unapplied.add(x);
    ctx.notReplayed['person.moved'] = (ctx.notReplayed['person.moved'] || 0) + block.length;
    if (why) note(ctx, `déplacement de table non rejoué (${why}) : ${block.map(x => x.personId).join(', ')}`);
    return false;
  };
  if (!ctx.gestures) return notReplayed(null);
  if (typeof s.moveToTable !== 'function') {
    const warning = `déplacements de table non rejoués : ${ctx.code.label} n'a pas moveToTable (lignes hors du journal rejoué)`;
    if (!ctx.warnings.includes(warning)) ctx.warnings.push(warning);
    return notReplayed('version sans déplacement de table');
  }
  if (!moved) return notReplayed('ligne abîmée');
  const ids = block.map(x => ctx.key2pid.get(x.personId)).filter(pid => {
    const p = s.people.get(pid);
    return p && !p.withdrawnAt && p.tableId === moved.from;
  });
  if (!ids.length) return notReplayed('personne présente à la source dans le rejeu');
  const job = { e, block, ids, moved, at: clock.now };
  return tryMove(ctx, job, false) || job.waiting === true;
}
function tryMove(ctx, job, retry) {
  const s = ctx.s;
  try {
    const done = s.moveToTable(job.ids, job.moved.to, { from: job.moved.from, by: job.e.by || 'staff', receipts: ctx.liveSels() });
    for (const row of [...done.moved, ...done.followers]) ctx.seatMoves.push([clock.now, keyOf(ctx, row.id), job.moved.to]);
    if (ctx.gestures) ctx.gestures['person.moved'] = (ctx.gestures['person.moved'] || 0) + job.block.length;
    if (retry) note(ctx, `déplacement de ${job.block.map(x => x.personId).join(', ')} refait après le duo dans KaraFun`);
    return true;
  } catch (err) {
    // Duo de la source encore dans KaraFun (C1) : refait dès qu'il le permet.
    if (err.code === 'MOVE_DUO_SENT') {
      if (!retry) { job.waiting = true; ctx.pendingMoves.push(job); note(ctx, `déplacement retenu : ${err.message}`); }
      return false;
    }
    if (retry) ctx.pendingMoves.splice(ctx.pendingMoves.indexOf(job), 1);
    for (const x of job.block) ctx.unapplied.add(x);
    ctx.notReplayed['person.moved'] = (ctx.notReplayed['person.moved'] || 0) + job.block.length;
    note(ctx, `déplacement de table non rejoué (${err.code || err.message}) : ${job.block.map(x => x.personId).join(', ')}`);
    return false;
  }
}
function retryMoves(ctx) {
  for (const job of [...ctx.pendingMoves]) {
    if (tryMove(ctx, job, true)) ctx.pendingMoves.splice(ctx.pendingMoves.indexOf(job), 1);
  }
}

function applyExternal(ctx, e, upcoming) {
  const s = ctx.s;
  const pid = k => ctx.key2pid.get(k);
  const P = k => s.people.get(pid(k));
  const entry = id => ctx.real2rep.get(id);
  // Geste que le rejeu ne peut pas faire : noté, et hors du journal rejoué.
  const skip = why => {
    ctx.unapplied.add(e);
    note(ctx, notReplayedNote(e, why));
    return false;
  };
  retryMoves(ctx);
  if (e.ev === 'person.moved') return replayMove(ctx, e);
  if (ctx.gestures && STAFF_GESTURES.has(e.ev)) {
    try { replayGesture(ctx, e); } catch (err) { return skip(err.message); }
    ctx.gestures[e.ev] = (ctx.gestures[e.ev] || 0) + 1;
    return true;
  }
  if (NOT_REPLAYED.has(e.ev)) {
    ctx.notReplayed[e.ev] = (ctx.notReplayed[e.ev] || 0) + 1;
    const cleared = '« Vider toutes les chansons » du bar non rejoué : les titres vidés restent à chanter dans le rejeu';
    if (e.ev === 'staff.queueCleared' && !ctx.warnings.includes(cleared)) ctx.warnings.push(cleared);
    return false;
  }
  if (!REPLAYED.has(e.ev)) return false;
  try {
    switch (e.ev) {
      case 'table.opened': {
        const t = s.table(e.tableId);
        t.individual = !!(e.individual ?? ctx.ev.tables.get(e.tableId)?.individual);
        return true;
      }
      case 'table.headcount': s.setHeadcount(e.tableId, e.n, e.by); return true;
      case 'person.joined': {
        const meta = ctx.ev.people.get(e.personId) || { name: e.personId };
        const t = s.table(e.tableId);
        // Effectif dépassé ou jamais saisi : le bar l'avait ajusté, l'inscription a eu lieu.
        const count = s.tableSingers(t.id).length;
        if (!t.individual && (t.headcount == null || count >= t.headcount)) t.headcount = Math.max(count + 1, t.headcount || 1);
        let name = meta.name;
        try { s.validName(name, t.id); } catch (_) { name = e.personId; }
        const p = s.join({ tableId: t.id, name });
        ctx.key2pid.set(e.personId, p.id); ctx.pid2key.set(p.id, e.personId);
        return true;
      }
      case 'song.requested': {
        const p = P(e.personId);
        if (!p) return skip('personne inconnue');
        const song = { songId: e.songId, title: e.title || `Titre ${e.songId}`, artist: e.artist || '', duration: e.durationSec };
        const before = new Set(s.songsOf(p).map(x => x.entryId));
        // Un duo est demandé puis aussitôt noté (inviteDuet) : même table, accepté d'office.
        const duo = upcoming.find(x => x.ev === 'duo.invited' && x.entryId === e.entryId);
        const partner = duo && P(duo.partnerId);
        // « Remplacer » : la soirée n'a retiré que e.replacedEntryIds. Les titres
        // de la liste rejouée hors de ceux-là (déjà chantés dans la soirée, pas
        // encore dans le rejeu) restent en place, avant le nouveau titre, avec
        // leur duo et leurs réglages : le nouveau titre est ajouté, puis seuls
        // les titres remplacés sont retirés (une chanson invalide ne retire
        // rien). Un « remplacer » réel ne crée jamais de duo (inviteDuet ajoute
        // toujours) : seul le duo d'un titre gardé de même chanson est repris.
        const replaced = new Set((e.replacedEntryIds || []).map(id => ctx.real2rep.get(id)).filter(Boolean));
        const kept = e.mode === 'replace' ? s.songsOf(p).filter(x => !replaced.has(x.entryId)) : [];
        // Même chanson redemandée et encore à chanter dans le rejeu : le nouveau
        // titre la remplace dans le rejeu ; le journal rejoué garde l'ancien
        // titre (plus bas).
        const same = kept.find(x => x.songId === Number(song.songId));
        const keptCount = kept.length - (same ? 1 : 0);
        // Duo de cette même chanson : le nouveau titre le reprend avec son
        // invitée (qui l'a chanté en réel), accepté comme avant.
        const sameGuest = same?.duet?.state === 'accepted' && s.people.get(same.duet.partnerId);
        const carry = sameGuest && !sameGuest.withdrawnAt ? sameGuest : null;
        const dropReplaced = () => { for (const x of s.songsOf(p).filter(x => replaced.has(x.entryId))) s.removeSong(p, x.entryId); };
        // Titres rejoués devant le premier titre remplacé (chantés en réel, pas
        // encore dans le rejeu) : ils restent devant le nouveau titre.
        const listed = s.songsOf(p);
        const firstReplaced = listed.findIndex(x => replaced.has(x.entryId));
        const ahead = new Set(firstReplaced < 0 ? [] : listed.slice(0, firstReplaced).map(x => x.entryId));
        if (keptCount) {
          if (same) s.removeSong(p, same.entryId);
          try { s.chooseSong(p, song, 'append'); } catch (err) {
            // Refus que le « remplacer » du bar n'a pas (même chanson qu'un titre
            // remplacé, liste pleine avec eux) : les retirer d'abord, puis ajouter.
            if (!['ALREADY_LISTED', 'LIST_FULL'].includes(err.code)) throw err;
            dropReplaced();
            s.chooseSong(p, song, 'append');
          }
          dropReplaced();
          // « Remplacer ma prochaine chanson » (depuis le 30 novembre 2026) : le
          // nouveau titre prend la place du titre remplacé, la suite reste
          // derrière lui (relecture du 1er décembre 2026).
          const added = s.songsOf(p).at(-1);
          const to = s.songsOf(p).filter(x => x !== added && ahead.has(x.entryId)).length;
          if (e.mode === 'replace' && e.listIndex === 0 && e.listLength > 1 && added && !before.has(added.entryId) &&
              s.songsOf(p).indexOf(added) > to) s.reorderSongs(p, added.entryId, to);
        } else if (duo && partner && !partner.withdrawnAt) s.inviteDuet(p, partner.id, song);
        // Rien d'autre à garder : toute la liste rejouée est remplacée, comme
        // le « remplacer » d'avant le 30 novembre 2026, qui vidait la liste
        // (une version plus ancienne ignore `whole`, elle fait de même).
        else s.chooseSong(p, song, e.mode === 'replace' ? 'replace' : 'append', { whole: true });
        const fresh = s.songsOf(p).find(x => !before.has(x.entryId));
        if (fresh) { ctx.real2rep.set(e.entryId, fresh.entryId); ctx.rep2real.set(fresh.entryId, e.entryId); }
        // Même chanson encore à chanter dans le rejeu : le nouveau titre en est
        // la suite. Le journal rejoué garde l'ancien titre en liste (son duo,
        // l'attente de son invitée depuis l'acceptation) et lui donne le
        // passage ; la demande réelle y est retirée aussitôt, et les gestes
        // réels qui suivent sur le nouveau titre visent l'ancien.
        const sameReal = same && ctx.rep2real.get(same.entryId);
        if (sameReal && fresh) {
          ctx.rep2real.set(fresh.entryId, sameReal);
          ctx.real2rep.set(sameReal, fresh.entryId);
          ctx.aliases.set(e, { from: e.entryId, to: sameReal });
          ctx.added.set(e, [{ v: 1, t: e.t, ev: 'song.removed', personId: e.personId, entryId: e.entryId, by: 'self' }]);
        }
        // Duo accepté de cette même chanson : son invitée (qui l'a chanté en
        // réel) rejoint le nouveau titre (titre déjà enregistré : un refus ici
        // ne retire pas la demande du journal).
        if (carry && fresh) {
          const { direct } = s.requestDuetJoin(carry, p.id, fresh.entryId);
          if (!direct) s.answerDuetJoin(p, fresh.entryId, carry.id, true);
        }
        if (keptCount) note(ctx, `remplacement de ${e.personId} : ${keptCount} titre(s) pas encore chanté(s) dans le rejeu gardé(s)`);
        if (same) note(ctx, `remplacement de ${e.personId} : « ${same.title} » redemandé avant d'être chanté dans le rejeu, chanté une fois`);
        return true;
      }
      case 'duo.invited': return false; // traité avec song.requested
      case 'duo.answered': {
        const guest = P(e.partnerId || e.personId);
        if (!guest || !entry(e.entryId)) return skip('duo inconnu');
        s.answerDuet(guest, !!e.accepted, entry(e.entryId));
        return true;
      }
      case 'duo.cancelled': {
        const actor = P(e.personId) || P(e.ownerId);
        if (!actor || !entry(e.entryId)) return skip('duo inconnu');
        s.cancelDuet(actor, entry(e.entryId));
        return true;
      }
      case 'duo.left': {
        const guest = P(e.guestId || e.personId);
        if (!guest || !entry(e.entryId)) return skip('duo inconnu');
        s.leaveDuet(guest, pid(e.ownerId), entry(e.entryId));
        return true;
      }
      case 'song.removed': {
        const p = P(e.personId);
        const id = entry(e.entryId);
        // Titre déjà chanté dans le rejeu : ce retrait sort aussi du journal rejoué.
        if (!p || !s.songsOf(p).some(x => x.entryId === id)) return skip('titre déjà passé ou inconnu,');
        s.removeSong(p, id, e.by || 'self');
        return true;
      }
      case 'song.reordered': {
        const p = P(e.personId);
        const id = entry(e.entryId);
        const list = p ? s.songsOf(p) : [];
        const from = list.findIndex(x => x.entryId === id);
        if (from < 0) return skip('titre absent,');
        const to = Math.max(0, Math.min(Number(e.toIndex) || 0, list.length - 1));
        if (from !== to) s.reorderSongs(p, id, to);
        return true;
      }
      case 'table.left': {
        // Personnes parties avec la table (personIds de la ligne) : une
        // personne déplacée dont le geste n'est pas rejoué (sans --gestes,
        // version d'avant moveToTable) reste assise au lieu de partir avec
        // elle (« Fermer » une table vidée par un déplacement).
        const gone = Array.isArray(e.personIds) ? e.personIds.map(pid).filter(Boolean) : null;
        const stay = gone ? s.tableSingers(e.tableId).filter(p => !gone.includes(p.id)) : [];
        if (stay.length === 0) s.tableLeft(e.tableId);
        // Les personnes listées partent toutes, y compris celles que le
        // rejeu a laissées à une autre table (déplacement vers celle-ci
        // non rejoué), comme sentGesture le compte déjà.
        for (const id of gone || []) { const p = s.people.get(id); if (p && !p.withdrawnAt) s.leave(p, 'staff'); }
        return true;
      }
      case 'person.left': { const p = P(e.personId); if (!p) return false; s.leave(p, e.by || 'self'); return true; }
      case 'person.reactivated': { const p = P(e.personId); if (!p) return false; p.withdrawnAt = null; return true; }
      case 'person.bonus': if (!pid(e.personId)) return false; s.setPersonBonus(pid(e.personId), e.level); return true;
      case 'table.bonus': s.setTableBonus(e.tableId, e.level); return true;
      // Candidature à un duo ouvert (`open`) avec son niveau, comme une
      // demande « Duo ? » ; une version d'avant le niveau l'ignore.
      case 'duo.joinRequested': {
        const requester = P(e.requesterId);
        if (!requester || !entry(e.entryId)) return skip('duo inconnu');
        s.requestDuetJoin(requester, pid(e.ownerId), entry(e.entryId), e.level);
        return true;
      }
      case 'duo.joinAnswered': {
        // Candidat pris d'office à l'envoi (`auto`) : en rejeu libre, l'envoi
        // rejoué fait ce choix à son heure (select, `sending`). Le choix réel
        // quitte le journal rejoué, où celui du rejeu le remplace (`ctx.own`) ;
        // sinon l'attente de l'invité réel comptait, celle de l'invité rejoué
        // manquait (relecture, passe 8).
        if (e.auto && ctx.free) { ctx.unapplied.add(e); return false; }
        const owner = P(e.ownerId || e.personId);
        if (!owner || !entry(e.entryId)) return skip('duo inconnu');
        // Choix d'office réel (rejeu forcé) : comme au serveur, le passage
        // annoncé garde sa place (`keepAnnounced`) au lieu de repasser par
        // les règles (relecture, passe 9).
        s.answerDuetJoin(owner, entry(e.entryId), pid(e.requesterId), !!e.accepted, { auto: !!e.auto });
        return true;
      }
      case 'duo.joinCancelled': {
        const requester = P(e.requesterId || e.personId);
        if (!requester || !entry(e.entryId)) return skip('duo inconnu');
        s.cancelDuetJoin(requester, pid(e.ownerId), entry(e.entryId));
        return true;
      }
      // Duo ouvert (« Qui veut chanter en duo avec moi ? ») : demandé, rejoint,
      // ou fermé par son auteur ; titre retiré, départ et expiration à l'envoi
      // suivent les gestes rejoués.
      case 'duo.openRequested': {
        const owner = P(e.personId);
        if (!owner || !entry(e.entryId)) return skip('titre inconnu');
        s.openDuet(owner, { entryId: entry(e.entryId) });
        return true;
      }
      case 'duo.openAccepted': {
        const guest = P(e.partnerId || e.personId);
        if (!guest || !entry(e.entryId)) return skip('duo inconnu');
        s.acceptOpenDuet(guest, pid(e.ownerId), entry(e.entryId));
        return true;
      }
      case 'duo.openClosed': {
        if (e.reason !== 'self') return false;
        const owner = P(e.ownerId || e.personId);
        if (!owner || !entry(e.entryId)) return skip('duo inconnu');
        s.closeOpenDuet(owner, entry(e.entryId));
        return true;
      }
      // Duo rouvert en appel par son auteur (« Changer de partenaire ») ; au
      // départ de l'invité (`left`, `departed`) ou à un refus en « Duos
      // uniquement » (`declined`), il suit duo.left, person.left ou
      // duo.answered rejoués.
      case 'duo.openReopened': {
        if (e.by !== 'owner') return false;
        const owner = P(e.ownerId || e.personId);
        if (!owner || !entry(e.entryId)) return skip('duo inconnu');
        if (typeof s.reopenCall !== 'function') return skip(`${ctx.code.label} ne rouvre pas un appel à duo,`);
        s.reopenCall(owner, entry(e.entryId));
        return true;
      }
      case 'person.gaveSpot': { const p = P(e.personId); if (!p) return skip('personne inconnue'); s.giveSpot(p, pid(e.toId)); return true; }
      case 'settings.changed': {
        // « Duos uniquement » de la soirée, suivi même remplacé par --option :
        // là où il était allumé, le journal dit quels titres ont été rouverts.
        if (e.setting === 'duoOnly') ctx.recordedDuoOnly = !!e.to;
        // Une règle remplacée par --option garde la valeur demandée.
        if (e.setting === 'duoOnly' && !(e.setting in ctx.overrides)) { ctx.duoOnly = !!e.to; return true; }
        if (!SCHED_RULES.includes(e.setting) || e.setting in ctx.overrides) return false;
        if (e.setting === 'requirePresence') {
          const warning = '« Je suis là » obligatoire non rejoué (confirmations, passages laissés faute de réponse) : rejeu fait sans';
          if (e.to && !ctx.warnings.includes(warning)) ctx.warnings.push(warning);
          return false;
        }
        s.opts[e.setting] = e.to;
        return true;
      }
      case 'person.transferred': return false; // autre téléphone : rien ne change pour la file
      default: return false;
    }
  } catch (err) {
    // Chanson redemandée en « ajouter » (chantée au bar, encore à chanter dans
    // le rejeu) : la demande attend qu'elle quitte la liste (rejeu libre).
    if (e.ev === 'song.requested' && err.code === 'ALREADY_LISTED' && ctx.deferred && !ctx.real2rep.has(e.entryId)) {
      ctx.deferred.push({ e, upcoming, follow: [] });
      note(ctx, `demande de ${e.personId} « ${e.title || e.songId} » différée : la même chanson reste à chanter dans le rejeu`);
      return false;
    }
    // Geste refusé par l'ordonnanceur rejoué (titre déjà chanté, duo parti…) :
    // hors du journal, sauf une demande déjà faite avant l'erreur.
    if (MUST_MATCH.has(e.ev) && !(e.ev === 'song.requested' && ctx.real2rep.has(e.entryId))) ctx.unapplied.add(e);
    note(ctx, notReplayedNote(e, err.message));
    return false;
  }
}

function countIgnored(ctx, e) {
  if (!REPLAYED.has(e.ev) && !NOT_REPLAYED.has(e.ev)) ctx.ignored[e.ev] = (ctx.ignored[e.ev] || 0) + 1;
}

// ------------------------------------------------------------------ rejeu FORCÉ
async function runForced(evening, opts = {}) {
  const ev = asEvening(evening);
  return withClock(async () => {
    clock.now = ev.events[0]?.t || 0;
    const ctx = makeContext(ev, opts);
    const { s } = ctx;
    const sels = new Map(); // entryId réel → passage engagé
    const started = new Set(); // passages engagés déjà lancés
    let current = null, upcoming = null, reservation = null;
    ctx.liveSels = () => [upcoming?.sel || upcoming, current?.sel].filter(sel => sel && Array.isArray(sel.ids));
    // Battle suivie par l'application qui retient la file (server.js,
    // battleHoldsQueue) : de la décision (ou de son arrivée dans KaraFun) à
    // « released » ou « resuming », sauf en attente d'envoi quand un passage
    // est déjà réservé.
    let battleState = null;
    const holding = () => !!battleState && !['released', 'resuming'].includes(battleState) &&
      !(battleState === 'waiting' && s.reservedNext);
    // Titre sur scène, hors de l'intervalle entre sa fin et sa relance ou sa
    // reprise (scène libre pour le serveur, passage pas encore clos).
    const onStage = () => !!current && !current.paused;
    const reserveIfDue = async why => {
      if (!onStage() || current.kind === 'battle' || upcoming || holding() || s.reservedNext) return;
      await ensurePlan(ctx);
      const sel = s.reserveNext();
      if (sel) reservation = { at: clock.now, time: timeOf(clock.now, ev.timezone), why, pick: pickOf(ctx, sel), state: explain(ctx) };
    };
    try {
      for (let i = 0; i < ev.events.length; i++) {
        const e = ev.events[i];
        if (opts.until != null && e.t > opts.until) break; // arrêt anticipé (heure en ms)
        clock.now = e.t;
        countIgnored(ctx, e);
        const soon = ev.events.slice(i + 1, i + 6).filter(x => x.t - e.t < 1000);
        // Passage engagé, pas encore lancé, que le geste touche (comme le serveur).
        const target = e.ev === 'duo.left' || e.ev === 'duo.cancelled' ? sels.get(e.entryId) : upcoming;
        let sent = { handled: false, cancel: false };
        if (target && !started.has(target)) {
          try { sent = sentGesture(ctx, e, target); } catch (err) { note(ctx, `${e.ev} sur le titre envoyé : ${err.message}`); }
        }
        if (sent.handled) { await reserveIfDue(e.ev); continue; }
        const applied = applyExternal(ctx, e, soon);
        if (sent.cancel) {
          if (target.turnCredit) s.rollbackUnplayed(target);
          note(ctx, `titre envoyé retiré au départ de ${keyOf(ctx, target.ids[0])} : « ${target.song?.title || ''} »`);
          if (upcoming === target) upcoming = null;
        }
        if (applied) { await reserveIfDue(e.ev); continue; }
        switch (e.ev) {
          case 'turn.sent': {
            const owner = ctx.key2pid.get(e.ownerId || e.ids?.[0]);
            const entry = ctx.real2rep.get(e.entryId);
            if (!owner || !entry) { note(ctx, `envoi réel sans titre connu (${e.entryId}) : ignoré`); break; }
            await ensurePlan(ctx);
            const state = explain(ctx);
            const held = s.reservedNext ? { ...s.reservedNext } : null;
            const sel = s.select({ stageFree: !onStage() });
            // Choix sans la réservation, pour comparaison (réservation rendue ensuite).
            let freeAtSend = null;
            if (held) {
              s.reservedNext = null;
              freeAtSend = pickOf(ctx, s.select({ stageFree: !onStage() }));
              s.reservedNext = held;
            }
            const match = !!sel && sel.ids[0] === owner && sel.song.entryId === entry;
            let committed = sel;
            if (!match) {
              // Engager le passage réel : réservation sur son auteur ; un solo dont
              // l'auteur a déjà sa place dans le tour ne peut venir que de l'anti-série.
              const p = s.people.get(owner);
              if (p && p.song?.entryId !== entry && s.songsOf(p).some(x => x.entryId === entry)) {
                note(ctx, `titre réel pas en tête de la liste de ${e.ownerId} : remis en tête`);
                s.reorderSongs(p, entry, 0);
              }
              const isSolo = !(p?.song?.duet?.state === 'accepted');
              const borrowable = isSolo && s.roundPeople.has(owner);
              s.reservedNext = { personId: owner, reservedAt: clock.now, ...(borrowable ? { borrowable: true } : {}) };
              committed = s.select({ stageFree: !onStage() });
              if (!committed || committed.ids[0] !== owner || committed.song.entryId !== entry) {
                note(ctx, `impossible d'engager le passage réel ${e.ownerId} ${e.entryId} : l'état peut dériver`);
                s.reservedNext = held;
                break;
              }
            }
            const realIds = (e.ids || [e.ownerId]).filter(Boolean);
            const engaged = committed.ids.map(pid => keyOf(ctx, pid));
            if (JSON.stringify(engaged) !== JSON.stringify(realIds)) note(ctx, `chanteurs engagés ${engaged} ≠ réels ${realIds}`);
            s.commit(committed);
            sels.set(e.entryId, committed);
            upcoming = committed;
            const resv = reservation && held && reservation.pick?.ids[0] === keyOf(ctx, held.personId) ? reservation : null;
            ctx.decisions.push({ kind: 'send', at: clock.now, time: timeOf(clock.now, ev.timezone),
              real: { ids: realIds, entryId: e.entryId, title: committed.song.title, newRound: !!e.newRound },
              reservation: resv ? { at: resv.at, time: resv.time, why: resv.why, pick: resv.pick,
                match: resv.pick.ids[0] === e.ownerId && resv.pick.entryId === e.entryId, state: resv.state } : null,
              pick: pickOf(ctx, sel), match, freeAtSend, forced: !match, state,
              committed: pickOf(ctx, committed) });
            reservation = null;
            break;
          }
          case 'stage.started': {
            const sel = e.entryId ? sels.get(e.entryId) : null;
            // Même titre repris sous sa file (redémarrage, reconnexion) : le
            // passage continue, son début reste celui noté (server.js).
            if (current && e.queueId != null && String(e.queueId) === current.queueId) {
              current.paused = false;
              await reserveIfDue('stage.started');
              break;
            }
            const queueId = e.queueId == null ? null : String(e.queueId);
            if (sel) {
              started.add(sel);
              s.recordStage(sel, clock.now);
              current = { kind: 'song', sel, start: clock.now, queueId };
              if (upcoming === sel) upcoming = null;
            } else current = { kind: e.source || 'native', start: clock.now, queueId };
            await reserveIfDue('stage.started');
            break;
          }
          case 'stage.ended': {
            // Prochain événement de scène, quelle que soit son heure : relance
            // (« Relancer depuis le début ») ou même titre revenu sous sa file
            // (pause, reconnexion) : le passage continue et ne finit qu'avec
            // lui (server.js ; evening-stats.js, reopen).
            let k = i + 1;
            while (k < ev.events.length && !STAGE_SEQ.has(ev.events[k].ev)) k++;
            const next = ev.events[k];
            if (current && (next?.ev === 'stage.restarted' ||
              (next?.ev === 'stage.started' && next.queueId != null && String(next.queueId) === current.queueId))) {
              current.paused = true;
              break;
            }
            if (current?.kind === 'song' && current.sel) {
              s.recordSlot((clock.now - (current.restartedAt ?? current.start)) / 1000);
              s.songEnded(current.sel.ids);
              s.endStage(current.sel);
            }
            current = null;
            break;
          }
          case 'stage.restarted': {
            // La durée mesurée repart de la relance, sous la file de la copie
            // (server.js).
            if (current) {
              current.restartedAt = clock.now;
              current.paused = false;
              if (e.queueId != null) current.queueId = String(e.queueId);
              await reserveIfDue('stage.restarted');
            }
            break;
          }
          case 'battle.decided':
          case 'battle.staffLaunch':
            if (e.ev === 'battle.staffLaunch' || e.outcome === 'approved') battleState = 'waiting';
            break;
          // Battle ajoutée par le bar dans KaraFun : en file dès qu'elle y est
          // vue (observeExternalBattle).
          case 'battle.external':
            battleState = 'queued';
            break;
          // File vidée par le bar : suivi de la Battle effacé (battleVote.reset).
          case 'staff.queueCleared':
            battleState = null;
            await reserveIfDue('staff.queueCleared');
            break;
          case 'battle.resolved':
            // Écartée : relâchée ; faite par le bar avant ou après un échec
            // d'envoi : « manual » (battle-vote.js, resolve).
            if (e.outcome === 'dismissed') battleState = 'released';
            else if (['waiting', 'failed'].includes(battleState)) battleState = 'manual';
            if (!holding()) await reserveIfDue('battle');
            break;
          case 'battle.automation': {
            battleState = e.status;
            if (!holding()) await reserveIfDue('battle');
            break;
          }
          default: break;
        }
      }
    } finally {
      closeSolver(ctx);
    }
    // Passages : ceux de la soirée réelle (l'état les a suivis), avec la dette
    // de tour comptée par l'ordonnanceur à chaque engagement.
    const byEntry = new Map(ctx.decisions.map(d => [d.real.entryId, d]));
    const passages = computeWaits(ev.realPassages, ev).map(w => ({ ...w,
      borrowedIds: byEntry.get(w.entryId)?.committed?.borrowedIds || [], newRound: !!byEntry.get(w.entryId)?.real.newRound }));
    return finish(ctx, 'forcé', passages, null);
  });
}

// ------------------------------------------------------------------ rejeu LIBRE
// Garde-fou : nombre d'étapes d'horloge du rejeu libre (une soirée en fait
// quelques milliers).
const MAX_STEPS = 200000;
async function runFree(evening, opts = {}) {
  const ev = asEvening(evening);
  return withClock(async () => {
    clock.now = ev.events[0]?.t || 0;
    const ctx = makeContext(ev, opts);
    ctx.free = true;
    const { s } = ctx;
    // Choix d'office de l'envoi rejoué (_settleOpenCall), à leur heure
    // rejouée : ils prennent dans le journal rejoué la place des choix réels.
    ctx.own = [];
    s.onEvent = (type, fields) => {
      if (type === 'duo.joinAnswered' && fields?.auto) ctx.own.push({ v: 1, t: clock.now, ev: type, ...fields });
    };
    const pushMs = 1000 * Number(ctx.rules.pushDelaySec ?? 45);
    // Retenue du duo du prochain passage (server.js, duoAnswerHold) : son
    // envoi attend une réponse (duo ouvert, invitation, demandes) jusqu'à la
    // fin de retenue du titre en cours (duoHoldEnd). Ordonnanceur d'avant
    // cette retenue (bilan avant/après) : aucune.
    const duoHoldUntil = () => {
      if (!current || upcoming || typeof s.duoAwaitsAnswer !== 'function') return null;
      const owner = s.reservedNext ? s.people.get(s.reservedNext.personId) : null;
      if (!owner?.song || !s.duoAwaitsAnswer(owner.song)) return null;
      return duoHoldEnd(current, s.avgSlotSec() * 1000);
    };
    const ext = ev.events.filter(e => REPLAYED.has(e.ev) || NOT_REPLAYED.has(e.ev) ||
      ['battle.decided', 'battle.staffLaunch', 'battle.external', 'closing.set', 'closing.cleared'].includes(e.ev));
    for (const e of ev.events) countIgnored(ctx, e);
    // Battles jouées en réel (loadEvening) : chacune attend sa décision réelle,
    // part dans KaraFun à la première case libre (une Battle ajoutée par le
    // bar dans KaraFun y est dès son arrivée), puis démarre avec son délai et
    // dure le temps de la Battle réelle.
    const battleOf = new Map(ev.battles.map(b => [b.decision, b]));
    const battleQueue = [];
    // Passages hors file (loadEvening) : chacun entre dans KaraFun à son heure
    // réelle, démarre dès que la scène est libre, dans l'ordre des débuts
    // réels face à la prochaine Battle (en attente d'envoi, en file ou décidée
    // pendant « after »), et retient l'envoi tant qu'il passe avant elle,
    // comme un titre déjà dans KaraFun.
    const outside = [...ev.outside];
    const outsideDue = [];
    let battleQueuedAt = null;
    const within = list => t => list.some(([a, b]) => t >= a && t < b);
    const noReserveAt = within(ev.noReserve), noSendAt = within(ev.noSend);
    let closingAt = Infinity;
    const stages = [];
    let current = null, upcoming = null, lastEnd = 0;
    ctx.liveSels = () => [upcoming?.sel || upcoming, current?.sel].filter(sel => sel && Array.isArray(sel.ids));
    let battle = 'none', battleNow = null, afterUntil = null;
    const releaseAfter = () => { battle = 'none'; battleNow = null; afterUntil = null; };
    // Prochaine Battle de la file : une Battle du bar d'abord, dans l'ordre
    // réel (celle qui lève « after » est celle qui part), puis les votes.
    const nextQueued = () => Math.max(0, battleQueue.findIndex(b => b.external || b.decision.ev === 'battle.staffLaunch'));
    let replaced = 0;
    // Premier titre de la file envoyé mais pas encore à son heure réelle :
    // la scène reste libre pour un titre lancé par le bar.
    const firstWaiting = () => !!upcoming && !stages.some(x => x.kind === 'song') && startAt() > clock.now;
    // De même pour une Battle déjà dans KaraFun jouée avant lui en réel.
    const battleFirst = () => battle === 'queued' && firstWaiting() && battleNow.realStart < (ev.startGaps[0]?.at ?? Infinity);
    // Battle de KaraFun en file pendant qu'une Battle de l'application ou du
    // bar attend son envoi : le suivi du serveur la prend à sa place dès qu'il
    // la voit (syncBattle : observeExternalBattle, ou confirmAutomation sur le
    // même titre), une seule des deux passe ; la Battle réelle remplacée
    // manque au rejeu (note, alerte).
    const takeOver = () => {
      const k = battle === 'waiting' ? battleQueue.findIndex(b => b.external) : -1;
      if (k < 0) return;
      const [external] = battleQueue.splice(k, 1);
      replaced++;
      note(ctx, `Battle décidée à ${timeOf(battleNow.decision.t, ev.timezone)} remplacée par la Battle ajoutée dans KaraFun ` +
        `à ${timeOf(external.decision.t, ev.timezone)} (suivi du serveur) : une seule rejouée`);
      battleNow = external; battle = 'queued'; battleQueuedAt = clock.now;
    };
    const durOf = sel => 1000 * (ev.played.get(ctx.rep2real.get(sel.song.entryId)) ?? (Number(sel.song.duration) || DEFAULT_SONG_SEC));
    // Début du prochain titre : délais réels du titre de même rang.
    const startAt = () => {
      const rank = stages.filter(x => x.kind === 'song').length;
      const g = ev.startGaps[rank];
      if (!g) return Math.max(lastEnd, upcoming.sentAt) + GAP_MS;
      // Premier titre de la file : à son heure réelle au plus tôt (même si une
      // scène l'a précédé en réel), et après ce que le rejeu a fait passer
      // avant lui (lastEnd vaut 0 tant que rien n'a fini).
      if (rank === 0) return Math.max(g.at, lastEnd > 0 ? lastEnd + (g.endGap ?? GAP_MS) : 0, upcoming.sentAt + g.sendGap);
      return Math.max(lastEnd + g.endGap, upcoming.sentAt + Math.min(g.sendGap, g.endGap > 60000 ? g.sendGap : 15000));
    };
    // Fermeture du bar (server.js, closingBlocksStart) : un titre ne part ni
    // ne démarre que si au moins sa moitié (créneau moyen) passe avant l'heure,
    // la scène se libérant à la fin du titre en cours plus l'écart entre deux
    // titres : celui de l'ordonnanceur rejoué (Scheduler#songGapSec, sa valeur
    // par défaut : le rejeu ne le mesure pas), SONG_GAP_MS pour une version
    // qui ne le connaît pas.
    const songGapMs = typeof s.songGapSec === 'function' ? () => s.songGapSec() * 1000 : () => SONG_GAP_MS;
    const closingBlocks = () => Number.isFinite(closingAt) &&
      (current ? Math.max(current.end, clock.now) + songGapMs() : clock.now) + s.avgSlotSec() * 500 > closingAt;
    // Fin du karaoké de la soirée réelle (evening-stats.js : fermeture du bar,
    // KaraFun ou l'application arrêtés après le dernier titre) : plus rien ne
    // part ni ne démarre ensuite, titres hors file compris, dans les deux
    // versions du bilan (titres vidés par le bar ou heure retirée par
    // « Options par défaut » à la fin).
    const karaokeEnd = statsOf(ev.events).evening.closedAt ?? Infinity;
    const over = () => clock.now >= karaokeEnd;
    const stepServer = async () => {
      if (current && clock.now >= current.end) {
        if (current.kind === 'song') { s.recordSlot((current.end - current.start) / 1000); s.songEnded(current.sel.ids); s.endStage(current.sel); }
        // Battle finie : la file attend la reprise réelle (« after »).
        if (current.kind === 'battle') { battle = 'after'; afterUntil = current.end + (battleNow.afterGapMs ?? 0); }
        lastEnd = current.end; current = null;
      }
      if (battle === 'after' && clock.now >= afterUntil) releaseAfter();
      // Titre envoyé qui ne tiendrait plus avant l'heure : retiré de KaraFun,
      // il revient dans la liste de son auteur (pullFromKaraFun, restorePulled).
      if (upcoming && (closingBlocks() || over())) {
        s.requeueUnplayed(upcoming.sel);
        note(ctx, `titre envoyé retiré à la ${over() ? 'fin du karaoké' : 'fermeture'}, rendu à ${keyOf(ctx, upcoming.sel.ids[0])} : ` +
          `« ${upcoming.sel.song?.title || ''} »`);
        upcoming = null;
      }
      if (!current && upcoming && clock.now >= startAt()) {
        current = { kind: 'song', sel: upcoming.sel, start: clock.now, end: clock.now + durOf(upcoming.sel), sentAt: upcoming.sentAt,
          decision: upcoming.decision };
        s.recordStage(upcoming.sel, clock.now);
        stages.push(current); upcoming = null;
      }
      while (outside.length && outside[0].t <= clock.now) outsideDue.push(outside.shift());
      takeOver();
      // Passage hors file et prochaine Battle (en attente d'envoi, en file, ou
      // décidée pendant « after ») : dans l'ordre de leurs débuts réels
      // (l'heure d'entrée d'un titre dans KaraFun n'est pas notée). Un passage
      // venu après elle en réel ne la devance ni ne lève sa retenue, sauf si
      // son envoi est retenu (heure de fermeture, envoi impossible :
      // KaraFun joue sans elle). Après la fin du karaoké, rien ne démarre.
      const stuck = battle === 'waiting' && (closingBlocks() || noSendAt(clock.now));
      const nextBattle = ['waiting', 'queued'].includes(battle) ? (stuck ? null : battleNow) : battleQueue[nextQueued()];
      const outsideFirst = outsideDue.length > 0 && !(nextBattle && nextBattle.realStart <= outsideDue[0].t);
      if (!current && (!upcoming || firstWaiting()) && outsideFirst && clock.now >= lastEnd + GAP_MS && !over()) {
        const o = outsideDue.shift();
        current = { kind: 'outside', source: o.source, start: clock.now, end: clock.now + 1000 * (o.sec ?? DEFAULT_SONG_SEC) };
        stages.push(current);
        // Titre lancé directement dans KaraFun après une Battle : la file reprend.
        if (battle === 'after' && o.source !== 'battle') releaseAfter();
      }
      // Battle « sans vote » du bar pendant « after » : son suivi remplace
      // celui de la précédente (battle-vote.js staffLaunch). Un vote (propose
      // exige « released ») ou une Battle ajoutée dans KaraFun (syncBattle)
      // attend la fin de « after », même rejouée pendant celle-ci.
      if (battle === 'after' && battleQueue.some(b => b.decision.ev === 'battle.staffLaunch')) releaseAfter();
      // Battle ajoutée par le bar dans KaraFun : en file dès son arrivée.
      // Les Battles du bar (ajoutée dans KaraFun, « sans vote ») passent avant
      // les votes en attente : un vote ne se propose qu'une fois la précédente
      // libérée, et syncBattle suit alors d'abord ce qui est dans KaraFun ;
      // une Battle de KaraFun déjà en file remplace aussitôt celle qui attend.
      if (battle === 'none' && battleQueue.length) {
        battleNow = battleQueue.splice(nextQueued(), 1)[0];
        if (battleNow.external) { battle = 'queued'; battleQueuedAt = clock.now; } else battle = 'waiting';
        takeOver();
      }
      // Envoi de la Battle (server.js) : envoi possible, pas après l'heure
      // de fermeture ; une Battle envoyée n'est jamais retirée.
      if (battle === 'waiting' && !upcoming && !outsideFirst && !s.reservedNext && !closingBlocks() && !over() &&
        !noSendAt(clock.now)) { battle = 'queued'; battleQueuedAt = clock.now; }
      if (!current && (!upcoming || battleFirst()) && battle === 'queued' && !outsideFirst && clock.now >= Math.max(lastEnd, battleQueuedAt) + battleNow.preGapMs && !over()) {
        current = { kind: 'battle', start: clock.now, end: clock.now + 1000 * (battleNow.sec ?? DEFAULT_BATTLE_SEC) };
        stages.push(current); battle = 'playing';
      }
      // Battle (de l'application ou faite dans KaraFun) qui retient la file,
      // titre déjà dans KaraFun qui passe avant la prochaine Battle,
      // application arrêtée, KaraFun déconnecté ou envoi interrompu : ni
      // réservation ni envoi ; envoi seul impossible (droit d'ajout, envoi
      // automatique coupé) : réservation quand même. Un titre hors file venu
      // après une Battle en attente d'envoi ne retient pas le passage déjà
      // réservé, qui part avant elle (server.js : passage réservé, Battle,
      // titre).
      const hold = ['queued', 'playing', 'after'].includes(battle) || (battle === 'waiting' && !s.reservedNext) ||
        noReserveAt(clock.now) || outsideFirst ||
        current?.source === 'battle';
      if (!upcoming && !hold && current && !s.reservedNext && !over()) {
        await ensurePlan(ctx);
        const state = explain(ctx);
        const sel = s.reserveNext();
        if (sel) ctx.decisions.push({ kind: 'reserve', at: clock.now, time: timeOf(clock.now, ev.timezone), pick: pickOf(ctx, sel), state });
      }
      const canPush = !current || clock.now - current.start >= pushMs;
      const duoHeld = clock.now < (duoHoldUntil() ?? -Infinity);
      if (!upcoming && !hold && !duoHeld && canPush && !closingBlocks() && !over() && !noSendAt(clock.now)) {
        await ensurePlan(ctx);
        const state = explain(ctx);
        // Envoi réel : un duo ouvert sans choix de son auteur prend son
        // meilleur candidat (une version d'avant ignore `sending`).
        const sel = s.select({ stageFree: !current, sending: true });
        if (sel) {
          s.commit(sel);
          const decision = { kind: 'send', at: clock.now, time: timeOf(clock.now, ev.timezone), pick: pickOf(ctx, sel), state };
          ctx.decisions.push(decision);
          upcoming = { sel, sentAt: clock.now + ACK_MS, decision };
        }
      }
    };
    // Demandes différées (même chanson encore dans la liste) : faites dès
    // qu'elle en est sortie (envoyée, retirée), suivies des gestes réels sur
    // ce titre arrivés entre-temps. Personne partie avant, titre retiré ou
    // remplacé avant, ou chanson restée jusqu'à la fin : la demande et ces
    // gestes sortent du journal rejoué.
    ctx.deferred = [];
    const dropDeferred = (d, why) => {
      ctx.deferred.splice(ctx.deferred.indexOf(d), 1);
      for (const x of [d.e, ...d.follow.map(f => f.e)]) ctx.unapplied.add(x);
      note(ctx, notReplayedNote(d.e, why));
    };
    const retryDeferred = () => {
      for (const d of [...ctx.deferred]) {
        const pid = ctx.key2pid.get(d.e.personId);
        const p = s.people.get(pid);
        // Partie, ou sa table fermée (personne retirée de l'ordonnanceur).
        if (pid && (!p || p.withdrawnAt)) { dropDeferred(d, 'personne partie avant que la même chanson quitte sa liste'); continue; }
        if (p && s.songsOf(p).some(x => x.songId === Number(d.e.songId))) continue;
        ctx.deferred.splice(ctx.deferred.indexOf(d), 1);
        if (applyExternal(ctx, d.e, d.upcoming)) {
          // À sa place réelle : devant les titres demandés après elle.
          const id = ctx.real2rep.get(d.e.entryId);
          const list = s.songsOf(p);
          const from = list.findIndex(x => x.entryId === id);
          const to = list.findIndex(x => (ctx.requestedAt.get(ctx.rep2real.get(x.entryId)) ?? -Infinity) > d.e.t);
          if (from >= 0 && to >= 0 && to < from) s.reorderSongs(p, id, to);
        }
        for (const f of d.follow) applyExternal(ctx, f.e, f.soon);
      }
    };
    let i = 0;
    clock.now = ext[0]?.t || 0;
    let steps = 0;
    const maxSteps = opts.maxSteps || MAX_STEPS;
    try {
      for (; steps < maxSteps; steps++) {
        while (i < ext.length && ext[i].t <= clock.now) {
          const e = ext[i++];
          if (['battle.decided', 'battle.staffLaunch', 'battle.external'].includes(e.ev)) {
            if (battleOf.has(e)) battleQueue.push(battleOf.get(e));
            continue;
          }
          if (e.ev === 'closing.set') { closingAt = Number.isFinite(e.closingAt) ? e.closingAt : Infinity; continue; }
          if (e.ev === 'closing.cleared') { closingAt = Infinity; continue; }
          const soon = ext.slice(i, i + 5).filter(x => x.t - e.t < 1000);
          if (e.ev === 'song.requested' && e.mode === 'replace') {
            for (const d of ctx.deferred.filter(x => (e.replacedEntryIds || []).includes(x.e.entryId))) {
              dropDeferred(d, 'titre remplacé avant que la même chanson quitte la liste');
            }
          }
          // Gestes rejoués sur le titre d'une demande différée : ils l'attendent.
          const held = e.entryId && REPLAYED.has(e.ev) && e.ev !== 'song.requested' && ctx.deferred.find(d => d.e.entryId === e.entryId);
          if (held) {
            held.follow.push({ e, soon });
            if (e.ev === 'song.removed') dropDeferred(held, 'titre retiré avant que la même chanson quitte la liste');
            continue;
          }
          let sent = { handled: false, cancel: false };
          try { sent = sentGesture(ctx, e, upcoming?.sel); } catch (err) { note(ctx, `${e.ev} sur le titre envoyé : ${err.message}`); }
          if (!sent.handled) applyExternal(ctx, e, soon);
          if (sent.cancel) {
            if (upcoming.sel.turnCredit) s.rollbackUnplayed(upcoming.sel);
            note(ctx, `titre envoyé retiré au départ de ${keyOf(ctx, upcoming.sel.ids[0])} : « ${upcoming.sel.song?.title || ''} »`);
            upcoming = null;
          }
        }
        retryDeferred();
        // Plusieurs passages du serveur au même instant (fin → début → envoi).
        for (let k = 0; k < 4; k++) await stepServer();
        retryDeferred();
        const wake = await ctx.banc?.etape(ctx);
        const next = wake ? [wake] : [];
        if (i < ext.length) next.push(ext[i].t);
        if (current) next.push(current.end, current.start + pushMs, duoHoldUntil() ?? -Infinity);
        if (!current && upcoming) next.push(startAt());
        if (!current && (!upcoming || battleFirst()) && battle === 'queued') next.push(Math.max(lastEnd, battleQueuedAt) + battleNow.preGapMs);
        if (battle === 'after' && Number.isFinite(afterUntil)) next.push(afterUntil);
        if (outside.length) next.push(outside[0].t);
        if (!current && (!upcoming || firstWaiting()) && outsideDue.length) next.push(lastEnd + GAP_MS);
        for (const [, b] of ev.noSend) if (Number.isFinite(b)) next.push(b);
        const future = next.filter(t => t > clock.now);
        if (!future.length) break;
        const nextAt = Math.min(...future);
        await ctx.banc?.avancer(nextAt, t => { clock.now = t; });
        clock.now = nextAt;
      }
    } finally {
      closeSolver(ctx);
    }
    ctx.done = true;
    for (const d of [...ctx.deferred]) dropDeferred(d, 'même chanson restée à chanter jusqu\'à la fin');
    // Scènes de la soirée réelle que le rejeu n'a jamais démarrées (fin du
    // karaoké, application arrêtée, heure de fermeture), chacune avec son
    // heure réelle, et Battles de vote remplacées (note à part) : signalées.
    const left = [...outsideDue, ...outside].map(o => [o.t, `${o.source === 'battle' ? 'Battle faite' : 'titre lancé'} dans KaraFun`]);
    for (const b of [...(['waiting', 'queued'].includes(battle) ? [battleNow] : []), ...battleQueue]) left.push([b.realStart, 'Battle jouée']);
    left.sort((x, y) => x[0] - y[0]);
    if (left.length) note(ctx, `scènes réelles jamais démarrées dans le rejeu : ${left.map(([t, what]) => `${what} à ${timeOf(t, ev.timezone)}`).join(', ')}`);
    const missing = left.length + replaced;
    if (missing) ctx.warnings.push(`${missing} scène${missing > 1 ? 's réelles jamais démarrées' : ' réelle jamais démarrée'} dans le rejeu (voir les notes)`);
    if (steps >= maxSteps) ctx.warnings.push(`rejeu arrêté à ${timeOf(clock.now, ev.timezone)} après ${maxSteps} étapes : la fin de la soirée manque`);
    const replayPassages = stages.map(st => st.kind === 'song' ? {
      entryId: ctx.rep2real.get(st.sel.song.entryId) || st.sel.song.entryId, ids: st.sel.ids.map(pid => keyOf(ctx, pid)),
      start: st.start, end: st.end, sentAt: st.sentAt, source: 'queue', title: st.sel.song.title,
      newRound: !!st.decision?.pick.newRound, borrowedIds: st.decision?.pick.borrowedIds || [] } :
      { entryId: null, ids: [], start: st.start, end: st.end, source: st.source || st.kind, title: st.source || st.kind });
    // Personnes et titres du rejeu aux clés de l'export, comme ses passages.
    const own = ctx.own.map(e => ({ ...e, ...Object.fromEntries(['personId', 'ownerId', 'requesterId']
      .filter(k => e[k] != null).map(k => [k, keyOf(ctx, e[k])])), entryId: ctx.rep2real.get(e.entryId) || e.entryId }));
    const journal = replayJournal(ev, replayPassages, ctx.unapplied, ctx.aliases, ctx.added, own);
    const passages = computeWaits(replayPassages, ev, journal).map(w => ({ ...w, borrowedIds: w.borrowedIds || [] }));
    return finish(ctx, 'libre', passages, compareOrders(ev, passages), journal);
  });
}

// Ordre réel et ordre rejoué (rejeu libre).
function compareOrders(ev, passages) {
  const real = computeWaits(ev.realPassages, ev);
  const realOrder = real.map(w => w.entryId), repOrder = passages.map(w => w.entryId);
  let samePosition = 0;
  for (let k = 0; k < Math.min(realOrder.length, repOrder.length); k++) if (realOrder[k] === repOrder[k]) samePosition++;
  const rank = new Map(realOrder.map((e, k) => [e, k]));
  const shifts = repOrder.map((e, k) => rank.has(e) ? Math.abs(k - rank.get(e)) : null).filter(x => x != null);
  const inReplay = new Set(repOrder);
  return { samePosition, songsReal: real.length, songsReplay: passages.length,
    meanRankShift: shifts.length ? Math.round(10 * shifts.reduce((a, b) => a + b, 0) / shifts.length) / 10 : 0,
    maxRankShift: shifts.length ? Math.max(...shifts) : 0,
    notSungInReplay: real.filter(w => !inReplay.has(w.entryId)).map(w => w.entryId),
    extraInReplay: passages.filter(w => !rank.has(w.entryId)).map(w => w.entryId) };
}

// ------------------------------------------------------------------ analyse
// Tours : du premier passage d'un tour (envoi marqué « nouveau tour ») au premier du suivant.
// `groupOf` : groupe de rotation d'une personne (sa table ; chaque personne
// « En solo » est un groupe à elle).
function analyse(passages, groupOf = () => null) {
  const rounds = [];
  for (const p of passages) {
    if (!rounds.length || p.newRound) rounds.push({ start: p.start, end: null, passages: [] });
    rounds.at(-1).passages.push(p);
  }
  rounds.forEach((r, k) => { r.end = rounds[k + 1]?.start ?? null; r.index = k + 1; });
  const complete = rounds.filter(r => r.end != null);
  const roundMs = complete.map(r => r.end - r.start);
  const longestRoundMs = roundMs.length ? Math.max(...roundMs) : null;
  // Monté sur scène en invité pendant l'attente de son titre : la rotation
  // ne le lui compte pas comme son tour, mais il n'attendait pas sans chanter.
  const guestDuring = p => passages.filter(q => q.start > p.readyAt && q.start < p.start && q.ids.slice(1).includes(p.owner)).length;
  const longWaits = longestRoundMs == null ? [] : passages.filter(p => p.waitSec * 1000 > longestRoundMs)
    .map(p => ({ entryId: p.entryId, owner: p.owner, ids: p.ids, title: p.title, start: p.start, waitSec: p.waitSec,
      guestStages: guestDuring(p) }));
  // Quelqu'un vu deux fois sur scène pendant sa propre attente.
  const doubles = [];
  for (const p of passages) {
    const seen = new Map();
    for (const q of passages) {
      if (q === p || q.start <= p.readyAt || q.start >= p.start) continue;
      for (const id of q.ids) if (id !== p.owner) seen.set(id, (seen.get(id) || 0) + 1);
    }
    for (const [id, n] of seen) if (n >= 2) doubles.push({ owner: p.owner, title: p.title, start: p.start, waitSec: p.waitSec, saw: id, times: n });
  }
  // Prêt pendant tout un tour complet sans y monter sur scène.
  const debtors = new Map(); // clé → heure de la dernière dette créée
  for (const p of passages) for (const id of p.borrowedIds || []) debtors.set(id, p.start);
  const skipped = [];
  for (const r of complete) {
    const on = new Set(r.passages.flatMap(p => p.ids));
    for (const p of passages) {
      if (p.readyAt <= r.start && p.start >= r.end && !on.has(p.owner)) {
        skipped.push({ owner: p.owner, title: p.title, round: r.index, roundStart: r.start, roundEnd: r.end,
          debt: debtors.has(p.owner) && debtors.get(p.owner) < r.start });
      }
    }
  }
  const debts = passages.filter(p => (p.borrowedIds || []).length)
    .map(p => ({ start: p.start, ids: p.ids, title: p.title, borrowedIds: p.borrowedIds }));
  // Reprises de table : deux passages de la file de suite pour le même groupe
  // (ce que Timefold cherche d'abord à éviter).
  let tableRepeats = 0;
  passages.forEach((p, k) => {
    if (!k) return;
    const group = groupOf(p.owner, p.start);
    if (group != null && group === groupOf(passages[k - 1].owner, passages[k - 1].start)) tableRepeats++;
  });
  return { rounds: rounds.map(r => ({ index: r.index, start: r.start, end: r.end, passages: r.passages.length,
    minutes: r.end != null ? Math.round((r.end - r.start) / 6000) / 10 : null })),
  longestRoundMin: longestRoundMs == null ? null : Math.round(longestRoundMs / 6000) / 10,
  longWaits, doubles, skipped, debts, tableRepeats };
}

// Équilibre des passages, mesuré par evening-stats.js (page des statistiques) :
// indice de Jain sur les passages par heure de présence, part de chacun
// (passages obtenus / passages attendus au même rythme pour tous, bonus compris).
function balanceOf(stats) {
  const f = stats.fairness;
  const people = {};
  for (const x of stats.singers) {
    if (!x.askedInKaraoke && !x.appearances) continue;
    people[x.id] = { turns: x.turns, guestTurns: x.guestTurns, appearances: x.appearances, presenceSec: x.presenceSec,
      fairRatio: x.fairRatio, waitMaxSec: x.waits.maxSec, waitAvgSec: x.waits.avgSec, stageMaxSec: x.stageWaits.maxSec };
  }
  const ratios = Object.values(people).map(p => p.fairRatio).filter(r => r != null);
  return { songs: stats.global.ours, n: f.n, jain: f.jain, jainAdjusted: f.jainAdjusted, demandJain: f.demandJain,
    rateMin: f.rateMin, rateMax: f.rateMax, neverSang: f.neverSang,
    shareMax: ratios.length ? Math.max(...ratios) : null, shareMin: ratios.length ? Math.min(...ratios) : null,
    stage60: Object.values(people).filter(p => p.stageMaxSec >= 3600).length, people };
}

// Groupe d'une personne au moment d'un passage (C5) : sa table d'inscription,
// puis ses déplacements de table (`moves` : [heure, clé, table], ceux du
// journal pour la soirée réelle, ceux du rejeu pour le rejeu). Sans aucun
// déplacement, la table de l'export, comme avant.
const groupOf = (ev, moves = []) => {
  const groupIn = (key, table) => table == null ? null : ev.tables.get(table)?.individual ? `solo:${key}` : table;
  if (!moves.length) return key => groupIn(key, ev.people.get(key)?.table);
  const joined = new Map();
  for (const e of ev.events) if (e.ev === 'person.joined' && e.personId != null && e.tableId != null && !joined.has(e.personId)) joined.set(e.personId, e.tableId);
  return (key, at = Infinity) => {
    let table = joined.get(key) ?? ev.people.get(key)?.table;
    for (const [t, who, to] of moves) if (who === key && t <= at) table = to;
    return groupIn(key, table);
  };
};
// Déplacements de la soirée réelle, lus dans le journal (movedTables).
const realMoves = ev => ev.events.filter(e => movedTables(e) && e.personId != null).map(e => [e.t, e.personId, movedTables(e).to]);

function finish(ctx, mode, passages, order, journal = null) {
  const ev = ctx.ev;
  const replayStageWaits = journal ? stageWaitsOf(journal) : null;
  const real = computeWaits(ev.realPassages, ev);
  // Définition de l'attente vérifiée contre celle de evening-stats.js (export).
  const checked = real.filter(w => ev.exportWaits.has(w.entryId));
  const definitionCheck = { compared: checked.length, equal: checked.filter(w => ev.exportWaits.get(w.entryId) === w.waitSec).length };
  const sends = ctx.decisions.filter(d => d.kind === 'send');
  const fidelity = mode === 'forcé' ? {
    sends: sends.length,
    matchAtSend: sends.filter(d => d.match).length,
    reservations: sends.filter(d => d.reservation).length,
    matchAtReservation: sends.filter(d => d.reservation?.match).length,
    matchFreeAtSend: sends.filter(d => d.freeAtSend ? d.freeAtSend.ids[0] === d.real.ids[0] && d.freeAtSend.entryId === d.real.entryId : d.match).length,
    newRoundAgree: sends.filter(d => d.committed && d.committed.newRound === d.real.newRound).length,
  } : order;
  // Fiabilité : Timefold qui n'a rien rendu, titres perdus par le rejeu.
  const warnings = [...ctx.warnings];
  const plans = ctx.plans;
  if (ctx.solver && plans.asked && !plans.ok) {
    warnings.push(`Timefold n'a rendu aucun plan sur ${plans.asked} demandes (${plans.lastError || 'sans réponse'}) : rejeu fait avec la règle locale seule`);
  } else if (ctx.solver && plans.failed) {
    warnings.push(`Timefold sans plan pour ${plans.failed} décisions sur ${plans.asked} (${plans.lastError || 'sans réponse'}) : règle locale seule pour celles-là`);
  }
  if (plans.ceiling) {
    warnings.push(`Timefold arrêté au plafond de ${String(ctx.budget / 1000).replace('.', ',')} s avant ${count(ctx.moves)} mouvements pour ${plans.ceiling} décision${plans.ceiling > 1 ? 's' : ''} ` +
      `sur ${plans.asked} (machine trop chargée ?) : résultat qui dépend de la machine, relancer sur une machine libre`);
  }
  const refused = [...ctx.unapplied].filter(e => e.ev === 'song.requested').length;
  if (refused) warnings.push(`${refused} demande${refused > 1 ? 's' : ''} de titre non rejouée${refused > 1 ? 's' : ''} (voir les notes)`);
  if (mode === 'libre' && passages.length < real.length) {
    warnings.push(`le rejeu chante ${passages.length} titres de la file, la soirée ${real.length}`);
  }
  // Avec Timefold : solveur lancé et au moins un plan rendu (ou aucun demandé).
  return { mode, code: ctx.code.label, solver: !!ctx.solver && (!plans.asked || plans.ok > 0), jar: ctx.jar, options: ctx.overrides, timezone: ev.timezone,
    timefold: ctx.solver ? { ...plans, moves: ctx.moves, budgetMs: ctx.budget } : null,
    names: Object.fromEntries([...ev.people].map(([k, p]) => [k, p.name])),
    decisions: ctx.decisions, passages, realWaits: real, fidelity, definitionCheck,
    waits: { real: summary(real.map(w => w.waitSec)), replay: summary(passages.map(w => w.waitSec)) },
    stageWaits: { real: stageWaitsOf(ev.events), replay: replayStageWaits },
    balance: { real: balanceOf(statsOf(ev.events)), replay: journal ? balanceOf(statsOf(journal)) : null },
    analysis: analyse(passages, groupOf(ev, ctx.seatMoves)), realAnalysis: analyse(real, groupOf(ev, realMoves(ev))), notes: ctx.notes, warnings,
    ignored: ctx.ignored, notReplayed: ctx.notReplayed, gestures: ctx.gestures, unreadable: ev.skipped };
}

// ------------------------------------------------------------------ bilan avant / après
// La même soirée rejouée librement par deux versions de l'ordonnanceur, dans
// les mêmes conditions (inscriptions, demandes, départs, durées réelles),
// mesurée par la même définition (evening-stats.js de la version de travail).
async function runCompare(evening, opts = {}) {
  const ev = asEvening(evening);
  const side = s => ({ budget: opts.budget, moves: opts.moves, options: opts.options, gestures: opts.gestures, ...(s || {}) });
  // Version « avant » chargée (et extraite) avant tout rejeu : une erreur de
  // version arrête tout de suite.
  const beforeOpts = side(opts.before);
  const code = loadCode(beforeOpts.code);
  let before;
  try {
    before = await runFree(ev, beforeOpts);
  } catch (err) {
    // L'autre version a échoué dans son propre code (méthode renommée…) : le
    // dire, avec l'endroit de l'échec. Toute autre erreur garde sa trace.
    const stack = String(err?.stack || '');
    const inside = code.Scheduler !== Scheduler && [path.join(code.dir, 'scheduler.js'), path.join(code.dir, 'lib') + path.sep]
      .some(f => stack.includes(f));
    if (err instanceof UsageError || !inside) throw err;
    const at = stack.split('\n').find(l => /^\s+at /.test(l))?.trim() || '';
    throw new UsageError(`Rejeu impossible avec ${code.label} : ${err?.message || err}` +
      `${at ? ` (${at})` : ''} ; version trop éloignée de l'outil de rejeu ?`);
  }
  const after = await runFree(ev, side(opts.after));
  // Les deux côtés sont mesurés par evening-stats.js de la version de travail :
  // un changement des seules statistiques ne se voit pas dans ce bilan.
  let statsDiffer = false;
  try {
    // Fins de ligne ignorées (dossier --avant LF, copie de travail CRLF sous Windows).
    const statsOf = dir => fs.readFileSync(path.join(dir, 'evening-stats.js'), 'utf8').replace(/\r\n/g, '\n');
    statsDiffer = code.Scheduler !== Scheduler && statsOf(code.dir) !== statsOf(ROOT);
  } catch (_) { /* dossier sans evening-stats.js */ }
  return { mode: 'avant-après', before, after, timezone: ev.timezone, names: after.names, statsDiffer,
    sameCode: code.Scheduler === Scheduler, unreadable: ev.skipped };
}

// Bilan des déplacements (plan du 8 novembre, C6, --reference) : l'export de
// référence (chacun assis dès son arrivée là où le geste le mène) puis
// l'export donné, rejoués librement par la version de travail, avec les mêmes
// options. Les deux exports ont les mêmes personnes et les mêmes titres :
// sinon l'outil s'arrête avant tout rejeu. Même structure que runCompare.
function sameEvening(gestes, reference, files) {
  const people = ev => new Set([...ev.people.keys()]);
  const titles = ev => new Set(ev.events.filter(e => e.ev === 'song.requested').map(e => `${e.personId}\u0000${e.title ?? ''}`));
  const redo = 'refais les deux exports avec node test/bilan-deplacements.js --ecrire <dossier>.';
  for (const [one, other, file] of [[gestes, reference, files[0]], [reference, gestes, files[1]]]) {
    const extra = [...people(one)].find(key => !people(other).has(key));
    if (extra) throw new UsageError(`--reference : personnes différentes (${extra} seulement dans ${file}) : ${redo}`);
  }
  for (const [one, other, file] of [[gestes, reference, files[0]], [reference, gestes, files[1]]]) {
    const extra = [...titles(one)].find(key => !titles(other).has(key));
    if (extra) {
      const [key, title] = extra.split('\u0000');
      throw new UsageError(`--reference : titres différents (« ${title} » de ${key} seulement dans ${file}) : ${redo}`);
    }
  }
}
async function runReference(evening, reference, opts = {}) {
  const ev = asEvening(evening), ref = asEvening(reference);
  sameEvening(ev, ref, [opts.files?.[0] || 'l’export donné', opts.files?.[1] || 'l’export de référence']);
  const side = { solver: opts.solver, budget: opts.budget, moves: opts.moves, options: opts.options, gestures: opts.gestures };
  const before = await runFree(ref, side);
  const after = await runFree(ev, side);
  return { mode: 'référence', before, after, timezone: ev.timezone, names: after.names, statsDiffer: false, sameCode: true,
    unreadable: ev.skipped };
}

// Indicateurs du bilan : valeur réelle, avant, après ; sens du mieux et écart
// en dessous duquel les deux versions sont « égales ».
const MIN = sec => sec == null ? null : Math.round(sec / 6) / 10;
const INDICATORS = [
  { group: 'Titres de la file chantés', label: 'titres', get: r => r.balance.replay?.songs, real: r => r.balance.real.songs, better: 'up', tol: 0 },
  { group: 'Attente par titre (min)', label: 'moyenne', get: r => r.waits.replay.avgMin, real: r => r.waits.real.avgMin, better: 'down', tol: 0.5 },
  { label: 'médiane', get: r => r.waits.replay.medianMin, real: r => r.waits.real.medianMin, better: 'down', tol: 0.5 },
  { label: '9 titres sur 10 en moins de', get: r => r.waits.replay.p90Min, real: r => r.waits.real.p90Min, better: 'down', tol: 1 },
  { label: 'plus longue', get: r => r.waits.replay.maxMin, real: r => r.waits.real.maxMin, better: 'down', tol: 1 },
  { label: 'titres attendus 45 min ou plus', get: r => r.waits.replay.over45, real: r => r.waits.real.over45, better: 'down', tol: 0 },
  { label: 'titres attendus 60 min ou plus', get: r => r.waits.replay.over60, real: r => r.waits.real.over60, better: 'down', tol: 0 },
  { group: 'Sans monter sur scène, invités compris', label: 'plus longue (min)',
    get: r => MIN(maxOf(r.stageWaits.replay)), real: r => MIN(maxOf(r.stageWaits.real)), better: 'down', tol: 1 },
  { label: 'personnes à 60 min ou plus', get: r => r.balance.replay?.stage60, real: r => r.balance.real.stage60, better: 'down', tol: 0 },
  // Indice de Jain : toute baisse compte (AGENTS.md), sans tolérance.
  { id: 'jain', group: 'Équilibre des passages', label: 'indice de Jain (1 = même rythme pour tous)', get: r => r.balance.replay?.jain, real: r => r.balance.real.jain, better: 'up', tol: 0, digits: 3 },
  { label: 'corrigé des bonus et malus', get: r => r.balance.replay?.jainAdjusted, real: r => r.balance.real.jainAdjusted, better: 'up', tol: 0, digits: 3 },
  { label: 'part la plus haute (× sa part)', get: r => r.balance.replay?.shareMax, real: r => r.balance.real.shareMax, better: 'down', tol: 0.05, digits: 2 },
  { label: 'part la plus basse (× sa part)', get: r => r.balance.replay?.shareMin, real: r => r.balance.real.shareMin, better: 'up', tol: 0.05, digits: 2 },
  { label: 'jamais passés', get: r => r.balance.replay?.neverSang, real: r => r.balance.real.neverSang, better: 'down', tol: 0 },
  { group: 'Anomalies de la rotation', label: 'attentes plus longues que le plus long tour', get: r => r.analysis.longWaits.length, real: r => r.realAnalysis.longWaits.length, better: 'down', tol: 0 },
  { label: 'quelqu\'un vu deux fois pendant une attente', get: r => r.analysis.doubles.length, real: r => r.realAnalysis.doubles.length, better: 'down', tol: 0 },
  { label: 'prêt pendant tout un tour sans passer', get: r => r.analysis.skipped.length, real: r => r.realAnalysis.skipped.length, better: 'down', tol: 0 },
  { label: 'même table deux fois de suite', get: r => r.analysis.tableRepeats, real: r => r.realAnalysis.tableRepeats, better: 'down', tol: 0 },
];
function maxOf(waits) {
  const all = Object.values(waits || {}).map(x => x.maxSec).filter(x => x != null);
  return all.length ? Math.max(...all) : null;
}
function verdict(ind, a, b) {
  if (a == null || b == null) return '';
  const d = b - a;
  if (Math.abs(d) <= ind.tol + EPS) return '=';
  return (ind.better === 'down' ? d < 0 : d > 0) ? 'mieux' : 'MOINS BIEN';
}

// Écart d'attente qui fait un gagnant ou un perdant, et poids d'un titre
// gagné ou perdu pour ranger la liste.
const PERSON_WAIT_SEC = 300;
const TITLE_WEIGHT_SEC = 600;
// Personnes dont le sort change : ses propres titres (les passages en invité
// sont montrés, pas comptés, sauf pour qui ne monte plus du tout sur scène ou
// y monte enfin), plus longue attente d'un titre, plus longue attente sans
// monter sur scène (PERSON_WAIT_SEC d'écart au moins).
function peopleChanges(cmp) {
  const A = cmp.before.balance.replay?.people || {}, B = cmp.after.balance.replay?.people || {};
  const rows = [];
  // Attente mesurée d'un seul côté (personne qui n'a rien chanté de l'autre) :
  // pas d'écart, seul le titre gagné ou perdu compte.
  const delta = (x, y) => (x == null || y == null ? 0 : y - x);
  for (const key of new Set([...Object.keys(A), ...Object.keys(B)])) {
    const a = A[key] || {}, b = B[key] || {};
    const dWait = delta(a.waitMaxSec, b.waitMaxSec);
    const dStage = delta(a.stageMaxSec, b.stageMaxSec);
    // Ses propres titres, comme l'équilibre (Jain) et la part ; les passages en
    // invité sont montrés, pas comptés.
    const dTurns = (b.turns ?? 0) - (a.turns ?? 0);
    const stageLost = (a.appearances ?? 0) > 0 && !(b.appearances ?? 0);
    const stageWon = !(a.appearances ?? 0) && (b.appearances ?? 0) > 0;
    // Gagner un titre n'efface pas une attente nettement plus longue : la
    // personne est alors rangée parmi celles qui y perdent.
    const worse = dTurns < 0 || stageLost || dWait >= PERSON_WAIT_SEC || dStage >= PERSON_WAIT_SEC;
    const better = dTurns > 0 || stageWon || dWait <= -PERSON_WAIT_SEC || dStage <= -PERSON_WAIT_SEC;
    if (!worse && !better) continue;
    rows.push({ key, a, b, dWait, dStage, dTurns, worse, better,
      weight: Math.max(Math.abs(dWait), Math.abs(dStage), TITLE_WEIGHT_SEC * Math.max(Math.abs(dTurns), stageLost || stageWon ? 1 : 0)) });
  }
  return rows.sort((x, y) => (y.worse - x.worse) || y.weight - x.weight);
}

// Prénoms et titres viennent des téléphones : aucun caractère de contrôle
// (séquences d'échappement) ni de mise en forme bidirectionnelle (qui
// réordonne une ligne à l'écran) ne part vers le terminal.
const printable = text => String(text)
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, '\ufffd');

// Effort de Timefold par décision, dans l'en-tête du rejeu et du bilan.
const effort = t => !t ? '' : `, ${t.moves ? `${count(t.moves)} mouvements` : `${String((t.budgetMs ?? SOLVER_TIME_MS) / 1000).replace('.', ',')} s`} par décision` +
  (t.retried ? ', chaque calcul fait deux fois (solveur qui pouvait couper sa recherche)' : '');
// Étiquette d'un rejeu lancé avec Timefold. En « File d'attente », Timefold
// n'est pas demandé (ensurePlan) : dit à la place d'un effort que personne n'a
// fourni, ou à sa suite si le bar a changé de mode pendant la soirée.
const timefoldTag = t => !t?.line ? `Timefold${effort(t)}` :
  !t.asked ? 'file d\'attente : Timefold pas demandé' :
    `Timefold${effort(t)} ; pas demandé pour ${t.line} décision${t.line > 1 ? 's' : ''} en file d'attente`;
function compareReport(cmp, { short = false } = {}) {
  const { before, after } = cmp;
  // --reference (C6) : colonnes « référence » et « avec gestes », la colonne
  // « réel » montre l'export de référence tel qu'il est écrit, sans les lignes
  // qui comparent deux versions de code.
  const reference = cmp.mode === 'référence';
  const [colA, colB] = reference ? ['référence', 'avec gestes'] : ['avant', 'après'];
  const nm = k => cmp.names[k] || k;
  const T = t => timeOf(t, cmp.timezone);
  const fmt = (v, ind) => v == null ? '—' : ind.digits ? v.toFixed(ind.digits).replace('.', ',') : String(v).replace('.', ',');
  const out = [];
  // Fidélité : titres rejoués au même rang que dans la soirée vécue. La version
  // de ce soir-là, avec Timefold, doit refaire l'ordre réel (sinon le rejeu
  // s'écarte de la soirée et le bilan se lit avec prudence).
  const tag = r => r.solver ? `[${timefoldTag(r.timefold)}]` : r.timefold ? `[Timefold sans plan, 0/${r.timefold.asked}]` : '[sans Timefold]';
  const side = r => `${r.code} ${tag(r)} ; ` +
    `ordre vécu refait : ${r.fidelity.samePosition}/${r.fidelity.songsReal} titres au même rang`;
  out.push(reference ? 'BILAN DES DÉPLACEMENTS : l\'export de référence et l\'export avec gestes, rejoués par la version de travail, mesurés par evening-stats.js' :
    'BILAN AVANT / APRÈS : la même soirée rejouée par deux versions, mesurée par evening-stats.js');
  out.push(`  ${colA} : ${side(before)}`);
  out.push(`  ${colB} : ${side(after)}`);
  if (Object.keys(after.options).length) out.push(`  options : ${Object.entries(after.options).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  out.push(reference ? '  réel  : l\'export de référence tel qu\'il est écrit, pour repère ; le verdict compare référence et avec gestes' :
    '  réel  : la soirée vécue (gestes du bar compris, version de ce soir-là), pour repère ; le verdict compare avant et après');
  for (const w of [...before.warnings.map(w => `${colA} : ${w}`), ...after.warnings.map(w => `${colB} : ${w}`)]) out.push(`  ATTENTION ${w}`);
  // Timefold lancé sans plan rendu (jar ou Java en cause) : à réparer, pas à
  // relancer avec --solveur, et jamais lu comme l'apport de Timefold.
  const broken = [['avant', before], ['après', after]].filter(([, r]) => !r.solver && r.timefold);
  if (broken.length) {
    out.push(`  ATTENTION Timefold lancé sans plan (${broken.map(([k, r]) => `${k} : ${r.jar || 'jar inconnu'}`).join(' ; ')}) : ` +
      'vérifier ce jar et Java, le reconstruire (mvn -q -DskipTests package dans son dossier solver) ou en donner un autre ' +
      '(--solveur pour la version de travail, --solveur-avant pour la version « avant »), puis relancer ; ' +
      `${broken.length > 1 ? 'les deux côtés sont rejoués' : 'ce côté est rejoué'} avec la règle locale seule`);
  }
  if (!before.solver && !after.solver) {
    if (!broken.length) out.push('  ATTENTION rejeu sans Timefold : au bar, Timefold aide à décider ; relancer avec --solveur pour le bilan à présenter');
  } else if (!before.solver || !after.solver) {
    const withoutSolver = !before.solver ? 'avant' : 'après';
    if (broken.length) {
      out.push(cmp.sameCode ?
        `  ATTENTION ${withoutSolver} sans plan Timefold : l'écart vient de la panne du solveur, pas d'un changement de code` :
        `  ATTENTION ${withoutSolver} sans plan Timefold et version différente : le bilan mêle le changement de code et la panne du solveur ; ` +
        'ne pas le présenter avant d\'avoir réparé Timefold');
    } else {
      out.push(cmp.sameCode ?
        `  NOTE ${withoutSolver} sans Timefold : ce bilan mesure l'apport de Timefold, pas un changement de code` :
        `  ATTENTION ${withoutSolver} sans Timefold et version différente : le bilan mêle le changement de code et l'apport de Timefold ; ` +
        'relancer avec Timefold des deux côtés pour le bilan à présenter');
    }
  }
  if (cmp.statsDiffer) {
    out.push('  ATTENTION evening-stats.js diffère entre les deux versions : les deux côtés sont mesurés par celui de la version de travail ; ' +
      'un changement des seules statistiques ne se voit pas ici');
  }
  const f = before.fidelity;
  if (!reference && before.solver && f.songsReal && f.samePosition < f.songsReal * 0.9) {
    out.push(`  ATTENTION la version « avant » ne refait que ${f.samePosition}/${f.songsReal} titres au rang vécu : ` +
      'si c\'était la version de la soirée, le rejeu s\'en écarte ; bilan à lire avec prudence');
  }
  out.push('');
  const width = 46;
  const colWidth = reference ? 13 : 8;
  out.push(`${''.padEnd(width)}${'réel'.padStart(8)}${colA.padStart(colWidth)}${colB.padStart(colWidth)}  verdict`);
  let up = 0, down = 0, same = 0;
  for (const ind of INDICATORS) {
    if (ind.group) out.push(ind.group);
    const r = ind.real(reference ? before : after), a = ind.get(before), b = ind.get(after);
    const v = verdict(ind, a, b);
    if (v === 'mieux') up++; else if (v === 'MOINS BIEN') down++; else if (v === '=') same++;
    out.push(`  ${ind.label.padEnd(width - 2)}${fmt(r, ind).padStart(8)}${fmt(a, ind).padStart(colWidth)}${fmt(b, ind).padStart(colWidth)}  ${v}`);
  }
  const changes = peopleChanges(cmp);
  const losers = changes.filter(c => c.worse), winners = changes.filter(c => c.better && !c.worse);
  const fr = n => n == null ? '—' : String(n).replace('.', ',');
  const mn = sec => sec == null ? '—' : String(Math.round(sec / 60));
  const line = c => `  ${nm(c.key)} : titres ${c.a.turns ?? 0} → ${c.b.turns ?? 0} (invité ${c.a.guestTurns ?? 0} → ${c.b.guestTurns ?? 0})` +
    ` ; plus longue attente d'un titre ${mn(c.a.waitMaxSec)} → ${mn(c.b.waitMaxSec)} min` +
    ` ; plus longue sans scène ${mn(c.a.stageMaxSec)} → ${mn(c.b.stageMaxSec)} min` +
    ` ; part ${fr(c.a.fairRatio)} → ${fr(c.b.fairRatio)}`;
  out.push('', `Personnes qui y perdent (un de ses titres de moins, plus aucun passage sur scène, ou ${PERSON_WAIT_SEC / 60} min de plus d'attente) : ` +
    (losers.length ? '' : 'personne'));
  for (const c of losers) out.push(line(c));
  out.push(`Personnes qui y gagnent : ${winners.length ? '' : 'personne'}`);
  for (const c of winners) out.push(line(c));
  const jainA = before.balance.replay?.jain, jainB = after.balance.replay?.jain;
  out.push('', `Verdict : ${up} indicateur${up > 1 ? 's' : ''} mieux, ${down} moins bien, ${same} ${same > 1 ? 'égaux' : 'égal'} ; ` +
    `équilibre (Jain) ${fmt(jainA, { digits: 3 })} → ${fmt(jainB, { digits: 3 })} ` +
    `(${verdict(INDICATORS.find(i => i.id === 'jain'), jainA, jainB) || '—'}) ; ` +
    `${losers.length} personne${losers.length > 1 ? 's' : ''} y perd${losers.length > 1 ? 'ent' : ''}, ${winners.length} y gagne${winners.length > 1 ? 'nt' : ''}.`);
  if (!short) {
    // Titres dont l'attente change de 5 min au moins.
    const A = new Map(before.passages.map(p => [p.entryId, p]));
    const B = new Map(after.passages.map(p => [p.entryId, p]));
    const rows = [];
    for (const id of new Set([...A.keys(), ...B.keys()])) {
      const a = A.get(id), b = B.get(id);
      const d = (b?.waitSec ?? Infinity) - (a?.waitSec ?? Infinity);
      if (a && b && Math.abs(d) < 300) continue;
      // Titre chanté d'un seul côté : le cas le plus grave, en tête.
      rows.push({ a, b, d: Number.isFinite(d) ? d : Infinity });
    }
    rows.sort((x, y) => (Math.abs(y.d) - Math.abs(x.d)) || 0);
    out.push('', `Titres dont l'attente change de 5 min ou plus (avant → après) : ${rows.length ? '' : 'aucun'}`);
    const m = p => p ? `${String(Math.round(p.waitSec / 60)).padStart(3)} min` : 'pas chanté';
    for (const { a, b } of rows) {
      const p = b || a;
      out.push(`  ${m(a)} → ${m(b)}  ${p.ids.map(nm).join(' & ')} «${p.title}»${b ? ` (${T(b.start)})` : ''}`);
    }
  }
  // Note d'un seul côté : marquée avant ou après.
  const inBefore = new Set(before.notes), inAfter = new Set(after.notes);
  const notes = [...new Set([...before.notes, ...after.notes])]
    .map(l => inBefore.has(l) && inAfter.has(l) ? l : `(${inBefore.has(l) ? 'avant' : 'après'}) ${l}`);
  const extra = Object.entries(after.notReplayed).map(([k, n]) => `${k}×${n}`);
  const unreadable = Object.entries(cmp.unreadable || {}).map(([k, n]) => `${k}×${n}`);
  const done = res => Object.entries(res.gestures || {}).map(([k, n]) => `${k}×${n}`).join(', ') || 'aucun';
  const gestures = after.gestures ? `gestes du bar rejoués (--gestes) : avant ${done(before)} ; après ${done(after)}` : null;
  if (extra.length || unreadable.length || notes.length || gestures) out.push('');
  if (gestures) out.push(gestures);
  if (extra.length) out.push('gestes non rejoués : ' + extra.join(', '));
  if (unreadable.length) out.push('événements illisibles ou d’une autre version : ' + unreadable.join(', '));
  for (const l of notes) out.push('note : ' + l);
  return printable(out.join('\n'));
}

// ------------------------------------------------------------------ texte
function report(res, { traces = [], short = false } = {}) {
  const tz = res.timezone;
  const T = t => timeOf(t, tz);
  const nm = k => res.names[k] || k;
  const W = ids => ids.map(nm).join(' & ');
  const min = sec => `${Math.round(sec / 60)} min`;
  const out = [];
  const head = `REJEU ${res.mode.toUpperCase()}${res.solver ? ` [${timefoldTag(res.timefold)}]` : res.timefold ? ' [Timefold sans plan]' : ' [sans Timefold]'}` +
    `${Object.keys(res.options).length ? ' options ' + Object.entries(res.options).map(([k, v]) => `${k}=${v}`).join(',') : ''}`;
  out.push(head);
  for (const w of res.warnings || []) out.push(`ATTENTION ${w}`);
  const f = res.fidelity;
  if (res.mode === 'forcé') {
    out.push(`Fidélité : ${f.matchAtSend}/${f.sends} envois identiques à la réalité ; réservations ${f.matchAtReservation}/${f.reservations} ; ` +
      `sans la réservation ${f.matchFreeAtSend}/${f.sends} ; nouveau tour au même envoi ${f.newRoundAgree}/${f.sends}`);
  } else {
    out.push(`Ordre : ${f.samePosition}/${f.songsReal} titres au même rang ; décalage moyen ${f.meanRankShift} (max ${f.maxRankShift}) ; ` +
      `chantés ${f.songsReplay} (réel ${f.songsReal})`);
    if (f.notSungInReplay.length) out.push(`  pas chantés dans le rejeu : ${f.notSungInReplay.length}`);
  }
  out.push(`Attente par titre (evening-stats.js${res.definitionCheck.compared ? `, ${res.definitionCheck.equal}/${res.definitionCheck.compared} identiques à l'export` : ''}) :`);
  const S = x => `n=${x.n} moy ${x.avgMin} méd ${x.medianMin} P90 ${x.p90Min} max ${x.maxMin} min ; ≥45 min ${x.over45} ; ≥60 min ${x.over60}`;
  out.push(`  réel  : ${S(res.waits.real)}`);
  if (res.mode === 'libre') out.push(`  rejeu : ${S(res.waits.replay)}`);
  // Sans monter sur scène (invités compris) : les trois plus longues.
  const top = waits => Object.entries(waits || {}).sort((a, b) => b[1].maxSec - a[1].maxSec).slice(0, 3)
    .map(([k, x]) => `${nm(k)} ${min(x.maxSec)}${x.guestN ? ` (dont ${x.guestN} en invité)` : ''}`).join(', ') || '—';
  out.push(`Sans monter sur scène, plus longues : réel ${top(res.stageWaits.real)}` +
    `${res.mode === 'libre' ? ` ; rejeu ${top(res.stageWaits.replay)}` : ''}`);
  const pk = p => p ? `${W(p.ids)} «${p.title}»` : 'aucun';
  if (!short) {
    out.push('', 'Décisions :');
    for (const d of res.decisions) {
      if (res.mode === 'forcé') {
        const flag = d.match ? ' = ' : ' ≠ ';
        const nr = d.real.newRound !== d.committed?.newRound ? ` [nouveau tour réel=${d.real.newRound} rejeu=${d.committed?.newRound}]` :
          d.real.newRound ? ' [nouveau tour]' : '';
        out.push(`${d.time}${flag}réel ${W(d.real.ids)} «${d.real.title}»${d.match ? '' : ` | rejeu ${pk(d.pick)}`}` +
          `${d.committed?.borrowedIds.length ? ` [dette : ${W(d.committed.borrowedIds)}]` : ''}${nr}` +
          `${d.reservation ? ` (réservé ${d.reservation.time}${d.reservation.match ? '' : ` : ${pk(d.reservation.pick)}`})` : ''}`);
      } else if (d.kind === 'send') {
        out.push(`${d.time}  envoi ${pk(d.pick)}${d.pick.borrowedIds.length ? ` [dette : ${W(d.pick.borrowedIds)}]` : ''}${d.pick.newRound ? ' [nouveau tour]' : ''}`);
      }
      if (traces.some(t => d.time.startsWith(t))) out.push(...traceLines(res, d));
    }
    out.push('', `Attentes par titre (${res.mode === 'libre' ? 'réel → rejeu' : 'réel'}) :`);
    const replayed = new Map(res.passages.map(p => [p.entryId, p]));
    for (const w of res.realWaits) {
      const r = replayed.get(w.entryId);
      out.push(`  ${T(w.start)} ${String(Math.round(w.waitSec / 60)).padStart(3)} min` +
        `${res.mode === 'libre' ? ` → ${r ? String(Math.round(r.waitSec / 60)).padStart(3) + ' min' : ' pas chanté'}` : ''}  ${W(w.ids)} «${w.title}»`);
    }
  } else if (traces.length) {
    for (const d of res.decisions) if (traces.some(t => d.time.startsWith(t))) out.push(...traceLines(res, d));
  }
  const a = res.analysis;
  out.push('', `Attentes anormales (${res.mode === 'libre' ? 'rejeu' : 'soirée réelle'}) :`);
  out.push(`  même table deux fois de suite : ${a.tableRepeats}`);
  out.push(`  tours : ${a.rounds.length} (${a.rounds.filter(r => r.minutes != null).map(r => r.minutes + ' min').join(', ') || '—'}) ; plus long ${a.longestRoundMin ?? '—'} min`);
  out.push(`  attentes plus longues que le plus long tour : ${a.longWaits.length ? '' : 'aucune'}`);
  for (const w of a.longWaits) {
    out.push(`    ${T(w.start)} ${min(w.waitSec)} ${W(w.ids)} «${w.title}»${w.guestStages ? ` (monté sur scène entre-temps en invité${w.guestStages > 1 ? ` ${w.guestStages} fois` : ''})` : ''}`);
  }
  out.push(`  quelqu'un vu deux fois pendant l'attente : ${a.doubles.length ? '' : 'personne'}`);
  for (const x of a.doubles) out.push(`    ${T(x.start)} ${nm(x.owner)} «${x.title}» (${min(x.waitSec)}) a vu ${nm(x.saw)} ${x.times} fois`);
  out.push(`  prêt pendant tout un tour sans passer : ${a.skipped.length ? '' : 'personne'}`);
  for (const x of a.skipped) out.push(`    tour ${x.round} (${T(x.roundStart)}–${T(x.roundEnd)}) ${nm(x.owner)} «${x.title}»${x.debt ? ' — dette de tour en cours' : ''}`);
  out.push(`  dettes de tour créées : ${a.debts.length ? '' : 'aucune'}`);
  for (const x of a.debts) out.push(`    ${T(x.start)} ${W(x.ids)} «${x.title}» : ${W(x.borrowedIds)}`);
  const extra = [];
  if (res.gestures) extra.push('gestes du bar rejoués (--gestes) : ' + (Object.entries(res.gestures).map(([k, n]) => `${k}×${n}`).join(', ') || 'aucun'));
  if (Object.keys(res.notReplayed).length) extra.push('gestes non rejoués : ' + Object.entries(res.notReplayed).map(([k, n]) => `${k}×${n}`).join(', '));
  if (Object.keys(res.unreadable).length) extra.push('événements illisibles ou d’une autre version : ' + Object.entries(res.unreadable).map(([k, n]) => `${k}×${n}`).join(', '));
  if (extra.length || res.notes.length) out.push('');
  for (const l of extra) out.push(l);
  for (const l of res.notes) out.push('note : ' + l);
  return printable(out.join('\n'));
}

function traceLines(res, d) {
  const nm = k => res.names[k] || k;
  const lines = [];
  const block = (title, st, pick) => {
    if (!st) return;
    lines.push(`    ── ${title} : tour [${st.roundPeople.map(nm).join(', ')}]${st.roundOwed.length ? ` dus [${st.roundOwed.map(nm).join(', ')}]` : ''}` +
      ` passage n° ${st.serial}, espacement ${st.spacing}${st.reserved ? `, annoncé ${nm(st.reserved)}` : ''}${st.plan ? ', plan Timefold actif' : ''}`);
    for (const c of st.candidates) {
      const people = c.singers.map(p => `${nm(p.key)}[${p.roundMember ? 'compté dans le tour' : 'pas compté'} scène=${p.roundApps}` +
        `${p.debt ? ' DETTE' : ''}${p.owed ? ' dû' : ''} dernier=${p.last} attend-depuis=${p.waitStart}${p.spaced ? '' : ' trop-proche'}` +
        `${p.cooldown ? ` répit=${p.cooldown}` : ''} table=${p.table}]`).join(' + ');
      const chosen = pick && pick.ids[0] === c.owner && pick.entryId === c.entryId ? '→' : ' ';
      lines.push(`     ${chosen} ${String(c.at).padStart(2)} «${c.title}»${c.pendingDuo ? ' (duo en attente de réponse)' : ''}` +
        `${c.planRank != null ? ` plan#${c.planRank}` : ''} : ${people}`);
    }
    if (pick) lines.push(`       choix : ${pick.ids.map(nm).join(' & ')} «${pick.title}»${pick.borrowedIds.length ? ` emprunt (dette) ${pick.borrowedIds.map(nm)}` : ''}` +
      `${pick.newRound ? ` nouveau tour (${pick.roundResets})` : ''}${pick.borrowable ? ' empruntable' : ''}`);
  };
  if (d.reservation) block(`à la réservation ${d.reservation.time} (${d.reservation.why})`, d.reservation.state, d.reservation.pick);
  block(d.kind === 'reserve' ? 'réservation' : 'à l\'envoi', d.state, d.pick);
  if (d.freeAtSend && !d.match) lines.push(`       sans la réservation : ${d.freeAtSend.ids.map(nm).join(' & ')} «${d.freeAtSend.title}»`);
  return lines;
}

// ------------------------------------------------------------------ CLI
function parseArgs(argv) {
  const o = { file: null, free: false, solver: false, budget: null, moves: null, traces: [], json: null, options: {}, short: false,
    before: null, solverBefore: null, keys: false, names: false, soiree: null, gestures: false, reference: null };
  const value = (k, name) => {
    if (argv[k] == null || argv[k].startsWith('--')) throw new Error(`${name} attend une valeur`);
    return argv[k];
  };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--libre') o.free = true;
    else if (a === '--avant') o.before = value(++k, '--avant');
    else if (a === '--reference') o.reference = value(++k, '--reference');
    else if (a === '--solveur-avant') o.solverBefore = value(++k, '--solveur-avant');
    else if (a === '--solveur') o.solver = argv[k + 1] && !argv[k + 1].startsWith('--') && /\.jar$/i.test(argv[k + 1]) ? argv[++k] : true;
    else if (a === '--budget') { const raw = value(++k, '--budget'); o.budget = /^\d+$/.test(raw) ? Number(raw) : NaN; }
    else if (a === '--mouvements') { const raw = value(++k, '--mouvements'); o.moves = /^\d+$/.test(raw) ? Number(raw) : NaN; }
    else if (a === '--trace') o.traces.push(...value(++k, '--trace').split(',').filter(Boolean));
    else if (a === '--json') o.json = value(++k, '--json');
    else if (a === '--court') o.short = true;
    else if (a === '--cles') o.keys = true;
    else if (a === '--prenoms') o.names = true;
    else if (a === '--soiree') {
      const raw = value(++k, '--soiree');
      const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (raw === 'liste') o.soiree = 'liste';
      // Tout numéro à partir de 1 ; au-delà des entiers sûrs, un BigInt, qui
      // garde ses chiffres : un numéro de trop, refusé en route (soireeOf).
      else if (n >= 1) o.soiree = Number.isSafeInteger(n) ? n : BigInt(raw);
      else throw new Error(`--soiree attend un numéro de soirée à partir de 1, ou liste (reçu « ${raw} »)`);
    } else if (a === '--gestes') o.gestures = true;
    else if (a === '--option') {
      const [key, ...rest] = String(argv[++k] || '').split('=');
      const raw = rest.join('=');
      if (!key || !rest.length) throw new Error(`--option attend clé=valeur (reçu « ${argv[k]} »)`);
      o.options[key] = raw === 'true' ? true : raw === 'false' ? false : raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw;
    } else if (a === '-h' || a === '--help' || a === '--aide') o.help = true;
    else if (!a.startsWith('--') && !o.file) o.file = a;
    else throw new Error(`Option inconnue : ${a}`);
  }
  if (o.budget !== null && !(Number.isInteger(o.budget) && o.budget >= 100 && o.budget <= SOLVER_CEILING_MS)) {
    throw new Error(`--budget attend un nombre de millisecondes de 100 à ${SOLVER_CEILING_MS}`);
  }
  if (o.moves !== null && !(Number.isInteger(o.moves) && o.moves <= SOLVER_MOVES_MAX)) {
    throw new Error(`--mouvements attend un nombre entier de 0 à ${count(SOLVER_MOVES_MAX)} (0 : limite de temps seule)`);
  }
  if (o.solverBefore && !o.before) throw new Error('--solveur-avant va avec --avant');
  if (o.solverBefore && !o.solver) throw new Error('--solveur-avant demande aussi --solveur : les deux versions avec Timefold');
  if (o.before && o.traces.length) throw new Error('--trace détaille un seul rejeu : le lancer sans --avant');
  if (o.reference && o.before) throw new Error('--reference compare deux exports avec la version de travail : la lancer sans --avant.');
  if (o.reference && o.traces.length) throw new Error('--trace détaille un seul rejeu : le lancer sans --reference.');
  if (o.names && o.keys) throw new Error('--prenoms et --cles ne vont pas ensemble : --prenoms montre les prénoms, --cles les remplace par les clés S01…');
  return o;
}

// Aide : le bloc d'usage de l'en-tête ci-dessus, fins de ligne ignorées (git
// extrait les sources en CRLF sous Windows).
const USAGE = (() => {
  const lines = fs.readFileSync(__filename, 'utf8').split(/\r?\n/);
  const from = lines.findIndex(l => l.includes('node test/rejeu-soiree.js <export.json>'));
  const to = lines.findIndex(l => l.startsWith(' * Programmatique'));
  return lines.slice(from, to).map(l => l.replace(/^ \* ?/, '')).join('\n').trimEnd();
})();

// Prénoms du rejeu (plan du 8 novembre, A7) : sans --prenoms, le rapport, le
// bilan et le JSON prennent les clés S01… et T1… ; sans --cles non plus, ils le
// disent en tête dès qu'une personne de l'export a un nom différent de sa clé.
const MASKED = 'Prénoms masqués (clés S01…) : --prenoms pour les voir, sortie à garder hors du dépôt et de la PR.';
const hasNames = raw => Array.isArray(raw.people) && raw.people.some(p => typeof p?.key === 'string' && p.name && p.name !== p.key);
// Une ligne de --soiree liste.
const soireeLine = s => `Soirée ${s.k} : ouverture ${s.opening ?? 'inconnue'} ; ` +
  `${s.cut == null ? 'jusqu\'à la fin de l\'export' : `coupure ${s.cutLabel}`} ; ${count(s.lines)} ligne${s.lines > 1 ? 's' : ''}`;

async function main(argv = process.argv.slice(2), print = console.log, printError = console.error) {
  let o;
  // Erreur d'usage : ce qui manque ou ne va pas, puis l'usage, sur la sortie
  // d'erreur ; un bilan redirigé vers un fichier ne reçoit que le bilan.
  const misused = message => { printError(printable(message) + '\n\n' + USAGE); return 2; };
  try { o = parseArgs(argv); } catch (err) { return misused(err.message); }
  if (o.help) { print(USAGE); return 0; }
  if (!o.file) return misused('<export.json> attendu : l’export d’une soirée.');
  try {
    const raw = readExport(o.file);
    // --soiree liste : les soirées de l'export, puis l'arrêt, sans rejeu.
    if (o.soiree === 'liste') {
      print(soireesOf(raw).map(soireeLine).join('\n'));
      return 0;
    }
    // Export qui mêle plusieurs soirées : coupé ici, une fois, avant tout rejeu
    // (et avant de chercher la version « avant ») ; sans --soiree, refusé.
    const ev = loadEvening(soireeOf(raw, o.soiree));
    // Clés à la place des prénoms et des noms de table, sauf avec --prenoms.
    const masked = !o.names && !o.keys && hasNames(raw);
    if (!o.names) {
      for (const p of ev.people.values()) p.name = p.key;
      for (const tb of ev.tables.values()) tb.name = tb.key;
    }
    let res, text;
    if (o.reference) {
      // --cles, --prenoms et --soiree valent pour les deux exports.
      const ref = loadEvening(soireeOf(readExport(o.reference), o.soiree));
      if (!o.names) {
        for (const p of ref.people.values()) p.name = p.key;
        for (const tb of ref.tables.values()) tb.name = tb.key;
      }
      res = await runReference(ev, ref, { solver: o.solver, budget: o.budget, moves: o.moves, options: o.options, gestures: o.gestures,
        files: [path.basename(o.file), path.basename(o.reference)] });
      text = compareReport(res, { short: o.short });
    } else if (o.before) {
      res = await runCompare(ev, { budget: o.budget, moves: o.moves, options: o.options, gestures: o.gestures,
        // Timefold des deux côtés : le jar de chaque version (un jar donné pour
        // la version de travail ne vaut pas pour l'autre).
        before: { code: o.before, solver: o.solverBefore === 'sans' ? false : o.solverBefore || !!o.solver },
        after: { solver: o.solver } });
      text = compareReport(res, { short: o.short });
    } else {
      res = await (o.free ? runFree : runForced)(ev, { solver: o.solver, budget: o.budget, moves: o.moves, options: o.options,
        gestures: o.gestures });
      text = report(res, { traces: o.traces, short: o.short });
    }
    print(masked ? `${MASKED}\n${text}` : text);
    if (o.json) fs.writeFileSync(o.json, JSON.stringify(masked ? { prenoms: MASKED, ...res } : res, null, 1));
    return 0;
  } catch (err) {
    // Erreur d'utilisation : son message ; défaut du rejeu : la trace complète.
    // Le message peut citer le fichier lu (JSON abîmé) : filtré comme la sortie.
    printError(printable(err instanceof UsageError ? err.message : err?.stack || String(err)));
    return 1;
  }
}

module.exports = { loadEvening, readExport, soireeOf, soireesOf, runForced, runFree, runCompare, runReference, report, compareReport, analyse, loadCode, resolveJar, maxOf,
  peopleChanges, INDICATORS, verdict,
  computeWaits, replayJournal, duoHoldEnd, BLOCKER_PRIORITY, UNCONFIRMED_MS,
  stageWaitsOf, passagesFromEvents, balanceOf, summary, main, parseArgs, timeOf, UsageError };
if (require.main === module) main().then(code => { process.exitCode = code; }, err => { console.error(err); process.exitCode = 1; });
