'use strict';
// « Prochain karaoké » : les jours de la semaine ou la date que le bar a choisis,
// et la prochaine heure qui en vient. Gardé d'une soirée à l'autre dans
// data/prochain-karaoke.json, jamais avec les réglages d'un soir. Rien de réglé,
// démonstration, soirée unique : rien ne s'affiche nulle part.
//
// Tout se calcule à la demande, à l'heure du bar : une application qui a dormi ne
// garde donc jamais une date passée. Le texte est écrit par les pages
// (public/next-evening.js).
const { localParts, zonedTime, morningAfter } = require('../evening-bounds');
const { writeSmallFile } = require('./durable-write');

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const AHEAD_MAX_MS = 366 * DAY_MS; // au-delà, « vendredi 8 janvier » ne dit plus l'année
// Bar en retard : pendant cette heure, « pas encore commencé » ne renvoie personne
// à la semaine suivante.
const LATE_MS = 60 * 60 * 1000;
const EMPTY = Object.freeze({ days: Object.freeze([]), time: '21:00', date: null, dateTime: '21:00' });

const minutesOf = time => { const [, hour, minute] = TIME.exec(time); return [Number(hour), Number(minute)]; };
function startOn(year, month, day, time, zone) {
  const [hour, minute] = minutesOf(time);
  return zonedTime(year, month, day, hour, zone) + minute * 60000;
}
function dateStart({ date, dateTime }, zone) {
  const [year, month, day] = date.split('-').map(Number);
  return startOn(year, month, day, dateTime, zone);
}

// Première heure de karaoké strictement après `from`, ou null. Une date passe
// devant les jours de la semaine, jusqu'à ce qu'elle soit passée.
function nextStart(settings, from, zone) {
  if (settings.date) {
    const at = dateStart(settings, zone);
    if (at > from) return at;
  }
  const today = localParts(from, zone);
  // Huit jours : le même jour de la semaine suivante compris.
  for (let i = 0; today && settings.days.length && i <= 7; i++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    if (!settings.days.includes((day.getUTCDay() + 6) % 7)) continue;
    const at = startOn(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), settings.time, zone);
    if (at > from) return at;
  }
  return null;
}

// « 2027-01-08T21:00:00+01:00 » : l'heure du bar et son décalage.
function isoLocal(at, zone) {
  const p = localParts(at, zone), local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offset = Math.round((local - at) / 60000), two = value => String(value).padStart(2, '0');
  return `${new Date(local).toISOString().slice(0, 19)}${offset < 0 ? '-' : '+'}${two(Math.trunc(Math.abs(offset) / 60))}:${two(Math.abs(offset) % 60)}`;
}

function read({ days, time, date, dateTime }) {
  if (!Array.isArray(days) || days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error('Jours de la semaine invalides.');
  if (![time, dateTime].every(value => typeof value === 'string' && TIME.test(value))) throw new Error('Donne une heure, par exemple 21:00.');
  if (date !== null && !(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date))) throw new Error('Date invalide.');
  return { days: [...new Set(days)].sort(), time, date, dateTime };
}

function createNextEvening({ file, disk, enabled = () => true, zone, log = () => {}, now = Date.now }) {
  let settings = EMPTY;
  try {
    const saved = JSON.parse(disk.readFileSync(file, 'utf8'));
    if (saved?.version !== 1) throw new Error('version inconnue');
    settings = read(saved);
  } catch (problem) {
    if (problem.code !== 'ENOENT') log(`Prochain karaoké illisible (data/prochain-karaoke.json, ${problem.code || 'contenu abîmé'}) : rien n’est annoncé.`);
  }
  const iso = at => at === null ? null : isoLocal(at, zone());

  return {
    // La prochaine date, ou null. `singing` : qui chante ce soir lit la suivante,
    // même avant l'heure annoncée. `late` : là où le karaoké n'est pas ouvert.
    at({ singing = false, late = false } = {}) {
      if (!enabled()) return null;
      const time = now(), start = nextStart(settings, singing ? morningAfter(time, zone()) : time, zone());
      if (late && start !== null) {
        const before = nextStart(settings, time - LATE_MS, zone());
        if (before <= time) return null;
      }
      return iso(start);
    },
    // Pour la page du bar ; null là où ce réglage n'existe pas.
    view() {
      if (!enabled()) return null;
      const past = settings.date && dateStart(settings, zone()) <= now();
      return { ...settings, date: past ? null : settings.date, next: iso(nextStart(settings, now(), zone())) };
    },
    // Rien ne change si la valeur est refusée ou si l'écriture échoue.
    save(change) {
      if (!enabled()) throw Object.assign(new Error('Rien n’est gardé d’une soirée à l’autre ici : pas de prochain karaoké à annoncer.'), { status: 409 });
      const next = read(change);
      if (next.date) {
        const at = dateStart(next, zone());
        if (at <= now()) throw new Error('Cette date est déjà passée.');
        if (at - now() > AHEAD_MAX_MS) throw new Error('Choisis une date dans l’année qui vient.');
      }
      try { writeSmallFile(file, JSON.stringify({ version: 1, ...next }), { disk }); }
      catch (problem) { throw new Error(`Prochain karaoké non enregistré : écriture impossible (${problem.code || problem.message}).`); }
      settings = next;
    },
  };
}

module.exports = { createNextEvening, nextStart, isoLocal };
