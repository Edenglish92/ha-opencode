// Theme initial (clair/sombre/systeme + accent) applique dans le <head>,
// avant la feuille de style, pour eviter tout flash au chargement.
// Script classique sans dependance (CSP script-src 'self'). pwa.js partage
// cette logique (lecture, validation, table de couleurs) via AtelierThemeCore.
(function () {
  'use strict';

  var THEME_KEY = 'atelier-theme';
  var ACCENT_KEY = 'atelier-accent';
  var STYLE_KEY = 'atelier-style';
  var STYLE_DEFAULT = 'classic';
  var THEME_VALUES = { light: true, dark: true, system: true };
  var ACCENT_VALUES = { blue: true, violet: true, amber: true };
  var STYLE_VALUES = Object.freeze({
    classic: true,
    flat: true,
    '3d': true,
    glass: true,
    paper: true,
  });
  var THEME_COLORS = {
    light: { blue: '#2563eb', violet: '#6d28d9', amber: '#92400e' },
    dark: { blue: '#1e3a8a', violet: '#4c1d95', amber: '#78350f' },
  };
  var appliedStyle = STYLE_DEFAULT;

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

  function normalizeStyle(value) {
    return typeof value === 'string' &&
      Object.prototype.hasOwnProperty.call(STYLE_VALUES, value)
      ? value
      : STYLE_DEFAULT;
  }

  function applyStyle(style) {
    var normalized = normalizeStyle(style);
    var root = document.documentElement;
    if (root) {
      if (root.dataset) root.dataset.style = normalized;
      else root.setAttribute('data-style', normalized);
    }
    appliedStyle = normalized;
    return normalized;
  }

  function currentStyle() {
    return appliedStyle;
  }

  function setStyle(value) {
    if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(STYLE_VALUES, value)) {
      return null;
    }
    write(STYLE_KEY, value);
    return applyStyle(value);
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
  var style = normalizeStyle(read(STYLE_KEY));
  applyStyle(style);
  applyTheme(theme, accent, prefersDark());

  window.AtelierThemeCore = {
    THEME_KEY: THEME_KEY,
    ACCENT_KEY: ACCENT_KEY,
    STYLE_KEY: STYLE_KEY,
    STYLE_DEFAULT: STYLE_DEFAULT,
    THEME_VALUES: THEME_VALUES,
    ACCENT_VALUES: ACCENT_VALUES,
    STYLE_VALUES: STYLE_VALUES,
    THEME_COLORS: THEME_COLORS,
    read: read,
    write: write,
    normalizeTheme: normalizeTheme,
    normalizeAccent: normalizeAccent,
    normalizeStyle: normalizeStyle,
    prefersDark: prefersDark,
    resolveTheme: resolveTheme,
    applyTheme: applyTheme,
    applyStyle: applyStyle,
    currentStyle: currentStyle,
    setStyle: setStyle,
    styles: STYLE_VALUES,
    courant: currentStyle,
    apply: applyStyle,
    set: setStyle,
  };
})();
