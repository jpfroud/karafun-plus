'use strict';
// « On te reconnaît la prochaine fois » : la clé que le téléphone garde (visage,
// empreinte ou code ; WebAuthn), vérifiée ici sans dépendance. Le bar ne reçoit qu'une
// clé publique : ni visage ni empreinte. Le rangement est dans lib/sung-songs.js.
//
// Pas de vérification exigée du visage ou du code (drapeau UV) : hors de Safari, l'iPhone
// ne la fait pas toujours quand il propose la clé au-dessus du clavier
// (developer.apple.com/forums/thread/813784). Le compteur est ignoré : une clé
// synchronisée n'en tient pas.
const crypto = require('crypto');

const CHALLENGE_MS = 5 * 60 * 1000;
const CHALLENGES_MAX = 2000;
const FAILS_MAX = 200; // essais refusés par adresse, en dix minutes : tout un bar partage la sienne
const FAILS_MS = 10 * 60 * 1000;
const RESPONSE_MAX = 32 * 1024;
const ES256 = -7, RS256 = -257;
const sha256 = value => crypto.createHash('sha256').update(value).digest();
const refusal = () => Object.assign(new Error('Ton téléphone n’a pas été reconnu. Donne ton prénom.'), { code: 'KEY_REFUSED' });

function bytes(value, max = RESPONSE_MAX) {
  if (typeof value !== 'string' || !value.length || value.length > max || !/^[A-Za-z0-9_-]+$/.test(value)) throw refusal();
  return Buffer.from(value, 'base64url');
}

// Le peu de CBOR dont WebAuthn se sert : longueurs définies seulement, chaque lecture bornée.
function decode(data, at = 0, depth = 0) {
  if (depth > 8 || at >= data.length) throw refusal();
  const major = data[at] >> 5, info = data[at] & 31;
  at++;
  let size = info;
  if (info >= 24) {
    const wide = { 24: 1, 25: 2, 26: 4 }[info];
    if (!wide || at + wide > data.length) throw refusal();
    size = data.readUIntBE(at, wide);
    at += wide;
  }
  if (major === 0) return { value: size, at };
  if (major === 1) return { value: -1 - size, at };
  if (major === 2 || major === 3) {
    if (at + size > data.length) throw refusal();
    const part = data.subarray(at, at + size);
    return { value: major === 2 ? part : part.toString('utf8'), at: at + size };
  }
  if (major === 4 || major === 5) {
    if (size > 64) throw refusal();
    const out = major === 4 ? [] : new Map();
    for (let i = 0; i < size; i++) {
      const first = decode(data, at, depth + 1);
      if (major === 4) { out.push(first.value); at = first.at; continue; }
      const second = decode(data, first.at, depth + 1);
      out.set(first.value, second.value);
      at = second.at;
    }
    return { value: out, at };
  }
  if (major === 7 && info >= 20 && info <= 22) return { value: [false, true, null][info - 20], at };
  throw refusal();
}

// Clé publique du téléphone, dans les deux formes demandées ; toute autre est refusée.
function publicKey(cose) {
  if (!(cose instanceof Map)) throw refusal();
  const part = (index, least, most) => {
    const value = cose.get(index);
    if (!Buffer.isBuffer(value) || value.length < least || value.length > most) throw refusal();
    return value.toString('base64url');
  };
  let jwk;
  if (cose.get(3) === ES256 && cose.get(1) === 2 && cose.get(-1) === 1) jwk = { kty: 'EC', crv: 'P-256', x: part(-2, 32, 32), y: part(-3, 32, 32) };
  else if (cose.get(3) === RS256 && cose.get(1) === 3) jwk = { kty: 'RSA', n: part(-1, 256, 512), e: part(-2, 1, 4) };
  else throw refusal();
  try { crypto.createPublicKey({ key: jwk, format: 'jwk' }); } catch (_) { throw refusal(); }
  return jwk;
}

function createPasskeys({ base, now = Date.now }) {
  // Créer et relire à part : des milliers de lectures n'effacent pas une création en cours.
  const pools = { 'webauthn.create': new Map(), 'webauthn.get': new Map() }; // empreinte du défi → { owner, user, until }
  const fails = new Map(); // adresse → [instants]
  // Une clé ne vit que sur une adresse HTTPS (ou localhost), et n'y vaut que là.
  function site() {
    let url;
    try { url = new URL(base()); } catch (_) { return null; }
    return url.protocol === 'https:' || url.hostname === 'localhost' ? { id: url.hostname, origin: url.origin } : null;
  }
  function challenge(kind, owner = '', user = '') {
    const value = crypto.randomBytes(32).toString('base64url'), challenges = pools[kind];
    for (const [key, row] of challenges) if (row.until <= now()) challenges.delete(key);
    while (challenges.size >= CHALLENGES_MAX) challenges.delete(challenges.keys().next().value);
    challenges.set(sha256(value).toString('hex'), { owner, user, until: now() + CHALLENGE_MS });
    return value;
  }
  // Un défi sert une fois, réussi ou non.
  function spend(value, kind, owner) {
    if (typeof value !== 'string') throw refusal();
    const key = sha256(value).toString('hex'), challenges = pools[kind], row = challenges.get(key);
    challenges.delete(key);
    if (!row || row.owner !== owner || row.until <= now()) throw refusal();
    return row;
  }
  const recent = who => (fails.get(who) || []).filter(at => now() - at < FAILS_MS);
  function attempt(who, act) {
    if (recent(who).length >= FAILS_MAX) throw Object.assign(new Error('Trop d’essais. Donne ton prénom.'), { code: 'KEY_REFUSED' });
    try { return act(); } catch (error) {
      if (error.code === 'KEY_REFUSED') {
        for (const [key, list] of fails) if (now() - list.at(-1) >= FAILS_MS) fails.delete(key);
        if (fails.size < CHALLENGES_MAX || fails.has(who)) fails.set(who, [...recent(who), now()]);
      }
      throw error;
    }
  }
  function client(response, type, owner = '') {
    const raw = bytes(response?.clientDataJSON), here = site();
    let data;
    try { data = JSON.parse(raw.toString('utf8')); } catch (_) { throw refusal(); }
    if (!here || data?.type !== type || data.origin !== here.origin || data.crossOrigin === true) throw refusal();
    return { raw, here, row: spend(data.challenge, type, owner) };
  }
  // Données du téléphone : cette adresse, et un geste de la personne (drapeau UP).
  function device(data, here) {
    if (data.length < 37 || !crypto.timingSafeEqual(data.subarray(0, 32), sha256(here.id)) || !(data[32] & 1)) throw refusal();
    return data[32];
  }

  // Demande de création. `owner` : la personne et le téléphone qui la demandent.
  function ask(owner, { name, bar, exclude = [] }) {
    const here = site(), user = crypto.randomBytes(32).toString('base64url');
    if (!here) throw refusal();
    const label = [name, bar].filter(Boolean).join(' · ');
    return { rp: { id: here.id, name: bar || here.id }, user: { id: user, name: label, displayName: name },
      challenge: challenge('webauthn.create', owner, user), pubKeyCredParams: [ES256, RS256].map(alg => ({ type: 'public-key', alg })),
      timeout: CHALLENGE_MS, attestation: 'none', excludeCredentials: exclude.map(id => ({ type: 'public-key', id })),
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' } };
  }
  // La clé neuve, vérifiée : { id, jwk, user, rp }.
  function accept(owner, credential) {
    const { here, row } = client(credential?.response, 'webauthn.create', owner);
    const data = decode(bytes(credential.response.attestationObject)).value?.get?.('authData');
    if (!Buffer.isBuffer(data) || !(device(data, here) & 64) || data.length < 55) throw refusal();
    const size = data.readUInt16BE(53);
    if (size < 16 || size > 1023 || data.length <= 55 + size) throw refusal();
    return { id: data.subarray(55, 55 + size).toString('base64url'), jwk: publicKey(decode(data, 55 + size).value), user: row.user, rp: here.id };
  }
  // `allow` : les seules clés à proposer ; vide, toutes celles de cette adresse.
  const look = (allow = []) => {
    const here = site();
    if (!here) throw refusal();
    return { rpId: here.id, challenge: challenge('webauthn.get'), timeout: CHALLENGE_MS, userVerification: 'preferred',
      ...(allow.length ? { allowCredentials: allow.map(id => ({ type: 'public-key', id })) } : {}) };
  };
  // `keyOf(id)` : la clé gardée, ou null. Rend celle qui a signé ; inconnue : KEY_UNKNOWN.
  function check(credential, keyOf) {
    const { raw, here } = client(credential?.response, 'webauthn.get');
    const id = bytes(credential.id, 1400).toString('base64url'), data = bytes(credential.response.authenticatorData);
    device(data, here);
    const key = keyOf(id);
    if (!key || key.rp !== here.id) throw Object.assign(new Error('On ne te retrouve pas sur ce téléphone. Donne ton prénom.'), { code: 'KEY_UNKNOWN' });
    const user = credential.response.userHandle;
    let good = false;
    try {
      good = (user === undefined || user === null || user === '' || user === key.user) &&
        crypto.verify('sha256', Buffer.concat([data, sha256(raw)]), crypto.createPublicKey({ key: key.jwk, format: 'jwk' }), bytes(credential.response.signature));
    } catch (_) { /* signature illisible */ }
    if (!good) throw refusal();
    return key;
  }
  return { site, ask, accept, look, check, attempt };
}

module.exports = { createPasskeys, CHALLENGE_MS };
