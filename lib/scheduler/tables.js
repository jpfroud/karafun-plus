'use strict';
// Planificateur, partie tables : déplacer, regrouper, scinder (plan du 8 novembre, C1).
// Méthodes de Scheduler (scheduler.js), recopiées sur sa classe au
// chargement : elles partagent ses états (this) comme si elles y étaient écrites.
// Les gestes du bar sur la file restent dans staff.js ; _regroupState, qui
// réécrit l'historique des groupes, dans passages.js.
//
// La rotation est d'abord par personne : tickets, tours, dettes, passages et
// reports sont rangés par personne et la suivent. Seul le groupe (la table)
// change, avec son historique (_regroupState).

const REFUSAL_STATUS = { BAD_REQUEST: 400 };

function refusal(code, message) { return { code, message }; }

function badRequest(field) {
  return refusal('BAD_REQUEST', `Requête invalide (${field}) : recharge la page du bar, puis refais le geste.`);
}

// « Léa », « Léa et Max », « Léa, Max et Tom ».
function namesText(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} et ${names.at(-1)}` : (names[0] || '');
}

class SchedulerTables {
  // Plus petit numéro libre pour « Nouvelle table » (C2) : la règle du
  // formulaire de l'Accueil, sortie de la page. Jamais le numéro d'une table
  // qui existe (POST /api/staff/table la mettrait à jour au lieu d'en créer
  // une) ; « En solo » et les tables nommées ne comptent pas ; le numéro
  // d'une table partie redevient libre. Un numéro dont le nom « Table N » est
  // déjà pris par une table renommée est sauté (pas deux « Table N »).
  nextTableId() {
    const nameKey = this.constructor.nameKey;
    const names = new Set([...this.tables.values()].map(t => nameKey(t.name)));
    let n = 1;
    while (this.tables.has(String(n)) || names.has(nameKey(`Table ${n}`))) n++;
    return String(n);
  }

  // Clé d'une table, comme table() la forme.
  _tableKey(tableId) {
    return String(tableId).trim().slice(0, 20);
  }

  // Où est une personne, pour le texte d'un refus : « à Table 5 », « en solo ».
  _whereIs(p) {
    const t = this.tables.get(p.tableId);
    return t?.individual ? 'en solo' : `à ${t?.name || p.tableId}`;
  }

  // Tous les refus d'un déplacement (C1, « Refus »), dans l'ordre du plan :
  // `{ code, message }`, ou null. Ne change rien.
  moveRefusal(personIds, targetId, { from, newTable = false, receipts = [] } = {}) {
    if (!Array.isArray(personIds) || !personIds.length || personIds.some(pid => typeof pid !== 'string') ||
        new Set(personIds).size !== personIds.length) return badRequest('personIds');
    if (typeof from !== 'string' || !from.trim()) return badRequest('from');
    if (typeof newTable !== 'boolean') return badRequest('newTable');
    if (newTable ? targetId != null : (typeof targetId !== 'string' || !targetId.trim())) return badRequest('to');
    const sourceKey = this._tableKey(from);
    const source = this.tables.get(sourceKey);
    const targetKey = newTable ? null : this._tableKey(targetId);
    const target = newTable ? null : this.tables.get(targetKey);
    if (!newTable && targetKey === sourceKey) return badRequest('to');
    if (source?.individual && target?.individual) return badRequest('to');
    const people = [];
    for (const pid of personIds) {
      const p = this.people.get(pid);
      if (!p) return refusal('MOVE_STALE', `Une personne cochée n'est plus inscrite : rien n'a été déplacé.`);
      if (p.withdrawnAt) return refusal('MOVE_STALE', `${p.name} est partie : rien n'a été déplacé.`);
      if (!source || p.tableId !== sourceKey) {
        return refusal('MOVE_STALE', `${p.name} est maintenant ${this._whereIs(p)} : rien n'a été déplacé.`);
      }
      people.push(p);
    }
    const unnamed = people.find(p => p.nameRequired);
    if (unnamed) return refusal('MOVE_NO_NAME', `${unnamed.name} n'a pas encore de prénom : rien n'a été déplacé.`);
    if (!newTable && !target) {
      const name = /^\d+$/.test(targetKey) ? `Table ${targetKey}` : targetKey;
      return refusal('MOVE_TARGET_GONE', `${name} n'existe plus : rien n'a été déplacé. Choisis une autre table.`);
    }
    if (newTable && this.tables.size >= this.constructor.TABLE_LIMIT) {
      return refusal('TABLE_LIMIT', `La limite de ${this.constructor.TABLE_LIMIT} tables est atteinte : marque partie une table qui n'est plus là (« Détails » → « Table partie »), puis réessaie.`);
    }
    // Prénom déjà pris à la cible, entre deux personnes présentes (règle de
    // join()) ; vers « En solo », parmi tous les solistes. Avec une personne
    // partie, le déplacement passe : elle prend un numéro libre (_movePlan).
    if (target) {
      const nameKey = this.constructor.nameKey;
      const rivals = this.nameRivals(target.id).filter(q => !q.withdrawnAt && !personIds.includes(q.id));
      for (const p of people) {
        const rival = rivals.find(q => nameKey(q.name) === nameKey(p.name));
        if (rival) {
          return refusal('NAME_TAKEN', `${p.name} est déjà inscrite ${this._whereIs(rival)} : l'une des deux change de prénom avant le regroupement.`);
        }
      }
    }
    // Scission, ou départ vers « En solo », tant qu'un duo qui compte pour la
    // source est dans KaraFun : la copie d'historique ajouterait la nouvelle
    // place aux groupes de ce duo, mal rendue si l'invitée le quittait ensuite.
    // Une fusion n'attend pas.
    if (!source.individual) {
      const present = this.tableSingers(source.id).filter(p => !p.withdrawnAt);
      const split = present.some(p => !personIds.includes(p.id));
      if (split || target?.individual) {
        for (const sel of Array.isArray(receipts) ? receipts : []) {
          const ids = Array.isArray(sel?.ids) ? sel.ids : [];
          const groups = Array.isArray(sel?.groups) ? sel.groups : [sel?.group];
          if (ids.length < 2 || !groups.includes(source.id)) continue;
          const names = ids.map((pid, i) => this.people.get(pid)?.name || sel.names?.[i]).filter(Boolean);
          const title = sel.song?.title ? `« ${sel.song.title} » ` : '';
          return refusal('MOVE_DUO_SENT', `Le duo ${title}de ${namesText(names)} est dans KaraFun : refais ce déplacement après lui.`);
        }
      }
    }
    return null;
  }

  // Tout le déplacement, calculé avant la première écriture (C1) : personnes,
  // personnes parties qui suivent, renommages « Léa 2 », étapes de
  // l'historique, puis les nouveaux états des personnes, de la cible, de
  // l'historique et de chaque reçu. Ne change rien.
  _movePlan(personIds, targetId, { from, newTable = false, receipts = [] } = {}) {
    const now = Date.now();
    const Scheduler = this.constructor;
    const source = this.tables.get(this._tableKey(from));
    const targetKey = newTable ? this.nextTableId() : this._tableKey(targetId);
    const existing = newTable ? null : this.tables.get(targetKey);
    const individual = !!existing?.individual;
    const moved = personIds.map(pid => this.people.get(pid));
    const present = this.tableSingers(source.id).filter(p => !p.withdrawnAt);
    // Table ordinaire dont toutes les personnes présentes partent : ses
    // personnes parties suivent, sans changer de statut, et elle est vidée.
    const emptied = !source.individual && present.every(p => personIds.includes(p.id));
    const followers = emptied ? this.tableSingers(source.id).filter(p => p.withdrawnAt) : [];
    const everyone = [...moved, ...followers];
    const groupOf = p => individual ? `${targetKey}#${p.id}` : targetKey;
    // Groupe créé par le déplacement (nouvelle table, place « En solo », table
    // ouverte sans aucune fiche) : il part de rien (`forget`).
    const fresh = !existing || individual || this.tableSingers(targetKey).length === 0;
    const steps = [];
    if (source.individual) {
      // Solistes vers une table : le groupe de chacun est vidé.
      if (fresh) steps.push({ op: 'forget', group: targetKey });
      for (const p of moved) steps.push({ op: 'rename', from: p.group, to: targetKey });
    } else if (individual) {
      // Chaque copie se place juste après A : prises de la dernière à la
      // première, les places gardent l'ordre des personnes.
      for (const p of [...everyone].reverse()) steps.push({ op: 'forget', group: groupOf(p) }, { op: 'copy', from: source.id, to: groupOf(p) });
      if (emptied) steps.push({ op: 'close', group: source.id });
    } else {
      if (fresh) steps.push({ op: 'forget', group: targetKey });
      if (emptied) steps.push({ op: 'rename', from: source.id, to: targetKey });
      else if (fresh) steps.push({ op: 'copy', from: source.id, to: targetKey });
    }
    // Prénoms en double avec une personne partie : elle prend un numéro libre
    // (« Léa 2 ») ; si les deux le sont, c'est celle qui arrive.
    const nameKey = Scheduler.nameKey;
    const rivals = existing ? this.nameRivals(existing.id).filter(q => !everyone.includes(q)) : [];
    const names = new Map(everyone.map(p => [p.id, p.name]));
    const taken = new Set([...rivals, ...everyone].map(p => nameKey(p.name)));
    const renamed = [];
    const rename = p => {
      const next = Scheduler.numberedName(p.name, taken);
      taken.add(nameKey(next));
      renamed.push({ person: p, before: p.name, name: next });
      names.set(p.id, next);
    };
    for (const p of everyone) {
      const rival = rivals.find(q => nameKey(q.name) === nameKey(p.name) && !renamed.some(r => r.person === q));
      if (!rival) continue;
      if (p.withdrawnAt) rename(p);
      else if (rival.withdrawnAt) rename(rival);
    }
    // Effectif de la cible, relevé au nombre de ses fiches, parties comprises
    // (plafond de join()) ; celui de la source ne change pas.
    const records = (existing ? this.tableSingers(targetKey).length : 0) + everyone.length;
    const headcount = individual ? null : Math.max(1, Math.min(40, Math.max(existing?.headcount || 0, records)));
    // Historique des groupes : l'état courant sous la forme d'un reçu, puis
    // chaque reçu, chaque objet une seule fois (la fiche d'un duo noté au bar
    // est la même sur le titre suivi et dans stageHistory).
    const current = {
      lastGroup: Array.isArray(this.lastGroup) ? [...this.lastGroup] : this.lastGroup,
      roundGroups: [...this.roundGroups], firstCycle: [...this.firstCycle],
      recentGroups: this.recentGroups.map(groups => [...groups]),
      tableServeCounts: [...this.tableServeCounts], groupDepartures: [...this.groupDepartures],
      departureSerial: this.departureSerial || 0,
    };
    const history = this._regroupState(current, steps);
    const writes = [];
    const seen = new Set();
    const credit = c => {
      if (!c || typeof c !== 'object' || seen.has(c)) return;
      seen.add(c);
      for (const key of ['before', 'after']) {
        if (c[key] && typeof c[key] === 'object') writes.push([c, key, this._regroupState(c[key], steps)]);
      }
    };
    const duo = record => {
      if (!record || typeof record !== 'object' || seen.has(record)) return;
      seen.add(record);
      credit(record.creditBefore);
      for (const row of Array.isArray(record.inFlight) ? record.inFlight : []) credit(row?.creditBefore);
    };
    for (const sel of Array.isArray(receipts) ? receipts : []) {
      if (!sel || typeof sel !== 'object' || seen.has(sel)) continue;
      seen.add(sel);
      for (const [key, value] of Object.entries(this._regroupSel(sel, steps))) writes.push([sel, key, value]);
      credit(sel.turnCredit);
      duo(sel.staffDuo);
    }
    for (const entry of this.stageHistory) duo(entry?.staffDuo);
    return { now, source, targetKey, existing, individual, newTable: !existing, moved, followers, everyone, emptied,
      steps, groupOf, renamed, headcount, history, writes };
  }

  // Déplace des personnes présentes de la table `from` vers `targetId`, ou
  // vers une nouvelle table (`newTable`), d'un seul geste (C1). `receipts` :
  // sélections des titres suivis hors de l'ordonnanceur (en route, dans
  // KaraFun, sur scène). Un refus lève une erreur de code stable (`code`,
  // `status`) sans rien changer. Rend ce qui a été fait.
  moveToTable(personIds, targetId, { from, newTable = false, by = 'staff', receipts = [] } = {}) {
    const refused = this.moveRefusal(personIds, targetId, { from, newTable, receipts });
    if (refused) {
      const error = new Error(refused.message);
      error.code = refused.code;
      error.status = REFUSAL_STATUS[refused.code] || 409;
      throw error;
    }
    const plan = this._movePlan(personIds, targetId, { from, newTable, receipts });
    // Écriture : rien que des valeurs remplacées, calculées ci-dessus.
    const target = plan.existing || this.table(plan.targetKey);
    if (!target.individual) target.headcount = plan.headcount;
    for (const { person, name } of plan.renamed) person.name = name;
    for (const p of plan.everyone) {
      p.tableId = target.id;
      p.group = plan.groupOf(p);
      p.movedFrom = { tableId: plan.source.id, instance: plan.source.instance, at: plan.now };
    }
    const h = plan.history;
    this.lastGroup = h.lastGroup;
    this.roundGroups = new Set(h.roundGroups);
    this.firstCycle = new Set(h.firstCycle);
    this.recentGroups = h.recentGroups;
    this.tableServeCounts = new Map(h.tableServeCounts);
    this.groupDepartures = new Map(h.groupDepartures);
    this.departureSerial = h.departureSerial;
    for (const [object, key, value] of plan.writes) object[key] = value;
    // Journal, puis note du bar, messages et nouvelle version.
    for (const { person } of plan.renamed) this._event('person.renamed', { personId: person.id });
    for (const p of plan.everyone) this._event('person.moved', { personId: p.id, tableIds: [plan.source.id, target.id], by });
    const where = target.individual ? 'en solo' : `à ${target.name}`;
    const movedNames = namesText(plan.moved.map(p => p.name));
    const follow = plan.followers.length ? ` ; ${namesText(plan.followers.map(p => p.name))} (partie${plan.followers.length > 1 ? 's' : ''}) sui${plan.followers.length > 1 ? 'vent' : 't'}` : '';
    const renames = plan.renamed.map(r => ` ; ${r.before} (partie) s'appelle maintenant ${r.name}`).join('');
    this.note(`Le bar a déplacé ${movedNames} de ${plan.source.name} ${where}${follow}${renames}`, 'staff');
    // L'ordre fixé par le bar, les reports et la présence ne changent pas.
    for (const p of plan.moved) this.notify(p.id, 'tableMoved', { table: target.name, individual: !!target.individual });
    this.version++;
    return {
      moved: plan.moved.map(p => ({ id: p.id, name: p.name })),
      followers: plan.followers.map(p => ({ id: p.id, name: p.name })),
      renamed: plan.renamed.map(r => ({ id: r.person.id, before: r.before, name: r.name })),
      target: { id: target.id, name: target.name, individual: !!target.individual, created: plan.newTable },
      source: { id: plan.source.id, name: plan.source.name, emptied: plan.emptied },
    };
  }
}

module.exports = SchedulerTables;
