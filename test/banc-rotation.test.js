'use strict';
// Banc d'essai de la rotation (test/banc-rotation.js) : soirées fabriquées
// toujours pareilles et rejouables, « Pas prêt » joué, verdict qui ne laisse
// passer aucune perte. Sans Java : le solveur a son propre essai
// (test/timefold-integration.test.js).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const soirees = require('./banc-soirees');
const banc = require('./banc-rotation');

test('les quarante-neuf soirées sont toujours les mêmes, et couvrent tailles, modes et gestes', () => {
  const toutes = Array.from({ length: soirees.NOMBRE }, (_, k) => soirees.fabriquer(k + 1));
  assert.equal(toutes.length, 49);
  const longues = toutes.filter(s => s.resume.duree >= 360);
  assert.equal(longues.length, 14, 'longues soirées');
  assert.deepEqual(soirees.fabriquer(12), toutes[11]);
  const r = toutes.map(s => s.resume);
  assert.deepEqual([Math.min(...r.map(x => x.tables)), Math.max(...r.map(x => x.tables))], [3, 15]);
  assert.deepEqual([Math.min(...r.map(x => x.chanteurs)), Math.max(...r.map(x => x.chanteurs))], [8, 80]);
  for (const s of toutes) assert.equal(s.people.length, s.resume.chanteurs);
  const gestes = new Set(toutes.flatMap(s => s.events.map(e => e.ev)));
  for (const ev of ['duo.invited', 'duo.answered', 'table.left', 'person.left', 'song.removed', 'staff.move', 'staff.undo',
    'person.bonus', 'table.bonus', 'banc.pasPret', 'closing.set', 'settings.changed',
    'person.moved', 'banc.jeSuisLa']) assert.ok(gestes.has(ev), ev);
});

test('une soirée sans Timefold se rejoue pareil, avec ses « Pas prêt »', async () => {
  const sans = banc.lireVersion('sans');
  const a = await banc.jouer('12', sans), b = await banc.jouer('12', sans);
  assert.ok(a.ordre.length > 30);
  assert.ok(a.pasPret > 0, '« Pas prêt » joué');
  assert.equal(a.cout.calcul, 0);
  assert.equal(banc.comparer(a, b).verdict, 'identique');
});

test('« Je suis là » obligatoire et changements de table sont joués, toujours pareil', async () => {
  const sans = banc.lireVersion('sans');
  const a = await banc.jouer('45', sans), b = await banc.jouer('45', sans);
  assert.ok(a.presences.confirmees > 20 && a.presences.passees > 0, JSON.stringify(a.presences));
  assert.equal(a.deplacements, 3);
  assert.equal(banc.comparer(a, b).verdict, 'identique');
  assert.ok(!a.avertissements.some(x => /Je suis là/.test(x)), 'plus d’avertissement : la présence est jouée');
});

test('une seule personne qui perd un titre, ou un équilibre en baisse, suffit à refuser', async () => {
  const a = await banc.jouer('1', banc.lireVersion('sans'));
  const copie = () => { const x = JSON.parse(JSON.stringify(a)); x.ordre.reverse(); return x; };
  assert.equal(banc.comparer(a, copie()).verdict, 'égal');
  const perdu = copie();
  Object.values(perdu.balance.replay.people)[0].turns--;
  assert.equal(banc.comparer(a, perdu).verdict, 'MOINS BIEN');
  const jain = copie();
  jain.balance.replay.jain -= 0.001;
  jain.waits.replay.maxMin -= 5;
  assert.equal(banc.comparer(a, jain).verdict, 'mitigé');
  assert.throws(() => banc.lireVersion('vite'), /inconnue/);
});
