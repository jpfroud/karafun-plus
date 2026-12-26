'use strict';
// Suivi à distance, pour un bar installé sur son propre serveur : l'application
// envoie son rapport d'état (lib/report.js) à un service que le bar a choisi, et
// peut installer une version publiée que ce service demande, au vrai calme.
//
// Éteint tant que le bar n'a pas accepté. Rien n'entre : l'application appelle,
// en HTTPS. Personne n'attend ces appels, ni la file, ni KaraFun, ni une page :
// un service lent, muet ou malveillant ne change rien à la soirée. Le jeton ne
// sort que vers ce service, dans l'en-tête Authorization ou au moment de relier.
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const { compareVersions } = require('../server-update');

const ROOT = '/api/suivi/v1';
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', CODE_LENGTH = 12;
const CALL_MS = 10 * 1000, ANSWER_BYTES = 4 * 1024, REPORT_BYTES = 16 * 1024;
const NEXT_S = 60, NEXT_MIN_S = 30, NEXT_MAX_S = 3600, FIRST_S = 10;
const BACKOFF_S = [60, 120, 240, 480, 900];
const UNLINK_AFTER_S = [120, 480]; // un essai aussitôt, puis ceux-ci
const ORDER_MAX_MS = 30 * 24 * 60 * 60 * 1000, CLOCK_SKEW_MS = 60 * 60 * 1000;
const FINISHED_KEPT = 20;
// Première version qui connaît le suivi : un ordre ne ramène jamais à une plus ancienne.
const SUIVI_SINCE = 'v4.3.0';
// Sans aucun geste ni titre depuis ce temps, une installation demandée peut partir.
const CALM_MS = 3 * 60 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^v\d{1,9}\.\d{1,9}\.\d{1,9}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const FINAL = new Set(['done', 'failed', 'refused']);
const REASONS = { waiting: ['activity', 'busy', 'unsaved'], running: [null], done: [null], failed: ['rolled-back', 'install-failed'],
  refused: ['invalid', 'not-offered', 'too-old', 'updates-off', 'expired'] };

const SAY = {
  shape: 'Ce code n’a pas la bonne forme. Recopie-le en entier, par exemple suivi.exemple.fr/K7MX-P2QH-9RTD.',
  unknown: 'Ce code n’est plus valable. Demandes-en un nouveau.',
  many: 'Trop d’essais. Réessaie dans une heure.',
  silent: 'Le service ne répond pas. Réessaie plus tard.',
  linked: 'Un suivi est déjà en place : arrête-le d’abord.',
  linking: 'Une demande est déjà en cours.',
  unsaved: 'Ce choix n’a pas pu être enregistré sur le serveur. Rien n’a été envoyé.',
};
const refusal = (message, status) => Object.assign(new Error(message), { status });
const plainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const isTime = value => Number.isFinite(value) && value > 0 && value <= 8.64e15;

// Un nom de domaine public d'au moins deux parties : ni adresse IP, ni nom du
// réseau local, ni port, ni identifiant. Le dernier mot commence par une lettre :
// aucune écriture d'une adresse IP ne passe.
function validHost(host) {
  if (typeof host !== 'string' || host.length > 253) return false;
  const parts = host.split('.');
  return parts.length >= 2 && parts.every(part => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) &&
    /^[a-z]/.test(parts.at(-1)) && !['local', 'internal', 'localhost'].includes(parts.at(-1));
}
// « suivi.exemple.fr/K7MX-P2QH-9RTD » → { host, code }, ou null.
function parseCode(text) {
  if (typeof text !== 'string' || text.length > 400) return null;
  const match = /^(?:https:\/\/)?([^/\s]+)\/([A-Za-z0-9-]+)$/i.exec(text.trim());
  if (!match) return null;
  const host = match[1].toLowerCase(), code = match[2].replace(/-/g, '').toUpperCase();
  return validHost(host) && code.length === CODE_LENGTH && [...code].every(sign => ALPHABET.includes(sign)) ? { host, code } : null;
}

function readOrder(row) {
  if (!plainObject(row) || !UUID.test(row.id) || !Object.hasOwn(REASONS, String(row.state)) || !REASONS[row.state].includes(row.reason ?? null) || !isTime(row.at)) return null;
  return { id: row.id, version: VERSION.test(row.version) ? row.version : null, expiresAt: typeof row.expiresAt === 'string' ? row.expiresAt.slice(0, 40) : null,
    state: row.state, reason: row.reason ?? null, at: row.at };
}
// Ce que garde data/suivi.json, relu sans confiance : au moindre doute, éteint.
function readState(saved) {
  const from = plainObject(saved) ? saved : {};
  const linked = validHost(from.host) && TOKEN.test(from.token);
  const wait = plainObject(from.pending) && !linked && parseCode(`${from.pending.host}/${from.pending.code}`);
  return { host: linked || (from.ended === 'service' && validHost(from.host)) ? from.host : null, token: linked ? from.token : null,
    acceptedAt: linked && isTime(from.acceptedAt) ? from.acceptedAt : null, lastOkAt: linked && isTime(from.lastOkAt) ? from.lastOkAt : null,
    pending: wait && TOKEN.test(from.pending.token) ? { ...wait, token: from.pending.token } : null,
    order: linked ? readOrder(from.order) : null, finished: (Array.isArray(from.finished) ? from.finished : []).map(readOrder).filter(Boolean).slice(-FINISHED_KEPT),
    ended: !linked && from.ended === 'service' ? 'service' : null };
}

// Un appel : { status, json, retryAfter } ou { status: 0, why }. Ne lève et ne
// rejette jamais. Aucune redirection suivie, certificat toujours vérifié.
function startCall(base, { method, path, token = null, body = null }) {
  let stop = () => {};
  const done = new Promise(resolve => {
    let timer = null, over = false;
    const finish = answer => { if (over) return; over = true; clearTimeout(timer); resolve(answer); };
    try {
      const url = new URL(ROOT + path, base), secure = url.protocol === 'https:';
      const request = (secure ? https : http).request(url, { method, agent: false, ...(secure ? { rejectUnauthorized: true } : {}),
        headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }) } });
      stop = () => { finish({ status: 0, why: 'arrêt' }); request.destroy(); };
      timer = setTimeout(() => { finish({ status: 0, why: 'délai dépassé' }); request.destroy(); }, CALL_MS);
      timer.unref?.();
      request.on('error', error => finish({ status: 0, why: /^[A-Z][A-Z0-9_]{2,60}$/.test(error?.code) ? error.code : 'appel impossible' }));
      request.on('response', response => {
        const chunks = [];
        let size = 0;
        response.on('data', chunk => {
          size += chunk.length;
          if (size > ANSWER_BYTES) { finish({ status: 0, why: 'réponse trop longue' }); request.destroy(); } else chunks.push(chunk);
        });
        response.on('error', () => finish({ status: 0, why: 'réponse coupée' }));
        response.on('close', () => finish({ status: 0, why: 'réponse coupée' }));
        response.on('end', () => {
          let json = null;
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { /* illisible : null */ }
          const retry = /^\d{1,9}$/.test(response.headers['retry-after'] || '') ? Number(response.headers['retry-after']) : null;
          finish({ status: response.statusCode, json: plainObject(json) ? json : null, retryAfter: retry });
        });
      });
      request.end(body ?? undefined);
    } catch (_) { finish({ status: 0, why: 'appel impossible' }); }
  });
  return { done, stop: () => stop() };
}

// Un rapport trop gros perd d'abord les soirées passées, puis les pannes.
function fitReport(report) {
  const kept = { ...report };
  for (const key of [null, 'past', 'errors', 'bugs']) {
    if (key) delete kept[key];
    const text = JSON.stringify(kept);
    if (Buffer.byteLength(text) <= REPORT_BYTES) return text;
  }
  return null;
}

// `kept`     { get(), set(state, { now }) } : la part de data/suivi.json ; set dit
//            si c'est écrit (avec `now: false`, écrit plus tard).
// `report`   () => l'objet de GET /api/staff/report.
// `update`   { view(), offers(version) } : la mise à jour depuis la page.
// `blocked`  () => null, 'activity', 'busy' ou 'unsaved' : pourquoi ne pas installer maintenant.
// `launch`   ({ version, id }) : le chemin du bouton « Mettre à jour ». Synchrone, peut lever.
// `baseOf`, `now`, `random`, `setTimer`, `clearTimer` : pour les essais.
function createRemoteWatch({ kept, version, report, update, blocked, launch, log = () => {}, baseOf = host => `https://${host}`, now = Date.now, random = Math.random,
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  let state = readState(kept.get());
  let timer = null, call = null, linking = null, stopped = false;
  let fails = 0, down = false, refused = false, problem = null, sentAt = null, lastSent = null;

  const save = (change, options) => { state = { ...state, ...change }; return kept.set(state, options); };
  function schedule(seconds) {
    clearTimer(timer);
    timer = null;
    if (stopped || !state.token) return;
    timer = setTimer(() => { timer = null; send().catch(() => schedule(NEXT_MAX_S)); }, Math.round(seconds * 1000));
    timer?.unref?.();
  }

  // ------------------------------------------------------ ordre d'installer
  function mark(order, orderState, reason = null) {
    const next = { ...order, state: orderState, reason, at: order.state === orderState && order.reason === reason ? order.at : now() };
    return save({ order: next, ...(FINAL.has(orderState) ? { finished: [...state.finished.filter(row => row.id !== next.id), next].slice(-FINISHED_KEPT) } : {}) });
  }
  // Où en est l'installation lancée, d'après l'agent de l'hôte : redemandé avant
  // chaque rapport, au démarrage, et avant une demande du bar.
  function settle() {
    const order = state.order;
    if (order?.state !== 'running') return;
    const seen = update.view();
    if (seen.requestId === order.id) {
      if (seen.phase === 'succeeded') mark(order, ...(order.version === version ? ['done'] : ['failed', 'install-failed']));
      else if (seen.phase === 'rolled-back') mark(order, 'failed', 'rolled-back');
      else if (seen.phase === 'failed') mark(order, 'failed', 'install-failed');
    } else if (order.version === version) mark(order, 'done');
    // Suivi de l'agent illisible : attendre. Sinon la demande n'est jamais
    // partie (coupure juste avant) : elle repartira avec le même identifiant.
    else if (!seen.busy || seen.requestId) mark(order, 'waiting', 'busy');
  }
  // [état, raison] de l'ordre maintenant ; ['go'] : tout permet de l'installer.
  function judge(order) {
    const end = INSTANT.test(order.expiresAt) ? Date.parse(order.expiresAt) : NaN;
    if (!UUID_V4.test(order.id) || !order.version || !Number.isFinite(end) || end - now() > ORDER_MAX_MS + CLOCK_SKEW_MS) return ['refused', 'invalid'];
    if (end <= now()) return ['refused', 'expired'];
    if (order.version === version) return ['done'];
    const seen = update.view();
    if (!seen.enabled) return ['refused', 'updates-off'];
    if (!seen.versionChoice) return seen.busy ? ['waiting', 'busy'] : ['refused', 'updates-off'];
    if (!update.offers(order.version)) return ['refused', 'not-offered'];
    if (compareVersions(order.version, SUIVI_SINCE) < 0) return ['refused', 'too-old'];
    const why = blocked();
    return why ? ['waiting', why] : ['go'];
  }
  function receive(raw) {
    settle();
    const known = state.order;
    if (known?.state === 'running') return;
    if (!plainObject(raw) || !UUID.test(raw.id)) {
      if (known?.state === 'waiting') save({ order: null });
      return;
    }
    const over = state.finished.find(row => row.id === raw.id);
    if (over) { if (known?.id !== over.id) save({ order: over }); return; }
    const order = known?.id === raw.id ? known : { id: raw.id, version: VERSION.test(raw.version) ? raw.version : null,
      expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt.slice(0, 40) : null, state: null, reason: null, at: now() };
    const [next, reason] = judge(order);
    if (next !== 'go') {
      if (order.state !== next || order.reason !== (reason ?? null)) mark(order, next, reason);
      return;
    }
    // L'identifiant est sur le disque avant la demande : une coupure entre les
    // deux se retrouve au redémarrage, et n'installe jamais deux fois.
    if (!mark(order, 'running')) { mark(order, 'waiting', 'unsaved'); return; }
    try {
      launch({ version: order.version, id: order.id });
      log(`Suivi à distance : installation de la ${order.version} demandée, transmise au service de mise à jour.`);
    } catch (_) {
      if (update.view().requestId !== order.id) mark(order, 'waiting', blocked() === 'unsaved' ? 'unsaved' : 'busy');
    }
  }

  // ---------------------------------------------------------------- envoi
  function failed(why, retryAfter = null) {
    if (!down) log(`Suivi à distance : le service ne répond pas (${why}). Nouveaux essais plus tard ; la soirée continue.`);
    down = true;
    const step = BACKOFF_S[Math.min(fails++, BACKOFF_S.length - 1)];
    return retryAfter === null ? step : Math.min(NEXT_MAX_S, Math.max(NEXT_MIN_S, retryAfter));
  }
  // Suite d'une réponse : l'attente en secondes, ou null si tout est coupé.
  function handle({ status, json, retryAfter = null, why = null }) {
    if (status === 410 && json?.code === 'liaison_coupee') {
      save({ token: null, order: null, pending: null, acceptedAt: null, lastOkAt: null, ended: 'service' });
      lastSent = null;
      log('Suivi à distance arrêté par le service : plus rien n’est envoyé.');
      return null;
    }
    if (status === 401 && json?.code === 'jeton_inconnu') {
      if (!refused) log('Suivi à distance : le service ne reconnaît plus ce lien. Nouvel essai toutes les heures.');
      refused = true;
      return NEXT_MAX_S;
    }
    if (status === 400 || status === 413) { failed(`refus ${status}`); return NEXT_MAX_S; }
    if (status !== 200 || !json) return failed(why || (status === 200 ? 'réponse illisible' : `réponse ${status}`), status === 200 ? null : retryAfter);
    if (down || refused) log('Suivi à distance : le service répond de nouveau.');
    down = refused = false;
    fails = 0;
    save({ lastOkAt: now() }, { now: false });
    const before = `${state.order?.id} ${state.order?.state}`;
    receive(json.order);
    const next = Number.isFinite(json.nextInS) ? Math.min(NEXT_MAX_S, Math.max(NEXT_MIN_S, json.nextInS)) : NEXT_S;
    return `${state.order?.id} ${state.order?.state}` === before ? Math.min(NEXT_MAX_S, Math.max(NEXT_MIN_S, next * (0.9 + 0.2 * random()))) : NEXT_MIN_S;
  }
  async function send() {
    if (stopped || !state.token || call) return;
    const { token, host } = state;
    let text = null;
    try { settle(); text = fitReport(report()); } catch (_) { /* rapport impossible : compté comme un échec */ }
    if (text === null) { schedule(failed('rapport impossible')); return; }
    sentAt = now();
    lastSent = text;
    const mine = call = startCall(baseOf(host), { method: 'POST', path: '/rapport', token, body: text });
    const answer = await mine.done;
    if (call === mine) call = null;
    if (stopped || state.token !== token) return; // arrêté pendant l'envoi
    const wait = handle(answer);
    if (wait !== null) schedule(wait);
  }

  // ------------------------------------------------------- relier et couper
  function link(text) {
    const asked = parseCode(text);
    if (!asked) throw refusal(SAY.shape, 400);
    if (state.token) throw refusal(SAY.linked, 409);
    if (linking) throw refusal(SAY.linking, 409);
    // Réponse perdue la dernière fois : le même jeton, le code a pu servir.
    const again = state.pending?.host === asked.host && state.pending.code === asked.code;
    const pending = again ? state.pending : { ...asked, token: crypto.randomBytes(32).toString('base64url') };
    problem = null;
    if (!save({ pending, host: null, ended: null })) { save({ pending: again ? pending : null }); throw refusal(SAY.unsaved, 503); }
    const mine = linking = startCall(baseOf(pending.host), { method: 'POST', path: '/liaison', body: JSON.stringify({ code: pending.code, jeton: pending.token, version }) });
    mine.done.then(({ status, json }) => {
      if (linking !== mine) return; // annulé entre-temps
      linking = null;
      if (status === 200 && json) {
        fails = 0; down = refused = false;
        save({ host: pending.host, token: pending.token, acceptedAt: now(), lastOkAt: null, pending: null, order: null });
        log(`Suivi à distance accepté par le bar : ${pending.host}.`);
        schedule(0);
      } else if (status === 404 && json?.code === 'code_inconnu') { problem = SAY.unknown; save({ pending: null }); }
      else if (status === 400 && json?.code === 'corps_invalide') { problem = SAY.shape; save({ pending: null }); }
      else problem = status === 429 ? SAY.many : SAY.silent;
    }).catch(() => { linking = null; problem = SAY.silent; });
  }
  // Prévient le service, au mieux : le bar, lui, est déjà détaché.
  function sayGoodbye(host, token, step = 0) {
    startCall(baseOf(host), { method: 'DELETE', path: '/liaison', token }).done.then(({ status }) => {
      if ([200, 204, 401, 410].includes(status) || step >= UNLINK_AFTER_S.length || stopped) return;
      setTimer(() => sayGoodbye(host, token, step + 1), UNLINK_AFTER_S[step] * 1000)?.unref?.();
    }).catch(() => {});
  }
  function unlink() {
    const host = state.token ? state.host : state.pending?.host, token = state.token || state.pending?.token;
    clearTimer(timer);
    timer = null;
    const running = [call, linking];
    call = linking = null;
    lastSent = problem = sentAt = null;
    fails = 0; down = refused = false;
    const saved = save({ host: null, token: null, pending: null, acceptedAt: null, lastOkAt: null, order: null, ended: null });
    for (const one of running) one?.stop();
    if (token) { log('Suivi à distance arrêté par le bar.'); sayGoodbye(host, token); }
    return { saved };
  }

  return {
    link, unlink, settle,
    start() { if (!state.token) return; settle(); schedule(FIRST_S); },
    stop() { stopped = true; clearTimer(timer); call?.stop(); linking?.stop(); },
    // `order` du rapport.
    order() { return state.order && { id: state.order.id, state: state.order.state, reason: state.order.reason, at: state.order.at }; },
    // Dernier rapport parti, mot pour mot, ou null.
    lastSent: () => lastSent,
    // Pour la page du bar. Ni jeton, ni code.
    view() {
      return { linked: !!state.token, host: state.token || state.ended ? state.host : null, linking: !!linking, waiting: !linking && state.pending ? state.pending.host : null,
        problem, endedByService: state.ended === 'service', sentAt, lastOkAt: state.lastOkAt, failing: down, refused,
        order: state.order && { version: state.order.version, state: state.order.state, reason: state.order.reason } };
    },
  };
}

module.exports = { createRemoteWatch, parseCode, SUIVI_SINCE, CALM_MS };
