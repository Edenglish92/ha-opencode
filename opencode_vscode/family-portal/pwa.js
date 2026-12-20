// Theme (clair/sombre/systeme + accent) et enregistrement du service worker
// PWA sur toutes les pages du portail (CSP script-src 'self').
(function () {
  'use strict';

  var THEME_KEY = 'atelier-theme';
  var ACCENT_KEY = 'atelier-accent';
  var THEME_VALUES = { light: true, dark: true, system: true };
  var ACCENT_VALUES = { blue: true, violet: true, amber: true };
  var THEME_COLORS = {
    light: { blue: '#2563eb', violet: '#6d28d9', amber: '#92400e' },
    dark: { blue: '#1e3a8a', violet: '#4c1d95', amber: '#78350f' },
  };

  function read(key) {
    try {
      return window.localStorage.getItem(key) || '';
    } catch (e) {
      return '';
    }
  }

  function write(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (e) {
      // Stockage indisponible (navigation privee) : le choix reste en memoire.
    }
  }

  var theme = read(THEME_KEY);
  if (!THEME_VALUES[theme]) theme = 'system';
  var accent = read(ACCENT_KEY);
  if (!ACCENT_VALUES[accent]) accent = 'blue';

  var mediaQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;

  function effectiveTheme() {
    if (theme === 'dark' || theme === 'light') return theme;
    return mediaQuery && mediaQuery.matches ? 'dark' : 'light';
  }

  function syncControls() {
    var themeButtons = document.querySelectorAll('[data-theme-option]');
    for (var i = 0; i < themeButtons.length; i += 1) {
      var themeButton = themeButtons[i];
      themeButton.setAttribute(
        'aria-pressed',
        themeButton.getAttribute('data-theme-option') === theme ? 'true' : 'false',
      );
    }
    var accentButtons = document.querySelectorAll('[data-accent-option]');
    for (var j = 0; j < accentButtons.length; j += 1) {
      var accentButton = accentButtons[j];
      accentButton.setAttribute(
        'aria-pressed',
        accentButton.getAttribute('data-accent-option') === accent ? 'true' : 'false',
      );
    }
  }

  function applyTheme() {
    var root = document.documentElement;
    if (!root) return;
    var effective = effectiveTheme();
    root.setAttribute('data-theme', effective);
    root.setAttribute('data-accent', accent);
    root.style.colorScheme = effective;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      var color = THEME_COLORS[effective] && THEME_COLORS[effective][accent];
      if (color) meta.setAttribute('content', color);
    }
    syncControls();
  }

  function setTheme(value) {
    if (!THEME_VALUES[value]) return;
    theme = value;
    write(THEME_KEY, value);
    applyTheme();
  }

  function setAccent(value) {
    if (!ACCENT_VALUES[value]) return;
    accent = value;
    write(ACCENT_KEY, value);
    applyTheme();
  }

  function bindControls() {
    var themeButtons = document.querySelectorAll('[data-theme-option]');
    for (var i = 0; i < themeButtons.length; i += 1) {
      themeButtons[i].addEventListener('click', function (event) {
        var button = event.currentTarget;
        setTheme(button.getAttribute('data-theme-option'));
        var details = button.closest ? button.closest('details') : null;
        if (details) details.open = false;
      });
    }
    var accentButtons = document.querySelectorAll('[data-accent-option]');
    for (var j = 0; j < accentButtons.length; j += 1) {
      accentButtons[j].addEventListener('click', function (event) {
        var button = event.currentTarget;
        setAccent(button.getAttribute('data-accent-option'));
        var details = button.closest ? button.closest('details') : null;
        if (details) details.open = false;
      });
    }
    applyTheme();
  }

  applyTheme();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindControls);
  } else {
    bindControls();
  }
  if (mediaQuery) {
    var onChange = function () {
      if (theme === 'system') applyTheme();
    };
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', onChange);
    } else if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(onChange);
    }
  }

  window.AtelierTheme = {
    getTheme: function () {
      return theme;
    },
    getAccent: function () {
      return accent;
    },
    effectiveTheme: effectiveTheme,
    setTheme: setTheme,
    setAccent: setAccent,
  };

  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    });
  }
})();
