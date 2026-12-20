'use strict';
// Planificateur, partie rotation : choix du prochain passage (_pick), réservation, prévision de la file.
// Méthodes de Scheduler (scheduler.js), recopiées sur sa classe au
// chargement : elles partagent ses états (this) comme si elles y étaient écrites.
const { BONUS_SPREAD_MIN_SPACING, GUEST_FIRST_RUN, HISTORY_LIMIT, CONFIRM_MS, VIEW_CACHE_MAX, EPS } = require('./common');

class SchedulerRotation {
  // ------------------------------------------------------------------ sélection
  // Une invitation de duo sans réponse ne retient pas le titre (voir _expireInvite).
  isReady(p) {
    if (!p || !p.song) return false;
    if (this.opts.requirePresence && !this._confirmedRecently(p)) return false;
    return true;
  }

  _confirmedRecently(p) {
    return p.confirmedAt && Date.now() - p.confirmedAt < CONFIRM_MS;
  }

  // Poids de chaque groupe dans le partage d'un tour. Par défaut, au prorata
  // des chanteurs prêts (chacun chante une fois par tour, une table de 10
  // obtient deux fois plus de passages qu'une table de 5) ; en rotation des
  // tables, parts égales ; en compromis, racine du nombre de chanteurs
  // inscrits à la table, titre prêt ou non (taille réelle de la table, pas
  // le nombre de places déclaré ; voir _registeredWeights).
  // `cache` : objet gardé le temps d'une prévision (_forecast), où les
  // inscriptions et les bonus ne changent pas.
  _groupWeights(cands, cache = null) {
    const members = new Map();
    for (const c of cands) {
      const owner = this.people.get(c.ids[0]);
      if (!owner) continue;
      if (!members.has(owner.group)) members.set(owner.group, new Set());
      members.get(owner.group).add(owner.id);
    }
    for (const c of cands) for (const g of c.groups) if (!members.has(g)) members.set(g, new Set());
    const mode = !this.opts.tableRotation ? 'people' : this.opts.weightedTables ? 'sqrt' : 'equal';
    const out = new Map();
    let owners = null, registered = null;
    for (const [group, set] of members) {
      const sum = [...set].reduce((total, pid) => total + this.personWeight(pid), 0);
      out.set(group, !set.size ? 0 : mode === 'people' ? sum :
        mode === 'sqrt' ? Math.sqrt(Math.max(sum, (registered ||= cache ? (cache.registered ||= this._registeredWeights()) :
          this._registeredWeights()).get(group) || 0)) :
          this.tableWeight(group, owners || (owners = this._groupOwners())));
    }
    return out;
  }

  // Groupe → somme des poids (bonus/malus) des chanteurs inscrits : ceux qui
  // ont un titre dans leur liste, prêt ou non, ou ont déjà chanté un de leurs
  // titres ce soir. Exclus : partis (leave), QR sans prénom, et qui n'a ni
  // titre en liste ni aucun de ses titres chanté (un titre choisi puis retiré
  // ou un passage en invitée de duo ne comptent pas) : des noms inscrits pour
  // rien ne font pas passer une table plus tôt. Envoyé aussi au solveur
  // (groupSizes).
  _registeredWeights() {
    const out = new Map();
    for (const p of this.people.values()) {
      if (p.withdrawnAt || p.nameRequired || (!p.sung && !this.songsOf(p).length)) continue;
      out.set(p.group, (out.get(p.group) || 0) + this.personWeight(p.id));
    }
    return out;
  }

  // Écart entre la part méritée et les passages réellement obtenus sur la
  // dernière fenêtre d'environ un tour. Le plus grand écart passe d'abord.
  // Les passages de chaque groupe sont comptés en un seul parcours de la
  // fenêtre (une entrée compte une fois par groupe) : avec des centaines de
  // solistes, chacun son groupe, recompter la fenêtre groupe par groupe
  // coûtait un parcours complet par groupe à chaque passage prévu.
  _groupDeficits(weights, history, owners) {
    const total = [...weights.values()].reduce((a, b) => a + b, 0);
    const out = new Map();
    const recent = history.slice(-Math.max(4, owners));
    const served = new Map();
    for (const groups of recent) {
      groups.forEach((group, index) => {
        if (groups.indexOf(group) === index) served.set(group, (served.get(group) || 0) + 1);
      });
    }
    for (const [group, weight] of weights) {
      const count = served.get(group) || 0;
      out.set(group, total > EPS ? (recent.length + 1) * weight / total - count : -count);
    }
    return out;
  }

  // Chaque chanteur prêt passe une fois par tour (crédit ajusté par un bonus
  // ou un malus). Les premiers passages de la soirée restent prioritaires ;
  // parmi eux, les tables tournent (premier de chaque table, premier ajouté
  // premier servi dans le cycle). Parmi les passages équitables, la patience
  // (_patient) écarte ceux qui feraient voir à quelqu'un un passage en
  // double, avant ou après la règle des tables selon le mode ; en « Chacun
  // son tour », la plus ancienne attente passe ensuite d'abord ; puis la
  // table la plus en retard sur sa part chante, sans reprendre le micro
  // juste après elle-même si possible.
  // `predict` : on suppose que chaque ticket sera prêt à temps.
  _pick(order, lastGroup, predict, roundGroups = this.roundGroups, roundPeople = this.roundPeople,
    servedCounts = this.tableServeCounts, cooldowns = this.duetCooldowns, projectedSongs = null,
    reservation = null, appearances = null, ignorePresence = false,
    recentTurns = null, sim = null, unready = null) {
    const idx = new Map(order.map((pid, i) => [pid, i]));
    const cands = [];
    // Passages qui n'attendent plus que leur « Je suis là » : ils ne partent
    // pas encore, mais attendent comme les autres (`waiting`, plus bas).
    const unconfirmed = [];
    for (const pid of order) {
      const p = this.people.get(pid);
      if (!p || p.withdrawnAt) continue;
      // Personne d'un passage reporté (« Pas prêt ») : rien ne part avec elle,
      // sauf le passage annoncé dans les cas de _heldFor. `unready` : _heldBy.
      if (this._heldFor(unready, pid, pid, reservation)) continue;
      const song = projectedSongs ? projectedSongs.get(pid) : p.song;
      // Duo ouvert sans partenaire en « Duos uniquement » : il ne part pas et
      // la personne garde sa place (ses titres suivants attendent avec lui).
      if (this._openHeld(song)) continue;
      const duet = song?.duet;
      const owner = duet && duet.state === 'accepted' ? p : null;
      if (owner) {
        const partner = this.people.get(duet.partnerId);
        if (partner && !partner.withdrawnAt) {
          if (this._heldFor(unready, partner.id, p.id, reservation)) continue;
          if (!predict && !song) continue;
          const absent = !predict && !ignorePresence && this.opts.requirePresence &&
            !(this._confirmedRecently(owner) || this._confirmedRecently(partner));
          (absent ? unconfirmed : cands).push({ ids: [owner.id, partner.id], consumedIds: [owner.id],
            song, group: owner.group,
            groups: [...new Set([owner.group, partner.group])], at: idx.get(p.id),
            kind: 'duo' });
          continue;
        }
      }
      // Invitation de duo encore sans réponse : le titre garde sa place et
      // part en solo à son tour ; présence et report ne concernent que lui.
      if (!predict && !song) continue;
      const absent = !predict && !ignorePresence && this.opts.requirePresence && !this._confirmedRecently(p);
      (absent ? unconfirmed : cands).push({ ids: [p.id], consumedIds: [p.id], song, group: p.group, groups: [p.group], at: idx.get(p.id) });
    }
    if (!cands.length) return null;
    // Passages en attente, confirmés ou non : l'état noté avec la sélection
    // (fin du tour, personnes dues, cycle des premiers passages) se calcule
    // sur eux, comme dans la prévision annoncée (presenceView, sans présence).
    // Avec « Je suis là » obligatoire, seul le prochain annoncé a confirmé :
    // sinon le cycle semblait fini à chaque choix et repartait vide après
    // chaque passage (premier ajouté, premier servi pur), et un habitué
    // intercalé, annoncé comme une dette, ouvrait un tour neuf à son envoi.
    const waiting = unconfirmed.length ? [...cands, ...unconfirmed] : cands;
    const roundUse = sim ? sim.roundUse : this.roundUse;
    const roundApps = sim?.roundApps || this.roundApps;
    const history = sim ? sim.history : this.recentGroups;
    const serial = sim ? sim.serial : this.appearanceSerial;
    const ranks = sim ? sim.ranks : this._activePlanRanks();
    // Titres de chacun déjà chantés (`appearances` : ceux de la prévision) :
    // un duo où l'on était invité n'en est pas un (case du bar décochée,
    // `guestIsTurn` : il en est un, comme avant le 1er décembre 2026).
    const guestIsTurn = this.opts.guestIsTurn === true;
    const appearancesOf = pid => appearances ? (appearances.get(pid) || 0) :
      (this.people.get(pid)?.sung || 0) + (guestIsTurn ? this.people.get(pid)?.duetGuestCount || 0 : 0);
    // Dernière montée sur scène (invitée d'un duo comprise : espacement,
    // repos), et la même pour qui a déjà chanté un de ses titres (attente,
    // patience, tour). Tant qu'une personne n'en a chanté aucun, un duo où
    // elle n'était qu'invitée ne lui fait pas perdre son premier passage
    // (demande du gérant du 30 novembre 2026 : invitée en début de soirée,
    // son premier titre reculait à chaque arrivée) : il l'éloigne seulement
    // du duo. Ensuite, un duo où l'on est invité compte comme avant.
    const lastApp = pid => recentTurns ? (recentTurns.get(pid) || 0) :
      (this.people.get(pid)?.lastAppearanceTurn || 0);
    const lastOwn = pid => appearancesOf(pid) > 0 ? lastApp(pid) : 0;
    // Seule montée du tour, en invitée d'un duo, d'une personne qui n'a encore
    // chanté aucun de ses titres (`apps` : passages du tour) : son premier
    // titre reste dû dans ce tour.
    const guestOnly = (pid, apps) => (apps.get(pid) || 0) === 1 && lastOwn(pid) < lastApp(pid);
    // Tour de son propre titre déjà pris (tour vu : `set`, `apps`, `use`) :
    // un de ses titres y est passé, ou une dette (passage pris en avance,
    // malus) l'y range ; pas la seule montée en invitée de guestOnly.
    // Invitée d'un duo, une personne y compte dès qu'elle est montée sur scène.
    const ownTurn = (pid, set, apps, use) => set.has(pid) && ((use.get(pid) || 0) >= 1 - EPS || !guestOnly(pid, apps));
    // Le tour mesure les personnes réellement montées sur scène, invitées de
    // duo comprises. Un tour neuf commence seulement quand plus aucun titre
    // prêt ne peut présenter une personne qui n'a pas chanté dans ce tour.
    // Un malus peut prolonger l'attente d'une personne sur plusieurs tours.
    // Au plus deux passages par personne dans le tour : un duo dont un
    // chanteur a atteint ce plafond attend le tour suivant. Le tour se
    // termine quand plus rien d'autre n'est possible.
    const cap = this._roundCap();
    const capped = (c, apps) => cap > 0 && c.ids.some(pid => (apps.get(pid) || 0) >= cap);
    let physicalRound = roundPeople, physicalApps = roundApps, physicalUse = roundUse, roundResets = 0;
    const blocked = (set, apps, use) => waiting.every(c => capped(c, apps) ||
      c.ids.every(pid => c.consumedIds.includes(pid) ? ownTurn(pid, set, apps, use) : set.has(pid)));
    if (blocked(roundPeople, roundApps, roundUse)) {
      const people = new Set(roundPeople), use = new Map(roundUse), apps = new Map();
      do { this._resetRound(people, use); roundResets++; } while (roundResets < 4 && blocked(people, apps, use));
      physicalRound = people;
      physicalApps = apps;
      physicalUse = use;
    }
    // Déjà passé dans ce tour, pour le passage `c`. Une dette (passage pris
    // en avance, malus) range son débiteur dans le tour sans qu'il y soit
    // monté sur scène ; elle vaut pour son propre ticket. Invité du duo d'un
    // auteur encore neuf dans le tour, il n'y compte qu'une fois réellement
    // monté sur scène : sinon l'auteur, qui ne doit rien, paierait sa dette
    // (soirée du 15 octobre : un duo attendu 72 min, passé dernier de son
    // tour). Auteur déjà compté dans le tour (passage ou dette) : rien ne
    // change, son duo ne devient pas un passage neuf grâce à l'invité.
    // Son propre titre après un seul passage du tour en invitée de duo reste
    // dû dans ce tour (ownTurn).
    const inRound = (pid, c) => c.consumedIds.includes(pid) ? ownTurn(pid, physicalRound, physicalApps, physicalUse) :
      physicalRound.has(pid) && ((physicalApps.get(pid) || 0) > 0 || c.consumedIds.some(owner => physicalRound.has(owner)));
    const open = cands.filter(c => !capped(c, physicalApps));
    const capOk = open.length ? open : cands;
    // Répit de l'invitée d'un duo qui n'a chanté aucun de ses titres, montée
    // sur scène dans l'un des derniers passages : elle ne remonte pas
    // juste après le duo, ni avec son titre ni en invitée d'un autre duo (sauf
    // un duo qui présente aussi un autre nouveau), tant qu'un autre passage
    // peut partir sans faire remonter quelqu'un du passage qui vient de finir
    // (sinon l'auteur du duo enchaînait). Quand aucun passage permis n'est
    // neuf dans le tour, celui qui part pendant ce répit est pris sur le tour
    // suivant (dette, `restBorrow`), comme pour l'anti-série ; jamais une
    // priorité ou un ordre du bar (withRound), ni le premier titre de
    // quelqu'un, ni un duo dont l'invitée n'a chanté aucun de ses titres et
    // pas encore chanté dans le tour (montée en invitée à un tour précédent,
    // elle en dispense comme avant ; déjà montée dans ce tour, non).
    // Relectures du 2 décembre 2026 : sans dette, des habitués rechantaient
    // dans le tour ; sans répit, l'invitée rechantait juste après son duo
    // (duo improvisé noté au bar compris), ou remontait en invitée d'un autre
    // duo et son premier titre reculait ; sans plafond de passages par tour,
    // une nouvelle déjà invitée deux fois dans le tour payait la dette sur
    // son premier titre.
    const restOf = span => {
      const guest = pid => this.opts.guestIsTurn !== true && lastOwn(pid) < lastApp(pid) && lastApp(pid) > serial - span;
      return capOk.filter(c => !guest(c.consumedIds[0]) &&
        !(c.ids.some(guest) && !c.ids.some(pid => !guest(pid) && appearancesOf(pid) === 0)));
    };
    // Deux chansons de répit quand un passage dont personne n'a encore chanté
    // dans le tour peut partir ; sinon une seule, prise sur le tour suivant :
    // à deux par arrivée, les dettes s'accumulaient au fil des duos de
    // nouveaux et des habitués perdaient un passage (contre-relecture du 2
    // décembre).
    let resting = restOf(2);
    if (!resting.some(c => c.ids.every(pid => !inRound(pid, c)))) resting = restOf(1);
    const restUseful = resting.some(c => c.ids.every(pid => !(serial > 0 && lastApp(pid) >= serial)));
    const pool = resting.length && restUseful ? resting : capOk;
    const restDebtors = pool === resting && resting.length < capOk.length &&
      !resting.some(c => c.ids.every(pid => !inRound(pid, c))) ?
      resting.filter(c => c.ids.every(pid => appearancesOf(pid) > 0 || (!c.consumedIds.includes(pid) && inRound(pid, c)))) : [];
    const restBorrow = restDebtors.length ? restDebtors : null;
    // Un tour clos par le plafond laisse des personnes sans passage (leur duo
    // attendait quelqu'un au plafond) : elles passent en tête du tour suivant,
    // toutes, et restent prioritaires jusqu'à leur passage dans ce tour.
    const owed = roundResets ? new Set(waiting.flatMap(c => c.ids).filter(pid => !roundPeople.has(pid))) :
      (sim?.roundOwed || this.roundOwed);
    const preferOwed = list => {
      const owing = owed.size ? list.filter(c => c.ids.some(pid => owed.has(pid) && !physicalRound.has(pid))) : [];
      return owing.length ? owing : list;
    };
    const newPersonRound = roundResets > 0;
    let interleaved = restBorrow; // passages proposés par la règle anti-série, ou pendant le répit d'une invitée
    let byBar = false; // passage choisi par l'ordre du bar (lu par withRound)
    const reserved = reservation && cands.find(c => c.ids[0] === reservation.personId);
    // Premier passage : personne de ce passage n'a encore chanté un de ses titres.
    const untouched = c => c.ids.every(pid => appearancesOf(pid) === 0);
    // Premiers passages de suite juste avant ce choix : un passage d'avant en
    // est un si ses chanteurs, dont c'est la dernière montée sur scène,
    // n'avaient chanté aucun de leurs titres avant lui (son auteur en a donc
    // un, l'invitée aucun). Une personne remontée depuis (jamais sous
    // l'espacement) ou partie de la soirée l'interrompt. Au plus `firstRunMax`
    // devant une personne qui a déjà chanté et attend son tour (réglage du bar
    // « Nouveaux de suite au plus », 1er décembre 2026 ; 0 : sans limite, les
    // nouveaux passent tous d'abord) ; GUEST_FIRST_RUN pour le premier titre
    // d'une invitée de duo (cycle des tables, plus bas).
    const firstRunMax = Number.isInteger(this.opts.firstRunMax) && this.opts.firstRunMax > 0 ? this.opts.firstRunMax : 0;
    const runWindow = Math.max(firstRunMax, GUEST_FIRST_RUN);
    // Rend, du plus récent au plus ancien (`runWindow` au plus), l'auteur de
    // chacun : c'est l'heure de sa demande qui compte. Case décochée
    // (`guestIsTurn`), un duo de deux nouveaux en est un aussi, pour ses deux
    // chanteurs, mais à l'heure de la demande de son auteur : celle que fait
    // ensuite l'invitée pour son propre titre n'en fait pas une arrivée
    // (relecture du 2 décembre 2026). Auteur d'un passage prévu : noté par la
    // prévision (`ownTurns`) ; d'un passage déjà envoyé, celui des deux qui a
    // chanté un de ses titres (l'invitée n'en a chanté aucun).
    const authorAt = (pid, turn) => turn > this.appearanceSerial && sim?.ownTurns ?
      sim.ownTurns.get(pid) === turn : (this.people.get(pid)?.sung || 0) > 0;
    let firstRun = null;
    const firstRunOwners = () => {
      if (firstRun !== null) return firstRun;
      const turns = new Map();
      for (const pid of (recentTurns ? recentTurns.keys() : this.people.keys())) {
        const turn = lastApp(pid);
        if (turn > serial - runWindow && turn > 0) turns.set(turn, [...(turns.get(turn) || []), pid]);
      }
      firstRun = [];
      for (let turn = serial; turn > serial - runWindow && turn > 0; turn--) {
        const singers = turns.get(turn) || [];
        const own = singers.map(appearancesOf);
        const first = singers.length > 0 && (guestIsTurn ? own.every(n => n === 1) :
          !own.some(n => n > 1) && own.reduce((a, b) => a + b, 0) === 1);
        if (!first) break;
        firstRun.push(guestIsTurn ? singers.filter(pid => authorAt(pid, turn)) : [singers[own.indexOf(1)]]);
      }
      return firstRun;
    };
    // Heure de la demande du premier titre d'une personne, sur l'horloge des
    // débuts d'attente (_waitSince) : relevée à son envoi (`firstAskedAt`,
    // _commit), ou sa demande en cours tant qu'elle n'en a chanté aucun
    // (passage de la prévision). Inconnue (soirée d'avant ce relevé) : elle
    // ne compte pas comme une arrivée.
    const askedAt = pid => {
      const p = this.people.get(pid);
      if (!p) return -Infinity;
      if (!(p.sung > 0)) return Number.isFinite(p.readySince) ? p.readySince : -Infinity;
      return Number.isFinite(p.firstAskedAt) && p.firstAskedAt > 0 ? p.firstAskedAt : -Infinity;
    };
    // Les `need` derniers passages sont des premiers passages qui ont tous
    // doublé une personne qui attend depuis `since` : leurs auteurs ont
    // demandé leur premier titre après (des arrivées, pas des personnes qui
    // attendaient déjà, ni le premier tour de la soirée ; relecture du 2
    // décembre 2026 : un compteur de passages, remis à jour à chaque demande,
    // comptait aussi des personnes arrivées avant).
    const passedSince = (since, need) => {
      if (need <= 0) return false;
      const run = firstRunOwners();
      return run.length >= need && run.slice(0, need).every(owners => owners.some(pid => askedAt(pid) > since));
    };
    const passedBy = pid => passedSince(this._waitSince(pid, lastOwn(pid)), firstRunMax);
    // Cycle des premiers passages (décision du gérant du 26 octobre : « c'est
    // premiers passages mais on fait tourner les tables, premier de chaque
    // table donc ») : chaque table, chaque soliste « En solo » comptant pour la
    // sienne, fait passer une personne par cycle. `firstCycle` : tables déjà
    // passées dans le cycle en cours. Le cycle recommence quand toutes les
    // tables qui ont encore un premier passage en attente y sont passées ; une
    // table qui arrive rejoint le cycle en cours. Un passage compte pour la
    // table de son auteur ; un duo y fait passer aussi celle de l'invitée.
    const waitingFirst = waiting.filter(untouched);
    const cycleNow = sim?.firstCycle || this.firstCycle;
    const cycleDone = waitingFirst.every(c => cycleNow.has(c.group));
    const firstCycle = cycleDone ? new Set() : cycleNow;
    // Cycle après le passage `c` (null : inchangé), noté avec la sélection
    // comme les tours (_commit, _forecast) : un cycle sans plus aucune table
    // en attente hors de lui est fini, le suivant commence vide. `closing` :
    // le cycle qui se ferme, que _commit garde si une table arrive entre ce
    // choix et l'accusé de KaraFun. `pickedAt` : l'heure de ce choix sur
    // l'horloge des débuts d'attente (Scheduler#_readyMark), à laquelle
    // _commit compare leurs `readySince` ; sur l'horloge du PC, une heure
    // reculée après le choix faisait manquer une arrivée, et une heure
    // reculée avant le choix, pas encore rattrapée, faisait prendre pour des
    // arrivées des demandes d'avant le choix (relecture de la passe 5).
    const cycleAfter = c => {
      if (!untouched(c)) return cycleDone && cycleNow.size ? { next: [], closing: [...cycleNow] } : null;
      const after = new Set(firstCycle);
      c.groups.forEach(group => after.add(group));
      const rest = waitingFirst.filter(other => other !== c && !other.ids.some(pid => c.ids.includes(pid)));
      return rest.every(other => after.has(other.group)) ? { next: [], closing: [...after] } : { next: [...after] };
    };
    const withRound = c => {
      // Un duo peut réunir une table déjà servie et une table encore neuve.
      // Ce passage complète alors le tour ; il ne remet pas à zéro les tables
      // restantes (compteurs conservés pour l'historique).
      const newGroupRound = newPersonRound || waiting.every(candidate =>
        candidate.groups.every(group => roundGroups.has(group)));
      // Passage repris d'un tour déjà commencé : choisi par la règle
      // anti-série, ou prochain annoncé automatiquement quand le tour semblait
      // fini, puis rattrapé par une arrivée (une arrivée à 01:49 le 10 octobre).
      // `borrowable` le note au moment de l'annonce : une priorité ou un ordre
      // du bar, un report levé ou un passage ordinaire ne créent pas de dette.
      // Dette du répit d'une invitée : seulement pour un passage choisi par
      // l'ordonnanceur, jamais pour une priorité ou un ordre du bar.
      const barOverRest = interleaved === restBorrow && (byBar || c === reserved);
      const borrowing = (!barOverRest && interleaved?.includes(c)) || (c === reserved && !!reservation.borrowable && !newPersonRound);
      const borrowedIds = borrowing ? c.consumedIds.filter(pid => physicalRound.has(pid)) : [];
      const borrowable = !byBar && c !== reserved && (newPersonRound || borrowedIds.length > 0);
      const cycle = cycleAfter(c);
      return { ...c, newPersonRound, roundResets, newGroupRound, ...(newPersonRound ? { owed: [...owed] } : {}),
        ...(borrowedIds.length ? { borrowedIds } : {}), ...(borrowable ? { borrowable } : {}),
        ...(cycle ? { firstCycle: cycle.next } : {}),
        ...(cycle?.closing ? { cycleClosing: cycle.closing, pickedAt: this._readyMark() } : {}) };
    };
    if (reserved) return withRound(reserved);
    // Place de chaque personne dans l'ordre manuel du bar (la première, comme
    // indexOf), relevée une fois par passage prévu plutôt qu'à chaque candidat.
    // `sim.manual` : l'ordre fixé tel que _commit l'aura laissé après les
    // passages déjà prévus (_forecast).
    const manualOrder = sim?.manual ? sim.manual.order : this.manualOrder;
    const manualRanks = new Map();
    manualOrder.forEach((pid, index) => { if (!manualRanks.has(pid)) manualRanks.set(pid, index); });
    if (sim?.manual ? sim.manual.active : this.manualOrderActive) {
      const explicit = cands.filter(c => manualRanks.has(c.ids[0]) &&
        (!projectedSongs || c.song === this.people.get(c.ids[0])?.song))
        .sort((a, b) => manualRanks.get(a.ids[0]) - manualRanks.get(b.ids[0]));
      if (explicit.length) { byBar = true; return withRound(explicit[0]); }
    }
    // « File d'attente » (mode par défaut, line.js) : le passage dont la place
    // est la plus ancienne. Les règles par tours ci-dessous ne s'appliquent
    // pas ; les tours et le cycle des premiers passages restent tenus
    // (withRound), pour que le bar puisse revenir à un mode par tours en
    // cours de soirée. Un passage choisi par la file n'est jamais pris sur le
    // tour suivant : aucune dette (`borrowable`, `borrowedIds`) ne pèserait
    // sur l'ordre après ce retour.
    // Geste du bar en vigueur (plan « manuel », staffMove) : comme dans les
    // modes par tours, seule la ligne déplacée bouge, et les autres gardent
    // l'ordre affiché au moment du geste (`kept`) jusqu'au prochain changement
    // réel de la file. Sinon la règle des tables, rejouée derrière la ligne
    // déplacée, échangeait deux lignes que le bar n'avait pas touchées (suite
    // hors ligne du 19 décembre 2026 : « Priorité » donnée à la quatrième
    // ligne, les deux premières s'échangeaient).
    if (this._lineOn()) {
      interleaved = null;
      const kept = ranks && this.solverPlan?.source === 'manual' && ranks === this.solverPlan.ranks ? ranks : null;
      const { borrowable, ...sel } = withRound(this._lineChoose(cands,
        { lastApp, serial, ownTurns: sim?.ownTurns, lastGroup, kept, first: this._lineFirstFirst() ? untouched : null }));
      return sel;
    }
    // Tant qu'un passage sans chanteur déjà entendu est prêt, personne ne doit
    // revenir (même en duo). Parmi les duos mêlant un nouveau et un ancien,
    // servir d'abord ceux qui présentent un nouveau.
    const fairest = candidates => {
      const fresh = candidates.filter(untouched);
      let choices = fresh.length ? fresh : candidates;
      // Premiers passages, `firstRunMax` de suite au plus : ensuite une
      // personne qui a déjà chanté et attend encore son tour dans ce tour
      // (pas montée sur scène dans le tour, ou seulement en invitée d'un duo ;
      // pas le passage en plus d'un bonus) passe avant le premier passage
      // suivant.
      const ownerDue = c => !(physicalApps.get(c.consumedIds[0]) > 0) || guestOnly(c.consumedIds[0], physicalApps);
      const due = fresh.length && fresh.length < candidates.length && firstRunMax > 0 && firstRunOwners().length >= firstRunMax ?
        candidates.filter(c => !untouched(c) && ownerDue(c) && c.ids.every(pid => !inRound(pid, c))) : [];
      if (due.length) choices = due;
      if (!fresh.length || due.length) {
        // Présente quelqu'un : son premier titre, ou une personne encore
        // jamais montée sur scène. Une invitée déjà montée en invitée d'un
        // duo n'est pas présentée de nouveau par un autre duo où elle n'est
        // qu'invitée (contre-relecture du 2 décembre 2026 : ce duo passait
        // devant ceux qui n'avaient pas chanté dans le tour, et son auteur y
        // rechantait sans dette).
        const introducing = choices.filter(c => c.ids.some(pid => appearancesOf(pid) === 0 &&
          (c.consumedIds.includes(pid) || !(lastApp(pid) > 0))));
        if (introducing.length) {
          // À premier passage égal, un duo avec une personne déjà souvent montée
          // sur scène attend derrière celui dont le partenaire a moins chanté.
          const total = c => c.ids.reduce((n, pid) => n + appearancesOf(pid), 0);
          const least = Math.min(...introducing.map(total));
          choices = introducing.filter(c => total(c) === least);
        }
      }
      // Une personne privée de passage au tour précédent passe d'abord, même
      // si son duo ramène une personne déjà montée dans ce tour.
      choices = preferOwed(choices);
      // Une fois les premières apparitions de la soirée servies, refaire la
      // même vérification à chaque tour physique. En particulier, un duo déjà
      // entendu ne doit pas passer devant un solo ou duo qui présente encore
      // quelqu'un de ce tour. Parmi ces derniers, préférer deux personnes
      // inédites à un duo où une seule est inédite.
      const physicallyFresh = choices.filter(c => c.ids.every(pid => !inRound(pid, c)));
      if (physicallyFresh.length) return physicallyFresh;
      const introducingNow = choices.filter(c => c.ids.some(pid => !inRound(pid, c)));
      if (!introducingNow.length) return choices;
      const fewestRepeats = Math.min(...introducingNow.map(c =>
        c.ids.filter(pid => inRound(pid, c)).length));
      return introducingNow.filter(c =>
        c.ids.filter(pid => inRound(pid, c)).length === fewestRepeats);
    };
    const lastTable = new Set(Array.isArray(lastGroup) ? lastGroup : lastGroup ? [lastGroup] : []);
    const spacing = this._spacing();
    // Bonus étalé : une personne de poids w > 1 (bonus de la personne et de
    // sa table) dont le tour n'est pas fini ne repasse qu'environ n/w
    // passages après son dernier, n étant le nombre de personnes du tour en
    // cours (un titre prêt, ou déjà montées sur scène dans ce tour), et non
    // dès que l'espacement le permet. Sinon +3 chantait deux fois à quatre
    // chansons d'écart puis attendait tout le tour suivant, et le bar croyait
    // le bonus sans effet. La règle vaut aussi pour son premier passage d'un
    // tour neuf, juste après son dernier du tour d'avant. Elle ne retient
    // plus la personne quand le tour n'a plus la place des passages qu'elle y
    // doit encore (ceux de son crédit, plus les duos neufs où elle est
    // invitée) : un seul, quand plus aucun autre passage neuf n'attend ; k ≥ 2,
    // quand il en reste k × l'espacement au plus (trois chansons au moins,
    // même si l'option est plus basse : BONUS_SPREAD_MIN_SPACING, règle fixe
    // de common.js et non la valeur par défaut de l'option ; sinon, la règle
    // des tables aidant, ses passages se retrouvaient serrés en fin de tour, à
    // deux chansons d'écart). Seuls comptent pour cette place les passages
    // neufs sans personne du passage retenu : un duo où elle est invitée ne la
    // sépare pas de son propre titre. L'espacement reste prioritaire (repli
    // plus bas) : le total ne change pas, seul le rythme devient régulier.
    // Seuls les titres de la personne sont retenus : invitée d'un duo, elle ne retarde
    // pas la personne qui l'invite (comme un malus) ; le duo compte seulement
    // comme son dernier passage. Les premiers passages de la soirée restent
    // devant (fairest). Même règle dans QueueScore.java (`early`). Rendue
    // faute de place, avant son rythme, la personne est pressée (`pressed`) :
    // son attente compte comme un tour entier (waitKey), sinon elle laissait
    // passer toutes les attentes plus anciennes et finissait collée à son duo
    // de fin de tour.
    let roundSize = null, freshList = null;
    const newInRound = c => c.ids.every(pid => !inRound(pid, c));
    const spread = new Map();
    const spreadOf = (c, pid) => {
      const weight = this.personWeight(pid);
      if (weight <= 1 + EPS || !(lastApp(pid) > 0) || physicalRound.has(pid)) return null;
      if (roundSize === null) {
        const people = new Set(cands.map(other => other.ids[0]));
        for (const q of physicalApps.keys()) if (this.people.has(q)) people.add(q);
        roundSize = people.size;
        freshList = pool.filter(newInRound);
      }
      if (serial + 1 - lastApp(pid) >= roundSize / weight - EPS) return null;
      let others = 0, invited = 0;
      for (const other of freshList) {
        if (other === c) continue;
        if (other.ids.every(q => !c.ids.includes(q))) others++;
        else if (other.ids.includes(pid) && !other.consumedIds.includes(pid)) invited++;
      }
      const left = Math.ceil((1 - (physicalUse.get(pid) || 0)) * weight - EPS) + invited;
      return others > (left > 1 ? left * Math.max(BONUS_SPREAD_MIN_SPACING, spacing) : 0) ? 'early' : 'pressed';
    };
    const spreadState = c => {
      if (!spread.has(c)) spread.set(c, c.consumedIds.map(pid => spreadOf(c, pid)));
      return spread.get(c);
    };
    const early = c => spreadState(c).includes('early');
    const pressed = c => spreadState(c)[0] === 'pressed';
    const unhurried = list => {
      const due = list.filter(c => !early(c));
      return due.length ? due : list;
    };
    let choices = unhurried(fairest(pool));
    // Espacement : au moins trois autres chansons avant qu'une personne
    // remonte sur scène. Si tous les passages prioritaires la font revenir
    // trop tôt, un autre passage du tour s'intercale, jamais une personne qui
    // a déjà chanté dans ce tour ; un premier passage attend ainsi au plus
    // trois chansons. La règle des tables passe avant : on n'espace pas une
    // personne en redonnant le micro à la table qui vient de chanter.
    const spaced = c => c.ids.every(pid => { const seen = lastApp(pid); return !seen || seen <= serial - spacing; });
    const offTable = list => list.some(c => c.groups.every(g => !lastTable.has(g)));
    if (spacing > 0) {
      let wellSpaced = choices.filter(spaced);
      if (!wellSpaced.length) {
        const others = pool.filter(c => spaced(c) && c.ids.some(pid => !inRound(pid, c)));
        if (others.length) wellSpaced = unhurried(fairest(others));
      }
      if (wellSpaced.length && (offTable(wellSpaced) || !offTable(choices))) choices = wellSpaced;
    }
    // Anti-série : quand tous les passages prioritaires sont de la table qui
    // vient de chanter (typiquement une grande table arrivée d'un coup), une
    // personne d'une autre table peut s'intercaler, à condition de n'avoir
    // chanté avant AUCUNE personne encore en attente depuis son dernier
    // passage. Ainsi personne ne voit quelqu'un chanter deux fois pendant
    // sa propre attente, et la table nouvelle ne monopolise pas le micro.
    // En « Chacun son tour », tant qu'un nouveau d'une autre table attend
    // aussi son premier passage, la règle ne joue pas : le cycle des premiers
    // passages (plus bas) fait alterner les tables, et les habitués ne
    // s'intercalent qu'entre les premiers passages de la seule table qui en a
    // encore.
    // Début de l'attente : dernier passage, ou titre choisi après une liste vide.
    const waitStart = pid => Math.max(lastOwn(pid), this.people.get(pid)?.readySerial || 0);
    if (this.opts.interleaveArrivals !== false && lastTable.size && choices.every(c => c.groups.some(g => lastTable.has(g)))) {
      const alternates = pool.filter(c => !choices.includes(c) &&
        c.groups.every(g => !lastTable.has(g)) &&
        c.ids.every(pid => {
          const seen = lastOwn(pid);
          return seen > 0 && cands.every(other => other.consumedIds.every(q =>
            c.ids.includes(q) || seen <= waitStart(q)));
        }));
      if (alternates.length) choices = interleaved = alternates;
    }
    // Premiers passages de suite (`firstRunMax` au plus, réglage du bar
    // demandé les 30 novembre et 1er décembre 2026 : six ou sept arrivées
    // passaient devant tout le monde) : des arrivées rejoignent le tour en
    // cours, où les habitués ont déjà chanté. Ensuite, comme l'anti-série, une personne qui a déjà chanté
    // s'intercale, sans faire voir à quiconque un passage en double (la plus
    // ancienne attente d'abord) et après l'espacement : son passage est pris
    // sur le tour suivant (dette), elle ne chante pas plus que les autres.
    if (!interleaved && firstRunMax > 0 && choices.length && choices.every(untouched)) {
      const alternates = pool.filter(c => !choices.includes(c) && !untouched(c) && spaced(c) && passedBy(c.ids[0]) &&
        c.ids.every(pid => {
          const seen = lastOwn(pid);
          return seen > 0 && cands.every(other => other.consumedIds.every(q =>
            c.ids.includes(q) || seen <= waitStart(q)));
        }));
      if (alternates.length) choices = interleaved = alternates;
    }
    // Premiers passages (retours du gérant des 25 et 26 octobre) : parmi les
    // passages qui ne présentent que des personnes encore jamais montées sur
    // scène, le cycle des tables (plus haut), puis premier ajouté, premier
    // servi. L'heure est celle où l'attente de l'auteur a commencé
    // (`readySince`, même moment que `readySerial`) : un duo compte par
    // l'heure de son auteur. Dans un cycle, les tables passent donc dans
    // l'ordre d'ajout de leur prochain titre, et dans une table ses personnes
    // dans l'ordre d'ajout : la première personne à ajouter un titre n'est
    // jamais dépassée, et une grande table ne monopolise pas le micro.
    const fresh = list => list.every(untouched);
    const addedAt = c => this.people.get(c.ids[0])?.readySince || 0;
    // Retours (soirées des 23 et 24 octobre : à patience égale, une demande
    // de 23:23 passait devant une demande de 23:13, un retour qui redemandait
    // un titre à 00:37 chantait à 00:47 devant onze personnes qui attendaient
    // depuis 16 à 88 min) : la plus ancienne attente d'abord. « Il faut
    // toujours mesurer le délai à partir duquel quelqu'un demande une
    // chanson » (le gérant) : début d'attente de l'auteur, max(dernier
    // passage, titre choisi après une liste vide), comme la patience
    // (`waitStart`) ; à compteur égal, à l'heure : la fin de ce passage sur
    // scène (Scheduler#_stageEnd), les demandes à leur heure (`readySince`),
    // voir _waitSince. Comme dans les statistiques, l'attente d'un chanteur
    // commence à la fin de sa chanson : une demande faite pendant elle passe
    // avant son prochain titre, même redemandé pendant cette chanson (soirée
    // du 24 octobre : une demande de 01:32:54, pendant un passage de 01:30:56
    // fini à 01:33:35, cédait le dernier titre de la soirée au deuxième de ce
    // chanteur, arrivé à 01:25), une demande faite après elle (pause, attente
    // du titre suivant) après lui. Une demande
    // faite pendant l'envoi d'un passage compte d'avant lui
    // (Scheduler#_waitSerial). Comme pour la patience, un malus n'est pas
    // protégé : il passe après les autres. Un bonus (poids w > 1) déjà monté
    // sur scène attend w fois plus vite, comme son rythme étalé (`early`,
    // n/w passages) : sinon, à part égale, toute personne de sa table qui
    // attendait depuis plus longtemps passait devant lui, et ses passages en
    // plus se serraient en fin de tour (+3 : deux chansons d'écart, puis
    // neuf). Pressé (`pressed`), il a au moins attendu un tour (n passages).
    // À attente égale, le plus fort bonus d'abord (celui d'une invitée compte
    // pour son duo : son propre titre ne lui passe pas devant, ce qui
    // repousserait le duo de trois chansons), puis l'heure. Attente pondérée
    // et bonus comparés au millième près, comme QueueScore.java : un poids
    // composé n'est pas exact en virgule flottante (1,5 × 0,8 =
    // 1,2000000000000002), et ce bruit départageait une égalité exacte sur le
    // papier au profit du plus faible bonus.
    const thousandths = x => Math.round(x * 1000) / 1000;
    const waitKey = c => {
      const pid = c.ids[0], last = lastOwn(pid), ready = this.people.get(pid)?.readySerial || 0;
      const weight = this.personWeight(pid), start = Math.max(last, ready);
      const faster = weight > 1 + EPS && last > 0;
      return [weight < 1 - EPS ? 1 : 0,
        faster ? thousandths(Math.min(serial + 1 - (serial + 1 - start) * weight,
          pressed(c) ? serial + 1 - roundSize : Infinity)) : start,
        -thousandths(Math.max(1, ...c.ids.map(q => this.personWeight(q)))),
        this._waitSince(pid, last)];
    };
    // Fins pas encore connues (Infinity) égales entre elles.
    const byWait = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (a[3] === b[3] ? 0 : a[3] < b[3] ? -1 : 1);
    // L'ordre posé à la main par le bar (plan « manuel », staffMove) prévaut :
    // seule la ligne déplacée bouge, même si l'ordre gardé fait voir un double.
    if (!ranks || this.solverPlan?.source !== 'manual' || ranks !== this.solverPlan.ranks) {
      choices = this._patient(choices, cands, lastTable, lastApp, waitStart, serial,
        c => c.ids.some(pid => (cooldowns.get(pid) || 0) > 0), lastOwn);
      // « Chacun son tour » : avant la règle des tables, qui ne fait plus que
      // départager à égalité, comme la patience ; avant le plan, que Timefold
      // ne la contourne pas. Les tables pas encore passées dans le cycle
      // d'abord, puis la plus ancienne demande. Modes de tables : la part de
      // chaque table d'abord, l'ordre d'ajout départage ensuite (tri plus
      // bas) ; la part fait déjà tourner les tables. Un passage placé par le
      // bar (glisser-déposer) reste en lice et passe avant.
      if (!this.opts.tableRotation && choices.length > 1 && fresh(choices)) {
        // Premier titre d'une personne déjà montée sur scène en invitée d'un
        // duo (30 novembre 2026) : sa table a été servie par le duo d'un autre.
        // Doublée ensuite par GUEST_FIRST_RUN premiers passages de suite de
        // personnes arrivées après sa demande, elle n'attend plus la fin du
        // cycle (des tables qui arrivent sans cesse la repoussaient sinon
        // indéfiniment). Ce droit ne se cède pas (giveSpot).
        const guested = c => !guestIsTurn && lastApp(c.ids[0]) > 0 &&
          passedSince(this._waitSince(c.ids[0], lastOwn(c.ids[0])), GUEST_FIRST_RUN);
        const newTables = choices.filter(c => !firstCycle.has(c.group) || guested(c));
        const turn = newTables.length ? newTables : choices;
        const first = Math.min(...turn.map(addedAt));
        choices = choices.filter(c => (turn.includes(c) && addedAt(c) === first) || manualRanks.has(c.ids[0]));
      } else if (!this.opts.tableRotation && choices.length > 1) {
        // Retours en « Chacun son tour » : à patience égale, la plus ancienne
        // attente d'abord ; la part et la règle des tables ne départagent
        // qu'ensuite. Un bonus reposé (deux passages depuis le sien) reste
        // en lice : il peut chanter plus souvent, comme pour la patience.
        const keys = new Map(choices.map(c => [c, waitKey(c)]));
        const oldest = [...keys.values()].reduce((best, key) => byWait(key, best) < 0 ? key : best);
        const rested = c => this.personWeight(c.ids[0]) > 1 + EPS && lastApp(c.ids[0]) <= serial - 2;
        choices = choices.filter(c => !byWait(keys.get(c), oldest) || rested(c) || manualRanks.has(c.ids[0]));
      }
    }
    // Un plan (Timefold ou ordre manuel du bar) départage les passages que
    // l'équité autorise ; il ne contourne pas les règles ci-dessus, sauf
    // l'ordre manuel du bar, qui passe avant la patience.
    if (ranks) {
      const planned = choices.filter(c => ranks.has(c.song?.entryId))
        .sort((a, b) => ranks.get(a.song.entryId) - ranks.get(b.song.entryId) || a.at - b.at);
      if (planned.length) return withRound(planned[0]);
    }
    // Le répit d'un invité évite les passages trop rapprochés seulement entre
    // candidats de même niveau d'équité : il ne retarde pas un premier passage
    // au profit d'une personne déjà montée sur scène.
    const cooled = choices.filter(c => c.ids.every(pid => (cooldowns.get(pid) || 0) <= 0));
    if (cooled.length) choices = cooled;
    // Pas deux chansons de suite pour la même table quand une autre est prête.
    const otherTable = choices.filter(c => c.groups.every(g => !lastTable.has(g)));
    if (otherTable.length) choices = otherTable;
    // Quelqu'un qui vient de monter sur scène (dans les deux derniers
    // passages) laisse passer les autres : « Yannick & Marine » passe avant
    // « Osark & Johnny » quand Johnny vient de chanter.
    const mostRecent = c => Math.max(0, ...c.ids.map(lastApp));
    const rested = choices.filter(c => mostRecent(c) <= serial - 2);
    if (rested.length) choices = rested;
    // Le glisser-déposer du bar départage les candidats équitables. Une
    // priorité ponctuelle explicite est déjà traitée par reservedNext ci-dessus.
    const manual = choices.filter(c => manualRanks.has(c.ids[0]) &&
      (!projectedSongs || c.song === this.people.get(c.ids[0])?.song))
      .sort((a, b) => manualRanks.get(a.ids[0]) - manualRanks.get(b.ids[0]));
    if (manual.length) { byBar = true; return withRound(manual[0]); }
    // Partage du tour entre les tables selon le mode choisi.
    const weights = this._groupWeights(cands, sim?.cache);
    const deficits = this._groupDeficits(weights, history,
      new Set(cands.map(c => c.ids[0])).size);
    const need = c => Math.max(...c.groups.map(g => deficits.get(g) ?? -Infinity));
    const size = c => Math.max(...c.groups.map(g => weights.get(g) || 0));
    const tableIds = [...this.tables.keys()];
    const tableIndex = new Map(tableIds.map((tableId, index) => [tableId, index]));
    const tableRank = c => Math.min(...c.ids.map(pid =>
      tableIndex.get(this.people.get(pid)?.tableId) ?? tableIds.length));
    // Clés calculées une fois par candidat, pas à chaque comparaison : le tri
    // et son résultat sont les mêmes, sans recalculer écarts et rangs de table
    // des centaines de fois par passage prévu. À part égale, des premiers
    // passages partent dans l'ordre d'ajout, et des retours dans l'ordre de
    // leur attente (la plus ancienne d'abord), avant la taille de la table et
    // l'ordre de la file.
    const firstTurn = fresh(choices);
    const keyed = choices.map(c => ({ c, need: need(c), wait: firstTurn ? [0, 0, -1, addedAt(c)] : waitKey(c), size: size(c),
      table: tableRank(c), weight: this.personWeight(c.ids[0]), recent: mostRecent(c) }));
    keyed.sort((a, b) => {
      const byNeed = b.need - a.need;
      if (Math.abs(byNeed) > EPS) return byNeed;
      return byWait(a.wait, b.wait) || b.size - a.size || a.table - b.table || b.weight - a.weight ||
        a.recent - b.recent || a.c.at - b.c.at;
    });
    return withRound(keyed[0].c);
  }

  // Heure où l'attente de `pid` a commencé, à compteur égal (_pick, waitKey ;
  // addedOrder envoyé à Timefold) : comme dans les statistiques
  // (evening-stats.js), au plus tôt à la fin de son dernier passage sur scène
  // (`last`, Scheduler#_stageEnd ; pas encore fini : après toute demande),
  // sinon à l'heure de sa demande (`readySince`). Un titre redemandé pendant
  // sa propre chanson prend le compteur de ce passage (`readySerial` =
  // `last`) : son attente commence quand même à la fin de la chanson, après
  // les demandes des autres faites pendant elle.
  _waitSince(pid, last = this._lastOwnTurn(this.people.get(pid))) {
    const p = this.people.get(pid);
    const asked = p?.readySince || 0;
    return last > 0 && last >= (p?.readySerial || 0) ? Math.max(this._stageEnd(last), asked) : asked;
  }

  // Début de son attente pour la file (_pick, `lastOwn`) : son dernier
  // passage sur scène, ou rien tant qu'elle n'a chanté aucun de ses titres
  // (un duo où elle n'était qu'invitée ne compte pas, 30 novembre 2026).
  // Case du bar décochée (`guestIsTurn`) : comme avant, ce duo compte.
  _lastOwnTurn(p) {
    if (!p) return 0;
    return this.opts.guestIsTurn === true || p.sung > 0 ? p.lastAppearanceTurn || 0 : 0;
  }

  // Patience : personne ne voit quelqu'un chanter deux fois pendant sa propre
  // attente quand un autre passage permis l'évite. Un passage « double » une
  // personne prête si l'un de ses chanteurs a déjà chanté depuis le début de
  // l'attente de celle-ci (même mesure que l'anti-série). On garde les
  // passages qui doublent le moins de personnes. Sa priorité face à la règle
  // des tables dépend du mode (choix du bar après le 12 octobre) :
  // - « Chacun son tour » : la patience d'abord ; la règle des tables ne fait
  //   plus que départager, et la même table peut chanter deux fois de suite ;
  // - « Tables à tour de rôle » et « Compromis » : la rotation des tables
  //   d'abord ; la patience choisit parmi les passages des autres tables.
  // Un bonus peut doubler (il chante plus souvent), mais pas juste après sa
  // chanson : son dernier passage compte tant qu'il n'est pas reposé (deux
  // autres passages depuis). Un malus n'est pas protégé (il attend plus
  // longtemps). Placée avant le plan dans _pick :
  // Timefold ne la contourne pas (même règle dans QueueScore.java, sauf le
  // répit des invités, que le solveur ne reçoit pas).
  // `cooling(c)` : un invité du passage est encore au répit (écarté plus loin).
  // `lastOwn` : pour l'auteur d'un passage, rien tant qu'il n'a chanté aucun
  // de ses titres (un duo où il n'était qu'invité ne double personne).
  _patient(choices, cands, lastTable, lastApp, waitStart, serial, cooling = () => false, lastOwn = lastApp) {
    if (choices.length < 2) return choices;
    // Dernier passage de chaque choix (bonus reposés exclus) : sans passage
    // déjà chanté parmi les choix (premier tour), personne n'est doublé. Son
    // auteur, s'il n'a chanté aucun de ses titres, n'a pas de dernier passage
    // (un duo où il n'était qu'invité, 30 novembre 2026).
    // L'invitée reposée d'un bonus reposé est exclue avec lui : sinon le duo
    // d'un bonus attendait chaque fois que toutes les personnes arrivées
    // depuis le dernier passage de l'invitée aient chanté, se retrouvait en
    // fin de tour, et son passage suivant était serré juste après lui (deux
    // chansons d'écart, puis vingt).
    const rested = pid => lastApp(pid) <= serial - 2;
    const seenOf = new Map(choices.map(c => {
      let seen = 0;
      const owner = c.consumedIds[0];
      const carried = c.ids.length > 1 && this.personWeight(owner) > 1 + EPS && rested(owner);
      for (const pid of c.ids) {
        const last = pid === owner ? lastOwn(pid) : lastApp(pid);
        if ((this.personWeight(pid) <= 1 + EPS && !(carried && pid !== owner)) || !rested(pid)) seen = Math.max(seen, last);
      }
      return [c, seen];
    }));
    if ([...seenOf.values()].every(seen => !seen)) return choices;
    // Début d'attente de chaque personne protégée, trié une fois par passage.
    const waits = new Map();
    for (const c of cands) {
      for (const q of c.consumedIds) if (this.personWeight(q) >= 1 - EPS) waits.set(q, waitStart(q));
    }
    if (!waits.size) return choices;
    const sorted = [...waits.values()].sort((a, b) => a - b);
    const before = limit => { // nombre de débuts d'attente < limit
      let lo = 0, hi = sorted.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < limit) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const doubled = c => {
      const seen = seenOf.get(c);
      if (!seen) return 0;
      // Ses propres chanteurs ne comptent pas (l'invitée d'un duo garde son ticket).
      let own = 0;
      for (const pid of c.ids) if (waits.has(pid) && waits.get(pid) < seen) own++;
      return before(seen) - own;
    };
    const counts = new Map(choices.map(c => [c, doubled(c)]));
    if (Math.min(...counts.values()) === Math.max(...counts.values())) return choices;
    // Modes de rotation des tables : la patience ne choisit qu'entre les
    // passages des autres tables. Ceux de la table qui vient de chanter
    // restent pour la suite de _pick, où la règle des tables les écarte
    // comme avant ; un plan (ordre du bar, Timefold) peut encore les classer.
    const offTable = this.opts.tableRotation ? choices.filter(c => c.groups.every(g => !lastTable.has(g))) : [];
    // Un passage d'une autre table encore au répit serait écarté ensuite
    // (sauf par un plan, qui passe avant le répit) : la patience garde aussi
    // le meilleur de ceux qui peuvent partir, sinon la table qui vient de
    // chanter reprendrait le micro.
    const least = Math.min(...(offTable.length ? offTable : choices).map(c => counts.get(c)));
    const free = offTable.filter(c => !cooling(c));
    const leastFree = free.length ? Math.min(...free.map(c => counts.get(c))) : least;
    return choices.filter(c => (offTable.length && !offTable.includes(c)) || counts.get(c) === least ||
      (free.includes(c) && counts.get(c) === leastFree));
  }

  // Renvoie la prochaine chanson à envoyer, ou null. Ne touche qu'à
  // l'annonce : libérée si elle ne peut plus partir (titre reporté, duo
  // ouvert retenu, duo retenu par le report de son invitée, personne
  // partie). `stageFree` : rien ne joue ni n'est chargé dans KaraFun. Si plus
  // aucun autre passage ne peut partir, celui que montre la prévision part
  // quand même (« Pas prêt » ou titre passé faute de « Je suis là ») et
  // devient le prochain annoncé (releaseAloneDeferral) : la scène ne reste
  // pas vide alors que la file contient des titres. `sending` : seulement
  // l'envoi réel à KaraFun (server.js) ; un duo ouvert qui a des candidats
  // sans choix de son auteur y prend le meilleur de ceux qui peuvent chanter
  // avec lui à ce moment-là (_settleOpenCall), jamais à l'annonce du passage suivant
  // (reserveNext). `settledFor` : usage interne, réservation du passage dont
  // l'appel vient d'être rempli pour cet envoi (personne, heure, dette).
  select({ stageFree = false, sending = false, settledFor = null } = {}) {
    this._maybeRequestSolver();
    // Une annonce qui ne peut pas partir est libérée ; celle qu'un titre revenu
    // de KaraFun gardait derrière lui (`then`) la remplace, et se vérifie à son
    // tour (_passNext) : la tête et toutes celles qu'elle garde, plus le titre
    // retiré de KaraFun que la fin d'une priorité remet en tête (_backFirst).
    for (let k = 0, rounds = this._chainSize() + 1; this.reservedNext && k < rounds; k++) {
      const p = this.people.get(this.reservedNext.personId);
      const duet = p?.song?.duet;
      const guest = duet?.state === 'accepted' ? this.people.get(duet.partnerId) : null;
      if (this._reservationBlocked(this.reservedNext)) {
        // Priorité du bar sur un duo ouvert qui ne peut pas partir : seule
        // l'annonce est libérée. Le geste reste noté et annulable, et sa
        // ligne en tête de l'ordre fixé (« le bar garde tous ses gestes ») :
        // rejoint, le duo repasse en tête. Le bar l'apprend tel quel.
        if (this.reservedNext.byStaff && p && this._openHeld(p.song)) {
          this.note(`Priorité de ${p.name} en attente : en « Duos uniquement », son duo ouvert « ${p.song.title} » attend un volontaire hors de la file et repasse en tête dès que quelqu’un le rejoint`, 'staff');
        }
        this._passNext();
        continue;
      } else if (this.opts.requirePresence && !this.confirmedForTurn(
        guest ? [p.id, guest.id] : [p.id])) {
        // Le prochain annoncé attend sa confirmation. Envoyer C à sa place
        // ferait mentir l'annonce faite à B et à toute la salle.
        return null;
      }
      break;
    }
    // Un titre passé faute de présence laisse passer le suivant, un titre
    // reporté (« Pas prêt ») le nombre de chansons demandé (voir _forecast).
    const deferred = this._deferredOwners();
    const held = new Set([...this._presenceRetries(), ...deferred]);
    const blocked = deferred.length ? this._heldBy(deferred.map(pid => [pid, this.people.get(pid).deferral.ids || [pid]])) : null;
    const order = held.size ? this.Q.filter(pid => !held.has(pid)) : this.Q;
    // Duo formé d'office pour cet envoi (`settledFor`, réservation de son
    // passage) : il est repris comme une annonce, même quand une autre annonce
    // reste en place sans pouvoir partir (titre passé faute de « Je suis là »),
    // avec la dette du passage (`borrowable`). Relecture (passe 9) : sans
    // elle, le duo partait sans dette et son auteur rechantait avant ceux qui
    // attendaient.
    const reservation = settledFor && this.reservedNext?.personId !== settledFor.personId ? settledFor : this.reservedNext;
    const c = this._pick(order, this.lastGroup, false,
      this.roundGroups, this.roundPeople, this.tableServeCounts, this.duetCooldowns,
      null, reservation, null, false, null, null, blocked);
    if (!c && stageFree && held.size && this.releaseAloneDeferral()) return this.select({ stageFree, sending, settledFor });
    if (!c) return null;
    // Duo ouvert choisi pour l'envoi, avec des candidats : le meilleur
    // candidat le rejoint (_settleOpenCall) si la file prendrait ce duo
    // d'elle-même (_naturalDuo), comme quand son auteur choisit ce candidat
    // pendant la retenue (_duetOnAnnounced). Sur un passage que le bar garde
    // (_barKeeps), un candidat qui peut chanter tout de suite (_canJoinNow) et,
    // sur une ligne de l'ordre fixé qu'il n'a pas placée, qu'elle peut garder
    // (_guestEarly). Quand la file ne prendrait pas d'elle-même le solo de
    // l'auteur (_soloLeads : plan de l'annonce perdu ou changé depuis,
    // arrivée depuis, report), l'essai ne dit rien du candidat : il suffit
    // qu'il puisse chanter tout de suite sans passer devant le tour
    // (_canJoinNow, _guestEarly). Hors de l'essai, un candidat que retient le
    // « Pas prêt » d'un autre passage (_heldFor, `blocked`) n'est pris que sur
    // un passage annoncé que le bar garde, comme dans _pick.
    // Le duo part à la place du passage choisi : annoncé, il garde son
    // annonce (_becomePartner, `keepAnnounced`) ; scène libre, sans annonce,
    // il devient le passage annoncé. Un seul appel rempli par envoi
    // (`settledFor`) : la sélection refaite remplissait aussi l'appel de
    // chaque passage qu'elle rencontrait, même s'il ne partait pas
    // (relecture, passe 8, revue transversale). Relecture (passe 9) : un
    // candidat déjà passé dans le tour était pris et passait devant ceux qui
    // attendaient, alors que le choix de l'auteur repassait par les règles ;
    // dans une petite salle, l'espacement écartait tout le monde. Relecture
    // (passe 10) : avec « Je suis là » obligatoire, l'essai ne mettait en lice
    // que les personnes confirmées et prenait n'importe quel candidat ; un plan
    // perdu dans l'essai, ou une arrivée, faisait refuser tous les candidats.
    // Relecture (passe 11) : hors de l'essai, une candidate attendue par le
    // duo repoussé d'un autre titre était prise (ligne du bar envoyée sans
    // annonce, arrivée depuis l'annonce) et rechantait deux passages plus tard.
    if (sending && !settledFor && c.ids.length === 1 && c.song?.duet?.state === 'open') {
      const owner = this.people.get(c.ids[0]);
      const kept = this._barKeeps(owner);
      const trial = !kept && this._soloLeads(owner, order, blocked);
      let natural = null;
      const fits = trial ? p => !!(natural = this._naturalDuo(owner, c.song, p, order, blocked))
        : p => !this._heldFor(blocked, p.id, owner.id, kept ? this.reservedNext : null) && this._canJoinNow(p, c) &&
          (kept === 'head' || kept === 'anchor' || !this._guestEarly(owner, p, { newRound: !!c.roundResets }));
      if (owner?.song === c.song && this._settleOpenCall(owner, c.song, fits)) {
        // Dette du passage choisi : celle du duo essayé, sinon celle du solo.
        const debt = trial ? natural?.borrowable : c.borrowable;
        const settled = { personId: owner.id, reservedAt: Date.now(), ...(debt ? { borrowable: true } : {}) };
        if (!this.reservedNext) {
          this._carryPlanAcross(() => { this.reservedNext = { ...settled }; });
          this.version++;
        }
        return this.select({ stageFree, sending, settledFor: settled });
      }
    }
    const names = c.ids.map(pid => this.people.get(pid).name);
    // Passage choisi comme priorité du bar (`staffPick`) : _commit le note
    // parti ainsi (`staffSent`) même si le bar donne une autre priorité
    // pendant son envoi, tant que son geste reste noté (relecture, passe 14).
    // L'identifiant de ce geste, le dernier du bar sur cette ligne : un
    // déplacement plus ancien resté noté ne compte pas (relecture, passe 15).
    const staffPick = !!this.reservedNext?.byStaff && this.reservedNext.personId === c.ids[0] ?
      this.manualChanges.filter(change => change.personId === c.ids[0]).at(-1)?.id : undefined;
    // `departures` : dernier départ de table noté à ce choix. Une table partie
    // depuis ne revient ni dans le tour ni dans le cycle des premiers passages
    // par ce passage (_commit, _cycleAfterSend, prévision du titre en route),
    // même rouverte entre-temps avec le même numéro (_presentGroups). Gardé
    // avec la sélection dans la sauvegarde : une version plus ancienne
    // l'ignorerait, et le retour vers elle pendant une soirée est refusé
    // (FULL_RESTORE_SINCE, night-state.js).
    return { ...c, label: this.passageLabel(c.ids), names, ...(staffPick ? { staffPick } : {}),
      presenceConfirmed: this.opts.requirePresence && this.confirmedForTurn(c.ids),
      departures: this.departureSerial || 0 };
  }

  // L'annonce `reserved` ne peut pas partir, et select() la libère : sa
  // personne partie ou sans titre, « Pas prêt », duo ouvert retenu en « Duos
  // uniquement », invitée partie ou, hors priorité du bar, retenue par son
  // propre « Pas prêt ».
  _reservationBlocked(reserved) {
    const p = this.people.get(reserved?.personId);
    const duet = p?.song?.duet;
    const guest = duet?.state === 'accepted' ? this.people.get(duet.partnerId) : null;
    return !p || p.withdrawnAt || !p.song || this._isDeferred(p) || this._openHeld(p.song) ||
      this._announcedGuestHeld(reserved) || (duet?.state === 'accepted' && (!guest || guest.withdrawnAt));
  }

  // Scène libre et plus aucun autre passage possible (repli de select, et
  // demande « Je suis là » faite à un passage repoussé : skipAbsentIfDue de
  // server.js) : part le passage que la file montre en tête (_forecast, qui
  // libère d'abord un report au bout, puis un titre passé faute de « Je suis
  // là », puis un autre report). Ce qui le retient est levé : le report
  // « Pas prêt » de chacun de ses chanteurs, le sien comme celui de l'invitée
  // de son duo (elle chante maintenant, comme _commit le lèverait), et leur
  // titre passé faute de « Je suis là ». Il devient le prochain annoncé,
  // comme une annonce de reservePresenceNext. Sinon le serveur envoyait un
  // autre passage que celui annoncé, levait un report qui avait encore des
  // chansons à laisser passer (relecture, passe 8), laissait la personne
  // confirmée retenue par son titre passé, scène vide (relecture, passe 9),
  // ou levait le report d'une autre ligne, puis d'une autre, sans rien
  // envoyer (relecture, passe 10). Rend la personne annoncée, ou null si
  // rien ne retient ce passage. Malgré son nom, libère aussi un passage
  // retenu par son seul « Je suis là » manqué, sans aucun report : ne pas
  // lui remettre de garde sur les reports (relecture, passe 11).
  releaseAloneDeferral() {
    const head = this.presenceView().find(v => !v.future && v.song);
    const owner = head && this.people.get(head.ids[0]);
    if (!owner) return null;
    const deferred = this._isDeferred(owner);
    let lifted = false;
    for (const p of head.ids.map(pid => this.people.get(pid)).filter(Boolean)) {
      if (this._isDeferred(p)) { this._endDeferral(p, 'alone'); lifted = true; }
      if (p.presenceRetry) { p.presenceRetry = false; lifted = true; }
    }
    if (!lifted) return null;
    if (!this.reservedNext) this.reservedNext = { personId: owner.id, reservedAt: Date.now() };
    this.version++;
    const who = head.ids.map(pid => this.people.get(pid)?.name).filter(Boolean).join(' & ');
    this.note(deferred ? `Personne d’autre ne peut chanter : le passage repoussé ${/^[aeiouyàâéèêëîïôûùh]/i.test(who) ? 'd’' : 'de '}${who} part maintenant` :
      `Personne d’autre ne peut chanter : ${who} ${head.ids.length > 1 ? 'passent' : 'passe'} maintenant`, 'skip');
    return owner;
  }

  // Le solo de `owner` est-il le passage que la file prendrait d'elle-même
  // (select), dans les conditions de _naturalDuo ? Sinon l'annonce le garde
  // ici malgré un plan perdu ou changé depuis, une arrivée depuis ou un
  // report, et l'essai d'un duo ne dirait rien de son candidat.
  _soloLeads(owner, order, blocked) {
    const c = this._pick(order, this.lastGroup, false, this.roundGroups, this.roundPeople, this.tableServeCounts,
      this.duetCooldowns, null, null, null, true, null, null, blocked);
    return c?.ids[0] === owner.id;
  }

  // Duo d'office de `owner` avec le candidat `partner` (select) : il part
  // seulement si la file le choisirait d'elle-même, sans annonce (_pick, avec
  // l'ordre et les reports de cette sélection) : ni tour, ni espacement, ni
  // table contournés. Présence comptée comme pour l'annonce (presenceView) :
  // tous ceux qui attendent sont en lice, confirmés ou non. Plan adopté
  // (Timefold, ordre du bar) : celui du solo, que le duo d'essai ferait perdre
  // en changeant l'empreinte. Essai sur le titre, défait aussitôt. Rend le
  // passage choisi (sa dette, `borrowable`), sinon null.
  _naturalDuo(owner, song, partner, order, blocked) {
    const sim = { roundUse: this.roundUse, roundApps: this.roundApps, history: this.recentGroups,
      serial: this.appearanceSerial, ranks: this._activePlanRanks() };
    const open = song.duet;
    song.duet = { partnerId: partner.id, state: 'accepted' };
    try {
      const c = this._pick(order, this.lastGroup, false, this.roundGroups, this.roundPeople, this.tableServeCounts,
        this.duetCooldowns, null, null, null, true, null, sim, blocked);
      return c?.ids[0] === owner.id && c.ids.includes(partner.id) ? c : null;
    } finally {
      song.duet = open;
    }
  }

  // Le serveur appelle ceci dès qu'il annonce le chanteur suivant pendant la
  // chanson en cours. Les nouvelles tables et changements de rotation ne le
  // déplacent plus. Un départ ou une intervention du bar peuvent le libérer.
  reserveNext() {
    const selected = this.select();
    if (!selected) return null;
    if (!this.reservedNext || this.reservedNext.personId !== selected.ids[0]) {
      this._carryPlanAcross(() => {
        this.reservedNext = { personId: selected.ids[0], reservedAt: Date.now(),
          ...(selected.borrowable ? { borrowable: true } : {}) };
      });
      this.version++;
    }
    return selected;
  }

  // Annonce faite par la file (pas par le bar) d'un duo dont l'invitée a son
  // propre « Pas prêt » en cours : ce report la retient (_heldFor), le duo ne
  // part pas. Comme pour un titre reporté, select() et reservePresenceNext
  // libèrent l'annonce. Sinon les téléphones annonçaient ce duo, et la
  // demande « Je suis là » lui allait, pendant que d'autres partaient
  // (relecture, passes 7 et 8). `reserved` : une autre annonce, celle d'avant
  // un geste du bar qu'une annulation recalculée rendrait (_undoRebased).
  _announcedGuestHeld(reserved = this.reservedNext) {
    if (!reserved || reserved.byStaff) return false;
    const duet = this.people.get(reserved.personId)?.song?.duet;
    const guest = duet?.state === 'accepted' ? this.people.get(duet.partnerId) : null;
    return !!guest && this._unready(guest);
  }

  // « Pas prêt » en cours de `p` sur son propre titre. Le report d'un titre
  // retiré de KaraFun pour une priorité du bar (`afterPriority`, en attente
  // de sa priorité ou en simple report) n'en est pas un pour sa personne
  // (deferralFor) : il ne retient pas l'annonce d'un autre passage où elle
  // chante (_announcedGuestHeld, _heldFor). Sinon un titre revenu de KaraFun
  // en tête dont elle est l'invitée perdait sa place (contre-relecture de la
  // passe 26). Ses autres lignes, elles, attendent toujours que ce titre
  // passe, comme pour un « Pas prêt ».
  _unready(p) {
    return this._isDeferred(p) && !p.deferral.afterPriority;
  }

  // Réserve le premier titre réellement prêt hors confirmation de présence.
  // Les tickets sans chanson ne figurent pas ici ; un titre dont l'invitation
  // de duo attend encore sa réponse, si. Une réservation existante reste
  // stable tant que son titre existe.
  reservePresenceNext(excludeIds = [], provisional = null) {
    // Priorité du bar pour quelqu'un encore sur scène (titre précédent, ou
    // invitée d'un duo) : elle tient, la personne passe juste après.
    const staff = this.reservedNext?.byStaff ? this.people.get(this.reservedNext.personId) : null;
    if (staff && excludeIds.includes(staff.id) && !staff.withdrawnAt && staff.song && !this._isDeferred(staff)) return null;
    if (this._announcedGuestHeld()) this._passNext();
    // Un titre reporté (« Pas prêt ») n'est pas annoncé avant la fin de son
    // report, ni un duo dont l'invitée a le sien (sauf priorité du bar, que
    // _heldFor ne retient pas) : libérée ci-dessus, son annonce revenait
    // aussitôt, nouvelle à chaque balayage (plan Timefold perdu, prévision
    // recalculée ; relecture, passe 9).
    const candidates = () => {
      const staffLine = this.reservedNext?.byStaff ? this.reservedNext.personId : null;
      return this.presenceView(excludeIds, provisional)
        .filter(v => !v.future && !this._isDeferred(this.people.get(v.ids[0])) &&
          (v.ids[0] === staffLine || !v.ids.slice(1).some(pid => this._unready(this.people.get(pid)))));
    };
    const visible = candidates();
    const kept = visible.find(v => v.ids[0] === this.reservedNext?.personId);
    if (kept) return kept;
    // Annonce qui ne peut pas être faite : celle qu'un titre revenu de KaraFun
    // gardait derrière lui (`then`) prend sa place (_passNext), annoncée au
    // balayage suivant si elle peut l'être.
    if (this.reservedNext) this._passNext();
    if (this.reservedNext) return candidates().find(v => v.ids[0] === this.reservedNext.personId) || null;
    const first = visible[0];
    if (!first) return null;
    this._carryPlanAcross(() => {
      this.reservedNext = { personId: first.ids[0], reservedAt: Date.now(), ...(first.borrowable ? { borrowable: true } : {}) };
      const p = this.people.get(first.ids[0]);
      if (p) p.presenceRetry = false;
    });
    this.version++;
    return first;
  }

  releaseNext() {
    if (this.reservedNext) {
      this.reservedNext = null;
      this.version++;
    }
  }

  // Cycle des premiers passages une fois le passage `sel` parti vers KaraFun :
  // celui noté à son choix (_pick, `firstCycle`). S'il se fermait à ce choix
  // (`cycleClosing`), une table arrivée depuis (titre choisi avant l'accusé de
  // KaraFun, début d'attente après `pickedAt`, sur la même horloge) le
  // rejoint encore, comme une arrivée ordinaire : il reste ouvert pour son
  // premier passage. Règle de l'accusé (_commit), que la prévision applique
  // aussi au passage en cours d'envoi (_forecast, `provisional`) : sinon la
  // table arrivée s'affichait derrière le cycle suivant jusqu'à l'accusé, puis
  // passait devant sans que la file change (relecture, passe 6). Sans les
  // tables parties depuis ce choix (`departures`, select) : leur départ les a
  // sorties du cycle (Scheduler#_drop), et l'accusé, même celui d'un titre
  // lancé malgré son retrait, ne les y remet pas, rouvertes ou non avec le
  // même numéro (leurs nouvelles tablées y passaient pour déjà passées).
  // Sélection d'une ancienne sauvegarde, sans ce numéro : seules les tables
  // présentes. null : sélection sans cycle noté.
  _cycleAfterSend(sel) {
    if (!Array.isArray(sel?.firstCycle)) return null;
    const closing = !sel.firstCycle.length && Array.isArray(sel.cycleClosing) && Number.isFinite(sel.pickedAt) ?
      new Set(sel.cycleClosing) : null;
    const arrived = closing && [...this.people.values()].some(p => !p.withdrawnAt && p.song &&
      !sel.ids.includes(p.id) && !((p.sung || 0) + (this.opts.guestIsTurn === true ? p.duetGuestCount || 0 : 0)) && !closing.has(p.group) &&
      (p.readySince || 0) > sel.pickedAt);
    return this._presentGroups(arrived ? [...closing] : [...sel.firstCycle], sel.departures);
  }

  // Simule les titres suivants sans consommer les vrais tickets. Une personne
  // reste dans le cercle tant que sa liste contient un autre titre ; seul
  // `select()` peut envoyer son titre courant à KaraFun.
  _forecast(predict, excludeIds = [], provisional = null, ignorePresence = false, options = {}) {
    const excluded = new Set(excludeIds);
    const pendingIds = new Set(provisional ? (provisional.consumedIds || provisional.ids) : []);
    const lists = new Map(), positions = new Map(), songs = new Map(), remaining = [];
    for (const pid of this.Q) {
      if (excluded.has(pid) && !pendingIds.has(pid)) continue;
      const p = this.people.get(pid);
      if (!p || p.withdrawnAt) continue;
      const list = this.songsOf(p);
      if (predict && !list.length) list.push(null); // ticket sans titre, utile à la prévision personnelle
      const start = pendingIds.has(pid) ? 1 : 0;
      if (start >= list.length) continue;
      lists.set(pid, list); positions.set(pid, start); songs.set(pid, list[start]);
      remaining.push(pid);
    }
    const ranks = 'ranks' in options ? options.ranks : this._activePlanRanks();
    let last = this.lastGroup;
    const round = new Set(this.roundGroups);
    const roundPeople = new Set(this.roundPeople);
    const roundUse = new Map(this.roundUse);
    const roundApps = new Map(this.roundApps);
    const roundOwed = new Set(this.roundOwed);
    const firstCycle = new Set(this.firstCycle);
    const history = this.recentGroups.slice(-HISTORY_LIMIT);
    const served = new Map(this.tableServeCounts);
    const cooldowns = new Map(this.duetCooldowns);
    // Titres déjà chantés : un duo où l'on est invité n'en est pas un (_pick).
    const guestIsTurn = this.opts.guestIsTurn === true;
    const appearances = new Map([...this.people.values()].map(p => [p.id, (p.sung || 0) + (guestIsTurn ? p.duetGuestCount || 0 : 0)]));
    const recentTurns = new Map([...this.people.values()].map(p =>
      [p.id, p.lastAppearanceTurn || 0]));
    // Passages prévus où chacun chante un de ses titres (son auteur), pour
    // l'heure des premiers passages de suite (_pick, firstRunOwners).
    const ownTurns = new Map();
    let appearanceTurn = this.appearanceSerial;
    const cache = {}; // valeurs fixes pendant toute la prévision (voir _groupWeights)
    const slots = [];
    // `cycle` : cycle des premiers passages après `c`. Pour le passage en
    // cours d'envoi, celui que l'accusé gardera (_cycleAfterSend) ; un
    // passage simulé plus loin n'a pas d'envoi pendant lequel une table
    // arrive, son cycle noté vaut tel quel.
    const apply = (c, cycle = c.firstCycle) => {
      const resets = c.roundResets ?? (c.newPersonRound ? 1 : 0);
      for (let k = 0; k < resets; k++) this._resetRound(roundPeople, roundUse, roundApps);
      if (resets) { roundOwed.clear(); (c.owed || []).forEach(pid => roundOwed.add(pid)); }
      if (c.newGroupRound) round.clear();
      if (Array.isArray(cycle)) { firstCycle.clear(); cycle.forEach(group => firstCycle.add(group)); }
      c.ids.forEach(pid => this._useRound(roundPeople, roundUse, pid, !!c.borrowedIds?.includes(pid)));
      c.ids.forEach(pid => roundApps.set(pid, (roundApps.get(pid) || 0) + 1));
      c.ids.forEach(pid => roundOwed.delete(pid));
      const groups = c.groups || [c.group];
      groups.forEach(g => { round.add(g); served.set(g, (served.get(g) || 0) + 1); });
      history.push(groups);
      this._advanceCooldowns(cooldowns, c);
      (guestIsTurn ? c.ids : c.consumedIds || c.ids).forEach(pid => appearances.set(pid, (appearances.get(pid) || 0) + 1));
      appearanceTurn++;
      c.ids.forEach(pid => recentTurns.set(pid, appearanceTurn));
      (c.consumedIds || c.ids).forEach(pid => ownTurns.set(pid, appearanceTurn));
      last = groups;
    };
    if (provisional) apply(provisional, this._cycleAfterSend(provisional));
    let reservation = this.reservedNext && !pendingIds.has(this.reservedNext.personId) ?
      this.reservedNext : null;
    // L'annonce gardée derrière un titre revenu de KaraFun (`then`,
    // _backFirst) le suit, comme _commit la rend à son envoi : juste après le
    // passage en route s'il est ce titre, sinon juste après sa place prévue.
    // `free` : reports déjà libérés par la prévision (titre retiré de KaraFun
    // placé derrière sa priorité, ci-dessous).
    // `spent` : personnes que la prévision a fait chanter, dont _commit aura
    // terminé les gestes (_unpinManual, _unpinSingers) : leur priorité gardée
    // dans la chaîne ne tient plus.
    const free = new Set(), spent = new Set();
    // Ordre fixé par le bar tel que _commit le laissera : chaque passage prévu
    // en sort (_unpinManual), et une ligne placée qui part avant des lignes
    // fixées devant elle (personne sautée faute de « Je suis là », annoncée
    // juste après le prochain passage) les rend au calcul (_trimManualOrder).
    // Sinon la file les montrait encore à leur place fixée, et l'envoi les
    // faisait passer derrière une nouvelle table (relecture, passe 22).
    const anchors = new Set(this.manualChanges.map(change => change.personId));
    const manual = { order: this.manualOrder, active: this.manualOrderActive };
    const unpin = ids => {
      for (const pid of ids) {
        const anchored = anchors.delete(pid);
        if (!anchored && !manual.order.includes(pid)) continue;
        let order = manual.order.filter(other => other !== pid);
        if (anchored) {
          let lastAnchor = -1;
          order.forEach((other, k) => { if (anchors.has(other)) lastAnchor = k; });
          order = order.slice(0, lastAnchor + 1);
        }
        manual.order = order;
        manual.active = manual.active && order.length > 0;
      }
    };
    // Annonce gardée dans la chaîne qui ne peut pas suivre le passage `ids`
    // (l'un de ses chanteurs y chante), comme _dropBehind (_dropKind) : un
    // titre retiré de KaraFun attend en simple report, annoncé dès le passage
    // suivant (`waitsAfter`, retenu par after() une fois l'annonce de ce
    // passage faite, comme _commit) ; une personne encore sautée faute de « Je
    // suis là » attend de nouveau un passage devant elle (passe 26).
    const waitsAfter = [];
    const dropHold = (link, onReport) => {
      const pid = link.personId;
      if (!remaining.includes(pid) || holds.has(pid)) return;
      const kind = this._dropKind(link, free, spent);
      if (kind === 'presence') holds.set(pid, { left: 1, presence: true, ids: [pid] });
      else if (kind === 'report') onReport(pid);
    };
    const behindOf = (reserved, ids) => {
      if (!reserved?.then || ids[0] !== reserved.personId) return null;
      for (let link = reserved.then; link && !this._behindStands(link, ids, free, spent); link = link.then) {
        dropHold(link, pid => waitsAfter.push(pid));
      }
      return this._nextBehind(reserved.then, ids, { drop: false, free, spent });
    };
    // Un titre passé faute de « Je suis là » laisse passer le passage suivant,
    // un titre reporté (« Pas prêt ») le nombre de chansons demandé, puis il
    // devient le prochain annoncé (comme _commit le fait réellement). Les
    // titres passés faute de présence sont libérés d'abord, puis les reports,
    // chacun dans l'ordre de la file.
    const holds = new Map();
    for (const pid of this._presenceRetries()) {
      if (remaining.includes(pid) && !pendingIds.has(pid)) holds.set(pid, { left: 1, presence: true, ids: [pid] });
    }
    for (const pid of this._deferredOwners()) {
      if (!remaining.includes(pid) || pendingIds.has(pid) || holds.has(pid)) continue;
      const d = this.people.get(pid).deferral;
      holds.set(pid, { left: d.remaining, presence: false, ids: d.ids || [pid], first: !!d.afterPriority,
        ...(d.afterPriority ? { forId: d.forId, forAt: d.forAt } : {}) });
    }
    const passed = ids => { for (const [pid, hold] of holds) if (!ids.includes(pid)) hold.left--; };
    // Personne sautée dont l'annonce serait aussitôt libérée (l'invitée de son
    // duo encore retenue par son propre report, comme _reservationBlocked), ou
    // dont la ligne chante dans le passage `sang` : _commit ne l'annonce pas.
    const retryBlocked = (pid, sang = []) => {
      const p = this.people.get(pid);
      const duet = p?.song?.duet;
      const guest = duet?.state === 'accepted' ? this.people.get(duet.partnerId) : null;
      const guestHold = guest ? holds.get(guest.id) : null;
      return !p?.song || this._openHeld(p.song) || (duet?.state === 'accepted' && (!guest || guest.withdrawnAt)) ||
        (!!guestHold && !guestHold.presence && !guestHold.first) || this._lineOf(pid).some(other => sang.includes(other));
    };
    // Comme _commit : le titre retiré de KaraFun pour une priorité passe
    // avant un « Pas prêt » arrivé au bout de son report au même passage, et
    // un report n'est pas annoncé juste après un passage où chante l'une de
    // ses personnes (`sang` : chanteurs du passage prévu).
    const release = (any = false, sang = []) => {
      for (const [presence, first] of [[true, false], [false, true], [false, false]]) {
        for (const pid of this.Q) {
          const hold = holds.get(pid);
          if (hold && hold.presence === presence && (presence || hold.first === first) &&
              (any || (hold.left <= 0 && (presence ? !retryBlocked(pid, sang) : !hold.ids.some(other => sang.includes(other)))))) {
            holds.delete(pid);
            return { personId: pid };
          }
        }
      }
      return null;
    };
    const blockedNow = () => this._heldBy([...holds].filter(([, hold]) => !hold.presence).map(([pid, hold]) => [pid, hold.ids]));
    // Comme _commit : après la priorité du bar `prev` qu'il attend, le titre
    // retiré de KaraFun pour elle passe devant les annonces qu'elle gardait
    // (`then`) ; un titre passé faute de « Je suis là » arrivé au bout de son
    // attente passe d'abord, le titre retiré juste derrière lui.
    const waitingFor = (prev, ids) => {
      if (!prev?.byStaff || prev.personId !== ids[0]) return null;
      for (const [pid, hold] of holds) {
        if (hold.first && hold.forId === prev.personId && hold.forAt === prev.reservedAt &&
            !hold.ids.some(other => ids.includes(other))) return pid;
      }
      return null;
    };
    const presenceDue = (sang = []) => {
      for (const pid of this.Q) {
        const hold = holds.get(pid);
        if (hold?.presence && hold.left <= 0 && !retryBlocked(pid, sang)) { holds.delete(pid); return pid; }
      }
      return null;
    };
    // Annonce après le passage `ids`, l'annonce d'avant étant `prev`. Le
    // titre retiré pour la priorité `prev`, qu'il attende en report (`title`)
    // ou en maillon de la chaîne (`pulled`, une priorité donnée depuis), passe
    // juste après une personne sautée arrivée au bout de son attente (_commit).
    const after = (prev, ids) => {
      ids.forEach(pid => spent.add(pid));
      const title = holds.size ? waitingFor(prev, ids) : null;
      let next = title ? null : behindOf(prev, ids);
      const pulledNext = !!next?.pulled && !!prev?.byStaff && next.forId === prev.personId && next.forAt === prev.reservedAt;
      if (holds.size) {
        ids.forEach(pid => holds.delete(pid));
        passed(ids);
        if (title) {
          holds.delete(title);
          free.add(title);
          // Maillon du titre retiré (`pulled`), comme _commit le fait (_pulledLink).
          const kept = { personId: title, pulled: true, ...(prev.then ? { then: prev.then } : {}) };
          const retry = presenceDue(ids);
          if (retry) free.add(retry);
          next = retry ? { personId: retry, then: kept } : kept;
        } else if (pulledNext) {
          const retry = presenceDue(ids);
          if (retry) {
            free.add(retry);
            const rest = this._pruneBehind(next, link => link.personId === retry);
            next = rest ? { personId: retry, then: rest } : { personId: retry };
          }
        }
        if (!next) next = release(false, ids);
      }
      // Une annonce gardée dont la personne vient de chanter tombe (_commit).
      if (next?.then) {
        const rest = this._pruneBehind(next.then, link => ids.includes(link.personId));
        next = rest ? { ...next, then: rest } : (({ then, ...head }) => head)(next);
      }
      // Titre retiré qui ne peut pas suivre ce passage : son simple report
      // naît après l'annonce de ce passage, comme dans _commit (_dropBehind,
      // après la règle des personnes sautées) ; il compte dès le suivant.
      for (const pid of waitsAfter.splice(0)) {
        if (!holds.has(pid)) holds.set(pid, { left: 0, presence: false, ids: this._lineOf(pid), first: true });
      }
      return next;
    };
    if (provisional) {
      unpin(provisional.consumedIds || provisional.ids.slice(0, 1));
      if (!reservation) reservation = after(this.reservedNext, provisional.ids);
      else {
        // Annonce donnée pendant l'envoi (priorité du bar) : comme _commit à
        // l'accusé, les personnes du passage en route ont chanté, leurs
        // annonces gardées dans la chaîne tombent. Sinon la file montrée
        // pendant l'envoi n'était pas celle de l'accusé (relecture, passe 20).
        provisional.ids.forEach(pid => spent.add(pid));
        // Comme _commit à l'accusé : une annonce faite pendant l'envoi dont la
        // ligne chante dans ce passage n'est pas la prochaine (hors priorité du
        // bar), ni celles d'après qui ne peuvent pas le suivre ; une personne
        // sautée attend de nouveau un passage, un titre retiré (ou revenu de
        // KaraFun en tête) attend en simple report (_dropKind).
        if (!reservation.byStaff && this._lineOf(reservation.personId).some(pid => provisional.ids.includes(pid))) {
          const stale = [reservation];
          let next = reservation.then || null;
          while (next && !this._behindStands(next, provisional.ids, free, spent)) { stale.push(next); next = next.then || null; }
          reservation = next ? { ...next } : null;
          for (const link of stale) {
            dropHold(link, pid => holds.set(pid, { left: 0, presence: false, ids: this._lineOf(pid), first: true }));
          }
        }
        if (reservation?.then) {
          const rest = this._pruneBehind(reservation.then, link => provisional.ids.includes(link.personId));
          reservation = rest ? { ...reservation, then: rest } : (({ then, ...head }) => head)(reservation);
        }
        if (holds.size) { // comme après un passage prévu, ci-dessous
          provisional.ids.forEach(pid => holds.delete(pid));
          passed(provisional.ids);
          // Plus d'annonce : comme _commit, une personne sautée ou un report
          // arrivé au bout devient la prochaine.
          if (!reservation) reservation = release(false, provisional.ids);
        }
      }
    }
    // Comme select et reservePresenceNext (_announcedGuestHeld, _passNext) :
    // une annonce de la file dont l'invitée du duo a son propre « Pas prêt »
    // en cours ne part pas ; celle qu'elle gardait derrière elle prend sa
    // place, si elle le peut, et celles d'avant qui ne le peuvent pas tombent
    // (_dropBehind). Sinon la file perdait toute la chaîne, qu'elle montrait
    // plus loin que l'envoi (contre-relecture de la passe 26). Pour l'annonce
    // de départ comme pour chaque annonce promue après un passage prévu (le
    // titre retiré qui suit sa priorité, une annonce gardée), select le fait
    // à chaque envoi (relecture, passe 27).
    const guestHeld = reserved => {
      if (!reserved || reserved.byStaff) return false;
      const duet = this.people.get(reserved.personId)?.song?.duet;
      const hold = duet?.state === 'accepted' ? holds.get(duet.partnerId) : null;
      return !!hold && !hold.presence && !hold.first;
    };
    const releaseHeld = (reserved, sang) => {
      for (let k = 0, rounds = this._chainSize() + 2; guestHeld(reserved) && k < rounds; k++) {
        for (let link = reserved.then; link && !this._behindStands(link, sang, free, spent); link = link.then) {
          dropHold(link, pid => holds.set(pid, { left: 0, presence: false, ids: this._lineOf(pid), first: true }));
        }
        reserved = this._nextBehind(reserved.then || null, sang, { drop: false, free, spent });
      }
      return reserved;
    };
    reservation = releaseHeld(reservation, provisional ? provisional.ids : this._justSang());
    while (remaining.length) {
      const order = holds.size ? remaining.filter(pid => !holds.has(pid)) : remaining;
      let c = order.length ? this._pick(order, last, predict, round, roundPeople, served,
        cooldowns, songs, reservation, appearances, ignorePresence, recentTurns,
        { roundUse, roundApps, roundOwed, firstCycle, history, serial: appearanceTurn, ranks, cache, manual, ownTurns }, blockedNow()) : null;
      if (!c && holds.size) {
        // Plus aucun autre passage possible : le titre retenu revient tout de
        // suite. Au premier passage, comme l'annonce (reservePresenceNext
        // n'annonce pas un titre reporté, mais une personne sautée faute de
        // « Je suis là », si sa ligne n'est pas retenue) ; jamais un report
        // juste après un passage où chante l'une de ses personnes, s'il y en a
        // un autre. Sinon la file montrait en tête le titre en simple report,
        // et l'envoi en faisait partir un autre (contre-relecture de la
        // passe 26).
        const sang = slots.length ? slots[slots.length - 1].ids : provisional ? provisional.ids : this._justSang();
        let first = null;
        if (!slots.length) {
          const pid = this.Q.find(q => holds.get(q)?.presence && !retryBlocked(q, sang));
          if (pid) { holds.delete(pid); first = { personId: pid }; }
        }
        reservation = first || release(false, sang) || release() || release(true);
        continue;
      }
      if (!c) break;
      // Monter sur scène (en invité d'un duo) efface un « Je suis là » manqué
      // et, comme _commit, le report de son propre titre (passage annoncé ou
      // priorité du bar qui ne l'attendait pas, _heldFor).
      reservation = releaseHeld(after(reservation, c.ids), c.ids);
      unpin(c.consumedIds);
      slots.push({ ...c, entryId: c.song?.entryId || null, future: positions.get(c.ids[0]) > 0 });
      for (const pid of c.consumedIds) {
        const k = remaining.indexOf(pid);
        if (k < 0) continue;
        remaining.splice(k, 1);
        const next = positions.get(pid) + 1;
        positions.set(pid, next);
        if (next < lists.get(pid).length) {
          songs.set(pid, lists.get(pid)[next]);
          remaining.push(pid); // alterner aussi les chanteurs d'une même table
        } else songs.delete(pid);
      }
      apply(c);
    }
    if (predict) for (const pid of remaining) slots.push({ ids: [pid], group: (this.people.get(pid) || {}).group });
    return slots;
  }

  // Ordre de tous les passages futurs, avec les titres suivants des listes.
  predict() { this._maybeRequestSolver(); return this._forecast(true); }

  // Uniquement les passages qui disposent déjà d'une chanson. Les tickets
  // sans titre conservent leur place interne, sans créer un faux rang public.
  // Chaque téléphone relit la file toutes les 4 s : la prévision d'un état est
  // calculée une fois, puis resservie (nouveau tableau, passages partagés à ne
  // pas modifier) à toutes les lectures, tant que rien ne change. Elle est
  // oubliée à chaque écriture de `version`, quand le plan adopté ou un réglage
  // lu change, et à l'heure où un report « Pas prêt » ou une confirmation
  // « Je suis là » prend fin (_viewExpiry). L'empreinte de la file relevée
  // avec elle (optimiseur disponible ou plan adopté) vaut aussi tant qu'elle
  // est juste : la resérialiser à chaque lecture coûtait plus que la lecture.
  readyView(excludeIds = [], provisional = null, ignorePresence = false) {
    const now = Date.now();
    const key = this._viewKey(excludeIds, provisional, ignorePresence);
    const kept = this._viewFresh(this._views.get(key), now);
    const fingerprint = kept?.fingerprint ?? (this._solverWatching() ? this.solverContextFingerprint() : null);
    this._maybeRequestSolver(fingerprint);
    // Une demande à l'optimiseur écrit `version` : la prévision est oubliée.
    if (kept && this._viewFresh(this._views.get(key), now) === kept) {
      kept.fingerprint = fingerprint;
      return kept.view.slice();
    }
    const plan = this.solverPlan;
    const until = this._viewExpiry(now);
    const view = this._readyView(excludeIds, provisional, ignorePresence);
    if (this._views.size >= VIEW_CACHE_MAX) this._views.clear();
    this._views.set(key, { view, at: now, until, plan, planFingerprint: plan?.fingerprint, ranks: plan?.ranks, fingerprint });
    return view.slice();
  }

  // Prévision gardée encore juste pour le plan adopté et l'heure `now`, sinon null.
  _viewFresh(kept, now) {
    const plan = this.solverPlan;
    return kept && kept.plan === plan && kept.planFingerprint === plan?.fingerprint && kept.ranks === plan?.ranks &&
      now >= kept.at && now < kept.until ? kept : null;
  }

  // Toute écriture de `version` oublie les prévisions gardées, même quand le
  // serveur la remet à sa valeur d'avant (sauvegarde impossible) : une même
  // valeur ne sert jamais la prévision d'un autre état.
  get version() { return this._version; }
  set version(value) {
    this._version = value;
    this._views?.clear();
  }

  // Ce qui change une prévision sans passer par `version` : ses arguments
  // (passages exclus, sélection en cours d'envoi, cycle qu'elle ferme compris :
  // _cycleAfterSend) et les réglages qu'elle lit.
  _viewKey(excludeIds, provisional, ignorePresence) {
    const o = this.opts;
    const sel = provisional && [provisional.ids, provisional.consumedIds, provisional.groups, provisional.group,
      provisional.kind, provisional.roundResets, provisional.newPersonRound, provisional.newGroupRound, provisional.owed,
      provisional.borrowedIds, provisional.firstCycle, provisional.cycleClosing, provisional.pickedAt, provisional.departures];
    return JSON.stringify([[...excludeIds], sel, !!ignorePresence, o.requirePresence, o.cap, o.tableRotation,
      o.weightedTables, o.interleaveArrivals, o.firstRunMax, o.guestIsTurn, o.roundAppearanceCap, o.spacingSongs,
      this._duoOnly(), o.waitLine, o.lineHeadStartMin, o.lineTableTurn, o.lineFirstFirst]);
  }

  // Heure où une prévision cesse d'être juste sans aucune action : fin du
  // report « Pas prêt » (_isDeferred) ou de la confirmation « Je suis là »
  // (_confirmedRecently) la plus proche.
  _viewExpiry(now) {
    let until = Infinity;
    for (const p of this.people.values()) {
      const deferredUntil = Number(p.deferral?.until);
      if (deferredUntil > now) until = Math.min(until, deferredUntil);
      if (p.confirmedAt && now - p.confirmedAt < CONFIRM_MS) until = Math.min(until, Number(p.confirmedAt) + CONFIRM_MS);
    }
    return until;
  }

  // Calcul complet de readyView, sans prévision gardée.
  _readyView(excludeIds, provisional, ignorePresence) {
    const qIndex = new Map(this.Q.map((pid, i) => [pid, i]));
    const out = [];
    for (const c of this._forecast(false, excludeIds, provisional, ignorePresence)) {
      const owner = this.people.get(c.ids[0]);
      if (!owner) continue;
      out.push({ ids: c.ids, song: c.song, entryId: c.entryId, future: c.future, kind: c.kind, ...(c.borrowable ? { borrowable: true } : {}),
        groups: c.groups, name: c.ids.map(pid => this.people.get(pid)?.name).filter(Boolean).join(' & '),
        // Nom du passage (écran KaraFun, téléphones) et tables seules (page du
        // bar) : jamais le nom d'un groupe individuel comme « En solo ».
        label: this.passageLabel(c.ids), table: this.passageTables(c.ids).join(' + '),
        tableId: owner.tableId, qi: qIndex.get(owner.id),
        over: owner.over, cap: this.opts.cap, confirmed: !!this._confirmedRecently(owner) });
    }
    return out;
  }

  presenceView(excludeIds = [], provisional = null) {
    return this.readyView(excludeIds, provisional, true);
  }
}

module.exports = SchedulerRotation;
