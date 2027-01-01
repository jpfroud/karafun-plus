'use strict';
// Ajout « à la fin » de la file de KaraFun (KaraFunBridge.add sans position), joué contre le faux
// KaraFun, comme Windows (une place au-delà de la file met à la fin) et comme Mac (elle est
// ignorée, sans erreur). Mesures sur les vrais KaraFun du 1er janvier 2027 : CONTEXTE-REPRISE.md.
const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { startFakeKaraFun } = require('../fake-karafun');
const { KaraFunBridge } = require('../karafun');

const test = (name, fn) => nodeTest(name, { timeout: 30000 }, fn);
const CODE = '123456';
const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, what, ms = 5000) => {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error(`délai dépassé : ${what}`);
    await pause(10);
  }
};
async function relier(t, options = {}) {
  const kf = await startFakeKaraFun({ port: await freePort(), code: CODE, songSeconds: 60, autoplay: false, ...options });
  const pont = new KaraFunBridge({ bases: [kf.base] });
  t.after(() => { pont.disconnect(); return kf.close(); });
  pont.connect(CODE);
  await until(() => pont.ready && !pont.awaitingName && pont.preferences, 'pont prêt');
  const ajouts = () => pont.events.filter(e => e.dir === 'out' && e.name === 'remote.AddToQueueRequest').map(e => e.data.position);
  return { kf, pont, ajouts, file: () => kf.state().queue.map(titre => titre.singer) };
}

for (const mac of [true, false]) {
  const ou = mac ? 'Mac' : 'Windows';

  test(`${ou} : sans position, l’ajout arrive à la fin, file vide, à l’arrêt ou en lecture`, async t => {
    const { kf, pont, ajouts, file } = await relier(t, { mac });
    pont.add(70001, 'Léa');
    await until(() => pont.queue.length === 1, 'premier titre');
    pont.add(70002, 'Tom');
    await until(() => pont.queue.length === 2, 'deuxième titre');
    pont.play();
    await until(() => pont.status?.state === 'playing', 'lecture');
    pont.add(70003, 'Zoé', undefined, { pitch: -2 });
    await until(() => pont.queue.length === 3, 'troisième titre');
    assert.deepEqual(file(), ['Léa', 'Tom', 'Zoé']);
    // Windows : toujours 99999, comme avant.
    assert.deepEqual(ajouts(), mac ? [0, 1, 2] : [99999, 99999, 99999]);
    assert.equal(kf.state().queue[2].options.pitch, -2);
  });

  test(`${ou} : une chanson mise par le bar pendant l’envoi garde sa place`, async t => {
    for (const depart of [0, 1]) {
      const { kf, pont, file } = await relier(t, { mac });
      if (depart) { pont.add(70001, 'Léa'); await until(() => pont.queue.length === 1, 'premier titre'); }
      // Le bar ajoute : le pont ne l'a pas encore lu quand il envoie.
      kf.manualAdd(70002, 'Bar');
      pont.add(70003, 'Zoé');
      const attendu = depart ? ['Léa', 'Bar', 'Zoé'] : ['Bar', 'Zoé'];
      await until(() => file().join() === attendu.join(), `ordre ${attendu} ; reçu ${file()}`);
    }
  });

  test(`${ou} : deux ajouts de suite gardent leur ordre`, async t => {
    const { pont, file } = await relier(t, { mac });
    pont.add(70001, 'Léa');
    pont.add(70002, 'Tom');
    await until(() => file().join() === 'Léa,Tom', 'ordre des envois');
  });

  test(`${ou} : la file raccourcit pendant l’envoi, le titre arrive quand même, une seule fois`, async t => {
    const { kf, pont, file } = await relier(t, { mac });
    pont.add(70001, 'Léa');
    await until(() => pont.queue.length === 1, 'premier titre');
    kf.drop(kf.state().queue[0].queueId);
    pont.add(70002, 'Tom');
    await until(() => file().join() === 'Tom', 'titre arrivé', 12000);
    await pause(2500);
    assert.deepEqual(file(), ['Tom']);
  });
}

test('un titre en cours que la file reçue n’a pas encore compte : jamais la place 0, qui prend la scène', async t => {
  const { pont, ajouts } = await relier(t, { mac: true });
  pont.status = { ...pont.status, state: 'loading', current: { queueId: 'x', songId: 1, singer: 'Bar' } };
  pont.add(70001, 'Léa');
  assert.deepEqual(ajouts(), [1]);
});

test('« Rotation des chanteurs » activée : des titres sont cachés, KaraFun place lui-même à la fin', async t => {
  const { kf, pont, ajouts } = await relier(t, { mac: true });
  kf.setPreferences({ singerRotation: true });
  await until(() => pont.preferences.singerRotation === true, 'rotation lue');
  pont.add(70001, 'Léa');
  assert.deepEqual(ajouts(), [99999]);
});

test('ajout refusé par KaraFun : jamais renvoyé par le pont', async t => {
  const { pont, ajouts } = await relier(t, { mac: true });
  pont.add(NaN, 'Léa');
  await pause(9000);
  assert.equal(ajouts().length, 1);
});

test('Windows : le bar lance une chanson pendant l’envoi, la scène reste à elle', async t => {
  const { kf, pont, ajouts, file } = await relier(t, { autoplay: true });
  kf.manualAdd(70002, 'Bar');
  pont.add(70003, 'Zoé');
  await until(() => file().length === 2, 'titre arrivé');
  await pause(2500);
  assert.deepEqual([file(), ajouts()], [['Bar', 'Zoé'], [99999]]);
  assert.ok(!pont.events.some(e => e.name === 'remote.MoveInQueueRequest'), 'aucun déplacement');
});

test('Windows lent : la réponse, des battements, puis la file trois secondes après ; un seul envoi', async t => {
  const { pont, ajouts, file } = await relier(t);
  const lire = pont._accept.bind(pont);
  pont._accept = (nom, lu) => (nom === 'queue' ? setTimeout(() => lire(nom, lu), 3000) : lire(nom, lu));
  pont.add(70001, 'Léa');
  await until(() => pont.queue.length === 1, 'file arrivée', 6000);
  await pause(1000);
  assert.deepEqual([file(), ajouts()], [['Léa'], [99999]]);
});

test('Mac ou Windows : les identifiants des titres l’emportent sur le pas de tempo, même une fois la file vidée', async t => {
  const { pont, ajouts } = await relier(t, { mac: true });
  const titre = queueId => ({ queueId, songId: 1, singer: 'Bar' });
  for (const [id, place] of [['8f9c07df-fe13-4e6f-8486-590bad124e7a', 99999], ['8F9C07DF-FE13-4E6F-8486-590BAD124E7A', 0]]) {
    pont._accept('queue', [titre(id)]);
    pont._accept('queue', []);
    pont.add(70001, 'Léa');
    assert.equal(ajouts().at(-1), place, id);
  }
});
