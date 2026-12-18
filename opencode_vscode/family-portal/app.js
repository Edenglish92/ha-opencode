// Client des pages du portail famille (CSP script-src 'self').
// Aucune injection HTML : tout est rendu avec createElement/textContent.
(function () {
  'use strict';

  function formatSize(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return bytes + ' o';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace('.', ',') + ' Ko';
    return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' Mo';
  }

  function formatDate(value) {
    var date = new Date(value);
    if (isNaN(date.getTime())) return '';
    try {
      return date.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
    } catch (e) {
      return date.toISOString();
    }
  }

  function iconFor(file) {
    var type = file && typeof file.type === 'string' ? file.type : '';
    var name = file && typeof file.name === 'string' ? file.name.toLowerCase() : '';
    if (type === 'image/png' || /\.png$/.test(name)) return '🖼';
    if (type === 'image/svg+xml' || /\.svg$/.test(name)) return '◆';
    if (type === 'text/html' || /\.html$/.test(name)) return '🌐';
    if (/\.pptx$/.test(name)) return '📊';
    return '📄';
  }

  function renderGallery(files, filesUrl, listEl) {
    listEl.replaceChildren();
    files.forEach(function (file) {
      if (!file || typeof file.name !== 'string') return;
      var name = file.name;
      var item = document.createElement('li');
      item.className = 'file';

      var head = document.createElement('div');
      head.className = 'file-head';
      var icon = document.createElement('span');
      icon.className = 'file-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = iconFor(file);
      var link = document.createElement('a');
      link.className = 'file-name';
      link.href = filesUrl + '/' + encodeURIComponent(name);
      link.setAttribute('download', name);
      link.textContent = name;
      head.appendChild(icon);
      head.appendChild(link);

      var meta = document.createElement('div');
      meta.className = 'file-meta';
      meta.textContent = formatSize(file.size) + ' · ' + formatDate(file.modified || file.date);

      item.appendChild(head);
      item.appendChild(meta);

      if (file.type === 'image/png' || /\.png$/i.test(name)) {
        var img = document.createElement('img');
        img.className = 'file-preview';
        img.src = filesUrl + '/' + encodeURIComponent(name);
        img.alt = 'Aperçu de ' + name;
        img.loading = 'lazy';
        item.appendChild(img);
      }
      listEl.appendChild(item);
    });
  }

  function initGallery() {
    var gallery = document.getElementById('gallery');
    if (!gallery) return;
    var listEl = document.getElementById('gallery-list');
    var statusEl = document.getElementById('gallery-status');
    var errorEl = document.getElementById('gallery-error');
    if (!listEl) return;
    var filesUrl = gallery.getAttribute('data-files-url') || '/api/me/files';
    fetch(filesUrl, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(function (response) {
        if (response.status === 401) {
          window.location.href = '/login';
          throw new Error('auth');
        }
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      })
      .then(function (data) {
        var files = data && Array.isArray(data.files) ? data.files : [];
        renderGallery(files, filesUrl, listEl);
        if (statusEl) {
          statusEl.textContent =
            files.length === 0
              ? 'Aucun fichier.'
              : files.length + (files.length > 1 ? ' fichiers.' : ' fichier.');
        }
      })
      .catch(function (err) {
        if (statusEl) statusEl.textContent = '';
        if (errorEl && err && err.message !== 'auth') {
          errorEl.textContent = 'Impossible de charger la galerie.';
        }
      });
  }

  function initChat() {
    var chat = document.getElementById('chat');
    if (!chat) return;
    var messagesEl = document.getElementById('messages');
    var statusEl = document.getElementById('status');
    var errorEl = document.getElementById('error');
    var form = document.getElementById('chat-form');
    var input = document.getElementById('text');
    var submitBtn = form ? form.querySelector('button[type="submit"]') : null;
    var meta = document.querySelector('meta[name="csrf-token"]');
    var csrf = chat.getAttribute('data-csrf') || (meta ? meta.getAttribute('content') : '') || '';
    var stateUrl = chat.getAttribute('data-state-url') || '/api/me/state';
    var messagesUrl = chat.getAttribute('data-messages-url') || '/api/me/messages';
    var lastMessages = null;
    var lastBusy = null;
    var polling = false;
    var timer = null;

    function renderMessages(messages) {
      var copy = JSON.stringify(messages || []);
      if (copy === lastMessages) return;
      lastMessages = copy;
      messagesEl.replaceChildren();
      (messages || []).forEach(function (msg) {
        var article = document.createElement('article');
        var role = msg && msg.role === 'assistant' ? 'assistant' : 'user';
        article.className = 'msg msg-' + role;
        var label = document.createElement('span');
        label.className = 'role';
        label.textContent = role === 'assistant' ? 'Atelier' : 'Vous';
        var text = document.createElement('div');
        text.className = 'text';
        text.textContent = msg && typeof msg.text === 'string' ? msg.text : '';
        article.appendChild(label);
        article.appendChild(text);
        messagesEl.appendChild(article);
      });
      if (!messages || messages.length === 0) {
        var empty = document.createElement('p');
        empty.className = 'empty';
        empty.textContent = 'Aucun message.';
        messagesEl.appendChild(empty);
      }
    }

    function renderState(data) {
      renderMessages(data.messages);
      var busy = Boolean(data.busy);
      if (statusEl) {
        statusEl.textContent = busy ? "L'agent travaille encore…" : 'Prêt.';
      }
      if (errorEl) {
        errorEl.textContent = data.lastError ? String(data.lastError) : '';
      }
      if (submitBtn) submitBtn.disabled = busy;
      lastBusy = busy;
    }

    function schedule(delay) {
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, delay);
    }

    function poll() {
      if (polling) return;
      polling = true;
      fetch(stateUrl, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (response) {
          if (response.status === 401) {
            window.location.href = '/login';
            throw new Error('auth');
          }
          if (!response.ok) throw new Error('state HTTP ' + response.status);
          return response.json();
        })
        .then(function (data) {
          renderState(data);
          schedule(data.busy ? 1200 : 3000);
        })
        .catch(function () {
          schedule(4000);
        })
        .finally(function () {
          polling = false;
        });
    }

    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        if (!input) return;
        var text = input.value;
        if (!text || text.trim().length === 0) return;
        if (submitBtn) submitBtn.disabled = true;
        if (errorEl) errorEl.textContent = '';
        fetch(messagesUrl, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf,
            Accept: 'application/json',
          },
          body: JSON.stringify({ text: text }),
        })
          .then(function (response) {
            if (response.status === 401) {
              window.location.href = '/login';
              throw new Error('auth');
            }
            return response.json().then(function (data) {
              if (!response.ok) {
                throw new Error((data && data.error) || 'Envoi impossible.');
              }
              return data;
            });
          })
          .then(function () {
            input.value = '';
            poll();
          })
          .catch(function (err) {
            if (errorEl && err && err.message !== 'auth') {
              errorEl.textContent = err.message;
            }
            if (submitBtn) submitBtn.disabled = Boolean(lastBusy);
          });
      });
    }

    poll();
  }

  initChat();
  initGallery();
})();
