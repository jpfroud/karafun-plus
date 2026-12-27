'use strict';
// Liaison KaraFun d'un Node, sans KaraFun ni réseau : ce que ce Node envoie à un serveur, et
// ce qu'il fait de ses réponses. test/comparer-images.js le lance dans l'ancienne image et
// dans la nouvelle quand leur Node diffère, et compare les deux (.github/RELEASE.md,
// « Essayer la télécommande KaraFun »).
//   node test/essai-liaison.js      une ligne JSON sur la sortie ; code 1 si une étape échoue
// Le vrai client (kcs-transport.js) parle en wss: au faux KaraFun, derrière un relais TLS au
// certificat d'essai fait sur place, que Node accepte par NODE_EXTRA_CA_CERTS. Relevé :
// - octets : le premier message TLS et l'en-tête de chaque demande (canal, page de la
//   télécommande), ce qui y est tiré au hasard mis à part. Deux Node qui envoient la même
//   chose ne peuvent pas être traités différemment par KaraFun ;
// - autorites : les autorités de certification livrées avec ce Node ;
// - etapes : page, liaison, commande, battement, coupure, reprise, réponse compressée et en
//   morceaux, page et canal en HTTP/2.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http2 = require('node:http2');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const CODE = '123456';

// Certificat X.509 auto-signé pour « localhost », valable deux jours : Node sait le signer,
// pas l'écrire. DER à la main : étiquette, longueur, contenu.
function certificat() {
  const der = (tag, ...parts) => {
    const corps = Buffer.concat(parts.map(part => Buffer.from(part)));
    const taille = corps.length < 128 ? [corps.length] : corps.length < 256 ? [0x81, corps.length] : [0x82, corps.length >> 8, corps.length & 255];
    return Buffer.concat([Buffer.from([tag, ...taille]), corps]);
  };
  const suite = (...parts) => der(0x30, ...parts);
  const oid = hex => der(0x06, Buffer.from(hex, 'hex'));
  const date = ms => der(0x17, `${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`);
  const nom = suite(der(0x31, suite(oid('550403'), der(0x0c, 'localhost'))));
  const algorithme = suite(oid('2a8648ce3d040302')); // ecdsa-with-SHA256
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const extension = (id, contenu) => suite(oid(id), der(0x04, contenu));
  const corps = suite(der(0xa0, der(0x02, [2])), der(0x02, [1]), algorithme, nom,
    suite(date(Date.now() - 86400000), date(Date.now() + 86400000)), nom, publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, suite(extension('551d13', suite(der(0x01, [255]))), extension('551d11', suite(der(0x82, 'localhost'))))));
  const signe = suite(corps, algorithme, der(0x03, [0], crypto.sign('sha256', corps, privateKey)));
  return { cert: `-----BEGIN CERTIFICATE-----\n${signe.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

// Premier message TLS (ClientHello) sans ses parts tirées au hasard : aléa, identifiant de
// session et clés éphémères, dont restent le groupe et la taille.
function premierMessage(octets) {
  let i = 9; // en-têtes d'enregistrement (5) et de message (4)
  const lire = taille => { i += taille; return octets.subarray(i - taille, i); };
  const bloc = prefixe => lire(lire(prefixe).readUIntBE(0, prefixe));
  const vu = { version: lire(2).toString('hex') };
  lire(32);
  vu.session = bloc(1).length;
  vu.chiffrements = bloc(2).toString('hex');
  vu.compression = bloc(1).toString('hex');
  const fin = i + 2 + octets.readUInt16BE(i);
  i += 2;
  vu.extensions = [];
  while (i < fin) {
    const type = lire(2).readUInt16BE(0);
    const contenu = bloc(2);
    if (type === 51) {
      const cles = [];
      for (let j = 2; j < contenu.length; j += 4 + contenu.readUInt16BE(j + 2)) cles.push(`${contenu.readUInt16BE(j)}:${contenu.readUInt16BE(j + 2)}`);
      vu.extensions.push([type, cles.join(' ')]);
    } else vu.extensions.push([type, contenu.toString('hex')]);
  }
  return vu;
}

// Trame du serveur, 125 octets au plus.
const trame = (premier, part) => Buffer.concat([Buffer.from([premier, part.length]), part]);
// Réponse WebSocket compressée (permessage-deflate) coupée en deux trames : KaraFun peut
// répondre ainsi, le faux jamais.
function repondreCompresse(socket, entete) {
  const cle = /^sec-websocket-key: (.+)$/im.exec(entete)[1].trim();
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${crypto.createHash('sha1').update(`${cle}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}`,
    'Sec-WebSocket-Protocol: kcpj~v3+emuping', ...(/permessage-deflate/i.test(entete) ? ['Sec-WebSocket-Extensions: permessage-deflate'] : []), '', ''].join('\r\n'));
  const message = Buffer.from(JSON.stringify({ type: 'essai.Morceaux', payload: { texte: 'chanson '.repeat(12) } }));
  const compresse = /permessage-deflate/i.test(entete);
  const contenu = compresse ? zlib.deflateRawSync(message, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).subarray(0, -4) : message;
  const milieu = contenu.length >> 1;
  socket.write(trame(compresse ? 0x41 : 0x01, contenu.subarray(0, milieu)));
  socket.write(trame(0x80, contenu.subarray(milieu)));
}

const ecouter = serveur => new Promise((resolve, reject) => serveur.once('error', reject).listen(0, '127.0.0.1', () => resolve(serveur.address().port)));

async function essai() {
  const { startFakeKaraFun } = require('../fake-karafun');
  const { KcsTransport } = require('../kcs-transport');
  const { DISCOVERY_HEADERS } = require('../karafun');
  const reserve = net.createServer();
  const port = await ecouter(reserve);
  await new Promise(resolve => reserve.close(resolve));
  await startFakeKaraFun({ port, code: CODE, autoplay: false, pingMs: 200 });

  const octets = [], etapes = [], ouvertes = new Set();
  // Relais TLS : note l'en-tête de la demande, puis la passe au faux KaraFun. Une demande à
  // part reçoit la réponse compressée.
  const relais = tls.createServer({ key: process.env.ESSAI_CLE, cert: fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS) }, socket => {
    ouvertes.add(socket);
    socket.on('error', () => {});
    let recu = Buffer.alloc(0);
    socket.on('data', function lire(part) {
      recu = Buffer.concat([recu, part]);
      const fin = recu.indexOf('\r\n\r\n');
      if (fin < 0) return;
      socket.off('data', lire);
      const entete = recu.subarray(0, fin).toString('latin1');
      octets.push(entete.replace(/^(sec-websocket-key: ).+$/im, '$1…').replace(/localhost:\d+/g, 'hôte').split('\r\n'));
      if (/^GET \/morceaux /.test(entete)) { repondreCompresse(socket, entete); return; }
      const suite = net.connect(port, '127.0.0.1');
      suite.on('error', () => socket.destroy());
      suite.write(recu);
      socket.pipe(suite).pipe(socket);
    });
  });
  const portRelais = await ecouter(relais);
  // Devant lui, une prise ordinaire lit le premier message TLS tel qu'il part.
  const entree = net.createServer(socket => {
    let recu = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', function lire(part) {
      recu = Buffer.concat([recu, part]);
      if (recu.length < 5 || recu.length < 5 + recu.readUInt16BE(3)) return;
      socket.off('data', lire);
      octets.push(premierMessage(recu));
      const suite = net.connect(portRelais, '127.0.0.1');
      suite.on('error', () => socket.destroy());
      suite.write(recu);
      socket.pipe(suite).pipe(socket);
    });
  });
  const hote = `localhost:${await ecouter(entree)}`;

  const attendre = (canal, evenement, voulu = () => true) => new Promise((resolve, reject) => {
    canal.on(evenement, (...args) => { if (voulu(...args)) resolve(args); });
    for (const panne of ['transport-error', 'stale']) canal.on(panne, message => reject(new Error(message)));
    if (evenement !== 'close') canal.on('close', ({ code }) => reject(new Error(`canal fermé (${code})`)));
  });
  const ouvrir = async () => {
    const canal = new KcsTransport(`wss://${hote}/kcs/${CODE}`);
    await attendre(canal, 'message', message => message.type === 'core.AuthenticatedEvent');
    const nomme = attendre(canal, 'reply', type => type === 'remote.UpdateUsernameRequest');
    canal.send('remote.UpdateUsernameRequest', { username: 'essai' });
    await nomme;
    return canal;
  };
  const titres = message => message.type === 'remote.QueueEvent' && message.payload.queue.items.length;

  const page = await fetch(`https://${hote}/${CODE}/?type=search&q=`, { headers: { ...DISCOVERY_HEADERS } });
  if (!(await page.json()).length) throw new Error('page vide');
  etapes.push('page');
  // KaraFun peut choisir HTTP/2, que Node propose, pour sa page comme pour le canal.
  const deux = http2.createSecureServer({ key: process.env.ESSAI_CLE, cert: fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS),
    settings: { enableConnectProtocol: true } });
  deux.on('stream', (stream, entetes) => {
    const canal = entetes[':method'] === 'CONNECT';
    octets.push({ http2: Object.entries(entetes).filter(([nom]) => nom !== ':authority' && nom !== 'sec-websocket-key'), reglages: stream.session.remoteSettings });
    stream.on('error', () => {});
    stream.respond({ ':status': 200, ...(canal ? { 'sec-websocket-protocol': 'kcpj~v3+emuping' } : {}) });
    if (canal) stream.write(trame(0x81, Buffer.from('{"type":"core.AuthenticatedEvent"}')));
    else stream.end('page');
  });
  const portDeux = await ecouter(deux);
  if (await (await fetch(`https://localhost:${portDeux}/${CODE}/`, { headers: { ...DISCOVERY_HEADERS } })).text() !== 'page') throw new Error('page HTTP/2 vide');
  etapes.push('page HTTP/2');
  let canal = await ouvrir();
  etapes.push('liaison');
  const ajoute = attendre(canal, 'message', message => titres(message) === 1);
  canal.send('remote.AddToQueueRequest', { song: { type: 1, id: 1 }, options: { singer: 'essai' } });
  await ajoute;
  etapes.push('commande');
  await attendre(canal, 'out', message => message.type === 'core.PingResponse');
  etapes.push('battement');
  const coupe = new Promise(resolve => canal.on('close', resolve));
  for (const socket of ouvertes) socket.destroy();
  etapes.push(`coupure ${(await coupe).code}`);
  // Le faux garde sa file : le titre ajouté avant la coupure doit être revu.
  canal = new KcsTransport(`wss://${hote}/kcs/${CODE}`);
  const revu = attendre(canal, 'message', message => titres(message) === 1);
  await attendre(canal, 'open');
  canal.send('remote.UpdateUsernameRequest', { username: 'essai 2' });
  await revu;
  canal.close();
  etapes.push('reprise');
  canal = new KcsTransport(`wss://${hote}/morceaux`);
  await attendre(canal, 'message', message => message.type === 'essai.Morceaux' && message.payload.texte.startsWith('chanson'));
  canal.close();
  etapes.push('morceaux');
  canal = new KcsTransport(`wss://localhost:${portDeux}/kcs/${CODE}`);
  await attendre(canal, 'message', message => message.type === 'core.AuthenticatedEvent');
  canal.close();
  etapes.push('canal HTTP/2');
  // Chaque connexion de même sorte envoie la même chose : une seule fois suffit.
  const vus = [...new Set(octets.map(vu => JSON.stringify(vu)))].sort();
  return { node: process.version, octets: vus, etapes,
    autorites: tls.rootCertificates.map(pem => new crypto.X509Certificate(pem).fingerprint256).sort() };
}

// Ce qui empêche de tenir deux relevés pour équivalents ; vide : le nouveau Node envoie
// exactement ce qu'envoyait l'ancien, réussit les mêmes étapes et connaît ses autorités.
function ecarts(ancien, nouveau) {
  const trouves = [];
  if (JSON.stringify(ancien.octets) !== JSON.stringify(nouveau.octets)) trouves.push('le nouveau Node n’envoie pas la même chose à KaraFun');
  if (JSON.stringify(ancien.etapes) !== JSON.stringify(nouveau.etapes)) trouves.push('étapes différentes');
  const retirees = ancien.autorites.filter(empreinte => !nouveau.autorites.includes(empreinte));
  if (retirees.length) trouves.push(`${retirees.length} autorité(s) de certification retirée(s)`);
  return trouves;
}

if (require.main === module) {
  if (process.env.ESSAI_CLE) {
    const garde = setTimeout(() => { console.error('Liaison en échec : trop long.'); process.exit(1); }, 30000);
    essai().then(releve => { clearTimeout(garde); process.stdout.write(`${JSON.stringify(releve)}\n`, () => process.exit(0)); },
      error => { console.error(`Liaison en échec : ${error.message} ${error.cause?.message || ''}`); process.exit(1); });
  } else {
    // NODE_EXTRA_CA_CERTS n'est lu qu'au démarrage de Node : un second Node fait l'essai.
    const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'essai-liaison-'));
    try {
      const { cert, key } = certificat(), fichier = path.join(dossier, 'essai.pem');
      fs.writeFileSync(fichier, cert);
      const r = spawnSync(process.execPath, [__filename], { stdio: ['ignore', 'inherit', 'inherit'], timeout: 40000,
        env: { ...process.env, NODE_EXTRA_CA_CERTS: fichier, ESSAI_CLE: key } });
      process.exitCode = r.status === 0 ? 0 : 1;
    } finally { fs.rmSync(dossier, { recursive: true, force: true, maxRetries: 3 }); }
  }
}

module.exports = { ecarts };
