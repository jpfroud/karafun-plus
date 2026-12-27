'use strict';
// Veille des versions (scripts/veille-versions.js), sans réseau : les réponses de
// endoflife.date et de GitHub sont simulées, sur le modèle de
// leurs réponses réelles du 6 novembre 2026, celles de KaraFun du 26 décembre 2026. Le premier test lit les vrais
// fichiers du dépôt : un changement de leur forme se voit ici, pas pendant la veille.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { versionsEnService, comparer, alertesCycle, cyclesLus, corpsIssue, versionsDuGuide, versionKarafun, veille, CYCLES, KARAFUN, FICHE, MARQUE } = require('../scripts/veille-versions');

const cycle = id => CYCLES.find(c => c.id === id);
const AUJOURDHUI = '2026-11-06';
const EN_SERVICE = { node: '26', debian: 'trixie', ubuntu: '26.04' };
// Une ligne LTS dont la phase LTS commence plus tard a, chez endoflife.date, isLts à
// vrai et ltsFrom à cette date. ltsFrom est vide quand isLts est faux, quand la phase
// LTS commence dès la sortie (Ubuntu) ou quand la date n'est pas connue
// (documentation de l'API v1).
const NODE = [
  { name: '27', releaseDate: '2027-04-22', isLts: true, ltsFrom: '2027-10-20', isEol: false, eolFrom: '2030-04-30', isMaintained: false },
  { name: '26', releaseDate: '2026-05-05', isLts: true, ltsFrom: '2026-10-28', isEol: false, eolFrom: '2029-04-30', isMaintained: true },
  { name: '25', releaseDate: '2025-10-15', isLts: false, ltsFrom: null, isEol: true, eolFrom: '2026-06-01', isMaintained: false },
];
const DEBIAN = [
  { name: '13', codename: 'Trixie', releaseDate: '2025-08-09', isLts: false, isEol: false, eolFrom: '2030-06-30', isMaintained: true },
  { name: '12', codename: 'Bookworm', releaseDate: '2023-06-10', isLts: false, isEol: false, eolFrom: '2028-06-30', isMaintained: true },
];
const UBUNTU = [
  { name: '26.10', releaseDate: '2026-10-15', isLts: false, isEol: false, eolFrom: '2027-07-01', isMaintained: true },
  { name: '26.04', releaseDate: '2026-04-23', isLts: true, isEol: false, eolFrom: '2031-05-29', isMaintained: true },
];
const alertes = (id, sorties, enService = EN_SERVICE, jour = AUJOURDHUI) => alertesCycle(cycle(id), enService, sorties, jour);

test('V1 les versions en service se lisent dans les vrais fichiers du dépôt', () => {
  const lues = versionsEnService();
  assert.deepEqual(Object.keys(lues).sort(), Object.keys(EN_SERVICE).sort());
  assert.match(lues.node, /^\d+$/);
  assert.match(lues.debian, /^[a-z]+$/);
  assert.match(lues.ubuntu, /^\d+\.\d+$/);
  assert.throws(() => versionsEnService(() => 'rien ici'), /Dockerfile : version introuvable/);
});

test('V2 une nouvelle LTS alerte ; une version non LTS, même plus récente, jamais', () => {
  assert.deepEqual(alertes('node', NODE), [], 'Node 27 pas encore LTS');
  assert.deepEqual(alertes('ubuntu', UBUNTU), [], 'Ubuntu 26.10 non LTS');
  const devenue = [{ ...NODE[0], releaseDate: '2027-04-22', isLts: true, ltsFrom: '2027-10-20' }, ...NODE.slice(1)];
  const [alerte, ...reste] = alertes('node', devenue, EN_SERVICE, '2027-10-25');
  assert.deepEqual(reste, []);
  assert.equal(alerte.cle, 'node:27');
  assert.equal(alerte.raison, 'nouvelle LTS');
  assert.equal(alerte.enService, '26');
  assert.equal(alerte.propose, '27');
  // Annoncée comme LTS mais pas encore sortie : pas d'alerte tant qu'elle n'est pas parue.
  assert.deepEqual(alertes('node', devenue, EN_SERVICE, '2027-04-01'), []);
  // Regression: relecture gstack-review de la branche finale (passe contradictoire) —
  // parue, mais sa phase LTS pas encore commencée (isLts vrai, ltsFrom à venir) :
  // elle était proposée comme « nouvelle LTS » six mois trop tôt.
  assert.deepEqual(alertes('node', devenue, EN_SERVICE, '2027-06-01'), [], 'pas encore LTS le 1er juin');
  // Une ligne non LTS en service enfreint la règle, même si rien de plus récent n'est paru.
  const nonLts = [{ ...NODE[0], isMaintained: true }, NODE[1]];
  assert.deepEqual(alertes('node', nonLts, { ...EN_SERVICE, node: '27' }, '2027-05-01').map(a => [a.cle, a.enService, a.propose, a.raison]),
    [['node:hors-lts:27', '27', '26', 'pas une LTS']]);
});

test('V3 Debian se reconnaît à son nom de code, 3.10 se compare à 3.9 comme des nombres', () => {
  assert.deepEqual(alertes('debian', DEBIAN), []);
  const suivante = [{ name: '14', codename: 'Forky', releaseDate: '2026-11-01', isLts: false, isEol: false, eolFrom: '2032-06-30', isMaintained: true }, ...DEBIAN];
  assert.deepEqual(alertes('debian', suivante).map(a => [a.cle, a.enService, a.propose, a.raison]), [['debian:14', '13', '14', 'nouvelle version stable']]);
  assert.ok(comparer('3.10', '3.9') > 0);
  assert.ok(comparer('1.7.12', '1.7.9') > 0);
  assert.equal(comparer('26.04', '26.04'), 0);
});

test('V4 une fin de support proche alerte, la version sans remplaçant compris', () => {
  // LTS dès sa sortie (ltsFrom vide) : seule la fin de support est en jeu ici, même le 1er octobre.
  const proche = [{ ...NODE[1], ltsFrom: null, eolFrom: '2027-04-30' }];
  assert.deepEqual(alertes('node', proche, EN_SERVICE, '2026-10-01'), [], '211 jours : trop tôt');
  const [fin] = alertes('node', proche, EN_SERVICE, '2026-11-01');
  assert.equal(fin.cle, 'node:fin:26');
  assert.equal(fin.raison, 'fin de support le 2027-04-30');
  const [finie] = alertes('node', [{ ...NODE[1], isEol: true }]);
  assert.equal(finie.raison, 'plus maintenue');
  assert.notEqual(finie.cle, fin.cle, 'autre clé : la fin effective prévient de nouveau');
  assert.deepEqual(alertes('debian', [{ ...DEBIAN[0], isMaintained: false }]).map(a => a.raison), ['plus maintenue']);
  assert.deepEqual(alertes('debian', [{ ...DEBIAN[0], eolFrom: null }]), [], 'sans date de fin connue : pas d’alerte');
});

test('V5 une version en service inconnue ou une réponse illisible fait échouer, jamais taire', () => {
  assert.throws(() => alertes('node', NODE.slice(2)), /version en service 26 inconnue/);
  assert.throws(() => alertes('debian', UBUNTU), /version en service trixie inconnue/);
  for (const reponse of [null, {}, { result: {} }, { result: { releases: [] } }, { result: { releases: 'x' } }]) {
    assert.throws(() => cyclesLus(reponse, 'nodejs'), /réponse inattendue/, JSON.stringify(reponse));
  }
  const bon = { name: '26', releaseDate: '2026-05-05', isLts: true, isEol: false, isMaintained: true, eolFrom: '2029-04-30' };
  const lire = cycle => cyclesLus({ result: { releases: [cycle] } }, 'nodejs');
  assert.equal(lire(bon).length, 1);
  assert.equal(lire({ ...bon, eolFrom: null }).length, 1, 'sans date de fin connue');
  // ltsFrom (début de la phase LTS) : vide, ou une vraie date ; sinon la ligne serait
  // jugée LTS ou non à tort (relecture gstack-review de la branche finale, passe 2).
  assert.equal(lire({ ...bon, ltsFrom: null }).length, 1, 'sans date de LTS connue');
  assert.equal(lire({ ...bon, ltsFrom: '2026-10-28' }).length, 1, 'LTS à une date donnée');
  for (const ltsFrom of ['bientôt', '2026-13-99', 20261028, ['2026-10-28']]) {
    assert.throws(() => lire({ ...bon, ltsFrom }), /cycle illisible/, JSON.stringify(ltsFrom));
  }
  // Un nom de version ou une date qui n'en est pas un n'entre jamais dans l'issue.
  assert.throws(() => lire({ ...bon, name: '26<img src=x>' }), /cycle illisible/);
  assert.throws(() => lire({ ...bon, releaseDate: 'bientôt' }), /cycle illisible/);
  for (const eolFrom of ['2026-13-99', '2029-04-30 texte libre', ['2029-04-30 texte libre'], 20290430]) {
    assert.throws(() => lire({ ...bon, eolFrom }), /cycle illisible/, JSON.stringify(eolFrom));
  }
  // Un champ renommé ferait taire les alertes : échec, jamais « tout est à jour ».
  for (const champ of ['isLts', 'isEol', 'isMaintained', 'eolFrom']) {
    const { [champ]: _, ...sans } = bon;
    assert.throws(() => lire(sans), /cycle illisible/, champ);
  }
  assert.throws(() => alertes('node', [{ ...NODE[1], isLts: false }]), /aucune version LTS parue/);
});

const renvoi = (vers, status = 302) => ({ status, vers });
const TELECHARGEMENTS = {
  'https://www.karafun.com/download/windows.html': renvoi('https://cdn.exemple.test/sl/1/a/KaraFun-Setup-3.15.0.164-Standalone.exe'),
  'https://www.karafun.com/download/mac.html': renvoi('https://cdn.exemple.test/sl/1/b/KaraFun_2.19.0.dmg'),
  'https://business.karafun.com/stage/download/windows': renvoi('https://cdn.exemple.test/sl/1/c/KaraFun-Stage-Setup-3.15.0.164-Standalone.exe'),
  'https://business.karafun.com/stage/download/mac': renvoi('https://cdn.exemple.test/sl/1/d/KaraFun_Stage_1.1.0.dmg'),
};

// Réseau simulé : réponses par adresse, écritures notées.
function reseau({ issues = [], reponses = {}, refus = null, assignees = [{ login: 'proprietaire' }] } = {}) {
  const ecritures = [];
  const table = {
    'https://endoflife.date/api/v1/products/nodejs/': { result: { releases: NODE } },
    'https://endoflife.date/api/v1/products/ubuntu/': { result: { releases: UBUNTU } },
    'https://endoflife.date/api/v1/products/debian/': { result: { releases: DEBIAN } },
    ...TELECHARGEMENTS,
    ...reponses,
  };
  const appel = async (url, options = {}) => {
    if (options.method) {
      if (refus && url.endsWith(refus)) return { ok: false, status: 500, json: async () => ({}) };
      ecritures.push({ url: url.replace('https://api.github.com/repos/proprietaire/depot', ''), methode: options.method, corps: JSON.parse(options.body), entetes: options.headers });
      return { ok: true, status: 201, json: async () => ({ number: 7, assignees }) };
    }
    if (url.includes('/repos/proprietaire/depot/issues?')) return { ok: true, status: 200, json: async () => issues };
    if (!(url in table)) throw new Error(`adresse inattendue : ${url}`);
    const reponse = table[url];
    if (reponse.vers !== undefined) {
      assert.equal(options.redirect, 'manual', 'la redirection se lit, le logiciel ne se télécharge pas');
      return { ok: false, status: reponse.status, headers: new Headers(reponse.vers === null ? {} : { location: reponse.vers }) };
    }
    if (typeof reponse === 'number') return { ok: false, status: reponse, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => reponse };
  };
  return { appel, ecritures };
}
const FICHE_ESSAI = {
  images: { 'pause.webp': { logiciel: 'karafun', systeme: 'windows', version: '3.15.0.164' }, 'code.webp': { logiciel: 'karafun', systeme: 'windows', version: '3.15.0.164' },
    'stage-pause.webp': { logiciel: 'stage', systeme: 'windows', version: '3.15.0.164' } },
  sansImage: { 'karafun-mac': { version: '2.19.0' }, 'stage-mac': { version: '1.1.0' } },
};
const FICHIERS = {
  [FICHE]: JSON.stringify(FICHE_ESSAI),
  Dockerfile: 'FROM node:26-trixie-slim@sha256:c\n',
  '.github/workflows/ci.yml': 'runs-on: ubuntu-26.04\n',
};
const lancer = (filet, jour = AUJOURDHUI) => veille({ appel: filet.appel, lire: f => FICHIERS[f], aujourdHui: jour, depot: 'proprietaire/depot', jeton: 'jeton-essai', journal: () => {} });
const parution = (produit, sorties, sortie) => ({ [`https://endoflife.date/api/v1/products/${produit}/`]: { result: { releases: [sortie, ...sorties] } } });
const FORKY = { name: '14', codename: 'Forky', releaseDate: '2026-11-01', isLts: false, isEol: false, eolFrom: '2032-06-30', isMaintained: true };
const NOUVELLE_DEBIAN = parution('debian', DEBIAN, FORKY);
const NOUVELLE_UBUNTU = parution('ubuntu', UBUNTU, { name: '28.04', releaseDate: '2026-11-01', isLts: true, isEol: false, eolFrom: '2033-05-31', isMaintained: true });

test('V6 Playwright, Trivy, zizmor et actionlint ne regardent plus la veille : leur ancienne issue se ferme seule', async () => {
  const body = `${MARQUE}\n<!-- cles: playwright:1.66.1 -->\n| [Playwright](https://github.com/microsoft/playwright/releases) | 1.66.0 | 1.66.1 | nouvelle version |`;
  const filet = reseau({ issues: [{ number: 71, body }] });
  // Une adresse de plus que celles d'endoflife.date, de KaraFun et des issues serait refusée (reseau).
  assert.equal((await lancer(filet)).action, 'issue #71 fermée');
});

test('V7 tout à jour et aucune issue : aucune écriture', async () => {
  const filet = reseau();
  const { alertes: vues, action } = await lancer(filet);
  assert.deepEqual(vues, []);
  assert.equal(action, 'rien à faire');
  assert.deepEqual(filet.ecritures, []);
});

test('V8 une alerte ouvre une seule issue, assignée au propriétaire du dépôt', async () => {
  const filet = reseau({ reponses: NOUVELLE_DEBIAN });
  const { action } = await lancer(filet);
  assert.equal(action, 'issue #7 ouverte');
  assert.equal(filet.ecritures.length, 1);
  const [{ url, methode, corps, entetes }] = filet.ecritures;
  assert.equal(url, '/issues');
  assert.equal(methode, 'POST');
  assert.deepEqual(corps.assignees, ['proprietaire']);
  assert.equal(corps.title, 'Veille des versions : 1 remontée à faire');
  assert.ok(corps.body.startsWith(MARQUE));
  assert.match(corps.body, /\| \[Debian \(images\)\]\(https:\/\/endoflife\.date\/debian\) \| 13 \| 14 \| nouvelle version stable \|/);
  assert.match(corps.body, /Règle de la dernière LTS/);
  assert.equal(entetes.Authorization, 'Bearer jeton-essai');
});

test('V9 issue ouverte : inchangée sans écriture, message seulement pour une alerte nouvelle', async () => {
  const [alerteDebian] = alertes('debian', [FORKY, ...DEBIAN]);
  const issue = { number: 3, body: corpsIssue([alerteDebian]) };
  const autres = [{ number: 1, body: 'autre issue du robot' }, { number: 2, body: `${MARQUE} dans une PR`, pull_request: {} }];

  const meme = reseau({ issues: [...autres, issue], reponses: NOUVELLE_DEBIAN });
  assert.equal((await lancer(meme)).action, 'issue #3 inchangée');
  assert.deepEqual(meme.ecritures, []);

  const plus = reseau({ issues: [...autres, issue], reponses: { ...NOUVELLE_DEBIAN, ...NOUVELLE_UBUNTU } });
  assert.equal((await lancer(plus)).action, 'issue #3 mise à jour');
  assert.deepEqual(plus.ecritures.map(e => [e.methode, e.url]), [['POST', '/issues/3/comments'], ['PATCH', '/issues/3']]);
  assert.match(plus.ecritures[0].corps.body, /^Nouveau :\n\n- Ubuntu \(CI\) : nouvelle LTS, 26\.04 en service, 28\.04 proposé$/);
  assert.equal(plus.ecritures[1].corps.title, 'Veille des versions : 2 remontées à faire');

  // Une alerte en moins : le corps change, sans message.
  const moins = reseau({ issues: [{ number: 3, body: plus.ecritures[1].corps.body }], reponses: NOUVELLE_DEBIAN });
  assert.equal((await lancer(moins)).action, 'issue #3 mise à jour');
  assert.deepEqual(moins.ecritures.map(e => [e.methode, e.url]), [['PATCH', '/issues/3']]);
});

test('V10 tout à jour avec une issue ouverte : message puis fermeture', async () => {
  const [alerteDebian] = alertes('debian', [FORKY, ...DEBIAN]);
  const filet = reseau({ issues: [{ number: 3, body: corpsIssue([alerteDebian]) }] });
  assert.equal((await lancer(filet)).action, 'issue #3 fermée');
  assert.deepEqual(filet.ecritures.map(e => [e.methode, e.url]), [['POST', '/issues/3/comments'], ['PATCH', '/issues/3']]);
  assert.deepEqual(filet.ecritures[1].corps, { state: 'closed', state_reason: 'completed' });
});

test('V11 une source en panne fait échouer sans rien écrire', async () => {
  const panne = reseau({ reponses: { 'https://endoflife.date/api/v1/products/debian/': 503 } });
  await assert.rejects(lancer(panne), /products\/debian\/ : HTTP 503/);
  assert.deepEqual(panne.ecritures, []);
  // Liste des issues illisible : aucune écriture, sinon une seconde issue s'ouvrirait.
  const issues = reseau({ issues: { message: 'indisponible' }, reponses: NOUVELLE_DEBIAN });
  await assert.rejects(lancer(issues), /issues ouvertes : réponse inattendue/);
  assert.deepEqual(issues.ecritures, []);
});

test('V12 --simulation n’écrit rien et le script refuse de tourner sans jeton', async () => {
  const filet = reseau({ reponses: NOUVELLE_DEBIAN });
  const lignes = [];
  const { action, alertes: vues } = await veille({ appel: filet.appel, lire: f => FICHIERS[f], aujourdHui: AUJOURDHUI, simulation: true, journal: ligne => lignes.push(ligne) });
  assert.equal(action, 'simulation');
  assert.equal(vues.length, 1);
  assert.deepEqual(filet.ecritures, []);
  assert.match(lignes.join('\n'), /Debian \(images\) : nouvelle version stable, 13 en service, 14 proposé/);
  const { GITHUB_REPOSITORY, GITHUB_TOKEN, ...env } = process.env;
  const sans = spawnSync(process.execPath, [require.resolve('../scripts/veille-versions')], { encoding: 'utf8', env });
  assert.equal(sans.status, 2);
  assert.match(sans.stderr, /GITHUB_REPOSITORY et GITHUB_TOKEN sont requis/);
});

test('V13 une issue ouverte sans assigné fait échouer : personne ne serait prévenu', async () => {
  const filet = reseau({ reponses: NOUVELLE_DEBIAN, assignees: [] });
  await assert.rejects(lancer(filet), /issue #7 ouverte sans assigné/);
});

test('V14 un message refusé laisse l’issue telle quelle : le lendemain le renvoie', async () => {
  const [alerteDebian] = alertes('debian', [FORKY, ...DEBIAN]);
  const issue = { number: 3, body: corpsIssue([alerteDebian]) };
  const reponses = { ...NOUVELLE_DEBIAN, ...NOUVELLE_UBUNTU };
  const panne = reseau({ issues: [issue], reponses, refus: '/issues/3/comments' });
  await assert.rejects(lancer(panne), /HTTP 500/);
  assert.deepEqual(panne.ecritures, [], 'corps inchangé : les clés restent les anciennes');
  const lendemain = reseau({ issues: [issue], reponses });
  await lancer(lendemain);
  assert.deepEqual(lendemain.ecritures.map(e => [e.methode, e.url]), [['POST', '/issues/3/comments'], ['PATCH', '/issues/3']]);
});

test('V15 du texte ajouté au-dessus du marqueur n’ouvre pas une seconde issue', async () => {
  const [alerteDebian] = alertes('debian', [FORKY, ...DEBIAN]);
  const filet = reseau({ issues: [{ number: 3, body: `Note du mainteneur\n\n${corpsIssue([alerteDebian])}` }], reponses: NOUVELLE_DEBIAN });
  assert.equal((await lancer(filet)).action, 'issue #3 mise à jour');
  assert.deepEqual(filet.ecritures.map(e => [e.methode, e.url]), [['PATCH', '/issues/3']]);
});

test('V16 un champ renommé par la source ne ferme jamais l’issue', async () => {
  const [alerteDebian] = alertes('debian', [FORKY, ...DEBIAN]);
  const sansLts = NODE.map(({ isLts, ...reste }) => reste);
  const filet = reseau({ issues: [{ number: 3, body: corpsIssue([alerteDebian]) }], reponses: { 'https://endoflife.date/api/v1/products/nodejs/': { result: { releases: sansLts } } } });
  await assert.rejects(lancer(filet), /nodejs : cycle illisible/);
  assert.deepEqual(filet.ecritures, []);
});

test('V18 un nouveau KaraFun alerte le jour même et dit ce que montre le guide', async () => {
  const windows = 'https://www.karafun.com/download/windows.html', mac = 'https://www.karafun.com/download/mac.html';
  const filet = reseau({ reponses: { [windows]: renvoi('https://cdn.exemple.test/x/KaraFun-Setup-3.16.0.12-Standalone.exe') } });
  const { alertes: [alerte, ...reste] } = await lancer(filet);
  assert.deepEqual(reste, []);
  assert.equal(alerte.cle, 'karafun-windows:3.16.0.12');
  assert.equal(alerte.raison, 'le guide montre 3.15.0.164, KaraFun est à 3.16.0.12 : 2 images à vérifier');
  const [{ corps }] = filet.ecritures;
  assert.equal(corps.title, 'Veille des versions : KaraFun a changé, guide à vérifier');
  assert.match(corps.body, /\| \[KaraFun Windows\]\(https:\/\/www\.karafun\.com\/download\/windows\.html\) \| 3\.15\.0\.164 \| 3\.16\.0\.12 \| le guide montre/);
  assert.match(corps.body, /scripts\/guide-captures\.json/);
  assert.doesNotMatch(corps.body, /Une montée change/, 'consigne des outils : hors sujet ici');

  // Sur Mac, le guide n'a pas d'image : le dire. Le message de l'issue ne répète pas les versions.
  const issue = { number: 3, body: corps.body };
  const plus = reseau({ issues: [issue], reponses: { ...NOUVELLE_DEBIAN, [mac]: renvoi('https://cdn.exemple.test/x/KaraFun_2.20.0.dmg') } });
  await lancer(plus);
  assert.equal(plus.ecritures[0].corps.body, 'Nouveau :\n\n- Debian (images) : nouvelle version stable, 13 en service, 14 proposé\n- KaraFun Mac : KaraFun est passé de 2.19.0 à 2.20.0 ; aucune image dans le guide, essai à refaire');
  assert.equal(plus.ecritures[1].corps.title, 'Veille des versions : KaraFun a changé, guide à vérifier, 1 remontée à faire');
  assert.match(plus.ecritures[1].corps.body, /Une montée change/);
});

test('V19 une adresse de KaraFun illisible fait échouer, sans rien écrire', async () => {
  for (const { id, lien } of KARAFUN) {
    for (const reponse of [renvoi(null), renvoi(null, 200), renvoi(null, 404), renvoi('https://cdn.exemple.test/accueil'), renvoi('http://['), renvoi('https://cdn.exemple.test/x/KaraFun-derniere.exe')]) {
      const filet = reseau({ reponses: { ...NOUVELLE_DEBIAN, [lien]: reponse } });
      await assert.rejects(lancer(filet), /redirection attendue|version introuvable dans la redirection/, `${id} ${JSON.stringify(reponse)}`);
      assert.deepEqual(filet.ecritures, []);
    }
  }
  // Stage servi à la place de KaraFun, ou Windows à la place du Mac : jamais comparé.
  const [windows, , stage] = KARAFUN;
  const filet = reseau({ reponses: { [windows.lien]: TELECHARGEMENTS[stage.lien] } });
  await assert.rejects(versionKarafun(filet.appel, windows), /version introuvable/);
});

test('V20 la fiche des captures donne la plus ancienne version montrée, et rien d’illisible ne passe', () => {
  const lire = changer => { const fiche = structuredClone(FICHE_ESSAI); changer(fiche); return versionsDuGuide(JSON.stringify(fiche)); };
  assert.deepEqual(lire(f => { f.images['code.webp'].version = '3.16.0.12'; })['karafun-windows'], { version: '3.15.0.164', images: 2 }, 'une image pas encore revue suffit');
  assert.deepEqual(lire(() => {})['karafun-mac'], { version: '2.19.0', images: 0 });
  assert.throws(() => lire(f => { delete f.sansImage['stage-mac']; }), /stage-mac absent/);
  assert.throws(() => lire(f => { f.images['code.webp'].version = 'la dernière'; }), /illisible/);
  assert.throws(() => lire(f => { f.images['code.webp'].systeme = 'linux'; }), /karafun-linux/);
  assert.throws(() => lire(f => { f.sansImage['karafun-windows'] = { version: '3.15.0.164' }; }), /avec et sans image/);
});
