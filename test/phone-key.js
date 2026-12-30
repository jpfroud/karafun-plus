'use strict';
// Un téléphone qui garde des clés (WebAuthn), en logiciel : ce que rend son navigateur, pour
// les essais du serveur. Le vrai chemin du navigateur est dans passkeys-screens.test.js.
const crypto = require('node:crypto');

const sha256 = value => crypto.createHash('sha256').update(value).digest();
const b64 = value => Buffer.from(value).toString('base64url');
function cbor(value) {
  const head = (major, size) => size < 24 ? Buffer.from([major << 5 | size]) : size < 256 ? Buffer.from([major << 5 | 24, size]) : Buffer.from([major << 5 | 25, size >> 8, size & 255]);
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([key, item]) => [cbor(key), cbor(item)])]);
}

function phoneKeys({ origin, rsa = false } = {}) {
  const kept = []; // { id, rp, user, privateKey }
  const client = (type, challenge, more) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...more }));
  const device = (rp, flags) => Buffer.concat([sha256(rp), Buffer.from([flags, 0, 0, 0, 0])]);
  return { kept,
    create(options, { flags = 0x41, rp = options.rp.id, ...more } = {}) {
      const { publicKey, privateKey } = rsa ? crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }) : crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = publicKey.export({ format: 'jwk' }), id = crypto.randomBytes(20), part = name => Buffer.from(jwk[name], 'base64url');
      const cose = cbor(new Map(rsa ? [[1, 3], [3, -257], [-1, part('n')], [-2, part('e')]] : [[1, 2], [3, -7], [-1, 1], [-2, part('x')], [-3, part('y')]]));
      const data = Buffer.concat([device(rp, flags), Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]);
      kept.push({ id: b64(id), rp: options.rp.id, user: options.user.id, privateKey });
      return { id: b64(id), response: { clientDataJSON: b64(client('webauthn.create', options.challenge, more)),
        attestationObject: b64(cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', data]]))) } };
    },
    get(options, { key = kept.at(-1), flags = 1, rp = options.rpId, user = key.user, spoil = false, ...more } = {}) {
      const raw = client('webauthn.get', options.challenge, more), data = device(rp, flags);
      const signature = crypto.sign('sha256', Buffer.concat([data, sha256(raw)]), key.privateKey);
      if (spoil) signature[signature.length - 1] ^= 1;
      return { id: key.id, response: { clientDataJSON: b64(raw), authenticatorData: b64(data), signature: b64(signature), userHandle: user } };
    } };
}

module.exports = { phoneKeys };
