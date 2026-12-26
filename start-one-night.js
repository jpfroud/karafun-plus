'use strict';
// Soirée unique : la vraie application, avec le vrai KaraFun, pour un événement
// ou pour essayer une modification. Tout s'écrit dans un dossier temporaire neuf,
// effacé à l'arrêt ; ce qu'une coupure a laissé l'est au lancement suivant.
//   node start-one-night.js [options de server.js]
// Le serveur tourne dans ce processus : rien ne peut lui survivre et écrire encore.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openKaraFun, pidAlive } = require('./start-evening');

const PREFIX = 'karaoke-soiree-unique-';
const OWNER = 'proprietaire.json';
const STARTING_MS = 60 * 1000;
const FIRST_PORT = 3000, PAIRS = 100;

function erase(folder) {
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

// Aucun autre programme sur ce port, à cette adresse. Adresse absente du poste :
// rien ne l'occupe.
function portFree(port, host) {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.once('error', error => resolve(['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code)));
    probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}
// Chaque adresse du poste se vérifie : Windows laisse prendre 0.0.0.0 alors qu'un
// autre programme tient le même port sur localhost ou sur l'adresse du Wi-Fi.
async function pairFree(port) {
  const own = Object.values(os.networkInterfaces()).flat().filter(address => address.family === 'IPv4').map(address => address.address);
  for (const candidate of [port, port + 1]) {
    for (const host of new Set(['0.0.0.0', '127.0.0.1', '::1', ...own])) if (!await portFree(candidate, host)) return false;
  }
  return true;
}
// Port du bar, celui des clients juste après : 3000 et 3001 s'ils sont libres.
async function choosePort(first = FIRST_PORT) {
  for (let port = first; port < first + 2 * PAIRS; port += 2) if (await pairFree(port)) return port;
  throw new Error(`aucun port libre entre ${first} et ${first + 2 * PAIRS - 1}`);
}

// Dossier d'une soirée encore ouverte : son processus vit, et tient son port ou
// démarre à peine. Le port départage un numéro de processus repris par Windows.
async function inUse(folder, now = Date.now()) {
  const file = path.join(folder, OWNER);
  let owner = null, since, opened = null;
  try {
    opened = fs.openSync(file, 'r');
    since = fs.fstatSync(opened).mtimeMs;
    owner = JSON.parse(fs.readFileSync(opened, 'utf8'));
  } catch (_) {
    try { since ??= fs.statSync(folder).mtimeMs; } catch (_) { return false; }
  } finally { if (opened !== null) fs.closeSync(opened); }
  const starting = now - since < STARTING_MS;
  if (!owner) return starting;
  return pidAlive(owner.pid) && (starting || !await portFree(owner.port, '0.0.0.0'));
}

// Restes de soirées coupées net (courant, fin forcée du processus).
async function eraseLeftovers(root = os.tmpdir()) {
  let erased = 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) continue;
    const folder = path.join(root, entry.name);
    if (await inUse(folder)) continue;
    try { erase(folder); erased++; }
    catch (error) { console.error(`Reste d’une soirée unique pas encore effacé (${error.code}) : ${folder}`); }
  }
  return erased;
}

// Copie de travail neuve : les deux bibliothèques du serveur n'y sont pas encore.
function installLibraries() {
  try { for (const name of ['qrcode', 'socket.io-client']) require.resolve(name); return; } catch (_) { /* à installer */ }
  console.log('Première fois dans ce dossier : installation des bibliothèques…');
  const { status, error } = spawnSync('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', { cwd: path.join(__dirname), shell: true, stdio: 'inherit' });
  if (error || status !== 0) throw new Error('bibliothèques pas installées (npm ci). Vérifie la connexion Internet');
}

async function main(args = process.argv.slice(2)) {
  const refused = ['--one-night', '--server', '--port', '--public-port'].find(name => args.includes(name));
  if (refused) throw new Error(`${refused} ne se choisit pas ici : la soirée unique règle elle-même son dossier et ses ports`);
  const left = await eraseLeftovers();
  if (left) console.log('Reste d’une soirée unique interrompue : effacé.');
  installLibraries();
  if (!args.includes('--demo')) await openKaraFun();
  const port = await choosePort();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  // Dernier geste du processus, quelle que soit la sortie : Ctrl+C, fenêtre
  // fermée, démarrage impossible, arrêt imprévu.
  process.on('exit', () => {
    try { erase(folder); console.log('Soirée unique terminée : tout est effacé.'); }
    catch (error) { console.error(`Effacement incomplet (${error.code}) : la fin se fera au prochain lancement. Dossier : ${folder}`); }
  });
  fs.writeFileSync(path.join(folder, OWNER), JSON.stringify({ pid: process.pid, port }));
  console.log('Soirée unique : rien ne sera gardé. Ferme cette fenêtre pour terminer et tout effacer.');
  process.argv = [...process.argv.slice(0, 2), ...args, '--one-night', folder, '--port', String(port), '--public-port', String(port + 1)];
  require('./server');
}

if (require.main === module) main().catch(error => {
  console.error(`Soirée unique impossible : ${error.message}.`);
  process.exit(1);
});

module.exports = { choosePort, eraseLeftovers, inUse, PREFIX, OWNER };
