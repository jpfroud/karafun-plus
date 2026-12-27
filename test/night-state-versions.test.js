'use strict';
// Retour à une version précédente (page du bar, DEPLOIEMENT-SERVEUR.md §17) :
// une version antérieure à FULL_RESTORE_SINCE reprend la soirée sans tout ce
// que celle-ci sauvegarde ; tant qu'une soirée est en mémoire, la route et la
// page la refusent. Les chemins de champs sauvegardés d'une soirée remplie
// (tables, personnes, titres, duo, prochain annoncé, envoi en cours, titres
// suivis dans KaraFun) sont figés par version
// dans test/fixtures/sauvegarde-chemins-<version>.json. Un champ ajouté ou
// retiré demande de mettre FULL_RESTORE_SINCE à la version qui le publiera,
// puis d'enregistrer ses chemins : node test/night-state-versions.test.js --ecrire.
// Ce test ne voit pas une valeur ou une règle de reprise nouvelle dans un champ
// existant : la règle d'AGENTS.md s'applique aussi à elles. Il ne voit pas non
// plus un champ nouveau que server.js pose sur l'envoi en cours ou un titre
// suivi : écrits ici à la main (`pending`, `tracked`), seules leurs sélections
// viennent de l'ordonnanceur.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Scheduler } = require('../scheduler');
const { TableAccess } = require('../table-access');
const { spawnSync } = require('node:child_process');
const { snapshotNight, restoreNight, FULL_RESTORE_SINCE } = require('../night-state');

function populatedNight() {
  const scheduler = new Scheduler();
  const access = new TableAccess();
  scheduler.table('1'); scheduler.setHeadcount('1', 3); access.issue('1');
  const first = scheduler.join({ tableId: '1', name: 'S01' });
  const second = scheduler.join({ tableId: '1', name: 'S02' });
  const third = scheduler.join({ tableId: '1', name: 'S03' });
  scheduler.inviteDuet(first, second.id, { songId: 42, title: 'T1', artist: 'A' });
  scheduler.chooseSong(third, { songId: 43, title: 'T2', artist: 'A' });
  const turn = scheduler.select();
  // Ordre de la soirée : envoi à KaraFun, début sur scène, fin du titre.
  scheduler.commit(turn); scheduler.recordStage(turn); scheduler.songEnded(turn.ids);
  scheduler.chooseSong(first, { songId: 44, title: 'T3', artist: 'A' });
  // Envoi en cours (server.js, `pending`) et copie prête d'une relance ⏮
  // suivie dans KaraFun (`tracked`, `awaitingPlay`) : la sélection y est
  // gardée entière, avec le dernier départ de table noté (`departures`).
  const next = scheduler.select();
  // Champs que v3.2.0 sauvegarde pour une priorité et pour la chaîne du
  // prochain annoncé (night-state.js : validDeferral, reservedNext) ; les
  // gestes du bar qui les créent passent par server.js.
  const now = Date.now();
  second.deferral = { entryId: 'e1', total: 0, until: now + 60000, afterPriority: true, endedFor: third.id, endedAt: now };
  scheduler.reservedNext = { personId: third.id, reservedAt: now, byStaff: true, borrowable: true, pulledBack: now,
    then: { personId: first.id, reservedAt: now, pulled: true, forId: third.id, forAt: now, retry: true, back: true } };
  // Jalon 2 (publié avec le jalon 1 sous la v3.5.0) : refus motivé (`why` ;
  // le petit mot reste en mémoire, snapshotNight le retire), ouverture de
  // table (`instance`) et personne déplacée (`movedFrom`, avec l'instance de
  // la table quittée).
  scheduler.table('2'); scheduler.setHeadcount('2', 2); access.issue('2');
  const guest = scheduler.join({ tableId: '2', name: 'S04' });
  const mover = scheduler.join({ tableId: '2', name: 'S05' });
  const invite = scheduler.inviteDuet(third, guest.id, { songId: 45, title: 'T4', artist: 'A' });
  scheduler.answerDuet(guest, false, invite.entryId, { reason: 'tooHard', message: 'Une autre fois !' });
  scheduler.moveToTable([mover.id], '1', { from: '2' });
  // Duos ouverts (v3.8.0) : candidature avec niveau, duo né d'un appel
  // (`call`, qui se rouvre si l'invité s'en va) et personnes écartées d'un
  // appel rouvert (`excludedIds`, sur l'appel et dans `call`). Mot de l'appel
  // pour la salle (v4.0.0) : `note`, sur l'appel et dans `call`.
  scheduler.table('3'); scheduler.setHeadcount('3', 1); access.issue('3');
  const caller = scheduler.join({ tableId: '3', name: 'S06' });
  const open = scheduler.openDuet(caller, { song: { songId: 46, title: 'T5', artist: 'A' }, note: 'N1' });
  scheduler.requestDuetJoin(guest, caller.id, open.entryId, 2);
  const called = scheduler.openDuet(caller, { song: { songId: 47, title: 'T6', artist: 'A' }, note: 'N2' });
  scheduler.requestDuetJoin(first, caller.id, called.entryId, 3);
  scheduler.answerDuetJoin(caller, called.entryId, first.id, true);
  scheduler.reopenCall(caller, called.entryId);
  scheduler.requestDuetJoin(second, caller.id, called.entryId, 3);
  scheduler.answerDuetJoin(caller, called.entryId, second.id, true);
  const reopened = scheduler.inviteDuet(caller, mover.id, { songId: 48, title: 'T7', artist: 'A' });
  scheduler.reopenCall(caller, reopened.entryId);
  const pending = { sel: next, before: new Set([7]), at: now, attempts: 1, retryAt: null };
  const tracked = [{ queueId: 7, sel: turn, addedAt: now, startedAt: now, awaitingPlay: true }];
  // Fin de soirée automatique (v3.5.0) : bandeau complet, marque durable d'un
  // découpage et interrupteur du matin. `defaults` (v4.0.0) : options remises
  // par défaut par la nouvelle soirée automatique.
  return JSON.parse(JSON.stringify(snapshotNight({ scheduler, access, pending, tracked, settings: { auto: true, autoPlay: false,
    baseUrl: 'https://test.invalid', pushDelaySec: 45, playDelaySec: 8,
    autoClose: { kind: 'split', at: now, closedAt: now - 3600000, eveningId: '2026-11-06_2040_ab12', openedAt: now - 12 * 3600000,
      titles: 37, singers: 18, autoStopped: true, privateEvent: false, defaults: true },
    splitHandledAt: now - 3600000, autoNewEvening: true } })));
}

// Chemins de tous les champs : « .scheduler.people[].song.title ».
function savedPaths(value, prefix = '', found = new Set()) {
  if (Array.isArray(value)) value.forEach(item => savedPaths(item, `${prefix}[]`, found));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) { found.add(`${prefix}.${key}`); savedPaths(item, `${prefix}.${key}`, found); }
  }
  return found;
}

const fixture = path.join(__dirname, 'fixtures', `sauvegarde-chemins-${FULL_RESTORE_SINCE}.json`);
// Les chemins d'une version publiée ne se réécrivent jamais : sans
// FULL_RESTORE_SINCE relevé, --ecrire refuse et la garde reste en place.
if (process.argv.includes('--ecrire')) {
  if (fs.existsSync(fixture)) {
    const name = path.basename(fixture);
    console.error([`${name} existe déjà : --ecrire ne remplace jamais un fichier de chemins.`,
      `Déjà dans main (git fetch origin main, puis git cat-file -e origin/main:test/fixtures/${name} réussit) : version publiée ou publiable, relève FULL_RESTORE_SINCE (night-state.js), puis relance --ecrire.`,
      'Absent de main : jamais publié, efface-le, puis relance --ecrire.'].join('\n'));
    process.exitCode = 1;
  } else {
    fs.writeFileSync(fixture, `${JSON.stringify([...savedPaths(populatedNight())].sort(), null, 2)}\n`, { flag: 'wx' });
  }
}

// Champs des modes par tours et de leur optimiseur, retirés après la v4.4.0
// sans relever FULL_RESTORE_SINCE : de la v4.0.0 à la v4.4.0, la file d'attente
// ne s'en sert pas et prend leur valeur d'origine (reprise, titre retiré et
// suite de la soirée essayés dans les deux). Fixes : un autre champ retiré
// échoue ici.
const RETIRED = new Set([
  ...['departureSerial', 'firstCycle', 'groupDepartures', 'recentGroups', 'roundOwed'].map(key => `.scheduler.${key}`),
  ...['continuousSolver', 'firstRunMax', 'guestIsTurn', 'interleaveArrivals', 'solverEnabled', 'solverRefinePauseMs', 'solverSettleMs',
    'tableRotation', 'waitLine', 'weightedTables'].map(key => `.scheduler.opts.${key}`),
  ...['.pending.sel', '.tracked[].sel'].flatMap(sel => ['cycleClosing', 'departures', 'firstCycle', 'newGroupRound', 'pickedAt'].map(key => `${sel}.${key}`)),
  ...['before', 'after'].flatMap(state => ['departures', 'duetCooldowns', 'firstCycle', 'recentGroups', 'roundGroups', 'roundOwed', 'tableServeCounts']
    .map(key => `.tracked[].sel.turnCredit.${state}.${key}`)),
  // Compteur de « recule de 3 places », retiré après la v4.9.0 : il ne changeait
  // que la place dans Q, que la file d'attente ne lit qu'à égalité parfaite.
  '.scheduler.people[].held', ...['before', 'after'].map(state => `.tracked[].sel.turnCredit.${state}.people[].held`),
]);

test('chaque champ sauvegardé d’une soirée remplie est repris depuis FULL_RESTORE_SINCE', () => {
  assert.match(FULL_RESTORE_SINCE, /^v\d+\.\d+\.\d+$/);
  assert.ok(fs.existsSync(fixture), `${path.basename(fixture)} absent : enregistrer les chemins de ${FULL_RESTORE_SINCE}`);
  const expected = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  assert.deepEqual([...savedPaths(populatedNight())].sort(), expected.filter(item => !RETIRED.has(item)),
    'champ sauvegardé ajouté ou retiré : mettre FULL_RESTORE_SINCE (night-state.js) à la version qui le publiera, puis enregistrer ses chemins (--ecrire)');
  for (const known of ['.scheduler.firstCycle', '.scheduler.reservedNext.then.personId', '.scheduler.reservedNext.pulledBack',
    '.scheduler.stageHistory[].turn', '.scheduler.people[].deferral.afterPriority',
    '.tracked[].awaitingPlay', '.pending.sel.departures', '.tracked[].sel.departures',
    '.settings.autoClose.kind', '.settings.autoClose.privateEvent', '.settings.splitHandledAt', '.settings.autoNewEvening',
    '.scheduler.tables[].instance', '.scheduler.people[].movedFrom.instance', '.scheduler.people[].inbox[].params.why']) assert.ok(expected.includes(known), known);
  // Le petit mot d'un refus n'entre jamais dans la sauvegarde (F7).
  assert.deepEqual(expected.filter(item => /\.message$/.test(item)), [], 'aucun petit mot sauvegardé');
});

test('FULL_RESTORE_SINCE ne descend jamais sous la plus haute version des fichiers de chemins', () => {
  const version = name => name.match(/^sauvegarde-chemins-v(\d+)\.(\d+)\.(\d+)\.json$/)?.slice(1).map(Number);
  const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  const known = fs.readdirSync(path.join(__dirname, 'fixtures')).map(version).filter(Boolean).sort(compare);
  assert.ok(known.length, 'au moins un fichier de chemins');
  assert.ok(compare(version(`sauvegarde-chemins-${FULL_RESTORE_SINCE}.json`), known.at(-1)) >= 0,
    `FULL_RESTORE_SINCE (${FULL_RESTORE_SINCE}) sous v${known.at(-1).join('.')}`);
});

test('--ecrire ne remplace jamais les chemins figés d’une version', { skip: process.argv.includes('--ecrire') ? 'appel imbriqué' : false }, () => {
  const before = fs.readFileSync(fixture, 'utf8');
  const run = spawnSync(process.execPath, [__filename, '--ecrire'], { encoding: 'utf8' });
  assert.notEqual(run.status, 0, 'refus quand le fichier existe');
  const name = path.basename(fixture);
  assert.match(run.stderr, new RegExp(`^${name.replace(/\./g, '\\.')} existe déjà : --ecrire ne remplace jamais un fichier de chemins\\.\n` +
    `Déjà dans main \\(git fetch origin main, puis git cat-file -e origin/main:test/fixtures/${name.replace(/\./g, '\\.')} réussit\\) : version publiée ou publiable, relève FULL_RESTORE_SINCE \\(night-state\\.js\\), puis relance --ecrire\\.\n` +
    'Absent de main : jamais publié, efface-le, puis relance --ecrire\\.'));
  assert.equal(fs.readFileSync(fixture, 'utf8'), before);
});

// Soirée d'essai sauvegardée par le code de la v4.4.0 après deux gestes du bar
// (« Compromis » choisi avant la file d'attente) : ses empreintes comptaient
// les champs des modes par tours. Sans conversion, « Annuler » ne rendait plus
// l'ordre affiché, et des lignes que le bar n'avait pas touchées bougeaient.
test('Sauvegarde de la v4.4.0 : « Annuler » rend l’ordre affiché avant le geste', () => {
  const { save, beforeSecond } = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'soiree-gestes-v4.4.0.json'), 'utf8'));
  const native = save.scheduler.manualChanges[0].native;
  const resume = change => {
    const copy = structuredClone(save), scheduler = new Scheduler();
    change?.(copy.scheduler);
    restoreNight(copy, { scheduler, access: new TableAccess(), settings: {} });
    return scheduler;
  };
  const s = resume();
  assert.equal(s.canUndoManualChange(native), true, 'dernier geste annulable à l’identique');
  s.undoLastManualChange(null, native);
  assert.deepEqual(s.presenceView().filter(turn => !turn.future).map(turn => turn.ids[0]), beforeSecond);
  assert.equal(s.canUndoManualChange(native), true, 'le geste d’avant aussi');
  // File changée depuis le geste : l'annulation reste recalculée.
  assert.equal(resume(data => { data.appearanceSerial++; }).canUndoManualChange(native), false);
});
