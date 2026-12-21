'use strict';
// Planificateur, partie « File d'attente » : une seule file, la plus ancienne
// attente d'abord (mode par défaut depuis la v3.10.0, `opts.waitLine`).
// Méthodes de Scheduler (scheduler.js), recopiées sur sa classe au
// chargement : elles partagent ses états (this) comme si elles y étaient écrites.
//
// Pourquoi ce mode (soirée du 18 décembre 2026, 40 inscrits) : dans les modes
// par tours (rotation.js#_pick), un premier passage passait toujours d'abord,
// sans limite, et une attente repartait de zéro quand la liste de titres
// avait été vide. Des habitués ont attendu 100 minutes pendant que d'autres
// chantaient deux ou trois fois, et l'ordre ne s'expliquait pas en une
// phrase. Ici, la règle tient en une ligne : chacun a une place, qui est une
// heure, et la plus ancienne chante.
//
// Place d'un passage (celle de son auteur ; l'invité d'un duo n'y change rien
// et garde la sienne pour son propre titre) :
//   max(fin de son dernier titre à lui, heure de sa demande − avance)
// - « fin de son dernier titre » : on attend depuis qu'on a quitté la scène,
//   qu'on ait déjà un titre en liste ou qu'on en choisisse un dix minutes
//   plus tard (personne n'est poussé à remplir sa liste d'avance) ;
// - « demande − avance » (`opts.lineHeadStartMin`, 45 min par défaut) : une
//   première chanson de la soirée, ou un retour après une longue pause, passe
//   comme après 45 minutes d'attente, pas plus. Une personne qui attend
//   depuis plus longtemps que l'avance n'est donc plus doublée par une
//   demande faite après la sienne.
// Après avoir chanté, on prend la place la plus récente : personne ne chante
// deux fois pendant l'attente de quelqu'un d'autre, sauf les exceptions
// ci-dessous, toutes bornées.
//
// Exceptions (rotation.js#_pick les applique avant ou avec la règle) :
// - le prochain annoncé ne bouge plus, et le bar garde la main (« Priorité »,
//   ordre fixé, « Pas prêt », « Je suis là ») ; tant qu'un de ses gestes est
//   en vigueur, les autres lignes gardent l'ordre affiché au moment du geste,
//   à l'espacement près (plan « manuel », comme dans les modes par tours) ;
// - espacement (`opts.spacingSongs`) : un chanteur monté sur scène dans les
//   trois dernières chansons, invité d'un duo compris, laisse passer les
//   passages plus reposés que le sien ;
// - table arrivée d'un coup : ses premières chansons ont presque la même
//   place et se suivraient toutes (dix personnes, près de quarante minutes
//   pour une seule table ; « Table qui arrive en nombre » des modes par
//   tours). Si la table de l'auteur vient de chanter, le premier passage venu
//   entièrement d'autres tables passe avant le sien, à condition d'avoir sa
//   place dans l'avance donnée à chaque demande qu'il double (celle de
//   l'auteur et celles de sa table rangées entre eux) : seule l'avance est
//   rendue, jamais une attente réelle, et le passage retardé part juste après.
//   Quelqu'un qui attend depuis qu'il a quitté la scène n'a pas d'avance :
//   cette règle-là ne fait jamais passer devant lui une personne qui a
//   chanté après lui ;
// - alternance des tables (`opts.lineTableTurn`, en service par défaut à la
//   demande du gérant, 20 décembre 2026 ; le bar peut la couper) : dans le
//   même cas (la table de l'auteur vient de chanter), le premier passage venu
//   entièrement d'autres tables passe aussi devant quelqu'un qui attend
//   depuis qu'il a quitté la scène, à deux conditions. Son attente a commencé
//   au plus LINE_TABLE_TURN_SONGS chanson après celle de chaque passage
//   doublé, en passages et non en minutes : aucune fin estimée n'entre dans
//   la comparaison, la prévision ne change donc pas entre deux lectures. Et
//   l'échange sépare vraiment deux passages d'une même table, au lieu de les
//   déplacer d'une place. Prix connu : la personne retardée voit une fois
//   quelqu'un chanter deux fois pendant son attente. Sans ces deux bornes,
//   l'alternance coûtait trop (soirées des 15 octobre et 18 décembre 2026
//   rejouées : 13 et 6 doublements de plus par quelqu'un qui avait déjà
//   chanté, plus longue attente allongée de 8 et 3 minutes). Avec elles :
//   18 décembre, 23 → 17 passages de suite d'une même table pour un
//   doublement de plus ; 19 décembre, 10 → 6 pour un de plus ; 15 octobre
//   (une table de huit sur seize chanteurs), rien ne change ;
// - premiers passages d'abord (`opts.lineFirstFirst`, coupé par défaut ; le
//   bar peut le remettre) : un passage dont aucun chanteur n'est encore monté
//   sur scène ce soir passe avant tous les autres, comme dans les modes par
//   tours, chaque groupe restant rangé par place. C'est cette règle qui, le
//   18 décembre 2026, a fait attendre des habitués plus de 100 minutes ;
// - bonus et malus du bar : LINE_BONUS_MIN minutes d'avance ou de retard par
//   niveau (ceux de la personne et de sa table s'ajoutent, bornés à ±3).
const { DEFAULTS, LINE_BONUS_MIN, LINE_HEAD_START_MAX, LINE_TABLE_TURN_SONGS } = require('./common');

class SchedulerLine {
  // Mode « File d'attente » en service. Coupé par le bar, les trois modes par
  // tours reprennent (rotation.js#_pick) ; les tours et le cycle des premiers
  // passages restent tenus dans les deux cas, pour ce changement.
  _lineOn() {
    return this.opts.waitLine === true;
  }

  // Avance d'une demande, en millisecondes. Valeur abîmée : celle d'origine.
  _lineHeadStartMs() {
    const min = Number(this.opts.lineHeadStartMin);
    return (Number.isInteger(min) && min >= 0 && min <= LINE_HEAD_START_MAX ? min : DEFAULTS.lineHeadStartMin) * 60000;
  }

  // Alternance des tables : écart d'attente toléré, en chansons (0 : coupée
  // par le bar, `opts.lineTableTurn`).
  _lineTableTurnSongs() {
    return this.opts.lineTableTurn === false ? 0 : LINE_TABLE_TURN_SONGS;
  }

  // Premiers passages d'abord (`opts.lineFirstFirst`, coupé par défaut).
  _lineFirstFirst() {
    return this.opts.lineFirstFirst === true;
  }

  // Avance (bonus) ou retard (malus) de l'auteur d'un passage, en
  // millisecondes. L'invité d'un duo ne compte pas : c'est le titre de l'auteur.
  _lineShiftMs(pid) {
    const p = this.people.get(pid);
    if (!p) return 0;
    const level = (Number(p.bonus) || 0) + (Number(this.tables.get(p.tableId)?.bonus) || 0);
    return Math.max(-3, Math.min(3, level)) * LINE_BONUS_MIN * 60000;
  }

  // Repères d'un choix : les fins de passage relevées, dans l'ordre des tours
  // (`ends`), la dernière (`turn`, `at`), l'heure sur l'horloge des attentes
  // (`now`, lue sans la faire avancer : _pick sert aussi aux prévisions) et la
  // durée d'un passage (`step`). Aucune fin relevée (début de soirée, soirée
  // reprise d'une version sans ce relevé) : `turn` vaut 0, à l'heure qu'il est.
  _lineClock() {
    const ends = [...this.stageEnds].filter(([turn]) => turn > 0 && turn <= this.appearanceSerial).sort((a, b) => a[0] - b[0]);
    const now = Math.max(Date.now(), this._readyMark());
    const step = this.passageSec() * 1000;
    const last = ends[ends.length - 1];
    return { ends, turn: last ? last[0] : 0, at: last ? last[1] : now, now, step };
  }

  // Fin du passage `turn` sur scène (Scheduler#endStage). Pas relevée, elle
  // est estimée, sans jamais dépendre de l'heure qu'il est pour un passage
  // fini : une estimation qui glisse ferait bouger la file sans raison.
  // - Passage en cours ou prévu (_forecast), venu après la dernière fin
  //   relevée : après l'heure qu'il est, à une durée de passage par tour.
  //   Sans cette estimation (Scheduler#_stageEnd rend l'infini aux modes par
  //   tours), le titre suivant d'une personne avec un bonus était prévu en
  //   dernier, puis avançait de toute son avance à la fin de sa chanson : les
  //   autres reculaient d'un coup à l'écran. Sans aucune fin relevée, tous
  //   les passages sont dans ce cas : dans l'ordre des tours, après toute
  //   demande déjà faite.
  // - Relevé perdu entre deux fins relevées : réparti entre elles, selon le
  //   tour.
  // - Relevé perdu d'un passage plus ancien que toutes les fins relevées
  //   (au-delà de STAGE_ENDS_LIMIT, soirée reprise d'une version sans lui) :
  //   avant la première, à une durée de passage par tour.
  _lineEnd(turn, clock) {
    const known = turn <= this.appearanceSerial ? this.stageEnds.get(turn) : undefined;
    if (known !== undefined) return known;
    if (turn > clock.turn) return Math.max(clock.now, clock.at) + (turn - clock.turn) * clock.step;
    let before = null, after = null;
    for (const end of clock.ends) {
      if (end[0] < turn) before = end;
      else { after = end; break; }
    }
    if (!before) return after[1] - (after[0] - turn) * clock.step;
    return before[1] + (after[1] - before[1]) * (turn - before[0]) / (after[0] - before[0]);
  }

  // Tour dont la fin sert de repère à la place de `p` : celui de son dernier
  // titre à elle (`placeTurn`, posé par _commit ; pas un duo où elle n'était
  // qu'invitée), ou celui d'une place reçue ou cédée (giveSpot). 0 : aucun,
  // seule l'heure de sa demande compte. Soirée reprise d'une version sans ce
  // champ : son dernier passage sur scène, si elle a chanté un de ses titres.
  _linePlaceTurn(p) {
    if (!p) return 0;
    const turn = Number.isSafeInteger(p.placeTurn) && p.placeTurn >= 0 ? p.placeTurn :
      p.sung > 0 ? p.lastAppearanceTurn || 0 : 0;
    return Math.min(turn, this.appearanceSerial);
  }

  // Place d'une demande faite à l'heure `since` par une personne dont le
  // repère est le tour `turn` (0 : aucun), sans bonus ni malus : une heure sur
  // l'horloge des attentes (Scheduler#_readyStamp).
  _linePlace(since, turn, clock) {
    const asked = since - this._lineHeadStartMs();
    return turn > 0 ? Math.max(this._lineEnd(turn, clock), asked) : asked;
  }

  // Place de `pid` pour son titre en attente, sans bonus ni malus. `simTurn` :
  // tour où la prévision lui a déjà fait chanter un de ses titres (_forecast).
  _lineBase(pid, clock = this._lineClock(), simTurn = 0) {
    const p = this.people.get(pid);
    return this._linePlace(p?.readySince || 0, simTurn || this._linePlaceTurn(p), clock);
  }

  // Place que `p` a sans rien recevoir de plus (giveSpot) : celle de son
  // titre en attente ; sans titre, celle qu'on lui a déjà cédée et qui attend
  // son premier titre (`givenWait`, lue comme Scheduler#_startWait), sinon
  // celle d'une demande qu'il ferait à l'heure qu'il est.
  _lineOwnPlace(p, clock = this._lineClock()) {
    if (p.song) return this._lineBase(p.id, clock);
    const given = this.Q.includes(p.id) ? p.givenWait : null;
    const turn = Number.isSafeInteger(given?.placeTurn) && given.placeTurn >= 0 ?
      Math.min(given.placeTurn, this.appearanceSerial) : this._linePlaceTurn(p);
    return this._linePlace(Number.isFinite(given?.readySince) ? given.readySince : clock.now, turn, clock);
  }

  // Part de la place de `pid` due à la seule avance de sa demande, en
  // millisecondes : toute l'avance pour une première chanson, ce qui dépasse
  // la fin de son dernier titre pour un retour après une pause, rien pour
  // quelqu'un qui attend depuis qu'il a quitté la scène.
  _lineGift(pid, clock = this._lineClock(), simTurn = 0) {
    const p = this.people.get(pid);
    const headStart = this._lineHeadStartMs();
    const turn = simTurn || this._linePlaceTurn(p);
    if (turn <= 0) return headStart;
    return Math.max(0, Math.min(headStart, (p?.readySince || 0) - headStart - this._lineEnd(turn, clock)));
  }

  // Prochain passage de la file parmi `cands` (rotation.js#_pick, qui a déjà
  // servi l'annonce réservée et l'ordre fixé par le bar). `lastApp`, `serial`,
  // `ownTurns`, `lastGroup` : la scène telle que _pick la voit, réelle ou
  // prévue. À place égale : le tour du repère, l'heure de la demande, puis
  // l'ordre de la file. `kept` : rang de chaque titre dans l'ordre affiché au
  // moment d'un geste du bar encore en vigueur (plan « manuel », staffMove).
  _lineChoose(cands, { lastApp, serial, ownTurns = null, lastGroup = null, kept = null, first = null }) {
    const clock = this._lineClock();
    const bases = new Map(cands.map(c => [c, this._lineBase(c.consumedIds[0], clock, ownTurns?.get(c.consumedIds[0]) || 0)]));
    const keys = new Map(cands.map(c => {
      const pid = c.consumedIds[0];
      const p = this.people.get(pid);
      return [c, [bases.get(c) - this._lineShiftMs(pid),
        ownTurns?.get(pid) || this._linePlaceTurn(p), p?.readySince || 0, c.at]];
    }));
    // Premiers passages d'abord (`opts.lineFirstFirst`) : rangés devant les
    // autres, chaque groupe par place.
    const later = new Map(cands.map(c => [c, first && first(c) ? 0 : 1]));
    const byPlace = (a, b) => {
      const x = keys.get(a), y = keys.get(b);
      return later.get(a) - later.get(b) || x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3] - y[3];
    };
    // Espacement : repos d'un passage, en chansons depuis la dernière montée
    // sur scène de ses chanteurs, compté jusqu'à `spacing`. Les passages les
    // plus reposés d'abord : dans une petite file où personne n'a ses trois
    // chansons de repos, celui qui vient de quitter la scène ne remonte pas
    // devant quelqu'un qui l'a quittée avant lui, même avec une place plus
    // ancienne (invité d'un duo, bonus : il chantait deux fois de suite).
    const spacing = this._spacing();
    const rest = c => Math.min(spacing, ...c.ids.map(pid => { const seen = lastApp(pid); return seen ? serial - seen : spacing; }));
    const rests = new Map(cands.map(c => [c, Math.max(0, rest(c))]));
    const most = Math.max(...rests.values());
    const line = cands.filter(c => rests.get(c) === most).sort(byPlace);
    // Geste du bar en vigueur : les lignes qu'il n'a pas touchées gardent
    // l'ordre affiché au moment du geste, sans la règle des tables ni les
    // places. L'espacement, lui, tient toujours (seuls les passages les plus
    // reposés sont en lice) : c'est la seule règle de ce mode qui empêche de
    // chanter deux fois de suite, l'invité d'un duo compris.
    const shown = kept ? line.filter(c => kept.has(c.song?.entryId))
      .sort((a, b) => kept.get(a.song.entryId) - kept.get(b.song.entryId)) : [];
    if (shown.length) return shown[0];
    // Table arrivée d'un coup : la table de l'auteur vient de chanter, et le
    // premier passage venu entièrement d'autres tables a sa place dans
    // l'avance donnée à chaque demande qu'il double : celle de l'auteur, et
    // celles rangées entre eux (sa table). Un habitué de cette table qui
    // attend depuis qu'il a quitté la scène n'a pas d'avance : rangé entre
    // eux, il n'est doublé par personne et la table enchaîne jusqu'à lui.
    // Places comparées sans bonus ni malus : avec eux, la limite pouvait
    // dépasser l'heure qu'il est et croiser une fin de passage estimée, qui
    // glisse avec l'heure ; la file prévue changeait alors sans raison d'une
    // lecture à l'autre. La table du passage retardé n'est pas dans celles
    // du passage qui part : au choix suivant, plus rien ne le retarde ici.
    const last = new Set(Array.isArray(lastGroup) ? lastGroup : lastGroup ? [lastGroup] : []);
    const at = line.length > 1 && last.has(line[0].group) ?
      line.findIndex((c, k) => k > 0 && c.groups.every(group => !last.has(group))) : -1;
    const within = c => {
      const pid = c.consumedIds[0];
      const gift = this._lineGift(pid, clock, ownTurns?.get(pid) || 0);
      return gift > 0 && bases.get(line[at]) <= bases.get(c) + gift;
    };
    // Alternance des tables (`opts.lineTableTurn`) : il passe aussi devant
    // une demande dont l'attente a commencé au plus LINE_TABLE_TURN_SONGS
    // chansons avant la sienne. Écart compté en passages, pas en minutes :
    // le rang d'une attente commencée en quittant la scène est le tour de ce
    // passage, fini, en cours ou seulement prévu ; celui d'une demande, le
    // tour du passage en cours à son heure, d'après les fins relevées. Aucune
    // fin estimée n'entre dans la comparaison : la file prévue ne change pas
    // d'une lecture à l'autre, ni quand une chanson dure plus que prévu.
    const songs = at > 0 ? this._lineTableTurnSongs() : 0;
    const rank = (c, overtaken) => {
      const pid = c.consumedIds[0];
      const p = this.people.get(pid);
      const sim = ownTurns?.get(pid) || 0;
      const turn = sim || this._linePlaceTurn(p);
      const asked = (p?.readySince || 0) - this._lineHeadStartMs();
      // Attend depuis qu'il a quitté la scène : le tour de son dernier titre.
      if (turn > 0 && this._lineEnd(turn, clock) >= asked) return turn;
      // Demande (première chanson, retour après une pause). Doublée : le
      // dernier passage fini avant le début réel de son attente (sa place,
      // moins l'avance reçue). Qui double : le premier passage fini après sa
      // place. Arrondis du côté de la personne doublée.
      if (overtaken) {
        const since = asked + this._lineGift(pid, clock, sim);
        let done = 0;
        for (const [t, end] of clock.ends) if (end <= since) done = t;
        return done;
      }
      for (const [t, end] of clock.ends) if (end >= asked) return t;
      return clock.turn + 1;
    };
    // Et seulement si cela sépare vraiment deux passages d'une même table :
    // quand le passage rangé après lui est de la table du dernier passage
    // doublé, les deux se suivraient à sa place, et quelqu'un aurait été
    // doublé pour rien.
    const after = at > 0 ? line[at + 1] : null;
    const useful = !after || after.group === line[at].group || after.group !== line[at - 1].group;
    const near = c => songs > 0 && useful && rank(line[at], false) <= rank(c, true) + songs;
    return at > 0 && line.slice(0, at).every(c => within(c) || near(c)) ? line[at] : line[0];
  }
}

module.exports = SchedulerLine;
