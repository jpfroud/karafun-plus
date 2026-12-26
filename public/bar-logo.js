'use strict';
// Logo du bar, préparé sur la page du bar avant son envoi : marges retirées,
// fond uni qui le garde lisible sur la page sombre des chanteurs comme sur le
// papier, taille réduite. L'image est redessinée : rien du fichier d'origine
// (position d'une photo, script d'un SVG) n'arrive au serveur ni aux clients.
(function (scope) {
  const WIDTH = 480, HEIGHT = 144; // quatre fois sa taille dans l'en-tête
  const WORK = 1000;
  const TONES = { light: '#ffffff', dark: '#0f0d1a' }; // dark : le fond des pages (--bg)
  const luma = (data, i) => (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;

  // Cadre utile d'une image (pixels RGBA) et fond à lui donner. Coins
  // transparents : `tone`, clair ou sombre selon le dessin. Coins d'une même
  // couleur : ce fond, gardé. Sinon, une photo : rien n'est retiré. `reach` : du
  // centre du cadre au point du dessin le plus loin, pour les icônes rondes.
  function logoFrame(data, width, height) {
    const corners = [0, width - 1, (height - 1) * width, height * width - 1].map(pixel => pixel * 4);
    const clear = corners.some(i => data[i + 3] < 128);
    const differs = i => [0, 1, 2].reduce((sum, channel) => sum + Math.abs(data[i + channel] - data[channel]), 0) > 48;
    if (!clear && corners.some(differs)) return { x: 0, y: 0, width, height, reach: Math.hypot(width, height) / 2, tone: null, color: null };
    const drawn = i => clear ? data[i + 3] >= 32 : differs(i);
    let left = width, right = -1, top = height, bottom = -1, light = 0, count = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!drawn(i)) continue;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = y;
      light += luma(data, i); count++;
    }
    if (!count) return null;
    let reach = 0;
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      if (drawn((y * width + x) * 4)) reach = Math.max(reach, Math.hypot(Math.abs(x - (left + right) / 2) + 0.5, Math.abs(y - (top + bottom) / 2) + 0.5));
    }
    return { x: left, y: top, width: right - left + 1, height: bottom - top + 1, reach,
      tone: !clear ? null : light / count < 0.47 ? 'light' : 'dark',
      color: clear ? null : `rgb(${data[0]}, ${data[1]}, ${data[2]})` };
  }

  // Icônes de l'écran d'accueil, en parts du côté : `side`, largeur et hauteur du
  // dessin au plus ; `reach`, son point le plus loin du centre. L'iPhone arrondit
  // les coins ; Android peut tailler un rond de 0,4 (zone sûre des « maskable »).
  const ICONS = { 180: { side: 0.84, reach: 0.56 }, 192: { side: 0.8, reach: 0.4 }, 512: { side: 0.8, reach: 0.4 } };
  function iconBox(frame, size) {
    const { side, reach } = ICONS[size];
    const fit = size * Math.min(side / frame.width, side / frame.height, reach / frame.reach);
    return { x: (size - frame.width * fit) / 2, y: (size - frame.height * fit) / 2, width: frame.width * fit, height: frame.height * fit };
  }

  const unreadable = () => new Error('Image illisible : choisis un fichier PNG, JPEG, WebP ou SVG.');
  async function loadImage(file) {
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(unreadable());
      reader.readAsDataURL(file);
    });
    const image = new Image();
    image.src = url;
    try { await image.decode(); } catch (_) { throw unreadable(); }
    if (!image.naturalWidth || !image.naturalHeight) throw unreadable();
    return image;
  }
  function canvasOf(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    return canvas;
  }

  // Rend { tone, image(tone), icons(tone) } : le fond proposé (null : l'image a
  // déjà le sien), l'image à envoyer pour un fond donné, et ses icônes en PNG.
  async function prepareLogo(file) {
    if (file.size > 20 * 1024 * 1024) throw new Error('Image trop lourde : 20 Mo au plus.');
    const source = await loadImage(file);
    const largest = Math.max(source.naturalWidth, source.naturalHeight);
    const scale = file.type === 'image/svg+xml' ? WORK / largest : Math.min(1, WORK / largest);
    const work = canvasOf(source.naturalWidth * scale, source.naturalHeight * scale);
    const pen = work.getContext('2d', { willReadFrequently: true });
    pen.drawImage(source, 0, 0, work.width, work.height);
    const frame = logoFrame(pen.getImageData(0, 0, work.width, work.height).data, work.width, work.height);
    if (!frame) throw new Error('Cette image est vide : choisis-en une autre.');
    const icon = (size, tone) => {
      const canvas = canvasOf(size, size), out = canvas.getContext('2d'), box = iconBox(frame, size);
      out.imageSmoothingQuality = 'high';
      out.fillStyle = tone ? TONES[tone] : frame.color || TONES.dark;
      out.fillRect(0, 0, size, size);
      out.drawImage(work, frame.x, frame.y, frame.width, frame.height, box.x, box.y, box.width, box.height);
      return canvas.toDataURL('image/png');
    };
    return { tone: frame.tone, icons: (tone = frame.tone) => Object.fromEntries(Object.keys(ICONS).map(size => [size, icon(Number(size), tone)])), image(tone = frame.tone) {
      const color = tone ? TONES[tone] : frame.color;
      const margin = color ? 0.12 : 0;
      const fit = Math.min(1, WIDTH / (frame.width + 2 * margin * frame.height), HEIGHT / (frame.height * (1 + 2 * margin)));
      const pad = Math.round(frame.height * margin * fit);
      const canvas = canvasOf(frame.width * fit + 2 * pad, frame.height * fit + 2 * pad);
      const out = canvas.getContext('2d');
      out.imageSmoothingQuality = 'high';
      // Une photo peut avoir des trous : le fond des pages les remplit.
      out.fillStyle = color || TONES.dark;
      out.fillRect(0, 0, canvas.width, canvas.height);
      out.drawImage(work, frame.x, frame.y, frame.width, frame.height, pad, pad, canvas.width - 2 * pad, canvas.height - 2 * pad);
      // Safari n'écrit pas de WebP : il rend un PNG, trop lourd pour une photo.
      const webp = canvas.toDataURL('image/webp', 0.92);
      return webp.length <= 200000 ? webp : canvas.toDataURL('image/jpeg', 0.9);
    } };
  }

  if (typeof module === 'object') module.exports = { logoFrame, iconBox };
  else scope.prepareLogo = prepareLogo;
})(typeof window === 'object' ? window : null);
