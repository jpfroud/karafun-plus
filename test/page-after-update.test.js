'use strict';
// Sur le serveur d'un bar, la mise à jour redémarre l'application, puis la porte
// d'entrée. Une page qui se recharge juste entre les deux reste sur l'erreur du
// navigateur (« connexion refusée ») : un téléphone, ou l'écran de salle. Le
// serveur attend donc une minute avant de dire sa version.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { choosePorts } = require('./ports');
const { pcEnv } = require('./demo-server');
const { sandboxCopy, launch, waitLine } = require('./server-mode-startup.test');

async function pagesTold(t, from, env) {
  const port = await choosePorts(from);
  const child = launch(['--demo', '--no-open', '--port', String(port)], { env: { ...pcEnv(), ...env }, cwd: sandboxCopy() });
  t.after(() => child.stop());
  await waitLine(child, 'Laisse cette fenêtre ouverte');
  const base = `http://127.0.0.1:${port}`, key = /Clé du bar \(autre appareil\)\s*: (\S+)/.exec(child.stdoutText)[1];
  const { tables } = await (await fetch(`${base}/api/staff/state?key=${key}`)).json();
  const [, , table, access] = new URL(tables[0].url).pathname.split('/');
  const read = async path => (await (await fetch(base + path)).json()).page;
  return [await read(`/api/state?table=${table}&access=${access}`), await read('/api/ecran')];
}

test('serveur qui vient de démarrer : ni les téléphones ni l’écran de salle n’apprennent sa version', async t => {
  assert.deepEqual(await pagesTold(t, 3680, {}), [null, null]);
});

test('une minute après son démarrage : il la dit, et les pages d’avant se rechargent', async t => {
  const pages = await pagesTold(t, 3690, { NODE_OPTIONS: '--import=data:text/javascript,process.uptime=()=>61' });
  for (const page of pages) assert.match(page, /^[0-9a-f]{12}$/);
});
