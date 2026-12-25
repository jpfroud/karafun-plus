'use strict';
// Envoi des notifications web (demande du gérant du 25 décembre 2026) : le
// message est chiffré pour le seul téléphone visé (RFC 8291, exemple de
// l'annexe A repris octet par octet), signé par la clé de ce serveur (VAPID,
// RFC 8292), et ne part que vers un service de notifications connu.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { newKeys, readKeys, encrypt, authorization, checkSubscription, send, isGone } = require('../lib/web-push');

const raw = text => Buffer.from(text, 'base64url');
// RFC 8291, annexe A.
const RFC = {
  senderPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  phonePublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  phonePrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg', salt: 'DGv6ra1nlYgDCS1FRnbzlw', text: 'When I grow up, I want to be a watermelon',
  header: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  sealed: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
};
const PHONE = { p256dh: RFC.phonePublic, auth: RFC.auth };
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/telephone-fictif';
const NOW = Date.parse('2026-12-25T20:25:07Z');

// Déchiffrement écrit à part du module, comme le fait le téléphone.
function decrypt(body, { privateKey, publicKey, auth }) {
  const salt = body.subarray(0, 16), size = body.readUInt32BE(16), sender = body.subarray(21, 21 + body[20]);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(privateKey);
  const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
  const secret = hmac(hmac(auth, ecdh.computeSecret(sender)), Buffer.concat([Buffer.from('WebPush: info\0'), publicKey, sender, Buffer.of(1)]));
  const prk = hmac(salt, secret);
  const key = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const sealed = body.subarray(21 + body[20]);
  const opened = crypto.createDecipheriv('aes-128-gcm', key, nonce);
  opened.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([opened.update(sealed.subarray(0, -16)), opened.final()]);
  assert.deepEqual([size, plain.at(-1)], [4096, 2], 'un seul bloc, marqué dernier');
  return plain.subarray(0, -1).toString('utf8');
}
const READER = { privateKey: raw(RFC.phonePrivate), publicKey: raw(RFC.phonePublic), auth: raw(RFC.auth) };

test('chiffrement : l’exemple de la RFC 8291, octet par octet', () => {
  const body = encrypt(RFC.text, PHONE, { salt: raw(RFC.salt), senderPrivate: raw(RFC.senderPrivate) });
  assert.deepEqual(body, Buffer.concat([raw(RFC.header), raw(RFC.sealed)]));
});

test('chiffrement : seul le téléphone relit le texte, et chaque envoi a son sel et sa clé', () => {
  const text = 'Léa propose un duo à Max — « Les Champs-Élysées » 🎤';
  const [first, second] = [encrypt(text, PHONE), encrypt(text, PHONE)];
  assert.equal(decrypt(first, READER), text);
  assert.equal(decrypt(second, READER), text);
  assert.notDeepEqual(first.subarray(0, 16), second.subarray(0, 16), 'le sel change');
  assert.notDeepEqual(first.subarray(21, 86), second.subarray(21, 86), 'la clé change');
  assert.throws(() => decrypt(first, { ...READER, auth: crypto.randomBytes(16) }), 'autre secret : illisible');
  assert.throws(() => encrypt('x'.repeat(4000), PHONE), { message: 'Notification trop longue.' });
});

test('clés du serveur : relues telles quelles, une paire abîmée est refusée', () => {
  const keys = newKeys();
  assert.match(keys.publicKey, /^B[A-Za-z0-9_-]{86}$/);
  assert.match(keys.privateKey, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newKeys().privateKey, keys.privateKey);
  assert.deepEqual(readKeys(JSON.parse(JSON.stringify(keys))), keys);
  for (const broken of [null, {}, { ...keys, privateKey: '' }, { ...keys, privateKey: 'AAAA' }, { ...keys, publicKey: newKeys().publicKey },
    { ...keys, privateKey: Buffer.alloc(32).toString('base64url') }, { publicKey: 7, privateKey: 7 }]) assert.equal(readKeys(broken), null);
});

test('signature VAPID : pour ce service, douze heures après l’heure pleine, la même pendant une heure', () => {
  const keys = newKeys();
  const read = value => {
    const [, token, key] = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(value) || assert.fail(value);
    assert.equal(key, keys.publicKey);
    const [head, claims, signature] = token.split('.');
    const point = raw(keys.publicKey);
    const publicKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
    assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw(signature)), 'signature valable');
    return [JSON.parse(raw(head)), JSON.parse(raw(claims))];
  };
  const sign = (at, endpoint = ENDPOINT) => authorization(endpoint, keys, 'https://chant.exemple.fr', at);
  assert.deepEqual(read(sign(NOW)), [{ typ: 'JWT', alg: 'ES256' },
    { aud: 'https://fcm.googleapis.com', exp: Date.parse('2026-12-26T08:00:00Z') / 1000, sub: 'https://chant.exemple.fr' }]);
  // Apple refuse un jeton refait plus d'une fois par heure ; une signature ECDSA change à chaque calcul.
  assert.equal(sign(NOW + 30 * 60000), sign(NOW));
  assert.notEqual(sign(NOW + 60 * 60000), sign(NOW));
  assert.equal(read(sign(NOW, 'https://web.push.apple.com/abc'))[1].aud, 'https://web.push.apple.com');
  assert.notEqual(authorization(ENDPOINT, newKeys(), 'https://chant.exemple.fr', NOW), sign(NOW), 'autre paire, autre signature');
});

test('abonnement : seulement un service de notifications connu, en https, avec des clés valables', () => {
  const check = (endpoint, keys = PHONE) => checkSubscription({ endpoint, keys });
  for (const endpoint of [ENDPOINT, 'https://jmt17.google.com/fcm/send/x', 'https://web.push.apple.com/QGx',
    'https://updates.push.services.mozilla.com/wpush/v2/gAA', 'https://wns2-par02p.notify.windows.com/w/?token=BQY']) {
    assert.deepEqual(check(endpoint), { endpoint, p256dh: RFC.phonePublic, auth: RFC.auth }, endpoint);
  }
  // Une adresse choisie par un téléphone ne fait jamais appeler autre chose par
  // ce serveur : ni le réseau du bar, ni un site qui se déguise.
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://a:b@fcm.googleapis.com/x', 'https://fcm.googleapis.com/x#y',
    'https://fcm.googleapis.com.exemple.fr/x', 'https://exemple.fr/fcm.googleapis.com', 'https://push.apple.com.exemple.fr/x', 'https://xpush.apple.com/x',
    'https://x.jmt17.google.com/x', 'https://google.com/x',
    'https://127.0.0.1/x', 'https://192.168.1.20/x', 'https://[::1]/x', 'https://localhost/x', 'file:///etc/passwd', `${ENDPOINT}/${'x'.repeat(1000)}`, '', null, 7, {}]) {
    assert.equal(check(endpoint), null, String(endpoint).slice(0, 60));
  }
  for (const keys of [null, {}, { ...PHONE, auth: 'AAAA' }, { ...PHONE, auth: null }, { ...PHONE, p256dh: RFC.auth }, { ...PHONE, p256dh: `B${'A'.repeat(86)}` },
    { ...PHONE, p256dh: `${RFC.phonePublic}AA` }]) assert.equal(check(ENDPOINT, keys), null, JSON.stringify(keys));
  assert.equal(checkSubscription(null), null);
});

// Un envoi, avec la réponse d'un service de notifications.
async function sent(answer, options = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init });
    if (answer instanceof Error) throw answer;
    return { status: answer, body: { cancel: async () => { calls.at(-1).dropped = true; } } };
  };
  const status = await send({ endpoint: ENDPOINT, ...PHONE }, { title: 'Bonjour' }, { keys: newKeys(), subject: 'https://chant.exemple.fr',
    fetchImpl, now: NOW, ...options });
  return { status, call: calls[0], calls };
}

test('envoi : un POST chiffré, urgent, qui expire et remplace le précédent du même sujet', async () => {
  const { status, call, calls } = await sent(201, { ttl: 300, topic: 'presence:alice' });
  assert.equal(status, 201);
  assert.equal(calls.length, 1);
  assert.deepEqual([call.url, call.method, call.redirect], [ENDPOINT, 'POST', 'manual']);
  const { Authorization: signature, Topic: topic, ...headers } = call.headers;
  assert.deepEqual(headers, { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: '300', Urgency: 'high' });
  assert.match(signature, /^vapid t=/);
  assert.match(topic, /^[A-Za-z0-9_-]{1,32}$/, 'un sujet lisible par Apple, sans prénom ni numéro');
  assert.ok(!topic.includes('alice'));
  assert.equal(call.signal.constructor.name, 'AbortSignal', 'délai borné');
  assert.deepEqual(JSON.parse(decrypt(Buffer.from(call.body), READER)), { title: 'Bonjour' });
  assert.equal(call.dropped, true, 'réponse abandonnée : la connexion se libère');
  assert.equal((await sent(201)).call.headers.Topic, undefined);
});

test('envoi : la réponse du service est rendue telle quelle, 0 s’il ne répond pas', async () => {
  // 307 : jamais suivie, une redirection mènerait ailleurs que vers le service vérifié.
  for (const answer of [201, 307, 403, 404, 410, 429, 503]) {
    const { status, calls } = await sent(answer);
    assert.deepEqual([status, calls.length], [answer, 1]);
  }
  assert.equal((await sent(new TypeError('fetch failed'))).status, 0);
  assert.deepEqual([200, 404, 410, 429, 0].filter(isGone), [404, 410], 'abonnement qui n’existe plus');
});
