'use strict';
// Essai quotidien de la liaison avec un vrai KaraFun (scripts/mac/essai-liaison.js), joué ici
// contre le faux KaraFun : ce qu'il juge, ses codes de sortie, et le code jamais affiché.
const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { startFakeKaraFun } = require('../fake-karafun');
const { KaraFunBridge } = require('../karafun');
const { essayer, resume } = require('../scripts/mac/essai-liaison');

const test = (name, fn) => nodeTest(name, { timeout: 30000 }, fn);
const CODE = '123456';
const DELAIS = { relier: 3000, commande: 1500, chargement: 300, lecture: 3000 };
const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
async function jouer(t, { code = CODE, avant = () => {}, mac = false } = {}) {
  const kf = await startFakeKaraFun({ port: await freePort(), code: CODE, songSeconds: 60, autoplay: false, mac });
  t.after(() => kf.close());
  avant(kf);
  const lignes = [];
  const resultat = await essayer({ code, bases: [kf.base], journal: ligne => lignes.push(ligne), delais: { ...DELAIS, commande: mac ? 6000 : DELAIS.commande } });
  const texte = `${lignes.join('\n')}\n${resume(resultat)}`;
  assert.ok(!texte.includes(code), 'le code ne s’affiche jamais');
  return { ...resultat, kf, texte, rates: resultat.etapes.filter(e => !e.ok).map(e => e.nom) };
}

test('M1 KaraFun qui marche : toutes les étapes, file rendue vide, code 0', async t => {
  const ajouts = t.mock.method(KaraFunBridge.prototype, 'add');
  const { code, etapes, kf, texte } = await jouer(t, { mac: true });
  assert.equal(code, 0, texte);
  assert.deepEqual(etapes.map(e => e.nom), ['Relier l’application à KaraFun', 'Chercher une chanson', 'Ajouter une chanson', 'Nom du chanteur gardé',
    'Lancer la chanson', 'Passer à la suite', 'Ajouter une autre chanson', 'Retirer une chanson', 'Messages de KaraFun tous lus']);
  assert.deepEqual(kf.state().queue, []);
  // L'ajout ordinaire de l'application, sans place donnée ; sans abonnement, une seule chanson à la fois.
  assert.deepEqual(ajouts.mock.calls.map(appel => appel.arguments[2]), [undefined, undefined]);
  assert.match(texte, /tout marche/);
});

test('M2 une commande refusée : l’étape est nommée, avec les derniers échanges, code 1', async t => {
  const { code, rates, texte } = await jouer(t, { avant: kf => kf.setPreferences({ singerRotation: true }) });
  assert.equal(code, 1, texte);
  assert.ok(rates.includes('Retirer une chanson'), rates.join());
  assert.match(texte, /remote\.RemoveFromQueueRequest/);
  assert.match(texte, /❌ Retirer une chanson/);
});

test('M3 KaraFun injoignable avec ce code : code 1 dès la première étape', async t => {
  const { code, rates, texte } = await jouer(t, { code: '654321' });
  assert.deepEqual([code, rates], [1, ['Relier l’application à KaraFun']]);
  assert.match(texte, /info connexion \n/, 'pas même la fin du code');
});

test('M4 file déjà occupée, ou adresse Internet refusée par KaraFun : rien de jugé, code 2, rien de touché', async t => {
  const occupee = await jouer(t, { avant: kf => kf.manualAdd(70001, 'Quelqu’un') });
  assert.deepEqual([occupee.code, occupee.kf.state().queue.length], [2, 1]);
  assert.match(occupee.texte, /non jugée, la file/);
  t.mock.method(global, 'fetch', async () => new Response('', { status: 429 }));
  const refusee = await essayer({ code: CODE, bases: ['https://www.karafun.test'], journal: () => {}, delais: DELAIS });
  assert.equal(refusee.code, 2);
  assert.match(resume(refusee), /non jugée, KaraFun refuse l’adresse Internet/);
});

test('M5 sans code lisible, rien n’est tenté : code 2', () => {
  for (const CODE_KARAFUN of ['', 'Error']) {
    assert.equal(spawnSync(process.execPath, [require.resolve('../scripts/mac/essai-liaison')], { env: { ...process.env, CODE_KARAFUN } }).status, 2);
  }
});

test('M6 lecture de l’écran : le code rendu par « code » seulement, masqué partout ailleurs', () => {
  const element = (role, value) => ({ role: () => role, value: () => value, uiElements: () => [] });
  const lire = (action, ...valeurs) => {
    const fenetre = { name: () => 'KaraFun', uiElements: () => valeurs.map(v => element('AXStaticText', v)) };
    const app = { exists: () => true, windows: () => [fenetre] };
    const contexte = vm.createContext({ Application: () => ({ processes: { byName: () => app } }), delay: () => {} });
    vm.runInContext(fs.readFileSync(require.resolve('../scripts/mac/ecran.js'), 'utf8'), contexte);
    return contexte.run(['KaraFun', action]);
  };
  assert.equal(lire('code', 'Lien', 'www.karafun.fr/123456'), '123456');
  assert.equal(lire('code', '123456', 'www.karafun.fr/1234567'), '');
  assert.equal(lire('code', 'www.karafun.fr/123456', 'www.karafun.fr/654321'), '');
  assert.doesNotMatch(lire('voir', 'www.karafun.fr/123456'), /123456/);
});

test('M7 un texte de KaraFun sur plusieurs lignes n’ajoute aucune ligne au journal', async t => {
  t.mock.method(KaraFunBridge.prototype, 'search', async () => { throw new Error('refus\r\n::error::faux'); });
  const { code, texte } = await jouer(t, { mac: true });
  assert.equal(code, 1, texte);
  assert.match(texte, /refus.*::error::faux/);
  assert.doesNotMatch(texte, /^::error::/m);
});
