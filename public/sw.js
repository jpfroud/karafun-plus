'use strict';
// Service worker de la page des chanteurs (plan du 8 novembre, B3, décision 2a) :
// sur Chrome Android, une notification ne s'affiche que par lui. Il n'écoute
// que `notificationclick` : ni fetch, ni caches, ni importScripts, ni message.
// Il ne touche donc à aucune requête. La page l'inscrit avec la portée /t/.

// Chemin d'une page de table de la même origine, ou null : jugé sur l'origine
// et le chemin de l'adresse lue, jamais sur son texte.
function tablePath(address) {
  if (typeof address !== 'string') return null;
  let url;
  try { url = new URL(address, self.location.origin); } catch (_) { return null; }
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/t/')) return null;
  return url.pathname;
}

// Rend l'onglet de la même page (paramètres ignorés : invitation, reprise et
// événement sont des secrets d'un seul usage), sinon l'ouvre.
async function focusOrOpen(target) {
  const wanted = tablePath(target);
  if (!wanted) return undefined;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of windows) {
    if (tablePath(client.url) === wanted && typeof client.focus === 'function') return client.focus();
  }
  return self.clients.openWindow(new URL(wanted, self.location.origin).href);
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data;
  event.waitUntil(focusOrOpen(data && typeof data === 'object' ? data.url : null));
});
