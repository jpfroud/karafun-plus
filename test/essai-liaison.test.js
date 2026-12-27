'use strict';
// Preuve automatique de la liaison KaraFun quand Node change (test/essai-liaison.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { ecarts } = require('./essai-liaison');

test('L1 toutes les étapes, en wss:, et le même relevé deux fois de suite', () => {
  const lancer = () => {
    const r = spawnSync(process.execPath, [require.resolve('./essai-liaison')], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const un = lancer(), deux = lancer();
  assert.deepEqual(un.etapes, ['page', 'page HTTP/2', 'liaison', 'commande', 'battement', 'coupure 1006', 'reprise', 'morceaux', 'canal HTTP/2']);
  assert.ok(un.octets.some(vu => /kcpj~v3\+emuping/.test(vu)) && un.octets.some(vu => /chiffrements/.test(vu)), 'demande du canal et premier message TLS');
  assert.ok(un.autorites.length > 50);
  assert.deepEqual(un, deux, 'rien de tiré au hasard dans le relevé');
});

test('L2 le moindre écart demande une personne ; une autorité de plus, non', () => {
  const releve = { octets: ['a'], etapes: ['liaison'], autorites: ['x', 'y'] };
  assert.deepEqual(ecarts(releve, { ...releve, autorites: ['x', 'y', 'z'] }), []);
  assert.match(ecarts(releve, { ...releve, octets: ['b'] })[0], /pas la même chose/);
  assert.match(ecarts(releve, { ...releve, etapes: [] })[0], /étapes/);
  assert.match(ecarts(releve, { ...releve, autorites: ['x'] })[0], /1 autorité/);
});
