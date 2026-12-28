/* Écran de salle (ecran.html). Il relit GET /api/ecran toutes les quatre
 * secondes et montre ce que le serveur a préparé (lib/room-screen.js) : aucune
 * règle ici. Écrit pour de vieux navigateurs de téléviseur : ni « fetch », ni
 * fonction fléchée, ni bibliothèque. Tout texte passe par textContent. */
(function () {
  'use strict';
  var READ_MS = 4000, OFF_MS = 15000, CLOSED_MS = 20000, STALE_MS = 10 * 60000;
  var timer = null, page = null, known = false, shown = '', view = null, lastOk = 0, misses = 0, asked = 0, off = false, clock = 0;

  function $(id) { return document.getElementById(id); }
  function show(id, on) { $(id).hidden = !on; }
  function text(id, value) { $(id).textContent = value || ''; }

  function call(method, path, done) {
    var request = new XMLHttpRequest(), over = false;
    function end(answer) { if (over) return; over = true; done(answer); }
    request.open(method, path, true);
    request.timeout = 10000;
    request.onload = function () {
      var answer = null;
      // Une page du relais ou de l'hébergeur, à la place de l'application : une coupure.
      try { answer = JSON.parse(request.responseText); } catch (_) { /* pas l'application */ }
      // Espace endormi : l'hébergeur répond lui-même qu'aucune soirée n'est ouverte.
      // L'horloge d'un téléviseur est souvent fausse : celle du serveur.
      clock = Date.parse(request.getResponseHeader('Date')) || Date.now();
      if (answer && request.status === 409 && answer.code === 'NOT_OPEN') return end({ state: 'closed', bar: answer.bar });
      end(answer && answer.state ? answer : null);
    };
    request.onerror = request.ontimeout = request.onabort = function () { end(null); };
    request.send();
  }
  function later(run, ms) { clearTimeout(timer); timer = setTimeout(run, ms); }

  function read() {
    call('GET', '/api/ecran', function (answer) {
      if (answer && answer.state === 'code') asked = 0; // code relu : l'accès est bien gardé
      took(answer);
    });
  }
  function ask() { off = false; call('POST', '/api/ecran/code', took); }

  function took(answer) {
    if (!answer) return lost();
    misses = 0;
    lastOk = Date.now();
    show('lost', false);
    if (answer.state === 'closed') { // sans hâte, et jamais tous les écrans à la même seconde
      view = { mode: 'closed' };
      message(closed(answer.bar && answer.bar.name, answer.bar && answer.bar.next));
      return later(read, CLOSED_MS * (1 + Math.random() / 2));
    }
    known = true;
    if (!page) page = answer.page;
    // Application mise à jour : la page se recharge pour montrer la nouvelle, une
    // fois que le serveur dit sa version (pageTold dans server.js).
    // Pas éteinte : elle redemanderait un code devant toute la salle.
    if (answer.page && answer.page !== page && answer.state !== 'off') { location.reload(); return; }
    if (answer.state === 'on') {
      asked = 0;
      if (!answer.mode) return read(); // page rouverte, déjà reliée : son accès, pas encore la file
      later(read, READ_MS);
      return render(answer);
    }
    view = null;
    if (answer.state === 'code') {
      message({ head: 'Pour allumer cet écran', code: answer.code, text: 'Sur la page du bar : « Plus », puis « Écran de salle ». Tapez ce code.' });
      return later(read, READ_MS);
    }
    if (answer.state === 'busy') {
      message({ head: 'Un instant', text: 'Trop de codes demandés. Nouvel essai dans une minute.' });
      return later(ask, 60000);
    }
    if (answer.state === 'off') {
      off = true;
      message({ off: true, head: 'Écran éteint par le bar', text: 'Pour le rallumer, touchez l’écran ou appuyez sur OK.' });
      return later(read, OFF_MS);
    }
    // Accès inconnu, ou code expiré : un nouveau code. Deux fois de suite sans
    // en garder un : le navigateur refuse les cookies.
    asked++;
    if (asked > 3) {
      message({ head: 'Cet écran ne garde pas son accès', text: 'Autorisez les cookies dans son navigateur, puis rechargez la page.' });
      return later(ask, 60000);
    }
    ask();
  }

  // Coupure : la dernière image reste, avec un mot discret. Trop vieille, elle
  // mentirait : les noms partent.
  function lost() {
    misses++;
    if (misses > 1) show('lost', true);
    if (view && view.mode !== 'closed' && Date.now() - lastOk > STALE_MS) {
      message({ head: view.bar && view.bar.name || 'Karaoké', text: 'L’écran reprendra dès que la connexion revient.' });
      view = null;
    }
    // Page qui s'ouvre pendant une coupure : un hébergeur peut ne répondre qu'à la lecture.
    later(known || misses % 2 ? read : ask, misses > 3 ? OFF_MS : READ_MS);
  }

  // Soirée fermée : quand revenir, si le bar l'a dit.
  function closed(name, next) {
    return { head: 'À bientôt !', text: name, soon: window.NextEvening ? window.NextEvening.line(next, 'fr', clock) : '' };
  }

  // now : { head, text, soon, detail, code, qr, off }
  function message(now) {
    var key = JSON.stringify(now);
    if (key === shown) return;
    shown = key;
    show('room', false);
    show('message', true);
    $('message').className = now.off ? 'off' : '';
    text('head', now.head);
    text('code', now.code);
    show('code', !!now.code);
    text('text', now.text);
    text('soon', now.soon);
    show('soon', !!now.soon);
    text('detail', now.detail);
    picture('bigQr', now.qr);
  }
  function picture(id, src) {
    var img = $(id);
    show(id, !!src);
    if (!src || img.getAttribute('src') === src) return;
    // Image perdue dans une coupure : redemandée à la lecture suivante.
    img.onerror = function () { img.removeAttribute('src'); shown = ''; };
    img.src = src;
  }

  function closingText(closing) {
    if (!closing) return '';
    if (closing.passed) return 'Fermeture du bar atteinte.';
    return 'Fermeture du bar à ' + closing.time + '.' + (closing.full ? ' La file est complète jusqu’à cette heure.' : '');
  }

  function render(state) {
    var bar = state.bar || {}, name = bar.name || '';
    view = state;
    if (state.mode === 'closed') return message(closed(name, state.nextEvening));
    if (state.mode === 'empty') {
      return message({ head: 'La scène est à vous', qr: state.qr, detail: [name, closingText(state.closing)].filter(Boolean).join(' · '),
        text: state.qr ? 'Scannez ce code et choisissez votre chanson.' : 'Scannez le QR de votre table et choisissez votre chanson.' });
    }
    var key = JSON.stringify(state);
    if (key === shown) return;
    shown = key;
    show('message', false);
    show('room', true);
    text('barName', name);
    picture('logo', bar.logo);
    var stage = state.stage;
    show('stageHead', !!stage);
    text('who', stage ? stage.who : state.mode !== 'pause' ? 'La prochaine chanson arrive bientôt' : state.released ? 'Le karaoké est en pause' : 'Petite pause');
    text('table', stage && stage.table);
    text('title', stage ? stage.title : state.mode === 'pause' ? 'Les chansons et les places sont gardées.' : '');
    var list = $('list'), over = state.over;
    while (list.firstChild) list.removeChild(list.firstChild);
    state.next.forEach(function (item) { list.appendChild(row(item)); });
    show('next', !over);
    show('nobody', !state.next.length);
    show('invite', !state.qr && !over);
    text('closing', closingText(state.closing));
    show('event', !!state.qr);
    picture('qr', state.qr);
    fit();
  }
  function part(kind, className, value) {
    var node = document.createElement(kind);
    node.className = className;
    node.textContent = value;
    return node;
  }
  function row(item) {
    var line = document.createElement('li'), top = part('div', 'top name', '');
    if (item.time) {
      var time = part('span', 'time', ' ' + item.time);
      time.insertBefore(part('small', '', 'vers'), time.firstChild);
      line.appendChild(time);
    }
    top.appendChild(part('div', 'who one', item.who));
    if (item.table) top.appendChild(part('div', 'table one', item.table));
    line.appendChild(top);
    if (item.late) line.appendChild(part('span', 'tag', 'Après la fermeture'));
    else if (item.first) line.appendChild(part('span', 'tag', '1re fois'));
    return line;
  }

  // 1rem suit l'écran ; un nom trop long rapetisse d'abord, puis prend deux lignes.
  function fit() {
    var width = window.innerWidth, height = window.innerHeight, tall = height > width;
    document.body.className = tall ? 'tall' : '';
    document.documentElement.style.fontSize = 100 * (tall ? Math.min(width / 1080, height / 1700) : Math.min(width / 1920, height / 1080)) + 'px';
    if ($('room').hidden) return;
    var names = document.querySelectorAll('#room .who, #title');
    for (var i = 0; i < names.length; i++) {
      var node = names[i];
      node.style.fontSize = '';
      if (node.className.indexOf(' two') > 0) { node.className = node.className.replace(' two', ''); node.textContent = node.textContent.replace(' &\n', ' & '); }
      if (node.scrollWidth <= node.clientWidth) continue;
      var size = parseFloat(getComputedStyle(node).fontSize), least = size * .68;
      while (size > least && node.scrollWidth > node.clientWidth) { size -= Math.max(1, size * .04); node.style.fontSize = size + 'px'; }
      node.style.fontSize = size * .97 + 'px'; // un reste de pixel suffirait à couper la dernière lettre
      if (node.scrollWidth > node.clientWidth) { node.className += ' two'; node.textContent = node.textContent.replace(' & ', ' &\n'); }
    }
    // Trop de lignes doubles pour cet écran : les derniers passages laissent la place.
    var list = $('list'), end = $('event').hidden || !tall ? $('next') : $('event');
    while (list.children.length > 1 && end.getBoundingClientRect().bottom > $('foot').getBoundingClientRect().top + 1) list.removeChild(list.lastChild);
  }
  window.addEventListener('resize', function () {
    if (!view || $('room').hidden) return fit();
    shown = '';
    render(view);
  });

  function wake() { if (off) ask(); }
  document.addEventListener('click', wake);
  document.addEventListener('keydown', wake);

  // Tablette : l'écran ne s'endort pas, quand le navigateur sait le demander.
  function stayAwake() {
    if (document.visibilityState !== 'visible' || !navigator.wakeLock) return;
    try { navigator.wakeLock.request('screen').then(null, function () {}); } catch (_) { /* tant pis */ }
  }
  document.addEventListener('visibilitychange', stayAwake);
  stayAwake();
  fit();
  ask();
})();
