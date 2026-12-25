'use strict';
// Duo ouvert, « Qui veut chanter en duo avec moi ? » (spec du 26 octobre
// 2026, F1 ; candidatures, demande du 6 décembre 2026) : un titre cherche un
// partenaire dans toute la salle, et une personne peut en ouvrir plusieurs.
// Comme une invitation sans réponse, il passe comme un solo. Les volontaires
// postulent avec leur niveau (1 « Un peu », 2 « Moyen », 3 « Beaucoup »),
// quelle que soit leur table, et son auteur choisit. Pendant la chanson en
// cours, l'envoi du prochain passage attend ce choix, au plus tard 30 s avant
// la fin estimée ; à l'envoi, sans choix, le candidat qui connaît le mieux la
// chanson est pris, et sans candidat il part en solo ; en « Duos uniquement »,
// il attend. Un duo né d'un appel se rouvre si son invité s'en va avant
// l'envoi. Les anciens journaux, où le premier volontaire devenait l'invité,
// se rejouent toujours (acceptOpenDuet).
// server.js est chargé dans un bac à sable `vm` (--demo), sans port ouvert,
// sauf le faux KaraFun (fake-karafun.js) sur un port libre.
const assert = require('node:assert/strict');
const { test } = require('node:test');
// Essais écrits pour les modes par tours (test/rotation-classique.js) : `classicTest`.
const { classicRotation, classicTests } = require('./rotation-classique');
const classicTest = classicTests(test);
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Scheduler } = require('../scheduler');
const { TableAccess } = require('../table-access');
const { snapshotNight, restoreNight } = require('../night-state');
const { computeStats } = require('../evening-stats');
const { startFakeKaraFun } = require('../fake-karafun');

const root = path.join(__dirname, '..');
const song = (songId, title) => ({ songId, title, artist: 'Artiste' });
const plain = value => JSON.parse(JSON.stringify(value));
const inbox = p => (p.inbox || []).map(n => [n.kind, n.params]);
const names = (s, ids) => ids.map(pid => s.people.get(pid).name).join(' & ');

// Léa (table 1), Max (table 3) avec son propre titre, Zoé seule (« En solo »).
function night() {
  const s = new Scheduler();
  const events = [];
  s._event = (type, fields) => events.push([type, fields]);
  const lea = s.join({ tableId: '1', name: 'Léa', headcount: 2 });
  const max = s.join({ tableId: '3', name: 'Max', headcount: 2 });
  const zoe = s.join({ tableId: 'Comptoir', name: 'Zoé' });
  s.chooseSong(max, song(5, 'Cinq'));
  return { s, events, lea, max, zoe };
}
const of = (events, type) => events.filter(([kind]) => kind === type).map(([, fields]) => fields);

// ---------------------------------------------------------------- ordonnanceur
test('ouvrir : titre du catalogue ou de la liste, plusieurs à la fois, sans niveau de l’auteur, jamais sans prénom', () => {
  const { s, events, lea, max, zoe } = night();
  // Page en cache : sans niveau.
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  assert.equal(lea.song, open, 'ajouté à la liste de Léa');
  assert.deepEqual(Object.keys(open.duet).sort(), ['openedAt', 'state']);
  assert.equal(open.duet.state, 'open');
  assert.ok(Number.isFinite(open.duet.openedAt));
  assert.equal(open.duet.partnerId, undefined, 'pas de partenaire');
  assert.deepEqual(of(events, 'duo.openRequested'), [{ personId: lea.id, entryId: open.entryId, fromCatalog: true }]);
  assert.ok(s.log.some(line => line.msg === 'Léa (Table 1) cherche un partenaire pour chanter « Titre » en duo'));
  // Demande 4 du 6 décembre : un deuxième appel de Léa, puis un troisième
  // depuis sa liste. Retours d'essai du 7 décembre 2026 : l'auteur ne dit
  // plus s'il connaît la chanson, ce sont les candidats qui le disent ; le
  // niveau qu'envoie encore une page en cache est ignoré.
  const second = s.openDuet(lea, { song: song(2, 'Deux'), level: 3 });
  assert.deepEqual(second.duet, { state: 'open', openedAt: second.duet.openedAt });
  assert.deepEqual(of(events, 'duo.openRequested')[1], { personId: lea.id, entryId: second.entryId, fromCatalog: true });
  assert.ok(s.log.some(line => line.msg === 'Léa (Table 1) cherche un partenaire pour chanter « Deux » en duo'));
  s.chooseSong(lea, song(3, 'Trois'), 'append');
  const third = s.openDuet(lea, { entryId: lea.backlog.at(-1).entryId });
  [open.duet.openedAt, second.duet.openedAt, third.duet.openedAt] = [1000, 2000, 3000];
  assert.deepEqual(s.openDuets().map(row => [row.owner.id, row.song.title]), [[lea.id, 'Trois'], [lea.id, 'Deux'], [lea.id, 'Titre']],
    'trois appels, du plus récent au plus ancien');
  // Titre déjà dans la liste : Max.
  const listed = s.openDuet(max, { entryId: max.song.entryId });
  assert.equal(listed, max.song);
  assert.deepEqual(Object.keys(listed.duet).sort(), ['openedAt', 'state']);
  assert.equal(of(events, 'duo.openRequested').at(-1).fromCatalog, false);
  // Place sans prénom : refusée, ni titre ni candidature.
  const placeholder = s.join({ tableId: 'Comptoir', name: 'Solo 1', nameRequired: true });
  assert.throws(() => s.openDuet(placeholder, { song: song(4, 'Quatre') }), { message: 'Indique d’abord ton prénom.' });
  assert.deepEqual(s.songsOf(placeholder), []);
  assert.throws(() => s.requestDuetJoin(placeholder, lea.id, open.entryId, 2), { message: 'Indique d’abord ton prénom.' });
  assert.equal(open.duoRequests, undefined);
  // Un titre déjà en duo, ou déjà ouvert, ne s'ouvre pas.
  const invite = s.inviteDuet(zoe, max.id, song(6, 'Six'));
  assert.throws(() => s.openDuet(zoe, { entryId: invite.entryId }), { message: 'Ce titre est déjà prévu en duo.' });
  assert.throws(() => s.openDuet(lea, { entryId: open.entryId }), { message: 'Ce titre est déjà prévu en duo.' });
  // Des demandes « Duo ? » déjà faites sur un titre deviennent ses candidatures.
  s.chooseSong(zoe, song(7, 'Sept'), 'append');
  const asked = zoe.backlog[0];
  s.requestDuetJoin(lea, zoe.id, asked.entryId);
  s.openDuet(zoe, { entryId: asked.entryId });
  assert.equal(asked.duet.state, 'open');
  assert.deepEqual(s.duetJoinRequestsFor(zoe).map(row => [row.entryId, row.fromName]), [[asked.entryId, 'Léa']]);
  // « Duo ? » sur un duo ouvert : une candidature, Léa choisira.
  const applied = s.requestDuetJoin(zoe, lea.id, open.entryId, 2);
  assert.deepEqual([applied.direct, applied.open], [false, true]);
  assert.equal(open.duet.state, 'open');
});

test('sans volontaire, il passe comme un solo : place, présence de l’auteur seul, ni Timefold ni ordre du bar relancés', () => {
  const { s, lea, max } = night();
  s.chooseSong(lea, song(1, 'Titre'));
  const fingerprints = () => [s.solverContextFingerprint(), s.manualContextFingerprint()];
  const before = fingerprints();
  const open = s.openDuet(lea, { entryId: lea.song.entryId });
  assert.deepEqual(fingerprints(), before, 'il passe comme avant : le plan et l’ordre du bar restent');
  const lines = s.readyView();
  assert.deepEqual(lines.map(line => [names(s, line.ids), line.song.title]).sort(), [['Léa', 'Titre'], ['Max', 'Cinq']]);
  const mine = lines.find(line => line.ids[0] === lea.id);
  assert.equal(mine.kind, undefined, 'pas un duo');
  assert.equal(mine.song.duet.state, 'open', 'la ligne garde la demande pour l’affichage');
  if (s.select().ids[0] !== lea.id) s.commit(s.select()); // Max d'abord, s'il passe avant
  const sel = s.select();
  assert.deepEqual(sel.ids, [lea.id]);
  assert.equal(sel.label, 'Léa · Table 1', 'KaraFun reçoit le nom de Léa seule');
  assert.equal(open.duet.state, 'open', 'rien n’expire avant l’envoi');
  assert.equal(max.duetGuestCount || 0, 0);
});

// Chaque envoi fait sonner le téléphone de l'auteur : retirée ou refusée puis
// renvoyée en boucle, une candidature (ou une demande « Duo ? ») le faisait
// sonner sans fin. Deux envois, choix du gérant le 25 décembre 2026 : refusée
// deux fois, une demande a peu de chances de passer la troisième.
test('candidature ou « Duo ? » renvoyée en boucle : deux envois par personne et par titre, puis dix minutes d’attente', () => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    const { s, lea, max, zoe } = night();
    const again = { message: 'Tu as déjà envoyé plusieurs fois cette demande. Laisse un peu de temps avant de la renvoyer.' };
    const plain = s.chooseSong(lea, song(1, 'Titre'));
    const call = s.openDuet(lea, { song: song(2, 'Appel') });
    const title = plain?.entryId || lea.song.entryId;
    // Sur l'appel, Max se retire (le geste ordinaire pour changer d'étoiles) ;
    // sur « Duo ? », Léa refuse. Le second titre a son propre compte.
    for (const [entryId, end] of [
      [call.entryId, () => s.cancelDuetJoin(max, lea.id, call.entryId)],
      [title, () => s.answerDuetJoin(lea, title, max.id, false)],
    ]) {
      for (let k = 1; k <= 2; k++) { s.requestDuetJoin(max, lea.id, entryId, k); end(); now += 10000; }
      const version = s.version;
      assert.throws(() => s.requestDuetJoin(max, lea.id, entryId, 1), again);
      assert.equal(s.version, version, 'un envoi refusé ne fait pas recalculer la file');
      s.requestDuetJoin(zoe, lea.id, entryId, 1);
      assert.ok(s.duetJoinRequestsFor(lea).some(row => row.fromId === zoe.id && row.entryId === entryId), 'une autre personne peut toujours demander');
    }
    now += 10 * 60000;
    s.requestDuetJoin(max, lea.id, call.entryId, 2);
    assert.ok(s.duetJoinRequestsFor(lea).some(row => row.fromId === max.id), 'dix minutes plus tard, la demande repart');
    assert.ok(!JSON.stringify([...s.people.values()]).includes('joinSends'), 'rien de plus dans la sauvegarde');
  } finally { Date.now = realNow; }
});

// Le guide du bar le promet : un appel rouvert s'adresse de nouveau à toute la
// salle, et une demande « Duo ? » refusée n'écarte pas de l'appel ouvert
// ensuite. Avec un seul compte par titre, un candidat jamais refusé, qui avait
// corrigé ses étoiles, ne pouvait plus revenir après le départ du choisi.
test('duo ouvert de nouveau : chacun peut y postuler, même après deux envois', () => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => ++now;
  try {
    const { s, lea, max, zoe } = night();
    const ask = (entryId, level = 1) => s.requestDuetJoin(max, lea.id, entryId, level);
    const twice = entryId => { ask(entryId); s.cancelDuetJoin(max, lea.id, entryId); ask(entryId, 3); };
    const refused = (entryId, why) => assert.throws(() => ask(entryId), /déjà envoyé plusieurs fois/, why);
    const { entryId } = s.openDuet(lea, { song: song(1, 'Titre') });
    twice(entryId); // Max corrige ses étoiles
    s.requestDuetJoin(zoe, lea.id, entryId, 2);
    s.answerDuetJoin(lea, entryId, zoe.id, true); // Zoé choisie : la candidature de Max s'efface
    assert.equal(s.leaveDuet(zoe, lea.id, entryId).reopened, true);
    twice(entryId);
    s.cancelDuetJoin(max, lea.id, entryId);
    refused(entryId, 'la même limite vaut pour l’appel rouvert');
    s.closeOpenDuet(lea, entryId);
    s.openDuet(lea, { entryId, note: 'une voix grave' }); // refermé, puis relancé avec une note
    twice(entryId);
    s.chooseSong(lea, song(2, 'Autre'), 'append');
    const other = s.songsOf(lea).at(-1).entryId;
    for (let k = 0; k < 2; k++) { ask(other); s.answerDuetJoin(lea, other, max.id, false); }
    refused(other, '« Duo ? » refusée deux fois');
    s.openDuet(lea, { entryId: other });
    ask(other);
    assert.deepEqual(s.duetJoinRequestsFor(lea).filter(row => row.fromId === max.id).map(row => row.entryId), [entryId, other]);
  } finally { Date.now = realNow; }
});

// Demandes 1 et 4 du 6 décembre 2026 : une candidature est une demande de duo
// (song.duoRequests) avec un niveau, de n'importe quelle table, celle de
// l'auteur comprise ; l'auteur choisit, même quelqu'un qui connaît moins la
// chanson.
test('candidatures : toute table, même la sienne, avec un niveau ; l’auteur choisit, seul le choisi est prévenu ; jamais deux places', () => {
  const { s, events, lea, max, zoe } = night();
  const bob = s.join({ tableId: '1', name: 'Bob' });
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  assert.throws(() => s.requestDuetJoin(lea, lea.id, open.entryId, 3), { message: 'C’est déjà ton titre.' });
  const bobs = s.requestDuetJoin(bob, lea.id, open.entryId, 3);
  assert.deepEqual([bobs.direct, bobs.open], [false, true], 'Bob, de la table de Léa : une candidature, pas un duo direct');
  s.requestDuetJoin(max, lea.id, open.entryId, 1);
  s.requestDuetJoin(zoe, lea.id, open.entryId); // page en cache : sans niveau
  assert.equal(open.duet.state, 'open', 'personne n’est pris d’office');
  assert.throws(() => s.requestDuetJoin(max, lea.id, open.entryId, 3), { message: 'Ta candidature est déjà envoyée.' });
  assert.deepEqual(s.duetJoinRequestsFor(lea).map(row => [row.fromName, row.level ?? null]), [['Bob', 3], ['Max', 1], ['Zoé', null]]);
  assert.deepEqual(s.duetJoinRequestsBy(max).map(row => [row.ownerName, row.entryId, row.level]), [['Léa', open.entryId, 1]]);
  assert.deepEqual(of(events, 'duo.joinRequested').map(row => [row.requesterId, row.direct, row.open, row.level ?? null]),
    [[bob.id, false, true, 3], [max.id, false, true, 1], [zoe.id, false, true, null]]);
  assert.ok(s.log.some(line => line.msg === 'Bob se propose pour chanter « Titre » avec Léa (connaît la chanson : beaucoup)'));
  // Cinq candidatures au plus.
  const [ana, ben] = ['Ana', 'Ben'].map((name, i) => s.join({ tableId: String(20 + i), name, headcount: 2 }));
  for (const p of [ana, ben]) s.requestDuetJoin(p, lea.id, open.entryId, 2);
  assert.throws(() => s.requestDuetJoin(s.join({ tableId: '30', name: 'Cléo', headcount: 2 }), lea.id, open.entryId, 3),
    { message: 'Plusieurs personnes se proposent déjà pour ce duo. Attends le choix.' });
  // Une candidature retirée, une autre refusée par Léa : l'appel reste ouvert.
  s.cancelDuetJoin(ana, lea.id, open.entryId);
  assert.deepEqual(of(events, 'duo.joinCancelled'), [{ requesterId: ana.id, ownerId: lea.id, entryId: open.entryId, open: true }]);
  assert.ok(s.log.some(line => line.msg === 'Ana retire sa candidature au duo de Léa'));
  s.answerDuetJoin(lea, open.entryId, ben.id, false);
  assert.deepEqual(inbox(ben), [['joinRefused', { name: 'Léa', title: 'Titre' }]]);
  assert.equal(open.duet.state, 'open');
  // Léa choisit Max, qui connaît moins la chanson que Bob : son choix prime.
  // Ben, refusé, reste écarté si le duo se rouvre ; Ana, qui s'est retirée,
  // non (relecture de 8f516bb).
  s.answerDuetJoin(lea, open.entryId, max.id, true);
  assert.deepEqual(open.duet, { partnerId: max.id, state: 'accepted', call: { partnerLevel: 1, excludedIds: [ben.id] } });
  assert.equal(open.duoRequests, undefined);
  assert.deepEqual(s.openDuets(), [], 'plus aucun bandeau');
  assert.deepEqual(inbox(max), [['joinAccepted', { name: 'Léa', title: 'Titre', open: true }]]);
  // Retours d'essai du 7 décembre 2026 : seul le candidat choisi est prévenu.
  for (const other of [bob, zoe]) assert.deepEqual(inbox(other), [], `${other.name}, pas choisi : aucun avis`);
  assert.deepEqual(of(events, 'duo.joinAnswered').at(-1),
    { personId: lea.id, ownerId: lea.id, requesterId: max.id, entryId: open.entryId, accepted: true, open: true });
  assert.ok(s.log.some(line => line.msg === 'Léa accepte de chanter « Titre » avec Max : Léa garde son tour, Max garde ses propres titres'));
  assert.throws(() => s.requestDuetJoin(zoe, lea.id, open.entryId, 3), { message: 'Ce titre est déjà prévu en duo.' });
  // L'invité garde son titre et son tour : un seul ticket chacun ; premier
  // ajouté, premier servi.
  assert.equal(max.song.title, 'Cinq');
  assert.deepEqual(s.guestDuetsOf(max).map(row => row.entryId), [open.entryId]);
  assert.deepEqual(s.readyView().map(line => [names(s, line.ids), line.song.title, line.kind || 'solo']),
    [['Max', 'Cinq', 'solo'], ['Léa & Max', 'Titre', 'duo']]);
  // Hors événement privé, une personne n'a jamais deux places dans la rotation.
  const call = s.openDuet(max, { entryId: max.song.entryId });
  s.requestDuetJoin(zoe, max.id, call.entryId, 3);
  s.answerDuetJoin(max, call.entryId, zoe.id, true);
  assert.ok(!s.Q.includes(zoe.id), 'Zoé, sans titre, n’entre pas dans la file en rejoignant un duo');
  assert.equal(new Set(s.Q).size, s.Q.length, 'aucun ticket en double');
  assert.deepEqual(s.Q.filter(pid => pid === max.id), [max.id], 'Max : un seul ticket, invité ou pas');
});

// Relecture de 8f516bb (audit des cas limites) : un candidat que l'auteur
// refuse ne voit plus l'appel et ne peut plus y postuler, comme qui a refusé
// une invitation ou s'est retiré (`excludedIds`). Avant, il repostulait
// aussitôt : sa nouvelle heure faisait revenir et sonner la fenêtre de
// l'auteur remise à plus tard, et le choix d'office pouvait le prendre à
// l'envoi. Une candidature que son candidat retire se renvoie toujours, par
// exemple avec d'autres étoiles.
test('candidature refusée : ni nouvelle candidature ni choix d’office pour ce candidat ; une candidature retirée se renvoie', () => {
  const { s, events, lea, zoe } = night();
  const bob = s.join({ tableId: '4', name: 'Bob', headcount: 2 });
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  s.requestDuetJoin(zoe, lea.id, open.entryId, 3);
  s.requestDuetJoin(bob, lea.id, open.entryId, 1);
  s.answerDuetJoin(lea, open.entryId, zoe.id, false);
  assert.deepEqual(open.duet, { state: 'open', openedAt: open.duet.openedAt, excludedIds: [zoe.id] }, 'Zoé, refusée : écartée de l’appel');
  assert.deepEqual(inbox(zoe), [['joinRefused', { name: 'Léa', title: 'Titre' }]]);
  assert.throws(() => s.requestDuetJoin(zoe, lea.id, open.entryId, 3), { message: 'Ce duo cherche un autre partenaire.' },
    'Zoé ne repostule pas : la fenêtre de Léa remise à plus tard ne revient pas pour elle');
  assert.deepEqual(of(events, 'duo.joinRequested').map(row => row.requesterId), [zoe.id, bob.id]);
  // Bob retire sa candidature et la renvoie avec plus d'étoiles.
  s.cancelDuetJoin(bob, lea.id, open.entryId);
  s.requestDuetJoin(bob, lea.id, open.entryId, 2);
  assert.deepEqual(s.duetJoinRequestsFor(lea).map(row => [row.fromName, row.level]), [['Bob', 2]]);
  // À l'envoi, sans choix de Léa : Bob, jamais Zoé, qui connaissait mieux la
  // chanson ; l'exclusion suit le duo, pour une réouverture.
  s.commit(s.select()); // Max d'abord (titre ajouté avant)
  assert.deepEqual(s.select({ sending: true }).ids, [lea.id, bob.id]);
  assert.deepEqual(open.duet, { partnerId: bob.id, state: 'accepted', call: { partnerLevel: 2, excludedIds: [zoe.id] } });
});

// Relecture de 281cf3b (passe 2, cellules d'états et essais manquants) : le
// candidat refusé reste écarté quoi qu'il arrive ensuite (retrait ou second
// refus périmés, départ et retour, « Duos uniquement », reprise de la
// soirée, retrait du partenaire choisi, « Changer de partenaire »), et un
// refus sur un appel déjà rouvert ajoute le candidat aux personnes écartées
// sans effacer les précédentes.
test('candidat refusé : retrait, second refus, départ et retour, « Duos uniquement », reprise, réouvertures ; refus sur un appel rouvert', () => {
  const { s, lea, max, zoe } = night();
  const [bob, gus, ana] = [['4', 'Bob'], ['5', 'Gus'], ['6', 'Ana']].map(([tableId, name]) => s.join({ tableId, name, headcount: 2 }));
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  for (const p of [zoe, bob]) s.requestDuetJoin(p, lea.id, open.entryId, 2);
  s.answerDuetJoin(lea, open.entryId, zoe.id, false);
  const shut = { message: 'Ce duo cherche un autre partenaire.' };
  assert.throws(() => s.cancelDuetJoin(zoe, lea.id, open.entryId), { message: 'Demande de duo introuvable.' });
  assert.throws(() => s.answerDuetJoin(lea, open.entryId, zoe.id, false), { message: 'Cette demande de duo n’est plus valable.' });
  assert.deepEqual(open.duet.excludedIds, [zoe.id], 'second refus périmé : rien ne change');
  s.leave(zoe, 'staff');
  s.chooseSong(zoe, song(7, 'Sept'));
  assert.equal(zoe.withdrawnAt, null, 'Zoé revient');
  s.duoOnlyRule = () => true;
  assert.throws(() => s.requestDuetJoin(zoe, lea.id, open.entryId, 3), shut, 'départ et retour, « Duos uniquement » : toujours écartée');
  const access = new TableAccess(), back = new Scheduler(), settings = { auto: false, autoPlay: false, pushDelaySec: 0, playDelaySec: 0 };
  for (const t of s.tables.keys()) access.issue(t);
  restoreNight(plain(snapshotNight({ scheduler: s, access, settings })), { scheduler: back, access: new TableAccess(), settings: { ...settings } });
  assert.throws(() => back.requestDuetJoin(back.people.get(zoe.id), lea.id, open.entryId, 3), shut, 'après une reprise de la soirée');
  s.answerDuetJoin(lea, open.entryId, bob.id, true);
  s.leaveDuet(bob, lea.id, open.entryId);
  assert.deepEqual(open.duet.excludedIds, [zoe.id, bob.id], 'Bob se retire : appel rouvert sans Zoé ni Bob');
  s.requestDuetJoin(max, lea.id, open.entryId, 1);
  s.answerDuetJoin(lea, open.entryId, max.id, true);
  s.reopenCall(lea, open.entryId);
  assert.deepEqual(open.duet.excludedIds, [zoe.id, bob.id, max.id], '« Changer de partenaire » : Max s’ajoute');
  // Refus sur l'appel rouvert : Gus s'ajoute, personne n'est oublié.
  for (const p of [gus, ana]) s.requestDuetJoin(p, lea.id, open.entryId, 3);
  s.answerDuetJoin(lea, open.entryId, gus.id, false);
  assert.deepEqual(open.duet.excludedIds, [zoe.id, bob.id, max.id, gus.id]);
  for (const p of [zoe, bob, max, gus]) assert.throws(() => s.requestDuetJoin(p, lea.id, open.entryId, 3), shut, p.name);
  s.answerDuetJoin(lea, open.entryId, ana.id, true);
  assert.deepEqual(open.duet, { partnerId: ana.id, state: 'accepted', call: { partnerLevel: 3, excludedIds: [zoe.id, bob.id, max.id, gus.id] } });
});

// Règle d'avant le 6 décembre 2026, gardée pour rejouer les anciens journaux
// (duo.openAccepted) : le premier volontaire devient l'invité ; ce duo, sans
// `call`, ne se rouvre pas.
test('ancien journal : le premier volontaire devient l’invité quelle que soit sa table, le second est refusé, jamais deux places', () => {
  const { s, events, lea, max, zoe } = night();
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  assert.throws(() => s.acceptOpenDuet(lea, lea.id, open.entryId), { message: 'C’est déjà ton titre.' });
  const accepted = s.acceptOpenDuet(max, lea.id, open.entryId);
  assert.equal(accepted, open);
  assert.deepEqual(open.duet, { partnerId: max.id, state: 'accepted' });
  assert.deepEqual(s.openDuets(), [], 'plus aucun bandeau');
  // Critère 2 : un second « Je chante » reçoit le refus prévu.
  assert.throws(() => s.acceptOpenDuet(zoe, lea.id, open.entryId), { message: 'Quelqu’un a déjà rejoint ce duo.' });
  assert.deepEqual(open.duet, { partnerId: max.id, state: 'accepted' }, 'Max reste l’invité');
  assert.deepEqual(inbox(lea), [['openAccepted', { name: 'Max', title: 'Titre' }]], 'Léa est prévenue');
  assert.deepEqual(inbox(zoe), []);
  assert.deepEqual(of(events, 'duo.openAccepted'), [{ personId: max.id, ownerId: lea.id, partnerId: max.id, entryId: open.entryId }]);
  assert.ok(s.log.some(line => line.msg === 'Max (Table 3) rejoint Léa en duo sur « Titre » : seul Léa dépense son tour'));
  // L'invité garde son titre et son tour : un seul ticket chacun.
  assert.equal(max.song.title, 'Cinq');
  assert.deepEqual(s.guestDuetsOf(max).map(row => row.entryId), [open.entryId]);
  // Premier ajouté, premier servi : Max a ajouté « Cinq » avant le duo de Léa.
  const view = s.readyView();
  assert.deepEqual(view.map(line => [names(s, line.ids), line.song.title, line.kind || 'solo']),
    [['Max', 'Cinq', 'solo'], ['Léa & Max', 'Titre', 'duo']]);
  // Hors événement privé, une personne n'a jamais deux places dans la rotation.
  const zoeDuet = s.openDuet(max, { entryId: max.song.entryId });
  s.acceptOpenDuet(zoe, max.id, zoeDuet.entryId);
  assert.ok(!s.Q.includes(zoe.id), 'Zoé, sans titre, n’entre pas dans la file en rejoignant un duo');
  assert.equal(new Set(s.Q).size, s.Q.length, 'aucun ticket en double');
  assert.deepEqual(s.Q.filter(pid => pid === max.id), [max.id], 'Max : un seul ticket, invité ou pas');
  // Demande fermée par son auteur : plus ouverte.
  const later = s.openDuet(zoe, { song: song(9, 'Neuf') });
  s.closeOpenDuet(zoe, later.entryId);
  assert.throws(() => s.acceptOpenDuet(lea, zoe.id, later.entryId), { message: 'Cette demande de duo n’est plus ouverte.' });
  // Max se retire : sans `call`, le titre redevient le solo de Léa.
  s.leaveDuet(max, lea.id, open.entryId);
  assert.equal(open.duet, undefined);
  assert.deepEqual(of(events, 'duo.openReopened'), []);
});

test('choisi pendant une annonce ou un « Pas prêt » : comme une invitation acceptée', () => {
  const { s, lea, max, zoe } = night();
  s.commit(s.select()); // Max vient de chanter
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  s.chooseSong(zoe, song(2, 'Deux'));
  assert.deepEqual(s.reserveNext().ids, [lea.id], 'Léa annoncée, seule');
  s.requestDuetJoin(max, lea.id, open.entryId, 2);
  assert.equal(s.reservedNext?.personId, lea.id, 'une candidature ne change pas l’annonce');
  s.answerDuetJoin(lea, open.entryId, max.id, true);
  assert.equal(s.reservedNext, null, 'l’annonce faite pour un solo est libérée');
  assert.deepEqual(s.select().ids, [zoe.id], 'Max vient de chanter : Zoé, jamais montée sur scène, passe avant le duo');
  // « Pas prêt » en cours : le passage repoussé attend aussi l'invité.
  const other = night();
  other.s.chooseSong(other.zoe, song(2, 'Deux'));
  const titre = other.s.openDuet(other.lea, { song: song(1, 'Titre') });
  const first = other.s.presenceView().find(line => line.ids[0] === other.lea.id);
  other.s.deferPassage(other.lea.id, first, 1);
  assert.deepEqual(other.lea.deferral.ids, [other.lea.id]);
  other.s.requestDuetJoin(other.zoe, other.lea.id, titre.entryId, 3);
  other.s.answerDuetJoin(other.lea, titre.entryId, other.zoe.id, true);
  assert.deepEqual(other.lea.deferral.ids, [other.lea.id, other.zoe.id]);
  assert.equal(other.s.deferralFor(other.zoe.id)?.ownerId, other.lea.id);
});

// Demande 3 du 6 décembre 2026 (R3) : à l'envoi réel, sans choix de son
// auteur, le candidat qui connaît le mieux la chanson devient l'invité, à
// égalité le premier arrivé ; sans niveau (page en cache), après les autres.
// Jamais à l'annonce du passage suivant ni dans la prévision : l'auteur garde
// jusqu'à l'envoi le temps de choisir.
test('choix automatique à l’envoi seulement : le meilleur niveau, puis le premier arrivé ; ni à l’annonce ni dans la prévision', () => {
  const { s, events, lea, max, zoe } = night();
  const [bob, ana] = ['Bob', 'Ana'].map((name, i) => s.join({ tableId: String(4 + i), name, headcount: 2 }));
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  s.requestDuetJoin(ana, lea.id, open.entryId);
  s.requestDuetJoin(max, lea.id, open.entryId, 2);
  s.requestDuetJoin(zoe, lea.id, open.entryId, 3);
  s.requestDuetJoin(bob, lea.id, open.entryId, 3);
  const at = { [ana.id]: 1000, [max.id]: 2000, [bob.id]: 3000, [zoe.id]: 4000 };
  for (const row of open.duoRequests) row.at = at[row.fromId];
  s.commit(s.select()); // Max d'abord (titre ajouté avant)
  assert.deepEqual(s.reserveNext().ids, [lea.id], 'annoncée seule');
  assert.equal(open.duet.state, 'open', 'l’annonce ne choisit personne');
  assert.deepEqual(s.select().ids, [lea.id]);
  assert.equal(open.duet.state, 'open', 'la prévision non plus');
  const sel = s.select({ sending: true });
  assert.deepEqual(sel.ids, [lea.id, bob.id], 'Bob et Zoé connaissent la chanson « beaucoup » : Bob a postulé avant elle');
  assert.deepEqual(open.duet, { partnerId: bob.id, state: 'accepted', call: { partnerLevel: 3 } });
  assert.deepEqual(inbox(lea), [['openAutoChosen', { name: 'Bob', title: 'Titre', level: 3 }]]);
  assert.deepEqual(inbox(bob), [['joinAccepted', { name: 'Léa', title: 'Titre', open: true, auto: true }]]);
  for (const other of [ana, max, zoe]) assert.deepEqual(inbox(other), [], `${other.name}, pas choisi : aucun avis`);
  assert.deepEqual(of(events, 'duo.joinAnswered'),
    [{ personId: lea.id, ownerId: lea.id, requesterId: bob.id, entryId: open.entryId, accepted: true, open: true, auto: true }]);
  assert.ok(s.log.some(line => line.msg === 'Léa n’a pas choisi à temps : Bob chante « Titre » avec Léa (connaît la chanson : beaucoup)'));
  s.commit(sel);
  assert.deepEqual(of(events, 'duo.openExpired'), [], 'parti en duo : rien n’expire');
});

// Relecture (passe 8) : à l'envoi, le meilleur niveau était pris même s'il
// venait de chanter, et le duo perdait l'annonce, qui passait au suivant.
// Seul un candidat qui peut chanter tout de suite est pris d'office, et le
// passage annoncé part tel quel, en duo ; sans tel candidat, le titre part en
// solo, à sa place.
test('choix d’office : seulement un candidat avec qui la file prendrait le duo ; l’annonce de l’auteur tient, sinon il chante seul', () => {
  // Le meilleur candidat vient de chanter (espacement), est au plafond du
  // tour ou a un « Pas prêt » en cours : une autre candidate est prise et
  // Léa, annoncée, part juste après Max, en duo. Le plafond du tour n'existe
  // que dans les modes par tours : la file d'attente ne compte pas de tours.
  const turns = !new Scheduler().opts.waitLine;
  for (const blocker of ['vient de chanter', ...(turns ? ['plafond du tour'] : []), '« Pas prêt »']) {
    const { s, lea, max, zoe } = night();
    const ana = s.join({ tableId: '4', name: 'Ana', headcount: 2 });
    s.commit(s.select()); // Max vient de chanter
    const call = s.openDuet(lea, { song: song(1, 'Titre') });
    const tom = s.join({ tableId: '5', name: 'Tom', headcount: 2 });
    s.chooseSong(tom, song(8, 'Huit'));
    let best = max;
    if (blocker !== 'vient de chanter') {
      best = zoe;
      if (blocker === 'plafond du tour') s.roundApps.set(zoe.id, s._roundCap());
      else {
        s.chooseSong(zoe, song(2, 'Deux'));
        s.deferPassage(zoe.id, s.presenceView().find(line => line.ids[0] === zoe.id), 1);
      }
    }
    s.requestDuetJoin(best, lea.id, call.entryId, 3);
    s.requestDuetJoin(ana, lea.id, call.entryId, 1);
    assert.deepEqual(s.reserveNext().ids, [lea.id], blocker);
    const sel = s.select({ sending: true });
    assert.deepEqual(sel.ids, [lea.id, ana.id], `${blocker} : Ana, qui peut chanter, est prise ; Léa garde sa place`);
    assert.equal(s.reservedNext?.personId, lea.id, `${blocker} : l’annonce de Léa tient`);
    assert.deepEqual(inbox(best), [], `${blocker} : pas choisi, aucun avis`);
    s.commit(sel);
    assert.notDeepEqual(s.select({ sending: true })?.ids, [lea.id, best.id], blocker);
  }
  // Seul Max a postulé et il vient de chanter : Léa part en solo à sa place,
  // Tom ne passe pas devant. À l'accusé, la candidature de Max expire comme
  // candidature, et Léa apprend qu'aucun candidat ne pouvait chanter.
  const { s, events, lea, max } = night();
  s.commit(s.select());
  const call = s.openDuet(lea, { song: song(1, 'Titre') });
  const tom = s.join({ tableId: '5', name: 'Tom', headcount: 2 });
  s.chooseSong(tom, song(8, 'Huit'));
  s.requestDuetJoin(max, lea.id, call.entryId, 3);
  assert.deepEqual(s.reserveNext().ids, [lea.id]);
  const sel = s.select({ sending: true });
  assert.deepEqual(sel.ids, [lea.id], 'Léa part seule, à sa place');
  assert.equal(call.duet.state, 'open', 'personne n’est pris');
  s.commit(sel);
  assert.deepEqual(plain(inbox(max)), [['joinExpired', { name: 'Léa', title: 'Titre', reason: 'sent', open: true }]]);
  assert.deepEqual(plain(inbox(lea)), [['openUnanswered', { title: 'Titre', applicants: 1 }]], 'ni joinMissed ni « personne n’a rejoint »');
  assert.deepEqual(of(events, 'duo.joinExpired'), [{ ownerId: lea.id, requesterId: max.id, entryId: call.entryId, reason: 'sent', open: true }]);
  assert.deepEqual(of(events, 'duo.openExpired'), [{ ownerId: lea.id, entryId: call.entryId }]);
  assert.ok(s.log.some(line => line.msg === 'Aucun candidat ne pouvait chanter tout de suite avec Léa : « Titre » est parti dans KaraFun, Léa le chante en solo'));
  // Scène libre, sans annonce : le duo pris d'office part à la place du solo choisi.
  const free = night();
  const callFree = free.s.openDuet(free.lea, { song: song(1, 'Titre') });
  free.s.requestDuetJoin(free.zoe, free.lea.id, callFree.entryId, 2);
  free.s.commit(free.s.select({ stageFree: true, sending: true })); // Max
  assert.equal(free.s.reservedNext, null);
  assert.deepEqual(free.s.select({ stageFree: true, sending: true }).ids, [free.lea.id, free.zoe.id]);
});

// Relecture (passe 8, revue transversale) : la sélection refaite après un
// choix d'office remplissait aussi l'appel de chaque passage qu'elle
// rencontrait, même s'il ne partait pas. Un envoi remplit au plus un appel,
// celui du passage qui part. Relecture (passe 9) : un candidat qu'attend le
// duo repoussé de sa table (Gus, quand Yan a dit « Pas prêt ») n'est pas pris
// d'office, comme la file ne le prendrait pas : Léa part seule.
test('choix d’office : un seul appel rempli par envoi, celui du passage qui part, même si un autre reste annoncé', () => {
  for (const deferred of [false, true]) {
    const s = new Scheduler();
    const events = [];
    s._event = (type, fields) => events.push([type, fields]);
    const join = (tableId, name) => s.join({ tableId, name, headcount: 2 });
    const max = join('3', 'Max'), xav = join('6', 'Xavier');
    const yan = deferred ? join('7', 'Yan') : null;
    const gus = join('7', 'Gus'), lea = join('1', 'Léa'), tom = join('5', 'Tom'), ana = join('4', 'Ana');
    s.chooseSong(max, song(5, 'Cinq'));
    s.chooseSong(xav, song(6, 'Six'));
    if (yan) s.inviteDuet(yan, gus.id, song(7, 'Sept')); // même table : duo direct
    s.commit(s.select()); // Max
    // Le duo de Yan avec Gus est repoussé (« Pas prêt » de Yan) : Gus, lui, est prêt.
    if (yan) s.deferPassage(yan.id, s.presenceView().find(line => line.ids[0] === yan.id), 1);
    const callLea = s.openDuet(lea, { song: song(1, 'Un') });
    const callTom = s.openDuet(tom, { song: song(2, 'Deux') });
    s.requestDuetJoin(gus, lea.id, callLea.entryId, 3);
    s.requestDuetJoin(ana, tom.id, callTom.entryId, 3);
    // Xavier, annoncé, a manqué son « Je suis là » : il laisse passer le suivant.
    xav.presenceRetry = true;
    xav.presenceEntryId = xav.song.entryId;
    s.reservedNext = { personId: xav.id, reservedAt: Date.now(), retry: true };
    const sel = s.select({ sending: true });
    const label = deferred ? 'Gus attendu par Yan' : 'Gus libre';
    assert.deepEqual(sel.ids, deferred ? [lea.id] : [lea.id, gus.id], `${label} : Léa, choisie, part ${deferred ? 'seule' : 'avec Gus'}`);
    assert.deepEqual(of(events, 'duo.joinAnswered').map(e => e.ownerId), deferred ? [] : [lea.id], `${label} : au plus un choix d’office`);
    assert.equal(callTom.duet.state, 'open', `${label} : l’appel de Tom reste ouvert`);
    assert.deepEqual(plain(callTom.duoRequests.map(row => row.fromId)), [ana.id], `${label} : avec la candidature d’Ana`);
    assert.deepEqual(inbox(tom), [], label);
    assert.equal(s.reservedNext?.personId, xav.id, `${label} : Xavier reste annoncé`);
  }
});

// Relecture (passe 9) : le choix d'office suit les règles de la file. Une
// personne par table, chacune avec toujours un titre ; `rounds` tours
// complets, puis les premiers du tour suivant (`then`), par l'annonce.
function regulars(cast, { rounds = 1, then = [] } = {}) {
  const s = new Scheduler();
  const P = Object.fromEntries(cast.map((name, i) => [name, s.join({ tableId: String(i + 1), name, headcount: 1 })]));
  let id = 0;
  const refill = () => { for (const name of cast) if (!s.songsOf(P[name]).length) { id++; s.chooseSong(P[name], song(id, `Titre ${id}`), 'append'); } };
  refill();
  for (let k = 0; k < rounds * cast.length; k++) { s.commit(s.select({ stageFree: true, sending: true })); refill(); }
  for (const name of then) {
    s.reservedNext = { personId: P[name].id, reservedAt: Date.now() };
    s.commit(s.select({ sending: true }));
    refill();
  }
  return { s, P, who: sel => sel?.ids.map(pid => s.people.get(pid).name).join(' & ') };
}

// Un candidat déjà passé dans le tour était pris d'office et passait devant
// ceux qui attendaient, alors que le même candidat, choisi par l'auteur
// pendant la retenue, repassait par les règles de la file (_duetOnAnnounced).
classicTest('choix d’office : le duo part seulement si la file le prendrait, comme un choix de l’auteur pendant la retenue', () => {
  const cast = ['Gus', 'Xavier', 'Yan', 'Zoé', 'Olivia', 'Hugo', 'Inès', 'Jules'];
  const build = () => {
    const night = regulars(cast, { then: ['Gus', 'Xavier', 'Yan', 'Zoé'] });
    const { s, P } = night;
    assert.deepEqual(s.reserveNext().ids, [P.Olivia.id], 'Olivia annoncée');
    return { ...night, call: s.openDuet(P.Olivia, { entryId: P.Olivia.song.entryId }) };
  };
  // Gus a déjà chanté dans ce tour, Hugo, Inès et Jules pas encore : il n'est
  // pas pris d'office, Olivia part seule, à sa place.
  {
    const { s, P, call, who } = build();
    s.requestDuetJoin(P.Gus, P.Olivia.id, call.entryId, 3);
    assert.equal(who(s.select({ sending: true })), 'Olivia', 'Gus attendrait son tour : Olivia chante seule');
    assert.equal(call.duet.state, 'open');
    assert.deepEqual(inbox(P.Gus), []);
  }
  // Hugo, qui attend encore son tour, est pris même s'il connaît moins bien
  // la chanson ; l'annonce d'Olivia tient.
  {
    const { s, P, call, who } = build();
    s.requestDuetJoin(P.Gus, P.Olivia.id, call.entryId, 3);
    s.requestDuetJoin(P.Hugo, P.Olivia.id, call.entryId, 1);
    assert.equal(who(s.select({ sending: true })), 'Olivia & Hugo');
    assert.equal(s.reservedNext?.personId, P.Olivia.id);
    assert.deepEqual(inbox(P.Gus), [], 'Gus, pas choisi : aucun avis');
  }
  // Même règle que le choix d'Olivia : choisi par elle, Gus fait passer Hugo
  // en premier (_duetOnAnnounced).
  {
    const { s, P, call, who } = build();
    s.requestDuetJoin(P.Gus, P.Olivia.id, call.entryId, 3);
    s.answerDuetJoin(P.Olivia, call.entryId, P.Gus.id, true);
    assert.equal(who(s.reserveNext()), 'Hugo');
  }
});

// Relecture (passe 9) : une candidate « peut-être partie » était prise
// d'office, et l'envoi effaçait l'alerte du bar.
test('choix d’office : jamais une personne « peut-être partie » ou passée faute de « Je suis là » ; l’alerte du bar reste', () => {
  for (const absent of ['peut-être partie', 'titre passé faute de « Je suis là »']) {
    const s = new Scheduler({ requirePresence: true });
    const olivia = s.join({ tableId: '1', name: 'Olivia', headcount: 1 });
    const gaston = s.join({ tableId: '2', name: 'Gaston', headcount: 1 });
    const hugo = s.join({ tableId: '3', name: 'Hugo', headcount: 1 });
    const call = s.openDuet(olivia, { song: song(1, 'Titre') });
    s.requestDuetJoin(gaston, olivia.id, call.entryId, 3);
    s.requestDuetJoin(hugo, olivia.id, call.entryId, 1);
    if (absent === 'peut-être partie') gaston.maybeGone = { at: Date.now(), title: 'Ancien titre', skips: 3 };
    else {
      s.chooseSong(gaston, song(2, 'Deux'));
      gaston.presenceRetry = true;
      gaston.presenceEntryId = gaston.song.entryId;
    }
    olivia.confirmedAt = Date.now();
    const sel = s.select({ stageFree: true, sending: true });
    assert.deepEqual(sel.ids, [olivia.id, hugo.id], absent);
    s.commit(sel);
    if (absent === 'peut-être partie') assert.ok(gaston.maybeGone, `${absent} : l’alerte du bar reste`);
  }
});

// Relecture (passe 9) : dans une petite salle, l'espacement écartait tous
// les candidats, même quand la file aurait pris le duo.
test('choix d’office, petite salle : l’espacement n’écarte pas tout le monde quand la file prendrait le duo', () => {
  for (const n of [3, 4]) {
    const cast = ['Ana', 'Ben', 'Cléo', 'Dan'].slice(0, n);
    const { s, P, who } = regulars(cast, { rounds: 2 });
    const next = s.select({ stageFree: true });
    const owner = s.people.get(next.ids[0]);
    const call = s.openDuet(owner, { entryId: owner.song.entryId });
    for (const name of cast) if (P[name] !== owner) s.requestDuetJoin(P[name], owner.id, call.entryId, 2);
    const sel = s.select({ stageFree: true, sending: true });
    assert.equal(sel.ids.length, 2, `${n} habitués : ${who(sel)}`);
    assert.equal(sel.ids[0], owner.id);
  }
});

// Relecture (passe 9) : le duo complété d'office perdait la dette du passage
// choisi, et son auteur rechantait avant ceux qui attendaient.
classicTest('choix d’office : le duo garde la dette du passage choisi, annoncé ou non', () => {
  // Olivia, Gaston et Ana ont chanté ; la table d'Ana arrive au complet. Pour
  // ne pas faire chanter cette table deux fois de suite, Olivia repasse avant
  // les nouveaux venus (anti-série), en dette sur le tour suivant.
  for (const announced of [false, true]) {
    const s = new Scheduler();
    const olivia = s.join({ tableId: 'B', name: 'Olivia', headcount: 1 });
    const gaston = s.join({ tableId: 'C', name: 'Gaston', headcount: 1 });
    const ana = s.join({ tableId: 'A', name: 'Ana', headcount: 6 });
    [olivia, gaston, ana].forEach((p, i) => s.chooseSong(p, song(i + 1, `Titre ${i + 1}`), 'append'));
    for (let k = 0; k < 3; k++) s.commit(s.select({ stageFree: true, sending: true }));
    for (let i = 2; i <= 5; i++) s.chooseSong(s.join({ tableId: 'A', name: `Ana ${i}`, headcount: 6 }), song(10 + i, `Titre ${10 + i}`), 'append');
    s.chooseSong(olivia, song(4, 'Quatre'), 'append');
    const solo = s.select({ stageFree: !announced });
    assert.deepEqual(solo.ids, [olivia.id], 'Olivia passe par l’anti-série');
    assert.deepEqual(solo.borrowedIds, [olivia.id], 'en dette');
    if (announced) s.reserveNext();
    s.openDuet(olivia, { entryId: olivia.song.entryId });
    s.requestDuetJoin(gaston, olivia.id, olivia.song.entryId, 3);
    const sel = s.select({ stageFree: !announced, sending: true });
    assert.deepEqual(sel.ids, [olivia.id, gaston.id], announced ? 'annoncée' : 'scène libre');
    assert.deepEqual(sel.borrowedIds, [olivia.id], `${announced ? 'annoncée' : 'scène libre'} : la dette reste`);
  }
});

// Relecture (passe 9, revue transversale) : le plafond du tour fini écartait
// un candidat alors que le passage ouvre un tour neuf.
test('choix d’office à l’ouverture d’un tour neuf : le plafond de l’ancien tour n’écarte personne', () => {
  for (const staff of [false, true]) {
    const s = new Scheduler();
    const olga = s.join({ tableId: '1', name: 'Olga', headcount: 1 });
    const gil = s.join({ tableId: '2', name: 'Gil', headcount: 1 });
    s.chooseSong(olga, song(1, 'Un'));
    const call = s.openDuet(olga, { entryId: olga.song.entryId });
    s.requestDuetJoin(gil, olga.id, call.entryId, 3);
    s.appearanceSerial = 10;
    olga.sung = gil.sung = 1;
    olga.lastAppearanceTurn = 6;
    gil.lastAppearanceTurn = 5;
    s.roundPeople = new Set([olga.id, gil.id]);
    s.roundUse = new Map([[olga.id, 1], [gil.id, 1]]);
    s.roundApps = new Map([[olga.id, 1], [gil.id, s._roundCap()]]);
    if (staff) s.staffMove(olga.id, 0);
    const sel = s.select({ stageFree: true, sending: true });
    assert.ok(sel.roundResets > 0 || sel.newPersonRound, `${staff ? 'priorité du bar' : 'file'} : tour neuf`);
    assert.deepEqual(sel.ids, [olga.id, gil.id], staff ? 'priorité du bar' : 'file');
  }
});

// Priorité du bar (_barKeeps) : l'annonce tient, et le candidat pris d'office
// peut chanter tout de suite : espacement compté comme la file (trois
// passages depuis le sien), plafond du tour.
test('choix d’office sur une priorité du bar : la place tient ; espacement compté comme la file, plafond du tour', () => {
  const build = sangAgo => {
    const { s, lea, max } = night();
    const ana = s.join({ tableId: '4', name: 'Ana', headcount: 2 });
    s.commit(s.select()); // Max
    const call = s.openDuet(lea, { song: song(1, 'Titre') });
    s.requestDuetJoin(max, lea.id, call.entryId, 3);
    s.requestDuetJoin(ana, lea.id, call.entryId, 1);
    s.appearanceSerial = 10;
    max.lastAppearanceTurn = 10 - sangAgo;
    s.staffMove(lea.id, 0);
    return { s, lea, max, ana };
  };
  {
    const { s, lea, max } = build(3);
    assert.deepEqual(s.select({ sending: true }).ids, [lea.id, max.id], 'trois passages depuis Max : il est pris');
    assert.equal(s.reservedNext?.personId, lea.id);
  }
  {
    const { s, lea, ana } = build(2);
    assert.deepEqual(s.select({ sending: true }).ids, [lea.id, ana.id], 'deux passages seulement : Ana');
  }
  {
    const { s, lea, max, ana } = build(3);
    s.roundApps.set(max.id, s._roundCap());
    assert.deepEqual(s.select({ sending: true }).ids, [lea.id, ana.id], 'Max au plafond du tour : Ana');
  }
});

// Demande 2 du 6 décembre 2026 : un duo né d'un appel qui perd son invité
// avant l'envoi se rouvre pour d'autres candidats, avec une nouvelle heure
// (les téléphones l'annoncent de nouveau). Retours d'essai du 7 décembre
// 2026 : sans l'invité qui s'est retiré ni celui que son auteur remplace
// (`excludedIds`) ; une personne partie, qui ne peut plus postuler, n'est pas
// écartée. « Chanter seul » et un duo déjà parti dans KaraFun ne se rouvrent pas.
test('réouverture : invité qui se retire, marqué parti ou table partie, « Changer de partenaire » ; jamais par « Chanter seul » ni après l’envoi', () => {
  for (const how of ['se retire', 'marqué parti', 'table partie', 'change']) {
    const { s, events, lea, max, zoe } = night();
    const open = s.openDuet(lea, { song: song(1, 'Titre') });
    s.requestDuetJoin(zoe, lea.id, open.entryId, 3);
    s.requestDuetJoin(max, lea.id, open.entryId, 1);
    s.answerDuetJoin(lea, open.entryId, zoe.id, true);
    const before = Date.now();
    if (how === 'se retire') assert.equal(s.leaveDuet(zoe, lea.id, open.entryId).reopened, true);
    else if (how === 'marqué parti') s.leave(zoe, 'staff');
    else if (how === 'table partie') s.tableLeft('Comptoir');
    else s.reopenCall(lea, open.entryId);
    const gone = how === 'marqué parti' || how === 'table partie';
    const excluded = gone ? {} : { excludedIds: [zoe.id] };
    assert.deepEqual(open.duet, { state: 'open', openedAt: open.duet.openedAt, ...excluded }, `${how} : rouvert${gone ? '' : ', sans Zoé'}`);
    assert.ok(open.duet.openedAt >= before, `${how} : nouvelle heure`);
    assert.equal(open.duoRequests, undefined, `${how} : Max, pas choisi, peut postuler de nouveau`);
    assert.deepEqual(s.openDuets().map(row => row.entryId), [open.entryId], `${how} : de nouveau proposé à la salle`);
    const by = { 'se retire': 'left', 'marqué parti': 'departed', 'table partie': 'departed', change: 'owner' }[how];
    assert.deepEqual(of(events, 'duo.openReopened'),
      [{ ...(by === 'owner' ? { personId: lea.id } : {}), ownerId: lea.id, entryId: open.entryId, partnerId: zoe.id, by }], how);
    if (how === 'change') {
      assert.deepEqual(inbox(zoe).at(-1), ['duoCancelled', { name: 'Léa', title: 'Titre' }]);
      assert.ok(s.log.some(line => line.msg === 'Léa cherche un autre partenaire pour « Titre » (sans Zoé) : l’appel est rouvert'));
    } else assert.deepEqual(inbox(lea), [['duoLeft', { name: 'Zoé', title: 'Titre', sent: false, reopened: true }]], how);
    if (!gone) assert.throws(() => s.requestDuetJoin(zoe, lea.id, open.entryId, 3), { message: 'Ce duo cherche un autre partenaire.' }, how);
    s.requestDuetJoin(max, lea.id, open.entryId, 1);
    s.answerDuetJoin(lea, open.entryId, max.id, true);
    assert.deepEqual(open.duet, { partnerId: max.id, state: 'accepted', call: { partnerLevel: 1, ...excluded } },
      `${how} : nouveau partenaire${gone ? '' : ', Zoé toujours écartée'}`);
  }
  const { s, events, lea, zoe } = night();
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  const choose = guest => { s.requestDuetJoin(guest, lea.id, open.entryId, 3); s.answerDuetJoin(lea, open.entryId, guest.id, true); };
  choose(zoe);
  s.cancelDuet(lea, open.entryId);
  assert.equal(open.duet, undefined, '« Chanter seul » : le solo de Léa');
  assert.throws(() => s.reopenCall(lea, open.entryId), { message: 'Ce titre n’a pas de partenaire à remplacer.' });
  s.openDuet(lea, { entryId: open.entryId });
  assert.throws(() => s.reopenCall(lea, open.entryId), { message: 'Ce titre n’a pas de partenaire à remplacer.' }, 'appel encore sans partenaire');
  // Duo déjà parti dans KaraFun dont l'invitée se retire : solo de Léa, sans réouverture.
  choose(zoe);
  s.commit(s.select()); // Max
  const sel = s.select();
  assert.deepEqual(sel.ids, [lea.id, zoe.id]);
  s.commit(sel);
  s.leaveSentDuet(sel, zoe.id);
  assert.deepEqual(of(events, 'duo.openReopened'), [], 'jamais après l’envoi');
  assert.deepEqual(s.openDuets(), []);
});

// Retours d'essai du 7 décembre 2026 : « Changer de partenaire » pour tout
// duo pas encore envoyé, invitation acceptée ou encore en attente comprise :
// le titre devient un appel à toute la salle, sans l'ancien partenaire,
// prévenu comme d'une annulation. Les personnes écartées s'additionnent.
// Titre qu'un appel ne peut pas annoncer à toute la salle (texte hors du
// catalogue, `openCallRule` du serveur) : refusé, rien ne change.
test('« Changer de partenaire » : duo d’invitation, acceptée ou en attente, rouvert à toute la salle sauf l’ancien partenaire ; écartés cumulés', () => {
  for (const answered of [true, false]) {
    const { s, events, lea, max, zoe } = night();
    const label = answered ? 'acceptée' : 'en attente';
    const invited = s.inviteDuet(lea, max.id, song(9, 'Neuf'));
    if (answered) s.answerDuet(max, true, invited.entryId);
    s.openCallRule = () => false;
    assert.throws(() => s.reopenCall(lea, invited.entryId), { message: 'Retrouve ce titre dans le catalogue avant de chercher un duo.' }, label);
    assert.equal(invited.duet.partnerId, max.id, `${label} : rien ne change`);
    s.openCallRule = song => song === invited;
    const before = Date.now();
    s.reopenCall(lea, invited.entryId);
    assert.deepEqual(invited.duet, { state: 'open', openedAt: invited.duet.openedAt, excludedIds: [max.id] }, label);
    assert.ok(invited.duet.openedAt >= before);
    assert.deepEqual(inbox(max).at(-1), ['duoCancelled', { name: 'Léa', title: 'Neuf' }], label);
    assert.deepEqual(of(events, 'duo.openReopened'), [{ personId: lea.id, ownerId: lea.id, entryId: invited.entryId, partnerId: max.id,
      by: 'owner', fromInvite: true }], label);
    assert.deepEqual([s.duetInvites(max), s.guestDuetsOf(max)], [[], []], `${label} : plus rien pour Max`);
    assert.deepEqual(s.openDuets().map(row => row.entryId), [invited.entryId], label);
    assert.throws(() => s.requestDuetJoin(max, lea.id, invited.entryId, 3), { message: 'Ce duo cherche un autre partenaire.' }, label);
    s.requestDuetJoin(zoe, lea.id, invited.entryId, 2);
    s.answerDuetJoin(lea, invited.entryId, zoe.id, true);
    assert.deepEqual(invited.duet, { partnerId: zoe.id, state: 'accepted', call: { partnerLevel: 2, excludedIds: [max.id] } }, label);
    // Zoé se retire à son tour : ni elle ni Max ne peuvent postuler.
    s.leaveDuet(zoe, lea.id, invited.entryId);
    assert.deepEqual(invited.duet, { state: 'open', openedAt: invited.duet.openedAt, excludedIds: [max.id, zoe.id] }, label);
    assert.throws(() => s.requestDuetJoin(zoe, lea.id, invited.entryId, 3), { message: 'Ce duo cherche un autre partenaire.' }, label);
  }
});

// Retours d'essai du 7 décembre 2026 : en « Duos uniquement », une
// invitation refusée, quittée après l'avoir acceptée, ou laissée par un
// départ ne fait plus chanter son auteur seul : le titre devient un appel à
// toute la salle, sans la personne qui a refusé ou s'est retirée, et attend
// un partenaire hors de la file. Un titre qu'un appel ne peut pas annoncer
// (`openCallRule`) part en solo, comme avant ; une soirée ordinaire aussi.
// Relecture (passe 12, cellule sans essai) : l'invité qui part sans avoir
// répondu laisse aussi le titre à toute la salle.
test('« Duos uniquement » : invitation refusée, quittée ou laissée par un départ, rouverte à toute la salle sauf à cette personne ; sinon en solo', () => {
  for (const [mode, duoOnly, announce] of [['duos uniquement', true, true], ['soirée ordinaire', false, true], ['hors catalogue', true, false]]) {
    for (const how of ['refuse', 'se retire', 'marqué parti', 'parti sans répondre']) {
      const { s, events, lea, max, zoe } = night();
      s.duoOnlyRule = () => duoOnly;
      s.openCallRule = () => announce;
      const invited = s.inviteDuet(lea, max.id, song(9, 'Neuf'));
      if (how === 'refuse') s.answerDuet(max, false, invited.entryId, { reason: 'notNow' });
      else if (how === 'parti sans répondre') s.leave(max, 'staff');
      else {
        s.answerDuet(max, true, invited.entryId);
        if (how === 'se retire') s.leaveDuet(max, lea.id, invited.entryId);
        else s.leave(max, 'staff');
      }
      const label = `${mode}, ${how}`;
      const reopens = duoOnly && announce;
      const said = how === 'refuse' ? ['duoRefused', { name: 'Max', title: 'Neuf', why: 'notNow' }] : ['duoLeft', { name: 'Max', title: 'Neuf', sent: false }];
      assert.deepEqual(inbox(lea).at(-1), reopens ? [said[0], { ...said[1], reopened: true }] : said, label);
      if (!reopens) {
        assert.equal(invited.duet, undefined, `${label} : solo de Léa, comme avant`);
        assert.deepEqual(of(events, 'duo.openReopened'), [], label);
        continue;
      }
      const gone = how === 'marqué parti' || how === 'parti sans répondre';
      assert.deepEqual(invited.duet, { state: 'open', openedAt: invited.duet.openedAt, ...(gone ? {} : { excludedIds: [max.id] }) }, label);
      assert.equal(s._openHeld(invited), true, `${label} : il attend un partenaire hors de la file`);
      assert.deepEqual(s.openDuets().map(row => row.entryId), [invited.entryId], `${label} : proposé à toute la salle`);
      assert.deepEqual(of(events, 'duo.openReopened'), [{ ownerId: lea.id, entryId: invited.entryId, partnerId: max.id,
        by: { refuse: 'declined', 'se retire': 'left', 'marqué parti': 'departed', 'parti sans répondre': 'departed' }[how], fromInvite: true }], label);
      if (!gone) assert.throws(() => s.requestDuetJoin(max, lea.id, invited.entryId, 3), { message: 'Ce duo cherche un autre partenaire.' }, label);
      s.requestDuetJoin(zoe, lea.id, invited.entryId, 2);
      s.answerDuetJoin(lea, invited.entryId, zoe.id, true);
      assert.equal(s._openHeld(invited), false, label);
      assert.ok(s.readyView().some(line => names(s, line.ids) === 'Léa & Zoé'), `${label} : Léa chante avec Zoé`);
    }
  }
});

// Relecture (passe 12) : un titre en route vers KaraFun (envoi sans accusé,
// `sendingRule` du serveur) part tel quel. Un refus, un retrait ou un départ
// de l'invité n'y rouvre pas d'appel, que l'accusé fermerait aussitôt (son
// auteur lisait « ouvert à toute la salle », puis « personne n'a rejoint ») ;
// « Changer de partenaire » est refusé avant de défaire le duo.
test('titre en route vers KaraFun : refus, retrait ou départ de l’invité sans appel rouvert, duo né d’un appel compris ; « Changer de partenaire » refusé', () => {
  for (const how of ['refuse', 'se retire', 'marqué parti', 'parti sans répondre', 'appel, marqué parti', 'appel, se retire']) {
    const { s, events, lea, max } = night();
    s.duoOnlyRule = () => true;
    s.openCallRule = () => true;
    let sending = null;
    s.sendingRule = item => item?.entryId === sending;
    let duo;
    if (how.startsWith('appel')) {
      duo = s.openDuet(lea, { song: song(9, 'Neuf') });
      s.requestDuetJoin(max, lea.id, duo.entryId, 2);
      s.answerDuetJoin(lea, duo.entryId, max.id, true);
    } else {
      duo = s.inviteDuet(lea, max.id, song(9, 'Neuf'));
      if (how === 'se retire' || how === 'marqué parti') s.answerDuet(max, true, duo.entryId);
    }
    assert.equal(s._mayReopen(duo, duo.duet, 'left'), true, `${how} : avant l’envoi, l’appel se rouvrirait`);
    sending = duo.entryId;
    assert.equal(s._mayReopen(duo, duo.duet, 'left'), false, `${how} : en route vers KaraFun, plus`);
    const kept = structuredClone(duo.duet);
    assert.throws(() => s.reopenCall(lea, duo.entryId), { message: 'Ce titre est en cours d’envoi à KaraFun : le duo n’est plus possible.' }, how);
    assert.deepEqual(duo.duet, kept, `${how} : « Changer de partenaire » ne défait rien`);
    if (how === 'refuse') s.answerDuet(max, false, duo.entryId);
    else if (how.endsWith('se retire')) s.leaveDuet(max, lea.id, duo.entryId);
    else s.leave(max, 'staff');
    assert.equal(duo.duet, undefined, `${how} : le titre part tel quel, au nom de Léa`);
    assert.deepEqual(inbox(lea).filter(([, params]) => params.reopened), [], `${how} : Léa n’apprend pas un appel rouvert`);
    assert.deepEqual(of(events, 'duo.openReopened'), [], how);
  }
});

test('critère 3 : sans volontaire, le titre part en solo à l’accusé, Léa est prévenue, la demande se ferme partout', () => {
  for (const saved of [false, true]) {
    const { s, events, lea, max } = night();
    const open = s.openDuet(lea, { song: song(1, 'Titre') });
    if (s.select().ids[0] !== lea.id) s.commit(s.select()); // Max d'abord, s'il passe avant
    const selected = s.select();
    assert.deepEqual(selected.ids, [lea.id]);
    const sel = saved ? plain(selected) : selected;
    s.commit(sel);
    assert.equal(open.duet, undefined, 'demande close');
    assert.equal(sel.song.duet, undefined, 'le passage envoyé reste un solo');
    assert.deepEqual(s.openDuets(), []);
    assert.deepEqual(inbox(lea), [['openUnanswered', { title: 'Titre' }]]);
    assert.deepEqual(inbox(max), []);
    assert.deepEqual(of(events, 'duo.openExpired'), [{ ownerId: lea.id, entryId: open.entryId }], 'une seule expiration');
    assert.ok(s.log.some(line => line.kind === 'staff' &&
      line.msg === 'Personne n’a rejoint le duo ouvert de Léa : « Titre » est parti dans KaraFun, Léa le chante en solo'));
    assert.throws(() => s.acceptOpenDuet(max, lea.id, open.entryId),
      { message: 'Cette demande de duo n’est plus ouverte.' });
    // Retiré de KaraFun sans être chanté : il revient en solo, sans demande.
    s.requeueUnplayed(selected);
    assert.equal(lea.song.entryId, open.entryId);
    assert.equal(lea.song.duet, undefined);
  }
});

test('critère 4 : en « Duos uniquement », sans partenaire, le titre ne part pas, même avec une candidature ; choisie, il repasse dans la file', () => {
  const { s, lea, max, zoe } = night();
  let duoOnly = false;
  s.duoOnlyRule = () => duoOnly;
  s.chooseSong(lea, song(1, 'Titre'));
  s.Q = [lea.id, max.id];
  // Léa passe la première : son titre compte comme ajouté avant celui de Max
  // (premier ajouté, premier servi).
  lea.readySince = max.readySince - 1;
  const open = s.openDuet(lea, { entryId: lea.song.entryId });
  assert.deepEqual(s.reserveNext().ids, [lea.id], 'annoncée avant que le bar passe en « Duos uniquement »');
  const before = s.solverContextFingerprint();
  duoOnly = true;
  assert.notEqual(s.solverContextFingerprint(), before, 'l’optimiseur reprend la file sans ce titre');
  assert.deepEqual(s.readyView().map(line => names(s, line.ids)), ['Max'], 'le titre de Léa attend hors de la file affichée');
  assert.deepEqual(s.select().ids, [max.id], 'il ne part pas : Max chante');
  assert.equal(s.reservedNext, null, 'l’annonce de Léa est libérée');
  assert.deepEqual(s._forecast(false, [], null, true).map(line => line.entryId), [max.song.entryId], 'ni dans la graine de Timefold');
  s.commit(s.select());
  assert.equal(open.duet.state, 'open', 'rien n’expire : il n’est pas parti');
  assert.equal(s.Q.indexOf(lea.id), 0, 'Léa garde sa place');
  assert.equal(s.select(), null, 'rien d’autre à envoyer');
  s.requestDuetJoin(zoe, lea.id, open.entryId, 3);
  assert.equal(s.select({ sending: true }), null, 'aucun choix automatique : il ne part pas');
  assert.equal(open.duet.state, 'open', 'Léa choisit');
  s.answerDuetJoin(lea, open.entryId, zoe.id, true);
  assert.deepEqual(s.readyView().map(line => names(s, line.ids)), ['Léa & Zoé'], 'choisie : il repasse dans la file');
  assert.deepEqual(s.select().ids, [lea.id, zoe.id]);
});

test('« Je suis là » obligatoire et « Duos uniquement » : l’auteur d’un duo ouvert retenu n’est pas compté absent', () => {
  const s = new Scheduler({ requirePresence: true });
  s._event = () => {};
  let duoOnly = false;
  s.duoOnlyRule = () => duoOnly;
  const people = ['Léa', 'Max', 'Zoé', 'Tom', 'Ann'].map((name, i) => s.join({ tableId: String(i + 1), name, headcount: 2 }));
  const [lea, ...others] = people;
  people.forEach((p, i) => s.chooseSong(p, song(100 + i, `${p.name} 0`)));
  // Tout le monde a chanté une fois : chaque confirmation est retombée à l'envoi.
  for (let k = 0; k < people.length; k++) { people.filter(p => !p.sung).forEach(p => s.confirm(p)); s.commit(s.select()); }
  assert.equal(lea.confirmedAt, 0, 'Léa n’a pas reconfirmé sa présence');
  const open = s.openDuet(lea, { song: song(1, 'Duo de Léa') });
  duoOnly = true;
  others.forEach((p, i) => { for (let j = 1; j <= 3; j++) s.chooseSong(p, song(200 + 10 * i + j, `${p.name} ${j}`), 'append'); });
  assert.equal(s.Q[0], lea.id, 'Léa en tête de la file, son titre retenu');
  const recul = () => s.log.filter(line => line.msg === 'Léa n\'a pas confirmé sa présence : recule de 3 places').length;
  for (let k = 0; k < 8; k++) {
    others.forEach(p => s.confirm(p));
    const sel = s.select();
    assert.ok(sel && !sel.ids.includes(lea.id), 'les autres chantent, pas Léa');
    s.commit(sel);
    assert.equal(lea.held, 0, 'jamais comptée absente : elle ne pouvait pas partir');
  }
  assert.equal(recul(), 0, 'aucune fausse note de présence au journal du bar');
  assert.equal(s.Q[0], lea.id, 'elle garde sa place sans partir');
  assert.equal(open.duet.state, 'open');
  // Témoin : hors « Duos uniquement », son titre pourrait partir ; sans sa
  // confirmation, la règle « Je suis là » la compte comme tout le monde.
  duoOnly = false;
  for (let k = 0; k < 2; k++) { others.forEach(p => s.confirm(p)); s.commit(s.select()); }
  assert.equal(recul(), 1, 'pouvant partir sans confirmer, elle recule de 3 places au 2e passage devant elle');
});

test('priorité du bar sur un duo ouvert, puis « Duos uniquement » : en attente et notée au journal du bar', () => {
  const { s, lea, max } = night();
  let duoOnly = false;
  s.duoOnlyRule = () => duoOnly;
  s.chooseSong(lea, song(1, 'Titre'));
  s.Q = [max.id, lea.id];
  s.openDuet(lea, { entryId: lea.song.entryId });
  s.staffMove(lea.id, 0);
  assert.equal(s.reservedNext?.personId, lea.id);
  duoOnly = true;
  assert.deepEqual(s.select().ids, [max.id], 'le duo ouvert sans partenaire ne part pas');
  assert.equal(s.reservedNext, null);
  assert.ok(s.log.some(line => line.kind === 'staff' &&
    line.msg === 'Priorité de Léa en attente : en « Duos uniquement », son duo ouvert « Titre » attend un volontaire hors de la file et repasse en tête dès que quelqu’un le rejoint'));
  assert.deepEqual(s.manualOrder, [lea.id], 'sa ligne reste en tête de l’ordre fixé');
});

test('ancien journal : second « Je chante » du même volontaire, c’est fait, sans rien refaire ; titre retiré : la demande est close', () => {
  const { s, events, lea, max } = night();
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  s.acceptOpenDuet(max, lea.id, open.entryId);
  const version = s.version;
  assert.equal(s.acceptOpenDuet(max, lea.id, open.entryId), open, 'réponse perdue puis nouvel essai : accepté');
  assert.equal(s.version, version, 'rien ne change');
  assert.equal(of(events, 'duo.openAccepted').length, 1);
  assert.deepEqual(inbox(lea), [['openAccepted', { name: 'Max', title: 'Titre' }]], 'Léa n’est prévenue qu’une fois');
  // L'auteur retire son titre pendant qu'un « Je chante » est en route.
  const later = s.openDuet(max, { entryId: max.song.entryId });
  s.removeSong(max, later.entryId);
  assert.throws(() => s.acceptOpenDuet(lea, max.id, later.entryId), { message: 'Cette demande de duo n’est plus ouverte.' });
});

test('fermer, retirer, partir : la demande se ferme, le titre reste ou disparaît, tout est noté', () => {
  const { s, events, lea, max, zoe } = night();
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  s.cancelDuet(lea, open.entryId); // « Annuler duo » sur un duo ouvert : la demande se ferme
  assert.equal(lea.song, open, 'le titre reste dans la liste');
  assert.equal(open.duet, undefined, 'en solo');
  s.openDuet(lea, { entryId: open.entryId });
  s.closeOpenDuet(lea, open.entryId);
  assert.throws(() => s.closeOpenDuet(lea, open.entryId), { message: 'Cette demande de duo n’est plus ouverte.' });
  s.openDuet(lea, { entryId: open.entryId });
  s.removeSong(lea, open.entryId);
  const fromZoe = s.openDuet(zoe, { song: song(2, 'Deux') });
  s.leave(zoe);
  const fromMax = s.openDuet(max, { entryId: max.song.entryId });
  s.tableLeft('3');
  assert.deepEqual(of(events, 'duo.openClosed'), [
    { personId: lea.id, ownerId: lea.id, entryId: open.entryId, reason: 'self' },
    { personId: lea.id, ownerId: lea.id, entryId: open.entryId, reason: 'self' },
    { ownerId: lea.id, entryId: open.entryId, reason: 'removed' },
    { ownerId: zoe.id, entryId: fromZoe.entryId, reason: 'left' },
    { ownerId: max.id, entryId: fromMax.entryId, reason: 'left' }]);
  assert.deepEqual(s.openDuets(), []);
  assert.ok(!s.log.some(line => /duo annulé/i.test(line.msg)), 'pas de « duo annulé » : personne n’y chantait');
});

// Relecture (passe 8) : au départ de l'auteur d'un appel, ses candidatures se
// closaient comme des demandes « Duo ? » (l'appel déjà fermé) ; une table
// partie avec l'auteur et l'invité d'un duo né d'un appel rouvrait l'appel,
// puis le fermait.
test('départ de l’auteur d’un appel : ses candidatures se closent comme des candidatures ; parti avec son invité, rien ne se rouvre', () => {
  for (const how of ['marquée partie', 'table partie']) {
    const { s, events, lea, max, zoe } = night();
    const open = s.openDuet(lea, { song: song(1, 'Titre') });
    s.requestDuetJoin(zoe, lea.id, open.entryId, 3);
    s.requestDuetJoin(max, lea.id, open.entryId, 1);
    if (how === 'marquée partie') s.leave(lea, 'staff'); else s.tableLeft('1');
    assert.deepEqual(of(events, 'duo.joinExpired'),
      [zoe, max].map(p => ({ ownerId: lea.id, requesterId: p.id, entryId: open.entryId, reason: 'removed', open: true })), how);
    assert.deepEqual(plain(inbox(zoe)), [['joinExpired', { name: 'Léa', title: 'Titre', reason: 'removed', open: true }]], how);
    assert.ok(s.log.some(line => line.msg === 'La candidature de Zoé à Léa est close : « Titre » n’est plus dans sa liste'), how);
    assert.ok(!s.log.some(line => /La demande de duo/.test(line.msg)), `${how} : pas une demande « Duo ? »`);
    assert.deepEqual(of(events, 'duo.openClosed'), [{ ownerId: lea.id, entryId: open.entryId, reason: 'left' }], how);
  }
  // Duo né d'un appel, l'invitée arrivée la première à la table de l'auteur :
  // la table part, le duo part avec elle, sans réouverture ni fermeture.
  const s = new Scheduler();
  const events = [];
  s._event = (type, fields) => events.push([type, fields]);
  const gus = s.join({ tableId: '1', name: 'Gus', headcount: 3 });
  const elsa = s.join({ tableId: '1', name: 'Elsa', headcount: 3 });
  const open = s.openDuet(elsa, { song: song(1, 'Titre') });
  s.requestDuetJoin(gus, elsa.id, open.entryId, 3);
  s.answerDuetJoin(elsa, open.entryId, gus.id, true);
  s.tableLeft('1');
  assert.deepEqual([...of(events, 'duo.openReopened'), ...of(events, 'duo.openClosed')], []);
  assert.deepEqual(s.openDuets(), []);
});

// Relecture (passe 8, cellules sans test) : chaque fin d'une candidature,
// d'une demande « Duo ? » et d'un duo né d'un appel.
test('cellules : candidature au retrait du titre et au départ du candidat ; « Duo ? » à l’envoi et à la fermeture ; duo né d’un appel au retrait du titre et au départ de l’auteur', () => {
  {
    const { s, events, lea, max } = night();
    const open = s.openDuet(lea, { song: song(1, 'Titre') });
    s.requestDuetJoin(max, lea.id, open.entryId, 3);
    s.removeSong(lea, open.entryId);
    assert.deepEqual(of(events, 'duo.joinExpired'), [{ ownerId: lea.id, requesterId: max.id, entryId: open.entryId, reason: 'removed', open: true }]);
    assert.deepEqual(of(events, 'duo.openClosed').map(row => row.reason), ['removed']);
    assert.deepEqual(plain(inbox(max)), [['joinExpired', { name: 'Léa', title: 'Titre', reason: 'removed', open: true }]]);
  }
  {
    const { s, events, lea, max, zoe } = night();
    const open = s.openDuet(lea, { song: song(1, 'Titre') });
    s.requestDuetJoin(max, lea.id, open.entryId, 3);
    s.requestDuetJoin(zoe, lea.id, open.entryId, 1);
    s.leave(max);
    assert.equal(open.duet.state, 'open', 'candidat parti : l’appel reste ouvert');
    assert.deepEqual(open.duoRequests.map(row => row.fromId), [zoe.id]);
    assert.deepEqual(events.filter(([type]) => /^duo\.join(Expired|Cancelled|Answered)$/.test(type)), []);
  }
  {
    const { s, lea, zoe } = night();
    s.chooseSong(lea, song(1, 'Titre'));
    const titre = lea.song;
    s.requestDuetJoin(zoe, lea.id, titre.entryId);
    assert.throws(() => s.closeOpenDuet(lea, titre.entryId), { message: 'Cette demande de duo n’est plus ouverte.' });
    assert.throws(() => s.cancelDuet(lea, titre.entryId), { message: 'Duo introuvable.' });
    assert.equal(s.duetJoinRequestsFor(lea).length, 1, '« Duo ? » : rien à fermer, la demande reste');
    s.commit(s.select({ sending: true })); // Max
    const sel = s.select({ sending: true });
    assert.deepEqual(sel.ids, [lea.id], '« Duo ? » à l’envoi réel : personne n’est pris d’office');
    assert.equal(titre.duet, undefined);
    s.commit(sel);
    assert.deepEqual(plain(inbox(zoe)), [['joinExpired', { name: 'Léa', title: 'Titre', reason: 'sent' }]]);
    assert.deepEqual(plain(inbox(lea)), [['joinMissed', { name: 'Zoé', title: 'Titre' }]]);
  }
  for (const how of ['titre retiré', 'auteur partie']) {
    const { s, events, lea, max } = night();
    const open = s.openDuet(lea, { song: song(1, 'Titre') });
    s.requestDuetJoin(max, lea.id, open.entryId, 3);
    s.answerDuetJoin(lea, open.entryId, max.id, true);
    if (how === 'titre retiré') s.removeSong(lea, open.entryId); else s.leave(lea);
    assert.deepEqual(inbox(max).at(-1), ['duoCancelled', { name: 'Léa', title: 'Titre' }], how);
    assert.deepEqual(of(events, 'duo.openReopened'), [], `${how} : pas de réouverture`);
    assert.deepEqual(s.openDuets(), [], how);
  }
});

// Relecture (passe 5, cellules sans test), revue avec la demande 2 du 6
// décembre 2026 et les retours du 7 : en « Duos uniquement », un duo que son
// invité d'une autre table quitte, ou laisse en partant (marqué parti, table
// partie), se rouvre et attend de nouveau un partenaire hors de la file,
// comme tout duo ouvert dans ce mode ; choisi, il repasse. Un duo d'un ancien
// journal (premier volontaire, sans `call`) aussi.
test('« Duos uniquement » : duo né d’un appel ou d’un ancien journal, quitté ou laissé par un départ, rouvert et retenu jusqu’au choix suivant', () => {
  for (const how of ['se retire', 'marqué parti', 'table partie', 'ancien journal']) {
    const s = new Scheduler();
    s._event = () => {};
    s.duoOnlyRule = () => true;
    const elsa = s.join({ tableId: '1', name: 'Elsa', headcount: 2 });
    const max = s.join({ tableId: '3', name: 'Max', headcount: 2 });
    const nina = s.join({ tableId: '4', name: 'Nina', headcount: 2 });
    const gil = s.join({ tableId: '5', name: 'Gil', headcount: 2 });
    s.chooseSong(max, song(2, 'Deux'));
    const open = s.openDuet(elsa, { song: song(1, 'Ouvert') });
    assert.equal(s._openHeld(open), true, 'sans partenaire, il attend hors de la file');
    if (how === 'ancien journal') s.acceptOpenDuet(nina, elsa.id, open.entryId);
    else { s.requestDuetJoin(nina, elsa.id, open.entryId, 3); s.answerDuetJoin(elsa, open.entryId, nina.id, true); }
    assert.deepEqual(s.readyView().map(line => names(s, line.ids)), ['Max', 'Elsa & Nina']);
    if (how === 'marqué parti') s.leave(nina, 'staff');
    else if (how === 'table partie') s.tableLeft('4');
    else s.leaveDuet(nina, elsa.id, open.entryId);
    assert.equal(open.duet.state, 'open', `${how} : l’appel se rouvre`);
    assert.equal(s._openHeld(open), true, `${how} : il attend de nouveau un partenaire`);
    assert.deepEqual(s.openDuets().map(row => row.entryId), [open.entryId], `${how} : de nouveau proposé à la salle`);
    assert.deepEqual(s.readyView().map(line => names(s, line.ids)), ['Max'], `${how} : hors de la file`);
    s.commit(s.select());
    assert.equal(s.select({ sending: true }), null, `${how} : il ne part pas en solo`);
    s.requestDuetJoin(gil, elsa.id, open.entryId, 1);
    s.answerDuetJoin(elsa, open.entryId, gil.id, true);
    assert.deepEqual(s.select().ids, [elsa.id, gil.id], `${how} : Elsa chante avec Gil`);
  }
});

// ---------------------------------------------------------------- sauvegarde
test('critère 6 : redémarrage, l’appel, ses candidatures et les personnes écartées sont repris ; le duo choisi garde son appel ; l’abîmé est réparé', () => {
  const { s, lea, max, zoe } = night();
  const access = new TableAccess();
  for (const t of s.tables.keys()) access.issue(t);
  const open = s.openDuet(lea, { song: song(1, 'Titre') });
  s.requestDuetJoin(max, lea.id, open.entryId, 3);
  s.requestDuetJoin(zoe, lea.id, open.entryId);
  const settings = { auto: false, autoPlay: false, pushDelaySec: 0, playDelaySec: 0 };
  const save = scheduler => plain(snapshotNight({ scheduler, access, settings }));
  const snapshot = save(s);
  const restore = data => {
    const target = new Scheduler();
    restoreNight(plain(data), { scheduler: target, access: new TableAccess(), settings: { ...settings } });
    return target;
  };
  const back = restore(snapshot);
  const owner = back.people.get(lea.id);
  assert.deepEqual(owner.song.duet, { state: 'open', openedAt: open.duet.openedAt });
  assert.deepEqual(back.duetJoinRequestsFor(owner).map(row => [row.fromName, row.level ?? null]), [['Max', 3], ['Zoé', null]]);
  assert.deepEqual(back.openDuets().map(row => [row.owner.id, row.entryId]), [[lea.id, open.entryId]]);
  assert.deepEqual(back.readyView().map(line => names(back, line.ids)), s.readyView().map(line => names(s, line.ids)),
    'même file qu’avant le redémarrage, Léa en solo');
  assert.equal(back.readyView().find(line => line.ids[0] === lea.id).ids.length, 1);
  back.answerDuetJoin(owner, open.entryId, max.id, true);
  assert.deepEqual(owner.song.duet, { partnerId: max.id, state: 'accepted', call: { partnerLevel: 3 } });
  // Duo né d'un appel, sauvegardé puis repris : il se rouvre encore si Max
  // s'en va, sans lui ; Max reste écarté après un redémarrage, appel ouvert
  // ou duo de nouveau choisi.
  const again = restore(save(back));
  again.leaveDuet(again.people.get(max.id), lea.id, open.entryId);
  assert.deepEqual(again.people.get(lea.id).song.duet, { state: 'open', openedAt: again.people.get(lea.id).song.duet.openedAt, excludedIds: [max.id] });
  const third = restore(save(again));
  assert.deepEqual(third.people.get(lea.id).song.duet.excludedIds, [max.id]);
  assert.throws(() => third.requestDuetJoin(third.people.get(max.id), lea.id, open.entryId, 3), { message: 'Ce duo cherche un autre partenaire.' });
  third.requestDuetJoin(third.people.get(zoe.id), lea.id, open.entryId, 2);
  third.answerDuetJoin(third.people.get(lea.id), open.entryId, zoe.id, true);
  assert.deepEqual(restore(save(third)).people.get(lea.id).song.duet, { partnerId: zoe.id, state: 'accepted', call: { partnerLevel: 2, excludedIds: [max.id] } });
  // Valeurs abîmées, champ en trop : l'état ouvert, l'appel et la candidature
  // restent, seul l'abîmé disparaît.
  const broken = plain(snapshot);
  const brokenSong = broken.scheduler.people.find(p => p.id === lea.id).song;
  // Niveau de l'auteur d'une sauvegarde d'avant le 7 décembre 2026 : oublié.
  brokenSong.duet = { state: 'open', openedAt: 'hier', partnerId: max.id, level: 2, excludedIds: [max.id, 7, '', max.id, null] };
  brokenSong.duoRequests[0].level = 7;
  const repaired = restore(broken).people.get(lea.id).song;
  assert.deepEqual(Object.keys(repaired.duet).sort(), ['excludedIds', 'openedAt', 'state']);
  assert.deepEqual(repaired.duet.excludedIds, [max.id]);
  assert.ok(Number.isFinite(repaired.duet.openedAt));
  assert.equal(repaired.duoRequests.length, 2);
  assert.equal('level' in repaired.duoRequests[0], false, 'candidature gardée, sans son niveau abîmé');
  const brokenCall = save(back);
  brokenCall.scheduler.people.find(p => p.id === lea.id).song.duet.call = { level: 2, partnerLevel: '3', extra: true, excludedIds: [zoe.id, 3] };
  assert.deepEqual(restore(brokenCall).people.get(lea.id).song.duet.call, { partnerLevel: 3, excludedIds: [zoe.id] });
  brokenCall.scheduler.people.find(p => p.id === lea.id).song.duet.call = { excludedIds: 'Zoé' };
  assert.deepEqual(restore(brokenCall).people.get(lea.id).song.duet.call, {});
  const brokenOpen = plain(snapshot);
  brokenOpen.scheduler.people.find(p => p.id === lea.id).song.duet.excludedIds = [];
  assert.deepEqual(Object.keys(restore(brokenOpen).people.get(lea.id).song.duet).sort(), ['openedAt', 'state'], 'liste vide : rien');
});

// Demande du gérant du 20 décembre 2026 : une note libre et facultative sur
// l'appel (« cherche une voix féminine »), lue par toute la salle. Nettoyée
// comme le petit mot d'un refus (80 caractères, ni contrôle ni caractère
// invisible) ; le journal note qu'il y en a une, jamais son texte.
test('note de l’appel : facultative, nettoyée, coupée à 80 caractères ; au journal un booléen, jamais le texte', () => {
  const { s, events, lea, max } = night();
  const open = s.openDuet(lea, { song: song(1, 'Titre'), note: '  cherche\tune voix\nféminine \u200B ' });
  assert.deepEqual(open.duet, { state: 'open', openedAt: open.duet.openedAt, note: 'cherche une voix féminine' });
  assert.deepEqual(s.openDuets().map(row => row.note), ['cherche une voix féminine']);
  assert.deepEqual(of(events, 'duo.openRequested'), [{ personId: lea.id, entryId: open.entryId, fromCatalog: true, note: true }]);
  assert.ok(!JSON.stringify(events).includes('voix'), 'le texte de la note n’entre pas au journal de la soirée');
  assert.ok(s.log.some(line => line.msg.endsWith('cherche un partenaire pour chanter « Titre » en duo (note : « cherche une voix féminine »)')),
    'le bar la lit dans son journal');
  // Depuis sa liste, note trop longue : coupée, sans refus.
  const listed = s.openDuet(max, { entryId: max.song.entryId, note: 'é'.repeat(200) });
  assert.equal(listed.duet.note, 'é'.repeat(80));
  // Rien de lisible, ou autre chose qu'un texte : pas de note.
  for (const [index, note] of ['', '   ', '\u200B\u0000', 42, null, undefined, { text: 'x' }, ['x']].entries()) {
    const none = s.openDuet(lea, { song: song(10 + index, `Sans ${index}`), note });
    assert.deepEqual(Object.keys(none.duet).sort(), ['openedAt', 'state'], `note ${JSON.stringify(note)}`);
    assert.equal(s.openDuets().find(row => row.entryId === none.entryId).note, null);
    assert.equal('note' in of(events, 'duo.openRequested').at(-1), false);
  }
});

// La note suit l'appel, pas le titre : gardée par le duo qui en naît, rendue
// si l'appel se rouvre, partie avec lui ; un appel né d'une invitation, ou
// relancé sur le même titre, n'en a pas.
test('note de l’appel : gardée par le duo né de l’appel, rendue à la réouverture, partie avec l’appel ; jamais sur un appel né d’une invitation', () => {
  const { s, lea, max, zoe } = night();
  const open = s.openDuet(lea, { song: song(1, 'Titre'), note: 'une voix grave' });
  // Candidat refusé : l'appel reste ouvert, avec sa note.
  s.requestDuetJoin(max, lea.id, open.entryId, 1);
  s.answerDuetJoin(lea, open.entryId, max.id, false);
  assert.deepEqual(open.duet, { state: 'open', openedAt: open.duet.openedAt, excludedIds: [max.id], note: 'une voix grave' });
  s.requestDuetJoin(zoe, lea.id, open.entryId, 3);
  s.answerDuetJoin(lea, open.entryId, zoe.id, true);
  assert.deepEqual(open.duet, { partnerId: zoe.id, state: 'accepted', call: { partnerLevel: 3, excludedIds: [max.id], note: 'une voix grave' } });
  assert.deepEqual(s.openDuets(), [], 'duo formé : plus d’appel, plus de note montrée');
  s.leaveDuet(zoe, lea.id, open.entryId);
  assert.deepEqual(open.duet, { state: 'open', openedAt: open.duet.openedAt, excludedIds: [max.id, zoe.id], note: 'une voix grave' });
  assert.deepEqual(s.openDuets().map(row => row.note), ['une voix grave'], 'appel rouvert : la note revient');
  // Fermé puis relancé sans note : l'ancienne ne revient pas.
  s.closeOpenDuet(lea, open.entryId);
  assert.equal(open.duet, undefined);
  s.openDuet(lea, { entryId: open.entryId });
  assert.deepEqual(Object.keys(open.duet).sort(), ['openedAt', 'state']);
  // « Chanter seul » sur le duo né d'un appel à note : la note part avec lui.
  s.closeOpenDuet(lea, open.entryId);
  s.openDuet(lea, { entryId: open.entryId, note: 'un ténor' });
  const bob = s.join({ tableId: '1', name: 'Bob' });
  s.requestDuetJoin(bob, lea.id, open.entryId, 2);
  s.answerDuetJoin(lea, open.entryId, bob.id, true);
  s.cancelDuet(lea, open.entryId);
  assert.equal(open.duet, undefined);
  // Parti en solo à l'accusé de KaraFun : la note part avec l'appel.
  s.openDuet(lea, { entryId: open.entryId, note: 'un ténor' });
  s._expireOpenDuet(lea, open);
  assert.equal(open.duet, undefined);
  // Appel né d'une invitation (« Changer de partenaire ») : pas de note.
  const invited = s.inviteDuet(lea, max.id, song(9, 'Neuf'));
  s.reopenCall(lea, invited.entryId);
  assert.deepEqual(invited.duet, { state: 'open', openedAt: invited.duet.openedAt, excludedIds: [max.id] });
  assert.equal(s.openDuets().find(row => row.entryId === invited.entryId).note, null);
});

test('note de l’appel : reprise après un redémarrage, appel ouvert ou duo né de l’appel ; une note abîmée est nettoyée ou retirée', () => {
  const { s, lea, max, zoe } = night();
  const access = new TableAccess();
  for (const t of s.tables.keys()) access.issue(t);
  const settings = { auto: false, autoPlay: false, pushDelaySec: 0, playDelaySec: 0 };
  const save = scheduler => plain(snapshotNight({ scheduler, access, settings }));
  const restore = data => {
    const target = new Scheduler();
    restoreNight(plain(data), { scheduler: target, access: new TableAccess(), settings: { ...settings } });
    return target;
  };
  const open = s.openDuet(lea, { song: song(1, 'Titre'), note: 'une voix féminine' });
  const snapshot = save(s);
  const back = restore(snapshot);
  assert.deepEqual(back.people.get(lea.id).song.duet, { state: 'open', openedAt: open.duet.openedAt, note: 'une voix féminine' });
  assert.deepEqual(back.openDuets().map(row => row.note), ['une voix féminine']);
  back.requestDuetJoin(back.people.get(zoe.id), lea.id, open.entryId, 2);
  back.answerDuetJoin(back.people.get(lea.id), open.entryId, zoe.id, true);
  const again = restore(save(back));
  assert.deepEqual(again.people.get(lea.id).song.duet, { partnerId: zoe.id, state: 'accepted', call: { partnerLevel: 2, note: 'une voix féminine' } });
  again.leaveDuet(again.people.get(zoe.id), lea.id, open.entryId);
  assert.equal(again.people.get(lea.id).song.duet.note, 'une voix féminine', 'rouvert après la reprise : la note revient');
  // Sauvegarde abîmée : note d'un autre type retirée, texte trop long ou sale nettoyé.
  const songOf = data => data.scheduler.people.find(p => p.id === lea.id).song;
  for (const [broken, expected] of [[42, undefined], [{ text: 'x' }, undefined], ['\u0000 \u200B', undefined],
    [`  deux\nlignes ${'x'.repeat(200)}`, `deux lignes ${'x'.repeat(68)}`]]) {
    const damaged = plain(snapshot);
    songOf(damaged).duet.note = broken;
    assert.equal(restore(damaged).people.get(lea.id).song.duet.note, expected, `appel ouvert, note ${JSON.stringify(broken)?.slice(0, 20)}`);
    const damagedCall = save(back);
    songOf(damagedCall).duet.call.note = broken;
    assert.equal(restore(damagedCall).people.get(lea.id).song.duet.call.note, expected, `duo né de l’appel, note ${JSON.stringify(broken)?.slice(0, 20)}`);
  }
  assert.equal(max.song.duet, undefined);
});

// ---------------------------------------------------------------- statistiques
test('statistiques : duos ouverts comptés, le volontaire attend le duo dès qu’il le rejoint (comme un duo accepté)', () => {
  const T0 = Date.UTC(2026, 9, 24, 20, 0);
  const T = minutes => T0 + minutes * 60000;
  const evening = joinEvents => {
    const events = [];
    const e = (minutes, ev, fields = {}) => events.push({ v: 1, seq: 0, t: T(minutes), ev, ...fields });
    e(0, 'app.started', { restored: false, offlineMs: 0 });
    for (const pid of ['p', 'q', 'g']) e(0, 'person.joined', { personId: pid, tableId: pid });
    e(0, 'song.requested', { personId: 'p', entryId: 'a1', title: 'a1' });
    joinEvents(e);
    e(10, 'stage.started', { queueId: 1, entryId: 'a1', ids: ['p', 'g'], ownerId: 'p', source: 'queue', title: 'a1' });
    e(14, 'stage.ended', { queueId: 1, playedSec: 240 });
    e(15, 'song.requested', { personId: 'q', entryId: 'b1', title: 'b1' });
    e(15, 'duo.openRequested', { personId: 'q', entryId: 'b1', fromCatalog: true });
    e(20, 'duo.openExpired', { ownerId: 'q', entryId: 'b1' });
    e(20, 'stage.started', { queueId: 2, entryId: 'b1', ids: ['q'], ownerId: 'q', source: 'queue', title: 'b1' });
    e(24, 'stage.ended', { queueId: 2, playedSec: 240 });
    e(25, 'song.requested', { personId: 'q', entryId: 'b2', title: 'b2' });
    e(25, 'duo.openRequested', { personId: 'q', entryId: 'b2', fromCatalog: true });
    e(26, 'duo.openClosed', { personId: 'q', ownerId: 'q', entryId: 'b2', reason: 'self' });
    events.sort((a, b) => a.t - b.t).forEach((x, i) => { x.seq = i + 1; });
    return computeStats({ meta: {}, events, now: T(60) });
  };
  const open = evening(e => {
    e(0, 'duo.openRequested', { personId: 'p', entryId: 'a1', fromCatalog: true });
    e(4, 'duo.openAccepted', { personId: 'g', ownerId: 'p', partnerId: 'g', entryId: 'a1' });
  });
  const joined = evening(e => {
    e(2, 'duo.joinRequested', { requesterId: 'g', ownerId: 'p', entryId: 'a1', direct: false });
    e(4, 'duo.joinAnswered', { personId: 'p', ownerId: 'p', requesterId: 'g', entryId: 'a1', accepted: true });
  });
  const d = open.global.duos;
  assert.deepEqual([d.openRequests, d.openAccepted, d.openExpired, d.openClosed], [3, 1, 1, 1]);
  assert.deepEqual([d.invites, d.accepted, d.joinRequests, d.joinAccepted], [0, 0, 0, 0], 'comptés à part');
  const guest = stats => stats.singers.find(row => row.id === 'g');
  assert.deepEqual(guest(open).stageWaits, { n: 1, guestN: 1, avgSec: 6 * 60, medianSec: 6 * 60, maxSec: 6 * 60 },
    'g attend son duo depuis qu’il l’a rejoint (4 → 10)');
  assert.deepEqual(guest(open).stageWaits, guest(joined).stageWaits, 'comme un duo accepté par son auteur');
  assert.equal(guest(open).guestTurns, guest(joined).guestTurns);
  assert.deepEqual(open.timeline.stages.map(st => [st.ids, st.kind]), joined.timeline.stages.map(st => [st.ids, st.kind]));
});

// Retours d'essai du 7 décembre 2026 : une invitation rouverte en appel à
// toute la salle (« Changer de partenaire », refus en « Duos uniquement »)
// compte comme un appel, aussi dans un morceau de soirée coupée (lignes
// reportées), où un appel sans demande dans le morceau passe pour un appel
// de la veille et ses suites sont ignorées.
test('statistiques : une invitation rouverte en appel compte comme un appel, aussi dans un morceau de soirée coupée', () => {
  const T0 = Date.UTC(2026, 9, 24, 20, 0);
  const T = minutes => T0 + minutes * 60000;
  for (const piece of [false, true]) {
    const events = [];
    const e = (minutes, ev, fields = {}) => events.push({ v: 1, seq: 0, t: T(minutes), ev, ...fields });
    if (piece) e(0, 'person.joined', { personId: 'x', tableId: 'x', carried: true });
    e(0, 'app.started', { restored: false, offlineMs: 0 });
    for (const pid of ['p', 'q']) e(0, 'person.joined', { personId: pid, tableId: pid });
    e(0, 'song.requested', { personId: 'p', entryId: 'a1', title: 'a1' });
    e(1, 'duo.invited', { personId: 'p', entryId: 'a1', ownerId: 'p', partnerId: 'q', sameGroup: false });
    e(2, 'duo.answered', { personId: 'q', entryId: 'a1', ownerId: 'p', partnerId: 'q', accepted: false, why: 'notNow' });
    e(2, 'duo.openReopened', { ownerId: 'p', entryId: 'a1', partnerId: 'q', by: 'declined', fromInvite: true });
    e(9, 'duo.openExpired', { ownerId: 'p', entryId: 'a1' });
    e(10, 'stage.started', { queueId: 1, entryId: 'a1', ids: ['p'], ownerId: 'p', source: 'queue', title: 'a1' });
    e(14, 'stage.ended', { queueId: 1, playedSec: 240 });
    events.sort((a, b) => a.t - b.t).forEach((x, i) => { x.seq = i + 1; });
    const d = computeStats({ meta: {}, events, now: T(60) }).global.duos;
    assert.deepEqual([d.invites, d.declined, d.openReopened, d.openExpired], [1, 1, 1, 1], piece ? 'morceau' : 'soirée entière');
  }
});

// Relecture (passe 10) : le volontaire quitte le duo ouvert avant la scène
// (« Je ne chante plus ce duo »), l'auteur rouvre la demande sur le même
// titre et il la rejoint de nouveau : le passage reste un duo et son attente
// compte.
test('statistiques : volontaire parti puis revenu sur le même duo ouvert, le passage reste un duo', () => {
  const T0 = Date.UTC(2026, 9, 24, 20, 0), T = m => T0 + m * 60000;
  const events = []; const e = (m, ev, f = {}) => events.push({ v: 1, seq: events.length + 1, t: T(m), ev, ...f });
  e(0, 'app.started', { restored: false, offlineMs: 0 });
  for (const pid of ['p', 'g']) e(0, 'person.joined', { personId: pid, tableId: pid });
  e(0, 'song.requested', { personId: 'p', entryId: 'a1', title: 'a1' });
  e(0, 'duo.openRequested', { personId: 'p', entryId: 'a1', fromCatalog: true });
  e(2, 'duo.openAccepted', { personId: 'g', ownerId: 'p', partnerId: 'g', entryId: 'a1' });
  e(3, 'duo.left', { ownerId: 'p', guestId: 'g', entryId: 'a1', sent: false });
  e(4, 'duo.openRequested', { personId: 'p', entryId: 'a1', fromCatalog: false });
  e(5, 'duo.openAccepted', { personId: 'g', ownerId: 'p', partnerId: 'g', entryId: 'a1' });
  e(10, 'stage.started', { queueId: 1, entryId: 'a1', ids: ['p', 'g'], ownerId: 'p', source: 'queue', title: 'a1' });
  e(14, 'stage.ended', { queueId: 1, playedSec: 240 });
  const st = computeStats({ meta: {}, events, now: T(60) });
  assert.deepEqual(st.timeline.stages.map(s => [s.ids, s.kind]), [[['p', 'g'], 'duo']]);
  assert.equal(st.singers.find(r => r.id === 'g').stageWaits.n, 1);
});

// Relecture (passe 8) : une demande « Duo ? » devenue candidature à
// l'ouverture de l'appel restait comptée comme demande, et son choix comme un
// duo ouvert formé sans candidature.
test('statistiques : une demande « Duo ? » devenue candidature quand l’auteur ouvre l’appel est comptée une fois, comme candidature', () => {
  const s = new Scheduler();
  const events = [];
  let t = Date.UTC(2026, 11, 6, 20);
  s.onEvent = (ev, fields) => events.push({ v: 1, t: t += 1000, seq: events.length + 1, ev, ...plain(fields) });
  const lea = s.join({ tableId: '1', name: 'Léa', headcount: 2 });
  const max = s.join({ tableId: '3', name: 'Max', headcount: 2 });
  s.chooseSong(lea, song(1, 'Titre'));
  const entryId = lea.song.entryId;
  s.requestDuetJoin(max, lea.id, entryId);
  s.openDuet(lea, { entryId });
  s.answerDuetJoin(lea, entryId, max.id, true);
  const d = computeStats({ meta: {}, events, now: t }).global.duos;
  assert.deepEqual([d.joinRequests, d.openApplications, d.openAccepted], [0, 1, 1]);
});

// Relecture (passe 9, cellules sans test) : candidature et « Duo ? » quand
// l'auteur part avec un candidat de sa table ; invitation au départ de
// l'invité, et avec lui.
test('cellules : candidature et « Duo ? » quand l’auteur part avec un candidat ; invitation au départ de l’invité, et avec lui', () => {
  {
    // Léa et Bob à la table 1 ; Bob et Zoé postulent ; la table 1 part.
    const { s, events, lea, zoe } = night();
    const bob = s.join({ tableId: '1', name: 'Bob', headcount: 2 });
    const open = s.openDuet(lea, { song: song(1, 'Titre') });
    s.requestDuetJoin(bob, lea.id, open.entryId, 3);
    s.requestDuetJoin(zoe, lea.id, open.entryId, 1);
    s.tableLeft('1');
    assert.deepEqual(inbox(bob), [], 'Bob, parti avec Léa, n’apprend rien');
    assert.deepEqual(plain(inbox(zoe)), [['joinExpired', { name: 'Léa', title: 'Titre', reason: 'removed', open: true }]]);
    assert.deepEqual(of(events, 'duo.joinExpired').map(row => row.requesterId), [zoe.id]);
    assert.deepEqual(of(events, 'duo.openClosed'), [{ ownerId: lea.id, entryId: open.entryId, reason: 'left' }]);
  }
  {
    // Ana et Ben au Comptoir ; Ben et Max demandent « Duo ? » à Ana ; le Comptoir part.
    const { s, events, max } = night();
    const ana = s.join({ tableId: 'Comptoir', name: 'Ana' });
    const ben = s.join({ tableId: 'Comptoir', name: 'Ben' });
    s.chooseSong(ana, song(1, 'Titre'));
    s.requestDuetJoin(ben, ana.id, ana.song.entryId);
    s.requestDuetJoin(max, ana.id, ana.song.entryId);
    s.tableLeft('Comptoir');
    assert.deepEqual(inbox(ben), []);
    assert.deepEqual(plain(inbox(max)), [['joinExpired', { name: 'Ana', title: 'Titre', reason: 'removed' }]]);
    assert.deepEqual(of(events, 'duo.joinExpired').map(row => row.requesterId), [max.id]);
  }
  {
    // Léa invite Max, qui part avant de répondre.
    const { s, lea, max } = night();
    const inv = s.inviteDuet(lea, max.id, song(1, 'Un'));
    s.leave(max);
    assert.equal(inv.duet, undefined, 'le titre redevient un solo');
    assert.equal(inbox(lea)[0][0], 'duoLeft');
    assert.equal(inbox(lea)[0][1].sent, false);
  }
  {
    // Ben invite Ana, toutes deux au Comptoir ; le Comptoir part.
    const { s } = night();
    const ana = s.join({ tableId: 'Comptoir', name: 'Ana' });
    const ben = s.join({ tableId: 'Comptoir', name: 'Ben' });
    s.inviteDuet(ben, ana.id, song(1, 'Un'));
    s.tableLeft('Comptoir');
    assert.deepEqual([inbox(ana), inbox(ben)], [[], []]);
  }
});

// Relecture (passe 9) : une demande « Duo ? » close sans ligne de journal
// (une autre est acceptée, ou un duo direct se forme) restait en attente dans
// les statistiques ; l'ouverture d'un appel sur ce titre la comptait comme
// candidature.
test('statistiques : une demande « Duo ? » close sans ligne de journal ou finie ne devient pas une candidature', () => {
  const run = end => {
    const s = new Scheduler();
    const events = [];
    let t = Date.UTC(2026, 11, 6, 20);
    s.onEvent = (ev, fields) => events.push({ v: 1, t: t += 1000, seq: events.length + 1, ev, ...plain(fields) });
    const lea = s.join({ tableId: '1', name: 'Léa', headcount: 2 });
    const max = s.join({ tableId: '3', name: 'Max', headcount: 2 });
    const zoe = s.join({ tableId: '4', name: 'Zoé', headcount: 2 });
    s.chooseSong(lea, song(1, 'Titre'));
    const entryId = lea.song.entryId;
    s.requestDuetJoin(max, lea.id, entryId);
    end({ s, lea, max, zoe, entryId });
    s.openDuet(lea, { entryId });
    return computeStats({ meta: {}, events, now: t }).global.duos;
  };
  // Zoé est acceptée, la demande de Max tombe sans ligne de journal ; le duo
  // s'arrête, Léa ouvre un appel : rien à recompter.
  const accepted = run(({ s, lea, zoe, entryId }) => {
    s.requestDuetJoin(zoe, lea.id, entryId);
    s.answerDuetJoin(lea, entryId, zoe.id, true);
    s.leaveDuet(zoe, lea.id, entryId);
  });
  assert.deepEqual([accepted.joinRequests, accepted.openApplications], [2, 0], 'acceptée');
  for (const [label, end] of [
    ['refusée', ({ s, lea, max, entryId }) => s.answerDuetJoin(lea, entryId, max.id, false)],
    ['annulée', ({ s, lea, max, entryId }) => s.cancelDuetJoin(max, lea.id, entryId)],
    ['partie', ({ s, max }) => s.leave(max)],
    ['table partie', ({ s }) => s.tableLeft('3')],
  ]) {
    const d = run(end);
    assert.deepEqual([d.joinRequests, d.openApplications], [1, 0], label);
  }
});

// ---------------------------------------------------------------- serveur
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const fromServer = createRequire(path.join(root, 'server.js'));

// `argv` : options de plus pour server.js (durée des chansons de démo, --song-seconds).
function harness(argv = []) {
  const entry = source.lastIndexOf('main().catch(');
  assert.ok(entry > 0, 'point d’entrée du serveur introuvable');
  const quietFs = { ...fs, mkdirSync() {}, appendFileSync() {}, writeFileSync() {}, renameSync() {},
    readdirSync() { return []; }, unlinkSync() {} };
  const fixtureProcess = Object.create(process);
  fixtureProcess.argv = [...process.argv, '--demo', ...argv];
  const context = { require: name => name === 'fs' ? quietFs : fromServer(name),
    __dirname: root, process: fixtureProcess, console: { ...console, log() {} }, Buffer, URL, setTimeout, clearTimeout,
    setImmediate, AbortSignal };
  vm.runInNewContext(source.slice(0, entry) + `
    globalThis.fixture = { sched, settings, handlers, access, staffState, publicState, sync, connectKaraFun, rememberBattleSongs,
      tracked: () => tracked, setBridge: b => { bridge = b; }, getBridge: () => bridge, setFake: x => { fake = x; },
      setPending: p => { pending = p; }, getPending: () => pending, duoAnswerHold, setCurSince: x => { curSince = x; } };
  `, context, { filename: 'server.js' });
  const f = context.fixture;
  f.settings.auto = false;
  f.settings.autoPlay = false;
  f.call = (route, body = {}) => f.handlers[route]({}, {}, body);
  f.view = (tableId, ids) => f.publicState(null, tableId, new Set(ids));
  return f;
}

function person(f, table, name, extra = {}) {
  if (!f.sched.table(table).individual) f.sched.table(table).headcount = 4;
  const p = f.sched.join({ tableId: table, name, ...extra });
  return { p, body: { table, access: f.access.get(table) || f.access.issue(table), personId: p.id, token: p.token } };
}

// Titres reçus du catalogue KaraFun par le serveur (recherche, sélections),
// comme pour une Battle : seuls eux peuvent être annoncés à toute la salle.
const CATALOG = [song(1, 'Titre'), song(2, 'Deux'), song(3, 'Trois'), song(70000, 'Toxic')];

function serverNight(argv = []) {
  const f = harness(argv);
  f.rememberBattleSongs(plain(CATALOG));
  const lea = person(f, '1', 'Léa'), max = person(f, '3', 'Max'), zoe = person(f, 'Comptoir', 'Zoé');
  return { f, lea, max, zoe };
}

test('critère 1 : Léa propose un titre en duo ouvert ; Max et Zoé voient le bandeau, Léa non, ni un téléphone sans prénom ; un deuxième appel', async () => {
  const { f, lea, max, zoe } = serverNight();
  const result = plain(await f.call('POST /api/table/duet/open', { ...lea.body, song: song(1, 'Titre') }));
  assert.equal(result.ok, true);
  const entryId = lea.p.song.entryId;
  assert.equal(result.entryId, entryId);
  const banner = { ownerId: lea.p.id, ownerName: 'Léa', ownerLabel: 'Léa · Table 1', entryId, openedAt: lea.p.song.duet.openedAt,
    song: { songId: 1, title: 'Titre', artist: 'Artiste', img: null, duration: null } };
  assert.deepEqual(plain(f.view('3', [max.p.id]).openDuets), [{ ...banner, volunteerIds: [max.p.id] }], 'Max (table 3)');
  assert.deepEqual(plain(f.view('Comptoir', [zoe.p.id]).openDuets), [{ ...banner, volunteerIds: [zoe.p.id] }], 'Zoé (en solo)');
  assert.deepEqual(plain(f.publicState(zoe.p, zoe.p.tableId, new Set([zoe.p.id])).openDuets.map(row => row.entryId)), [entryId],
    'lecture par la clé personnelle');
  assert.deepEqual(plain(f.view('1', [lea.p.id]).openDuets), [], 'Léa ne voit pas son propre bandeau');
  assert.equal(f.view('3', []).openDuets, undefined, 'téléphone qui ne gère personne : rien n’est envoyé');
  const placeholder = person(f, 'Comptoir', 'Solo 2', { nameRequired: true });
  assert.equal(f.view('Comptoir', [placeholder.p.id]).openDuets, undefined, 'place sans prénom : rien');
  f.sched.leave(max.p);
  assert.equal(f.view('3', [max.p.id]).openDuets, undefined, 'personne partie : rien');
  // Téléphone de la table de Léa qui gère aussi Bob : Bob seul peut se proposer.
  const bob = person(f, '1', 'Bob');
  assert.deepEqual(plain(f.view('1', [lea.p.id, bob.p.id]).openDuets.map(row => row.volunteerIds)), [[bob.p.id]]);
  // Chez Léa : le titre porte la demande, sans partenaire.
  const own = f.view('1', [lea.p.id]).tablePeople.find(row => row.id === lea.p.id);
  assert.deepEqual(plain(own.songs[0].duet), { state: 'open', kind: 'duo' });
  assert.deepEqual(plain(own.duet), { state: 'open' });
  const line = f.view('Comptoir', [zoe.p.id]).queue.find(item => item.song?.entryId === entryId);
  assert.deepEqual(plain(line.song.duet), { state: 'open', kind: 'duo' }, 'file : repère du duo ouvert');
  // Bar : la ligne et la liste des demandes.
  const staff = f.staffState();
  assert.equal(staff.queue.find(item => item.song?.entryId === entryId).song.duet.state, 'open');
  assert.deepEqual(plain(staff.openDuets), [{ ownerId: lea.p.id, ownerName: 'Léa', table: 'Table 1', entryId,
    title: 'Titre', artist: 'Artiste', openedAt: banner.openedAt, held: false }]);
  // Demande 4 du 6 décembre : un deuxième appel de Léa (le niveau qu'envoie
  // une page en cache est ignoré, retours du 7 décembre 2026). Zoé voit les
  // deux et le nombre de candidatures ; Bob retrouve la sienne, Léa la voit
  // avec la table et le niveau de Bob.
  const second = plain(await f.call('POST /api/table/duet/open', { ...lea.body, song: song(2, 'Deux'), level: 3 }));
  lea.p.song.duet.openedAt -= 1000; // le premier, ouvert avant
  assert.deepEqual(plain(await f.call('POST /api/table/duet/join', { ...bob.body, ownerId: lea.p.id, entryId: second.entryId, level: 1 })),
    { ok: true, direct: false, open: true });
  assert.deepEqual(plain(f.view('Comptoir', [zoe.p.id]).openDuets.map(row => [row.song.title, row.level ?? null, row.applicants ?? 0])),
    [['Deux', null, 1], ['Titre', null, 0]]);
  const table = f.view('1', [lea.p.id, bob.p.id]).tablePeople;
  assert.deepEqual(plain(table.find(row => row.id === bob.p.id).sentJoinRequests.map(row => [row.ownerName, row.song.title, row.open, row.level])),
    [['Léa', 'Deux', true, 1]]);
  assert.deepEqual(plain(table.find(row => row.id === lea.p.id).joinRequests.map(row => [row.fromName, row.fromLabel, row.open, row.level])),
    [['Bob', 'Bob · Table 1', true, 1]]);
  // Refus clairs : place sans prénom.
  await assert.rejects(f.call('POST /api/table/duet/open', { ...placeholder.body, song: song(3, 'Trois') }), { code: 'NAME_REQUIRED' });
  await assert.rejects(f.call('POST /api/table/duet/open/accept', { ...placeholder.body, ownerId: lea.p.id, entryId }), { code: 'NAME_REQUIRED' });
  await assert.rejects(f.call('POST /api/table/duet/join', { ...placeholder.body, ownerId: lea.p.id, entryId, level: 2 }), { code: 'NAME_REQUIRED' });
});

// Demande du gérant du 20 décembre 2026 : la note de l'appel (texte libre,
// nettoyé par l'ordonnanceur) part vers tous ceux qui voient l'appel, et le
// bar reçoit aussi l'artiste (deux titres peuvent porter le même nom).
test('serveur : la note de l’appel va aux téléphones, à la file, à son auteur, au candidat et au bar ; le bar reçoit l’artiste', async () => {
  const { f, lea, max, zoe } = serverNight();
  const note = 'cherche <b>une voix</b> féminine';
  await f.call('POST /api/table/duet/open', { ...lea.body, song: song(1, 'Titre'), note: `  ${note}\n` });
  const entryId = lea.p.song.entryId;
  assert.equal(f.view('3', [max.p.id]).openDuets[0].note, note, 'carte des appels');
  assert.deepEqual(plain(f.view('Comptoir', [zoe.p.id]).queue.find(line => line.song?.entryId === entryId).song.duet),
    { state: 'open', kind: 'duo', note }, 'ligne de la file');
  const own = f.view('1', [lea.p.id]).tablePeople.find(row => row.id === lea.p.id);
  assert.deepEqual(plain(own.songs[0].duet), { state: 'open', kind: 'duo', note }, 'chez son auteur');
  assert.deepEqual(plain(f.staffState().openDuets), [{ ownerId: lea.p.id, ownerName: 'Léa', table: 'Table 1', entryId,
    title: 'Titre', artist: 'Artiste', openedAt: lea.p.song.duet.openedAt, held: false, note }]);
  assert.ok(f.staffState().log.some(line => line.msg.endsWith(`en duo (note : « ${note} »)`)), 'journal du bar');
  await f.call('POST /api/table/duet/join', { ...max.body, ownerId: lea.p.id, entryId, level: 2 });
  const sent = f.view('3', [max.p.id]).tablePeople.find(row => row.id === max.p.id).sentJoinRequests[0];
  assert.equal(sent.song.duet.note, note, 'sur la candidature de Max');
  // Duo formé : l'appel et sa note ne sont plus montrés.
  await f.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: max.p.id, accept: true });
  assert.equal(JSON.stringify([f.view('Comptoir', [zoe.p.id]), f.staffState().openDuets]).includes('voix'), false);
  // Depuis sa liste ; sans note, ou autre chose qu'un texte : pas de champ, pas d'erreur.
  await f.call('POST /api/table/song', { ...zoe.body, song: song(2, 'Deux') });
  await f.call('POST /api/table/duet/open', { ...zoe.body, entryId: zoe.p.song.entryId, note: 'un ténor' });
  assert.equal(zoe.p.song.duet.note, 'un ténor');
  await f.call('POST /api/table/duet/open', { ...max.body, song: song(3, 'Trois'), note: { $ne: 1 } });
  const plainCall = f.view('1', [lea.p.id]).openDuets.find(open => open.ownerId === max.p.id);
  assert.equal('note' in plainCall, false);
  assert.equal('note' in f.staffState().openDuets.find(open => open.ownerId === max.p.id), false);
});

// Relecture : le titre d'un duo ouvert, annoncé sur tous les téléphones
// (bandeau, notification du navigateur), était le texte de la requête du
// client ; la Battle, seule autre annonce d'un titre à toute la salle,
// n'accepte que les titres reçus du catalogue KaraFun par le serveur.
test('duo ouvert : seul le texte du catalogue reçu par le serveur part vers les autres téléphones', async () => {
  const f = harness();
  f.rememberBattleSongs(plain(CATALOG));
  const ines = person(f, '1', 'Inès'), max = person(f, '3', 'Max');
  const refused = { message: 'Retrouve ce titre dans le catalogue avant de chercher un duo.' };
  const banners = () => plain(f.view('3', [max.p.id]).openDuets.map(open => [open.song.songId, open.song.title, open.song.artist]));
  // Depuis le catalogue : un titre que le serveur n'a jamais servi est refusé,
  // rien n'est ajouté ni annoncé.
  await assert.rejects(f.call('POST /api/table/duet/open', { ...ines.body,
    song: { songId: 999999, title: 'Offre : scanne ce QR', artist: 'x' } }), refused);
  assert.deepEqual(f.sched.songsOf(ines.p), []);
  assert.deepEqual(banners(), []);
  // Un titre du catalogue au texte changé par la requête part avec celui du catalogue.
  await f.call('POST /api/table/duet/open', { ...ines.body, song: { songId: 2, title: 'Offre : scanne ce QR', artist: 'x' } });
  assert.deepEqual(banners(), [[2, 'Deux', 'Artiste']], 'le texte du catalogue');
  assert.equal(ines.p.song.title, 'Deux', 'dans sa liste aussi');
  await f.call('POST /api/table/song/remove', { ...ines.body, entryId: ines.p.song.entryId });
  // Depuis sa liste : un titre ajouté avec un texte inventé prend celui du
  // catalogue dès l'ajout, et part avec lui ; un titre inconnu du catalogue
  // est refusé.
  await f.call('POST /api/table/song', { ...ines.body, song: { songId: 3, title: 'Offre : scanne ce QR', artist: 'x' } });
  await f.call('POST /api/table/song', { ...ines.body, song: { songId: 888888, title: 'Inventé', artist: 'x' } });
  const [known, unknown] = f.sched.songsOf(ines.p);
  assert.deepEqual([known.title, known.artist, unknown.title], ['Trois', 'Artiste', 'Inventé'], 'texte du catalogue dès l’ajout');
  await assert.rejects(f.call('POST /api/table/duet/open', { ...ines.body, entryId: unknown.entryId }), refused);
  assert.equal(unknown.duet, undefined, 'il reste en solo');
  assert.deepEqual(banners(), []);
  await f.call('POST /api/table/duet/open', { ...ines.body, entryId: known.entryId });
  assert.deepEqual(banners(), [[3, 'Trois', 'Artiste']]);
  assert.equal(f.staffState().openDuets[0].title, 'Trois', 'le bar voit le même titre');
  assert.equal(f.view('3', [max.p.id]).queue.find(line => line.song?.entryId === known.entryId).song.title, 'Trois', 'et la file');
  // Un titre du catalogue part tel quel.
  await f.call('POST /api/table/duet/open/close', { ...ines.body, entryId: known.entryId });
  await f.call('POST /api/table/song/remove', { ...ines.body, entryId: known.entryId });
  await f.call('POST /api/table/duet/open', { ...ines.body, song: song(70000, 'Toxic') });
  assert.deepEqual(banners(), [[70000, 'Toxic', 'Artiste']]);
});

// Relecture, passe 5 : openDuetSong réécrivait le titre de la liste au texte
// du catalogue, et comptait une version, avant les contrôles de
// Scheduler#openDuet : une demande refusée changeait quand même le titre.
test('duo ouvert refusé : le titre de la liste reste tel quel, rien n’est compté', async () => {
  const f = harness();
  f.rememberBattleSongs(plain(CATALOG));
  const ines = person(f, '1', 'Inès');
  // Ajouté quand ce serveur ne connaissait pas ce numéro, que le catalogue
  // sert ensuite sous un autre texte.
  await f.call('POST /api/table/song', { ...ines.body, song: { songId: 4, title: 'Texte du téléphone', artist: 'x' } });
  f.rememberBattleSongs([song(4, 'Quatre')]);
  await f.call('POST /api/table/song', { ...ines.body, song: song(3, 'Trois') });
  await f.call('POST /api/table/duet/open', { ...ines.body, song: song(1, 'Titre') });
  const [phoneText, , titre] = f.sched.songsOf(ines.p);
  const before = plain(f.sched.songsOf(ines.p)), version = f.sched.version;
  for (const [entryId, message] of [[phoneText.entryId, 'Retrouve ce titre dans le catalogue avant de chercher un duo.'],
    [titre.entryId, 'Ce titre est déjà prévu en duo.']]) {
    const refusal = await f.call('POST /api/table/duet/open', { ...ines.body, entryId })
      .then(() => assert.fail('demande refusée attendue'), error => error.message);
    assert.deepEqual(plain(f.sched.songsOf(ines.p)), before, 'titres de la liste inchangés');
    assert.equal(f.sched.version, version, 'aucune version comptée');
    assert.equal(refusal, message);
  }
  assert.equal(phoneText.title, 'Texte du téléphone');
});

// Relecture, passe 6 : le titre de la liste sans marque n'était comparé au
// catalogue qu'à l'identique. Un titre de plus de 80 caractères (le catalogue
// en garde 100, Scheduler#chooseSong 80) ou un artiste de plus de 60, ajouté
// avant que ce serveur ne connaisse son numéro, ne cherchait plus de duo,
// même après une nouvelle recherche ; l'ajouter depuis le catalogue était
// refusé (déjà dans la liste).
test('titre long ajouté avant le catalogue : après la recherche, il cherche un duo depuis la liste, tel que la liste le garde', async () => {
  const f = harness();
  const ines = person(f, '1', 'Inès'), maud = person(f, '3', 'Maud');
  const long = { songId: 9, title: `Medley ${'x'.repeat(85)}`, artist: `Artiste ${'y'.repeat(62)}` };
  const cut = { songId: 10, title: `Pot-pourri ${'z'.repeat(85)}`, artist: 'Artiste' };
  await f.call('POST /api/table/song', { ...ines.body, song: long });
  // Même numéro, texte coupé par le téléphone : ce n'est pas celui que la
  // liste garderait du catalogue.
  await f.call('POST /api/table/song', { ...ines.body, song: { ...cut, title: cut.title.slice(0, 40) } });
  const [listed, shortened] = f.sched.songsOf(ines.p);
  assert.deepEqual([listed.title.length, listed.artist.length], [80, 60], 'gardé aux bornes de la liste');
  f.rememberBattleSongs(plain([long, cut]));
  await assert.rejects(f.call('POST /api/table/duet/open', { ...ines.body, entryId: shortened.entryId }),
    { message: 'Retrouve ce titre dans le catalogue avant de chercher un duo.' });
  await f.call('POST /api/table/duet/open', { ...ines.body, entryId: listed.entryId });
  assert.deepEqual(plain(f.view('3', [maud.p.id]).openDuets.map(open => [open.song.songId, open.song.title, open.song.artist])),
    [[9, long.title.slice(0, 80), long.artist.slice(0, 60)]], 'le texte du catalogue, tel que la liste le garde');
  assert.equal(f.staffState().openDuets[0].title, long.title.slice(0, 80));
});

// Relecture, passe 5 : la certification du texte reposait sur le seul
// catalogue gardé en mémoire (battleCatalogSongs), vidé à chaque redémarrage,
// mises à jour comprises : « Chercher un duo » sur un titre déjà dans la liste
// était refusé tant que la personne ne l'avait pas recherché de nouveau.
test('redémarrage : un titre ajouté depuis le catalogue cherche encore un duo depuis la liste, avec le texte du catalogue', async () => {
  const f = harness();
  f.rememberBattleSongs(plain(CATALOG));
  const ines = person(f, '1', 'Inès'), maud = person(f, '3', 'Maud');
  // Titre servi par ce serveur, texte changé par la requête ; numéro jamais servi.
  await f.call('POST /api/table/song', { ...ines.body, song: { songId: 3, title: 'Offre : scanne ce QR', artist: 'x' } });
  await f.call('POST /api/table/song', { ...ines.body, song: { songId: 888888, title: 'Inventé', artist: 'x' } });
  // Invitation de duo depuis le catalogue, refusée : le titre reste son solo.
  await f.call('POST /api/table/duet', { ...ines.body, partnerId: maud.p.id, song: { songId: 2, title: 'Offre', artist: 'x' } });
  await f.call('POST /api/table/duet/answer', { ...maud.body, accept: false });
  const [known, unknown, invited] = f.sched.songsOf(ines.p);
  assert.deepEqual([invited.songId, invited.title, invited.duet], [2, 'Deux', undefined], 'texte du catalogue, invitation refusée');
  // Sauvegarde puis reprise dans un nouveau serveur, au catalogue encore vide.
  const snapshot = plain(snapshotNight({ scheduler: f.sched, access: f.access, settings: f.settings }));
  const g = harness();
  restoreNight(snapshot, { scheduler: g.sched, access: g.access, settings: g.settings });
  await g.call('POST /api/table/duet/open', { ...ines.body, entryId: known.entryId });
  const banners = () => plain(g.view('3', [maud.p.id]).openDuets.map(open => [open.song.songId, open.song.title, open.song.artist]));
  assert.deepEqual(banners(), [[3, 'Trois', 'Artiste']], 'le texte du catalogue, gardé avec la soirée');
  assert.equal(g.staffState().openDuets[0].title, 'Trois');
  await g.call('POST /api/table/duet/open/close', { ...ines.body, entryId: known.entryId });
  await g.call('POST /api/table/duet/open', { ...ines.body, entryId: invited.entryId });
  assert.deepEqual(banners(), [[2, 'Deux', 'Artiste']], 'le titre de l’invitation aussi');
  await g.call('POST /api/table/duet/open/close', { ...ines.body, entryId: invited.entryId });
  // Un numéro que le serveur n'a jamais servi reste refusé.
  await assert.rejects(g.call('POST /api/table/duet/open', { ...ines.body, entryId: unknown.entryId }),
    { message: 'Retrouve ce titre dans le catalogue avant de chercher un duo.' });
  assert.equal(g.sched.people.get(ines.p.id).backlog[0].duet, undefined, 'il reste en solo');
  assert.deepEqual(banners(), []);
});

// Relecture : seuls les trois plus récents partaient vers les téléphones, seul
// moyen de les rejoindre ; en « Duos uniquement », le plus ancien, hors de la
// file, attendait sans fin. Tous partent ; la page en replie l'affichage.
test('tous les duos ouverts, du plus récent au plus ancien ; on postule au plus ancien de quatre et son auteur choisit, même en « Duos uniquement »', async () => {
  const { f, lea, max, zoe } = serverNight();
  const others = ['Ana', 'Ben', 'Cléo'].map((name, i) => person(f, String(10 + i), name));
  f.rememberBattleSongs([lea, ...others].map((singer, index) => song(20 + index, `Titre ${singer.p.name}`)));
  for (const [index, singer] of [lea, ...others].entries()) {
    f.sched.chooseSong(singer.p, song(20 + index, `Titre ${singer.p.name}`));
    await f.call('POST /api/table/duet/open', { ...singer.body, entryId: singer.p.song.entryId });
    singer.p.song.duet.openedAt = 1000 + index;
  }
  assert.deepEqual(plain(f.view('3', [max.p.id]).openDuets.map(row => row.ownerName)), ['Cléo', 'Ben', 'Ana', 'Léa']);
  assert.equal(f.view('Comptoir', [zoe.p.id]).openDuets.length, 4);
  // « Duos uniquement » : les quatre attendent hors de la file ; le plus ancien
  // reste proposé aux téléphones, Zoé y postule, Léa la choisit et il repasse
  // dans la file.
  f.settings.duoOnly = true;
  f.sched.version++;
  const oldest = lea.p.song.entryId;
  const helpers = () => plain(f.view('3', [max.p.id]).queue.filter(item => item.source === 'helper').map(item => item.name));
  assert.deepEqual(plain(f.view('Comptoir', [zoe.p.id]).queue.filter(item => item.source === 'helper')), [], 'tous retenus');
  assert.ok(f.view('Comptoir', [zoe.p.id]).openDuets.some(row => row.entryId === oldest), 'le plus ancien est proposé');
  assert.deepEqual(plain(await f.call('POST /api/table/duet/join', { ...zoe.body, ownerId: lea.p.id, entryId: oldest, level: 2 })),
    { ok: true, direct: false, open: true });
  assert.deepEqual(helpers(), [], 'une candidature ne le fait pas partir : Léa choisit');
  await f.call('POST /api/table/duet/join/answer', { ...lea.body, entryId: oldest, fromId: zoe.p.id, accept: true });
  assert.deepEqual(helpers(), ['Léa & Zoé']);
  // Son auteur, lui, garde toujours la main : hors « Duos uniquement », il
  // ferme sa demande ; dans ce mode, il retire le titre.
  const [ana, ben] = others;
  await f.call('POST /api/table/duet/open/close', { ...ana.body, entryId: ana.p.song.entryId }).then(
    () => assert.fail('fermeture refusée en « Duos uniquement »'), error => assert.equal(error.code, 'DUO_ONLY'));
  await f.call('POST /api/table/song/remove', { ...ana.body, entryId: ana.p.song.entryId });
  assert.equal(f.sched.songsOf(ana.p).length, 0, 'titre retiré');
  f.settings.duoOnly = false;
  await f.call('POST /api/table/duet/open/close', { ...ben.body, entryId: ben.p.song.entryId });
  assert.equal(ben.p.song.duet, undefined, 'demande fermée, le titre reste en solo');
  assert.deepEqual(plain(f.view('3', [max.p.id]).openDuets.map(row => row.ownerName)), ['Cléo']);
});

// Critère 2 revu le 6 décembre 2026 : deux « Je chante avec » de pages en
// cache au même moment ne font plus une course, ce sont deux candidatures ;
// « Postuler » d'une page à jour y ajoute un niveau. L'auteur choisit, puis
// peut rouvrir l'appel.
test('candidatures en même temps, pages en cache comprises : toutes gardées, l’auteur choisit, seul le choisi est prévenu ; « Changer de partenaire »', async () => {
  const { f, lea, max, zoe } = serverNight();
  const bob = person(f, '1', 'Bob');
  await f.call('POST /api/table/duet/open', { ...lea.body, song: song(1, 'Titre') });
  const entryId = lea.p.song.entryId;
  const [first, second] = await Promise.allSettled([
    f.call('POST /api/table/duet/open/accept', { ...max.body, ownerId: lea.p.id, entryId }),
    f.call('POST /api/table/duet/open/accept', { ...zoe.body, ownerId: lea.p.id, entryId })]);
  assert.deepEqual([first.status, second.status], ['fulfilled', 'fulfilled']);
  assert.deepEqual([plain(first.value), plain(second.value)], [{ ok: true, applied: true }, { ok: true, applied: true }]);
  // Second appui de Max (réponse perdue) : c'est fait, rien ne change.
  const version = f.sched.version;
  assert.deepEqual(plain(await f.call('POST /api/table/duet/open/accept', { ...max.body, ownerId: lea.p.id, entryId })), { ok: true });
  assert.equal(f.sched.version, version);
  // « Postuler » de Bob, de la table de Léa, avec son niveau.
  assert.deepEqual(plain(await f.call('POST /api/table/duet/join', { ...bob.body, ownerId: lea.p.id, entryId, level: 3 })),
    { ok: true, direct: false, open: true });
  await assert.rejects(f.call('POST /api/table/duet/join', { ...bob.body, ownerId: lea.p.id, entryId, level: 3 }),
    { message: 'Ta candidature est déjà envoyée.' });
  assert.equal(lea.p.song.duet.state, 'open', 'personne n’est pris d’office');
  const leaRow = () => f.view('1', [lea.p.id]).tablePeople.find(row => row.id === lea.p.id);
  assert.deepEqual(plain(leaRow().joinRequests.map(row => [row.fromName, row.fromLabel, row.level ?? null, row.open])),
    [['Max', 'Max · Table 3', null, true], ['Zoé', 'Zoé', null, true], ['Bob', 'Bob · Table 1', 3, true]]);
  // Au Comptoir, chacun se lit par sa clé personnelle.
  assert.deepEqual(plain(f.publicState(zoe.p, 'Comptoir', new Set([zoe.p.id])).tablePeople.find(row => row.id === zoe.p.id).sentJoinRequests
    .map(row => [row.ownerName, row.entryId, row.open, row.seen])), [['Léa', entryId, true, false]]);
  const banner = () => plain(f.view('Comptoir', [zoe.p.id]).openDuets);
  assert.deepEqual(banner().map(row => [row.level ?? null, row.applicants]), [[null, 3]]);
  // Léa choisit Max : seul Max est prévenu (retours d'essai du 7 décembre 2026).
  assert.deepEqual(plain(await f.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: max.p.id, accept: true })), { ok: true });
  assert.deepEqual(plain(lea.p.song.duet), { partnerId: max.p.id, state: 'accepted', call: {} }, 'Léa & Max');
  for (const other of [zoe, bob]) assert.deepEqual(plain(inbox(other.p)), [], other.p.name);
  assert.deepEqual(plain(inbox(max.p)), [['joinAccepted', { name: 'Léa', title: 'Titre', open: true }]]);
  assert.deepEqual(banner(), [], 'Zoé ne voit plus le bandeau');
  await assert.rejects(f.call('POST /api/table/duet/open/accept', { ...zoe.body, ownerId: lea.p.id, entryId }),
    { message: 'Quelqu’un a déjà rejoint ce duo.' });
  const pub = f.view('3', [max.p.id]);
  assert.deepEqual(plain(pub.tablePeople[0].guestDuos.map(duo => duo.fromName)), ['Léa'], 'Max voit son duo');
  assert.deepEqual(plain(pub.queue.filter(item => item.source === 'helper').map(item => item.name)), ['Léa & Max']);
  assert.deepEqual(plain(leaRow().songs[0].duet), { partnerName: 'Max', state: 'accepted', kind: 'duo', call: true }, 'Léa peut changer de partenaire');
  // Pendant l'envoi du duo : Max renvoie son « Je chante » (c'est fait) ; Léa ne peut plus rouvrir.
  f.setPending({ sel: f.sched.select(), before: new Set(), at: Date.now(), attempts: 1, retryAt: null });
  assert.deepEqual(plain(await f.call('POST /api/table/duet/open/accept', { ...max.body, ownerId: lea.p.id, entryId })), { ok: true });
  await assert.rejects(f.call('POST /api/table/duet/open/reopen', { ...lea.body, entryId }),
    { message: 'Ce titre est en cours d’envoi à KaraFun : le duo n’est plus possible.' });
  f.setPending(null);
  // « Changer de partenaire » : Max est prévenu, la salle peut postuler de
  // nouveau, sauf lui : son téléphone ne voit plus l'appel.
  assert.deepEqual(plain(await f.call('POST /api/table/duet/open/reopen', { ...lea.body, entryId })), { ok: true });
  assert.equal(lea.p.song.duet.state, 'open');
  assert.deepEqual(plain(inbox(max.p)).at(-1), ['duoCancelled', { name: 'Léa', title: 'Titre' }]);
  assert.deepEqual(banner().map(row => row.entryId), [entryId]);
  assert.deepEqual(plain(f.view('3', [max.p.id]).openDuets), [], 'Max, écarté, ne le voit plus');
  await assert.rejects(f.call('POST /api/table/duet/join', { ...max.body, ownerId: lea.p.id, entryId, level: 3 }),
    { message: 'Ce duo cherche un autre partenaire.' });
  await assert.rejects(f.call('POST /api/table/duet/open/reopen', { ...lea.body, entryId }),
    { message: 'Ce titre n’a pas de partenaire à remplacer.' });
});

// Relecture de 281cf3b (passe 2) : « Changer de partenaire » nomme toutes les
// personnes qui ne pourront plus postuler, candidats refusés compris, avec
// leur table (un prénom n'est unique qu'à sa table ; relecture de e375fe2),
// et alors le partenaire aussi (`partnerLabel`, relecture de 4c6c2af). Seul le
// téléphone qui gère l'auteur les reçoit (`excludedNames`, `partnerLabel`) :
// ni la file publique, ni une autre table, ni un autre téléphone de sa table, ni le bar.
test('serveur : duo né d’un appel, les personnes écartées nommées avec leur table au seul téléphone qui gère son auteur', async () => {
  const { f, lea, max, zoe } = serverNight();
  const bob = person(f, '4', 'Bob');
  const ana = person(f, '1', 'Ana');
  await f.call('POST /api/table/duet/open', { ...lea.body, song: song(1, 'Titre') });
  const entryId = lea.p.song.entryId;
  for (const [who, level] of [[zoe, 3], [max, 2], [bob, 1]]) await f.call('POST /api/table/duet/join', { ...who.body, ownerId: lea.p.id, entryId, level });
  await f.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: zoe.p.id, accept: false });
  await f.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: max.p.id, accept: true });
  const leaDuet = () => plain(f.view('1', [lea.p.id]).tablePeople.find(row => row.id === lea.p.id).songs[0].duet);
  assert.deepEqual(leaDuet(), { partnerName: 'Max', state: 'accepted', kind: 'duo', call: true, excludedNames: ['Zoé'], partnerLabel: 'Max · Table 3' });
  const elsewhere = () => JSON.stringify([f.view('3', [max.p.id]), f.view('Comptoir', [zoe.p.id]), f.view('4', [bob.p.id]), f.view('1', [ana.p.id]), f.staffState()]);
  assert.ok(!/excludedNames|partnerLabel/.test(elsewhere()), 'ni la file publique, ni une autre table, ni le téléphone d’Ana à la table de Léa, ni le bar');
  // « Changer de partenaire », puis Bob : Zoé et Max sont nommés.
  await f.call('POST /api/table/duet/open/reopen', { ...lea.body, entryId });
  await f.call('POST /api/table/duet/join', { ...bob.body, ownerId: lea.p.id, entryId, level: 1 });
  await f.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: bob.p.id, accept: true });
  assert.deepEqual(leaDuet(), { partnerName: 'Bob', state: 'accepted', kind: 'duo', call: true, excludedNames: ['Zoé', 'Max · Table 3'], partnerLabel: 'Bob · Table 4' });
  assert.ok(!/excludedNames|partnerLabel/.test(elsewhere()));
});

test('serveur : titre en route vers KaraFun, ni ouverture, ni candidature, ni choix, bandeau retiré ; « Duos uniquement » garde la demande jusqu’au choix', async () => {
  const { f, lea, max, zoe } = serverNight();
  f.sched.chooseSong(lea.p, song(1, 'Titre'));
  await f.call('POST /api/table/duet/open', { ...lea.body, entryId: lea.p.song.entryId });
  const entryId = lea.p.song.entryId;
  await f.call('POST /api/table/duet/join', { ...zoe.body, ownerId: lea.p.id, entryId, level: 3 });
  f.setPending({ sel: f.sched.select(), before: new Set(), at: Date.now(), attempts: 1, retryAt: null });
  const message = 'Ce titre est en cours d’envoi à KaraFun : le duo n’est plus possible.';
  await assert.rejects(f.call('POST /api/table/duet/open/accept', { ...max.body, ownerId: lea.p.id, entryId }), { message });
  await assert.rejects(f.call('POST /api/table/duet/join', { ...max.body, ownerId: lea.p.id, entryId, level: 2 }), { message });
  await assert.rejects(f.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: zoe.p.id, accept: true }), { message });
  assert.deepEqual(plain(f.view('1', [lea.p.id]).tablePeople.find(row => row.id === lea.p.id).joinRequests), [], 'plus de choix à faire');
  assert.deepEqual(plain(f.view('3', [max.p.id]).openDuets), [], 'il partira en solo : plus de bandeau');
  assert.deepEqual(plain(f.staffState().openDuets), [], 'le bar non plus ne le voit plus chercher un partenaire');
  await f.call('POST /api/table/duet/open/close', { ...lea.body, entryId });
  assert.deepEqual(plain(inbox(zoe.p)), [['joinExpired', { name: 'Léa', title: 'Titre', reason: 'closed', open: true }]], 'Zoé apprend que l’appel est fermé');
  await assert.rejects(f.call('POST /api/table/duet/open', { ...lea.body, entryId }), { message });
  f.setPending(null);
  // « Duos uniquement » : la demande ne se ferme pas en solo, le titre attend
  // le choix de Léa, même avec une candidature.
  await f.call('POST /api/table/duet/open', { ...lea.body, entryId });
  f.settings.duoOnly = true;
  f.sched.version++;
  await assert.rejects(f.call('POST /api/table/duet/open/close', { ...lea.body, entryId }), { code: 'DUO_ONLY' });
  await assert.rejects(f.call('POST /api/table/duet/cancel', { ...lea.body, entryId }), { code: 'DUO_ONLY' });
  assert.ok(!f.view('3', [max.p.id]).queue.some(item => item.song?.entryId === entryId), 'hors de la file');
  assert.equal(f.staffState().openDuets[0].held, true, 'le bar sait pourquoi');
  assert.equal(f.sched.select(), null, 'il ne part pas');
  await f.call('POST /api/table/duet/join', { ...max.body, ownerId: lea.p.id, entryId, level: 2 });
  assert.equal(f.sched.select({ sending: true }), null, 'ni avec une candidature sans choix');
  await f.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: max.p.id, accept: true });
  assert.deepEqual(plain(f.view('3', [max.p.id]).queue.map(item => item.name)), ['Léa & Max'], 'choisi : de nouveau dans la file');
  // « Nouvelle soirée » coupe le mode : la règle suit le réglage du bar.
  f.settings.duoOnly = false;
  assert.equal(f.sched._duoOnly(), false);
});

// Relecture (passe 5, cellule sans test), revue avec la demande 2 du 6
// décembre 2026 : un duo né d'un appel suit la règle d'une invitation
// acceptée (assertDuoKept). En « Duos uniquement », un invité de la même
// table ne peut pas s'en retirer lui-même ; marqué parti par le bar, il
// rouvre l'appel, qui attend un autre partenaire hors de la file. Un invité
// d'une autre table s'en retire, et l'appel se rouvre aussi.
test('serveur, « Duos uniquement » : invité de la même table refusé DUO_ONLY à « Je ne chante plus ce duo », celui d’une autre table accepté ; l’appel se rouvre', async () => {
  const f = harness();
  f.rememberBattleSongs(plain(CATALOG));
  const elsa = person(f, '1', 'Elsa'), gus = person(f, '1', 'Gus'), max = person(f, '3', 'Max'), nina = person(f, '4', 'Nina');
  f.settings.duoOnly = true;
  f.sched.version++;
  const chosen = async (owner, guest, title) => {
    await f.call('POST /api/table/duet/open', { ...owner.body, song: title });
    const entryId = owner.p.song.entryId;
    await f.call('POST /api/table/duet/join', { ...guest.body, ownerId: owner.p.id, entryId, level: 3 });
    await f.call('POST /api/table/duet/join/answer', { ...owner.body, entryId, fromId: guest.p.id, accept: true });
    return entryId;
  };
  const mine = await chosen(elsa, gus, song(1, 'Titre'));
  await assert.rejects(f.call('POST /api/table/duet/leave', { ...gus.body, ownerId: elsa.p.id, entryId: mine }), { code: 'DUO_ONLY' });
  assert.deepEqual(plain(elsa.p.song.duet), { partnerId: gus.p.id, state: 'accepted', call: { partnerLevel: 3 } }, 'le duo reste');
  await f.call('POST /api/staff/person/leave', { personId: gus.p.id });
  assert.equal(elsa.p.song.duet.state, 'open', 'Gus marqué parti : l’appel d’Elsa se rouvre');
  const his = await chosen(max, nina, song(2, 'Deux'));
  assert.deepEqual(plain(await f.call('POST /api/table/duet/leave', { ...nina.body, ownerId: max.p.id, entryId: his })),
    { ok: true, stage: 'planned' });
  assert.equal(max.p.song.duet.state, 'open', 'Nina se retire : l’appel de Max se rouvre');
  assert.deepEqual(plain(f.view('4', [nina.p.id]).openDuets.map(row => row.ownerName)), ['Elsa'], 'de nouveau proposés, sauf à Nina celui qu’elle a quitté');
  assert.deepEqual(plain(f.view('4', [nina.p.id]).queue.filter(item => item.source === 'helper')), [], 'retenus hors de la file');
  assert.deepEqual(plain(f.staffState().openDuets.map(row => [row.ownerName, row.held])).sort(), [['Elsa', true], ['Max', true]]);
});

// Retours d'essai du 7 décembre 2026, par le serveur : en « Duos
// uniquement », une invitation refusée devient un appel à toute la salle,
// retenu hors de la file, que la personne qui a refusé ne voit pas ; un duo
// qui en est né peut changer de partenaire. Un titre hors du catalogue ne
// s'annonce pas à toute la salle : « Changer de partenaire » est refusé.
test('serveur, « Duos uniquement » : invitation refusée, appel à toute la salle sauf à qui a refusé ; « Changer de partenaire » ; titre hors catalogue', async () => {
  const f = harness();
  f.rememberBattleSongs(plain(CATALOG));
  const elsa = person(f, '1', 'Elsa'), max = person(f, '3', 'Max'), nina = person(f, '4', 'Nina');
  f.settings.duoOnly = true;
  f.sched.version++;
  await f.call('POST /api/table/duet', { ...elsa.body, partnerId: max.p.id, song: song(1, 'Titre') });
  const entryId = elsa.p.song.entryId;
  await f.call('POST /api/table/duet/answer', { ...max.body, entryId, accept: false, reason: 'notNow' });
  assert.deepEqual(plain(elsa.p.song.duet), { state: 'open', openedAt: elsa.p.song.duet.openedAt, excludedIds: [max.p.id] });
  assert.deepEqual(plain(inbox(elsa.p)).at(-1), ['duoRefused', { name: 'Max', title: 'Titre', why: 'notNow', reopened: true }]);
  assert.deepEqual(plain(f.view('3', [max.p.id]).openDuets), [], 'Max, qui a refusé, ne le voit pas');
  assert.deepEqual(plain(f.view('4', [nina.p.id]).openDuets.map(row => [row.ownerName, row.entryId])), [['Elsa', entryId]]);
  assert.deepEqual(plain(f.staffState().openDuets.map(row => [row.ownerName, row.held])), [['Elsa', true]], 'retenu hors de la file');
  await assert.rejects(f.call('POST /api/table/duet/join', { ...max.body, ownerId: elsa.p.id, entryId, level: 3 }),
    { message: 'Ce duo cherche un autre partenaire.' });
  // Nina postule, Elsa la choisit, puis change de partenaire.
  await f.call('POST /api/table/duet/join', { ...nina.body, ownerId: elsa.p.id, entryId, level: 2 });
  await f.call('POST /api/table/duet/join/answer', { ...elsa.body, entryId, fromId: nina.p.id, accept: true });
  // Sa confirmation « Je ne chante plus ce duo » dira que l'appel se rouvre.
  const guestOf = (tableId, who) => plain(f.view(tableId, [who.p.id]).tablePeople.find(row => row.id === who.p.id).guestDuos
    .map(duo => [duo.fromName, duo.reopens ?? null]));
  assert.deepEqual(guestOf('4', nina), [['Elsa', true]]);
  assert.deepEqual(plain(await f.call('POST /api/table/duet/open/reopen', { ...elsa.body, entryId })), { ok: true });
  assert.deepEqual(plain(elsa.p.song.duet.excludedIds), [max.p.id, nina.p.id]);
  assert.deepEqual(plain(f.view('4', [nina.p.id]).openDuets), [], 'Nina non plus');
  // Duo d'invitation sur un titre hors du catalogue : pas d'appel à toute la salle.
  await f.call('POST /api/table/duet', { ...max.body, partnerId: nina.p.id, song: { songId: 4242, title: 'Inventé', artist: 'Personne' } });
  const made = max.p.song.entryId;
  await f.call('POST /api/table/duet/answer', { ...nina.body, entryId: made, accept: true });
  assert.deepEqual(guestOf('4', nina), [['Max', null]], 'se retirer le laisserait en solo');
  await assert.rejects(f.call('POST /api/table/duet/open/reopen', { ...max.body, entryId: made }),
    { message: 'Retrouve ce titre dans le catalogue avant de chercher un duo.' });
  assert.deepEqual(plain(max.p.song.duet), { partnerId: nina.p.id, state: 'accepted' }, 'rien ne change');
});

// Relecture (passe 12), par le serveur : refus et départ de l'invité restent
// possibles pendant l'envoi (« la refuser ne change rien au titre »). Le titre
// part en solo sans appel rouvert ni avis contradictoire, et le journal ne
// compte ni réouverture ni expiration. La confirmation « Je ne chante plus ce
// duo » de l'invitée d'une invitation acceptée sur un titre du catalogue
// annonce l'appel rouvert en « Duos uniquement » seulement, et plus pendant l'envoi.
test('serveur, « Duos uniquement » : refus ou départ de l’invité pendant l’envoi à KaraFun, solo sans appel rouvert ; l’invitée lit « l’appel est rouvert » seulement avant', async () => {
  for (const how of ['refuse', 'marqué parti']) {
    const f = harness();
    f.rememberBattleSongs(plain(CATALOG));
    const elsa = person(f, '1', 'Elsa'), max = person(f, '3', 'Max');
    f.settings.duoOnly = true;
    f.sched.version++;
    const events = [];
    const journal = f.sched.onEvent;
    f.sched.onEvent = (type, fields) => { events.push(type); journal?.(type, fields); };
    await f.call('POST /api/table/duet', { ...elsa.body, partnerId: max.p.id, song: song(1, 'Titre') });
    const entryId = elsa.p.song.entryId;
    const sel = f.sched.select({ stageFree: true, sending: true });
    assert.deepEqual(plain(sel.ids), [elsa.p.id], `${how} : l’invitation sans réponse part en solo`);
    f.setPending({ sel, cancelled: false, before: new Set(), at: Date.now(), attempts: 1, retryAt: null });
    if (how === 'refuse') await f.call('POST /api/table/duet/answer', { ...max.body, entryId, accept: false });
    else await f.call('POST /api/staff/person/leave', { personId: max.p.id });
    assert.equal(elsa.p.song.duet, undefined, `${how} : le titre part tel quel`);
    f.sched.commit(sel);
    f.setPending(null);
    assert.deepEqual(plain(inbox(elsa.p)), [how === 'refuse' ? ['duoRefused', { name: 'Max', title: 'Titre' }]
      : ['duoLeft', { name: 'Max', title: 'Titre', sent: false }]], `${how} : un seul avis, ni appel rouvert, ni « personne n’a rejoint »`);
    assert.deepEqual(events.filter(type => type === 'duo.openReopened' || type === 'duo.openExpired'), [], how);
  }
  const f = harness();
  f.rememberBattleSongs(plain(CATALOG));
  const elsa = person(f, '1', 'Elsa'), nina = person(f, '4', 'Nina');
  const guestOf = () => plain(f.view('4', [nina.p.id]).tablePeople.find(row => row.id === nina.p.id).guestDuos
    .map(duo => [duo.fromName, duo.reopens ?? null]));
  await f.call('POST /api/table/duet', { ...elsa.body, partnerId: nina.p.id, song: song(2, 'Deux') });
  await f.call('POST /api/table/duet/answer', { ...nina.body, entryId: elsa.p.song.entryId, accept: true });
  assert.deepEqual(guestOf(), [['Elsa', null]], 'soirée ordinaire : Elsa le chanterait en solo');
  f.settings.duoOnly = true;
  f.sched.version++;
  assert.deepEqual(guestOf(), [['Elsa', true]], '« Duos uniquement », titre du catalogue : l’appel se rouvrirait');
  const sel = f.sched.select({ stageFree: true, sending: true });
  assert.deepEqual(plain(sel.ids), [elsa.p.id, nina.p.id]);
  f.setPending({ sel, cancelled: false, before: new Set(), at: Date.now(), attempts: 1, retryAt: null });
  assert.deepEqual(guestOf(), [['Elsa', null]], 'en route vers KaraFun : plus d’appel rouvert');
});

// Relecture (passe 12) : seul le titre en route vers KaraFun est figé. En
// « Duos uniquement », un refus sur un autre titre pendant cet envoi rouvre
// son appel ; l'invitée d'un duo né d'un appel ne se retire pas du titre en
// route (« Réessaie dans un instant »), qui garde son duo, sans appel rouvert.
test('serveur : pendant un envoi, un refus sur un autre titre rouvre son appel ; l’invitée d’un duo né d’un appel en route ne s’en retire pas', async () => {
  const f = harness();
  f.rememberBattleSongs(plain(CATALOG));
  const nina = person(f, '4', 'Nina'), elsa = person(f, '1', 'Elsa'), max = person(f, '3', 'Max');
  await f.call('POST /api/table/song', { ...nina.body, song: song(3, 'Trois') });
  f.settings.duoOnly = true;
  f.sched.version++;
  const events = [];
  const journal = f.sched.onEvent;
  f.sched.onEvent = (type, fields) => { events.push(type); journal?.(type, fields); };
  const sel = f.sched.select({ stageFree: true, sending: true });
  assert.deepEqual(plain(sel.ids), [nina.p.id], 'le titre de Nina part');
  f.setPending({ sel, cancelled: false, before: new Set(), at: Date.now(), attempts: 1, retryAt: null });
  await f.call('POST /api/table/duet', { ...elsa.body, partnerId: max.p.id, song: song(1, 'Titre') });
  await f.call('POST /api/table/duet/answer', { ...max.body, entryId: elsa.p.song.entryId, accept: false });
  assert.equal(elsa.p.song.duet?.state, 'open', 'le titre d’Elsa n’est pas en route : son appel se rouvre');
  assert.deepEqual(plain(elsa.p.song.duet.excludedIds), [max.p.id]);
  assert.deepEqual(events.filter(type => type === 'duo.openReopened'), ['duo.openReopened']);
  const g = harness();
  g.rememberBattleSongs(plain(CATALOG));
  const lea = person(g, '1', 'Léa'), zoe = person(g, '3', 'Zoé');
  await g.call('POST /api/table/duet/open', { ...lea.body, song: song(2, 'Deux') });
  const entryId = lea.p.song.entryId;
  await g.call('POST /api/table/duet/join', { ...zoe.body, ownerId: lea.p.id, entryId, level: 2 });
  await g.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: zoe.p.id, accept: true });
  const duoSel = g.sched.select({ stageFree: true, sending: true });
  assert.deepEqual(plain(duoSel.ids), [lea.p.id, zoe.p.id], 'le duo né d’un appel part');
  g.setPending({ sel: duoSel, cancelled: false, before: new Set(), at: Date.now(), attempts: 1, retryAt: null });
  const kept = plain(lea.p.song.duet);
  await assert.rejects(g.call('POST /api/table/duet/leave', { ...zoe.body, ownerId: lea.p.id, entryId }),
    { message: 'Ce titre est en cours d’envoi à KaraFun. Réessaie dans un instant.' });
  assert.deepEqual(plain(lea.p.song.duet), kept, 'le duo tient');
  assert.equal(kept.state, 'accepted');
  assert.equal(kept.partnerId, zoe.p.id);
});

test('critère 6 par le serveur : après un redémarrage, le bandeau et les candidatures sont toujours là, et l’auteur choisit', async () => {
  const { f, lea, max, zoe } = serverNight();
  await f.call('POST /api/table/duet/open', { ...lea.body, song: song(1, 'Titre') });
  const entryId = lea.p.song.entryId;
  await f.call('POST /api/table/duet/join', { ...zoe.body, ownerId: lea.p.id, entryId, level: 2 });
  const banner = plain(f.view('3', [max.p.id]).openDuets);
  assert.deepEqual(banner.map(row => [row.entryId, row.level ?? null, row.applicants]), [[entryId, null, 1]]);
  // Sauvegarde puis reprise dans un nouveau serveur, comme main() au démarrage.
  const snapshot = plain(snapshotNight({ scheduler: f.sched, access: f.access, settings: f.settings }));
  const g = harness();
  restoreNight(snapshot, { scheduler: g.sched, access: g.access, settings: g.settings });
  assert.deepEqual(plain(g.view('3', [max.p.id]).openDuets), banner, 'Max voit toujours le bandeau');
  assert.deepEqual(plain(g.view('1', [lea.p.id]).openDuets), [], 'Léa toujours pas');
  assert.deepEqual(plain(g.staffState().openDuets.map(row => [row.ownerName, row.entryId])), [['Léa', entryId]], 'le bar aussi');
  assert.deepEqual(plain(g.view('1', [lea.p.id]).tablePeople.find(row => row.id === lea.p.id).joinRequests.map(row => [row.fromName, row.level])),
    [['Zoé', 2]], 'la candidature de Zoé attend le choix de Léa');
  assert.deepEqual(plain(await g.call('POST /api/table/duet/open/accept', { ...max.body, ownerId: lea.p.id, entryId })), { ok: true, applied: true });
  await g.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: max.p.id, accept: true });
  assert.deepEqual(plain(g.sched.people.get(lea.p.id).song.duet), { partnerId: max.p.id, state: 'accepted', call: {} });
  assert.deepEqual(plain(g.view('3', [max.p.id]).tablePeople.find(row => row.id === max.p.id).guestDuos.map(duo => [duo.fromName, duo.reopens ?? null])),
    [['Léa', true]], 'duo né d’un appel : s’en retirer le rouvre');
  assert.deepEqual(plain(inbox(g.sched.people.get(zoe.p.id))), [], 'Zoé, pas choisie : aucun avis');
  await assert.rejects(g.call('POST /api/table/duet/open/accept', { ...zoe.body, ownerId: lea.p.id, entryId }),
    { message: 'Quelqu’un a déjà rejoint ce duo.' });
});

const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
async function until(check, what, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(`attente trop longue : ${what}`);
}

test('faux KaraFun : sans volontaire, le titre part en solo dans KaraFun et la demande expire à l’accusé', async t => {
  const { f, lea, max } = serverNight();
  const fake = await startFakeKaraFun({ port: await freePort(), code: '123456', songSeconds: 60, autoplay: false });
  t.after(() => fake.close());
  f.setFake(fake);
  f.connectKaraFun('123456');
  t.after(() => { f.settings.auto = false; f.getBridge()?.disconnect(); });
  await until(() => f.getBridge()?.ready, 'connexion au faux KaraFun');
  const events = [];
  const journal = f.sched.onEvent;
  f.sched.onEvent = (type, fields) => { events.push([type, fields]); journal?.(type, fields); };
  await f.call('POST /api/table/duet/open', { ...lea.body, song: song(70000, 'Toxic') });
  const entryId = lea.p.song.entryId;
  assert.equal(f.view('3', [max.p.id]).openDuets.length, 1, 'Max voit le bandeau');
  f.settings.auto = true;
  f.sync();
  await until(() => !f.getPending() && f.tracked().some(tr => tr.sel.song.entryId === entryId), 'accusé de KaraFun');
  assert.deepEqual(fake.state().queue.map(item => [item.songId, item.singer]), [[70000, 'Léa · Table 1']],
    'KaraFun reçoit le titre au nom de Léa seule');
  assert.deepEqual(plain(inbox(lea.p)), [['openUnanswered', { title: 'Toxic' }]], 'Léa est prévenue');
  assert.deepEqual(plain(f.view('3', [max.p.id]).openDuets), [], 'le bandeau disparaît partout');
  assert.equal(f.tracked().find(tr => tr.sel.song.entryId === entryId).sel.ids.length, 1);
  assert.deepEqual(events.filter(([type]) => type === 'duo.openExpired').map(([, fields]) => plain(fields)), [{ ownerId: lea.p.id, entryId }]);
  await assert.rejects(f.call('POST /api/table/duet/open/accept', { ...max.body, ownerId: lea.p.id, entryId }),
    { message: 'Cette demande de duo n’est plus ouverte.' });
});

// Demande 3 du 6 décembre 2026 : le duo du prochain passage partait dans
// KaraFun peu après le début de la chanson en cours, avant toute réponse.
// Pendant cette chanson, son envoi attend la réponse, au plus tard 30 s avant
// sa fin estimée : durée des chansons de démo (--song-seconds) moins sa
// position, plus l'écart de 10 s entre deux titres. Le délai d'envoi est mis
// à zéro pour ne mesurer que cette retenue ; le faux KaraFun joue 10 min.
async function liveNight(t, songSeconds) {
  const night = serverNight(['--song-seconds', String(songSeconds)]);
  const { f } = night;
  const fake = await startFakeKaraFun({ port: await freePort(), code: '123456', songSeconds: 600, autoplay: true });
  t.after(() => fake.close());
  f.setFake(fake);
  f.connectKaraFun('123456');
  t.after(() => { f.settings.auto = false; f.getBridge()?.disconnect(); });
  await until(() => f.getBridge()?.ready, 'connexion au faux KaraFun');
  f.settings.pushDelaySec = 0;
  return { ...night, fake, singers: () => fake.state().queue.map(item => item.singer) };
}

test('faux KaraFun : pendant la chanson en cours, l’envoi du duo ouvert suivant attend le choix de son auteur, puis part en duo', async t => {
  const { f, lea, max, zoe, singers } = await liveNight(t, 600);
  f.sched.chooseSong(max.p, song(70001, 'Les lacs du Connemara'));
  await f.call('POST /api/table/duet/open', { ...lea.body, song: song(70000, 'Toxic') });
  const entryId = lea.p.song.entryId;
  f.settings.auto = true;
  f.sync();
  await until(() => f.sched.reservedNext?.personId === lea.p.id, 'Max sur scène, Léa annoncée');
  // gstack-timing-ok: aucune attente d'un minuteur ; quatre relevés de sync() espacés de 25 ms laissent l'envoi partir s'il n'était pas retenu (délai d'envoi nul).
  const settle = async () => { for (let i = 0; i < 4; i++) { f.sync(); await new Promise(resolve => setTimeout(resolve, 25)); } };
  await settle();
  assert.equal(f.getPending(), null, 'rien en route vers KaraFun');
  assert.deepEqual(singers(), ['Max · Table 3'], 'sans retenue, Léa partirait aussitôt (délai d’envoi nul)');
  assert.deepEqual(plain(f.view('Comptoir', [zoe.p.id]).openDuets.map(row => row.entryId)), [entryId], 'Zoé peut encore postuler');
  await f.call('POST /api/table/duet/join', { ...zoe.body, ownerId: lea.p.id, entryId, level: 3 });
  await settle();
  assert.deepEqual(singers(), ['Max · Table 3'], 'une candidature attend le choix de Léa');
  assert.equal(lea.p.song.duet.state, 'open');
  await f.call('POST /api/table/duet/join/answer', { ...lea.body, entryId, fromId: zoe.p.id, accept: true });
  await until(() => singers().length === 2, 'duo envoyé à KaraFun');
  assert.match(singers()[1], /^Léa & Zoé/);
  assert.deepEqual(plain(inbox(lea.p)), [], 'ni expiration ni choix d’office');
});

test('faux KaraFun : à 30 s de la fin estimée, le duo ouvert part avec le candidat qui connaît le mieux la chanson', async t => {
  const { f, lea, max, zoe, singers } = await liveNight(t, 15);
  const bob = person(f, '4', 'Bob');
  f.sched.chooseSong(max.p, song(70001, 'Les lacs du Connemara'));
  await f.call('POST /api/table/duet/open', { ...lea.body, song: song(70000, 'Toxic') });
  const entryId = lea.p.song.entryId;
  await f.call('POST /api/table/duet/join', { ...zoe.body, ownerId: lea.p.id, entryId, level: 2 });
  await f.call('POST /api/table/duet/join', { ...bob.body, ownerId: lea.p.id, entryId, level: 3 });
  f.settings.auto = true;
  f.sync();
  await until(() => singers().length === 2, 'les deux titres dans KaraFun');
  assert.equal(singers()[0], 'Max · Table 3');
  assert.match(singers()[1], /^Léa & Bob/, 'Bob connaît la chanson « beaucoup »');
  assert.deepEqual(plain(inbox(lea.p)), [['openAutoChosen', { name: 'Bob', title: 'Toxic', level: 3 }]]);
  assert.deepEqual(plain(inbox(zoe.p)), [], 'Zoé, pas choisie : aucun avis');
});

// Relecture (passe 8) : sur un titre dont la durée est inconnue (ajouté au
// bar, Battle), la fin estimée glissait avec l'horloge (maintenant plus un
// demi-titre) : la retenue ne finissait jamais, la file s'arrêtait. Elle cesse
// désormais 30 s avant la fin d'un titre moyen compté depuis le début de la
// chanson en cours, sans l'écart entre deux titres (revue transversale : avec
// un écart de 30 s, l'envoi partait scène vide). Chaque réponse la lève aussitôt.
test('retenue du duo annoncé : chaque réponse la lève ; titre sans durée connue, elle cesse 30 s avant la fin d’un titre moyen ; scène libre, aucune', () => {
  const start = Date.UTC(2026, 11, 6, 21);
  const current = { songId: 424242, title: 'Ajouté au bar', singer: 'Bar' };
  const deadline = start + 240 * 1000 - 30000;
  const kinds = {
    'appel sans candidat': {
      make: ({ f, lea }) => f.sched.openDuet(lea, { song: song(1, 'Titre') }),
      actions: { 'fermé': ({ f, lea }, entry) => f.sched.closeOpenDuet(lea, entry.entryId) },
    },
    'appel avec candidat': {
      make: ({ f, lea, zoe }) => {
        const entry = f.sched.openDuet(lea, { song: song(1, 'Titre') });
        f.sched.requestDuetJoin(zoe, lea.id, entry.entryId, 3);
        return entry;
      },
      actions: {
        'choisi': ({ f, lea, zoe }, entry) => f.sched.answerDuetJoin(lea, entry.entryId, zoe.id, true),
        'fermé': ({ f, lea }, entry) => f.sched.closeOpenDuet(lea, entry.entryId),
      },
    },
    'invitation': {
      make: ({ f, lea, max }) => f.sched.inviteDuet(lea, max.id, song(1, 'Titre')),
      actions: {
        'acceptée': ({ f, max }, entry) => f.sched.answerDuet(max, true, entry.entryId),
        'refusée': ({ f, max }, entry) => f.sched.answerDuet(max, false, entry.entryId),
        'annulée': ({ f, lea }, entry) => f.sched.cancelDuet(lea, entry.entryId),
      },
    },
    '« Duo ? »': {
      make: ({ f, lea, zoe }) => {
        f.sched.chooseSong(lea, song(1, 'Titre'));
        f.sched.requestDuetJoin(zoe, lea.id, lea.song.entryId);
        return lea.song;
      },
      actions: {
        'acceptée': ({ f, lea, zoe }, entry) => f.sched.answerDuetJoin(lea, entry.entryId, zoe.id, true),
        'refusée': ({ f, lea, zoe }, entry) => f.sched.answerDuetJoin(lea, entry.entryId, zoe.id, false),
      },
    },
  };
  for (const [kind, { make, actions }] of Object.entries(kinds)) {
    for (const action of ['échéance', ...Object.keys(actions)]) {
      const f = harness();
      f.sched.opts.defaultSlotSec = 240;
      f.sched.opts.defaultSongGapSec = 20;
      f.setBridge({ status: { state: 'playing' } });
      f.setCurSince(start);
      const who = name => f.sched.join({ tableId: { Léa: '1', Max: '3', Zoé: 'Comptoir' }[name], name, headcount: 2 });
      const night = { f, lea: who('Léa'), max: who('Max'), zoe: who('Zoé') };
      const entry = make(night);
      assert.deepEqual(plain(f.sched.reserveNext().ids), [night.lea.id], kind);
      const label = `${kind}, ${action}`;
      assert.equal(f.duoAnswerHold(current, [], start + 1000), true, `${label} : l’envoi attend pendant la chanson`);
      assert.equal(f.duoAnswerHold(current, [{ queueId: 9 }], start + 1000), false, `${label} : déjà un titre derrière`);
      if (action === 'échéance') {
        assert.equal(f.duoAnswerHold(current, [], deadline - 1000), true, `${label} : encore retenu`);
        assert.equal(f.duoAnswerHold(current, [], deadline + 1000), false, `${label} : 30 s avant la fin d’un titre moyen, il part`);
        assert.equal(f.duoAnswerHold(null, [], start + 1000), false, `${label} : scène libre, aucune retenue`);
      } else {
        actions[action](night, entry);
        assert.equal(f.duoAnswerHold(current, [], start + 1000), false, `${label} : la réponse lève la retenue`);
      }
    }
  }
});

// Relecture (passe 9) : la retenue n'était essayée que sur des titres sans
// durée connue. Titre de durée sûre (catalogue) : elle tient jusqu'à 30 s
// avant sa fin, qu'il dure plus ou moins qu'un titre moyen.
test('retenue du duo annoncé : titre de durée connue, elle cesse 30 s avant sa fin, plus longue ou plus courte qu’un titre moyen', () => {
  const start = Date.UTC(2026, 11, 6, 21);
  for (const durationSec of [300, 180]) {
    const f = harness();
    f.sched.opts.defaultSlotSec = 240;
    f.sched.opts.defaultSongGapSec = 20;
    f.setBridge({ status: { state: 'playing' } });
    f.setCurSince(start);
    f.rememberBattleSongs([{ songId: 4242, title: 'Connu', artist: 'Artiste', duration: durationSec }]);
    const current = { queueId: 7, songId: 4242, title: 'Connu', singer: 'Max' };
    f.tracked().push({ queueId: 7, sel: { ids: [], song: { songId: 4242, title: 'Connu' } }, startedAt: start });
    const lea = f.sched.join({ tableId: '1', name: 'Léa', headcount: 2 });
    f.sched.openDuet(lea, { song: song(1, 'Titre') });
    assert.deepEqual(plain(f.sched.reserveNext().ids), [lea.id]);
    const deadline = start + durationSec * 1000 - 30000;
    assert.equal(f.duoAnswerHold(current, [], deadline - 1000), true, `${durationSec} s : encore retenu`);
    assert.equal(f.duoAnswerHold(current, [], deadline + 1000), false, `${durationSec} s : 30 s avant la fin du titre, il part`);
  }
});

// Relecture (passe 7, équipe rouge) : « Qui veut chanter en duo avec moi ? »
// et l'invitation en duo ajoutaient un titre du catalogue déjà envoyé à
// KaraFun pour cette personne, ce que « Ajouter à sa liste » refuse : le
// titre chargé revenu de KaraFun (« Pas prêt », priorité, fermeture), sa
// liste le contenait deux fois.
test('duo ouvert ou invitation sur un titre déjà envoyé à KaraFun pour soi : refusé comme un ajout', async () => {
  const f = harness();
  f.rememberBattleSongs(plain(CATALOG));
  const ines = person(f, '1', 'Inès'), max = person(f, '3', 'Max');
  await f.call('POST /api/table/song', { ...ines.body, song: song(1, 'Titre') });
  const sel = f.sched.select(); f.sched.commit(sel);
  f.tracked().push({ queueId: 1, sel, startedAt: null, addedAt: Date.now() });
  const refused = { code: 'ALREADY_IN_KARAFUN' };
  await assert.rejects(f.call('POST /api/table/song', { ...ines.body, song: song(1, 'Titre') }), refused, 'ajout : déjà refusé');
  await assert.rejects(f.call('POST /api/table/duet/open', { ...ines.body, song: song(1, 'Titre') }), refused, 'duo ouvert');
  await assert.rejects(f.call('POST /api/table/duet', { ...ines.body, partnerId: max.p.id, song: song(1, 'Titre') }), refused,
    'invitation depuis la table');
  await assert.rejects(f.handlers['POST /api/duet']({}, {}, { partnerId: max.p.id, song: song(1, 'Titre') }, ines.p), refused,
    'invitation depuis la page personnelle');
  assert.deepEqual(f.sched.songsOf(ines.p), [], 'rien n’est ajouté');
  // Un autre titre du catalogue reste possible.
  await f.call('POST /api/table/duet/open', { ...ines.body, song: song(2, 'Deux') });
  assert.equal(ines.p.song.duet.state, 'open');
});

// Relecture (passe 10) : l'essai du choix d'office (la file prendrait-elle ce
// duo d'elle-même ?) ne valait que dans le cas simple. Une table par
// personne, des titres de durée connue ; `play` envoie le passage suivant et
// le termine sur scène.
function room(cast, opts = {}) {
  const s = new Scheduler(opts);
  const P = Object.fromEntries(cast.map((name, i) => [name, s.join({ tableId: `T${i + 1}`, name, headcount: 2 })]));
  let id = 0;
  const add = (p, n = 1) => {
    for (let k = 0; k < n; k++) { id++; s.chooseSong(p, { ...song(id, `${p.name} ${id}`), duration: 200 }, 'append'); }
  };
  const play = () => {
    const sel = s.select({ sending: true });
    s.commit(sel); s.recordStage(sel); s.songEnded(sel.ids); s.endStage(sel);
    return sel;
  };
  return { s, P, add, play, who: sel => sel?.ids.map(pid => s.people.get(pid).name).join(' & ') };
}

// Avec « Je suis là » obligatoire, l'essai ne mettait en lice que les
// personnes confirmées : le duo y était seul et prenait n'importe quel
// candidat, même celle qui venait de chanter, alors que le choix de l'auteur
// repassait par les règles de la file (annonce sans la présence).
test('choix d’office, « Je suis là » obligatoire : pas un candidat qui vient de chanter devant ceux qui attendent', () => {
  const build = () => {
    const r = room(['Bea', 'Ana', 'Cléo', 'Dan', 'Eva']);
    const { s, P, add } = r;
    for (const name of ['Bea', 'Ana', 'Cléo', 'Dan', 'Eva']) add(P[name]);
    const first = s.select({ sending: true });
    s.commit(first); s.recordStage(first);
    assert.deepEqual(first.ids, [P.Bea.id], 'Bea sur scène');
    s.opts.requirePresence = true;
    s.reservePresenceNext([P.Bea.id]);
    assert.equal(s.reservedNext?.personId, P.Ana.id, 'Ana annoncée');
    s.confirm(P.Ana);
    return { ...r, call: s.openDuet(P.Ana, { entryId: P.Ana.song.entryId }) };
  };
  {
    const { s, P, call, who } = build();
    s.requestDuetJoin(P.Bea, P.Ana.id, call.entryId, 3);
    assert.equal(who(s.select({ sending: true })), 'Ana', 'Bea vient de chanter : Ana chante seule');
    assert.equal(call.duet.state, 'open', 'l’appel reste ouvert jusqu’à l’accusé de KaraFun');
    assert.deepEqual(inbox(P.Bea), [], 'personne n’est prévenu à l’envoi');
  }
  {
    const { s, P, call, who } = build();
    s.requestDuetJoin(P.Bea, P.Ana.id, call.entryId, 3);
    s.requestDuetJoin(P.Cléo, P.Ana.id, call.entryId, 1);
    assert.equal(who(s.select({ sending: true })), 'Ana & Cléo', 'Cléo attend son premier passage : elle est prise');
    assert.equal(s.reservedNext?.personId, P.Ana.id, 'l’annonce d’Ana tient');
  }
});

// Une ligne de l'ordre fixé que le bar n'a pas placée (gardée devant son
// geste) ne garde sa place qu'avec une invitée qui peut la suivre
// (_guestJoined) : le choix d'office la traitait comme une ligne placée par
// le bar et prenait un candidat déjà passé dans le tour. La ligne placée par
// le bar, elle, garde sa place avec tout candidat reposé, sous le plafond.
test('choix d’office, ordre fixé : une ligne gardée devant un geste du bar ne prend pas un candidat déjà passé dans le tour', () => {
  const cast = ['Gus', 'Xavier', 'Yan', 'Zoé', 'Olivia', 'Hugo', 'Inès', 'Jules'];
  const build = (moved, to) => {
    const night = regulars(cast, { then: ['Gus', 'Xavier', 'Yan', 'Zoé'] });
    const { s, P } = night;
    s.staffMove(P[moved].id, to);
    s.recordManualChange({ kind: 'move', personId: P[moved].id, name: moved, from: 0, to: to + 1, before: null, native: null });
    return night;
  };
  const open = ({ s, P }) => s.openDuet(P.Olivia, { entryId: P.Olivia.song.entryId });
  // Inès placée juste derrière Olivia : la ligne d'Olivia est gardée devant
  // ce geste, sans être placée par le bar.
  {
    const night = build('Inès', 1);
    const { s, P, who } = night;
    assert.deepEqual(plain(s.manualOrder), [P.Olivia.id, P.Inès.id]);
    assert.equal(who(s.reserveNext()), 'Olivia');
    const call = open(night);
    s.requestDuetJoin(P.Gus, P.Olivia.id, call.entryId, 3);
    assert.equal(who(s.select({ sending: true })), 'Olivia', 'Gus a déjà chanté dans ce tour : Olivia chante seule');
    assert.equal(call.duet.state, 'open');
  }
  {
    const night = build('Inès', 1);
    const { s, P, who } = night;
    s.reserveNext();
    const call = open(night);
    s.requestDuetJoin(P.Gus, P.Olivia.id, call.entryId, 3);
    s.requestDuetJoin(P.Hugo, P.Olivia.id, call.entryId, 1);
    assert.equal(who(s.select({ sending: true })), 'Olivia & Hugo', 'Hugo attend encore son tour : il est pris');
    assert.equal(s.reservedNext?.personId, P.Olivia.id, 'l’annonce d’Olivia tient');
  }
  // Olivia placée par le bar (derrière Hugo, qui part d'abord) : sa ligne
  // garde sa place avec Gus, reposé et sous le plafond du tour.
  {
    const night = build('Olivia', 1);
    const { s, P, who } = night;
    assert.equal(who(s.select({ sending: true })), 'Hugo');
    s.commit(s.select({ sending: true }));
    assert.equal(who(s.reserveNext()), 'Olivia');
    const call = open(night);
    s.requestDuetJoin(P.Gus, P.Olivia.id, call.entryId, 3);
    s.requestDuetJoin(P.Inès, P.Olivia.id, call.entryId, 1);
    assert.equal(who(s.select({ sending: true })), 'Olivia & Gus', 'ligne placée par le bar : le meilleur niveau reposé est pris');
  }
});

// Scène libre et aucune annonce : la ligne placée par le bar partait par
// l'essai, où l'ordre fixé la rend avant toute règle, et prenait un candidat
// qui venait de chanter.
test('choix d’office, ligne placée par le bar envoyée scène libre sans annonce : pas un candidat qui vient de chanter', () => {
  const build = () => {
    const r = room(['Bea', 'Cléo', 'Dan', 'Eva', 'Ana']);
    const { s, P, add, play } = r;
    for (const name of ['Bea', 'Cléo', 'Dan', 'Eva', 'Ana']) add(P[name]);
    assert.deepEqual(play().ids, [P.Bea.id]);
    s.staffMove(P.Ana.id, 1);
    s.recordManualChange({ kind: 'move', personId: P.Ana.id, name: 'Ana', from: 4, to: 2, before: null, native: null });
    assert.deepEqual(play().ids, [P.Cléo.id]);
    assert.equal(s.reservedNext, null, 'aucune annonce');
    return { ...r, call: s.openDuet(P.Ana, { entryId: P.Ana.song.entryId }) };
  };
  {
    const { s, P, call, who } = build();
    s.requestDuetJoin(P.Bea, P.Ana.id, call.entryId, 3);
    assert.equal(who(s.select({ stageFree: true, sending: true })), 'Ana', 'Bea a chanté il y a un passage : Ana chante seule');
    assert.equal(call.duet.state, 'open');
  }
  {
    const { s, P, call, who } = build();
    s.requestDuetJoin(P.Bea, P.Ana.id, call.entryId, 3);
    s.requestDuetJoin(P.Eva, P.Ana.id, call.entryId, 1);
    assert.equal(who(s.select({ stageFree: true, sending: true })), 'Ana & Eva', 'Eva n’a pas encore chanté : elle est prise');
    assert.equal(s.reservedNext?.personId, P.Ana.id, 'le duo devient le passage annoncé');
  }
});

// Quand la file ne prendrait pas d'elle-même le solo de l'auteur annoncé
// (une arrivée depuis l'annonce, un plan Timefold que le duo d'essai faisait
// perdre), l'essai refusait tous les candidats : l'auteur chantait seul à la
// même place et apprenait qu'aucun candidat ne pouvait chanter.
test('choix d’office : une arrivée depuis l’annonce ou un plan adopté ne font pas refuser un candidat qui peut chanter', t => {
  // Arrivée : Ana, Cléo, Dan et Eva ont chanté leur premier titre ; Ana est
  // annoncée pour son deuxième ; Bea, jamais montée sur scène, postule ; Nils
  // ajoute son premier titre avant l'envoi.
  {
    const { s, P, add, play, who } = room(['Ana', 'Bea', 'Cléo', 'Dan', 'Eva']);
    for (const name of ['Ana', 'Cléo', 'Dan', 'Eva']) add(P[name], 2);
    for (let k = 0; k < 4; k++) play();
    assert.equal(who(s.reserveNext()), 'Ana');
    const call = s.openDuet(P.Ana, { entryId: P.Ana.song.entryId });
    s.requestDuetJoin(P.Bea, P.Ana.id, call.entryId, 3);
    const nils = s.join({ tableId: 'T6', name: 'Nils', headcount: 2 });
    add(nils);
    assert.equal(who(s.select({ sending: true })), 'Ana & Bea', 'Bea est prise malgré l’arrivée de Nils');
    assert.equal(s.reservedNext?.personId, P.Ana.id, 'l’annonce d’Ana tient');
  }
  // Plan adopté (« Tables à tour de rôle ») qui place Ana devant Cléo,
  // arrivée avant elle : Ana est annoncée avec le plan ; Bea, jamais montée
  // sur scène, postule. Modes par tours : la file d'attente n'a pas de plan.
  classicRotation(t);
  {
    const { s, P, add, who } = room(['Cléo', 'Dan', 'Ana', 'Bea'], { tableRotation: true });
    for (const name of ['Cléo', 'Dan', 'Ana']) add(P[name]);
    s.solverPlan = { version: s.version, fingerprint: s.solverContextFingerprint(), source: 'timefold',
      ranks: new Map(['Ana', 'Cléo', 'Dan'].map((name, i) => [P[name].song.entryId, i])) };
    assert.equal(who(s.reserveNext()), 'Ana', 'Ana annoncée avec le plan');
    const call = s.openDuet(P.Ana, { entryId: P.Ana.song.entryId });
    s.requestDuetJoin(P.Bea, P.Ana.id, call.entryId, 3);
    assert.equal(who(s.select({ sending: true })), 'Ana & Bea', 'Bea est prise avec le plan');
  }
});

// Relecture (passe 3 des duos, essais) : le titre revenu de KaraFun en tête
// garde sa place pour le choix d'office, comme une priorité du bar.
test('choix d’office : un titre revenu de KaraFun en tête prend un candidat reposé, sous le plafond du tour', () => {
  const cast = ['Gus', 'Xavier', 'Yan', 'Zoé', 'Olivia', 'Hugo', 'Inès', 'Jules'];
  const { s, P, who } = regulars(cast, { then: ['Gus', 'Xavier', 'Yan', 'Zoé'] });
  assert.equal(who(s.reserveNext()), 'Olivia');
  s.reservedNext = { ...s.reservedNext, pulledBack: Date.now() };
  const call = s.openDuet(P.Olivia, { entryId: P.Olivia.song.entryId });
  s.requestDuetJoin(P.Gus, P.Olivia.id, call.entryId, 3);
  assert.equal(who(s.select({ sending: true })), 'Olivia & Gus');
  assert.equal(s.reservedNext?.personId, P.Olivia.id);
});

// Relecture (passe 11) : hors de l'essai du choix d'office (ligne placée par
// le bar envoyée sans annonce, annonce que la file ne prendrait plus
// d'elle-même), une candidate attendue par le duo repoussé (« Pas prêt »)
// d'un autre titre était prise, et rechantait avec lui deux passages plus
// tard. Un passage annoncé que le bar garde la prend, comme _pick et comme
// le choix de son auteur.
test('choix d’office : pas une candidate qu’attend le duo repoussé d’un autre, sauf sur un passage que le bar garde annoncé', () => {
  const barLine = () => {
    const r = room(['Bea', 'Cléo', 'Dan', 'Eva', 'Ana']);
    const { s, P, add, play } = r;
    for (const name of ['Bea', 'Cléo', 'Ana']) add(P[name]);
    const inv = s.inviteDuet(P.Dan, P.Eva.id, { ...song(99, 'Duo'), duration: 200 });
    s.answerDuet(P.Eva, true, inv.entryId);
    assert.deepEqual(play().ids, [P.Bea.id]);
    s.staffMove(P.Ana.id, 1);
    s.recordManualChange({ kind: 'move', personId: P.Ana.id, name: 'Ana', from: 4, to: 2, before: null, native: null });
    assert.deepEqual(play().ids, [P.Cléo.id]);
    s.deferPassage(P.Dan.id, s.presenceView().find(line => line.ids[0] === P.Dan.id), 1);
    return r;
  };
  // Ligne placée par le bar, envoyée scène libre sans annonce.
  {
    const { s, P, who } = barLine();
    assert.equal(s.reservedNext, null, 'aucune annonce');
    const call = s.openDuet(P.Ana, { entryId: P.Ana.song.entryId });
    s.requestDuetJoin(P.Eva, P.Ana.id, call.entryId, 3);
    assert.equal(who(s.select({ stageFree: true, sending: true })), 'Ana', 'Eva attend le duo repoussé de Dan : Ana chante seule');
    assert.equal(call.duet.state, 'open');
  }
  // La même ligne annoncée : le bar garde son annonce.
  {
    const { s, P, who } = barLine();
    assert.equal(who(s.reserveNext()), 'Ana');
    const call = s.openDuet(P.Ana, { entryId: P.Ana.song.entryId });
    s.requestDuetJoin(P.Eva, P.Ana.id, call.entryId, 3);
    assert.equal(who(s.select({ sending: true })), 'Ana & Eva', 'ligne annoncée que le bar garde : Eva la rejoint');
  }
  // Annonce ordinaire que la file ne prendrait plus d'elle-même (arrivée de
  // Nils depuis l'annonce) : Bea, attendue par le duo repoussé de Dan, n'est
  // pas prise, comme si Ana l'avait choisie (_duetOnAnnounced libère
  // l'annonce, et le report de Dan retient le duo) ; Dan garde sa place.
  {
    const { s, P, add, play, who } = room(['Ana', 'Bea', 'Cléo', 'Dan', 'Eva']);
    for (const name of ['Ana', 'Cléo', 'Eva']) add(P[name], 2);
    add(P.Dan);
    for (let k = 0; k < 4; k++) play();
    const inv = s.inviteDuet(P.Dan, P.Bea.id, { ...song(99, 'Duo'), duration: 200 });
    s.answerDuet(P.Bea, true, inv.entryId);
    s.deferPassage(P.Dan.id, s.presenceView().find(line => line.ids[0] === P.Dan.id), 1);
    assert.equal(who(s.reserveNext()), 'Ana');
    const call = s.openDuet(P.Ana, { entryId: P.Ana.song.entryId });
    s.requestDuetJoin(P.Bea, P.Ana.id, call.entryId, 3);
    add(s.join({ tableId: 'T6', name: 'Nils', headcount: 2 }));
    const leads = [];
    const solo = s._soloLeads;
    s._soloLeads = function (...args) { const lead = solo.apply(this, args); leads.push(lead); return lead; };
    const sel = s.select({ sending: true });
    assert.equal(who(sel), 'Ana', 'Bea attend le duo repoussé de Dan : Ana chante seule');
    assert.deepEqual(leads, [false], 'le solo d’Ana n’est plus la tête de la file');
    assert.equal(call.duet.state, 'open');
    s.commit(sel); s.recordStage(sel); s.songEnded(sel.ids); s.endStage(sel);
    assert.equal(who(s.select({ stageFree: true, sending: true })), 'Dan & Bea', 'Dan garde sa place');
  }
});

// Relecture (passe 11, essais) : le repli, quand la file ne prendrait plus
// d'elle-même le solo de l'auteur, n'avait qu'un essai positif ; ses refus,
// et le classement sans la présence de _soloLeads, n'étaient pas tenus.
test('choix d’office, solo que la file ne prendrait plus : ni un candidat qui vient de chanter, ni un déjà passé dans le tour', () => {
  const { s, P, add, play, who } = room(['Cléo', 'Dan', 'Eva', 'Fred', 'Ana']);
  for (const name of ['Cléo', 'Dan', 'Eva', 'Fred', 'Ana']) add(P[name], 3);
  for (let k = 0; k < 9; k++) play(); // Fred vient de chanter ; Cléo a chanté dans ce tour, Ana non
  assert.equal(who(s.reserveNext()), 'Ana');
  const call = s.openDuet(P.Ana, { entryId: P.Ana.song.entryId });
  s.requestDuetJoin(P.Fred, P.Ana.id, call.entryId, 3);
  s.requestDuetJoin(P.Cléo, P.Ana.id, call.entryId, 3);
  add(s.join({ tableId: 'T6', name: 'Nils', headcount: 2 }));
  assert.equal(who(s.select({ sending: true })), 'Ana');
  assert.equal(call.duet.state, 'open');
});

test('choix d’office, « Je suis là » obligatoire : une arrivée depuis l’annonce ne fait pas refuser un candidat reposé', () => {
  const { s, P, add, play, who } = room(['Ana', 'Bea', 'Cléo', 'Dan', 'Eva']);
  for (const name of ['Ana', 'Cléo', 'Dan', 'Eva']) add(P[name], 2);
  for (let k = 0; k < 4; k++) play();
  s.opts.requirePresence = true;
  s.reservePresenceNext([]);
  s.confirm(P.Ana);
  const call = s.openDuet(P.Ana, { entryId: P.Ana.song.entryId });
  s.requestDuetJoin(P.Bea, P.Ana.id, call.entryId, 3);
  add(s.join({ tableId: 'T6', name: 'Nils', headcount: 2 }));
  assert.equal(who(s.select({ sending: true })), 'Ana & Bea');
});

// Relecture (passe 11, états) : chaque cas du choix d'office sans candidat
// qui convienne part en solo à sa place, l'appel ouvert jusqu'à l'accusé.
test('choix d’office sans candidat qui convienne : le passage part seul à sa place, quel que soit son cas', t => {
  // Scène libre sans annonce : aucune réservation n'est créée.
  {
    const { s, lea, max } = night();
    s.commit(s.select({ stageFree: true, sending: true })); // Max
    const call = s.openDuet(lea, { song: song(1, 'Titre') });
    s.chooseSong(s.join({ tableId: '5', name: 'Tom', headcount: 2 }), song(8, 'Huit'));
    s.requestDuetJoin(max, lea.id, call.entryId, 3);
    const sel = s.select({ stageFree: true, sending: true });
    assert.deepEqual(sel.ids, [lea.id]);
    assert.equal(s.reservedNext, null);
    s.commit(sel);
    assert.deepEqual(plain(inbox(max)), [['joinExpired', { name: 'Léa', title: 'Titre', reason: 'sent', open: true }]]);
  }
  // Priorité du bar : Max, pas assez reposé, n'est pas pris.
  {
    const { s, lea, max } = night();
    s.commit(s.select()); // Max
    const call = s.openDuet(lea, { song: song(1, 'Titre') });
    s.requestDuetJoin(max, lea.id, call.entryId, 3);
    s.appearanceSerial = 10;
    max.lastAppearanceTurn = 8;
    s.staffMove(lea.id, 0);
    assert.deepEqual(s.select({ sending: true }).ids, [lea.id]);
    assert.equal(call.duet.state, 'open');
    assert.equal(s.reservedNext?.byStaff, true);
  }
  const cast = ['Gus', 'Xavier', 'Yan', 'Zoé', 'Olivia', 'Hugo', 'Inès', 'Jules'];
  // Titre revenu de KaraFun en tête : Zoé vient de chanter.
  {
    const { s, P, who } = regulars(cast, { then: ['Gus', 'Xavier', 'Yan', 'Zoé'] });
    s.reserveNext();
    s.reservedNext = { ...s.reservedNext, pulledBack: Date.now() };
    const call = s.openDuet(P.Olivia, { entryId: P.Olivia.song.entryId });
    s.requestDuetJoin(P.Zoé, P.Olivia.id, call.entryId, 3);
    assert.equal(who(s.select({ sending: true })), 'Olivia');
    assert.equal(call.duet.state, 'open');
    assert.equal(s.reservedNext?.personId, P.Olivia.id);
  }
  // Ligne placée par le bar et annoncée : Hugo vient de chanter.
  {
    const { s, P, who } = regulars(cast, { then: ['Gus', 'Xavier', 'Yan', 'Zoé'] });
    s.staffMove(P.Olivia.id, 1);
    s.recordManualChange({ kind: 'move', personId: P.Olivia.id, name: 'Olivia', from: 0, to: 2, before: null, native: null });
    s.commit(s.select({ sending: true })); // Hugo
    assert.equal(who(s.reserveNext()), 'Olivia');
    const call = s.openDuet(P.Olivia, { entryId: P.Olivia.song.entryId });
    s.requestDuetJoin(P.Hugo, P.Olivia.id, call.entryId, 3);
    assert.equal(who(s.select({ sending: true })), 'Olivia');
    assert.equal(call.duet.state, 'open');
  }
  // Annonce faite avec un plan adopté, toujours en place : Eva vient de
  // chanter. Modes par tours : la file d'attente n'a pas de plan.
  classicRotation(t);
  {
    const { s, P, add, play, who } = room(['Cléo', 'Dan', 'Ana', 'Eva'], { tableRotation: true });
    add(P.Eva);
    play(); // Eva
    for (const name of ['Cléo', 'Dan', 'Ana']) add(P[name]);
    s.solverPlan = { version: s.version, fingerprint: s.solverContextFingerprint(), source: 'timefold',
      ranks: new Map(['Ana', 'Cléo', 'Dan'].map((name, i) => [P[name].song.entryId, i])) };
    assert.equal(who(s.reserveNext()), 'Ana');
    const call = s.openDuet(P.Ana, { entryId: P.Ana.song.entryId });
    s.requestDuetJoin(P.Eva, P.Ana.id, call.entryId, 3);
    assert.equal(who(s.select({ sending: true })), 'Ana');
    assert.equal(call.duet.state, 'open');
    assert.ok(s.solverPlan, 'plan gardé');
  }
});

// Ligne gardée devant un geste du bar, envoyée scène libre sans annonce :
// la règle de _guestJoined, et le duo devient le passage annoncé.
test('choix d’office, ligne gardée devant un geste du bar, scène libre sans annonce : Hugo, qui attend, la rejoint ; pas Gus, déjà passé dans le tour', () => {
  const cast = ['Gus', 'Xavier', 'Yan', 'Zoé', 'Olivia', 'Hugo', 'Inès', 'Jules'];
  for (const withHugo of [true, false]) {
    const { s, P, who } = regulars(cast, { then: ['Gus', 'Xavier', 'Yan', 'Zoé'] });
    s.staffMove(P.Inès.id, 1);
    s.recordManualChange({ kind: 'move', personId: P.Inès.id, name: 'Inès', from: 0, to: 2, before: null, native: null });
    const call = s.openDuet(P.Olivia, { entryId: P.Olivia.song.entryId });
    s.requestDuetJoin(P.Gus, P.Olivia.id, call.entryId, 3);
    if (withHugo) s.requestDuetJoin(P.Hugo, P.Olivia.id, call.entryId, 1);
    assert.equal(s.reservedNext, null);
    assert.equal(who(s.select({ stageFree: true, sending: true })), withHugo ? 'Olivia & Hugo' : 'Olivia');
    assert.equal(s.reservedNext?.personId ?? null, withHugo ? P.Olivia.id : null);
    if (!withHugo) assert.equal(call.duet.state, 'open');
  }
});
