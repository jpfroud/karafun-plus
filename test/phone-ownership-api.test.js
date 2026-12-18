'use strict';
const assert = require('node:assert/strict');
const { staffRoute } = require('./staff-auth');
const BASE = process.env.BASE || 'http://127.0.0.1:3107';

async function request(path, body, base = BASE) {
  const route = base === BASE ? await staffRoute(BASE, path) : path;
  const response = await fetch(base + route, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`${path}: ${value.error || response.status}`);
    error.status = response.status;
    error.code = value.code;
    throw error;
  }
  return value;
}

(async () => {
  await request('/api/staff/settings', { auto: false, autoPlay: false });
  await request('/api/staff/table', { id: 'quatre', headcount: 4 });
  await request('/api/staff/table', { id: 'autre', headcount: 1 });
  const staff = await request('/api/staff/state');
  const secret = id => new URL(staff.tables.find(t => t.id === id).url).pathname.split('/').pop();
  const body = (id, fields = {}) => ({ table: id, access: secret(id), ...fields });
  const a = await request('/api/table/person', body('quatre', { name: 'Alice' }));
  const b = await request('/api/table/person', body('quatre', { name: 'Bob' }));
  const c = await request('/api/table/person', body('quatre', { name: 'Carla' }));
  const d = await request('/api/table/person', body('quatre', { name: 'Dan' }));
  const other = await request('/api/table/person', body('autre', { name: 'Marine' }));
  const singer = (p, extra = {}) => body('quatre', { personId: p.id, token: p.token, ...extra });

  const state = (...tokens) => request('/api/state?' + new URLSearchParams([
    ['table', 'quatre'], ['access', secret('quatre')], ...tokens.map(token => ['token', token]),
  ]));
  assert.deepEqual((await state(a.token, b.token)).managedIds.sort(), [a.id, b.id].sort());
  assert.deepEqual((await state(c.token, d.token)).managedIds.sort(), [c.id, d.id].sort());
  assert.equal((await state()).managedIds.length, 0);
  assert.ok((await state()).tablePeople.every(p => p.name !== 'Marine'));
  assert.ok((await state()).people.every(p => p.tableId === 'quatre'));
  assert.equal(Object.hasOwn(await state(), 'log'), false, 'le journal de toutes les tables reste privé au bar');

  await request('/api/table/song', singer(a, { song: { songId: 201, title: 'Alice' } }));
  await request('/api/table/song', singer(b, { song: { songId: 202, title: 'Bob' } }));
  await request('/api/table/song', singer(c, { song: { songId: 203, title: 'Carla' } }));
  await assert.rejects(request('/api/table/song', body('quatre', {
    personId: c.id, token: a.token, song: { songId: 204, title: 'Volé' },
  })), error => error.status === 403 && error.code === 'PERSON_ACCESS');
  await assert.rejects(request('/api/table/person/rename', body('quatre', {
    personId: d.id, token: b.token, name: 'Usurpé',
  })), error => error.status === 403 && error.code === 'PERSON_ACCESS');
  await assert.rejects(request('/api/table/confirm', body('quatre', { personId: d.id })),
    error => error.status === 403 && error.code === 'PERSON_ACCESS');
  await assert.rejects(request('/api/table/song', body('quatre', {
    personId: other.id, token: other.token, song: { songId: 205, title: 'Intrus' },
  })), /inconnu à cette table/);

  const share = await request('/api/table/person/share', singer(a));
  assert.match(share.code, /^[0-9]{4}$/);
  await assert.rejects(request('/api/table/person/claim', body('quatre', {
    personId: a.id, code: '0000' === share.code ? '1111' : '0000',
  })), /incorrect/);
  const transferred = await request('/api/table/person/claim', body('quatre', {
    personId: a.id, code: share.code,
  }));
  assert.notEqual(transferred.token, a.token);
  assert.deepEqual((await state(a.token, b.token)).managedIds, [b.id]);
  assert.deepEqual(new Set((await state(transferred.token, c.token, d.token)).managedIds),
    new Set([a.id, c.id, d.id]));
  await assert.rejects(request('/api/table/song/remove', singer(a, { entryId: 'x' })),
    error => error.status === 403 && error.code === 'PERSON_ACCESS');
  await assert.rejects(request('/api/table/person/claim', body('quatre', {
    personId: a.id, code: share.code,
  })), /expiré/);

  const battleSong = (await request('/api/search?q=Queen')).find(item => item.title === 'Bohemian Rhapsody');
  assert.ok(battleSong);
  const proposed = await request('/api/table/battle/propose', singer(b, { songs: [battleSong] }));
  assert.equal(proposed.battle.eligible, 5);
  assert.equal(proposed.battle.threshold, 5, 'cinq votants au minimum (réglage par défaut)');
  await assert.rejects(request('/api/table/battle/vote', body('quatre', {
    personId: c.id, token: b.token, choice: battleSong.songId,
  })), error => error.status === 403 && error.code === 'PERSON_ACCESS');
  await request('/api/table/battle/vote', singer(c, { choice: battleSong.songId }));
  await request('/api/table/battle/vote', body('quatre', {
    personId: a.id, token: transferred.token, choice: battleSong.songId,
  }));
  await request('/api/table/battle/vote', singer(d, { choice: 'none' }));
  await request('/api/table/battle/vote', body('autre', {
    personId: other.id, token: other.token, choice: 'none',
  }));
  assert.equal((await request('/api/staff/state')).battle.phase, 'requested');
  assert.ok(!(await request('/api/staff/state')).queue.some(q => q.kind === 'battle'));
  await request('/api/staff/battle/resolve', { outcome: 'done' });
  assert.equal((await request('/api/staff/state')).battle.phase, 'cooldown');
  await assert.rejects(request('/api/table/battle/propose', singer(d, { songs: [battleSong] })), /délai/);

  const staffQr = await fetch(BASE + await staffRoute(BASE, '/qr/staff.svg'));
  assert.equal(staffQr.status, 200);
  assert.match(await staffQr.text(), /<svg/);
  assert.equal((await fetch(BASE + '/qr/staff.svg')).status, 403);
  const publicBase = new URL(BASE);
  publicBase.port = String(Number(publicBase.port) + 1);
  assert.equal((await fetch(publicBase.origin + '/qr/staff.svg')).status, 403);

  // Un prénom par téléphone (demande du gérant du 18 décembre 2026) : un
  // navigateur, reconnu à son cookie, gère une personne ; au-delà, il demande
  // au bar, qui choisit combien au plus. Les requêtes sans cookie ci-dessus
  // (un navigateur neuf à chaque fois) n'y sont pas soumises. Règle coupée
  // par défaut (même jour) : le bar voit alors les téléphones partagés.
  await request('/api/staff/table', { id: 'cinq', headcount: 10 });
  const cinq = new URL((await request('/api/staff/state')).tables.find(t => t.id === 'cinq').url).pathname.split('/').pop();
  const phone = () => {
    let cookie = '';
    const send = async (path, init) => {
      const response = await fetch(BASE + path, { ...init, headers: { ...init.headers, ...(cookie ? { Cookie: cookie } : {}) } });
      for (const line of response.headers.getSetCookie()) {
        if (line.startsWith('karaoke_device=')) {
          assert.match(line, /HttpOnly/); assert.match(line, /SameSite=Lax/);
          cookie = line.split(';')[0];
        }
      }
      const value = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(`${path}: ${value.error || response.status}`), { status: response.status, code: value.code });
      return value;
    };
    return {
      post: (path, fields = {}) => send(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table: 'cinq', access: cinq, ...fields }) }),
      state: () => send('/api/state?' + new URLSearchParams({ table: 'cinq', access: cinq }), { headers: {} }),
      get cookie() { return cookie; },
    };
  };
  const pending = async () => (await request('/api/staff/state')).phoneRequests;
  const limited = error => error.status === 409 && error.code === 'PHONE_LIMIT';
  const rule = async () => (await request('/api/staff/state')).settings.onePersonPerPhone;
  assert.equal(await rule(), false, 'règle coupée par défaut');
  const ana = phone();
  const anaP = await ana.post('/api/table/person', { name: 'Ana' });
  const tomP = await ana.post('/api/table/person', { name: 'Tom' });
  assert.equal((await ana.state()).phone, null, 'règle coupée : rien à montrer au téléphone');
  assert.deepEqual(await ana.post('/api/table/phone/request', { name: 'Ivy' }), { room: true }, 'règle coupée : rien à demander');
  assert.deepEqual((await request('/api/staff/state')).phoneShares, [[anaP.id, tomP.id]], 'le bar voit ce téléphone');
  await request('/api/staff/settings', { onePersonPerPhone: true });
  assert.equal(await rule(), true);
  const marie = phone();
  const marieP = await marie.post('/api/table/person', { name: 'Marie' });
  assert.match(marie.cookie, /^karaoke_device=[A-Za-z0-9_-]{32}$/);
  await assert.rejects(marie.post('/api/table/person', { name: 'Paul' }),
    error => limited(error) && /gère déjà Marie\. Chacun s’inscrit avec son propre téléphone/.test(error.message));
  await assert.rejects(marie.post('/api/join', { name: 'Paul' }), limited, 'rejoindre la table compte aussi');
  assert.deepEqual((await marie.state()).phone, { managed: ['Marie'], limit: 1, request: null });
  // Demande au bar : il voit qui demande quoi, et choisit combien au plus.
  assert.equal((await marie.post('/api/table/phone/request', { name: 'Paul' })).request.status, 'pending');
  const [asked] = await pending();
  assert.deepEqual({ ...asked, id: undefined, at: undefined }, { id: undefined, at: undefined, tableId: 'cinq', table: 'cinq',
    name: 'Paul', kind: 'add', managed: ['Marie'], limit: 1 });
  await assert.rejects(request('/api/staff/phone/grant', { id: asked.id, limit: 1 }), /Choisis entre 2 et 20 personnes/);
  await assert.rejects(request('/api/staff/phone/grant', { id: asked.id, limit: 21 }), /Choisis entre 2 et 20 personnes/);
  await request('/api/staff/phone/grant', { id: asked.id, limit: 3 });
  assert.deepEqual(await pending(), [], 'demande traitée : plus d’alerte au bar');
  await assert.rejects(request('/api/staff/phone/refuse', { id: asked.id }), /n’attend plus de réponse/);
  assert.deepEqual((await marie.state()).phone.request, { name: 'Paul', kind: 'add', status: 'granted', limit: 3 });
  const paulP = await marie.post('/api/table/person', { name: 'Paul' });
  assert.deepEqual((await marie.state()).phone, { managed: ['Marie', 'Paul'], limit: 3, request: null }, 'demande effacée par l’ajout');
  const leaP = await marie.post('/api/table/person', { name: 'Léa' });
  await assert.rejects(marie.post('/api/table/person', { name: 'Zoé' }), limited, 'pas plus que le nombre choisi par le bar');
  const mates = (await request('/api/staff/state')).people.find(p => p.id === paulP.id).phoneMates;
  assert.deepEqual(mates, ['Marie', 'Léa'], 'Repères : même téléphone');
  // Reprise : la personne reprise compte. Le refus ne brûle pas le code.
  const bob = phone();
  await bob.post('/api/table/person', { name: 'Bob' });
  const shared = await marie.post('/api/table/person/share', { personId: paulP.id, token: paulP.token });
  for (let i = 0; i < 6; i++) {
    await assert.rejects(bob.post('/api/table/person/claim', { personId: paulP.id, code: shared.code }),
      error => limited(error) && /gère déjà Bob : pour gérer aussi Paul, demande l’accord du bar/.test(error.message));
  }
  assert.equal((await bob.post('/api/table/phone/request', { personId: paulP.id })).request.kind, 'claim');
  const [claim] = await pending();
  assert.equal(claim.name, 'Paul'); assert.equal(claim.kind, 'claim'); assert.deepEqual(claim.managed, ['Bob']);
  await request('/api/staff/phone/refuse', { id: claim.id });
  assert.deepEqual((await bob.state()).phone.request, { name: 'Paul', kind: 'claim', status: 'refused' });
  await bob.post('/api/table/phone/request/cancel');
  assert.equal((await bob.state()).phone.request, null);
  // Un téléphone libre reprend Paul avec le même code : Marie en gère un de moins.
  const carla = phone();
  assert.deepEqual(await carla.post('/api/table/phone/request', { name: 'Carla' }), { room: true }, 'de la place : rien à demander');
  await carla.post('/api/table/person/claim', { personId: paulP.id, code: shared.code });
  assert.deepEqual((await carla.state()).phone.managed, ['Paul']);
  assert.deepEqual((await marie.state()).phone.managed, ['Marie', 'Léa']);
  // Une personne marquée partie ne compte plus.
  await request('/api/staff/person/leave', { personId: leaP.id });
  await marie.post('/api/table/person', { name: 'Zoé' });
  assert.deepEqual((await marie.state()).phone.managed, ['Marie', 'Zoé']);
  // Règle coupée pendant une demande : la demande s'efface, le téléphone
  // ajoute sans attendre ; réactivée, rien ne revient.
  await bob.post('/api/table/phone/request', { name: 'Yann' });
  assert.equal((await pending()).length, 1);
  await request('/api/staff/settings', { onePersonPerPhone: false });
  assert.deepEqual(await pending(), []);
  assert.equal((await bob.state()).phone, null);
  const yannP = await bob.post('/api/table/person', { name: 'Yann' });
  await request('/api/staff/settings', { onePersonPerPhone: true });
  assert.deepEqual((await bob.state()).phone, { managed: ['Bob', 'Yann'], limit: 1, request: null });
  assert.deepEqual((await request('/api/staff/state')).phoneShares.map(ids => ids.length), [2, 2, 2], 'Ana et Tom, Marie et Zoé, Bob et Yann');
  assert.ok(yannP.token);
  assert.ok(marieP.token);
  console.log('Téléphones : 2+2 chanteurs, droits exclusifs, transfert, vote Battle et QR bar OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
