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

  function fallbackCopyText(value) {
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea');
      var attached = false;
      try {
        area.value = value;
        area.setAttribute('readonly', '');
        area.className = 'sr-only';
        document.body.appendChild(area);
        attached = true;
        area.select();
        var ok = document.execCommand('copy');
        if (ok) resolve();
        else reject(new Error('Copie impossible.'));
      } catch (err) {
        reject(err);
      } finally {
        if (attached && area.parentNode === document.body) {
          document.body.removeChild(area);
        }
      }
    });
  }

  function copyText(text) {
    var value = String(text == null ? '' : text);
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(value).catch(function () {
        return fallbackCopyText(value);
      });
    }
    return fallbackCopyText(value);
  }

  function focusableElements(container) {
    if (!container) return [];
    return container.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
  }

  function trapFocus(container, event) {
    if (!container) return;
    var focusable = focusableElements(container);
    if (!focusable || focusable.length === 0) {
      event.preventDefault();
      return;
    }
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    var active = document.activeElement;
    var inside = Boolean(container.contains && active && container.contains(active));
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

  var VIEWER_HTML_MAX_BYTES = 1024 * 1024;
  var VIEWER_ERROR_TEXT = 'Aperçu indisponible pour ce fichier.';
  var VIEWER_LOADING_TEXT = "Chargement de l'aperçu…";
  var VIEWER_UNSUPPORTED_TEXT = 'Aperçu intégré indisponible pour ce format.';
  var VIEWER_SRCDOC_CSP =
    "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
    "font-src 'self' data:; navigate-to 'none'; base-uri 'none'; form-action 'none'";
  var VIEWER_SRCDOC_META =
    '<meta http-equiv="Content-Security-Policy" content="' + VIEWER_SRCDOC_CSP + '">';

  function stripViewerDocumentNavigation(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    var nodes = doc.querySelectorAll('base, meta');
    for (var i = nodes.length - 1; i >= 0; i -= 1) {
      var el = nodes[i];
      if (!el) continue;
      var tag = el.tagName ? String(el.tagName).toUpperCase() : '';
      var equiv = typeof el.getAttribute === 'function' ? el.getAttribute('http-equiv') : '';
      var refresh = tag === 'META' && typeof equiv === 'string' && equiv.toLowerCase() === 'refresh';
      if (tag !== 'BASE' && !refresh) continue;
      if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      } else if (typeof el.remove === 'function') {
        el.remove();
      }
    }
  }

  function stripViewerHtmlNavigationFallback(text) {
    return text
      .replace(/<base\b[^>]*>/gi, '')
      .replace(/<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*>/gi, '');
  }

  function viewerSrcdocWithCsp(html) {
    var text = typeof html === 'string' ? html : '';
    if (typeof DOMParser === 'function') {
      try {
        var doc = new DOMParser().parseFromString(text, 'text/html');
        if (doc && doc.head && typeof doc.createElement === 'function') {
          var meta = doc.createElement('meta');
          meta.setAttribute('http-equiv', 'Content-Security-Policy');
          meta.setAttribute('content', VIEWER_SRCDOC_CSP);
          doc.head.insertBefore(meta, doc.head.firstChild || null);
          stripViewerDocumentNavigation(doc);
          var root = doc.documentElement;
          var doctype = doc.doctype
            ? '<!DOCTYPE ' + doc.doctype.name + '>'
            : '<!DOCTYPE html>';
          if (root && typeof root.outerHTML === 'string') {
            return doctype + root.outerHTML;
          }
        }
      } catch (e) {
        // Repli ci-dessous.
      }
    }
    return (
      '<!doctype html><html><head>' +
      VIEWER_SRCDOC_META +
      '</head><body>' +
      stripViewerHtmlNavigationFallback(text) +
      '</body></html>'
    );
  }

  function viewerTextBytes(text) {
    var value = typeof text === 'string' ? text : '';
    if (typeof TextEncoder === 'function') {
      try {
        return new TextEncoder().encode(value).length;
      } catch (e) {
        // Repli ci-dessous.
      }
    }
    if (typeof Blob === 'function') {
      try {
        return new Blob([value]).size;
      } catch (e) {
        // Repli ci-dessous.
      }
    }
    return value.length;
  }

  function isPlainViewerClick(event) {
    return (
      Boolean(event) &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    );
  }

  function isEditableViewerTarget(target) {
    if (!target) return false;
    var tag = target.tagName ? String(target.tagName).toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return target.isContentEditable === true;
  }

  function blockViewerFrameNavigation(event) {
    if (!event) return;
    var target = event.target;
    var link = null;
    if (target && typeof target.closest === 'function') {
      link = target.closest('a, area');
    } else {
      var node = target;
      while (node && node.nodeType === 1) {
        var tag = node.tagName ? String(node.tagName).toUpperCase() : '';
        if (tag === 'A' || tag === 'AREA') {
          link = node;
          break;
        }
        node = node.parentNode;
      }
    }
    if (link && typeof event.preventDefault === 'function') event.preventDefault();
  }

  function showCardPreviewError(item, img, url) {
    if (img) img.hidden = true;
    var note = document.createElement('p');
    note.className = 'file-preview-error';
    note.setAttribute('role', 'alert');
    note.textContent = VIEWER_ERROR_TEXT;
    var wrapper = img ? img.parentNode : null;
    var link = wrapper && wrapper.className === 'file-preview-link' ? wrapper : null;
    var host = link ? link.parentNode : wrapper;
    var target = link || img;
    if (host && typeof host.replaceChild === 'function') {
      host.replaceChild(note, target);
    } else if (item && typeof item.appendChild === 'function') {
      item.appendChild(note);
    }
    if (typeof fetch !== 'function' || !url) return;
    fetch(url, { credentials: 'same-origin' })
      .then(function (response) {
        if (response && response.status === 401) {
          window.location.href = '/login';
        }
      })
      .catch(function () {
        // Le message d'erreur et le telechargement restent disponibles.
      });
  }

  function viewerKind(file) {
    var name = file && typeof file.name === 'string' ? file.name.toLowerCase() : '';
    if (/\.(png|jpe?g|webp|gif)$/.test(name)) return 'image';
    if (/\.svg$/.test(name)) return 'svg';
    if (/\.html$/.test(name)) return 'html';
    if (/\.pptx$/.test(name)) return 'pptx';
    return 'other';
  }

  function viewerMetaText(file) {
    var parts = [];
    if (!file) return '';
    var size = formatSize(file.size);
    if (size) parts.push(size);
    var date = formatDate(file.modified || file.date);
    if (date) parts.push(date);
    var type = typeof file.type === 'string' ? file.type : '';
    if (!type && typeof file.name === 'string') {
      var lower = file.name.toLowerCase();
      if (/\.(png|jpe?g|webp|gif)$/.test(lower)) type = 'image';
      else if (/\.svg$/.test(lower)) type = 'image/svg+xml';
      else if (/\.html$/.test(lower)) type = 'text/html';
      else if (/\.pptx$/.test(lower)) type = 'presentation';
    }
    if (type) parts.push(type);
    return parts.join(' · ');
  }

  var GALLERY_CATEGORIES = {
    png: 'image',
    jpg: 'image',
    jpeg: 'image',
    webp: 'image',
    gif: 'image',
    svg: 'image',
    pptx: 'presentation',
    html: 'web',
  };

  function galleryCategory(file) {
    var name = file && typeof file.name === 'string' ? file.name : '';
    var lower = name.toLowerCase();
    var dot = lower.lastIndexOf('.');
    if (dot === -1) return 'other';
    var ext = lower.slice(dot + 1);
    return Object.prototype.hasOwnProperty.call(GALLERY_CATEGORIES, ext)
      ? GALLERY_CATEGORIES[ext]
      : 'other';
  }

  function galleryTimestamp(file) {
    var value = file && (file.modified || file.date);
    if (typeof value === 'number' && isFinite(value)) return value;
    var parsed = Date.parse(String(value == null ? '' : value));
    return isNaN(parsed) ? NaN : parsed;
  }

  function compareGalleryNames(a, b) {
    var aName = a && typeof a.name === 'string' ? a.name : '';
    var bName = b && typeof b.name === 'string' ? b.name : '';
    return aName.localeCompare(bName, 'fr', { numeric: true, sensitivity: 'base' });
  }

  function filterGalleryFiles(files, type) {
    var list = Array.isArray(files) ? files : [];
    if (!type || type === 'all') return list.slice();
    return list.filter(function (file) {
      return galleryCategory(file) === type;
    });
  }

  function sortGalleryFiles(files, sort) {
    var list = Array.isArray(files) ? files.slice() : [];
    var mode = sort || 'recent';
    list.sort(function (a, b) {
      var cmp = 0;
      if (mode === 'recent' || mode === 'oldest') {
        var aTime = galleryTimestamp(a);
        var bTime = galleryTimestamp(b);
        var aValid = !isNaN(aTime);
        var bValid = !isNaN(bTime);
        if (aValid && bValid) {
          cmp = mode === 'recent' ? bTime - aTime : aTime - bTime;
        } else if (aValid !== bValid) {
          cmp = aValid ? -1 : 1;
        }
      } else if (mode === 'name-desc') {
        cmp = -compareGalleryNames(a, b);
      } else if (mode === 'size-desc') {
        var aSizeD = a && typeof a.size === 'number' && isFinite(a.size) ? a.size : 0;
        var bSizeD = b && typeof b.size === 'number' && isFinite(b.size) ? b.size : 0;
        cmp = bSizeD - aSizeD;
      } else if (mode === 'size-asc') {
        var aSizeA = a && typeof a.size === 'number' && isFinite(a.size) ? a.size : 0;
        var bSizeA = b && typeof b.size === 'number' && isFinite(b.size) ? b.size : 0;
        cmp = aSizeA - bSizeA;
      } else {
        cmp = compareGalleryNames(a, b);
      }
      if (cmp === 0) {
        // Repli deterministe par nom (ordre francais, puis brut).
        cmp = compareGalleryNames(a, b);
        if (cmp === 0) {
          var aName = a && typeof a.name === 'string' ? a.name : '';
          var bName = b && typeof b.name === 'string' ? b.name : '';
          cmp = aName < bName ? -1 : aName > bName ? 1 : 0;
        }
      }
      return cmp;
    });
    return list;
  }

  function galleryStatusText(total, shown, filtered) {
    if (total === 0) return 'Aucun fichier.';
    if (shown === 0) return 'Aucun fichier pour ce filtre.';
    if (filtered) {
      return (
        shown +
        (shown > 1 ? ' fichiers affichés sur ' : ' fichier affiché sur ') +
        total +
        '.'
      );
    }
    return shown + (shown > 1 ? ' fichiers.' : ' fichier.');
  }

  function renderGallery(files, filesUrl, listEl, onOpen) {
    listEl.replaceChildren();
    files.forEach(function (file, index) {
      if (!file || typeof file.name !== 'string') return;
      var name = file.name;
      var url = filesUrl + '/' + encodeURIComponent(name);

      function openFromCard(event, trigger) {
        if (typeof onOpen !== 'function') return;
        if (!isPlainViewerClick(event)) return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        onOpen(index, trigger);
      }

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
      link.href = url;
      link.setAttribute('download', name);
      link.setAttribute('aria-haspopup', 'dialog');
      link.textContent = name;
      link.addEventListener('click', function (event) {
        openFromCard(event, link);
      });
      head.appendChild(icon);
      head.appendChild(link);

      var meta = document.createElement('div');
      meta.className = 'file-meta';
      meta.textContent = formatSize(file.size) + ' · ' + formatDate(file.modified || file.date);

      item.appendChild(head);
      item.appendChild(meta);

      if (isRasterName(name) || isRasterFile(file)) {
        var previewLink = document.createElement('a');
        previewLink.className = 'file-preview-link';
        previewLink.href = url;
        previewLink.setAttribute('download', name);
        previewLink.setAttribute('aria-haspopup', 'dialog');
        var img = document.createElement('img');
        img.className = 'file-preview';
        img.src = url;
        img.alt = 'Aperçu de ' + name;
        img.title = 'Aperçu de ' + name;
        img.loading = 'lazy';
        img.addEventListener('error', function () {
          showCardPreviewError(item, img, url);
        });
        previewLink.appendChild(img);
        previewLink.addEventListener('click', function (event) {
          openFromCard(event, previewLink);
        });
        item.appendChild(previewLink);
      }

      var actions = document.createElement('div');
      actions.className = 'file-actions';
      var download = document.createElement('a');
      download.className = 'file-download';
      download.href = url;
      download.setAttribute('download', name);
      download.setAttribute('aria-label', 'Télécharger ' + name);
      download.textContent = 'Télécharger';
      actions.appendChild(download);
      item.appendChild(actions);

      listEl.appendChild(item);
    });
  }

  var layoutMeasure = null;

  function initLayoutMetrics() {
    var root = document.documentElement;
    if (!root || !root.style || typeof root.style.setProperty !== 'function') return;
    var formEl = document.getElementById('chat-form');
    var typingEl = document.getElementById('typing');
    var errorEl = document.getElementById('error');

    function visibleHeight(node) {
      if (!node || node.hidden) return 0;
      return node.offsetHeight || 0;
    }

    function measure() {
      // Le bouton Revenir en bas passe au-dessus du composer, de l'indicateur
      // de travail et de l'erreur visibles (hauteur cumulee reelle).
      var composerH =
        visibleHeight(formEl) + visibleHeight(typingEl) + visibleHeight(errorEl);
      root.style.setProperty('--composer-h', composerH + 'px');
    }

    measure();
    layoutMeasure = measure;
    if (typeof ResizeObserver === 'function') {
      var observer = new ResizeObserver(function () {
        measure();
      });
      var observed = [formEl, typingEl, errorEl];
      for (var i = 0; i < observed.length; i += 1) {
        if (observed[i]) observer.observe(observed[i]);
      }
    }
    window.addEventListener('resize', measure);
  }

  function initGallery() {
    var gallery = document.getElementById('gallery');
    if (!gallery) return;
    var listEl = document.getElementById('gallery-list');
    var statusEl = document.getElementById('gallery-status');
    var errorEl = document.getElementById('gallery-error');
    var typeEl = document.getElementById('gallery-type');
    var sortEl = document.getElementById('gallery-sort');
    if (!listEl) return;
    var viewerDialog = document.getElementById('viewer-dialog');
    var viewerTitle = document.getElementById('viewer-title');
    var viewerBody = document.getElementById('viewer-body');
    var viewerMeta = document.getElementById('viewer-meta');
    var viewerPosition = document.getElementById('viewer-position');
    var viewerPrev = document.getElementById('viewer-prev');
    var viewerNext = document.getElementById('viewer-next');
    var viewerDownload = document.getElementById('viewer-download');
    var viewerClose = document.getElementById('viewer-close');
    var viewerBackdrop = document.getElementById('viewer-backdrop');
    var filesUrl = gallery.getAttribute('data-files-url') || '/api/me/files';
    var allFiles = [];
    var visibleFiles = [];
    var loaded = false;
    var viewerIndex = -1;
    var viewerOpen = false;
    var viewerTrigger = null;
    var viewerSeq = 0;
    var viewerInertNodes = [];

    function setViewerBackgroundInert(active) {
      if (active) {
        viewerInertNodes = [];
        var node = viewerDialog;
        while (node && document.body && node !== document.body && node.parentNode) {
          var parent = node.parentNode;
          var siblings = parent.children || [];
          for (var i = 0; i < siblings.length; i += 1) {
            var sibling = siblings[i];
            if (!sibling || sibling === node) continue;
            if (!sibling.setAttribute) continue;
            sibling.setAttribute('inert', '');
            viewerInertNodes.push(sibling);
          }
          node = parent;
        }
      } else {
        for (var j = 0; j < viewerInertNodes.length; j += 1) {
          var el = viewerInertNodes[j];
          if (el && el.removeAttribute) el.removeAttribute('inert');
        }
        viewerInertNodes = [];
      }
      if (document.body && document.body.classList) {
        document.body.classList.toggle('modal-open', Boolean(active));
      }
    }

    function showViewerMessage(text, role) {
      if (!viewerBody) return;
      var message = document.createElement('p');
      message.className = 'viewer-message';
      if (role) message.setAttribute('role', role);
      message.textContent = text;
      viewerBody.replaceChildren(message);
    }

    function renderViewerInfo(file, name) {
      if (!viewerBody) return;
      var info = document.createElement('div');
      info.className = 'viewer-info';
      var glyph = document.createElement('span');
      glyph.className = 'viewer-glyph';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.textContent = iconFor(file);
      var nameEl = document.createElement('p');
      nameEl.className = 'viewer-info-name';
      nameEl.textContent = name;
      var message = document.createElement('p');
      message.className = 'viewer-message';
      message.textContent = VIEWER_UNSUPPORTED_TEXT;
      info.appendChild(glyph);
      info.appendChild(nameEl);
      info.appendChild(message);
      viewerBody.replaceChildren(info);
    }

    function handleViewerImageError(url, seq) {
      if (seq !== viewerSeq || !viewerOpen) return;
      showViewerMessage(VIEWER_ERROR_TEXT, 'alert');
      if (typeof fetch !== 'function') return;
      fetch(url, { credentials: 'same-origin' })
        .then(function (response) {
          if (seq !== viewerSeq || !viewerOpen) return;
          if (response && response.status === 401) {
            window.location.href = '/login';
          }
        })
        .catch(function () {
          // Le message et le bouton Telecharger restent disponibles.
        });
    }

    function loadHtmlPreview(url, name, seq, declaredSize) {
      if (
        typeof declaredSize === 'number' &&
        isFinite(declaredSize) &&
        declaredSize > VIEWER_HTML_MAX_BYTES
      ) {
        showViewerMessage(VIEWER_ERROR_TEXT, 'alert');
        return;
      }
      fetch(url, { credentials: 'same-origin' })
        .then(function (response) {
          if (seq !== viewerSeq || !viewerOpen) return null;
          if (response.status === 401) {
            window.location.href = '/login';
            throw new Error('auth');
          }
          if (!response.ok) throw new Error('http');
          var headerSize = NaN;
          if (response.headers && typeof response.headers.get === 'function') {
            headerSize = Number(response.headers.get('content-length'));
          }
          if (isFinite(headerSize) && headerSize > VIEWER_HTML_MAX_BYTES) {
            throw new Error('size');
          }
          return response.text();
        })
        .then(function (text) {
          if (text == null || seq !== viewerSeq || !viewerOpen) return;
          if (viewerTextBytes(text) > VIEWER_HTML_MAX_BYTES) throw new Error('size');
          var frame = document.createElement('iframe');
          frame.className = 'viewer-frame';
          frame.setAttribute('sandbox', 'allow-same-origin');
          frame.setAttribute('referrerpolicy', 'no-referrer');
          frame.setAttribute('title', name);
          frame.srcdoc = viewerSrcdocWithCsp(text);
          frame.addEventListener('load', function () {
            try {
              var frameDoc = frame.contentDocument;
              if (!frameDoc || typeof frameDoc.addEventListener !== 'function') return;
              frameDoc.addEventListener('keydown', onViewerKeydown);
              frameDoc.addEventListener('click', blockViewerFrameNavigation, true);
              frameDoc.addEventListener('auxclick', blockViewerFrameNavigation, true);
            } catch (e) {
              // Repli silencieux si le document du cadre est inaccessible.
            }
          });
          if (viewerBody) viewerBody.replaceChildren(frame);
        })
        .catch(function (err) {
          if (seq !== viewerSeq || !viewerOpen) return;
          if (err && err.message === 'auth') return;
          showViewerMessage(VIEWER_ERROR_TEXT, 'alert');
        });
    }

    function loadSvgPreview(url, name, seq, declaredSize) {
      if (
        typeof declaredSize === 'number' &&
        isFinite(declaredSize) &&
        declaredSize > VIEWER_HTML_MAX_BYTES
      ) {
        showViewerMessage(VIEWER_ERROR_TEXT, 'alert');
        return;
      }
      fetch(url, { credentials: 'same-origin' })
        .then(function (response) {
          if (seq !== viewerSeq || !viewerOpen) return null;
          if (response.status === 401) {
            window.location.href = '/login';
            throw new Error('auth');
          }
          if (!response.ok) throw new Error('http');
          var headerSize = NaN;
          if (response.headers && typeof response.headers.get === 'function') {
            headerSize = Number(response.headers.get('content-length'));
          }
          if (isFinite(headerSize) && headerSize > VIEWER_HTML_MAX_BYTES) {
            throw new Error('size');
          }
          return response.text();
        })
        .then(function (text) {
          if (text == null || seq !== viewerSeq || !viewerOpen) return;
          if (viewerTextBytes(text) > VIEWER_HTML_MAX_BYTES) throw new Error('size');
          var img = document.createElement('img');
          img.className = 'viewer-image';
          img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
          img.alt = name;
          img.setAttribute('decoding', 'async');
          img.addEventListener('error', function () {
            handleViewerImageError(url, seq);
          });
          if (viewerBody) viewerBody.replaceChildren(img);
        })
        .catch(function (err) {
          if (seq !== viewerSeq || !viewerOpen) return;
          if (err && err.message === 'auth') return;
          showViewerMessage(VIEWER_ERROR_TEXT, 'alert');
        });
    }

    function showViewerAt(index) {
      if (!viewerBody || index < 0 || index >= visibleFiles.length) return;
      viewerIndex = index;
      var file = visibleFiles[index];
      var name = file && typeof file.name === 'string' ? file.name : '';
      var url = filesUrl + '/' + encodeURIComponent(name);
      var kind = viewerKind(file);
      var seq = (viewerSeq += 1);
      if (viewerTitle) {
        viewerTitle.textContent = name;
        viewerTitle.setAttribute('title', name);
      }
      if (viewerMeta) viewerMeta.textContent = viewerMetaText(file);
      if (viewerDownload) {
        viewerDownload.href = url;
        viewerDownload.setAttribute('download', name);
      }
      if (viewerPrev) viewerPrev.disabled = index <= 0;
      if (viewerNext) viewerNext.disabled = index >= visibleFiles.length - 1;
      if (viewerPosition) {
        viewerPosition.textContent = (index + 1) + ' sur ' + visibleFiles.length;
      }
      if (kind === 'image') {
        var img = document.createElement('img');
        img.className = 'viewer-image';
        img.src = url;
        img.alt = name;
        img.setAttribute('decoding', 'async');
        img.addEventListener('error', function () {
          handleViewerImageError(url, seq);
        });
        viewerBody.replaceChildren(img);
        return;
      }
      if (kind === 'svg') {
        showViewerMessage(VIEWER_LOADING_TEXT, 'status');
        loadSvgPreview(url, name, seq, file && file.size);
        return;
      }
      if (kind === 'html') {
        showViewerMessage(VIEWER_LOADING_TEXT, 'status');
        loadHtmlPreview(url, name, seq, file && file.size);
        return;
      }
      renderViewerInfo(file, name);
    }

    function closeViewer() {
      if (!viewerOpen) return;
      viewerOpen = false;
      viewerSeq += 1;
      if (viewerDialog) viewerDialog.hidden = true;
      if (viewerBody) viewerBody.replaceChildren();
      setViewerBackgroundInert(false);
      var trigger = viewerTrigger;
      viewerTrigger = null;
      if (trigger && typeof trigger.focus === 'function') {
        try {
          trigger.focus();
        } catch (e) {
          // Restauration du focus non critique.
        }
      }
    }

    function openViewerAt(index, trigger) {
      if (!viewerDialog) return;
      if (index < 0 || index >= visibleFiles.length) return;
      viewerTrigger = trigger || document.activeElement || null;
      viewerOpen = true;
      viewerDialog.hidden = false;
      setViewerBackgroundInert(true);
      showViewerAt(index);
      if (viewerClose && typeof viewerClose.focus === 'function') {
        try {
          viewerClose.focus();
        } catch (e) {
          // Focus initial non critique.
        }
      }
    }

    function onViewerKeydown(event) {
      if (!viewerOpen || !viewerDialog) return;
      var key = event.key;
      if (key === 'Escape' || key === 'Esc') {
        event.preventDefault();
        closeViewer();
        return;
      }
      var editable = isEditableViewerTarget(event.target);
      if (!editable && key === 'ArrowLeft') {
        if (viewerIndex > 0) {
          event.preventDefault();
          showViewerAt(viewerIndex - 1);
        }
        return;
      }
      if (!editable && key === 'ArrowRight') {
        if (viewerIndex < visibleFiles.length - 1) {
          event.preventDefault();
          showViewerAt(viewerIndex + 1);
        }
        return;
      }
      if (key === 'Tab') {
        trapFocus(viewerDialog, event);
      }
    }

    function renderCurrent() {
      if (!loaded) return;
      var type = typeEl && typeEl.value ? typeEl.value : 'all';
      var sort = sortEl && sortEl.value ? sortEl.value : 'recent';
      var visible = sortGalleryFiles(filterGalleryFiles(allFiles, type), sort);
      visibleFiles = visible;
      renderGallery(visible, filesUrl, listEl, openViewerAt);
      if (statusEl) {
        var filtered = type !== 'all';
        statusEl.textContent = galleryStatusText(allFiles.length, visible.length, filtered);
      }
    }

    if (typeEl) typeEl.addEventListener('change', renderCurrent);
    if (sortEl) sortEl.addEventListener('change', renderCurrent);
    if (viewerClose) viewerClose.addEventListener('click', closeViewer);
    if (viewerBackdrop) viewerBackdrop.addEventListener('click', closeViewer);
    if (viewerPrev) {
      viewerPrev.addEventListener('click', function () {
        if (viewerIndex > 0) showViewerAt(viewerIndex - 1);
      });
    }
    if (viewerNext) {
      viewerNext.addEventListener('click', function () {
        if (viewerIndex < visibleFiles.length - 1) {
          showViewerAt(viewerIndex + 1);
        }
      });
    }
    if (viewerDialog && typeof document.addEventListener === 'function') {
      document.addEventListener('keydown', onViewerKeydown);
    }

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
        allFiles = data && Array.isArray(data.files) ? data.files : [];
        loaded = true;
        renderCurrent();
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
    var typingLabelEl = document.getElementById('typing-label');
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
    var scrollBottomBtn = document.getElementById('scroll-bottom');
    var chatMain = chat.querySelector('.chat-main');
    var threadsPanel = document.getElementById('threads-panel');
    var barEl = document.querySelector('.bar');
    var announcerEl = document.getElementById('live-announcer');
    var selectedFiles = [];
    var uploading = false;
    var threads = [];
    var selectedThreadId = initialThreadId;
    var lastMessages = null;
    var lastBusy = null;
    var lastAccountBusy = null;
    var lastActivity = null;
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
    var offline = false;
    var announcementGeneration = -1;
    var announcedAssistants = {};
    var announcementCounter = 0;
    var lastAnnouncementText = '';
    var MAX_ATTACHMENTS = 3;
    var MAX_MESSAGE_CHARS = 4000;
    var MAX_TOASTS = 3;
    var TOAST_DURATION_MS = 4200;
    var AWAITING_MAX_MS = 660000;
    var SUGGESTIONS = [
      'Rédige un message clair pour la famille',
      'Explique-moi une chose simplement',
      'Résume un document en quelques points',
    ];

    function setText(node, value) {
      if (!node) return;
      var next = value == null ? '' : String(value);
      if (node.textContent !== next) node.textContent = next;
    }

    function setInert(node, value) {
      if (!node) return;
      if (value) node.setAttribute('inert', '');
      else node.removeAttribute('inert');
    }

    function syncOverlayInert() {
      var modalOpen = Boolean(confirmDialog && !confirmDialog.hidden);
      var drawerOpen = chat.classList.contains('drawer-open');
      setInert(chatMain, modalOpen || drawerOpen);
      setInert(threadsPanel, modalOpen);
      setInert(barEl, modalOpen);
      if (document.body) document.body.classList.toggle('modal-open', modalOpen);
    }

    function detachToast(toast) {
      if (!toast) return;
      var state = toast.__toastState;
      if (state && state.timer) {
        window.clearTimeout(state.timer);
        state.timer = null;
      }
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }

    function pauseToast(toast) {
      var state = toast && toast.__toastState;
      if (!state || !state.timer) return;
      window.clearTimeout(state.timer);
      state.timer = null;
      state.remaining = Math.max(0, state.remaining - (Date.now() - state.startedAt));
    }

    function resumeToast(toast) {
      var state = toast && toast.__toastState;
      if (!state || state.timer || !toast.parentNode) return;
      state.startedAt = Date.now();
      state.timer = window.setTimeout(function () {
        detachToast(toast);
      }, state.remaining);
    }

    function showToast(message, kind) {
      if (!toastsEl || !message) return null;
      while (toastsEl.children.length >= MAX_TOASTS) {
        detachToast(toastsEl.firstElementChild);
      }
      var toast = document.createElement('div');
      toast.className = 'toast' + (kind ? ' toast-' + kind : '');
      var text = document.createElement('span');
      text.className = 'toast-message';
      text.textContent = String(message);
      var close = document.createElement('button');
      close.type = 'button';
      close.className = 'toast-close';
      close.setAttribute('aria-label', 'Fermer la notification');
      close.textContent = '×';
      close.addEventListener('click', function () {
        detachToast(toast);
      });
      toast.appendChild(text);
      toast.appendChild(close);
      toast.addEventListener('mouseenter', function () {
        pauseToast(toast);
      });
      toast.addEventListener('mouseleave', function () {
        resumeToast(toast);
      });
      toast.addEventListener('focusin', function () {
        pauseToast(toast);
      });
      toast.addEventListener('focusout', function (event) {
        if (!event.relatedTarget || !toast.contains(event.relatedTarget)) resumeToast(toast);
      });
      toast.__toastState = {
        remaining: TOAST_DURATION_MS,
        startedAt: Date.now(),
        timer: null,
      };
      toastsEl.appendChild(toast);
      toast.__toastState.timer = window.setTimeout(function () {
        detachToast(toast);
      }, TOAST_DURATION_MS);
      return toast;
    }

    function showOffline() {
      if (offline) return;
      offline = true;
      // #status (role=status) est l'unique canal d'annonce du hors-ligne :
      // aucun toast (le conteneur #toasts est un live region).
      setText(statusEl, 'Connexion perdue, nouvelle tentative…');
    }

    function clearOffline() {
      offline = false;
      if (statusEl && statusEl.textContent === 'Connexion perdue, nouvelle tentative…') {
        setText(statusEl, 'Prêt.');
      }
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
      syncOverlayInert();
      var focusables = threadsPanel ? focusableElements(threadsPanel) : [];
      var target = drawerClose || focusables[0] || null;
      if (target && typeof target.focus === 'function') {
        try {
          target.focus();
        } catch (e) {
          // Focus initial du tiroir non critique.
        }
      }
    }

    function closeDrawer(restoreFocus) {
      var wasOpen = chat.classList.contains('drawer-open');
      chat.classList.remove('drawer-open');
      if (drawerToggle) drawerToggle.setAttribute('aria-expanded', 'false');
      if (drawerBackdrop) drawerBackdrop.hidden = true;
      syncOverlayInert();
      if (wasOpen && restoreFocus !== false && drawerToggle && typeof drawerToggle.focus === 'function') {
        try {
          drawerToggle.focus();
        } catch (e) {
          // Restauration du focus non critique.
        }
      }
    }

    function isNearBottom() {
      if (!messagesEl) return true;
      return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
    }

    function prefersReducedMotion() {
      return (
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
    }

    function updateScrollBottomButton() {
      if (!scrollBottomBtn || !messagesEl) return;
      var hasMessages = Boolean(
        messagesEl.querySelector && messagesEl.querySelector('.msg'),
      );
      scrollBottomBtn.hidden = !(hasMessages && !isNearBottom());
    }

    function scrollToBottom() {
      if (!messagesEl) return;
      var behavior = prefersReducedMotion() ? 'auto' : 'smooth';
      if (typeof messagesEl.scrollTo === 'function') {
        messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: behavior });
      } else {
        messagesEl.scrollTop = messagesEl.scrollHeight;
      }
      updateScrollBottomButton();
    }

    if (messagesEl && !scrollBound) {
      scrollBound = true;
      messagesEl.addEventListener('scroll', function () {
        messagesEl.setAttribute('data-near-bottom', isNearBottom() ? 'true' : 'false');
        updateScrollBottomButton();
      });
    }

    if (scrollBottomBtn) {
      scrollBottomBtn.addEventListener('click', function () {
        scrollToBottom();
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
      updateScrollBottomButton();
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
      if (typingLabelEl) setText(typingLabelEl, lastActivity || "L'atelier travaille…");
      if (typingEl) typingEl.hidden = !(lastBusy === true || awaitingReply === true);
      if (typeof layoutMeasure === 'function') layoutMeasure();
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
      }
      if (attachInput) attachInput.value = '';
      renderAttachList();
    }

    function renderNoThreadState() {
      viewGeneration += 1;
      announcementGeneration = -1;
      announcedAssistants = {};
      lastMessages = null;
      lastBusy = false;
      lastAccountBusy = false;
      lastActivity = null;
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
      updateScrollBottomButton();
      setText(statusEl, 'Prêt.');
      setText(errorEl, '');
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

    function truncateAnnouncement(text) {
      var clean = String(text == null ? '' : text)
        .replace(/\s+/g, ' ')
        .trim();
      if (clean.length > 200) return clean.slice(0, 199) + '…';
      return clean;
    }

    function nextAnnouncementText(previous, summary) {
      var message = 'Nouvelle réponse de l’atelier : ' + summary;
      if (message === previous) message += '\u200B';
      return message;
    }

    function announceReply(text) {
      if (!announcerEl) return;
      var summary = truncateAnnouncement(text);
      if (!summary) return;
      announcementCounter += 1;
      var message = nextAnnouncementText(lastAnnouncementText, summary);
      lastAnnouncementText = message;
      // Nouveau noeud a chaque annonce : un texte identique a la reponse
      // precedente declenche quand meme une annonce (setText dedupliquerait).
      if (typeof announcerEl.replaceChildren === 'function') {
        announcerEl.replaceChildren();
      } else {
        while (announcerEl.firstChild) announcerEl.removeChild(announcerEl.firstChild);
      }
      var node = document.createElement('span');
      node.setAttribute('data-announcement', String(announcementCounter));
      node.textContent = message;
      announcerEl.appendChild(node);
    }

    function announceAssistantUpdates(messages, isFinal) {
      var list = Array.isArray(messages) ? messages : [];
      var assistants = [];
      for (var i = 0; i < list.length; i += 1) {
        var message = list[i];
        if (message && message.role === 'assistant') {
          assistants.push({
            index: i,
            text: typeof message.text === 'string' ? message.text : '',
          });
        }
      }
      if (announcementGeneration !== viewGeneration) {
        announcementGeneration = viewGeneration;
        announcedAssistants = {};
        for (var b = 0; b < assistants.length; b += 1) {
          announcedAssistants[assistants[b].index] = {
            spoke: assistants[b].text,
            final: true,
          };
        }
        return;
      }
      for (var a = 0; a < assistants.length; a += 1) {
        var entry = assistants[a];
        var prior = announcedAssistants[entry.index];
        if (!prior) {
          announcedAssistants[entry.index] = {
            spoke: entry.text,
            final: Boolean(isFinal),
          };
          announceReply(entry.text);
        } else if (isFinal && prior.spoke !== entry.text) {
          prior.spoke = entry.text;
          prior.final = true;
          announceReply(entry.text);
        }
      }
    }

    function resetThreadView() {
      viewGeneration += 1;
      announcementGeneration = -1;
      announcedAssistants = {};
      lastMessages = null;
      lastBusy = null;
      lastAccountBusy = null;
      lastActivity = null;
      clearAwaitingReply();
      pendingSent = null;
      messageStamps = [];
      previousMessages = [];
      messagesEl.replaceChildren();
      updateScrollBottomButton();
      setText(statusEl, 'Prêt.');
      setText(errorEl, '');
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
      var activity =
        typeof data.activity === 'string' && data.activity.trim() ? data.activity : null;
      lastActivity = activity;
      var nextStatus = 'Prêt.';
      if (busy) nextStatus = activity || "L'agent travaille encore…";
      else if (accountBusy) nextStatus = 'Une réponse est déjà en cours dans une autre discussion.';
      else if (data.recovering || awaitingReply) nextStatus = "Réponse en attente de l'agent…";
      setText(statusEl, nextStatus);
      setText(errorEl, data.lastError ? String(data.lastError) : '');
      announceAssistantUpdates(
        data.messages,
        !busy && !accountBusy && !data.recovering && !awaitingReply,
      );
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
          clearOffline();
          var becameIdle = renderState(data);
          if (becameIdle) refreshThreads().catch(function () {});
          schedule(data.busy || data.accountBusy || awaitingReply ? 1200 : 3000);
        })
        .catch(function (err) {
          if (err && err.message === 'auth') {
            if (generation === pollGeneration && threadId === selectedThreadId) clearOffline();
            return;
          }
          // Reponse tardive d'un fil abandonne : ne pas toucher l'etat courant.
          if (generation !== pollGeneration || threadId !== selectedThreadId) return;
          // Une reponse HTTP (meme 404/500) prouve que le serveur repond :
          // l'etat hors-ligne ne vaut que pour un echec reseau de fetch.
          var httpResponse = Boolean(err && typeof err.status === 'number');
          if (httpResponse) clearOffline();
          if (err && err.status === 404) {
            if (generation === pollGeneration) {
              refreshThreads()
                .then(function (result) {
                  if (result && result.selectionChanged) restartPoll();
                  else schedule(3000);
                })
                .catch(function (refreshErr) {
                  if (!refreshErr || typeof refreshErr.status !== 'number') showOffline();
                  schedule(4000);
                });
            }
            return;
          }
          if (!httpResponse) showOffline();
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
          }
        });
    }

    function settleConfirm(value) {
      if (!pendingConfirm) return;
      var resolve = pendingConfirm;
      pendingConfirm = null;
      if (confirmDialog) confirmDialog.hidden = true;
      syncOverlayInert();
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
      syncOverlayInert();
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
      trapFocus(confirmDialog, event);
    }

    function trapDrawerFocus(event) {
      if (!threadsPanel || !chat.classList.contains('drawer-open')) return;
      trapFocus(threadsPanel, event);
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
            // #error[role=alert] porte deja ce texte : pas de toast en double.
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

    var desktopQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(min-width: 860px)')
        : null;
    function handleDesktopQuery() {
      if (desktopQuery && desktopQuery.matches && chat.classList.contains('drawer-open')) {
        closeDrawer(false);
      }
    }
    if (desktopQuery) {
      if (typeof desktopQuery.addEventListener === 'function') {
        desktopQuery.addEventListener('change', handleDesktopQuery);
      } else if (typeof desktopQuery.addListener === 'function') {
        desktopQuery.addListener(handleDesktopQuery);
      }
    }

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
        if (confirmDialog && !confirmDialog.hidden) {
          trapConfirmFocus(event);
          return;
        }
        if (chat.classList.contains('drawer-open')) trapDrawerFocus(event);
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
        }
      });
  }

  initLayoutMetrics();
  initChat();
  initGallery();
})();
