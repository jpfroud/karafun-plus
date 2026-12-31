'use strict';
// Un bar complet pour les essais de « Déjà chantées » : le vrai serveur, sur une
// copie temporaire, relié au faux KaraFun, soirée après soirée. Jamais le vrai
// KaraFun ni le dossier data/ du dépôt. La durée au-delà de laquelle une chanson
// compte (30 s) est ramenée à `minMs` dans la copie ; tout le reste est tel quel.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./server-mode-startup.test');
const { portsEssai, copieEssai, envEssai, argsEssai, demarree, cleBar, relieeAuFaux, KARAFUN_CODE } = require('./evening-end-process.test');
const { startFakeKaraFun, CATALOG } = require('../fake-karafun');

const MIN = 'const SUNG_MIN_MS = 30 * 1000;';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, what, ms = 20000) {
  for (const end = Date.now() + ms; ;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Attendu en vain : ${what}.`);
    await sleep(25);
  }
}

async function startBar(t, { songSeconds = 1.6, minMs = 800, env = envEssai('pc'), args = () => [], autoplay = true } = {}) {
  const port = await portsEssai();
  const fake = await startFakeKaraFun({ port: port + 1001, code: KARAFUN_CODE, songSeconds, autoplay });
  const dir = copieEssai(port + 1001);
  const file = path.join(dir, 'server.js'), source = fs.readFileSync(file, 'utf8');
  assert.equal(source.split(MIN).length, 2, 'une chanson compte après 30 secondes');
  fs.writeFileSync(file, source.replace(MIN, `const SUNG_MIN_MS = ${minMs};`));
  const bar = { port, fake, dir, base: `http://127.0.0.1:${port}`, songs: CATALOG, child: null, key: null };
  bar.start = async () => {
    bar.child = launch([...argsEssai(port, { code: true }), ...args(dir)], { env, cwd: dir });
    await demarree(bar.child, dir, port);
    bar.key = await cleBar(bar.base, env);
    await relieeAuFaux(bar.base, bar.key, fake);
  };
  bar.stop = () => bar.child.stop();
  t.after(async () => { await bar.stop(); fake.close(); });
  addClients(bar);
  bar.quiet = () => until(async () => !fake.state().queue.length && !(await bar.state()).stageHistory.some(item => !item.endedAt), 'scène libre');
  await bar.start();
  return bar;
}

// Les gestes du bar et des téléphones, sur un serveur lancé (`base`, `key`).
function addClients(bar) {
  bar.http = async (route, { method = 'GET', body, headers = {} } = {}) => {
    const response = await fetch(bar.base + route, { method: body === undefined ? method : 'POST', redirect: 'manual',
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let value = text;
    try { value = JSON.parse(text); } catch (_) { /* une page */ }
    return { status: response.status, body: value, cookies: response.headers.getSetCookie() };
  };
  bar.staff = async (route, body) => {
    const answer = await bar.http(`/api/staff/${route}?key=${encodeURIComponent(bar.key)}`, body === undefined ? {} : { body });
    assert.equal(answer.status, 200, `${route} : ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  bar.state = () => bar.staff('state');
  bar.table = async id => {
    if (id !== 'Comptoir') await bar.staff('table', { id, headcount: 6 });
    const { pathname } = new URL((await bar.state()).tables.find(table => table.id === id).url);
    return { table: id, access: pathname.split('/').pop() };
  };
  bar.newEvening = () => bar.staff('tables-clear', { confirmation: 'SUPPRIMER TOUTES LES TABLES' });

  // Un navigateur : ses témoins, gardés d'une soirée à l'autre, et les gestes de sa page.
  bar.phone = () => {
    const jar = new Map();
    const phone = { jar };
    phone.http = async (route, options = {}) => {
      const answer = await bar.http(route, { ...options, headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...options.headers } });
      for (const line of answer.cookies) { const [name, value] = line.split(';')[0].split('='); jar.set(name, value); }
      return answer;
    };
    const ok = async (route, body) => {
      const answer = await phone.http(route, body === undefined ? {} : { body });
      assert.equal(answer.status, 200, `${route} : ${JSON.stringify(answer.body)}`);
      return answer.body;
    };
    phone.ok = ok;
    phone.join = async (id, name, more = {}) => {
      const at = await bar.table(id);
      return { ...at, name, ...await ok('/api/table/person', { ...at, name, ...more }) };
    };
    phone.solo = async name => {
      const url = new URL((await bar.staff('solo-invite', {})).url), [, , table, access] = url.pathname.split('/');
      const place = { table, access, name, ...await ok('/api/table/solo/open', { table, access, invitation: url.searchParams.get('invitation') }) };
      await phone.rename(place, name);
      return place;
    };
    const who = p => ({ table: p.table, access: p.access, personId: p.id, token: p.token });
    phone.who = who;
    phone.rename = (p, name) => ok('/api/table/person/rename', { ...who(p), name });
    phone.choose = (p, song) => ok('/api/table/song', { ...who(p), song });
    phone.state = p => ok(`/api/state?${new URLSearchParams({ table: p.table, access: p.access, token: p.token })}`);
    phone.list = () => ok('/api/table/sung');
    phone.titles = async () => (await phone.list()).songs.map(song => song.title);
    return phone;
  };
  // Passages finis portant ce titre, du plus récent au plus ancien.
  bar.passages = async title => (await bar.state()).stageHistory.filter(item => item.title === title);
  bar.onStage = song => until(async () => (await bar.passages(song.title)).find(item => item.onStage), `« ${song.title} » sur scène`);
  bar.finished = async (song, times = 1) => {
    await until(async () => (await bar.passages(song.title)).filter(item => item.endedAt).length >= times, `« ${song.title} » finie`);
    return (await bar.passages(song.title))[0];
  };
  return bar;
}

module.exports = { startBar, addClients, until, sleep, MIN };
