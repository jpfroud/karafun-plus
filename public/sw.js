'use strict';
// Service worker de la page des chanteurs (plan du 8 novembre, B3, décision 2a) :
// sur Chrome Android, une notification ne s'affiche que par lui. Depuis le 25
// décembre 2026, il affiche aussi celles que le serveur envoie quand la page
// dort (lib/phone-alerts.js). Il n'écoute que `push` et `notificationclick`, et
// remplace aussitôt sa version précédente : ni fetch, ni caches, ni
// importScripts, ni message. Il ne touche donc à aucune requête. La page
// l'inscrit avec la portée /t/.
self.addEventListener('install', () => self.skipWaiting());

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

// Chaque message affiche une notification, même illisible : iPhone et Chrome
// retirent l'autorisation à un site qui n'en montre pas. Un iPhone récent
// (iOS 18.4) affiche celle-ci lui-même, sans passer par ici.
self.addEventListener('push', event => {
  let notice = null;
  try { notice = event.data.json().notification; } catch (_) { /* texte neutre ci-dessous */ }
  const { title, body, lang, tag, navigate, icon } = notice || {};
  let url = null;
  try { url = new URL(navigate).pathname; } catch (_) { /* sans adresse : rien à ouvrir */ }
  // Le logo du bar, pris sur ce serveur seulement ; sinon le micro.
  let logo = null;
  try { [logo] = /^\/bar-icon\/[a-f0-9]{16}-192\.png$/.exec(new URL(icon).pathname); } catch (_) { /* pas de logo */ }
  event.waitUntil(show(title || 'Karaoké', { body: body || 'Du nouveau sur ta page karaoké.',
    lang: lang || 'fr', tag: tag || 'karaoke', renotify: true, icon: logo || '/icon-192.png', badge: '/badge.png', data: { url } }));
});
// La dernière de chaque étiquette, en sonnant. Un navigateur qui ignore
// `renotify` (Firefox, Safari) la remplacerait sans bruit : l'ancienne est
// d'abord fermée.
async function show(title, options) {
  if (!('renotify' in Notification.prototype)) {
    for (const old of await self.registration.getNotifications({ tag: options.tag }).catch(() => [])) old.close();
  }
  return self.registration.showNotification(title, options);
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data;
  event.waitUntil(focusOrOpen(data && typeof data === 'object' ? data.url : null));
});
