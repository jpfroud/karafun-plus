'use strict';
// Notifications web (demande du gérant du 25 décembre 2026). Une page ne
// prévient que tant qu'elle tourne, et le téléphone l'endort dès qu'elle est
// réduite : ce serveur passe donc par le service de notifications du navigateur
// (Apple, Google, Mozilla, Microsoft), qui réveille le téléphone. Chaque message
// est chiffré pour le seul téléphone visé (RFC 8291) et signé par la clé de ce
// serveur (VAPID, RFC 8292) : le service le transporte sans pouvoir le lire.
// Le module crypto de Node suffit, sans dépendance de plus.
const crypto = require('node:crypto');

const CURVE = 'prime256v1';
const RECORD = 4096;            // un seul bloc : la taille que tous les services acceptent
const TEXT_MAX = RECORD - 103;  // moins l'en-tête (86), le sceau (16) et la marque de fin (1)
const HOUR = 3600000;
// Seuls hôtes appelés : l'adresse vient du téléphone, et ce serveur ne doit
// jamais servir à joindre autre chose (réseau du bar, site tiers).
const SERVICES = [
  /^web\.push\.apple\.com$|\.push\.apple\.com$/,          // Safari, iPhone et iPad
  /^fcm\.googleapis\.com$|^jmt17\.google\.com$/,          // Chrome, Samsung Internet… ; Chrome Bêta et Dev
  /^updates\.push\.services\.mozilla\.com$/,              // Firefox
  /\.notify\.windows\.com$/,                              // Edge
];

// Octets d'un texte base64url de la longueur attendue, sinon null.
function bytes(text, length) {
  const data = typeof text === 'string' && /^[A-Za-z0-9_-]+$/.test(text) ? Buffer.from(text, 'base64url') : null;
  return data?.length === length ? data : null;
}

function ecdhOf(privateKey) {
  const ecdh = crypto.createECDH(CURVE);
  if (privateKey) ecdh.setPrivateKey(privateKey);
  else ecdh.generateKeys();
  return ecdh;
}
const pair = ecdh => ({ publicKey: ecdh.getPublicKey('base64url'),
  privateKey: Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32).toString('base64url') });

const newKeys = () => pair(ecdhOf());
// Paire relue sur le disque : null si elle est abîmée ou dépareillée.
function readKeys(value) {
  const privateKey = bytes(value?.privateKey, 32);
  try {
    const keys = privateKey && pair(ecdhOf(privateKey));
    return keys && keys.publicKey === value.publicKey ? keys : null;
  } catch { return null; }
}

// Abonnement donné par un navigateur, réduit à ce qui sert ; null s'il est
// inutilisable ou vise un hôte inconnu.
function checkSubscription(value) {
  const { endpoint, keys } = value || {};
  if (typeof endpoint !== 'string' || endpoint.length > 1000 || !URL.canParse(endpoint)) return null;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || endpoint.includes('#')) return null;
  if (!SERVICES.some(host => host.test(url.hostname))) return null;
  const point = bytes(keys?.p256dh, 65);
  if (!point || !bytes(keys?.auth, 16)) return null;
  try { crypto.ECDH.convertKey(point, CURVE); } catch { return null; } // hors de la courbe
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

// RFC 8291 (aes128gcm) : clé d'un seul envoi, dérivée avec celles du téléphone.
// `salt` et `senderPrivate` ne sont donnés que par l'essai de l'annexe A.
function encrypt(text, { p256dh, auth }, { salt = crypto.randomBytes(16), senderPrivate = null } = {}) {
  const data = Buffer.from(text);
  if (data.length > TEXT_MAX) throw new Error('Notification trop longue.');
  const phone = Buffer.from(p256dh, 'base64url');
  const sender = ecdhOf(senderPrivate);
  const senderPublic = sender.getPublicKey();
  const hkdf = (secret, seed, info, length) => Buffer.from(crypto.hkdfSync('sha256', secret, seed, info, length));
  const secret = hkdf(sender.computeSecret(phone), Buffer.from(auth, 'base64url'),
    Buffer.concat([Buffer.from('WebPush: info\0'), phone, senderPublic]), 32);
  const cipher = crypto.createCipheriv('aes-128-gcm', hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16),
    hkdf(secret, salt, 'Content-Encoding: nonce\0', 12));
  const size = Buffer.alloc(5);
  size.writeUInt32BE(RECORD);
  size[4] = senderPublic.length;
  return Buffer.concat([salt, size, senderPublic, cipher.update(data), cipher.update(Buffer.of(2)), cipher.final(), cipher.getAuthTag()]);
}

// Signature VAPID : une par service et par heure (Apple refuse un jeton refait
// plus souvent), valable douze heures. `subject` : l'adresse https du site,
// que le service peut joindre en cas d'abus.
const signatures = new Map();
function authorization(endpoint, keys, subject, now = Date.now()) {
  const audience = new URL(endpoint).origin, hour = Math.floor(now / HOUR);
  const id = [keys.publicKey, subject, audience].join(' ');
  if (signatures.get(id)?.hour === hour) return signatures.get(id).value;
  for (const [known, signature] of signatures) if (signature.hour !== hour) signatures.delete(known);
  const point = Buffer.from(keys.publicKey, 'base64url');
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: keys.privateKey,
    x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
  const token = [{ typ: 'JWT', alg: 'ES256' }, { aud: audience, exp: (hour + 12) * HOUR / 1000, sub: subject }]
    .map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
  const signature = crypto.sign('sha256', Buffer.from(token), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const value = `vapid t=${token}.${signature}, k=${keys.publicKey}`;
  signatures.set(id, { hour, value });
  return value;
}

// Un message (objet JSON) à un téléphone. `ttl` : secondes pendant lesquelles
// le service le garde si le téléphone est éteint ; `topic` : un message non
// remis du même sujet est remplacé. Rend le code HTTP, 0 sans réponse ; 404 et
// 410 : cet abonnement n'existe plus (isGone).
async function send({ endpoint, p256dh, auth }, message, { keys, subject, ttl = 3600, topic = '', now = Date.now(),
  fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  const body = encrypt(JSON.stringify(message), { p256dh, auth });
  const headers = { Authorization: authorization(endpoint, keys, subject, now), 'Content-Type': 'application/octet-stream',
    'Content-Encoding': 'aes128gcm', TTL: String(ttl), Urgency: 'high',
    // Sujet haché : 32 caractères au plus, et rien à y lire pour le service.
    ...(topic ? { Topic: crypto.createHash('sha256').update(topic).digest('base64url').slice(0, 32) } : {}) };
  try {
    const response = await fetchImpl(endpoint, { method: 'POST', redirect: 'manual', headers, body, signal: AbortSignal.timeout(timeoutMs) });
    response.body?.cancel().catch(() => {});
    return response.status;
  } catch { return 0; }
}
const isGone = status => status === 404 || status === 410;

module.exports = { newKeys, readKeys, checkSubscription, encrypt, authorization, send, isGone };
