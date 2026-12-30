'use strict';
// « Déjà venu ici ? » : reconnaître quelqu'un sur un autre navigateur ou un autre
// téléphone par une chanson qu'il a déjà chantée dans ce bar (demande du propriétaire
// du 30 décembre 2026). Ni compte, ni numéro, ni empreinte d'appareil.
//
// Six titres : un par personne possible, les autres jamais chantés par aucune d'elles.
// Le téléphone reçoit les six textes et renvoie un rang : lequel est à qui reste ici.
// Le tirage tient au secret de la soirée et au prénom, pas au téléphone : deux
// navigateurs qui posent la même question voient les mêmes titres, et les comparer
// n'apprend rien. Ce module ne lit rien : les personnes possibles viennent de server.js.
const crypto = require('crypto');

const TITLES = 6;
const PEOPLE = 3;
const TRIES = 2; // mauvaises réponses par téléphone et par soirée
const NAMES = 5; // prénoms différents par téléphone et par soirée
const WRONG = 12; // mauvaises réponses par prénom et par soirée, tous téléphones confondus
const ASKERS = 500;
const HASH = /^[0-9a-f]{64}$/;
const isHash = value => typeof value === 'string' && HASH.test(value);

// Titres connus de tous, quand le bar n'en a pas encore assez à lui.
const FAMOUS = [
  ['Les lacs du Connemara', 'Michel Sardou'], ['Je te promets', 'Johnny Hallyday'], ['Allumer le feu', 'Johnny Hallyday'],
  ['La Bohème', 'Charles Aznavour'], ['Emmenez-moi', 'Charles Aznavour'], ['Non, je ne regrette rien', 'Édith Piaf'],
  ['Les Champs-Élysées', 'Joe Dassin'], ['Siffler sur la colline', 'Joe Dassin'], ['Alexandrie Alexandra', 'Claude François'],
  ['Voyage, voyage', 'Desireless'], ['Femme libérée', 'Cookie Dingler'], ['Partenaire particulier', 'Partenaire Particulier'],
  ['Les démons de minuit', 'Images'], ['Libertine', 'Mylène Farmer'], ['Résiste', 'France Gall'], ['Mistral gagnant', 'Renaud'],
  ['L’envie d’aimer', 'Daniel Lévi'], ['Belle', 'Notre-Dame de Paris'], ['Pour que tu m’aimes encore', 'Céline Dion'],
  ['J’irai où tu iras', 'Céline Dion'], ['Formidable', 'Stromae'], ['Dernière danse', 'Indila'], ['Je veux', 'Zaz'],
  ['Djadja', 'Aya Nakamura'], ['Bohemian Rhapsody', 'Queen'], ['Don’t Stop Me Now', 'Queen'], ['Dancing Queen', 'ABBA'],
  ['Mamma Mia', 'ABBA'], ['I Will Survive', 'Gloria Gaynor'], ['Wonderwall', 'Oasis'], ['Zombie', 'The Cranberries'],
  ['Billie Jean', 'Michael Jackson'], ['Hotel California', 'Eagles'], ['Sweet Caroline', 'Neil Diamond'], ['Africa', 'Toto'],
  ['Take On Me', 'a-ha'], ['Livin’ on a Prayer', 'Bon Jovi'], ['Someone Like You', 'Adele'], ['Rolling in the Deep', 'Adele'],
  ['Valerie', 'Amy Winehouse'], ['Shallow', 'Lady Gaga'], ['Let It Be', 'The Beatles'],
].map(([title, artist]) => ({ title, artist }));

// Sans majuscules, accents ni ponctuation : « Jean-Pierre » et « jean pierre » se valent.
const plain = value => String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const nameKey = plain;
// Le titre seul : deux versions d'une même chanson ne se départagent pas. Un titre sans
// lettre ni chiffre reste lui-même.
const titleKey = song => plain(String(song?.title || '').replace(/\(.*?\)/g, ' ')) || String(song?.title || '').trim();
const text = ({ title, artist }) => ({ title: String(title), artist: String(artist || '') });

function createSongQuestion({ random = () => crypto.randomBytes(32).toString('hex') } = {}) {
  let secret = random();
  const askers = new Map(); // empreinte du téléphone → { tries, names, none, auto, shown }
  const wrong = new Map(); // prénom → mauvaises réponses de la soirée

  const rank = (name, key) => crypto.createHmac('sha256', secret).update(`${name}\n${key}`).digest('hex');
  // `people` : { songs, others }, la dernière venue d'abord ; `songs`, les titres à
  // proposer ; `others`, ce qu'elle a chanté aussi. `pool` : titres du bar. Rend { titles, who }, `who[i]` étant le rang de la personne ou null ; ou null.
  function draw(name, people, pool) {
    const byRank = songs => songs.map(song => ({ song, key: titleKey(song) })).filter(row => row.key)
      .map(row => ({ ...row, rank: rank(name, row.key) })).sort((a, b) => a.rank < b.rank ? -1 : 1);
    const chosen = people.slice(0, PEOPLE), sets = chosen.map(person => new Set(person.songs.map(titleKey)));
    const rows = new Map();
    chosen.forEach((person, index) => {
      // Un titre à elle seule ; sinon un titre partagé, qui va à la dernière venue.
      const own = byRank(person.songs).filter(row => !rows.has(row.key));
      const pick = own.find(row => !sets.some((set, i) => i !== index && set.has(row.key))) || own[0];
      if (pick) rows.set(pick.key, { ...pick, who: sets.findIndex(set => set.has(pick.key)) });
    });
    if (!rows.size) return null;
    // Jamais un leurre qu'une personne de ce prénom a chanté, même au-delà des trois.
    const sung = new Set(people.flatMap(person => [...person.songs, ...person.others || []].map(titleKey)));
    for (const source of [pool, FAMOUS]) for (const row of byRank(source)) {
      if (rows.size >= TITLES) break;
      if (!sung.has(row.key) && !rows.has(row.key)) rows.set(row.key, { ...row, who: null });
    }
    const mixed = [...rows.values()].sort((a, b) => rank(`ordre ${name}`, a.key) < rank(`ordre ${name}`, b.key) ? -1 : 1);
    return { titles: mixed.map(row => text(row.song)), who: mixed.map(row => row.who) };
  }

  const asker = hash => askers.get(hash) || { tries: 0, names: [], none: [], auto: false, shown: null };
  function keep(hash, row) {
    askers.delete(hash);
    askers.set(hash, row);
    if (askers.size > ASKERS) askers.delete(askers.keys().next().value);
  }
  // Ce téléphone peut-il encore poser cette question ? `auto` : la feuille qui s'ouvre
  // seule, une fois ; `again` : le chanteur la redemande après « Aucune ».
  function allows(hash, name, { auto = false, again = false } = {}) {
    const row = asker(hash), key = nameKey(name);
    return !!key && row.tries < TRIES && (wrong.get(key) || 0) < WRONG && !(auto && row.auto) &&
      (again || !row.none.includes(key)) && (row.names.includes(key) || row.names.length < NAMES);
  }
  const canAsk = hash => asker(hash).tries < TRIES;
  // Prénom essayé, trouvé ou non : cinq au plus.
  function tried(hash, name) {
    const row = asker(hash), key = nameKey(name);
    if (!row.names.includes(key)) keep(hash, { ...row, names: [...row.names, key] });
  }
  // Pose la question et retient à qui est chaque titre. `refs[i]` : { list, person }.
  function show(hash, name, drawn, refs, { auto = false } = {}) {
    const row = asker(hash);
    keep(hash, { ...row, auto: row.auto || auto, shown: { name: nameKey(name), titles: drawn.titles,
      who: drawn.who.map(i => i === null ? null : refs[i]) } });
    return { titles: drawn.titles, left: TRIES - row.tries };
  }
  const shown = hash => asker(hash).shown;
  // La même question, encore ouverte sur ce téléphone : les mêmes titres.
  function again(hash, name) {
    const row = asker(hash);
    return row.shown?.name === nameKey(name) ? { titles: row.shown.titles, left: TRIES - row.tries } : null;
  }
  // « Aucune » : ce prénom n'est plus demandé tout seul à ce téléphone.
  function none(hash) {
    const row = asker(hash);
    if (row.shown) keep(hash, { ...row, none: [...new Set([...row.none, row.shown.name])].slice(-NAMES), shown: null });
  }
  function miss(hash) {
    const row = asker(hash), tries = row.tries + 1, left = TRIES - tries;
    wrong.set(row.shown.name, (wrong.get(row.shown.name) || 0) + 1);
    const over = left <= 0 || wrong.get(row.shown.name) >= WRONG;
    keep(hash, { ...row, tries, shown: over ? null : row.shown });
    return over ? 0 : left;
  }
  function done(hash) { if (askers.has(hash)) keep(hash, { ...asker(hash), shown: null }); }

  function reset() { secret = random(); askers.clear(); wrong.clear(); }
  const snapshot = () => ({ secret, askers: [...askers], wrong: [...wrong] });
  // Sauvegarde de la soirée (night-state.js) : une ligne abîmée est oubliée.
  function restore(data) {
    reset();
    if (!isHash(data?.secret)) return;
    secret = data.secret;
    const names = value => (Array.isArray(value) ? value : []).filter(name => typeof name === 'string' && name.length <= 80).slice(0, NAMES);
    const count = value => Number.isInteger(value) && value > 0 ? value : 0;
    for (const [hash, row] of (Array.isArray(data.askers) ? data.askers : []).filter(Array.isArray).slice(-ASKERS)) {
      if (!isHash(hash) || !row || typeof row !== 'object') continue;
      const s = row.shown, valid = s && typeof s.name === 'string' && Array.isArray(s.titles) && Array.isArray(s.who) &&
        s.titles.length === s.who.length && s.titles.length <= TITLES && s.titles.every(song => typeof song?.title === 'string');
      askers.set(hash, { tries: count(row.tries), names: names(row.names), none: names(row.none), auto: row.auto === true,
        shown: valid ? { name: s.name, titles: s.titles.map(text), who: s.who.map(ref => ref && typeof ref === 'object' ? {
          list: isHash(ref.list) ? ref.list : null, person: typeof ref.person === 'string' ? ref.person : null } : null) } : null });
    }
    for (const [name, times] of (Array.isArray(data.wrong) ? data.wrong : []).filter(Array.isArray).slice(-ASKERS)) {
      if (typeof name === 'string' && count(times)) wrong.set(name, times);
    }
  }
  return { draw, allows, canAsk, tried, show, shown, again, none, miss, done, reset, snapshot, restore };
}

module.exports = { createSongQuestion, nameKey, titleKey, FAMOUS };
