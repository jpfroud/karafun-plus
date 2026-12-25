'use strict';
// Planificateur, partie duos : invitations, réponses, duos notés par le bar, demandes pour rejoindre un titre.
// Méthodes de Scheduler (scheduler.js), recopiées sur sa classe au
// chargement : elles partagent ses états (this) comme si elles y étaient écrites.
const { DUET_JOIN_MAX, DUET_SENDS_MAX, DUET_SENDS_MS, EPS, DECLINE_REASONS, declineWhy, shortText, duetLevel, DUET_LEVEL_WORDS } = require('./common');

class SchedulerDuets {
  // ------------------------------------------------------------------ duos
  duetInvites(q) {
    const out = [];
    for (const owner of this.people.values()) {
      for (const song of this.songsOf(owner)) {
        if (song.duet?.partnerId === q.id && song.duet.state === 'pending') {
          out.push({ fromId: owner.id, song, entryId: song.entryId });
        }
      }
    }
    return out;
  }

  _refreshDuetViews() {
    // Les données persistantes sont sur les titres : ces trois champs gardent
    // simplement la compatibilité avec les vues et les anciens tests.
    for (const p of this.people.values()) {
      p.duet = p.song?.duet || null;
      p.invite = null;
      p.duetOf = null;
    }
    for (const owner of this.people.values()) {
      for (const song of this.songsOf(owner)) {
        const d = song.duet;
        // Duo ouvert : pas encore de partenaire, rien à montrer chez un autre.
        if (!d || d.state === 'open') continue;
        const partner = this.people.get(d.partnerId);
        if (!partner) { delete song.duet; continue; }
        if (d.state === 'pending' && !partner.invite) partner.invite = { fromId: owner.id, song, entryId: song.entryId };
        if (d.state === 'accepted' && !partner.duetOf) partner.duetOf = owner.id;
      }
    }
  }

  // `notify` : true, false, ou fonction qui dit qui prévenir (départ d'une
  // table : seulement les personnes qui restent). Le journal du bar n'est
  // complété que pour true.
  _removeDuetsForPerson(p, notify) {
    const tell = typeof notify === 'function' ? notify : () => !!notify;
    let removed = 0;
    for (const owner of this.people.values()) {
      // Passage repoussé (« Pas prêt ») d'un duo où elle était invitée : il ne
      // l'attend plus, y compris un titre en train de sortir de KaraFun, pas
      // encore revenu dans la liste de son auteur.
      this._dropDeferredGuest(owner, p.id);
      for (const song of this.songsOf(owner)) {
        // Ses demandes de duo en attente partent avec elle.
        if (Array.isArray(song.duoRequests)) {
          song.duoRequests = song.duoRequests.filter(row => row?.fromId !== p.id);
          if (!song.duoRequests.length) delete song.duoRequests;
        }
        if (!song.duet || (owner.id !== p.id && song.duet.partnerId !== p.id)) continue;
        // Son duo ouvert se ferme : personne d'autre n'y chantait encore. Ses
        // candidatures se closent d'abord, comme des candidatures ; ensuite
        // (_songsGone), l'appel fermé, elles l'étaient comme des demandes
        // « Duo ? » (relecture, passe 8).
        if (song.duet.state === 'open' && owner.id === p.id) this._closeJoinRequests(owner, song, 'removed', tell, true);
        if (this._closeOpen(owner, song, 'left')) continue;
        // Lignes de l'ordre fixé sorties pour ce duo : elles reviennent.
        const other = owner.id === p.id ? song.duet.partnerId : owner.id;
        const duet = song.duet;
        this._guestLeft(duet);
        delete song.duet;
        // Duo que son invité laisse en partant : il se rouvre à toute la
        // salle quand _reopenCall le prévoit (duo né d'un appel, « Duos
        // uniquement »), sauf si son auteur part aussi (table partie :
        // `notify` ne prévient que les personnes qui restent). Sinon l'appel
        // se rouvrait puis se fermait aussitôt, au journal comme aux
        // statistiques (relecture, passe 8). L'autre personne du duo apprend
        // pourquoi il a disparu.
        const reopened = owner.id !== p.id && (typeof notify !== 'function' || notify(owner.id)) && this._reopenCall(owner, song, duet, 'departed');
        if (tell(other)) {
          if (owner.id === p.id) this.notify(other, 'duoCancelled', { name: p.name, title: song.title });
          else this.notify(other, 'duoLeft', { name: p.name, title: song.title, sent: false, ...(reopened ? { reopened: true } : {}) });
        }
        removed++;
      }
    }
    this._refreshDuetViews();
    if (removed && notify === true) this.note(`${removed} duo${removed > 1 ? 's' : ''} annulé${removed > 1 ? 's' : ''} pour ${p.name}`);
  }

  // Titres qui quittent la liste de leur auteur sans passer par KaraFun
  // (retirés, remplacés, personne partie) : l'invitée du duo et les
  // personnes qui demandaient à le chanter sont prévenues.
  // `tell` : qui prévenir (par défaut, tout le monde).
  _songsGone(owner, songs, tell = () => true) {
    for (const song of songs.filter(Boolean)) {
      // Duo ouvert : la demande se ferme avec le titre. Duo accepté : les
      // lignes de l'ordre fixé sorties pour lui reviennent (_guestLeft).
      const open = song.duet?.state === 'open';
      this._closeOpen(owner, song, 'removed');
      this._guestLeft(song.duet);
      const partner = song.duet && this.people.get(song.duet.partnerId);
      if (partner && tell(partner.id)) this.notify(partner.id, 'duoCancelled', { name: owner.name, title: song.title });
      this._closeJoinRequests(owner, song, 'removed', tell, open);
    }
  }

  // Une demande de duo (ou une candidature à un duo ouvert) ne retient jamais
  // un titre sur scène : son envoi à KaraFun l'attend pendant la chanson en
  // cours (duoAwaitsAnswer), puis il part à son heure (`sent`), disparaît de
  // la liste (`removed`) ou son auteur ferme l'appel (`closed`), et la
  // demande expire. `open` : candidatures à un duo ouvert (journal et
  // statistiques les comptent à part des demandes « Duo ? »).
  _closeJoinRequests(owner, song, reason, tell = () => true, open = song?.duet?.state === 'open') {
    const requests = this._joinRequests(song);
    if (song) delete song.duoRequests;
    const what = open ? 'La candidature' : 'La demande de duo';
    for (const row of requests) {
      const requester = this.people.get(row.fromId);
      if (!tell(requester.id)) continue;
      // Candidature (`open`) : le téléphone le dit, pas « La demande de duo ».
      this.notify(requester.id, 'joinExpired', { name: owner.name, title: song.title, reason, ...(open ? { open: true } : {}) });
      // Parti avant la réponse : l'auteur du titre apprend aussi qu'une
      // demande attendait. Des candidatures, il l'apprend une fois, avec leur
      // nombre (_expireOpenDuet, `applicants`).
      if (reason === 'sent' && !open) this.notify(owner.id, 'joinMissed', { name: requester.name, title: song.title });
      this.note(reason === 'sent' ?
        `${what} de ${requester.name} à ${owner.name} a expiré : « ${song.title} » est parti dans KaraFun` :
        reason === 'closed' ? `${what} de ${requester.name} à ${owner.name} est close : ${owner.name} ne cherche plus de partenaire pour « ${song.title} »` :
        `${what} de ${requester.name} à ${owner.name} est close : « ${song.title} » n’est plus dans sa liste`, 'staff');
      this._event?.('duo.joinExpired', { ownerId: owner.id, requesterId: requester.id, entryId: song.entryId, reason, ...(open ? { open: true } : {}) });
    }
    return requests.length;
  }

  // Une invitation de duo ne retient jamais un titre, comme une demande : à
  // son tour, il part en solo dans KaraFun et l'invitation expire. L'invitée
  // et l'auteur sont prévenus.
  _expireInvite(owner, song) {
    const d = song?.duet;
    if (!d || d.state !== 'pending') return false;
    const partner = this.people.get(d.partnerId);
    delete song.duet;
    const guest = partner?.name || 'son invité';
    if (partner) this.notify(partner.id, 'inviteExpired', { name: owner.name, title: song.title });
    this.notify(owner.id, 'inviteUnanswered', { name: guest, title: song.title });
    this.note(`L’invitation de duo ${/^[aeiouyàâéèêëîïôûùh]/i.test(owner.name) ? 'd’' : 'de '}${owner.name} à ${guest} a expiré : « ${song.title} » est parti dans KaraFun, ${owner.name} le chante en solo`, 'staff');
    this._event?.('duo.inviteExpired', { ownerId: owner.id, partnerId: d.partnerId, entryId: song.entryId || null });
    return true;
  }

  // ------------------------------------------------------------------ duos ouverts
  // « Qui veut chanter en duo avec moi ? » : un titre de la liste cherche un
  // partenaire dans toute la salle (song.duet = { state: 'open', openedAt,
  // excludedIds }, sans partenaire ; `excludedIds`, facultatif : personnes
  // qui ne peuvent plus postuler, _reopenCall, ou candidat que l'auteur a
  // refusé, answerDuetJoin). Une personne peut en ouvrir plusieurs, un par
  // titre. Les volontaires postulent, avec leur niveau, de
  // 1 à 3 (son auteur ne donne plus le sien : retours d'essai du 7 décembre
  // 2026) : une candidature est une demande de duo (song.duoRequests,
  // requestDuetJoin), quelle que soit leur table ; l'auteur choisit
  // (answerDuetJoin) et le titre devient un duo né de cet appel (`call`), qui
  // se rouvre si l'invité s'en va avant l'envoi (_reopenCall). Comme une
  // invitation sans réponse, il ne retient jamais le
  // titre sur scène : il passe comme un solo. Son envoi à KaraFun attend,
  // pendant la chanson en cours, la réponse (duoAwaitsAnswer, sync() du
  // serveur) ; à l'envoi, sans choix de l'auteur, le candidat qui connaît le
  // mieux la chanson est pris, parmi ceux que la file prendrait avec lui
  // (_settleOpenCall), et sinon, il part en solo (_expireOpenDuet, à l'accusé
  // de KaraFun). Exception, « Duos
  // uniquement » : il ne part pas sans partenaire (_openHeld), et attend le
  // choix de son auteur. Demande du 6 décembre 2026 ; avant, le premier
  // volontaire devenait l'invité (acceptOpenDuet, gardé pour les anciens journaux).

  // « Duos uniquement » du bar (settings.duoOnly), branché par le serveur sur
  // `duoOnlyRule`, comme le journal sur `onEvent`.
  _duoOnly() {
    return typeof this.duoOnlyRule === 'function' && !!this.duoOnlyRule();
  }

  // Titre qui ne part pas : duo ouvert encore sans partenaire, en « Duos uniquement ».
  _openHeld(song) {
    return song?.duet?.state === 'open' && this._duoOnly();
  }

  // Duo d'un titre pour les empreintes de la file : un duo ouvert passe comme
  // un solo, sauf en « Duos uniquement » ; ouvrir ou fermer la demande ne
  // relance donc ni l'optimiseur ni ne défait l'ordre du bar.
  _duetKey(song) {
    const d = song?.duet;
    if (!d) return null;
    return d.state === 'open' ? (this._duoOnly() ? 'open' : null) : d;
  }

  // Duos ouverts des personnes présentes, du plus récent au plus ancien.
  // `note` : ce que l'auteur dit chercher (openDuet), ou null.
  openDuets() {
    const out = [];
    for (const owner of this.people.values()) {
      if (owner.withdrawnAt) continue;
      for (const song of this.songsOf(owner)) {
        if (song.duet?.state === 'open') {
          out.push({ owner, song, entryId: song.entryId, openedAt: Number(song.duet.openedAt) || 0, note: song.duet.note || null });
        }
      }
    }
    return out.sort((a, b) => b.openedAt - a.openedAt);
  }

  // Un titre du catalogue (`song`, ajouté à la fin de la liste comme un duo)
  // ou un titre déjà dans la liste (`entryId`). Plusieurs à la fois, un par
  // titre, jamais pour une place sans prénom. Les demandes de duo déjà faites
  // sur ce titre deviennent des candidatures. Le niveau qu'envoie encore une
  // page en cache est ignoré (retours d'essai du 7 décembre 2026).
  // `note` (demande du gérant du 20 décembre 2026) : quelques mots libres et
  // facultatifs sur ce que l'auteur cherche (« une voix féminine »), lus par
  // toute la salle ; nettoyés comme le petit mot d'un refus (shortText), sans
  // refus. La note suit l'appel : gardée par le duo qui en naît (`call.note`,
  // answerDuetJoin), rendue s'il se rouvre (_reopenCall), partie avec lui. Le
  // journal de la soirée note qu'il y en a une, jamais son texte.
  openDuet(p, { song = null, entryId = null, note = null } = {}) {
    if (p.nameRequired) throw new Error('Indique d’abord ton prénom.');
    let target;
    if (song) {
      this.chooseSong(p, song, 'append');
      target = this.songsOf(p).at(-1);
    } else {
      target = this.songsOf(p).find(item => item.entryId === String(entryId || ''));
      if (!target) throw new Error('Ce titre n’est plus en attente : il est peut-être déjà dans KaraFun.');
      if (target.duet) throw new Error('Ce titre est déjà prévu en duo.');
    }
    const said = shortText(note);
    target.duet = { state: 'open', openedAt: Date.now(), ...(said ? { note: said } : {}) };
    // Il passe comme un solo ; en « Duos uniquement », il attend sans faire
    // tomber les gestes du bar (une ligne placée reprend sa place à l'acceptation).
    this._refreshDuetViews();
    this.version++;
    this._event('duo.openRequested', { personId: p.id, entryId: target.entryId, fromCatalog: !!song, ...(said ? { note: true } : {}) });
    this.note(`${this.personRef(p)} cherche un partenaire pour chanter « ${target.title} » en duo${said ? ` (note : « ${said} »)` : ''}`);
    return target;
  }

  // L'auteur ne cherche plus de partenaire : le titre reste dans sa liste, en solo.
  closeOpenDuet(p, entryId) {
    const song = this.songsOf(p).find(item => item.entryId === String(entryId || ''));
    if (song?.duet?.state !== 'open') throw new Error('Cette demande de duo n’est plus ouverte.');
    this._closeOpen(p, song, 'self', p.id);
    // Ses candidats apprennent que l'appel est fermé.
    this._closeJoinRequests(p, song, 'closed', undefined, true);
    this._refreshDuetViews();
    this.version++;
    this.note(`${p.name} ne cherche plus de partenaire pour « ${song.title} » : le titre reste en solo`);
    return song;
  }

  // Demande fermée sans volontaire : geste de l'auteur (`self`), titre retiré
  // (`removed`) ou départ de l'auteur (`left`).
  _closeOpen(owner, song, reason, by = null) {
    if (song?.duet?.state !== 'open') return false;
    delete song.duet;
    this._event?.('duo.openClosed', { ...(by ? { personId: by } : {}), ownerId: owner.id, entryId: song.entryId || null, reason });
    return true;
  }

  // Règle d'avant le 6 décembre 2026, gardée pour rejouer les anciens
  // journaux (duo.openAccepted) : le premier volontaire devient l'invité du
  // duo, quelle que soit sa table. Comme une invitation acceptée (answerDuet) :
  // il garde ses propres titres et son tour, seul l'auteur dépense le sien.
  // Les suivants sont refusés. Ce duo ne se rouvre pas (pas de `call`), comme
  // alors. Les téléphones postulent désormais (requestDuetJoin).
  acceptOpenDuet(q, ownerId, entryId) {
    if (q.nameRequired) throw new Error('Indique d’abord ton prénom.');
    if (q.withdrawnAt) throw new Error('Cette personne a été marquée partie. Demande au bar de la réactiver.');
    const owner = this.people.get(String(ownerId || ''));
    if (!owner || owner.withdrawnAt) throw new Error('Ce chanteur n’est plus dans la file.');
    if (owner.id === q.id) throw new Error('C’est déjà ton titre.');
    // Titre parti dans KaraFun (en solo) ou retiré par son auteur : dans les
    // deux cas, la demande est close.
    const song = this.songsOf(owner).find(item => item.entryId === String(entryId || ''));
    if (!song) throw new Error('Cette demande de duo n’est plus ouverte.');
    // Second appui du même volontaire (réponse perdue, double appui) : c'est fait.
    if (this._joinedOpenDuet(q, song)) return song;
    if (song.duet?.state !== 'open') throw new Error(song.duet ? 'Quelqu’un a déjà rejoint ce duo.' : 'Cette demande de duo n’est plus ouverte.');
    // Demandes pour rejoindre ce titre restées d'avant : un seul partenaire.
    const others = this._joinRequests(song).filter(row => row.fromId !== q.id);
    this._becomePartner(owner, song, { partnerId: q.id, state: 'accepted' });
    for (const row of others) this.notify(row.fromId, 'joinRefused', { name: owner.name, title: song.title });
    this.version++;
    this._event('duo.openAccepted', { personId: q.id, ownerId: owner.id, partnerId: q.id, entryId: song.entryId });
    this.note(`${this.personRef(q)} rejoint ${owner.name} en duo sur « ${song.title} » : seul ${owner.name} dépense son tour`);
    this.notify(owner.id, 'openAccepted', { name: q.name, title: song.title });
    return song;
  }

  // Ce volontaire chante déjà ce titre avec son auteur (le serveur répond
  // « ok » à un second « Je chante » avant même de regarder l'envoi en cours).
  _joinedOpenDuet(q, song) {
    return song?.duet?.state === 'accepted' && song.duet.partnerId === q.id;
  }

  // Un partenaire rejoint le titre de son auteur : demande de duo acceptée
  // ou directe (même table), candidature choisie à un duo ouvert, premier
  // volontaire d'un ancien journal. Comme une invitation acceptée
  // (answerDuet) : une ligne de l'ordre fixé par le bar qui devient un duo,
  // voir _guestJoined ; annoncé comme prochain, voir _duetOnAnnounced ;
  // « Pas prêt » en cours, le passage repoussé attend aussi l'invité
  // (_deferralWaitsFor). Un seul partenaire : les demandes restantes sur ce
  // titre sont closes (chaque appelant prévient leurs auteurs).
  // `keepAnnounced` : choix d'office à l'envoi (_settleOpenCall), d'un invité
  // avec qui la file prendrait ce duo (select) : le passage annoncé part tel
  // quel, en duo, avec sa dette et ce qu'il garde derrière lui, au lieu de
  // repasser par les règles de la file.
  _becomePartner(owner, song, duet, { keepAnnounced = false } = {}) {
    song.duet = duet;
    if (owner.song === song) this._guestJoined(owner);
    if (!keepAnnounced) this._duetOnAnnounced(owner, song);
    this._deferralWaitsFor(owner, song);
    delete song.duoRequests;
    this._refreshDuetViews();
  }

  // Duo du titre qui attend encore une réponse : duo ouvert sans partenaire
  // (avec ou sans candidats), invitation sans réponse, demandes de duo sans
  // réponse. Prochain passage annoncé pendant une chanson : le serveur
  // retient son envoi à KaraFun jusqu'à 30 s avant la fin estimée de la
  // chanson en cours (sync()) ; rien ne change sur scène ni dans l'ordre.
  // Demande du 6 décembre 2026 : l'appel partait dans KaraFun avant que
  // quiconque ait pu répondre.
  duoAwaitsAnswer(song) {
    const d = song?.duet;
    if (d) return d.state === 'open' || d.state === 'pending';
    return this._joinRequests(song).length > 0;
  }

  // Envoi d'un duo ouvert qui a des candidats, sans choix de son auteur (fin
  // de la retenue, ou scène libre) : le candidat qui connaît le mieux la
  // chanson devient l'invité, à égalité le premier arrivé ; sans niveau (page
  // en cache), il passe après ceux qui en ont un. Seulement un candidat
  // présent et prêt (_mayStepIn) que `fits` accepte (select : la file
  // prendrait ce duo d'elle-même, ou le candidat peut suivre ce passage à sa
  // place). Le passage garde sa place (select). Aucun
  // ne convient : le titre part en solo, ses candidatures expirent à l'accusé
  // de KaraFun (_expireOpenDuet). Rend vrai si un duo s'est formé. Appelé par
  // select({ sending }) seulement, jamais par l'annonce du passage suivant
  // (reserveNext).
  _settleOpenCall(owner, song, fits) {
    if (song?.duet?.state !== 'open' || !owner || owner.withdrawnAt) return false;
    const best = this._joinRequests(song).filter(row => this._mayStepIn(this.people.get(row.fromId)))
      .sort((a, b) => (duetLevel(b.level) || 0) - (duetLevel(a.level) || 0) || (Number(a.at) || 0) - (Number(b.at) || 0))
      .find(row => fits(this.people.get(row.fromId)));
    if (!best) return false;
    this.answerDuetJoin(owner, song.entryId, best.fromId, true, { auto: true });
    return true;
  }

  // Candidat qu'un choix d'office peut prendre : présent (ni « peut-être
  // parti », ni titre passé faute de « Je suis là ») et prêt (pas de « Pas
  // prêt » en cours). Relecture (passe 9) : une candidate « peut-être
  // partie » était prise, et l'envoi effaçait l'alerte du bar.
  _mayStepIn(p) {
    return !!p && !p.withdrawnAt && !this._unready(p) && !p.maybeGone && !this._isPresenceRetry(p);
  }

  // Passage que le bar garde à sa place pour le choix d'office (select), comme
  // pour un choix de l'auteur (_duetOnAnnounced, _guestJoined) : `head`,
  // priorité du bar ou titre revenu de KaraFun annoncés ; `anchor`, ligne
  // placée par le bar, annoncée ou non (_pick la rend avant toute règle) ;
  // `line`, autre ligne de l'ordre fixé, qui ne garde sa place qu'avec une
  // invitée qui peut la suivre (_guestEarly). Sinon null. Relecture (passe
  // 10) : une ligne non annoncée prenait un candidat qui venait de chanter,
  // une ligne gardée devant un geste du bar un candidat déjà passé dans le tour.
  _barKeeps(owner) {
    if (!owner) return null;
    const head = this.reservedNext;
    if (head?.personId === owner.id && (head.byStaff || this._asPulled(head)?.pulled)) return 'head';
    if (!this.manualOrder.includes(owner.id)) return null;
    return this._manualAnchors().has(owner.id) ? 'anchor' : 'line';
  }

  // Candidat d'un passage que le bar garde (_barKeeps), ou que la file ne
  // prendrait pas d'elle-même (select) : sans enfreindre
  // l'espacement depuis sa dernière montée sur scène ni le plafond de
  // passages du tour, sauf si le passage `sel` ouvre un tour neuf (ses
  // compteurs repartent de zéro, comme dans _pick). Relecture (passe 8) : le
  // meilleur niveau était pris même s'il venait de chanter.
  _canJoinNow(p, sel) {
    const cap = this._roundCap();
    if (cap > 0 && !sel?.roundResets && (this.roundApps.get(p.id) || 0) >= cap) return false;
    const seen = p.lastAppearanceTurn || 0;
    return !seen || seen <= this.appearanceSerial - Math.max(2, this._spacing());
  }

  // Duo qui perd son partenaire avant l'envoi : le titre redevient un appel
  // à toute la salle, avec une nouvelle heure (les téléphones l'annoncent de
  // nouveau). Duo né d'un appel (`duet.call`) dont l'invité se retire
  // (`left`) ou part (`departed`) ; tout duo dont l'auteur change de
  // partenaire (`owner`, reopenCall) ; en « Duos uniquement », aussi une
  // invitation refusée (`declined`), quittée ou laissée par un départ, pour
  // que son auteur ne chante pas seul (retours d'essai du 7 décembre 2026).
  // Qui a refusé, s'est retiré ou est remplacé ne peut plus postuler
  // (`excludedIds`, cumulés d'une réouverture à l'autre) ; une personne
  // partie, qui ne peut plus postuler, n'y est pas ajoutée. Un duo sans appel
  // (`fromInvite` au journal : invitation, demande « Duo ? », ancien journal)
  // ne s'ouvre que sur un titre que l'appel peut annoncer à toute la salle
  // (_mayAnnounce). Les candidats non choisis n'ont pas été prévenus du
  // choix : ils retrouvent l'appel. `duet` : le duo qui vient d'être défait
  // (song.duet est déjà effacé).
  _reopenCall(owner, song, duet, by) {
    if (!duet || !song || song.duet || !this._mayReopen(song, duet, by)) return false;
    const earlier = Array.isArray(duet.call?.excludedIds) ? duet.call.excludedIds : [];
    const excludedIds = [...new Set([...earlier, ...(by !== 'departed' && duet.partnerId ? [duet.partnerId] : [])])];
    // La note de l'appel d'origine revient avec lui (un duo né d'une invitation n'en a pas).
    const note = shortText(duet.call?.note);
    song.duet = { state: 'open', openedAt: Date.now(), ...(excludedIds.length ? { excludedIds } : {}), ...(note ? { note } : {}) };
    this._event?.('duo.openReopened', { ...(by === 'owner' ? { personId: owner.id } : {}), ownerId: owner.id,
      entryId: song.entryId || null, partnerId: duet.partnerId || null, by, ...(duet.call ? {} : { fromInvite: true }) });
    return true;
  }

  // Règle de _reopenCall, lue aussi par la page de l'invité avant qu'il se
  // retire (`left`) : sa confirmation dit si l'appel se rouvre. Un titre en
  // route vers KaraFun (_inFlight) part tel quel : l'accusé fermerait aussitôt
  // l'appel rouvert, après que son auteur a lu « ouvert à toute la salle »
  // (relecture, passe 12).
  _mayReopen(song, duet, by) {
    return !!duet && !this._inFlight(song) && (!!duet.call || ((by === 'owner' || this._duoOnly()) && this._mayAnnounce(song)));
  }

  // Titre d'un envoi à KaraFun qui attend son accusé : règle branchée par le
  // serveur (`sendingRule`) ; sans elle, aucun.
  _inFlight(song) {
    return typeof this.sendingRule === 'function' && !!this.sendingRule(song);
  }

  // Titre qu'un appel peut annoncer à toute la salle : règle branchée par le
  // serveur (`openCallRule` : texte reçu du catalogue) ; sans elle, tous.
  _mayAnnounce(song) {
    return typeof this.openCallRule !== 'function' || !!this.openCallRule(song);
  }

  // Personne qui ne peut plus postuler à cet appel (_reopenCall, ou candidat
  // que l'auteur a refusé : answerDuetJoin).
  _excludedFrom(song, personId) {
    const ids = song?.duet?.state === 'open' ? song.duet.excludedIds : null;
    return Array.isArray(ids) && ids.includes(personId);
  }

  // « Changer de partenaire » : l'auteur d'un duo pas encore envoyé, accepté
  // ou invitation encore sans réponse, laisse son partenaire et cherche
  // quelqu'un d'autre dans toute la salle (retours d'essai du 7 décembre
  // 2026 ; avant, « Rouvrir l'appel », d'un duo né d'un appel seulement). Le
  // partenaire est prévenu comme d'une annulation et ne peut plus postuler.
  // « Chanter seul » ou « Annuler duo » reste l'annulation (cancelDuet).
  reopenCall(owner, entryId) {
    const song = this.songsOf(owner).find(item => item.entryId === String(entryId || ''));
    const d = song?.duet;
    if (!d?.partnerId || !['pending', 'accepted'].includes(d.state)) throw new Error('Ce titre n’a pas de partenaire à remplacer.');
    // Refusé avant de défaire le duo, comme par le serveur (assertNotSending).
    if (this._inFlight(song)) throw new Error('Ce titre est en cours d’envoi à KaraFun : le duo n’est plus possible.');
    if (!d.call && !this._mayAnnounce(song)) throw new Error('Retrouve ce titre dans le catalogue avant de chercher un duo.');
    const partner = this.people.get(d.partnerId);
    delete song.duet;
    this._guestLeft(d);
    // Un passage repoussé (« Pas prêt ») n'attend plus l'invité.
    this._dropDeferredGuest(owner, d.partnerId, song.entryId);
    this._reopenCall(owner, song, d, 'owner');
    this._refreshDuetViews();
    this.version++;
    this.note(`${owner.name} cherche un autre partenaire pour « ${song.title} »${partner ? ` (sans ${partner.name})` : ''} : l’appel est rouvert`);
    if (partner) this.notify(partner.id, 'duoCancelled', { name: owner.name, title: song.title });
    return song;
  }

  // Personne n'a rejoint le duo ouvert à son tour : le titre est parti en solo
  // dans KaraFun, la demande se ferme et l'auteur est prévenu (comme _expireInvite).
  // `applicants` : candidatures closes à cet envoi, aucune que la file
  // prenait à ce moment-là (_settleOpenCall) ; l'auteur l'apprend une fois.
  _expireOpenDuet(owner, song, applicants = 0) {
    if (song?.duet?.state !== 'open') return false;
    delete song.duet;
    this.notify(owner.id, 'openUnanswered', { title: song.title, ...(applicants ? { applicants } : {}) });
    this.note(applicants ?
      `Aucun candidat ne pouvait chanter tout de suite avec ${owner.name} : « ${song.title} » est parti dans KaraFun, ${owner.name} le chante en solo` :
      `Personne n’a rejoint le duo ouvert ${/^[aeiouyàâéèêëîïôûùh]/i.test(owner.name) ? 'd’' : 'de '}${owner.name} : « ${song.title} » est parti dans KaraFun, ${owner.name} le chante en solo`, 'staff');
    this._event?.('duo.openExpired', { ownerId: owner.id, entryId: song.entryId || null });
    return true;
  }

  inviteDuet(p, partnerId, song) {
    const q = this.people.get(partnerId);
    if (!q || q.id === p.id) throw new Error('Partenaire introuvable.');
    // Marquée partie après l'ouverture de la liste des partenaires (qui ne la
    // propose plus) : refusée, comme l'auteur parti d'une demande de duo. Son
    // départ a effacé ses invitations ; aucune ne doit en recréer, et à la
    // même table, aucun duo direct avec elle.
    if (q.withdrawnAt) throw new Error('Ce chanteur est parti : choisis un autre partenaire.');
    this.chooseSong(p, song, 'append');
    // Comme un titre solo, un duo est ajouté à la fin de la liste. Une personne
    // peut ensuite réordonner ses titres si elle souhaite le chanter plus tôt.
    const duetSong = this.songsOf(p).at(-1);
    // Le Comptoir est une table physique, mais chaque soliste y est un groupe
    // indépendant : il doit accepter l'invitation comme à une autre table.
    const sameGroup = p.group === q.group;
    duetSong.duet = { partnerId: q.id, state: sameGroup ? 'accepted' : 'pending' };
    this._refreshDuetViews();
    this._event('duo.invited', { personId: p.id, entryId: duetSong.entryId, ownerId: p.id, partnerId: q.id, sameGroup });
    this.note(sameGroup ?
      `${p.name} a prévu un duo avec ${q.name} sur « ${duetSong.title} »` :
      `${p.name} invite ${q.name} en duo sur « ${duetSong.title} »`);
    // Même table : duo direct, sans réponse demandée. Le téléphone de
    // l'invitée le signale (sauf s'il gère aussi l'auteur du titre).
    if (sameGroup) this.notify(q.id, 'duoAdded', { name: p.name, fromId: p.id, title: duetSong.title, entryId: duetSong.entryId });
    return duetSong;
  }

  // Titre annoncé comme prochain alors qu'il partait en solo, devenu un duo
  // accepté : invitation acceptée, duo ouvert rejoint, demande de duo
  // acceptée, duo direct de la même table, ou duo de sa liste devenu son
  // titre en cours (liste réordonnée, titre retiré par elle ou par le bar :
  // _currentChanged, removeSong, staffRemove). Le duo repasse par les règles
  // de la file (premiers passages, espacement, plafond du tour). Une priorité
  // du bar, ou une ligne de l'ordre qu'il a fixé, tient. Sinon la personne qui
  // venait de chanter remontait aussitôt sur scène avec ce duo (relecture,
  // passes 7 et 8). Même chose, ligne fixée comprise, quand le titre devenu
  // son titre en cours est celui de son « Pas prêt » (le report suit le
  // titre, que la liste réordonnée avait mis plus loin) : retenue par ce
  // report, elle restait annoncée, la file et les téléphones le disaient
  // jusqu'au balayage suivant (relecture, passe 12).
  // Un titre revenu de KaraFun en tête (`pulledBack`, ou annoncé juste après
  // sa priorité, `pulled`, ou gardé tel quel, `back`) tient comme une ligne du
  // bar : personne arrivé depuis ne passe devant lui. Si l'invitée vient de
  // chanter, il ne peut pas la suivre : il attend en simple report, comme un
  // tel titre qui tombe de la chaîne (_dropBehind). Sinon il passait derrière
  // de nouvelles tables (relecture, passe 27).
  _duetOnAnnounced(owner, song) {
    const head = this.reservedNext;
    if (head?.personId !== owner?.id || head.byStaff || owner.song !== song) return;
    const back = !!this._asPulled(head)?.pulled;
    if (this._isDeferred(owner)) { this._passNext(); return; }
    if (song?.duet?.state !== 'accepted' || this.manualOrder.includes(owner.id)) return;
    if (back && !this._lineOf(owner.id).some(pid => this._justSang().includes(pid))) return;
    this._passNext();
    if (back && !this._inChain(owner.id)) this._dropBehind(head);
  }

  // `decline` (refus seulement, B1) : `{ reason, message }` envoyés par la page,
  // nettoyés par `declineWhy` ; absent (rejeu, ancienne version, page en cache),
  // le refus reste celui d'avant, sans raison.
  answerDuet(q, accept, entryId, decline = null) {
    const invitations = this.duetInvites(q);
    if (!entryId && invitations.length > 1) throw new Error('Choisis l’invitation à laquelle répondre.');
    const inv = entryId ? invitations.find(x => x.entryId === String(entryId)) : invitations[0];
    if (!inv) throw new Error('Pas d\'invitation en cours.');
    const p = this.people.get(inv.fromId);
    const song = inv.song;
    if (!p || song.duet?.partnerId !== q.id || song.duet.state !== 'pending') throw new Error('Invitation expirée.');
    const { why, message } = accept ? { why: null, message: null } : declineWhy(decline);
    // Le journal garde le code et un booléen, jamais le texte du petit mot.
    this._event('duo.answered', { personId: q.id, entryId: song.entryId, ownerId: p.id, partnerId: q.id, accepted: !!accept,
      ...(why ? { why } : {}), ...(message ? { withMessage: true } : {}) });
    if (accept) {
      song.duet.state = 'accepted';
      // Ligne de l'ordre fixé par le bar qui devient un duo : voir _guestJoined.
      if (p.song === song) this._guestJoined(p);
      this._duetOnAnnounced(p, song);
      // Passage repoussé (« Pas prêt ») pendant que l'invitation attendait :
      // il attend désormais aussi l'invitée, comme un duo reporté (inverse de
      // leaveDuet). Sinon son solo partirait avant, et le duo juste après.
      this._deferralWaitsFor(p, song);
      this.note(`${q.name} accepte le duo avec ${p.name} : seul ${p.name} dépense son tour`);
      // L'invitant est prévenu, comme joinAccepted et openAccepted (B1).
      this.notify(p.id, 'duoAccepted', { name: q.name, title: song.title });
    } else {
      const d = song.duet;
      delete song.duet;
      // « Duos uniquement » : l'invitation refusée devient un appel à toute
      // la salle, sans la personne qui l'a refusée (_reopenCall) ; sinon, le
      // solo de son auteur.
      const reopened = this._reopenCall(p, song, d, 'declined');
      // Note du bar (tableau de B3) : la réponse toute faite citée, le petit
      // mot seulement signalé, jamais son contenu.
      const said = why ? ` (« ${DECLINE_REASONS[why]} »)` : '';
      this.note(`${q.name} décline le duo${said}${message ? ', avec un petit mot' : ''} : ${reopened ? `l’appel de ${p.name} est ouvert à toute la salle` : `${p.name} chantera en solo`}`);
      this.notify(p.id, 'duoRefused', { name: q.name, title: song.title, ...(why ? { why } : {}), ...(message ? { message } : {}),
        ...(reopened ? { reopened: true } : {}) });
    }
    this._refreshDuetViews();
    this.version++;
  }

  _cancelDuet(owner, notify, entryId, by = null) {
    const song = entryId ? this.songsOf(owner).find(s => s.entryId === String(entryId)) : this.songsOf(owner).find(s => s.duet);
    const d = song?.duet;
    if (!d) return;
    const q = this.people.get(d.partnerId);
    delete song.duet;
    this._guestLeft(d);
    // Un passage repoussé (« Pas prêt ») n'attend plus l'invitée.
    this._dropDeferredGuest(owner, d.partnerId, song.entryId);
    this._refreshDuetViews();
    this._event('duo.cancelled', { personId: by, entryId: song.entryId, ownerId: owner.id, partnerId: d.partnerId });
    if (notify) {
      this.note(`Duo annulé (${owner.name}${q ? ' & ' + q.name : ''})`);
      if (q) this.notify(q.id, 'duoCancelled', { name: owner.name, title: song.title });
    }
    this.version++;
  }

  // Duos acceptés où cette personne est invitée, titres encore dans la liste
  // de leur auteur.
  guestDuetsOf(q) {
    const out = [];
    for (const owner of this.people.values()) {
      for (const song of this.songsOf(owner)) {
        if (song.duet?.partnerId === q.id && song.duet.state === 'accepted') out.push({ ownerId: owner.id, entryId: song.entryId, song });
      }
    }
    return out;
  }

  // « Annuler duo » : sur son titre, l'auteur annule ; invitée, on refuse
  // l'invitation ou on se retire du duo accepté. Sans titre précis, un seul
  // duo doit correspondre : jamais celui d'un autre titre de la personne.
  cancelDuet(p, entryId) {
    const key = entryId ? String(entryId) : null;
    const own = this.songsOf(p).filter(s => s.duet && (!key || s.entryId === key));
    const invites = this.duetInvites(p).filter(x => !key || x.entryId === key);
    const guest = this.guestDuetsOf(p).filter(x => !key || x.entryId === key);
    if (own.length + invites.length + guest.length > 1 && !key) throw new Error('Choisis le duo à annuler.');
    if (own[0]?.duet.state === 'open') return this.closeOpenDuet(p, own[0].entryId);
    if (own[0]) return this._cancelDuet(p, true, own[0].entryId, p.id);
    if (invites[0]) return this.answerDuet(p, false, invites[0].entryId);
    if (guest[0]) return this.leaveDuet(p, guest[0].ownerId, guest[0].entryId);
    throw new Error('Duo introuvable.');
  }

  // L'invitée d'un duo accepté change d'avis avant l'envoi à KaraFun : le
  // titre redevient le solo de son auteur. Rien n'est encore compté, les
  // tours ne changent pas ; les lignes de l'ordre fixé sorties pour ce duo,
  // la sienne comprise, y reviennent (_guestLeft).
  leaveDuet(guest, ownerId, entryId) {
    const owner = this.people.get(String(ownerId || ''));
    const song = owner && this.songsOf(owner).find(s => s.entryId === String(entryId || ''));
    const d = song?.duet;
    if (!d || d.partnerId !== guest.id) throw new Error('Duo introuvable.');
    if (d.state === 'pending') { this.answerDuet(guest, false, song.entryId); return { stage: 'planned', owner, song }; }
    delete song.duet;
    this._guestLeft(d);
    // Un passage repoussé (« Pas prêt ») n'attend plus l'invitée.
    this._dropDeferredGuest(owner, guest.id, song.entryId);
    this._event?.('duo.left', { ownerId: owner.id, guestId: guest.id, entryId: song.entryId, sent: false });
    // Duo né d'un appel, ou toute invitation en « Duos uniquement » : l'appel
    // se rouvre pour d'autres candidats, sans elle (demande du 6 décembre
    // 2026, retours du 7) ; sinon, le solo de son auteur.
    const reopened = this._reopenCall(owner, song, d, 'left');
    this._refreshDuetViews();
    this.version++;
    this.note(reopened ? `${guest.name} se retire du duo avec ${owner.name} sur « ${song.title} » : l’appel de ${owner.name} est rouvert pour d’autres candidats` :
      `${guest.name} se retire du duo avec ${owner.name} sur « ${song.title} » : ${owner.name} le chantera en solo`);
    this.notify(owner.id, 'duoLeft', { name: guest.name, title: song.title, sent: false, ...(reopened ? { reopened: true } : {}) });
    return { stage: 'planned', owner, song, ...(reopened ? { reopened: true } : {}) };
  }

  // Duo déjà chargé dans KaraFun dont l'invitée se retire (elle-même, son
  // auteur avec « Chanter seul », ou le bar qui la marque partie). Le titre
  // garde sa place dans KaraFun, qui affiche encore les deux noms : aucune
  // commande n'est envoyée. Il devient le solo de son auteur, et l'invitée
  // récupère la part de tour que le duo lui avait comptée, ainsi que la place
  // ou la priorité que le bar avait donnée à son propre titre, terminée à
  // l'envoi du duo (reçu `placedUndo`, _restorePlaced) : elle ne monte
  // finalement pas sur scène. `keepLabel` : envoi encore sans accusé,
  // reconnu par KaraFun sous l'ancien nom. `started` : passage déjà monté sur
  // scène, dont le titre va être repris (copie prête d'une relance ⏮) :
  // l'invitée y a chanté, ce passage lui reste compté, comme à son auteur ;
  // seule la reprise se fait sans elle. Rien de ce que l'accusé a décidé
  // pour elle n'est alors revu (part de tour, ordre fixé, reports, présence),
  // et ce n'est pas un départ de duo au journal.
  leaveSentDuet(sel, guestId, { by = 'guest', keepLabel = false, started = false } = {}) {
    const gid = String(guestId || '');
    const owner = this.people.get(sel?.ids?.[0]);
    const index = sel?.ids ? sel.ids.indexOf(gid) : -1;
    if (!owner || index < 1) throw new Error('Duo introuvable.');
    const guest = this.people.get(gid);
    const guestName = guest?.name || sel.names?.[index] || '?';
    if (started) { /* passage chanté : rien à rendre */ }
    else if (sel.turnCredit && !sel.turnCredit.rolledBack) this._dropPartnerCredit(sel, gid, owner);
    else if (!sel.turnCredit) this._dropPendingCycle(sel, gid, owner);
    sel.ids = sel.ids.filter(pid => pid !== gid);
    // Le titre n'est plus un duo : revenu dans la liste de son auteur (« Pas
    // prêt », fermeture), il repart en solo. Envoi sans accusé : le titre de
    // la liste (le même, ou sa copie relue après un redémarrage) aussi.
    const entryId = sel.song?.entryId;
    const dropped = [];
    for (const song of [sel.song, ...this.songsOf(owner).filter(s => entryId && s.entryId === entryId)]) {
      if (song?.duet?.partnerId !== gid) continue;
      dropped.push(song.duet);
      delete song.duet;
    }
    this._refreshDuetViews();
    sel.consumedIds = (sel.consumedIds || [owner.id]).filter(pid => pid !== gid);
    if (Array.isArray(sel.names)) sel.names = sel.names.filter((name, i) => i !== index);
    if (sel.ids.length < 2) delete sel.kind;
    sel.group = owner.group;
    sel.groups = [owner.group];
    if (!keepLabel) sel.label = this.passageLabel([owner.id]);
    // La présence confirmée par l'invitée seule ne vaut plus pour l'auteur, sauf
    // pour un passage déjà chanté (`started`) : l'auteur sort de scène avec lui.
    if (!started && sel.presenceConfirmed && this.opts.requirePresence && !this._confirmedRecently(owner)) sel.presenceConfirmed = false;
    const title = sel.song?.title || '';
    if (by === 'owner') {
      this.note(`${owner.name} chantera « ${title} » en solo, sans ${guestName} : KaraFun affiche encore les deux noms`, 'staff');
      this.notify(gid, 'duoCancelled', { name: owner.name, title });
    } else {
      this.note(by === 'staff' ?
        `${guestName} est parti : ${owner.name} chantera « ${title} » en solo. KaraFun affiche encore les deux noms` :
        `${guestName} se retire du duo avec ${owner.name} sur « ${title} », déjà dans KaraFun : ${owner.name} le chantera en solo. KaraFun affiche encore les deux noms`, 'staff');
      this.notify(owner.id, 'duoLeft', { name: guestName, title, sent: true });
    }
    // Rendu une seule fois : le reçu ne la rend plus si ce titre ressort
    // ensuite de KaraFun sans être chanté (rollbackUnplayed). Marquée partie
    // par le bar (`staff`, juste avant son départ) : rien à lui rendre.
    if (Array.isArray(sel.placedUndo)) {
      const placed = sel.placedUndo.filter(record => record?.personId === gid);
      sel.placedUndo = sel.placedUndo.filter(record => record?.personId !== gid);
      if (!sel.placedUndo.length) delete sel.placedUndo;
      if (by !== 'staff') this._restorePlaced(placed);
    }
    // Ce que l'accusé avait décidé parce qu'elle chantait dans ce passage
    // (titre retiré mis en simple report, son propre titre sorti de la chaîne,
    // report arrivé au bout retenu) est revu (_guestLeftSent). Marquée partie
    // par le bar, son propre titre ne revient pas. Passage déjà chanté
    // (`started`) : ces décisions restent.
    if (!started && sel.turnCredit && !sel.turnCredit.rolledBack) this._guestLeftSent(sel, gid, { own: by !== 'staff' });
    // Les lignes gardées sorties de l'ordre fixé quand le duo s'est formé
    // (_guestJoined, `unpinned`) reviennent, comme pour un duo défait avant
    // son envoi : la sienne, son passage n'étant plus compté
    // (_dropPartnerCredit), et celles des autres personnes qui ne sortaient
    // que parce qu'elle y chantait aussi. Celle de l'auteur, monté sur scène
    // avec ce titre, ne revient pas. Marquée partie par le bar, seule sa
    // propre ligne ne revient pas : elle quitte la soirée. Sinon la ligne
    // gardée de l'autre personne était perdue, alors que le même départ avant
    // l'envoi la rend (relecture, passe 6). Passage déjà chanté (`started`) :
    // comme pour un duo chanté jusqu'au bout, aucune ne revient.
    for (const duet of dropped) {
      if (by === 'staff' && Array.isArray(duet.unpinned)) duet.unpinned = duet.unpinned.filter(record => record?.pid !== gid);
      if (!started) this._guestLeft(duet);
    }
    // Passage déjà chanté : pas un départ de duo pour les statistiques de la
    // soirée, qui le gardent entier ; son départ de la soirée est déjà noté.
    if (!started) this._event?.('duo.left', { ownerId: owner.id, guestId: gid, entryId: sel.song?.entryId || null, sent: true, by });
    this.version++;
    return { owner, guest };
  }

  // Inverse de _addPartnerCredit et de la part de l'invitée dans _commit :
  // l'invitée revient à son état d'avant le duo, sauf ce qui a changé depuis
  // (même garde que rollbackUnplayed). Le reçu du titre ne la contient plus :
  // une annulation plus tard ne touchera que son auteur.
  _dropPartnerCredit(sel, gid, owner) {
    const { before, after } = sel.turnCredit;
    if (!before || !after) return;
    const guest = this.people.get(gid);
    const oldRow = (before.people || []).find(row => row.id === gid);
    const newRow = (after.people || []).find(row => row.id === gid);
    // Remontée sur scène depuis (son propre titre envoyé après le duo) :
    // ce passage-là reste compté, seuls les compteurs propres au duo bougent.
    const sangSince = !newRow || (guest?.lastAppearanceTurn || 0) !== (newRow.lastAppearanceTurn || 0);
    if (guest && oldRow && newRow) {
      for (const field of ['duetGuestCount', 'lastAppearanceTurn']) {
        if ((guest[field] || 0) === (newRow[field] || 0)) guest[field] = oldRow[field] || 0;
      }
    }
    const valueIn = (rows, key = gid) => new Map(Array.isArray(rows) ? rows : []).get(key);
    const put = (rows, value, key = gid) => {
      const map = new Map(rows);
      if (value === undefined) map.delete(key); else map.set(key, value);
      return [...map];
    };
    const resets = sel.roundResets ?? (sel.newPersonRound ? 1 : 0);
    // Un passage de moins dans le tour, si elle n'est pas remontée sur scène depuis.
    const untouched = !sangSince && Array.isArray(after.roundApps) && (this.roundApps.get(gid) || 0) === (valueIn(after.roundApps) || 0);
    if (untouched) {
      const left = (this.roundApps.get(gid) || 0) - 1;
      if (left > 0) this.roundApps.set(gid, left); else this.roundApps.delete(gid);
      after.roundApps = put(after.roundApps, this.roundApps.get(gid));
    }
    // Son répit avance comme pour tout le monde, sans les deux chansons du duo.
    if (valueIn(after.duetCooldowns) !== undefined && this.duetCooldowns.get(gid) === valueIn(after.duetCooldowns)) {
      const old = valueIn(before.duetCooldowns);
      if (old > 1) this.duetCooldowns.set(gid, old - 1); else this.duetCooldowns.delete(gid);
      after.duetCooldowns = put(after.duetCooldowns, this.duetCooldowns.get(gid));
    }
    // Hausse de roundUse due à ce passage (roundPeople est rendu à part) :
    // rien quand l'invitée était déjà comptée dans le tour (dette en cours
    // comprise). Ancien reçu sans ce relevé : un passage entier, comme avant.
    const charged = Array.isArray(sel.turnCredit.roundCharged) ? (valueIn(sel.turnCredit.roundCharged) || 0) : 1 / this.personWeight(gid);
    if (charged > 0 && Array.isArray(after.roundUse) && this.roundUse.has(gid) && this.roundUse.get(gid) === valueIn(after.roundUse)) {
      const left = this.roundUse.get(gid) - charged;
      if (left > EPS) this.roundUse.set(gid, left); else this.roundUse.delete(gid);
      after.roundUse = put(after.roundUse, this.roundUse.get(gid));
    }
    const wasCounted = !resets && Array.isArray(before.roundPeople) && before.roundPeople.includes(gid);
    if (untouched && Array.isArray(after.roundPeople) && after.roundPeople.includes(gid) && !wasCounted &&
        !((this.roundUse.get(gid) || 0) >= 1 - EPS)) {
      this.roundPeople.delete(gid);
      after.roundPeople = after.roundPeople.filter(pid => pid !== gid);
    }
    const wasOwed = resets ? (sel.owed || []).includes(gid) : Array.isArray(before.roundOwed) && before.roundOwed.includes(gid);
    if (untouched && wasOwed && Array.isArray(after.roundOwed) && !after.roundOwed.includes(gid) && this.people.has(gid)) {
      this.roundOwed.add(gid);
      after.roundOwed = [...after.roundOwed, gid];
    }
    // Table de l'invitée comptée pour ce passage : il reste celui de l'auteur.
    const groups = sel.groups || [sel.group];
    const guestGroup = guest?.group || groups.find(group => group !== owner.group);
    if (guestGroup && guestGroup !== owner.group && groups.includes(guestGroup)) {
      const served = this.tableServeCounts.get(guestGroup) || 0;
      if (served === (valueIn(after.tableServeCounts, guestGroup) || 0) && served > 0) {
        if (served > 1) this.tableServeCounts.set(guestGroup, served - 1); else this.tableServeCounts.delete(guestGroup);
        after.tableServeCounts = put(after.tableServeCounts, this.tableServeCounts.get(guestGroup), guestGroup);
        const hadRound = !sel.newGroupRound && Array.isArray(before.roundGroups) && before.roundGroups.includes(guestGroup);
        if (!hadRound) {
          this.roundGroups.delete(guestGroup);
          if (Array.isArray(after.roundGroups)) after.roundGroups = after.roundGroups.filter(group => group !== guestGroup);
        }
        // De même dans le cycle des premiers passages, où ce passage l'avait
        // fait passer. S'il fermait le cycle (vide après lui, `cycleClosing`),
        // le cycle reste ouvert sans sa table : sinon une deuxième personne de
        // la table de l'auteur passait avant elle (relecture). Les tables
        // parties depuis le choix de ce passage (`departures`, comme à
        // l'accusé : _commit) n'y reviennent pas, rouvertes ou non
        // (_presentGroups) ; sélection d'une ancienne sauvegarde : depuis le reçu.
        const hadCycle = Array.isArray(before.firstCycle) && before.firstCycle.includes(guestGroup);
        if (!hadCycle && Array.isArray(after.firstCycle) && after.firstCycle.includes(guestGroup) &&
            this.firstCycle.has(guestGroup)) {
          this.firstCycle.delete(guestGroup);
          after.firstCycle = after.firstCycle.filter(group => group !== guestGroup);
        } else if (!hadCycle && Array.isArray(after.firstCycle) && !after.firstCycle.length && !this.firstCycle.size &&
            Array.isArray(sel.cycleClosing) && sel.cycleClosing.includes(guestGroup)) {
          after.firstCycle = this._presentGroups(sel.cycleClosing.filter(group => group !== guestGroup),
            sel.departures ?? before.departures);
          this.firstCycle = new Set(after.firstCycle);
        }
      }
      const same = value => JSON.stringify(value) === JSON.stringify(groups);
      for (const list of [this.recentGroups, after.recentGroups]) {
        if (!Array.isArray(list)) continue;
        for (let i = list.length - 1; i >= 0; i--) if (same(list[i])) { list[i] = [owner.group]; break; }
      }
      if (same(this.lastGroup)) this.lastGroup = [owner.group];
      if (same(after.lastGroup)) after.lastGroup = [owner.group];
    }
    if (Array.isArray(before.people)) before.people = before.people.filter(row => row.id !== gid);
    if (Array.isArray(after.people)) after.people = after.people.filter(row => row.id !== gid);
  }

  // Duo encore en route vers KaraFun (pas d'accusé, ou envoi interrompu par
  // une mise à jour) dont l'invitée se retire : rien n'est encore compté,
  // mais le cycle des premiers passages noté au choix du passage, que
  // _commit applique tel quel, y fait passer sa table. Il est corrigé comme
  // pour un duo chargé (_dropPartnerCredit) : sa table n'y reste que si elle
  // y était déjà passée ; s'il fermait le cycle, celui-ci reste ouvert sans
  // elle. Sinon Bob, de sa table, perdait sa place, et le cycle se fermait
  // sans elle (relecture).
  _dropPendingCycle(sel, gid, owner) {
    const groups = sel.groups || [sel.group];
    const guestGroup = this.people.get(gid)?.group || groups.find(group => group !== owner.group);
    if (!guestGroup || guestGroup === owner.group || !groups.includes(guestGroup) || !Array.isArray(sel.firstCycle) ||
      this.firstCycle.has(guestGroup)) return;
    if (sel.firstCycle.includes(guestGroup)) sel.firstCycle = sel.firstCycle.filter(group => group !== guestGroup);
    else if (!sel.firstCycle.length && Array.isArray(sel.cycleClosing) && sel.cycleClosing.includes(guestGroup)) {
      sel.cycleClosing = sel.cycleClosing.filter(group => group !== guestGroup);
      sel.firstCycle = [...sel.cycleClosing];
    }
  }

  // Tour d'un passage : celui de son envoi à KaraFun (son reçu, ligne de son
  // chanteur), sinon `sel.turn` (passage fini, relevé par recordStage). Pas
  // le dernier passage du chanteur, peut-être son titre suivant déjà chargé
  // dans KaraFun. 0 : inconnu (soirée sauvegardée avant ce relevé), ou hors
  // du compteur actuel des passages.
  _passageTurn(sel) {
    const credit = sel?.turnCredit;
    const row = credit && !credit.rolledBack && Array.isArray(credit.after?.people) ?
      credit.after.people.find(item => item.id === sel.ids?.[0]) : null;
    const turn = row ? row.lastAppearanceTurn : sel?.turn;
    return Number.isSafeInteger(turn) && turn > 0 && turn <= this.appearanceSerial ? turn : 0;
  }

  // `sel` : passage déjà confirmé par KaraFun auquel le bar ajoute l'invité.
  // `inFlight` : passages déjà envoyés à KaraFun, pas encore chantés, où
  // figure l'invité. Si l'un d'eux est retiré de KaraFun, son annulation ne
  // doit pas effacer le passage en duo (voir _keepGuestCredit).
  staffCountPartner(ownerId, partnerId, sel = null, inFlight = []) {
    const owner = this.people.get(String(ownerId)), partner = this.people.get(String(partnerId));
    if (!owner || !partner || owner.id === partner.id || owner.withdrawnAt || partner.withdrawnAt) {
      throw new Error('Choisis un autre chanteur encore présent dans la salle.');
    }
    // QR ouvert sans prénom : « Solo 3 » ne doit jamais devenir un nom de duo.
    if (partner.nameRequired) throw new Error('Cette personne n’a pas encore saisi son prénom.');
    const row = this._creditRow(partner.id), serialBefore = this.appearanceSerial;
    // Reçu d'annulation (duo noté par erreur) : valeurs d'avant le duo, reçus
    // des titres concernés, puis valeurs posées par le duo (voir
    // staffUncountPartner). Sérialisable, il survit à un redémarrage.
    const clone = value => value == null ? null : JSON.parse(JSON.stringify(value));
    const record = { ownerId: owner.id, partnerId: partner.id, at: Date.now(), entryId: sel?.song?.entryId || null,
      serialBefore, before: this._duoFields(partner.id),
      creditBefore: sel?.turnCredit && !sel.turnCredit.rolledBack ? clone(sel.turnCredit) : null,
      inFlight: (Array.isArray(inFlight) ? inFlight : []).filter(other => other && other !== sel &&
        other.ids?.includes(partner.id) && other.turnCredit && !other.turnCredit.rolledBack)
        .map(other => ({ entryId: other.song?.entryId || null, creditBefore: clone(other.turnCredit) })) };
    this.duetCooldowns.set(partner.id, 2);
    partner.duetGuestCount = (partner.duetGuestCount || 0) + 1;
    // Au tour du passage noté, pas au dernier passage du chanteur : son titre
    // suivant, déjà chargé dans KaraFun puis passé sans être chanté, fait
    // redescendre le compteur des passages (rollbackUnplayed), et un tour
    // resté au-dessus rendait la soirée sauvegardée impossible à reprendre
    // (vérification de la troisième passe de la relecture finale).
    const turn = this._passageTurn(sel) || owner.lastAppearanceTurn || ++this.appearanceSerial;
    // Sans titre du partenaire en route dans KaraFun, son dernier passage ne
    // recule pas : un duo corrigé sur un passage ancien ne doit pas le faire
    // passer devant celles et ceux qui attendent depuis plus longtemps (règle
    // de patience de _pick).
    partner.lastAppearanceTurn = record.inFlight.length ? turn : Math.max(partner.lastAppearanceTurn || 0, turn);
    this.roundPeople.add(partner.id);
    this.roundApps.set(partner.id, (this.roundApps.get(partner.id) || 0) + 1);
    this.roundOwed.delete(partner.id);
    if (sel?.turnCredit && !sel.turnCredit.rolledBack) this._addPartnerCredit(sel.turnCredit, partner.id, row, serialBefore);
    for (const other of Array.isArray(inFlight) ? inFlight : []) {
      if (other && other !== sel && other.ids?.includes(partner.id) && other.turnCredit && !other.turnCredit.rolledBack) {
        this._keepGuestCredit(other.turnCredit, partner.id, this.appearanceSerial - serialBefore);
      }
    }
    // Le partenaire vient de monter sur scène : le passage annoncé avec lui
    // juste après est libéré, et la file choisit à nouveau le suivant (avec
    // l'espacement habituel, il chantera plus tard si d'autres attendent).
    // Une invitation encore sans réponse ne compte pas : ce passage annoncé
    // part en solo, sans le partenaire. Les lignes de l'ordre fixé où il
    // chante retrouvent aussi le calcul (_unpinSingers), y compris une place
    // donnée par le bar à son propre titre (priorité, déplacement) : il chante
    // avant elle, le geste prend fin (_endPlaced). Gardé dans le reçu : un duo
    // noté par erreur, annulé ou corrigé, le rend (staffUncountPartner).
    const ended = this._unpinSingers([partner.id]);
    if (ended.length) record.placed = ended;
    const reserved = this.reservedNext?.byStaff ? null : this.people.get(this.reservedNext?.personId);
    const reservedDuet = reserved?.song?.duet;
    const plainSings = q => !!q && !this.manualOrder.includes(q.id) && (q.id === partner.id ||
      (q.song?.duet?.state === 'accepted' && q.song.duet.partnerId === partner.id));
    if (reserved && !this.manualOrder.includes(reserved.id) && (reserved.id === partner.id ||
        (reservedDuet?.state === 'accepted' && reservedDuet.partnerId === partner.id))) this._passNext();
    // Même chose pour l'annonce gardée derrière un titre revenu de KaraFun
    // (`then`) : elle ne lui est plus rendue (relecture, passe 17).
    if (this.reservedNext?.then) {
      const { then, ...head } = this.reservedNext;
      const kept = this._pruneBehind(then, link => !link.byStaff && plainSings(this.people.get(link.personId)));
      this.reservedNext = kept ? { ...head, then: kept } : head;
    }
    record.after = this._duoFields(partner.id);
    record.serialAfter = this.appearanceSerial;
    if (sel) sel.staffDuo = record;
    this._event('duo.improvised', { entryId: sel?.song?.entryId || null, ownerId: owner.id, partnerId: partner.id });
    this.note(`Le bar a compté ${partner.name} en duo avec ${owner.name} : ${owner.name} dépense son tour ; ${partner.name} garde son titre mais attend deux autres chansons si possible`, 'staff');
    return partner;
  }

  // Ce que le duo improvisé change pour l'invité.
  _duoFields(pid) {
    const p = this.people.get(pid);
    return { duetGuestCount: p?.duetGuestCount || 0, lastAppearanceTurn: p?.lastAppearanceTurn || 0,
      cooldown: this.duetCooldowns.has(pid) ? this.duetCooldowns.get(pid) : null,
      inRound: this.roundPeople.has(pid), roundApps: this.roundApps.get(pid) || 0, owed: this.roundOwed.has(pid) };
  }

  // Duo noté par erreur : défait staffCountPartner. Comme rollbackUnplayed,
  // on ne revient que sur une valeur encore égale à celle posée par le duo ;
  // une correction faite depuis prévaut. `sel` : passage du chanteur s'il est
  // encore suivi ; `liveSels` : passages encore suivis dans KaraFun. Un titre
  // de l'invité retiré de KaraFun sans être chanté a déjà défait son envoi :
  // son reçu d'avant envoi sert alors de référence.
  staffUncountPartner(record, sel = null, liveSels = []) {
    const owner = this.people.get(record?.ownerId), partner = this.people.get(record?.partnerId);
    if (!record?.before || !record.after || !partner) throw new Error('Aucun duo noté par le bar sur ce passage.');
    const pid = partner.id;
    const clone = value => value == null ? null : JSON.parse(JSON.stringify(value));
    let base = record.before, expectedTurn = record.after.lastAppearanceTurn;
    let rolledBack = false;
    for (const row of record.inFlight || []) {
      const live = (Array.isArray(liveSels) ? liveSels : []).find(item => row.entryId && item?.song?.entryId === row.entryId);
      if (live?.turnCredit && !live.turnCredit.rolledBack) { live.turnCredit = clone(row.creditBefore); continue; }
      const old = row.creditBefore?.before;
      const oldRow = Array.isArray(old?.people) && old.people.find(item => item.id === pid);
      if (rolledBack || !oldRow) continue;
      rolledBack = true;
      base = { duetGuestCount: oldRow.duetGuestCount || 0, lastAppearanceTurn: oldRow.lastAppearanceTurn || 0,
        cooldown: new Map(old.duetCooldowns || []).get(pid) ?? null,
        inRound: (old.roundPeople || []).includes(pid), roundApps: new Map(old.roundApps || []).get(pid) || 0,
        owed: (old.roundOwed || []).includes(pid) };
      // L'annulation de l'envoi a remis le reçu « avant », duo compris.
      expectedTurn = Math.max(oldRow.lastAppearanceTurn || 0, record.after.lastAppearanceTurn || 0);
    }
    partner.duetGuestCount = Math.max(0, (partner.duetGuestCount || 0) - 1);
    if ((partner.lastAppearanceTurn || 0) === expectedTurn) partner.lastAppearanceTurn = base.lastAppearanceTurn;
    if (record.serialAfter === record.serialBefore + 1 && this.appearanceSerial === record.serialAfter) {
      this.appearanceSerial = record.serialBefore;
      // Personne n'attend depuis un passage qui n'existe plus.
      for (const p of this.people.values()) {
        if ((p.readySerial || 0) > this.appearanceSerial) p.readySerial = this.appearanceSerial;
        if (p.emptiedAt > this.appearanceSerial) p.emptiedAt = this.appearanceSerial;
      }
    }
    // Chaque passage envoyé depuis le duo a rapproché les deux répits d'un cran.
    const cooldown = this.duetCooldowns.get(pid);
    if (cooldown !== undefined) {
      const left = base.cooldown == null ? 0 : base.cooldown - (2 - cooldown);
      if (left > 0) this.duetCooldowns.set(pid, left); else this.duetCooldowns.delete(pid);
    }
    // Sans passage compté au tour, un nouveau tour a commencé depuis : rien à rendre.
    const apps = this.roundApps.get(pid) || 0;
    if (apps > 0) {
      if (apps > 1) this.roundApps.set(pid, apps - 1); else this.roundApps.delete(pid);
      if (!base.inRound && (this.roundUse.get(pid) || 0) < 1 - EPS) this.roundPeople.delete(pid);
      if (base.owed) this.roundOwed.add(pid);
    }
    if (sel?.turnCredit && !sel.turnCredit.rolledBack && record.creditBefore) sel.turnCredit = clone(record.creditBefore);
    if (sel) delete sel.staffDuo;
    this._refreshDuetViews();
    this.note(`Le bar a annulé le duo noté de ${owner?.name || 'ce chanteur'} avec ${partner.name}`, 'staff');
    // Place ou priorité que le bar lui avait donnée, terminée par ce duo
    // (_endPlaced) : elle n'a pas chanté, le geste revient.
    if (record.placed) {
      this._restorePlaced(record.placed);
      delete record.placed;
    }
    this.version++;
    return partner;
  }

  // Les derniers passages suivent le duo improvisé noté, annulé ou corrigé.
  setStagePeople(entry, ids, kind) {
    if (!entry) return null;
    const before = entry.ids || [];
    entry.ids = [...ids];
    entry.names = ids.map(pid => this.people.get(pid)?.name || '?');
    entry.tableIds = ids.map(pid => this.people.get(pid)?.tableId || null);
    entry.kind = kind || (ids.length > 1 ? 'duo' : 'solo');
    // Compté après la correction : l'heure du dernier passage du genre
    // quitté se relit dans l'historique corrigé, ou devient inconnue
    // (_countStage).
    this._countStage(before, entry.at, -1);
    this._countStage(ids, entry.at, 1);
    this.version++;
    return entry;
  }

  // ------------------------------------------------------------------ demandes de duo
  // Une personne qui aime un titre prévu par une autre peut lui demander de
  // le chanter ensemble. L'auteur du titre garde son passage et accepte ou
  // refuse ; à la même table, le duo est direct, comme une invitation. Sur un
  // duo ouvert, la demande est une candidature, avec un niveau (`level`), et
  // l'auteur choisit, même à sa table (6 décembre 2026).
  _joinRequests(song) {
    const list = Array.isArray(song?.duoRequests) ? song.duoRequests : [];
    return list.filter(row => row && this.people.has(row.fromId) && !this.people.get(row.fromId).withdrawnAt);
  }

  requestDuetJoin(requester, ownerId, entryId, level = null) {
    if (requester.nameRequired) throw new Error('Indique d’abord ton prénom.');
    if (requester.withdrawnAt) throw new Error('Cette personne a été marquée partie. Demande au bar de la réactiver.');
    const owner = this.people.get(String(ownerId || ''));
    if (!owner || owner.withdrawnAt) throw new Error('Ce chanteur n’est plus dans la file.');
    if (owner.id === requester.id) throw new Error('C’est déjà ton titre.');
    const song = this.songsOf(owner).find(item => item.entryId === String(entryId || ''));
    if (!song) throw new Error('Ce titre n’est plus en attente : il est peut-être déjà dans KaraFun.');
    const open = song.duet?.state === 'open';
    if (song.duet && !open) throw new Error(song.duet.partnerId === requester.id ? 'Tu chantes déjà ce titre avec cette personne.' : 'Ce titre est déjà prévu en duo.');
    if (this._excludedFrom(song, requester.id)) throw new Error('Ce duo cherche un autre partenaire.');
    const requests = this._joinRequests(song);
    if (requests.some(row => row.fromId === requester.id)) throw new Error(open ? 'Ta candidature est déjà envoyée.' : 'Ta demande de duo est déjà envoyée.');
    if (requests.length >= DUET_JOIN_MAX) throw new Error(open ? 'Plusieurs personnes se proposent déjà pour ce duo. Attends le choix.' : 'Plusieurs personnes ont déjà demandé ce duo. Attends la réponse.');
    const direct = !open && owner.group === requester.group;
    // Chaque ouverture d'un appel a son compte : rouvert, il s'adresse de nouveau à toute la salle.
    if (!direct) this._countDuetSend(requester.id, open ? `${song.entryId}@${song.duet.openedAt}` : song.entryId);
    this.version++;
    if (direct) {
      this._becomePartner(owner, song, { partnerId: requester.id, state: 'accepted' });
      // Comme une demande acceptée : les autres personnes qui demandaient ce
      // titre sont prévenues.
      for (const row of requests) this.notify(row.fromId, 'joinRefused', { name: owner.name, title: song.title });
      this._event('duo.joinRequested', { requesterId: requester.id, ownerId: owner.id, entryId: song.entryId, direct: true });
      this.note(`${requester.name} rejoint ${owner.name} en duo sur « ${song.title} »`);
      this.notify(owner.id, 'duoAdded', { name: requester.name, fromId: requester.id, title: song.title });
      return { direct: true, song };
    }
    const lvl = duetLevel(level);
    song.duoRequests = [...requests, { fromId: requester.id, at: Date.now(), ...(lvl ? { level: lvl } : {}) }];
    this._event('duo.joinRequested', { requesterId: requester.id, ownerId: owner.id, entryId: song.entryId, direct: false,
      ...(open ? { open: true } : {}), ...(lvl ? { level: lvl } : {}) });
    this.note(open ? `${requester.name} se propose pour chanter « ${song.title} » avec ${owner.name}${lvl ? ` (connaît la chanson : ${DUET_LEVEL_WORDS[lvl]})` : ''}` :
      `${requester.name} propose à ${owner.name} de chanter « ${song.title} » en duo`);
    return { direct: false, song, ...(open ? { open: true } : {}) };
  }

  // Note cet envoi, ou le refuse : trop de renvois de la même demande (`asked` :
  // le titre, ou l'appel ouvert sur ce titre).
  _countDuetSend(personId, asked) {
    const now = Date.now(), key = `${asked}|${personId}`;
    for (const [sent, times] of this._duetSends) if (now - times[times.length - 1] >= DUET_SENDS_MS) this._duetSends.delete(sent);
    const recent = (this._duetSends.get(key) || []).filter(at => now - at < DUET_SENDS_MS);
    if (recent.length >= DUET_SENDS_MAX) throw new Error('Tu as déjà envoyé plusieurs fois cette demande. Laisse un peu de temps avant de la renvoyer.');
    this._duetSends.set(key, [...recent, now]);
  }

  // `auto` : choix fait à l'envoi d'un duo ouvert, sans réponse de son auteur
  // (_settleOpenCall).
  answerDuetJoin(owner, entryId, fromId, accept, { auto = false } = {}) {
    const song = this.songsOf(owner).find(item => item.entryId === String(entryId || ''));
    const requests = this._joinRequests(song);
    const request = requests.find(row => row.fromId === String(fromId || ''));
    if (!song || !request) throw new Error('Cette demande de duo n’est plus valable.');
    const partner = this.people.get(request.fromId);
    const open = song.duet?.state === 'open';
    if (accept && song.duet && !open) throw new Error('Ce titre est déjà prévu en duo.');
    this._event('duo.joinAnswered', { personId: owner.id, ownerId: owner.id, requesterId: partner.id, entryId: song.entryId, accepted: !!accept,
      ...(open ? { open: true } : {}), ...(auto ? { auto: true } : {}) });
    if (accept) {
      // Candidature choisie : le duo garde la trace de l'appel (`call`, avec
      // le niveau du candidat, les personnes écartées et la note de l'appel)
      // pour se rouvrir si l'invité s'en va avant l'envoi.
      const partnerLevel = open ? duetLevel(request.level) : null;
      const excludedIds = open && Array.isArray(song.duet.excludedIds) ? [...song.duet.excludedIds] : [];
      const callNote = open ? shortText(song.duet.note) : null;
      this._becomePartner(owner, song, { partnerId: partner.id, state: 'accepted',
        ...(open ? { call: { ...(partnerLevel ? { partnerLevel } : {}), ...(excludedIds.length ? { excludedIds } : {}),
          ...(callNote ? { note: callNote } : {}) } } : {}) }, { keepAnnounced: auto });
      this.note(auto ? `${owner.name} n’a pas choisi à temps : ${partner.name} chante « ${song.title} » avec ${owner.name}${partnerLevel ? ` (connaît la chanson : ${DUET_LEVEL_WORDS[partnerLevel]})` : ''}` :
        `${owner.name} accepte de chanter « ${song.title} » avec ${partner.name} : ${owner.name} garde son tour, ${partner.name} garde ses propres titres`);
      this.notify(partner.id, 'joinAccepted', { name: owner.name, title: song.title, ...(open ? { open: true } : {}), ...(auto ? { auto: true } : {}) });
      if (auto) this.notify(owner.id, 'openAutoChosen', { name: partner.name, title: song.title, ...(partnerLevel ? { level: partnerLevel } : {}) });
      // Les autres personnes qui demandaient ce titre (« Duo ? ») sont
      // prévenues. Sur un appel, seul le candidat choisi l'est (retours
      // d'essai du 7 décembre 2026) : l'appel disparaît des autres téléphones.
      if (!open) for (const row of requests) if (row !== request) this.notify(row.fromId, 'joinRefused', { name: owner.name, title: song.title });
    } else {
      song.duoRequests = requests.filter(row => row !== request);
      if (!song.duoRequests.length) delete song.duoRequests;
      // Candidat refusé par l'auteur d'un appel : comme qui a refusé une
      // invitation ou s'est retiré, il ne voit plus l'appel et ne peut plus y
      // postuler (`excludedIds`). Sinon il repostulait aussitôt : sa nouvelle
      // heure faisait revenir et sonner la fenêtre de l'auteur remise à plus
      // tard, et le choix d'office pouvait le prendre à l'envoi (relecture de
      // 8f516bb, audit des cas limites).
      if (open) song.duet.excludedIds = [...new Set([...(Array.isArray(song.duet.excludedIds) ? song.duet.excludedIds : []), partner.id])];
      this.note(`${owner.name} préfère chanter « ${song.title} » sans ${partner.name}`);
      this.notify(partner.id, 'joinRefused', { name: owner.name, title: song.title });
    }
    this.version++;
    return song;
  }

  cancelDuetJoin(requester, ownerId, entryId) {
    const owner = this.people.get(String(ownerId || ''));
    const song = owner && this.songsOf(owner).find(item => item.entryId === String(entryId || ''));
    const requests = this._joinRequests(song);
    if (!requests.some(row => row.fromId === requester.id)) throw new Error('Demande de duo introuvable.');
    song.duoRequests = requests.filter(row => row.fromId !== requester.id);
    if (!song.duoRequests.length) delete song.duoRequests;
    this.version++;
    const open = song.duet?.state === 'open';
    this._event('duo.joinCancelled', { requesterId: requester.id, ownerId: owner.id, entryId: song.entryId, ...(open ? { open: true } : {}) });
    this.note(open ? `${requester.name} retire sa candidature au duo de ${owner.name}` : `${requester.name} retire sa demande de duo à ${owner.name}`);
  }

  // Demandes reçues par l'auteur de titres, et envoyées par une personne.
  duetJoinRequestsFor(owner) {
    return this.songsOf(owner).flatMap(song => this._joinRequests(song).map(row => ({
      entryId: song.entryId, fromId: row.fromId, fromName: this.people.get(row.fromId).name, at: row.at, song,
      ...(duetLevel(row.level) ? { level: duetLevel(row.level) } : {}) })));
  }

  // Toutes les demandes envoyées, par personne : un seul passage sur la file.
  duetJoinRequestsByPerson() {
    const out = new Map();
    for (const owner of this.people.values()) {
      if (owner.withdrawnAt) continue;
      for (const song of this.songsOf(owner)) {
        if (!song.duoRequests) continue;
        for (const row of this._joinRequests(song)) {
          if (!out.has(row.fromId)) out.set(row.fromId, []);
          out.get(row.fromId).push({ ownerId: owner.id, ownerName: owner.name, entryId: song.entryId, song, seenAt: row.seenAt || null,
            ...(duetLevel(row.level) ? { level: duetLevel(row.level) } : {}) });
        }
      }
    }
    return out;
  }

  duetJoinRequestsBy(requester) {
    return this.duetJoinRequestsByPerson().get(requester.id) || [];
  }

  // Fenêtre d'une demande ou d'une invitation de duo affichée sur le téléphone
  // de la personne qui doit répondre : le demandeur et le bar savent qu'elle
  // est arrivée. Sans `fromId`, c'est une invitation reçue par `recipient`.
  markDuetSeen(recipient, entryId, fromId = null) {
    const key = String(entryId || '');
    let target = null;
    if (fromId) {
      const song = this.songsOf(recipient).find(item => item.entryId === key);
      target = this._joinRequests(song).find(row => row.fromId === String(fromId)) || null;
    } else {
      target = this.duetInvites(recipient).find(item => item.entryId === key)?.song.duet || null;
    }
    if (!target) return false;
    if (!target.seenAt) {
      target.seenAt = Date.now();
      this.version++;
    }
    return true;
  }

  giveSpot(p, toId) {
    const q = this.people.get(toId);
    if (!q || q.group !== p.group) throw new Error('On ne cède sa place qu\'à quelqu\'un de son groupe.');
    // Ni à soi-même, ni à quelqu'un marqué « Parti » (relecture du 2 décembre
    // 2026) : la place serait perdue, et à son retour cette personne passerait
    // avec l'attente d'une autre, alors qu'une personne réactivée repart de zéro.
    if (q === p) throw new Error('Tu ne peux pas te céder ta propre place.');
    if (q.withdrawnAt) throw new Error('Cette personne a été marquée partie. Demande au bar de la réactiver.');
    const i = this.Q.indexOf(p.id), j = this.Q.indexOf(q.id);
    if (i < 0) throw new Error('Tu n\'es pas encore dans la file.');
    // Invitée d'un duo qui n'a chanté aucun de ses titres, dont la table est
    // déjà passée dans le cycle des premiers passages (« Chacun son tour ») :
    // une fois doublé par deux arrivées, son premier titre passe devant les
    // tables nouvelles (`guested`, rotation.js#_pick). Ce droit est le sien :
    // sa place ne se cède pas (seconde relecture du 2 décembre 2026 : cédée,
    // elle reculait derrière les tables nouvelles sans que la personne qui la
    // recevait y arrive ; transmis, ce droit se recopiait à toute sa table).
    // File d'attente (line.js) : pas de cycle des tables, la place de chacun
    // est la sienne et se cède comme une autre.
    const line = this._lineOn();
    if (!line && this.opts.guestIsTurn !== true && !this.opts.tableRotation && !(p.sung > 0) &&
        (p.lastAppearanceTurn || 0) > 0 && this.firstCycle.has(p.group)) {
      throw new Error('Ta place vient de ton duo : elle ne se cède pas.');
    }
    // Deux premiers passages de la même table partent dans l'ordre d'ajout
    // (`readySince`, rotation.js#_pick), pas dans l'ordre de la file. Un duo
    // où l'on n'était qu'invité ne compte pas, comme dans la file (case du bar
    // `guestIsTurn`).
    const first = r => r.song && !((r.sung || 0) + (this.opts.guestIsTurn === true ? r.duetGuestCount || 0 : 0));
    const byAdd = j >= 0 && first(p) && first(q);
    // File d'attente : on cède la place de son titre en attente. Sans titre,
    // p n'a rien à céder : la place d'une demande faite maintenant ne lui
    // coûtait rien (passé l'avance, il retrouvait la même), et q la gardait
    // sans limite pour son premier titre ; une tablée se fabriquait ainsi des
    // places plus anciennes que l'avance (relecture du 19 décembre 2026).
    // « Devant » se lit sur les places : celle que q a déjà sans rien recevoir
    // (line.js#_lineOwnPlace) contre celle de p. La comparaison ne valait
    // qu'entre deux titres en attente : q pouvait recevoir une place moins
    // bonne que la sienne (même relecture : 112 minutes d'attente ramenées à
    // 45, sans erreur), et p reculait pour rien.
    if (line && !p.song) throw new Error('Tu n\'as pas de titre en attente : tu n\'as pas de place à céder.');
    const clock = line ? this._lineClock() : null;
    const ahead = line ? this._lineOwnPlace(q, clock) <= this._lineBase(p.id, clock) :
      j >= 0 && (byAdd ? (q.readySince || 0) < (p.readySince || 0) : j < i);
    if (ahead) throw new Error(`${q.name} est déjà devant toi.`);
    if (line) {
      // Une place y est une heure : le repère (`placeTurn`) et l'heure de la
      // demande. q reçoit celle de p telle quelle (avec son premier titre s'il
      // n'en a pas encore : `givenWait`, _startWait) ; p prend celle de q si q
      // attendait déjà un titre, sinon la dernière (comme s'il venait de
      // chanter). Sans cela p gardait sa place en la cédant (la fin de son
      // dernier titre ne changeait pas) et q passait devant où p était.
      const swap = j >= 0 && !!q.song;
      const mine = { readySerial: p.readySerial || 0, readySince: p.readySince || 0, placeTurn: this._linePlaceTurn(p) };
      const theirs = { readySerial: q.readySerial || 0, readySince: q.readySince || 0, placeTurn: this._linePlaceTurn(q) };
      this.Q[i] = q.id;
      if (j < 0) this.Q.push(p.id); else this.Q[j] = p.id;
      if (this.songsOf(q).length) Object.assign(q, mine); else q.givenWait = mine;
      if (swap) Object.assign(p, theirs);
      else { p.readySince = this._readyStamp(); p.placeTurn = this.appearanceSerial; }
    } else if (j < 0) { // q n'a pas encore de ticket : il prend la place de p, p repart en fin de file
      this.Q[i] = q.id;
      this.Q.push(p.id);
      // Dans l'ordre d'ajout aussi : q prend l'attente de p avec son premier
      // titre (`givenWait`, _startWait), p repart en fin de file. Sinon q, à
      // qui la place est cédée, passait derrière p (relecture).
      const wait = { readySerial: p.readySerial || 0, readySince: p.readySince || 0 };
      if (this.songsOf(q).length) Object.assign(q, wait); else q.givenWait = wait;
      p.readySince = this._readyStamp();
    } else {
      this.Q[i] = q.id; this.Q[j] = p.id;
      if (byAdd) [p.readySince, q.readySince] = [q.readySince, p.readySince];
    }
    // Les deux places changent de main : elles retrouvent le calcul, les
    // autres lignes placées par le bar gardent la leur. Une priorité du bar
    // pour l'une des deux tombe avec son geste : sinon elle partait quand même
    // la prochaine, sans geste à annuler, même après « Recalculer la file »
    // (relecture, passe 3).
    this._unpinManual(p.id);
    this._unpinManual(q.id);
    if (this.reservedNext?.byStaff && [p.id, q.id].includes(this.reservedNext.personId)) this._passNext();
    // Priorité gardée derrière une plus récente : son maillon tombe aussi, le
    // titre retiré de KaraFun qui l'attendait avance à sa place (_endLine).
    // Sinon il passait derrière une nouvelle table (relecture, passe 19).
    for (const pid of [p.id, q.id]) {
      let kept = false;
      for (let link = this.reservedNext?.then; link && !kept; link = link.then) kept = !!link.byStaff && link.personId === pid;
      if (kept) this._endLine(pid);
    }
    this._event('person.gaveSpot', { personId: p.id, toId: q.id });
    this.note(`${p.name} cède sa place à ${q.name}`);
  }
}

module.exports = SchedulerDuets;
