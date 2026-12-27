'use strict';
// Guide « Premiers pas » et aide « Voir où » de la page du bar. Chargé seulement
// quand l'un des deux s'ouvre (staff.html, openGuide). Le serveur garde l'étape
// (lib/first-steps.js) ; ce fichier montre l'écran, et relit l'état que la page
// du bar reçoit déjà : il n'interroge jamais KaraFun de lui-même.
(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]);
  const STEPS = ['where', 'remote', 'settings', 'try', 'launch', 'phone', 'welcome', 'ready'];
  const APPS = { karafun: 'KaraFun', stage: 'KaraFun Stage' };
  const SYSTEMS = { windows: 'Windows', mac: 'Mac' };
  // Une image par endroit de KaraFun, à sa taille réelle ; `marks` : zones
  // entourées et numérotées par la page (gauche, haut, largeur, hauteur).
  // `spot` : où regarder dans la fenêtre entière, en pour cent.
  // `mac` : KaraFun sur Mac. KaraFun Stage n'y montre rien sans compte : ses
  // images sont celles de Windows, sauf les menus, trop différents (`menu`).
  const SHOTS = {
    remote: { karafun: { file: 'telecommande', size: [340, 102], marks: [[62, 6, 38, 38], [238, 64, 78, 34]], spot: [51, 6, 13, 9] },
      stage: { file: 'stage-telecommande', size: [344, 102], marks: [[62, 6, 38, 38], [236, 64, 78, 34]], spot: [59, 6, 13, 9] },
      alt: 'Dans KaraFun, le bouton rond « Télécommande », puis l’interrupteur sur « On ».',
      mac: { file: 'mac-telecommande', size: [380, 92], marks: [[171, 2, 38, 38], [126, 59, 142, 27]], spot: [58, 2, 7, 9],
        alt: 'Dans KaraFun sur Mac, le bouton « Télécommande », en haut, puis la case « Télécommande », cochée.' } },
    code: { karafun: { file: 'code', size: [280, 173], marks: [[58, 137, 166, 28]], spot: [48, 20, 12, 18] },
      stage: { file: 'stage-code', size: [280, 173], marks: [[58, 137, 166, 28]], spot: [56, 22, 12, 18] },
      alt: 'Sous le QR code de KaraFun, une adresse qui finit par six chiffres : c’est le code. Ici, un exemple.',
      mac: { file: 'mac-code', size: [280, 156], marks: [[58, 116, 176, 27]], spot: [55, 21, 12, 22],
        alt: 'Sous le QR code de KaraFun, une adresse qui finit par six chiffres : c’est le code. Ici, un exemple.' } },
    pause: { menu: true, karafun: { file: 'pause', size: [324, 338], marks: [[1, 9, 72, 30], [5, 292, 314, 39]], spot: [12, 1, 18, 33] },
      stage: { file: 'stage-pause', size: [324, 338], marks: [[1, 9, 72, 30], [5, 292, 314, 39]], spot: [11, 1, 18, 33] },
      alt: 'Menu « Lecture » ouvert : « Démarrer en pause », tout en bas, est coché.',
      mac: { file: 'mac-lecture', size: [372, 468], tall: 400, marks: [[12, 1, 74, 27], [5, 413, 358, 24]],
        alt: 'Sur Mac, menu « Lecture » ouvert, en haut de l’écran : « Démarrer en pause », l’avant-dernière ligne, est coché.' } },
    options: { menu: true, karafun: { file: 'options', size: [300, 374], marks: [[1, 9, 72, 30], [5, 333, 290, 38]], spot: [16, 1, 21, 36] },
      stage: { file: 'stage-options', size: [300, 374], marks: [[1, 9, 72, 30], [5, 333, 290, 38]], spot: [15, 1, 21, 36] },
      alt: 'Menu « Options » ouvert : « Demander les options », tout en bas, est coché.',
      mac: { file: 'mac-lecture', size: [372, 468], tall: 400, marks: [[12, 1, 74, 27], [5, 437, 358, 24]],
        alt: 'Sur Mac, menu « Lecture » ouvert, en haut de l’écran : « Demander les options », la dernière ligne, est coché.' } },
    qr: { karafun: { file: 'qr-ecran', size: [340, 100], marks: [[12, 24, 246, 32]], spot: [40, 39, 25, 9] },
      stage: { file: 'stage-qr-ecran', size: [340, 62], marks: [[12, 24, 246, 32]], spot: [48, 41, 25, 9] },
      alt: 'En bas de la Télécommande, « Afficher le QR Code sur l’écran » est décoché.',
      mac: { file: 'mac-qr-ecran', size: [300, 70], marks: [[20, 2, 236, 26]], spot: [49, 45, 23, 7],
        alt: 'En bas de la Télécommande de KaraFun sur Mac, la case « Afficher le QR Code sur l’écran » est décochée.' } },
    rotation: { stage: { file: 'stage-rotation', size: [293, 186], marks: [[6, 63, 254, 36], [12, 140, 276, 36]], spot: [57, 12, 15, 11] },
      alt: 'Liste au-dessus de la file, ouverte : elle propose « Activer la rotation des chanteurs », donc la rotation est coupée.' },
    participants: { stage: { file: 'stage-participants', size: [360, 160], marks: [[73, 5, 124, 40], [12, 116, 160, 32]], spot: [48, 16, 25, 15] },
      alt: 'Onglet « Participants » : le nom de la file, FileKaraoke suivi de chiffres, est coché.' },
    guests: { stage: { file: 'stage-permissions', size: [360, 280], marks: [[14, 46, 164, 32]], spot: [48, 21, 25, 26] },
      alt: 'Onglet « Permissions » : seule « Voir la file d’attente » est cochée.' },
  };
  // Un geste dans KaraFun : ce qu'il faut faire, pourquoi, et ses images.
  // `read` : ce que KaraFun en dit (true réglé, false à corriger, null inconnu).
  // `label` : le réglage dans la liste ; `answer` : ce que le bar confirme quand
  // KaraFun n'en dit rien (« Oui, c'est coché »).
  const preference = (S, name) => S.kf?.ready ? S.kf.preferences?.[name] : undefined;
  const flagged = (S, key) => (S.kf?.settingsIssues || []).some(issue => issue.key === key);
  const onMac = () => system() === 'mac';
  const REMOTE_ON = () => !onMac() ? 'La laisser sur « On ».' : 'La laisser allumée.';
  const menuStep = name => () => onMac() ? 'Ouvrir le menu « Lecture », tout en haut de l’écran du Mac.' : `Ouvrir le menu « ${name} », en haut de KaraFun.`;
  const GESTURES = {
    remote: { title: 'Allumer la Télécommande', shots: ['remote', 'code'],
      steps: ['Cliquer sur le bouton rond « Télécommande », en haut de KaraFun.', () => !onMac() ? 'Mettre l’interrupteur sur « On ».' : app() === 'karafun' ? 'Cocher « Télécommande », si ce n’est pas déjà fait.' : 'Allumer la Télécommande, si ce n’est pas déjà fait.', 'Lire le code : les six derniers chiffres de l’adresse, sous le QR code.'] },
    pause: { title: 'Vérifier que « Démarrer en pause » est coché', label: '« Démarrer en pause » coché', answer: 'c’est coché', shots: ['pause'], why: 'Une chanson attend alors que le chanteur soit prêt.',
      steps: [menuStep('Lecture'), () => `Regarder ${onMac() ? 'l’avant-dernière' : 'la dernière'} ligne, « Démarrer en pause ». Déjà cochée : ne rien toucher. Sinon, la cocher.`] },
    options: { title: 'Vérifier que « Demander les options » est coché', label: '« Demander les options » coché', answer: 'c’est coché', shots: ['options'], why: 'KaraFun demande alors le nom du chanteur quand le bar ajoute un titre.',
      steps: [menuStep('Options'), 'Regarder la dernière ligne, « Demander les options ». Déjà cochée : ne rien toucher. Sinon, la cocher.'],
      read: S => { const value = preference(S, 'askOptions'); return typeof value === 'boolean' ? value : null; } },
    qr: { title: 'Vérifier que « Afficher le QR Code sur l’écran » est décoché', label: '« Afficher le QR Code sur l’écran » décoché', answer: 'c’est décoché', shots: ['remote', 'qr'], why: 'Sinon, les clients scannent le QR de KaraFun et passent à côté de la file.',
      steps: ['Cliquer sur le bouton rond « Télécommande ».', REMOTE_ON, 'Plus bas, regarder « Afficher le QR Code sur l’écran ». Déjà décoché : ne rien toucher. Sinon, le décocher.'] },
    rotation: { title: 'Couper la rotation des chanteurs', label: 'Rotation des chanteurs coupée', answer: 'elle est coupée', shots: ['rotation'], why: 'La file décide déjà de l’ordre : les deux se contredisent.', stageOnly: true,
      steps: ['Ouvrir la liste au-dessus de la file de KaraFun.', '« Activer la rotation des chanteurs » : rien à faire, elle est coupée. « Désactiver la rotation des chanteurs » : cliquer dessus, puis « Confirmer ».'],
      read: S => { const value = preference(S, 'singerRotation'); return typeof value === 'boolean' ? !value : null; } },
    admin: { title: 'Rendre la file administratrice', label: 'File administratrice', shots: ['remote', 'participants'], why: 'KaraFun lui laisse alors ajouter et retirer des titres.',
      steps: ['Cliquer sur le bouton rond « Télécommande ».', REMOTE_ON, 'Ouvrir « Participants ».', S => `Cocher ${S.kf?.username || 'le nom qui commence par FileKaraoke'}.`],
      read: S => flagged(S, 'admin') ? false : null },
    guests: { title: 'Limiter les invités de KaraFun', label: 'Invités limités', shots: ['remote', 'guests'], why: 'Un invité ne peut alors plus ajouter de titre sans passer par la file.',
      steps: ['Cliquer sur le bouton rond « Télécommande ».', REMOTE_ON, 'Ouvrir « Permissions », puis ne laisser coché que « Voir la file d’attente ».'],
      read: S => flagged(S, 'guests') ? false : null },
  };
  // Réglages du guide, dans l'ordre : ceux que KaraFun montre d'abord, puis ceux
  // que le bar confirme. Rotation : dans KaraFun Stage ; dans KaraFun, qui ne l'a qu'avec Pro, si elle est activée.
  // Administrateur et invités : seulement si KaraFun signale un manque.
  const BASE_SETTINGS = ['options', 'rotation', 'pause', 'qr'];

  let host = null, dialog = null, S = null, mode = null, shown = '', busy = false, message = null;
  let helpKeys = [], helpApp = null, helpSystem = null, choice = {}, later = new Set(), seen = new Set(), welcome = null, invite = null, made = false, tables = '10', seats = '6';
  let closedSince = null, loadedAt = null, playedAt = null, lastScreen = '';
  // `told` : ce que KaraFun a dit de chaque réglage ; `away` : le bar est parti dans KaraFun.
  let told = {}, away = false;
  let launchChosen = false; // « Je lance chaque chanson » choisi ici : l'application ne distingue pas ce choix
  let icon = false; // gestes de l'icône montrés sur ce téléphone
  const guide = () => S.firstSteps || {};
  const app = () => (mode === 'help' ? helpApp : null) || guide().app || 'karafun';
  // Pas encore dit : l'ordinateur qui montre la page. Un iPad se présente comme un Mac.
  const guess = () => /\bMacintosh\b/.test(navigator.userAgent) && !host.onPhone ? 'mac' : 'windows';
  const system = () => (mode === 'help' ? helpSystem : guide().step === 'where' ? choice.system : null) || guide().system || guess();

  // ---------------------------------------------------------------- images
  // L'image à montrer, ou null : le texte suffit. `other` : prise sous Windows, montrée sur Mac.
  function shotOf(key) {
    const shot = SHOTS[key], own = shot[app()] ? app() : 'stage';
    if (!onMac()) return { own, alt: shot.alt, ...shot[own] };
    return app() === 'karafun' && shot.mac ? { own, ...shot.mac } : shot.menu ? null : { own, alt: shot.alt, ...shot[own], other: true };
  }
  function picture({ own, file, size: [w, h], marks, spot, alt, tall = 340 }, from) {
    // Une image haute garde la liste et les boutons à portée.
    const scale = Math.min(1.25, tall / h);
    const pct = (value, of) => `${(100 * value / of).toFixed(2)}%`;
    const zones = marks.map(([x, y, mw, mh], i) => `<span class="fs-mark" style="left:${pct(x, w)};top:${pct(y, h)};width:${pct(mw, w)};height:${pct(mh, h)}"><b>${from + i}</b></span>`).join('');
    return `<figure class="fs-shot">${spot ? `<span class="fs-window fs-${own}" aria-hidden="true"><i></i><em style="left:${spot[0]}%;top:${spot[1]}%;width:${spot[2]}%;height:${spot[3]}%"></em></span>` : ''}
      <span class="fs-picture" style="max-width:${Math.round(w * scale)}px"><img src="/guide/${file}.webp" width="${w}" height="${h}" alt="${esc(alt)}">${zones}</span></figure>`;
  }
  // Les étapes écrites portent les mêmes numéros que les zones entourées.
  function gesture(key) {
    const g = GESTURES[key], found = g.shots.map(shotOf).filter(Boolean);
    let from = 1;
    const shots = found.map(shot => { const html = picture(shot, from); from += shot.marks.length; return html; }).join('');
    const other = found.some(shot => shot.other) ? '<p class="small muted">Image prise sous Windows : sur Mac, l’aspect change un peu.</p>' : '';
    // À quoi sert le geste d'abord : sous l'image, personne ne le lit.
    return `${g.why ? `<p>${esc(g.why)}</p>` : ''}<ol class="fs-steps">${g.steps.map(step => `<li>${esc(typeof step === 'function' ? step(S) : step)}</li>`).join('')}</ol>${shots}${other}${mode === 'guide' ? `<p class="fs-system small muted">KaraFun sur ${onMac() ? 'un Mac' : 'un PC Windows'}. ${button('system', onMac() ? 'C’est un PC Windows' : 'C’est un Mac', { small: true, value: onMac() ? 'windows' : 'mac' })}</p>` : ''}`;
  }
  const appSwitch = () => `<div class="fs-apps" role="group" aria-label="KaraFun utilisé">${Object.entries(APPS).map(([key, name]) =>
    `<button type="button" class="btn small${app() === key ? ' on' : ''}" data-fs="app" data-value="${key}" aria-pressed="${app() === key}">${name}</button>`).join('')}</div>`;
  const systemSwitch = () => `<div class="fs-apps" role="group" aria-label="Ordinateur de KaraFun">${Object.entries(SYSTEMS).map(([key, name]) =>
    `<button type="button" class="btn small${system() === key ? ' on' : ''}" data-fs="system" data-value="${key}" aria-pressed="${system() === key}">${name}</button>`).join('')}</div>`;
  const outside = (link, look = '') => `<a class="btn${look}" href="${esc(link.url)}" target="_blank" rel="noreferrer">${esc(link.text)}</a>`;
  const button = (action, label, { primary = false, value = '', off = false, small = false } = {}) =>
    `<button type="button" class="btn${primary ? ' primary' : ''}${small ? ' small' : ''}" data-fs="${action}"${value ? ` data-value="${esc(value)}"` : ''}${off || busy ? ' disabled' : ''}>${esc(label)}</button>`;
  const tick = (done, label) => `<li class="${done ? 'done' : ''}"><span aria-hidden="true">${done ? '✓' : '○'}</span> ${esc(label)}<span class="sr-only">${done ? ' : fait' : ' : pas encore'}</span></li>`;
  const note = (text, kind = '') => text ? `<p class="fs-note ${kind}">${esc(text)}</p>` : '';

  // ---------------------------------------------------------------- écrans
  function whereScreen() {
    // Sur un téléphone, KaraFun est forcément sur un autre appareil : rien à demander.
    const place = host.onPhone ? 'other' : choice.place || guide().place, own = choice.app || guide().app;
    const radio = (name, value, picked, html) => `<label class="fs-choice"><input type="radio" name="fs-${name}" id="fs-${name}-${value}" value="${value}"${picked === value ? ' checked' : ''}> <span>${html}</span></label>`;
    return { title: 'Où est KaraFun ?', body: `
      ${host.onPhone ? '' : `<fieldset><legend>KaraFun est ouvert :</legend>${radio('place', 'here', place, 'sur cet ordinateur')}${radio('place', 'other', place, 'sur un autre ordinateur')}</fieldset>`}
      <fieldset><legend>${host.onPhone ? 'L’ordinateur de KaraFun est sous :' : place === 'other' ? 'L’autre ordinateur est sous :' : 'Cet ordinateur est sous :'}</legend>${systemSwitch()}</fieldset>
      <fieldset><legend>Il ressemble à :</legend><div class="fs-looks">${radio('app', 'karafun', own, `<img src="/guide/${onMac() ? 'mac-' : ''}fenetre.webp" width="228" height="290" alt="">KaraFun, <small>en rose</small>`)}${radio('app', 'stage', own, '<img src="/guide/stage-fenetre.webp" width="228" height="290" alt="">KaraFun Stage, <small>en bleu</small>')}</div></fieldset>
      <p class="small">Pas encore installé ? <a href="https://www.karafun.fr/" target="_blank" rel="noopener noreferrer">Site officiel de KaraFun</a></p>`,
    main: button('where', 'Continuer', { primary: true, off: !place || !own }) };
  }

  // L'état de la liaison, sans nouvel essai : la page du bar le reçoit déjà.
  function link() {
    const c = S.kf?.connection, phase = c?.phase;
    if (S.kf?.ready) return { ready: true };
    if (['discovering', 'opening', 'waiting-auth', 'waiting-name', 'waiting-data'].includes(phase)) return { pending: true, text: 'Connexion à KaraFun en cours…' };
    if (c?.alert) return { text: c.alert };
    if (c?.remoteOff && S.kfCode?.answered === false) return { text: 'Ce code ne répond pas. Vérifier les chiffres affichés par KaraFun, et que la Télécommande est allumée.' };
    if (c && phase !== 'idle') return { text: c.label };
    return {};
  }
  function remoteScreen() {
    const state = link(), elsewhere = host.onPhone || guide().place === 'other';
    if (state.ready) return { title: 'Allumer la Télécommande', body: note('✓ KaraFun est relié.', 'ok'), main: button('step', 'Continuer', { primary: true, value: 'settings' }) };
    return { title: 'Allumer la Télécommande', body: `<p>${elsewhere ? 'Sur l’ordinateur de KaraFun, dans' : 'Dans'} ${APPS[app()]} :</p>${gesture('remote')}
      <form id="fsCodeForm" class="fs-code"><label for="fsCode">Recopier le code ici</label>${note(message || state.text, state.pending ? '' : 'bad')}<div class="row"><input id="fsCode" type="text" inputmode="numeric" autocomplete="off" placeholder="123456" aria-describedby="fsStatus">
      <button class="btn primary"${busy || state.pending ? ' disabled' : ''}>${state.pending ? 'Connexion…' : 'Relier KaraFun'}</button></div></form>`, main: '' };
  }

  // Sous 900 px, la page du bar a des écrans ; au-delà, tout tient sur une page.
  const at = (tab, card) => window.matchMedia('(min-width: 900px)').matches ? `plus bas sur cette page, « ${card} »` : `écran « ${tab} », « ${card} »`;
  // Liaison coupée un instant : ce que KaraFun a déjà dit reste vrai.
  function heard(key) {
    const read = GESTURES[key].read?.(S) ?? null;
    if (S.kf?.ready) told[key] = read;
    return read ?? told[key] ?? null;
  }
  // Qui coche quoi : KaraFun montre le réglage, ou le bar le confirme ici.
  function settingState(key) {
    const read = heard(key), known = read ?? (['admin', 'guests'].includes(key) || null);
    if (known) return { done: true, text: 'vu dans KaraFun' };
    if (known === null && guide().checks?.[key]) return { done: true, text: 'confirmé ici' };
    if (later.has(key)) return { text: 'plus tard' };
    return { open: true, text: known === false ? 'à corriger' : 'à confirmer', wrong: known === false };
  }
  function settingKeys() {
    for (const key of ['admin', 'guests']) if (flagged(S, key)) seen.add(key);
    return [...BASE_SETTINGS.filter(key => !GESTURES[key].stageOnly || app() === 'stage' || heard(key) === false), ...seen];
  }
  function settingsScreen() {
    const keys = settingKeys(), states = Object.fromEntries(keys.map(k => [k, settingState(k)])), key = keys.find(k => states[k].open) || null;
    const list = `<ol class="fs-ticks fs-settings">${keys.map((k, i) => { const { done, open, text } = states[k];
      return `<li class="${done ? 'done' : k === key ? 'now' : ''}"${k === key ? ' aria-current="step"' : ''}><span aria-hidden="true">${done ? '✓' : i + 1}</span> <span>${esc(GESTURES[k].label)}</span> <span class="fs-state">${open && k !== key ? 'ensuite' : text}</span></li>`; }).join('')}</ol>`;
    if (!key) return { title: 'Régler KaraFun', body: `${note(keys.every(k => states[k].done) ? '✓ KaraFun est réglé.' : 'Le reste peut attendre : la page du bar le rappellera.', 'ok')}${list}`,
      main: button('step', 'Continuer', { primary: true, value: 'try' }) };
    // Le réglage d'avant, avec qui l'a coché : on voit qu'on a avancé.
    const { wrong } = states[key], { title, answer } = GESTURES[key], just = keys[keys.indexOf(key) - 1];
    const passed = just ? `<span class="fs-just${states[just].done ? ' ok' : ''}">${states[just].done ? '✓ ' : ''}${esc(GESTURES[just].label)} : ${states[just].text}</span>` : '';
    return { title, body: `<p class="fs-count"><b>Réglage ${keys.indexOf(key) + 1} sur ${keys.length}</b>${passed}</p>${gesture(key)}${list}`,
      main: `<p class="fs-ask">${wrong ? 'KaraFun dit que ce n’est pas encore bon. Cet écran avance tout seul dès que c’est fait.' : `KaraFun ne nous dit pas si ${answer} : <b>à confirmer ici.</b>`}</p>${
        wrong ? '' : button('check', `Oui, ${answer}`, { primary: true, value: key })}${button('later', 'Plus tard', { value: key })}` };
  }

  // Chansons permises par l'hébergeur toutes prises : rien ne partirait, l'écran
  // le dit avec son lien au lieu d'attendre.
  function songsPassed() {
    const { max, room, link } = S.songAllowance || {};
    if (room !== 0) return '';
    const message = max === 0 ? S.hosted?.message : null, next = link || message?.link;
    const said = message?.text || (max === 0 ? 'La file est gardée. Elle repart dès que la soirée est ouverte.' :
      `${max === 1 ? 'La chanson d’essai est passée.' : `Les ${max} chansons d’essai sont passées.`} La file est gardée, elle reprend dès que la soirée est ouverte.`);
    return `${note(said)}${next ? `<p>${outside(next, ' primary')}</p>` : ''}`;
  }
  function tryScreen() {
    const t = guide().trial, title = 'Essayer avec un téléphone', skip = button('step', 'Plus tard', { value: 'launch' });
    const passed = t?.started || t?.loaded ? '' : songsPassed();
    if (passed) return { title, body: passed, main: skip };
    if (!t) return { title, body: '<p>La table d’essai n’est plus là.</p>', main: button('step', 'Préparer l’essai', { primary: true, value: 'try' }) + skip };
    const ticks = `<ul class="fs-ticks" >${tick(t.arrived, 'Téléphone arrivé')}${tick(t.chosen, 'Chanson choisie')}${tick(t.started, 'Chanson lancée')}</ul>`;
    if (t.started) return { title, body: `${note('✓ Ça chante !', 'ok')}${ticks}<p>« Continuer » arrête cette chanson et retire la table d’essai.</p>`, main: button('step', 'Continuer', { primary: true, value: 'launch' }) };
    if (t.chosen) {
      loadedAt = t.loaded ? loadedAt || Date.now() : null;
      if (!loadedAt) playedAt = null;
      // KaraFun oublie une lecture demandée à l'instant où le titre arrive.
      const canPlay = !!loadedAt && Date.now() - loadedAt >= 1000 && !!S.kf?.ready;
      return { title, body: `${playedAt && Date.now() - playedAt >= 6000 ? note(`${APPS[app()]} n’a pas lancé la chanson. Toucher encore « Lecture ». Si rien ne part, fermer ${APPS[app()]}, puis le rouvrir.`, 'bad') : ''}${ticks}<p>${canPlay ? 'La chanson attend dans KaraFun. La lancer :' : S.settings?.auto === false ? `L’envoi automatique est coupé. Le remettre : ${at('Plus', 'KaraFun')}.` : 'La chanson part vers KaraFun…'}</p>`,
        main: button('play', '▶ Lecture', { primary: true, off: !canPlay }) + skip };
    }
    const access = S.hosted?.clientAccess;
    if (access && !access.open) {
      closedSince = closedSince || Date.now();
      const slow = Date.now() - closedSince >= 15000 && access.link;
      return { title, body: `${note('Accès du téléphone en cours d’ouverture…')}${slow ? `<p><a class="btn" href="${esc(access.link.url)}" rel="noreferrer">${esc(access.link.text)}</a></p>` : ''}${ticks}`, main: skip };
    }
    closedSince = null;
    const wifi = S.app?.mode !== 'server' && t.url.startsWith('http:') ? '<p class="small muted">Le téléphone doit être sur le même Wi-Fi que l’ordinateur.</p>' : '';
    return { title, body: t.arrived ? `<p>Sur le téléphone : écrire un prénom, toucher « + Chanson » (plus bas sur l’écran), puis choisir un titre.</p>${ticks}`
      : `<p>Ouvrir l’appareil photo ${host.onPhone ? 'd’un autre téléphone' : 'du téléphone'} et viser ce QR code.</p><img class="fs-qr" src="${esc(host.qr(t.table, t.url))}" alt="QR code de la table d’essai" width="240" height="240">${wifi}
        <p class="small">Pas ${host.onPhone ? 'd’autre ' : 'de '}téléphone ? <a href="${esc(t.url)}" target="_blank" rel="noopener noreferrer">Ouvrir la page des chanteurs ici</a></p>${ticks}`, main: skip };
  }

  // La lecture automatique est coupée à chaque nouvelle soirée : le bar apprend
  // ici à lancer, et son choix règle vraiment l'application, pour cette soirée.
  const automatic = () => !!(S.settings?.autoPlay || S.settings?.autoPlayHeld);
  const pauseBefore = () => S.settings?.playDelaySec ? `${S.settings.playDelaySec} seconde${S.settings.playDelaySec > 1 ? 's' : ''} après chaque chanson, la suivante part` : 'Chaque chanson part dès qu’elle est prête';
  function launchScreen() {
    const picked = automatic() ? 'auto' : launchChosen ? 'hand' : null;
    const card = (value, name, text) => `<label class="fs-choice"><input type="radio" name="fs-launch" id="fs-launch-${value}" value="${value}"${picked === value ? ' checked' : ''}> <span><b>${name}</b><br>${text}</span></label>`;
    return { title: 'Lancer la soirée', body: `${songsPassed()}<p>« Démarrer en pause » fait attendre KaraFun : c’est la file qui donne le départ, et le chanteur a le temps de monter sur scène.</p>${guide().checks?.pause ? '' : note('« Démarrer en pause » reste à cocher dans KaraFun : sans lui, KaraFun enchaîne sans attendre personne.', 'bad')}
      <fieldset><legend>Entre deux chansons :</legend>${card('auto', 'Ça s’enchaîne tout seul (conseillé)', `${pauseBefore()}. La première de la soirée aussi.`)}${card('hand', 'Je lance chaque chanson', 'Toucher « Lecture » quand le chanteur a le micro.')}</fieldset>
      <p>Ça se change à tout moment : ${at('Scène', 'Lecture automatique')}.</p>
      <p class="small muted">Ce choix vaut pour cette soirée. À la suivante, quand la première chanson attend, la page du bar affiche « Tout est prêt », avec le bouton et la case.</p>`,
    main: button('step', picked ? 'Continuer' : 'Plus tard', { primary: !!picked, value: 'phone' }) };
  }

  // --- la page du bar sur un téléphone : l'ordinateur montre comment l'ouvrir,
  // le téléphone comment en poser l'icône.
  const PHONE_TITLE = 'La page du bar sur un téléphone';
  function phoneAccess() {
    const { staffPhoneLink: link, backLink: home } = S.hosted || {};
    if (link) return `<p>Ouvrir la page du bar sur le téléphone :</p><p>${outside(link, ' primary')}</p>`;
    // L'hébergeur a sa propre connexion : le QR d'ici n'y suffit pas.
    if (home) return `<p>Sur le téléphone, ouvrir « ${esc(home.text)} », puis la page du bar :</p><p class="fs-address">${esc(home.url)}</p>`;
    const server = S.app?.mode === 'server';
    if (!server && !S.ips?.length) return note('L’ordinateur n’est relié à aucun réseau. Le connecter au Wi-Fi du bar, puis revenir ici.', 'bad');
    return `<p>Ouvrir l’appareil photo du téléphone et viser ce QR code.</p><img class="fs-qr" src="${esc(host.link('/qr/staff.svg'))}" alt="QR code privé de la page du bar" width="240" height="240">
      <p class="small"><b>À ne pas montrer aux clients :</b> il ouvre la page du bar. ${server ? 'Il marche en Wi-Fi et en 4G/5G.' : 'Le téléphone doit être sur le même Wi-Fi que l’ordinateur.'}</p>`;
  }
  // Comme homeScreenStep (client.html) : Safari, Chrome, Firefox et Edge posent
  // une icône sur iPhone ; Brave, d'autres et les pages ouvertes dans une
  // application, non.
  function iconWay() {
    const browser = String(navigator.userAgent || ''), inside = /\b(?:Instagram|FBAN|FBAV|FB_IAB|Snapchat|TikTok|musical_ly)\b|; wv\)/i.test(browser);
    if (/Android/.test(browser)) return inside ? 'browser' : 'android';
    return navigator.brave || inside || !/\bSafari\//.test(browser) || /\b(?:OPiOS|OPT|GSA|DuckDuckGo|Ddg)\//.test(browser) ? 'safari' : 'iphone';
  }
  const iconButton = () => icon || host.asApp ? '' : button('icon', 'Mettre l’icône', { primary: true });
  const SHARE = '<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3M8 7l4-4 4 4M8 10H5v11h14V10h-3"/></svg>';
  function iconSteps() {
    if (host.asApp) return note('✓ La page du bar a déjà son icône sur ce téléphone.', 'ok');
    if (!icon) return `<p>Avec une icône sur l’écran d’accueil, la page du bar s’ouvre d’un toucher, ce soir et les suivants.</p>`;
    const way = iconWay(), list = steps => `<p>Sur ce téléphone, dans le navigateur :</p><ol class="fs-steps">${steps.map(step => `<li>${step}</li>`).join('')}</ol>`;
    if (way === 'android') return list(['Toucher ⋮, le menu du navigateur.', 'Choisir « Ajouter à l’écran d’accueil », puis confirmer.', 'La prochaine fois, toucher cette icône.']);
    if (way === 'iphone') return list([`Toucher Partager ${SHARE}. Il se cache parfois dans le menu, à côté de l’adresse.`, 'Choisir « Sur l’écran d’accueil », plus bas dans la liste, puis « Ajouter ».', 'La prochaine fois, toucher cette icône.']);
    const address = `${location.origin}${location.pathname}${location.search}#telephone`;
    return `<p>${way === 'safari' ? 'Ce navigateur ne pose pas d’icône. Safari, oui.' : 'Cette application ne pose pas d’icône. Ouvrir la page dans Chrome : copier son adresse, puis la coller dans Chrome.'}</p>
      ${way === 'safari' ? `<p><a class="btn primary" href="x-safari-${esc(address)}">Continuer dans Safari</a></p><p class="small">Safari ne s’ouvre pas ? Copier l’adresse, puis la coller dans Safari.</p>` : ''}
      <div class="fs-code"><label for="fsAddress">Adresse privée, à ne donner à personne</label><div class="row"><input id="fsAddress" type="text" readonly value="${esc(address)}">${button('copy', 'Copier')}</div></div>`;
  }
  function phoneScreen() {
    const here = host.onPhone, seen = !!guide().phone, ready = here ? icon || host.asApp : seen;
    return { title: PHONE_TITLE, body: here ? iconSteps()
      : `<p>Plus pratique que l’ordinateur : la file, « Lecture » et les réglages, dans la main.</p>${seen ? `${note('✓ La page du bar est ouverte sur un téléphone.', 'ok')}<p>Ce téléphone montre comment garder la page à portée, avec une icône.</p>` : phoneAccess()}`,
    main: (here ? iconButton() : '') + button('step', ready ? 'Continuer' : 'Plus tard', { primary: ready, value: 'welcome' }) };
  }

  // La table 1 de l'installation, seule, ne compte pas : le bar n'a encore rien préparé.
  const tableCount = () => { const own = (S.tables || []).filter(table => table.id !== 'Comptoir'); return own.length === 1 && own[0].id === '1' && !made ? 0 : own.length; };
  // QR imprimés une seule fois ; une soirée sans suite n'en a pas (S.lastingQr absent).
  const lastingCount = () => S.lastingQr?.count || 0;
  const PANELS = {
    tables: () => {
      const lasting = lastingCount(), count = lasting || tableCount();
      return `${count ? `${note(`✓ ${count} table${count > 1 ? 's prêtes' : ' prête'}${lasting ? '' : ' pour ce soir'}.`, 'ok')}
        ${lasting ? '<p>Imprimer les QR une seule fois, et en coller un par table. Chaque soir, le premier client qui scanne ouvre sa table. La liste des tables se change sur la même page.</p>' : ''}
        <p><a class="btn${lasting ? ' primary' : ''}" href="${esc(host.link('/print'))}" target="_blank" rel="noopener">${lasting ? 'Imprimer les QR' : 'Voir et imprimer les QR'}</a></p>`
        : S.lastingQr && !S.lastingQr.error ? '<p>Un QR par table, imprimé une seule fois : il marche à chaque soirée.</p>' : ''}
      ${note(S.lastingQr?.error)}
      ${lasting ? '' : `<form id="fsTables" class="fs-code"><label for="fsCount">Nombre de tables, de 1 à 59</label><input id="fsCount" type="number" inputmode="numeric" min="1" max="59" required value="${esc(tables)}">
      <label for="fsSeats">Places par table, au plus</label><div class="row"><input id="fsSeats" type="number" inputmode="numeric" min="1" max="40" required value="${esc(seats)}"><button class="btn${count ? '' : ' primary'}"${busy ? ' disabled' : ''}>${S.lastingQr ? 'Préparer les QR' : 'Créer'}</button></div>
      ${S.lastingQr ? `<p class="small">Sans imprimante : ${button('tonight', 'Créer pour ce soir seulement')}</p>` : ''}</form>`}`;
    },
    solo: () => invite ? `<img class="fs-qr" src="${esc(invite)}" alt="QR code pour une personne seule" width="240" height="240"><p>Un QR par personne, à scanner dans les 30 minutes. Le suivant : ${at('Accueil', 'Personne seule : QR individuel')}.</p>`
      : `<p>Rien à préparer. À l’arrivée d’une personne seule, lui montrer son propre QR : ${at('Accueil', 'Personne seule : QR individuel')}.</p>${button('solo', 'Montrer un QR maintenant')}`,
    party: () => S.privateEvent?.enabled ? `<img class="fs-qr" src="${esc(host.link('/qr-evenement.svg'))}" alt="QR code de la soirée privée" width="240" height="240"><p><a class="btn" href="${esc(host.link('/print'))}" target="_blank" rel="noopener">Imprimer</a></p>`
      : `<p>Un seul QR pour tout le monde : anniversaire, soirée d’entreprise…</p>${button('party', 'Préparer le QR', { primary: true })}`,
  };
  function welcomeScreen() {
    const ready = { tables: lastingCount() > 0 || tableCount() > 0, solo: true, party: !!S.privateEvent?.enabled };
    // Au retour, ce qui est déjà prêt reste coché ; décoché à la main, il le reste.
    welcome = welcome || new Set(['tables', 'party'].filter(key => ready[key]));
    const cards = [['tables', 'Des tables'], ['solo', 'Des personnes seules'], ['party', 'Une soirée privée']].map(([key, label]) =>
      `<label class="fs-choice"><input type="checkbox" name="fs-welcome" id="fs-welcome-${key}" value="${key}"${welcome.has(key) ? ' checked' : ''}> <span>${label}</span></label>${welcome.has(key) ? `<div class="fs-panel">${PANELS[key]()}</div>` : ''}`).join('');
    const done = welcome.size > 0 && [...welcome].every(key => ready[key]);
    return { title: 'Accueillir les clients', body: `<fieldset><legend>Le bar accueille (plusieurs choix possibles) :</legend>${cards}</fieldset>
      <p class="small muted">${lastingCount() ? 'Les QR imprimés des tables restent. Les autres servent pour une soirée.' : 'Un QR montré à l’écran sert pour une soirée. Le lendemain, il en faut un nouveau.'}</p>`, main: button('step', done ? 'Continuer' : 'Plus tard', { primary: done, value: 'ready' }) };
  }
  // L'hébergeur ouvre l'accès des clients soirée par soirée : son lien d'abord.
  const eveningLink = () => S.hosted && !S.hosted.openUntil && S.hosted.clientAccess?.link || null;
  const readyScreen = () => ({ title: 'C’est prêt', body: `${eveningLink() ? note(`« ${eveningLink().text} » : à faire quand les clients arrivent. Pour préparer seulement, toucher « Terminer ».`) : ''}<p>Chaque soir :</p><ol class="fs-memo">
      <li>Ouvrir KaraFun. En haut de la page du bar, lire « KaraFun connecté ». Sinon, toucher « Reconnecter ».</li>
      <li>${lastingCount() ? 'Les clients scannent le QR de leur table. Personne seule : lui montrer son QR' : 'Montrer aux clients le QR de leur table'}, ${window.matchMedia('(min-width: 900px)').matches ? 'depuis cette page' : 'depuis l’écran « Accueil »'}.${lastingCount() || !S.lastingQr ? '' : ' Imprimés une seule fois (étape d’avant), les QR servent chaque soir.'}</li>
      <li>Quand la page affiche « Tout est prêt », toucher « Lecture » à chaque chanson, ou cocher « Lecture automatique » pour toute la soirée.${automatic() ? ' Pour cette soirée, elle est déjà cochée.' : ''}</li>
      <li>En cas de doute, ou pour ouvrir la page du bar sur un téléphone : ${at('Plus', 'Premiers pas')}.</li></ol>
      <p><a class="btn" href="/fiche-karafun${app() === 'stage' ? '-stage' : ''}.pdf" target="_blank" rel="noopener">Fiche ${APPS[app()]} à imprimer</a></p>
      <p class="small muted">Tous les réglages de ${APPS[app()]} sur une feuille. Elle reste dans « Plus ».</p>`,
  main: `${eveningLink() ? button('evening', eveningLink().text) : ''}${button('finish', 'Terminer', { primary: !eveningLink() })}` });
  const SCREENS = { where: whereScreen, remote: remoteScreen, settings: settingsScreen, try: tryScreen, launch: launchScreen, phone: phoneScreen, welcome: welcomeScreen, ready: readyScreen };

  function screen() {
    if (mode === 'help') {
      const stageOnly = helpKeys.every(key => GESTURES[key].shots.every(name => !SHOTS[name].karafun));
      return `<div class="fs-head"><div><h2 id="fsTitle" tabindex="-1">Où régler KaraFun</h2></div><button type="button" class="alert-close" data-fs="close" aria-label="Fermer">×</button></div>
        ${stageOnly ? '' : appSwitch()}${systemSwitch()}${helpKeys.map(key => `<section class="fs-help"><h3>${esc(GESTURES[key].title)}</h3>${gesture(key)}${GESTURES[key].read || !GESTURES[key].answer ? '' : `<p class="fs-ask">KaraFun ne nous dit pas si ${GESTURES[key].answer} : c’est à vérifier à l’œil.</p>`}</section>`).join('')}
        <div class="fs-foot">${button('close', 'Fermer', { primary: true })}</div>`;
    }
    // Hors du guide, depuis « Plus » ou au premier passage d'un téléphone.
    if (mode === 'phone') return `<div class="fs-head"><div><h2 id="fsTitle" tabindex="-1">${PHONE_TITLE}</h2></div><button type="button" class="alert-close" data-fs="close" aria-label="Fermer">×</button></div>
        ${note(message, 'bad')}${host.onPhone ? iconSteps() : phoneAccess()}
        <div class="fs-foot">${host.onPhone && iconButton() ? iconButton() + button('close', 'Plus tard') : button('close', 'Fermer', { primary: true })}</div>`;
    const step = STEPS.includes(guide().step) ? guide().step : 'where', index = STEPS.indexOf(step), { title, body, main } = SCREENS[step]();
    const lost = ['settings', 'try'].includes(step) && !S.kf?.ready;
    return `<div class="fs-head"><div><p class="eyebrow">Premiers pas, étape ${index + 1} sur ${STEPS.length}</p><h2 id="fsTitle" tabindex="-1">${esc(title)}</h2></div>
        <button type="button" class="alert-close" data-fs="close" aria-label="Fermer et reprendre plus tard" title="Fermer et reprendre plus tard">×</button></div>
      <div class="fs-progress" aria-hidden="true">${STEPS.map((_, i) => `<i class="${i <= index ? 'on' : ''}"></i>`).join('')}</div>
      ${lost ? `<div class="fs-note bad"><p>KaraFun n’est plus relié.</p>${button('step', 'Le relier', { small: true, value: 'remote' })}</div>` : ''}
      ${step !== 'remote' ? note(message, 'bad') : ''}${body}
      <div class="fs-foot">${main}</div>
      <div class="fs-side">${index ? button('step', 'Retour', { small: true, value: STEPS[index - 1] }) : ''}${step === 'ready' ? '' : button('finish', 'Passer le guide', { small: true })}</div>`;
  }

  // Redessiné seulement quand il change : la saisie, le focus et le défilement
  // restent. Un nouvel écran commence en haut, son titre annoncé.
  function draw() {
    if (!mode || !S) return;
    // Ponctuation française : jamais seule en début de ligne.
    const html = screen().replace(/« /g, '«\u00a0').replace(/ ([»:?!])/g, '\u00a0$1');
    if (html === shown) return;
    shown = html;
    const active = dialog.contains(document.activeElement) ? document.activeElement : null;
    const back = active?.id ? `#${active.id}` : active?.dataset?.fs ? `[data-fs="${active.dataset.fs}"][data-value="${active.dataset.value || ''}"], [data-fs="${active.dataset.fs}"]:not([data-value])` : null;
    const refusal = () => dialog.querySelector('#fsCodeForm .fs-note.bad')?.textContent || '', refused = refusal();
    const code = dialog.querySelector('#fsCode')?.value || '', top = dialog.scrollTop;
    dialog.innerHTML = `${html}<p id="fsStatus" class="sr-only" role="status"></p>`;
    if (code && dialog.querySelector('#fsCode')) dialog.querySelector('#fsCode').value = code;
    const title = dialog.querySelector('#fsTitle'), name = `${mode}:${guide().step}:${title.textContent}`;
    if (name !== lastScreen) {
      lastScreen = name;
      dialog.classList.remove('fs-back');
      dialog.scrollTop = 0;
      title.focus({ preventScroll: true });
    } else {
      dialog.scrollTop = top;
      (back && dialog.querySelector(back) || title).focus({ preventScroll: true });
      // Code refusé : la raison et le champ viennent sous les yeux, sans curseur ni clavier.
      if (refusal() && refusal() !== refused) dialog.querySelector('#fsCodeForm').scrollIntoView({ block: 'nearest' });
    }
    // Ce qui vient de changer, dit au lecteur d'écran.
    dialog.querySelector('#fsStatus').textContent = dialog.querySelector('.fs-note, .fs-just')?.textContent || '';
  }

  // Le bar est allé cocher dans KaraFun, puis revient : le bouton à toucher
  // s'éclaire (first-steps.css). Ni curseur, ni défilement. Fenêtres côte à
  // côte : la souris revient sur la page avant le premier clic.
  function comeBack() {
    if (away && mode === 'guide' && guide().step === 'settings' && dialog.querySelector('[data-fs="check"]')) dialog.classList.add('fs-back');
  }
  function watchReturn() {
    window.addEventListener('blur', () => { away = true; });
    window.addEventListener('focus', () => { comeBack(); away = false; });
    document.documentElement.addEventListener('mouseenter', comeBack);
    document.addEventListener('visibilitychange', () => { if (document.hidden) away = true; else comeBack(); });
  }

  // Une action à la fois : un bouton occupé ne se touche pas deux fois.
  async function run(work) {
    if (busy) return;
    busy = true; message = null; draw();
    try { const answer = await work(); if (answer?.ok === false) message = answer.message; await host.reload(); }
    catch (error) { message = error.message; }
    finally { busy = false; draw(); }
  }
  const act = body => host.post('/api/staff/first-steps', body);
  // Les tables du bar, pour de bon (leurs QR s'impriment une fois) ou pour ce soir.
  const createTables = tonight => run(() => tonight ? host.post('/api/staff/tables-create', { count: Number(tables), headcount: Number(seats) }).then(() => { made = true; })
    : host.post('/api/staff/lasting-qr', { count: Number(tables), places: Number(seats) }));
  const DO = {
    tonight: () => { if (dialog.querySelector('#fsTables').reportValidity()) createTables(true); },
    close: () => dialog.close(),
    app: value => { if (mode === 'help') { helpApp = Object.keys(APPS).find(key => key === value); draw(); } else run(() => act({ action: 'app', app: value })); },
    system: value => {
      const next = Object.keys(SYSTEMS).find(key => key === value);
      if (mode === 'help') helpSystem = next;
      else if (guide().step === 'where') choice.system = next;
      else { choice.system = null; run(() => act({ action: 'system', system: next })); return; }
      draw();
    },
    where: () => run(() => act({ action: 'where', place: choice.place || guide().place || 'other', app: choice.app || guide().app, system: system() })),
    step: value => run(() => act({ action: 'step', step: value })),
    check: value => run(() => act({ action: 'check', key: value })),
    later: value => { later.add(value); draw(); },
    play: () => run(async () => { await host.post('/api/staff/kf', { action: 'play' }); playedAt = Date.now(); }),
    // Le téléphone reçoit d'abord une adresse qui marche encore demain.
    icon: () => run(async () => { host.keepKey((await host.post('/api/staff/phone-keep', { known: host.phoneKey() })).key); icon = true; }),
    copy: () => host.copy(dialog.querySelector('#fsAddress')),
    solo: () => run(async () => { invite = (await host.post('/api/staff/solo-invite', { tableId: 'Comptoir' })).qr; }),
    party: () => run(() => host.post('/api/staff/private-event', { enabled: true })),
    evening: () => run(async () => { const { url } = eveningLink(); await act({ action: 'finish' }); window.location.assign(url); }),
    finish: () => run(async () => { await act({ action: 'finish' }); dialog.close(); }),
  };

  function setup(given) {
    host = given;
    if (dialog) return;
    dialog = host.dialog;
    dialog.addEventListener('click', event => {
      const target = event.target.closest?.('[data-fs]');
      if (target && !target.disabled) DO[target.dataset.fs]?.(target.dataset.value);
    });
    dialog.addEventListener('change', event => {
      const { name, value } = event.target;
      if (name === 'fs-place') choice.place = value;
      else if (name === 'fs-app') choice.app = value;
      else if (name === 'fs-launch') { launchChosen = true; run(() => host.post('/api/staff/settings', { autoPlay: value === 'auto' })); return; }
      else if (name === 'fs-welcome') { if (event.target.checked) welcome.add(value); else welcome.delete(value); }
      else return;
      draw();
    });
    dialog.addEventListener('input', event => { if (event.target.id === 'fsCount') tables = event.target.value; if (event.target.id === 'fsSeats') seats = event.target.value; });
    dialog.addEventListener('submit', event => {
      event.preventDefault();
      if (event.target.id === 'fsTables') { createTables(!S.lastingQr); return; }
      const code = dialog.querySelector('#fsCode').value.replace(/\D/g, '');
      if (!code) { message = 'Recopier d’abord les chiffres affichés par KaraFun.'; draw(); return; }
      if (!link().pending) run(() => host.post('/api/staff/connect', { code }));
    });
    dialog.addEventListener('close', () => { mode = null; });
    watchReturn();
  }

  window.FirstSteps = {
    // `keys` : l'aide de ces gestes ; sans eux, le guide à l'étape en cours.
    // `phone` : la page du bar sur un téléphone, hors du guide.
    async open(given, state, keys = null, phone = false) {
      setup(given);
      S = state; shown = ''; lastScreen = ''; message = null; told = {}; icon = false;
      if (keys) {
        helpKeys = keys.filter(key => GESTURES[key]);
        helpApp = guide().app || (keys.includes('rotation') || keys.includes('guests') ? 'stage' : null);
        helpSystem = null;
        mode = 'help';
      } else if (phone) {
        mode = 'phone';
      } else {
        choice = {}; later = new Set(); seen = new Set(); welcome = null; invite = null; closedSince = loadedAt = playedAt = null; launchChosen = false;
        try { await act({ action: 'open' }); await host.reload(); }
        catch (error) { message = error.message; }
        mode = 'guide';
      }
      host.show();
      draw();
    },
    update(state) { S = state; draw(); },
  };
})();
