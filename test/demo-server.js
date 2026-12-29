'use strict';
// Vrai serveur en démo, sur une copie temporaire : jamais le KaraFun du bar ni
// son dossier data/. Pour les essais qui ont besoin d'un processus et de HTTP.
const { choosePorts } = require('./ports');
const { serverEnv, sandboxCopy, launch, waitLine } = require('./server-mode-startup.test');

const pcEnv = () => serverEnv({ KARAOKE_MODE: undefined, KARAOKE_PUBLIC_URL: undefined, KARAOKE_STAFF_URL: undefined, KARAOKE_STAFF_KEY_FILE: undefined });

async function startDemo(from, dir = sandboxCopy(), more = []) {
  const port = await choosePorts(from);
  const child = launch(['--demo', '--no-open', '--port', String(port), ...more], { env: pcEnv(), cwd: dir });
  await waitLine(child, 'Laisse cette fenêtre ouverte');
  const key = /Clé du bar \(autre appareil\)\s*: (\S+)/.exec(child.stdoutText)[1];
  const base = `http://127.0.0.1:${port}`;
  const staff = async (route, body) => {
    const r = await fetch(`${base}${route}?key=${key}`, body === undefined ? {} :
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  // Adresse de la page d'une table, telle que son QR la donne.
  const tablePath = async id => new URL((await staff('/api/staff/state')).body.tables.find(table => table.id === id).url).pathname;
  return { child, dir, port, key, base, staff, tablePath, stop: () => child.stop() };
}

module.exports = { startDemo, pcEnv };
