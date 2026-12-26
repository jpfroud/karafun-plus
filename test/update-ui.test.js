'use strict';
// Mise à jour du serveur : exécuter le vrai script de staff.html dans le DOM
// simulé déjà utilisé par la recette de cette page, sans lancer ses autres tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const harnessPath = path.join(__dirname, 'staff-ui-coverage.test.js');
const harnessSource = fs.readFileSync(harnessPath, 'utf8');
const delimiter = '// ------------------------------------------------------------------ tests';
assert.ok(harnessSource.includes(delimiter), 'début des tests du DOM simulé trouvé');
let fixtureSource = harnessSource.slice(0, harnessSource.indexOf(delimiter));
// Le DOM simulé existant ne recharge pas de document : compter ce geste du
// navigateur pour vérifier qu'il intervient seulement après validation.
assert.ok(fixtureSource.includes('assign: url => page.assigned.push(url)'));
fixtureSource = fixtureSource.replace('assign: url => page.assigned.push(url)',
  'assign: url => page.assigned.push(url), reload: () => { page.reloads = (page.reloads || 0) + 1; }');
// Intl d'un navigateur particulier (sans données de fuseaux horaires) pour un test.
const contextEnd = 'console, Date, Number, String, Set, Map, Array, JSON, Math, Promise, Object, Error };';
assert.ok(fixtureSource.includes(contextEnd));
fixtureSource = fixtureSource.replace(contextEnd, contextEnd.replace(' };', ', ...(globalThis.intlForTest ? { Intl: globalThis.intlForTest } : {}) };'));
const fixtureModule = { exports: {} };
new Function('require', '__dirname', 'module', fixtureSource + '\nmodule.exports = { openPage, baseWorld, sessionMap };')(
  createRequire(harnessPath), __dirname, fixtureModule);
const { openPage, baseWorld, sessionMap } = fixtureModule.exports;

function serverWorld(update = {}) {
  return { ...baseWorld(), app: { mode: 'server', version: 'v1.0.0' }, update: {
    enabled: true, busy: false, blockedReason: null, requiresConfirmation: false,
    phase: 'idle', currentVersion: 'v1.0.0', message: '', ...update,
  } };
}

test('mise à jour : réservée au mode serveur avec son agent installé', async () => {
  const pc = await openPage({ world: { ...serverWorld(), app: { mode: 'pc', version: 'v1.0.0' } } });
  assert.equal(pc.$('serverUpdatePanel').hidden, true);
  await pc.$('serverUpdateButton').onclick();
  assert.equal(pc.postsTo('/api/staff/update').length, 0);
  const noAgent = await openPage({ world: serverWorld({ enabled: false }) });
  assert.equal(noAgent.$('serverUpdatePanel').hidden, true);
  await noAgent.$('serverUpdateButton').onclick();
  assert.equal(noAgent.postsTo('/api/staff/update').length, 0);
  const installed = await openPage({ world: serverWorld() });
  assert.equal(installed.$('serverUpdatePanel').hidden, false);
  assert.match(installed.$('serverUpdateStatus').textContent, /v1\.0\.0/);
  assert.equal(installed.$('serverUpdateButton').disabled, false);
});

test('mise à jour : hors soirée, un clic authentifié suffit et le double clic ne soumet pas deux demandes', async () => {
  const page = await openPage({ world: serverWorld() });
  page.replies['/api/staff/update'] = () => {
    Object.assign(page.world.update, { busy: true, phase: 'checking', requestId: 'request-1' });
    return { ok: true, update: page.world.update };
  };
  const first = page.$('serverUpdateButton').onclick();
  const second = page.$('serverUpdateButton').onclick();
  await Promise.all([first, second]);
  await page.flush();
  assert.equal(page.postsTo('/api/staff/update').length, 1);
  const request = page.lastPost('/api/staff/update');
  assert.equal(request.headers['x-staff-key'], '123456');
  assert.deepEqual(request.body, {});
  assert.equal(page.confirms.length, 0, 'aucune deuxième confirmation nécessaire');
  assert.equal(page.$('serverUpdateButton').disabled, true);
  assert.match(page.$('serverUpdateStatus').textContent, /dernière version/);
});

test('mise à jour : une soirée active demande confirmation, annuler ne soumet rien', async () => {
  const page = await openPage({ world: serverWorld({ requiresConfirmation: true }) });
  page.confirmAnswer = false;
  const fetches = page.fetches.length;
  assert.equal(page.$('serverUpdateButton').disabled, false);
  await page.$('serverUpdateButton').onclick();
  assert.equal(page.confirms.length, 1);
  assert.match(page.confirms[0], /soirée.*en cours/i);
  assert.match(page.confirms[0], /interruption.*brève|brève.*interruption/i);
  assert.match(page.confirms[0], /tables.*chansons.*ordre.*conservés/i);
  assert.equal(page.postsTo('/api/staff/update').length, 0);
  assert.equal(page.fetches.length, fetches, 'annuler ne fait aucune requête');
  assert.equal(page.$('serverUpdateButton').disabled, false);
});

test('mise à jour : confirmer la soirée active envoie seulement confirmActive une fois', async () => {
  const page = await openPage({ world: serverWorld({ requiresConfirmation: true }) });
  page.replies['/api/staff/update'] = () => {
    Object.assign(page.world.update, { busy: true, phase: 'checking', requestId: 'request-live' });
    return { ok: true, update: page.world.update };
  };
  const first = page.$('serverUpdateButton').onclick();
  const second = page.$('serverUpdateButton').onclick();
  await Promise.all([first, second]);
  await page.flush();
  assert.equal(page.confirms.length, 1);
  assert.equal(page.postsTo('/api/staff/update').length, 1);
  const request = page.lastPost('/api/staff/update');
  assert.equal(request.headers['x-staff-key'], '123456');
  assert.deepEqual(request.body, { confirmActive: true });
  assert.equal(page.$('serverUpdateButton').disabled, true);
});

test('mise à jour : un blocage technique garde le bouton verrouillé même pendant une soirée', async () => {
  const blockedReason = 'Un envoi à KaraFun est en cours.';
  const page = await openPage({ world: serverWorld({ blockedReason, requiresConfirmation: true }) });
  assert.equal(page.$('serverUpdateButton').disabled, true);
  assert.equal(page.$('serverUpdateStatus').textContent, blockedReason);
  await page.$('serverUpdateButton').onclick();
  assert.equal(page.postsTo('/api/staff/update').length, 0);
  assert.equal(page.confirms.length, 0);
});

test('mise à jour : l’interruption prévue garde le suivi puis recharge une seule fois la version validée', async () => {
  const session = sessionMap();
  const page = await openPage({ world: serverWorld({ busy: true, phase: 'installing', requiresConfirmation: true }), session });
  assert.equal(session.map.get('bar-key'), '123456', 'la clé du bar reste dans l’onglet pendant le redémarrage');
  page.stateStatus = 503;
  await page.poll();
  assert.equal(page.$('kfPill').textContent, 'Mise à jour…');
  assert.match(page.$('serverUpdateStatus').textContent, /reconnexion automatique/);
  assert.equal(page.$('serverUpdateButton').disabled, true);
  page.stateStatus = 200;
  page.world.app.version = 'v1.0.1';
  Object.assign(page.world.update, { phase: 'verifying', busy: true });
  await page.poll();
  assert.equal(page.reloads || 0, 0, 'pas de rechargement avant validation');
  Object.assign(page.world.update, { phase: 'succeeded', busy: false });
  await page.poll();
  assert.equal(page.reloads, 1);
  await page.poll();
  assert.equal(page.reloads, 1, 'pas de boucle de rechargement');
  assert.equal(page.postsTo('/api/staff/update').length, 0, 'la reconnexion ne relance pas la mise à jour');
  assert.equal(page.confirms.length, 0, 'la reconnexion ne redemande pas confirmation');
});

test('mise à jour : réponse perdue après confirmation, le suivi retrouve la demande sans la renvoyer', async () => {
  const page = await openPage({ world: serverWorld({ requiresConfirmation: true }) });
  page.replies['/api/staff/update'] = () => {
    Object.assign(page.world.update, { busy: true, phase: 'checking' });
    throw new Error('Connexion interrompue.');
  };
  await page.$('serverUpdateButton').onclick();
  assert.equal(page.$('serverUpdateButton').disabled, true);
  // Requête qui n'atteint pas le serveur : le texte de la page, pas celui du navigateur.
  assert.deepEqual(page.toast(), { text: 'Connexion perdue : réessaie dans un instant.', bad: true });
  await page.$('serverUpdateButton').onclick();
  await page.poll();
  assert.equal(page.confirms.length, 1);
  assert.equal(page.postsTo('/api/staff/update').length, 1);
  assert.deepEqual(page.lastPost('/api/staff/update').body, { confirmActive: true });
});

test('mise à jour : une soirée commencée depuis le dernier état impose une nouvelle confirmation après le refus API', async () => {
  const page = await openPage({ world: serverWorld() });
  page.replies['/api/staff/update'] = () => {
    page.world.update.requiresConfirmation = true;
    return { status: 409, error: 'Confirme la mise à jour pendant la soirée.' };
  };
  await page.$('serverUpdateButton').onclick();
  assert.deepEqual(page.lastPost('/api/staff/update').body, {});
  assert.equal(page.confirms.length, 0);
  assert.equal(page.$('serverUpdateButton').disabled, false);
  assert.deepEqual(page.toast(), { text: 'Confirme la mise à jour pendant la soirée.', bad: true });
  page.confirmAnswer = false;
  await page.$('serverUpdateButton').onclick();
  assert.equal(page.confirms.length, 1);
  assert.equal(page.postsTo('/api/staff/update').length, 1, 'le refus ne déclenche aucun nouvel envoi automatique');
});

test('mise à jour : aucun rechargement pour un simple contrôle ou un retour arrière', async () => {
  const current = await openPage({ world: serverWorld({ phase: 'succeeded' }) });
  await current.poll();
  assert.equal(current.reloads || 0, 0);
  const rollback = await openPage({ world: serverWorld({ busy: true, phase: 'installing' }) });
  await rollback.update({ update: { ...rollback.world.update, phase: 'rolled-back', busy: false, message: '' } });
  assert.match(rollback.$('serverUpdateStatus').textContent, /précédente/);
  assert.equal(rollback.reloads || 0, 0);
  assert.equal(rollback.$('serverUpdateButton').disabled, false);
});

test('mise à jour : les messages du service restent du texte, un refus API ne cache pas la page', async () => {
  const page = await openPage({ world: serverWorld({ message: '<img id="unsafe-update" src=x onerror=alert(1)>' }) });
  assert.match(page.$('serverUpdateStatus').textContent, /<img/);
  assert.equal(page.doc.getElementById('unsafe-update'), null);
  page.replies['/api/staff/update'] = { status: 409, error: 'La soirée est en cours.' };
  await page.click(page.$('serverUpdateButton'));
  assert.deepEqual(page.toast(), { text: 'La soirée est en cours.', bad: true });
  assert.equal(page.$('serverUpdatePanel').hidden, false);
  assert.equal(page.$('serverUpdateButton').disabled, false);
});

// ---------------------------------------------------------------- choix de version
const PUBLISHED = [{ version: 'v1.1.0', publishedAt: '2026-10-30T10:00:00Z' },
  { version: 'v0.9.0', publishedAt: '2026-10-20T10:00:00Z' }, { version: 'v0.8.0', publishedAt: null }];
const labels = page => page.$('serverVersionSelect').options.map(option => option.textContent.trim());

test('choix de version : caché sans liste de l’agent, la version précédente présélectionnée', async () => {
  for (const update of [{}, { versionChoice: false, versions: PUBLISHED }, { versionChoice: true, versions: [] }]) {
    const page = await openPage({ world: serverWorld(update) });
    assert.equal(page.$('serverVersionChoice').hidden, true, JSON.stringify(update));
    await page.$('serverVersionButton').onclick();
    assert.equal(page.postsTo('/api/staff/update').length, 0);
  }
  const page = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED }) });
  assert.equal(page.$('serverVersionChoice').hidden, false);
  assert.deepEqual(labels(page), ['v1.1.0 — plus récente, publiée le 30 octobre 2026',
    'v0.9.0 — version précédente, publiée le 20 octobre 2026', 'v0.8.0']);
  assert.equal(page.$('serverVersionSelect').value, 'v0.9.0');
  assert.equal(page.$('serverVersionButton').disabled, false);
  const newerOnly = await openPage({ world: serverWorld({ versionChoice: true, versions: [PUBLISHED[0]] }) });
  assert.equal(newerOnly.$('serverVersionSelect').value, 'v1.1.0', 'sans version plus ancienne : la première proposée');
});

test('choix de version : un navigateur sans fuseaux horaires garde la page, dates à l’heure de l’appareil', async t => {
  class DateTimeFormat extends Intl.DateTimeFormat {
    constructor(locale, options = {}) {
      if (options.timeZone) throw new RangeError(`Invalid time zone specified: ${options.timeZone}`);
      super(locale, options);
    }
  }
  globalThis.intlForTest = Object.assign(Object.create(Intl), { DateTimeFormat });
  t.after(() => { delete globalThis.intlForTest; });
  const page = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED }) });
  assert.equal(page.$('serverVersionChoice').hidden, false, 'la page du bar démarre');
  assert.deepEqual(labels(page), ['v1.1.0 — plus récente, publiée le 30 octobre 2026',
    'v0.9.0 — version précédente, publiée le 20 octobre 2026', 'v0.8.0']);
});

test('choix de version : toujours confirmé, annuler ne soumet rien', async () => {
  const page = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED }) });
  page.confirmAnswer = false;
  const fetches = page.fetches.length;
  await page.$('serverVersionButton').onclick();
  assert.equal(page.confirms.length, 1, 'confirmation même hors soirée');
  assert.match(page.confirms[0], /^Revenir à v0\.9\.0 à la place de v1\.0\.0 \?/);
  assert.match(page.confirms[0], /sauvegarde.*revient automatiquement/);
  assert.match(page.confirms[0], /tables, les chansons et leur ordre sont conservés ; les fonctions apparues après cette version n’y existent pas/);
  assert.doesNotMatch(page.confirms[0], /soirée est en cours/);
  assert.equal(page.fetches.length, fetches, 'annuler ne fait aucune requête');
});

test('choix de version : une seule demande, avec la confirmation de soirée si besoin', async () => {
  for (const evening of [false, true]) {
    const page = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED, requiresConfirmation: evening }) });
    page.replies['/api/staff/update'] = () => {
      Object.assign(page.world.update, { busy: true, phase: 'requested', chosenVersion: 'v0.8.0', requestId: 'request-choice',
        message: 'Demande transmise. L’installation de la version choisie va commencer.' });
      return { ok: true, update: page.world.update };
    };
    page.$('serverVersionSelect').value = 'v0.8.0';
    const first = page.$('serverVersionButton').onclick();
    const second = page.$('serverVersionButton').onclick();
    await Promise.all([first, second]);
    await page.flush();
    assert.equal(page.confirms.length, 1);
    assert.equal(page.confirms[0].includes('Une soirée est en cours : la file s’interrompt brièvement.'), evening);
    assert.equal(page.postsTo('/api/staff/update').length, 1);
    const request = page.lastPost('/api/staff/update');
    assert.equal(request.headers['x-staff-key'], '123456');
    assert.deepEqual(request.body, evening ? { version: 'v0.8.0', confirmActive: true } : { version: 'v0.8.0' });
    assert.equal(page.$('serverVersionButton').disabled, true);
    assert.equal(page.$('serverVersionSelect').disabled, true);
    assert.equal(page.$('serverUpdateButton').disabled, true);
    assert.match(page.$('serverUpdateStatus').textContent, /version choisie/);
  }
});

test('choix de version : une version plus récente s’annonce comme une installation', async () => {
  const page = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED }) });
  page.confirmAnswer = false;
  page.$('serverVersionSelect').value = 'v1.1.0';
  await page.$('serverVersionButton').onclick();
  assert.match(page.confirms[0], /^Installer v1\.1\.0 à la place de v1\.0\.0 \?/);
  assert.doesNotMatch(page.confirms[0], /fonctions apparues/);
  assert.doesNotMatch(page.confirms[0], /Vérifier et mettre à jour/);
  assert.equal(page.postsTo('/api/staff/update').length, 0, 'annuler ne soumet rien');
  page.confirmAnswer = true;
  page.replies['/api/staff/update'] = () => {
    Object.assign(page.world.update, { busy: true, phase: 'requested', chosenVersion: 'v1.1.0', requestId: 'request-newer',
      message: 'Demande transmise. L’installation de la version choisie va commencer.' });
    return { ok: true, update: page.world.update };
  };
  await page.$('serverVersionButton').onclick();
  await page.flush();
  assert.equal(page.confirms.length, 2);
  assert.equal(page.postsTo('/api/staff/update').length, 1);
  assert.deepEqual(page.lastPost('/api/staff/update').body, { version: 'v1.1.0' });
  assert.deepEqual(['serverVersionButton', 'serverVersionSelect', 'serverUpdateButton'].map(id => page.$(id).disabled), [true, true, true]);
});

test('choix de version : revenir en arrière dit que le bouton de mise à jour remet la plus récente', async () => {
  const page = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED }) });
  page.confirmAnswer = false;
  await page.$('serverVersionButton').onclick();
  assert.match(page.confirms[0], /Ensuite, « Vérifier et mettre à jour » réinstallerait la version la plus récente\. Continuer \?$/);
});

test('choix de version : soirée en mémoire, une version qui ne reprend pas toute la file ne se choisit pas', async () => {
  const later = ' — après la soirée seulement';
  const disabled = page => page.$('serverVersionSelect').options.filter(option => option.disabled).map(option => option.value);
  const evening = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED, nightInMemory: true, fullRestoreSince: 'v0.9.0' }) });
  assert.deepEqual(disabled(evening), ['v0.8.0']);
  assert.equal(evening.$('serverVersionEvening').hidden, false, 'la raison se lit sans ouvrir la liste');
  assert.match(evening.$('serverVersionEvening').textContent, /« Nouvelle soirée », les versions antérieures à la v0\.9\.0 ne se choisissent pas/);
  assert.equal(evening.$('serverVersionRow').hidden, false);
  assert.equal(labels(evening)[2], `v0.8.0${later}`);
  assert.equal(evening.$('serverVersionSelect').value, 'v0.9.0', 'la version précédente reste proposée');
  assert.equal(evening.$('serverVersionButton').disabled, false);
  // Liste affichée avant le début de la soirée : le clic ne l’envoie pas.
  evening.$('serverVersionSelect').value = 'v0.8.0';
  await evening.$('serverVersionButton').onclick();
  assert.equal(evening.confirms.length, 0);
  assert.equal(evening.postsTo('/api/staff/update').length, 0);
  assert.deepEqual(evening.toast(), { text: 'Choisis une version à partir de la v0.9.0 tant que la soirée n’est pas remplacée par « Nouvelle soirée ».', bad: true });

  const newer = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED, nightInMemory: true, fullRestoreSince: 'v1.0.0' }) });
  assert.deepEqual(disabled(newer), ['v0.9.0', 'v0.8.0']);
  assert.equal(labels(newer)[1], `v0.9.0 — version précédente, publiée le 20 octobre 2026${later}`);
  assert.equal(newer.$('serverVersionSelect').value, 'v1.1.0', 'seule la version plus récente se choisit');
  const none = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED.slice(1), nightInMemory: true, fullRestoreSince: 'v1.0.0' }) });
  assert.equal(none.$('serverVersionButton').disabled, true, 'aucune version possible pendant la soirée');
  assert.equal(none.$('serverVersionRow').hidden, true, 'ni liste vide ni bouton grisé sans raison');
  assert.match(none.$('serverVersionEvening').textContent, /aucune version publiée ne reprend toute la file : le retour à une version précédente se fait ensuite/);

  for (const update of [{ nightInMemory: false, requiresConfirmation: true, fullRestoreSince: 'v1.0.0' }, { nightInMemory: true }]) {
    const page = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED, ...update }) });
    assert.deepEqual(disabled(page), [], JSON.stringify(update));
    assert.ok(labels(page).every(label => !label.endsWith(later)));
    assert.equal(page.$('serverVersionEvening').hidden, true);
    assert.equal(page.$('serverVersionRow').hidden, false);
  }
});

test('choix de version : numéros à deux chiffres comparés nombre par nombre', async () => {
  const world = serverWorld({ versionChoice: true, currentVersion: 'v3.10.0', versions: [
    { version: 'v3.10.1', publishedAt: null }, { version: 'v3.9.0', publishedAt: null }, { version: 'v3.2.0', publishedAt: null }] });
  world.app.version = 'v3.10.0';
  const page = await openPage({ world });
  assert.deepEqual(labels(page), ['v3.10.1 — plus récente', 'v3.9.0 — version précédente', 'v3.2.0']);
  assert.equal(page.$('serverVersionSelect').value, 'v3.9.0');
  page.confirmAnswer = false;
  await page.$('serverVersionButton').onclick();
  assert.match(page.confirms[0], /^Revenir à v3\.9\.0 à la place de v3\.10\.0 \?/);
  page.$('serverVersionSelect').value = 'v3.10.1';
  await page.$('serverVersionButton').onclick();
  assert.match(page.confirms[1], /^Installer v3\.10\.1 à la place de v3\.10\.0 \?/);
});

test('choix de version : verrouillé pendant une opération ou un blocage, sélection gardée au rafraîchissement', async () => {
  const blocked = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED, blockedReason: 'Un envoi à KaraFun est en cours.' }) });
  assert.equal(blocked.$('serverVersionButton').disabled, true);
  await blocked.$('serverVersionButton').onclick();
  assert.equal(blocked.postsTo('/api/staff/update').length, 0);
  assert.equal(blocked.confirms.length, 0);
  const page = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED }) });
  page.$('serverVersionSelect').value = 'v0.8.0';
  await page.poll();
  assert.equal(page.$('serverVersionSelect').value, 'v0.8.0', 'le choix du gérant n’est pas remplacé');
  page.world.update.versions = PUBLISHED.slice(0, 2);
  await page.poll();
  assert.equal(page.$('serverVersionSelect').value, 'v0.9.0', 'version retirée de la liste : retour à la précédente');
  page.$('serverVersionSelect').value = 'v0.9.0';
  page.$('serverVersionSelect').focus();
  page.world.update.versions = [PUBLISHED[2]];
  await page.poll();
  assert.equal(labels(page).length, 2, 'pas de rafraîchissement de la liste pendant le choix');
  await page.$('serverVersionButton').onclick();
  assert.equal(page.postsTo('/api/staff/update').length, 0, 'une version qui n’est plus proposée n’est pas envoyée');
});

test('choix de version : rechargement une seule fois après l’installation validée', async () => {
  const page = await openPage({ world: serverWorld({ versionChoice: true, versions: PUBLISHED }) });
  page.replies['/api/staff/update'] = () => {
    Object.assign(page.world.update, { busy: true, phase: 'requested', chosenVersion: 'v0.9.0' });
    return { ok: true, update: page.world.update };
  };
  await page.$('serverVersionButton').onclick();
  await page.flush();
  page.world.app.version = 'v0.9.0';
  Object.assign(page.world.update, { busy: false, phase: 'succeeded', message: 'La version choisie est installée.' });
  await page.poll();
  assert.equal(page.reloads, 1);
  await page.poll();
  assert.equal(page.reloads, 1, 'pas de boucle de rechargement');
});

// ---------------------------------------------------------------- réparation coupée (A6)
// Plan du 8 novembre, A6 : KARAOKE_REPAIR dans deploy/.env fait refuser
// « Vérifier et mettre à jour » par l'agent, qui ne la nomme pas ; la carte le
// dit sous son bouton (updateState().repairOff, mode serveur seulement).
const REPAIR_OFF = 'Réparation des soirées coupée par KARAOKE_REPAIR (deploy/.env) : « Vérifier et mettre à jour » est refusé tant que la ligne y est. Préviens le mainteneur : il installe la version corrigée par « Installer cette version », la ligne gardée, puis la retire une fois cette version en service (DEPLOIEMENT-SERVEUR §18, « Couper la réparation »).';

test('A6 : carte « Mise à jour », réparation coupée par KARAOKE_REPAIR : la phrase sous le bouton avec repairOff, absente sans lui et en mode PC', async () => {
  const staffHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'staff.html'), 'utf8');
  const button = staffHtml.indexOf('id="serverUpdateButton"');
  const sentence = staffHtml.indexOf('id="serverRepairOff"');
  assert.ok(button > 0 && sentence > button && staffHtml.indexOf('id="serverVersionChoice"') > sentence, 'phrase juste sous le bouton');
  const off = await openPage({ world: serverWorld({ repairOff: true }) });
  assert.equal(off.$('serverUpdatePanel').hidden, false);
  assert.equal(off.$('serverRepairOff').hidden, false);
  assert.equal(off.$('serverRepairOff').textContent.replace(/\s+/g, ' ').trim(), REPAIR_OFF);
  // Jamais la ligne retirée avant l'installation : un retour automatique de
  // l'agent remettrait le .env d'avant, réparation rallumée (§18, étape 4).
  assert.doesNotMatch(REPAIR_OFF, /retir\w* la ligne[^.]*puis « (Vérifier et mettre à jour|Installer cette version) »/);
  assert.equal(off.$('serverUpdateButton').disabled, false, 'le bouton reste : « Installer cette version » aussi');
  const on = await openPage({ world: serverWorld() });
  assert.equal(on.$('serverRepairOff').hidden, true, 'sans repairOff');
  const back = await openPage({ world: serverWorld({ repairOff: true }) });
  back.world.update.repairOff = false;
  await back.poll();
  assert.equal(back.$('serverRepairOff').hidden, true, 'repairOff retiré : la phrase part');
  const pc = await openPage({ world: { ...serverWorld({ repairOff: true }), app: { mode: 'pc', version: 'v1.0.0' } } });
  assert.equal(pc.$('serverUpdatePanel').hidden, true);
  assert.equal(pc.$('serverRepairOff').hidden, true, 'mode PC');
});

// ---------------------------------------------------- suivi à distance
const TYPED = 'suivi.exemple.fr/K7MX-P2QH-9RTD';
const watchOf = (more = {}) => ({ linked: false, host: null, linking: false, waiting: null, problem: null, endedByService: false, sentAt: null, lastOkAt: null, failing: false, refused: false, order: null, ...more });
const remotePage = (more = {}) => openPage({ world: { ...serverWorld(), suivi: watchOf(more) } });
const shown = page => ['remoteAsk', 'remoteAgree', 'remoteOn', 'remoteProblem'].filter(id => !page.$(id).hidden);

test('suivi à distance : carte absente en mode PC et chez un hébergeur', async () => {
  const pc = await openPage({ world: { ...serverWorld(), app: { mode: 'pc', version: 'v1.0.0' } } });
  assert.equal(pc.$('remotePanel').hidden, true);
  assert.equal((await remotePage()).$('remotePanel').hidden, false);
});

test('suivi à distance : coller, lire l’accord avec l’hôte, accepter ; rien ne part avant', async () => {
  const page = await remotePage();
  assert.deepEqual(shown(page), ['remoteAsk']);
  for (const wrong of ['', 'suivi.exemple.fr', 'K7MX-P2QH-9RTD', 'suivi.exemple.fr:80/K7MX']) {
    page.$('remoteCode').value = wrong;
    page.$('remoteNext').onclick();
    assert.deepEqual(shown(page), ['remoteAsk'], wrong);
  }
  page.$('remoteCode').value = ` https://${TYPED} `;
  page.$('remoteNext').onclick();
  assert.deepEqual(shown(page), ['remoteAgree']);
  assert.equal(page.$('remoteAgreeHost').textContent, 'suivi.exemple.fr');
  assert.equal(page.posts.length, 0, 'lire l’accord n’envoie rien');
  page.$('remoteCancel').onclick();
  assert.deepEqual([shown(page), page.$('remoteCode').value, page.posts.length], [['remoteAsk'], '', 0]);
  page.$('remoteCode').value = TYPED;
  page.$('remoteNext').onclick();
  page.replies['/api/staff/suivi/link'] = () => { page.world.suivi = watchOf({ linking: true }); return { ok: true, suivi: page.world.suivi }; };
  const first = page.$('remoteAccept').onclick(), second = page.$('remoteAccept').onclick();
  await Promise.all([first, second]);
  await page.flush();
  assert.equal(page.postsTo('/api/staff/suivi/link').length, 1, 'un double clic, une demande');
  assert.deepEqual(page.lastPost('/api/staff/suivi/link').body, { code: TYPED });
  assert.deepEqual([shown(page), page.$('remoteAccept').disabled], [['remoteAgree'], true]);
  // Réponse perdue : le même accord reste là, prêt à être réessayé.
  page.world.suivi = watchOf({ waiting: 'suivi.exemple.fr', problem: 'Le service ne répond pas. Réessaie plus tard.' });
  await page.poll();
  assert.deepEqual([shown(page), page.$('remoteAccept').disabled], [['remoteAgree', 'remoteProblem'], false]);
  await page.$('remoteCancel').onclick();
  assert.equal(page.postsTo('/api/staff/suivi/unlink').length, 1, 'annuler oublie aussi l’essai');
});

test('suivi à distance : relié, chaque état se lit ; arrêter se confirme', async () => {
  const world = more => watchOf({ linked: true, host: 'suivi.exemple.fr', lastOkAt: Date.now() - 40000, ...more });
  const page = await remotePage(world());
  assert.deepEqual([shown(page), page.$('remoteHost').textContent], [['remoteOn'], 'suivi.exemple.fr']);
  const say = async more => { page.world.suivi = world(more); await page.poll(); return [page.$('remoteStatus').textContent, page.$('remoteOrder').hidden ? null : page.$('remoteOrder').textContent]; };
  assert.match((await say())[0], /^Dernier envoi : il y a \d+ s$/);
  assert.match((await say({ lastOkAt: Date.now() - 600000 }))[0], /il y a 10 min/);
  assert.equal((await say({ failing: true }))[0], 'Le service ne répond pas. Ton karaoké n’est pas touché.');
  assert.match((await say({ refused: true }))[0], /nouveau code/);
  const order = (state, reason = null) => say({ order: { version: 'v4.4.0', state, reason } }).then(texts => texts[1]);
  for (const [state, reasons] of Object.entries({ waiting: ['activity', 'busy', 'unsaved'], running: [null], done: [null], failed: ['rolled-back', 'install-failed'], refused: ['invalid', 'not-offered', 'too-old', 'updates-off', 'expired'] })) {
    for (const reason of reasons) assert.match(await order(state, reason), /v4\.4\.0.*\.$/, `${state} ${reason}`);
  }
  page.confirmAnswer = false;
  await page.$('remoteStop').onclick();
  assert.equal(page.posts.length, 0);
  page.confirmAnswer = true;
  page.replies['/api/staff/suivi/unlink'] = () => { page.world.suivi = watchOf(); return { ok: true, suivi: page.world.suivi }; };
  await page.$('remoteStop').onclick();
  await page.flush();
  assert.deepEqual([page.postsTo('/api/staff/suivi/unlink').length, shown(page)], [1, ['remoteAsk']]);
  page.world.suivi = watchOf({ endedByService: true, host: 'suivi.exemple.fr' });
  await page.poll();
  assert.equal(page.$('remoteProblem').textContent, 'Le suivi a été arrêté par le service.');
});
