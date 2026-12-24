#!/usr/bin/env node
/**
 * atelier-web.mjs — acces web filtre pour l'atelier familial.
 *
 * Appele uniquement par /etc/atelier-web.sh, avec deux arguments fixes :
 *   node /etc/atelier-web.mjs <demande.json> <type>
 *
 * La demande a deja ete validee par le wrapper et deplacee dans le dossier de
 * session ; ce script la revalide. search et fetch n'ecrivent aucun fichier :
 * stdout seulement. image interroge l'API Wikimedia Commons (sans cle), puis
 * en complement l'API Openverse (sans cle) si Commons a produit moins de max
 * images valides, et telecharge et convertit des images en PNG dans le dossier
 * de session : image-web.png puis image-web-2.png... (mode 644, temporaire
 * puis lien exclusif, supprime en cas d'echec) ; un chemin absolu par ligne
 * sur stdout puis une derniere ligne IMAGES: {...} (fichier, page source,
 * auteur, licence). Erreurs sur stderr avec le prefixe [atelier-web] et code 1.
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
 *     <= 12 000 car. ;
 *   - image : Wikimedia Commons d'abord (hotes commons.wikimedia.org et
 *     upload.wikimedia.org, refuses ailleurs et dans les redirections), puis
 *     Openverse en complement seulement si Commons a produit moins de max
 *     images (hote api.openverse.org pour l'API et ses miniatures, refuse
 *     ailleurs et dans les redirections ; une defaillance Openverse est non
 *     fatale et signalee sur stderr) ; delai global 30 s, au plus 12 candidats
 *     examines par source, 1 a 4 fichiers JPEG/PNG/WebP reels <= 2 Mio et
 *     <= 2048 px par cote (refus au-dela, aucun redimensionnement),
 *     chargement par route memoire (URL synthetique servie par
 *     context.route/fulfill, aucune data URL), decodage Chromium hors ligne
 *     (data:/blob:/about:blank, JavaScript desactive, orientation EXIF
 *     appliquee) et conversion PNG 8 bits.
 */
import crypto from 'node:crypto';
import dns from 'node:dns';
import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import https from 'node:https';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const ATELIER_TYPES = ['search', 'fetch', 'image'];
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
const IMAGE_DEADLINE_MS = 30000;
const MAX_IMAGE_COUNT = 4;
const DEFAULT_IMAGE_COUNT = 3;
const MAX_IMAGE_CANDIDATES = 12;
const MAX_OPENVERSE_CANDIDATES = 12;
const MAX_IMAGE_BODY_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_SIDE = 2048;
const MAX_METADATA_CHARS = 300;
const SHUTDOWN_CLOSE_MS = 5000;
const IMAGE_ROUTE_URL = 'https://atelier-web.invalid/image';
const DNS_SERVERS = ['1.1.1.3', '1.0.0.3'];
const ALLOWED_TYPES = [
  'text/html',
  'text/plain',
  'application/json',
  'text/markdown',
  'application/xhtml+xml',
];
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const COMMONS_HOST = 'commons.wikimedia.org';
const UPLOAD_HOST = 'upload.wikimedia.org';
const ALLOWED_IMAGE_HOSTS = [COMMONS_HOST, UPLOAD_HOST];
const COMMONS_API_URL = 'https://commons.wikimedia.org/w/api.php';
const COMMONS_USER_AGENT = 'AtelierFamilial (family portal; https://github.com/Edenglish92/ha-opencode)';
const COMMONS_MAX_ATTEMPTS = 4;
const COMMONS_RETRY_MS = 1500;
const MAX_COMMONS_URL_CHARS = MAX_URL_CHARS + MAX_QUERY_CHARS * 12 + 256;
const OPENVERSE_HOST = 'api.openverse.org';
const OPENVERSE_API_URL = 'https://api.openverse.org/v1/images/';
// Identifiants Openverse mesures le 2026-12-24 : UUID minuscule a 36 caracteres
// (8-4-4-4-12). La miniature d'un item doit etre exactement
// https://api.openverse.org/v1/images/<id>/thumb/.
const OPENVERSE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPENVERSE_PAGE_SIZE = MAX_OPENVERSE_CANDIDATES;
const MAX_OPENVERSE_URL_CHARS = MAX_URL_CHARS + MAX_QUERY_CHARS * 12 + 256;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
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

function checkImageMax(value) {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    fail('max : entier attendu');
  }
  if (value < 1) fail('max : trop petit (min 1)');
  if (value > MAX_IMAGE_COUNT) fail(`max : trop grand (max ${MAX_IMAGE_COUNT})`);
  return value;
}

function validateRequest(req) {
  if (!isObject(req)) fail('demande : objet JSON attendu');
  if (!has(req, 'type')) fail('type : champ requis');
  if (typeof req.type !== 'string') fail('type : texte attendu');
  if (!ATELIER_TYPES.includes(req.type)) fail(`type inconnu: ${req.type}`);
  if (req.type === 'search') {
    checkKeys(req, ['type', 'query'], 'search');
    checkQuery(req.query);
  } else if (req.type === 'fetch') {
    checkKeys(req, ['type', 'url'], 'fetch');
    validateUrl(req.url);
  } else {
    checkKeys(req, ['type', 'query', 'max'], 'image');
    checkQuery(req.query);
    if (has(req, 'max')) checkImageMax(req.max);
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
  if (expectedType !== null && req.type !== expectedType) {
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

function readBody(res, req, deadline, maxBodyBytes = MAX_BODY_BYTES, rejectOversize = false) {
  const maxRawBytes = 2 * maxBodyBytes;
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
      if (rawTotal > maxRawBytes) {
        finish(new WebError(`reponse brute trop volumineuse (max ${maxRawBytes} octets)`));
      }
    }
    function onData(chunk) {
      if (done) return;
      if (rejectOversize) {
        if (total + chunk.length > maxBodyBytes) {
          finish(new WebError(`reponse trop volumineuse (max ${Math.round(maxBodyBytes / (1024 * 1024))} Mio)`));
          return;
        }
        chunks.push(chunk);
        total += chunk.length;
        return;
      }
      const remaining = maxBodyBytes - total;
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        total = maxBodyBytes;
        finish(null, { buffer: Buffer.concat(chunks, total), truncated: true });
        return;
      }
      chunks.push(chunk);
      total += chunk.length;
      if (total >= maxBodyBytes) {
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

function buildHeaders(accept, userAgent) {
  return {
    'user-agent': userAgent || USER_AGENT,
    accept,
    'accept-encoding': 'gzip, br',
    'accept-language': 'fr-FR,fr;q=0.9,en;q=0.6',
    connection: 'close',
  };
}

function ensureAllowedHost(host, allowedHosts) {
  if (Array.isArray(allowedHosts) && allowedHosts.length > 0 && !allowedHosts.includes(host)) {
    fail(`hote refuse: ${host}`);
  }
}

function enforceUrlGuard(url, options) {
  if (typeof options.urlGuard === 'function' && options.urlGuard(url) !== true) {
    fail(`url refusee par la garde: ${url.hostname}${url.pathname}`);
  }
}

async function fetchRaw(initialInput, deadline, accept, options = {}) {
  let url = validateUrl(initialInput, options);
  ensureAllowedHost(url.hostname, options.allowedHosts);
  enforceUrlGuard(url, options);
  let redirects = 0;
  const headers = buildHeaders(accept, options.userAgent);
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
      ensureAllowedHost(url.hostname, options.allowedHosts);
      enforceUrlGuard(url, options);
      continue;
    }
    if (status < 200 || status >= 300) {
      res.destroy();
      req.destroy();
      fail(`reponse HTTP ${status}`);
    }
    const contentType = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const allowedTypes = Array.isArray(options.allowedTypes) ? options.allowedTypes : ALLOWED_TYPES;
    if (!allowedTypes.includes(contentType)) {
      res.destroy();
      req.destroy();
      fail(`type de contenu refuse: ${contentType || 'absent'}`);
    }
    const maxBodyBytes = typeof options.maxBodyBytes === 'number' ? options.maxBodyBytes : MAX_BODY_BYTES;
    const body = await readBody(res, req, deadline, maxBodyBytes, options.rejectOversize === true);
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

// --- image ----------------------------------------------------------------

function cleanMetadata(value, maxChars = MAX_METADATA_CHARS) {
  if (typeof value !== 'string') return '';
  const text = stripControlAndFormat(htmlToText(value), false).replace(/\s+/g, ' ').trim();
  return truncateChars(text, maxChars, '...');
}

function commonsSearchUrl(query) {
  const params = [
    ['action', 'query'],
    ['generator', 'search'],
    ['gsrnamespace', '6'],
    ['gsrsearch', query],
    ['gsrlimit', String(MAX_IMAGE_CANDIDATES)],
    ['prop', 'imageinfo'],
    ['iiprop', 'url|size|mime|extmetadata'],
    ['iiextmetadatafilter', 'Artist|LicenseShortName|LicenseUrl|ObjectName|Credit'],
    ['format', 'json'],
    ['formatversion', '2'],
  ];
  const search = params
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return `${COMMONS_API_URL}?${search}`;
}

async function commonsCandidates(query, deadline) {
  const url = commonsSearchUrl(query);
  const options = {
    maxChars: MAX_COMMONS_URL_CHARS,
    allowedHosts: [COMMONS_HOST],
    allowedTypes: ['application/json'],
    userAgent: COMMONS_USER_AGENT,
  };
  validateUrl(url, options);
  for (let attempt = 1; attempt <= COMMONS_MAX_ATTEMPTS; attempt += 1) {
    if (Date.now() >= deadline) fail('delai depasse (recherche Commons)');
    let page;
    try {
      page = await fetchRaw(url, deadline, 'application/json', options);
    } catch (err) {
      const message = err instanceof WebError ? err.message : ((err && err.message) || String(err));
      fail(`recherche Commons impossible: ${message}`);
    }
    let payload;
    try {
      payload = JSON.parse(page.buffer.toString('utf8'));
    } catch {
      fail('reponse de l\'API Commons illisible');
    }
    if (isObject(payload) && payload.error) {
      const code = String(payload.error.code || 'inconnue');
      const info = cleanMetadata(payload.error.info, 200);
      if (code === 'cirrussearch-too-busy-error' && attempt < COMMONS_MAX_ATTEMPTS) {
        const wait = Math.min(COMMONS_RETRY_MS, Math.max(0, deadline - Date.now() - 1000));
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        continue;
      }
      fail(`API Commons en erreur: ${code}${info ? ` (${info})` : ''}`);
    }
    const pages = isObject(payload) && isObject(payload.query) && Array.isArray(payload.query.pages)
      ? payload.query.pages
      : null;
    if (!pages) fail('reponse de l\'API Commons sans resultats');
    return pages
      .map((item, position) => ({
        item,
        order: isObject(item) && Number.isInteger(item.index) ? item.index : position,
      }))
      .sort((a, b) => a.order - b.order)
      .map((entry) => entry.item);
  }
  fail('recherche Commons impossible');
  return null;
}

function candidateFromPage(page) {
  if (!isObject(page)) return null;
  const title = typeof page.title === 'string' ? page.title : '';
  const info = Array.isArray(page.imageinfo) && isObject(page.imageinfo[0])
    ? page.imageinfo[0]
    : null;
  if (!info) return null;
  const mime = String(info.mime || '').toLowerCase();
  if (!ALLOWED_IMAGE_TYPES.includes(mime)) return null;
  const width = Number(info.width);
  const height = Number(info.height);
  const size = Number(info.size);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return null;
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) return null;
  if (!Number.isFinite(size) || size < 1 || size > MAX_IMAGE_BODY_BYTES) return null;
  if (typeof info.url !== 'string') return null;
  let imageUrl;
  try {
    imageUrl = validateUrl(info.url);
  } catch {
    return null;
  }
  if (!ALLOWED_IMAGE_HOSTS.includes(imageUrl.hostname) || imageUrl.hostname !== UPLOAD_HOST) return null;
  let source = null;
  if (typeof info.descriptionurl === 'string') {
    try {
      const parsed = validateUrl(info.descriptionurl);
      if (parsed.hostname === COMMONS_HOST) source = parsed.href;
    } catch {
      source = null;
    }
  }
  if (!source) {
    const cleanTitle = title.replace(/^File:/i, '');
    if (!cleanTitle) return null;
    try {
      const parsed = validateUrl(
        `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(cleanTitle)}`,
      );
      if (parsed.hostname === COMMONS_HOST) source = parsed.href;
    } catch {
      return null;
    }
  }
  if (!source) return null;
  const extmeta = isObject(info.extmetadata) ? info.extmetadata : {};
  const metadata = (key) => cleanMetadata(extmeta[key] && extmeta[key].value);
  const author = metadata('Artist') || metadata('Credit') || 'auteur inconnu';
  const license = metadata('LicenseShortName') || 'licence inconnue';
  return {
    title: cleanMetadata(title, 200) || 'Fichier Commons',
    url: imageUrl.href,
    mime,
    width,
    height,
    source,
    author,
    license,
  };
}

// --- Openverse (complement, sans cle) -------------------------------------

export function formatOpenverseLicense(code, version) {
  const rawCode = typeof code === 'string' ? cleanMetadata(code, 40).toLowerCase() : '';
  const rawVersion = typeof version === 'string' ? cleanMetadata(version, 20) : '';
  if (!rawCode) return 'licence inconnue';
  if (rawCode === 'cc0') return 'CC0';
  if (rawCode === 'pdm') return 'PDM';
  const label = rawCode
    .split('-')
    .map((part) => part.toUpperCase())
    .join('-');
  const base = `CC ${label}`;
  return rawVersion ? `${base} ${rawVersion}` : base;
}

function openverseSearchUrl(query) {
  const params = [
    ['q', query],
    ['page_size', String(OPENVERSE_PAGE_SIZE)],
    ['mature', 'false'],
  ];
  const search = params
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return `${OPENVERSE_API_URL}?${search}`;
}

// Une reponse Openverse n'est retenue que si sa miniature est servie par
// l'hote de l'API (api.openverse.org), a l'URL exacte de la miniature de CET
// identifiant : https://api.openverse.org/v1/images/<id>/thumb/ (id UUID
// strict, longueur 36, sans requete ni fragment). L'URL originale chez un
// tiers n'est jamais telechargee. La page source citee reste
// foreign_landing_url (ou, a defaut, detail_url sur api.openverse.org).
export function openverseThumbnailGuard(id) {
  return (url) => typeof id === 'string'
    && OPENVERSE_ID_RE.test(id)
    && url.hostname === OPENVERSE_HOST
    && url.pathname === `/v1/images/${id}/thumb/`
    && url.search === ''
    && url.hash === '';
}

export function openverseCandidate(item) {
  if (!isObject(item)) return null;
  if (item.mature === true) return null;
  const id = typeof item.id === 'string' ? item.id : '';
  if (!OPENVERSE_ID_RE.test(id)) return null;
  if (typeof item.thumbnail !== 'string') return null;
  let thumbnail;
  try {
    thumbnail = validateUrl(item.thumbnail);
  } catch {
    return null;
  }
  if (!openverseThumbnailGuard(id)(thumbnail)) return null;
  let source = null;
  if (typeof item.foreign_landing_url === 'string') {
    try {
      source = validateUrl(item.foreign_landing_url).href;
    } catch {
      source = null;
    }
  }
  if (!source && typeof item.detail_url === 'string') {
    try {
      const detail = validateUrl(item.detail_url);
      if (detail.hostname === OPENVERSE_HOST) source = detail.href;
    } catch {
      source = null;
    }
  }
  if (!source) return null;
  return {
    openverseId: id,
    title: cleanMetadata(item.title, 200) || 'Image Openverse',
    url: thumbnail.href,
    source,
    author: cleanMetadata(item.creator, 200) || 'auteur inconnu',
    license: formatOpenverseLicense(item.license, item.license_version),
  };
}

async function openverseCandidates(query, deadline) {
  const url = openverseSearchUrl(query);
  const options = {
    maxChars: MAX_OPENVERSE_URL_CHARS,
    allowedHosts: [OPENVERSE_HOST],
    allowedTypes: ['application/json'],
    userAgent: COMMONS_USER_AGENT,
  };
  validateUrl(url, options);
  let page;
  try {
    page = await fetchRaw(url, deadline, 'application/json', options);
  } catch (err) {
    const message = err instanceof WebError ? err.message : ((err && err.message) || String(err));
    fail(`recherche Openverse impossible: ${message}`);
  }
  let payload;
  try {
    payload = JSON.parse(page.buffer.toString('utf8'));
  } catch {
    fail('reponse de l\'API Openverse illisible');
  }
  const items = isObject(payload) && Array.isArray(payload.results) ? payload.results : null;
  if (!items) fail('reponse de l\'API Openverse sans resultats');
  return items
    .map((item) => openverseCandidate(item))
    .filter((candidate) => candidate !== null)
    .slice(0, MAX_OPENVERSE_CANDIDATES);
}

export function openverseNeeded(existingCount, maxCount) {
  return existingCount < maxCount;
}

// Complement Openverse : uniquement si Commons a produit moins de max images,
// un seul appel de recherche, aucune boucle de retry. Toute defaillance
// (reseau, HTTP 403/429, reponse illisible, aucun candidat) est non fatale :
// un message clair part sur stderr et les images deja acquises sont gardees.
export async function supplementFromOpenverse(
  results,
  failures,
  query,
  maxCount,
  deadline,
  outDir,
  deps = {},
) {
  if (!openverseNeeded(results.length, maxCount)) return results;
  const candidatesFn = deps.candidates || openverseCandidates;
  const processFn = deps.process || processOpenverseCandidate;
  const warn = deps.warn || ((message) => {
    process.stderr.write(
      `[atelier-web] Openverse ignore: ${message} (images deja acquises conservees)\n`,
    );
  });
  const before = results.length;
  const openverseFailures = [];
  try {
    const candidates = await candidatesFn(query, deadline);
    for (const candidate of candidates.slice(0, MAX_OPENVERSE_CANDIDATES)) {
      if (results.length >= maxCount) break;
      if (Date.now() >= deadline) break;
      try {
        const result = await processFn(candidate, deadline, outDir);
        results.push(result);
      } catch (err) {
        const message = err instanceof WebError ? err.message : ((err && err.message) || String(err));
        const clean = cleanMetadata(message, 200);
        openverseFailures.push(clean);
        failures.push(clean);
      }
    }
    if (results.length === before) {
      const detail = openverseFailures.length > 0
        ? `: ${openverseFailures[openverseFailures.length - 1]}`
        : '';
      warn(`aucune image Openverse utilisable${detail}`);
    }
  } catch (err) {
    const message = err instanceof WebError ? err.message : ((err && err.message) || String(err));
    warn(cleanMetadata(message, 200));
  }
  return results;
}

// Openverse : ses miniatures repondent 406 quand Accept liste plusieurs types
// sans espace apres la virgule (« image/jpeg,image/png,image/webp » mesure le
// 2026-12-24) ; on envoie donc la liste avec espaces, standard HTTP.
const OPENVERSE_IMAGE_ACCEPT = 'image/jpeg, image/png, image/webp';

async function processOpenverseCandidate(candidate, deadline, outDir) {
  return fetchAndWriteImage(
    candidate,
    deadline,
    outDir,
    [OPENVERSE_HOST],
    OPENVERSE_IMAGE_ACCEPT,
    openverseThumbnailGuard(candidate.openverseId),
  );
}

function readJpegDimensions(buffer) {
  let i = 2;
  while (i + 9 < buffer.length) {
    if (buffer[i] !== 0xff) {
      i += 1;
      continue;
    }
    let marker = buffer[i + 1];
    while (marker === 0xff && i + 2 < buffer.length) {
      i += 1;
      marker = buffer[i + 1];
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda || i + 3 >= buffer.length) break;
    const len = buffer.readUInt16BE(i + 2);
    if (len < 2) break;
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf);
    if (isSof && i + 8 < buffer.length) {
      const height = buffer.readUInt16BE(i + 5);
      const width = buffer.readUInt16BE(i + 7);
      if (width > 0 && height > 0) return { width, height };
    }
    i += 2 + len;
  }
  return null;
}

export function imageDimensions(buffer, mime) {
  if (mime === 'image/png') {
    if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)
        || buffer.toString('ascii', 12, 16) !== 'IHDR') {
      return null;
    }
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (mime === 'image/jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      return null;
    }
    return readJpegDimensions(buffer);
  }
  if (mime === 'image/webp') {
    if (buffer.length < 30 || buffer.toString('ascii', 0, 4) !== 'RIFF'
        || buffer.toString('ascii', 8, 12) !== 'WEBP') {
      return null;
    }
    const chunk = buffer.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') {
      if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) return null;
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      };
    }
    if (chunk === 'VP8L') {
      if (buffer[20] !== 0x2f) return null;
      const bits = buffer.readUInt32LE(21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === 'VP8X') {
      const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
      const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
      return { width, height };
    }
    return null;
  }
  return null;
}

export function withDeadline(task, deadline, message) {
  const ms = deadline - Date.now();
  if (typeof task === 'function') {
    if (ms <= 0) return Promise.reject(new WebError(message));
    let timer;
    return Promise.race([
      Promise.resolve().then(task),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new WebError(message)), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }
  // Repli pour une promesse deja creee : ne jamais la laisser sans handler
  // quand le delai est deja expire (unhandledRejection Node 22).
  const original = Promise.resolve(task);
  if (ms <= 0) {
    original.catch(() => {});
    return Promise.reject(new WebError(message));
  }
  let timer;
  return Promise.race([
    original,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new WebError(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export async function closeQuietly(task, budgetMs, message) {
  await withDeadline(task, Date.now() + budgetMs, message).catch(() => {});
}

export function decodedDimensionsValid(width, height) {
  return Number.isInteger(width) && Number.isInteger(height)
    && width > 0 && height > 0
    && width <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE;
}

function verifyPngBuffer(buffer) {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)
      || buffer.toString('ascii', 12, 16) !== 'IHDR') {
    fail('PNG converti invalide');
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < 1 || height < 1) fail('PNG converti invalide');
  if (buffer[24] !== 8) fail('PNG converti invalide (profondeur 8 bits attendue)');
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) {
    fail(`image trop grande (${width}x${height}, max ${MAX_IMAGE_SIDE} px par cote)`);
  }
  return { width, height };
}

async function convertToPng(imageBuffer, mime, width, height, deadline) {
  let chromium;
  try {
    ({ chromium } = await withDeadline(
      () => import('playwright'),
      deadline,
      'delai depasse (chargement Playwright)',
    ));
  } catch (err) {
    if (err instanceof WebError) fail(err.message);
    fail(`Chromium indisponible : ${(err && err.message) || err}`);
  }
  if (Date.now() >= deadline) fail('delai depasse');
  const isLinuxRoot = process.platform === 'linux'
    && typeof process.getuid === 'function'
    && process.getuid() === 0;
  const rootArgs = isLinuxRoot ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  const remaining = () => Math.max(1, deadline - Date.now());
  let browser;
  try {
    browser = await withDeadline(
      () => chromium.launch({
        headless: true,
        args: rootArgs,
        timeout: remaining(),
      }),
      deadline,
      'delai depasse (lancement Chromium)',
    );
  } catch (err) {
    if (err instanceof WebError) fail(err.message);
    fail(`impossible de lancer Chromium : ${(err && err.message) || err}`);
  }
  try {
    const context = await withDeadline(
      () => browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
        javaScriptEnabled: false,
      }),
      deadline,
      'delai depasse (contexte Chromium)',
    );
    try {
      await withDeadline(
        () => context.setOffline(true),
        deadline,
        'delai depasse (mode hors ligne)',
      );
      await withDeadline(
        () => context.route('**/*', (route) => {
          const target = route.request().url();
          if (target === IMAGE_ROUTE_URL) {
            return route.fulfill({
              status: 200,
              contentType: mime,
              body: imageBuffer,
            });
          }
          if (/^(data|blob):/i.test(target) || /^about:blank(?:[?#].*)?$/i.test(target)) {
            return route.continue();
          }
          return route.abort();
        }),
        deadline,
        'delai depasse (routes hors ligne)',
      );
      const page = await withDeadline(
        () => context.newPage(),
        deadline,
        'delai depasse (page Chromium)',
      );
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}img{display:block;width:${width}px;height:${height}px}</style></head><body><img id="atelier-web-image" src="${IMAGE_ROUTE_URL}"></body></html>`;
      await withDeadline(
        () => page.setContent(html, { waitUntil: 'load', timeout: remaining() }),
        deadline,
        'delai depasse (chargement image)',
      );
      const decoded = await withDeadline(
        () => page.evaluate(() => {
          const img = document.getElementById('atelier-web-image');
          if (!img) return Promise.resolve({ ok: false });
          return img.decode()
            .then(() => {
              img.style.width = `${img.naturalWidth}px`;
              img.style.height = `${img.naturalHeight}px`;
              return { ok: true, width: img.naturalWidth, height: img.naturalHeight };
            })
            .catch(() => ({ ok: false }));
        }),
        deadline,
        'delai depasse (decodage image)',
      );
      // Chromium applique l'orientation EXIF : naturalWidth/naturalHeight
      // peuvent etre permutes par rapport aux dimensions stockees (SOF JPEG,
      // VP8/VP8L/VP8X WebP). On n'exige donc pas l'egalite : les dimensions
      // declarees ont deja ete bornees a 2048 px et on borne ici les dimensions
      // decodees, puis on capture a ces dimensions reelles.
      if (!decoded || decoded.ok !== true || !decodedDimensionsValid(decoded.width, decoded.height)) {
        fail('image web illisible (decodage Chromium refuse ou dimensions hors bornes)');
      }
      if (decoded.width !== width || decoded.height !== height) {
        await withDeadline(
          () => page.setViewportSize({ width: decoded.width, height: decoded.height }),
          deadline,
          'delai depasse (redimensionnement vue)',
        );
      }
      if (Date.now() >= deadline) fail('delai depasse');
      return await withDeadline(
        () => page.screenshot({ type: 'png', timeout: remaining() }),
        deadline,
        'delai depasse (capture PNG)',
      );
    } finally {
      await closeQuietly(
        () => context.close(),
        SHUTDOWN_CLOSE_MS,
        'delai depasse (fermeture contexte)',
      );
    }
  } finally {
    await closeQuietly(
      () => browser.close(),
      SHUTDOWN_CLOSE_MS,
      'delai depasse (fermeture Chromium)',
    );
  }
}

async function resolveOutDir(jsonPath) {
  const outDir = path.dirname(path.resolve(jsonPath));
  let st;
  try {
    st = await fs.stat(outDir);
  } catch {
    fail('dossier de session introuvable');
  }
  if (!st.isDirectory()) fail('dossier de session invalide');
  const account = path.basename(outDir);
  if (!/^[A-Za-z0-9_-]+$/.test(account)) {
    fail('dossier de session invalide (un seul niveau, nom [A-Za-z0-9_-]+)');
  }
  return outDir;
}

export async function writePngExclusive(outDir, base, buffer, deadline = null) {
  const checkDeadline = (label) => {
    if (typeof deadline === 'number' && Date.now() >= deadline) {
      fail(`delai depasse (${label})`);
    }
  };
  const cleanupTmp = (tmp) => {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* deja absent */
    }
  };
  for (let index = 1; index <= 10000; index += 1) {
    const stem = index === 1 ? base : `${base}-${index}`;
    const candidate = path.join(outDir, `${stem}.png`);
    if (path.dirname(candidate) !== outDir) fail('chemin de sortie invalide');
    const tmp = path.join(
      outDir,
      `.${base}-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp.png`,
    );
    try {
      // Les operations locales sont attendues jusqu'au bout (pas de course
      // avec le delai, qui ne peut pas les annuler) : le temps restant est
      // verifie avant chaque etape et le filet dur externe (45 s) coupe un
      // blocage pathologique. Le nettoyage intervient donc toujours apres la
      // fin effective de l'operation en cours.
      checkDeadline('ecriture image');
      await fs.writeFile(tmp, buffer, { flag: 'wx', mode: 0o600 });
      checkDeadline('mode image');
      await fs.chmod(tmp, 0o644);
      checkDeadline('lien image');
      try {
        // Creation atomique et exclusive : un lien dur echoue en EEXIST si la
        // cible existe deja, sans jamais l'ecraser.
        await fs.link(tmp, candidate);
      } catch (err) {
        cleanupTmp(tmp);
        if (err && err.code === 'EEXIST') continue;
        throw err;
      }
      // Le lien a reussi : le fichier final est annonce et ne doit pas etre
      // supprime meme si le delai vient d'expirer pendant l'operation.
      try {
        await fs.rm(tmp, { force: true });
      } catch {
        cleanupTmp(tmp);
      }
      return candidate;
    } catch (err) {
      cleanupTmp(tmp);
      throw err;
    }
  }
  fail('trop de collisions de nom de sortie');
  return null;
}

async function fetchAndWriteImage(
  candidate,
  deadline,
  outDir,
  allowedHosts,
  accept = 'image/jpeg,image/png,image/webp',
  urlGuard = null,
) {
  const response = await fetchRaw(candidate.url, deadline, accept, {
    maxBodyBytes: MAX_IMAGE_BODY_BYTES,
    rejectOversize: true,
    allowedHosts,
    allowedTypes: ALLOWED_IMAGE_TYPES,
    userAgent: COMMONS_USER_AGENT,
    urlGuard,
  });
  const mime = response.contentType;
  if (!ALLOWED_IMAGE_TYPES.includes(mime)) fail(`type d'image refuse: ${mime}`);
  const dimensions = imageDimensions(response.buffer, mime);
  if (!dimensions) fail('image web invalide (signature ou dimensions illisibles)');
  if (dimensions.width > MAX_IMAGE_SIDE || dimensions.height > MAX_IMAGE_SIDE) {
    fail(`image trop grande (${dimensions.width}x${dimensions.height}, max ${MAX_IMAGE_SIDE} px par cote)`);
  }
  const png = await convertToPng(
    response.buffer,
    mime,
    dimensions.width,
    dimensions.height,
    deadline,
  );
  verifyPngBuffer(png);
  const outPath = await writePngExclusive(outDir, 'image-web', png, deadline);
  return {
    file: outPath,
    source: candidate.source,
    author: candidate.author,
    license: candidate.license,
  };
}

async function runImage(query, maxCount, deadline, outDir) {
  checkQuery(query);
  const pages = await commonsCandidates(query, deadline);
  const examined = pages.slice(0, MAX_IMAGE_CANDIDATES);
  const results = [];
  const failures = [];
  for (const page of examined) {
    if (results.length >= maxCount) break;
    if (Date.now() >= deadline) break;
    const candidate = candidateFromPage(page);
    if (!candidate) continue;
    try {
      results.push(await fetchAndWriteImage(candidate, deadline, outDir, [UPLOAD_HOST]));
    } catch (err) {
      const message = err instanceof WebError ? err.message : ((err && err.message) || String(err));
      failures.push(cleanMetadata(message, 200));
    }
  }
  await supplementFromOpenverse(results, failures, query, maxCount, deadline, outDir);
  if (results.length === 0) {
    const detail = failures.length > 0 ? `: ${failures[failures.length - 1]}` : '';
    fail(`aucune image web valide telechargee${detail}`);
  }
  let output = `${results.map((item) => item.file).join('\n')}\n`;
  output += `IMAGES: ${JSON.stringify({ images: results })}\n`;
  process.stdout.write(output);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--validate') {
    if (argv.length !== 2) fail('usage: atelier-web.mjs --validate <demande.json>');
    await loadRequest(argv[1], null);
    return;
  }
  if (argv.length !== 2) fail('usage: atelier-web.mjs <demande.json> <type>');
  const [jsonPath, expectedType] = argv;
  if (!ATELIER_TYPES.includes(expectedType)) fail(`type invalide: ${expectedType}`);
  const req = await loadRequest(jsonPath, expectedType);
  if (req.type === 'image') {
    const outDir = await resolveOutDir(jsonPath);
    const deadline = Date.now() + IMAGE_DEADLINE_MS;
    const maxCount = has(req, 'max') ? req.max : DEFAULT_IMAGE_COUNT;
    await runImage(req.query, maxCount, deadline, outDir);
    return;
  }
  const deadline = Date.now() + DEADLINE_MS;
  if (req.type === 'search') await runSearch(req.query, deadline);
  else await runFetch(req.url, deadline);
}

const isDirectRun = Boolean(process.argv[1])
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main().catch((err) => {
    const message = err instanceof WebError ? err.message : ((err && err.message) || String(err));
    console.error(`[atelier-web] erreur: ${message}`);
    process.exit(1);
  });
}
