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

// Premier groupe libre à partir de `from`, de deux en deux : P+1 n'est le P de personne.
async function choosePorts(from, groups = 5) {
  for (let port = from; port < from + 2 * groups; port += 2) {
    if (await reserve(port) && await portFree(port) && await portFree(port + 1) && await portFree(port + 1001)) return port;
  }
  throw new Error(`Aucun groupe de ports libre entre ${from} et ${from + 2 * groups - 1}.`);
}

module.exports = { choosePorts, portFree };
