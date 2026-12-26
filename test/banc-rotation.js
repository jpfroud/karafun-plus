#!/usr/bin/env node
'use strict';
/*
 * Banc d'essai de la rotation : une cinquantaine de soirées très différentes
 * (test/banc-soirees.js) et la vraie soirée du 15 octobre, rejouées par deux
 * versions, soirée par soirée.
 *
 *   node test/banc-rotation.js --avant <version> --apres <version> [options]
 *
 *   Une version s'écrit en morceaux séparés par des virgules :
 *     code=<rév|dossier>   ordonnanceur et solveur de cette version (celle de travail sinon)
 *     sans                 sans Timefold : règle locale seule
 *     effort=<x>           part des mouvements d'aujourd'hui (1 par défaut)
 *     debit=<n>            mouvements par seconde comptés pour 100 % d'effort (voir DEBIT)
 *     passes=<n>           passes d'optimisation continue par file, au plus (illimité sinon)
 *     arret=<n>            plus de passe après n passes de suite sans gain
 *     jar=<fichier>        autre jar de solveur
 *     temoin               score calculé par test/java-temoin (QueueScoreTemoin, la première
 *                          écriture des règles) : mêmes ordres exigés, dix fois plus long
 *   Exemple : --avant temoin --apres effort=1
 *
 *   --soirees 1-49,reel    soirées à jouer (toutes par défaut)
 *   --export <fichier>     une vraie soirée de plus (répétable)
 *   --fils <n>             soirées jouées en même temps (8)
 *   --garder <dossier>     garde chaque soirée jouée et reprend celles déjà là (à vider
 *                          après un changement de code)
 *   --json <fichier>       tous les résultats
 *   --court                le total et les seules soirées qui changent
 *
 * Comme au bar : le code d'aujourd'hui de lib/scheduler/solver.js tourne tel
 * quel, premier calcul de 3, 8 ou 15 s puis passes de 10, 20 et 30 s, avec ses
 * attentes, sur l'horloge de la soirée ; un changement de la file coupe le
 * calcul en cours. Seul le temps de calcul est remplacé par un nombre de
 * mouvements (budget × débit × effort) : le résultat est le même sur toute
 * machine. Un calcul coupé avant sa fin n'est pas refait par Java, mais ses
 * secondes comptent dans le processeur.
 *
 * Code de sortie : 0, la version « après » est aussi bonne ou meilleure sur
 * chaque soirée ; 1, au moins une soirée où un indicateur baisse ou une personne
 * perd ; 2, option fausse ou banc interrompu.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const rejeu = require('./rejeu-soiree');
const soirees = require('./banc-soirees');

const REEL = path.join(__dirname, 'fixtures', 'soiree-2026-10-15-anonyme.json');
const MAIN = 'fr.karafun.plus.solver.Main';
const SCORE = 'fr.karafun.plus.solver.QueueScore';
const TEMOIN_JAVA = path.join(__dirname, 'java-temoin', 'fr', 'karafun', 'plus', 'solver');
// Mouvements par seconde sur un cœur d'un PC récent, Java chaud, mesurés sur
// les demandes de ces soirées (28 000 à 8 titres, 9 000 à 15, 2 600 à 30, 1 700
// à 50). Un petit serveur en fait moins : 100 % est donc le plus d'effort qu'a
// une vraie soirée. L'application envoie elle-même ce nombre (`moveLimit`,
// lib/scheduler/solver.js) ; DEBIT ne sert qu'à une version d'avant.
const DEBIT = n => Math.round(400000 / Math.max(6, n) ** 1.44);
// Plafond de temps d'une recherche. Main.java refuse plus de 30 s : une valeur
// plus haute ne sert qu'à une copie de l'ancien code (`code=`) dont seul ce
// refus est levé.
const PLAFOND = Number(process.env.BANC_PLAFOND_MS) || 30000;
const vrai = { setTimeout, clearTimeout };

// ------------------------------------------------------------------ Java, limité en mouvements
// Le solveur relit solverConfig.xml à chaque nouveau budget : la limite de
// mouvements y est écrite juste avant la demande, un budget par limite.
class Java {
  constructor(jar, source, classes, plafond = 30000) {
    this.plafond = plafond;
    this.jar = classes ? classes + path.delimiter + jar : jar;
    this.xml = fs.readFileSync(path.join(source, 'solver', 'src', 'main', 'resources', 'solverConfig.xml'), 'utf8');
    if (classes) this.xml = this.xml.replace(SCORE, `${SCORE}Temoin`);
    this.budgets = new Map();
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'banc-rotation-'));
    this.attente = null;
    this.texte = '';
  }
  demarrer() {
    if (this.enfant) return;
    this.enfant = spawn('java', ['-XX:+UseSerialGC', '-Xmx256m', '-XX:ActiveProcessorCount=2', '-Dorg.slf4j.simpleLogger.defaultLogLevel=warn',
      '-cp', this.dir + path.delimiter + this.jar, MAIN], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.enfant.stdout.setEncoding('utf8').on('data', bout => {
      this.texte += bout;
      for (let k; (k = this.texte.indexOf('\n')) >= 0;) {
        const ligne = this.texte.slice(0, k);
        this.texte = this.texte.slice(k + 1);
        if (ligne.startsWith('{')) this.attente?.fini(JSON.parse(ligne));
      }
    });
    this.enfant.on('exit', () => this.attente?.echec(new Error('Java s’est arrêté.')));
    this.enfant.on('error', err => this.attente?.echec(err));
  }
  async chercher(demande, mouvements) {
    this.demarrer();
    if (!this.budgets.has(mouvements)) this.budgets.set(mouvements, this.plafond - this.budgets.size);
    const budgetMs = this.budgets.get(mouvements);
    fs.writeFileSync(path.join(this.dir, 'solverConfig.xml'),
      this.xml.replace('</termination>', `<moveCountLimit>${mouvements}</moveCountLimit></termination>`));
    const reponse = await new Promise((fini, echec) => {
      this.attente = { fini, echec };
      this.enfant.stdin.write(JSON.stringify({ ...demande, budgetMs }) + '\n');
    });
    this.attente = null;
    if (reponse.error) throw Object.assign(new Error(reponse.error), { refus: true });
    if (reponse.elapsedMs >= budgetMs) throw new Error('Java arrêté au plafond de temps : machine trop chargée, relancer avec moins de --fils.');
    return reponse;
  }
  fermer() {
    this.attente = null;
    this.enfant?.kill();
    try { fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5 }); } catch (_) { /* effacé au redémarrage */ }
  }
}

// ------------------------------------------------------------------ une soirée, une version
// Pont du solveur à l'heure de la soirée : même remplacement d'une demande par
// une plus récente que solver/bridge.js.
class Banc {
  constructor(version, evenement, java) {
    Object.assign(this, { version, java });
    this.pasPret = evenement.events.filter(e => e.ev === 'banc.pasPret').map(e => ({ ...e }));
    this.jeSuisLa = evenement.events.some(e => e.ev === 'banc.jeSuisLa');
    this.demande = null; // « Je suis là » en attente : { cle, t, libre }
    this.presences = { confirmees: 0, passees: 0 };
    this.minuteries = new Map();
    this.suivant = 1;
    this.active = null;
    this.available = !version.sans;
    this.lastError = null;
    this.calculs = [];   // [début, fin, titres, passe ?, gagné ?]
    this.erreurs = [];
    this.refus = 0;
  }
  poser(fn, ms) {
    const k = this.suivant++;
    this.minuteries.set(k, { fn, t: Date.now() + Math.max(0, Number(ms) || 0) });
    return { k, unref() { return this; } };
  }
  contexte(ctx) {
    const { s } = ctx;
    this.s = s;
    if (this.jeSuisLa) s.opts.requirePresence = true;
    ctx.jar = this.version.sans ? null : 'banc';
    if (this.version.sans) return;
    // Le code du bar reprend la main sur les demandes et les passes.
    for (const m of ['_maybeRequestSolver', '_scheduleRefine']) delete s[m];
    s.opts.solverEnabled = true;
    s.solverBridge = this;
    const { passes, arret } = this.version;
    const permis = s._refineAllowed.bind(s);
    s._refineAllowed = () => {
      const st = s.solverRefineStats;
      return !(passes != null && st.runs >= passes) && !(arret != null && st.fruitless >= arret) && permis();
    };
  }
  couper(message) {
    const a = this.active;
    if (!a) return;
    this.active = null;
    this.minuteries.delete(a.minuterie.k);
    if (Date.now() > a.debut) this.calculs.push([a.debut, Date.now(), a.demande.performances.length, a.passe, null]);
    a.rejeter(new Error(message));
  }
  solve(demande, { immediate = false } = {}) {
    this.couper('Plan remplacé par un état plus récent.');
    return new Promise((resoudre, rejeter) => {
      const debut = Date.now() + (immediate ? 0 : 1000);
      const a = { demande, resoudre, rejeter, debut, passe: demande.randomSeed != null };
      this.active = a;
      a.minuterie = this.poser(() => this.finir(a), debut + demande.budgetMs - Date.now());
    });
  }
  async finir(a) {
    const n = a.demande.performances.length;
    const { debit, effort } = this.version;
    const pleins = debit || !a.demande.moveLimit ? (debit || DEBIT(n)) * a.demande.budgetMs / 1000 : a.demande.moveLimit;
    const mouvements = Math.max(1, Math.round(pleins * effort));
    try {
      const r = await this.java.chercher(a.demande, mouvements);
      const ligne = [a.debut, Date.now(), n, a.passe, false];
      this.calculs.push(ligne);
      this.active = null;
      a.resoudre(r);
      await this.reposer();
      ligne[4] = !!this.s.solverLastRun?.improved;
    } catch (err) {
      // Refus du solveur (ordre reçu inadmissible) : comme au bar, ordre local.
      // Une demande mal formée (« … invalide ») est une faute du banc : sans
      // cet arrêt, la soirée se jouerait sans Timefold, sans le dire.
      if (err.refus && !/invalide/.test(err.message)) this.refus++;
      else this.erreurs.push(err.message);
      this.active = null;
      a.rejeter(err);
    }
  }
  reposer() { return new Promise(r => setImmediate(() => setImmediate(r))); }
  async avancer(jusqua, regler) {
    for (;;) {
      let choix = null;
      for (const [k, m] of this.minuteries) if (m.t <= jusqua && (!choix || m.t < choix[1].t)) choix = [k, m];
      if (!choix) return;
      this.minuteries.delete(choix[0]);
      regler(Math.max(Date.now(), choix[1].t));
      await choix[1].fn();
      await this.reposer();
    }
  }
  // « Je suis là », comme server.js (reservePresenceNext, presenceCandidate,
  // skipAbsentIfDue) : le prochain passage est demandé, chacun répond après un
  // délai tiré de son nom et de son titre, une fois sur huit trop tard ; scène
  // libre depuis 45 s sans réponse, il laisse passer le suivant. Rend l'heure
  // où regarder de nouveau.
  presence(ctx) {
    const { s } = this;
    const enCours = ctx.liveSels();
    if (enCours.length > 1) return null;
    const scene = enCours[0]?.ids || [];
    s.reservePresenceNext(scene);
    if (s.reservedNext?.byStaff && scene.includes(s.reservedNext.personId)) return null;
    const prochain = s.presenceView(scene).find(v => !v.future && v.song);
    if (!prochain || s.confirmedForTurn(prochain.ids)) { this.demande = null; return null; }
    const cle = `${prochain.ids.map(pid => ctx.pid2key.get(pid)).join('+')}|${ctx.rep2real.get(prochain.song.entryId)}`;
    if (this.demande?.cle !== cle) this.demande = { cle, t: Date.now(), libre: null };
    const d = this.demande;
    const h = crypto.createHash('sha256').update(`${cle}|${s.presenceSkipsOf(s.people.get(prochain.ids[0]))}`).digest();
    const reponse = h[0] >= 32 ? d.t + (5 + h[1] / 2) * 1000 : Infinity;
    if (Date.now() >= reponse) {
      s.confirm(s.people.get(prochain.ids[h[2] % prochain.ids.length]));
      this.presences.confirmees++;
      this.demande = null;
      return Date.now() + 1;
    }
    if (scene.length) { d.libre = null; return reponse; }
    d.libre ??= Date.now();
    if (s.isDeferred(s.people.get(prochain.ids[0]))) { this.demande = null; s.releaseAloneDeferral(); return Date.now() + 1; }
    const absent = Math.max(d.t, d.libre) + 45000;
    if (Date.now() < absent) return Math.min(absent, reponse);
    this.demande = null;
    if (s.skipUnconfirmed(prochain.ids[0], 3)) this.presences.passees++;
    s.reservePresenceNext(scene);
    return Date.now() + 1;
  }
  async etape(ctx) {
    const { s } = this;
    const reveil = this.jeSuisLa ? this.presence(ctx) : null;
    // « Pas prêt » : la première fois que son passage est annoncé.
    const annonce = s.reservedNext && ctx.pid2key.get(s.reservedNext.personId);
    const geste = annonce && this.pasPret.find(g => !g.fait && g.t <= Date.now() && g.personId === annonce);
    if (geste) {
      const passage = s.presenceView().find(v => !v.future && v.ids[0] === s.reservedNext.personId);
      const autres = s.Q.some(pid => !passage?.ids.includes(pid) && s.people.get(pid)?.song && !s.people.get(pid).withdrawnAt);
      if (passage && autres) {
        geste.fait = true;
        try { s.deferPassage(passage.ids[0], passage, geste.songs); } catch (err) { geste.refus = err.message; }
      }
    }
    if (!this.version.sans) s._maybeRequestSolver();
    await this.reposer();
    return reveil;
  }
}

function lire(quoi) {
  if (quoi === 'reel') return JSON.parse(fs.readFileSync(REEL, 'utf8'));
  return /^\d+$/.test(quoi) ? soirees.fabriquer(Number(quoi)) : JSON.parse(fs.readFileSync(quoi, 'utf8'));
}

async function jouer(quoi, version, noter = null) {
  const soiree = lire(quoi);
  const code = rejeu.loadCode(version.code);
  const java = version.sans ? null : new Java(version.jar || rejeu.resolveJar(true, code), code.dir, version.classes, version.code ? PLAFOND : undefined);
  const banc = new Banc(version, soiree, java);
  if (noter && java) {
    const chercher = java.chercher.bind(java);
    java.chercher = async (d, m) => { const r = await chercher(d, m); noter(d, m, r); return r; };
  }
  global.setTimeout = (fn, ms) => banc.poser(fn, ms);
  global.clearTimeout = m => { if (m?.k) banc.minuteries.delete(m.k); else if (m) vrai.clearTimeout(m); };
  let r;
  const depart = process.hrtime.bigint();
  try { r = await rejeu.runFree(soiree, { code: version.code, gestures: true, banc }); } finally {
    Object.assign(global, vrai);
    java?.fermer();
  }
  if (banc.erreurs.length) throw new Error(`soirée ${quoi} : ${banc.erreurs[0]}`);
  const finis = banc.calculs.filter(c => c[4] !== null);
  const duree = (Math.max(...r.passages.map(p => p.end)) - r.passages[0].start) / 1000;
  return { resume: soiree.resume || { numero: quoi, mode: 'vraie soirée', tables: soiree.tables.length, chanteurs: soiree.people.length,
    titres: soiree.events.filter(e => e.ev === 'song.requested').length },
  waits: { replay: r.waits.replay }, stageWaits: { replay: r.stageWaits.replay }, balance: { replay: r.balance.replay },
  analysis: { longWaits: r.analysis.longWaits.map(x => x.owner), doubles: r.analysis.doubles.map(x => x.owner),
    skipped: r.analysis.skipped.map(x => x.owner), tableRepeats: r.analysis.tableRepeats },
  ordre: r.passages.map(p => p.entryId), avertissements: r.warnings, presences: banc.presences,
  deplacements: r.gestures?.['person.moved'] || 0, pasPret: banc.pasPret.filter(g => g.fait && !g.refus).length,
  cout: { duree, calcul: banc.calculs.reduce((n, c) => n + (c[1] - c[0]) / 1000, 0),
    premiers: { finis: finis.filter(c => !c[3]).length, utiles: finis.filter(c => !c[3] && c[4]).length },
    passes: { finies: finis.filter(c => c[3]).length, utiles: finis.filter(c => c[3] && c[4]).length },
    coupes: banc.calculs.length - finis.length, refus: banc.refus, reel: Number(process.hrtime.bigint() - depart) / 1e9 },
  calculs: banc.calculs };
}

// ------------------------------------------------------------------ comparaison
// Aussi bonne ou meilleure : aucun indicateur ne baisse, l'équilibre (Jain)
// sans aucune tolérance, et personne ne perd (un titre, ou 5 min d'attente).
function comparer(avant, apres) {
  const cmp = { before: avant, after: apres };
  const ecarts = rejeu.INDICATORS.map(ind => ({ label: ind.label, a: ind.get(avant), b: ind.get(apres), v: rejeu.verdict(ind, ind.get(avant), ind.get(apres)) }))
    .filter(x => x.v && x.v !== '=');
  const gens = rejeu.peopleChanges(cmp);
  const baisses = ecarts.filter(x => x.v === 'MOINS BIEN'), hausses = ecarts.filter(x => x.v === 'mieux');
  const perdants = gens.filter(g => g.worse), gagnants = gens.filter(g => g.better && !g.worse);
  const identique = avant.ordre.join() === apres.ordre.join();
  return { identique, baisses, hausses, perdants, gagnants,
    verdict: identique ? 'identique' : baisses.length || perdants.length ? (hausses.length || gagnants.length ? 'mitigé' : 'MOINS BIEN') :
      hausses.length || gagnants.length ? 'mieux' : 'égal' };
}

const f = (x, n = 1) => x == null ? '–' : x.toFixed(n).replace('.', ',');
const duo = (a, b, n = 1) => f(a, n) === f(b, n) ? f(a, n) : `${f(a, n)} → ${f(b, n)}`;
function rapport(noms, avant, apres, { court = false } = {}) {
  const L = [];
  const lignes = noms.map((nom, k) => ({ nom, a: avant[k], b: apres[k], c: comparer(avant[k], apres[k]) }));
  const anomalies = r => r.analysis.longWaits.length + r.analysis.doubles.length + r.analysis.skipped.length + r.analysis.tableRepeats;
  L.push('| Soirée | Mode | Tables, chanteurs | Titres | Médiane (min) | 9 sur 10 | Plus longue | Sans scène | Jain | Anomalies | Perdent / gagnent | Calcul (s/h) | Verdict |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const { nom, a, b, c } of lignes) {
    if (court && c.identique) continue;
    const w = r => r.waits.replay, sc = r => (rejeu.maxOf(r.stageWaits.replay) ?? 0) / 60, ch = r => r.cout.calcul / (r.cout.duree / 3600);
    L.push(`| ${nom} | ${a.resume.mode} | ${a.resume.tables}, ${a.resume.chanteurs} | ${duo(a.balance.replay.songs, b.balance.replay.songs, 0)} | ` +
      `${duo(w(a).medianMin, w(b).medianMin)} | ${duo(w(a).p90Min, w(b).p90Min)} | ${duo(w(a).maxMin, w(b).maxMin)} | ${duo(sc(a), sc(b))} | ` +
      `${duo(a.balance.replay.jain, b.balance.replay.jain, 3)} | ${duo(anomalies(a), anomalies(b), 0)} | ${c.perdants.length} / ${c.gagnants.length} | ` +
      `${duo(ch(a), ch(b), 0)} | ${c.verdict} |`);
  }
  const n = v => lignes.filter(l => l.c.verdict === v).length;
  const somme = (rs, g) => rs.reduce((x, r) => x + g(r), 0);
  const total = rs => ({ titres: somme(rs, r => r.balance.replay.songs), jain: somme(rs, r => r.balance.replay.jain ?? 0) / rs.length,
    med: somme(rs, r => r.waits.replay.medianMin) / rs.length, p90: somme(rs, r => r.waits.replay.p90Min) / rs.length,
    max: Math.max(...rs.map(r => r.waits.replay.maxMin)), ano: somme(rs, anomalies),
    calcul: somme(rs, r => r.cout.calcul) / (somme(rs, r => r.cout.duree) / 3600) });
  const A = total(avant), B = total(apres);
  L.push('', `Total, ${lignes.length} soirées : ${duo(A.titres, B.titres, 0)} titres ; médiane moyenne ${duo(A.med, B.med)} min ; 9 sur 10 ${duo(A.p90, B.p90)} ; ` +
    `plus longue ${duo(A.max, B.max)} ; Jain moyen ${duo(A.jain, B.jain, 4)} ; anomalies ${duo(A.ano, B.ano, 0)} ; calcul ${duo(A.calcul, B.calcul, 0)} s par heure de soirée.`);
  L.push(`Verdicts : ${n('identique')} identiques, ${n('égal')} égales, ${n('mieux')} mieux, ${n('mitigé')} mitigées, ${n('MOINS BIEN')} moins bien ; ` +
    `${somme(lignes, l => l.c.perdants.length)} personnes y perdent, ${somme(lignes, l => l.c.gagnants.length)} y gagnent.`);
  for (const { nom, c } of lignes) {
    if (!c.baisses.length && !c.perdants.length) continue;
    L.push(`  ${nom} : ${c.baisses.map(x => `${x.label} ${duo(x.a, x.b, 2)}`).join(' ; ')}${c.perdants.length ? ` ; y perdent : ${c.perdants.map(p => `${p.key}${p.dTurns < 0 ? ` (${p.dTurns} titre)` : ''}`).join(', ')}` : ''}`);
  }
  return { texte: L.join('\n'), lignes };
}

// ------------------------------------------------------------------ commande
function lireVersion(texte) {
  const v = { effort: 1 };
  for (const morceau of String(texte || '').split(',').filter(Boolean)) {
    const [cle, ...reste] = morceau.split('=');
    const val = reste.join('=');
    if (['sans', 'temoin'].includes(cle) && !val) v[cle] = true;
    else if (['code', 'jar'].includes(cle) && val) v[cle] = val;
    else if (['effort', 'debit', 'passes', 'arret'].includes(cle) && Number(val) >= 0 && val !== '') v[cle] = Number(val);
    else throw new rejeu.UsageError(`Version « ${morceau} » inconnue.`);
  }
  return v;
}

// Score témoin, compilé une fois avec le jar de la version de travail.
function compiler(versions, dossier) {
  if (!versions.some(v => v.temoin)) return;
  if (versions.some(v => v.temoin && v.code)) throw new rejeu.UsageError('« temoin » suit le score de la version de travail : sans « code= ».');
  const jar = rejeu.resolveJar(true);
  const fini = spawnSync('javac', ['-encoding', 'UTF-8', '-cp', jar, '-d', dossier, path.join(TEMOIN_JAVA, 'QueueScoreTemoin.java')], { encoding: 'utf8' });
  if (fini.status !== 0) throw new Error(`javac : ${fini.error?.message || fini.stderr}`);
  for (const v of versions) if (v.temoin) v.classes = dossier;
}

async function toutes(noms, versions, fils, garder = null) {
  const taches = versions.flatMap((v, i) => noms.map((nom, k) => ({ v, i, nom, k })));
  const sorties = versions.map(() => []);
  // Les plus longues d'abord : la fin n'attend pas une seule soirée.
  taches.sort((x, y) => Number(y.nom) - Number(x.nom));
  const un = async () => {
    for (let t; (t = taches.shift());) {
      const { classes, ...cle } = t.v;
      const copie = garder && path.join(garder, `${JSON.stringify(cle).replace(/[^\w.-]+/g, '_')}-${path.basename(t.nom)}.json`);
      if (copie && fs.existsSync(copie)) { sorties[t.i][t.k] = JSON.parse(fs.readFileSync(copie, 'utf8')); continue; }
      sorties[t.i][t.k] = await new Promise((fini, echec) => {
        const enfant = spawn(process.execPath, [__filename, '--une', t.nom, '--version', JSON.stringify(t.v)], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        enfant.stdout.setEncoding('utf8').on('data', x => { out += x; });
        enfant.stderr.setEncoding('utf8').on('data', x => { err += x; });
        enfant.on('close', (code, signal) => code !== 0 ? echec(new Error(`soirée ${t.nom} (${signal || code}) : ${err.trim().split('\n').slice(0, 6).join('\n')}`)) : fini(JSON.parse(out)));
      });
      if (copie) fs.writeFileSync(copie, JSON.stringify(sorties[t.i][t.k]));
    }
  };
  await Promise.all(Array.from({ length: fils }, un));
  return sorties;
}

async function main(argv) {
  const o = { fils: 8, soirees: [...Array.from({ length: soirees.NOMBRE }, (_, k) => String(k + 1)), 'reel'], exports: [] };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k], val = () => { if (argv[k + 1] == null) throw new rejeu.UsageError(`${a} : valeur manquante.`); return argv[++k]; };
    if (a === '--avant') o.avant = lireVersion(val());
    else if (a === '--apres') o.apres = lireVersion(val());
    else if (a === '--fils') o.fils = Math.max(1, Math.min(16, Number(val()) || 8));
    else if (a === '--json') o.json = val();
    else if (a === '--garder') fs.mkdirSync(o.garder = path.resolve(val()), { recursive: true });
    else if (a === '--court') o.court = true;
    else if (a === '--export') o.exports.push(path.resolve(val()));
    else if (a === '--une') o.une = val();
    else if (a === '--version') o.version = JSON.parse(val());
    else if (a === '--soirees') o.soirees = val().split(',').flatMap(x => {
      const m = /^(\d+)-(\d+)$/.exec(x);
      return m ? Array.from({ length: m[2] - m[1] + 1 }, (_, i) => String(+m[1] + i)) : [x];
    });
    else throw new rejeu.UsageError(`Option inconnue : ${a}`);
  }
  if (o.une) { process.stdout.write(JSON.stringify(await jouer(o.une, o.version))); return 0; }
  if (!o.avant || !o.apres) throw new rejeu.UsageError('Usage : node test/banc-rotation.js --avant <version> --apres <version> (voir l’en-tête du fichier)');
  const noms = [...o.soirees, ...o.exports];
  const classes = fs.mkdtempSync(path.join(os.tmpdir(), 'banc-classes-'));
  let avant, apres;
  try {
    compiler([o.avant, o.apres], classes);
    [avant, apres] = await toutes(noms, [o.avant, o.apres], o.fils, o.garder);
  } finally { fs.rmSync(classes, { recursive: true, force: true, maxRetries: 5 }); }
  const r = rapport(noms.map(n => path.basename(n, '.json')), avant, apres, o);
  console.log(r.texte);
  if (o.json) fs.writeFileSync(o.json, JSON.stringify({ versions: [o.avant, o.apres], noms, avant, apres }));
  return r.lignes.some(l => ['MOINS BIEN', 'mitigé'].includes(l.c.verdict)) ? 1 : 0;
}

module.exports = { jouer, toutes, comparer, rapport, lireVersion, Java, DEBIT };
if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, err => {
    console.error(err instanceof rejeu.UsageError ? err.message : err);
    process.exitCode = 2;
  });
}
