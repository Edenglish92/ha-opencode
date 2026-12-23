// Parseur Markdown minimal du portail Atelier (aucune dependance, aucune
// ressource externe, CSP script-src 'self'). Le rendu construit uniquement
// des noeuds DOM avec createElement/createTextNode/textContent : le texte du
// modele n'est jamais interprete comme du HTML.
(function (root) {
  'use strict';

  var ESCAPABLE = '\\`*_{}[]()#+-.!>~|';

  function safeUrl(raw) {
    var value = String(raw == null ? '' : raw).trim();
    if (!/^https?:\/\//i.test(value)) return '';
    // Refuse les caracteres de controle et les espaces bruts.
    if (/[\u0000-\u001f\u007f\s]/.test(value)) return '';
    return value;
  }

  // Image inline : uniquement /api/me/files/<fichier> (route des vignettes de
  // la galerie), extension raster de la galerie, nom simple sans traversee ni
  // requete. Toute autre URL reste du texte litteral.
  var LOCAL_IMAGE_PATH = /^\/api\/me\/files\/([^\/?#]+)$/;
  var RASTER_IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i;
  var MAX_IMAGE_NAME_CHARS = 120;

  function safeImageUrl(raw) {
    var value = String(raw == null ? '' : raw).trim();
    if (!value) return '';
    if (/[\u0000-\u001f\u007f\s]/.test(value)) return '';
    var match = LOCAL_IMAGE_PATH.exec(value);
    if (!match) return '';
    var name;
    try {
      name = decodeURIComponent(match[1]);
    } catch (err) {
      return '';
    }
    if (!name || name.length > MAX_IMAGE_NAME_CHARS) return '';
    if (name.charAt(0) === '.') return '';
    if (name.indexOf('..') !== -1 || name.indexOf('/') !== -1 || name.indexOf('\\') !== -1) {
      return '';
    }
    if (/[?#]/.test(name)) return '';
    if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return '';
    if (!RASTER_IMAGE_EXT.test(name)) return '';
    return value;
  }

  function decodeAltText(raw) {
    return String(raw == null ? '' : raw).replace(/\\(.)/g, function (match, ch) {
      return ESCAPABLE.indexOf(ch) !== -1 ? ch : match;
    });
  }

  var MAX_BLOCK_DEPTH = 8;
  var MAX_INLINE_DEPTH = 8;

  function parseInline(text, depth) {
    var inlineDepth = typeof depth === 'number' ? depth : 0;
    if (inlineDepth >= MAX_INLINE_DEPTH) {
      return text ? [{ type: 'text', value: String(text) }] : [];
    }
    var nodes = [];
    var buffer = '';
    var i = 0;
    var length = text.length;

    function flush() {
      if (buffer) {
        nodes.push({ type: 'text', value: buffer });
        buffer = '';
      }
    }

    while (i < length) {
      var ch = text.charAt(i);

      // Echappement par antislash.
      if (ch === '\\' && i + 1 < length && ESCAPABLE.indexOf(text.charAt(i + 1)) !== -1) {
        buffer += text.charAt(i + 1);
        i += 2;
        continue;
      }

      // Code inline : `code`, ``code avec ` interne``.
      if (ch === '`') {
        var tickCount = 0;
        while (i + tickCount < length && text.charAt(i + tickCount) === '`') tickCount += 1;
        var fence = new Array(tickCount + 1).join('`');
        var closeIndex = text.indexOf(fence, i + tickCount);
        if (closeIndex !== -1) {
          flush();
          nodes.push({
            type: 'code',
            value: text.slice(i + tickCount, closeIndex).replace(/\n/g, ' '),
          });
          i = closeIndex + tickCount;
          continue;
        }
        buffer += fence;
        i += tickCount;
        continue;
      }

      // Image Markdown ![alt](url) : chemin local de la galerie seulement.
      if (ch === '!' && text.charAt(i + 1) === '[') {
        var imageMatch = /^!\[((?:\\.|[^\]\\])*)\]\(([^)]*)\)/.exec(text.slice(i));
        if (imageMatch) {
          var imageSrc = safeImageUrl(imageMatch[2]);
          if (imageSrc) {
            flush();
            nodes.push({
              type: 'image',
              src: imageSrc,
              alt: decodeAltText(imageMatch[1]),
            });
            i += imageMatch[0].length;
            continue;
          }
          buffer += imageMatch[0];
          i += imageMatch[0].length;
          continue;
        }
      }

      // Lien Markdown [texte](url) : http(s) uniquement.
      if (ch === '[') {
        var closeBracket = text.indexOf(']', i + 1);
        if (closeBracket !== -1 && text.charAt(closeBracket + 1) === '(') {
          var closeParen = text.indexOf(')', closeBracket + 2);
          if (closeParen !== -1) {
            var label = text.slice(i + 1, closeBracket);
            var rawHref = text.slice(closeBracket + 2, closeParen).trim();
            var href = safeUrl(rawHref);
            if (href) {
              flush();
              nodes.push({
                type: 'link',
                href: href,
                children: parseInline(label, inlineDepth + 1),
              });
              i = closeParen + 1;
              continue;
            }
          }
        }
        buffer += ch;
        i += 1;
        continue;
      }

      // Autolien <https://...>.
      if (ch === '<') {
        var endAngle = text.indexOf('>', i + 1);
        if (endAngle !== -1) {
          var inside = text.slice(i + 1, endAngle).trim();
          var autoHref = safeUrl(inside);
          if (autoHref) {
            flush();
            nodes.push({
              type: 'link',
              href: autoHref,
              children: [{ type: 'text', value: inside }],
            });
            i = endAngle + 1;
            continue;
          }
        }
        buffer += ch;
        i += 1;
        continue;
      }

      // Barre ~~texte~~.
      if (ch === '~' && text.charAt(i + 1) === '~') {
        var strikeClose = -1;
        var strikeSearch = i + 2;
        while (strikeSearch < length) {
          var foundStrike = text.indexOf('~~', strikeSearch);
          if (foundStrike === -1) break;
          if (text.charAt(foundStrike - 1) === '\\') {
            strikeSearch = foundStrike + 2;
            continue;
          }
          if (foundStrike > i + 2) {
            strikeClose = foundStrike;
            break;
          }
          strikeSearch = foundStrike + 2;
        }
        if (strikeClose !== -1) {
          flush();
          nodes.push({
            type: 'strike',
            children: parseInline(text.slice(i + 2, strikeClose), inlineDepth + 1),
          });
          i = strikeClose + 2;
          continue;
        }
        buffer += '~~';
        i += 2;
        continue;
      }

      // Gras / italique **, __, *, _.
      if (ch === '*' || ch === '_') {
        var strong = text.charAt(i + 1) === ch;
        var marker = strong ? ch + ch : ch;
        var contentStart = i + marker.length;
        var closeAt = -1;
        var search = contentStart;
        while (search < length) {
          var found = text.indexOf(marker, search);
          if (found === -1) break;
          if (text.charAt(found - 1) === '\\') {
            search = found + marker.length;
            continue;
          }
          if (found > contentStart) {
            closeAt = found;
            break;
          }
          search = found + marker.length;
        }
        if (closeAt !== -1) {
          flush();
          var inner = text.slice(contentStart, closeAt);
          nodes.push({
            type: strong ? 'strong' : 'em',
            children: parseInline(inner, inlineDepth + 1),
          });
          i = closeAt + marker.length;
          continue;
        }
        buffer += marker;
        i += marker.length;
        continue;
      }

      // URL nue http(s) jusqu'a un separateur.
      if (ch === 'h' && /^https?:\/\//i.test(text.slice(i, i + 8))) {
        var urlEnd = i;
        while (urlEnd < length && !/[\s<>"']/.test(text.charAt(urlEnd))) urlEnd += 1;
        var candidate = text.slice(i, urlEnd);
        var trailing = '';
        while (/[.,;:!?)]$/.test(candidate)) {
          trailing = candidate.charAt(candidate.length - 1) + trailing;
          candidate = candidate.slice(0, -1);
        }
        var bareHref = safeUrl(candidate);
        if (bareHref) {
          flush();
          nodes.push({
            type: 'link',
            href: bareHref,
            children: [{ type: 'text', value: candidate }],
          });
          if (trailing) buffer += trailing;
          i = urlEnd;
          continue;
        }
      }

      if (ch === '\n') {
        flush();
        nodes.push({ type: 'break' });
        i += 1;
        continue;
      }

      buffer += ch;
      i += 1;
    }
    flush();
    return nodes;
  }

  var FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+-]{0,20})\s*$/;
  var HEADING_RE = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  var HR_RE = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
  var UL_RE = /^ {0,3}[-*+]\s+(.*)$/;
  var OL_RE = /^ {0,3}(\d{1,9})[.)]\s+(.*)$/;
  var QUOTE_RE = /^ {0,3}>\s?(.*)$/;
  var MAX_TABLE_COLUMNS = 8;
  var TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;

  function splitTableRow(line) {
    var trimmed = String(line == null ? '' : line).trim();
    if (trimmed.charAt(0) === '|') trimmed = trimmed.slice(1);
    if (
      trimmed.length > 0 &&
      trimmed.charAt(trimmed.length - 1) === '|' &&
      trimmed.charAt(trimmed.length - 2) !== '\\'
    ) {
      trimmed = trimmed.slice(0, -1);
    }
    var cells = [];
    var buffer = '';
    for (var i = 0; i < trimmed.length; i += 1) {
      var ch = trimmed.charAt(i);
      if (ch === '\\' && i + 1 < trimmed.length && trimmed.charAt(i + 1) === '|') {
        buffer += '\\|';
        i += 1;
        continue;
      }
      if (ch === '|') {
        cells.push(buffer.trim());
        buffer = '';
        continue;
      }
      buffer += ch;
    }
    cells.push(buffer.trim());
    return cells;
  }

  function isTableSeparator(line) {
    if (String(line == null ? '' : line).indexOf('|') === -1) return false;
    var cells = splitTableRow(line);
    if (cells.length === 0) return false;
    for (var i = 0; i < cells.length; i += 1) {
      if (!TABLE_SEP_CELL_RE.test(cells[i])) return false;
    }
    return true;
  }

  function isTableStartAt(lines, index) {
    if (index + 1 >= lines.length) return false;
    if (String(lines[index] == null ? '' : lines[index]).indexOf('|') === -1) return false;
    if (!isTableSeparator(lines[index + 1])) return false;
    var headerCells = splitTableRow(lines[index]);
    var sepCells = splitTableRow(lines[index + 1]);
    return headerCells.length > 0 && headerCells.length === sepCells.length;
  }

  function isBlockStart(line) {
    return (
      FENCE_RE.test(line) ||
      HEADING_RE.test(line) ||
      HR_RE.test(line) ||
      QUOTE_RE.test(line) ||
      UL_RE.test(line) ||
      OL_RE.test(line)
    );
  }

  function parseBlocks(source, depth) {
    var blockDepth = typeof depth === 'number' ? depth : 0;
    var lines = String(source == null ? '' : source)
      .replace(/\r\n?/g, '\n')
      .split('\n');
    var blocks = [];
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];

      if (!line.trim()) {
        i += 1;
        continue;
      }

      var fenceMatch = FENCE_RE.exec(line);
      if (fenceMatch) {
        var fenceChar = fenceMatch[1].charAt(0);
        var fenceLen = fenceMatch[1].length;
        var lang = fenceMatch[2] || '';
        var codeLines = [];
        i += 1;
        var closed = false;
        while (i < lines.length) {
          var closing = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
          if (
            closing &&
            closing[1].charAt(0) === fenceChar &&
            closing[1].length >= fenceLen
          ) {
            closed = true;
            i += 1;
            break;
          }
          codeLines.push(lines[i]);
          i += 1;
        }
        if (!closed && i === lines.length) {
          // Bloc de code non ferme : tout le reste est du code.
        }
        blocks.push({
          type: 'code',
          lang: lang,
          text: codeLines.join('\n'),
        });
        continue;
      }

      var headingMatch = HEADING_RE.exec(line);
      if (headingMatch) {
        blocks.push({
          type: 'heading',
          level: headingMatch[1].length,
          inline: parseInline(headingMatch[2]),
        });
        i += 1;
        continue;
      }

      if (HR_RE.test(line)) {
        blocks.push({ type: 'hr' });
        i += 1;
        continue;
      }

      if (isTableStartAt(lines, i)) {
        var headerCells = splitTableRow(line);
        var columnCount = Math.min(headerCells.length, MAX_TABLE_COLUMNS);
        i += 2;
        var tableRows = [];
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') !== -1) {
          var rowCells = splitTableRow(lines[i]);
          var normalized = [];
          for (var c = 0; c < columnCount; c += 1) {
            normalized.push({ inline: parseInline(rowCells[c] || '') });
          }
          tableRows.push(normalized);
          i += 1;
        }
        blocks.push({
          type: 'table',
          columns: columnCount,
          header: headerCells.slice(0, columnCount).map(function (cell) {
            return { inline: parseInline(cell) };
          }),
          rows: tableRows,
        });
        continue;
      }

      if (blockDepth < MAX_BLOCK_DEPTH && QUOTE_RE.test(line)) {
        var quoteLines = [];
        while (i < lines.length) {
          var qm = QUOTE_RE.exec(lines[i]);
          if (!qm) break;
          quoteLines.push(qm[1]);
          i += 1;
        }
        blocks.push({
          type: 'blockquote',
          blocks: parseBlocks(quoteLines.join('\n'), blockDepth + 1),
        });
        continue;
      }

      var ulMatch = UL_RE.exec(line);
      var olMatch = UL_RE.test(line) ? null : OL_RE.exec(line);
      if (ulMatch || olMatch) {
        var ordered = Boolean(olMatch);
        var start = ordered ? parseInt(olMatch[1], 10) : 1;
        var items = [];
        while (i < lines.length) {
          var current = ordered ? OL_RE.exec(lines[i]) : UL_RE.exec(lines[i]);
          if (current) {
            items.push(ordered ? current[2] : current[1]);
            i += 1;
            // Lignes de continuation indentees.
            while (
              i < lines.length &&
              /^\s{2,}\S/.test(lines[i]) &&
              !isBlockStart(lines[i].replace(/^\s+/, ''))
            ) {
              items[items.length - 1] += '\n' + lines[i].trim();
              i += 1;
            }
            continue;
          }
          if (!lines[i].trim()) {
            // Une ligne vide termine la liste.
            break;
          }
          // Un autre bloc termine la liste.
          if (isBlockStart(lines[i])) break;
          break;
        }
        blocks.push({
          type: 'list',
          ordered: ordered,
          start: start,
          items: items.map(function (itemText) {
            return { inline: parseInline(itemText) };
          }),
        });
        continue;
      }

      // Paragraphe : lignes jusqu'a une ligne vide ou un debut de bloc.
      var quoteAtLimit = blockDepth >= MAX_BLOCK_DEPTH;
      var paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !isTableStartAt(lines, i) &&
        (!isBlockStart(lines[i]) || (quoteAtLimit && QUOTE_RE.test(lines[i])))
      ) {
        paraLines.push(lines[i]);
        i += 1;
      }
      if (paraLines.length === 0) {
        paraLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: 'paragraph', inline: parseInline(paraLines.join('\n')) });
    }

    return blocks;
  }

  function parseMarkdown(source) {
    return parseBlocks(source);
  }

  function appendInline(doc, parent, nodes) {
    nodes.forEach(function (node) {
      if (!node) return;
      if (node.type === 'text') {
        parent.appendChild(doc.createTextNode(node.value));
        return;
      }
      if (node.type === 'break') {
        parent.appendChild(doc.createElement('br'));
        return;
      }
      if (node.type === 'code') {
        var code = doc.createElement('code');
        code.className = 'inline-code';
        code.textContent = node.value;
        parent.appendChild(code);
        return;
      }
      if (node.type === 'strong' || node.type === 'em' || node.type === 'strike') {
        var el = doc.createElement(
          node.type === 'strong' ? 'strong' : node.type === 'em' ? 'em' : 'del',
        );
        appendInline(doc, el, node.children || []);
        parent.appendChild(el);
        return;
      }
      if (node.type === 'image') {
        var src = safeImageUrl(node.src);
        if (!src) return;
        var img = doc.createElement('img');
        img.setAttribute('src', src);
        img.setAttribute('alt', typeof node.alt === 'string' ? node.alt : '');
        img.setAttribute('loading', 'lazy');
        img.className = 'markdown-image';
        parent.appendChild(img);
        return;
      }
      if (node.type === 'link') {
        var href = safeUrl(node.href);
        if (!href) {
          appendInline(doc, parent, node.children || []);
          return;
        }
        var a = doc.createElement('a');
        a.setAttribute('href', href);
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
        appendInline(doc, a, node.children || []);
        parent.appendChild(a);
      }
    });
  }

  function renderBlock(doc, block) {
    if (block.type === 'heading') {
      var level = Math.max(1, Math.min(6, block.level || 1));
      var heading = doc.createElement('h' + level);
      appendInline(doc, heading, block.inline || []);
      return heading;
    }
    if (block.type === 'code') {
      var pre = doc.createElement('pre');
      pre.className = 'code-block';
      var code = doc.createElement('code');
      if (block.lang) {
        pre.setAttribute('data-lang', block.lang);
        code.setAttribute('data-lang', block.lang);
        code.className = 'language-' + block.lang;
      }
      code.textContent = block.text;
      pre.appendChild(code);
      return pre;
    }
    if (block.type === 'table') {
      var tableWrap = doc.createElement('div');
      tableWrap.className = 'table-wrap';
      var table = doc.createElement('table');
      var thead = doc.createElement('thead');
      var headRow = doc.createElement('tr');
      (block.header || []).forEach(function (cell) {
        var th = doc.createElement('th');
        appendInline(doc, th, (cell && cell.inline) || []);
        headRow.appendChild(th);
      });
      thead.appendChild(headRow);
      table.appendChild(thead);
      var tbody = doc.createElement('tbody');
      (block.rows || []).forEach(function (row) {
        var tr = doc.createElement('tr');
        (row || []).forEach(function (cell) {
          var td = doc.createElement('td');
          appendInline(doc, td, (cell && cell.inline) || []);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      tableWrap.appendChild(table);
      return tableWrap;
    }
    if (block.type === 'hr') {
      return doc.createElement('hr');
    }
    if (block.type === 'blockquote') {
      var quote = doc.createElement('blockquote');
      (block.blocks || []).forEach(function (child) {
        quote.appendChild(renderBlock(doc, child));
      });
      return quote;
    }
    if (block.type === 'list') {
      var list = doc.createElement(block.ordered ? 'ol' : 'ul');
      if (block.ordered && block.start && block.start !== 1) {
        list.setAttribute('start', String(block.start));
      }
      (block.items || []).forEach(function (item) {
        var li = doc.createElement('li');
        appendInline(doc, li, item.inline || []);
        list.appendChild(li);
      });
      return list;
    }
    var p = doc.createElement('p');
    appendInline(doc, p, block.inline || []);
    return p;
  }

  function renderMarkdown(doc, source) {
    var target = doc || (typeof document !== 'undefined' ? document : null);
    if (!target) throw new Error('document requis');
    var nodes = [];
    parseMarkdown(source).forEach(function (block) {
      nodes.push(renderBlock(target, block));
    });
    return nodes;
  }

  root.AtelierMarkdown = {
    parseMarkdown: parseMarkdown,
    renderMarkdown: renderMarkdown,
    safeUrl: safeUrl,
    safeImageUrl: safeImageUrl,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
