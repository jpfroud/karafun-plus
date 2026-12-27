#!/usr/bin/env node
'use strict';
// Scénarios du `qa` du jalon 1 (plan du 8 novembre 2026, A7) : une copie en
// mode PC, reliée au faux KaraFun, qui démarre comme le lendemain d'une
// soirée. La soirée est faite par les routes (tables, personnes, titres, dont
// un resté dans le faux KaraFun), la copie arrêtée, puis sa sauvegarde et son
// journal antidatés de deux jours ; `decoupage` garde aussi une table et deux
// inscriptions de la dernière heure, et n'antidate que d'un jour : le bandeau
// d'une coupure du démarrage ne vient que pour une coupure de moins de 24 h. La copie relancée fait la réparation,
// puis la remise à zéro (`lendemain`) ou le découpage (`decoupage`), avec le
// bandeau X1 et l'envoi suspendu. Le script reste au premier plan jusqu'à
// Ctrl+C ou `kill`, qui arrêtent la copie et le faux KaraFun et effacent la
// copie : il se lance donc en arrière-plan.
const fs = require('node:fs');
const path = require('node:path');
const { portFree } = require('./ports');
const { launch } = require('./server-mode-startup.test');
const { copieEssai, envEssai, argsEssai, KARAFUN_CODE, demarree, cleBar, relieeAuFaux, soireeParRoutes, antidater, unJourAvant, dernierSeq,
  soireeSauvegardee } = require('./evening-end-process.test');
const { NightStateStore } = require('../night-state');
const { startFakeKaraFun } = require('../fake-karafun');
const { DAY } = require('./journaux-tires');

const USAGE = [
  'Usage : node test/scenario-qa.js <lendemain|decoupage> <port>',
  '  lendemain : soirée de l’avant-veille, remise à zéro au démarrage (bandeau X1, envoi suspendu) ;',
  '  decoupage : la même d’un jour, avec une table et deux inscriptions de la dernière heure (bandeau du découpage).',
  'Ports pris : <port>, <port>+1 et <port>+1001 (faux KaraFun). Reste au premier plan jusqu’à Ctrl+C.',
].join('\n');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function attendre(ready, label, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`${label} : rien après ${ms} ms`);
    await sleep(50);
  }
}

async function main(kind, port) {
  for (const p of [port, port + 1, port + 1001]) {
    if (!(await portFree(p))) {
      console.error(`Port ${p} déjà pris : donne-en un autre.`);
      return 1;
    }
  }
  const fake = await startFakeKaraFun({ port: port + 1001, code: KARAFUN_CODE, songSeconds: 600, autoplay: false });
  const dir = copieEssai(port + 1001);
  const env = envEssai('pc');
  const base = `http://127.0.0.1:${port}`;
  let child = null;
  const stopAll = async () => {
    if (child) await child.stop();
    fake.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    child = launch(argsEssai(port, { code: true }), { env, cwd: dir });
    await demarree(child, dir, port);
    let key = await cleBar(base, env);
    await relieeAuFaux(base, key, fake);
    const old = await soireeParRoutes(base, key);
    await old.post('/api/staff/settings', { auto: true });
    await attendre(() => fake.state().queue.length >= 1, 'titre envoyé au faux KaraFun');
    await old.post('/api/staff/settings', { auto: false });
    let keep = {};
    if (kind === 'decoupage') {
      const mark = dernierSeq(dir, soireeSauvegardee(dir));
      const recent = await soireeParRoutes(base, key, { table: '2', prenoms: ['Chloé', 'Denis'], titres: [2, 3] });
      keep = { garderApres: mark, garder: { tables: ['2'], personnes: recent.people.map(p => p.id) } };
    }
    await child.stop();
    child = null;
    // Envoi automatique actif à l'arrêt, comme pendant la soirée.
    const store = new NightStateStore(path.join(dir, 'data', 'soiree'));
    const saved = store.load();
    store.save({ ...saved, settings: { ...saved.settings, auto: true } });
    // decoupage : un jour seulement, pour une coupure du matin de moins de
    // 24 h (A2, « Marque durable »), comme une mise à jour installée le soir.
    antidater(dir, kind === 'decoupage' ? unJourAvant() : 2 * DAY, keep);
    child = launch(argsEssai(port, { code: true }), { env, cwd: dir });
    await demarree(child, dir, port);
    key = await cleBar(base, env);
    await relieeAuFaux(base, key, fake);
    console.log(`Prêt (${kind}) : page du bar http://localhost:${port}/ ; téléphone de la soirée close ` +
      `http://localhost:${port + 1}/t/1/${old.access} ; copie ${dir} ; Ctrl+C pour arrêter.`);
  } catch (error) {
    await stopAll();
    throw error;
  }
  await new Promise(resolve => {
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, resolve);
  });
  await stopAll();
  return 0;
}

if (require.main === module) {
  const [kind, portText] = process.argv.slice(2);
  const port = Number(portText);
  if (!['lendemain', 'decoupage'].includes(kind) || !Number.isInteger(port) || port < 1024 || port > 64000) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    main(kind, port).then(code => { process.exitCode = code; }, error => {
      console.error(`Scénario impossible : ${error.message}`);
      process.exitCode = 1;
    });
  }
}
