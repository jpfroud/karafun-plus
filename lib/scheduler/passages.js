'use strict';
// Planificateur, partie passages : crédits de tour, retour d’un titre non chanté, envoi (commit) et scène.
// Méthodes de Scheduler (scheduler.js), recopiées sur sa classe au
// chargement : elles partagent ses états (this) comme si elles y étaient écrites.
const { PLAYED_LIMIT, HISTORY_LIMIT, id } = require('./common');

// Fins de passage gardées (Scheduler#stageEnds) : bien plus qu'une soirée.
const STAGE_ENDS_LIMIT = 200;

// Déplacement de table (plan du 8 novembre, C1, « Historique des groupes ») :
// champs de l'ordonnanceur qui portent des groupes, que _regroupState
// réécrit, sous les mêmes noms dans un état de reçu (_turnCreditState).
// Garde : test/table-move.test.js range chaque champ d'un ordonnanceur neuf
// ici ou dans sa liste « sans groupe ».
const REGROUPED_FIELDS = Object.freeze(['lastGroup', 'roundGroups', 'firstCycle', 'recentGroups',
  'tableServeCounts', 'groupDepartures', 'departureSerial']);
// Clés d'un reçu que _movePlan réécrit avec les mêmes étapes, par objet :
// la sélection, son reçu, la fiche d'un duo noté au bar. Une ligne `people`
// d'un état ne porte aucun groupe ; un état suit REGROUPED_FIELDS.
const REGROUPED_RECEIPT_KEYS = Object.freeze({
  sel: Object.freeze(['group', 'groups', 'firstCycle', 'cycleClosing', 'turnCredit', 'staffDuo']),
  turnCredit: Object.freeze(['before', 'after']),
  staffDuo: Object.freeze(['creditBefore', 'inFlight']),
  row: Object.freeze([]),
});

// Une étape appliquée à une liste de groupes, sans doublon et dans l'ordre :
// B prend la place de A (`rename`, A disparaît si B y était déjà), N se place
// juste après A (`copy`), N disparaît (`forget`) ; `close` retire A, seulement
// des listes du tour et du cycle des premiers passages (`closable`).
function regroupList(list, step, closable = false) {
  if (!Array.isArray(list)) return list;
  const out = [];
  const put = group => { if (!out.includes(group)) out.push(group); };
  for (const group of list) {
    if ((step.op === 'forget' || (closable && step.op === 'close')) && group === step.group) continue;
    if (step.op === 'rename' && group === step.from) { put(step.to); continue; }
    put(group);
    if (step.op === 'copy' && group === step.from) put(step.to);
  }
  return out;
}

// Paires [groupe, valeur] : `rename` additionne (un duo entre A et B compte
// deux fois, ce compteur ne pèse sur aucun choix), `copy` donne à N la valeur
// de A, juste après lui, `forget` retire N.
function regroupPairs(pairs, step) {
  if (!Array.isArray(pairs)) return pairs;
  const out = [];
  const at = group => out.findIndex(pair => Array.isArray(pair) && pair[0] === group);
  for (const pair of pairs) {
    if (!Array.isArray(pair)) { out.push(pair); continue; }
    const [group, value] = pair;
    if (step.op === 'forget' && group === step.group) continue;
    const name = step.op === 'rename' && group === step.from ? step.to : group;
    const k = at(name);
    if (k >= 0) out[k] = [name, (Number(out[k][1]) || 0) + (Number(value) || 0)];
    else out.push([name, value]);
    if (step.op === 'copy' && group === step.from) {
      const n = at(step.to);
      if (n >= 0) out[n] = [step.to, value]; else out.push([step.to, value]);
    }
  }
  return out;
}

function regroupLast(value, step) {
  if (value == null) return value;
  const list = regroupList(Array.isArray(value) ? value : [value], step);
  return list.length ? list : null;
}

class SchedulerPassages {
  // Étapes d'un déplacement de table (C1) appliquées à un état, celui de
  // l'ordonnanceur sous la forme d'un reçu (des tableaux) ou un état de reçu
  // (_turnCreditState) : { op: 'forget', group }, { op: 'rename', from, to },
  // { op: 'copy', from, to }, { op: 'close', group }. Pure : rend un nouvel
  // état, avec les seules clés de l'entrée. `rename` et `close` notent le
  // départ de A (groupDepartures, departureSerial), là où l'état les porte.
  _regroupState(state, steps) {
    if (!state || typeof state !== 'object') return state;
    const out = { ...state };
    for (const step of Array.isArray(steps) ? steps : []) {
      if ('lastGroup' in out) out.lastGroup = regroupLast(out.lastGroup, step);
      for (const key of ['roundGroups', 'firstCycle']) {
        if (Array.isArray(out[key])) out[key] = regroupList(out[key], step, true);
      }
      if (Array.isArray(out.recentGroups)) {
        out.recentGroups = out.recentGroups.map(groups => regroupList(groups, step))
          .filter(groups => !Array.isArray(groups) || groups.length > 0);
      }
      if (Array.isArray(out.tableServeCounts) && step.op !== 'close') out.tableServeCounts = regroupPairs(out.tableServeCounts, step);
      if (Array.isArray(out.groupDepartures)) {
        if (step.op === 'forget') out.groupDepartures = out.groupDepartures.filter(pair => !Array.isArray(pair) || pair[0] !== step.group);
        else if (step.op === 'rename' || step.op === 'close') {
          const gone = step.op === 'rename' ? step.from : step.group;
          const serial = (Number.isSafeInteger(out.departureSerial) ? out.departureSerial : 0) + 1;
          if ('departureSerial' in out) out.departureSerial = serial;
          const k = out.groupDepartures.findIndex(pair => Array.isArray(pair) && pair[0] === gone);
          out.groupDepartures = k >= 0 ? out.groupDepartures.map((pair, i) => i === k ? [gone, serial] : pair) :
            [...out.groupDepartures, [gone, serial]];
        }
      }
    }
    return out;
  }

  // Groupes d'une sélection après les étapes (C1, « Reçus ») : `group`,
  // `groups` (sans doublon), `firstCycle` et `cycleClosing`. Pure : rend
  // seulement les clés présentes.
  _regroupSel(sel, steps) {
    const out = {};
    if (!sel || typeof sel !== 'object') return out;
    let group = sel.group;
    const lists = {};
    for (const key of ['groups', 'firstCycle', 'cycleClosing']) if (Array.isArray(sel[key])) lists[key] = sel[key];
    for (const step of Array.isArray(steps) ? steps : []) {
      if (step.op === 'forget' && group === step.group) group = null;
      if (step.op === 'rename' && group === step.from) group = step.to;
      for (const key of Object.keys(lists)) lists[key] = regroupList(lists[key], step);
    }
    if ('group' in sel) out.group = group;
    Object.assign(out, lists);
    return out;
  }

  _advanceCooldowns(cooldowns, passage) {
    for (const [pid, n] of cooldowns) {
      if (n <= 1) cooldowns.delete(pid);
      else cooldowns.set(pid, n - 1);
    }
    if (passage.kind === 'duo' && passage.ids[1]) cooldowns.set(passage.ids[1], 2);
  }

  // KaraFun confirme l'ajout avant que la chanson commence. Ce crédit sert à
  // prévoir la suite, mais doit pouvoir être annulé si le titre disparaît
  // sans jamais passer sur scène. Il voyage avec la sélection sauvegardée.
  _turnCreditState(sel) {
    return {
      appearanceSerial: this.appearanceSerial,
      lastGroup: Array.isArray(this.lastGroup) ? [...this.lastGroup] : this.lastGroup,
      roundPeople: [...this.roundPeople], roundGroups: [...this.roundGroups],
      roundUse: [...this.roundUse], roundApps: [...this.roundApps], roundOwed: [...this.roundOwed],
      firstCycle: [...this.firstCycle], departures: this.departureSerial || 0,
      recentGroups: this.recentGroups.map(groups => [...groups]),
      tableServeCounts: [...this.tableServeCounts], duetCooldowns: [...this.duetCooldowns],
      qIndex: this.Q.indexOf(sel.ids[0]),
      people: sel.ids.map(pid => this._creditRow(pid)),
    };
  }

  _creditRow(pid) {
    const p = this.people.get(pid);
    return p ? { id: pid, sung: p.sung || 0, duetGuestCount: p.duetGuestCount || 0,
      lastAppearanceTurn: p.lastAppearanceTurn || 0, lastSungAt: p.lastSungAt || 0,
      waitingSince: p.waitingSince || 0, confirmedAt: p.confirmedAt || 0,
      over: p.over || 0, held: p.held || 0, readySerial: p.readySerial || 0,
      readySince: p.readySince ?? null, firstAskedAt: p.firstAskedAt || 0,
      placeTurn: this._linePlaceTurn(p) } : { id: pid };
  }

  // Le bar note l'invité d'un duo après l'envoi du titre à KaraFun : son
  // passage rejoint le reçu du titre, pour disparaître avec lui si KaraFun
  // retire ce titre sans qu'il ait été chanté.
  _addPartnerCredit(credit, partnerId, row, serialBefore) {
    const { before, after } = credit;
    if (!after || !Array.isArray(before?.people) || !Array.isArray(after.people) ||
        before.people.some(old => old.id === partnerId)) return;
    before.people.push(row);
    after.people.push(this._creditRow(partnerId));
    const put = (list, value) => {
      const map = new Map(list);
      if (value === undefined) map.delete(partnerId); else map.set(partnerId, value);
      return [...map];
    };
    if (Array.isArray(after.roundApps)) after.roundApps = put(after.roundApps, this.roundApps.get(partnerId));
    if (Array.isArray(after.duetCooldowns)) after.duetCooldowns = put(after.duetCooldowns, this.duetCooldowns.get(partnerId));
    if (Array.isArray(after.roundPeople) && !after.roundPeople.includes(partnerId)) after.roundPeople.push(partnerId);
    if (Array.isArray(after.roundOwed)) after.roundOwed = after.roundOwed.filter(pid => pid !== partnerId);
    if (after.appearanceSerial === serialBefore) after.appearanceSerial = this.appearanceSerial;
  }

  // Duo improvisé noté pendant qu'un autre passage de l'invité attend dans
  // KaraFun : le reçu de ce passage intègre le duo, avant comme après son
  // envoi. Si KaraFun retire ce titre sans qu'il soit chanté, l'annulation
  // rend l'état d'avant son envoi, duo compris : l'invité reste compté dans
  // le tour et attend ses deux chansons, au lieu de repasser en tête.
  _keepGuestCredit(credit, guestId, serialBump = 0) {
    const guest = this.people.get(guestId);
    const { before, after } = credit;
    if (!guest || !before || !after) return;
    for (const state of [before, after]) {
      if (Array.isArray(state.roundPeople) && !state.roundPeople.includes(guestId)) state.roundPeople.push(guestId);
      if (Array.isArray(state.roundOwed)) state.roundOwed = state.roundOwed.filter(pid => pid !== guestId);
      if (Array.isArray(state.duetCooldowns)) {
        const cooldowns = new Map(state.duetCooldowns);
        cooldowns.set(guestId, this.duetCooldowns.get(guestId));
        state.duetCooldowns = [...cooldowns];
      }
      if (serialBump > 0 && Number.isFinite(state.appearanceSerial)) state.appearanceSerial += serialBump;
      const row = Array.isArray(state.people) && state.people.find(item => item.id === guestId);
      if (row) {
        row.duetGuestCount = (row.duetGuestCount || 0) + 1;
        row.lastAppearanceTurn = Math.max(row.lastAppearanceTurn || 0, guest.lastAppearanceTurn || 0);
      }
    }
    const apps = state => {
      if (!Array.isArray(state.roundApps)) return;
      const counts = new Map(state.roundApps);
      counts.set(guestId, (counts.get(guestId) || 0) + 1);
      state.roundApps = [...counts];
    };
    apps(before); apps(after);
    // Le reçu « après » suit l'état actuel de l'invité, duo compris.
    const afterRow = Array.isArray(after.people) && after.people.find(item => item.id === guestId);
    if (afterRow) afterRow.lastAppearanceTurn = guest.lastAppearanceTurn || afterRow.lastAppearanceTurn;
  }

  // Tables où quelqu'un reste inscrit. Une table partie (_drop) quitte le tour
  // et le cycle des premiers passages ; un reçu noté avant son départ ne l'y
  // remet pas, même rouverte avec le même numéro depuis (`since` : numéro du
  // dernier départ noté par le reçu, _turnCreditState). Sinon sa nouvelle
  // tablée passait pour déjà servie (relecture, passes 3 et 12). Un reçu
  // d'une ancienne sauvegarde, sans ce numéro : seules les tables présentes.
  _presentGroups(groups, since = null) {
    const present = new Set([...this.people.values()].map(p => p.group));
    const leftAfter = group => Number.isSafeInteger(since) && (this.groupDepartures?.get(group) || 0) > since;
    return (Array.isArray(groups) ? groups : []).filter(group => present.has(group) && !leftAfter(group));
  }

  rollbackUnplayed(sel, { requeue = false } = {}) {
    const credit = sel?.turnCredit;
    if (credit?.rolledBack) return false;
    // Tour de ce passage, s'il était encore attendu sur scène (_waitSerial).
    const sentTurn = this._passageTurn(sel);
    // Le titre passé faute de présence était annoncé après ce passage, qui
    // n'a finalement pas été chanté : sans confirmation entre-temps, il
    // attend de nouveau qu'un autre passage chante devant lui.
    // Une priorité du bar (byStaff) n'est jamais libérée ici : donnée depuis
    // l'envoi de ce passage, elle a pris la place de l'annonce qu'il avait
    // faite, et ce passage a pu sortir de KaraFun pour elle (yieldToPriority).
    // Les annonces gardées derrière elle (le titre retiré de KaraFun pour la
    // priorité de ce passage, _commit) avancent à sa place (relecture, passe 19).
    const retry = sel?.presenceRetryOf && this.people.get(sel.presenceRetryOf);
    if (retry && this.reservedNext?.personId === retry.id && !this.reservedNext.byStaff && !this._confirmedRecently(retry) &&
        retry.song && retry.presenceEntryId === retry.song.entryId) {
      const behind = this.reservedNext.then;
      this.releaseNext();
      if (behind) this.reservedNext = { ...behind };
      retry.presenceRetry = true;
    }
    // Le bar a agi depuis l'envoi sur une ligne où chante l'une des personnes
    // de ce report (_singsOnLine : la sienne, ou le duo dont elle est
    // l'invitée) : priorité en cours, ou geste noté après ce passage
    // (`serial` du geste à partir de son tour). Il l'a placée lui-même, le
    // report ne revient pas. Sinon le titre retiré de KaraFun pour sa
    // priorité, celui dont l'envoi avait levé son « Pas prêt », repartait le
    // premier (relecture) ; et le report de l'invitée d'un duo mis en
    // priorité retenait ce duo (relecture, passe 6).
    const placed = (line, ids) => ids.some(pid => this._singsOnLine(line, pid));
    const actedOn = ids => (!!this.reservedNext?.byStaff && placed(this.reservedNext.personId, ids)) ||
      (sentTurn > 0 && this.manualChanges.some(change => placed(change.personId, ids) &&
        Number.isSafeInteger(change.serial) && change.serial >= sentTurn));
    // Les reports (« Pas prêt ») rapprochés par ce passage reprennent leur
    // compte, sauf si la personne a changé son report entre-temps : « Je suis
    // prêt » (report effacé) ou « Encore une chanson » (total changé).
    for (const row of Array.isArray(sel?.deferralUndo) ? sel.deferralUndo : []) {
      const p = this.people.get(row?.pid);
      const old = row?.deferral;
      if (!p || !old || p.withdrawnAt || !p.song || p.song.entryId !== old.entryId) continue;
      const clearedByThis = sel.deferralReleasedTo === p.id || sel.ids.includes(p.id);
      const untouched = p.deferral ? (p.deferral.entryId === old.entryId && p.deferral.total === old.total &&
        p.deferral.remaining === Math.max(0, old.remaining - 1)) : clearedByThis;
      // Personnes du report remis : celles d'avant et l'invitée qui a rejoint
      // le duo depuis (_restoreDeferral).
      const duet = p.song.duet?.state === 'accepted' ? [p.song.duet.partnerId] : [];
      // Report d'un chanteur de ce passage, parti comme priorité du bar
      // (_commit, `staffSent`) : le bar l'avait placé lui-même malgré ce
      // report, qui ne revient pas. Sinon le duo retiré de KaraFun pour une
      // autre priorité revenait retenu par le « Pas prêt » de son invitée, et
      // passait en dernier au lieu de juste après (relecture, passe 13).
      if (sel.staffSent && sel.ids.includes(p.id)) continue;
      // Titre retiré de KaraFun pour la priorité que ce passage était : elle a
      // pris fin à son envoi, son report n'aurait plus de priorité à
      // attendre. Il reste annoncé, ou suit dans la chaîne la personne sautée
      // annoncée à sa place (maillon `pulled`, _commit), ou attend en simple
      // report s'il ne pouvait pas la suivre (passe 20). Sinon une nouvelle
      // table passait devant ce titre, chargé avant elle (relecture, passe 18).
      if (old.afterPriority && sel.ids.includes(old.forId)) continue;
      if (!untouched || actedOn([p.id, ...(Array.isArray(old.ids) ? old.ids : []), ...duet])) continue;
      if (sel.deferralReleasedTo === p.id && this.reservedNext?.personId === p.id && !this.reservedNext.byStaff) this.releaseNext();
      // Seul le compte revient : les chanteurs du passage reporté ont pu
      // changer depuis (invitation acceptée, invitée retirée du duo). Report
      // levé par ce passage : ceux qui chantent maintenant le titre, l'invitée
      // acceptée pendant qu'il était levé comprise, sans celle d'un duo défait
      // depuis (_restoreDeferral).
      this._restoreDeferral(p, { ...old, ...(Array.isArray(p.deferral?.ids) ? { ids: [...p.deferral.ids] } : {}) });
    }
    if (sel) { delete sel.deferralUndo; delete sel.deferralReleasedTo; }
    const before = credit?.before, after = credit?.after;
    if (before && after && Array.isArray(before.people) && Array.isArray(after.people)) {
      // `placeTurn` : le repère de sa place dans la file d'attente (line.js)
      // revient avec le passage annulé ; un reçu d'avant ce champ le laisse.
      const fields = ['sung', 'duetGuestCount', 'lastAppearanceTurn', 'lastSungAt',
        'waitingSince', 'over', 'held', 'firstAskedAt'];
      for (const old of before.people) {
        const p = this.people.get(old.id);
        const newer = after.people.find(row => row.id === old.id);
        if (!p || !newer) continue;
        for (const field of fields) {
          // Une correction faite depuis le chargement prévaut ; ne revenir que
          // sur une valeur qui est encore exactement celle de ce chargement.
          if ((p[field] || 0) === (newer[field] || 0)) p[field] = old[field] || 0;
        }
        if (Number.isSafeInteger(old.placeTurn) && p.placeTurn === newer.placeTurn) p.placeTurn = old.placeTurn;
      }
      const globals = ['appearanceSerial', 'lastGroup', 'roundPeople', 'roundGroups',
        'tableServeCounts', 'duetCooldowns', 'roundUse', 'roundApps', 'roundOwed', 'firstCycle', 'recentGroups']
        .filter(field => field in after);
      const current = this._turnCreditState(sel);
      const matches = globals.every(field => JSON.stringify(current[field]) === JSON.stringify(after[field]));
      if (matches) {
        // Le tour et le cycle d'avant ce passage, sans les tables parties depuis.
        this.appearanceSerial = before.appearanceSerial;
        this.lastGroup = before.lastGroup;
        this.roundPeople = new Set(before.roundPeople);
        this.roundGroups = new Set(this._presentGroups(before.roundGroups, before.departures));
        this.tableServeCounts = new Map(before.tableServeCounts);
        this.duetCooldowns = new Map(before.duetCooldowns);
        if (before.roundUse) this.roundUse = new Map(before.roundUse);
        if (before.roundApps) this.roundApps = new Map(before.roundApps);
        if (before.roundOwed) this.roundOwed = new Set(before.roundOwed);
        if (before.firstCycle) this.firstCycle = new Set(this._presentGroups(before.firstCycle, before.departures));
        if (before.recentGroups) this.recentGroups = before.recentGroups.map(groups => [...groups]);
      } else {
        // Le passage n'a pas eu lieu : il ne compte plus dans le partage des tables.
        const groups = JSON.stringify(sel.groups || [sel.group]);
        for (let i = this.recentGroups.length - 1; i >= 0; i--) {
          if (JSON.stringify(this.recentGroups[i]) === groups) { this.recentGroups.splice(i, 1); break; }
        }
        // Ce passage n'a pas eu lieu : il ne compte plus dans le plafond du tour.
        if (after.roundApps) {
          const counted = new Map(after.roundApps);
          for (const pid of sel.ids) {
            const now = this.roundApps.get(pid) || 0;
            if (!now || now !== (counted.get(pid) || 0)) continue;
            if (now > 1) this.roundApps.set(pid, now - 1);
            else this.roundApps.delete(pid);
          }
        }
        // Une personne privée de passage au tour précédent le redevient.
        if (before.roundOwed && after.roundOwed && !sel.newPersonRound) {
          const wasOwed = new Set(before.roundOwed), stillOwed = new Set(after.roundOwed);
          for (const pid of sel.ids) {
            if (wasOwed.has(pid) && !stillOwed.has(pid) && this.people.has(pid)) this.roundOwed.add(pid);
          }
        }
        if (before.roundUse && after.roundUse) {
          const oldUse = new Map(before.roundUse), newUse = new Map(after.roundUse);
          for (const pid of sel.ids) {
            if ((this.roundUse.get(pid) || 0) !== (newUse.get(pid) || 0)) continue;
            if (oldUse.has(pid)) this.roundUse.set(pid, oldUse.get(pid));
            else this.roundUse.delete(pid);
          }
        }
        // Une autre intervention du bar a changé l'état entre-temps. Retirer
        // seulement le crédit de ce passage, sans effacer cette intervention.
        if (this.appearanceSerial === after.appearanceSerial) {
          this.appearanceSerial = before.appearanceSerial;
        }
        const beforePeople = new Set(before.roundPeople);
        if (!sel.newPersonRound) for (const pid of sel.ids) {
          if (!beforePeople.has(pid)) this.roundPeople.delete(pid);
        }
        const beforeGroups = new Set(before.roundGroups);
        if (!sel.newGroupRound) for (const group of (sel.groups || [sel.group])) {
          if (!beforeGroups.has(group)) this.roundGroups.delete(group);
        }
        const servedBefore = new Map(before.tableServeCounts);
        for (const group of (sel.groups || [sel.group])) {
          const old = servedBefore.get(group) || 0;
          const now = this.tableServeCounts.get(group) || 0;
          if (now > old) this.tableServeCounts.set(group, now - 1);
        }
        if (JSON.stringify(this.lastGroup) === JSON.stringify(after.lastGroup)) {
          this.lastGroup = before.lastGroup;
        }
        // Cycle des premiers passages : rendu tel qu'avant ce passage s'il n'a
        // pas bougé depuis (un autre passage l'a peut-être fait avancer), sans
        // les tables parties depuis. Une table partie depuis le quitte
        // (_drop) sans le faire avancer : la comparaison se fait sans elle.
        // Sinon le départ d'une table déjà passée gardait servie la table de
        // ce titre, qui ressortait derrière les demandes suivantes
        // (relecture, passe 13).
        if (Array.isArray(before.firstCycle) && Array.isArray(after.firstCycle) &&
            JSON.stringify([...this.firstCycle]) === JSON.stringify(this._presentGroups(after.firstCycle, before.departures))) {
          this.firstCycle = new Set(this._presentGroups(before.firstCycle, before.departures));
        }
        const oldCooldowns = new Map(before.duetCooldowns);
        const afterCooldowns = new Map(after.duetCooldowns);
        for (const pid of new Set([...oldCooldowns.keys(), ...afterCooldowns.keys()])) {
          if ((this.duetCooldowns.get(pid) || 0) !== (afterCooldowns.get(pid) || 0)) continue;
          if (oldCooldowns.has(pid)) this.duetCooldowns.set(pid, oldCooldowns.get(pid));
          else this.duetCooldowns.delete(pid);
        }
      }
      // Début d'attente (patience et anti-série de _pick) : ce passage n'a pas
      // eu lieu, la personne dont le titre est parti attend depuis avant lui,
      // même si elle a choisi un autre titre entre-temps (pas l'invitée d'un
      // duo, dont le titre n'est pas parti) ; et personne n'attend depuis un
      // passage qui n'existe plus. Son heure (`readySince`, ordre d'ajout des
      // premiers passages) revient avec lui ; un reçu d'avant ce champ la garde.
      const consumed = new Set(sel.consumedIds || sel.ids.slice(0, 1));
      for (const old of before.people) {
        if (!consumed.has(old.id)) continue;
        const p = this.people.get(old.id);
        if (p && Number.isFinite(old.readySerial) && (p.readySerial || 0) > old.readySerial) p.readySerial = old.readySerial;
        if (p && Number.isFinite(old.readySince) && (p.readySince || 0) > old.readySince) p.readySince = old.readySince;
      }
      // Un titre retiré pendant l'envoi de ce passage reste un échange.
      for (const p of this.people.values()) {
        if ((p.readySerial || 0) > this.appearanceSerial) p.readySerial = this.appearanceSerial;
        if (p.emptiedAt > this.appearanceSerial) p.emptiedAt = this.appearanceSerial;
      }
      // Le titre de ce passage n'a pas été chanté : en choisir un autre avant
      // le prochain passage est un échange, l'attente continue (chooseSong).
      // Seul le titre du passage compte, pas l'invitée d'un duo.
      for (const pid of consumed) {
        const p = this.people.get(pid);
        if (p && !p.withdrawnAt && !this.songsOf(p).length && this.Q.includes(p.id) && p.emptiedAt === undefined) {
          p.emptiedAt = this.appearanceSerial;
        }
      }
      // Un titre retiré juste avant ce passage aussi, si le compteur revient
      // où il était (aucun autre passage depuis).
      if (this.appearanceSerial === before.appearanceSerial) {
        for (const [pid, at] of Array.isArray(credit.emptied) ? credit.emptied : []) {
          const p = this.people.get(pid);
          if (p && !p.withdrawnAt && !this.songsOf(p).length && p.emptiedAt === undefined && Number.isInteger(at)) {
            p.emptiedAt = Math.min(at, this.appearanceSerial);
          }
        }
      }
      if (requeue) {
        const owner = this.people.get(sel.ids[0]);
        if (owner && !owner.withdrawnAt && before.qIndex >= 0 && this.Q.includes(owner.id)) {
          this._removeFromQ(owner.id);
          this.Q.splice(Math.min(before.qIndex, this.Q.length), 0, owner.id);
        }
      }
      credit.rolledBack = true;
    } else {
      // Compatibilité avec une soirée sauvegardée avant l'ajout de ce reçu.
      for (const pid of (sel.consumedIds || sel.ids)) {
        const p = this.people.get(pid);
        if (p) p.sung = Math.max(0, (p.sung || 0) - 1);
      }
      if (sel.kind === 'duo' && sel.ids[1]) {
        const guest = this.people.get(sel.ids[1]);
        if (guest) guest.duetGuestCount = Math.max(0, (guest.duetGuestCount || 0) - 1);
        this.duetCooldowns.delete(sel.ids[1]);
      }
    }
    // Titre revenu de KaraFun en tête, mis en simple report à l'accusé parce
    // que l'invitée de son duo chantait dans ce passage (_commit,
    // `staleBack`) : elle n'a finalement pas chanté, il reprend la tête
    // (_backFirst, maintenant que ce passage ne compte plus) avec son état
    // d'avant. S'il ne le peut pas, le simple report reste.
    this._plainBack(sel?.staleBack);
    if (sel) { delete sel.staleBack; delete sel.waitedFor; delete sel.dueHeld; }
    // Geste du bar terminé à l'envoi de ce passage (_endPlaced, invitée d'un
    // duo parti vers KaraFun) : elle n'a finalement pas chanté, il revient.
    if (sel?.placedUndo) {
      this._restorePlaced(sel.placedUndo);
      delete sel.placedUndo;
    }
    // Titre retiré de KaraFun sorti de la chaîne à l'accusé parce que sa
    // personne chantait en invitée dans ce passage (`ownBack`) : elle n'a
    // finalement pas chanté, il retrouve sa place (_ownBack).
    this._ownBack(sel);
    // Duo dont l'auteur est parti (marqué parti, table partie), retiré de
    // KaraFun sans être chanté : il ne chante plus à sa place. Les lignes que
    // _guestJoined avait sorties de l'ordre fixé pour lui (`unpinned`), celle
    // de l'invitée comprise, reviennent comme au même départ avant l'envoi
    // (_removeDuetsForPerson, _guestLeft), une fois son passage et les gestes
    // terminés à son envoi rendus. Rendu à cette personne partie (absent à
    // l'appel : restore de server.js), le titre n'a plus ce reçu. Un duo qui
    // revient dans la liste de son auteur présent (putBackFirst) le garde ;
    // passé dans KaraFun, qui ne le renvoie pas, il les rend aussi (sync de
    // server.js). Sinon l'invitée, gardée devant un geste, passait derrière
    // lui (relecture, passe 7).
    const author = this.people.get(sel.ids[0]);
    if (!author || author.withdrawnAt) this._guestLeft(sel.song?.duet);
    // Passage qui n'aura pas lieu : il n'est plus attendu sur scène.
    if (this.unstartedTurn && (this.unstartedTurn === sentTurn || this.unstartedTurn > this.appearanceSerial)) this.unstartedTurn = 0;
    this.version++;
    return true;
  }

  // Titre retiré de KaraFun mis en simple report à l'accusé parce que
  // l'invitée de son duo chantait dans ce passage (`row` : `staleBack`, tête
  // revenue de KaraFun périmée ; `waitedFor`, titre qui attendait la priorité
  // partante) : ce passage ne compte plus pour elle, il reprend la tête
  // (_backFirst, `cutoff`) avec son état d'avant (`prior`). S'il ne le peut
  // pas, ou s'il a changé depuis, le simple report reste.
  _plainBack(row) {
    const p = row && typeof row === 'object' ? this.people.get(row.pid) : null;
    const report = p?.deferral;
    if (!report?.afterPriority || typeof report.forId === 'string' || !p.song || report.entryId !== p.song.entryId ||
        p.withdrawnAt || this._inChain(p.id)) return false;
    const prior = row.prior && typeof row.prior === 'object' && row.prior.entryId === report.entryId ? { ...row.prior } : null;
    p.deferral = prior;
    if (this._backFirst(p, report.entryId, { cutoff: Number.isFinite(row.cutoff) ? row.cutoff : null })) { this.version++; return true; }
    p.deferral = report;
    return false;
  }

  // L'invitée `gid` quitte le duo `sel` déjà chargé et compté (leaveSentDuet) :
  // les décisions de l'accusé prises parce qu'elle chantait dans ce passage
  // sont revues, comme si elle l'avait quitté avant l'envoi. Le titre retiré
  // mis en simple report pour elle reprend la tête (_plainBack) ; son propre
  // titre retiré sorti de la chaîne retrouve sa place (_ownBack) ; personne
  // n'étant annoncé, le report arrivé au bout qu'elle retenait l'est. Sinon une
  // nouvelle table passait devant eux (relecture, passe 27).
  _guestLeftSent(sel, gid, { own = true } = {}) {
    const free = p => !!p && !(p.deferral?.ids || this._lineOf(p.id)).some(pid => sel.ids.includes(pid));
    for (const key of ['staleBack', 'waitedFor']) {
      const row = sel[key];
      if (row && typeof row === 'object' && free(this.people.get(row.pid))) { this._plainBack(row); delete sel[key]; }
    }
    if (own) this._ownBack(sel, gid);
    if (this.reservedNext || !Array.isArray(sel.dueHeld)) return;
    const due = sel.dueHeld.map(pid => this.people.get(pid)).filter(p => p?.deferral && this._isDeferred(p) &&
      p.deferral.remaining <= 0 && free(p));
    const ready = due.find(p => p.deferral.afterPriority) || due[0];
    if (!ready) return;
    sel.dueHeld = sel.dueHeld.filter(pid => pid !== ready.id);
    if (!sel.dueHeld.length) delete sel.dueHeld;
    const pulled = !!ready.deferral.afterPriority;
    this._endDeferral(ready, 'released');
    this.reservedNext = { personId: ready.id, reservedAt: Date.now(), ...(pulled ? { pulled: true } : {}) };
    sel.deferralReleasedTo = ready.id;
    this.version++;
  }

  // Appelé quand la chanson a bien été ajoutée dans KaraFun. Le plan en cours
  // (Timefold ou ordre manuel) reste valable : ce passage était prévu.
  commit(sel) { return this._carryPlanAcross(() => this._commit(sel)); }

  _commit(sel) {
    const now = Date.now();
    const [first, second] = sel.ids;
    // Ceux qui étaient devant sans être prêts faute de confirmation : on compte, et au 2e raté on recule de 3
    if (this.opts.requirePresence) {
      // `sel.at` compte dans la file sans les titres retenus : la place réelle
      // du chanteur dans Q dit qui était devant lui. Un passage reporté
      // (« Pas prêt ») n'est pas une absence, ni un duo ouvert qui attend un
      // volontaire en « Duos uniquement » : il ne pouvait pas partir.
      const ownerAt = this.Q.indexOf(first);
      const limit = ownerAt >= 0 ? ownerAt : sel.at;
      const deferred = this._deferredPeople();
      for (let i = 0; i < limit && i < this.Q.length; i++) {
        const q = this.people.get(this.Q[i]);
        if (q && q.song && !deferred.has(q.id) && !this._openHeld(q.song) && !this._isPresenceRetry(q) && !this._confirmedRecently(q) && !sel.ids.includes(q.id)) {
          q.held++;
          if (q.held >= 2) {
            const k = this.Q.indexOf(q.id);
            this.Q.splice(k, 1);
            this.Q.splice(Math.min(this.Q.length, k + 3), 0, q.id);
            q.held = 0;
            this.note(`${q.name} n'a pas confirmé sa présence : recule de 3 places`);
          }
        }
      }
    }
    const creditBefore = this._turnCreditState(sel);
    for (const pid of (sel.consumedIds || sel.ids)) {
      const p = this.people.get(pid);
      // L'inscription peut avoir été retirée pendant l'aller-retour vers KaraFun.
      if (!p || p.withdrawnAt) continue;
      this._removeFromQ(pid);
      this.Q.push(pid);
      // Heure de la demande de son premier titre, avant la suivante
      // (rotation.js#_pick : seules les arrivées comptent dans une suite de
      // premiers passages, relecture du 2 décembre 2026).
      if (!(p.sung > 0)) p.firstAskedAt = Number.isFinite(p.readySince) ? p.readySince : 0;
      p.over = 0; p.held = 0; p.sung++; p.lastSungAt = now; p.confirmedAt = 0;
      p.waitingSince = now + 2 * this.avgSlotSec() * 1000; // provisoire : son attente commence à la fin de sa chanson
    }
    const owner = this.people.get(first);
    const partner = second ? this.people.get(second) : null;
    // Le choix peut avoir changé pendant l'aller-retour réseau. On ne consomme
    // que l'entrée effectivement confirmée par KaraFun.
    if (owner) {
      // Titre de la liste effectivement parti (la sélection peut être une
      // copie relue après un redémarrage).
      const sent = owner.song && (owner.song.entryId ? owner.song.entryId === sel.song.entryId : owner.song === sel.song) ?
        owner.song : null;
      if (sent) owner.song = (owner.backlog || []).shift() || null;
      // Demandes de duo sans réponse : le titre part sans les attendre.
      const missed = this._closeJoinRequests(owner, sel.song, 'sent');
      // Invitation ou duo ouvert sans réponse : le titre est parti en solo, la
      // demande expire (candidatures closes comprises, `missed`). Titre
      // remplacé ou retiré pendant l'envoi : l'invitée a déjà appris
      // l'annulation du duo (_songsGone), rien n'expire ni n'est prévenu.
      if (!second) {
        if (sent) { this._expireInvite(owner, sent); this._expireOpenDuet(owner, sent, missed); }
        if (['pending', 'open'].includes(sel.song.duet?.state)) delete sel.song.duet;
      }
    }
    this._refreshDuetViews();
    const resets = sel.roundResets ?? (sel.newPersonRound ? 1 : 0);
    for (let k = 0; k < resets; k++) this._resetRound(this.roundPeople, this.roundUse, this.roundApps);
    if (resets) this.roundOwed = new Set((sel.owed || []).filter(pid => this.people.has(pid)));
    if (sel.newGroupRound) this.roundGroups.clear();
    // Cycle des premiers passages après ce passage (_pick) : celui noté à son
    // choix, resté ouvert pour une table arrivée pendant l'envoi. Une seule
    // règle, que la prévision applique aussi au passage en cours d'envoi
    // (_cycleAfterSend).
    const cycle = this._cycleAfterSend(sel);
    if (cycle) this.firstCycle = new Set(cycle);
    const roundCharged = [];
    sel.ids.forEach(pid => {
      this.roundOwed.delete(pid);
      if (!this.people.has(pid)) return;
      const charged = this._useRound(this.roundPeople, this.roundUse, pid, !!sel.borrowedIds?.includes(pid));
      if (charged) roundCharged.push([pid, charged]);
      this.roundApps.set(pid, (this.roundApps.get(pid) || 0) + 1);
    });
    // Une table partie depuis le choix de ce passage (`departures`, select :
    // titre lancé malgré son retrait, accusé arrivé après son départ) ne
    // revient pas dans le tour, dont son départ l'a sortie (Scheduler#_drop),
    // rouverte ou non avec le même numéro, avant ou après l'accusé. Le tour ne
    // décide que du début du tour suivant (`newGroupRound`, _pick) : la
    // prévision du titre en route (_forecast) n'a rien à en retirer. Le partage
    // des tables et la dernière table gardent ce passage, comme leur
    // historique garde les tables parties.
    const present = new Set(this._presentGroups(sel.groups || [sel.group], sel.departures));
    (sel.groups || [sel.group]).forEach(g => {
      if (present.has(g)) this.roundGroups.add(g);
      this.tableServeCounts.set(g, (this.tableServeCounts.get(g) || 0) + 1);
    });
    // Un titre dont la table a été oubliée par un déplacement (C1, `forget` :
    // « Nouvelle table » au numéro d'une table partie) ne compte plus pour
    // aucun groupe : jamais d'entrée vide, que Timefold ignorerait.
    const sentGroups = (sel.groups || [sel.group]).filter(group => group != null);
    if (sentGroups.length) {
      this.recentGroups.push([...sentGroups]);
      if (this.recentGroups.length > HISTORY_LIMIT) this.recentGroups.splice(0, this.recentGroups.length - HISTORY_LIMIT);
      this.lastGroup = sentGroups;
    }
    this._advanceCooldowns(this.duetCooldowns, sel);
    if (sel.kind === 'duo' && partner) partner.duetGuestCount = (partner.duetGuestCount || 0) + 1;
    this.appearanceSerial++;
    sel.ids.forEach(pid => {
      const p = this.people.get(pid);
      if (p) p.lastAppearanceTurn = this.appearanceSerial;
    });
    // File d'attente (line.js) : l'auteur attend désormais depuis la fin de ce
    // passage ; l'invité d'un duo garde le repère de sa place.
    (sel.consumedIds || sel.ids.slice(0, 1)).forEach(pid => {
      const p = this.people.get(pid);
      if (p && !p.withdrawnAt) p.placeTurn = this.appearanceSerial;
    });
    // Nouveau passage, pas encore fini (un compteur revenu en arrière après
    // une annulation n'hérite pas de la fin d'un autre).
    this.stageEnds.delete(this.appearanceSerial);
    // Envoyé, pas encore sur scène : une demande faite d'ici son début compte
    // d'avant lui (_waitSerial). Au plus un titre de la file attend ainsi
    // dans KaraFun (le serveur n'en envoie pas d'autre avant) : ce nouvel
    // envoi suppose le précédent commencé.
    this.unstartedTurn = this.appearanceSerial;
    // Une liste vidée avant ce passage n'est plus un échange de titre : la
    // rechoisir commence une nouvelle attente (chooseSong). Effacé ici, car le
    // compteur seul ne suffit pas : il peut reculer sans qu'un passage soit
    // annulé (duo noté puis retiré par le bar). Gardé dans le reçu : si ce
    // passage est annulé, l'échange reprend (rollbackUnplayed).
    const emptied = [];
    for (const p of this.people.values()) {
      if (p.emptiedAt === undefined) continue;
      emptied.push([p.id, p.emptiedAt]);
      delete p.emptiedAt;
    }
    // Titres reportés comptés avant la fin de la priorité de ce passage : le
    // titre retiré de KaraFun pour elle (yieldToPriority) attend tant qu'elle
    // tient, et passe juste après elle.
    const deferredOwners = this._deferredOwners();
    // Passage parti comme priorité du bar : elle a passé outre les « Pas
    // prêt » de ses chanteurs (_heldFor, staffMove), que son envoi termine.
    // Gardé dans le reçu : s'il revient sans être chanté, ces reports ne
    // reviennent pas (rollbackUnplayed). C'est la priorité encore annoncée,
    // ou celle sous laquelle select l'a choisi (`staffPick`, l'identifiant de
    // son geste) si ce geste reste noté : le bar a pu donner une autre
    // priorité pendant l'envoi (relecture, passe 14) ; s'il a annulé celle-ci,
    // les reports reviennent, même si un déplacement plus ancien de la même
    // ligne reste noté (passe 15). Noté avant que _unpinManual n'efface ce geste.
    const staffSent = (!!this.reservedNext?.byStaff && this.reservedNext.personId === sel.ids[0]) ||
      (!!sel.staffPick && this.manualChanges.some(change => change.id === sel.staffPick));
    if (staffSent) sel.staffSent = true; else delete sel.staffSent;
    // Le titre part vers KaraFun : sa ligne quitte l'ordre fixé par le bar, et
    // ses gestes ne s'annulent plus ; les lignes placées derrière elle
    // avancent d'une place et gardent leurs gestes. Les autres lignes fixées
    // où ces chanteurs reviennent (l'invitée d'un duo et son propre titre)
    // retrouvent le calcul, une place donnée par le bar à l'invitée comprise :
    // elle chante avant elle, son geste prend fin (_endPlaced). Gardé dans le
    // reçu : si ce passage n'est finalement pas chanté, il revient
    // (rollbackUnplayed).
    for (const pid of (sel.consumedIds || sel.ids.slice(0, 1))) this._unpinManual(pid);
    const ended = this._unpinSingers(sel.ids);
    if (ended.length) sel.placedUndo = ended; else delete sel.placedUndo;
    // Titre revenu de KaraFun annoncé de nouveau (_backFirst) : l'annonce qui
    // le suivait (`then`) redevient la prochaine, telle qu'elle était,
    // comme après son premier envoi. Une personne sautée faute de « Je suis
    // là » l'est comme alors : si ce passage n'est finalement pas chanté,
    // elle attend de nouveau (rollbackUnplayed, `presenceRetryOf`).
    // Celles qui ne peuvent pas suivre ce passage tombent après l'annonce
    // ci-dessous d'un titre passé faute de « Je suis là » (`dropped`) : une
    // personne sautée qui chante dans ce passage attend ainsi de nouveau un
    // passage devant elle, au lieu d'être annoncée aussitôt (relecture,
    // passe 18).
    // Titre retiré de KaraFun qui attend la priorité qui part maintenant (son
    // report « après la priorité », yieldToPriority) et peut la suivre : il
    // devient le prochain annoncé, devant les annonces qu'elle gardait
    // (`kept`), qui restent dans la chaîne derrière lui (ci-dessous). Qu'il
    // attende en report ou en maillon de la chaîne (`pulled`, une priorité
    // donnée depuis : staffMove, _insertPulled), une personne sautée faute de
    // « Je suis là » arrivée au bout de son attente passe d'abord, lui juste
    // derrière elle (`pulledNext`, ci-dessous). Sinon elle attendait toute la
    // chaîne dans un cas, pas dans l'autre (relecture, passe 22).
    const dropped = [];
    const head = this.reservedNext;
    const waiting = head?.byStaff && head.personId === sel.ids[0] ? this._titleWaitingFor(head) : null;
    const follows = !!waiting && !(waiting.deferral.ids || [waiting.id]).some(pid => sel.ids.includes(pid));
    let kept = follows ? head.then || null : null;
    let pulledNext = null;
    let staleHead = null;
    // Annonce gardée qui devient la prochaine : une personne sautée faute de
    // « Je suis là » l'est comme alors (`presenceRetryOf`, ci-dessus).
    const promote = next => {
      this.reservedNext = next;
      if (!next.byStaff && this.presenceSkipsOf(this.people.get(next.personId)) > 0) {
        sel.presenceRetryOf = next.personId;
        next.retry = true;
      }
    };
    if (follows) this.releaseNext();
    else if (this.reservedNext?.personId === sel.ids[0]) {
      const next = this._nextBehind(this.reservedNext.then, sel.ids, { dropped });
      this.releaseNext();
      if (next?.pulled && head.byStaff && next.forId === head.personId && next.forAt === head.reservedAt) {
        pulledNext = next;
        kept = next;
      } else if (next) promote(next);
    } else if (this.reservedNext && !this.reservedNext.byStaff &&
        this._lineOf(this.reservedNext.personId).some(pid => sel.ids.includes(pid))) {
      // Annonce faite pendant l'envoi de ce passage (une priorité qui a pris
      // fin, glissée plus bas, son « Pas prêt » : _passNext ne voyait que le
      // dernier passage parti) dont une personne de la ligne chante dans ce
      // passage : comme une annonce gardée qui ne peut pas le suivre, elle
      // n'est pas la prochaine, ni celles d'après qui ne le peuvent pas
      // (`dropped` : une personne sautée attend de nouveau un passage devant
      // elle, un titre retiré attend en simple report). Hors priorité du bar,
      // qui tient comme annoncée. Sinon cette personne chantait deux fois de
      // suite (relecture, passe 25). Un titre revenu de KaraFun en tête
      // (`pulledBack`, `back`) attend comme un maillon `pulled` (_dropKind) ;
      // l'annonce gardée promue est notée comme ci-dessus (passe 26).
      const { then, ...stale } = this.reservedNext;
      staleHead = stale;
      dropped.push(stale);
      const next = this._nextBehind(then || null, sel.ids, { dropped });
      this.releaseNext();
      if (next) promote(next);
    }
    // Monter sur scène efface les « Je suis là » manqués. Un titre passé faute
    // de présence devient le prochain annoncé, juste après ce passage.
    // Chaque passage envoyé rapproche aussi les titres reportés (« Pas
    // prêt ») ; le premier arrivé au bout de son report est annoncé ensuite,
    // le titre retiré pour une priorité d'abord. Jamais juste après un
    // passage où chante l'une de ses personnes, parti sans l'attendre
    // (passage annoncé ou priorité du bar, _heldFor) : ce report attend le
    // passage suivant. Sinon elle rechantait aussitôt (relecture, passe 6).
    const deferralUndo = [];
    for (const pid of deferredOwners) {
      const p = this.people.get(pid);
      if (!p?.deferral) continue;
      deferralUndo.push({ pid, deferral: { ...p.deferral } });
      if (sel.ids.includes(pid)) this._endDeferral(p, 'sent');
      else p.deferral.remaining = Math.max(0, p.deferral.remaining - 1);
    }
    // Titre retiré de KaraFun qui attendait cette priorité mais ne peut pas la
    // suivre (l'invitée de son duo chante dans ce passage) : il attend en
    // simple report et passe dès le passage suivant, comme la file le montre.
    // Sinon son report « après la priorité » ne tenait plus (elle est partie)
    // et il reprenait sa place calculée (relecture, passe 20). L'état d'avant
    // est gardé pour un passage finalement pas chanté (`deferralUndo`).
    // Noté dans le reçu (`waitedFor`) : si l'invitée quitte ce duo déjà
    // chargé, il reprend la tête comme s'il l'avait suivie (leaveSentDuet).
    if (waiting && !follows && waiting.deferral?.afterPriority) {
      sel.waitedFor = { pid: waiting.id, ...(Number.isFinite(waiting.deferral.forAt) ? { cutoff: waiting.deferral.forAt } : {}) };
      delete waiting.deferral.forId;
      delete waiting.deferral.forAt;
    } else delete sel.waitedFor;
    for (const pid of sel.ids) {
      const p = this.people.get(pid);
      if (p) { p.presenceSkips = 0; p.presenceRetry = false; p.maybeGone = null; }
    }
    // `retry` : une nouvelle priorité du bar la garde derrière elle, même si
    // elle confirme sa présence d'ici là (staffMove). Le titre retiré pour la
    // priorité qui part la suit alors, avec ce que cette priorité gardait
    // (relecture, passes 13 et 19).
    // Une priorité du bar gardée dans la chaîne rendue derrière le titre
    // (`kept`) n'est pas un titre sauté : elle reste à sa place, comme quand
    // la chaîne est en tête (_isPresenceRetry). Sinon elle passait deux fois,
    // devant le titre retiré (relecture, passe 19).
    // Une personne sautée dont l'annonce serait aussitôt libérée (l'invitée de
    // son duo a son propre « Pas prêt », par exemple, _reservationBlocked)
    // n'est pas annoncée : elle garde sa place pour plus tard, et le titre
    // retiré passe comme la file le montre (relecture, passe 23). Ni juste
    // après un passage où chante l'une des personnes de sa ligne (l'invitée de
    // son duo, au bout de son propre report) : comme un report, elle attend le
    // passage suivant, sinon cette personne chantait deux fois de suite ; ni
    // le titre retiré qui part maintenant derrière la priorité, compté une
    // seule fois (relecture, passe 24).
    const keptStaff = new Set();
    for (let link = kept; link; link = link.then) if (link.byStaff) keptStaff.add(link.personId);
    const [retry] = this._presenceRetries().filter(pid => !keptStaff.has(pid) && !this._reservationBlocked({ personId: pid }) &&
      !this._lineOf(pid).some(other => sel.ids.includes(other)) && !(follows && pid === waiting.id));
    if (retry && !this.reservedNext) {
      this.people.get(retry).presenceRetry = false;
      // Annoncée maintenant, elle sort de la chaîne si elle y était encore.
      const rest = this._pruneBehind(kept, link => link.personId === retry);
      const linked = follows && waiting.deferral ? this._pulledLink(waiting, waiting.deferral.forId, waiting.deferral.forAt, rest) : rest;
      if (follows && waiting.deferral) this._endDeferral(waiting, 'released');
      const cut = [];
      const then = this._behindCopy(linked, 0, cut);
      this.reservedNext = { personId: retry, reservedAt: Date.now(), retry: true, ...(then ? { then } : {}) };
      dropped.push(...cut);
      sel.presenceRetryOf = retry; // à défaire si ce passage n'est finalement pas chanté
    } else if (pulledNext) {
      // Personne d'autre à faire passer devant : le titre retiré devient le
      // prochain annoncé, avec ce qu'il garde, comme tout maillon promu.
      promote(pulledNext);
    }
    // Celles qui ne peuvent pas suivre ce passage tombent ; pas la personne
    // que la règle ci-dessus vient d'annoncer : sinon elle était à la fois
    // annoncée et sautée (relecture, passe 20).
    // Titre revenu de KaraFun en tête périmée, mis ainsi en simple report
    // (`staleBack`, son état d'avant gardé dans le reçu) : si ce passage n'est
    // finalement pas chanté, l'invitée de son duo non plus, il reprend la tête
    // (rollbackUnplayed). Sinon une nouvelle table passait devant lui, en tête
    // avant l'accusé (contre-relecture de la passe 26).
    const stalePerson = staleHead ? this.people.get(staleHead.personId) : null;
    const staleBefore = stalePerson?.deferral || null;
    // Titre retiré de KaraFun (maillon `pulled` ou `back`, tête revenue) qui
    // perd sa place parce que sa propre personne chante dans ce passage, en
    // invitée d'un duo (`ownBack`) : il reprend le calcul, mais si ce passage
    // n'est finalement pas chanté, ou si elle quitte ce duo déjà chargé, il
    // retrouve sa place (rollbackUnplayed, leaveSentDuet). Sinon il passait
    // derrière de nouvelles tables (relecture, passe 27).
    const ownBack = [];
    const consumedNow = new Set(sel.consumedIds || sel.ids.slice(0, 1));
    const noteOwn = link => {
      const p = this.people.get(link?.personId);
      if (!p?.song || link.byStaff || !this._asPulled(link).pulled || !sel.ids.includes(p.id) || consumedNow.has(p.id) ||
          ownBack.some(row => row.pid === p.id)) return;
      ownBack.push({ pid: p.id, entryId: p.song.entryId, ...(typeof link.forId === 'string' ? { forId: link.forId } : {}),
        ...(Number.isFinite(link.forAt) ? { forAt: link.forAt } : {}),
        ...(Number.isFinite(link.pulledBack) ? { cutoff: link.pulledBack } : {}) });
    };
    for (const link of dropped) {
      if (link.personId === this.reservedNext?.personId) continue;
      noteOwn(link);
      this._dropBehind(link);
    }
    const staleReport = stalePerson?.deferral;
    if (staleReport && staleReport !== staleBefore && staleReport.afterPriority && typeof staleReport.forId !== 'string') {
      sel.staleBack = { pid: stalePerson.id, prior: staleBefore ? { ...staleBefore } : null,
        cutoff: Number.isFinite(staleHead.pulledBack) ? staleHead.pulledBack : null };
    } else delete sel.staleBack;
    const sang = pid => (this.people.get(pid).deferral.ids || [pid]).some(other => sel.ids.includes(other));
    const due = deferredOwners.filter(pid => this.people.get(pid)?.deferral?.remaining <= 0 && !sang(pid));
    // Le titre retiré de KaraFun qui attendait la priorité partante passe
    // d'abord, devant un autre report arrivé au bout (un titre retiré qui
    // n'avait pas pu suivre la sienne, par exemple), comme la file le montre ;
    // il garde ce qu'elle gardait (relecture, passe 21).
    const ready = (follows && due.includes(waiting.id) ? waiting.id : null) ||
      due.find(pid => this.people.get(pid).deferral.afterPriority) || due[0];
    if (ready && !this.reservedNext) {
      // Titre retiré de KaraFun pour cette priorité : les annonces qu'elle
      // gardait le suivent (`kept`). `pulled` : une nouvelle priorité le
      // garde juste derrière elle (staffMove).
      const pulled = !!this.people.get(ready).deferral?.afterPriority;
      const then = ready === waiting?.id ? kept : null;
      this._endDeferral(this.people.get(ready), 'released');
      this.reservedNext = { personId: ready, reservedAt: Date.now(), ...(pulled ? { pulled: true } : {}),
        ...(then ? { then } : {}) };
      sel.deferralReleasedTo = ready;
    }
    // Personne annoncée : les reports arrivés au bout que ce passage retient
    // parce que l'une de leurs personnes y chante (`dueHeld`) ; si c'est une
    // invitée qui quitte ce duo déjà chargé, le premier est annoncé comme ici
    // (leaveSentDuet).
    const dueHeld = this.reservedNext ? [] :
      deferredOwners.filter(pid => this.people.get(pid)?.deferral?.remaining <= 0 && sang(pid));
    if (dueHeld.length) sel.dueHeld = dueHeld; else delete sel.dueHeld;
    // Une annonce gardée dont la personne vient de chanter (en invitée d'un
    // duo, par exemple) tombe : elle ne rechante pas deux passages plus tard ;
    // une priorité du bar gardée pour elle a pris fin avec ses gestes
    // (_unpinManual, _unpinSingers), comme la prévision le montre (relecture,
    // passe 19).
    if (this.reservedNext?.then) {
      const { then, ...next } = this.reservedNext;
      const rest = this._pruneBehind(then, link => { const out = sel.ids.includes(link.personId); if (out) noteOwn(link); return out; });
      this.reservedNext = rest ? { ...next, then: rest } : next;
    }
    if (ownBack.length) sel.ownBack = ownBack; else delete sel.ownBack;
    if (deferralUndo.length) sel.deferralUndo = deferralUndo;
    sel.turnCredit = { before: creditBefore, after: this._turnCreditState(sel), rolledBack: false, roundCharged, emptied };
    // Le journal montre le nom recalculé ; `sel.label` (nom reçu par KaraFun,
    // peut-être à l'ancien format) ne sert qu'à y reconnaître le titre.
    const ids = sel.ids || [];
    const shown = ids.length && ids.every(pid => this.people.has(String(pid))) ? this.passageLabel(ids) : sel.label;
    this.note(`À suivre : ${shown} — « ${sel.song.title} »`, 'next');
  }

  // Historique réservé au bar : qui est réellement monté sur scène, pour
  // retrouver un visage ou marquer parti quelqu'un qui n'était pas là.
  recordStage(sel, at = Date.now()) {
    if (!sel?.song) return null;
    const entry = { id: id(), at, endedAt: null, ids: [...sel.ids],
      names: sel.ids.map(pid => this.people.get(pid)?.name || '?'),
      tableIds: sel.ids.map(pid => this.people.get(pid)?.tableId || null),
      title: sel.song.title, artist: sel.song.artist || '', entryId: sel.song.entryId || null,
      kind: sel.kind || (sel.ids.length > 1 ? 'duo' : 'solo') };
    // Duo noté au bar avant le début du titre : annulable depuis l'historique.
    if (sel.staffDuo) entry.staffDuo = sel.staffDuo;
    // Tour de ce passage : un duo noté après la chanson y compte l'invité
    // (staffCountPartner), même si le titre suivant du chanteur est déjà parti.
    const turn = this._passageTurn(sel);
    if (turn) entry.turn = turn;
    // Le passage envoyé commence : une demande compte désormais d'après lui.
    if (this.unstartedTurn && (!turn || turn >= this.unstartedTurn)) this.unstartedTurn = 0;
    this.stageHistory.push(entry);
    if (this.stageHistory.length > 60) this.stageHistory.splice(0, this.stageHistory.length - 60);
    this._countStage(entry.ids, at, 1);
    this.version++;
    return entry;
  }

  // Solos et duos de chacun montés sur scène ce soir, invitée de duo comprise
  // (infobulle de la file du bar, demande du 30 novembre 2026) : nombre et
  // heure du dernier (`stageCount`). Suivis avec les passages notés sur scène
  // (recordStage) et les duos notés ou retirés par le bar (setStagePeople),
  // pas avec l'historique, qui ne garde que les 60 derniers. Un passage retiré
  // (duo noté puis annulé, solo devenu duo improvisé) : l'heure du dernier
  // de ce genre se relit dans l'historique, déjà corrigé. Absent de
  // l'historique (vidé par le bar, ou plus de 60 passages), elle devient
  // inconnue : celle gardée serait celle du passage corrigé (relecture du
  // 1er décembre 2026).
  _countStage(ids, at, sign) {
    const kind = ids.length > 1 ? 'duo' : 'solo';
    for (const pid of ids) {
      const p = this.people.get(pid);
      if (!p) continue;
      const count = { solo: 0, duo: 0, soloAt: null, duoAt: null, ...(p.stageCount || {}) };
      count[kind] = Math.max(0, (count[kind] || 0) + sign);
      if (sign > 0 && Number.isFinite(at)) count[`${kind}At`] = Math.max(count[`${kind}At`] || 0, at);
      else if (!count[kind]) count[`${kind}At`] = null;
      else if (sign < 0) {
        const last = this.stageHistory.reduce((max, item) => item.ids.includes(pid) &&
          (item.ids.length > 1 ? 'duo' : 'solo') === kind ? Math.max(max, item.at || 0) : max, 0);
        count[`${kind}At`] = last || null;
      }
      p.stageCount = count;
    }
  }

  // Tout titre lancé dans KaraFun, même ajouté directement dans KaraFun ou en
  // Battle : la salle l'a entendu. Un même queueId n'est compté qu'une fois
  // (redémarrage de l'application ou pause pendant la chanson).
  recordPlayed(item, at = Date.now()) {
    const title = String(item?.title || '').slice(0, 100);
    if (!title) return null;
    const queueId = item.queueId == null ? null : String(item.queueId);
    const last = this.playedSongs.at(-1);
    if (last && queueId !== null && last.queueId === queueId) return null;
    const songId = Number(item.songId);
    const entry = { at, queueId, songId: Number.isSafeInteger(songId) && songId > 0 ? songId : null,
      title, artist: String(item.artist || '').slice(0, 80) };
    this.playedSongs.push(entry);
    if (this.playedSongs.length > PLAYED_LIMIT) this.playedSongs.splice(0, this.playedSongs.length - PLAYED_LIMIT);
    return entry;
  }

  // Le bar vide l'historique ; le passage en cours reste affiché.
  clearStageHistory(keepEntryIds = []) {
    const keep = new Set(keepEntryIds.filter(Boolean));
    const before = this.stageHistory.length;
    this.stageHistory = this.stageHistory.filter(item => !item.endedAt && keep.has(item.entryId));
    this.version++;
    return before - this.stageHistory.length;
  }

  endStage(sel, at = Date.now()) {
    const entryId = sel?.song?.entryId;
    const entry = [...this.stageHistory].reverse().find(item => !item.endedAt &&
      (entryId ? item.entryId === entryId : item.title === sel?.song?.title));
    if (entry) { entry.endedAt = at; this.version++; }
    // Fin du passage : l'attente de ses chanteurs commence (_stageEnd), même
    // si le bar a vidé l'historique de scène entre-temps ; un titre relancé
    // finit à sa dernière fin. Datée sur l'horloge des débuts d'attente
    // (_readyStamp, qui ne recule jamais), à laquelle _waitSince la compare :
    // si l'horloge du PC recule pendant la chanson, une demande faite pendant
    // elle reste avant sa fin, donc avant le titre suivant de son chanteur
    // (relecture de la passe 4). L'historique garde l'heure affichée (`at`).
    const turn = entry?.turn || this._passageTurn(sel);
    if (turn) {
      this.stageEnds.set(turn, this._readyStamp());
      if (this.stageEnds.size > STAGE_ENDS_LIMIT) this.stageEnds.delete(Math.min(...this.stageEnds.keys()));
    }
    return entry || null;
  }

  // Appelé quand la chanson est terminée : l'attente de ces personnes commence maintenant.
  songEnded(ids) {
    const now = Date.now();
    // Fini, donc commencé : le passage envoyé (`unstartedTurn`) a commencé si
    // le tour du passage qui finit va jusqu'à lui. Ce tour est celui noté à
    // son début (recordStage) : le dernier passage noté sur scène, pas encore
    // fini, s'il est de ces chanteurs. Pas leur dernier passage, déjà relevé
    // par l'envoi de leur titre suivant (« Priorité » du bar pour la personne
    // sur scène) : une demande faite entre les deux titres comptait sinon
    // d'après celui qui n'avait pas commencé (relecture de la passe 5). Sans
    // début noté (un essai qui ne suit pas la scène) : leur dernier passage.
    const last = this.stageHistory.at(-1);
    const onStage = last && !last.endedAt && ids.some(pid => last.ids.includes(pid)) ? last : null;
    const turn = onStage ? onStage.turn || 0 : Math.max(0, ...ids.map(pid => this.people.get(pid)?.lastAppearanceTurn || 0));
    if (this.unstartedTurn && turn >= this.unstartedTurn) this.unstartedTurn = 0;
    for (const pid of ids) {
      const p = this.people.get(pid);
      if (p) {
        if ((p.waitingSince || 0) > now) { p.waitingSince = now; p.over = 0; }
        p.confirmedAt = 0;
      }
    }
    this.version++;
  }
}

module.exports = SchedulerPassages;
module.exports.STAGE_ENDS_LIMIT = STAGE_ENDS_LIMIT;
module.exports.REGROUPED_FIELDS = REGROUPED_FIELDS;
module.exports.REGROUPED_RECEIPT_KEYS = REGROUPED_RECEIPT_KEYS;
