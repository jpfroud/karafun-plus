'use strict';
// Musique d'ambiance Spotify pendant les silences du karaoké.
//
// L'application parle à l'API Web de Spotify (Spotify Connect) : elle lit
// l'état réel du lecteur avant d'agir, et commande l'appareil choisi par le
// bar, où qu'il soit (ce PC, celui de KaraFun ou une enceinte connectée).
// La connexion utilise le parcours PKCE : seul l'identifiant public de
// l'application Spotify du bar est nécessaire, jamais de secret. Le jeton de
// renouvellement reste dans data/ et n'est jamais renvoyé à la page.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const SCOPES = 'user-read-playback-state user-modify-playback-state';
// resumeDelaySec : silence avant la relance, une fois la file vide ;
// pauseLeadSec : silence entre la coupure de Spotify et le lancement d'un titre.
const DEFAULTS = { autoResume: true, autoPause: true, resumeDelaySec: 3, pauseLeadSec: 2 };
const CONFIG_VERSION = 2; // enregistrée avec les réglages, voir _load
// Après un échec, plus d'appel automatique pendant 30 s, puis 1, 2, 4 min…
const BACKOFF_FIRST_MS = 30000;
const BACKOFF_MAX_MS = 5 * 60000;
// Vérification de la connexion et de l'appareil (liste des appareils et état
// du lecteur) : toutes les minutes quand rien d'autre ne se passe.
const HEALTH_EVERY_MS = 60000;

class SpotifyError extends Error {
  constructor(message, { status = 0, retryAfterSec = 0 } = {}) {
    super(message);
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

// Messages lisibles au bar pour les réponses connues de Spotify.
function explain(status, reason = '') {
  if (status === 401) return 'Connexion Spotify expirée : reconnecte Spotify depuis la page du bar.';
  if (status === 403 && /not registered/i.test(reason)) {
    return 'Ce compte Spotify n’est pas autorisé : connecte-toi avec le compte qui a créé l’application Spotify, ou ajoute-le dans son onglet « User Management ».';
  }
  if (status === 403) return /PREMIUM/i.test(reason) ? 'Spotify refuse la commande : un abonnement Premium est nécessaire.' :
    'Spotify refuse la commande pour ce compte.';
  if (status === 404) return 'Aucun appareil Spotify actif : ouvre Spotify sur l’appareil choisi, puis réessaie.';
  if (status === 429) return 'Spotify demande de patienter avant la prochaine commande.';
  return `Spotify ne répond pas correctement (${status || 'réseau'}).`;
}

class SpotifyLink {
  constructor({ file = null, fetchImpl = globalThis.fetch, now = Date.now, log = () => {} } = {}) {
    this.file = file;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.log = log;
    this.config = { clientId: '', refreshToken: '', deviceId: '', deviceName: '', deviceType: '', ...DEFAULTS };
    this.access = null;       // { token, expiresAt } en mémoire seulement
    this.pendingAuth = null;  // { state, verifier, redirectUri, at }
    this.lastError = null;
    this.lastAction = null;   // { kind, at, ok }
    this.player = null;       // dernier état lu : { isPlaying, device, track, at }
    this.deviceList = [];     // dernière liste des appareils, gardée pour la page du bar
    // Dernière vérification : « ready » (appareil prêt), « no-device » (aucun
    // appareil à commander), « error » (Spotify injoignable, ou refus avec
    // son code dans `status`), « unknown »
    // (pas encore vérifié). « disconnected » se déduit de la connexion.
    this.health = { state: 'unknown', device: null, checkedAt: 0, message: null };
    this.failures = 0;        // échecs d'affilée
    this.waitUntil = 0;       // pas d'appel automatique avant (échecs, 429)
    this.blockedUntil = 0;    // Spotify demande de patienter (429) : même la pause attend
    this.refreshing = null;   // renouvellement du jeton en cours
    this.authorizing = null;  // échange du code de connexion en cours
    this.generation = 0;      // change à chaque déconnexion : un jeton en route est ignoré
    this._load();
  }

  _load() {
    if (!this.file) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved && typeof saved === 'object') {
        const clean = this._clean(saved);
        // Réglages enregistrés avant la v0.4 (relance seulement file vide, sans
        // numéro de version) : le délai resté à l'ancien défaut de 15 s passe au
        // nouveau ; un autre choix, ou un réglage plus récent, est gardé.
        if (!(saved.configVersion >= 2) && clean.resumeDelaySec === 15) clean.resumeDelaySec = DEFAULTS.resumeDelaySec;
        this.config = { ...this.config, ...clean };
      }
    } catch (_) { /* pas encore configuré */ }
  }

  _clean(value) {
    const out = {};
    if (typeof value.clientId === 'string' && /^[A-Za-z0-9]{16,64}$/.test(value.clientId)) out.clientId = value.clientId;
    if (typeof value.refreshToken === 'string' && value.refreshToken.length < 2000) out.refreshToken = value.refreshToken;
    if (typeof value.deviceId === 'string' && value.deviceId.length < 200) out.deviceId = value.deviceId;
    if (typeof value.deviceName === 'string') out.deviceName = value.deviceName.slice(0, 80);
    if (typeof value.deviceType === 'string') out.deviceType = value.deviceType.slice(0, 40);
    if (typeof value.autoResume === 'boolean') out.autoResume = value.autoResume;
    if (typeof value.autoPause === 'boolean') out.autoPause = value.autoPause;
    if (Number.isInteger(value.resumeDelaySec) && value.resumeDelaySec >= 0 && value.resumeDelaySec <= 300) out.resumeDelaySec = value.resumeDelaySec;
    if (Number.isInteger(value.pauseLeadSec) && value.pauseLeadSec >= 0 && value.pauseLeadSec <= 10) out.pauseLeadSec = value.pauseLeadSec;
    return out;
  }

  _save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ ...this.config, configVersion: CONFIG_VERSION }));
    fs.renameSync(temporary, this.file);
  }

  get configured() { return !!this.config.clientId; }
  get connected() { return !!(this.config.clientId && this.config.refreshToken); }
  // Spotify a échoué récemment ou demande de patienter : la boucle
  // automatique attend ; les boutons du bar restent utilisables.
  get waiting() { return this.now() < this.waitUntil; }
  get blocked() { return this.now() < this.blockedUntil; }
  // Vérification à faire : jamais faite, en échec, ou plus vieille d'une minute
  // (la boucle automatique respecte en plus `waiting` et `blocked`).
  get checkDue() {
    return this.health.state === 'unknown' || this.health.state === 'error' || this.now() - this.health.checkedAt >= HEALTH_EVERY_MS;
  }

  setClientId(clientId) {
    const value = String(clientId || '').trim();
    if (!/^[A-Za-z0-9]{16,64}$/.test(value)) throw new Error('Identifiant Spotify invalide : copie le « Client ID » de ton application Spotify.');
    if (value !== this.config.clientId) {
      this.config = { ...this.config, clientId: value, refreshToken: '', deviceId: '', deviceName: '', deviceType: '' };
      this.access = null;
      this._forget();
      this.generation++;
    }
    this._save();
  }

  setOptions(options = {}) {
    const next = this._clean({ ...this.config, ...options });
    if ('resumeDelaySec' in options && next.resumeDelaySec !== Number(options.resumeDelaySec)) {
      throw new Error('Le délai avant de relancer Spotify doit être entre 0 et 300 secondes.');
    }
    if ('pauseLeadSec' in options && next.pauseLeadSec !== Number(options.pauseLeadSec)) {
      throw new Error('Le silence entre Spotify et un titre doit être entre 0 et 10 secondes.');
    }
    // Écriture impossible : rien ne change, ni en mémoire ni sur le disque.
    const before = this.config;
    this.config = { ...this.config, ...next };
    try { this._save(); } catch (error) { this.config = before; throw error; }
  }

  // Choix du bar. Le type vient de la dernière liste : il départage deux
  // appareils du même nom quand l'identifiant change.
  setDevice(deviceId, deviceName) {
    const id = String(deviceId || '').slice(0, 200);
    const listed = id ? this.deviceList.find(d => d.id === id) : null;
    this.config.deviceId = id;
    this.config.deviceName = (String(deviceName || '') || listed?.name || '').slice(0, 80);
    this.config.deviceType = listed?.type || '';
    this._save();
  }

  // Liste, vérification et dernier titre lu oubliés (déconnexion, autre
  // application).
  _forget() {
    this.deviceList = [];
    this.health = { state: 'unknown', device: null, checkedAt: 0, message: null };
    this.player = null;
  }

  disconnect() {
    this.config = { ...this.config, refreshToken: '', deviceId: '', deviceName: '', deviceType: '' };
    this.access = null;
    this._forget();
    this.lastError = null;
    this.failures = 0;
    this.waitUntil = 0;
    this.blockedUntil = 0;
    this.generation++;
    this._save();
  }

  // Adresse de connexion à ouvrir. Spotify n'accepte comme retour qu'une adresse
  // https://, ou la boucle locale http://127.0.0.1:<port> (server.js, spotifyRedirect).
  authUrl(redirectUri) {
    if (!this.configured) throw new Error('Indique d’abord le Client ID de l’application Spotify du bar.');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(16).toString('base64url');
    this.pendingAuth = { state, verifier, redirectUri, at: this.now() };
    const url = new URL('/authorize', ACCOUNTS);
    for (const [key, value] of Object.entries({ client_id: this.config.clientId, response_type: 'code',
      redirect_uri: redirectUri, code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES, state })) {
      url.searchParams.set(key, value);
    }
    return url.href;
  }

  async _token(form) {
    const generation = this.generation;
    const response = await this.fetchImpl(`${ACCOUNTS}/api/token`, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.config.clientId, ...form }).toString(),
      signal: AbortSignal.timeout(10000) });
    const data = await response.json().catch(() => ({}));
    // Déconnecté ou autre application pendant la demande, ou jeton remplacé
    // entre-temps (nouvelle connexion) : ne rien garder.
    if (generation !== this.generation ||
        (form.grant_type === 'refresh_token' && this.config.refreshToken !== form.refresh_token)) {
      throw new SpotifyError('Connexion Spotify changée pendant la demande.');
    }
    if (!response.ok || !data.access_token) {
      if (data.error === 'invalid_grant' && form.grant_type === 'refresh_token' &&
          this.config.refreshToken === form.refresh_token) {
        // Accès retiré dans Spotify : inutile de redemander ce jeton.
        this.config.refreshToken = '';
        this.access = null;
        this.player = null;
        this._save();
        this.log('Spotify a refusé le jeton enregistré : reconnecte Spotify depuis la page du bar.');
      }
      throw new SpotifyError(data.error === 'invalid_grant' ? 'Connexion Spotify refusée ou expirée : reconnecte Spotify.' :
        `Connexion Spotify impossible (${data.error_description || data.error || response.status})${response.status < 500 ? ' : vérifie le « Client ID », puis réessaie' : ''}.`, { status: response.status });
    }
    this.access = { token: data.access_token, expiresAt: this.now() + (Number(data.expires_in) || 3600) * 1000 - 60000 };
    if (data.refresh_token) this.config.refreshToken = data.refresh_token;
    this._save();
    return this.access.token;
  }

  async finishAuth({ code, state }) {
    const pending = this.pendingAuth;
    if (!pending || !state || state !== pending.state || this.now() - pending.at > 10 * 60000) {
      throw new Error('Connexion Spotify expirée : relance-la depuis la page du bar.');
    }
    this.pendingAuth = null;
    // Un renouvellement en route pour l'ancienne connexion ne l'écrase pas,
    // et aucun nouveau ne part avant la fin de cet échange.
    this.generation++;
    this.access = null;
    this.refreshing = null;
    this.authorizing = this._token({ grant_type: 'authorization_code', code: String(code || ''),
      redirect_uri: pending.redirectUri, code_verifier: pending.verifier });
    try { await this.authorizing; } finally { this.authorizing = null; }
    this.lastError = null;
    // Nouvelle connexion : vérifiée au prochain passage de la boucle.
    this.health = { ...this.health, state: 'unknown', status: undefined };
    this.failures = 0;
    this.waitUntil = 0;
    this.blockedUntil = 0;
  }

  // Un seul renouvellement à la fois : la boucle automatique et un bouton du
  // bar partagent la même demande (Spotify peut changer le jeton à chaque fois).
  async _accessToken() {
    if (this.authorizing) await this.authorizing.catch(() => {});
    if (!this.connected) throw new SpotifyError('Spotify n’est pas connecté.');
    if (this.access && this.now() < this.access.expiresAt) return this.access.token;
    if (!this.refreshing || this.refreshing.generation !== this.generation) {
      const refreshing = this._token({ grant_type: 'refresh_token', refresh_token: this.config.refreshToken })
        .finally(() => { if (this.refreshing === refreshing) this.refreshing = null; });
      refreshing.generation = this.generation;
      this.refreshing = refreshing;
    }
    return this.refreshing;
  }

  async _api(method, route, body) {
    const generation = this.generation;
    try {
      const data = await this._request(method, route, body);
      this.failures = 0;
      this.waitUntil = 0;
      this.blockedUntil = 0;
      // Spotify répond de nouveau : la vérification suivante dira où on en est.
      if (this.health.state === 'error') this.health = { ...this.health, state: 'unknown', status: undefined };
      return data;
    } catch (error) {
      // Échec d'une connexion déjà remplacée : sans effet sur la nouvelle.
      if (generation !== this.generation) throw error;
      this.failures++;
      this.waitUntil = this.now() + Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** (this.failures - 1));
      if (error.retryAfterSec > 0) {
        this.blockedUntil = this.now() + Math.min(error.retryAfterSec, 3600) * 1000;
        this.waitUntil = Math.max(this.waitUntil, this.blockedUntil);
      }
      // Réseau, panne de Spotify ou demande de patienter : injoignable.
      if (!error.status || error.status >= 500 || error.status === 429) this._setHealth('error', { message: error.message });
      throw error;
    }
  }

  async _request(method, route, body = undefined, retried = false) {
    const token = await this._accessToken();
    const response = await this.fetchImpl(`${API}${route}`, { method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) });
    if (response.status === 401 && !retried) { this.access = null; return this._request(method, route, body, true); }
    if (response.status === 204 || response.status === 202) return null;
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    if (!response.ok) {
      throw new SpotifyError(explain(response.status, data?.error?.reason || data?.error?.message || (data ? '' : text.slice(0, 200))), {
        status: response.status, retryAfterSec: Number(response.headers?.get?.('retry-after')) || 0 });
    }
    return data;
  }

  async readPlayer() {
    const data = await this._api('GET', '/me/player');
    this.player = { isPlaying: !!data?.is_playing, at: this.now(),
      device: data?.device ? { id: data.device.id, name: String(data.device.name || '').slice(0, 80) } : null,
      track: data?.item ? { title: String(data.item.name || '').slice(0, 100),
        artist: String(data.item.artists?.map(a => a.name).join(', ') || '').slice(0, 100) } : null };
    return this.player;
  }

  async devices() {
    const data = await this._api('GET', '/me/player/devices');
    this.deviceList = (Array.isArray(data?.devices) ? data.devices : []).filter(d => d && d.id).map(d => ({
      id: String(d.id), name: String(d.name || 'Appareil').slice(0, 80), type: String(d.type || '').slice(0, 40),
      active: !!d.is_active }));
    return this.deviceList;
  }

  // Appareil à commander d'après la liste. L'identifiant enregistré n'y est
  // plus (Spotify le change parfois) : l'appareil du même nom est repris
  // (même type, puis actif de préférence) et enregistré, sans effacer le nom.
  // Sans choix du bar : l'appareil actif, ou le seul de la liste.
  resolveDevice(list = this.deviceList) {
    const { deviceId, deviceName, deviceType } = this.config;
    if (!deviceId) return list.find(d => d.active) || (list.length === 1 ? list[0] : null);
    const same = list.find(d => d.id === deviceId);
    if (same) return same;
    const name = String(deviceName || '').trim().toLowerCase();
    const score = d => (deviceType && d.type === deviceType ? 2 : 0) + (d.active ? 1 : 0);
    const found = name ? list.filter(d => d.name.trim().toLowerCase() === name).sort((a, b) => score(b) - score(a))[0] : null;
    if (!found) return null;
    this.config.deviceId = found.id;
    if (found.type) this.config.deviceType = found.type;
    this._save();
    this.log(`Appareil Spotify retrouvé : ${found.name}`);
    return found;
  }

  // `status` : code HTTP d'un refus de Spotify (il a répondu), absent quand
  // il est injoignable (réseau, 5xx, 429).
  _setHealth(state, { device = null, message = null, checked = false, status = 0 } = {}) {
    const at = this.now();
    this.health = { state, device: device ? { id: device.id, name: device.name, active: !!device.active } : null,
      checkedAt: checked ? at : this.health.checkedAt, message,
      ...(status ? { status } : {}) };
  }

  // Liste des appareils et état du lecteur : le jeton marche-t-il, l'appareil
  // choisi est-il là ? Une vérification réussie efface l'erreur précédente.
  // Rend l'état vu par la page, et `adopted` si l'appareil a été repris.
  async checkHealth() {
    if (!this.connected) return this.healthView();
    const generation = this.generation;
    const before = this.config.deviceId;
    try {
      const list = await this.devices();
      await this.readPlayer();
      if (generation !== this.generation) return this.healthView();
      const target = this.resolveDevice(list);
      this.lastError = null;
      this._setHealth(target ? 'ready' : 'no-device', { device: target || this._wanted(), checked: true });
    } catch (error) {
      if (generation !== this.generation) return this.healthView();
      this.lastError = error.message;
      // Même partage que _api : réseau, 5xx et 429 = injoignable ; tout autre
      // code = Spotify a répondu en refusant (jeton, compte, Premium…).
      const refused = error.status && error.status < 500 && error.status !== 429 ? error.status : 0;
      this._setHealth('error', { message: error.message, checked: true, status: refused });
    }
    return { ...this.healthView(), adopted: before !== this.config.deviceId };
  }

  // Appareil choisi par le bar, tel qu'enregistré (même absent de la liste).
  _wanted() {
    return this.config.deviceId ? { id: this.config.deviceId, name: this.config.deviceName, active: false } : null;
  }

  healthView() {
    if (!this.connected) return { state: 'disconnected', device: null, checkedAt: this.health.checkedAt, retryAt: 0, message: null };
    return { ...this.health, retryAt: this.health.state === 'error' ? Math.max(this.waitUntil, this.now()) : 0 };
  }

  _deviceQuery() {
    return this.config.deviceId ? `?device_id=${encodeURIComponent(this.config.deviceId)}` : '';
  }

  // Ne commande que si l'état réel de Spotify l'exige.
  async resume() {
    return this._act('resume', async () => {
      const player = await this.readPlayer();
      if (player.isPlaying) return 'already';
      try {
        await this._command('PUT', `/me/player/play${this._deviceQuery()}`);
      } catch (error) {
        if (error.status !== 404) throw error;
        // Identifiant périmé ou plus d'appareil actif : la liste dit où jouer,
        // puis un seul nouvel essai, par transfert (marche même sans appareil actif).
        const target = this.resolveDevice(await this.devices());
        if (!target) { this._setHealth('no-device', { device: this._wanted() }); throw error; }
        await this._command('PUT', '/me/player', { device_ids: [target.id], play: true });
        this._setHealth('ready', { device: target });
      }
      this.player = { ...player, isPlaying: true, at: this.now() };
      return 'done';
    });
  }

  async pause() {
    return this._act('pause', async () => {
      const player = await this.readPlayer();
      if (!player.isPlaying) return 'already';
      await this._command('PUT', `/me/player/pause${player.device?.id ? `?device_id=${encodeURIComponent(player.device.id)}` : ''}`);
      this.player = { ...player, isPlaying: false, at: this.now() };
      return 'done';
    });
  }

  // Commande de l'action (lecture, transfert, pause), pas la lecture du
  // lecteur ni la liste des appareils : son échec est marqué (actionCall)
  // pour SpotifyAutomation.recover.
  _command(...call) {
    return this._api(...call).catch(error => { error.actionCall = true; throw error; });
  }

  async _act(kind, work) {
    try {
      const result = await work();
      this.lastAction = { kind, result, at: this.now(), ok: true };
      this.lastError = null;
      return result;
    } catch (error) {
      this.lastAction = { kind, result: 'error', at: this.now(), ok: false };
      this.lastError = error.message;
      throw error;
    }
  }

  view(redirectUri = null) {
    return { configured: this.configured, connected: this.connected,
      clientId: this.config.clientId || '', redirectUri,
      deviceId: this.config.deviceId || '', deviceName: this.config.deviceName || '', deviceType: this.config.deviceType || '',
      devices: this.deviceList, health: this.healthView(),
      autoResume: this.config.autoResume, autoPause: this.config.autoPause,
      resumeDelaySec: this.config.resumeDelaySec, pauseLeadSec: this.config.pauseLeadSec,
      player: this.player, lastAction: this.lastAction, lastError: this.lastError };
  }
}

// Reprise d'une relance abandonnée (SpotifyAutomation.recover) : au plus une
// par 10 minutes dans une même période (silence, chanson…).
const RECOVER_EVERY_MS = 10 * 60000;

// Décide quand agir, à partir de l'état de KaraFun : « singing » (un titre
// joue ou est en pause), « between » (rien ne joue mais un titre suivant
// arrive : Spotify n'est pas relancé entre deux chansons), « silent » (file
// vide ou bar fermé : plus rien ne sera lancé), « battle » (rien ne joue et la
// Battle attend le bar : prête en tête de KaraFun, ou finie avant le titre
// suivant ; relance comme en silence), « unknown » (KaraFun déconnecté : on ne
// touche à rien). Une seule action par période : si le bar coupe lui-même
// Spotify pendant un silence, l'application ne le relance pas.
// Une période vaut pour une scène (`stage` : clé du titre sur scène, null pour
// une scène libre ; undefined : rien de vu, KaraFun déconnecté) : un autre
// titre, ou le silence après un titre, en ouvre une nouvelle, même sans autre
// état vu entre les deux (titre suivant enchaîné, alerte).
// « blind » (message de KaraFun illisible : ce que voit la file est peut-être
// figé) n'ouvre pas de période d'après l'état : rien n'est fait, et la
// période d'avant l'alerte continue, avec le choix du bar (handled), tant que
// la scène vue ne change pas. Un changement de scène vu pendant l'alerte
// (l'état de KaraFun se lit encore quand seule sa file est illisible) en
// ouvre une, sans action : un choix du bar fait ensuite vaut pour elle, et la
// première vue lisible la reprend si la scène n'a plus changé. Un état figé
// ne montre aucun changement : la fin de l'alerte compare la scène d'avant à
// celle qu'elle montre.
class SpotifyAutomation {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.phase = null;
    this.since = 0;
    this.done = false;
    this.attempts = 0;
    this.retryAt = 0;
    // Dernière action de la période en échec : { action, status, actionCall, checkFailed }.
    this.failure = null;
    this.recoveredAt = -Infinity;
    // Dernière scène vue, changements de scène vus, et le nombre au début de
    // la période en cours.
    this.stage = undefined;
    this.turn = 0;
    this.periodTurn = 0;
  }

  step(karaoke, { autoResume = DEFAULTS.autoResume, autoPause = DEFAULTS.autoPause,
    resumeDelaySec = DEFAULTS.resumeDelaySec } = {}, stage = undefined) {
    const now = this.now();
    this._enter(karaoke, now, stage);
    if (this.done || karaoke === 'unknown' || karaoke === 'blind' || now < this.retryAt) return null;
    if (karaoke === 'singing') return autoPause ? 'pause' : null;
    if ((karaoke === 'silent' || karaoke === 'battle') && autoResume && now - this.since >= resumeDelaySec * 1000) return 'resume';
    return null;
  }

  // Nouvelle période : une action de plus permise (voir plus haut). Pendant
  // l'alerte, seule une scène qui change en ouvre une (« blind »), sans
  // action ; la vue lisible qui suit sans autre changement la reprend telle
  // quelle (son début, le choix du bar), comme la période d'avant l'alerte.
  _enter(karaoke, now = this.now(), stage = undefined) {
    if (stage !== undefined && stage !== this.stage) {
      if (this.stage !== undefined) this.turn++;
      this.stage = stage;
    }
    const sameStage = this.turn === this.periodTurn;
    if (karaoke === 'blind') {
      if (!sameStage) this._open('blind', now);
      return;
    }
    if (sameStage && (karaoke === this.phase || this.phase === 'blind')) {
      this.phase = karaoke;
      return;
    }
    this._open(karaoke, now);
  }

  _open(phase, now) {
    this.phase = phase;
    this.periodTurn = this.turn;
    this.since = now;
    this.done = false;
    this.attempts = 0;
    this.retryAt = 0;
    this.failure = null;
    this.recoveredAt = -Infinity;
  }

  // Le bar a lui-même lancé ou coupé Spotify, ou l'application lance la
  // Battle ou le titre d'après : plus d'action automatique jusqu'au prochain
  // changement (titre qui démarre, ou nouveau silence). `karaoke` : la période
  // en cours, que l'automate n'a peut-être pas encore vue (geste juste après
  // la fin d'un titre ; le serveur ne la donne que pour l'attente de la
  // Battle, ou pendant une alerte, « blind ») ; sans elle, le choix vaut pour
  // la sorte de période que l'automate a vue. `stage` : la scène vue au
  // moment du geste, que le serveur donne toujours : un titre enchaîné que
  // l'automate n'a pas encore vu ouvre la période du geste. Pendant
  // l'alerte, c'est la période de la scène vue au moment du geste (voir plus
  // haut).
  handled(karaoke = this.phase, stage = undefined) {
    this._enter(karaoke, this.now(), stage);
    this.done = true;
    this.failure = null;
  }

  // Résultat de l'action demandée : réussite, ou nouvel essai dans 30 s
  // (trois essais au plus par période). `error` : l'erreur de l'échec.
  settle(ok, error = null) {
    this.attempts++;
    this.failure = ok ? null : { action: this.phase === 'singing' ? 'pause' : 'resume',
      status: Number(error?.status) || 0, actionCall: !!error?.actionCall, checkFailed: false };
    if (ok || this.attempts >= 3) this.done = true;
    else this.retryAt = this.now() + 30000;
  }

  // Vérification de Spotify (appareils, lecteur) en échec depuis l'échec de
  // l'action : sa panne n'était pas propre à l'appel de l'action.
  checkFailed() {
    if (this.failure) this.failure.checkFailed = true;
  }

  // Spotify rétabli (appareil retrouvé, réseau revenu, reconnexion) : l'action
  // de la période, abandonnée ou en attente après un échec, repart tout de
  // suite avec trois nouveaux essais. Un choix du bar (handled) reste respecté.
  // Au plus une fois par 10 minutes dans la période ; jamais quand seul
  // l'appel de relance (lecture, transfert) échoue en 5xx : la vérification
  // réussie n'en dit rien. Une panne du lecteur ou de la liste des appareils,
  // elle, est reprise, comme une pause en échec (sinon Spotify jouerait sur
  // le chanteur toute la chanson). false : rien repris.
  recover() {
    const failure = this.failure;
    if (!failure) return false;
    if (failure.action === 'resume' && failure.actionCall && failure.status >= 500 && !failure.checkFailed) return false;
    const now = this.now();
    if (now - this.recoveredAt < RECOVER_EVERY_MS) return false;
    this.recoveredAt = now;
    this.done = false;
    this.attempts = 0;
    this.retryAt = 0;
    this.failure = null;
    return true;
  }
}

module.exports = { SpotifyLink, SpotifyAutomation, OPTION_DEFAULTS: DEFAULTS };
