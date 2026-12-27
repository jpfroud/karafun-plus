'use strict';
// Écran de salle (public/ecran.html) : un téléviseur ou une tablette qui montre
// à toute la salle qui chante, qui suit et vers quelle heure. Il a son propre
// accès, en lecture seule : ni la clé du bar, ni celle d'une table. Un témoin
// (cookie HttpOnly) le désigne ; il ne vaut rien tant que le bar n'a pas tapé le
// code de quatre lettres affiché. Seules les empreintes des témoins sont gardées
// (data/ecrans.json) ; en démo, en mémoire.
const crypto = require('node:crypto');
const { writeSmallFile } = require('./durable-write');

const COOKIE = 'karaoke_ecran';
const SCREENS_MAX = 10; // au-delà, le plus ancien est oublié
const CODE_MS = 10 * 60000;
// Ni voyelle, qui ferait un mot, ni lettre qui se lit de deux façons sur un téléviseur.
const LETTERS = 'BCDFGHJKMNPQRSTVWXZ';
const MINUTE = 60000;
// Codes demandés par minute, en tout, et par appareil (autant en attente : un seul
// ne prend pas toutes les places) ; codes en attente ; essais faux du bar.
const ASKS = 60, CLIENT_ASKS = 10, PENDING_MAX = 60, WRONG_MAX = 10;
const LIVE_MS = 2 * MINUTE; // allumé : relu depuis moins de deux minutes
const NEXT_MAX = 5;
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const digest = token => crypto.createHash('sha256').update(token).digest('hex');
const drawCode = () => Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
const isDigest = row => typeof row === 'string' && /^[a-f0-9]{64}$/.test(row);

function createRoomScreens({ file, disk, persistent = true, log = () => {}, now = Date.now, draw = drawCode }) {
  let on = [], off = []; // empreintes des écrans reliés ; de ceux que le bar a éteints
  const codes = new Map(); // code → { id, client, until }
  const seen = new Map(); // empreinte → dernière lecture
  let asks = [], wrong = [];
  if (persistent) {
    try {
      const saved = JSON.parse(disk.readFileSync(file, 'utf8'));
      if (saved?.version !== 1 || !Array.isArray(saved.on) || !Array.isArray(saved.off)) throw new Error('forme inconnue');
      on = saved.on.filter(isDigest).slice(-SCREENS_MAX);
      off = saved.off.filter(isDigest).slice(-SCREENS_MAX);
    } catch (problem) {
      if (problem.code !== 'ENOENT') log(`Écrans de salle illisibles (data/ecrans.json, ${problem.code || problem.message}) : ils redemanderont un code.`);
    }
  }
  // Le disque d'abord : un accès donné est gardé, un accès coupé l'est pour de bon.
  function replace(nextOn, nextOff) {
    if (persistent) {
      try { writeSmallFile(file, JSON.stringify({ version: 1, on: nextOn, off: nextOff }), { disk }); }
      catch (problem) { throw new Error(`Écran de salle non enregistré (${problem.code || problem.message}).`); }
    }
    on = nextOn;
    off = nextOff;
    for (const id of seen.keys()) if (!on.includes(id)) seen.delete(id);
  }
  const idOf = token => typeof token === 'string' && TOKEN.test(token) ? digest(token) : null;
  const recent = list => list.filter(entry => now() - (entry.at ?? entry) < MINUTE);
  function sweep() { for (const [code, row] of codes) if (row.until <= now()) codes.delete(code); }
  const codeOf = id => { sweep(); return [...codes].find(([, row]) => row.id === id)?.[0] || null; };
  function link(id) {
    replace([...on.filter(row => row !== id), id].slice(-SCREENS_MAX), off.filter(row => row !== id));
    for (const [code, row] of codes) if (row.id === id) codes.delete(code);
  }
  return {
    // Où en est ce témoin : relié, code affiché, éteint par le bar, ou inconnu.
    // Une lecture d'un écran relié dit qu'il est allumé.
    read(token) {
      const id = idOf(token);
      if (!id) return { state: 'none' };
      if (on.includes(id)) { seen.set(id, now()); return { state: 'on' }; }
      const code = codeOf(id);
      return code ? { state: 'code', code } : { state: off.includes(id) ? 'off' : 'none' };
    },
    // La page s'ouvre, ou son code a expiré : `token` à garder par l'écran.
    // `client` : appareil (clientKey), null s'il est inconnu.
    ask(token, client) {
      const id = idOf(token);
      if (id && on.includes(id)) return { state: 'on', token };
      const shown = id && codeOf(id);
      if (shown) return { state: 'code', code: shown, token };
      asks = recent(asks);
      sweep();
      if (asks.length >= ASKS || codes.size >= PENDING_MAX ||
        (client !== null && Math.max(...[asks, [...codes.values()]].map(list => list.filter(row => row.client === client).length)) >= CLIENT_ASKS)) return { state: 'busy' };
      asks.push({ at: now(), client });
      const fresh = crypto.randomBytes(24).toString('base64url');
      let code = draw();
      while (codes.has(code)) code = draw();
      codes.set(code, { id: digest(fresh), client, until: now() + CODE_MS });
      return { state: 'code', code, token: fresh };
    },
    // Le bar tape le code : un seul usage.
    accept(text) {
      wrong = recent(wrong);
      if (wrong.length >= WRONG_MAX) throw new Error('Trop de codes essayés : attends une minute.');
      sweep();
      const code = String(text ?? '').replace(/[\s-]/g, '').slice(0, 8).toUpperCase();
      const row = codes.get(code);
      if (!row) {
        wrong.push(now());
        throw new Error('Code inconnu ou expiré : tape les quatre lettres affichées en ce moment sur l’écran.');
      }
      link(row.id);
    },
    // « Ouvrir ici » : le navigateur du bar devient un écran, sans code.
    open(token) {
      const id = idOf(token);
      if (id && on.includes(id)) return token;
      const fresh = crypto.randomBytes(24).toString('base64url');
      link(digest(fresh));
      return fresh;
    },
    // « Éteindre » : les écrans restent noirs. « Renouveler » : ils montrent un
    // nouveau code. Dans les deux cas, plus aucun accès donné ne marche.
    cut({ renew = false } = {}) {
      replace([], renew ? [] : [...off, ...on].slice(-SCREENS_MAX));
      codes.clear();
    },
    linked: () => on.length,
    live: () => on.filter(id => now() - (seen.get(id) ?? -Infinity) < LIVE_MS).length,
  };
}

// Ce que l'écran reçoit, et rien d'autre : construit champ par champ à partir de
// l'état des téléphones (publicState), jamais obtenu en effaçant. Ni identifiant,
// ni jeton, ni photo, ni titre des passages suivants. Les heures sont celles des
// téléphones ; `time` les écrit à l'heure du bar : l'horloge d'un téléviseur est
// souvent fausse.
function passage(item) {
  const singers = item.singers || [];
  // Titre ajouté dans KaraFun lui-même : le nom qu'il porte, comme sur les téléphones.
  if (!singers.length) return { who: String(item.singer || item.name || 'Chanteur'), table: '' };
  return { who: singers.map(one => one.name).join(' & '),
    table: [...new Set(singers.filter(one => !one.individual && one.table).map(one => one.table))].join(' + ') };
}
// `silent` : KaraFun ne répond plus depuis longtemps. `nextEvening` : prochain
// karaoké, montré une fois la soirée fermée.
function roomView(state, { time, closed = false, silent = false, nextEvening = null }) {
  const { closing } = state;
  const bar = state.bar ? { name: state.bar.name, logo: state.bar.logo } : null;
  // L'hébergeur a fermé la soirée, ou l'heure de fermeture est passée : plus rien n'est annoncé.
  const over = closed || !!closing?.passed;
  // Sans KaraFun, l'état garde la dernière chanson connue : personne ne reste
  // affiché sur scène toute la nuit.
  const stage = silent || (over && !state.karafun?.ready) ? null : state.stage;
  const released = !!state.karafun?.released;
  const mode = stage ? 'stage' : over ? 'closed' : released || state.paused ? 'pause' : state.queue.length ? 'soon' : 'empty';
  const next = over ? [] : state.queue.slice(0, NEXT_MAX).map(item => ({ ...passage(item),
    // En pause, l'heure glisserait à chaque minute : l'ordre seul.
    time: mode === 'pause' || !Number.isFinite(item.eta) ? '' : time(item.eta), first: !!item.isNew, late: !!item.afterClosing }));
  return { mode, bar, next, over,
    ...(mode === 'closed' && nextEvening ? { nextEvening } : {}),
    stage: stage ? { ...passage(stage), title: String(stage.title || '') } : null,
    released: mode === 'pause' && released,
    closing: closing && mode !== 'closed' ? { time: time(closing.at), passed: !!closing.passed, full: !!closing.full } : null };
}

module.exports = { createRoomScreens, roomView, COOKIE, SCREENS_MAX, CODE_MS, LIVE_MS };
