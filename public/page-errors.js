'use strict';
// Erreurs de la page, pour l'hébergeur (docs/MODE-HEBERGE.md, « Les pépins ») :
// chargé en mode hébergé seulement. La sorte d'erreur, le fichier et la ligne ;
// jamais son texte, ni l'adresse de la page, qui porte le secret de la table.
(() => {
  const page = document.currentScript.dataset.page;
  const html = page === 'bar' ? 'staff.html' : 'client.html';
  const seen = new Set();
  const fileOf = address => {
    let url;
    try { url = new URL(address, location.href); } catch (_) { return null; }
    if (url.origin !== location.origin) return null;
    return url.pathname === location.pathname ? html : url.pathname.slice(1);
  };
  function tell(error, address, line) {
    const file = fileOf(address), kind = error && typeof error.name === 'string' ? error.name : 'Error';
    const key = `${kind}|${file}|${line}`;
    if (!file || !(line > 0) || seen.has(key) || seen.size >= 5) return;
    seen.add(key);
    fetch('/api/page-error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ page, kind, file, line }) }).catch(() => {});
  }
  addEventListener('error', event => { if (event.filename) tell(event.error, event.filename, event.lineno); });
  addEventListener('unhandledrejection', event => {
    const error = event.reason;
    // Réseau coupé ou page quittée : pas une erreur du programme.
    if (!error || typeof error.stack !== 'string' || /fetch|network|load failed|abort/i.test(`${error.name} ${error.message}`)) return;
    const place = /(https?:\/\/[^\s()]+?):(\d+):\d+/.exec(error.stack);
    if (place) tell(error, place[1], Number(place[2]));
  });
})();
