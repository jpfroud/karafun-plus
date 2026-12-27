'use strict';
// QR de table imprimés une seule fois. Le secret d'une table change à chaque
// soirée (table-access.js) ; ces QR-ci mènent à une page qui demande, au scan,
// l'accès du soir à leur table. La liste des tables et un secret du bar sont
// gardés avec ses réglages (data/qr-tables.json), jamais avec la soirée ; en
// démonstration, en mémoire. Sans liste, rien ne change.
//
// Le jeton d'une table est tiré du secret du bar et de son nom (HMAC) : changer
// le nom dans l'adresse ne donne pas une autre table. Le secret, lui, ne sort
// jamais d'ici.
const crypto = require('node:crypto');
const { TableAccess } = require('../table-access');
const { writeSmallFile } = require('./durable-write');

const TABLES_MAX = 59; // 60 tables le même soir, « En solo » compris (Scheduler.TABLE_LIMIT)
const PLACES_MAX = 40;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const WRONG_PER_MINUTE = 30; // jetons refusés, par adresse
const UNREADABLE = 'La liste des tables ne se lit plus : les QR imprimés ne marchent pas. Préviens la personne qui s’occupe de l’application, ou prépare une nouvelle liste et réimprime.';

const refused = (message, status = 400) => Object.assign(new Error(message), { status, code: 'QR_TABLES' });
const digest = value => crypto.createHash('sha256').update(value).digest();
const sameName = value => value.toLocaleLowerCase('fr');

// Nom écrit par le bar → identifiant de la table : « Table 7 » est la table 7,
// comme celles que crée la page du bar.
function tableId(name) {
  const clean = String(name ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const number = /^table (\d{1,3})$/i.exec(clean);
  const id = number ? number[1] : clean;
  if (id.length > 20) throw refused(`« ${clean.slice(0, 40)} » est trop long : 20 caractères au plus.`);
  // « . » et « .. » disparaîtraient de l'adresse.
  let valid = !/^\.+$/.test(id);
  try { valid &&= TableAccess.key(id) === id && !!encodeURIComponent(id); } catch (_) { valid = false; }
  if (!valid) throw refused(`« ${clean.slice(0, 40)} » ne peut pas être un nom de table : pas de / \\ ? #.`);
  if (/^comptoir/i.test(id) || sameName(id) === 'en solo') {
    throw refused(`« ${clean} » est réservé aux personnes seules : choisis un autre nom.`);
  }
  return id;
}
const tableName = id => /^\d+$/.test(id) ? `Table ${id}` : id;

function createLastingQr({ file, disk, persistent = true, log = () => {}, now = Date.now }) {
  let saved = { secret: null, places: null, tables: [] };
  let error = null;
  if (persistent) {
    try {
      const data = JSON.parse(disk.readFileSync(file, 'utf8'));
      if (data?.version !== 1 || typeof data.secret !== 'string' || !TOKEN.test(data.secret) || !Array.isArray(data.tables) ||
        !Number.isInteger(data.places) || data.places < 1 || data.places > PLACES_MAX) throw new Error('forme inconnue');
      const tables = data.tables.map(tableId);
      if (tables.length > TABLES_MAX || new Set(tables.map(sameName)).size !== tables.length) throw new Error('liste invalide');
      saved = { secret: data.secret, places: data.places, tables };
    } catch (problem) {
      if (problem.code !== 'ENOENT') {
        error = UNREADABLE;
        log(`QR de table imprimés une seule fois : liste illisible (data/qr-tables.json, ${problem.code && problem.code !== 'QR_TABLES' ? problem.code : 'contenu'}).`);
      }
    }
  }
  // Le disque d'abord : un QR montré est un QR qui marchera demain.
  function replace(next) {
    if (persistent) {
      try {
        // Fichier illisible : gardé à côté, jamais écrasé.
        if (error) {
          try { disk.renameSync(file, `${file}.illisible`); }
          catch (gone) { if (gone.code !== 'ENOENT') throw gone; } // déjà mis de côté par un essai manqué
        }
        writeSmallFile(file, JSON.stringify({ version: 1, ...next }, null, 2), { disk, mode: 0o600 });
      } catch (problem) { throw refused(`Liste des tables non enregistrée (${problem.code || 'erreur'}) : réessaie.`, 503); }
    }
    saved = next;
    error = null;
  }
  const newSecret = () => crypto.randomBytes(16).toString('base64url');
  const token = id => crypto.createHmac('sha256', saved.secret).update(`table\n${id}`).digest().subarray(0, 16).toString('base64url');

  // Jetons refusés de la dernière minute, par adresse. Un vrai QR passe
  // toujours : derrière le Wi-Fi d'un bar, tous les téléphones ont la même.
  const wrong = new Map();
  let sweptAt = 0;

  return {
    has: id => saved.tables.includes(id),
    places: () => saved.places,
    view: () => ({ count: saved.tables.length, places: saved.places, error }),
    list: () => saved.tables.map(id => ({ id, name: tableName(id), path: `/q/${encodeURIComponent(id)}/${token(id)}` })),
    path: id => saved.tables.includes(id) ? `/q/${encodeURIComponent(id)}/${token(id)}` : null,
    // `names` : la liste entière, dans l'ordre du bar ; `count` : les tables 1 à
    // N, avec celles qui ont déjà un nom. Les autres QR ne bougent pas.
    save({ names, count, places }) {
      if (!Number.isInteger(places) || places < 1 || places > PLACES_MAX) throw refused(`Places par table : de 1 à ${PLACES_MAX}.`);
      if (names === undefined) {
        if (!Number.isInteger(count) || count < 1 || count > TABLES_MAX) throw refused(`Nombre de tables : de 1 à ${TABLES_MAX}.`);
        names = [...Array.from({ length: count }, (_, i) => String(i + 1)), ...saved.tables.filter(id => !/^\d+$/.test(id))];
      }
      if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) throw refused('Liste de tables invalide.');
      // Une casse changée ne tue pas un QR déjà collé : la table garde son nom.
      const tables = names.filter(name => name.trim()).map(tableId)
        .map(id => saved.tables.find(kept => sameName(kept) === sameName(id)) ?? id);
      if (tables.length > TABLES_MAX) throw refused(`${TABLES_MAX} tables au plus.`);
      const twice = tables.find((id, i) => tables.findIndex(other => sameName(other) === sameName(id)) !== i);
      if (twice !== undefined) throw refused(`« ${tableName(twice)} » est deux fois dans la liste.`);
      replace({ secret: saved.secret || newSecret(), places, tables });
    },
    renew() {
      if (!saved.tables.length) throw refused('Aucun QR à renouveler.', 409);
      replace({ ...saved, secret: newSecret() });
    },
    // La table de ce QR, ou null.
    find(id, given) {
      const known = typeof id === 'string' && saved.tables.includes(id);
      const right = typeof given === 'string' && TOKEN.test(given) && !!saved.secret &&
        crypto.timingSafeEqual(digest(token(String(id))), digest(given));
      return known && right ? id : null;
    },
    // Un jeton refusé de plus : secondes à attendre quand il y en a trop, sinon 0.
    refuse(client) {
      const at = now(), key = client ?? '';
      if (at - sweptAt >= 60000) {
        for (const [who, entry] of wrong) if (at - entry.since >= 60000) wrong.delete(who);
        sweptAt = at;
      }
      const entry = wrong.get(key);
      if (!entry || at - entry.since >= 60000 || at < entry.since) { wrong.set(key, { since: at, count: 1 }); return 0; }
      if (++entry.count <= WRONG_PER_MINUTE) return 0;
      return Math.max(1, Math.ceil((entry.since + 60000 - at) / 1000));
    },
  };
}

module.exports = { createLastingQr, TABLES_MAX, PLACES_MAX, WRONG_PER_MINUTE };
