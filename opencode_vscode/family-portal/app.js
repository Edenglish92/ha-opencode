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
    var threadsUrl = chat.getAttribute('data-threads-url') || '/api/me/threads';
    var initialThreadId = chat.getAttribute('data-thread-id') || '';
    var threadsListEl = document.getElementById('threads-list');
    var threadTitleEl = document.getElementById('thread-title');
    var threadsStatusEl = document.getElementById('threads-status');
    var threadsErrorEl = document.getElementById('threads-error');
    var newThreadBtn = document.getElementById('new-thread');
    var threads = [];
    var selectedThreadId = initialThreadId;
    var lastMessages = null;
    var lastBusy = null;
    var lastAccountBusy = null;
    var polling = false;
    var timer = null;
    var pollGeneration = 0;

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
      try {
        var params = new URLSearchParams(window.location.search);
        return params.get('thread') || '';
      } catch (e) {
        return '';
      }
    }

    function setLocationThread(id) {
      try {
        var base = window.location.pathname + window.location.search;
        var next = base + (id ? '#thread=' + encodeURIComponent(id) : '');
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

    function renderNoThreadState() {
      lastMessages = null;
      messagesEl.replaceChildren();
      var empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'Aucune discussion. Créez-en une pour commencer.';
      messagesEl.appendChild(empty);
      if (statusEl) statusEl.textContent = 'Prêt.';
      if (errorEl) errorEl.textContent = '';
      if (submitBtn) submitBtn.disabled = false;
      if (threadTitleEl) threadTitleEl.textContent = 'Nouvelle discussion';
      lastBusy = false;
      lastAccountBusy = false;
    }

    function updateThreadTitle() {
      if (!threadTitleEl) return;
      var thread = threadById(selectedThreadId);
      threadTitleEl.textContent = thread && thread.title ? thread.title : 'Nouvelle discussion';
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
        });

        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'thread-delete';
        del.setAttribute('data-thread-id', thread.id);
        del.setAttribute('aria-label', 'Supprimer ' + title);
        del.textContent = 'Supprimer';
        del.disabled = Boolean(thread.busy);
        del.addEventListener('click', function () {
          deleteThread(thread);
        });

        item.appendChild(open);
        item.appendChild(del);
        threadsListEl.appendChild(item);
      });
    }

    function resetThreadView() {
      lastMessages = null;
      lastBusy = null;
      lastAccountBusy = null;
      messagesEl.replaceChildren();
      var empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'Aucun message.';
      messagesEl.appendChild(empty);
      if (statusEl) statusEl.textContent = 'Prêt.';
      if (errorEl) errorEl.textContent = '';
      if (submitBtn) submitBtn.disabled = false;
    }

    function renderState(data) {
      renderMessages(data.messages);
      if (data.title && threadTitleEl && selectedThreadId === data.threadId) {
        threadTitleEl.textContent = String(data.title);
      }
      var wasBusy = lastBusy === true || lastAccountBusy === true;
      var busy = Boolean(data.busy);
      var accountBusy = Boolean(data.accountBusy);
      if (statusEl) {
        if (busy) statusEl.textContent = "L'agent travaille encore…";
        else if (accountBusy) statusEl.textContent = 'Une réponse est déjà en cours dans une autre discussion.';
        else statusEl.textContent = 'Prêt.';
      }
      if (errorEl) {
        errorEl.textContent = data.lastError ? String(data.lastError) : '';
      }
      if (submitBtn) submitBtn.disabled = busy || accountBusy;
      lastBusy = busy;
      lastAccountBusy = accountBusy;
      return wasBusy && !busy && !accountBusy;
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
          schedule(data.busy || data.accountBusy ? 1200 : 3000);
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
          if (err && err.message !== 'auth' && threadsErrorEl) {
            threadsErrorEl.textContent = err.message;
          }
          throw err;
        })
        .finally(function () {
          if (newThreadBtn) newThreadBtn.disabled = false;
        });
    }

    function deleteThread(thread) {
      if (!thread || !thread.id) return;
      if (!window.confirm('Supprimer cette discussion ?')) return;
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
            resetThreadView();
          }
          return refreshThreads().then(function () {
            if (wasSelected) restartPoll();
          });
        })
        .catch(function (err) {
          if (err && err.message !== 'auth' && threadsErrorEl) {
            threadsErrorEl.textContent = err.message;
          }
        });
    }

    if (newThreadBtn) {
      newThreadBtn.addEventListener('click', function () {
        createThread().catch(function () {});
      });
    }

    window.addEventListener('hashchange', function () {
      var id = locationThreadId();
      if (id && id !== selectedThreadId && threadById(id)) selectThread(id, false);
    });

    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        if (!input) return;
        var text = input.value;
        if (!text || text.trim().length === 0) return;
        if (submitBtn) submitBtn.disabled = true;
        if (errorEl) errorEl.textContent = '';
        var ensureThread = selectedThreadId
          ? Promise.resolve(selectedThreadId)
          : createThread();
        ensureThread
          .then(function (threadId) {
            if (!threadId) {
              throw new Error('Aucune discussion sélectionnée.');
            }
            return requestJson(threadsUrl + '/' + encodeURIComponent(threadId) + '/messages', {
              method: 'POST',
              credentials: 'same-origin',
              headers: {
                'Content-Type': 'application/json',
                'X-CSRF-Token': csrf,
                Accept: 'application/json',
              },
              body: JSON.stringify({ text: text }),
            });
          })
          .then(function () {
            input.value = '';
            return refreshThreads();
          })
          .then(function () {
            restartPoll();
          })
          .catch(function (err) {
            if (errorEl && err && err.message !== 'auth') {
              errorEl.textContent = err.message;
            }
            if (submitBtn) submitBtn.disabled = Boolean(lastBusy || lastAccountBusy);
          });
      });
    }

    var hashThread = locationThreadId();
    if (hashThread) selectedThreadId = hashThread;
    refreshThreads()
      .then(function () {
        restartPoll();
      })
      .catch(function (err) {
        if (err && err.message !== 'auth' && threadsErrorEl) {
          threadsErrorEl.textContent = 'Impossible de charger les discussions.';
        }
      });
  }

  initChat();
  initGallery();
})();
