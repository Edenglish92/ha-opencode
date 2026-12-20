// Theme initial (clair/sombre/systeme + accent) applique dans le <head>,
// avant la feuille de style, pour eviter tout flash au chargement.
// Script classique sans dependance (CSP script-src 'self'). pwa.js partage
// cette logique (lecture, validation, table de couleurs) via AtelierThemeCore.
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

  function normalizeTheme(value) {
    return THEME_VALUES[value] ? value : 'system';
  }

  function normalizeAccent(value) {
    return ACCENT_VALUES[value] ? value : 'blue';
  }

  function prefersDark() {
    return (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    );
  }

  function resolveTheme(theme, dark) {
    if (theme === 'dark' || theme === 'light') return theme;
    return dark ? 'dark' : 'light';
  }

  function applyTheme(theme, accent, dark) {
    var root = document.documentElement;
    if (!root) return;
    var effective = resolveTheme(theme, dark);
    root.setAttribute('data-theme', effective);
    root.setAttribute('data-accent', accent);
    root.style.colorScheme = effective;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      var color = THEME_COLORS[effective] && THEME_COLORS[effective][accent];
      if (color) meta.setAttribute('content', color);
    }
  }

  var theme = normalizeTheme(read(THEME_KEY));
  var accent = normalizeAccent(read(ACCENT_KEY));
  applyTheme(theme, accent, prefersDark());

  window.AtelierThemeCore = {
    THEME_KEY: THEME_KEY,
    ACCENT_KEY: ACCENT_KEY,
    THEME_VALUES: THEME_VALUES,
    ACCENT_VALUES: ACCENT_VALUES,
    THEME_COLORS: THEME_COLORS,
    read: read,
    write: write,
    normalizeTheme: normalizeTheme,
    normalizeAccent: normalizeAccent,
    prefersDark: prefersDark,
    resolveTheme: resolveTheme,
    applyTheme: applyTheme,
  };
})();
