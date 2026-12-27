'use strict';
// Mode hébergé : nombre de chansons que l'hébergeur permet hors d'une soirée
// (`songAllowance` dans hebergeur.json, lib/hosted.js). Une chanson compte quand
// elle commence ; celles envoyées et pas commencées occupent une place. Le
// compte est écrit aussitôt dans data/chansons-permises.json : ni redémarrage, ni
// nouvelle soirée, ni remise à zéro ne l'effacent ; seul un `ref` neuf le fait.
// Sans limite, rien n'est lu ni écrit. Dans le doute, pas de limite.
const { writeSmallFile } = require('./durable-write');

const REF = /^[A-Za-z0-9_-]{1,64}$/;
const KEPT_SONGS = 10;
const isCount = value => Number.isSafeInteger(value) && value >= 0;

// `limit()` : { ref, max, used, link }, ou null quand rien n'est limité.
function createSongAllowance({ file, disk, persistent = true, limit, log = () => {} }) {
  let state, told = false; // { ref, used, songs } ; null : aucune limite lue

  function saved() {
    if (state !== undefined) return state;
    state = null;
    if (!persistent) return state;
    try {
      const read = JSON.parse(disk.readFileSync(file, 'utf8'));
      if (read?.version !== 1 || typeof read.ref !== 'string' || !REF.test(read.ref) || !isCount(read.used)) throw new Error('contenu abîmé');
      state = { ref: read.ref, used: read.used, songs: (Array.isArray(read.songs) ? read.songs : []).filter(key => typeof key === 'string').slice(-KEPT_SONGS) };
    } catch (problem) { if (problem.code !== 'ENOENT') log(`Compte des chansons permises illisible (${problem.code || 'contenu abîmé'}) : il repart de celui de l’hébergeur.`); }
    return state;
  }
  function save() {
    if (!persistent) return;
    try { writeSmallFile(file, JSON.stringify({ version: 1, ...state }), { disk }); told = false; }
    catch (problem) { if (!told) log(`Compte des chansons permises non enregistré (${problem.code || 'écriture impossible'}).`); told = true; }
  }
  // La limite du moment, et le plus grand des deux comptes retenu ici.
  function current() {
    const now = limit();
    if (!now) return null;
    const kept = saved();
    if (kept?.ref !== now.ref) { state = { ref: now.ref, used: now.used, songs: [] }; save(); }
    else if (now.used > kept.used) { kept.used = now.used; save(); }
    return now;
  }
  const left = now => Math.max(0, now.max - state.used);

  return {
    limited: () => !!current(),
    // Chansons qui peuvent encore partir, `sent` déjà envoyées et pas commencées.
    room(sent = 0) { const now = current(); return now ? Math.max(0, left(now) - sent) : Infinity; },
    // Une chanson de l'application monte sur scène ; `key` la reconnaît, pour
    // ne pas la compter deux fois après un redémarrage ou une relance.
    started(key) {
      if (!current() || state.songs.includes(key)) return;
      state.used++;
      state.songs = [...state.songs, key].slice(-KEPT_SONGS);
      save();
    },
    // Plus une chanson ne peut commencer ; celle-ci (`key`) compte-t-elle déjà (relance) ?
    over: key => { const now = current(); return !!now && left(now) === 0 && !state.songs.includes(key); },
    // Pour la page du bar ; null sans limite.
    view(sent = 0) { const now = current(); return now && { max: now.max, left: left(now), room: Math.max(0, left(now) - sent), link: now.link }; },
    // Pour le rapport : le compte reste connu pendant une soirée ouverte.
    report() { current(); const kept = saved(); return kept && { ref: kept.ref, used: kept.used }; },
  };
}

module.exports = { createSongAllowance, REF };
