'use strict';
// Téléphones du bar, mode PC. La clé du bar y change à chaque démarrage : un
// téléphone qui pose l'icône de la page du bar reçoit donc une clé à lui, qui
// marche encore le lendemain, jusqu'à ce que le bar les oublie tous. Seules les
// empreintes sont gardées (data/staff-phones.json) ; en démo, en mémoire.
const crypto = require('node:crypto');
const { writeSmallFile } = require('./durable-write');

const PHONES_MAX = 20; // au-delà, le plus ancien est oublié
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const digest = token => crypto.createHash('sha256').update(token).digest('hex');

function createStaffPhones({ file, disk, persistent = true, log = () => {} }) {
  let phones = [];
  // Après « Les oublier », la clé du jour reste bonne jusqu'au redémarrage : d'ici
  // là, une page restée ouverte ne doit pas se redonner une clé durable.
  let closed = false;
  if (persistent) {
    try {
      const saved = JSON.parse(disk.readFileSync(file, 'utf8'));
      if (saved?.version !== 1 || !Array.isArray(saved.phones)) throw new Error('forme inconnue');
      phones = saved.phones.filter(row => typeof row === 'string' && /^[a-f0-9]{64}$/.test(row)).slice(-PHONES_MAX);
    } catch (problem) {
      if (problem.code !== 'ENOENT') log(`Téléphones du bar illisibles (data/staff-phones.json, ${problem.code || problem.message}) : ils devront scanner le QR de nouveau.`);
    }
  }
  // Le disque d'abord : une clé donnée est une clé gardée.
  function replace(next) {
    if (persistent) {
      try { writeSmallFile(file, JSON.stringify({ version: 1, phones: next }), { disk }); }
      catch (problem) { throw Object.assign(new Error(`Accès du téléphone non enregistré (${problem.code || problem.message}).`), { status: 500 }); }
    }
    phones = next;
  }
  const has = token => typeof token === 'string' && TOKEN.test(token) && phones.includes(digest(token));
  return {
    has,
    count: () => phones.length,
    // Un téléphone qui a déjà sa clé la garde.
    keep(current) {
      if (has(current)) return current;
      if (closed) throw Object.assign(new Error('Les téléphones viennent d’être oubliés. Redémarre la file, puis scanne le nouveau QR.'), { status: 409 });
      const token = crypto.randomBytes(24).toString('base64url');
      replace([...phones, digest(token)].slice(-PHONES_MAX));
      return token;
    },
    forget() { replace([]); closed = true; },
  };
}

module.exports = { createStaffPhones, PHONES_MAX };
