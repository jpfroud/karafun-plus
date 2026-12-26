'use strict';
// Écriture durable des fichiers de data/ : une coupure de courant ou un
// programme tué laisse l'ancien fichier ou le nouveau, jamais un fichier vide
// ou coupé. Le contenu est écrit à côté, forcé sur le disque, puis renommé.
//
// Windows refuse un renommage (EPERM, EBUSY, EACCES) tant qu'un antivirus ou un
// dossier synchronisé lit le fichier visé, d'ordinaire quelques millisecondes :
// il est refait après 10, 50 puis 200 ms. Sans cela, un seul refus pendant une
// sauvegarde de soirée suspendait l'envoi automatique (saveNight, server.js).
//
// Une exception, voulue : server-update.js garde sa propre écriture. Ses fichiers
// sont partagés avec l'agent de mise à jour de l'hôte (droits 0660, lien
// symbolique refusé, lien dur pour ne jamais écraser une demande en cours).
//
// `disk`, `platform` et `sleep` ne servent qu'aux essais (disque en mémoire).
const nodeFs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RENAME_RETRY = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_DELAYS = [10, 50, 200];
const pause = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

function renameRetry(from, to, { disk = nodeFs, platform = process.platform, sleep = pause, onRetry = null } = {}) {
  const delays = platform === 'win32' ? RENAME_DELAYS : [];
  for (let attempt = 0; ; attempt++) {
    try { disk.renameSync(from, to); return; } catch (error) {
      if (attempt >= delays.length || !RENAME_RETRY.has(error?.code)) throw error;
      sleep(delays[attempt]);
      onRetry?.();
    }
  }
}

// Hors de Windows, le renommage lui-même ne survit à une coupure qu'une fois
// le dossier synchronisé. Un système de fichiers qui ne sait pas le faire
// (partage de VirtualBox) répond par un de ces codes : le fichier est déjà à sa
// place, ce n'est pas un échec.
const NO_DIRECTORY_SYNC = new Set(['EINVAL', 'ENOTSUP', 'ENOSYS']);
function syncDirectory(dir, { disk = nodeFs, platform = process.platform } = {}) {
  if (platform === 'win32') return;
  const fd = disk.openSync(dir, 'r');
  try { disk.fsyncSync(fd); } catch (error) {
    if (!NO_DIRECTORY_SYNC.has(error?.code)) throw error;
  } finally { disk.closeSync(fd); }
}

// Fichier de soirée : `.tmp` propre au processus, retiré si l'écriture échoue.
// Le dossier existe déjà.
function writeDurable(file, data, { disk = nodeFs, platform = process.platform, sleep = pause, onRetry = null } = {}) {
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd = null;
  try {
    fd = disk.openSync(temporary, 'wx');
    disk.writeFileSync(fd, data);
    disk.fsyncSync(fd);
    // Fermé une seule fois, même si close() échoue : `fd` peut déjà être repris.
    const written = fd;
    fd = null;
    disk.closeSync(written);
    renameRetry(temporary, file, { disk, platform, sleep, onRetry });
  } catch (error) {
    if (fd !== null) { try { disk.closeSync(fd); } catch (_) { /* déjà fermé */ } }
    try { disk.unlinkSync(temporary); } catch (_) { /* jamais créé, ou déjà renommé */ }
    throw error;
  }
  syncDirectory(path.dirname(file), { disk, platform });
}

// Petit fichier de réglages (tables et leurs QR, options, code de KaraFun) :
// même garantie, dossier créé au besoin, sans synchroniser le dossier (au pire,
// une coupure rend la version d'avant). `mode` : droits d'un fichier qui porte un secret.
function writeSmallFile(file, text, { disk = nodeFs, platform = process.platform, sleep = pause, mode } = {}) {
  disk.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  // Reste d'une coupure : il garderait ses anciens droits.
  if (mode) { try { disk.unlinkSync(temporary); } catch (_) { /* absent */ } }
  disk.writeFileSync(temporary, text, { flush: true, ...(mode ? { mode } : {}) });
  renameRetry(temporary, file, { disk, platform, sleep });
}

module.exports = { renameRetry, syncDirectory, writeDurable, writeSmallFile };
