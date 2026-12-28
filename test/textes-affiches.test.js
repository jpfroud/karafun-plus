'use strict';
// Un texte lu par un bar ou un chanteur dit ce que fait l'application et quand
// s'en servir : jamais une soirée passée, une date, ce que faisait une ancienne
// version, ni un mot de métier (demande du propriétaire du 28 décembre 2026).
// Lu ici : les fichiers livrés à un bar (livrable.json), sans leurs commentaires.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const MONTHS = 'janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre';
const REFUSED = [
  ['date', new RegExp(`(?<![\\p{L}\\d:])\\d{1,2}(?:er)? (?:${MONTHS})(?!\\p{L})`, 'iu')],
  ['date en anglais', /\b\d{1,2} (?:January|February|March|April|May|June|July|August|September|October|November|December)\b|\b(?:January|February|March|April|June|July|August|September|October|November|December) \d/],
  ['ancienne version', /(?<!fais )comme avant(?! l| de| la)|désormais|depuis la v|avant la v4\.0|\bas before\b|from now on/i],
  ['mot de métier', /indice de Jain|Jain index/i],
  // « La rotation » ne désigne que celle de KaraFun, que l'application demande de couper.
  ['rotation', /(?<!\p{L})(?:la|cette) rotation(?! des chanteurs)(?!\p{L})|rotation (?:équitable|inégale)|['"`(]Rotation :|\bthe rotation\b|équité/iu],
  ['récit', /des habitués ont attendu|soirées? (?:du|des) \d|essai local du|ce soir-là, l’application|n’est plus doublé|n'est donc plus doublé|modes par tours/i],
];
// Phrases utiles que ces règles toucheraient, une par une.
const ALLOWED = [
  ['GUIDE-BAR.md', '« Prochain karaoké : vendredi 8 janvier, 21 h »'], // ce que lisent les clients
  ['GUIDE-BAR.md', 'Soirée du vendredi 6 novembre archivée'], // bandeau cité
  ['GUIDE-BAR.md', 'Tant que la rotation est activée, KaraFun refuse'], // celle de KaraFun
  ['GUIDE-BAR.md', 'KaraFun change seulement d\'affichage, et la rotation reste activée'],
  ['public/first-steps.js', 'donc la rotation est coupée.'], // celle de KaraFun
];

// Commentaires ôtés ; les lignes gardent leur numéro.
const blank = text => text.replace(/[^\n]/g, ' ');
function shown(file) {
  let text = read(file);
  if (/\.(?:js|html)$/.test(file)) {
    text = text.replace(/<!--[\s\S]*?-->/g, blank).replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, blank)
      .replace(/^[ \t]*\/\/.*$/gm, blank).replace(/(?<=[\s;,{}()])\/\/ .*$/gm, blank).replace(/\/\* .*? \*\//g, blank);
  }
  for (const [where, sentence] of ALLOWED) if (where === file) text = text.replaceAll(sentence, '');
  return text;
}
function delivered() {
  const { commun, windows } = JSON.parse(read('livrable.json'));
  const pages = fs.readdirSync(path.join(root, 'public')).map(name => `public/${name}`);
  return [...commun, ...windows, ...pages].filter(file => /\.(?:js|html|md|txt|bat)$/.test(file) && !['fake-karafun.js'].includes(file));
}
const refusedIn = (text, rules = REFUSED) => rules.flatMap(([why, rule]) => {
  const found = rule.exec(text);
  return found ? [`${why} : « ${text.slice(Math.max(0, found.index - 50), found.index + 60).trim()} »`] : [];
});

test('textes affichés et documents du bar : ni récit, ni date, ni ancienne version, ni mot de métier', () => {
  const files = delivered();
  for (const needed of ['public/staff.html', 'public/client-i18n.js', 'server.js', 'evening-stats.js', 'GUIDE-BAR.md', 'lib/assist.js']) assert.ok(files.includes(needed), needed);
  const found = files.flatMap(file => shown(file).split('\n').flatMap((line, index) => refusedIn(line).map(text => `${file}:${index + 1} ${text}`)));
  assert.deepEqual(found, []);
});

test('les règles refusent les phrases retirées et laissent passer les autres', () => {
  for (const phrase of ['le 18 décembre 2026, des habitués ont attendu plus de 100 minutes', 'plusieurs personnes de sa table, comme avant.',
    'la rotation décide s’il passe avant', 'the rotation decides whether it plays before', 'Équité de la rotation', 'Indice de Jain sur les passages',
    'depuis la v4.4.0', 'L\'application signale désormais ce refus', 'Le 1er octobre, Mel']) assert.notDeepEqual(refusedIn(phrase), [], phrase);
  for (const phrase of ['Désactiver la rotation des chanteurs', 'La version précédente a été remise en place.', 'KaraFun reste déconnecté, comme avant le redémarrage',
    'Tu n’es plus dans la file', '5 marsouins', 'Les titres déjà choisis restent.']) assert.deepEqual(refusedIn(phrase), [], phrase);
});

test('phrases permises : chacune est encore dans son fichier', () => {
  for (const [file, sentence] of ALLOWED) assert.ok(read(file).includes(sentence), `${file} : ${sentence}`);
});

test('« Règles de la soirée » : trois phrases au plus sous un réglage', () => {
  const page = read('public/staff.html');
  const card = page.slice(page.indexOf('<section class="card rules-panel"'), page.indexOf('<section class="card access-panel"'));
  const helps = [...card.matchAll(/<(p|span) class="(?:small muted|hint)"[^>]*>([\s\S]*?)<\/\1>/g)].map(match => match[2].replace(/<[^>]+>/g, '').trim());
  assert.ok(helps.length >= 14, `${helps.length} aides`);
  const long = helps.filter(help => help.split(/(?<=[.?!])\s+(?=\p{Lu})/u).length > 3 || help.length > 330);
  assert.deepEqual(long, []);
});
