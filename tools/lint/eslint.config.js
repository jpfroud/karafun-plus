'use strict';
// Analyse statique du dépôt : seulement ce qui cache un défaut (nom inconnu,
// variable morte, condition impossible), jamais le style. Les essais couvrent
// 95 % des lignes ; ce contrôle lit aussi les autres. Dans son propre dossier :
// le kit du bar et l'image n'embarquent que les dépendances de la racine.
//
//   npm ci --prefix tools/lint --ignore-scripts     une fois
//   npm run lint
const js = require('@eslint/js');
const globals = require('globals');
const html = require('eslint-plugin-html');

module.exports = [
  { ignores: ['**/node_modules/', '.claude/worktrees/', '.gstack/', 'coverage/', 'karaoke-bar/'] },
  js.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // Permis : « catch (_) » voulu, clé retirée par déstructuration.
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { caughtErrors: 'none', ignoreRestSiblings: true, argsIgnorePattern: '^_' }],
      // Les messages montrés au bar sont réécrits exprès, sans l'erreur d'origine.
      'preserve-caught-error': 'off',
      // Caractères de contrôle et invisibles : retirés des saisies par ces expressions.
      'no-control-regex': 'off',
      'no-misleading-character-class': 'off',
      // « let x = null; try { x = … } » : valeur de départ gardée, plus sûre à relire.
      'no-useless-assignment': 'off',
      // Au-delà du jeu recommandé : des erreurs que rien d'autre ne signale.
      'array-callback-return': 'error',
      'no-constructor-return': 'error',
      'no-self-compare': 'error',
      'no-template-curly-in-string': 'error',
      'no-unreachable-loop': 'error',
      // Sous Windows, un antivirus tient un instant les fichiers tout juste écrits.
      'no-restricted-syntax': ['error', { message: 'Effacer un dossier : ajouter maxRetries: 3, Windows peut le refuser un instant.',
        selector: "CallExpression[callee.property.name='rmSync'] > ObjectExpression:has(Property[key.name='recursive']):not(:has(Property[key.name='maxRetries']))" }],
    },
  },
  { files: ['**/*.js'], languageOptions: { sourceType: 'commonjs', globals: globals.node } },
  // Pages : leur script en ligne ; fichiers servis avec elles.
  { files: ['public/*.html'], plugins: { html }, languageOptions: { sourceType: 'script', globals: globals.browser } },
  { files: ['public/*.js'], languageOptions: { sourceType: 'script', globals: { ...globals.browser, ...globals.serviceworker, module: 'readonly' } } },
  { files: ['public/ecran.js', 'public/next-evening.js'], languageOptions: { ecmaVersion: 5 } }, // vieux navigateurs de téléviseur
  { files: ['public/staff.html'], languageOptions: { globals: { prepareLogo: 'readonly' } } }, // public/bar-logo.js
  { files: ['public/affiche.html'], languageOptions: { globals: { NextEvening: 'readonly' } } }, // public/next-evening.js
  // Essais et captures : une partie de leur code s'exécute dans la page, par Playwright.
  { files: ['test/**/*.js', 'tools/*.js'], languageOptions: { globals: globals.browser },
    rules: { 'no-irregular-whitespace': 'off', 'no-regex-spaces': 'off', 'no-template-curly-in-string': 'off' } }, // textes et scripts cités
];
