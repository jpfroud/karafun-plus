#!/usr/bin/env node
'use strict';
// Liaison avec un vrai KaraFun, par le pont de l'application (karafun.js) : relier, chercher,
// ajouter, lancer, passer, retirer. Chaque jour sur un Mac jetable de GitHub (workflow « Essai
// KaraFun Mac »), pour voir un changement de KaraFun avant un bar.
//   CODE_KARAFUN=<code> node scripts/mac/essai-liaison.js
// Sans compte KaraFun. Le code vient de l'environnement et ne s'affiche jamais. Jamais sur le
// KaraFun d'un bar : une file déjà occupée arrête l'essai sans y toucher.
// Une seule chanson à la fois : sans abonnement, dès qu'une autre attend, KaraFun ouvre une
// fenêtre « Vous devez être abonné » qui bloque sa télécommande (mesuré sur un vrai Mac).
// Codes de sortie : 0 tout marche ; 1 une étape a échoué ; 2 rien de jugé (KaraFun refuse
// l'adresse Internet de cette machine, file occupée, code absent).
const fs = require('node:fs');
const { KaraFunBridge } = require('../../karafun');
const { analyzeState } = require('../../karafun-state');

const CHANTEUR = 'Essai';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function attendre(lire, ms) {
  for (const fin = Date.now() + ms; ;) {
    const lu = lire();
    if (lu) return lu;
    if (Date.now() > fin) return null;
    await pause(100);
  }
}
class NonJuge extends Error {}

async function essayer({ code, bases, journal = console.log, delais = {} }) {
  const ms = { relier: 60000, commande: 15000, chargement: 20000, lecture: 45000, ...delais };
  const pont = new KaraFunBridge({ bases });
  // Sans retour à la ligne : un texte de KaraFun ne doit pas écrire de ligne à lui dans le journal.
  const masquer = texte => String(texte).replace(/\n|\r/g, '').replaceAll(code, '••••••');
  const etapes = [];
  const etape = (nom, ok, detail = '') => {
    etapes.push({ nom, ok: !!ok, detail: masquer(detail) });
    journal(`${ok ? 'OK    ' : 'ÉCHEC '} ${nom}${detail ? ` : ${masquer(detail)}` : ''}`);
    return !!ok;
  };
  const etat = () => pont.status?.state || 'aucun état';
  const surScene = () => analyzeState(pont.queue, pont.status || {}).current;
  const dansKarafun = id => [...pont.queue, pont.status?.current].find(titre => titre && String(titre.queueId) === String(id));
  const ajouter = async chanson => {
    const avant = new Set([...pont.queue, pont.status?.current].filter(Boolean).map(titre => String(titre.queueId)));
    // La vraie fin de la file : KaraFun pour Mac 2.19 ignore sans rien dire la position 99999 que
    // l'application envoie d'ordinaire. Ce défaut-là n'est donc pas vu ici.
    pont.add(chanson.songId, CHANTEUR, pont.queue.length);
    return attendre(() => [...pont.queue, pont.status?.current].find(titre => titre?.queueId != null &&
      !avant.has(String(titre.queueId)) && Number(titre.songId) === chanson.songId), ms.commande);
  };
  // Après un échec, les derniers échanges, pour comprendre sans relancer ; ceux de
  // l'ouverture (core.*, connexion) sans leur contenu : un jeton, la fin du code.
  const conclure = () => {
    const code = etapes.every(e => e.ok) ? 0 : 1;
    if (code) for (const e of pont.events.slice(-25)) journal(masquer(`  ${e.dir} ${e.name} ${/^(core\.|connexion$)/.test(e.name) ? '' : JSON.stringify(e.data ?? null)}`).slice(0, 400));
    return { code, etapes };
  };
  const verdict = () => {
    // Un message que le pont n'a pas su lire : KaraFun a changé, même si tout le reste passe.
    const illisibles = pont.events.filter(e => e.name === 'message-ignore').map(e => `${e.data.type} (${e.data.reason})`);
    etape('Messages de KaraFun tous lus', !illisibles.length, [...new Set(illisibles)].join(', '));
    return conclure();
  };
  try {
    pont.connect(code);
    await attendre(() => pont.ready || pont.connectionState().discovery.limitedUntil, ms.relier);
    if (!pont.ready && pont.connectionState().discovery.limitedUntil) throw new NonJuge('KaraFun refuse l’adresse Internet de cette machine');
    if (!etape('Relier l’application à KaraFun', pont.ready, pont.ready ? `protocole ${pont.protocol}` : pont.lastError || pont.connectionState().label)) return verdict();
    await attendre(() => pont.status, ms.commande);
    if (pont.queue.length || surScene()) throw new NonJuge('la file de ce KaraFun n’est pas vide : rien n’y est touché');

    let trouvees = [];
    try { trouvees = await pont.search('queen'); } catch (erreur) { pont.lastError = erreur.message; }
    if (!etape('Chercher une chanson', trouvees.length >= 2, trouvees.length ? `${trouvees.length} titres` : pont.lastError || 'aucun titre')) return verdict();

    const premier = await ajouter(trouvees[0]);
    if (!etape('Ajouter une chanson', premier, premier ? '' : pont.lastError || 'elle n’arrive pas dans la file')) return verdict();
    etape('Nom du chanteur gardé', premier.singer === CHANTEUR, premier.singer === CHANTEUR ? '' : `reçu : ${premier.singer}`);

    // Chargée (3) ou déjà lancée (4) : KaraFun ignore « lancer » tant qu'il charge la chanson.
    await attendre(() => pont.status?.kcsState >= 3, ms.chargement);
    if (etat() !== 'playing') pont.play();
    const joue = await attendre(() => etat() === 'playing' && String(surScene()?.queueId) === String(premier.queueId), ms.lecture);
    etape('Lancer la chanson', joue, joue ? '' : `état : ${etat()}${pont.lastError ? `, ${pont.lastError}` : ''}`);
    if (dansKarafun(premier.queueId)) {
      if (joue) pont.next(); else await pont.remove(premier.queueId);
      const partie = await attendre(() => !dansKarafun(premier.queueId), ms.commande);
      etape(joue ? 'Passer à la suite' : 'Retirer la première chanson', partie, partie ? '' : 'elle est toujours dans KaraFun');
    }
    if (dansKarafun(premier.queueId)) return verdict();

    const second = await ajouter(trouvees[1]);
    if (etape('Ajouter une autre chanson', second, second ? '' : pont.lastError || 'elle n’arrive pas dans la file')) {
      const retrait = await pont.remove(second.queueId);
      etape('Retirer une chanson', retrait.ok, retrait.ok ? '' : retrait.message);
    }
    return verdict();
  } catch (erreur) {
    if (erreur instanceof NonJuge) { journal(`NON JUGÉ : ${erreur.message}`); return { code: 2, etapes, raison: erreur.message }; }
    etape('Essai mené jusqu’au bout', false, erreur.message);
    return conclure();
  } finally { pont.disconnect(); }
}

// Le verdict en tête de la page de l'exécution, que l'alerte ouvre.
const resume = ({ code, etapes, raison }) => [
  `## Liaison avec KaraFun : ${['tout marche', 'une étape échoue', `non jugée, ${raison}`][code]}`, '',
  ...etapes.map(e => `- ${e.ok ? '✅' : '❌'} ${e.nom}${e.detail ? ` : ${e.detail}` : ''}`), ''].join('\n');

if (require.main === module) {
  const code = String(process.env.CODE_KARAFUN || '').trim();
  if (!/^\d{4,}$/.test(code)) {
    console.error('CODE_KARAFUN : code de la télécommande absent ou illisible.');
    process.exit(2);
  }
  essayer({ code }).then(resultat => {
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, resume(resultat));
    process.exit(resultat.code);
  });
}

module.exports = { essayer, resume };
