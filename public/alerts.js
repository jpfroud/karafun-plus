'use strict';
// Ce qui s'annonce à un chanteur, et ses mots : demandes à traiter (« Je suis
// là », duo, Battle), passage tout proche, messages de ses duos. Une seule
// source pour la page (client.html : fenêtre, barre d'infos, notifications
// tant qu'elle tourne) et pour le serveur, qui notifie le téléphone quand elle
// ne tourne plus (lib/phone-alerts.js).
(function (scope) {
  const list = value => Array.isArray(value) ? value : [];
  const asObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const duoOnly = state => !!state?.rules?.duoOnly;

  // ------------------------------------------------------------------ langue
  // Le texte français sert de clé ; une phrase sans traduction reste en
  // français. {nom} est remplacé par le paramètre du même nom. En français,
  // « de » s'élide devant une voyelle ou un h (« d’Alice »), et « ? » ou
  // « ! » restent sur la ligne du mot qui les précède (espace insécable).
  // `lang` : fonction qui donne la langue du moment, 'fr' ou 'en'.
  function translator(english, lang) {
    const fill = (text, params, french = true) => {
      const out = String(text).replace(/(\bde )?\{(\w+)\}/g, (all, de, name) => {
        if (params[name] == null) return all;
        const value = String(params[name]);
        return de ? (french && /^[aeiouyàâäéèêëîïôöûùüh]/i.test(value) ? `d’${value}` : `de ${value}`) : value;
      });
      return french ? out.replace(/ ([?!])(?=\s|$)/g, '\u00a0$1') : out;
    };
    const t = (french, params = {}) => {
      const english_ = lang() === 'en' && typeof english?.texts?.[french] === 'string' ? english.texts[french] : null;
      return fill(english_ ?? french, params, english_ === null);
    };
    // Pluriel : la clé est la forme française au singulier, traduite par
    // [singulier, pluriel]. 0 est au singulier en français, au pluriel en anglais.
    const tp = (n, one, many, params = {}) => {
      const forms = lang() === 'en' ? english?.texts?.[one] : null;
      return fill(Array.isArray(forms) ? forms[n === 1 ? 0 : 1] : n > 1 ? many : one, { n, ...params }, !Array.isArray(forms));
    };
    return { t, tp };
  }

  // ------------------------------------------------------- demandes à traiter
  // Retours d'essai du 7 décembre 2026 : un appel dure souvent 10 à 15
  // minutes, et une fenêtre qui revient chaque minute lasse. Remise à plus
  // tard, celle des candidats ne revient que pour un nouveau candidat, ou
  // quand le titre devient le prochain envoyé à KaraFun (le choix d'office
  // approche) : sa clé change alors (requests). D'ici là, douze heures.
  const PICK_SNOOZE_MS = 12 * 3600000;
  // « Duos uniquement » : personne n'est choisi d'office, et le titre attend
  // hors de la file avec ses titres suivants, sans jamais devenir le prochain
  // envoyé. Remise à plus tard, la fenêtre revient dans dix minutes
  // (relecture, passe 12 : douze heures sans autre rappel).
  const PICK_SNOOZE_DUO_ONLY_MS = 10 * 60000;
  const invitesOf = person => list(person.invites).length ? list(person.invites) : person.invite ? [person.invite] : [];

  // Demandes en attente pour ces personnes (`people`, lignes de
  // state.tablePeople), dans l'ordre où la page les montre. `key` : une demande
  // et sa réponse ; `ring`, s'il diffère : ce qui la fait sonner de nouveau ;
  // `tag`, s'il diffère : l'étiquette de sa notification. `picks` : mémoire
  // des fenêtres de candidats ; `save` est appelé si elle a changé.
  function requests(state, people, picks, save = () => {}) {
    const out = [];
    let changed = false;
    // Une demande de duo sur le titre dont la présence est demandée passe
    // avant « Je suis là » : la confirmation peut faire partir le titre tout
    // de suite. « Plus tard » reste possible, comme pour tout duo ; si une
    // demande « Duo ? » expire alors, son auteur en est prévenu (joinMissed).
    // Candidatures à un duo ouvert (`open`, demande du 6 décembre 2026) : une
    // fenêtre par titre qui les regroupe pour choisir. Sa clé suit l'arrivée
    // du candidat le plus récent vu sur ce titre : un candidat de plus la fait
    // revenir, même remise à plus tard ; un candidat refusé ou retiré, non.
    // Elle change aussi quand le titre devient le prochain envoyé à KaraFun
    // (`:next`) : la fenêtre remise à plus tard revient une fois avant le
    // choix d'office.
    // Ce repère reste acquis jusqu'au candidat suivant : le titre repoussé
    // ensuite (« Pas prêt », un titre placé devant) ne la fait ni revenir ni
    // sonner. Les deux sont gardés (`picks`) dès qu'ils changent : rechargé,
    // l'onglet retrouve la même clé, même après le retrait du candidat le plus
    // récent (relecture, passe 12). « Duos uniquement » en fait partie
    // (`:duo`) : le bar qui l'allume fait revenir une fenêtre remise à plus
    // tard pour douze heures, puisque le titre attend désormais le choix de
    // son auteur hors de la file, et une fenêtre ouverte est redessinée avec
    // le « Plus tard » de la règle du moment, sans sonner de nouveau : son
    // annonce suit la clé sans `:duo` (`ring`). Coupé, un « Plus tard (10
    // min) » tient jusqu'à son terme (snoozedUntil).
    const nextLine = list(state?.queue).find(item => item.source === 'helper' && !item.future);
    const nextEntry = nextLine?.song?.entryId != null ? String(nextLine.song.entryId) : null;
    const requestsOf = person => {
      const items = [], calls = new Map();
      for (const request of list(person.joinRequests)) {
        if (!request.open) { items.push({ key: `join:${person.id}:${request.entryId}:${request.fromId}`, kind: 'join', person, request, snooze: true }); continue; }
        const entry = String(request.entryId);
        if (!calls.has(entry)) { calls.set(entry, { kind: 'pick', person, request, requests: [], snooze: true }); items.push(calls.get(entry)); }
        calls.get(entry).requests.push(request);
      }
      for (const item of calls.values()) {
        const mark = `${person.id}:${item.request.entryId}`;
        const seen = asObject(picks[mark]);
        const newest = Math.max(Number(seen.newest) || 0, ...item.requests.map(row => Number(row.at) || 0));
        const next = String(item.request.entryId) === nextEntry || (newest === seen.newest && seen.next === true);
        if (seen.newest !== newest || seen.next !== next) {
          picks[mark] = { newest, next };
          changed = true;
        }
        // Annonce (son, vibration, notification) : la clé sans `:duo`. Une
        // fenêtre déjà affichée ne sonne pas de nouveau quand le bar bascule
        // « Duos uniquement » ; remise à plus tard, elle revient en sonnant.
        item.ring = `pick:${mark}:${newest || item.requests.map(row => String(row.fromId)).sort().join(',')}${next ? ':next' : ''}`;
        item.key = `${item.ring}${duoOnly(state) ? ':duo' : ''}`;
        item.tag = `pick:${mark}`; // une seule notification par appel, la dernière
        item.snoozeMs = duoOnly(state) ? PICK_SNOOZE_DUO_ONLY_MS : PICK_SNOOZE_MS;
      }
      return items;
    };
    const urgent = (person, item) => person.needConfirm && String(item.request.entryId) === String(list(person.songs)[0]?.entryId ?? '');
    for (const person of people) if (person.needConfirm) {
      for (const item of requestsOf(person)) if (urgent(person, item)) out.push(item);
      // Chaque demande s'annonce (`ring` : le titre et ses manques), même quand
      // le téléphone n'a pas vu la précédente s'effacer ; sa notification garde
      // la même étiquette (`tag`) et remplace la précédente en sonnant.
      const key = `presence:${person.id}`;
      out.push({ key, ring: person.presenceAsk ? `${key}:${person.presenceAsk}` : key, tag: key, kind: 'presence', person });
    }
    for (const person of people) for (const invite of invitesOf(person)) {
      out.push({ key: `invite:${person.id}:${invite.entryId || ''}`, kind: 'invite', person, invite, snooze: true });
    }
    for (const person of people) for (const item of requestsOf(person)) if (!urgent(person, item)) out.push(item);
    const battle = state?.battle || {};
    if (battle.phase === 'voting') {
      const eligible = new Set(list(battle.eligiblePersonIds).map(String));
      const voted = new Set(list(battle.votedPersonIds).map(String));
      for (const person of people) if (eligible.has(String(person.id)) && !voted.has(String(person.id))) {
        out.push({ key: `battle:${battle.id}:${person.id}`, kind: 'battle', person, battle, snooze: true });
      }
    }
    if (changed) save();
    return out;
  }

  // Fin du « Plus tard » d'une demande (0 : aucun). « Plus tard (10 min) »
  // donné en « Duos uniquement » tient jusqu'à son terme quand le bar coupe ce
  // mode ; celui d'une soirée ordinaire (douze heures) ne tient pas quand il
  // l'allume (le titre attend alors le choix).
  const snoozedUntil = (item, snoozed, state) => !item.snooze ? 0 : Math.max(Number(snoozed[item.key]) || 0,
    item.kind === 'pick' && !duoOnly(state) ? Number(snoozed[`${item.key}:duo`]) || 0 : 0);

  // ---------------------------------------------------------------- messages
  // Passage juste après la chanson en cours : clé de son annonce, ou ''. Une
  // personne déjà sur scène n'est plus prévenue : elle le sait (retour du bar).
  function nextKey(state, person) {
    if (state?.paused) return ''; // rien ne part pour l'instant
    const has = item => !!item?.ours && list(item.ids).some(id => String(id) === String(person.id));
    const next = state?.next || list(state?.queue)[0];
    return has(next) && !has(state?.stage) ? `next:${person.id}:${next.song?.entryId || next.queueId || next.title}` : '';
  }
  // Personnes (`people`) qui peuvent rejoindre un duo ouvert : le serveur ne
  // compte ni son auteur, ni une place sans prénom, ni une personne partie.
  function volunteers(open, people) {
    const ids = new Set(list(open?.volunteerIds).map(String));
    return people.filter(person => !person.nameRequired && ids.has(String(person.id)));
  }
  // Appel à duo : rouvert (`openedAt` neuf), il s'annonce de nouveau. Pas deux
  // fois en cinq minutes pour le même auteur : un titre retiré puis reproposé
  // ne fait pas sonner toute la salle à chaque fois.
  const callKey = open => `open:${open.entryId}:${open.openedAt || ''}`;
  const CALL_QUIET_MS = 5 * 60000;
  // Messages notifiés (B3) : chacun change ce que la personne va chanter, ou
  // clôt une demande de duo qu'elle a faite ou reçue.
  const DUO_NOTICES = new Set(['duoRefused', 'duoAccepted', 'duoCancelled', 'duoLeft', 'duoAdded', 'joinAccepted', 'joinRefused',
    'joinMissed', 'joinExpired', 'inviteExpired', 'inviteUnanswered', 'openAccepted', 'openUnanswered', 'openAutoChosen']);
  const SONG_NOTICES = new Set(['presenceRemoved', 'tooLongRemoved', 'closingPulled']);

  // -------------------------------------------------------------------- mots
  function wording({ t, tp }) {
    const someone = name => name || t('Quelqu’un');
    const songOf = song => song?.title || t('ce titre');
    const declineAnswers = () => [['unfamiliar', '🤔', t('Je ne la connais pas bien')],
      ['tooHard', '😅', t('Trop dur pour moi')], ['notNow', '🙏', t('Pas cette fois, merci !')]];
    // Niveau d'une candidature (demande du 6 décembre 2026) : à quel point la
    // personne connaît la chanson. En étoiles (retours d'essai du 7 décembre
    // 2026 : plus visuel que « Beaucoup ») : ★☆☆, ★★☆, ★★★ ; rien pour un
    // niveau inconnu.
    const levelText = level => Number(level) === 1 ? t('Un peu') : Number(level) === 2 ? t('Moyen') : Number(level) === 3 ? t('Beaucoup') : '';
    const levelStars = level => [1, 2, 3].includes(Number(level)) ? '★'.repeat(Number(level)) + '☆'.repeat(3 - Number(level)) : '';

    function noticeText(notice, person) {
      const p = notice.params || {};
      const values = { name: someone(p.name), title: songOf(p), person: person.name };
      switch (notice.kind) {
        // Déplacement par le bar (C3), sur la page qui gère désormais la personne.
        case 'tableMoved': return p.individual ? t('Le bar a mis {person} en solo, avec ses chansons.', values) :
          t('Le bar a déplacé {person} à {table}, avec ses chansons.', { ...values, table: p.table || '' });
        case 'duoCancelled': return t('{name} a annulé le duo avec {person} sur « {title} ».', values);
        case 'duoRefused': {
          // Réponse toute faite traduite, sans son émoji ; petit mot cité tel quel
          // (la barre d'infos l'échappe). Code inconnu ou absent : le refus d'avant.
          const why = declineAnswers().find(([code]) => code === p.why)?.[2] || null;
          const note = typeof p.message === 'string' && p.message ? p.message : null;
          // « Duos uniquement » : le duo s'ouvre à toute la salle (`reopened`,
          // retours d'essai du 7 décembre 2026), le titre ne part pas en solo.
          if (p.reopened) {
            if (why && note) return t('{name} ne chantera pas « {title} » avec {person} : « {why} » · « {message} ». Le duo est ouvert à toute la salle.', { ...values, why, message: note });
            if (why || note) return t('{name} ne chantera pas « {title} » avec {person} : « {why} ». Le duo est ouvert à toute la salle.', { ...values, why: why || note });
            return t('{name} ne chantera pas « {title} » avec {person} : le duo est ouvert à toute la salle.', values);
          }
          if (why && note) return t('{name} ne chantera pas « {title} » avec {person} : « {why} » · « {message} ». {person} le chantera en solo.', { ...values, why, message: note });
          if (why || note) return t('{name} ne chantera pas « {title} » avec {person} : « {why} ». {person} le chantera en solo.', { ...values, why: why || note });
          return t('{name} ne chantera pas « {title} » avec {person} : {person} le chantera en solo.', values);
        }
        // L'invitée accepte (B1) : le texte de joinAccepted, déjà traduit.
        case 'duoAccepted': return t('{name} accepte de chanter « {title} » avec {person}.', values);
        case 'duoLeft': return p.sent
          ? t('{name} ne chante plus « {title} » avec {person} : {person} le chantera en solo. KaraFun affiche encore les deux noms.', values)
          // Duo né d'un appel, ou « Duos uniquement » : l'appel est rouvert à
          // toute la salle (6 et 7 décembre 2026).
          : p.reopened ? t('{name} ne chante plus « {title} » avec {person} : le duo est ouvert à toute la salle.', values)
            : t('{name} ne chante plus « {title} » avec {person} : {person} le chantera en solo.', values);
        case 'duoAdded': return t('{name} chantera « {title} » en duo avec {person}.', values);
        // Candidature à un duo ouvert : choisie par son auteur, ou d'office à l'envoi.
        case 'joinAccepted': return p.auto ? t('{name} n’a pas choisi à temps : {person} chante « {title} » avec {name}.', values)
          : p.open ? t('{name} a choisi {person} pour chanter « {title} » en duo.', values)
            : t('{name} accepte de chanter « {title} » avec {person}.', values);
        // Refus d'une demande ou d'une candidature ; un candidat non choisi
        // n'est plus prévenu (retours d'essai du 7 décembre 2026).
        case 'joinRefused': return t('{name} préfère chanter « {title} » sans {person}.', values);
        case 'joinMissed': return t('{name} demandait à chanter « {title} » avec {person} : le titre est parti dans KaraFun avant la réponse, la demande a expiré.', values);
        // Candidature à un duo ouvert (`open`) : pas « La demande de duo ».
        case 'joinExpired': return p.reason === 'closed' ? t('{name} ne cherche plus de partenaire pour « {title} » : la candidature de {person} est close.', values)
          : p.open ? (p.reason === 'sent' ? t('La candidature de {person} à {name} est close : « {title} » est parti en solo dans KaraFun.', values)
            : t('La candidature de {person} à {name} est close : « {title} » n’est plus dans sa liste.', values))
            : p.reason === 'sent' ? t('La demande de duo de {person} à {name} a expiré : « {title} » est parti dans KaraFun.', values)
              : t('La demande de duo de {person} à {name} est close : « {title} » n’est plus dans sa liste.', values);
        case 'inviteExpired': return t('L’invitation de duo de {name} sur « {title} » a expiré : son tour est arrivé avant la réponse de {person}. {name} le chante en solo.', values);
        case 'inviteUnanswered': return t('{name} n’a pas répondu à temps : {person} chante « {title} » en solo.', values);
        // Duo ouvert (« Qui veut chanter en duo avec moi ? »), chez son auteur.
        case 'openAccepted': return t('{name} rejoint {person} en duo sur « {title} ».', values);
        // Des candidats, mais aucun ne convenait au choix d'office (select, _settleOpenCall).
        case 'openUnanswered': return p.applicants ? t('Aucun candidat ne pouvait chanter tout de suite : {person} chante « {title} » en solo.', values)
          : t('Personne n’a rejoint le duo de {person} sur « {title} » : {person} le chante en solo.', values);
        // Pas de choix avant l'envoi : le candidat qui connaît le mieux la chanson
        // est pris. Texte brut (barre d'infos, notification) : les étoiles
        // suivies du mot, qu'un lecteur d'écran lit (relecture, passe 12).
        case 'openAutoChosen': return levelStars(p.level)
          ? t('{person} n’a pas choisi à temps : {name} chante « {title} » avec {person} (connaît la chanson : {level}).', { ...values, level: `${levelStars(p.level)} ${levelText(p.level)}` })
          : t('{person} n’a pas choisi à temps : {name} chante « {title} » avec {person}.', values);
        case 'presenceRemoved': return tp(Number(p.skips) || 1, '« {title} » est retiré de la liste de {person} : présence non confirmée {n} fois. Vois avec le bar si besoin.',
          '« {title} » est retiré de la liste de {person} : présence non confirmée {n} fois. Vois avec le bar si besoin.', values);
        // Invitée d'un duo : le titre était dans la liste de {name}.
        case 'tooLongRemoved': return p.name
          ? t('Le duo « {title} » avec {name} est retiré de la file : le bar limite maintenant les chansons à {limit}.', { ...values, limit: p.limit || '' })
          : t('« {title} » est retiré de la liste de {person} : le bar limite maintenant les chansons à {limit}.', { ...values, limit: p.limit || '' });
        case 'closingPulled': return p.name
          ? t('« {title} » passerait après la fermeture : il est retiré de KaraFun et reste dans la liste de {name}.', values)
          : t('« {title} » passerait après la fermeture : il est retiré de KaraFun et reste dans la liste de {person}.', values);
        default: return '';
      }
    }

    // L'artiste suit le titre quand il est connu (20 décembre 2026) : deux
    // titres peuvent porter le même nom.
    function callText(open) {
      const params = { name: someone(open.ownerLabel || open.ownerName), title: songOf(open.song) };
      return open.song?.artist ? t('{name} cherche un partenaire pour « {title} » ({artist})', { ...params, artist: open.song.artist })
        : t('{name} cherche un partenaire pour « {title} »', params);
    }
    // Rien ne joue (première chanson, KaraFun en pause entre deux titres) :
    // aucune « chanson en cours » à attendre.
    const nextText = (person, state) => state?.stage ? t('{name} passe juste après la chanson en cours : prépare-toi !', { name: person.name })
      : t('{name} chante la prochaine chanson : prépare-toi !', { name: person.name });

    // Question d'une demande (requests), en tête de sa fenêtre.
    function question(item) {
      const name = item.person?.name || '';
      switch (item.kind) {
        // Demandée en second : le prochain ne répond pas.
        case 'presence': return item.person.presenceNow ? t('C’est au tour de {name} !', { name }) : item.person.presenceEarly ? t('{name} peut chanter plus tôt ?', { name }) : t('C’est bientôt au tour de {name} !', { name });
        case 'invite': return t('{from} propose un duo à {name}', { from: item.invite.fromName || t('Un chanteur'), name });
        case 'join': return t('{from} aimerait chanter « {title} » avec {name}.', { from: someone(item.request.fromName), title: songOf(item.request.song), name });
        case 'pick': return tp(item.requests.length, '{n} personne veut chanter « {title} » avec {name}', '{n} personnes veulent chanter « {title} » avec {name}',
          { title: songOf(item.request.song), name });
        case 'battle': return t('Vote Battle : toute la salle chante !');
        default: return '';
      }
    }

    // Notifications : le titre, d'une ligne sur un téléphone verrouillé, dit qui
    // demande quoi ; le texte, ce qu'il faut savoir ou faire.
    function askingNotice(item) {
      const name = item.person.name;
      switch (item.kind) {
        case 'presence': return { title: question(item), body: t('Touche ici, puis « Je suis là ».') };
        case 'invite': return { title: question(item), body: [t('Sur « {title} ».', { title: item.invite.song?.title || t('une chanson') }),
          t('Réponds avant le tour de {from}.', { from: item.invite.fromName || t('Un chanteur') })].join(' ') };
        case 'join': return { title: t('Demande de duo pour {name}', { name }), body: question(item) };
        case 'pick': return { title: t('Choisis le partenaire de {name}', { name }), body: question(item) };
        default: return { title: question(item), body: item.battle.mode === 'songs' ? t('Choisis un titre ou « Pas de Battle ».') : t('Vote ouvert : oui ou non.') };
      }
    }
    const nextNotice = (person, state) => ({ title: t('Prépare-toi, {name} !', { name: person.name }),
      body: state?.stage ? t('Juste après la chanson en cours, c’est à toi.') : t('La prochaine chanson est la tienne.') });
    // Titre d'un message notifié, '' pour ceux qui restent dans la barre d'infos.
    const noticeTitle = kind => DUO_NOTICES.has(kind) ? t('Karaoké : duo') : SONG_NOTICES.has(kind) ? t('Karaoké : titre retiré') : '';
    const callNotice = open => ({ title: t('Karaoké : duo ouvert'), body: callText(open) });
    const battleStartNotice = () => ({ title: t('Karaoké : la Battle commence'), body: t('Touche ici, puis « Rejoindre la Battle » : ton téléphone sert de micro.') });
    const battleEndNotice = () => ({ title: t('Battle terminée'), body: t('Touche ici pour revenir à ta page karaoké.') });
    const helloNotice = () => ({ title: t('Notifications activées'), body: t('Duo, Battle, ton tour qui approche : tout arrive ici, même téléphone verrouillé.') });

    return { declineAnswers, levelText, levelStars, noticeText, callText, nextText, question,
      askingNotice, nextNotice, noticeTitle, callNotice, battleStartNotice, battleEndNotice, helloNotice };
  }

  const api = { translator, wording, requests, invitesOf, snoozedUntil, nextKey, volunteers, callKey, CALL_QUIET_MS, PICK_SNOOZE_DUO_ONLY_MS };
  if (typeof module === 'object') module.exports = api;
  else scope.CLIENT_ALERTS = api;
})(typeof window === 'object' ? window : null);
