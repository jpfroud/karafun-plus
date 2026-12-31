'use strict';
// « Déjà chantées » : les chansons qu'un téléphone a chantées dans ce bar,
// gardées d'une soirée à l'autre, et « Habitués », ce que la page du bar en lit
// (demandes du propriétaire des 28 et 29 décembre 2026).
//
// data/deja-chantees/ porte de petits fichiers :
//   tel-<empreinte du témoin du téléphone>.json → { list }
//   liste-<empreinte du secret de la liste>.json → { secret, phones, songs, names,
//     nights, fixed }, ou { list } quand elle a été réunie à une autre par le lien
//     personnel : son ancien lien y mène.
//   reunions.json → { groups: [{ lists, name, gone }] } : les listes que le bar dit
//     être à la même personne. Aucune n'y est mélangée : ce qui est montré est leur
//     réunion, faite à la lecture. Un geste du bar est une seule écriture.
//   refus-<empreinte du téléphone>.json : ce téléphone ne veut plus rien garder.
//   cles.json → { keys: [{ id, jwk, user, rp, list, by, phones, who, name, at }] } : les clés que des
//     téléphones gardent (lib/passkeys.js), chacune menant à une liste. `by` : le
//     téléphone qui l'a créée ; `phones` : ceux qu'elle a fait reconnaître ;
//     `who`, `name` : la dernière personne de soirée à qui elle a servi.
// La liste dit elle-même quels téléphones la lisent (`phones`) : un renvoi dont
// le téléphone n'y est plus ne vaut rien. Ni table, ni adresse.
// La v4.11 ignore `names`, `nights`, `fixed` (elle les perd en écrivant), les
// réunions, les refus et les clés (elle n'y touche pas).
//
// Rien n'est lu au démarrage. Ce que /api/state et la page du bar demandent toutes
// les quatre secondes reste en mémoire (COUNTS_MAX au plus). Un
// fichier abîmé vaut une liste absente ; un disque qui refuse de lire ou
// d'écrire lève une erreur, que l'appelant borne : jamais une liste neuve
// posée sur une bonne qu'on n'a pas pu lire. Le journal ne reçoit que le code
// de l'erreur : son texte porte le nom du fichier.
const crypto = require('crypto');
const path = require('path');
const { writeSmallFile } = require('./durable-write');
const { DAY_START_HOUR, localParts } = require('../evening-bounds');

const DAY = 24 * 3600 * 1000;
const KEPT_MS = 365 * DAY;
const SONGS_MAX = 100;
const PHONES_MAX = 5;
const COUNTS_MAX = 2000;
const RETRY_MS = 60 * 1000;
const NAMES_MAX = 5;
const KEYS_MAX = 5; // par personne
const ALL_KEYS_MAX = 5000; // par bar : au-delà, plus de nouvelle clé
const EXCLUDE_MAX = 64;
const NIGHTS_MAX = 1000;
const BATCH = 20;
const HASH = /^[0-9a-f]{64}$/;
const SECRET = /^[A-Za-z0-9_-]{32}$/;
const FILE = /^(tel|liste|refus)-([0-9a-f]{64})\.json$/;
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
// Prénom donné ; jamais la place « Solo N » d'un QR ouvert sans prénom.
const cleanName = value => {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  return /^solo \d+$/i.test(name) ? '' : name;
};
const nameKey = name => name.toLocaleLowerCase('fr');
// Un prénom une fois, le plus récent d'abord.
function tidyNames(names) {
  const kept = new Map();
  for (const item of names.map(row => ({ name: cleanName(row?.name), at: row?.at })).filter(row => row.name && time(row.at)).sort((a, b) => b.at - a.at)) {
    if (!kept.has(nameKey(item.name))) kept.set(nameKey(item.name), item);
  }
  return [...kept.values()].slice(0, NAMES_MAX);
}
// Un soir une fois, le plus récent d'abord. `at` : l'heure des chansons qui l'ont fait
// compter, pour le retirer avec la dernière ; seuls les trois derniers soirs la gardent.
function tidyNights(nights) {
  const byDay = new Map();
  for (const night of nights) {
    if (!/^\d{4}-\d\d-\d\d$/.test(night?.day)) continue;
    const at = Array.isArray(night.at) ? night.at.filter(time) : [];
    byDay.set(night.day, [...new Set([...byDay.get(night.day) || [], ...at])]);
  }
  return [...byDay].sort(([a], [b]) => a < b ? 1 : -1).slice(0, NIGHTS_MAX).map(([day, at], index) => ({ day, at: index < 3 ? at : [] }));
}
// Refus dit au bar tel quel, sans être une panne.
const refusal = text => Object.assign(new Error(text), { regular: true, status: 409 });
const goneRefusal = () => refusal('Cette fiche n’existe plus.');

function createSungSongs({ dir, disk, log = () => {}, enabled = () => true, now = Date.now, zone = () => undefined }) {
  const counts = new Map(); // empreinte du téléphone → { count, evenings, last, off, lists, until }
  let logged = null;
  const phoneFile = hash => path.join(dir, `tel-${hash}.json`);
  const listFile = id => path.join(dir, `liste-${id}.json`);
  const refusalFile = hash => path.join(dir, `refus-${hash}.json`);
  const groupsFile = path.join(dir, 'reunions.json');
  const keysFile = path.join(dir, 'cles.json');
  // Le soir d'une chanson : jusqu'à 4 h du matin, celui de la veille. L'heure se lit au
  // bar : la nuit du changement d'heure n'a pas 24 heures.
  function dayOf(at) {
    const { year, month, day, hour } = localParts(at, zone());
    return new Date(Date.UTC(year, month - 1, hour < DAY_START_HOUR ? day - 1 : day)).toISOString().slice(0, 10);
  }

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
      .map(({ hash, seen, name }) => ({ hash, seen, ...(cleanName(name) ? { name: cleanName(name) } : {}) }));
    const songs = tidy((Array.isArray(data.songs) ? data.songs : []).map(cleanSong).filter(Boolean));
    const fixed = cleanName(data.fixed);
    return { id, secret: data.secret, phones: tidyPhones(phones), songs, ...(fixed ? { fixed } : {}),
      names: tidyNames(Array.isArray(data.names) ? data.names : []),
      // Écrite par la v4.11 : ses soirs se lisent dans la date des chansons.
      nights: tidyNights(Array.isArray(data.nights) ? data.nights : songs.map(({ at }) => ({ day: dayOf(at), at: [at] }))) };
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
  const groupsFrom = data => (Array.isArray(data?.groups) ? data.groups : []).flatMap(group => {
    const lists = [...new Set((Array.isArray(group?.lists) ? group.lists : []).filter(isHash))], name = cleanName(group?.name);
    return lists.length ? [{ lists, ...(name ? { name } : {}), ...(group.gone === true ? { gone: true } : {}) }] : [];
  });
  const readGroups = () => groupsFrom(read(groupsFile));
  function writeGroups(groups) {
    write(groupsFile, { groups });
    counts.clear();
  }
  // Clés, lues une fois puis tenues en mémoire : ce fichier n'est écrit qu'ici.
  let keys = null;
  const cleanKey = key => typeof key?.id === 'string' && key.id && key.jwk && typeof key.jwk === 'object' && typeof key.user === 'string' && typeof key.rp === 'string' && isHash(key.list) && time(key.at)
    ? { id: key.id, jwk: key.jwk, user: key.user, rp: key.rp, list: key.list, by: isHash(key.by) ? key.by : '', phones: (Array.isArray(key.phones) ? key.phones : []).filter(isHash).slice(-PHONES_MAX),
      who: String(key.who || ''), name: String(key.name || ''), at: key.at } : null;
  function readKeys() {
    if (!keys) {
      const data = read(keysFile);
      // Illisible : mis à part, jamais écrasé par la clé suivante.
      if (!Array.isArray(data?.keys)) { try { disk.renameSync(keysFile, `${keysFile}.abime`); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
      keys = (Array.isArray(data?.keys) ? data.keys : []).map(cleanKey).filter(Boolean);
    }
    return keys;
  }
  function writeKeys(next) {
    write(keysFile, { keys: next });
    keys = next;
    counts.clear();
  }
  const keysOf = ids => readKeys().filter(key => ids.includes(key.list));
  const hasKey = list => keysOf([list.id]).length > 0;
  function dropKeys(drop) {
    const next = readKeys().filter(key => !drop(key));
    if (next.length !== readKeys().length) writeKeys(next);
  }
  // La personne à qui est cette liste : toutes les listes que le bar a réunies à
  // elle (`members`), chacune telle quelle ; null : en cours d'effacement. Celle d'un
  // autre téléphone qui a dit « Ne plus rien garder » n'y est plus.
  function personOf(list) {
    if (!list || list.list) return null;
    const groups = readGroups(), group = groups.find(item => item.lists.includes(list.id)) || null;
    if (group?.gone) return null;
    const members = new Map([[list.id, list]]);
    for (const id of group?.lists || []) {
      const found = members.has(id) ? null : resolve(id);
      if (found && !members.has(found.id) && !left(found)) members.set(found.id, found);
    }
    return { list, members: [...members.values()], group, groups };
  }
  const phonesOf = members => members.flatMap(list => list.phones);
  const songsOf = members => tidy(members.flatMap(list => list.songs));
  const nightsOf = members => tidyNights(members.flatMap(list => list.nights));
  // Le prénom corrigé par le bar d'abord, puis le dernier donné ; les autres après.
  const lastSeen = list => Math.max(0, ...list.phones.map(phone => phone.seen));
  function namesOf(members, group) {
    const names = tidyNames(members.flatMap(list => list.names)).map(item => item.name);
    const name = group?.name || members.filter(list => list.fixed).sort((a, b) => lastSeen(b) - lastSeen(a))[0]?.fixed || names[0] || '';
    return { name, others: names.filter(other => nameKey(other) !== nameKey(name)) };
  }
  function ownOf({ list, members, group }, hash) {
    const alone = list.phones.length === 1, own = list.phones.find(phone => phone.hash === hash)?.name;
    return group?.name || (alone && list.fixed) || own || (alone && (members.length === 1 ? namesOf(members, group).name : tidyNames(list.names)[0]?.name)) || '';
  }
  // Ce téléphone a dit « Ne plus rien garder ».
  function refused(hash) {
    try { disk.readFileSync(refusalFile(hash), 'utf8'); return true; }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }
  const left = list => list.phones.length > 0 && list.phones.every(phone => refused(phone.hash));
  // La personne de ce téléphone (`list` : sa propre liste), refus ou non.
  function written(hash) {
    if (!isHash(hash)) return null;
    const id = read(phoneFile(hash))?.list;
    const found = isHash(id) ? resolve(id) : null;
    return found?.phones.some(phone => phone.hash === hash) ? personOf(found) : null;
  }
  const personAt = hash => isHash(hash) && !refused(hash) ? written(hash) : null;
  // Le compte en mémoire ne sert plus dès qu'une de ses listes change.
  function save({ id, secret, phones, songs, names, nights, fixed }) {
    write(listFile(id), { secret, phones, songs, names, nights, ...(fixed ? { fixed } : {}) });
    for (const [hash, row] of counts) if (row.lists.includes(id) || phones.some(phone => phone.hash === hash)) counts.delete(hash);
  }
  // `name` : le dernier prénom donné sur ce téléphone, à lui seul même si la liste se partage.
  const seen = (list, hash, name = '') => {
    const own = cleanName(name) || list.phones.find(phone => phone.hash === hash)?.name;
    list.phones = tidyPhones([...list.phones.filter(phone => phone.hash !== hash), { hash, seen: now(), ...(own ? { name: own } : {}) }]);
  };
  const named = (list, name) => { if (cleanName(name)) list.names = tidyNames([{ name, at: now() }, ...list.names]); };
  // Liste neuve d'un téléphone. Son renvoi d'abord : coupé ensuite, il ne mène
  // nulle part, au lieu de laisser une liste sans téléphone.
  function create(hash) {
    const secret = crypto.randomBytes(24).toString('base64url'), id = sha256(secret);
    write(phoneFile(hash), { list: id });
    return { id, secret, phones: [], songs: [], names: [], nights: [] };
  }

  // Chanson chantée par ce téléphone, sous ce prénom. Rend, pour `undo`, la ligne dont elle
  // prend la place : la même chanson, une autre date ; ou la plus ancienne d'une liste pleine ; ou null.
  function add(hash, song, name = '') {
    const entry = cleanSong(song);
    if (!enabled() || !isHash(hash) || !entry || refused(hash)) return null;
    const list = written(hash)?.list || create(hash);
    const songs = tidy([...list.songs, entry]);
    const before = list.songs.find(item => item.songId === entry.songId) || list.songs.find(item => !songs.includes(item)) || null;
    list.songs = songs;
    list.nights = tidyNights([...list.nights, { day: dayOf(entry.at), at: [entry.at] }]);
    named(list, name);
    seen(list, hash, name);
    save(list);
    return before;
  }
  // Le bar corrige qui a chanté : la chanson notée à `at` part, la ligne d'avant revient,
  // et le soir part avec sa seule chanson. Liste réunie depuis, par le lien personnel, à
  // celle d'un des `singers`, qui l'a bien chantée : elle y reste.
  function undo(hash, songId, at, before, singers = []) {
    const list = personAt(hash)?.list;
    if (!list || list.phones.some(phone => singers.includes(phone.hash))) return;
    const song = list.songs.find(item => item.songId === songId && item.at === at), night = list.nights.find(item => item.at.includes(at));
    if (!song && !night) return;
    if (song) list.songs = tidy([...list.songs.filter(item => item !== song), cleanSong(before)].filter(Boolean));
    if (night) {
      night.at = night.at.filter(value => value !== at);
      if (!night.at.length && !hasKey(list)) list.nights = list.nights.filter(item => item !== night);
    }
    save(list);
  }
  // Ce que /api/state et la page du bar demandent sans cesse : jamais d'erreur, ni
  // une lecture de disque à chaque fois.
  function row(hash) {
    const none = { count: 0, name: '', evenings: 0, last: '', off: false, lists: [], key: '', until: Infinity };
    if (!enabled() || !isHash(hash)) return none;
    const kept = counts.get(hash);
    if (kept && kept.until > now()) return kept;
    let made = none;
    try {
      if (refused(hash)) made = { ...none, off: true };
      else {
        const person = written(hash);
        if (person) {
          const nights = nightsOf(person.members), own = keysOf(person.members.map(list => list.id));
          made = { ...none, count: songsOf(person.members).length, name: namesOf(person.members, person.group).name, own: ownOf(person, hash), evenings: nights.length, last: nights[0]?.day || '', lists: person.members.map(list => list.id),
            key: own.some(key => key.phones.includes(hash)) ? 'here' : own.length ? 'elsewhere' : '' };
        }
      }
    } catch (error) { report('lecture impossible', error); made = { ...none, until: now() + RETRY_MS }; }
    counts.delete(hash);
    counts.set(hash, made);
    if (counts.size > COUNTS_MAX) counts.delete(counts.keys().next().value);
    return made;
  }
  const count = hash => row(hash).count;
  // Son prénom habituel, à écrire d'avance dans la fenêtre du prénom.
  const nameOf = hash => row(hash).name || '';
  // Le prénom qui l'inscrit tout seul : corrigé par le bar, sinon donné sur ce téléphone. Une
  // liste se partage (lien personnel, fiches réunies) : jamais le prénom de l'autre.
  const ownName = hash => row(hash).own || '';
  const listsOf = hash => row(hash).lists;
  // Une clé mène à sa liste : 'here', celle de ce téléphone ; 'elsewhere', celle d'un autre ; ''.
  const keyAt = hash => row(hash).key;
  const keeps = hash => enabled() && !row(hash).off;
  // Combien de soirées avec celle-ci ; null : ce téléphone ne garde rien.
  function evenings(hash) {
    const { evenings: past, last, off, until } = row(hash);
    return !enabled() || !isHash(hash) || off || until !== Infinity ? null : past + (last === dayOf(now()) ? 0 : 1);
  }
  // Ce que ce téléphone voit de sa liste ; `others` : les autres téléphones de la même
  // personne ; `joined` : le bar a réuni leurs listes ; `shared` : et le lien personnel donne
  // la sienne à un autre ; `keeps: false` : il ne garde rien.
  function view(hash) {
    if (enabled() && isHash(hash) && refused(hash)) return { songs: [], others: 0, keeps: false };
    const person = enabled() ? personAt(hash) : null;
    return { songs: person ? songsOf(person.members) : [], others: person ? phonesOf(person.members).length - 1 : 0, ...(person?.members.length > 1 ? { joined: true, ...(person.list.phones.length > 1 ? { shared: true } : {}) } : {}) };
  }
  const secretOf = hash => (enabled() && personAt(hash)?.list.secret) || null;
  // Le téléphone revient : sa liste, ou son refus, repart pour douze mois (une
  // écriture par jour au plus), et le prénom donné ce soir est noté.
  // `joined` : il vient de s'inscrire, et sa liste commence là, encore sans chanson.
  function visit(hash, name = '', joined = false) {
    try {
      if (!enabled() || !isHash(hash)) return;
      if (refused(hash)) {
        if (now() - disk.statSync(refusalFile(hash)).mtimeMs >= DAY) write(refusalFile(hash), { refus: true });
        leave(hash); // refus coupé en route, ou liste écrite par la v4.11
        return;
      }
      const old = written(hash)?.list;
      if (!old && !(joined && cleanName(name))) return;
      const list = old || create(hash);
      const mine = list.phones.find(phone => phone.hash === hash)?.name;
      const known = !cleanName(name) || (list.names[0]?.name === cleanName(name) && mine === cleanName(name));
      if (known && now() - list.phones.find(phone => phone.hash === hash).seen < DAY) return;
      if (!known) named(list, name);
      seen(list, hash, name);
      save(list);
    } catch (error) { report('écriture impossible', error); }
  }
  // La dernière chanson emporte la fiche : sans liste à l'écran, plus rien à effacer. Sauf
  // avec une clé : la personne a demandé à être reconnue.
  function remove(hash, songId) {
    const person = personAt(hash);
    if (person?.members.some(list => list.songs.length) && !person.members.some(hasKey) && !songsOf(person.members).some(song => song.songId !== songId)) { erasePerson(person); return; }
    for (const list of person?.members || []) {
      if (!list.songs.some(song => song.songId === songId)) continue;
      list.songs = list.songs.filter(song => song.songId !== songId);
      save(list);
    }
  }
  // Toute une personne. Plusieurs listes : marquées d'abord ensemble, d'une seule
  // écriture ; le ménage finit un effacement coupé.
  function erasePerson({ members, group, groups }) {
    if (group) writeGroups(groups.map(item => item === group ? { ...group, gone: true } : item));
    dropKeys(key => members.some(list => list.id === key.list));
    for (const list of members) erase(listFile(list.id));
    for (const { hash } of phonesOf(members)) erase(phoneFile(hash));
    if (group) writeGroups(groups.filter(item => item !== group));
    counts.clear();
  }
  // « Effacer de ce téléphone » : la liste reste aux autres téléphones de la personne ;
  // le dernier l'emporte, et son lien avec. `all` : de tous.
  function forget(hash, { all = false } = {}) {
    const person = written(hash);
    if (!person) return;
    const { list, members } = person;
    if (all || phonesOf(members).length < 2) { erasePerson(person); return; }
    dropKeys(key => (key.by === hash || key.phones.includes(hash)) && members.some(item => item.id === key.list));
    list.phones = list.phones.filter(phone => phone.hash !== hash);
    save(list);
    erase(phoneFile(hash));
    counts.clear();
  }
  // Rien ne reste de ce téléphone : réunie par le bar, sa liste part seule ; partagée
  // par le lien personnel, elle reste à l'autre.
  function leave(hash) {
    const person = written(hash);
    if (!person) return;
    if (person.members.length > 1 && person.list.phones.length < 2) {
      takeOut(person);
      dropKeys(key => key.list === person.list.id);
      erase(listFile(person.list.id));
      erase(phoneFile(hash));
      counts.clear();
    } else forget(hash);
  }
  // « Ne plus rien garder », tenu les soirs suivants, puis « Garder mes chansons ».
  function refuse(hash) {
    if (!enabled() || !isHash(hash)) return;
    write(refusalFile(hash), { refus: true });
    counts.clear();
    leave(hash);
  }
  function keep(hash) {
    if (!enabled() || !isHash(hash)) return;
    if (refused(hash)) leave(hash);
    erase(refusalFile(hash));
    counts.clear();
  }
  // Personne d'un lien personnel ; null : lien faux, coupé, ou liste effacée.
  const byLink = secret => enabled() && typeof secret === 'string' && SECRET.test(secret) ? personOf(resolve(sha256(secret))) : null;
  function look(secret) {
    const person = byLink(secret), songs = person ? songsOf(person.members) : [];
    return songs.length ? { count: songs.length, songs: songs.slice(0, 3) } : null;
  }
  // Relie ce téléphone à la liste du lien. Elle est écrite la première : coupé en
  // route, le geste refait donne le même résultat. Il vaut accord : un refus tombe.
  function link(secret, hash) {
    const person = byLink(secret);
    if (!person || !isHash(hash)) return null;
    keep(hash);
    const mine = written(hash), own = mine?.list, { list } = person;
    if (own?.id !== list.id) {
      if (own) {
        list.songs = tidy([...list.songs, ...own.songs]);
        list.phones = tidyPhones([...list.phones, ...own.phones]);
        list.names = tidyNames([...list.names, ...own.names]);
        list.nights = tidyNights([...list.nights, ...own.nights]);
        list.fixed ||= own.fixed;
      }
      seen(list, hash);
      const old = [person.group, mine?.group].filter(Boolean), name = old.find(item => item.name)?.name;
      if (name) list.fixed = name; // le prénom corrigé survit à la réunion du bar
      save(list);
      if (old.length) {
        // Les listes réunies par le bar suivent ; au-delà de cinq téléphones, les
        // moins récemment vues redeviennent seules.
        const rest = new Map([...person.members, ...mine?.members || []].filter(item => item.id !== list.id && item.id !== own?.id).map(item => [item.id, item]));
        let room = PHONES_MAX - list.phones.length;
        const near = [...rest.values()].sort((a, b) => lastSeen(b) - lastSeen(a)).filter(item => { room -= item.phones.length; return room >= 0; });
        writeGroups([...person.groups.filter(item => !old.some(gone => gone.lists[0] === item.lists[0])),
          ...(near.length ? [{ lists: [list.id, ...(own ? [own.id] : []), ...near.map(item => item.id)], ...(name ? { name } : {}) }] : [])]);
      }
      // Les clés, puis le renvoi : un disque plein ici, et le même geste refait suffit.
      if (own && hasKey(own)) writeKeys(capKeys(readKeys().map(key => key.list === own.id ? { ...key, list: list.id } : key), [list.id]));
      // Le renvoi de l'ancienne liste d'abord : coupé ensuite, ce téléphone y passe déjà.
      if (own) write(listFile(own.id), { list: list.id });
      write(phoneFile(hash), { list: list.id });
      counts.clear();
    }
    return { count: count(hash) };
  }

  // ---------------------------------------------------------------- clés des téléphones
  // Au-delà de cinq par personne, la plus ancienne part.
  function capKeys(all, ids) {
    const extra = all.filter(key => ids.includes(key.list)).sort((a, b) => b.at - a.at).slice(KEYS_MAX);
    return all.filter(key => !extra.includes(key));
  }
  // Une clé au moins mène à une liste, pour cette adresse ; jamais d'erreur.
  function anyKey(rp) {
    try { return enabled() && readKeys().some(key => key.rp === rp); } catch (error) { report('lecture impossible', error); return false; }
  }
  const ownKeys = hash => { const person = personAt(hash); return person ? keysOf(person.members.map(list => list.id)).map(key => key.id) : []; };
  // « Oui » : connu dès maintenant, même sans chanson. La liste d'abord : coupé ensuite,
  // il n'y a pas de clé qui ne mène à rien.
  // `by` : le navigateur qui l'a créée ; `who` : la personne de ce soir.
  function addKey(hash, key, name = '', { by = hash, who = '' } = {}) {
    if (!enabled() || !isHash(hash) || refused(hash) || readKeys().length >= ALL_KEYS_MAX || readKeys().some(item => item.id === key.id)) return false;
    const list = written(hash)?.list || create(hash);
    if (!list.nights.length || list.nights[0].day !== dayOf(now())) list.nights = tidyNights([...list.nights, { day: dayOf(now()), at: [] }]);
    named(list, name);
    seen(list, hash);
    save(list);
    const members = personAt(hash).members.map(item => item.id);
    writeKeys(capKeys([...readKeys(), { ...key, list: list.id, by, phones: [...new Set([hash, by])], who, name, at: now() }], members));
    return true;
  }
  // Clé gardée ; null : inconnue, ou sa liste n'existe plus (effacée, douze mois sans venir).
  function keyById(id) {
    const key = enabled() ? readKeys().find(item => item.id === id) : null;
    return key && personOf(resolve(key.list)) ? key : null;
  }
  // Son téléphone l'a prouvé : ce navigateur rejoint sa liste. Il avait la sienne : les deux
  // sont réunies comme par le bar, qui peut les séparer ; au-delà de cinq téléphones, elles
  // se mélangent. Un refus de tout garder tombe, comme avec le lien personnel. `name` : le
  // prénom qu'il porte ici, désormais le sien.
  function useKey(id, hash, name = '') {
    const key = keyById(id), list = key && resolve(key.list);
    if (!list || !isHash(hash)) return false;
    keep(hash);
    if (!sameList(id, hash)) {
      let joined = false;
      if (written(hash)) try { join({ id: list.id }, { hash }); joined = true; } catch (error) { if (!error.regular) throw error; }
      if (!joined && !link(list.secret, hash)) return false;
    }
    const mine = written(hash)?.list;
    if (cleanName(name) && mine) { named(mine, name); seen(mine, hash, name); save(mine); }
    writeKeys(readKeys().map(item => item.id === id ? { ...item, list: list.id, phones: [...item.phones.filter(phone => phone !== hash), hash].slice(-PHONES_MAX) } : item));
    return true;
  }
  // La clé mène-t-elle déjà à la personne de ce téléphone ?
  function sameList(id, hash) {
    const key = keyById(id), list = key && resolve(key.list), person = written(hash);
    return !!list && !!person?.members.some(item => item.id === list.id);
  }
  // Le prénom de la personne à qui mène cette clé.
  function keyName(id) {
    const key = keyById(id), person = key && personOf(resolve(key.list));
    return person ? namesOf(person.members, person.group).name || key.name : '';
  }
  // Une clé de ce bar, pour cette adresse, qui n'est pas à ces téléphones ; jamais d'erreur.
  function otherKey(rp, ...hashes) {
    try {
      const own = new Set(hashes.flatMap(listsOf));
      return enabled() && readKeys().some(key => key.rp === rp && !own.has(key.list));
    } catch (error) { report('lecture impossible', error); return false; }
  }
  // Clés que son téléphone ne doit pas doubler : les siennes, puis celles de tout le bar,
  // les plus récentes d'abord. Chromium refuse une demande qui en nomme plus de 64.
  function keysToExclude(hash, rp) {
    const own = ownKeys(hash);
    const others = readKeys().filter(key => key.rp === rp && !own.includes(key.id)).sort((a, b) => b.at - a.at).map(key => key.id);
    return [...own, ...others].slice(0, EXCLUDE_MAX);
  }
  // « Déjà fait dans un autre navigateur ? » : les clés du bar qui ne sont pas déjà les
  // siennes. Trop nombreuses pour une demande : aucune liste, le téléphone montre tout.
  // `twin` : celles des siennes qui mènent à une autre fiche ce soir.
  function keysToFind(rp, twin, ...hashes) {
    const own = new Set(hashes.flatMap(ownKeys)), others = readKeys().filter(key => key.rp === rp && (!own.has(key.id) || twin.includes(key.id))).map(key => key.id);
    return others.length > EXCLUDE_MAX ? [] : others;
  }
  // Elle vient de servir à cette personne de ce soir.
  function servedKey(id, who, name) { writeKeys(readKeys().map(item => item.id === id ? { ...item, who, name } : item)); }
  // Clés que ce téléphone a créées ou qui l'ont fait reconnaître ; sans lire le disque, jamais d'erreur.
  const keysAt = hash => { try { return readKeys().filter(key => key.phones.includes(hash)); } catch (error) { report('lecture impossible', error); return []; } };
  // « Retirer » : ses clés partent, sa liste reste ; sans chanson, son prénom seul, et le
  // bar ne le voit plus dans « Habitués ».
  function removeKeys(hash) {
    const person = personAt(hash), ids = ownKeys(hash);
    if (!ids.length) return [];
    dropKeys(key => ids.includes(key.id));
    for (const list of person.members) if (list.nights.length && !list.songs.length) { list.nights = list.nights.filter(night => night.at.length); save(list); }
    return ids;
  }

  // ---------------------------------------------------------------- « Habitués »
  // Le bar désigne une fiche par une de ses listes (`id`), ou une personne de ce
  // soir par l'empreinte de son téléphone (`hash`, posée par le serveur).
  function find({ id, hash }) {
    if (hash) return personAt(hash);
    return isHash(id) ? personOf(resolve(id)) : null;
  }
  const part = members => {
    const nights = nightsOf(members);
    return { evenings: nights.length, last: nights[0]?.day || null };
  };
  // Une fiche : prénoms, soirs, chansons (celles que voit le chanteur) et, réunie
  // par le bar, chacune de ses parties. Personne de ce soir sans liste : `name`.
  function card({ id, hash, name = '' }) {
    const person = find({ id, hash });
    if (!person) {
      if (!hash || refused(hash)) throw goneRefusal();
      return { id: null, name, others: [], evenings: 0, last: null, days: [], songs: [], parts: [] };
    }
    const { list, members, group } = person, shown = members.filter(item => item.phones.length);
    const names = namesOf(members, group);
    return { id: list.id, ...names, name: names.name || name, ...part(members), days: nightsOf(members).map(night => night.day), songs: songsOf(members),
      parts: shown.length > 1 ? shown.map(item => ({ id: item.id, name: namesOf([item]).name, songs: item.songs.length, ...part([item]) })) : [] };
  }
  // « C'est la même personne ». Refait : rien ne change.
  function join(one, other) {
    const found = [one, other].map(ref => {
      const person = find(ref);
      if (!person && (!ref.hash || refused(ref.hash))) throw goneRefusal();
      return person;
    });
    if (one.hash && one.hash === other.hash) return;
    if (found[0] && found[1]?.members.some(list => list.id === found[0].list.id)) return;
    if (found.reduce((sum, person) => sum + (person ? phonesOf(person.members).length : 1), 0) > PHONES_MAX) {
      throw refusal('Cinq téléphones au plus par personne : sépare ou efface d’abord une de ces fiches.');
    }
    const lists = [one, other].flatMap((ref, index) => {
      if (found[index]) return found[index].members.map(list => list.id);
      const list = create(ref.hash);
      named(list, ref.name);
      seen(list, ref.hash);
      save(list);
      return [list.id];
    });
    const name = found.find(person => person?.group?.name)?.group.name;
    writeGroups([...readGroups().filter(group => !group.lists.some(id => lists.includes(id))), { lists, ...(name ? { name } : {}) }]);
  }
  // « Séparer » (le bar, `id` de la partie) et « Ce n'est pas moi » (`hash`) : cette
  // liste reprend sa vie seule. Refait : rien ne change.
  function split(ref) {
    const person = find(ref);
    if (!person && ref.id) throw goneRefusal();
    if (person && person.members.length > 1) takeOut(person);
  }
  function takeOut({ list, members, group, groups }) {
    const holds = part => phonesOf(part).length > 0 && (songsOf(part).length > 0 || part.some(hasKey));
    const rest = members.filter(item => item !== list), stay = rest.length > 1 && holds(rest);
    writeGroups([...groups.filter(item => item !== group), ...(stay ? [{ ...group, lists: rest.map(item => item.id) }] : [])]);
    // Une clé ne fait plus reconnaître les téléphones de l'autre part.
    const ids = part => part.map(item => item.id), phones = part => phonesOf(part).map(phone => phone.hash);
    if (members.some(hasKey)) writeKeys(readKeys().map(key => {
      const away = key.list === list.id ? phones(rest) : ids(rest).includes(key.list) ? phones([list]) : [];
      return away.length ? { ...key, phones: key.phones.filter(phone => !away.includes(phone)) } : key;
    }));
    // Une part que son téléphone a effacée, ou sans aucune chanson, ne tenait que par l'autre :
    // son téléphone ne montrerait plus rien à effacer.
    for (const alone of [[list], rest]) if (!holds(alone)) for (const item of alone) drop(item);
  }
  // Une liste et les renvois qui y mènent ; un téléphone qui a rechanté depuis garde le sien.
  function drop(list) {
    const phones = list.phones.filter(({ hash }) => resolve(read(phoneFile(hash))?.list)?.id === list.id);
    dropKeys(key => key.list === list.id);
    erase(listFile(list.id));
    for (const { hash } of phones) erase(phoneFile(hash));
    counts.clear();
  }
  function rename(ref, name) {
    const person = find(ref);
    if (!person) throw goneRefusal();
    const { list, group, groups } = person;
    if (person.members.length > 1) { writeGroups(groups.map(item => item === group ? { ...group, name } : item)); return; }
    list.fixed = name;
    save(list);
  }
  // `parts` : les parties de la fiche affichée ; réunie depuis à une autre, elle ne part pas.
  function discard(ref, parts = []) {
    const person = find(ref);
    if (!person) throw goneRefusal();
    const now = card(ref), ids = list => list.map(String).sort().join();
    if ((ref.id && now.id !== ref.id) || ids(now.parts.map(item => item.id)) !== ids(parts)) throw refusal('Cette fiche a changé : ouvre-la de nouveau.');
    erasePerson(person);
  }
  // Toutes les fiches qui ont un prénom et un soir, par petits paquets : la soirée
  // continue entre deux. `damaged` : fichiers illisibles, que la page du bar compte.
  async function everyone() {
    let names, damaged = 0;
    try { names = await disk.promises.readdir(dir); }
    catch (error) { if (error.code === 'ENOENT') return { people: [], damaged }; throw error; }
    const off = new Set(names.filter(name => name.startsWith('refus-')).map(name => FILE.exec(name)?.[2]));
    const lists = new Map(), links = new Map(), users = new Map();
    const files = names.filter(name => name.startsWith('liste-') && FILE.test(name));
    for (let from = 0; from < files.length; from += BATCH) {
      await Promise.all(files.slice(from, from + BATCH).map(async name => {
        const id = FILE.exec(name)[2];
        let list = null;
        try { list = listFrom(id, parse(await disk.promises.readFile(path.join(dir, name), 'utf8'))); }
        catch (error) { if (error.code === 'ENOENT') return; report('lecture impossible', error); }
        if (!list) { damaged++; return; }
        if (list.list) { links.set(id, list.list); return; }
        const phones = list.phones.filter(phone => !off.has(phone.hash));
        if (list.phones.length && !phones.length) return;
        for (const { hash } of phones) users.set(hash, [...users.get(hash) || [], id]);
        lists.set(id, { id, phones, names: list.names, nights: list.nights.map(({ day }) => ({ day })), fixed: list.fixed });
      }));
    }
    const end = id => { for (const passed = new Set(); links.has(id) && !passed.has(id); id = links.get(id)) passed.add(id); return id; };
    // Deux listes disent avoir ce téléphone (lien personnel coupé en route) : son renvoi tranche.
    for (const [hash, ids] of users) {
      if (ids.length < 2) continue;
      let mine;
      try { mine = end(JSON.parse(await disk.promises.readFile(phoneFile(hash), 'utf8')).list); } catch (_) { /* aucune */ }
      for (const id of ids) if (id !== mine) lists.get(id).phones = lists.get(id).phones.filter(phone => phone.hash !== hash);
    }
    let groups = [];
    try {
      const data = read(groupsFile);
      if (!data && names.includes('reunions.json')) damaged++;
      groups = groupsFrom(data);
    } catch (error) { report('lecture impossible', error); damaged++; }
    const people = [], placed = new Set();
    const place = (members, group) => {
      for (const list of members) placed.add(list.id);
      const nights = nightsOf(members), { name, others } = namesOf(members, group);
      const first = members.find(list => list.phones.length);
      if (first && name && nights.length && !group?.gone) people.push({ id: first.id, name, others, evenings: nights.length, last: nights[0].day });
    };
    for (const group of groups) place([...new Set(group.lists.map(end))].filter(id => lists.has(id) && !placed.has(id)).map(id => lists.get(id)), group);
    for (const list of lists.values()) if (!placed.has(list.id)) place([list]);
    return { people, damaged };
  }

  // Réunions : un effacement coupé est fini, une liste disparue ou suivie ailleurs est
  // remplacée, une personne d'une seule liste n'en est plus une. Lues une à une ;
  // celles que le bar change pendant ce temps restent telles quelles.
  async function tidyGroups() {
    const done = new Map();
    for (const group of readGroups()) {
      await new Promise(setImmediate);
      const members = [...new Map(group.lists.map(resolve).filter(Boolean).map(list => [list.id, list])).values()];
      done.set(JSON.stringify(group), !group.gone && members.length > 1 ? { ...group, lists: members.map(list => list.id) } : null);
      if (!group.gone) continue;
      for (const list of members) drop(list);
    }
    const groups = readGroups(), kept = groups.map(group => done.has(JSON.stringify(group)) ? done.get(JSON.stringify(group)) : group).filter(Boolean);
    if (JSON.stringify(kept) !== JSON.stringify(groups)) writeGroups(kept);
  }
  // Douze mois sans venir, ou ni prénom, ni chanson, ni clé et pas réunie par le bar (geste
  // coupé) : la liste part, puis les renvois qui n'y mènent plus.
  // Un fichier à la fois, sans retenir la soirée ; relu juste avant d'être effacé.
  async function sweep() {
    let names;
    try { names = await disk.promises.readdir(dir); }
    catch (error) { if (error.code !== 'ENOENT') report('ménage impossible', error); return; }
    const old = async name => now() - (await disk.promises.stat(path.join(dir, name))).mtimeMs > KEPT_MS;
    const late = list => !list.list && !list.phones.some(phone => now() - phone.seen <= KEPT_MS);
    // Un vieux téléphone réuni par le bar à un autre qui vient encore reste.
    const expired = list => late(list) && !(personOf(list)?.members || []).some(item => !late(item));
    const bare = list => !list.list && !list.songs.length && !list.names.length && !hasKey(list);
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
      if (!late(list) && !bare(list)) return;
      const again = listFrom(idOf(name), read(file));
      if (again && (expired(again) || (bare(again) && personOf(again)?.group === null))) { dropKeys(key => key.list === again.id); erase(file); }
    });
    await pass(name => FILE.test(name) && !name.startsWith('refus-'), async name => {
      const file = path.join(dir, name);
      await disk.promises.readFile(file); // rend la main entre deux fichiers
      const data = read(file);
      if (!data?.list) return;
      const list = resolve(data.list);
      if (!list || (name.startsWith('tel-') && !list.phones.some(phone => phone.hash === idOf(name)))) erase(file);
    });
    await pass(name => name.startsWith('refus-') && FILE.test(name), async name => { if (await old(name)) erase(path.join(dir, name)); else leave(idOf(name)); });
    try { await tidyGroups(); } catch (error) { report('ménage impossible', error); }
    // Clés qui ne mènent plus à rien.
    try {
      const dead = new Set();
      for (const key of readKeys()) { await new Promise(setImmediate); if (!resolve(key.list)) dead.add(key.id); }
      dropKeys(key => dead.has(key.id) && !resolve(key.list));
    } catch (error) { report('ménage impossible', error); }
    // Reste d'une écriture coupée.
    await pass(name => name.endsWith('.tmp'), async name => {
      if (now() - (await disk.promises.stat(path.join(dir, name))).mtimeMs > DAY) erase(path.join(dir, name));
    });
    counts.clear();
  }

  return { enabled, add, undo, count, nameOf, ownName, listsOf, keeps, evenings, view, secretOf, visit, remove, forget, refuse, keep, look, link, sweep, report,
    keyAt, anyKey, ownKeys, addKey, keyById, keysAt, useKey, sameList, keyName, otherKey, keysToExclude, keysToFind, servedKey, removeKeys,
    everyone, card, join, split, rename, discard };
}

module.exports = { createSungSongs };
