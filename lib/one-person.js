'use strict';
// Deux fiches de la même personne ce soir, réunies en une (demande du propriétaire du
// 30 décembre 2026) : son téléphone l'a prouvé par sa clé, et elle l'a confirmé. `p` reste,
// avec son prénom et son téléphone ; `other` disparaît.
//
// L'ordonnanceur ne change pas. `p` reçoit les passages des deux, le plus récent dernier
// passage et la plus ancienne des deux attentes. Sa place (lib/scheduler/line.js) est
// l'heure la plus tardive entre la fin de ce dernier passage et le début de cette attente :
// jamais avant la meilleure des deux places d'origine.
const sum = (p, other, key) => { if (p[key] || other[key]) p[key] = (p[key] || 0) + (other[key] || 0); };
const latest = (p, other, key) => { if (other[key] > (p[key] || 0)) p[key] = other[key]; };

// Ce que la file sait d'une attente ; null : aucun titre ne l'attend.
const waitOf = (sched, p) => sched.songsOf(p).length
  ? { place: sched._lineBase(p.id), turn: 0, readySince: p.readySince, readySerial: p.readySerial, waitingSince: p.waitingSince } : null;

// `wait` : l'attente à garder, la plus ancienne des deux (server.js) ; à appeler une fois
// les titres d'`other` passés chez `p`.
function fold(sched, p, other, wait) {
  p.placeTurn = Math.max(sched._linePlaceTurn(p), sched._linePlaceTurn(other), wait?.turn || 0);
  if (wait && p.song) for (const key of ['readySince', 'readySerial', 'waitingSince']) if (wait[key] !== undefined) p[key] = wait[key];
  for (const key of ['sung', 'duetGuestCount']) sum(p, other, key);
  for (const key of ['lastAppearanceTurn', 'lastSungAt', 'over']) latest(p, other, key);
  if (other.stageCount) {
    const count = p.stageCount = { solo: 0, duo: 0, soloAt: null, duoAt: null, ...p.stageCount };
    for (const key of ['solo', 'duo']) { sum(count, other.stageCount, key); latest(count, other.stageCount, `${key}At`); }
  }
  p.joinedAt = Math.min(p.joinedAt, other.joinedAt);
  if (other.firstAskedAt) p.firstAskedAt = Math.min(p.firstAskedAt || Infinity, other.firstAskedAt);
  if (!p.bonus && other.bonus) p.bonus = other.bonus;
  if (!p.privateNote && other.privateNote) p.privateNote = other.privateNote;
  if (other.viaEvent) p.viaEvent = true;
  if (sched.roundPeople.has(other.id)) sched.roundPeople.add(p.id);
  for (const kept of [sched.roundUse, sched.roundApps]) if (kept.has(other.id)) kept.set(p.id, (kept.get(p.id) || 0) + kept.get(other.id));
  // Les passages finis sont désormais les siens.
  const mine = id => id === other.id ? p.id : id;
  for (const entry of sched.stageHistory) {
    if (entry.ids.includes(p.id) && entry.ids.includes(other.id)) entry.ids = entry.ids.filter(id => id !== other.id);
    entry.ids = entry.ids.map(mine);
    for (const role of ['ownerId', 'partnerId']) if (entry.staffDuo?.[role]) entry.staffDuo[role] = mine(entry.staffDuo[role]);
    const done = entry.sung?.done;
    if (done?.[other.id]) { done[p.id] ||= done[other.id]; delete done[other.id]; }
  }
  sched._drop(other, false);
}

module.exports = { fold, waitOf };
