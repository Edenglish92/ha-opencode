// Menu de theme (clair/sombre/systeme + accent), ecoute de
// prefers-color-scheme et enregistrement du service worker. La logique de
// theme partagee (lecture, validation, table de couleurs) vit dans theme.js,
// charge dans le <head> avant app.css (CSP script-src 'self').
(function () {
  'use strict';

  var core = window.AtelierThemeCore;

  if (core) {
    var theme = core.normalizeTheme(core.read(core.THEME_KEY));
    var accent = core.normalizeAccent(core.read(core.ACCENT_KEY));

    var mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;

    function effectiveTheme() {
      return core.resolveTheme(theme, mediaQuery && mediaQuery.matches);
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
      core.applyTheme(theme, accent, mediaQuery && mediaQuery.matches);
      syncControls();
    }

    function setTheme(value) {
      if (!core.THEME_VALUES[value]) return;
      theme = value;
      core.write(core.THEME_KEY, value);
      applyTheme();
    }

    function setAccent(value) {
      if (!core.ACCENT_VALUES[value]) return;
      accent = value;
      core.write(core.ACCENT_KEY, value);
      applyTheme();
    }

    function restoreThemeMenuFocus(details) {
      if (!details || details.open) return;
      var active = document.activeElement;
      var summary = details.querySelector('summary');
      if (!summary) return;
      if (active === summary) return;
      if (active === document.body || (details.contains && active && details.contains(active))) {
        try {
          summary.focus();
        } catch (e) {
          // Restauration du focus non critique.
        }
      }
    }

    function closeThemeMenu(details) {
      if (!details) return;
      details.open = false;
      restoreThemeMenuFocus(details);
    }

    function bindControls() {
      var themeButtons = document.querySelectorAll('[data-theme-option]');
      for (var i = 0; i < themeButtons.length; i += 1) {
        themeButtons[i].addEventListener('click', function (event) {
          var button = event.currentTarget;
          setTheme(button.getAttribute('data-theme-option'));
          var details = button.closest ? button.closest('details') : null;
          closeThemeMenu(details);
        });
      }
      var accentButtons = document.querySelectorAll('[data-accent-option]');
      for (var j = 0; j < accentButtons.length; j += 1) {
        accentButtons[j].addEventListener('click', function (event) {
          var button = event.currentTarget;
          setAccent(button.getAttribute('data-accent-option'));
          var details = button.closest ? button.closest('details') : null;
          closeThemeMenu(details);
        });
      }
      var menus = document.querySelectorAll('details.theme-menu');
      for (var k = 0; k < menus.length; k += 1) {
        menus[k].addEventListener('keydown', function (event) {
          if (event.key !== 'Escape') return;
          var details = event.currentTarget;
          if (!details.open) return;
          event.preventDefault();
          closeThemeMenu(details);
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
  }

  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    });
  }
})();
