'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'client.html'), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0]?.[1];
assert.ok(script, 'script de la page client');

class Element {
  constructor(id = '') {
    this.id = id;
    this.hidden = false;
    this.value = '';
    this.textContent = '';
    this.innerHTML = '';
    this.dataset = {};
    this.listeners = {};
    this.classList = { toggle() {} };
  }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  // Barre d'infos rendue ligne par ligne (C3).
  get children() { return this._children || (this._children = []); }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  remove() { if (this.parent) this.parent._children = this.parent.children.filter(child => child !== this); this.parent = null; }
  set innerHTML(value) { this._innerHTML = value; this.htmlWrites = (this.htmlWrites || 0) + 1; }
  get innerHTML() { return this._innerHTML; }
  setAttribute() {}
  querySelector() { return new Element(); }
  querySelectorAll() { return []; }
  focus() {}
  scrollIntoView() {}
}

const elements = new Map();
const get = id => elements.get(id) || (elements.set(id, new Element(id)), elements.get(id));
const tabs = ['table', 'queue', 'catalog'].map(name => Object.assign(get(`nav-${name}`), { dataset: { tab: name } }));
const document = {
  title: '', activeElement: null, listeners: {},
  getElementById: get,
  createElement: () => new Element(),
  body: { children: [] }, // fenêtres modales : fond rendu inerte
  querySelectorAll(selector) { return selector === '.tabs button' ? tabs : []; },
  addEventListener(name, listener) { this.listeners[name] = listener; },
  contains() { return true; },
};

const alice = { id: 'alice', name: 'Alice', active: true, songs: [], invites: [], inKaraFun: [] };
const bob = { id: 'bob', name: 'Bob', active: true, songs: [], invites: [], inKaraFun: [] };
let managedIds = [];
let invites = [];
let battle = { phase: 'idle', eligiblePersonIds: [], votedPersonIds: [] };
let lastClaimCode = null;
let proposedBy = null;
let proposedSongs = null;
let proposerChoice = null;
let duetPartners = [
  { id: 'marine', name: 'Marine', table: 'Table 2', tableId: '2' },
  { id: 'bob', name: 'Bob', table: 'Table 1', tableId: '1' },
];
const state = () => ({ table: { id: '1', name: 'Table 1', headcount: 2, activeCount: 2 },
  tablePeople: [{ ...alice, invites }, bob], managedIds, people: [], queue: [], waiting: [],
  battle, catalogAvailable: true, stage: null, next: null, rules: {} });
const response = data => ({ ok: true, json: async () => data });
const searches = [];
let releaseAbba = null;
const fetch = async (url, options = {}) => {
  if (url.startsWith('/api/state?')) return response(state());
  if (url.startsWith('/api/catalog/categories?')) return response([{ name: 'Top', filter: 'top' }]);
  if (url.startsWith('/api/catalog/songs?')) return response({ songs: [{ songId: 9, title: 'La chanson', artist: 'Artiste' }], total: 1 });
  if (url.startsWith('/api/search?')) {
    const q = new URLSearchParams(url.split('?')[1]).get('q');
    searches.push(q);
    // Réponse retenue pour vérifier qu'une réponse en retard n'écrase pas la dernière.
    if (q === 'Abba') await new Promise(resolve => { releaseAbba = resolve; });
    if (q === 'Panne') return { ok: false, status: 503, json: async () => ({ error: 'Catalogue KaraFun indisponible.' }) };
    return response(q === 'Abba' ? [{ songId: 7, title: 'Dancing Queen', artist: 'ABBA' }]
      : [{ songId: 42, title: 'Bohemian Rhapsody', artist: 'Queen' }, { songId: 43, title: 'Don’t Stop Me Now', artist: 'Queen' },
        { songId: 44, title: 'We Will Rock You', artist: 'Queen' }]);
  }
  if (url.startsWith('/api/duo/partners?')) return response(duetPartners);
  if (url === '/api/table/battle/propose') {
    const body = JSON.parse(options.body);
    proposedBy = body.personId;
    proposedSongs = body.songs;
    proposerChoice = body.proposerChoice;
    battle = { id: 'vote-new', phase: 'voting', eligiblePersonIds: ['alice', 'bob'], votedPersonIds: [], yesVotes: 0, noVotes: 0, threshold: 2, eligible: 2 };
    return response({ ok: true });
  }
  if (url === '/api/table/person/claim') {
    lastClaimCode = JSON.parse(options.body).code;
    managedIds = ['alice'];
    return response({ id: 'alice', token: 'owned-token' });
  }
  throw new Error(`Requête inattendue : ${url}`);
};
const saved = new Map();
const localStorage = { getItem: key => saved.get(key) || null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
let poll;
const timers = new Map();
let timerId = 0;
// Fin de frappe : lance les recherches en attente (délai de 300 ms).
const finishTyping = () => {
  for (const [id, timer] of timers) if (timer.ms === 300) { timers.delete(id); timer.fn(); }
};
const context = { document, fetch, localStorage, location: { pathname: '/t/1/secret' },
  window: { isSecureContext: false, scrollTo() {} }, navigator: {}, URLSearchParams,
  setInterval: fn => { poll = fn; }, setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
  clearTimeout: id => timers.delete(id),
  console, Date, Number, String, Set, Array, JSON, Math };
vm.runInNewContext(script, context, { filename: 'client.html' });
const settle = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  await settle();
  assert.equal(get('noSingerBox').hidden, true, 'les accès sont présentés dans les cartes de la table sans doublon');
  assert.equal(get('addPersonBox').hidden, true, 'le bloc d’ajout disparaît quand la table est complète');
  assert.equal(get('catalogAccessBox').hidden, false, 'le catalogue explique comment obtenir le droit d’ajouter');
  assert.match(get('catalogAccessActions').innerHTML, /Reprendre un chanteur inscrit/);
  assert.equal(get('quickSongBox').hidden, true);

  tabs[2].listeners.click({ target: tabs[2] });
  await settle();
  get('catalogContent').listeners.click({ target: { closest: () => ({ dataset: { categoryIndex: '0' }, hasAttribute: key => key === 'data-category-index' }) } });
  await settle();
  get('catalogContent').listeners.click({ target: { closest: () => ({ dataset: { songIndex: '0' }, hasAttribute: key => key === 'data-song-index' }) } });
  assert.match(get('sheetPanel').innerHTML, /Avant d’ajouter « La chanson »/);
  assert.match(get('sheetPanel').innerHTML, /Reprendre un chanteur inscrit/);

  // Retours du 4 octobre (D3) : on se retrouve dans la liste de toute la table, « C’est moi ».
  document.listeners.click({ target: { closest: selector => selector === '[data-access-go]' ? { dataset: { accessGo: 'claim' } } : null } });
  assert.match(get('sheetPanel').innerHTML, /Toute la table/);
  assert.match(get('sheetPanel').innerHTML, /data-sheet-claim="alice"/);
  document.listeners.click({ target: { closest: selector => selector === '[data-sheet-claim]' ? { dataset: { sheetClaim: 'alice' } } : null } });
  assert.match(get('sheetPanel').innerHTML, /Code de reprise à 4 chiffres/);
  get('claimCode').value = '1234';
  get('claimForm').listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(lastClaimCode, '1234');
  assert.equal(get('quickSongBox').hidden, true, 'la table ordinaire utilise les boutons de chaque chanteur');
  assert.equal(get('catalogAccessBox').hidden, true);
  assert.match(get('peopleList').innerHTML, /data-add-song="alice"/);
  assert.doesNotMatch(get('peopleList').innerHTML, /data-add-song="bob"/, 'un téléphone ne modifie pas les autres chanteurs');
  assert.match(get('sheetPanel').innerHTML, /Ajouter à sa liste/, 'le titre choisi est conservé');
  get('songPerson').value = 'alice';
  get('duetSongChoice').listeners.click();
  await settle();
  assert.match(get('sheetPanel').innerHTML, /Avec qui\u00a0\?/);
  assert.ok(get('sheetPanel').innerHTML.indexOf('À ma table') < get('sheetPanel').innerHTML.indexOf('Autres tables · invitation à accepter'),
    'les partenaires de la table précèdent les autres même si l’API les renvoie après');
  assert.ok(get('sheetPanel').innerHTML.indexOf('Bob · Table 1') < get('sheetPanel').innerHTML.indexOf('Marine · Table 2'));
  assert.match(get('sheetPanel').innerHTML, /↗ Marine · Table 2/, 'chaque personne d’une autre table est signalée dans la liste');
  get('duoPartner').value = 'bob';
  get('duoPartner').listeners.change();
  assert.equal(get('sendDuo').textContent, 'Ajouter le duo', 'même table : le duo est ajouté directement');
  duetPartners = [{ id: 'marine', name: 'Marine', table: 'Table 2', tableId: '2' }];
  get('duetSongChoice').listeners.click();
  await settle();
  assert.doesNotMatch(get('sheetPanel').innerHTML, /À ma table/);
  assert.match(get('sheetPanel').innerHTML, /Autres tables · invitation à accepter/);
  get('duoPartner').value = 'marine';
  get('duoPartner').listeners.change();
  assert.equal(get('sendDuo').textContent, 'Envoyer l’invitation', 'autre table : invitation à accepter');

  invites = [{ entryId: 'duo-1', fromName: 'Marine', song: { songId: 5, title: 'Duo' } }];
  poll(); await settle();
  assert.equal(get('attention').hidden, false, 'l’invitation s’affiche en grand');
  assert.match(get('attentionTitle').textContent, /Marine propose un duo à Alice/);
  assert.match(document.title, /^\(1\)/);

  invites = [];
  battle = { id: 'vote-songs', phase: 'voting', mode: 'songs', yesVotes: 0, noVotes: 0,
    threshold: 1, eligiblePersonIds: ['alice'], votedPersonIds: [],
    songOptions: [{ songId: 42, title: 'Bohemian Rhapsody', artist: 'Queen', votes: 0 }] };
  poll(); await settle();
  const voteFormWrites = get('battleVotes').htmlWrites;
  battle = { ...battle, songOptions: [{ ...battle.songOptions[0], votes: 1 }] };
  poll(); await settle();
  assert.equal(get('battleVotes').htmlWrites, voteFormWrites,
    'un rafraîchissement des votes ne recrée pas le choix en cours');
  battle = { id: 'vote-1', phase: 'voting', eligiblePersonIds: ['alice'], votedPersonIds: [] };
  poll(); await settle();
  assert.equal(get('attentionTitle').textContent, 'Vote Battle : toute la salle chante\u00a0!');
  assert.match(get('attentionChoices').innerHTML, /data-choice="yes">Oui<.*data-choice="no">Non</);
  battle = { ...battle, votedPersonIds: ['alice'] };
  poll(); await settle();
  assert.equal(get('attention').hidden, true, 'la demande se retire après le vote');
  battle = { ...battle, phase: 'requested' };
  poll(); await settle();
  assert.equal(get('attention').hidden, true, 'rien à répondre une fois la Battle décidée');
  assert.match(get('infoBar').children.map(line => line.innerHTML).join(''), /La Battle aura lieu\u00a0! Au départ de la Battle, touche « Rejoindre la Battle »/, 'la Battle décidée est annoncée en haut');
  assert.match(get('battleText').textContent, /La Battle aura lieu/);
  managedIds = ['alice', 'bob'];
  battle = { phase: 'idle', eligiblePersonIds: [], votedPersonIds: [], minVoters: 5, registered: 4 };
  poll(); await settle();
  assert.equal(get('battleBox').hidden, true, 'moins d’inscrits que le minimum : pas de proposition de Battle');
  assert.doesNotMatch(get('battleVotes').innerHTML, /data-battle-propose/);
  battle = { phase: 'idle', eligiblePersonIds: [], votedPersonIds: [], minVoters: 5, registered: 5 };
  poll(); await settle();
  assert.equal(get('battleBox').hidden, false);
  // Au repos (E3) : l'explication est sous « Comment ça marche ? ».
  assert.match(get('battleHelpText').textContent, /au moins 5 votants/);
  assert.equal(get('battleHelp').hidden, false);
  assert.equal(get('battleText').hidden, true);
  assert.equal((get('battleVotes').innerHTML.match(/data-battle-propose/g) || []).length, 1,
    'un seul bouton Battle pour plusieurs chanteurs sur un téléphone');
  get('battleVotes').listeners.click({ target: { closest: selector => selector === '[data-battle-propose]'
    ? { dataset: { battlePropose: '' } } : null } });
  assert.match(get('sheetPanel').innerHTML, /Qui propose la Battle\u00a0\?/);
  get('battleProposer').value = 'bob';
  // Recherche pendant la frappe, sans bouton « Chercher ».
  assert.doesNotMatch(get('sheetPanel').innerHTML, /battleFind|>Chercher</, 'plus de bouton Chercher');
  searches.length = 0;
  get('battleSearch').value = 'Q';
  get('battleSearch').listeners.input();
  finishTyping();
  assert.match(get('battleSearchResults').textContent, /au moins 2 lettres/);
  get('battleSearch').value = 'Abb';
  get('battleSearch').listeners.input();
  get('battleSearch').value = 'Abba';
  get('battleSearch').listeners.input();
  assert.deepEqual(searches, [], 'la recherche attend la fin de la frappe');
  finishTyping();
  assert.deepEqual(searches, ['Abba'], 'une recherche pour le dernier texte tapé');
  get('battleSearch').value = 'Queen';
  get('battleSearch').listeners.input();
  let prevented = false;
  get('battleSearchForm').listeners.submit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true, 'Entrée ne recharge pas la page');
  await settle();
  finishTyping();
  assert.deepEqual(searches, ['Abba', 'Queen'], 'Entrée cherche tout de suite, sans recherche en double');
  assert.match(get('battleSearchResults').innerHTML, /Bohemian Rhapsody/);
  releaseAbba();
  await settle(); await settle();
  assert.doesNotMatch(get('battleSearchResults').innerHTML, /Dancing Queen/,
    'une réponse en retard n’écrase pas la dernière recherche');
  // Réponse en retard pendant l'attente de fin de frappe de la saisie suivante.
  // Regression: revue Codex de la PR #7 — le numéro de requête ne changeait
  // qu'au lancement différé.
  get('battleSearch').value = 'Abba';
  get('battleSearch').listeners.input();
  finishTyping();
  get('battleSearch').value = 'Queen';
  get('battleSearch').listeners.input();
  releaseAbba();
  await settle(); await settle();
  assert.doesNotMatch(get('battleSearchResults').innerHTML, /Dancing Queen/,
    'une réponse en retard ne s’affiche pas pendant la frappe suivante');
  finishTyping();
  await settle(); await settle();
  assert.match(get('battleSearchResults').innerHTML, /Bohemian Rhapsody/);
  get('battleSearch').value = 'Panne';
  get('battleSearch').listeners.input();
  finishTyping();
  await settle(); await settle();
  assert.equal(get('battleSearchResults').textContent, 'Catalogue KaraFun indisponible.',
    'une recherche en échec affiche la raison à la place des résultats');
  get('battleSearch').value = 'Queen';
  get('battleSearch').listeners.input();
  finishTyping();
  await settle(); await settle();
  assert.match(get('battleSearchResults').innerHTML, /Bohemian Rhapsody/, 'nouvel essai après l’échec');
  // Un titre suffit pour le vote ; on peut en ajouter deux autres (demande
  // du 18 décembre 2026 : plusieurs titres possibles, aucun imposé).
  const pickResult = index => get('battleSearchResults').listeners.click({ target: { closest: selector => selector === '[data-battle-result]'
    ? { dataset: { battleResult: String(index) } } : null } });
  pickResult(0);
  assert.match(get('battleSelected').innerHTML, /Bohemian Rhapsody/);
  assert.equal(get('battleMyChoice').value, '42');
  assert.equal(get('startBattleVote').disabled, false, 'un seul titre : le vote peut déjà partir');
  pickResult(1);
  pickResult(2);
  assert.equal(get('startBattleVote').disabled, false);
  get('startBattleVote').listeners.click();
  await settle(); await settle();
  assert.equal(proposedBy, 'bob', 'le demandeur est choisi après le clic');
  assert.deepEqual(proposedSongs.map(song => song.songId), [42, 43, 44], 'les trois titres sont transmis au vote');
  assert.equal(proposerChoice, 42, 'le vote du proposant est explicite');
  assert.equal(get('sheet').hidden, true);
  console.log('Client : chanson, duo, Battle unique (recherche à la frappe) et alertes OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
