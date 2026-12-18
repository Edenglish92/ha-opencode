// Enregistrement du service worker PWA sur toutes les pages du portail
// (CSP script-src 'self'). Aucune autre logique ici.
(function () {
  'use strict';

  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    });
  }
})();
