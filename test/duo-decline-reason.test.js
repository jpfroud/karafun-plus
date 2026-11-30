'use strict';
// Refus motivé d'une invitation à un duo (plan du 8 novembre, lot B, B1 et B4) :
// la réponse toute faite et le petit mot, nettoyés par `declineWhy`, partent
// chez l'invitant seulement ; le journal ne garde que le code et un booléen,
// la note du bar ne cite jamais le petit mot ; l'invitant est prévenu d'une
// acceptation (`duoAccepted`).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Scheduler } = require('../scheduler');
const { DECLINE_REASONS, DECLINE_TEXT_MAX, declineWhy } = require('../lib/scheduler/common');

const song = (songId, title) => ({ songId, title, artist: 'Artiste' });
const points = text => [...text].length;
const message = value => declineWhy({ message: value }).message;

function pair() {
  const s = new Scheduler();
  const events = [];
  s._event = (type, fields) => events.push([type, fields]);
  const max = s.join({ tableId: '1', name: 'Max', headcount: 2 });
  const lea = s.join({ tableId: '2', name: 'Léa', headcount: 2 });
  const invite = s.inviteDuet(max, lea.id, song(1, 'Toxic'));
  const notes = () => s.log.map(l => l.msg);
  const answered = () => events.filter(([type]) => type === 'duo.answered').map(([, fields]) => fields);
  const refused = () => (max.inbox || []).filter(n => n.kind === 'duoRefused').map(n => n.params);
  return { s, max, lea, invite, notes, answered, refused };
}

test('B1 : trois codes figés dans l’ordre de la page, texte de 80 points de code au plus', () => {
  assert.deepEqual(Object.keys(DECLINE_REASONS), ['unfamiliar', 'tooHard', 'notNow']);
  assert.deepEqual(Object.values(DECLINE_REASONS), ['Je ne la connais pas bien', 'Trop dur pour moi', 'Pas cette fois, merci !']);
  assert.ok(Object.isFrozen(DECLINE_REASONS));
  assert.equal(DECLINE_TEXT_MAX, 80);
});

test('declineWhy : code connu ou null, texte vide ou fait d’espaces null, jamais d’erreur', () => {
  assert.deepEqual(declineWhy({ reason: 'tooHard', message: '  Une autre fois ?  ' }), { why: 'tooHard', message: 'Une autre fois ?' });
  assert.deepEqual(declineWhy({ reason: 'inconnu' }), { why: null, message: null });
  assert.deepEqual(declineWhy({}), { why: null, message: null });
  assert.deepEqual(declineWhy(), { why: null, message: null });
  assert.deepEqual(declineWhy(null), { why: null, message: null });
  for (const empty of ['', '   ', '\n\t ', ' 　']) assert.equal(message(empty), null, JSON.stringify(empty));
  assert.equal(message('a\u0007b‮c⁦d'), 'abcd', 'contrôle et direction retirés');
});

test('declineWhy, entrées hostiles : clés du prototype, types, taille, graphèmes', () => {
  for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.equal(declineWhy({ reason: key }).why, null, key);
  }
  for (const value of [1, 0, true, {}, [], ['a'], null, undefined, () => 'x', new String('tooHard')]) {
    assert.deepEqual(declineWhy({ reason: value, message: value }), { why: null, message: null }, String(value));
  }
  // Texte de 1 Mo : borné avant tout calcul, puis coupé à 80 points de code.
  const huge = message('é'.repeat(1_000_000));
  assert.equal(points(huge), DECLINE_TEXT_MAX);
  // Émoji de plusieurs points de code (liant U+200D) à cheval sur le 80e : coupé avant lui.
  const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
  const cut = message('a'.repeat(78) + family);
  assert.equal(cut, 'a'.repeat(78), 'la famille ne tient pas entière dans 80 points de code');
  assert.equal(message('a'.repeat(75) + family), 'a'.repeat(75) + family, 'tient en 80 : gardée entière');
  // Seulement des caractères de format, un demi-caractère ou des blancs qui ne sont pas des espaces.
  for (const value of ['​', '⁠­', '\uD800', '\uDC00x'.slice(0, 1), 'ᅟᅠㅤﾠ⠀']) {
    assert.equal(message(value), null, JSON.stringify(value));
  }
  assert.equal(message('x\uD800y'), 'xy', 'demi-caractère isolé retiré');
  // Lettre suivie de 79 signes combinants : NFC compose le premier (« á »), puis 4 gardés.
  assert.equal(message('a' + '́'.repeat(79)), 'á' + '́'.repeat(4));
  // Les blancs deviennent des espaces avant le retrait des caractères de contrôle.
  assert.equal(message('Une\nautre fois'), 'Une autre fois');
  assert.equal(message('Une\r\n\r\nautre\tfois'), 'Une autre fois');
  // NFC : « e » suivi de U+0301 devient « é », un seul point de code.
  assert.equal(message('é'), 'é');
  assert.equal(points(message('é')), 1);
  // Gardés tels quels.
  const persian = 'می‌خواهم';
  assert.equal(message(persian), persian, 'anti-liant U+200C gardé');
  assert.equal(message('❤️'), '❤️', 'sélecteur U+FE0F gardé');
  const scotland = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
  assert.equal(message(scotland), scotland, 'drapeau à étiquettes gardé');
  assert.equal(message('\u{1F44D}'), '\u{1F44D}', 'un émoji seul est un symbole');
  assert.equal(message('́́'), null, 'des signes combinants seuls ne disent rien');
});

test('B3, les quatre cas : message chez l’invitant et note du bar', () => {
  const cases = [
    [{ reason: 'tooHard' }, { name: 'Léa', title: 'Toxic', why: 'tooHard' },
      'Léa décline le duo (« Trop dur pour moi ») : Max chantera en solo'],
    [{ message: 'Une autre fois ?' }, { name: 'Léa', title: 'Toxic', message: 'Une autre fois ?' },
      'Léa décline le duo, avec un petit mot : Max chantera en solo'],
    [{ reason: 'tooHard', message: 'Une autre fois ?' }, { name: 'Léa', title: 'Toxic', why: 'tooHard', message: 'Une autre fois ?' },
      'Léa décline le duo (« Trop dur pour moi »), avec un petit mot : Max chantera en solo'],
    [{ reason: 'inconnu' }, { name: 'Léa', title: 'Toxic' }, 'Léa décline le duo : Max chantera en solo'],
  ];
  for (const [decline, params, note] of cases) {
    const { s, lea, invite, refused, notes } = pair();
    s.answerDuet(lea, false, invite.entryId, decline);
    assert.deepEqual(refused(), [params], JSON.stringify(decline));
    assert.equal(notes().at(-1), note);
    assert.ok(notes().every(text => !text.includes('Une autre fois')), 'la note ne cite jamais le petit mot');
  }
});

test('sans raison (3 arguments ou {}) : params exactement { name, title }, note inchangée', () => {
  for (const decline of [undefined, {}, null]) {
    const { s, lea, invite, refused, notes } = pair();
    if (decline === undefined) s.answerDuet(lea, false, invite.entryId);
    else s.answerDuet(lea, false, invite.entryId, decline);
    assert.deepEqual(refused(), [{ name: 'Léa', title: 'Toxic' }]);
    assert.equal(notes().at(-1), 'Léa décline le duo : Max chantera en solo');
  }
});

test('duo.answered : why, et withMessage seulement quand un petit mot part ; jamais le texte', () => {
  const answers = [[{ reason: 'notNow' }, { why: 'notNow' }], [{ message: 'Bientôt' }, { withMessage: true }],
    [{ reason: 'unfamiliar', message: 'Bientôt' }, { why: 'unfamiliar', withMessage: true }], [{}, {}]];
  for (const [decline, extra] of answers) {
    const { s, max, lea, invite, answered } = pair();
    s.answerDuet(lea, false, invite.entryId, decline);
    assert.deepEqual(answered(), [{ personId: lea.id, entryId: invite.entryId, ownerId: max.id, partnerId: lea.id, accepted: false, ...extra }]);
    assert.ok(!JSON.stringify(answered()).includes('Bientôt'));
  }
});

test('acceptation : duoAccepted { name, title } chez l’invitant, aucun avis chez l’invitée, aucune raison gardée', () => {
  const { s, max, lea, invite, answered } = pair();
  s.answerDuet(lea, true, invite.entryId, { reason: 'tooHard', message: 'ignoré' });
  assert.deepEqual((max.inbox || []).map(n => [n.kind, n.params]), [['duoAccepted', { name: 'Léa', title: 'Toxic' }]]);
  assert.deepEqual(lea.inbox || [], []);
  assert.deepEqual(answered(), [{ personId: lea.id, entryId: invite.entryId, ownerId: max.id, partnerId: lea.id, accepted: true }]);
});

test('invitation absente ou expirée : même erreur qu’avant, raison ou non', () => {
  const { s, lea, invite } = pair();
  s.answerDuet(lea, false, invite.entryId, { reason: 'tooHard' });
  assert.throws(() => s.answerDuet(lea, false, invite.entryId, { reason: 'tooHard' }), { message: 'Pas d\'invitation en cours.' });
});
