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

  function folderParent(path) {
    var value = typeof path === 'string' ? path : '';
    var index = value.lastIndexOf('/');
    return index === -1 ? '' : value.slice(0, index);
  }

  function folderName(path) {
    var value = typeof path === 'string' ? path : '';
    var index = value.lastIndexOf('/');
    return index === -1 ? value : value.slice(index + 1);
  }

  function fileFolder(name) {
    return folderParent(typeof name === 'string' ? name : '');
  }

  function folderChildren(folders, parent) {
    var list = Array.isArray(folders) ? folders : [];
    var wanted = typeof parent === 'string' ? parent : '';
    var out = [];
    for (var i = 0; i < list.length; i += 1) {
      var path = list[i];
      if (typeof path !== 'string' || path.length === 0) continue;
      if (folderParent(path) !== wanted) continue;
      out.push(path);
    }
    out.sort(function (a, b) {
      var cmp = compareGalleryNames({ name: folderName(a) }, { name: folderName(b) });
      if (cmp !== 0) return cmp;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    return out;
  }

  function filesInFolder(files, folder) {
    var list = Array.isArray(files) ? files : [];
    var wanted = typeof folder === 'string' ? folder : '';
    return list.filter(function (file) {
      return file && typeof file.name === 'string' && fileFolder(file.name) === wanted;
    });
  }

  function folderFileCount(files, folder) {
    var list = Array.isArray(files) ? files : [];
    var prefix = (typeof folder === 'string' ? folder : '') + '/';
    var count = 0;
    for (var i = 0; i < list.length; i += 1) {
      var file = list[i];
      if (file && typeof file.name === 'string' && file.name.indexOf(prefix) === 0) count += 1;
    }
    return count;
  }

  function folderCountText(count) {
    return count + (count > 1 ? ' fichiers' : ' fichier');
  }

  function folderDeleteMessage(path, count) {
    var name = typeof path === 'string' ? path : '';
    var files = typeof count === 'number' && isFinite(count) && count > 0 ? Math.floor(count) : 0;
    var lines = ['Dossier : ' + name];
    if (files > 0) {
      lines.push(files + ' ' + (files > 1 ? 'fichiers listés' : 'fichier listé') + ' sous ce dossier.');
    }
    lines.push('Le dossier et tout son contenu seront supprimés définitivement.');
    return lines.join('\n');
  }

  function renderFolderList(container, folders, files, currentPath, opts) {
    if (!container) return;
    if (typeof container.replaceChildren === 'function') container.replaceChildren();
    else container.children = [];
    var options = opts || {};
    var children = folderChildren(folders, currentPath);
    for (var i = 0; i < children.length; i += 1) {
      var path = children[i];
      var item = document.createElement('li');
      item.className = 'folder';
      item.setAttribute('data-path', path);
      if (options.account) item.setAttribute('data-account', options.account);
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'folder-open';
      button.setAttribute('data-path', path);
      if (options.account) button.setAttribute('data-account', options.account);
      button.setAttribute('aria-label', 'Ouvrir le dossier ' + path);
      var icon = document.createElement('span');
      icon.className = 'folder-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '📁';
      var nameEl = document.createElement('span');
      nameEl.className = 'folder-name';
      nameEl.textContent = folderName(path);
      var countEl = document.createElement('span');
      countEl.className = 'folder-count';
      countEl.textContent = folderCountText(folderFileCount(files, path));
      button.appendChild(icon);
      button.appendChild(nameEl);
      button.appendChild(countEl);
      (function (target) {
        function open(event) {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          if (typeof options.onOpen === 'function') options.onOpen(target);
        }
        button.addEventListener('click', open);
        button.addEventListener('keydown', function (event) {
          var key = event && event.key;
          if (key === 'Enter' || key === ' ' || key === 'Spacebar') open(event);
        });
      })(path);
      item.appendChild(button);
      var deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'folder-delete';
      deleteBtn.setAttribute('data-path', path);
      if (options.account) deleteBtn.setAttribute('data-account', options.account);
      deleteBtn.setAttribute('aria-label', 'Supprimer le dossier ' + path);
      deleteBtn.setAttribute('title', 'Supprimer le dossier ' + path);
      if (typeof document.createElementNS === 'function') {
        deleteBtn.appendChild(svgIcon('trash', 16));
      } else {
        deleteBtn.textContent = 'Supprimer';
      }
      (function (target, button) {
        button.addEventListener('click', function (event) {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
          if (typeof options.onDelete === 'function') options.onDelete(target, button);
        });
      })(path, deleteBtn);
      item.appendChild(deleteBtn);
      container.appendChild(item);
    }
  }

  function renderFolderBreadcrumb(navEl, currentPath, account, onOpen) {
    if (!navEl) return;
    if (typeof navEl.replaceChildren === 'function') navEl.replaceChildren();
    else navEl.children = [];
    if (!currentPath) {
      navEl.hidden = true;
      return;
    }
    navEl.hidden = false;
    var list = document.createElement('ol');
    list.className = 'folder-breadcrumb-list';
    function makeButton(label, target) {
      var item = document.createElement('li');
      item.className = 'folder-crumb-item';
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'folder-crumb';
      button.setAttribute('data-path', target);
      if (account) button.setAttribute('data-account', account);
      button.textContent = label;
      button.addEventListener('click', function (event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof onOpen === 'function') onOpen(target);
      });
      item.appendChild(button);
      return item;
    }
    function makeSeparator() {
      var item = document.createElement('li');
      item.className = 'folder-crumb-sep';
      item.setAttribute('aria-hidden', 'true');
      item.textContent = '›';
      return item;
    }
    function makeCurrent(label) {
      var item = document.createElement('li');
      item.className = 'folder-crumb-item';
      var span = document.createElement('span');
      span.className = 'folder-crumb-current';
      span.setAttribute('aria-current', 'page');
      span.textContent = label;
      item.appendChild(span);
      return item;
    }
    list.appendChild(makeButton('Tous les fichiers', ''));
    var segments = currentPath.split('/').filter(function (segment) {
      return segment.length > 0;
    });
    var prefix = [];
    for (var i = 0; i < segments.length; i += 1) {
      prefix.push(segments[i]);
      list.appendChild(makeSeparator());
      if (i === segments.length - 1) list.appendChild(makeCurrent(segments[i]));
      else list.appendChild(makeButton(segments[i], prefix.join('/')));
    }
    navEl.appendChild(list);
  }

  var galleryHooks = null;

  function hasClass(node, cls) {
    if (!node) return false;
    if (node.classList && typeof node.classList.contains === 'function') {
      return node.classList.contains(cls);
    }
    var value = node.className;
    if (typeof value !== 'string') return false;
    return (' ' + value + ' ').indexOf(' ' + cls + ' ') !== -1;
  }

  function collectByClass(node, cls, out) {
    var result = out || [];
    var children = node && node.children ? node.children : [];
    for (var i = 0; i < children.length; i += 1) {
      var child = children[i];
      if (!child) continue;
      if (hasClass(child, cls)) result.push(child);
      collectByClass(child, cls, result);
    }
    return result;
  }

  function setSelectedClass(node, selected) {
    if (!node) return;
    if (node.classList && typeof node.classList.toggle === 'function') {
      node.classList.toggle('selected', Boolean(selected));
      return;
    }
    var base =
      typeof node.className === 'string'
        ? node.className.replace(/\bselected\b/g, '').replace(/\s+/g, ' ').trim()
        : 'file';
    node.className = selected ? (base ? base + ' selected' : 'selected') : base;
  }

  function isNodeAttached(node) {
    if (!node) return false;
    var body = typeof document !== 'undefined' ? document.body : null;
    if (!body) return true;
    if (typeof body.contains === 'function') return body.contains(node);
    var current = node;
    while (current) {
      if (current === body) return true;
      current = current.parentNode || null;
    }
    return false;
  }

  function deleteDialogMessage(labels) {
    var list = Array.isArray(labels) ? labels : [];
    var count = list.length;
    var header =
      'Supprimer ' +
      count +
      ' fichier' +
      (count > 1 ? 's' : '') +
      ' ? Cette action est définitive.';
    if (count === 0) return header;
    var shown = list.slice(0, 5);
    var names = shown.join(', ') + (count > 5 ? ' …' : '');
    return header + '\n' + names;
  }

  // URL d'un fichier relatif (chemin `dossier/fichier.ext`) : chaque segment
  // est encode separement, les `/` restent des separateurs.
  function filePathUrl(filesUrl, name) {
    var encoded = String(name)
      .split('/')
      .map(function (segment) {
        return encodeURIComponent(segment);
      })
      .join('/');
    return filesUrl + '/' + encoded;
  }

  function renderGallery(files, filesUrl, listEl, onOpen) {
    listEl.replaceChildren();
    files.forEach(function (file, index) {
      if (!file || typeof file.name !== 'string') return;
      var name = file.name;
      var url = filePathUrl(filesUrl, name);
      var selected = Boolean(galleryHooks && galleryHooks.isSelected && galleryHooks.isSelected(name));

      function openFromCard(event, trigger) {
        if (typeof onOpen !== 'function') return;
        if (!isPlainViewerClick(event)) return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        onOpen(index, trigger);
      }

      var item = document.createElement('li');
      item.className = selected ? 'file selected' : 'file';
      item.setAttribute('data-name', name);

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

      item.appendChild(head);

      var selectLabel = document.createElement('label');
      selectLabel.className = 'file-select-label';
      var selectBox = document.createElement('input');
      selectBox.type = 'checkbox';
      selectBox.className = 'file-select';
      selectBox.setAttribute('aria-label', 'Sélectionner ' + name);
      selectBox.setAttribute('data-name', name);
      selectBox.checked = selected;
      if (galleryHooks && typeof galleryHooks.onSelect === 'function') {
        selectBox.addEventListener('change', function () {
          galleryHooks.onSelect(name, Boolean(selectBox.checked));
        });
      }
      selectLabel.appendChild(selectBox);
      item.appendChild(selectLabel);

      var meta = document.createElement('div');
      meta.className = 'file-meta';
      meta.textContent = formatSize(file.size) + ' · ' + formatDate(file.modified || file.date);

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
      var deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'file-delete';
      deleteBtn.setAttribute('aria-label', 'Supprimer ' + name);
      deleteBtn.setAttribute('title', 'Supprimer ' + name);
      if (typeof document.createElementNS === 'function') {
        deleteBtn.appendChild(svgIcon('trash', 16));
      } else {
        deleteBtn.textContent = 'Supprimer';
      }
      deleteBtn.addEventListener('click', function (event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
        if (galleryHooks && typeof galleryHooks.onDelete === 'function') {
          galleryHooks.onDelete(name, deleteBtn);
        }
      });
      actions.appendChild(deleteBtn);
      item.appendChild(actions);

      listEl.appendChild(item);
    });
  }

  function createDeleteDialog(cfg) {
    var dialog = cfg && cfg.dialog;
    if (!dialog) return null;
    var backdrop = cfg.backdrop || null;
    var textEl = cfg.text || null;
    var cancelBtn = cfg.cancel || null;
    var confirmBtn = cfg.confirm || null;
    var isOpen = false;
    var pending = [];
    var trigger = null;
    var inertNodes = [];

    function setBackgroundInert(active) {
      var body = typeof document !== 'undefined' ? document.body : null;
      if (active) {
        inertNodes = [];
        var node = dialog;
        while (node && body && node !== body && node.parentNode) {
          var parent = node.parentNode;
          var siblings = parent.children || [];
          for (var i = 0; i < siblings.length; i += 1) {
            var sibling = siblings[i];
            if (!sibling || sibling === node) continue;
            if (!sibling.setAttribute) continue;
            sibling.setAttribute('inert', '');
            inertNodes.push(sibling);
          }
          node = parent;
        }
      } else {
        for (var j = 0; j < inertNodes.length; j += 1) {
          var el = inertNodes[j];
          if (el && el.removeAttribute) el.removeAttribute('inert');
        }
        inertNodes = [];
      }
      if (body && body.classList) body.classList.toggle('modal-open', Boolean(active));
    }

    function open(items, labels, trig) {
      pending = Array.isArray(items) ? items.slice() : [];
      trigger =
        trig ||
        (typeof document !== 'undefined' && document.activeElement ? document.activeElement : null);
      if (textEl) textEl.textContent = deleteDialogMessage(labels);
      if (confirmBtn) confirmBtn.disabled = false;
      isOpen = true;
      dialog.hidden = false;
      setBackgroundInert(true);
      if (cancelBtn && typeof cancelBtn.focus === 'function') {
        try {
          cancelBtn.focus();
        } catch (e) {
          // Focus initial non critique.
        }
      }
    }

    function close(restoreFocus) {
      if (!isOpen) return;
      isOpen = false;
      dialog.hidden = true;
      setBackgroundInert(false);
      pending = [];
      var previous = trigger;
      trigger = null;
      if (
        restoreFocus !== false &&
        previous &&
        typeof previous.focus === 'function' &&
        isNodeAttached(previous)
      ) {
        try {
          previous.focus();
        } catch (e) {
          // Restauration du focus non critique.
        }
      }
    }

    function handleKeydown(event) {
      if (!isOpen) return false;
      if (event.key === 'Escape' || event.key === 'Esc') {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        close(true);
        return true;
      }
      if (event.key === 'Tab') {
        trapFocus(dialog, event);
        return true;
      }
      return false;
    }

    function confirmDelete() {
      if (!isOpen) return;
      var items = pending.slice();
      if (items.length === 0) {
        close(true);
        return;
      }
      if (confirmBtn) confirmBtn.disabled = true;
      cfg.onConfirm(items, {
        close: close,
        done: function () {
          if (confirmBtn) confirmBtn.disabled = false;
        },
        isOpen: function () {
          return isOpen;
        },
      });
    }

    if (backdrop) backdrop.addEventListener('click', function () { close(true); });
    if (cancelBtn) cancelBtn.addEventListener('click', function () { close(true); });
    if (confirmBtn) confirmBtn.addEventListener('click', confirmDelete);

    return {
      open: open,
      close: close,
      handleKeydown: handleKeydown,
      isOpen: function () {
        return isOpen;
      },
    };
  }

  // Modale de confirmation dediee a la suppression recursive d'un dossier
  // (ADR-0097) : meme contrat que createDeleteDialog (role dialog, inert de
  // l'arriere-plan, piege Tab, Echap/backdrop/Annuler, focus initial sur
  // Annuler, focus rendu au declencheur, tout en textContent).
  function createFolderDeleteDialog(cfg) {
    var dialog = cfg && cfg.dialog;
    if (!dialog) return null;
    var backdrop = cfg.backdrop || null;
    var textEl = cfg.text || null;
    var cancelBtn = cfg.cancel || null;
    var confirmBtn = cfg.confirm || null;
    var isOpen = false;
    var currentPath = '';
    var trigger = null;
    var inertNodes = [];

    function setBackgroundInert(active) {
      var body = typeof document !== 'undefined' ? document.body : null;
      if (active) {
        inertNodes = [];
        var node = dialog;
        while (node && body && node !== body && node.parentNode) {
          var parent = node.parentNode;
          var siblings = parent.children || [];
          for (var i = 0; i < siblings.length; i += 1) {
            var sibling = siblings[i];
            if (!sibling || sibling === node) continue;
            if (!sibling.setAttribute) continue;
            sibling.setAttribute('inert', '');
            inertNodes.push(sibling);
          }
          node = parent;
        }
      } else {
        for (var j = 0; j < inertNodes.length; j += 1) {
          var el = inertNodes[j];
          if (el && el.removeAttribute) el.removeAttribute('inert');
        }
        inertNodes = [];
      }
      if (body && body.classList) body.classList.toggle('modal-open', Boolean(active));
    }

    function open(path, message, trig) {
      currentPath = typeof path === 'string' ? path : '';
      trigger =
        trig ||
        (typeof document !== 'undefined' && document.activeElement ? document.activeElement : null);
      if (textEl) textEl.textContent = message || folderDeleteMessage(currentPath, 0);
      if (confirmBtn) confirmBtn.disabled = false;
      isOpen = true;
      dialog.hidden = false;
      setBackgroundInert(true);
      if (cancelBtn && typeof cancelBtn.focus === 'function') {
        try {
          cancelBtn.focus();
        } catch (e) {
          // Focus initial non critique.
        }
      }
    }

    function close(restoreFocus) {
      if (!isOpen) return;
      isOpen = false;
      dialog.hidden = true;
      setBackgroundInert(false);
      currentPath = '';
      var previous = trigger;
      trigger = null;
      if (
        restoreFocus !== false &&
        previous &&
        typeof previous.focus === 'function' &&
        isNodeAttached(previous)
      ) {
        try {
          previous.focus();
        } catch (e) {
          // Restauration du focus non critique.
        }
      }
    }

    function handleKeydown(event) {
      if (!isOpen) return false;
      if (event.key === 'Escape' || event.key === 'Esc') {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        close(true);
        return true;
      }
      if (event.key === 'Tab') {
        trapFocus(dialog, event);
        return true;
      }
      return false;
    }

    function confirmDelete() {
      if (!isOpen) return;
      var path = currentPath;
      if (confirmBtn) confirmBtn.disabled = true;
      cfg.onConfirm(path, {
        close: close,
        done: function () {
          if (confirmBtn) confirmBtn.disabled = false;
        },
        isOpen: function () {
          return isOpen;
        },
      });
    }

    if (backdrop) backdrop.addEventListener('click', function () { close(true); });
    if (cancelBtn) cancelBtn.addEventListener('click', function () { close(true); });
    if (confirmBtn) confirmBtn.addEventListener('click', confirmDelete);

    return {
      open: open,
      close: close,
      handleKeydown: handleKeydown,
      isOpen: function () {
        return isOpen;
      },
    };
  }

  function triggerBlobDownload(blob, filename) {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    var objectUrl = URL.createObjectURL(blob);
    var anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    if (anchor.style) anchor.style.display = 'none';
    if (document.body && typeof document.body.appendChild === 'function') {
      document.body.appendChild(anchor);
    }
    try {
      if (typeof anchor.click === 'function') anchor.click();
    } finally {
      if (anchor.parentNode && typeof anchor.parentNode.removeChild === 'function') {
        anchor.parentNode.removeChild(anchor);
      }
      var revoke = function () {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch (e) {
          // Liberation non critique.
        }
      };
      if (typeof setTimeout === 'function') setTimeout(revoke, 1000);
      else revoke();
    }
  }

  function downloadSelectedFiles(cfg) {
    var button = cfg.button || null;
    var errorEl = cfg.errorEl || null;
    var actionStatusEl = cfg.actionStatusEl || null;
    var count = typeof cfg.count === 'number' ? cfg.count : 0;
    var skipped = 0;
    if (button) button.disabled = true;
    if (errorEl) errorEl.textContent = '';
    function finish() {
      if (typeof cfg.restore === 'function') cfg.restore();
      else if (button) button.disabled = false;
    }
    fetch(cfg.url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/zip, application/json',
        'X-CSRF-Token': cfg.csrf,
      },
      body: JSON.stringify(cfg.payload),
    })
      .then(function (response) {
        if (response.status === 401) {
          window.location.href = '/login';
          throw new Error('auth');
        }
        if (response.headers && typeof response.headers.get === 'function') {
          var rawSkipped = response.headers.get('X-Files-Skipped');
          var parsedSkipped = parseInt(rawSkipped, 10);
          if (isFinite(parsedSkipped) && parsedSkipped > 0) skipped = parsedSkipped;
        }
        var skippedMessage =
          skipped > 0
            ? ' ' +
              skipped +
              ' fichier' +
              (skipped > 1 ? 's' : '') +
              ' ignoré' +
              (skipped > 1 ? 's' : '') +
              '.'
            : '';
        if (!response.ok) {
          var parse =
            typeof response.json === 'function' ? response.json() : Promise.resolve(null);
          return parse
            .catch(function () {
              return null;
            })
            .then(function (data) {
              var message =
                data && typeof data.error === 'string'
                  ? data.error
                  : 'HTTP ' + response.status;
              throw new Error(message + skippedMessage);
            });
        }
        var filename = cfg.fallbackName;
        if (response.headers && typeof response.headers.get === 'function') {
          var disposition = response.headers.get('Content-Disposition') || '';
          var match = /filename="([^"]+)"/.exec(disposition);
          if (match && match[1]) filename = match[1];
        }
        var readBlob =
          typeof response.blob === 'function'
            ? response.blob()
            : Promise.reject(new Error('Réponse invalide.'));
        return readBlob.then(function (blob) {
          triggerBlobDownload(blob, filename);
          var downloaded = Math.max(0, count - skipped);
          if (actionStatusEl) {
            var message =
              downloaded +
              ' fichier' +
              (downloaded > 1 ? 's' : '') +
              ' téléchargé' +
              (downloaded > 1 ? 's' : '') +
              '.';
            if (skippedMessage) message += skippedMessage;
            actionStatusEl.textContent = message;
          }
          if (errorEl) errorEl.textContent = '';
        });
      })
      .catch(function (err) {
        if (err && err.message === 'auth') return;
        if (errorEl) {
          errorEl.textContent =
            'Téléchargement impossible.' + (err && err.message ? ' ' + err.message : '');
        }
      })
      .then(finish);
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
    var foldersEl = document.getElementById('gallery-folders');
    var breadcrumbEl = document.getElementById('gallery-breadcrumb');
    var allFiles = [];
    var allFolders = [];
    var currentPath = '';
    var visibleFiles = [];
    var loaded = false;
    var viewerIndex = -1;
    var viewerOpen = false;
    var viewerTrigger = null;
    var viewerSeq = 0;
    var viewerInertNodes = [];
    var viewerOpenName = '';
    var selectAllEl = document.getElementById('gallery-select-all');
    var selectedCountEl = document.getElementById('gallery-selected-count');
    var downloadSelectedBtn = document.getElementById('gallery-download-selected');
    var deleteSelectedBtn = document.getElementById('gallery-delete-selected');
    var actionStatusEl = document.getElementById('gallery-action-status');
    var downloadUrl = gallery.getAttribute('data-download-url') || '/api/me/files/download';
    var meta = typeof document.querySelector === 'function' ? document.querySelector('meta[name="csrf-token"]') : null;
    var csrf = meta && typeof meta.getAttribute === 'function' ? meta.getAttribute('content') || '' : '';
    var selectedFiles = new Set();
    var loadSeq = 0;
    var deleteDialog = null;
    var deleteSingle = null;
    var folderDeleteDialog = null;
    var downloading = false;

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
      viewerOpenName = name;
      var url = filePathUrl(filesUrl, name);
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
      viewerOpenName = '';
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
      if (folderDeleteDialog && folderDeleteDialog.isOpen()) {
        folderDeleteDialog.handleKeydown(event);
        return;
      }
      if (deleteDialog && deleteDialog.isOpen()) {
        deleteDialog.handleKeydown(event);
        return;
      }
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

    function visibleSelectedNames() {
      var names = [];
      for (var i = 0; i < visibleFiles.length; i += 1) {
        var name = visibleFiles[i] && visibleFiles[i].name;
        if (typeof name === 'string' && selectedFiles.has(name)) names.push(name);
      }
      return names;
    }

    function updateSelectionUI() {
      var visibleNames = [];
      for (var i = 0; i < visibleFiles.length; i += 1) {
        var name = visibleFiles[i] && visibleFiles[i].name;
        if (typeof name === 'string') visibleNames.push(name);
      }
      var selectedCount = 0;
      for (var j = 0; j < visibleNames.length; j += 1) {
        if (selectedFiles.has(visibleNames[j])) selectedCount += 1;
      }
      if (selectAllEl) {
        selectAllEl.checked = visibleNames.length > 0 && selectedCount === visibleNames.length;
        selectAllEl.indeterminate = selectedCount > 0 && selectedCount < visibleNames.length;
        selectAllEl.disabled = visibleNames.length === 0;
      }
      if (selectedCountEl) {
        selectedCountEl.textContent =
          selectedCount + (selectedCount > 1 ? ' sélectionnés' : ' sélectionné');
      }
      if (downloadSelectedBtn) {
        downloadSelectedBtn.disabled = selectedCount === 0 || downloading;
      }
      if (deleteSelectedBtn) deleteSelectedBtn.disabled = selectedCount === 0;
      var cards = collectByClass(listEl, 'file');
      for (var k = 0; k < cards.length; k += 1) {
        var card = cards[k];
        var boxes = collectByClass(card, 'file-select');
        var selected = false;
        for (var m = 0; m < boxes.length; m += 1) {
          var box = boxes[m];
          var boxName = box.getAttribute ? box.getAttribute('data-name') : null;
          if (boxName === null) boxName = box.name || '';
          selected = selectedFiles.has(boxName);
          box.checked = selected;
        }
        setSelectedClass(card, selected);
      }
    }

    function openGalleryDeleteDialog(names, trigger) {
      if (!deleteDialog) return;
      var list = Array.isArray(names) ? names.slice() : [];
      if (list.length === 0) return;
      var single = Boolean(list.length === 1 && trigger && hasClass(trigger, 'file-delete'));
      var index = -1;
      if (single) {
        for (var i = 0; i < visibleFiles.length; i += 1) {
          if (visibleFiles[i] && visibleFiles[i].name === list[0]) {
            index = i;
            break;
          }
        }
      }
      deleteSingle = single ? { name: list[0], index: index } : null;
      deleteDialog.open(list, list, trigger);
    }

    function focusGalleryAfterDelete(single) {
      var cards = listEl && listEl.children ? listEl.children : [];
      var index = single && typeof single.index === 'number' ? single.index : -1;
      var target = null;
      if (cards.length > 0) {
        if (index >= 0 && index < cards.length) target = cards[index];
        else if (index > 0) target = cards[Math.min(index - 1, cards.length - 1)];
        else if (index < 0) target = cards[0];
      }
      var nameEl = null;
      if (target) {
        var names = collectByClass(target, 'file-name');
        if (names.length > 0) nameEl = names[0];
      }
      var focusTarget = nameEl || selectAllEl || null;
      if (focusTarget && typeof focusTarget.focus === 'function') {
        try {
          focusTarget.focus();
        } catch (e) {
          // Focus non critique.
        }
      }
    }

    function openGalleryFolderDeleteDialog(path, trigger) {
      if (!folderDeleteDialog) return;
      if (typeof path !== 'string' || path.length === 0) return;
      if (allFolders.indexOf(path) === -1) return;
      folderDeleteDialog.open(
        path,
        folderDeleteMessage(path, folderFileCount(allFiles, path)),
        trigger,
      );
    }

    function focusGalleryAfterFolderDelete(index) {
      var candidates = [];
      var items = foldersEl && foldersEl.children ? foldersEl.children : [];
      for (var i = 0; i < items.length; i += 1) {
        if (!hasClass(items[i], 'folder') || items[i].hidden) continue;
        var buttons = collectByClass(items[i], 'folder-open');
        if (buttons.length > 0) candidates.push(buttons[0]);
      }
      var target = null;
      if (candidates.length > 0) {
        if (index >= 0 && index < candidates.length) target = candidates[index];
        else if (index > 0) target = candidates[candidates.length - 1];
        else target = candidates[0];
      }
      if (!target && breadcrumbEl) {
        var crumbs = collectByClass(breadcrumbEl, 'folder-crumb');
        if (crumbs.length > 0) target = crumbs[0];
      }
      if (!target) target = selectAllEl || null;
      if (target && typeof target.focus === 'function') {
        try {
          target.focus();
        } catch (e) {
          // Focus non critique.
        }
      }
    }

    function openGalleryFolder(path) {
      var target = typeof path === 'string' ? path : '';
      if (target !== '' && allFolders.indexOf(target) === -1) target = '';
      currentPath = target;
      renderCurrent();
    }

    function renderCurrent() {
      if (!loaded) return;
      selectedFiles.clear();
      var type = typeEl && typeEl.value ? typeEl.value : 'all';
      var sort = sortEl && sortEl.value ? sortEl.value : 'recent';
      if (currentPath !== '' && allFolders.indexOf(currentPath) === -1) currentPath = '';
      var currentFolders = folderChildren(allFolders, currentPath);
      var currentFiles = filesInFolder(allFiles, currentPath);
      renderFolderList(foldersEl, allFolders, allFiles, currentPath, {
        onOpen: openGalleryFolder,
        onDelete: openGalleryFolderDeleteDialog,
      });
      renderFolderBreadcrumb(breadcrumbEl, currentPath, null, openGalleryFolder);
      var visible = sortGalleryFiles(filterGalleryFiles(currentFiles, type), sort);
      visibleFiles = visible;
      renderGallery(visible, filesUrl, listEl, openViewerAt);
      if (statusEl) {
        var filtered = type !== 'all';
        if (currentFolders.length === 0 && visible.length === 0) {
          statusEl.textContent =
            currentFiles.length === 0
              ? 'Aucun fichier listé dans ce dossier.'
              : galleryStatusText(currentFiles.length, 0, true);
        } else {
          statusEl.textContent = galleryStatusText(currentFiles.length, visible.length, filtered);
        }
      }
      updateSelectionUI();
    }

    function loadFiles() {
      var seq = (loadSeq += 1);
      return fetch(filesUrl, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      })
        .then(function (response) {
          if (seq !== loadSeq) return null;
          if (response.status === 401) {
            window.location.href = '/login';
            throw new Error('auth');
          }
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.json();
        })
        .then(function (data) {
          if (seq !== loadSeq) return;
          allFiles = data && Array.isArray(data.files) ? data.files : [];
          allFolders = data && Array.isArray(data.folders) ? data.folders : [];
          loaded = true;
          renderCurrent();
          if (viewerOpen) {
            var stillVisible = false;
            for (var i = 0; i < visibleFiles.length; i += 1) {
              if (visibleFiles[i] && visibleFiles[i].name === viewerOpenName) {
                stillVisible = true;
                break;
              }
            }
            if (!stillVisible) closeViewer();
          }
        })
        .catch(function (err) {
          if (seq !== loadSeq) return;
          if (statusEl) statusEl.textContent = '';
          if (errorEl && err && err.message !== 'auth') {
            errorEl.textContent = 'Impossible de charger la galerie.';
          }
        });
    }

    deleteDialog = createDeleteDialog({
      dialog: document.getElementById('gallery-delete-dialog'),
      backdrop: document.getElementById('gallery-delete-backdrop'),
      text: document.getElementById('gallery-delete-text'),
      cancel: document.getElementById('gallery-delete-cancel'),
      confirm: document.getElementById('gallery-delete-confirm'),
      onConfirm: function (names, ctrl) {
        var single = deleteSingle;
        deleteSingle = null;
        fetch('/api/me/files/delete', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({ names: names }),
        })
          .then(function (response) {
            if (response.status === 401) {
              window.location.href = '/login';
              throw new Error('auth');
            }
            var parse =
              typeof response.json === 'function' ? response.json() : Promise.resolve(null);
            return parse.then(function (data) {
              if (!response.ok) {
                var message =
                  data && typeof data.error === 'string'
                    ? data.error
                    : 'HTTP ' + response.status;
                throw new Error(message);
              }
              return data || {};
            });
          })
          .then(function (data) {
            var deleted = data && Array.isArray(data.deleted) ? data.deleted : [];
            var errors = data && Array.isArray(data.errors) ? data.errors : [];
            for (var i = 0; i < deleted.length; i += 1) {
              selectedFiles.delete(deleted[i]);
            }
            if (viewerOpen && deleted.indexOf(viewerOpenName) !== -1) closeViewer();
            ctrl.close(!single);
            if (actionStatusEl) {
              var message =
                deleted.length +
                ' fichier' +
                (deleted.length > 1 ? 's' : '') +
                ' supprimé' +
                (deleted.length > 1 ? 's' : '') +
                '.';
              if (errors.length) {
                message +=
                  ' ' +
                  errors.length +
                  ' erreur' +
                  (errors.length > 1 ? 's' : '') +
                  '.';
              }
              actionStatusEl.textContent = message;
            }
            if (errorEl) errorEl.textContent = '';
            return loadFiles().then(function () {
              if (single) focusGalleryAfterDelete(single);
            });
          })
          .catch(function (err) {
            ctrl.done();
            ctrl.close(true);
            if (err && err.message === 'auth') return;
            if (errorEl) {
              errorEl.textContent =
                'Suppression impossible.' + (err && err.message ? ' ' + err.message : '');
            }
          });
      },
    });

    folderDeleteDialog = createFolderDeleteDialog({
      dialog: document.getElementById('gallery-folder-delete-dialog'),
      backdrop: document.getElementById('gallery-folder-delete-backdrop'),
      text: document.getElementById('gallery-folder-delete-text'),
      cancel: document.getElementById('gallery-folder-delete-cancel'),
      confirm: document.getElementById('gallery-folder-delete-confirm'),
      onConfirm: function (path, ctrl) {
        var siblings = folderChildren(allFolders, currentPath);
        var siblingIndex = siblings.indexOf(path);
        fetch('/api/me/folders/delete', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({ path: path }),
        })
          .then(function (response) {
            if (response.status === 401) {
              window.location.href = '/login';
              throw new Error('auth');
            }
            var parse =
              typeof response.json === 'function' ? response.json() : Promise.resolve(null);
            return parse
              .catch(function () {
                return null;
              })
              .then(function (data) {
                if (!response.ok) {
                  var message =
                    data && typeof data.error === 'string'
                      ? data.error
                      : 'HTTP ' + response.status;
                  throw new Error(message);
                }
                return data || {};
              });
          })
          .then(function () {
            ctrl.close(false);
            if (viewerOpen && viewerOpenName.indexOf(path + '/') === 0) closeViewer();
            if (actionStatusEl) actionStatusEl.textContent = 'Dossier supprimé.';
            if (errorEl) errorEl.textContent = '';
            return loadFiles().then(function () {
              focusGalleryAfterFolderDelete(siblingIndex);
            });
          })
          .catch(function (err) {
            ctrl.done();
            ctrl.close(true);
            if (err && err.message === 'auth') return;
            if (errorEl) {
              errorEl.textContent =
                'Suppression impossible.' + (err && err.message ? ' ' + err.message : '');
            }
          });
      },
    });

    galleryHooks = {
      isSelected: function (name) {
        return selectedFiles.has(name);
      },
      onSelect: function (name, checked) {
        if (checked) selectedFiles.add(name);
        else selectedFiles.delete(name);
        updateSelectionUI();
      },
      onDelete: function (name, trigger) {
        openGalleryDeleteDialog([name], trigger);
      },
    };

    if (typeEl) typeEl.addEventListener('change', renderCurrent);
    if (sortEl) sortEl.addEventListener('change', renderCurrent);
    if (selectAllEl) {
      selectAllEl.addEventListener('change', function () {
        var checked = Boolean(selectAllEl.checked);
        for (var i = 0; i < visibleFiles.length; i += 1) {
          var name = visibleFiles[i] && visibleFiles[i].name;
          if (typeof name !== 'string') continue;
          if (checked) selectedFiles.add(name);
          else selectedFiles.delete(name);
        }
        updateSelectionUI();
      });
    }
    if (downloadSelectedBtn) {
      downloadSelectedBtn.addEventListener('click', function () {
        if (downloading) return;
        var names = visibleSelectedNames();
        if (names.length === 0) return;
        downloading = true;
        downloadSelectedFiles({
          url: downloadUrl,
          payload: { names: names },
          count: names.length,
          fallbackName: 'atelier-fichiers.zip',
          csrf: csrf,
          button: downloadSelectedBtn,
          errorEl: errorEl,
          actionStatusEl: actionStatusEl,
          restore: function () {
            downloading = false;
            updateSelectionUI();
          },
        });
      });
    }
    if (deleteSelectedBtn) {
      deleteSelectedBtn.addEventListener('click', function () {
        var names = visibleSelectedNames();
        if (names.length > 0) openGalleryDeleteDialog(names, deleteSelectedBtn);
      });
    }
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

    loadFiles();
  }

  function initAdminFiles() {
    var root = document.getElementById('admin-files');
    if (!root) return;
    var typeEl = document.getElementById('admin-files-type');
    var sortEl = document.getElementById('admin-files-sort');
    var selectAllEl = document.getElementById('admin-files-select-all');
    var selectedCountEl = document.getElementById('admin-files-selected-count');
    var downloadSelectedBtn = document.getElementById('admin-files-download-selected');
    var deleteSelectedBtn = document.getElementById('admin-files-delete-selected');
    var actionStatusEl = document.getElementById('admin-files-action-status');
    var statusEl = document.getElementById('admin-files-status');
    var errorEl = document.getElementById('admin-files-error');
    var meta = typeof document.querySelector === 'function' ? document.querySelector('meta[name="csrf-token"]') : null;
    var csrf = meta && typeof meta.getAttribute === 'function' ? meta.getAttribute('content') || '' : '';
    var deleteUrl = root.getAttribute('data-delete-url') || '/api/admin/files/delete';
    var downloadUrl = root.getAttribute('data-download-url') || '/api/admin/files/download';
    var selected = new Set();
    var deleteSingle = null;
    var folderDeleteDialog = null;
    var folderDeleteAccount = '';
    var downloading = false;
    var currentPaths = Object.create(null);

    function keyFor(account, name) {
      return account + '\u0000' + name;
    }

    function itemKey(item) {
      return keyFor(item.account, item.name);
    }

    function sections() {
      return collectByClass(root, 'admin-files-account');
    }

    function sectionAccount(section) {
      return section && section.getAttribute ? section.getAttribute('data-account') || '' : '';
    }

    function accountPath(account) {
      return Object.prototype.hasOwnProperty.call(currentPaths, account)
        ? currentPaths[account]
        : '';
    }

    function sectionFolderNodes(section) {
      var lists = collectByClass(section, 'folders');
      var ul = lists.length ? lists[0] : null;
      var nodes = [];
      if (!ul) return { ul: null, nodes: nodes };
      var children = ul.children || [];
      for (var i = 0; i < children.length; i += 1) {
        var li = children[i];
        if (!hasClass(li, 'folder')) continue;
        var path = li.getAttribute ? li.getAttribute('data-path') : '';
        if (typeof path !== 'string' || path.length === 0) continue;
        var buttons = collectByClass(li, 'folder-open');
        var counts = collectByClass(li, 'folder-count');
        var deletes = collectByClass(li, 'folder-delete');
        nodes.push({
          li: li,
          path: path,
          button: buttons.length ? buttons[0] : null,
          countEl: counts.length ? counts[0] : null,
          deleteButton: deletes.length ? deletes[0] : null,
        });
      }
      return { ul: ul, nodes: nodes };
    }

    function sectionItems(section) {
      var lists = collectByClass(section, 'files');
      var ul = lists.length ? lists[0] : section;
      var items = [];
      var children = ul && ul.children ? ul.children : [];
      for (var i = 0; i < children.length; i += 1) {
        var child = children[i];
        if (!hasClass(child, 'file')) continue;
        var account = child.getAttribute ? child.getAttribute('data-account') : '';
        var name = child.getAttribute ? child.getAttribute('data-name') : '';
        var sizeRaw = child.getAttribute ? child.getAttribute('data-size') : '';
        var modified = child.getAttribute ? child.getAttribute('data-modified') : '';
        var size = Number(sizeRaw);
        items.push({
          el: child,
          ul: ul,
          account: account || '',
          name: name || '',
          size: isFinite(size) ? size : 0,
          modified: modified || '',
        });
      }
      return { ul: ul, items: items };
    }

    function sectionCurrentItems(section) {
      var account = sectionAccount(section);
      var path = accountPath(account);
      var all = sectionItems(section).items;
      var out = [];
      for (var i = 0; i < all.length; i += 1) {
        if (fileFolder(all[i].name) === path) out.push(all[i]);
      }
      return out;
    }

    function currentItems() {
      var out = [];
      var secs = sections();
      for (var i = 0; i < secs.length; i += 1) {
        var items = sectionCurrentItems(secs[i]);
        for (var j = 0; j < items.length; j += 1) out.push(items[j]);
      }
      return out;
    }

    function currentVisibleForSection(section) {
      return sortGalleryFiles(
        filterGalleryFiles(sectionCurrentItems(section), currentType()),
        currentSort(),
      );
    }

    function setAccountFolder(account, path) {
      var target = typeof path === 'string' ? path : '';
      var exists = false;
      if (target !== '') {
        var secs = sections();
        for (var i = 0; i < secs.length; i += 1) {
          if (sectionAccount(secs[i]) !== account) continue;
          var folders = sectionFolderNodes(secs[i]).nodes;
          for (var j = 0; j < folders.length; j += 1) {
            if (folders[j].path === target) {
              exists = true;
              break;
            }
          }
          break;
        }
      }
      if (!exists) target = '';
      currentPaths[account] = target;
      selected.forEach(function (key) {
        if (key.indexOf(account + '\u0000') === 0) selected.delete(key);
      });
      applyView();
    }

    function bindAdminFolderButton(button, account, path) {
      if (!button || button.fpFolderBound) return;
      button.fpFolderBound = true;
      function open(event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        setAccountFolder(account, path);
      }
      button.addEventListener('click', open);
      button.addEventListener('keydown', function (event) {
        var key = event && event.key;
        if (key === 'Enter' || key === ' ' || key === 'Spacebar') open(event);
      });
    }

    function sectionForAccount(account) {
      var secs = sections();
      for (var i = 0; i < secs.length; i += 1) {
        if (sectionAccount(secs[i]) === account) return secs[i];
      }
      return null;
    }

    function adminFolderFileCount(account, folderPath) {
      var section = sectionForAccount(account);
      if (!section) return 0;
      var items = sectionItems(section).items;
      var prefix = folderPath + '/';
      var count = 0;
      for (var i = 0; i < items.length; i += 1) {
        if (items[i].account !== account) continue;
        if (items[i].name.indexOf(prefix) === 0) count += 1;
      }
      return count;
    }

    function openAdminFolderDeleteDialog(account, folderPath, trigger) {
      if (!folderDeleteDialog) return;
      var section = sectionForAccount(account);
      if (!section) return;
      var nodes = sectionFolderNodes(section).nodes;
      var exists = false;
      for (var i = 0; i < nodes.length; i += 1) {
        if (nodes[i].path === folderPath) {
          exists = true;
          break;
        }
      }
      if (!exists) return;
      folderDeleteAccount = account;
      folderDeleteDialog.open(
        folderPath,
        folderDeleteMessage(folderPath, adminFolderFileCount(account, folderPath)),
        trigger,
      );
    }

    function removeAdminItemElement(el) {
      if (!el || !el.parentNode) return;
      if (typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
        return;
      }
      if (el.parentNode.children) {
        var idx = el.parentNode.children.indexOf(el);
        if (idx !== -1) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      }
    }

    function removeAdminFolderSubtree(account, folderPath) {
      var prefix = folderPath + '/';
      var accountPrefix = account + '\u0000';
      selected.forEach(function (key) {
        if (key.indexOf(accountPrefix) !== 0) return;
        var name = key.slice(accountPrefix.length);
        if (name === folderPath || name.indexOf(prefix) === 0) selected.delete(key);
      });
      var section = sectionForAccount(account);
      if (!section) return;
      var nodes = sectionFolderNodes(section).nodes;
      for (var i = 0; i < nodes.length; i += 1) {
        var nodePath = nodes[i].path;
        if (nodePath === folderPath || nodePath.indexOf(prefix) === 0) {
          removeAdminItemElement(nodes[i].li);
        }
      }
      var items = sectionItems(section).items;
      for (var j = 0; j < items.length; j += 1) {
        if (items[j].account !== account) continue;
        if (items[j].name.indexOf(prefix) === 0) removeAdminItemElement(items[j].el);
      }
    }

    function focusAdminAfterFolderDelete(account, index) {
      var section = sectionForAccount(account);
      var target = null;
      if (section) {
        var path = accountPath(account);
        var nodes = sectionFolderNodes(section).nodes;
        var candidates = [];
        for (var i = 0; i < nodes.length; i += 1) {
          if (folderParent(nodes[i].path) === path && nodes[i].button) {
            candidates.push(nodes[i].button);
          }
        }
        if (candidates.length > 0) {
          if (index >= 0 && index < candidates.length) target = candidates[index];
          else if (index > 0) target = candidates[candidates.length - 1];
          else target = candidates[0];
        }
        if (!target) {
          var crumbs = collectByClass(section, 'folder-crumb');
          if (crumbs.length > 0) target = crumbs[0];
        }
      }
      if (!target) target = selectAllEl || null;
      if (target && typeof target.focus === 'function') {
        try {
          target.focus();
        } catch (e) {
          // Focus non critique.
        }
      }
    }

    function bindAdminFolderDelete(button, account, path) {
      if (!button || button.fpFolderDeleteBound) return;
      button.fpFolderDeleteBound = true;
      button.addEventListener('click', function (event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
        openAdminFolderDeleteDialog(account, path, button);
      });
    }

    function updateAdminBreadcrumb(section, account, path) {
      var navs = collectByClass(section, 'folder-breadcrumb');
      if (!navs.length) return;
      renderFolderBreadcrumb(navs[0], path, account, function (target) {
        setAccountFolder(account, target);
      });
    }

    function currentType() {
      return typeEl && typeEl.value ? typeEl.value : 'all';
    }

    function currentSort() {
      return sortEl && sortEl.value ? sortEl.value : 'recent';
    }

    function allItems() {
      var out = [];
      var secs = sections();
      for (var i = 0; i < secs.length; i += 1) {
        var data = sectionItems(secs[i]);
        for (var j = 0; j < data.items.length; j += 1) out.push(data.items[j]);
      }
      return out;
    }

    function visibleItems() {
      return sortGalleryFiles(filterGalleryFiles(currentItems(), currentType()), currentSort());
    }

    function updateSelection() {
      var visible = visibleItems();
      var count = 0;
      for (var i = 0; i < visible.length; i += 1) {
        if (selected.has(itemKey(visible[i]))) count += 1;
      }
      if (selectAllEl) {
        selectAllEl.checked = visible.length > 0 && count === visible.length;
        selectAllEl.indeterminate = count > 0 && count < visible.length;
        selectAllEl.disabled = visible.length === 0;
      }
      if (selectedCountEl) {
        selectedCountEl.textContent =
          count + (count > 1 ? ' sélectionnés' : ' sélectionné');
      }
      if (downloadSelectedBtn) {
        downloadSelectedBtn.disabled = count === 0 || downloading;
      }
      if (deleteSelectedBtn) deleteSelectedBtn.disabled = count === 0;
      var secs = sections();
      for (var s = 0; s < secs.length; s += 1) {
        var data = sectionItems(secs[s]);
        for (var j = 0; j < data.items.length; j += 1) {
          var item = data.items[j];
          var isSelected = selected.has(itemKey(item));
          setSelectedClass(item.el, isSelected);
          var boxes = collectByClass(item.el, 'file-select');
          for (var b = 0; b < boxes.length; b += 1) boxes[b].checked = isSelected;
        }
      }
    }

    function applyView() {
      var type = currentType();
      var sort = currentSort();
      var secs = sections();
      var totalAll = 0;
      var totalShown = 0;
      for (var i = 0; i < secs.length; i += 1) {
        var sec = secs[i];
        var account = sectionAccount(sec);
        var path = accountPath(account);
        var folderData = sectionFolderNodes(sec);
        if (path !== '') {
          var pathExists = false;
          for (var p = 0; p < folderData.nodes.length; p += 1) {
            if (folderData.nodes[p].path === path) {
              pathExists = true;
              break;
            }
          }
          if (!pathExists) {
            currentPaths[account] = '';
            path = '';
          }
        }
        var data = sectionItems(sec);
        var currentFolders = [];
        for (var f = 0; f < folderData.nodes.length; f += 1) {
          var node = folderData.nodes[f];
          var direct = folderParent(node.path) === path;
          node.li.hidden = !direct;
          if (direct) currentFolders.push(node.path);
          if (node.countEl) {
            node.countEl.textContent = folderCountText(
              folderFileCount(data.items, node.path),
            );
          }
        }
        updateAdminBreadcrumb(sec, account, path);
        totalAll += sectionCurrentItems(sec).length;
        var visible = sortGalleryFiles(filterGalleryFiles(sectionCurrentItems(sec), type), sort);
        var visibleSet = new Set();
        for (var v = 0; v < visible.length; v += 1) {
          visibleSet.add(visible[v].el);
          visible[v].el.hidden = false;
          if (data.ul && typeof data.ul.appendChild === 'function') {
            data.ul.appendChild(visible[v].el);
          }
        }
        for (var h = 0; h < data.items.length; h += 1) {
          if (!visibleSet.has(data.items[h].el)) data.items[h].el.hidden = true;
        }
        totalShown += visible.length;
        var emptyNone = null;
        var emptyFiltered = null;
        var emptyNodes = collectByClass(sec, 'admin-files-empty');
        for (var e = 0; e < emptyNodes.length; e += 1) {
          var kind = emptyNodes[e].getAttribute ? emptyNodes[e].getAttribute('data-empty') : '';
          if (kind === 'empty') emptyNone = emptyNodes[e];
          else if (kind === 'filtered') emptyFiltered = emptyNodes[e];
        }
        var currentCount = sectionCurrentItems(sec).length;
        if (currentCount === 0) {
          if (emptyNone) emptyNone.hidden = currentFolders.length > 0;
          if (emptyFiltered) emptyFiltered.hidden = true;
        } else {
          if (emptyNone) emptyNone.hidden = true;
          if (emptyFiltered) emptyFiltered.hidden = visible.length > 0;
        }
      }
      if (statusEl) {
        statusEl.textContent = galleryStatusText(totalAll, totalShown, type !== 'all');
      }
      updateSelection();
    }

    function openAdminDelete(items, trigger) {
      if (!deleteDialog) return;
      var list = Array.isArray(items) ? items.slice() : [];
      if (list.length === 0) return;
      var labels = list.map(function (it) {
        return it.account + '/' + it.name;
      });
      var single =
        list.length === 1 && trigger && hasClass(trigger, 'file-delete')
          ? { account: list[0].account, name: list[0].name, index: -1 }
          : null;
      if (single) {
        var secs = sections();
        for (var s = 0; s < secs.length; s += 1) {
          var account = secs[s].getAttribute ? secs[s].getAttribute('data-account') : '';
          if (account !== single.account) continue;
          var data = sectionItems(secs[s]);
          var visible = currentVisibleForSection(secs[s]);
          for (var i = 0; i < visible.length; i += 1) {
            if (visible[i].name === single.name) {
              single.index = i;
              break;
            }
          }
          break;
        }
      }
      deleteSingle = single;
      deleteDialog.open(list, labels, trigger);
    }

    function focusAdminAfterDelete(single) {
      var nameEl = null;
      if (single) {
        var secs = sections();
        for (var s = 0; s < secs.length; s += 1) {
          var account = secs[s].getAttribute ? secs[s].getAttribute('data-account') : '';
          if (account !== single.account) continue;
          var data = sectionItems(secs[s]);
          var visible = currentVisibleForSection(secs[s]);
          var index = typeof single.index === 'number' ? single.index : -1;
          var chosen = null;
          if (visible.length > 0) {
            if (index >= 0 && index < visible.length) chosen = visible[index];
            else if (index > 0) chosen = visible[Math.min(index - 1, visible.length - 1)];
            else if (index < 0) chosen = visible[0];
          }
          if (chosen) {
            var names = collectByClass(chosen.el, 'file-name');
            if (names.length > 0) nameEl = names[0];
          }
          break;
        }
      }
      var focusTarget = nameEl || selectAllEl || null;
      if (focusTarget && typeof focusTarget.focus === 'function') {
        try {
          focusTarget.focus();
        } catch (e) {
          // Focus non critique.
        }
      }
    }

    var deleteDialog = createDeleteDialog({
      dialog: document.getElementById('admin-files-delete-dialog'),
      backdrop: document.getElementById('admin-files-delete-backdrop'),
      text: document.getElementById('admin-files-delete-text'),
      cancel: document.getElementById('admin-files-delete-cancel'),
      confirm: document.getElementById('admin-files-delete-confirm'),
      onConfirm: function (items, ctrl) {
        var single = deleteSingle;
        deleteSingle = null;
        var payload = items.map(function (it) {
          return { account: it.account, name: it.name };
        });
        fetch(deleteUrl, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({ items: payload }),
        })
          .then(function (response) {
            if (response.status === 401) {
              window.location.href = '/login';
              throw new Error('auth');
            }
            var parse =
              typeof response.json === 'function' ? response.json() : Promise.resolve(null);
            return parse.then(function (data) {
              if (!response.ok) {
                var message =
                  data && typeof data.error === 'string'
                    ? data.error
                    : 'HTTP ' + response.status;
                throw new Error(message);
              }
              return data || {};
            });
          })
          .then(function (data) {
            var deleted = data && Array.isArray(data.deleted) ? data.deleted : [];
            var errors = data && Array.isArray(data.errors) ? data.errors : [];
            for (var i = 0; i < deleted.length; i += 1) {
              var entry = deleted[i];
              if (!entry) continue;
              selected.delete(keyFor(entry.account, entry.name));
              var secs = sections();
              for (var s = 0; s < secs.length; s += 1) {
                var items = sectionItems(secs[s]).items;
                for (var j = 0; j < items.length; j += 1) {
                  var it = items[j];
                  if (it.account !== entry.account || it.name !== entry.name) continue;
                  var el = it.el;
                  if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
                    el.parentNode.removeChild(el);
                  } else if (el.parentNode && el.parentNode.children) {
                    var idx = el.parentNode.children.indexOf(el);
                    if (idx !== -1) el.parentNode.children.splice(idx, 1);
                  }
                }
              }
            }
            ctrl.close(true);
            if (actionStatusEl) {
              var message =
                deleted.length +
                ' fichier' +
                (deleted.length > 1 ? 's' : '') +
                ' supprimé' +
                (deleted.length > 1 ? 's' : '') +
                '.';
              if (errors.length) {
                message +=
                  ' ' +
                  errors.length +
                  ' erreur' +
                  (errors.length > 1 ? 's' : '') +
                  '.';
              }
              actionStatusEl.textContent = message;
            }
            if (errorEl) errorEl.textContent = '';
            applyView();
            if (single) focusAdminAfterDelete(single);
          })
          .catch(function (err) {
            ctrl.done();
            ctrl.close(true);
            if (err && err.message === 'auth') return;
            if (errorEl) {
              errorEl.textContent =
                'Suppression impossible.' + (err && err.message ? ' ' + err.message : '');
            }
          });
      },
    });

    folderDeleteDialog = createFolderDeleteDialog({
      dialog: document.getElementById('admin-files-folder-delete-dialog'),
      backdrop: document.getElementById('admin-files-folder-delete-backdrop'),
      text: document.getElementById('admin-files-folder-delete-text'),
      cancel: document.getElementById('admin-files-folder-delete-cancel'),
      confirm: document.getElementById('admin-files-folder-delete-confirm'),
      onConfirm: function (path, ctrl) {
        var targetAccount = folderDeleteAccount;
        folderDeleteAccount = '';
        if (!targetAccount) {
          ctrl.done();
          ctrl.close(true);
          return;
        }
        var siblingIndex = -1;
        var targetSection = sectionForAccount(targetAccount);
        if (targetSection) {
          var folderNodes = sectionFolderNodes(targetSection).nodes;
          var current = accountPath(targetAccount);
          var seen = 0;
          for (var i = 0; i < folderNodes.length; i += 1) {
            if (folderParent(folderNodes[i].path) !== current) continue;
            if (folderNodes[i].path === path) siblingIndex = seen;
            seen += 1;
          }
        }
        fetch('/api/admin/folders/delete', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({ account: targetAccount, path: path }),
        })
          .then(function (response) {
            if (response.status === 401) {
              window.location.href = '/login';
              throw new Error('auth');
            }
            var parse =
              typeof response.json === 'function' ? response.json() : Promise.resolve(null);
            return parse
              .catch(function () {
                return null;
              })
              .then(function (data) {
                if (!response.ok) {
                  var message =
                    data && typeof data.error === 'string'
                      ? data.error
                      : 'HTTP ' + response.status;
                  throw new Error(message);
                }
                return data || {};
              });
          })
          .then(function () {
            ctrl.close(false);
            removeAdminFolderSubtree(targetAccount, path);
            if (actionStatusEl) actionStatusEl.textContent = 'Dossier supprimé.';
            if (errorEl) errorEl.textContent = '';
            applyView();
            focusAdminAfterFolderDelete(targetAccount, siblingIndex);
          })
          .catch(function (err) {
            ctrl.done();
            ctrl.close(true);
            if (err && err.message === 'auth') return;
            if (errorEl) {
              errorEl.textContent =
                'Suppression impossible.' + (err && err.message ? ' ' + err.message : '');
            }
          });
      },
    });

    function bindItem(item) {
      var key = itemKey(item);
      var boxes = collectByClass(item.el, 'file-select');
      for (var b = 0; b < boxes.length; b += 1) {
        (function (box) {
          box.addEventListener('change', function () {
            if (box.checked) selected.add(key);
            else selected.delete(key);
            updateSelection();
          });
        })(boxes[b]);
      }
      var deleteBtns = collectByClass(item.el, 'file-delete');
      for (var d = 0; d < deleteBtns.length; d += 1) {
        (function (btn) {
          btn.addEventListener('click', function (event) {
            if (event && typeof event.preventDefault === 'function') event.preventDefault();
            openAdminDelete([{ account: item.account, name: item.name }], btn);
          });
        })(deleteBtns[d]);
      }
    }

    if (typeEl) {
      typeEl.addEventListener('change', function () {
        selected.clear();
        applyView();
      });
    }
    if (sortEl) {
      sortEl.addEventListener('change', function () {
        selected.clear();
        applyView();
      });
    }
    if (selectAllEl) {
      selectAllEl.addEventListener('change', function () {
        var visible = visibleItems();
        var checked = Boolean(selectAllEl.checked);
        for (var i = 0; i < visible.length; i += 1) {
          var key = itemKey(visible[i]);
          if (checked) selected.add(key);
          else selected.delete(key);
        }
        updateSelection();
      });
    }
    if (downloadSelectedBtn) {
      downloadSelectedBtn.addEventListener('click', function () {
        if (downloading) return;
        var visible = visibleItems();
        var items = [];
        for (var i = 0; i < visible.length; i += 1) {
          if (selected.has(itemKey(visible[i]))) {
            items.push({ account: visible[i].account, name: visible[i].name });
          }
        }
        if (items.length === 0) return;
        downloading = true;
        downloadSelectedFiles({
          url: downloadUrl,
          payload: { items: items },
          count: items.length,
          fallbackName: 'atelier-fichiers-comptes.zip',
          csrf: csrf,
          button: downloadSelectedBtn,
          errorEl: errorEl,
          actionStatusEl: actionStatusEl,
          restore: function () {
            downloading = false;
            updateSelection();
          },
        });
      });
    }
    if (deleteSelectedBtn) {
      deleteSelectedBtn.addEventListener('click', function () {
        var visible = visibleItems();
        var items = [];
        for (var i = 0; i < visible.length; i += 1) {
          if (selected.has(itemKey(visible[i]))) {
            items.push({ account: visible[i].account, name: visible[i].name });
          }
        }
        if (items.length > 0) openAdminDelete(items, deleteSelectedBtn);
      });
    }
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('keydown', function (event) {
        if (folderDeleteDialog && folderDeleteDialog.isOpen()) {
          folderDeleteDialog.handleKeydown(event);
          return;
        }
        if (deleteDialog && deleteDialog.isOpen()) deleteDialog.handleKeydown(event);
      });
    }
    var initial = allItems();
    for (var i = 0; i < initial.length; i += 1) bindItem(initial[i]);
    var initialSections = sections();
    for (var si = 0; si < initialSections.length; si += 1) {
      var section = initialSections[si];
      var account = sectionAccount(section);
      if (account && !Object.prototype.hasOwnProperty.call(currentPaths, account)) {
        currentPaths[account] = '';
      }
      var folderNodes = sectionFolderNodes(section).nodes;
      for (var fi = 0; fi < folderNodes.length; fi += 1) {
        bindAdminFolderButton(folderNodes[fi].button, account, folderNodes[fi].path);
        bindAdminFolderDelete(folderNodes[fi].deleteButton, account, folderNodes[fi].path);
      }
    }
    applyView();
  }

  // --- Graphique d'usage 30 jours (ADR-0098) -----------------------------
  // Enrichissement client du SVG serveur (repli sans JS conserve tel quel).
  // Aucune injection HTML : tout passe par createElement/createElementNS et
  // textContent. Le bloc JSON #admin-usage-chart-data fournit la serie.
  var USAGE_PATTERN_SHAPES = [
    [],
    [{ tag: 'path', attrs: { d: 'M0 6 L6 0' } }],
    [{ tag: 'path', attrs: { d: 'M0 6 L6 0 M0 0 L6 6' } }],
    [{ tag: 'circle', attrs: { cx: '3', cy: '3', r: '1.1' } }],
    [{ tag: 'path', attrs: { d: 'M0 3 H6' } }],
    [{ tag: 'path', attrs: { d: 'M3 0 V6' } }],
    [{ tag: 'path', attrs: { d: 'M0 0 L6 6' } }],
  ];
  // Motifs des courbes (au-dela de 8 comptes) : tirets distincts par motif.
  var USAGE_LINE_DASHES = ['', '5 3', '2 2', '1.5 2.5', '8 2 2 2', '6 3', '3 3'];

  function usageCount(value) {
    var num = typeof value === 'number' ? value : Number(value);
    return isFinite(num) && num > 0 ? Math.floor(num) : 0;
  }

  function formatUsageCount(value) {
    return String(usageCount(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  function formatCompactTokenCount(value) {
    var n = usageCount(value);
    if (n < 1000) return String(n);
    function trim(v) {
      var digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
      var parts = v.toFixed(digits).split('.');
      var frac = parts[1] ? parts[1].replace(/0+$/, '') : '';
      return frac ? parts[0] + ',' + frac : parts[0];
    }
    if (n < 1000000) return trim(n / 1000) + ' k';
    return trim(n / 1000000) + ' M';
  }

  function usageScaleMax(max) {
    var min = 4;
    if (!(max > min)) return min;
    var exp = Math.floor(Math.log10(max));
    var base = Math.pow(10, exp);
    var frac = max / base;
    var nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
    var axis = nice * base;
    if (axis < min) axis = min;
    var step = axis / 4;
    if (!Number.isInteger(step)) axis = Math.ceil(step) * 4;
    return axis;
  }

  function chartDayShort(dateKey) {
    var parts = String(dateKey || '').split('-');
    return parts.length === 3 ? parts[2] + '/' + parts[1] : String(dateKey || '');
  }

  function chartDayFull(dateKey) {
    var parts = String(dateKey || '').split('-');
    return parts.length === 3
      ? parts[2] + '/' + parts[1] + '/' + parts[0]
      : String(dateKey || '');
  }

  function chartRound(value) {
    return Math.round(value * 100) / 100;
  }

  function initAdminUsageChart() {
    var dataEl = document.getElementById('admin-usage-chart-data');
    if (!dataEl) return;
    var figure = dataEl.parentNode;
    if (!figure) return;
    var payload = null;
    try {
      payload = JSON.parse(dataEl.textContent || '');
    } catch (e) {
      return;
    }
    if (!payload || typeof payload !== 'object') return;
    var svg = collectByClass(figure, 'admin-usage-svg')[0];
    if (!svg) return;

    var rawDays = Array.isArray(payload.days) ? payload.days : [];
    var days = [];
    for (var di = 0; di < rawDays.length; di += 1) {
      var rawDay = rawDays[di];
      if (!rawDay || typeof rawDay !== 'object') continue;
      days.push({
        date: typeof rawDay.date === 'string' ? rawDay.date : '',
        total: usageCount(rawDay.total),
        byAccount:
          rawDay.byAccount && typeof rawDay.byAccount === 'object' ? rawDay.byAccount : {},
      });
    }
    if (!days.length) return;

    var rawAccounts = Array.isArray(payload.accounts) ? payload.accounts : [];
    var accounts = [];
    var seen = Object.create(null);
    for (var ai = 0; ai < rawAccounts.length; ai += 1) {
      var rawAccount = rawAccounts[ai];
      if (!rawAccount || typeof rawAccount.name !== 'string' || rawAccount.name === '') continue;
      if (seen[rawAccount.name]) continue;
      seen[rawAccount.name] = true;
      var color = Number(rawAccount.color);
      if (!Number.isInteger(color) || color < 1 || color > 8) color = (accounts.length % 8) + 1;
      var pattern = Number(rawAccount.pattern);
      if (!Number.isInteger(pattern) || pattern < 0 || pattern > 6) pattern = 0;
      accounts.push({
        name: rawAccount.name,
        color: color,
        pattern: pattern,
        total: usageCount(rawAccount.total),
      });
    }
    if (!accounts.length) return;

    var visible = Object.create(null);
    for (var vi = 0; vi < accounts.length; vi += 1) visible[accounts[vi].name] = true;
    var mode = 'bars';
    var activeFocus = [];

    var width = 380;
    var height = 250;
    var left = 44;
    var right = 6;
    var top = 10;
    var bottom = 34;
    var plotW = width - left - right;
    var plotH = height - top - bottom;
    var baseY = top + plotH;

    function chartPrefersReducedMotion() {
      return (
        typeof window !== 'undefined' &&
        window &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
    }

    function clearNode(node) {
      if (!node) return;
      if (typeof node.replaceChildren === 'function') {
        node.replaceChildren();
        return;
      }
      while (node.firstChild) node.removeChild(node.firstChild);
    }

    var svgNs = typeof SVG_NS === 'string' ? SVG_NS : 'http://www.w3.org/2000/svg';

    function svgNode(tag, attrs) {
      var node = document.createElementNS(svgNs, tag);
      if (attrs) {
        for (var key in attrs) {
          if (Object.prototype.hasOwnProperty.call(attrs, key) && attrs[key] !== null) {
            node.setAttribute(key, String(attrs[key]));
          }
        }
      }
      return node;
    }

    function appendTo(parent, child) {
      if (parent && child) parent.appendChild(child);
      return child;
    }

    function insertBefore(parent, child, ref) {
      if (!parent || !child) return;
      if (ref && typeof parent.insertBefore === 'function') {
        parent.insertBefore(child, ref);
      } else {
        parent.appendChild(child);
      }
    }

    function appendPatternShapes(patternNode, kind) {
      var shapes = USAGE_PATTERN_SHAPES[kind] || [];
      for (var i = 0; i < shapes.length; i += 1) {
        var shape = svgNode(shapes[i].tag, shapes[i].attrs);
        shape.setAttribute(
          'class',
          shapes[i].tag === 'circle' ? 'usage-chart-hatch-dot' : 'usage-chart-hatch',
        );
        patternNode.appendChild(shape);
      }
    }

    function buildSwatch(account, index) {
      var swatch = document.createElement('span');
      swatch.className = 'admin-chart-swatch chart-c' + account.color;
      swatch.setAttribute('aria-hidden', 'true');
      if (account.pattern > 0) {
        swatch.className += ' admin-chart-swatch-pattern';
        var patternId = 'usage-chart-legend-c' + index + '-p' + account.pattern;
        var inline = svgNode('svg', {
          viewBox: '0 0 10 10',
          'aria-hidden': 'true',
          focusable: 'false',
        });
        var defs = svgNode('defs');
        var pattern = svgNode('pattern', {
          id: patternId,
          patternUnits: 'userSpaceOnUse',
          width: '6',
          height: '6',
        });
        appendPatternShapes(pattern, account.pattern);
        defs.appendChild(pattern);
        inline.appendChild(defs);
        inline.appendChild(
          svgNode('rect', {
            width: '10',
            height: '10',
            fill: 'url(#' + patternId + ')',
          }),
        );
        swatch.appendChild(inline);
      }
      return swatch;
    }

    function countFor(day, name) {
      if (!day || !day.byAccount) return 0;
      return usageCount(day.byAccount[name]);
    }

    function findAccount(name) {
      for (var i = 0; i < accounts.length; i += 1) {
        if (accounts[i].name === name) return accounts[i];
      }
      return null;
    }

    // Selecteur de mode accessible (Barres par defaut / Courbes).
    var toolbar = collectByClass(figure, 'usage-chart-toolbar')[0] || null;
    if (!toolbar) {
      toolbar = document.createElement('div');
      toolbar.className = 'usage-chart-toolbar';
      var modes = document.createElement('div');
      modes.className = 'usage-chart-modes';
      modes.setAttribute('role', 'group');
      modes.setAttribute('aria-label', 'Type de graphique');
      toolbar.appendChild(modes);
      insertBefore(figure, toolbar, svg);
    }
    var modesGroup = collectByClass(toolbar, 'usage-chart-modes')[0] || toolbar;
    var barsBtn = collectByClass(modesGroup, 'usage-chart-mode')[0] || null;
    var linesBtn = null;
    if (!barsBtn) {
      barsBtn = document.createElement('button');
      barsBtn.setAttribute('type', 'button');
      barsBtn.className = 'usage-chart-mode';
      barsBtn.setAttribute('data-mode', 'bars');
      barsBtn.setAttribute('aria-pressed', 'true');
      barsBtn.textContent = 'Barres';
      modesGroup.appendChild(barsBtn);
      linesBtn = document.createElement('button');
      linesBtn.setAttribute('type', 'button');
      linesBtn.className = 'usage-chart-mode';
      linesBtn.setAttribute('data-mode', 'lines');
      linesBtn.setAttribute('aria-pressed', 'false');
      linesBtn.textContent = 'Courbes';
      modesGroup.appendChild(linesBtn);
    } else {
      var modeButtons = collectByClass(modesGroup, 'usage-chart-mode');
      linesBtn = modeButtons.length > 1 ? modeButtons[1] : null;
    }
    if (!linesBtn) return;

    var tooltip = collectByClass(figure, 'usage-chart-tooltip')[0] || null;
    if (!tooltip) {
      tooltip = document.createElement('div');
      tooltip.className = 'usage-chart-tooltip';
      tooltip.setAttribute('aria-hidden', 'true');
      tooltip.hidden = true;
      figure.appendChild(tooltip);
    }

    var announcer = collectByClass(figure, 'usage-chart-announce')[0] || null;
    if (!announcer) {
      announcer = document.createElement('p');
      announcer.className = 'usage-chart-announce sr-only';
      announcer.setAttribute('aria-live', 'polite');
      announcer.setAttribute('aria-atomic', 'true');
      figure.appendChild(announcer);
    }

    var emptyMsg = collectByClass(figure, 'usage-chart-empty')[0] || null;
    if (!emptyMsg) {
      emptyMsg = document.createElement('p');
      emptyMsg.className = 'usage-chart-empty muted';
      emptyMsg.hidden = true;
      insertBefore(figure, emptyMsg, svg);
    }

    function announce(text) {
      announcer.textContent = String(text || '');
    }

    var legend = collectByClass(figure, 'admin-chart-legend')[0] || null;
    if (!legend) {
      legend = document.createElement('ul');
      legend.className = 'admin-chart-legend';
      figure.appendChild(legend);
    }
    var legendEntries = [];
    clearNode(legend);
    for (var li = 0; li < accounts.length; li += 1) {
      var account = accounts[li];
      var item = document.createElement('li');
      item.setAttribute('data-account', account.name);
      var button = document.createElement('button');
      button.setAttribute('type', 'button');
      button.className = 'usage-chart-legend-item';
      button.setAttribute('data-account', account.name);
      button.setAttribute('aria-pressed', 'true');
      button.appendChild(buildSwatch(account, li));
      var nameEl = document.createElement('span');
      nameEl.className = 'usage-chart-legend-name';
      nameEl.textContent = account.name;
      button.appendChild(nameEl);
      var totalEl = document.createElement('span');
      totalEl.className = 'usage-chart-legend-total';
      totalEl.textContent = '(' + formatUsageCount(account.total) + ' tokens)';
      button.appendChild(totalEl);
      item.appendChild(button);
      legend.appendChild(item);
      legendEntries.push({ account: account, button: button, item: item });
      (function (entry) {
        button.addEventListener('click', function () {
          toggleAccount(entry.account.name);
        });
      })(legendEntries[legendEntries.length - 1]);
    }

    function updateLegendStates() {
      for (var i = 0; i < legendEntries.length; i += 1) {
        var entry = legendEntries[i];
        var shown = Boolean(visible[entry.account.name]);
        entry.button.setAttribute('aria-pressed', shown ? 'true' : 'false');
        if (entry.button.classList) entry.button.classList.toggle('is-hidden', !shown);
        if (entry.item.classList) entry.item.classList.toggle('is-hidden', !shown);
      }
    }

    function anyVisible() {
      for (var i = 0; i < accounts.length; i += 1) {
        if (visible[accounts[i].name]) return true;
      }
      return false;
    }

    function visibleAccounts() {
      var out = [];
      for (var i = 0; i < accounts.length; i += 1) {
        if (visible[accounts[i].name]) out.push(accounts[i]);
      }
      return out;
    }

    function hideTooltip() {
      tooltip.hidden = true;
      for (var i = 0; i < activeFocus.length; i += 1) {
        if (activeFocus[i].el.classList) activeFocus[i].el.classList.remove('is-active');
      }
    }

    function placeTooltip(dayIndex) {
      if (!tooltip.style) return;
      // Position reelle de la colonne dans le SVG (viewBox 380).
      var column = plotW / days.length;
      var x = left + dayIndex * column + column / 2;
      var pct = (x / width) * 100;
      if (pct < 0) pct = 0;
      if (pct > 100) pct = 100;
      var tipW = tooltip.offsetWidth;
      var figW = 0;
      var center = null;
      var svgRect =
        typeof svg.getBoundingClientRect === 'function' ? svg.getBoundingClientRect() : null;
      var figRect =
        typeof figure.getBoundingClientRect === 'function'
          ? figure.getBoundingClientRect()
          : null;
      if (
        svgRect &&
        figRect &&
        typeof svgRect.left === 'number' &&
        typeof svgRect.width === 'number' &&
        typeof figRect.left === 'number' &&
        typeof figRect.width === 'number' &&
        svgRect.width > 0 &&
        figRect.width > 0
      ) {
        // Le SVG est centre (max-width 560px, margin auto) : ancrer sur ses
        // mesures reelles par rapport a la figure.
        figW = figRect.width;
        center = svgRect.left - figRect.left + (x / width) * svgRect.width;
      } else if (typeof figure.clientWidth === 'number' && figure.clientWidth > 0) {
        figW = figure.clientWidth;
        center = (x / width) * figW;
      }
      if (figW > 0 && center !== null && typeof tipW === 'number' && tipW > 0) {
        if (tipW + 8 > figW) {
          // Boite plus large que la figure : CSS la borne a 100 %, bord gauche.
          tooltip.style.left = '0';
          tooltip.style.transform = 'none';
        } else {
          // Centrer sur la colonne puis borner la boite en px.
          var min = tipW / 2 + 4;
          var max = figW - tipW / 2 - 4;
          if (center < min) center = min;
          if (center > max) center = max;
          tooltip.style.left = chartRound(center) + 'px';
          tooltip.style.transform = 'translateX(-50%)';
        }
      } else {
        // Repli deterministe sans mesures : pourcentage borne, translate
        // proportionnel qui garde la boite dans [0, 100 %] de la figure.
        var pctText = pct.toFixed(1);
        tooltip.style.left = pctText + '%';
        tooltip.style.transform = 'translateX(-' + pctText + '%)';
      }
      tooltip.style.top = '8%';
    }

    function showDay(dayIndex) {
      var day = days[dayIndex];
      if (!day) return;
      var shown = visibleAccounts();
      var lines = [chartDayFull(day.date)];
      var total = 0;
      for (var i = 0; i < shown.length; i += 1) {
        var value = countFor(day, shown[i].name);
        total += value;
        lines.push(shown[i].name + ' : ' + formatUsageCount(value) + ' tokens');
      }
      lines.push('Total : ' + formatUsageCount(total) + ' tokens');
      tooltip.textContent = lines.join('\n');
      tooltip.hidden = false;
      placeTooltip(dayIndex);
      for (var f = 0; f < activeFocus.length; f += 1) {
        var focus = activeFocus[f];
        var focusValue = visible[focus.name] ? countFor(day, focus.name) : 0;
        if (focusValue > 0 && focus.xs[dayIndex] !== undefined && focus.ys[dayIndex] !== undefined) {
          focus.el.setAttribute('cx', String(focus.xs[dayIndex]));
          focus.el.setAttribute('cy', String(focus.ys[dayIndex]));
          if (focus.el.classList) focus.el.classList.add('is-active');
        } else if (focus.el.classList) {
          focus.el.classList.remove('is-active');
        }
      }
    }

    function bindDayHover(node, dayIndex) {
      if (!node || !node.addEventListener) return;
      node.addEventListener('pointerenter', function () {
        showDay(dayIndex);
      });
      node.addEventListener('pointermove', function () {
        showDay(dayIndex);
      });
      node.addEventListener('pointerleave', hideTooltip);
      node.addEventListener('mouseenter', function () {
        showDay(dayIndex);
      });
      node.addEventListener('mouseleave', hideTooltip);
    }

    function setMode(next) {
      if (next !== 'bars' && next !== 'lines') return;
      if (mode === next) return;
      mode = next;
      barsBtn.setAttribute('aria-pressed', mode === 'bars' ? 'true' : 'false');
      linesBtn.setAttribute('aria-pressed', mode === 'lines' ? 'true' : 'false');
      renderChart();
      announce(mode === 'bars' ? 'Graphique en barres empilées.' : 'Graphique en courbes.');
    }

    barsBtn.addEventListener('click', function () {
      setMode('bars');
    });
    linesBtn.addEventListener('click', function () {
      setMode('lines');
    });

    function toggleAccount(name) {
      if (!findAccount(name)) return;
      var next = !visible[name];
      visible[name] = next;
      updateLegendStates();
      renderChart();
      if (next) {
        announce('Compte ' + name + ' affiché.');
      } else if (anyVisible()) {
        announce('Compte ' + name + ' masqué.');
      } else {
        announce('Compte ' + name + ' masqué. Aucun compte sélectionné.');
      }
    }

    function roundedBarPath(x, y, w, h, r) {
      var y2 = y + h;
      var x2 = x + w;
      return (
        'M' + chartRound(x) + ' ' + chartRound(y2) +
        ' L' + chartRound(x) + ' ' + chartRound(y + r) +
        ' Q' + chartRound(x) + ' ' + chartRound(y) + ' ' + chartRound(x + r) + ' ' + chartRound(y) +
        ' L' + chartRound(x2 - r) + ' ' + chartRound(y) +
        ' Q' + chartRound(x2) + ' ' + chartRound(y) + ' ' + chartRound(x2) + ' ' + chartRound(y + r) +
        ' L' + chartRound(x2) + ' ' + chartRound(y2) + ' Z'
      );
    }

    function monotonePath(points) {
      var n = points.length;
      if (!n) return '';
      if (n === 1) return 'M' + chartRound(points[0].x) + ' ' + chartRound(points[0].y);
      var h = [];
      var delta = [];
      var i;
      for (i = 0; i < n - 1; i += 1) {
        h[i] = points[i + 1].x - points[i].x;
        delta[i] = h[i] ? (points[i + 1].y - points[i].y) / h[i] : 0;
      }
      var m = new Array(n);
      m[0] = delta[0];
      m[n - 1] = delta[n - 2];
      for (i = 1; i < n - 1; i += 1) {
        if (delta[i - 1] * delta[i] <= 0) {
          m[i] = 0;
        } else {
          var w1 = 2 * h[i] + h[i - 1];
          var w2 = h[i] + 2 * h[i - 1];
          m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
        }
      }
      function limitSlope(slope, run) {
        if (!run) return 0;
        var bound = 3 * Math.abs(run);
        if (slope > bound) return bound;
        if (slope < -bound) return -bound;
        return slope;
      }
      for (i = 0; i < n - 1; i += 1) {
        m[i] = limitSlope(m[i], delta[i]);
        m[i + 1] = limitSlope(m[i + 1], delta[i]);
        if (delta[i] === 0) {
          m[i] = 0;
          m[i + 1] = 0;
        }
      }
      var d = 'M' + chartRound(points[0].x) + ' ' + chartRound(points[0].y);
      for (i = 0; i < n - 1; i += 1) {
        var step = h[i] / 3;
        var c1x = points[i].x + step;
        var c1y = points[i].y + m[i] * step;
        var c2x = points[i + 1].x - step;
        var c2y = points[i + 1].y - m[i + 1] * step;
        d +=
          ' C' + chartRound(c1x) + ' ' + chartRound(c1y) +
          ' ' + chartRound(c2x) + ' ' + chartRound(c2y) +
          ' ' + chartRound(points[i + 1].x) + ' ' + chartRound(points[i + 1].y);
      }
      return d;
    }

    function renderChart() {
      hideTooltip();
      activeFocus = [];
      var shown = visibleAccounts();
      var reduced = chartPrefersReducedMotion();
      if (figure.classList) figure.classList.toggle('usage-chart-reduced', reduced);

      var selectionMax = 0;
      var visibleTotals = [];
      for (var d = 0; d < days.length; d += 1) {
        var dayTotal = 0;
        for (var a = 0; a < shown.length; a += 1) {
          var v = countFor(days[d], shown[a].name);
          dayTotal += v;
          if (mode === 'lines' && v > selectionMax) selectionMax = v;
        }
        visibleTotals.push(dayTotal);
        if (mode === 'bars' && dayTotal > selectionMax) selectionMax = dayTotal;
      }
      var totalVisible = 0;
      for (var t = 0; t < visibleTotals.length; t += 1) totalVisible += visibleTotals[t];
      var axisMax = usageScaleMax(selectionMax);
      var ratio = axisMax > 0 ? plotH / axisMax : 0;
      var range = days.length
        ? chartDayFull(days[0].date) + ' – ' + chartDayFull(days[days.length - 1].date)
        : '';
      var hatchUsed = false;
      for (var h = 0; h < shown.length; h += 1) {
        if (shown[h].pattern > 0) hatchUsed = true;
      }
      var modeLabel =
        mode === 'lines'
          ? 'Courbes lissées par compte'
          : 'Barres empilées par jour';
      var names = [];
      for (var n = 0; n < shown.length; n += 1) names.push(shown[n].name);
      var svgTitle = 'Évolution des tokens par jour et par compte du ' + range;
      var svgDesc =
        shown.length === 0
          ? 'Aucun compte sélectionné. ' + modeLabel + ' sur 30 jours.'
          : modeLabel +
            ' sur 30 jours, une couleur par compte' +
            (hatchUsed ? ' et un motif au-delà de huit comptes' : '') +
            ' (' + names.join(', ') + '). Total ' + formatUsageCount(totalVisible) +
            ' tokens, maximum ' + formatUsageCount(selectionMax) + ' tokens' +
            ' (échelle ' + formatCompactTokenCount(axisMax) + ').';

      clearNode(svg);
      var titleEl = svgNode('title', { id: 'usage-chart-title' });
      titleEl.textContent = svgTitle;
      svg.appendChild(titleEl);
      var descEl = svgNode('desc', { id: 'usage-chart-desc' });
      descEl.textContent = svgDesc;
      svg.appendChild(descEl);
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-labelledby', 'usage-chart-title usage-chart-desc');

      if (shown.length === 0) {
        svg.setAttribute('hidden', '');
        emptyMsg.textContent = 'Aucun compte sélectionné.';
        emptyMsg.hidden = false;
        return;
      }
      svg.removeAttribute('hidden');
      emptyMsg.hidden = true;
      emptyMsg.textContent = '';

      var defs = svgNode('defs');
      for (var g = 0; g < shown.length; g += 1) {
        var grad = svgNode('linearGradient', {
          id: 'usage-chart-grad-' + (g + 1),
          x1: '0',
          y1: '0',
          x2: '0',
          y2: '1',
        });
        grad.appendChild(
          svgNode('stop', {
            offset: '0%',
            'class': 'usage-chart-stop chart-stop-' + shown[g].color,
            'stop-opacity': '0.95',
          }),
        );
        grad.appendChild(
          svgNode('stop', {
            offset: '100%',
            'class': 'usage-chart-stop chart-stop-' + shown[g].color,
            'stop-opacity': '0.65',
          }),
        );
        defs.appendChild(grad);
      }
      if (mode === 'bars') {
        var usedKinds = [];
        for (var u = 0; u < shown.length; u += 1) {
          if (shown[u].pattern > 0 && usedKinds.indexOf(shown[u].pattern) === -1) {
            usedKinds.push(shown[u].pattern);
          }
        }
        for (var p = 0; p < usedKinds.length; p += 1) {
          var patternEl = svgNode('pattern', {
            id: 'usage-chart-p-' + usedKinds[p],
            patternUnits: 'userSpaceOnUse',
            width: '6',
            height: '6',
          });
          appendPatternShapes(patternEl, usedKinds[p]);
          defs.appendChild(patternEl);
        }
      }
      // Courbes : la bande de trace s'arrete a `baseY` (axe du zero). La
      // geometrie est deja bornee (monotonePath), ce cadre retire le demi-trait
      // (1,8 px, bouts ronds) qui depasserait sous l'axe (ADR-0106).
      if (mode !== 'bars') {
        var chartClip = svgNode('clipPath', { id: 'usage-chart-clip' });
        chartClip.appendChild(svgNode('rect', { x: '0', y: '0', width: String(width), height: String(baseY) }));
        defs.appendChild(chartClip);
      }
      svg.appendChild(defs);

      var plot = svgNode('g', { class: 'usage-chart-plot' });
      svg.appendChild(plot);

      for (var step = 0; step <= 4; step += 1) {
        var tick = Math.round((axisMax * step) / 4);
        var gridY = chartRound(baseY - tick * ratio);
        plot.appendChild(
          svgNode('line', {
            class: 'usage-chart-grid',
            x1: left,
            y1: gridY,
            x2: left + plotW,
            y2: gridY,
          }),
        );
        var yLabel = svgNode('text', {
          class: 'usage-chart-y-label',
          x: left - 5,
          y: gridY,
          'text-anchor': 'end',
          dy: '3',
        });
        yLabel.textContent = formatCompactTokenCount(tick);
        plot.appendChild(yLabel);
      }
      plot.appendChild(
        svgNode('line', {
          class: 'usage-chart-axis',
          x1: left,
          y1: top,
          x2: left,
          y2: baseY,
        }),
      );
      plot.appendChild(
        svgNode('line', {
          class: 'usage-chart-axis',
          x1: left,
          y1: baseY,
          x2: left + plotW,
          y2: baseY,
        }),
      );

      var column = days.length > 0 ? plotW / days.length : plotW;

      if (mode === 'bars') {
        var barW = Math.max(2, column * 0.68);
        for (var dayIndex = 0; dayIndex < days.length; dayIndex += 1) {
          var day = days[dayIndex];
          var dayGroup = svgNode('g', {
            class: 'usage-chart-day',
            'data-date': day.date,
          });
          var x = left + dayIndex * column + (column - barW) / 2;
          var segments = [];
          var cumulativePx = 0;
          for (var s = 0; s < shown.length; s += 1) {
            var segValue = countFor(day, shown[s].name);
            if (segValue <= 0) continue;
            // Empilement sur les hauteurs RENDUES (plancher 0,4 px inclus) :
            // aucun segment du dessus ne recouvre le bas du precedent.
            var segH = chartRound(Math.max(0.4, segValue * ratio));
            var segY = chartRound(baseY - cumulativePx - segH);
            segments.push({
              account: shown[s],
              gradient: 'usage-chart-grad-' + (s + 1),
              y: segY,
              h: segH,
            });
            cumulativePx = chartRound(cumulativePx + segH);
          }
          for (var seg = 0; seg < segments.length; seg += 1) {
            var itemSeg = segments[seg];
            var isTop = seg === segments.length - 1;
            var radius = Math.min(2.4, barW / 2, Math.max(0, itemSeg.h / 2));
            var attrs = {
              class: 'usage-chart-bar' + (isTop ? ' usage-chart-bar-top' : ''),
              fill: 'url(#' + itemSeg.gradient + ')',
              'data-account': itemSeg.account.name,
              'data-date': day.date,
            };
            var shapeNode;
            if (isTop) {
              attrs.d = roundedBarPath(x, itemSeg.y, barW, itemSeg.h, radius);
              shapeNode = svgNode('path', attrs);
            } else {
              attrs.x = chartRound(x);
              attrs.y = chartRound(itemSeg.y);
              attrs.width = chartRound(barW);
              attrs.height = chartRound(itemSeg.h);
              shapeNode = svgNode('rect', attrs);
            }
            dayGroup.appendChild(shapeNode);
            if (itemSeg.account.pattern > 0) {
              var overlayAttrs = {
                class: 'usage-chart-bar usage-chart-hatch-overlay',
                fill: 'url(#usage-chart-p-' + itemSeg.account.pattern + ')',
                'data-account': itemSeg.account.name,
                'data-date': day.date,
                'data-pattern': 'usage-chart-p-' + itemSeg.account.pattern,
              };
              var overlayNode;
              if (isTop) {
                overlayAttrs.d = roundedBarPath(x, itemSeg.y, barW, itemSeg.h, radius);
                overlayNode = svgNode('path', overlayAttrs);
              } else {
                overlayAttrs.x = chartRound(x);
                overlayAttrs.y = chartRound(itemSeg.y);
                overlayAttrs.width = chartRound(barW);
                overlayAttrs.height = chartRound(itemSeg.h);
                overlayNode = svgNode('rect', overlayAttrs);
              }
              dayGroup.appendChild(overlayNode);
            }
          }
          var hit = svgNode('rect', {
            class: 'usage-chart-hit',
            x: chartRound(left + dayIndex * column),
            y: top,
            width: chartRound(column),
            height: plotH,
            fill: 'transparent',
            'data-date': day.date,
            'data-index': dayIndex,
          });
          bindDayHover(hit, dayIndex);
          dayGroup.appendChild(hit);
          plot.appendChild(dayGroup);
        }
      } else {
        // Courbes lissees monotones (Fritsch-Carlson, sans depassement).
        for (var lineIndex = 0; lineIndex < shown.length; lineIndex += 1) {
          var acc = shown[lineIndex];
          var colorClass = 'chart-stroke-' + acc.color;
          var points = [];
          var xs = [];
          var ys = [];
          for (var ld = 0; ld < days.length; ld += 1) {
            var lx = left + ld * column + column / 2;
            var ly = baseY - countFor(days[ld], acc.name) * ratio;
            points.push({ x: lx, y: ly });
            xs.push(chartRound(lx));
            ys.push(chartRound(ly));
          }
          var dash = acc.pattern > 0 ? USAGE_LINE_DASHES[acc.pattern] || '' : '';
          var pathAttrs = {
            class:
              'usage-chart-line ' +
              colorClass +
              (dash ? ' usage-chart-line-fade' : ' usage-chart-line-draw'),
            d: monotonePath(points),
            fill: 'none',
            'clip-path': 'url(#usage-chart-clip)',
            'data-account': acc.name,
          };
          if (dash) pathAttrs['stroke-dasharray'] = dash;
          else pathAttrs.pathLength = '1';
          plot.appendChild(svgNode('path', pathAttrs));

          for (var pd = 0; pd < days.length; pd += 1) {
            if (countFor(days[pd], acc.name) <= 0) continue;
            var point = svgNode('circle', {
              class: 'usage-chart-point chart-c' + acc.color,
              cx: xs[pd],
              cy: ys[pd],
              r: '1.7',
              'clip-path': 'url(#usage-chart-clip)',
              'data-account': acc.name,
              'data-date': days[pd].date,
            });
            bindDayHover(point, pd);
            plot.appendChild(point);
          }
          var focusCircle = svgNode('circle', {
            class: 'usage-chart-point-focus chart-c' + acc.color,
            cx: xs[0],
            cy: ys[0],
            r: '3.4',
            'clip-path': 'url(#usage-chart-clip)',
          });
          plot.appendChild(focusCircle);
          activeFocus.push({
            el: focusCircle,
            name: acc.name,
            xs: xs,
            ys: ys,
          });
        }
        for (var hitDay = 0; hitDay < days.length; hitDay += 1) {
          var lineHit = svgNode('rect', {
            class: 'usage-chart-hit',
            x: chartRound(left + hitDay * column),
            y: top,
            width: chartRound(column),
            height: plotH,
            fill: 'transparent',
            'data-date': days[hitDay].date,
            'data-index': hitDay,
          });
          bindDayHover(lineHit, hitDay);
          plot.appendChild(lineHit);
        }
      }

      var xIndexes = [];
      for (var xi = 0; xi < days.length; xi += 5) xIndexes.push(xi);
      if (days.length > 0 && xIndexes.indexOf(days.length - 1) === -1) {
        xIndexes.push(days.length - 1);
      }
      for (var lbl = 0; lbl < xIndexes.length; lbl += 1) {
        var idx = xIndexes[lbl];
        var xText = svgNode('text', {
          class: 'usage-chart-x-label',
          x: chartRound(left + idx * column + column / 2),
          y: baseY + 15,
          'text-anchor': 'middle',
        });
        xText.textContent = chartDayShort(days[idx].date);
        plot.appendChild(xText);
      }
    }

    renderChart();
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
    var stopBtn = document.getElementById('stop-turn');
    var typingEl = document.getElementById('typing'); var typingElapsedEl = document.getElementById('typing-elapsed'); var typingShownAt = 0; var typingTimer = null;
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
    var threadsSelectAllBtn = document.getElementById('threads-select-all');
    var threadsSelectedCountEl = document.getElementById('threads-selected-count');
    var threadsDeleteSelectedBtn = document.getElementById('threads-delete-selected');
    var threadsActionStatusEl = document.getElementById('threads-action-status');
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
    var confirmTitleEl = document.getElementById('confirm-title');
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
    var selectedThreads = new Set();
    var threadsDeleting = false;
    var selectedThreadId = initialThreadId;
    var lastMessages = null;
    var lastBusy = null;
    var lastAccountBusy = null;
    var lastActivity = null;
    var lastDraft = null;
    var lastTurnId = null;
    var lastTurnBoundary = -1;
    var awaitingReply = false;
    var awaitingSawBusy = false;
    var awaitingContext = null;
    var polling = false;
    var refreshing = false;
    var stopping = false;
    var timer = null;
    var pollGeneration = 0;
    var viewGeneration = 0;
    var messageStamps = [];
    var previousMessages = [];
    var pendingSent = null;
    var assistantEnterSeen = new Set();
    var ASSISTANT_ENTER_MAX = 200;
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
    var AWAITING_MAX_MS = 960000;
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

    function selectableThreads() {
      var out = [];
      for (var i = 0; i < threads.length; i += 1) {
        var thread = threads[i];
        if (thread && typeof thread.id === 'string' && !thread.busy) out.push(thread);
      }
      return out;
    }

    function updateThreadSelectionUI() {
      var present = new Set();
      for (var i = 0; i < threads.length; i += 1) {
        if (threads[i] && typeof threads[i].id === 'string') present.add(threads[i].id);
      }
      selectedThreads.forEach(function (id) {
        if (!present.has(id)) selectedThreads.delete(id);
      });
      var selectable = selectableThreads();
      var selectableIds = new Set();
      for (var s = 0; s < selectable.length; s += 1) selectableIds.add(selectable[s].id);
      selectedThreads.forEach(function (id) {
        if (!selectableIds.has(id)) selectedThreads.delete(id);
      });
      var selectedCount = selectedThreads.size;
      if (threadsListEl) {
        var boxes = collectByClass(threadsListEl, 'thread-select');
        for (var k = 0; k < boxes.length; k += 1) {
          var boxId = boxes[k].getAttribute ? boxes[k].getAttribute('data-thread-id') : null;
          boxes[k].checked = Boolean(boxId && selectedThreads.has(boxId));
        }
      }
      if (threadsSelectAllBtn) {
        threadsSelectAllBtn.disabled = selectable.length === 0 || threadsDeleting;
        threadsSelectAllBtn.textContent =
          selectable.length > 0 && selectedCount === selectable.length
            ? 'Tout désélectionner'
            : 'Tout sélectionner';
      }
      if (threadsSelectedCountEl) {
        threadsSelectedCountEl.textContent =
          selectedCount + (selectedCount > 1 ? ' sélectionnés' : ' sélectionné');
      }
      if (threadsDeleteSelectedBtn) {
        threadsDeleteSelectedBtn.disabled = selectedCount === 0 || threadsDeleting;
      }
    }

    function threadDeleteDialogMessage(titles) {
      var list = Array.isArray(titles) ? titles : [];
      var count = list.length;
      var header =
        'Supprimer ' +
        count +
        ' discussion' +
        (count > 1 ? 's' : '') +
        ' ? Elle n\'apparaîtra plus dans vos discussions.';
      if (count === 0) return header;
      var shown = list.slice(0, 5);
      return header + ' (' + shown.join(', ') + (count > 5 ? ', …' : '') + ')';
    }

    function threadDeleteConfirmTitle(count) {
      return count > 1 ? 'Supprimer ' + count + ' discussions ?' : 'Supprimer cette discussion ?';
    }

    function focusThreadsAfterDelete() {
      var target =
        threadsSelectAllBtn && !threadsSelectAllBtn.disabled
          ? threadsSelectAllBtn
          : newThreadBtn;
      if (target && typeof target.focus === 'function') {
        try {
          target.focus();
        } catch (e) {
          // Focus non critique.
        }
      }
    }

    function deleteSelectedThreads() {
      if (threadsDeleting) return;
      var ids = [];
      var titles = [];
      for (var i = 0; i < threads.length; i += 1) {
        var thread = threads[i];
        if (
          thread &&
          typeof thread.id === 'string' &&
          selectedThreads.has(thread.id) &&
          !thread.busy
        ) {
          ids.push(thread.id);
          titles.push(thread.title || 'Nouvelle discussion');
        }
      }
      if (ids.length === 0) return;
      askConfirm(threadDeleteDialogMessage(titles), threadDeleteConfirmTitle(ids.length)).then(function (ok) {
        if (!ok) return;
        threadsDeleting = true;
        updateThreadSelectionUI();
        if (threadsErrorEl) threadsErrorEl.textContent = '';
        if (threadsActionStatusEl) threadsActionStatusEl.textContent = '';
        var wasSelected = selectedThreadId && ids.indexOf(selectedThreadId) !== -1;
        requestJson('/api/me/threads/delete', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf,
            Accept: 'application/json',
          },
          body: JSON.stringify({ ids: ids }),
        })
          .then(function (data) {
            var deleted = data && Array.isArray(data.deleted) ? data.deleted : [];
            var errors = data && Array.isArray(data.errors) ? data.errors : [];
            for (var d = 0; d < deleted.length; d += 1) {
              selectedThreads.delete(deleted[d]);
            }
            if (deleted.length > 0) {
              threads = threads.filter(function (thread) {
                return !thread || deleted.indexOf(thread.id) === -1;
              });
            }
            var entryErrorText = '';
            if (errors.length > 0) {
              var messages = [];
              for (var e = 0; e < errors.length; e += 1) {
                var entry = errors[e] || {};
                var target = entry.id ? threadById(entry.id) : null;
                var label = target ? target.title || 'Nouvelle discussion' : entry.id || '';
                messages.push(
                  (label ? label + ' : ' : '') + (entry.error || 'Suppression impossible.'),
                );
              }
              entryErrorText = messages.join(' ');
            }
            if (threadsActionStatusEl) {
              var message =
                deleted.length +
                ' discussion' +
                (deleted.length > 1 ? 's' : '') +
                ' supprimée' +
                (deleted.length > 1 ? 's' : '') +
                '.';
              if (errors.length) {
                message +=
                  ' ' +
                  errors.length +
                  ' erreur' +
                  (errors.length > 1 ? 's' : '') +
                  '.';
              }
              threadsActionStatusEl.textContent = message;
            }
            var activeDeleted = Boolean(wasSelected && deleted.indexOf(selectedThreadId) !== -1);
            if (activeDeleted) {
              selectedThreadId = '';
              closeRenameForm();
              resetThreadView();
              setLocationThread('');
            }
            renderThreads();
            return refreshThreads().then(function () {
              if (threadsErrorEl) threadsErrorEl.textContent = entryErrorText;
              if (activeDeleted) restartPoll();
              threadsDeleting = false;
              updateThreadSelectionUI();
              focusThreadsAfterDelete();
            });
          })
          .catch(function (err) {
            if (err && err.message === 'auth') return;
            if (threadsErrorEl) {
              threadsErrorEl.textContent =
                'Suppression impossible.' + (err && err.message ? ' ' + err.message : '');
            }
          })
          .finally(function () {
            threadsDeleting = false;
            updateThreadSelectionUI();
          });
      });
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

    // Animation d'arrivee des nouvelles reponses assistant (ADR-0088).
    // renderMessages reconstruit tout le DOM : sans registre, chaque poll
    // rejouerait l'animation sur l'historique. Le registre vit par fil, est
    // purge au-dela de ASSISTANT_ENTER_MAX cles et vide au changement de fil.
    function resetAssistantEnter() {
      assistantEnterSeen.clear();
    }

    function assistantMessageKey(text) {
      var value = typeof text === 'string' ? text : '';
      var hash = 5381;
      for (var i = 0; i < value.length; i += 1) {
        hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0;
      }
      return value.length + ':' + hash;
    }

    function rememberAssistantEnter(key) {
      assistantEnterSeen.add(key);
      while (assistantEnterSeen.size > ASSISTANT_ENTER_MAX) {
        var oldest = assistantEnterSeen.values().next().value;
        assistantEnterSeen.delete(oldest);
      }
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

      // Chaque message assistant rendu est enregistre comme vu (historique
      // compris) : seule la premiere apparition d'une reponse du tour courant
      // est animee. La frontiere du tour vient du serveur (turnId + index du
      // message utilisateur du tour, turnBoundary, attaches a awaitingContext
      // par awaitingContext.turnId) : seuls les assistants situes apres cette
      // frontiere dans la liste du tour courant, et jamais vus, recoivent
      // msg-enter. Un texte utilisateur homonyme dans l'historique ne cree
      // donc jamais de fausse frontiere ; une charge perimee (turnId different
      // ou frontiere absente) n'anime rien.
      var activeTurnBoundary = -1;
      if (
        awaitingReply &&
        awaitingContext &&
        awaitingContext.threadId === selectedThreadId &&
        awaitingContext.generation === viewGeneration &&
        typeof awaitingContext.turnId === 'string' &&
        lastTurnId === awaitingContext.turnId &&
        Number.isInteger(lastTurnBoundary) &&
        lastTurnBoundary >= 0 &&
        lastTurnBoundary < list.length
      ) {
        activeTurnBoundary = lastTurnBoundary;
      }
      var animateEnter = {};
      list.forEach(function (msg, index) {
        if (!msg || msg.role !== 'assistant') return;
        var enterKey = assistantMessageKey(msg.text);
        if (
          activeTurnBoundary >= 0 &&
          index > activeTurnBoundary &&
          !assistantEnterSeen.has(enterKey)
        ) {
          animateEnter[index] = true;
        }
        rememberAssistantEnter(enterKey);
      });

      var renderedNodes = [];
      list.forEach(function (msg, index) {
        var article = document.createElement('article');
        var role = msg && msg.role === 'assistant' ? 'assistant' : 'user';
        article.className = 'msg msg-' + role + (animateEnter[index] ? ' msg-enter' : '');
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

    function renderDraftBubble(draft) {
      if (!messagesEl) return;
      var text = typeof draft === 'string' ? draft : '';
      var existing = messagesEl.querySelector('.msg-draft');
      if (!text) {
        if (existing) {
          existing.parentNode.removeChild(existing);
          updateScrollBottomButton();
        }
        return;
      }
      var stick = isNearBottom();
      if (!existing) {
        existing = document.createElement('article');
        existing.className = 'msg msg-assistant msg-draft';
        var bubble = document.createElement('div');
        bubble.className = 'msg-bubble';
        var head = document.createElement('div');
        head.className = 'msg-meta';
        var roleEl = document.createElement('span');
        roleEl.className = 'role';
        roleEl.textContent = 'Atelier';
        head.appendChild(roleEl);
        bubble.appendChild(head);
        var textEl = document.createElement('div');
        textEl.className = 'text plain-text';
        bubble.appendChild(textEl);
        existing.appendChild(bubble);
        messagesEl.appendChild(existing);
      }
      var draftTextEl = existing.querySelector('.msg-bubble .text');
      if (draftTextEl) setText(draftTextEl, text);
      if (stick) scrollToBottom();
      updateScrollBottomButton();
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
      // Bouton « Arrêter » (ADR-0104) : visible seulement quand l'atelier
      // travaille dans ce fil (`busy` du serveur), jamais pour un envoi en vol
      // ni pour un fil occupe par une autre discussion.
      if (stopBtn) stopBtn.hidden = lastBusy !== true;
    }

    function updateTyping() {
      if (typingLabelEl) setText(typingLabelEl, lastActivity || "L'atelier travaille…");
      if (typingEl) { typingEl.hidden = !(lastBusy === true || awaitingReply === true); updateTypingSteps(lastBusy === true, awaitingReply === true, lastActivity); }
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
      lastDraft = null;
      lastTurnId = null;
      lastTurnBoundary = -1;
      clearAwaitingReply();
      pendingSent = null;
      messageStamps = [];
      previousMessages = [];
      resetAssistantEnter();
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
        updateThreadSelectionUI();
        return;
      }
      threads.forEach(function (thread) {
        if (!thread || typeof thread.id !== 'string') return;
        var title = thread.title || 'Nouvelle discussion';
        var item = document.createElement('li');
        item.className = 'thread-item' + (thread.id === selectedThreadId ? ' active' : '');
        item.setAttribute('data-thread-id', thread.id);

        var selectLabel = document.createElement('label');
        selectLabel.className = 'thread-select-label';
        selectLabel.setAttribute('title', 'Sélectionner ' + title);
        var selectBox = document.createElement('input');
        selectBox.type = 'checkbox';
        selectBox.className = 'thread-select';
        selectBox.setAttribute('data-thread-id', thread.id);
        selectBox.setAttribute('aria-label', 'Sélectionner ' + title);
        selectBox.checked = selectedThreads.has(thread.id);
        selectBox.disabled = Boolean(thread.busy);
        selectBox.addEventListener('change', function () {
          if (selectBox.checked) selectedThreads.add(thread.id);
          else selectedThreads.delete(thread.id);
          updateThreadSelectionUI();
        });
        selectLabel.appendChild(selectBox);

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
        item.appendChild(selectLabel);
        item.appendChild(open);
        item.appendChild(actions);
        threadsListEl.appendChild(item);
      });
      updateThreadSelectionUI();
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
      lastDraft = null;
      lastTurnId = null;
      lastTurnBoundary = -1;
      clearAwaitingReply();
      pendingSent = null;
      messageStamps = [];
      previousMessages = [];
      resetAssistantEnter();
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
      lastTurnId = typeof data.turnId === 'string' ? data.turnId : null;
      lastTurnBoundary = Number.isInteger(data.turnBoundary) ? data.turnBoundary : -1;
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
      var draft = busy && typeof data.draft === 'string' && data.draft.trim() ? data.draft : null;
      lastDraft = draft;
      renderDraftBubble(draft);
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

    function askConfirm(message, title) {
      if (!confirmDialog || !confirmOk || !confirmCancel) return Promise.resolve(false);
      if (confirmTitleEl) {
        confirmTitleEl.textContent = title || 'Supprimer cette discussion ?';
      }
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
      askConfirm('Supprimer « ' + title + ' » ? Elle n\'apparaîtra plus dans vos discussions.').then(function (ok) {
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

    // Arret du tour en cours (ADR-0104) : POST /api/me/threads/<id>/stop avec
    // le jeton CSRF. Le serveur interrompt l'agent, relache le long-poll et
    // rend le fil au repos ; l'attente locale du tour est abandonnee.
    function stopTurn() {
      if (!stopBtn || stopping) return;
      var threadId = selectedThreadId;
      var generation = viewGeneration;
      if (!threadId) return;
      stopping = true;
      stopBtn.disabled = true;
      requestJson(threadsUrl + '/' + encodeURIComponent(threadId) + '/stop', {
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
          // L'utilisateur a arrete : plus d'attente de reponse pour ce tour.
          clearAwaitingReply();
          updateTyping();
          updateComposerState();
          if (data && data.stopped === false) {
            schedule(0);
            return;
          }
          showToast('Atelier arrêté.', 'success');
          schedule(0);
        })
        .catch(function (err) {
          if (
            (err && err.message === 'auth') ||
            threadId !== selectedThreadId ||
            generation !== viewGeneration
          ) {
            return;
          }
          showToast(
            err && err.message
              ? String(err.message)
              : 'Impossible d’arrêter l’atelier.',
            'error',
          );
        })
        .finally(function () {
          stopping = false;
          if (stopBtn) stopBtn.disabled = false;
        });
    }

    if (stopBtn) {
      stopBtn.addEventListener('click', stopTurn);
    }
    if (threadsSelectAllBtn) {
      threadsSelectAllBtn.addEventListener('click', function () {
        var selectable = selectableThreads();
        if (selectable.length === 0) return;
        var allSelected = true;
        for (var i = 0; i < selectable.length; i += 1) {
          if (!selectedThreads.has(selectable[i].id)) {
            allSelected = false;
            break;
          }
        }
        for (var j = 0; j < selectable.length; j += 1) {
          if (allSelected) selectedThreads.delete(selectable[j].id);
          else selectedThreads.add(selectable[j].id);
        }
        updateThreadSelectionUI();
      });
    }
    if (threadsDeleteSelectedBtn) {
      threadsDeleteSelectedBtn.addEventListener('click', function () {
        deleteSelectedThreads();
      });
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
      autoGrow(); window.addEventListener('resize', autoGrow);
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
          .then(function (response) {
            if (selectedThreadId !== activeThreadId || viewGeneration !== sendViewGeneration) {
              return false;
            }
            var sentTurnId =
              response && typeof response.turnId === 'string' ? response.turnId : null;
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
              turnId: sentTurnId,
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

    // Indicateur de travail a etapes (ADR-0109) : trois phases reelles du tour
    // posees sur #typing (data-phase) pour la feuille de style, et duree
    // ecoulee en secondes dans #typing-elapsed. Pas de minuteur sans element
    // (pages sans fil) ; il s'arrete des que le bloc est masque.
    function updateTypingSteps(busy, awaiting, activity) {
      if (!typingEl) return;
      if (typingEl.hidden) {
        resetTypingTimer();
        return;
      }
      var phase = busy ? (activity ? 'active' : 'working') : (awaiting ? 'sent' : 'idle');
      if (typingEl.setAttribute) typingEl.setAttribute('data-phase', phase);
      if (!typingShownAt) typingShownAt = Date.now();
      renderTypingElapsed();
      if (!typingTimer && typeof setInterval === 'function') {
        typingTimer = setInterval(renderTypingElapsed, 1000);
      }
    }

    function resetTypingTimer() {
      if (typingTimer && typeof clearInterval === 'function') clearInterval(typingTimer);
      typingTimer = null;
      typingShownAt = 0;
      if (typingElapsedEl) setText(typingElapsedEl, '');
      if (typingEl && typingEl.setAttribute) typingEl.setAttribute('data-phase', 'idle');
    }

    function renderTypingElapsed() {
      if (!typingElapsedEl || !typingShownAt) return;
      var seconds = Math.max(0, Math.floor((Date.now() - typingShownAt) / 1000));
      setText(typingElapsedEl, seconds + ' s');
    }
  }

  initLayoutMetrics();
  initChat();
  initGallery();
  initAdminFiles();
  initAdminUsageChart();
})();
