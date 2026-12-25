'use strict';
// La mise en forme de .editorconfig et les fins de ligne de .gitattributes sont
// vraies partout : une modification ne montre que son fond, jamais des espaces.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
const listed = git('ls-files', '-z');
const files = listed.status === 0 ? listed.stdout.split('\0').filter(file => file && fs.existsSync(path.join(root, file))) : null;
const skip = files ? false : 'dépôt git absent';

test('textes : UTF-8 sans BOM, une fin de ligne à la fin, ni espace en trop ni tabulation', { skip }, () => {
  const wrong = [];
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(root, file));
    if (bytes.includes(0)) continue; // image
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).replace(/\r\n/g, '\n'); }
    catch (_) { wrong.push(`${file} : pas en UTF-8`); continue; }
    if (text.startsWith('\uFEFF')) wrong.push(`${file} : BOM au début`);
    if (text && !/[^\n]\n$/.test(text)) wrong.push(`${file} : une seule fin de ligne attendue à la fin`);
    text.split('\n').forEach((line, index) => {
      if (/[ \t]$/.test(line)) wrong.push(`${file}:${index + 1} : espace en fin de ligne`);
      if (/^ *\t/.test(line) && path.basename(file) !== 'Caddyfile') wrong.push(`${file}:${index + 1} : tabulation`);
    });
  }
  assert.deepEqual(wrong, []);
});

test('fins de ligne : LF dans Git, CRLF sur le disque pour ce que Windows lance', { skip }, () => {
  const stored = git('ls-files', '--eol').stdout.trim().split('\n');
  assert.deepEqual(stored.filter(line => /^i\/(?:crlf|mixed)/.test(line)), [], 'rangés en CRLF dans Git : git add --renormalize .');
  const windows = files.filter(file => /\.(?:bat|ps1)$/.test(file));
  assert.ok(windows.length >= 8, `${windows.length} scripts Windows seulement`);
  assert.deepEqual(git('check-attr', 'eol', '--', ...windows).stdout.trim().split('\n'), windows.map(file => `${file}: eol: crlf`));
});
