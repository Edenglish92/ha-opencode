// Client des pages du portail famille (CSP script-src 'self').
// Aucune injection HTML : tout est rendu avec createElement/textContent.
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';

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

  function formatTime(value) {
    var date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return '';
    try {
      return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return date.toISOString().slice(11, 16);
    }
  }

  function isRasterName(name) {
    return /\.(png|jpe?g|webp|gif)$/i.test(String(name || ''));
  }

  function isRasterFile(file) {
    var type = file && typeof file.type === 'string' ? file.type : '';
    var name = file && typeof file.name === 'string' ? file.name : '';
    return (
      /^image\/(png|jpeg|webp|gif)$/.test(type) ||
      /\.(png|jpe?g|webp|gif)$/i.test(name)
    );
  }

  function iconFor(file) {
    var type = file && typeof file.type === 'string' ? file.type : '';
    var name = file && typeof file.name === 'string' ? file.name.toLowerCase() : '';
    if (/^image\/(png|jpeg|webp|gif)$/.test(type) || /\.(png|jpe?g|webp|gif)$/.test(name)) {
      return '🖼';
    }
    if (type === 'image/svg+xml' || /\.svg$/.test(name)) return '◆';
    if (type === 'text/html' || /\.html$/.test(name)) return '🌐';
    if (/\.pptx$/.test(name)) return '📊';
    return '📄';
  }

  var ICONS = {
    menu: [{ tag: 'path', attrs: { d: 'M3 6h18M3 12h18M3 18h18' } }],
    close: [{ tag: 'path', attrs: { d: 'M6 6l12 12M18 6L6 18' } }],
    plus: [{ tag: 'path', attrs: { d: 'M12 5v14M5 12h14' } }],
    pencil: [
      { tag: 'path', attrs: { d: 'M4 20h4l10-10-4-4L4 16v4z' } },
      { tag: 'path', attrs: { d: 'M13.5 6.5l4 4' } },
    ],
    trash: [
      { tag: 'path', attrs: { d: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14' } },
      { tag: 'path', attrs: { d: 'M10 11v6M14 11v6' } },
    ],
    paperclip: [
      {
        tag: 'path',
        attrs: {
          d: 'M21.4 11l-9.2 9.2a6 6 0 01-8.5-8.5l9.2-9.2a4 4 0 015.7 5.7l-9.2 9.2a2 2 0 01-2.8-2.8l8.5-8.5',
        },
      },
    ],
    send: [
      { tag: 'path', attrs: { d: 'M22 2L11 13' } },
      { tag: 'path', attrs: { d: 'M22 2l-7 20-4-9-9-4 20-7z' } },
    ],
    copy: [
      { tag: 'rect', attrs: { x: '9', y: '9', width: '11', height: '11', rx: '2' } },
      {
        tag: 'path',
        attrs: { d: 'M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1' },
      },
    ],
    message: [
      {
        tag: 'path',
        attrs: { d: 'M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z' },
      },
    ],
  };

  function svgIcon(name, size) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    var px = String(size || 18);
    svg.setAttribute('class', 'icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', px);
    svg.setAttribute('height', px);
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var defs = ICONS[name] || [];
    defs.forEach(function (def) {
      var node = document.createElementNS(SVG_NS, def.tag);
      Object.keys(def.attrs).forEach(function (key) {
        node.setAttribute(key, def.attrs[key]);
      });
      svg.appendChild(node);
    });
    return svg;
  }

  function copyText(text) {
    var value = String(text == null ? '' : text);
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(value);
    }
    return new Promise(function (resolve, reject) {
      try {
        var area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.className = 'sr-only';
        document.body.appendChild(area);
        area.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(area);
        if (ok) resolve();
        else reject(new Error('Copie impossible.'));
      } catch (err) {
        reject(err);
      }
    });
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

      if (isRasterName(name) || isRasterFile(file)) {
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
    var typingEl = document.getElementById('typing');
    var toastsEl = document.getElementById('toasts');
    var meta = document.querySelector('meta[name="csrf-token"]');
    var csrf = chat.getAttribute('data-csrf') || (meta ? meta.getAttribute('content') : '') || '';
    var threadsUrl = chat.getAttribute('data-threads-url') || '/api/me/threads';
    var initialThreadId = chat.getAttribute('data-thread-id') || '';
    var threadsListEl = document.getElementById('threads-list');
    var threadTitleEl = document.getElementById('thread-title');
    var threadsStatusEl = document.getElementById('threads-status');
    var threadsErrorEl = document.getElementById('threads-error');
    var newThreadBtn = document.getElementById('new-thread');
    var attachInput = document.getElementById('attach-input');
    var attachLabel = document.querySelector('.attach-label');
    var attachListEl = document.getElementById('attach-list');
    var drawerToggle = document.getElementById('drawer-toggle');
    var drawerClose = document.getElementById('drawer-close');
    var drawerBackdrop = document.getElementById('drawer-backdrop');
    var renameBtn = document.getElementById('rename-thread');
    var refreshBtn = document.getElementById('refresh-btn');
    var renameForm = document.getElementById('rename-form');
    var renameInput = document.getElementById('rename-input');
    var renameCancel = document.getElementById('rename-cancel');
    var titleWrap = document.querySelector('.chat-title-wrap');
    var confirmDialog = document.getElementById('confirm-dialog');
    var confirmText = document.getElementById('confirm-text');
    var confirmOk = document.getElementById('confirm-ok');
    var confirmCancel = document.getElementById('confirm-cancel');
    var selectedFiles = [];
    var uploading = false;
    var threads = [];
    var selectedThreadId = initialThreadId;
    var lastMessages = null;
    var lastBusy = null;
    var lastAccountBusy = null;
    var awaitingReply = false;
    var awaitingSawBusy = false;
    var awaitingContext = null;
    var polling = false;
    var refreshing = false;
    var timer = null;
    var pollGeneration = 0;
    var viewGeneration = 0;
    var messageStamps = [];
    var previousMessages = [];
    var pendingSent = null;
    var attachSignature = null;
    var confirmTrigger = null;
    var pendingConfirm = null;
    var renameThreadId = '';
    var scrollBound = false;
    var MAX_ATTACHMENTS = 3;
    var MAX_MESSAGE_CHARS = 4000;
    var AWAITING_MAX_MS = 660000;
    var SUGGESTIONS = [
      'Rédige un message clair pour la famille',
      'Explique-moi une chose simplement',
      'Résume un document en quelques points',
    ];

    function showToast(message, kind) {
      if (!toastsEl || !message) return;
      var toast = document.createElement('div');
      toast.className = 'toast' + (kind ? ' toast-' + kind : '');
      toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
      toast.textContent = String(message);
      toastsEl.appendChild(toast);
      window.setTimeout(function () {
        if (toast.parentNode === toastsEl) toastsEl.removeChild(toast);
      }, 4200);
    }

    function locationThreadId() {
      var hash = window.location.hash || '';
      var match = hash.match(/^#thread=(.+)$/);
      if (match) {
        try {
          return decodeURIComponent(match[1]);
        } catch (e) {
          return '';
        }
      }
      // Le parametre ?thread= de la query n'est jamais interprete cote client :
      // le serveur a deja rendu le fil courant, et un parametre perime est
      // nettoye par setLocationThread().
      return '';
    }

    function setLocationThread(id) {
      try {
        var search = '';
        if (window.location.search) {
          var params = new URLSearchParams(window.location.search);
          if (params.has('thread')) params.delete('thread');
          var query = params.toString();
          if (query) search = '?' + query;
        }
        var next =
          window.location.pathname + search + (id ? '#thread=' + encodeURIComponent(id) : '');
        window.history.replaceState(null, '', next);
      } catch (e) {
        window.location.hash = id ? 'thread=' + encodeURIComponent(id) : '';
      }
    }

    function threadById(id) {
      for (var i = 0; i < threads.length; i += 1) {
        if (threads[i] && threads[i].id === id) return threads[i];
      }
      return null;
    }

    function requestJson(url, options) {
      return fetch(url, options).then(function (response) {
        if (response.status === 401) {
          window.location.href = '/login';
          throw new Error('auth');
        }
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (!response.ok) {
              var message =
                data && data.error ? String(data.error) : 'Erreur HTTP ' + response.status;
              var err = new Error(message);
              err.status = response.status;
              throw err;
            }
            return data || {};
          });
      });
    }

    function openDrawer() {
      chat.classList.add('drawer-open');
      if (drawerToggle) drawerToggle.setAttribute('aria-expanded', 'true');
      if (drawerBackdrop) drawerBackdrop.hidden = false;
    }

    function closeDrawer() {
      chat.classList.remove('drawer-open');
      if (drawerToggle) drawerToggle.setAttribute('aria-expanded', 'false');
      if (drawerBackdrop) drawerBackdrop.hidden = true;
    }

    function isNearBottom() {
      if (!messagesEl) return true;
      return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
    }

    function scrollToBottom() {
      if (!messagesEl) return;
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    if (messagesEl && !scrollBound) {
      scrollBound = true;
      messagesEl.addEventListener('scroll', function () {
        messagesEl.setAttribute('data-near-bottom', isNearBottom() ? 'true' : 'false');
      });
    }

    function renderEmptyState(target, options) {
      var opts = options || {};
      var wrap = document.createElement('div');
      wrap.className = 'empty-state';

      var mark = document.createElement('div');
      mark.className = 'empty-mark';
      mark.appendChild(svgIcon('message', 26));

      var title = document.createElement('h3');
      title.textContent = opts.title || 'Comment puis-je vous aider ?';
      wrap.appendChild(mark);
      wrap.appendChild(title);

      var lead = document.createElement('p');
      lead.className = 'muted';
      lead.textContent = opts.text || 'Posez une question ou lancez une tâche à l’atelier.';
      wrap.appendChild(lead);

      if (opts.noThread) {
        var startBtn = document.createElement('button');
        startBtn.type = 'button';
        startBtn.className = 'primary';
        startBtn.appendChild(svgIcon('plus'));
        var startLabel = document.createElement('span');
        startLabel.textContent = 'Nouvelle discussion';
        startBtn.appendChild(startLabel);
        startBtn.addEventListener('click', function () {
          createThread().catch(function () {});
        });
        wrap.appendChild(startBtn);
      } else {
        var list = document.createElement('div');
        list.className = 'suggestions';
        SUGGESTIONS.forEach(function (suggestion) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'suggestion';
          btn.textContent = suggestion;
          btn.addEventListener('click', function () {
            if (!input) return;
            input.value = suggestion;
            autoGrow();
            input.focus();
          });
          list.appendChild(btn);
        });
        wrap.appendChild(list);
      }
      target.appendChild(wrap);
    }

    function addCodeCopyButtons(container) {
      var blocks = container.querySelectorAll('pre');
      for (var i = 0; i < blocks.length; i += 1) {
        var pre = blocks[i];
        var parent = pre.parentNode;
        if (!parent) continue;
        var wrap = document.createElement('div');
        wrap.className = 'code-wrap';
        parent.insertBefore(wrap, pre);
        wrap.appendChild(pre);
        var copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'code-copy';
        copyBtn.setAttribute('aria-label', 'Copier le code');
        copyBtn.appendChild(svgIcon('copy', 15));
        var label = document.createElement('span');
        label.textContent = 'Copier';
        copyBtn.appendChild(label);
        copyBtn.addEventListener(
          'click',
          (function (preEl) {
            return function () {
              var codeEl = preEl.querySelector('code');
              var codeText = codeEl ? codeEl.textContent : '';
              copyText(codeText)
                .then(function () {
                  showToast('Code copié.', 'success');
                })
                .catch(function () {
                  showToast('Impossible de copier le code.', 'error');
                });
            };
          })(pre),
        );
        wrap.appendChild(copyBtn);
      }
    }

    function clearAwaitingReply() {
      awaitingReply = false;
      awaitingSawBusy = false;
      awaitingContext = null;
      pendingSent = null;
    }

    function awaitingExpired() {
      if (!awaitingReply) return false;
      if (
        !awaitingContext ||
        awaitingContext.threadId !== selectedThreadId ||
        awaitingContext.generation !== viewGeneration ||
        Date.now() - awaitingContext.startedAt >= AWAITING_MAX_MS
      ) {
        clearAwaitingReply();
        return true;
      }
      return false;
    }

    function renderMessages(messages, emptyText, allowAssistantStamp) {
      if (!messagesEl) return { liveAssistant: false };
      var label = typeof emptyText === 'string' ? emptyText : 'Aucun message.';
      var list = messages || [];
      var copy = null;
      try {
        copy = JSON.stringify({ messages: list, empty: label });
      } catch (e) {
        copy = null;
      }
      if (copy !== null && copy === lastMessages) return { liveAssistant: false };
      var stick = isNearBottom();
      var previous = previousMessages;
      var baseLength = previous.length;
      if (
        awaitingContext &&
        awaitingContext.threadId === selectedThreadId &&
        awaitingContext.generation === viewGeneration &&
        Array.isArray(awaitingContext.base)
      ) {
        baseLength = awaitingContext.base.length;
      } else if (
        pendingSent &&
        pendingSent.threadId === selectedThreadId &&
        pendingSent.generation === viewGeneration &&
        Array.isArray(pendingSent.base)
      ) {
        baseLength = pendingSent.base.length;
      }
      var newFloor = Math.min(previous.length, baseLength);
      var stamps = [];
      var nextPrevious = [];
      var pendingIndex = -1;
      if (
        pendingSent &&
        pendingSent.threadId === selectedThreadId &&
        pendingSent.generation === viewGeneration
      ) {
        // Uniquement un message nouveau (relatif a la base d'envoi ou en
        // queue du rendu) et pas deja estampille : un poll en vol revenant
        // sur un etat anterieur ne peut pas estampiller un ancien message.
        for (var p = list.length - 1; p >= newFloor; p -= 1) {
          var pendingMsg = list[p];
          if (
            pendingMsg &&
            pendingMsg.role !== 'assistant' &&
            typeof pendingMsg.text === 'string' &&
            pendingMsg.text === pendingSent.text &&
            !(messageStamps[p] && messageStamps[p].stamp)
          ) {
            pendingIndex = p;
            break;
          }
        }
      }
      var liveAssistant = false;
      list.forEach(function (msg, index) {
        var role = msg && msg.role === 'assistant' ? 'assistant' : 'user';
        var text = msg && typeof msg.text === 'string' ? msg.text : '';
        nextPrevious.push({ role: role, text: text });
        var stamp = null;
        var prior = messageStamps[index];
        var sameRole = Boolean(prior && prior.role === role);
        var seen = sameRole;
        var priorLive = Boolean(sameRole && prior.live);
        var beyondBase = index >= baseLength;
        if (sameRole && (prior.live || prior.text === text) && prior.stamp) {
          // Un message deja observe en direct garde son heure par index/role,
          // meme si son texte evolue ; un message historique reassigne a un
          // autre texte ne recoit pas une ancienne heure.
          stamp = prior.stamp;
        } else if (index === pendingIndex) {
          stamp = pendingSent.stamp;
        } else if (
          role === 'assistant' &&
          allowAssistantStamp &&
          !priorLive &&
          (beyondBase || !seen)
        ) {
          // Premiere apparition d'un message assistant pendant l'attente du tour.
          stamp = new Date();
          liveAssistant = true;
        }
        stamps.push(stamp);
      });
      if (pendingIndex !== -1) pendingSent = null;

      var renderedNodes = [];
      list.forEach(function (msg, index) {
        var article = document.createElement('article');
        var role = msg && msg.role === 'assistant' ? 'assistant' : 'user';
        article.className = 'msg msg-' + role;
        var raw = msg && typeof msg.text === 'string' ? msg.text : '';
        var stamp = stamps[index] || null;

        var bubble = document.createElement('div');
        bubble.className = 'msg-bubble';

        var head = document.createElement('div');
        head.className = 'msg-meta';
        var roleEl = document.createElement('span');
        roleEl.className = 'role';
        roleEl.textContent = role === 'assistant' ? 'Atelier' : 'Vous';
        head.appendChild(roleEl);
        if (stamp) {
          var timeEl = document.createElement('time');
          timeEl.className = 'msg-time';
          timeEl.dateTime = stamp.toISOString();
          timeEl.textContent = formatTime(stamp);
          head.appendChild(timeEl);
        }
        bubble.appendChild(head);

        var textEl = document.createElement('div');
        textEl.className = 'text';
        if (role === 'assistant') {
          textEl.className = 'text markdown-body';
          var markdown = window.AtelierMarkdown;
          if (markdown && typeof markdown.renderMarkdown === 'function') {
            try {
              var nodes = markdown.renderMarkdown(document, raw);
              nodes.forEach(function (node) {
                textEl.appendChild(node);
              });
              addCodeCopyButtons(textEl);
            } catch (err) {
              textEl.className = 'text plain-text';
              textEl.replaceChildren();
              textEl.textContent = raw;
            }
          } else {
            textEl.className = 'text plain-text';
            textEl.textContent = raw;
          }
        } else {
          textEl.className = 'text plain-text';
          textEl.textContent = raw;
        }
        bubble.appendChild(textEl);

        if (role === 'assistant') {
          var actions = document.createElement('div');
          actions.className = 'msg-actions';
          var copyBtn = document.createElement('button');
          copyBtn.type = 'button';
          copyBtn.className = 'copy-btn';
          copyBtn.setAttribute('aria-label', 'Copier la réponse');
          copyBtn.appendChild(svgIcon('copy', 15));
          var copyLabel = document.createElement('span');
          copyLabel.textContent = 'Copier';
          copyBtn.appendChild(copyLabel);
          copyBtn.addEventListener(
            'click',
            (function (messageText) {
              return function () {
                copyText(messageText)
                  .then(function () {
                    showToast('Réponse copiée.', 'success');
                  })
                  .catch(function () {
                    showToast('Impossible de copier la réponse.', 'error');
                  });
              };
            })(raw),
          );
          actions.appendChild(copyBtn);
          bubble.appendChild(actions);
        }

        article.appendChild(bubble);
        renderedNodes.push(article);
      });

      messagesEl.replaceChildren();
      renderedNodes.forEach(function (node) {
        messagesEl.appendChild(node);
      });
      if (list.length === 0) {
        if (label.indexOf('Historique indisponible') !== -1) {
          var empty = document.createElement('p');
          empty.className = 'empty';
          empty.textContent = label;
          messagesEl.appendChild(empty);
        } else {
          renderEmptyState(messagesEl, {});
        }
      }

      if (stick) scrollToBottom();
      previousMessages = nextPrevious;
      var nextStamps = messageStamps.slice();
      for (var s = 0; s < list.length; s += 1) {
        nextStamps[s] = {
          role: nextPrevious[s].role,
          stamp: stamps[s] || null,
          text: nextPrevious[s].text,
          live: Boolean(stamps[s]),
        };
      }
      messageStamps = nextStamps;
      lastMessages = copy;
      return { liveAssistant: liveAssistant };
    }

    function charLength(value) {
      return Array.from(String(value || '')).length;
    }

    function attachmentLine(name) {
      return '[Pièce jointe : ' + name + ' — utilise read pour la consulter]';
    }

    function extensionOf(name) {
      var value = String(name || '');
      var index = value.lastIndexOf('.');
      if (index <= 0) return '';
      return value.slice(index).toLowerCase();
    }

    function isBlocked() {
      return Boolean(uploading || lastBusy || lastAccountBusy || awaitingReply);
    }

    function updateComposerState() {
      var blocked = isBlocked();
      if (input) input.disabled = blocked;
      if (submitBtn) submitBtn.disabled = blocked;
      if (attachInput) attachInput.disabled = Boolean(uploading || blocked);
      if (attachLabel) attachLabel.classList.toggle('is-disabled', blocked);
      if (form) form.classList.toggle('is-busy', blocked);
    }

    function updateTyping() {
      if (!typingEl) return;
      typingEl.hidden = !(lastBusy === true || awaitingReply === true);
    }

    function autoGrow() {
      if (!input) return;
      input.style.height = 'auto';
      var height = Math.min(input.scrollHeight || 44, 200);
      input.style.height = Math.max(height, 44) + 'px';
    }

    function attachListSignature() {
      return selectedFiles
        .map(function (file) {
          if (!file) return '';
          return [
            typeof file.name === 'string' ? file.name : '',
            file.size || 0,
            file.lastModified || 0,
            file.type || '',
          ].join(':');
        })
        .join('|');
    }

    function renderAttachList() {
      if (!attachListEl) return;
      var signature = attachListSignature();
      if (signature === attachSignature) {
        var existing = attachListEl.querySelectorAll('.attach-remove');
        for (var e = 0; e < existing.length; e += 1) {
          existing[e].disabled = isBlocked();
        }
        return;
      }
      attachSignature = signature;
      attachListEl.replaceChildren();
      selectedFiles.forEach(function (file, index) {
        var item = document.createElement('li');
        item.className = 'attach-item';
        var label = document.createElement('span');
        label.className = 'attach-name';
        label.textContent = file && typeof file.name === 'string' ? file.name : 'Fichier';
        var remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'attach-remove';
        remove.setAttribute(
          'aria-label',
          'Retirer ' + (file && file.name ? file.name : 'le fichier'),
        );
        remove.textContent = 'Retirer';
        remove.disabled = isBlocked();
        remove.addEventListener('click', function () {
          selectedFiles.splice(index, 1);
          renderAttachList();
        });
        item.appendChild(label);
        item.appendChild(remove);
        attachListEl.appendChild(item);
      });
    }

    function addSelectedFiles(fileList) {
      if (!fileList || fileList.length === 0) return;
      var overflow = false;
      for (var i = 0; i < fileList.length; i += 1) {
        if (selectedFiles.length >= MAX_ATTACHMENTS) {
          overflow = true;
          break;
        }
        selectedFiles.push(fileList[i]);
      }
      if (overflow && errorEl) {
        errorEl.textContent = MAX_ATTACHMENTS + ' pièces jointes maximum par message.';
        showToast(MAX_ATTACHMENTS + ' pièces jointes maximum par message.', 'error');
      }
      if (attachInput) attachInput.value = '';
      renderAttachList();
    }

    function renderNoThreadState() {
      viewGeneration += 1;
      lastMessages = null;
      lastBusy = false;
      lastAccountBusy = false;
      clearAwaitingReply();
      pendingSent = null;
      messageStamps = [];
      previousMessages = [];
      messagesEl.replaceChildren();
      renderEmptyState(messagesEl, {
        title: 'Bienvenue dans l’atelier',
        text: 'Aucune discussion. Créez-en une pour commencer.',
        noThread: true,
      });
      if (statusEl) statusEl.textContent = 'Prêt.';
      if (errorEl) errorEl.textContent = '';
      if (threadTitleEl) threadTitleEl.textContent = 'Nouvelle discussion';
      if (renameBtn) renameBtn.disabled = true;
      if (refreshBtn) refreshBtn.disabled = true;
      updateTyping();
      updateComposerState();
    }

    function updateThreadTitle() {
      if (!threadTitleEl) return;
      var thread = threadById(selectedThreadId);
      threadTitleEl.textContent = thread && thread.title ? thread.title : 'Nouvelle discussion';
      if (renameBtn) renameBtn.disabled = !selectedThreadId;
      if (refreshBtn) refreshBtn.disabled = refreshing || !selectedThreadId;
      try {
        var title = thread && thread.title ? thread.title : 'Nouvelle discussion';
        document.title = title + ' — Atelier famille';
      } catch (e) {
        // Titre de document non critique.
      }
    }

    function renderThreads() {
      if (!threadsListEl) return;
      threadsListEl.replaceChildren();
      if (threads.length === 0) {
        var empty = document.createElement('li');
        empty.className = 'muted thread-empty';
        empty.textContent = 'Aucune discussion.';
        threadsListEl.appendChild(empty);
        return;
      }
      threads.forEach(function (thread) {
        if (!thread || typeof thread.id !== 'string') return;
        var title = thread.title || 'Nouvelle discussion';
        var item = document.createElement('li');
        item.className = 'thread-item' + (thread.id === selectedThreadId ? ' active' : '');
        item.setAttribute('data-thread-id', thread.id);

        var open = document.createElement('button');
        open.type = 'button';
        open.className = 'thread-open';
        open.setAttribute('data-thread-id', thread.id);
        if (thread.id === selectedThreadId) open.setAttribute('aria-current', 'true');
        var name = document.createElement('span');
        name.className = 'thread-name';
        name.textContent = title;
        var metaSpan = document.createElement('span');
        metaSpan.className = 'thread-meta';
        metaSpan.textContent = formatDate(thread.lastAt) || thread.lastAt || '';
        open.appendChild(name);
        open.appendChild(metaSpan);
        open.addEventListener('click', function () {
          selectThread(thread.id, false);
          closeDrawer();
        });

        var actions = document.createElement('div');
        actions.className = 'thread-actions';

        var renameBtnItem = document.createElement('button');
        renameBtnItem.type = 'button';
        renameBtnItem.className = 'thread-action thread-rename';
        renameBtnItem.setAttribute('data-thread-id', thread.id);
        renameBtnItem.setAttribute('aria-label', 'Renommer ' + title);
        renameBtnItem.setAttribute('title', 'Renommer');
        renameBtnItem.appendChild(svgIcon('pencil', 16));
        renameBtnItem.addEventListener('click', function () {
          startRename(thread);
        });

        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'thread-action thread-delete';
        del.setAttribute('data-thread-id', thread.id);
        del.setAttribute('aria-label', 'Supprimer ' + title);
        del.setAttribute('title', 'Supprimer');
        del.appendChild(svgIcon('trash', 16));
        del.disabled = Boolean(thread.busy);
        del.addEventListener('click', function () {
          deleteThread(thread);
        });

        actions.appendChild(renameBtnItem);
        actions.appendChild(del);
        item.appendChild(open);
        item.appendChild(actions);
        threadsListEl.appendChild(item);
      });
    }

    function resetThreadView() {
      viewGeneration += 1;
      lastMessages = null;
      lastBusy = null;
      lastAccountBusy = null;
      clearAwaitingReply();
      pendingSent = null;
      messageStamps = [];
      previousMessages = [];
      messagesEl.replaceChildren();
      if (statusEl) statusEl.textContent = 'Prêt.';
      if (errorEl) errorEl.textContent = '';
      renderMessages([], 'Aucun message.');
      updateTyping();
      updateComposerState();
    }

    function renderState(data) {
      var wasBusy = lastBusy === true || lastAccountBusy === true || awaitingReply === true;
      var busy = Boolean(data.busy);
      var accountBusy = Boolean(data.accountBusy);
      awaitingExpired();
      var renderResult = renderMessages(
        data.messages,
        data.historyUnavailable && !data.lastError
          ? 'Historique indisponible pour le moment.'
          : 'Aucun message.',
        awaitingReply,
      );
      if (awaitingReply) {
        if (renderResult.liveAssistant) {
          clearAwaitingReply();
        } else if (data.lastError) {
          clearAwaitingReply();
        } else {
          if (busy || accountBusy || data.recovering) awaitingSawBusy = true;
          if (awaitingSawBusy && !busy && !accountBusy && !data.recovering) {
            clearAwaitingReply();
          }
        }
      }
      if (data.title && threadTitleEl && selectedThreadId === data.threadId) {
        threadTitleEl.textContent = String(data.title);
      }
      if (statusEl) {
        if (busy) statusEl.textContent = "L'agent travaille encore…";
        else if (accountBusy) statusEl.textContent = 'Une réponse est déjà en cours dans une autre discussion.';
        else if (data.recovering) statusEl.textContent = "Réponse en attente de l'agent…";
        else statusEl.textContent = 'Prêt.';
      }
      if (errorEl) {
        errorEl.textContent = data.lastError ? String(data.lastError) : '';
      }
      lastBusy = busy;
      lastAccountBusy = accountBusy;
      updateTyping();
      updateComposerState();
      renderAttachList();
      return wasBusy && !busy && !accountBusy && !awaitingReply;
    }

    function refreshThreads() {
      return requestJson(threadsUrl, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      }).then(function (data) {
        threads = data && Array.isArray(data.threads) ? data.threads : [];
        if (threadsErrorEl) threadsErrorEl.textContent = '';
        var previous = selectedThreadId;
        if (selectedThreadId && !threadById(selectedThreadId)) selectedThreadId = '';
        var locId = locationThreadId();
        if (!selectedThreadId && locId && threadById(locId)) selectedThreadId = locId;
        if (!selectedThreadId && threads.length > 0) selectedThreadId = threads[0].id;
        if (previous !== selectedThreadId) {
          setLocationThread(selectedThreadId);
          resetThreadView();
          restartPoll();
        }
        if (threadsStatusEl) {
          threadsStatusEl.textContent =
            threads.length === 0
              ? 'Aucune discussion.'
              : threads.length + (threads.length > 1 ? ' discussions.' : ' discussion.');
        }
        renderThreads();
        updateThreadTitle();
        return { selectionChanged: previous !== selectedThreadId };
      });
    }

    function schedule(delay) {
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, delay);
    }

    function poll() {
      if (polling) return;
      if (!selectedThreadId) {
        renderNoThreadState();
        return;
      }
      if (awaitingExpired()) {
        updateTyping();
        updateComposerState();
      }
      var generation = pollGeneration;
      var threadId = selectedThreadId;
      polling = true;
      requestJson(threadsUrl + '/' + encodeURIComponent(threadId) + '/state', {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      })
        .then(function (data) {
          if (generation !== pollGeneration || threadId !== selectedThreadId) return;
          var becameIdle = renderState(data);
          if (becameIdle) refreshThreads().catch(function () {});
          schedule(data.busy || data.accountBusy || awaitingReply ? 1200 : 3000);
        })
        .catch(function (err) {
          if (err && err.message === 'auth') return;
          if (err && err.status === 404) {
            if (generation === pollGeneration) {
              refreshThreads()
                .then(function (result) {
                  if (result && result.selectionChanged) restartPoll();
                  else schedule(3000);
                })
                .catch(function () {
                  schedule(4000);
                });
            }
            return;
          }
          schedule(4000);
        })
        .finally(function () {
          polling = false;
          if (generation !== pollGeneration) schedule(0);
        });
    }

    function restartPoll() {
      pollGeneration += 1;
      window.clearTimeout(timer);
      if (!selectedThreadId) {
        renderNoThreadState();
        return;
      }
      if (!polling) poll();
    }

    function selectThread(id, force) {
      if (!id) return;
      if (id === selectedThreadId && !force) {
        restartPoll();
        return;
      }
      selectedThreadId = id;
      setLocationThread(id);
      closeRenameForm();
      resetThreadView();
      updateThreadTitle();
      renderThreads();
      restartPoll();
    }

    function createThread() {
      if (newThreadBtn) newThreadBtn.disabled = true;
      if (threadsErrorEl) threadsErrorEl.textContent = '';
      return requestJson(threadsUrl, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          Accept: 'application/json',
        },
        body: '{}',
      })
        .then(function (data) {
          var thread = data && data.thread ? data.thread : null;
          return refreshThreads().then(function () {
            if (thread && thread.id) {
              selectThread(thread.id, true);
              return thread.id;
            }
            return selectedThreadId;
          });
        })
        .catch(function (err) {
          if (err && err.message !== 'auth') {
            if (threadsErrorEl) threadsErrorEl.textContent = err.message;
            showToast(err.message, 'error');
          }
          throw err;
        })
        .finally(function () {
          if (newThreadBtn) newThreadBtn.disabled = false;
        });
    }

    function openRenameForm(title) {
      if (!renameForm || !renameInput) return;
      renameThreadId = selectedThreadId;
      renameInput.value = title || 'Nouvelle discussion';
      renameForm.hidden = false;
      if (titleWrap) titleWrap.classList.add('renaming');
      renameInput.focus();
      try {
        renameInput.select();
      } catch (e) {
        // Selection non critique.
      }
    }

    function closeRenameForm() {
      if (renameForm) renameForm.hidden = true;
      if (titleWrap) titleWrap.classList.remove('renaming');
      renameThreadId = '';
    }

    function startRename(thread) {
      if (!thread || !thread.id) return;
      if (thread.id !== selectedThreadId) {
        selectThread(thread.id, false);
      }
      openRenameForm(thread.title || 'Nouvelle discussion');
    }

    function submitRename(event) {
      if (event) event.preventDefault();
      if (!renameInput || !renameThreadId) return;
      var proposal = String(renameInput.value || '').trim();
      if (!proposal) {
        showToast('Le titre ne peut pas être vide.', 'error');
        renameInput.focus();
        return;
      }
      var targetId = renameThreadId;
      if (threadsErrorEl) threadsErrorEl.textContent = '';
      requestJson(threadsUrl + '/' + encodeURIComponent(targetId) + '/rename', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          Accept: 'application/json',
        },
        body: JSON.stringify({ title: proposal }),
      })
        .then(function (data) {
          var updated = data && data.thread ? data.thread : null;
          var thread = threadById(targetId);
          if (updated && typeof updated.title === 'string' && thread) {
            thread.title = updated.title;
          }
          closeRenameForm();
          updateThreadTitle();
          showToast('Discussion renommée.', 'success');
          return refreshThreads();
        })
        .catch(function (err) {
          if (err && err.message !== 'auth') {
            if (threadsErrorEl) threadsErrorEl.textContent = err.message;
            showToast(err.message, 'error');
          }
        });
    }

    function settleConfirm(value) {
      if (!pendingConfirm) return;
      var resolve = pendingConfirm;
      pendingConfirm = null;
      if (confirmDialog) confirmDialog.hidden = true;
      var trigger = confirmTrigger;
      confirmTrigger = null;
      if (trigger && typeof trigger.focus === 'function') {
        try {
          trigger.focus();
        } catch (e) {
          // Restauration du focus non critique.
        }
      }
      resolve(Boolean(value));
    }

    function askConfirm(message) {
      if (!confirmDialog || !confirmOk || !confirmCancel) return Promise.resolve(false);
      if (confirmText) confirmText.textContent = message;
      confirmTrigger = document.activeElement || null;
      confirmDialog.hidden = false;
      if (pendingConfirm) {
        var previous = pendingConfirm;
        pendingConfirm = null;
        previous(false);
      }
      try {
        confirmCancel.focus();
      } catch (e) {
        // Focus initial non critique.
      }
      return new Promise(function (resolve) {
        pendingConfirm = resolve;
      });
    }

    function trapConfirmFocus(event) {
      if (!confirmDialog || confirmDialog.hidden) return;
      var focusable = confirmDialog.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable || focusable.length === 0) {
        event.preventDefault();
        return;
      }
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      var active = document.activeElement;
      var inside = Boolean(confirmDialog.contains && active && confirmDialog.contains(active));
      if (!inside) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    function deleteThread(thread) {
      if (!thread || !thread.id) return;
      if (thread.busy) {
        showToast('Impossible de supprimer une discussion en cours.', 'error');
        return;
      }
      var title = thread.title || 'Nouvelle discussion';
      askConfirm('Supprimer « ' + title + ' » ? Cette action est définitive.').then(function (ok) {
        if (!ok) return;
        var wasSelected = selectedThreadId === thread.id;
        if (threadsErrorEl) threadsErrorEl.textContent = '';
        requestJson(threadsUrl + '/' + encodeURIComponent(thread.id), {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: { 'X-CSRF-Token': csrf, Accept: 'application/json' },
        })
          .then(function () {
            if (wasSelected) {
              selectedThreadId = '';
              closeRenameForm();
              resetThreadView();
            }
            showToast('Discussion supprimée.', 'success');
            return refreshThreads().then(function () {
              if (wasSelected) restartPoll();
            });
          })
          .catch(function (err) {
            if (err && err.message !== 'auth') {
              if (threadsErrorEl) threadsErrorEl.textContent = err.message;
              showToast(err.message, 'error');
            }
          });
      });
    }

    function refreshThread() {
      if (!refreshBtn || refreshing) return;
      var threadId = selectedThreadId; var generation = viewGeneration;
      if (!threadId) return;
      refreshing = true;
      refreshBtn.disabled = true;
      refreshBtn.classList.add('is-refreshing');
      requestJson(threadsUrl + '/' + encodeURIComponent(threadId) + '/refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          Accept: 'application/json',
        },
        body: '{}',
      })
        .then(function (data) {
          if (threadId !== selectedThreadId || generation !== viewGeneration) return;
          var becameIdle = renderState(data);
          if (becameIdle) refreshThreads().catch(function () {});
          if (data && data.historyUnavailable) {
            showToast('Historique indisponible pour le moment.', 'error');
          } else if (data && data.lastError) {
            showToast(String(data.lastError), 'error');
          } else { showToast('Discussion actualisée.', 'success'); }
        })
        .catch(function (err) {
          if ((err && err.message === 'auth') || threadId !== selectedThreadId || generation !== viewGeneration) return;
          showToast(
            err && err.message
              ? String(err.message)
              : 'Impossible d’actualiser la discussion.',
            'error',
          );
        })
        .finally(function () {
          refreshing = false;
          if (refreshBtn) {
            refreshBtn.classList.remove('is-refreshing');
            refreshBtn.disabled = !selectedThreadId;
          }
        });
    }

    if (refreshBtn) {
      refreshBtn.addEventListener('click', refreshThread);
    }

    if (newThreadBtn) {
      newThreadBtn.addEventListener('click', function () {
        createThread()
          .then(function () {
            closeDrawer();
          })
          .catch(function () {});
      });
    }

    if (drawerToggle) {
      drawerToggle.addEventListener('click', function () {
        if (chat.classList.contains('drawer-open')) closeDrawer();
        else openDrawer();
      });
    }
    if (drawerClose) drawerClose.addEventListener('click', closeDrawer);
    if (drawerBackdrop) drawerBackdrop.addEventListener('click', closeDrawer);

    if (renameBtn) {
      renameBtn.addEventListener('click', function () {
        var thread = threadById(selectedThreadId);
        if (!thread) return;
        openRenameForm(thread.title || 'Nouvelle discussion');
      });
    }
    if (renameForm) renameForm.addEventListener('submit', submitRename);
    if (renameCancel) {
      renameCancel.addEventListener('click', function () {
        closeRenameForm();
        updateThreadTitle();
      });
    }

    if (confirmOk) {
      confirmOk.addEventListener('click', function () {
        settleConfirm(true);
      });
    }
    if (confirmCancel) {
      confirmCancel.addEventListener('click', function () {
        settleConfirm(false);
      });
    }
    if (confirmDialog) {
      confirmDialog.addEventListener('click', function (event) {
        if (event.target === confirmDialog) settleConfirm(false);
        else if (event.target && event.target.getAttribute && event.target.getAttribute('data-confirm-cancel') !== null) {
          settleConfirm(false);
        }
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Tab') {
        trapConfirmFocus(event);
        return;
      }
      if (event.key !== 'Escape') return;
      if (confirmDialog && !confirmDialog.hidden) {
        settleConfirm(false);
        return;
      }
      if (renameForm && !renameForm.hidden) {
        closeRenameForm();
        updateThreadTitle();
        return;
      }
      if (chat.classList.contains('drawer-open')) closeDrawer();
    });

    window.addEventListener('hashchange', function () {
      var id = locationThreadId();
      if (id && id !== selectedThreadId && threadById(id)) selectThread(id, false);
    });

    if (attachInput) {
      attachInput.addEventListener('change', function () {
        addSelectedFiles(attachInput.files);
      });
    }

    if (input) {
      input.addEventListener('input', autoGrow);
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          if (!form) return;
          if (typeof form.requestSubmit === 'function') form.requestSubmit();
          else form.dispatchEvent(new Event('submit', { cancelable: true }));
        }
      });
      autoGrow();
    }

    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        if (!input) return;
        if (uploading || isBlocked()) return;
        var text = input.value;
        var files = selectedFiles.slice();
        var submitBase = previousMessages.slice();
        var submitThreadId = selectedThreadId;
        var submitGeneration = viewGeneration;
        if ((!text || text.trim().length === 0) && files.length === 0) {
          if (errorEl) errorEl.textContent = 'Écrivez un message ou joignez un fichier.';
          showToast('Écrivez un message ou joignez un fichier.', 'error');
          return;
        }
        var estimatedParts = [];
        if (text && text.length > 0) estimatedParts.push(text);
        files.forEach(function (file) {
          var ext = extensionOf(file && file.name ? file.name : '');
          estimatedParts.push(attachmentLine('upload-' + '0'.repeat(16) + ext));
        });
        if (charLength(estimatedParts.join('\n')) > MAX_MESSAGE_CHARS) {
          if (errorEl) {
            errorEl.textContent =
              'Message trop long avec les pièces jointes (' +
              MAX_MESSAGE_CHARS +
              ' caractères maximum).';
          }
          showToast('Message trop long avec les pièces jointes.', 'error');
          return;
        }
        uploading = true;
        updateComposerState();
        if (attachInput) attachInput.disabled = true;
        renderAttachList();
        if (errorEl) errorEl.textContent = '';
        var ensureThread = selectedThreadId
          ? Promise.resolve(selectedThreadId)
          : createThread();
        var activeThreadId = '';
        var sentText = '';
        var sendViewGeneration = -1;
        var sendBase = [];
        ensureThread
          .then(function (threadId) {
            if (!threadId) {
              throw new Error('Aucune discussion sélectionnée.');
            }
            activeThreadId = threadId;
            sendViewGeneration = viewGeneration;
            sendBase =
              submitThreadId === activeThreadId && submitGeneration === sendViewGeneration
                ? submitBase
                : [];
            var uploadedNames = [];
            function uploadAt(index) {
              if (index >= files.length) return Promise.resolve(uploadedNames);
              var file = files[index];
              var name =
                '?name=' + encodeURIComponent(file && file.name ? file.name : '');
              return requestJson(
                threadsUrl +
                  '/' +
                  encodeURIComponent(threadId) +
                  '/attachments' +
                  name,
                {
                  method: 'POST',
                  credentials: 'same-origin',
                  headers: {
                    'X-CSRF-Token': csrf,
                    'Content-Type': (file && file.type) || 'application/octet-stream',
                    Accept: 'application/json',
                  },
                  body: file,
                },
              ).then(function (data) {
                if (!data || typeof data.name !== 'string' || !data.name) {
                  throw new Error('Réponse serveur invalide pour la pièce jointe.');
                }
                uploadedNames.push(data.name);
                return uploadAt(index + 1);
              });
            }
            return uploadAt(0).then(function (names) {
              var parts = [];
              if (text && text.length > 0) parts.push(text);
              names.forEach(function (storedName) {
                parts.push(attachmentLine(storedName));
              });
              var finalText = parts.join('\n');
              if (charLength(finalText) > MAX_MESSAGE_CHARS) {
                throw new Error(
                  'Message trop long avec les pièces jointes (' +
                    MAX_MESSAGE_CHARS +
                    ' caractères maximum).',
                );
              }
              sentText = finalText;
              return requestJson(
                threadsUrl + '/' + encodeURIComponent(activeThreadId) + '/messages',
                {
                  method: 'POST',
                  credentials: 'same-origin',
                  headers: {
                    'Content-Type': 'application/json',
                    'X-CSRF-Token': csrf,
                    Accept: 'application/json',
                  },
                  body: JSON.stringify({ text: finalText }),
                },
              );
            });
          })
          .then(function () {
            if (selectedThreadId !== activeThreadId || viewGeneration !== sendViewGeneration) {
              return false;
            }
            input.value = '';
            input.style.height = '';
            selectedFiles = [];
            renderAttachList();
            var sentStamp = new Date();
            awaitingReply = true;
            awaitingSawBusy = false;
            awaitingContext = {
              threadId: activeThreadId,
              generation: sendViewGeneration,
              startedAt: sentStamp.getTime(),
              base: sendBase,
            };
            pendingSent = {
              text: sentText,
              stamp: sentStamp,
              threadId: activeThreadId,
              generation: sendViewGeneration,
              base: sendBase,
            };
            if (previousMessages.length > sendBase.length) {
              lastMessages = null;
              var raced = renderMessages(previousMessages, 'Aucun message.', true);
              if (raced.liveAssistant) clearAwaitingReply();
            }
            updateTyping();
            updateComposerState();
            return refreshThreads().then(function () {
              return true;
            });
          })
          .then(function (applied) {
            if (applied) restartPoll();
          })
          .catch(function (err) {
            if (
              err &&
              err.status === 409 &&
              selectedThreadId === activeThreadId &&
              viewGeneration === sendViewGeneration
            ) {
              clearAwaitingReply();
              updateTyping();
              updateComposerState();
            }
            if (errorEl && err && err.message !== 'auth') {
              errorEl.textContent = err.message;
              showToast(err.message, 'error');
            }
          })
          .finally(function () {
            uploading = false;
            if (attachInput) attachInput.disabled = false;
            renderAttachList();
            updateComposerState();
          });
      });
    }

    var hashThread = locationThreadId();
    if (hashThread) selectedThreadId = hashThread;
    var staleThreadQuery = false;
    try {
      staleThreadQuery = new URLSearchParams(window.location.search).has('thread');
    } catch (e) {
      staleThreadQuery = false;
    }
    if (hashThread || staleThreadQuery) setLocationThread(selectedThreadId);
    refreshThreads()
      .then(function () {
        restartPoll();
      })
      .catch(function (err) {
        if (err && err.message !== 'auth' && threadsErrorEl) {
          threadsErrorEl.textContent = 'Impossible de charger les discussions.';
          showToast('Impossible de charger les discussions.', 'error');
        }
      });
  }

  initChat();
  initGallery();
})();
