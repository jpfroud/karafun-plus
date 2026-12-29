'use strict';
// Copie de lib/sung-songs.js telle que la v4.11.1 la livre : regulars.test.js y revient (cas 15).
// « Déjà chantées » : les chansons qu'un téléphone a chantées dans ce bar,
// gardées d'une soirée à l'autre (demande du propriétaire du 28 décembre 2026).
//
// data/deja-chantees/ porte deux sortes de petits fichiers :
//   tel-<empreinte du témoin du téléphone>.json → { list }
//   liste-<empreinte du secret de la liste>.json → { secret, phones, songs },
//     ou { list } quand elle a été réunie à une autre : son ancien lien y mène.
// La liste dit elle-même quels téléphones la lisent (`phones`) : un renvoi dont
// le téléphone n'y est plus ne vaut rien. Ni nom, ni table, ni adresse.
//
// Rien n'est lu au démarrage. Le nombre de chansons, demandé toutes les quatre
// secondes par chaque téléphone, reste en mémoire (COUNTS_MAX au plus). Un
// fichier abîmé vaut une liste absente ; un disque qui refuse de lire ou
// d'écrire lève une erreur, que l'appelant borne : jamais une liste neuve
// posée sur une bonne qu'on n'a pas pu lire. Le journal ne reçoit que le code
// de l'erreur : son texte porte le nom du fichier.
const crypto = require('crypto');
const path = require('path');
const { writeSmallFile } = require('./durable-write');

const DAY = 24 * 3600 * 1000;
const KEPT_MS = 365 * DAY;
const SONGS_MAX = 100;
const PHONES_MAX = 5;
const COUNTS_MAX = 2000;
const RETRY_MS = 60 * 1000;
const HASH = /^[0-9a-f]{64}$/;
const SECRET = /^[A-Za-z0-9_-]{32}$/;
const FILE = /^(tel|liste)-([0-9a-f]{64})\.json$/;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const isHash = value => typeof value === 'string' && HASH.test(value);
const time = value => Number.isFinite(value) && value > 0;

function cleanSong(song) {
  const songId = Number(song?.songId);
  const title = typeof song?.title === 'string' ? song.title.trim().slice(0, 100) : '';
  if (!Number.isSafeInteger(songId) || songId <= 0 || !title || !time(song.at)) return null;
  return { songId, title, artist: typeof song.artist === 'string' ? song.artist.trim().slice(0, 80) : '', at: song.at };
}
// Même chanson : la date la plus récente ; la plus récente en haut, cent au plus.
function tidy(songs) {
  const byId = new Map();
  for (const song of songs) if (!(byId.get(song.songId)?.at >= song.at)) byId.set(song.songId, song);
  return [...byId.values()].sort((a, b) => b.at - a.at).slice(0, SONGS_MAX);
}
// Un téléphone par empreinte, le dernier vu en tête ; au-delà de cinq, le plus
// anciennement vu part.
function tidyPhones(phones) {
  const byHash = new Map();
  for (const phone of phones) if (!(byHash.get(phone.hash)?.seen >= phone.seen)) byHash.set(phone.hash, phone);
  return [...byHash.values()].sort((a, b) => b.seen - a.seen).slice(0, PHONES_MAX);
}

function createSungSongs({ dir, disk, log = () => {}, enabled = () => true, now = Date.now }) {
  const counts = new Map(); // empreinte du téléphone → { count, until }
  let logged = null;
  const phoneFile = hash => path.join(dir, `tel-${hash}.json`);
  const listFile = id => path.join(dir, `liste-${id}.json`);

  // Une ligne par panne, pas une par chanson.
  function report(what, error) {
    const line = `Déjà chantées : ${what} (${error?.code || error?.name || 'erreur'}).`;
    if (logged?.line === line && now() - logged.at < 3600 * 1000) return;
    logged = { line, at: now() };
    log(line);
  }
  function parse(text) {
    try {
      const data = JSON.parse(text);
      if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch (_) { /* dit plus bas */ }
    report('un fichier abîmé est ignoré', { code: 'JSON' });
    return null;
  }
  function read(file) {
    let text;
    try { text = disk.readFileSync(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    return parse(text);
  }
  const write = (file, data) => writeSmallFile(file, JSON.stringify(data), { disk, mode: 0o600 });
  function erase(file) {
    try { disk.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  // Contenu d'un fichier de liste, vérifié : { list } (renvoi), une liste, ou null.
  function listFrom(id, data) {
    if (!data) return null;
    if (isHash(data.list)) return { list: data.list };
    if (typeof data.secret !== 'string' || !SECRET.test(data.secret) || sha256(data.secret) !== id) return null;
    const phones = (Array.isArray(data.phones) ? data.phones : []).filter(phone => isHash(phone?.hash) && time(phone.seen))
      .map(({ hash, seen }) => ({ hash, seen }));
    return { id, secret: data.secret, phones: tidyPhones(phones),
      songs: tidy((Array.isArray(data.songs) ? data.songs : []).map(cleanSong).filter(Boolean)) };
  }
  // Liste `id`, au bout de ses renvois ; un cercle (fichiers abîmés) ne mène nulle part.
  function resolve(id) {
    for (const passed = new Set(); id && !passed.has(id);) {
      passed.add(id);
      const found = listFrom(id, read(listFile(id)));
      if (!found?.list) return found;
      id = found.list;
    }
    return null;
  }
  function listOf(hash) {
    if (!isHash(hash)) return null;
    const id = read(phoneFile(hash))?.list;
    const found = isHash(id) ? resolve(id) : null;
    return found?.phones.some(phone => phone.hash === hash) ? found : null;
  }
  // Le compte en mémoire ne sert plus dès qu'une liste change.
  function save(list) {
    write(listFile(list.id), { secret: list.secret, phones: list.phones, songs: list.songs });
    counts.clear();
  }
  const seen = (list, hash) => { list.phones = tidyPhones([...list.phones, { hash, seen: now() }]); };

  // Chanson chantée par ce téléphone. Rend, pour `undo`, la ligne dont elle prend la
  // place : la même chanson, une autre date ; ou la plus ancienne d'une liste pleine ; ou null.
  function add(hash, song) {
    const entry = cleanSong(song);
    if (!enabled() || !isHash(hash) || !entry) return null;
    let list = listOf(hash);
    const fresh = !list;
    if (fresh) {
      const secret = crypto.randomBytes(24).toString('base64url');
      list = { id: sha256(secret), secret, phones: [], songs: [] };
    }
    const songs = tidy([...list.songs, entry]);
    const before = list.songs.find(item => item.songId === entry.songId) || list.songs.find(item => !songs.includes(item)) || null;
    list.songs = songs;
    seen(list, hash);
    save(list);
    if (fresh) write(phoneFile(hash), { list: list.id });
    return before;
  }
  // Le bar corrige qui a chanté : la chanson notée à `at` part, la ligne d'avant revient.
  // Liste réunie depuis à celle d'un des `singers`, qui l'a bien chantée : elle y reste.
  function undo(hash, songId, at, before, singers = []) {
    const list = listOf(hash);
    const song = list?.songs.find(item => item.songId === songId && item.at === at);
    if (!song || list.phones.some(phone => singers.includes(phone.hash))) return;
    list.songs = tidy([...list.songs.filter(item => item !== song), cleanSong(before)].filter(Boolean));
    save(list);
  }
  // Nombre de chansons, pour /api/state : jamais d'erreur, ni une lecture de disque à chaque fois.
  function count(hash) {
    if (!enabled() || !isHash(hash)) return 0;
    const kept = counts.get(hash);
    if (kept && kept.until > now()) return kept.count;
    let row;
    try { row = { count: listOf(hash)?.songs.length || 0, until: Infinity }; }
    catch (error) { report('lecture impossible', error); row = { count: 0, until: now() + RETRY_MS }; }
    counts.delete(hash);
    counts.set(hash, row);
    if (counts.size > COUNTS_MAX) counts.delete(counts.keys().next().value);
    return row.count;
  }
  // Ce que ce téléphone voit de sa liste ; `others` : les autres téléphones qui la lisent.
  function view(hash) {
    const list = enabled() ? listOf(hash) : null;
    return { songs: list?.songs || [], others: list ? list.phones.length - 1 : 0 };
  }
  const secretOf = hash => (enabled() && listOf(hash)?.secret) || null;
  // Le téléphone revient : sa liste repart pour douze mois (une écriture par jour au plus).
  function visit(hash) {
    try {
      const list = enabled() ? listOf(hash) : null;
      if (!list || now() - list.phones.find(phone => phone.hash === hash).seen < DAY) return;
      seen(list, hash);
      save(list);
    } catch (error) { report('écriture impossible', error); }
  }
  function remove(hash, songId) {
    const list = listOf(hash);
    if (!list?.songs.some(song => song.songId === songId)) return;
    list.songs = list.songs.filter(song => song.songId !== songId);
    save(list);
  }
  // « Effacer de ce téléphone » : le dernier emporte la liste et son lien.
  function forget(hash) {
    const list = listOf(hash);
    if (!list) return;
    list.phones = list.phones.filter(phone => phone.hash !== hash);
    if (list.phones.length) save(list);
    else { erase(listFile(list.id)); counts.clear(); }
    erase(phoneFile(hash));
  }
  // Liste d'un lien personnel ; null : lien faux, coupé, ou liste effacée.
  const byLink = secret => enabled() && typeof secret === 'string' && SECRET.test(secret) ? resolve(sha256(secret)) : null;
  function look(secret) {
    const list = byLink(secret);
    return list?.songs.length ? { count: list.songs.length, songs: list.songs.slice(0, 3) } : null;
  }
  // Relie ce téléphone à la liste du lien. Elle est écrite la première : coupé en
  // route, le geste refait donne le même résultat.
  function link(secret, hash) {
    const list = byLink(secret);
    if (!list || !isHash(hash)) return null;
    const own = listOf(hash);
    if (own?.id !== list.id) {
      if (own) {
        list.songs = tidy([...list.songs, ...own.songs]);
        list.phones = tidyPhones([...list.phones, ...own.phones]);
      }
      seen(list, hash);
      save(list);
      // Le renvoi de l'ancienne liste d'abord : coupé ensuite, ce téléphone y passe déjà.
      if (own) write(listFile(own.id), { list: list.id });
      write(phoneFile(hash), { list: list.id });
    }
    return { count: list.songs.length };
  }

  // Douze mois sans venir : la liste part, puis les renvois qui n'y mènent plus.
  // Un fichier à la fois, sans retenir la soirée ; relu juste avant d'être effacé.
  async function sweep() {
    let names;
    try { names = await disk.promises.readdir(dir); }
    catch (error) { if (error.code !== 'ENOENT') report('ménage impossible', error); return; }
    const old = async name => now() - (await disk.promises.stat(path.join(dir, name))).mtimeMs > KEPT_MS;
    const expired = list => !list.list && !list.phones.some(phone => now() - phone.seen <= KEPT_MS);
    const pass = async (chosen, visitFile) => {
      for (const name of names.filter(chosen)) {
        try { await visitFile(name); } catch (error) { if (error.code !== 'ENOENT') report('ménage impossible', error); }
      }
    };
    const idOf = name => FILE.exec(name)[2];
    await pass(name => name.startsWith('liste-') && FILE.test(name), async name => {
      const file = path.join(dir, name);
      const list = listFrom(idOf(name), parse(await disk.promises.readFile(file, 'utf8')));
      if (!list) { if (await old(name)) erase(file); return; }
      if (!expired(list)) return;
      const again = listFrom(idOf(name), read(file));
      if (again && expired(again)) erase(file);
    });
    await pass(name => FILE.test(name), async name => {
      const file = path.join(dir, name);
      await disk.promises.readFile(file); // rend la main entre deux fichiers
      const data = read(file);
      if (!data?.list) return;
      const list = resolve(data.list);
      if (!list || (name.startsWith('tel-') && !list.phones.some(phone => phone.hash === idOf(name)))) erase(file);
    });
    // Reste d'une écriture coupée.
    await pass(name => name.endsWith('.tmp'), async name => {
      if (now() - (await disk.promises.stat(path.join(dir, name))).mtimeMs > DAY) erase(path.join(dir, name));
    });
    counts.clear();
  }

  return { enabled, add, undo, count, view, secretOf, visit, remove, forget, look, link, sweep, report };
}

module.exports = { createSungSongs };
