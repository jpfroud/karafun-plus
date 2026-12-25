'use strict';
// Texte des boutons roses et du repère « En cours » : 4,5:1 au moins (DESIGN.md).
// En blanc, il n'avait que 3,0:1, difficile à lire dans un bar sombre ; le gérant
// a choisi le texte sombre le 25 décembre 2026. Mesuré dans un vrai navigateur :
// la règle d'un seul bouton (« Rejoindre la Battle ») peut imposer sa couleur.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { loadPlaywright, skipped } = require('./playwright-browser');

const pages = path.join(__dirname, '..', 'public');
const ORIGIN = 'http://karaoke.test';
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };

const chromium = loadPlaywright();
if (!chromium) skipped('Contraste des boutons principaux');
else test('boutons principaux et « En cours » : texte lisible sur le rose, chez les chanteurs et au bar', async () => {
  const browser = await chromium.launch();
  try {
    // Les boutons écrits dans la page, même cachés : au moins cinq chez les chanteurs, quinze au bar.
    for (const [who, url, main, least] of [['chanteurs', '/t/1/secret', 'client.html', 5], ['bar', '/staff', 'staff.html', 15]]) {
      const page = await browser.newPage();
      await page.route(`${ORIGIN}/**`, route => {
        const { pathname } = new URL(route.request().url());
        const name = pathname === url ? main : path.basename(pathname), type = TYPES[path.extname(name)];
        return type ? route.fulfill({ contentType: `${type}; charset=utf-8`, body: fs.readFileSync(path.join(pages, name)) }) : route.fulfill({ json: {} });
      });
      await page.goto(ORIGIN + url);
      const measures = await page.evaluate(() => {
        document.body.insertAdjacentHTML('beforeend', '<span class="badge live">En cours</span>');
        const light = color => color.match(/[\d.]+/g).slice(0, 3).map(v => v / 255)
          .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        return [...document.querySelectorAll('.btn.primary, .badge.live')].map(node => {
          const style = getComputedStyle(node);
          const [high, low] = [light(style.color), light(style.backgroundColor)].sort((a, b) => b - a);
          return { text: node.textContent.trim(), ratio: Number(((high + 0.05) / (low + 0.05)).toFixed(2)) };
        });
      });
      assert.ok(measures.length > least, `page ${who} : ${measures.length} textes mesurés seulement`);
      assert.deepEqual(measures.filter(row => row.ratio < 4.5), [], `page ${who} : sous 4,5:1`);
      await page.close();
    }
  } finally { await browser.close(); }
});
