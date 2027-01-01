'use strict';
// Ports d'un essai qui lance un vrai serveur : P (bar), P+1 (clients) et P+1001
// (faux KaraFun de la démo). Les fichiers de la suite tournent ensemble : un port
// libre à l'instant peut être pris juste après par un autre fichier, et l'essai
// parlerait alors au serveur d'un autre. Le groupe est donc réservé au processus,
// jusqu'à sa fin, par une prise tenue sur P+2001.
const net = require('node:net');

// Prise ouverte sur `port`, ou null s'il est pris (ou interdit, sous Windows).
async function hold(port) {
  const socket = net.createServer();
  try {
    await new Promise((resolve, reject) => socket.once('error', reject).listen(port, '127.0.0.1', resolve));
    return socket;
  } catch (error) {
    if (['EADDRINUSE', 'EACCES'].includes(error.code)) return null;
    throw error;
  }
}

async function portFree(port) {
  const probe = await hold(port);
  if (probe) await new Promise(resolve => probe.close(resolve));
  return !!probe;
}

const reserved = new Map(); // P → sa prise, rendue à la fin du processus
async function reserve(port) {
  if (!reserved.has(port)) {
    const socket = await hold(port + 2001);
    if (!socket) return false;
    reserved.set(port, socket.unref());
  }
  return true;
}

const groupFree = async port => await reserve(port) && await portFree(port) && await portFree(port + 1) && await portFree(port + 1001);

// Premier groupe libre à partir de `from`, de deux en deux : P+1 n'est le P de personne.
// Plus de fichiers à la fois que de groupes : sans `groups` imposé, un groupe ailleurs, au
// hasard, sous les ports que Linux (32768) et Windows (49152) donnent aux connexions sortantes.
async function choosePorts(from, groups) {
  const count = groups ?? 5;
  for (let port = from; port < from + 2 * count; port += 2) if (await groupFree(port)) return port;
  for (let tries = groups === undefined ? 100 : 0; tries > 0; tries--) {
    // Tranches de 4000, P dans les 1000 premiers : P+1, P+1001 et P+2001 d'un groupe ne tombent
    // jamais sur ceux d'un autre.
    const port = 12000 + 4000 * Math.floor(Math.random() * 4) + 2 * Math.floor(Math.random() * 500);
    if (await groupFree(port)) return port;
  }
  throw new Error(`Aucun groupe de ports libre entre ${from} et ${from + 2 * count - 1}.`);
}

module.exports = { choosePorts, portFree };
