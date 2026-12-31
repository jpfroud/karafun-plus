'use strict';
// Les chansons d'une personne notée partie, gardées pour son retour (demande du
// propriétaire du 30 décembre 2026) : dans leur ordre, avec l'attente déjà faite au
// moment du départ. Le temps d'absence ne compte pas : elle ne perd rien et ne gagne
// rien. L'ordonnanceur n'en sait rien ; il reçoit au retour des titres et un début
// d'attente, comme pour toute demande.
const HOUR = 3600 * 1000;
const SONGS_MAX = 24; // vingt titres de sa liste, et ceux qui sortent de KaraFun

const song = (item, duet, more = {}) => ({ entryId: item.entryId, songId: item.songId, title: item.title, artist: item.artist || '',
  img: item.img || null, duration: item.duration || null, ...(item.settings ? { settings: { ...item.settings } } : {}), ...(duet ? { duet: true } : {}), ...more });

// L'attente faite au départ, en temps et en passages. `row` : la personne telle
// qu'elle était avant l'envoi d'un titre à KaraFun (reçu du titre), sinon elle-même.
function waitOf(sched, row, now) {
  const clock = sched._lineClock(), turn = Number.isSafeInteger(row.placeTurn) ? row.placeTurn : sched._linePlaceTurn(row);
  return { waited: Math.max(0, now - sched._linePlace(row.readySince || now, Math.min(turn, sched.appearanceSerial), clock)),
    turns: Math.max(0, sched._waitSerial() - (row.readySerial || 0)) };
}

// À prendre avant le départ. `sent` : ses titres déjà dans KaraFun, pas commencés, avec
// leur reçu ; KaraFun peut encore les jouer s'il refuse de les rendre.
function keep(sched, p, sent = [], now = Date.now()) {
  const held = p.leftSongs?.songs || [], mine = sched.songsOf(p);
  // `late` : reparti avant que KaraFun rende son premier titre, qui reste le premier.
  const first = p.leftSongs?.late ? held : [];
  const songs = [...first, ...sent.map(sel => song(sel.song, sel.ids.length > 1)), ...mine.map(item => song(item, !!item.duet)), ...held]
    .filter((item, i, all) => all.findIndex(other => other.songId === item.songId) === i).slice(0, SONGS_MAX);
  if (!songs.length) return null;
  const credit = sent[0]?.turnCredit?.before?.people?.find(row => row.id === p.id);
  return { songs, ...(credit || mine.length ? waitOf(sched, credit || p, now) : { waited: p.leftSongs?.waited || 0, turns: p.leftSongs?.turns || 0 }) };
}

// Rend à `p` l'attente gardée, comptée à rebours depuis `backAt` (heure du retour) et
// `backTurn` (passages à cette heure).
function giveWait(sched, p, { waited, turns, backAt, backTurn }) {
  const clock = sched._lineClock(), head = sched._lineHeadStartMs(), place = backAt - waited;
  p.readySince = Math.min(backAt, place + head);
  // Plus récente que l'avance donnée à une demande : elle attendait depuis qu'elle a
  // quitté la scène. Son repère devient le premier passage fini à partir de cette heure-là : un passage
  // de moins au plus, jamais plus d'attente qu'avant.
  if (place > p.readySince - head) p.placeTurn = clock.ends.find(([, end]) => end >= place)?.[0] ?? sched.appearanceSerial;
  p.readySerial = Math.max(0, Math.min(backTurn, sched._waitSerial()) - turns);
  p.waitingSince = Math.min(backAt, place);
  sched.version++;
}

// Lu sur le disque (night-state.js) : une valeur abîmée est oubliée, jamais un échec.
function clean(left) {
  const count = value => Number.isFinite(value) && value >= 0;
  if (!left || typeof left !== 'object' || !Array.isArray(left.songs) || !count(left.waited) || !count(left.turns)) return null;
  const songs = left.songs.filter(item => item && typeof item === 'object' && typeof item.entryId === 'string' &&
    Number.isSafeInteger(item.songId) && item.songId > 0 && typeof item.title === 'string' && item.title).slice(0, SONGS_MAX)
    .map(item => song({ ...item, settings: item.settings && typeof item.settings === 'object' ? item.settings : null }, item.duet === true));
  if (!songs.length) return null;
  return { songs, waited: Math.min(left.waited, 24 * HOUR), turns: Math.floor(left.turns),
    ...(count(left.backAt) ? { backAt: left.backAt, backTurn: count(left.backTurn) ? Math.floor(left.backTurn) : 0, ...(left.late === true ? { late: true } : {}) } : {}) };
}

module.exports = { keep, giveWait, clean };
