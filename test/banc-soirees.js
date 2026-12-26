'use strict';
/*
 * Soirées du banc d'essai de la rotation (test/banc-rotation.js) : quarante-neuf
 * soirées fabriquées, dont quatorze longues (6 à 9 heures), chacune avec sa graine fixe, au format des exports de
 * statistiques que lit test/rejeu-soiree.js. Personne n'y est réel.
 *
 * Tout est décidé d'avance, à des heures fixes (arrivées, demandes, duos,
 * départs, gestes du bar) : deux versions reçoivent exactement les mêmes
 * demandes, seul l'ordre de passage peut différer.
 *
 * `banc.pasPret` : la personne dira « Pas prêt » la première fois que son
 * passage sera annoncé après cette heure. L'export d'une vraie soirée n'a pas
 * cette ligne ; le banc la joue lui-même. `banc.jeSuisLa` : « Je suis là » est
 * obligatoire toute la soirée, et le banc répond, tarde ou se tait pour chacun.
 */
const MIN = 60000;
const DEBUT = Date.parse('2026-11-06T20:00:00+01:00');

function hasard(graine) {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const MODES = Object.freeze({
  chacun: { waitLine: false, tableRotation: false, weightedTables: false },
  tables: { waitLine: false, tableRotation: true, weightedTables: false },
  compromis: { waitLine: false, tableRotation: true, weightedTables: true },
  attente: { waitLine: true, tableRotation: false, weightedTables: false },
});

// [mode, tables, chanteurs, réglages]. `charge` : titres demandés pour un titre
// chantable ; `duree` en minutes ; `ferme` : heure de fermeture posée par le bar.
const PLANS = [
  ['chacun', 3, 8, { charge: 1.0 }],
  ['chacun', 5, 16, { charge: 1.2, ferme: true, gestes: 3 }],
  ['chacun', 6, 24, { charge: 1.3, ferme: true, solos: 5, duos: 0.25 }],
  ['chacun', 8, 32, { charge: 1.4, ferme: true, pasPret: 6, departs: 0.5 }],
  ['chacun', 10, 45, { charge: 1.2, ferme: true, bonus: 5, regles: { spacingSongs: 2 } }],
  ['chacun', 12, 60, { charge: 1.3, ferme: true, tardives: 0.6, solos: 10 }],
  ['chacun', 15, 80, { charge: 1.4, ferme: true, duos: 0.15, gestes: 4, pasPret: 4 }],
  ['chacun', 7, 28, { charge: 1.1, regles: { interleaveArrivals: false, roundAppearanceCap: 0 } }],
  ['tables', 3, 9, { charge: 1.0, ferme: true }],
  ['tables', 4, 14, { charge: 1.1, duos: 0.25 }],
  ['tables', 5, 20, { charge: 1.3, ferme: true, solos: 6, gestes: 3 }],
  ['tables', 7, 28, { charge: 1.4, ferme: true, pasPret: 6, departs: 0.5 }],
  ['tables', 8, 36, { charge: 1.2, ferme: true, inegales: true }],
  ['tables', 10, 40, { charge: 1.3, ferme: true, bonus: 6, tardives: 0.5 }],
  ['tables', 12, 55, { charge: 1.2, ferme: true, duos: 0.2, solos: 8, regles: { spacingSongs: 0 } }],
  ['tables', 14, 70, { charge: 1.3, ferme: true, gestes: 4, pasPret: 4 }],
  ['tables', 6, 22, { charge: 1.0, regles: { interleaveArrivals: false, firstRunMax: 2 } }],
  ['compromis', 3, 10, { charge: 1.1 }],
  ['compromis', 4, 15, { charge: 1.2, ferme: true, duos: 0.25, inegales: true }],
  ['compromis', 6, 22, { charge: 1.3, ferme: true, solos: 6, gestes: 3 }],
  ['compromis', 7, 30, { charge: 1.4, ferme: true, pasPret: 6, departs: 0.5, inegales: true }],
  ['compromis', 9, 38, { charge: 1.2, ferme: true, bonus: 6 }],
  ['compromis', 11, 48, { charge: 1.3, ferme: true, tardives: 0.6, regles: { spacingSongs: 4, roundAppearanceCap: 1 } }],
  ['compromis', 13, 65, { charge: 1.2, ferme: true, duos: 0.2, solos: 9, inegales: true }],
  ['compromis', 15, 80, { charge: 1.4, ferme: true, gestes: 4, pasPret: 4 }],
  ['compromis', 5, 18, { charge: 1.0, regles: { guestIsTurn: true, firstRunMax: 3 }, duos: 0.2 }],
  ['compromis', 8, 34, { charge: 1.3, ferme: true, changement: 'chacun' }],
  ['attente', 5, 18, { charge: 1.2, ferme: true, gestes: 2 }],
  ['attente', 9, 40, { charge: 1.3, ferme: true, solos: 8, duos: 0.15 }],
  ['attente', 7, 30, { charge: 1.2, ferme: true, changement: 'tables', pasPret: 4 }],
  // Longues soirées (6 à 9 h), avec des gens qui restent 5 à 8 h : presque
  // tout le monde arrive tôt (`fideles`) et peu de tables partent.
  ['chacun', 4, 14, { charge: 1.1, duree: 480, fideles: true }],
  ['chacun', 8, 34, { charge: 1.3, duree: 540, ferme: true, fideles: true, pasPret: 6, gestes: 4 }],
  ['chacun', 12, 55, { charge: 1.2, duree: 420, ferme: true, duos: 0.2, solos: 8 }],
  ['tables', 3, 10, { charge: 1.0, duree: 420, fideles: true }],
  ['tables', 5, 20, { charge: 1.2, duree: 480, ferme: true, fideles: true, inegales: true }],
  ['tables', 8, 36, { charge: 1.3, duree: 540, ferme: true, tardives: 0.5, departs: 0.5, pasPret: 6 }],
  ['tables', 11, 50, { charge: 1.2, duree: 480, ferme: true, fideles: true, duos: 0.2, solos: 7, gestes: 4 }],
  ['tables', 7, 26, { charge: 1.1, duree: 360, ferme: true, fideles: true, bonus: 6 }],
  ['compromis', 4, 13, { charge: 1.0, duree: 480, fideles: true, inegales: true }],
  ['compromis', 6, 24, { charge: 1.2, duree: 540, ferme: true, fideles: true, solos: 5, gestes: 4 }],
  ['compromis', 9, 40, { charge: 1.3, duree: 420, ferme: true, fideles: true, duos: 0.2, pasPret: 6 }],
  ['compromis', 14, 70, { charge: 1.2, duree: 480, ferme: true, tardives: 0.5, departs: 0.5, bonus: 6 }],
  // « Je suis là » obligatoire et changements de table en cours de soirée.
  ['chacun', 6, 24, { charge: 1.2, ferme: true, jeSuisLa: true }],
  ['tables', 8, 34, { charge: 1.2, ferme: true, jeSuisLa: true, deplacements: 4 }],
  ['compromis', 7, 28, { charge: 1.3, ferme: true, jeSuisLa: true, deplacements: 3, duos: 0.2 }],
  ['chacun', 5, 18, { charge: 1.1, deplacements: 4 }],
  ['tables', 5, 20, { charge: 1.2, duree: 420, fideles: true, deplacements: 6 }],
  ['compromis', 9, 42, { charge: 1.3, ferme: true, deplacements: 6, solos: 5 }],
  ['compromis', 6, 26, { charge: 1.2, duree: 480, ferme: true, fideles: true, jeSuisLa: true, deplacements: 4, pasPret: 4 }],
];

function fabriquer(numero) {
  const [mode, nTables, nChanteurs, plan] = PLANS[numero - 1];
  const alea = hasard(20261226 + numero * 7919);
  const entre = (a, b) => a + (b - a) * alea();
  const entier = (a, b) => Math.floor(entre(a, b + 1));
  const parmi = list => list[Math.floor(alea() * list.length)];
  const duree = plan.duree || entier(180, 260);
  const lignes = [];
  const noter = (min, ev, champs) => lignes.push({ t: Math.round(DEBUT + min * MIN), ordre: lignes.length, ev, ...champs });

  noter(0, 'evening.started', { rules: { ...MODES[mode], interleaveArrivals: true, requirePresence: false,
    roundAppearanceCap: 2, spacingSongs: 3, cap: 12, auto: true, autoPlay: true, pushDelaySec: 45,
    ...(plan.regles || {}) } });

  // Tables : la dernière est « En solo » si la soirée en a une.
  const solos = plan.solos || 0;
  const tables = Array.from({ length: nTables }, (_, k) => ({ key: `T${k + 1}`, individual: solos > 0 && k === nTables - 1, gens: 0 }));
  const assises = tables.filter(t => !t.individual);
  for (const t of assises) t.gens = 1;
  for (let k = nChanteurs - solos - assises.length; k > 0; k--) {
    // `inegales` : la première table prend près de la moitié des gens.
    (plan.inegales && alea() < 0.45 ? assises[0] : parmi(assises)).gens++;
  }
  if (solos) tables.at(-1).gens = solos;

  const gens = [];
  for (const t of tables) {
    const tard = alea() < (plan.fideles ? 0.1 : plan.tardives || 0.25);
    const ouverture = t.individual ? 0.5 : tard ? entre(60, duree * 0.65) : entre(1, 40);
    noter(ouverture, 'table.opened', { tableId: t.key, individual: t.individual });
    if (!t.individual) noter(ouverture + 0.05, 'table.headcount', { tableId: t.key, n: t.gens + entier(0, 3), by: 'staff' });
    for (let k = 0; k < t.gens; k++) {
      const arrive = t.individual ? entre(5, duree * 0.6) : ouverture + (alea() < 0.8 ? entre(0.2, 6) : entre(10, 50));
      gens.push({ key: `S${String(gens.length + 1).padStart(2, '0')}`, table: t.key, solo: t.individual, arrive, part: Infinity });
    }
  }
  for (const p of gens) noter(p.arrive, 'person.joined', { personId: p.key, tableId: p.table });

  // Départs : des tables entières, et quelques personnes seules.
  for (const t of assises) {
    if (alea() >= (plan.fideles ? 0 : plan.departs || 0.2)) continue;
    const siens = gens.filter(p => p.table === t.key);
    const fin = Math.max(...siens.map(p => p.arrive)) + entre(50, 130);
    if (fin > duree - 10) continue;
    for (const p of siens) p.part = fin;
    noter(fin, 'table.left', { tableId: t.key, personIds: siens.map(p => p.key) });
  }
  for (const p of gens) {
    if (p.part < Infinity || alea() >= 0.06) continue;
    const fin = p.arrive + entre(40, 120);
    if (fin < duree - 10) { p.part = fin; noter(fin, 'person.left', { personId: p.key, by: alea() < 0.5 ? 'self' : 'staff' }); }
  }

  // Changements de table : des gens et des tables qui restent, un par personne.
  const aBouger = gens.filter(p => !p.solo && p.part === Infinity);
  const restent = assises.filter(t => gens.some(p => p.table === t.key && p.part === Infinity) &&
    !lignes.some(l => l.ev === 'table.left' && l.tableId === t.key));
  for (let k = 0; k < (plan.deplacements || 0) && restent.length > 1; k++) {
    const p = parmi(aBouger.filter(q => !q.change && restent.some(t => t.key === q.table)));
    const vers = parmi(restent.filter(t => t.key !== p.table)).key;
    p.change = { t: Math.max(p.arrive + 10, entre(40, duree - 40)), vers };
    noter(p.change.t, 'person.moved', { personId: p.key, tableIds: [p.table, vers], by: 'staff' });
  }
  const tableDe = (p, t) => p.change && p.change.t <= t ? p.change.vers : p.table;
  if (plan.jeSuisLa) noter(0, 'banc.jeSuisLa', {});

  // Demandes : la première peu après l'arrivée, les autres au fil de la soirée.
  const total = Math.round(plan.charge * duree / 4);
  const envies = gens.map(p => ({ p, poids: 0.4 + 1.4 * alea() }));
  const somme = envies.reduce((n, x) => n + x.poids, 0);
  let chanson = 1000 * numero;
  for (const { p, poids } of envies) {
    const n = Math.max(1, Math.round(total * poids / somme));
    let quand = p.arrive + entre(0.5, 8);
    for (let k = 0; k < n; k++) {
      if (quand > Math.min(p.part - 3, duree - 5)) break;
      const entryId = `e${numero}-${++chanson}`;
      noter(quand, 'song.requested', { personId: p.key, entryId, songId: chanson, title: `Titre ${chanson}`, artist: '',
        durationSec: entier(165, 290), mode: 'append', replacedEntryIds: [] });
      const libres = gens.filter(q => q !== p && q.arrive < quand - 0.1 && q.part > quand + 1);
      const voisins = libres.filter(q => tableDe(q, quand) === tableDe(p, quand) && !p.solo);
      if (alea() < (plan.duos ?? 0.08) && libres.length) {
        const q = voisins.length && alea() < 0.75 ? parmi(voisins) : parmi(libres);
        const memeTable = !p.solo && tableDe(q, quand) === tableDe(p, quand);
        noter(quand + 0.001, 'duo.invited', { personId: p.key, entryId, ownerId: p.key, partnerId: q.key, sameGroup: memeTable });
        if (!memeTable) noter(quand + entre(0.3, 4), 'duo.answered', { partnerId: q.key, personId: q.key, ownerId: p.key, entryId, accepted: alea() < 0.8 });
      } else if (alea() < 0.04) {
        noter(quand + entre(2, 25), 'song.removed', { personId: p.key, entryId, by: 'self' });
      }
      // Souvent deux titres d'un coup, sinon après une pause.
      quand += alea() < 0.3 ? entre(0.2, 2) : entre(0.4, 1.6) * (duree - p.arrive) / (n + 0.5);
    }
  }

  for (let k = 0; k < (plan.gestes || 0); k++) {
    const quand = entre(50, duree - 30);
    const p = parmi(gens.filter(q => q.arrive < quand - 10 && q.part > quand));
    const kind = alea() < 0.4 ? 'priority' : 'move';
    noter(quand, 'staff.move', { personId: p.key, kind, from: 0, to: kind === 'priority' ? 1 : entier(2, 8) });
    if (alea() < 0.25) noter(quand + 0.5, 'staff.undo', { personId: p.key, kind });
  }
  for (let k = 0; k < (plan.bonus || 0); k++) {
    const quand = entre(20, duree * 0.7);
    if (k % 3 === 2) noter(quand, 'table.bonus', { tableId: parmi(assises).key, level: parmi([1, 2, -1]) });
    else noter(quand, 'person.bonus', { personId: parmi(gens.filter(q => q.arrive < quand) || gens)?.key || gens[0].key, level: parmi([1, 2, 3, -1, -2]) });
  }
  for (let k = 0; k < (plan.pasPret || 0); k++) {
    const quand = entre(20, duree - 40);
    noter(quand, 'banc.pasPret', { personId: parmi(gens).key, songs: entier(1, 2) });
  }
  if (plan.changement) {
    const quand = duree * 0.5;
    for (const [setting, to] of Object.entries(MODES[plan.changement])) {
      if (MODES[mode][setting] !== to) noter(quand, 'settings.changed', { setting, from: MODES[mode][setting], to });
    }
  }
  if (plan.ferme) noter(duree - 45, 'closing.set', { closingAt: DEBUT + duree * MIN });

  lignes.sort((a, b) => a.t - b.t || a.ordre - b.ordre);
  return { format: 'karaoke-evening', version: 1,
    evening: { id: `banc-${String(numero).padStart(2, '0')}`, timezone: 'Europe/Paris' },
    resume: { numero, mode: plan.changement ? `${mode} puis ${plan.changement}` : mode, tables: nTables, chanteurs: nChanteurs,
      duree, titres: lignes.filter(l => l.ev === 'song.requested').length },
    people: gens.map(p => ({ key: p.key, table: p.table, name: p.key })),
    tables: tables.map(t => ({ key: t.key, individual: t.individual, name: t.key })),
    events: lignes.map(({ ordre, ...l }, i) => ({ v: 1, seq: i + 1, ...l })) };
}

module.exports = { fabriquer, hasard, NOMBRE: PLANS.length, MODES };
