#!/usr/bin/env node
/**
 * atelier-web.mjs — acces web filtre pour l'atelier familial.
 *
 * Appele uniquement par /etc/atelier-web.sh, avec deux arguments fixes :
 *   node /etc/atelier-web.mjs <demande.json> <type>
 *
 * La demande a deja ete validee par le wrapper et deplacee dans le dossier de
 * session ; ce script la revalide. Aucune ecriture de fichier : stdout seulement,
 * erreurs sur stderr avec le prefixe [atelier-web] et code 1.
 *
 * Reseau :
 *   - resolution DNS explicite par le resolveur familial Cloudflare for
 *     Families (1.1.1.3, 1.0.0.3), requetes A et AAAA ;
 *   - toutes les adresses doivent etre publiques (refus loopback, RFC1918,
 *     link-local, multicast, unspecified, CGNAT 100.64/10, ULA fc00::/7,
 *     6to4/Teredo, documentation) ; 0.0.0.0, :: ou liste vide = bloque ou
 *     introuvable ;
 *   - connexion HTTPS epinglee sur l'IP resolue (lookup personnalise, SNI et
 *     verification du certificat sur le nom d'hote) ; revalidation DNS et URL
 *     a chaque redirection (max 5) ;
 *   - fetch : HTTPS seulement, delai global ~15 s, corps <= 1 Mio lu puis
 *     tronque, Content-Type text/html, text/plain, application/json,
 *     text/markdown ou application/xhtml+xml, gzip/br geres, HTML/XHTML
 *     converti en texte (<= 20 000 car.) ;
 *   - search : DuckDuckGo Lite avec SafeSearch force (kp=1), jusqu'a 12
 *     resultats filtres (hote bloque/prive/irresolvable ecarte), sortie
 *     <= 12 000 car.
 */
import dns from 'node:dns';
import fs from 'node:fs/promises';
import https from 'node:https';
import zlib from 'node:zlib';

const ATELIER_TYPES = ['search', 'fetch'];
const MAX_REQUEST_BYTES = 65536;
const MAX_QUERY_CHARS = 200;
const MAX_URL_CHARS = 2048;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_RAW_BYTES = 2 * MAX_BODY_BYTES;
const MAX_FETCH_OUTPUT_CHARS = 20000;
const MAX_SEARCH_OUTPUT_CHARS = 12000;
const MAX_RESULTS = 12;
const MAX_REDIRECTS = 5;
const DEADLINE_MS = 15000;
const DNS_SERVERS = ['1.1.1.3', '1.0.0.3'];
const ALLOWED_TYPES = [
  'text/html',
  'text/plain',
  'application/json',
  'text/markdown',
  'application/xhtml+xml',
];
const SEARCH_URL = 'https://lite.duckduckgo.com/lite/?kp=1&q=';
const MAX_SEARCH_URL_CHARS = MAX_URL_CHARS + MAX_QUERY_CHARS * 12 + 64;
const USER_AGENT = 'Mozilla/5.0 (compatible; atelier-web/1.0)';

class WebError extends Error {}

function fail(message) {
  throw new WebError(message);
}

function has(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkKeys(obj, allowed, label) {
  if (!isObject(obj)) fail(`${label} : objet attendu`);
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(`${label} : champ inconnu: ${key}`);
  }
}

function checkQuery(value) {
  if (typeof value !== 'string') fail('query : texte attendu');
  const chars = Array.from(value);
  if (chars.length < 1) fail('query : texte vide');
  if (chars.length > MAX_QUERY_CHARS) {
    fail(`query : texte trop long (max ${MAX_QUERY_CHARS} caracteres)`);
  }
  for (const ch of chars) {
    const cp = ch.codePointAt(0);
    if (cp < 32 || cp === 127 || (cp >= 128 && cp <= 159)) {
      fail('query : caracteres de controle interdits');
    }
  }
  return value;
}

function isIpv4Literal(host) {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function isNumericHost(host) {
  if (/^[0-9.]+$/.test(host)) return true;
  if (/^[0-9]+$/.test(host)) return true;
  if (/^0x[0-9a-f]+$/i.test(host)) return true;
  if (/^((0x[0-9a-f]+|\d+)\.)+(0x[0-9a-f]+|\d+)\.?$/i.test(host)) return true;
  return false;
}

function validateHost(host) {
  if (!host || host.length === 0) fail('url : hote manquant');
  if (host.includes('@')) fail('url : identifiants interdits');
  if (host.includes('[') || host.includes(']')) fail('url : adresse IP litterale interdite');
  if (isIpv4Literal(host) || isNumericHost(host) || host.includes('%')) {
    fail('url : adresse IP litterale interdite');
  }
  if (!/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.?$/.test(host)) {
    fail('url : hote invalide');
  }
  if (host.includes('..')) fail('url : hote invalide');
}

function validateUrl(input, options = {}) {
  const maxChars = typeof options.maxChars === 'number' ? options.maxChars : MAX_URL_CHARS;
  if (typeof input !== 'string') fail('url : texte attendu');
  if (Array.from(input).length > maxChars) {
    fail(`url : trop longue (max ${maxChars} caracteres)`);
  }
  if (!/^https:\/\//.test(input)) fail('url : https obligatoire');
  if (/[\x00-\x20\x7f]/.test(input)) fail('url : caracteres interdits');
  const authorityMatch = input.match(/^https:\/\/([^/?#]*)/);
  if (!authorityMatch) fail('url : hote manquant');
  const authority = authorityMatch[1];
  if (authority.includes('@')) fail('url : identifiants interdits');
  if (authority.includes('[') || authority.includes(']')) {
    fail('url : adresse IP litterale interdite');
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    fail('url : invalide');
  }
  if (parsed.protocol !== 'https:') fail('url : https obligatoire');
  if (parsed.username !== '' || parsed.password !== '') {
    fail('url : identifiants interdits');
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    fail('url : port non autorise (443 seulement)');
  }
  validateHost(parsed.hostname);
  return parsed;
}

function validateRequest(req) {
  if (!isObject(req)) fail('demande : objet JSON attendu');
  if (!has(req, 'type')) fail('type : champ requis');
  if (typeof req.type !== 'string') fail('type : texte attendu');
  if (!ATELIER_TYPES.includes(req.type)) fail(`type inconnu: ${req.type}`);
  if (req.type === 'search') {
    checkKeys(req, ['type', 'query'], 'search');
    checkQuery(req.query);
  } else {
    checkKeys(req, ['type', 'url'], 'fetch');
    validateUrl(req.url);
  }
}

async function loadRequest(file, expectedType) {
  let st;
  try {
    st = await fs.lstat(file);
  } catch {
    fail(`demande introuvable: ${file}`);
  }
  if (!st.isFile() || st.isSymbolicLink()) {
    fail('demande invalide (fichier regulier attendu)');
  }
  if (st.size > MAX_REQUEST_BYTES) fail('demande trop volumineuse');
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    fail(`demande illisible: ${(err && err.message) || err}`);
  }
  let req;
  try {
    req = JSON.parse(raw);
  } catch {
    fail('demande : JSON invalide');
  }
  validateRequest(req);
  if (req.type !== expectedType) {
    fail(`type transmis (${expectedType}) different de la demande (${req.type})`);
  }
  return req;
}

// --- Resolution DNS sure --------------------------------------------------

function parseIPv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const bytes = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    bytes.push(n);
  }
  return bytes;
}

function parseIPv6(ip) {
  if (typeof ip !== 'string') return null;
  if (ip.includes('%') || ip.includes('[') || ip.includes(']')) return null;
  let parts;
  const doubleIndex = ip.indexOf('::');
  if (doubleIndex !== -1) {
    if (ip.indexOf('::', doubleIndex + 2) !== -1) return null;
    const left = ip.slice(0, doubleIndex);
    const right = ip.slice(doubleIndex + 2);
    const leftParts = left === '' ? [] : left.split(':');
    const rightParts = right === '' ? [] : right.split(':');
    const missing = 8 - (leftParts.length + rightParts.length);
    if (missing < 1) return null;
    parts = [...leftParts, ...Array(missing).fill('0'), ...rightParts];
  } else {
    parts = ip.split(':');
    if (parts.length !== 8) return null;
  }
  const bytes = [];
  for (const part of parts) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    const n = parseInt(part, 16);
    bytes.push((n >> 8) & 0xff, n & 0xff);
  }
  return bytes;
}

function isPublicIPv4(ip) {
  const b = parseIPv4(ip);
  if (!b) return false;
  const [a, b2, c] = b;
  if (a === 0) return false; // 0.0.0.0/8 (non specifie, « ce reseau »)
  if (a === 10) return false; // RFC1918
  if (a === 100 && b2 >= 64 && b2 <= 127) return false; // CGNAT 100.64/10
  if (a === 127) return false; // loopback
  if (a === 169 && b2 === 254) return false; // link-local
  if (a === 172 && b2 >= 16 && b2 <= 31) return false; // RFC1918
  if (a === 192 && b2 === 0 && c === 0) return false; // 192.0.0.0/24
  if (a === 192 && b2 === 0 && c === 2) return false; // TEST-NET-1
  if (a === 192 && b2 === 88 && c === 99) return false; // 6to4 relay
  if (a === 192 && b2 === 168) return false; // RFC1918
  if (a === 198 && (b2 === 18 || b2 === 19)) return false; // benchmark
  if (a === 198 && b2 === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b2 === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast et reserve
  return true;
}

function isPublicIPv6(ip) {
  const b = parseIPv6(ip);
  if (!b) return false;
  // Seul l'unicast global 2000::/3 est public ; le reste (::, ::1, fc00::/7,
  // fe80::/10, ff00::/8, ::ffff:0:0/96, 64:ff9b::/96, ...) est refuse.
  if (!(b[0] >= 0x20 && b[0] <= 0x3f)) return false;
  // 2001:db8::/32 documentation
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false;
  // 2001:0000::/32 Teredo
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return false;
  // 2001:2::/48 benchmarking
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x02
    && b[4] === 0x00 && b[5] === 0x00) return false;
  // 2001:10::/28 et 2001:20::/28 ORCHID (nibble haut de l'octet 3)
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00
    && ((b[3] & 0xf0) === 0x10 || (b[3] & 0xf0) === 0x20)) return false;
  // 2002::/16 6to4
  if (b[0] === 0x20 && b[1] === 0x02) return false;
  // 3fff::/20 documentation (RFC 9637)
  if (b[0] === 0x3f && b[1] === 0xff && (b[2] & 0xf0) === 0x00) return false;
  return true;
}

function isPublicAddress(address, family) {
  if (family === 4) return isPublicIPv4(address);
  if (family === 6) return isPublicIPv6(address);
  return false;
}

const resolver = new dns.promises.Resolver({ timeout: 3000, tries: 2 });
resolver.setServers(DNS_SERVERS);

async function withTimeout(promise, deadline, message) {
  const ms = deadline - Date.now();
  if (ms <= 0) throw new WebError(message);
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new WebError(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function isNotFound(error) {
  const code = error && error.code;
  if (code === 'ENOTFOUND' || code === 'ENODATA') return true;
  const message = String((error && error.message) || '');
  return message.includes('ENOTFOUND') || message.includes('ENODATA');
}

async function resolveHost(host, deadline) {
  validateHost(host);
  let settled;
  try {
    settled = await withTimeout(
      Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]),
      deadline,
      `resolution DNS trop lente: ${host}`,
    );
  } catch (err) {
    if (err instanceof WebError) throw err;
    fail(`resolution DNS impossible pour ${host}: ${(err && err.message) || err}`);
  }
  const addresses = [];
  const errors = [];
  for (const entry of settled) {
    if (entry.status === 'fulfilled') {
      for (const address of entry.value) {
        addresses.push({ address, family: address.includes(':') ? 6 : 4 });
      }
    } else {
      errors.push(entry.reason);
    }
  }
  if (addresses.length === 0) {
    if (errors.every(isNotFound)) fail(`hôte bloqué ou introuvable: ${host}`);
    const detail = errors.map((err) => (err && (err.code || err.message)) || String(err)).join(', ');
    fail(`resolution DNS impossible pour ${host}: ${detail || 'aucune reponse'}`);
  }
  for (const item of addresses) {
    if (item.address === '0.0.0.0' || item.address === '::') {
      fail(`hôte bloqué ou introuvable: ${host}`);
    }
  }
  const unique = new Map();
  for (const item of addresses) {
    if (!isPublicAddress(item.address, item.family)) {
      fail(`adresse non publique refusee pour ${host}: ${item.address}`);
    }
    unique.set(`${item.family}:${item.address}`, item);
  }
  const list = [...unique.values()];
  if (list.length === 0) fail(`hôte bloqué ou introuvable: ${host}`);
  // IPv4 d'abord : le reseau du conteneur n'a pas toujours IPv6.
  list.sort((a, b) => (a.family === 4 ? 0 : 1) - (b.family === 4 ? 0 : 1));
  return list;
}

// --- Requete HTTPS epinglee -----------------------------------------------

function pinnedLookup(address, family) {
  return (hostname, options, callback) => {
    let cb = callback;
    let opts = options;
    if (typeof options === 'function') {
      cb = options;
      opts = {};
    }
    if (opts && opts.all) cb(null, [{ address, family }]);
    else cb(null, address, family);
  };
}

function requestOnce(url, target, deadline, headers) {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new WebError('delai depasse'));
      return;
    }
    let settled = false;
    let req;
    try {
      req = https.request(
        {
          hostname: url.hostname,
          port: 443,
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers,
          servername: url.hostname,
          lookup: pinnedLookup(target.address, target.family),
          autoSelectFamily: false,
          rejectUnauthorized: true,
        },
        (res) => {
          if (settled) {
            res.destroy();
            return;
          }
          settled = true;
          resolve({ req, res });
        },
      );
    } catch (err) {
      reject(err instanceof WebError ? err : new WebError(`connexion impossible: ${(err && err.message) || err}`));
      return;
    }
    req.setTimeout(Math.max(1, remaining), () => {
      req.destroy(new Error('delai depasse'));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err instanceof WebError ? err : new WebError(`connexion impossible: ${(err && err.message) || err}`));
    });
    req.end();
  });
}

function readBody(res, req, deadline) {
  return new Promise((resolve, reject) => {
    const encoding = String(res.headers['content-encoding'] || '').trim().toLowerCase();
    let source = res;
    let decoder = null;
    if (encoding === 'gzip' || encoding === 'x-gzip') {
      decoder = zlib.createGunzip();
      source = res.pipe(decoder);
    } else if (encoding === 'br') {
      decoder = zlib.createBrotliDecompress();
      source = res.pipe(decoder);
    } else if (encoding !== '' && encoding !== 'identity') {
      res.destroy();
      req.destroy();
      reject(new WebError(`encodage de reponse refuse: ${encoding}`));
      return;
    }
    let done = false;
    const chunks = [];
    let total = 0;
    let rawTotal = 0;
    const timer = setTimeout(() => finish(new WebError('delai depasse')), Math.max(1, deadline - Date.now()));
    function cleanup() {
      clearTimeout(timer);
      res.removeListener('error', onError);
      res.removeListener('data', onRawData);
      if (decoder) decoder.removeListener('error', onError);
      source.removeListener('data', onData);
      source.removeListener('end', onEnd);
    }
    function finish(err, value) {
      if (done) return;
      done = true;
      cleanup();
      try {
        res.destroy();
        req.destroy();
      } catch {
        /* deja ferme */
      }
      if (err) reject(err);
      else resolve(value);
    }
    function onError(err) {
      finish(err instanceof WebError ? err : new WebError(`lecture impossible: ${(err && err.message) || err}`));
    }
    function onRawData(chunk) {
      if (done) return;
      rawTotal += chunk.length;
      if (rawTotal > MAX_RAW_BYTES) {
        finish(new WebError(`reponse brute trop volumineuse (max ${MAX_RAW_BYTES} octets)`));
      }
    }
    function onData(chunk) {
      if (done) return;
      const remaining = MAX_BODY_BYTES - total;
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        total = MAX_BODY_BYTES;
        finish(null, { buffer: Buffer.concat(chunks, total), truncated: true });
        return;
      }
      chunks.push(chunk);
      total += chunk.length;
      if (total >= MAX_BODY_BYTES) {
        finish(null, { buffer: Buffer.concat(chunks, total), truncated: true });
      }
    }
    function onEnd() {
      finish(null, { buffer: Buffer.concat(chunks, total), truncated: false });
    }
    res.on('error', onError);
    res.on('data', onRawData);
    if (decoder) decoder.on('error', onError);
    source.on('data', onData);
    source.on('end', onEnd);
  });
}

function buildHeaders(accept) {
  return {
    'user-agent': USER_AGENT,
    accept,
    'accept-encoding': 'gzip, br',
    'accept-language': 'fr-FR,fr;q=0.9,en;q=0.6',
    connection: 'close',
  };
}

async function fetchRaw(initialInput, deadline, accept, options = {}) {
  let url = validateUrl(initialInput, options);
  let redirects = 0;
  const headers = buildHeaders(accept);
  for (;;) {
    const targets = await resolveHost(url.hostname, deadline);
    let response = null;
    let lastError = null;
    for (const target of targets.slice(0, 4)) {
      try {
        response = await requestOnce(url, target, deadline, headers);
        break;
      } catch (err) {
        lastError = err;
        if (Date.now() >= deadline) break;
      }
    }
    if (!response) {
      const message = (lastError && lastError.message) || 'inconnue';
      fail(`connexion impossible vers ${url.hostname}: ${message}`);
    }
    const { req, res } = response;
    const status = res.statusCode || 0;
    const location = res.headers.location;
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      res.resume();
      req.destroy();
      redirects += 1;
      if (redirects > MAX_REDIRECTS) fail(`trop de redirections (max ${MAX_REDIRECTS})`);
      let next;
      try {
        next = new URL(String(location), url);
      } catch {
        fail('redirection invalide');
      }
      url = validateUrl(next.href, options);
      continue;
    }
    if (status < 200 || status >= 300) {
      res.destroy();
      req.destroy();
      fail(`reponse HTTP ${status}`);
    }
    const contentType = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_TYPES.includes(contentType)) {
      res.destroy();
      req.destroy();
      fail(`type de contenu refuse: ${contentType || 'absent'}`);
    }
    const body = await readBody(res, req, deadline);
    return {
      finalUrl: url.href,
      contentType,
      buffer: body.buffer,
      truncated: body.truncated,
    };
  }
}

// --- Conversion HTML -> texte ---------------------------------------------

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  laquo: '\u00ab',
  raquo: '\u00bb',
  rsquo: '\u2019',
  lsquo: '\u2018',
  rdquo: '\u201d',
  ldquo: '\u201c',
  copy: '\u00a9',
  reg: '\u00ae',
  deg: '\u00b0',
  euro: '\u20ac',
};

function decodeEntities(input) {
  return String(input).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, name) => {
    if (name.startsWith('#x') || name.startsWith('#X')) {
      const code = parseInt(name.slice(2), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        if (code === 0 || (code >= 0xd800 && code <= 0xdfff)) return '';
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (name.startsWith('#')) {
      const code = parseInt(name.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        if (code === 0 || (code >= 0xd800 && code <= 0xdfff)) return '';
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    const mapped = NAMED_ENTITIES[name.toLowerCase()];
    return mapped === undefined ? match : mapped;
  });
}

function stripControlAndFormat(value, keepNewlines = false) {
  let out = String(value);
  if (keepNewlines) {
    out = out.replace(/\r\n?/g, '\n');
    out = out.replace(/\t/g, ' ');
    // C0 sauf saut de ligne, DEL et C1 (U+0080-U+009F), puis format (Cf).
    out = out.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '');
  } else {
    out = out.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  }
  return out.replace(/\p{Cf}/gu, '');
}

function htmlToText(input) {
  let text = String(input);
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<(script|style|noscript|template|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  text = text.replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre|table|ul|ol)\s*>/gi, '\n');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<li\b[^>]*>/gi, '\n- ');
  text = text.replace(/<[^>]*>/g, ' ');
  text = decodeEntities(text);
  text = stripControlAndFormat(text, true);
  text = text.replace(/[ \u00a0]+/g, ' ');
  text = text.replace(/ *\n */g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function truncateChars(value, maxChars, marker = '\n\n[... tronque ...]') {
  const chars = Array.from(value);
  if (chars.length <= maxChars) return value;
  const keep = Math.max(0, maxChars - Array.from(marker).length);
  return `${chars.slice(0, keep).join('')}${marker}`;
}

function today() {
  try {
    const parts = new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const pick = (type) => (parts.find((part) => part.type === type) || {}).value;
    const y = pick('year');
    const m = pick('month');
    const d = pick('day');
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    /* repli ci-dessous */
  }
  return new Date().toISOString().slice(0, 10);
}

// --- fetch ----------------------------------------------------------------

async function runFetch(rawUrl, deadline) {
  const url = validateUrl(rawUrl);
  const page = await fetchRaw(url.href, deadline, 'text/html,application/xhtml+xml,text/plain,application/json,text/markdown;q=0.9,*/*;q=0.1');
  const rawText = page.buffer.toString('utf8');
  let text;
  if (page.contentType === 'text/html' || page.contentType === 'application/xhtml+xml') {
    text = htmlToText(rawText);
  } else {
    text = stripControlAndFormat(rawText, true).trim();
  }
  if (text.length === 0) fail('page vide ou illisible');
  text = truncateChars(text, MAX_FETCH_OUTPUT_CHARS);
  const footer = page.truncated ? '\n\n[reponse tronquee a 1 Mio]' : '';
  const out = `URL finale : ${page.finalUrl}\nDate : ${today()}\n\n${text}${footer}\n`;
  process.stdout.write(out);
}

// --- search ---------------------------------------------------------------

function decodeSearchHref(rawHref) {
  let href = decodeEntities(rawHref).trim();
  if (href.startsWith('//')) href = `https:${href}`;
  let parsed;
  try {
    parsed = new URL(href, 'https://duckduckgo.com/');
  } catch {
    return null;
  }
  if (parsed.hostname === 'duckduckgo.com' && parsed.pathname.startsWith('/l/')) {
    const target = parsed.searchParams.get('uddg');
    return target || null;
  }
  if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  return null;
}

function parseSearchResults(html) {
  const results = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const links = [];
  let match;
  while ((match = anchorRe.exec(html)) !== null) {
    const attrs = match[1];
    if (!/class\s*=\s*(['"])[^'"]*\bresult-link\b[^'"]*\1/i.test(attrs)) continue;
    const hrefMatch = attrs.match(/href\s*=\s*(['"])(.*?)\1/i);
    if (!hrefMatch) continue;
    links.push({
      index: match.index,
      end: anchorRe.lastIndex,
      href: hrefMatch[2],
      titleHtml: match[2],
    });
  }
  for (let i = 0; i < links.length; i += 1) {
    const current = links[i];
    const nextIndex = i + 1 < links.length ? links[i + 1].index : html.length;
    const slice = html.slice(current.end, nextIndex);
    const snippetMatch = slice.match(
      /class\s*=\s*(['"])[^'"]*\bresult-snippet\b[^'"]*\1[^>]*>([\s\S]*?)<\/td>/i,
    );
    const url = decodeSearchHref(current.href);
    if (!url) continue;
    const title = stripControlAndFormat(htmlToText(current.titleHtml), true)
      .replace(/\s+/g, ' ')
      .trim();
    const snippet = snippetMatch
      ? stripControlAndFormat(htmlToText(snippetMatch[2]), true).replace(/\s+/g, ' ').trim()
      : '';
    results.push({ url, title, snippet });
  }
  return results;
}

async function runSearch(query, deadline) {
  checkQuery(query);
  const searchUrl = `${SEARCH_URL}${encodeURIComponent(query)}`;
  const searchOptions = { maxChars: MAX_SEARCH_URL_CHARS };
  try {
    validateUrl(searchUrl, searchOptions);
  } catch (err) {
    const message = (err && err.message) || String(err);
    fail(`URL de recherche construite invalide: ${message}`);
  }
  let page;
  try {
    page = await fetchRaw(searchUrl, deadline, 'text/html;q=0.9,*/*;q=0.1', searchOptions);
  } catch (err) {
    const message = (err && err.message) || String(err);
    fail(`moteur de recherche injoignable: ${message}`);
  }
  if (page.contentType !== 'text/html') {
    fail(`moteur de recherche: type de contenu inattendu (${page.contentType})`);
  }
  const rawResults = parseSearchResults(page.buffer.toString('utf8'));
  if (rawResults.length === 0) {
    fail('le moteur de recherche n\'a renvoye aucun resultat');
  }
  const candidates = [];
  const seen = new Set();
  for (const item of rawResults) {
    let parsed;
    try {
      parsed = validateUrl(item.url);
    } catch {
      continue; // http, IP litterale, identifiants, port interdit : ecarte
    }
    const key = parsed.href;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      url: stripControlAndFormat(parsed.href, false),
      host: parsed.hostname,
      title: truncateChars(stripControlAndFormat(item.title || '(sans titre)', false), 200, '...'),
      snippet: truncateChars(stripControlAndFormat(item.snippet || '(pas de resume)', false), 500, '...'),
      allowed: false,
    });
  }
  if (candidates.length === 0) {
    fail('aucun resultat utilisable (URL refusees ou absentes)');
  }
  const uniqueHosts = [...new Set(candidates.map((item) => item.host))];
  const checks = await Promise.all(
    uniqueHosts.map(async (host) => {
      try {
        await resolveHost(host, deadline);
        return [host, true];
      } catch {
        return [host, false];
      }
    }),
  );
  const hostAllowed = new Map(checks);
  for (const item of candidates) {
    item.allowed = hostAllowed.get(item.host) === true;
  }
  const kept = candidates.filter((item) => item.allowed).slice(0, MAX_RESULTS);
  if (kept.length === 0) {
    fail('aucun resultat utilisable (hotes bloques ou introuvables)');
  }
  let out = `Requete : ${stripControlAndFormat(query, false)}\nDate : ${today()}\n\n`;
  let count = 0;
  for (const item of kept) {
    const block = `${count + 1}. ${item.title}\n   URL : ${item.url}\n   Resume : ${item.snippet}\n\n`;
    if (Array.from(out + block).length > MAX_SEARCH_OUTPUT_CHARS) break;
    out += block;
    count += 1;
  }
  if (count === 0) fail('sortie de recherche vide apres troncature');
  process.stdout.write(`${truncateChars(out.trimEnd(), MAX_SEARCH_OUTPUT_CHARS)}\n`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length !== 2) fail('usage: atelier-web.mjs <demande.json> <type>');
  const [jsonPath, expectedType] = argv;
  if (!ATELIER_TYPES.includes(expectedType)) fail(`type invalide: ${expectedType}`);
  const req = await loadRequest(jsonPath, expectedType);
  const deadline = Date.now() + DEADLINE_MS;
  if (req.type === 'search') await runSearch(req.query, deadline);
  else await runFetch(req.url, deadline);
}

main().catch((err) => {
  const message = err instanceof WebError ? err.message : ((err && err.message) || String(err));
  console.error(`[atelier-web] erreur: ${message}`);
  process.exit(1);
});
