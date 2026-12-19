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
    var attachListEl = document.getElementById('attach-list');
    var selectedFiles = [];
    var uploading = false;
    var threads = [];
    var selectedThreadId = initialThreadId;
    var lastMessages = null;
    var lastBusy = null;
    var lastAccountBusy = null;
    var polling = false;
    var timer = null;
    var pollGeneration = 0;
    var MAX_ATTACHMENTS = 3;
    var MAX_MESSAGE_CHARS = 4000;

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

    function renderMessages(messages, emptyText) {
      var label = typeof emptyText === 'string' ? emptyText : 'Aucun message.';
      var copy = JSON.stringify({ messages: messages || [], empty: label });
      if (copy === lastMessages) return;
      lastMessages = copy;
      messagesEl.replaceChildren();
      (messages || []).forEach(function (msg) {
        var article = document.createElement('article');
        var role = msg && msg.role === 'assistant' ? 'assistant' : 'user';
        article.className = 'msg msg-' + role;
        var labelEl = document.createElement('span');
        labelEl.className = 'role';
        labelEl.textContent = role === 'assistant' ? 'Atelier' : 'Vous';
        var text = document.createElement('div');
        text.className = 'text';
        text.textContent = msg && typeof msg.text === 'string' ? msg.text : '';
        article.appendChild(labelEl);
        article.appendChild(text);
        messagesEl.appendChild(article);
      });
      if (!messages || messages.length === 0) {
        var empty = document.createElement('p');
        empty.className = 'empty';
        empty.textContent = label;
        messagesEl.appendChild(empty);
      }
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

    function updateSubmitDisabled() {
      if (!submitBtn) return;
      submitBtn.disabled = Boolean(uploading || lastBusy || lastAccountBusy);
    }

    function renderAttachList() {
      if (!attachListEl) return;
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
        remove.disabled = uploading;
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
      }
      if (attachInput) attachInput.value = '';
      renderAttachList();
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
      if (submitBtn) submitBtn.disabled = Boolean(uploading);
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

        var renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'thread-rename';
        renameBtn.setAttribute('data-thread-id', thread.id);
        renameBtn.setAttribute('aria-label', 'Renommer ' + title);
        renameBtn.textContent = 'Renommer';
        renameBtn.addEventListener('click', function () {
          renameThread(thread);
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
        item.appendChild(renameBtn);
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
      if (submitBtn) submitBtn.disabled = Boolean(uploading);
    }

    function renderState(data) {
      renderMessages(
        data.messages,
        data.historyUnavailable && !data.lastError
          ? 'Historique indisponible pour le moment.'
          : 'Aucun message.',
      );
      if (data.title && threadTitleEl && selectedThreadId === data.threadId) {
        threadTitleEl.textContent = String(data.title);
      }
      var wasBusy = lastBusy === true || lastAccountBusy === true;
      var busy = Boolean(data.busy);
      var accountBusy = Boolean(data.accountBusy);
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
      if (submitBtn) submitBtn.disabled = busy || accountBusy || uploading;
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

    function renameThread(thread) {
      if (!thread || !thread.id) return;
      var current = thread.title || 'Nouvelle discussion';
      var proposal = window.prompt('Nouveau titre pour cette discussion', current);
      if (proposal === null) return;
      if (!String(proposal).trim()) {
        if (threadsErrorEl) threadsErrorEl.textContent = 'Le titre ne peut pas être vide.';
        return;
      }
      if (threadsErrorEl) threadsErrorEl.textContent = '';
      requestJson(threadsUrl + '/' + encodeURIComponent(thread.id) + '/rename', {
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
          if (updated && typeof updated.title === 'string') {
            thread.title = updated.title;
            if (thread.id === selectedThreadId) updateThreadTitle();
          }
          return refreshThreads();
        })
        .catch(function (err) {
          if (err && err.message !== 'auth' && threadsErrorEl) {
            threadsErrorEl.textContent = err.message;
          }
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

    if (attachInput) {
      attachInput.addEventListener('change', function () {
        addSelectedFiles(attachInput.files);
      });
    }

    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        if (!input) return;
        if (uploading) return;
        var text = input.value;
        var files = selectedFiles.slice();
        if ((!text || text.trim().length === 0) && files.length === 0) {
          if (errorEl) errorEl.textContent = 'Écrivez un message ou joignez un fichier.';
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
          return;
        }
        uploading = true;
        updateSubmitDisabled();
        if (attachInput) attachInput.disabled = true;
        renderAttachList();
        if (errorEl) errorEl.textContent = '';
        var ensureThread = selectedThreadId
          ? Promise.resolve(selectedThreadId)
          : createThread();
        var activeThreadId = '';
        ensureThread
          .then(function (threadId) {
            if (!threadId) {
              throw new Error('Aucune discussion sélectionnée.');
            }
            activeThreadId = threadId;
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
            input.value = '';
            selectedFiles = [];
            renderAttachList();
            return refreshThreads();
          })
          .then(function () {
            restartPoll();
          })
          .catch(function (err) {
            if (errorEl && err && err.message !== 'auth') {
              errorEl.textContent = err.message;
            }
          })
          .finally(function () {
            uploading = false;
            if (attachInput) attachInput.disabled = false;
            renderAttachList();
            updateSubmitDisabled();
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
