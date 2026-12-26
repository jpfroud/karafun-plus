'use strict';
// Planificateur, partie plan : l'ordre affiché au moment d'un geste du bar.
// Méthodes de Scheduler (scheduler.js), recopiées sur sa classe au
// chargement : elles partagent ses états (this) comme si elles y étaient écrites.

class SchedulerPlan {
  // Après un geste du bar (staffMove), les lignes qu'il n'a pas touchées
  // gardent l'ordre affiché (`ranks` : titre → rang). Ce plan survit au
  // passage normal des chansons (réservation, envoi, fin) ; un titre ajouté ou
  // retiré, un duo, un réglage ou un bonus y mettent fin, et chacun reprend sa
  // place dans la file (line.js).
  _activePlanRanks(fingerprint = null) {
    const plan = this.keptPlan;
    return plan && plan.fingerprint === (fingerprint || this.queueFingerprint()) ? plan.ranks : null;
  }

  // La file a changé autrement que prévu : le plan est oublié.
  _refreshPlan(fingerprint = null) {
    if (this.keptPlan && this.keptPlan.fingerprint !== (fingerprint ?? this.queueFingerprint())) this.keptPlan = null;
  }

  // Une réservation ou un envoi prévu ne rendent pas le plan faux : ils le
  // réalisent. Il est donc conservé, sauf si un geste du bar a pris fin
  // pendant ce changement (_endPlaced) : il plaçait encore sa ligne à la
  // place du geste.
  _carryPlanAcross(mutate) {
    const kept = !!this.keptPlan && this.keptPlan.fingerprint === this.queueFingerprint();
    const outer = !!this._planDropped;
    this._planDropped = false;
    const result = mutate();
    const dropped = this._planDropped;
    // Hors de cet appel, l'indicateur ne sert qu'à un appel englobant.
    this._planDropped = outer || dropped;
    if (kept && !dropped && this.keptPlan) this.keptPlan.fingerprint = this.queueFingerprint();
    return result;
  }

  // « Refaire l'ordre » : les gestes du bar sont abandonnés, « Priorité »
  // comprise ; un prochain annoncé par la file reste garanti.
  forceReplan() {
    // Une priorité donnée par le bar est un déplacement manuel comme un autre,
    // même sans geste noté (sauvegarde d'une version précédente).
    const priority = !!this.reservedNext?.byStaff;
    const manual = priority || this.manualOrderActive || !!this.keptPlan;
    this.invalidateManualOrder();
    if (priority) this.releaseNext();
    this.keptPlan = null;
    this.note(`Le bar relance le calcul de la file${manual ? ' ; les déplacements manuels sont abandonnés' : ''}`, 'staff');
  }

  // Page du bar. `line` : toujours vrai, lu par une page ouverte avant la v4.4.0.
  planStatus() {
    this._refreshPlan();
    return { plan: this.keptPlan ? 'manual' : 'local', line: true };
  }
}

module.exports = SchedulerPlan;
