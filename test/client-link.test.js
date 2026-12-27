'use strict';
// Mode hébergé : ligne de l'hébergeur en bas de « Ma table » (clientLink), que le bar
// peut retirer. Sans la clé, rien ne change.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createHosted, HOSTED_FILE } = require('../lib/hosted');
const { createClientLink } = require('../lib/client-link');
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch } = require('./server-mode-startup.test');
const { loadPlaywright, skipped } = require('./playwright-browser');

const LINK = { text: 'Vous tenez un bar ?', textEn: 'Do you run a bar?', url: 'https://exemple.fr/bars' };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaoke-lien-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}
const put = (dir, content) => {
  fs.writeFileSync(path.join(dir, 'suivant.tmp'), JSON.stringify(content));
  fs.renameSync(path.join(dir, 'suivant.tmp'), path.join(dir, HOSTED_FILE));
};

test('clientLink : contrôlé comme les autres liens, `textEn` facultatif', t => {
  const read = clientLink => {
    const dir = folder(t), log = [];
    put(dir, { clientLink });
    return [createHosted({ directory: dir, disk: fs, log: text => log.push(text) }).clientLink(), log.length];
  };
  assert.deepEqual(read(LINK), [LINK, 0]);
  assert.deepEqual(read({ text: ' Un \n lien ', url: LINK.url }), [{ text: 'Un lien', url: LINK.url, textEn: null }, 0]);
  assert.deepEqual(read({ ...LINK, textEn: 7 }), [{ ...LINK, textEn: null }, 1], 'texte anglais abîmé : lui seul est écarté');
  assert.equal(read({ ...LINK, text: 'x'.repeat(60), textEn: 'y'.repeat(60) })[0].textEn.length, 40);
  for (const bad of ['https://exemple.fr', [], { text: 'x' }, { url: LINK.url }, { text: 'x', url: 'http://exemple.fr' },
    { text: 'x', url: 'javascript:alert(1)' }, { text: 'x', url: 'https://moi:secret@exemple.fr' }]) assert.deepEqual(read(bad), [null, 1], JSON.stringify(bad));
  assert.deepEqual(read(undefined), [null, 0]);
});

test('choix du bar : gardé après un redémarrage, sans effet sans lien, prudent si son fichier est abîmé', t => {
  const file = path.join(folder(t), 'lien-chanteurs.json'), log = [];
  let link = LINK;
  const open = (more = {}) => createClientLink({ file, disk: fs, link: () => link, log: text => log.push(text), ...more });
  const first = open();
  assert.deepEqual([first.shown(), first.view()], [LINK, { ...LINK, hidden: false }]);
  assert.equal(fs.existsSync(file), false, 'rien d’écrit sans geste');
  assert.throws(() => first.hide('oui'), /oui ou non/);
  first.hide(true);
  link = { ...LINK, url: 'https://exemple.fr/autre' };
  assert.deepEqual([open().shown(), open().view().hidden], [null, true], 'retiré, même si le lien change');
  link = null;
  assert.deepEqual([open().shown(), open().view()], [null, null]);
  link = LINK;
  open().hide(false);
  assert.deepEqual(open().shown(), LINK);
  fs.writeFileSync(file, '{');
  assert.equal(open().shown(), null);
  assert.equal(log.length, 1);
  const failing = createClientLink({ file: path.join(file, 'impossible', 'x.json'), disk: { ...fs, readFileSync: () => { throw Object.assign(new Error(), { code: 'ENOENT' }); } }, link: () => LINK });
  assert.throws(() => failing.hide(true), /Choix non enregistré/);
  assert.deepEqual(failing.shown(), LINK, 'écriture ratée : rien ne change');
  const demo = open({ persistent: false });
  demo.hide(true);
  assert.equal(demo.shown(), null);
  assert.equal(fs.readFileSync(file, 'utf8'), '{', 'démo : rien sur le disque');
});

async function start(t, dir, from) {
  const port = await choosePorts(from), settings = serverEnv({ KARAOKE_HOST_DIR: dir });
  const child = launch(['--demo', '--no-open', '--port', String(port)], { env: settings, cwd: sandboxCopy() });
  t.after(() => child.stop());
  const base = `http://127.0.0.1:${port}`, phones = `http://127.0.0.1:${port + 1}`;
  const key = fs.readFileSync(settings.KARAOKE_STAFF_KEY_FILE, 'utf8').trim();
  const staff = async (route, body, headers = { 'x-staff-key': key }) => {
    const r = await fetch(base + route, { headers: { ...headers, 'Content-Type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  for (let i = 0; !await fetch(`${base}/healthz`).then(r => r.ok, () => false); i++) {
    assert.ok(i < 200 && child.exitCode === null, child.stdoutText + child.stderrText);
    await wait(50);
  }
  await staff('/api/staff/table', { id: '1', headcount: 2 });
  const [, , table, access] = new URL((await staff('/api/staff/state')).body.tables[0].url).pathname.split('/');
  const phone = () => fetch(`${phones}/api/state?table=${table}&access=${access}`).then(r => r.json());
  return { base, phones, key, staff, table, access, phone };
}

test('vrai serveur : absent sans la clé, montré aux téléphones, retiré par le bar seul', async t => {
  const dir = folder(t);
  put(dir, { appName: 'Mon karaoké' });
  const app = await start(t, dir, 3460);
  assert.deepEqual(['hostLink' in await app.phone(), 'clientLink' in (await app.staff('/api/staff/state')).body], [false, false]);
  put(dir, { clientLink: LINK });
  await wait(1100);
  assert.deepEqual((await app.phone()).hostLink, LINK);
  assert.equal((await app.staff('/api/staff/client-link', { hidden: true }, {})).status, 403, 'réservé au bar');
  assert.equal((await app.staff('/api/staff/client-link', { hidden: 'oui' })).status, 400);
  assert.equal((await app.staff('/api/staff/client-link', { hidden: true })).status, 200);
  assert.deepEqual(['hostLink' in await app.phone(), (await app.staff('/api/staff/state')).body.clientLink], [false, { ...LINK, hidden: true }]);
});

test('en navigateur : une ligne en bas de « Ma table » seulement, dans la langue du téléphone', async t => {
  const chromium = loadPlaywright();
  if (!chromium) return skipped('Lien des chanteurs en navigateur');
  const dir = folder(t), text = '<b>Vous tenez un bar ?</b>';
  put(dir, { clientLink: { ...LINK, text } });
  const app = await start(t, dir, 3470);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, locale: 'fr-FR' });
  const link = page.locator('#hostLink');
  await page.goto(`${app.phones}/t/${app.table}/${app.access}`);
  await page.locator('#firstName, #nameGateInput').first().waitFor();
  assert.equal(await link.isVisible(), false, 'pas avant l’inscription');
  await page.fill('#nameGateInput, #firstName', 'S01');
  await page.keyboard.press('Enter');
  await link.waitFor();
  assert.equal(await link.textContent(), text, 'du texte, jamais du HTML');
  assert.deepEqual(await link.evaluate(node => [node.href, node.target, node.rel, node.referrerPolicy]), [LINK.url, '_blank', 'noopener noreferrer', 'no-referrer']);
  assert.deepEqual(await page.evaluate(() => {
    const at = document.getElementById('hostLinkBox').getBoundingClientRect();
    const below = [...document.querySelectorAll('#tab-table button, #tab-table input')].filter(node => node.checkVisibility() && node.getBoundingClientRect().bottom > at.top);
    return [below.map(node => node.id || node.className || node.textContent), document.documentElement.scrollWidth <= innerWidth, at.height < 50];
  }), [[], true, true], 'sous tous les gestes, sur une ligne');
  await page.click('#langSwitch [data-lang="en"]');
  assert.equal(await link.textContent(), LINK.textEn);
  for (const tab of ['queue', 'catalog']) {
    await page.click(`#nav-${tab}`);
    assert.equal(await link.isVisible(), false, tab);
  }
  await page.click('#nav-table');
  assert.equal(await link.isVisible(), true);

  // Le bar le retire dans « Plus ».
  const bar = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'fr-FR' });
  await bar.goto(`${app.base}/staff?key=${app.key}`);
  await bar.locator('#clientLinkOn').waitFor();
  assert.deepEqual([await bar.isChecked('#clientLinkOn'), await bar.textContent('#clientLinkText')], [true, text]);
  await bar.uncheck('#clientLinkOn');
  await link.waitFor({ state: 'hidden' });
});
