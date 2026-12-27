// Minimal offline cache for the installed app (GitHub Pages only).
const C = 'slab-v16';
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => Promise.allSettled(['./', './index.html', './engine.js', './data.js', './private.js', './insights.js', './card-indexes.js', './indexes.json', './offer.js', './visitor.js', './accuracy.js', './manifest.webmanifest', './icon-192.png'].map(u => c.add(u))))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k))))));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (e.request.url.includes('ebay-asks')) return; // eBay listings must not be kept once stale
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); if (r.ok) caches.open(C).then(c => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});
