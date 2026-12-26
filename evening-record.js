'use strict';
// Relevé d'une soirée pour l'hébergeur (GET /api/staff/evening-record, mode
// hébergé seulement) : `events`, de quoi rejouer la soirée, et `review`, son
// bilan en nombres. Aucun mot écrit par une personne n'en sort : ni prénom, ni
// titre, ni artiste, ni nom de table, ni repère, ni code. Une sorte de ligne ou
// un champ absent de LINES ne passe pas ; une valeur non plus, si elle n'a pas
// la forme attendue. Le bilan part des mêmes comptes que les statistiques
// (evening-stats.js) : une seule façon de compter une attente.
const { computeStats, pseudonyms, withoutTrial, citedIds, median, quantile } = require('./evening-stats');
const { splitPlan } = require('./evening-journal');
const { pieceJournal } = require('./evening-split');
const { eveningsOf } = require('./lib/report');

const FORMAT = 1, MAX_BYTES = 2 * 1024 * 1024, ROWS_MAX = 200;
const MIN = 60 * 1000;

// ------------------------------------------------------------------ liste blanche
// Codes écrits par l'application : tout autre mot devient « other ».
const WORDS = new Set([
  // qui
  'self', 'staff', 'auto', 'timer', 'owner', 'guest', 'departed', 'left', 'declined', 'host', 'bar', 'staff-reset', 'presence-max',
  // titres, passages
  'append', 'replace', 'first', 'next', 'solo', 'duo', 'queue', 'battle', 'native', 'list', 'pending', 'karafun', 'envoi', 'helper', 'live', 'sent', 'removed', 'closed',
  'cancelled', 'absent', 'skipped-in-karafun', 'pulled-closing', 'pulled-defer', 'pulled-priority', 'pulled-duo', 'move', 'priority',
  // « Pas prêt »
  'ready', 'released', 'dropped', 'alone', 'staff-move', 'expired',
  // refus d'un duo
  'unfamiliar', 'tooHard', 'notNow',
  // scène et attente
  'singing', 'silent', 'between', 'unknown', 'offline', 'evening-end', 'queue-clear', 'restart', 'closing', 'recovered-pending', 'permission', 'song-allowance',
  'battle-hold', 'battle-after', 'autoplay-held', 'autoplay-off', 'awaiting-presence', 'loading', 'sending', 'push-delay', 'auto-off', 'empty',
  // Battle
  'approved', 'quorum', 'rejected', 'done', 'dismissed', 'mode', 'queued', 'playing', 'after', 'resuming', 'failed', 'manual', 'yes', 'no',
  // Spotify, fin de soirée, arrêt
  'resume', 'pause', 'already', 'error', 'morning', 'settings-reset', 'stop', 'SIGTERM', 'SIGINT',
]);
// Réglages que le journal note : des nombres et des cases, jamais un texte.
const SETTINGS = new Set(['auto', 'autoPlay', 'pushDelaySec', 'playDelaySec', 'repeatWarnMin', 'presenceGraceSec', 'presenceMaxSkips', 'gap', 'cap',
  'requirePresence', 'tableRotation', 'weightedTables', 'interleaveArrivals', 'firstRunMax', 'guestIsTurn', 'waitLine', 'lineHeadStartMin', 'lineTableTurn',
  'lineFirstFirst', 'battleCooldownMin', 'battleRejectedCooldownMin', 'battleVoteMin', 'battleMinVoters', 'baseUrl', 'singerSongSettings', 'privateEvent',
  'maxSongSec', 'duoOnly', 'autoNewEvening', 'onePersonPerPhone', 'roundAppearanceCap', 'spacingSongs']);
const plain = value => typeof value === 'boolean' || Number.isFinite(value) ? value : null;

// Une lettre par forme de champ (`shape`) : P personne, T table, E titre
// demandé, Q titre dans KaraFun, B vote, S chanson, n nombre, b oui ou non,
// w code de WORDS, k réglage, v valeur d'un réglage, r règles de la soirée,
// c choix d'un vote ; en double (PP, TT, EE, SS), une liste.
const fields = text => Object.fromEntries(text.split(' ').filter(Boolean).map(part => part.split(':')));
const LINES = Object.fromEntries(Object.entries({
  'app.started': 'restored:b offlineMs:n truncated:b', 'app.stopped': 'reason:w',
  'evening.started': 'rules:r', 'evening.closed': 'by:w reason:w closedAt:n unsungSongs:n peopleWithSongs:n',
  'table.opened': 'tableId:T individual:b', 'table.headcount': 'tableId:T n:n by:w', 'table.bonus': 'tableId:T level:n',
  'table.left': 'tableId:T personIds:PP songsDropped:n', 'table.renamed': 'tableId:T',
  'person.joined': 'personId:P tableId:T', 'person.left': 'personId:P by:w reason:w songsDropped:n', 'person.reactivated': 'personId:P',
  'person.moved': 'personId:P tableIds:TT by:w', 'person.bonus': 'personId:P level:n', 'person.seen': 'personId:P', 'person.renamed': 'personId:P',
  'person.transferred': 'personId:P', 'person.gaveSpot': 'personId:P toId:P',
  'song.requested': 'personId:P entryId:E songId:S durationSec:n mode:w listIndex:n listLength:n replacedEntryIds:EE startsWait:b',
  'song.removed': 'personId:P entryId:E by:w', 'song.reordered': 'personId:P entryId:E fromIndex:n toIndex:n',
  'song.settings': 'personId:P entryId:E queueId:Q by:w where:w',
  'songLength.refused': 'personId:P songId:S durationSec:n limitSec:n', 'songLength.removed': 'count:n limitSec:n',
  'queue.entered': 'personId:P position:n queueLength:n',
  'queue.sample': 'ready:n songsListed:n demanding:n deferred:n present:n inKaraFun:n',
  'turn.sent': 'entryId:E ids:PP ownerId:P kind:w queueId:Q sentAt:n ackMs:n newRound:b presenceConfirmed:b deferralReleased:b',
  'turn.unsent': 'entryId:E ids:PP queueId:Q reason:w', 'send.unconfirmed': 'entryId:E ids:PP',
  'stage.started': 'queueId:Q songId:S durationSec:n source:w entryId:E ids:PP ownerId:P kind:w',
  'stage.ended': 'queueId:Q playedSec:n', 'stage.restarted': 'queueId:Q', 'karaoke.phase': 'phase:w blocker:w',
  'presence.asked': 'personIds:PP entryId:E source:w', 'presence.confirmed': 'personId:P entryId:E',
  'presence.skipped': 'personId:P entryId:E skips:n removed:b', 'presence.stillHere': 'personId:P',
  'defer.requested': 'ownerId:P personIds:PP entryId:E songs:n total:n remaining:n until:n resumed:b',
  'defer.ended': 'personId:P ownerId:P entryId:E how:w',
  'duo.invited': 'personId:P entryId:E ownerId:P partnerId:P sameGroup:b', 'duo.answered': 'personId:P entryId:E ownerId:P partnerId:P accepted:b why:w',
  'duo.cancelled': 'personId:P entryId:E ownerId:P partnerId:P', 'duo.left': 'ownerId:P guestId:P entryId:E sent:b by:w',
  'duo.inviteExpired': 'ownerId:P partnerId:P entryId:E', 'duo.joinRequested': 'requesterId:P ownerId:P entryId:E direct:b open:b level:n',
  'duo.joinAnswered': 'personId:P ownerId:P requesterId:P entryId:E accepted:b open:b auto:b', 'duo.joinCancelled': 'requesterId:P ownerId:P entryId:E open:b',
  'duo.joinExpired': 'ownerId:P requesterId:P entryId:E reason:w open:b', 'duo.openRequested': 'personId:P entryId:E fromCatalog:b',
  'duo.openAccepted': 'personId:P ownerId:P partnerId:P entryId:E', 'duo.openClosed': 'personId:P ownerId:P entryId:E reason:w',
  'duo.openReopened': 'personId:P ownerId:P entryId:E partnerId:P by:w fromInvite:b', 'duo.openExpired': 'ownerId:P entryId:E',
  'duo.improvised': 'entryId:E ownerId:P partnerId:P', 'duo.improvisedCancelled': 'ownerId:P partnerId:P entryId:E',
  'duo.improvisedReplaced': 'ownerId:P partnerId:P previousPartnerId:P entryId:E',
  'battle.proposed': 'ballotId:B proposerId:P songs:SS eligible:n threshold:n closesAt:n', 'battle.vote': 'ballotId:B voterId:P choice:c',
  'battle.decided': 'ballotId:B outcome:w closedBy:w voters:n yes:n eligible:n songId:S', 'battle.staffLaunch': 'ballotId:B songId:S',
  'battle.external': 'ballotId:B songId:S', 'battle.resolved': 'ballotId:B outcome:w', 'battle.cooldownLifted': '',
  'battle.automation': 'ballotId:B status:w songId:S queueId:Q',
  'staff.move': 'personId:P kind:w from:n to:n queue:n pulledEntryId:E', 'staff.undo': 'kind:w personId:P', 'staff.recalculate': 'count:n',
  'staff.replan': 'undone:n', 'staff.pulled': 'queueId:Q entryId:E ids:PP', 'staff.reconciled': 'auto:b',
  'staff.queueCleared': 'songs:n pendingCancelled:b', 'staff.queueClearStopped': 'karafunReady:b', 'staff.play': '', 'staff.next': '',
  'staff.absent': 'queueId:Q entryId:E ids:PP', 'settings.changed': 'setting:k from:v to:v restored:b',
  'closing.set': 'closingAt:n deltaMin:n', 'closing.cleared': 'reason:w', 'closing.reached': 'closingAt:n',
  'autoplay.held': '', 'autoplay.released': '', 'spotify': 'action:w result:w trigger:w',
  'karafun.foreignSong': 'queueId:Q songId:S', 'karafun.released': 'by:w', 'karafun.renamed': '', 'notice.sent': 'personId:P',
}).map(([type, text]) => [type, fields(text)]));

// Numéros tirés dans l'ordre d'apparition : le même objet garde le même numéro.
function numbered(make) {
  const seen = new Map();
  return value => {
    const key = String(value);
    if (!seen.has(key)) seen.set(key, make(seen.size + 1));
    return seen.get(key);
  };
}

function shapes(maps) {
  const entry = numbered(n => `e${n}`), queue = numbered(n => `q${n}`), ballot = numbered(n => `b${n}`), song = numbered(n => n);
  const named = value => typeof value === 'string' || Number.isFinite(value);
  const list = read => value => Array.isArray(value) ? value.map(read).filter(item => item !== null) : [];
  const read = {
    P: value => maps.people.get(value) ?? null, T: value => named(value) ? maps.tables.get(String(value)) ?? null : null,
    E: value => named(value) ? entry(value) : null, Q: value => named(value) ? queue(value) : null, B: value => named(value) ? ballot(value) : null,
    S: value => Number.isFinite(value) && value !== 0 ? song(value) : null,
    n: value => Number.isFinite(value) ? value : null, b: value => typeof value === 'boolean' ? value : null,
    w: value => value == null ? null : WORDS.has(value) ? value : 'other', k: value => SETTINGS.has(value) ? value : null, v: plain,
    r: value => Object.fromEntries(Object.entries(value && typeof value === 'object' ? value : {}).filter(([key]) => SETTINGS.has(key)).map(([key, v]) => [key, plain(v)])),
    // « oui », « non », ou « song:<numéro> » : la chanson choisie, renumérotée.
    c: value => value === 'yes' || value === 'no' ? value : /^song:\d+$/.test(value) ? `song:${song(Number(value.slice(5)))}` : null,
  };
  return { ...read, PP: list(read.P), TT: list(read.T), EE: list(read.E), SS: value => list(item => read.S(item?.songId))(value).map(songId => ({ songId })) };
}

// Lignes lisibles, une fois chacune, dans l'ordre du journal.
function readable(events) {
  const seen = new Set();
  return withoutTrial(events).filter(e => {
    if (!e || typeof e.ev !== 'string' || !Number.isFinite(e.t) || (e.v != null && e.v !== 1)) return false;
    if (e.seq == null) return true;
    const key = `${e.boot || ''}:${e.seq}`;
    return !seen.has(key) && !!seen.add(key);
  });
}

function anonymousEvents(events, maps) {
  const read = shapes(maps), out = [];
  for (const e of events) {
    if (!Object.hasOwn(LINES, e.ev)) continue;
    const line = { v: 1, seq: out.length + 1, t: e.t, ev: e.ev, ...(e.carried === true ? { carried: true } : {}) };
    for (const [key, shape] of Object.entries(LINES[e.ev])) if (e[key] !== undefined) line[key] = read[shape](e[key]);
    if (e.ev === 'settings.changed' && line.setting === null) continue;
    out.push(line);
  }
  return out;
}

// ------------------------------------------------------------------ bilan
const round1 = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
const minutes = sec => Number.isFinite(sec) ? round1(sec / 60) : null;
const spread = list => ({ median: minutes(median(list)), p90: minutes(quantile(list, 0.9)), max: list.length ? minutes(Math.max(...list)) : null });
const average = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;

// Blancs qui n'ont pas de bonne raison : la file a un titre, KaraFun est relié
// et la lecture automatique est allumée.
const SILENCE_CAUSES = new Set(['loading', 'sending', 'push-delay', 'awaiting-presence', 'restart', 'recovered-pending', 'permission']);
const SILENCE_SEC = 120;
// Équilibre anormal : indice de Jain des personnes qui voulaient chanter, présentes
// au moins 30 min (evening-stats.js), à partir de cinq personnes.
const UNBALANCED = 0.7, UNBALANCED_MIN_PEOPLE = 5;

// Ce qu'on sait d'une personne à l'instant `t`, d'après les statistiques.
function lookup(stats, events) {
  const singers = new Map(stats.singers.map(s => [s.id, s])), stages = stats.timeline.stages;
  const ours = stages.filter(st => st.source === 'queue');
  const sung = (id, t) => ours.filter(st => st.start <= t && st.ids.includes(id)).length;
  // Attend depuis : sa plus ancienne demande encore en liste, ou la fin de son dernier passage.
  const waitingSince = (id, t) => {
    const songs = (singers.get(id)?.songs || []).filter(s => s.requestedAt <= t && !(s.stageAt <= t && s.stageAt !== null) && !(s.removedAt <= t && s.removedAt !== null));
    if (!songs.length) return null;
    const last = ours.findLast(st => st.start <= t && st.ownerId === id);
    return Math.max(Math.min(...songs.map(s => s.requestedAt)), last ? Math.min(last.end, t) : -Infinity, stats.evening.openedAt ?? -Infinity);
  };
  const others = (id, t) => stats.singers.filter(s => s.id !== id && s.joinedAt <= t && !(s.leftAt !== null && s.leftAt <= t) && s.songs.some(song => song.requestedAt <= t));
  // « Pas prêt » en cours : son passage laisse passer les autres, l'ordre n'y peut rien.
  const deferrals = [];
  for (const e of events) {
    if (e.ev !== 'defer.requested' && e.ev !== 'defer.ended') continue;
    const running = deferrals.findLast(d => d.id === e.ownerId && d.to === Infinity);
    if (running) running.to = e.t;
    if (e.ev === 'defer.requested') deferrals.push({ id: e.ownerId, from: e.t, to: Infinity, until: Number.isFinite(e.until) ? e.until : Infinity });
  }
  const deferred = (id, t) => deferrals.some(d => d.id === id && d.from <= t && t < Math.min(d.to, d.until));
  return { singers, stages, ours, sung, waitingSince, others, deferred };
}

// Sous dix minutes, une attente n'est pas longue, même en début de soirée où un
// tour dure une chanson.
const LONG_WAIT_SEC = 600;

// Le plus long tour complet de la file, d'un début de tour (`newRound`) au
// suivant, comme test/rejeu-soiree.js. Sans tour noté (« File d'attente » les
// ignore) : tous ceux qui attendaient au plus fort de la soirée, à la suite.
function longestRoundSec(events, ours, { avgSongSec, deadAvgSec }) {
  const opening = new Set(events.filter(e => e.ev === 'turn.sent' && e.newRound === true).map(e => e.entryId));
  const starts = ours.filter((st, i) => !i || opening.has(st.entryId)).map(st => st.start);
  if (starts.length > 2) return Math.max(...starts.slice(1).map((start, i) => (start - starts[i]) / 1000));
  return Math.max(0, ...events.filter(e => e.ev === 'queue.sample' && Number.isFinite(e.demanding)).map(e => e.demanding)) * ((avgSongSec || 0) + (deadAvgSec || 0));
}

function anomaliesOf(stats, events, look, rules, at) {
  const out = [], add = (kind, t, value) => out.push({ kind, at: at(t), value: round1(value) });
  const { ours, stages, singers } = look, g = stats.global;
  const roundSec = longestRoundSec(events, ours, g);
  if (roundSec > 0) for (const st of ours) {
    const wait = (st.waitSec ?? 0) - (st.deferSec ?? 0);
    if (wait > Math.max(roundSec, LONG_WAIT_SEC)) add('long-wait', st.start, wait / 60);
  }
  for (const s of stats.singers) {
    const first = ours.find(st => st.ids.includes(s.id)), asked = Math.min(...s.songs.map(song => song.requestedAt), Infinity);
    if (asked === Infinity) continue;
    const from = Math.max(asked, stats.evening.openedAt ?? asked);
    const removed = s.songs.map(song => song.removedAt).filter(Number.isFinite);
    const until = first?.start ?? (s.songs.some(song => song.removedAt === null) ? s.leftAt : Math.max(...removed)) ?? stats.timeline.end;
    const passed = new Map();
    for (const st of ours) if (st.start > from && st.start < until && st.ownerId) passed.set(st.ownerId, (passed.get(st.ownerId) || 0) + 1);
    const most = Math.max(0, ...passed.values());
    if (most >= 2 && !s.deferrals && !s.presenceSkips) add('passed-over', until, most);
    if (!first && (s.explicitLeft || removed.length === s.songs.length)) add('left-unsung', until, Math.max(0, until - from) / MIN);
  }
  const spacing = Number.isInteger(rules.spacingSongs) ? rules.spacingSongs : 1;
  const lastSeen = (id, i) => stages.findLastIndex((prev, k) => k < i && prev.ids.includes(id));
  stages.forEach((st, i) => {
    if (st.source !== 'queue') return;
    const before = stages.slice(Math.max(0, i - Math.max(1, spacing)), i).findLastIndex(prev => prev.ids.some(id => st.ids.includes(id)));
    if (before < 0) return;
    // Quelqu'un de plus reposé avait un titre en liste. Dans une petite file où
    // personne n'a ses chansons de repos, le plus reposé passe : c'est la règle.
    const last = Math.max(...st.ids.map(id => lastSeen(id, i)));
    const waiting = [...singers.keys()].some(id => !st.ids.includes(id) && look.waitingSince(id, st.start) !== null && !look.deferred(id, st.start) && lastSeen(id, i) < last);
    if (waiting) add('back-to-back', st.start, Math.min(i, Math.max(1, spacing)) - 1 - before);
  });
  for (const gap of silencesOf(stats)) add('silence', gap.at, gap.sec / 60);
  const pulled = new Set(events.filter(e => e.ev === 'staff.pulled').map(e => String(e.queueId)));
  for (const e of events) {
    if (e.ev === 'send.unconfirmed' || (e.ev === 'turn.unsent' && e.reason === 'skipped-in-karafun' && !pulled.has(String(e.queueId)))) add('unsent', e.t, 1);
  }
  const { demandJain, demandN } = stats.fairness;
  if (Number.isFinite(demandJain) && demandN >= UNBALANCED_MIN_PEOPLE && demandJain < UNBALANCED) {
    out.push({ kind: 'unbalanced', at: at(stats.timeline.end), value: Math.round(demandJain * 1000) / 1000 });
  }
  return out.sort((a, b) => a.at - b.at).slice(0, ROWS_MAX);
}

function silencesOf(stats) {
  return stats.timeline.gaps.map(gap => ({ at: gap.start, sec: Object.entries(gap.byCause || {}).reduce((sum, [cause, sec]) => sum + (SILENCE_CAUSES.has(cause) ? sec : 0), 0) }))
    .filter(gap => gap.sec > SILENCE_SEC);
}

// Pourquoi le bar a changé l'ordre, d'après les seuls nombres du moment.
function whyOf(kind, { sung, others, waited, longest, duo }) {
  if (kind === 'table') return 'table';
  if (!['up', 'down', 'priority'].includes(kind) || sung === null) return 'unknown';
  if (kind !== 'down') {
    if (sung === 0) return 'never-sang';
    if (waited !== null && longest !== null && waited >= longest) return 'waited-longest';
    if (others !== null && sung < others) return 'fewer-songs';
  }
  if (duo) return 'duo';
  return others !== null && sung >= others && sung > 0 ? 'favour' : 'unknown';
}

function correctionsOf(events, look, at) {
  const out = [], gestures = [];
  const blank = { from: null, to: null, queue: null, sung: null, others: null, waited: null, duo: false, why: 'unknown', undone: false };
  const row = (kind, e, personId, more = {}) => {
    const line = { kind, at: at(e.t), ...blank, ...more };
    if (personId != null && look.singers.has(personId)) {
      const others = look.others(personId, e.t), since = look.waitingSince(personId, e.t);
      const waits = others.map(s => look.waitingSince(s.id, e.t)).filter(t => t !== null).map(t => e.t - t);
      const next = look.ours.find(st => st.start > e.t && st.ownerId === personId);
      line.sung = look.sung(personId, e.t);
      line.others = round1(average(others.map(s => look.sung(s.id, e.t))));
      line.waited = since === null ? null : round1((e.t - since) / MIN);
      line.duo = (next?.ids.length || 1) > 1;
      line.why = whyOf(kind, { ...line, longest: waits.length ? round1(Math.max(...waits) / MIN) : null });
    } else line.why = whyOf(kind, line);
    out.push(line);
    return line;
  };
  const whole = value => Number.isInteger(value) ? value : null;
  let replanned = -Infinity;
  for (const e of events) {
    if (e.carried === true) continue;
    if (e.ev === 'staff.move') {
      const kind = e.kind === 'priority' ? 'priority' : e.to > e.from ? 'down' : 'up';
      gestures.push({ personId: e.personId, line: row(kind, e, e.personId, { from: whole(e.from), to: whole(e.to), queue: whole(e.queue) }) });
    } else if (e.ev === 'staff.undo') {
      const gesture = gestures.findLast(g => !g.line.undone && g.personId === e.personId);
      if (gesture) gesture.line.undone = true;
    } else if (e.ev === 'staff.recalculate' || e.ev === 'staff.replan') {
      for (const gesture of e.ev === 'staff.recalculate' ? gestures.filter(g => !g.line.undone).slice(-(whole(e.count) || 1)) : []) gesture.line.undone = true;
      // « Refaire l'ordre » avec des gestes du bar écrit les deux lignes à la suite.
      if (e.t - replanned > 1000) row('recalculate', e, null);
      replanned = e.t;
    } else if ((e.ev === 'song.removed' && e.by === 'staff') || e.ev === 'staff.pulled') row('remove', e, e.personId ?? e.ids?.[0]);
    else if (e.ev === 'person.moved' && e.by === 'staff') row('table', e, e.personId);
    else if (e.ev === 'staff.queueCleared') row('clear', e, null);
    else if (e.ev === 'settings.changed' && e.restored !== true && SETTINGS.has(e.setting)) {
      row('settings', e, null, { setting: e.setting, fromValue: plain(e.from), toValue: plain(e.to) });
    }
  }
  return out.slice(-ROWS_MAX);
}

function reviewOf(stats, events, { startedAt, endedAt }) {
  const look = lookup(stats, events), g = stats.global, at = t => Math.max(0, round1((t - startedAt) / MIN));
  const rules = events.find(e => e.ev === 'evening.started')?.rules || {};
  const people = stats.singers.filter(s => s.songs.length || s.appearances);
  const cuts = [];
  for (const { start, end, blocker } of stats.timeline.phases) {
    if (blocker !== 'offline' || end <= startedAt || start >= endedAt) continue;
    const from = Math.max(start, startedAt), to = Math.min(end, endedAt);
    if (cuts.length && from <= cuts.at(-1)[1]) cuts.at(-1)[1] = Math.max(cuts.at(-1)[1], to); else cuts.push([from, to]);
  }
  const silences = silencesOf(stats), total = list => round1(list.reduce((a, b) => a + b, 0));
  return {
    durationMin: Math.round((endedAt - startedAt) / MIN), people: stats.singers.length, sang: g.sang, songs: g.songs,
    tables: stats.tables.filter(tb => !tb.individual && tb.people > 0).length,
    rules: Object.fromEntries(Object.entries(rules).filter(([key, value]) => SETTINGS.has(key) && plain(value) !== null)),
    wait: spread(look.ours.map(st => st.waitSec).filter(Number.isFinite)),
    firstWait: spread(stats.singers.map(s => s.firstTurnSec).filter(Number.isFinite)),
    balance: Number.isFinite(stats.fairness.jain) ? stats.fairness.jain : null,
    // Ont demandé une chanson et ne sont jamais montés sur scène.
    neverSang: people.filter(s => !s.appearances).length,
    notReady: g.deferrals.count, absent: g.presence.absent,
    interruptions: { karafunLost: cuts.length, karafunLostMin: total(cuts.map(([a, b]) => (b - a) / MIN)),
      restarts: events.filter(e => e.ev === 'app.started' && e.t > startedAt && e.t <= endedAt).length,
      silences: silences.length, silencesMin: total(silences.map(gap => gap.sec / 60)) },
    anomalies: anomaliesOf(stats, events, look, rules, at), corrections: correctionsOf(events, look, at),
  };
}

// ------------------------------------------------------------------ relevé
// La soirée `id` d'un journal (l'identifiant du rapport d'état), avec ses seules
// lignes : un journal qui en mêle deux est coupé comme à la fin automatique.
// `startedAt` : pour une soirée déjà rangée au rapport, dont le journal a changé
// de nom au découpage. Null si elle n'y est pas.
function eveningIn({ id: journalId, meta = {}, events = [] }, { id, startedAt = null }) {
  const wanted = eveningsOf({ id: journalId, meta, events }).find(row => row.id === id || row.startedAt === startedAt);
  if (!wanted) return null;
  for (const piece of splitPlan({ meta, events, citedIds }).pieces) {
    const lines = pieceJournal(piece), meta = piece.meta || {};
    if (eveningsOf({ id: journalId, meta, events: lines }).some(row => row.startedAt === wanted.startedAt)) return { ...wanted, meta, events: lines };
  }
  return null;
}

// `evening` : rendu par eveningIn ; `complete` : elle ne peut plus continuer.
function eveningRecord(evening, { id, complete, app = {}, maxBytes = MAX_BYTES }) {
  const { meta, startedAt, endedAt } = evening, events = readable(evening.events);
  const now = events.reduce((last, e) => Math.max(last, e.t), endedAt);
  const stats = computeStats({ meta, events, now, live: !complete });
  const maps = pseudonyms(meta, stats, events), tables = [...maps.tables].map(([key, name]) => ({ key: name, individual: !!meta.tables?.[key]?.individual }));
  // `endedAt` du rapport : la dernière activité. Le bilan va jusqu'à la fin de la
  // soirée des statistiques, sinon une coupure du dernier quart d'heure se perdrait.
  const until = Math.max(endedAt, stats.evening.closedAt ?? stats.timeline.end);
  const record = { format: 'karaoke-evening-record', version: FORMAT, app: { version: app.version || null, commit: app.commit || null },
    evening: { id, timezone: meta.timezone || null, startedAt: new Date(startedAt).toISOString(), endedAt: new Date(endedAt).toISOString(), complete },
    // Une table « En solo » ne regroupe personne : le rejeu doit le savoir.
    tables, events: anonymousEvents(events, maps), review: reviewOf(stats, events, { startedAt, endedAt: until }) };
  return Buffer.byteLength(JSON.stringify(record)) <= maxBytes ? record : { ...record, events: null };
}

module.exports = { eveningIn, eveningRecord, LINES };
