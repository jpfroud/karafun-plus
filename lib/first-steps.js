'use strict';
// Guide « Premiers pas » : où en est le bar, de la première ouverture à la
// première chanson lancée. Gardé dans data/premiers-pas.json, pour reprendre au
// même endroit sur un autre appareil ; en démo, en mémoire seulement. Le guide
// s'ouvre seul sur une installation neuve (`fresh`), jamais sur un bar qui a
// déjà servi. Aucun code KaraFun, prénom ni titre ici.
const { writeSmallFile } = require('./durable-write');

const STEPS = Object.freeze(['where', 'remote', 'settings', 'try', 'launch', 'phone', 'welcome', 'ready']);
const PLACES = Object.freeze(['here', 'other']);
const APPS = Object.freeze(['karafun', 'stage']);
// L'ordinateur de KaraFun : ses menus et ses images changent. Inconnu : la page le devine.
const SYSTEMS = Object.freeze(['windows', 'mac']);
// Réglages de KaraFun que le bar confirme lui-même : ceux que KaraFun ne
// transmet pas, et les autres quand il n'en dit rien.
const CHECKS = Object.freeze(['pause', 'qr', 'options', 'rotation']);
const TICKS = Object.freeze(['arrived', 'chosen', 'started']);

const oneOf = (list, value) => list.includes(value) ? value : null;
const refuse = message => Object.assign(new Error(message), { status: 400 });

function initial(fresh) {
  return { auto: fresh, done: !fresh, step: STEPS[0], place: null, app: null, system: null, checks: {}, phone: false, trial: null };
}
// Un champ abîmé reprend sa valeur de départ ; le guide continue.
function readSaved(saved) {
  if (saved?.version !== 1) throw new Error('version inconnue');
  const trial = saved.trial && typeof saved.trial.table === 'string' ? saved.trial : null;
  return { auto: saved.auto === true, done: saved.done === true, step: oneOf(STEPS, saved.step) || STEPS[0],
    place: oneOf(PLACES, saved.place), app: oneOf(APPS, saved.app), system: oneOf(SYSTEMS, saved.system),
    checks: Object.fromEntries(CHECKS.filter(key => saved.checks?.[key] === true).map(key => [key, true])), phone: saved.phone === true,
    trial: trial && { table: trial.table, ...Object.fromEntries(TICKS.map(key => [key, trial[key] === true])) } };
}

// `trial` : la table d'essai de l'étape « try », tenue par le serveur :
// create() rend son identifiant, facts(id) ce qui s'y passe (null si elle
// n'existe plus), remove(id) la retire avec sa chanson.
function createFirstSteps({ file, disk, persistent = true, fresh, trial, log = () => {} }) {
  let state = null;

  function save() {
    if (!persistent) return;
    // Le guide n'est qu'une aide : non enregistré, il continue en mémoire.
    try { writeSmallFile(file, JSON.stringify({ version: 1, ...state }), { disk }); }
    catch (problem) { log(`Premiers pas non enregistrés (${problem.code || problem.message}).`); }
  }
  // Lu à la première demande : le bar ouvre sa page avant tout client.
  function current() {
    if (state) return state;
    if (persistent) {
      try { state = readSaved(JSON.parse(disk.readFileSync(file, 'utf8'))); return state; }
      catch (problem) {
        if (problem.code !== 'ENOENT') {
          log(`Premiers pas illisibles (data/premiers-pas.json, ${problem.code || problem.message}) : le guide ne s’ouvre plus seul.`);
          state = initial(false);
          return state;
        }
      }
    }
    state = initial(persistent && fresh());
    // Écrit tout de suite : un code faux ou une table créée ensuite ne fait pas
    // passer une installation neuve pour un bar déjà installé.
    if (state.auto) save();
    return state;
  }

  // Les trois coches de l'essai restent, même une fois la chanson finie.
  function trialView() {
    const kept = state.step === 'try' ? state.trial : null;
    const facts = kept && trial.facts(kept.table);
    if (!facts) return null;
    let changed = false;
    for (const key of TICKS) if (facts[key] && !kept[key]) { kept[key] = true; changed = true; }
    if (changed) save();
    return { ...kept, url: facts.url, loaded: facts.loaded };
  }
  function openTrial() {
    if (state.trial && trial.facts(state.trial.table)) return;
    state.trial = { table: trial.create(), arrived: false, chosen: false, started: false };
  }
  async function closeTrial() {
    const kept = state.trial;
    state.trial = null;
    if (!kept || !trial.facts(kept.table)) return;
    // La table reste alors dans la page du bar, qui sait la retirer.
    try { await trial.remove(kept.table); }
    catch (problem) { log(`Table d’essai non retirée : ${problem.message}`); }
  }
  async function goTo(step) {
    if (step === 'try') openTrial();
    state.step = step;
    if (step !== 'try') await closeTrial();
  }

  const ACTIONS = {
    // Ouvert depuis « Plus » ou par son adresse : à l'étape en cours, ou du
    // début une fois terminé.
    open: async () => {
      if (state.done && state.step === 'ready') Object.assign(state, initial(false));
      if (state.step === 'try') openTrial();
    },
    where: async ({ place, app, system }) => {
      if (!oneOf(PLACES, place) || !oneOf(APPS, app)) throw refuse('Il manque une réponse : l’appareil, ou le KaraFun utilisé.');
      // Une page d'avant la mise à jour n'envoie pas le système.
      Object.assign(state, { place, app, system: oneOf(SYSTEMS, system) || state.system });
      await goTo('remote');
    },
    app: async ({ app }) => {
      if (!oneOf(APPS, app)) throw refuse('KaraFun inconnu.');
      state.app = app;
    },
    system: async ({ system }) => {
      if (!oneOf(SYSTEMS, system)) throw refuse('Ordinateur inconnu.');
      state.system = system;
    },
    step: async ({ step }) => {
      if (!oneOf(STEPS, step)) throw refuse('Étape inconnue.');
      await goTo(step);
    },
    check: async ({ key }) => {
      if (!oneOf(CHECKS, key)) throw refuse('Réglage inconnu.');
      state.checks[key] = true;
    },
    // La page du bar est ouverte sur un téléphone (elle le dit elle-même).
    phone: async () => { state.phone = true; },
    // « Terminer » et « Passer le guide » : il ne s'ouvre plus seul.
    finish: async () => { await goTo('ready'); state.done = true; },
  };

  return {
    // Pour la page du bar. `busy` : de vraies personnes sont inscrites, le
    // guide n'interrompt pas la soirée.
    view({ busy = false } = {}) {
      const { done, step, place, app, system, checks, phone, auto } = current();
      return { done, step, place, app, system, checks: { ...checks }, phone, auto: auto && !done && !busy, trial: trialView() };
    },
    // Pour l'hébergeur : où en est le bar, sans rien d'autre.
    progress() { const { done, step } = current(); return { done, step }; },
    // Pour le rapport d'état : les réponses et les cases du bar, sans la table d'essai.
    report() {
      const { done, step, place, app, checks } = current();
      return { done, step, place, app, confirmed: CHECKS.filter(key => checks[key]) };
    },
    trialTable: () => current().trial?.table || null,
    async act(body = {}) {
      current();
      const action = Object.hasOwn(ACTIONS, body.action) ? ACTIONS[body.action] : null;
      if (!action) throw refuse('Action inconnue.');
      await action(body);
      save();
    },
  };
}

module.exports = { createFirstSteps, STEPS };
