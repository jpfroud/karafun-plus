'use strict';
// Planificateur, partie rotation : choix du prochain passage (_pick), réservation, prévision de la file.
// Méthodes de Scheduler (scheduler.js), recopiées sur sa classe au
// chargement : elles partagent ses états (this) comme si elles y étaient écrites.
const { CONFIRM_MS, VIEW_CACHE_MAX, EPS } = require('./common');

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

  // Prochain passage : l'annonce réservée, puis l'ordre fixé par le bar, puis
  // la place la plus ancienne (line.js#_lineChoose).
  // `predict` : on suppose que chaque ticket sera prêt à temps.
  _pick(order, lastGroup, predict, roundPeople = this.roundPeople, projectedSongs = null,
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
    // Passages en attente, confirmés ou non : la fin du tour se lit sur eux,
    // comme dans la prévision annoncée (presenceView, sans présence).
    const waiting = unconfirmed.length ? [...cands, ...unconfirmed] : cands;
    const roundUse = sim ? sim.roundUse : this.roundUse;
    const roundApps = sim?.roundApps || this.roundApps;
    const serial = sim ? sim.serial : this.appearanceSerial;
    const ranks = sim ? sim.ranks : this._activePlanRanks();
    // Titres de chacun déjà chantés (`appearances` : ceux de la prévision) :
    // un duo où l'on était invité n'en est pas un. Dernière montée sur scène,
    // invitée d'un duo comprise.
    const appearancesOf = pid => appearances ? (appearances.get(pid) || 0) : (this.people.get(pid)?.sung || 0);
    const lastApp = pid => recentTurns ? (recentTurns.get(pid) || 0) :
      (this.people.get(pid)?.lastAppearanceTurn || 0);
    const lastOwn = pid => appearancesOf(pid) > 0 ? lastApp(pid) : 0;
    // Seule montée du tour, en invitée d'un duo, d'une personne qui n'a encore
    // chanté aucun de ses titres (`apps` : passages du tour) : son premier
    // titre reste dû dans ce tour.
    const guestOnly = (pid, apps) => (apps.get(pid) || 0) === 1 && lastOwn(pid) < lastApp(pid);
    // Tour de son propre titre déjà pris (tour vu : `set`, `apps`, `use`) :
    // un de ses titres y est passé, ou un malus l'y range ; pas la seule montée en invitée de guestOnly.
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
    let roundResets = 0;
    const blocked = (set, apps, use) => waiting.every(c => capped(c, apps) ||
      c.ids.every(pid => c.consumedIds.includes(pid) ? ownTurn(pid, set, apps, use) : set.has(pid)));
    if (blocked(roundPeople, roundApps, roundUse)) {
      const people = new Set(roundPeople), use = new Map(roundUse), apps = new Map();
      do { this._resetRound(people, use); roundResets++; } while (roundResets < 4 && blocked(people, apps, use));
    }
    // Le tour ne range personne : il sert au plafond et au tour d'un candidat
    // de duo (_canJoinNow, _guestEarly).
    const withRound = c => ({ ...c, newPersonRound: roundResets > 0, roundResets });
    const reserved = reservation && cands.find(c => c.ids[0] === reservation.personId);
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
      if (explicit.length) return withRound(explicit[0]);
    }
    // Geste du bar en vigueur (staffMove) : seule la ligne déplacée bouge, les
    // autres gardent l'ordre affiché au moment du geste (`ranks`) jusqu'au
    // prochain changement réel de la file. Sinon la règle des tables, rejouée
    // derrière elle, échangeait deux lignes que le bar n'avait pas touchées.
    // Premiers passages d'abord : personne n'y a encore chanté un de ses titres.
    const untouched = c => c.ids.every(pid => appearancesOf(pid) === 0);
    return withRound(this._lineChoose(cands,
      { lastApp, serial, ownTurns: sim?.ownTurns, lastGroup, kept: ranks, first: this._lineFirstFirst() ? untouched : null }));
  }

  select({ stageFree = false, sending = false, settledFor = null } = {}) {
    this._refreshPlan();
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
    // reste en place sans pouvoir partir (titre passé faute de « Je suis là »).
    const reservation = settledFor && this.reservedNext?.personId !== settledFor.personId ? settledFor : this.reservedNext;
    const c = this._pick(order, this.lastGroup, false, this.roundPeople,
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
      const fits = trial ? p => this._naturalDuo(owner, c.song, p, order, blocked)
        : p => !this._heldFor(blocked, p.id, owner.id, kept ? this.reservedNext : null) && this._canJoinNow(p, c) &&
          (kept === 'head' || kept === 'anchor' || !this._guestEarly(owner, p, { newRound: !!c.roundResets }));
      if (owner?.song === c.song && this._settleOpenCall(owner, c.song, fits)) {
        const settled = { personId: owner.id, reservedAt: Date.now() };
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
    return { ...c, label: this.passageLabel(c.ids), names, ...(staffPick ? { staffPick } : {}),
      presenceConfirmed: this.opts.requirePresence && this.confirmedForTurn(c.ids) };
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
    const c = this._pick(order, this.lastGroup, false, this.roundPeople, null, null, null, true, null, null, blocked);
    return c?.ids[0] === owner.id;
  }

  // Duo d'office de `owner` avec le candidat `partner` (select) : il part
  // seulement si la file le choisirait d'elle-même, sans annonce (_pick, avec
  // l'ordre et les reports de cette sélection) : ni tour, ni espacement, ni
  // table contournés. Présence comptée comme pour l'annonce (presenceView) :
  // tous ceux qui attendent sont en lice, confirmés ou non. Plan adopté
  // (ordre du bar) : celui du solo, que le duo d'essai ferait perdre
  // en changeant l'empreinte. Essai sur le titre, défait aussitôt.
  _naturalDuo(owner, song, partner, order, blocked) {
    const sim = { roundUse: this.roundUse, roundApps: this.roundApps,
      serial: this.appearanceSerial, ranks: this._activePlanRanks() };
    const open = song.duet;
    song.duet = { partnerId: partner.id, state: 'accepted' };
    try {
      const c = this._pick(order, this.lastGroup, false, this.roundPeople, null, null, null, true, null, sim, blocked);
      return c?.ids[0] === owner.id && c.ids.includes(partner.id);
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
        this.reservedNext = { personId: selected.ids[0], reservedAt: Date.now() };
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
    // aussitôt, nouvelle à chaque balayage (plan perdu, prévision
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
      this.reservedNext = { personId: first.ids[0], reservedAt: Date.now() };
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

  // Simule les titres suivants sans consommer les vrais tickets. Une personne
  // reste dans le cercle tant que sa liste contient un autre titre ; seul
  // `select()` peut envoyer son titre courant à KaraFun.
  _forecast(predict, excludeIds = [], provisional = null, ignorePresence = false) {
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
    const ranks = this._activePlanRanks();
    let last = this.lastGroup;
    const roundPeople = new Set(this.roundPeople);
    const roundUse = new Map(this.roundUse);
    const roundApps = new Map(this.roundApps);
    // Titres déjà chantés : un duo où l'on est invité n'en est pas un (_pick).
    const appearances = new Map([...this.people.values()].map(p => [p.id, p.sung || 0]));
    const recentTurns = new Map([...this.people.values()].map(p =>
      [p.id, p.lastAppearanceTurn || 0]));
    // Passages prévus où chacun chante un de ses titres (line.js, `ownTurns`).
    const ownTurns = new Map();
    let appearanceTurn = this.appearanceSerial;
    const slots = [];
    const apply = c => {
      const resets = c.roundResets ?? (c.newPersonRound ? 1 : 0);
      for (let k = 0; k < resets; k++) this._resetRound(roundPeople, roundUse, roundApps);
      c.ids.forEach(pid => this._useRound(roundPeople, roundUse, pid));
      c.ids.forEach(pid => roundApps.set(pid, (roundApps.get(pid) || 0) + 1));
      (c.consumedIds || c.ids).forEach(pid => appearances.set(pid, (appearances.get(pid) || 0) + 1));
      appearanceTurn++;
      c.ids.forEach(pid => recentTurns.set(pid, appearanceTurn));
      (c.consumedIds || c.ids).forEach(pid => ownTurns.set(pid, appearanceTurn));
      last = c.groups || [c.group];
    };
    if (provisional) apply(provisional);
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
      let c = order.length ? this._pick(order, last, predict, roundPeople,
        songs, reservation, appearances, ignorePresence, recentTurns,
        { roundUse, roundApps, serial: appearanceTurn, ranks, manual, ownTurns }, blockedNow()) : null;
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
  predict() { this._refreshPlan(); return this._forecast(true); }

  // Uniquement les passages qui disposent déjà d'une chanson. Les tickets
  // sans titre conservent leur place interne, sans créer un faux rang public.
  // Chaque téléphone relit la file toutes les 4 s : la prévision d'un état est
  // calculée une fois, puis resservie (nouveau tableau, passages partagés à ne
  // pas modifier) à toutes les lectures, tant que rien ne change. Elle est
  // oubliée à chaque écriture de `version`, quand le plan adopté ou un réglage
  // lu change, et à l'heure où un report « Pas prêt » ou une confirmation
  // « Je suis là » prend fin (_viewExpiry). L'empreinte de la file relevée
  // avec elle (plan adopté) vaut aussi tant qu'elle est juste : la
  // resérialiser à chaque lecture coûtait plus que la lecture.
  readyView(excludeIds = [], provisional = null, ignorePresence = false) {
    const now = Date.now();
    const key = this._viewKey(excludeIds, provisional, ignorePresence);
    const kept = this._viewFresh(this._views.get(key), now);
    const fingerprint = kept?.fingerprint ?? (this.keptPlan ? this.queueFingerprint() : null);
    this._refreshPlan(fingerprint);
    if (kept && this._viewFresh(this._views.get(key), now) === kept) {
      kept.fingerprint = fingerprint;
      return kept.view.slice();
    }
    const plan = this.keptPlan;
    const until = this._viewExpiry(now);
    const view = this._readyView(excludeIds, provisional, ignorePresence);
    if (this._views.size >= VIEW_CACHE_MAX) this._views.clear();
    this._views.set(key, { view, at: now, until, plan, planFingerprint: plan?.fingerprint, ranks: plan?.ranks, fingerprint });
    return view.slice();
  }

  // Prévision gardée encore juste pour le plan adopté et l'heure `now`, sinon null.
  _viewFresh(kept, now) {
    const plan = this.keptPlan;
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
  // (passages exclus, sélection en cours d'envoi) et les réglages qu'elle lit.
  _viewKey(excludeIds, provisional, ignorePresence) {
    const o = this.opts;
    const sel = provisional && [provisional.ids, provisional.consumedIds, provisional.groups, provisional.group,
      provisional.kind, provisional.roundResets, provisional.newPersonRound];
    return JSON.stringify([[...excludeIds], sel, !!ignorePresence, o.requirePresence, o.cap, o.roundAppearanceCap, o.spacingSongs,
      this._duoOnly(), o.lineHeadStartMin, o.lineTableTurn, o.lineFirstFirst]);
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
      out.push({ ids: c.ids, song: c.song, entryId: c.entryId, future: c.future, kind: c.kind,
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
