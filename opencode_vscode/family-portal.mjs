#!/usr/bin/env node
/**
 * family-portal.mjs — portail familial de l'atelier OpenCode.
 *
 * Serveur HTTP Node 22 sans dependance npm externe, copie dans l'image sous
 * /etc/family-portal.mjs. Il est le seul point d'acces des comptes famille :
 * authentification mot de passe (scrypt + sel, comparaison en temps constant),
 * TOTP obligatoire a la premiere connexion (QR qrencode + cle base32 + 10 codes
 * de secours a usage unique), sessions HttpOnly/SameSite/Secure, CSRF et
 * verification d'Origine. Aucune route ne relaie l'API OpenCode : l'agent
 * (`atelier`) et le dossier de session (`<atelierRoot>/<compte>`) sont imposes
 * par le serveur, jamais lus depuis la requete client.
 *
 * Etat prive sous `/data/portal/` (repertoire 700, fichiers 600) :
 *   accounts.json  comptes (hash scrypt, role, TOTP, codes de secours, epoch,
 *                  mapping compte -> session OpenCode)
 *   sessions.json  sessions serveur (jeton hache SHA-256, CSRF, expiration)
 *   auth.log       journal JSON par ligne (compte, evenement, resultat, IP ;
 *                  jamais mot de passe, code, secret ni contenu de message).
 *                  L'IP journalisee (CF-Connecting-IP/X-Forwarded-For) est
 *                  indicative et non fiable ; le verrouillage par pair porte
 *                  sur l'adresse du socket (remoteAddress), non forgeable.
 *
 * Exporte `createPortal(options)` (tests) et `main()` (lancement reel).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const DEFAULT_PORT = 4097;
// Delai par defaut d'un tour (creation vision + previews + jusqu'a 90 etapes
// de l'agent atelier avec lots : marge 15 min, ADR-0096).
export const DEFAULT_TASK_TIMEOUT_MS = 900000;
// Hydratation de l'historique : delai court et memoire par fil.
export const DEFAULT_HISTORY_TIMEOUT_MS = 4000;
export const DEFAULT_HISTORY_REFRESH_MS = 10000;
// Activite en cours d'un tour : lecture courte, cache court par session.
export const DEFAULT_ACTIVITY_TIMEOUT_MS = 2000;
export const DEFAULT_ACTIVITY_CACHE_MS = 2000;
const ACTIVITY_CACHE_TTL_MS = DEFAULT_ACTIVITY_CACHE_MS;
const ACTIVITY_DETAIL_MAX_CHARS = 60;
// Texte assistant en cours (brouillon) expose pendant un tour : lecture deja
// faite par l activite, plafonnee pour borner la taille du payload d etat.
const DRAFT_MAX_CHARS = 12000;
// Le brouillon cumule les messages assistant du tour (etapes multi-outils) :
// la lecture partagee couvre plusieurs messages, pas seulement le dernier.
export const DRAFT_READ_LIMIT = 10;
// Attente d'un tour OpenCode : le long-poll /wait est decoupe en tranches
// sous le headersTimeout par defaut de Node/undici (300 s), sinon fetch
// rejette avant la fin d'un tour long et le fil est classe injoignable.
export const DEFAULT_WAIT_SLICE_MS = 120000;
const MAX_WAIT_SLICE_MS = 240000;
// Arret d'un tour (ADR-0104) : l'interruption cote OpenCode est un appel
// court ; au-dela, le portail relache l'attente sans attendre la reponse.
export const DEFAULT_STOP_TIMEOUT_MS = 5000;
// Usage par compte (ADR-0090) : lecture bornee de `GET /api/session`, cache
// memoire courts (une entree, TTL) pour ne pas marteler OpenCode a chaque
// affichage de /admin. Pagination : 200 sessions par page, 10 pages max.
export const DEFAULT_USAGE_TIMEOUT_MS = 4000;
export const DEFAULT_USAGE_CACHE_MS = 60000;
const USAGE_PAGE_LIMIT = 200;
const USAGE_MAX_PAGES = 10;
// Evolution 30 jours (ADR-0091) : messages assistant pagines (200 max par
// page, filtre `type=assistant`, ordre desc), arret des qu'un message sort de
// la fenetre ou que la page est incomplete. Budget propre et pages plafonnees
// par session et au total ; toute lecture incomplete -> `{available:false}`.
// ADR-0095 : lectures menees en parallele borne entre sessions (pool de
// `USAGE_SERIES_CONCURRENCY` sessions en vol au plus, pages d'une meme session
// restees sequentielles via le curseur) et plafonds releves (200 pages au
// total, budget propre 12 s, budget /admin 16 s).
export const DEFAULT_USAGE_SERIES_TIMEOUT_MS = 12000;
export const DEFAULT_ADMIN_USAGE_TOTAL_MS = 16000;
export const USAGE_SERIES_DAYS = 30;
export const USAGE_SERIES_CONCURRENCY = 4;
const USAGE_SERIES_MESSAGE_LIMIT = 200;
const USAGE_SERIES_MAX_PAGES_PER_SESSION = 8;
export const USAGE_SERIES_MAX_PAGES = 200;
const USAGE_SERIES_TIME_ZONE = 'Europe/Paris';
const USAGE_CHART_COLORS = 8;
// Motifs SVG surimposes au-dela de 8 comptes : 8 couleurs x (1 aplat + 6
// motifs) = 56 combinaisons uniques ; au-dela, le motif se repete.
const USAGE_CHART_PATTERNS = [
  '<path class="usage-chart-hatch" d="M0 6 L6 0"></path>',
  '<path class="usage-chart-hatch" d="M0 6 L6 0 M0 0 L6 6"></path>',
  '<circle class="usage-chart-hatch-dot" cx="3" cy="3" r="1.1"></circle>',
  '<path class="usage-chart-hatch" d="M0 3 H6"></path>',
  '<path class="usage-chart-hatch" d="M3 0 V6"></path>',
  '<path class="usage-chart-hatch" d="M0 0 L6 6"></path>',
];
const MIN_PORT = 1024;
const MAX_PORT = 65535;
const RESERVED_USERNAMES = new Set(['__proto__', 'prototype', 'constructor']);
const USERNAME_RE = /^[a-z0-9_-]{2,32}$/;
const MIN_MEMBER_PASSWORD = 12;
const MIN_ADMIN_PASSWORD = 16;
const MAX_PASSWORD_CHARS = 256;
const MAX_DISPLAY_NAME_CHARS = 64;
const MAX_MESSAGE_CHARS = 4000;
const MAX_FILE_NAME_CHARS = 120;
const MAX_FILE_SEGMENTS = 4;
const MAX_FILE_PATH_CHARS = 240;
// Plafonds du listing recursif de la galerie (ADR-0094, ADR-0096) : au-dela,
// le listing s'arrete (les fichiers non listes restent sur disque et servis par
// chemin ; un dossier non liste reste present sur disque).
export const MAX_LISTED_FILES = 500;
export const MAX_LIST_ENTRIES_VISITED = 2000;
export const MAX_LISTED_FOLDERS = 200;
// Plafonds de la suppression recursive d'un dossier (ADR-0097) : le preflight
// refuse le dossier entier si plus d'entrees ou une profondeur superieure est
// rencontree, avant toute suppression.
export const MAX_FOLDER_DELETE_ENTRIES = 2000;
export const MAX_FOLDER_DELETE_DEPTH = 16;
const MAX_FORM_BYTES = 8 * 1024;
const MAX_API_BYTES = 64 * 1024;
const PRE_MFA_TTL_MS = 10 * 60 * 1000;
const AUTH_TTL_MS = 12 * 60 * 60 * 1000;
const REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE = 'fp_session';
const CSRF_COOKIE = 'fp_csrf';
const TOTP_PERIOD_SEC = 30;
const TOTP_DIGITS = 6;
const BACKUP_CODE_COUNT = 10;
const BACKUP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const OPENCODE_AGENT = 'atelier';
const MAX_THREADS_PER_ACCOUNT = 40;
const MAX_THREAD_TITLE_CHARS = 60;
const DEFAULT_THREAD_TITLE = 'Nouvelle discussion';
const MIGRATED_THREAD_TITLE = 'Discussion';
const THREAD_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_UPLOAD_FILES = 100;
const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_DOWNLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_CONCURRENT_UPLOADS_PER_ACCOUNT = 1;
const MAX_CONCURRENT_DOWNLOADS_PER_ACCOUNT = 1;
const UPLOAD_BODY_TIMEOUT_MS = 15000;
const TITLE_SYNC_BUDGET_MS = 800;
const TITLE_SYNC_MAX_CALLS = 2;
const TITLE_SYNC_FAILURE_TTL_MS = 60 * 1000;
const UPLOAD_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const UPLOAD_TEXT_EXTS = new Set(['.txt', '.md', '.csv']);
const UPLOAD_EXT_KIND = new Map([
  ['.png', 'image'],
  ['.jpg', 'image'],
  ['.jpeg', 'image'],
  ['.webp', 'image'],
  ['.gif', 'image'],
  ['.txt', 'document'],
  ['.md', 'document'],
  ['.csv', 'document'],
]);
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 };
const CSP =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
  "img-src 'self' data:; connect-src 'self'; form-action 'self'; " +
  "manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; " +
  "font-src 'self' data:; frame-src 'self'";

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};

const STATIC_FILES = {
  'app.css': 'text/css; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'markdown.js': 'text/javascript; charset=utf-8',
  'theme.js': 'text/javascript; charset=utf-8',
  'pwa.js': 'text/javascript; charset=utf-8',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
  'icon-maskable-192.png': 'image/png',
  'icon-maskable-512.png': 'image/png',
  'fonts/inter-variable.woff2': 'font/woff2',
  'fonts/jetbrains-mono-regular.woff2': 'font/woff2',
  'fonts/jetbrains-mono-bold.woff2': 'font/woff2',
};

const PUBLIC_ROOT_FILES = {
  'manifest.webmanifest': 'application/manifest+json; charset=utf-8',
  'sw.js': 'application/javascript; charset=utf-8',
};

const ALLOWED_FILE_EXTS = new Set([
  '.pptx',
  '.png',
  '.svg',
  '.html',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
]);

const ADMIN_NOTICES = Object.assign(Object.create(null), {
  created: 'Compte membre créé.',
  password_reset: 'Mot de passe réinitialisé ; sessions du compte invalidées.',
  mfa_reset: 'MFA réinitialisée ; le compte devra réinscrire TOTP.',
  disabled: 'Compte désactivé ; sessions invalidées.',
  enabled: 'Compte réactivé.',
  session_reset: 'Session OpenCode réinitialisée.',
});

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class OpencodeError extends Error {
  constructor(kind, message, status = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

// --- Utilitaires ----------------------------------------------------------

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return ch;
    }
  });
}

// JSON sur pour un bloc <script type="application/json"> : aucun <, > ou &
// brut ne peut fermer la balise ou etre reinterprete ; JSON.parse restitue
// exactement les valeurs d'origine.
function escapeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/&/g, '\\u0026')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function safeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isPositiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function charCount(value) {
  return Array.from(value).length;
}

function sanitizeField(value, max = 64) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, max);
}

function deriveThreadTitle(text) {
  const clean = String(text ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return DEFAULT_THREAD_TITLE;
  const chars = Array.from(clean);
  if (chars.length <= MAX_THREAD_TITLE_CHARS) return clean;
  return `${chars.slice(0, MAX_THREAD_TITLE_CHARS - 1).join('').trimEnd()}…`;
}

function cleanThreadTitle(value, { fallback = '' } = {}) {
  const clean = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return fallback;
  const chars = Array.from(clean);
  if (chars.length <= MAX_THREAD_TITLE_CHARS) return clean;
  return `${chars.slice(0, MAX_THREAD_TITLE_CHARS - 1).join('').trimEnd()}…`;
}

function normalizeManualThreadTitle(value) {
  if (typeof value !== 'string') return null;
  const clean = String(value)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;
  if (charCount(clean) > MAX_THREAD_TITLE_CHARS) return null;
  return clean;
}

function parseUploadName(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, status: 400, error: 'Nom de fichier invalide.' };
  }
  const name = raw.trim();
  if (!name || charCount(name) > 255) {
    return { ok: false, status: 400, error: 'Nom de fichier invalide.' };
  }
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) {
    return { ok: false, status: 400, error: 'Nom de fichier invalide.' };
  }
  if (name.startsWith('.') || name.includes('/') || name.includes('\\') || name.includes('..')) {
    return { ok: false, status: 400, error: 'Nom de fichier invalide.' };
  }
  if (path.basename(name) !== name) {
    return { ok: false, status: 400, error: 'Nom de fichier invalide.' };
  }
  const ext = path.extname(name).toLowerCase();
  const kind = UPLOAD_EXT_KIND.get(ext) || null;
  if (!kind) {
    return {
      ok: false,
      status: 415,
      error:
        'Type de fichier non accepté. Images acceptées : .png, .jpg, .jpeg, .webp, .gif ; textes : .txt, .md, .csv.',
    };
  }
  return { ok: true, name, ext, kind };
}

function matchesImageMagic(ext, buf) {
  if (ext === '.png') {
    return (
      buf.length >= 8 &&
      buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    );
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
      buf.subarray(8, 12).toString('latin1') === 'WEBP'
    );
  }
  if (ext === '.gif') {
    if (buf.length < 6) return false;
    const header = buf.subarray(0, 6).toString('latin1');
    return header === 'GIF87a' || header === 'GIF89a';
  }
  return false;
}

function isValidTextUpload(buf) {
  if (!buf || buf.length === 0) return false;
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return false;
  }
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);
}

function validateUploadContent(ext, kind, buf) {
  if (!buf || buf.length === 0) {
    return { ok: false, status: 400, error: 'Fichier vide.' };
  }
  if (kind === 'image') {
    if (!matchesImageMagic(ext, buf)) {
      return {
        ok: false,
        status: 415,
        error: "Le contenu du fichier ne correspond pas à une image valide.",
      };
    }
    return { ok: true };
  }
  if (!isValidTextUpload(buf)) {
    return {
      ok: false,
      status: 415,
      error: 'Le contenu du fichier texte est invalide (UTF-8 attendu, sans octet de contrôle).',
    };
  }
  return { ok: true };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Mots de passe (scrypt + sel, temps constant) -------------------------

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
  });
  return {
    alg: 'scrypt',
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    keylen: SCRYPT_PARAMS.keylen,
    salt: salt.toString('hex'),
    hash: hash.toString('hex'),
  };
}

function verifyPassword(password, record) {
  if (!record || record.alg !== 'scrypt') return false;
  if (typeof record.salt !== 'string' || typeof record.hash !== 'string') return false;
  const N = Number(record.N);
  const r = Number(record.r);
  const p = Number(record.p);
  const keylen = Number(record.keylen);
  if (
    !Number.isInteger(N) || N < 1024 || N > 1 << 20 ||
    !Number.isInteger(r) || r < 1 || r > 32 ||
    !Number.isInteger(p) || p < 1 || p > 16 ||
    !Number.isInteger(keylen) || keylen < 16 || keylen > 128
  ) {
    return false;
  }
  let salt;
  let expected;
  try {
    salt = Buffer.from(record.salt, 'hex');
    expected = Buffer.from(record.hash, 'hex');
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length !== keylen) return false;
  let actual;
  try {
    actual = crypto.scryptSync(String(password), salt, keylen, { N, r, p });
  } catch {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

let dummyPasswordRecord = null;
function dummyRecord() {
  if (!dummyPasswordRecord) dummyPasswordRecord = hashPassword(randomToken(24));
  return dummyPasswordRecord;
}

// --- Codes de secours (entropie elevee, haches sel + SHA-256) -------------

function normalizeBackupCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashBackupCode(normalized) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.createHash('sha256').update(salt).update(normalized, 'utf8').digest();
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

function verifyBackupCode(normalized, entry) {
  if (!entry || typeof entry.salt !== 'string' || typeof entry.hash !== 'string') return false;
  let salt;
  let expected;
  try {
    salt = Buffer.from(entry.salt, 'hex');
    expected = Buffer.from(entry.hash, 'hex');
  } catch {
    return false;
  }
  if (expected.length === 0) return false;
  const actual = crypto.createHash('sha256').update(salt).update(normalized, 'utf8').digest();
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function generateBackupCodes(count = BACKUP_CODE_COUNT) {
  const codes = new Set();
  while (codes.size < count) {
    const bytes = crypto.randomBytes(10);
    let raw = '';
    for (let i = 0; i < 10; i += 1) raw += BACKUP_ALPHABET[bytes[i] & 31];
    codes.add(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return [...codes];
}

// --- TOTP (RFC 6238, SHA-1, 6 chiffres, pas de 30 s) ----------------------

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(secret) {
  const clean = String(secret ?? '').toUpperCase().replace(/=+$/g, '').replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const index = BASE32_ALPHABET.indexOf(ch);
    if (index === -1) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totpForStep(secret, step, digits = TOTP_DIGITS) {
  const key = base32Decode(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function totpCode(secretBase32, timeMs, options = {}) {
  const digits = options.digits ?? TOTP_DIGITS;
  const period = options.period ?? TOTP_PERIOD_SEC;
  const step = Math.floor(timeMs / 1000 / period);
  return totpForStep(secretBase32, step, digits);
}

function verifyTotp(secret, code, timeMs, lastStep) {
  if (!/^\d{6}$/.test(String(code))) return { ok: false };
  if (!secret) return { ok: false };
  const current = Math.floor(timeMs / 1000 / TOTP_PERIOD_SEC);
  let matched = null;
  for (const delta of [-1, 0, 1]) {
    const step = current + delta;
    if (step < 0) continue;
    const expected = totpForStep(secret, step);
    if (safeEqualStr(expected, code)) {
      if (matched === null || step > matched) matched = step;
    }
  }
  if (matched === null) return { ok: false };
  if (Number.isInteger(lastStep) && matched <= lastStep) return { ok: false, replay: true };
  return { ok: true, step: matched };
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function buildOtpauthUrl(account, secret) {
  return `otpauth://totp/Atelier%20Famille:${encodeURIComponent(account)}?secret=${secret}&issuer=Atelier%20Famille&algorithm=SHA1&digits=6&period=30`;
}

function renderQrDataUri(otpauth, command = 'qrencode') {
  try {
    const result = spawnSync(command, ['-t', 'SVG', '-o', '-', '--', otpauth], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    if (result.error || result.status !== 0) return null;
    const svg = String(result.stdout || '');
    if (!svg.includes('<svg')) return null;
    return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  } catch {
    return null;
  }
}

// --- Usage OpenCode par compte (ADR-0090) ----------------------------------
// Mesure du 2026-12-24 sur OpenCode 2.6.6 (local, 127.0.0.1:4096) :
//   GET /api/session?limit=200 -> {data:[{id, tokens:{input,output,reasoning,
//     cache:{read,write}}, ...}], cursor:{previous,next}} (50 par defaut) ;
//   GET /api/session/<id> -> {data:{...memes champs...}} ;
//   GET /api/session/<id>/message?order=asc&limit=200 -> messages `user`
//     (sans tokens) et `assistant` (tokens + cost), limite max 200 ; la somme
//     des tokens des messages assistant egale exactement les tokens de la
//     session. On ne lit donc que le resume de session, jamais le contenu.

function nonNegativeCount(value) {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

export function emptyOpencodeTokens() {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
}

// Ne retient que l'identifiant et les compteurs numeriques : toute autre
// metadonnee (titre, modele, contenu) est ignoree, jamais affichee ni stockee.
export function parseOpencodeUsageSession(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.id !== 'string' || entry.id.length === 0) return null;
  const tokens = entry.tokens && typeof entry.tokens === 'object' ? entry.tokens : {};
  const cache = tokens.cache && typeof tokens.cache === 'object' ? tokens.cache : {};
  return {
    id: entry.id,
    tokens: {
      input: nonNegativeCount(tokens.input),
      output: nonNegativeCount(tokens.output),
      reasoning: nonNegativeCount(tokens.reasoning),
      cacheRead: nonNegativeCount(cache.read),
      cacheWrite: nonNegativeCount(cache.write),
    },
  };
}

export function extractOpencodeUsageSessions(payload) {
  const list = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload)
      ? payload
      : [];
  const out = [];
  for (const entry of list) {
    const parsed = parseOpencodeUsageSession(entry);
    if (parsed) out.push(parsed);
  }
  return out;
}

export function buildOpencodeUsageMap(entries) {
  const map = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry && typeof entry.id === 'string' && entry.tokens) {
      map.set(entry.id, entry.tokens);
    }
  }
  return map;
}

// Identifiants de session d'un compte : fils visibles (`threads`) et fils
// masques (`hiddenThreads`, ADR-0089), dedupliques. Les fils sans
// `opencodeSessionId` sont ignores, ainsi que les sessions OpenCode sans
// fil rattache (aucune attribution possible).
export function accountOpencodeSessionIds(account) {
  const ids = new Set();
  if (!account || typeof account !== 'object') return ids;
  for (const list of [account.threads, account.hiddenThreads]) {
    if (!Array.isArray(list)) continue;
    for (const thread of list) {
      if (
        thread &&
        typeof thread === 'object' &&
        typeof thread.opencodeSessionId === 'string' &&
        thread.opencodeSessionId
      ) {
        ids.add(thread.opencodeSessionId);
      }
    }
  }
  return ids;
}

export function opencodeTokensTotal(tokens) {
  if (!tokens || typeof tokens !== 'object') return 0;
  return (
    nonNegativeCount(tokens.input) +
    nonNegativeCount(tokens.output) +
    nonNegativeCount(tokens.reasoning) +
    nonNegativeCount(tokens.cacheRead) +
    nonNegativeCount(tokens.cacheWrite)
  );
}

function addTokens(target, tokens) {
  target.input += nonNegativeCount(tokens.input);
  target.output += nonNegativeCount(tokens.output);
  target.reasoning += nonNegativeCount(tokens.reasoning);
  target.cacheRead += nonNegativeCount(tokens.cacheRead);
  target.cacheWrite += nonNegativeCount(tokens.cacheWrite);
}

export function summarizeAccountUsage(accountsList, usageMap) {
  const map = usageMap instanceof Map ? usageMap : new Map();
  const accountsUsage = {};
  const total = { sessions: 0, tokens: emptyOpencodeTokens(), total: 0 };
  const globalIds = new Set();
  for (const account of Array.isArray(accountsList) ? accountsList : []) {
    if (!account || typeof account.username !== 'string') continue;
    const tokens = emptyOpencodeTokens();
    let sessions = 0;
    for (const id of accountOpencodeSessionIds(account)) {
      const entry = map.get(id);
      if (!entry) continue; // session disparue ou non listee : ignoree (0)
      sessions += 1;
      addTokens(tokens, entry);
      if (!globalIds.has(id)) {
        globalIds.add(id);
        total.sessions += 1;
        addTokens(total.tokens, entry);
      }
    }
    accountsUsage[account.username] = {
      sessions,
      tokens,
      total: opencodeTokensTotal(tokens),
    };
  }
  total.total = opencodeTokensTotal(total.tokens);
  return { accounts: accountsUsage, total };
}

// --- Serie d'evolution 30 jours (ADR-0091) ---------------------------------
// Jour calendaire local (Europe/Paris, meme mecanisme Intl que atelier-web)
// et fenetre de 30 jours incluant aujourd'hui. Aucun contenu, titre, modele
// ni cout n'est lu : seuls le type, `time.created` et les 5 compteurs.

const usageDayFormatters = new Map();

function usageDayFormatter(timeZone) {
  let formatter = usageDayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('fr-FR', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    usageDayFormatters.set(timeZone, formatter);
  }
  return formatter;
}

export function usageDayKey(ms, timeZone = USAGE_SERIES_TIME_ZONE) {
  if (!Number.isFinite(ms)) return null;
  try {
    const parts = usageDayFormatter(timeZone).formatToParts(new Date(ms));
    const pick = (type) => (parts.find((part) => part.type === type) || {}).value;
    const y = pick('year');
    const m = pick('month');
    const d = pick('day');
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    /* repli ci-dessous */
  }
  return new Date(ms).toISOString().slice(0, 10);
}

function shiftDayKey(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return date.toISOString().slice(0, 10);
}

// Les 30 jours calendaires locaux, du plus ancien (J-29) a aujourd'hui.
export function usageWindowDays(nowMs, timeZone = USAGE_SERIES_TIME_ZONE) {
  const today = usageDayKey(nowMs, timeZone) || new Date(nowMs).toISOString().slice(0, 10);
  const days = [];
  for (let i = USAGE_SERIES_DAYS - 1; i >= 0; i -= 1) {
    days.push(shiftDayKey(today, -i));
  }
  return days;
}

// Premier instant (ms) du jour calendaire local `dateKey` : recherche
// binaire sur la cle de jour, exacte aux changements d'heure.
export function localDayStartMs(dateKey, timeZone = USAGE_SERIES_TIME_ZONE) {
  if (typeof dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return NaN;
  const [y, m, d] = dateKey.split('-').map(Number);
  const base = Date.UTC(y, m - 1, d);
  let lo = base - 16 * 3600 * 1000;
  let hi = base + 16 * 3600 * 1000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const key = usageDayKey(mid, timeZone);
    if (key === null || key < dateKey) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Message assistant complet uniquement : `finish` texte non vide et `tokens`
// objet ; un message en cours (sans finish ni tokens) est ignore.
export function parseOpencodeUsageMessage(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const kind = entry.type ?? entry.role;
  if (kind !== 'assistant') return null;
  if (typeof entry.finish !== 'string' || entry.finish.length === 0) return null;
  if (!entry.tokens || typeof entry.tokens !== 'object') return null;
  const created = entry.time && typeof entry.time === 'object' ? entry.time.created : NaN;
  if (typeof created !== 'number' || !Number.isFinite(created)) return null;
  const tokens = entry.tokens;
  const cache = tokens.cache && typeof tokens.cache === 'object' ? tokens.cache : {};
  const parsed = {
    input: nonNegativeCount(tokens.input),
    output: nonNegativeCount(tokens.output),
    reasoning: nonNegativeCount(tokens.reasoning),
    cacheRead: nonNegativeCount(cache.read),
    cacheWrite: nonNegativeCount(cache.write),
  };
  return { createdAt: created, tokens: parsed, total: opencodeTokensTotal(parsed) };
}

export function parseOpencodeSessionIndexEntry(entry) {
  const parsed = parseOpencodeUsageSession(entry);
  if (!parsed) return null;
  const time = entry.time && typeof entry.time === 'object' ? entry.time : {};
  const created =
    typeof time.created === 'number' && Number.isFinite(time.created) ? time.created : 0;
  const updated =
    typeof time.updated === 'number' && Number.isFinite(time.updated) ? time.updated : 0;
  return { id: parsed.id, tokens: parsed.tokens, time: { created, updated } };
}

// Agregation pure : comptes (visible + hidden, ids dedupliques), sessions
// presentes dans l'index (disparue = ignoree), messages assistant complets ;
// somme des 5 compteurs par jour local et par compte. Les messages anterieurs
// a la fenetre ou posterieurs a aujourd'hui sont ignores.
export function buildUsageSeries(
  accountsList,
  sessionEntries,
  messagesBySession,
  nowMs,
  timeZone = USAGE_SERIES_TIME_ZONE,
) {
  const days = usageWindowDays(nowMs, timeZone);
  const dayIndex = new Map(days.map((date, index) => [date, index]));
  const startMs = localDayStartMs(days[0], timeZone);
  const entries = sessionEntries instanceof Map ? sessionEntries : new Map();
  const messages =
    messagesBySession instanceof Map ? messagesBySession : new Map();
  const usernames = [];
  const seenUsers = new Set();
  for (const account of Array.isArray(accountsList) ? accountsList : []) {
    if (!account || typeof account.username !== 'string') continue;
    if (seenUsers.has(account.username)) continue;
    seenUsers.add(account.username);
    usernames.push(account.username);
  }
  usernames.sort((a, b) => a.localeCompare(b));
  const byDay = days.map(() => ({ byAccount: {}, total: 0 }));
  const accountTotals = {};
  for (const username of usernames) accountTotals[username] = 0;
  const perSession = new Map();
  for (const account of Array.isArray(accountsList) ? accountsList : []) {
    if (!account || typeof account.username !== 'string') continue;
    for (const id of accountOpencodeSessionIds(account)) {
      const entry = entries.get(id);
      if (!entry) continue; // session disparue / non listee : ignoree
      const updated = entry.time && typeof entry.time.updated === 'number'
        ? entry.time.updated
        : 0;
      if (!(updated >= startMs)) continue; // hors fenetre : ignoree
      let dayTotals = perSession.get(id);
      if (!dayTotals) {
        dayTotals = new Array(days.length).fill(0);
        for (const message of messages.get(id) || []) {
          if (!message || typeof message !== 'object') continue;
          if (!Number.isFinite(message.createdAt) || message.createdAt < startMs) continue;
          const key = usageDayKey(message.createdAt, timeZone);
          const index = dayIndex.get(key);
          if (index === undefined) continue;
          dayTotals[index] += nonNegativeCount(message.total);
        }
        perSession.set(id, dayTotals);
      }
      for (let index = 0; index < days.length; index += 1) {
        const value = dayTotals[index];
        if (value <= 0) continue;
        byDay[index].byAccount[account.username] =
          (byDay[index].byAccount[account.username] || 0) + value;
        byDay[index].total += value;
        accountTotals[account.username] += value;
      }
    }
  }
  const dayList = days.map((date, index) => ({
    date,
    byAccount: byDay[index].byAccount,
    total: byDay[index].total,
  }));
  const total = dayList.reduce((sum, day) => sum + day.total, 0);
  const maxDay = dayList.reduce((max, day) => Math.max(max, day.total), 0);
  return { days: dayList, accounts: usernames, accountTotals, total, maxDay };
}

// --- Extraction des messages OpenCode (forme d'opencode_assist) ------------

function extractOpencodeMessages(data) {
  const raw = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.messages)
      ? data.messages
      : [];
  const chronological = raw.slice().reverse();
  const out = [];
  for (const message of chronological) {
    if (!message || typeof message !== 'object') continue;
    const roleRaw = message.role ?? message.type ?? message.info?.role;
    const role = roleRaw === 'assistant' ? 'assistant' : roleRaw === 'user' ? 'user' : null;
    if (!role) continue;
    const parts = Array.isArray(message.content)
      ? message.content
      : Array.isArray(message.parts)
        ? message.parts
        : [];
    let text = parts
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n')
      .trim();
    // OpenCode 2.6.4 : un message user porte son texte dans un champ plat
    // `text` (`{type:"user", text:"..."}`), sans `content` ni `parts`.
    if (!text && typeof message.text === 'string') text = message.text.trim();
    if (text) out.push({ role, text });
  }
  return out;
}

function messagesHaveAssistantReply(messages) {
  if (!Array.isArray(messages)) return false;
  let lastUser = -1;
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (message && message.role === 'user') lastUser = i;
  }
  for (let i = lastUser + 1; i < messages.length; i += 1) {
    const message = messages[i];
    if (message && message.role === 'assistant') return true;
  }
  if (lastUser === -1) {
    return messages.some((message) => message && message.role === 'assistant');
  }
  return false;
}

// Un tour peut se terminer sans texte assistant (limite d'etapes atteinte ou
// outil bloque) : l'utilisateur verrait sinon « Pret. » sans explication.
const NO_REPLY_WARNING =
  "L'agent s'est arrêté sans répondre (limite d'étapes ou outil bloqué). Reformulez ou simplifiez la demande.";

// Fil dont le dernier message user n'a pas encore de reponse assistant.
function messagesAwaitAssistantReply(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const hasUser = messages.some((message) => message && message.role === 'user');
  return hasUser && !messagesHaveAssistantReply(messages);
}

// OpenCode 2.6.4 (Session.Info) : time.busy / time.idle sont des dates
// (epoch ms ou ISO). Une session travaille quand time.busy existe et est
// posterieur a time.idle, ou quand time.idle est absent ; c'est le critere
// utilise par les clients OpenCode. Retourne true (occupee), false (au repos)
// ou null (etat indeterminable).
function toEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e11 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric < 1e11 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function sessionBusyFromInfo(info) {
  if (!info || typeof info !== 'object') return null;
  const time = info.time;
  if (!time || typeof time !== 'object') return null;
  if (time.busy === undefined || time.busy === null) return false;
  if (time.idle === undefined || time.idle === null) return true;
  const busy = toEpochMs(time.busy);
  const idle = toEpochMs(time.idle);
  if (busy === null || idle === null) return null;
  return busy > idle;
}

function extractOpencodeTitle(data) {
  const candidates = [
    data?.title,
    data?.data?.title,
    data?.data?.info?.title,
    data?.info?.title,
    data?.session?.title,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const clean = cleanThreadTitle(candidate, { fallback: '' });
    if (clean) return clean;
  }
  return '';
}

// --- Activite lisible d'un tour en cours (OpenCode 2.6.4) ----------------
// Les messages sont tries du plus recent au plus ancien. Le message assistant
// en cours est le premier message assistant portant `content` du haut de la
// liste ; ses parts `tool` exposent `state.status` et `state.input`.

function cleanActivityDetail(value) {
  const clean = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= ACTIVITY_DETAIL_MAX_CHARS) return clean;
  return `${chars.slice(0, ACTIVITY_DETAIL_MAX_CHARS - 1).join('').trimEnd()}…`;
}

function activityWithDetail(label, detail) {
  const clean = cleanActivityDetail(detail);
  return clean ? `${label} : ${clean}` : label;
}

function normalizeActivityToolInput(input) {
  if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {
        /* input partiel en streaming : aucun detail */
      }
    }
  }
  return {};
}

function activityToolPath(input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of ['path', 'filePath']) {
    if (typeof input[key] === 'string' && input[key]) return input[key];
  }
  return '';
}

function parseActivityRequestJson(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed[0] !== '{') return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function activityRequestBody(input) {
  if (!input || typeof input !== 'object') return null;
  for (const key of ['newString', 'content']) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  }
  return null;
}

const CREATE_ACTIVITY_LABELS = Object.assign(Object.create(null), {
  pptx: 'Création de la présentation',
  chart: 'Création du graphique',
  image: "Création de l'image",
  html: 'Création de la page HTML',
  preview: "Génération de l'aperçu",
});

function createActivityFromRequest(input) {
  const req = parseActivityRequestJson(activityRequestBody(input));
  const type = req && typeof req.type === 'string' ? req.type : '';
  const label = CREATE_ACTIVITY_LABELS[type];
  if (!label) return 'Création du document…';
  const title = req && typeof req.title === 'string' ? req.title : '';
  return title ? activityWithDetail(label, title) : label;
}

function webActivityFromRequest(input) {
  const req = parseActivityRequestJson(activityRequestBody(input));
  if (req && req.type === 'search') {
    const query = typeof req.query === 'string' ? req.query : '';
    return query ? activityWithDetail('Recherche sur le web', query) : 'Recherche sur le web';
  }
  if (req && req.type === 'fetch') return "Lecture d'une page web";
  return 'Recherche sur le web…';
}

function findPreviousRequestInput(parts, activeIndex, suffix) {
  for (let i = activeIndex - 1; i >= 0; i -= 1) {
    const part = parts[i];
    if (!part || part.type !== 'tool') continue;
    const name = typeof part.name === 'string' ? part.name.toLowerCase() : '';
    if (name !== 'edit' && name !== 'write') continue;
    const state = part.state && typeof part.state === 'object' ? part.state : {};
    const input = normalizeActivityToolInput(state.input);
    const toolPath = activityToolPath(input);
    if (toolPath && toolPath.endsWith(suffix)) return input;
  }
  return null;
}

function activityForToolPart(part, parts, index) {
  const state = part.state && typeof part.state === 'object' ? part.state : {};
  const name = typeof part.name === 'string' ? part.name.toLowerCase() : '';
  const input = normalizeActivityToolInput(state.input);
  if (name === 'shell') {
    const command = typeof input.command === 'string' ? input.command : '';
    if (command.includes('/etc/atelier-create.sh')) {
      const previous = findPreviousRequestInput(parts, index, '.atelier-request.json');
      return previous ? createActivityFromRequest(previous) : 'Création du document…';
    }
    if (command.includes('/etc/atelier-web.sh')) {
      const previous = findPreviousRequestInput(parts, index, '.atelier-web-request.json');
      return previous ? webActivityFromRequest(previous) : 'Recherche sur le web…';
    }
    return "Préparation de l'action…";
  }
  if (name === 'read') {
    const toolPath = activityToolPath(input).replace(/\\/g, '/');
    const base = toolPath ? toolPath.split('/').pop() : '';
    if (base.startsWith('upload-')) return "Lecture d'une pièce jointe…";
    return "Lecture d'un fichier…";
  }
  if (name === 'edit' || name === 'write') {
    const toolPath = activityToolPath(input);
    if (toolPath.endsWith('.atelier-request.json')) {
      const req = parseActivityRequestJson(activityRequestBody(input));
      if (req && typeof req.type === 'string' && CREATE_ACTIVITY_LABELS[req.type]) {
        return createActivityFromRequest(input);
      }
      return 'Préparation de la création…';
    }
    if (toolPath.endsWith('.atelier-web-request.json')) {
      const req = parseActivityRequestJson(activityRequestBody(input));
      if (req && req.type === 'search') return webActivityFromRequest(input);
      if (req && req.type === 'fetch') return "Lecture d'une page web";
      return 'Préparation de la recherche…';
    }
    return "Écriture d'un fichier…";
  }
  if (name === 'glob') return 'Recherche dans les fichiers…';
  return 'Traitement en cours…';
}

export function deriveDraftFromMessages(data) {
  const raw = Array.isArray(data)
    ? data
    : Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.messages)
        ? data.messages
        : [];
  const assistantMessages = [];
  let sawAssistant = false;
  for (const message of raw) {
    if (!message || typeof message !== 'object') continue;
    // Un message `idle` plus recent que tout message assistant termine le
    // tour : aucun brouillon. Un `idle` plus ancien borne la collecte.
    if (message.type === 'idle') {
      if (!sawAssistant) return null;
      break;
    }
    const role = message.role ?? message.type ?? message.info?.role;
    // Le dernier message utilisateur borne le tour courant : ne jamais
    // remonter dans la reponse d un tour precedent.
    if (role === 'user') break;
    if (role !== 'assistant') continue;
    sawAssistant = true;
    const parts = Array.isArray(message.content)
      ? message.content
      : Array.isArray(message.parts)
        ? message.parts
        : null;
    if (!parts) continue;
    const chunks = [];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      if (part.type !== 'text') continue;
      if (typeof part.text !== 'string') continue;
      chunks.push(part.text);
    }
    if (chunks.length > 0) assistantMessages.push(chunks.join('\n'));
  }
  if (assistantMessages.length === 0) return null;
  // Les messages sont recus du plus recent au plus ancien : remettre les
  // etapes dans l ordre chronologique avant de joindre leur texte.
  const text = assistantMessages.reverse().join('\n').trim();
  if (!text) return null;
  return text.slice(0, DRAFT_MAX_CHARS);
}

export function deriveActivityFromMessages(data) {
  const raw = Array.isArray(data)
    ? data
    : Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.messages)
        ? data.messages
        : [];
  let assistantParts = null;
  for (const message of raw.slice(0, 5)) {
    if (!message || typeof message !== 'object') continue;
    // Un message `idle` plus recent que le message assistant signifie que le
    // tour est termine : aucune activite en cours.
    if (message.type === 'idle') return null;
    const role = message.role ?? message.type ?? message.info?.role;
    // Un nouveau message utilisateur en tete : l'ancienne reponse assistant
    // ne doit jamais servir de statut au nouveau tour.
    if (role === 'user') return null;
    if (role !== 'assistant') continue;
    const parts = Array.isArray(message.content)
      ? message.content
      : Array.isArray(message.parts)
        ? message.parts
        : null;
    if (!parts) continue;
    assistantParts = parts;
    break;
  }
  if (!assistantParts) return null;
  let activeIndex = -1;
  for (let i = assistantParts.length - 1; i >= 0; i -= 1) {
    const part = assistantParts[i];
    if (!part || part.type !== 'tool') continue;
    const status = part.state && typeof part.state === 'object' ? part.state.status : '';
    if (status === 'streaming' || status === 'running' || status === 'pending') {
      activeIndex = i;
      break;
    }
  }
  if (activeIndex !== -1) {
    return activityForToolPart(assistantParts[activeIndex], assistantParts, activeIndex);
  }
  for (let i = assistantParts.length - 1; i >= 0; i -= 1) {
    const part = assistantParts[i];
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'reasoning') return 'Analyse et rédaction…';
    if (part.type === 'text') return 'Rédaction de la réponse…';
  }
  return null;
}

// --- Accumulateur de brouillon par tour (ADR-0082) -----------------------
// La fenetre lue reste bornee par DRAFT_READ_LIMIT : sur un tour tres long,
// le message qui portait le texte sort de la fenetre. L'accumulateur garde,
// par session, les textes des messages assistant du tour courant.

export const DRAFT_MAX_ENTRIES = 80;
const DRAFT_ACCUMULATOR_MAX_SESSIONS = 256;

function draftRawMessages(data) {
  return Array.isArray(data)
    ? data
    : Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.messages)
        ? data.messages
        : [];
}

function draftMessageRole(message) {
  return message && typeof message === 'object'
    ? (message.role ?? message.type ?? message.info?.role)
    : null;
}

function draftMessageId(message) {
  if (!message || typeof message !== 'object') return null;
  for (const value of [message.id, message.info?.id]) {
    if (typeof value === 'string' && value) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

function draftMessageText(message) {
  if (!message || typeof message !== 'object') return '';
  const parts = Array.isArray(message.content)
    ? message.content
    : Array.isArray(message.parts)
      ? message.parts
      : null;
  if (parts) {
    const chunks = [];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      if (part.type !== 'text') continue;
      if (typeof part.text !== 'string') continue;
      chunks.push(part.text);
    }
    if (chunks.length > 0) return chunks.join('\n');
  }
  return typeof message.text === 'string' ? message.text : '';
}

function draftUserKeysInWindow(raw) {
  const occurrences = new Map();
  const keys = new Map();
  // Ordre chronologique (plus ancien au plus recent) : deux messages user
  // identiques sans id recoivent des cles distinctes (#1, #2).
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    const message = raw[i];
    if (!message || typeof message !== 'object') continue;
    if (draftMessageRole(message) !== 'user') continue;
    const id = draftMessageId(message);
    if (id !== null) {
      keys.set(message, `id:${id}`);
      continue;
    }
    const text = draftMessageText(message);
    const count = (occurrences.get(text) || 0) + 1;
    occurrences.set(text, count);
    keys.set(message, `fallback:user:${text}#${count}`);
  }
  return keys;
}

function splitFallbackUserKey(key) {
  if (typeof key !== 'string' || !key.startsWith('fallback:user:')) return null;
  const cut = key.lastIndexOf('#');
  if (cut === -1) return { base: key, count: 1 };
  const count = Number(key.slice(cut + 1));
  return { base: key.slice(0, cut), count: Number.isFinite(count) ? count : 1 };
}

function draftTextFromEntries(entries) {
  if (!Array.isArray(entries)) return null;
  const text = entries
    .filter((entry) => entry && typeof entry.text === 'string' && entry.text)
    .map((entry) => entry.text)
    .join('\n')
    .trim();
  if (!text) return null;
  return text.slice(0, DRAFT_MAX_CHARS);
}

function boundDraftEntries(entries) {
  const kept = entries.slice(-DRAFT_MAX_ENTRIES).map((entry) => ({
    key: entry.key,
    text: typeof entry.text === 'string' ? entry.text : '',
    explicit: entry.explicit === true,
  }));
  let remaining = DRAFT_MAX_CHARS;
  let hasText = false;
  const out = [];
  for (const entry of kept) {
    if (!entry.text) {
      out.push(entry);
      continue;
    }
    const sep = hasText ? 1 : 0;
    const available = Math.max(0, remaining - sep);
    if (available <= 0) {
      out.push({ ...entry, text: '' });
      continue;
    }
    const text = entry.text.slice(0, available);
    out.push({ ...entry, text });
    remaining -= sep + text.length;
    hasText = true;
  }
  return out;
}

function draftNextFallbackAssistantKey(entries) {
  let max = 0;
  for (const entry of entries) {
    if (entry.explicit) continue;
    const match = typeof entry.key === 'string'
      ? entry.key.match(/^fallback:assistant:#(\d+)$/)
      : null;
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `fallback:assistant:#${max + 1}`;
}

function draftEntryMatchesIncoming(item, entry) {
  if (item.id !== null || entry.explicit) {
    return item.id !== null && entry.explicit && entry.key === `id:${item.id}`;
  }
  if (entry.text === item.text) return true;
  if (!entry.text) return true;
  if (item.text && item.text.startsWith(entry.text)) return true;
  if (item.text && entry.text.startsWith(item.text)) return true;
  return false;
}

function draftOverlapLength(entries, incoming) {
  const max = Math.min(entries.length, incoming.length);
  for (let length = max; length > 0; length -= 1) {
    const start = entries.length - length;
    let matches = true;
    for (let i = 0; i < length; i += 1) {
      if (!draftEntryMatchesIncoming(incoming[i], entries[start + i])) {
        matches = false;
        break;
      }
    }
    if (matches) return length;
  }
  return 0;
}

function mergeDraftEntries(entries, incoming) {
  const next = entries.map((entry) => ({
    key: entry.key,
    text: typeof entry.text === 'string' ? entry.text : '',
    explicit: entry.explicit === true,
  }));
  const overlap = draftOverlapLength(next, incoming);
  const matchedStart = next.length - overlap;
  for (let i = 0; i < overlap; i += 1) {
    const entry = next[matchedStart + i];
    const item = incoming[i];
    if (item.text && (entry.text.length === 0 || item.text.length >= entry.text.length)) {
      entry.text = item.text;
    }
  }
  for (let i = overlap; i < incoming.length; i += 1) {
    const item = incoming[i];
    if (item.id !== null) {
      const key = `id:${item.id}`;
      const existing = next.findIndex((entry) => entry.explicit && entry.key === key);
      if (existing !== -1) {
        if (item.text && item.text.length >= next[existing].text.length) {
          next[existing].text = item.text;
        }
      } else {
        next.push({ key, text: item.text, explicit: true });
      }
      continue;
    }
    next.push({
      key: draftNextFallbackAssistantKey(next),
      text: item.text,
      explicit: false,
    });
  }
  return next;
}

// Retourne { draft, state }. `state` porte la cle de tour (dernier message
// user vu, avec occurrence de repli) et la liste ordonnee des messages
// assistant du tour. Un `idle` plus recent que tout assistant termine le tour
// (draft null, state null) ; un `idle` plus ancien est une frontiere de tour
// (les entrees precedentes ne sont jamais fusionnees).
export function accumulateDraftFromMessages(data, previousState = null) {
  const raw = draftRawMessages(data);
  const userKeys = draftUserKeysInWindow(raw);
  const assistantDesc = [];
  let newestUserKey = null;
  let sawAssistant = false;
  let idleBoundary = false;
  let endedByNewestIdle = false;
  for (const message of raw) {
    if (!message || typeof message !== 'object') continue;
    if (message.type === 'idle') {
      if (!sawAssistant) endedByNewestIdle = true;
      else idleBoundary = true;
      break;
    }
    const role = draftMessageRole(message);
    if (role === 'user') {
      newestUserKey = userKeys.get(message) ?? null;
      break;
    }
    if (role !== 'assistant') continue;
    sawAssistant = true;
    assistantDesc.push({
      id: draftMessageId(message),
      text: draftMessageText(message),
    });
  }
  if (endedByNewestIdle) return { draft: null, state: null };
  const incoming = assistantDesc.reverse();
  const previous =
    previousState &&
    typeof previousState === 'object' &&
    Array.isArray(previousState.entries)
      ? previousState
      : null;
  let turnKey;
  let entries;
  if (newestUserKey !== null) {
    const prevKey = previous ? previous.turnKey : null;
    let sameTurn = prevKey === newestUserKey;
    if (!sameTurn && prevKey && newestUserKey) {
      const prevFallback = splitFallbackUserKey(prevKey);
      const nextFallback = splitFallbackUserKey(newestUserKey);
      // Meme texte sans id : une occurrence qui baisse signifie qu'un ancien
      // doublon est sorti de la fenetre, pas un nouveau tour.
      if (
        prevFallback &&
        nextFallback &&
        prevFallback.base === nextFallback.base &&
        nextFallback.count < prevFallback.count
      ) {
        sameTurn = true;
      }
    }
    if (
      sameTurn &&
      previous &&
      typeof prevKey === 'string' &&
      prevKey.startsWith('fallback:user:') &&
      previous.entries.length > 0 &&
      incoming.length > 0 &&
      draftOverlapLength(previous.entries, incoming) === 0
    ) {
      // Cle user de repli identique mais aucun message assistant memorise ne
      // recouvre la fenetre : nouveau tour (ou tour rapide), on repart de zero.
      sameTurn = false;
    }
    if (previous && sameTurn && incoming.length > 0) {
      turnKey = prevKey;
      entries = previous.entries.map((entry) => ({ ...entry }));
    } else {
      // Nouveau tour, ou tour naissant sans assistant apres le user : reset.
      turnKey = newestUserKey;
      entries = [];
    }
  } else if (idleBoundary) {
    // Frontiere idle dans la fenetre : ne jamais fusionner l'ancien tour.
    turnKey = null;
    entries = [];
  } else if (previous) {
    const overlap = previous.entries.length > 0
      ? draftOverlapLength(previous.entries, incoming)
      : 0;
    if (previous.entries.length > 0 && incoming.length > 0 && overlap === 0) {
      // Fenetre sans user ni aucun message deja memorise : nouveau tour.
      turnKey = null;
      entries = [];
    } else {
      // Fenetre glissee du meme tour (user sorti, recouvrement present).
      turnKey = previous.turnKey ?? null;
      entries = previous.entries.map((entry) => ({ ...entry }));
    }
  } else {
    turnKey = null;
    entries = [];
  }
  entries = boundDraftEntries(mergeDraftEntries(entries, incoming));
  return {
    draft: draftTextFromEntries(entries),
    state: { turnKey, entries },
  };
}

// --- Rendu HTML -----------------------------------------------------------

const ICONS = {
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pencil: '<path d="M4 20h4l10-10-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/><path d="M10 11v6M14 11v6"/>',
  paperclip:
    '<path d="M21.4 11l-9.2 9.2a6 6 0 01-8.5-8.5l9.2-9.2a4 4 0 015.7 5.7l-9.2 9.2a2 2 0 01-2.8-2.8l8.5-8.5"/>',
  send: '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/>',
  copy:
    '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>',
  refresh:
    '<path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10"/><path d="M1 14l4.64 4.36A9 9 0 0020.49 15"/>',
  down: '<path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/>',
};

function svgIcon(name, size = 18) {
  const body = ICONS[name] || '';
  return `<svg class="icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

function themeMenuHtml() {
  return (
    `<details class="theme-menu">` +
    `<summary>Thème</summary>` +
    `<div class="theme-panel">` +
    `<p class="theme-label">Thème</p>` +
    `<div class="theme-options" role="group" aria-label="Thème">` +
    `<button type="button" data-theme-option="light" aria-pressed="false">Clair</button>` +
    `<button type="button" data-theme-option="dark" aria-pressed="false">Sombre</button>` +
    `<button type="button" data-theme-option="system" aria-pressed="false">Système</button>` +
    `</div>` +
    `<p class="theme-label">Couleur d'accent</p>` +
    `<div class="theme-options" role="group" aria-label="Couleur d'accent">` +
    `<button type="button" data-accent-option="blue" aria-pressed="false">Bleu</button>` +
    `<button type="button" data-accent-option="violet" aria-pressed="false">Violet</button>` +
    `<button type="button" data-accent-option="amber" aria-pressed="false">Ambre</button>` +
    `</div>` +
    `<p class="theme-label">Design</p>` +
    `<div class="theme-options" role="group" aria-label="Design">` +
    `<button type="button" data-style-option="classic" aria-pressed="false">Classique</button>` +
    `<button type="button" data-style-option="flat" aria-pressed="false">Flat</button>` +
    `<button type="button" data-style-option="3d" aria-pressed="false">3D</button>` +
    `<button type="button" data-style-option="glass" aria-pressed="false">Verre</button>` +
    `<button type="button" data-style-option="paper" aria-pressed="false">Papier</button>` +
    `</div>` +
    `</div>` +
    `</details>`
  );
}

function layout({ title, content, csrf = '', account = null, wide = false, current = '' }) {
  const meta = csrf ? `<meta name="csrf-token" content="${escapeHtml(csrf)}">` : '';
  let header = '';
  if (account) {
    const navItems = [];
    if (account.role === 'admin') {
      navItems.push({ href: '/admin', label: 'Administration' });
      navItems.push({ href: '/admin/files', label: 'Fichiers des comptes' });
    }
    navItems.push({ href: '/app', label: 'Discussion' });
    navItems.push({ href: '/app/files', label: 'Ma galerie' });
    const navHtml = navItems
      .map(({ href, label }) =>
        href === current
          ? `<span class="nav-current" aria-current="page">${label}</span>`
          : `<a href="${href}">${label}</a>`,
      )
      .join('');
    header =
      `<header class="bar">` +
      `<span class="who">${escapeHtml(account.displayName || account.username)}</span>` +
      `<nav>${navHtml}` +
      `<form method="post" action="/auth/logout" class="inline">` +
      `<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">` +
      `<button type="submit" class="linklike">Se déconnecter</button>` +
      `</form>${themeMenuHtml()}</nav></header>`;
  } else {
    header =
      `<header class="bar">` +
      `<span class="who">Atelier famille</span>` +
      `<nav>${themeMenuHtml()}</nav></header>`;
  }
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#2563eb">
<title>${escapeHtml(title)} — Atelier famille</title>
${meta}
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" type="image/png" href="/static/icon-192.png">
<script src="/static/theme.js"></script>
<link rel="stylesheet" href="/static/app.css">
<script src="/static/pwa.js" defer></script>
</head>
<body>
${header}
<main${wide ? ' class="wide"' : ''}>
${content}
</main>
</body>
</html>`;
}

function renderLoginPage({ csrf, error = '' }) {
  const errorHtml = error
    ? `<p class="error" role="alert">${escapeHtml(error)}</p>`
    : '';
  return layout({
    title: 'Connexion',
    content: `<h1>Atelier famille</h1>
<p class="lead">Connectez-vous pour discuter avec l'atelier.</p>
${errorHtml}
<form method="post" action="/auth/login" class="card">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<label>Identifiant
<input name="username" autocomplete="username" autocapitalize="none" maxlength="32" required>
</label>
<label>Mot de passe
<input type="password" name="password" autocomplete="current-password" maxlength="256" required>
</label>
<label class="check"><input type="checkbox" name="remember" value="1"> Rester connecté 30 jours</label>
<button type="submit">Se connecter</button>
</form>`,
  });
}

function renderTotpPage({ csrf, error = '' }) {
  const errorHtml = error
    ? `<p class="error" role="alert">${escapeHtml(error)}</p>`
    : '';
  return layout({
    title: 'Vérification',
    content: `<h1>Vérification en deux étapes</h1>
<p class="lead">Saisissez le code à 6 chiffres de votre application d'authentification, ou un code de secours.</p>
${errorHtml}
<form method="post" action="/auth/totp" class="card">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<label>Code
<input name="code" autocomplete="one-time-code" inputmode="text" maxlength="32" required>
</label>
<button type="submit">Valider</button>
</form>
<form method="post" action="/auth/logout" class="inline-form">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<button type="submit" class="linklike">Annuler</button>
</form>`,
  });
}

function renderSetupTotpPage({
  csrf,
  accountName,
  secret,
  otpauth,
  qrDataUri,
  backupCodes = [],
  error = '',
}) {
  const errorHtml = error
    ? `<p class="error" role="alert">${escapeHtml(error)}</p>`
    : '';
  const qrHtml = qrDataUri
    ? `<img class="qr-img" src="${qrDataUri}" alt="QR code de configuration TOTP" width="220" height="220">`
    : '<p class="notice">QR code indisponible : saisissez la clé ci-dessous dans votre application.</p>';
  const codesHtml = backupCodes.length
    ? `<h2>Codes de secours</h2>
<p>Conservez ces 10 codes en lieu sûr. Ils sont affichés une seule fois et chacun ne fonctionne qu'une fois.</p>
<ul class="backup-codes">${backupCodes
        .map((code) => `<li><code>${escapeHtml(code)}</code></li>`)
        .join('')}</ul>`
    : '';
  return layout({
    title: 'Configurer la double authentification',
    content: `<h1>Configurer la double authentification</h1>
<p class="lead">Compte <strong>${escapeHtml(accountName)}</strong>. La double authentification TOTP est obligatoire.</p>
${errorHtml}
<div class="card setup">
<div class="qr" data-otpauth="${escapeHtml(otpauth)}">${qrHtml}</div>
<p>Clé base32 : <code id="totp-secret">${escapeHtml(secret)}</code></p>
<p class="small">Ajoutez ce compte dans votre application d'authentification (Google Authenticator, Aegis, …), puis saisissez le code à 6 chiffres affiché.</p>
</div>
${codesHtml}
<form method="post" action="/setup/totp" class="card">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<label>Code à 6 chiffres
<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>
</label>
<button type="submit">Activer</button>
</form>`,
  });
}

function renderMessagesHtml(messages, emptyText = 'Aucun message.') {
  if (!Array.isArray(messages) || messages.length === 0) {
    return `<p class="empty">${escapeHtml(emptyText)}</p>`;
  }
  return messages
    .map((message) => {
      const role = message.role === 'assistant' ? 'assistant' : 'user';
      const label = role === 'assistant' ? 'Atelier' : 'Vous';
      return `<article class="msg msg-${role}"><div class="msg-bubble"><div class="msg-meta"><span class="role">${label}</span></div><div class="text plain-text">${escapeHtml(
        message.text,
      )}</div></div></article>`;
    })
    .join('\n');
}

function renderThreadsListHtml(threads, currentThreadId) {
  if (!Array.isArray(threads) || threads.length === 0) {
    return '<li class="muted thread-empty">Aucune discussion.</li>';
  }
  return threads
    .map((thread) => {
      const active = thread.id === currentThreadId;
      const label = thread.title || DEFAULT_THREAD_TITLE;
      return `<li class="thread-item${active ? ' active' : ''}" data-thread-id="${escapeHtml(thread.id)}">
<label class="thread-select-label" title="Sélectionner ${escapeHtml(label)}"><input type="checkbox" class="thread-select" data-thread-id="${escapeHtml(thread.id)}" aria-label="Sélectionner ${escapeHtml(label)}"></label>
<button type="button" class="thread-open" data-thread-id="${escapeHtml(thread.id)}"${active ? ' aria-current="true"' : ''}>
<span class="thread-name">${escapeHtml(label)}</span>
<span class="thread-meta">${escapeHtml(thread.lastAt || '')}</span>
</button>
<div class="thread-actions">
<button type="button" class="thread-action thread-rename" data-thread-id="${escapeHtml(thread.id)}" aria-label="Renommer ${escapeHtml(label)}" title="Renommer">${svgIcon('pencil', 16)}</button>
<button type="button" class="thread-action thread-delete" data-thread-id="${escapeHtml(thread.id)}" aria-label="Supprimer ${escapeHtml(label)}" title="Supprimer">${svgIcon('trash', 16)}</button>
</div>
</li>`;
    })
    .join('\n');
}

function renderAppPage({
  account,
  csrf,
  threads = [],
  currentThread = null,
  messages,
  busy,
  accountBusy = false,
  lastError,
  historyUnavailable = false,
  recovering = false,
}) {
  const currentId = currentThread ? currentThread.id : '';
  const currentTitle = currentThread ? currentThread.title || DEFAULT_THREAD_TITLE : 'Nouvelle discussion';
  let statusText = 'Prêt.';
  if (busy) statusText = "L'agent travaille encore…";
  else if (accountBusy) statusText = 'Une réponse est déjà en cours dans une autre discussion.';
  else if (recovering) statusText = "Réponse en attente de l'agent…";
  return layout({
    title: currentTitle,
    csrf,
    account,
    wide: true,
    current: '/app',
    content: `<section id="chat" class="chat-shell" data-state-url="/api/me/state" data-messages-url="/api/me/messages" data-threads-url="/api/me/threads" data-thread-id="${escapeHtml(
      currentId,
    )}" data-csrf="${escapeHtml(csrf)}">
<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
<aside id="threads-panel" class="sidebar" aria-label="Mes discussions">
<div class="sidebar-head">
<h1 class="brand">Atelier</h1>
<button type="button" id="drawer-close" class="icon-btn sidebar-close" aria-label="Fermer les discussions">${svgIcon('close')}</button>
</div>
<button type="button" id="new-thread" class="primary new-thread">${svgIcon('plus')}<span>Nouvelle discussion</span></button>
<p id="threads-status" class="status" role="status"></p>
<p id="threads-error" class="error" role="alert"></p>
<div id="threads-selection" class="threads-selection">
<button type="button" id="threads-select-all" class="ghost">Tout sélectionner</button>
<span id="threads-selected-count" class="selection-count" aria-live="polite">0 sélectionné</span>
<button type="button" id="threads-delete-selected" class="danger" disabled>Supprimer la sélection</button>
<span id="threads-action-status" class="status" role="status"></span>
</div>
<ul id="threads-list" class="threads-list">${renderThreadsListHtml(threads, currentId)}</ul>
</aside>
<div class="chat-main">
<header class="chat-header">
<button type="button" id="drawer-toggle" class="icon-btn drawer-toggle" aria-label="Ouvrir les discussions" aria-controls="threads-panel" aria-expanded="false">${svgIcon('menu')}</button>
<div class="chat-title-wrap">
<h2 id="thread-title" class="thread-title">${escapeHtml(currentTitle)}</h2>
<button type="button" id="rename-thread" class="icon-btn" aria-label="Renommer la discussion" title="Renommer"${currentId ? '' : ' disabled'}>${svgIcon('pencil')}</button>
<button type="button" id="refresh-btn" class="icon-btn" aria-label="Rafraîchir la discussion" title="Rafraîchir"${currentId ? '' : ' disabled'}>${svgIcon('refresh')}</button>
</div>
<span id="status" class="status" role="status">${statusText}</span>
</header>
<form id="rename-form" class="rename-form" hidden>
<label class="sr-only" for="rename-input">Nouveau titre</label>
<input id="rename-input" type="text" maxlength="${MAX_THREAD_TITLE_CHARS}" autocomplete="off">
<button type="submit">Enregistrer</button>
<button type="button" id="rename-cancel" class="ghost">Annuler</button>
</form>
<div id="messages" class="messages" role="log" aria-live="off" tabindex="0">${renderMessagesHtml(
      messages,
      historyUnavailable && !lastError
        ? 'Historique indisponible pour le moment.'
        : 'Aucun message.',
    )}</div>
<div id="live-announcer" class="sr-only" aria-live="polite" aria-atomic="true"></div>
<div id="typing" class="typing" aria-hidden="true" hidden data-phase="sent"><span class="spinner" aria-hidden="true"></span><span class="typing-body"><span id="typing-label">L'atelier travaille…</span><span class="typing-steps" aria-hidden="true"><span class="typing-step"></span><span class="typing-step"></span><span class="typing-step"></span></span></span><span id="typing-elapsed" class="typing-elapsed" aria-hidden="true"></span></div>
<button type="button" id="scroll-bottom" class="scroll-bottom" aria-label="Revenir en bas" title="Revenir en bas" hidden>${svgIcon('down')}</button>
<p id="error" class="error" role="alert">${lastError ? escapeHtml(lastError) : ''}</p>
<form id="chat-form" class="composer">
<ul id="attach-list" class="attach-list" aria-live="polite"></ul>
<div class="composer-box">
<input type="file" id="attach-input" name="attachments" class="sr-only" accept="image/png,image/jpeg,image/webp,image/gif,.txt,.md,.csv" multiple>
<label for="attach-input" class="icon-btn attach-label" title="Joindre un fichier" aria-label="Joindre un fichier">${svgIcon('paperclip')}<span>Joindre</span></label>
<textarea id="text" name="text" maxlength="${MAX_MESSAGE_CHARS}" rows="1" placeholder="Écrivez un message…" aria-label="Écrire un message"></textarea>
<button type="button" id="stop-turn" class="stop-btn" aria-label="Arrêter la réponse de l'atelier" hidden>Arrêter</button>
<button type="submit" class="send-btn" aria-label="Envoyer">${svgIcon('send')}<span class="send-label">Envoyer</span></button>
</div>
</form>
</div>
</section>
<div id="toasts" class="toasts" role="status" aria-live="polite" aria-atomic="false"></div>
<div id="confirm-dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-text" hidden>
<div class="modal-backdrop" data-confirm-cancel></div>
<div class="modal-panel">
<h3 id="confirm-title">Supprimer cette discussion ?</h3>
<p id="confirm-text" class="muted">Cette action est définitive.</p>
<div class="modal-actions">
<button type="button" id="confirm-cancel" class="ghost">Annuler</button>
<button type="button" id="confirm-ok" class="danger">Supprimer</button>
</div>
</div>
</div>
<script src="/static/markdown.js" defer></script>
<script src="/static/app.js" defer></script>`,
  });
}

// --- Dossiers de la galerie (ADR-0096) ------------------------------------

function folderParentPath(rel) {
  const index = rel.lastIndexOf('/');
  return index === -1 ? '' : rel.slice(0, index);
}

function folderBaseName(rel) {
  const index = rel.lastIndexOf('/');
  return index === -1 ? rel : rel.slice(index + 1);
}

function directFolderChildren(folders, parent) {
  return folders
    .filter((rel) => folderParentPath(rel) === parent)
    .sort((a, b) => {
      const nameA = folderBaseName(a);
      const nameB = folderBaseName(b);
      return nameA < nameB ? -1 : nameA > nameB ? 1 : a < b ? -1 : a > b ? 1 : 0;
    });
}

// Compteur recursif d'un dossier, calcule depuis les seuls fichiers listes.
function countListedFilesUnder(files, folder) {
  const prefix = `${folder}/`;
  let count = 0;
  for (const file of files) {
    if (file && typeof file.name === 'string' && file.name.startsWith(prefix)) count += 1;
  }
  return count;
}

function folderCountLabel(count) {
  return `${count} ${count > 1 ? 'fichiers' : 'fichier'}`;
}

function renderFolderItem(folder, files, account, hidden = false) {
  const accountAttr = account ? ` data-account="${escapeHtml(account)}"` : '';
  const pathAttr = escapeHtml(folder);
  const count = folderCountLabel(countListedFilesUnder(files, folder));
  const hiddenAttr = hidden ? ' hidden' : '';
  return `<li class="folder"${accountAttr} data-path="${pathAttr}"${hiddenAttr}><button type="button" class="folder-open"${accountAttr} data-path="${pathAttr}" aria-label="Ouvrir le dossier ${pathAttr}"><span class="folder-icon" aria-hidden="true">📁</span><span class="folder-name">${escapeHtml(
    folderBaseName(folder),
  )}</span><span class="folder-count">${escapeHtml(count)}</span></button><button type="button" class="folder-delete"${accountAttr} data-path="${pathAttr}" aria-label="Supprimer le dossier ${pathAttr}" title="Supprimer le dossier ${pathAttr}">${svgIcon(
    'trash',
    16,
  )}</button></li>`;
}

function renderBreadcrumbNav(attrs, id = '') {
  const idAttr = id ? ` id="${escapeHtml(id)}"` : '';
  return `<nav${idAttr} class="folder-breadcrumb" aria-label="Fil d'Ariane"${attrs} hidden></nav>`;
}

function renderFilesPage({ account, csrf, files = [], folders = [] }) {
  const rootFolders = directFolderChildren(folders, '')
    .map((folder) => renderFolderItem(folder, files, null))
    .join('');
  return layout({
    title: 'Galerie',
    csrf,
    account,
    current: '/app/files',
    content: `<h1>Galerie</h1>
<p class="lead">Fichiers produits pour ${escapeHtml(account.displayName || account.username)}.</p>
<div class="gallery-controls">
<div class="gallery-field">
<label for="gallery-type">Type</label>
<select id="gallery-type">
<option value="all" selected>Tous</option>
<option value="image">Images</option>
<option value="presentation">Présentations</option>
<option value="web">Pages web</option>
</select>
</div>
<div class="gallery-field">
<label for="gallery-sort">Trier</label>
<select id="gallery-sort">
<option value="recent" selected>Plus récents d'abord</option>
<option value="oldest">Plus anciens d'abord</option>
<option value="name-asc">Nom (A→Z)</option>
<option value="name-desc">Nom (Z→A)</option>
<option value="size-desc">Taille (gros → petits)</option>
<option value="size-asc">Taille (petits → gros)</option>
</select>
</div>
</div>
<div class="gallery-selection">
<label><input type="checkbox" id="gallery-select-all"> Tout sélectionner</label>
<span id="gallery-selected-count" class="selection-count" aria-live="polite">0 sélectionné</span>
<button type="button" id="gallery-download-selected" class="primary" disabled>Télécharger la sélection</button>
<button type="button" id="gallery-delete-selected" class="danger" disabled>Supprimer la sélection</button>
<span id="gallery-action-status" class="status" role="status"></span>
</div>
<section id="gallery" class="gallery" data-files-url="/api/me/files" data-download-url="/api/me/files/download">
${renderBreadcrumbNav('', 'gallery-breadcrumb')}
<ul id="gallery-folders" class="folders">${rootFolders}</ul>
<p id="gallery-status" class="status" role="status">Chargement…</p>
<p id="gallery-error" class="error" role="alert"></p>
<ul id="gallery-list" class="files"></ul>
</section>
<div id="gallery-delete-dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="gallery-delete-title" aria-describedby="gallery-delete-text" hidden>
<div id="gallery-delete-backdrop" class="modal-backdrop"></div>
<div class="modal-panel">
<h3 id="gallery-delete-title">Supprimer des fichiers ?</h3>
<p id="gallery-delete-text" class="muted modal-text"></p>
<div class="modal-actions">
<button type="button" id="gallery-delete-cancel" class="ghost">Annuler</button>
<button type="button" id="gallery-delete-confirm" class="danger">Supprimer</button>
</div>
</div>
</div>
<div id="gallery-folder-delete-dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="gallery-folder-delete-title" aria-describedby="gallery-folder-delete-text" hidden>
<div id="gallery-folder-delete-backdrop" class="modal-backdrop"></div>
<div class="modal-panel">
<h3 id="gallery-folder-delete-title">Supprimer le dossier ?</h3>
<p id="gallery-folder-delete-text" class="muted modal-text"></p>
<div class="modal-actions">
<button type="button" id="gallery-folder-delete-cancel" class="ghost">Annuler</button>
<button type="button" id="gallery-folder-delete-confirm" class="danger">Supprimer</button>
</div>
</div>
</div>
<div id="viewer-dialog" class="modal viewer" role="dialog" aria-modal="true" aria-labelledby="viewer-title" hidden>
<div id="viewer-backdrop" class="modal-backdrop" data-viewer-close></div>
<div class="modal-panel viewer-panel" role="document">
<header class="viewer-header">
<h3 id="viewer-title" class="viewer-title"></h3>
<button type="button" id="viewer-close" class="icon-btn viewer-close" aria-label="Fermer l'aperçu">${svgIcon('close')}</button>
</header>
<div id="viewer-body" class="viewer-body"></div>
<footer class="viewer-footer">
<p id="viewer-meta" class="viewer-meta"></p>
<p id="viewer-position" class="viewer-position" aria-live="polite"></p>
<div class="viewer-actions">
<button type="button" id="viewer-prev" class="ghost">Précédent</button>
<button type="button" id="viewer-next" class="ghost">Suivant</button>
<a id="viewer-download" class="primary viewer-download" href="#" download>Télécharger</a>
</div>
</footer>
</div>
</div>
<script src="/static/app.js" defer></script>`,
  });
}

function formatFileSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function rasterImageType(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return '';
}

function fileIconGlyph(name) {
  const lower = String(name || '').toLowerCase();
  if (rasterImageType(lower)) return '🖼';
  if (lower.endsWith('.svg')) return '◆';
  if (lower.endsWith('.html')) return '🌐';
  if (lower.endsWith('.pptx')) return '📊';
  return '📄';
}

function logicalFileType(name) {
  const lower = String(name || '').toLowerCase();
  const raster = rasterImageType(lower);
  if (raster) return raster;
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.html')) return 'text/html';
  if (lower.endsWith('.pptx')) {
    return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  }
  return 'application/octet-stream';
}

function downloadFileSpec(name) {
  const raster = rasterImageType(name);
  if (raster) return { contentType: raster, disposition: 'inline' };
  return { contentType: 'application/octet-stream', disposition: 'attachment' };
}

// Repli ASCII sur pour l'en-tete Content-Disposition (les noms Unicode sont
// transmis en plus via filename*=UTF-8'').
function asciiFilenameFallback(name) {
  const fallback = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .trim();
  return fallback || 'fichier';
}

function encodeRfc5987(value) {
  return encodeURIComponent(String(value)).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function contentDisposition(disposition, name) {
  return `${disposition}; filename="${asciiFilenameFallback(name)}"; filename*=UTF-8''${encodeRfc5987(
    name,
  )}`;
}

// Encode un chemin relatif segment par segment : les `/` restent separators,
// chaque segment est encode (espaces, accents). Utilise pour les URLs de
// telechargement/apercu des cartes admin (le client fait de meme).
function encodeFilePath(name) {
  return String(name)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

// --- Archive ZIP en flux (methode store, sans dependance) ------------------

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_DESCRIPTOR_SIG = 0x08074b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
// bit 3 (data descriptor) + bit 11 (noms UTF-8)
const ZIP_FLAGS = 0x0808;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc, chunk) {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < chunk.length; i += 1) {
    c = CRC32_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function zipDosDateTime(mtime) {
  const date = mtime instanceof Date && Number.isFinite(mtime.getTime()) ? mtime : new Date(0);
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { date: dosDate & 0xffff, time: dosTime & 0xffff };
}

// Defense en profondeur sur le nom d'entree ZIP : ni separateur inverse, ni
// deux-points (prefixe de lecteur Windows, « C:x »), ni segment vide/./..,
// ni NUL, ni chemin absolu.
function isSafeZipEntryName(name) {
  if (typeof name !== 'string' || name.length === 0) return false;
  if (name.includes('\u0000') || name.includes('\\') || name.includes(':')) return false;
  if (name.startsWith('/')) return false;
  const parts = name.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return false;
  }
  return true;
}

// Ecriture avec back-pressure : attend 'drain' quand write() renvoie false.
function writeZipChunk(res, chunk) {
  if (res.destroyed || res.writableEnded) {
    return Promise.reject(new Error('reponse fermee'));
  }
  if (res.write(chunk)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      res.removeListener('drain', onDrain);
      res.removeListener('close', onClose);
      res.removeListener('error', onError);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error('reponse fermee'));
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
  });
}

function renderAdminFilesPage({ account, csrf, groups }) {
  const sections = groups
    .map(({ item, files, folders = [] }) => {
      const accountId = escapeHtml(item.username);
      const rows = files.length
        ? files
            .map((file) => {
              const href = `/api/admin/files/${encodeURIComponent(item.username)}/${encodeFilePath(file.name)}`;
              const name = escapeHtml(file.name);
              const preview = rasterImageType(file.name)
                ? `<img class="file-preview" src="${escapeHtml(href)}" alt="Aperçu de ${escapeHtml(
                    file.name,
                  )}" title="Aperçu de ${escapeHtml(file.name)}" loading="lazy">`
                : '';
              const hiddenAttr = file.name.includes('/') ? ' hidden' : '';
              return `<li class="file" data-account="${accountId}" data-name="${name}" data-size="${escapeHtml(
                String(file.size),
              )}" data-modified="${escapeHtml(file.modified)}"${hiddenAttr}><div class="file-head"><span class="file-icon" aria-hidden="true">${escapeHtml(
                fileIconGlyph(file.name),
              )}</span><a class="file-name" href="${escapeHtml(href)}" download="${name}">${name}</a></div><label class="file-select-label"><input type="checkbox" class="file-select" aria-label="Sélectionner ${name}" data-account="${accountId}" data-name="${name}"></label><div class="file-meta">${escapeHtml(
                formatFileSize(file.size),
              )} · ${escapeHtml(file.modified)} · ${escapeHtml(
                file.type,
              )}</div>${preview}<div class="file-actions"><button type="button" class="file-delete" aria-label="Supprimer ${name}" title="Supprimer ${name}" data-account="${accountId}" data-name="${name}">${svgIcon(
                'trash',
                16,
              )}</button></div></li>`;
            })
            .join('')
        : '';
      const folderRows = folders
        .map((folder) => renderFolderItem(folder, files, item.username, folderParentPath(folder) !== ''))
        .join('');
      const emptyClass = files.length ? ' hidden' : '';
      return `<section class="card admin-files-account" data-account="${accountId}"><h2>${escapeHtml(
        item.displayName || item.username,
      )} <span class="muted">(${accountId})</span></h2>${renderBreadcrumbNav(
        ` data-account="${accountId}"`,
      )}<ul class="folders" data-account="${accountId}">${folderRows}</ul><ul class="files" data-account="${accountId}">${rows}<li class="muted admin-files-empty" data-empty="empty"${emptyClass}>Aucun fichier listé dans ce dossier.</li></ul><p class="muted admin-files-empty" data-empty="filtered" hidden>Aucun fichier pour ce filtre.</p></section>`;
    })
    .join('\n');
  return layout({
    title: 'Fichiers',
    csrf,
    account,
    current: '/admin/files',
    content: `<h1>Fichiers des comptes</h1>
<p><a href="/admin">Retour à l'administration</a></p>
<div class="gallery-controls admin-files-controls">
<div class="gallery-field">
<label for="admin-files-type">Type</label>
<select id="admin-files-type">
<option value="all" selected>Tous</option>
<option value="image">Images</option>
<option value="presentation">Présentations</option>
<option value="web">Pages web</option>
</select>
</div>
<div class="gallery-field">
<label for="admin-files-sort">Trier</label>
<select id="admin-files-sort">
<option value="recent" selected>Plus récents d'abord</option>
<option value="oldest">Plus anciens d'abord</option>
<option value="name-asc">Nom (A→Z)</option>
<option value="name-desc">Nom (Z→A)</option>
<option value="size-desc">Taille (gros → petits)</option>
<option value="size-asc">Taille (petits → gros)</option>
</select>
</div>
</div>
<div class="gallery-selection admin-files-selection">
<label><input type="checkbox" id="admin-files-select-all"> Tout sélectionner</label>
<span id="admin-files-selected-count" class="selection-count" aria-live="polite">0 sélectionné</span>
<button type="button" id="admin-files-download-selected" class="primary" disabled>Télécharger la sélection</button>
<button type="button" id="admin-files-delete-selected" class="danger" disabled>Supprimer la sélection</button>
<span id="admin-files-action-status" class="status" role="status"></span>
</div>
<p id="admin-files-status" class="status" role="status"></p>
<p id="admin-files-error" class="error" role="alert"></p>
<div id="admin-files" class="admin-files" data-delete-url="/api/admin/files/delete" data-download-url="/api/admin/files/download">
${sections || '<p class="muted">Aucun compte.</p>'}
</div>
<div id="admin-files-delete-dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="admin-files-delete-title" aria-describedby="admin-files-delete-text" hidden>
<div id="admin-files-delete-backdrop" class="modal-backdrop"></div>
<div class="modal-panel">
<h3 id="admin-files-delete-title">Supprimer des fichiers ?</h3>
<p id="admin-files-delete-text" class="muted modal-text"></p>
<div class="modal-actions">
<button type="button" id="admin-files-delete-cancel" class="ghost">Annuler</button>
<button type="button" id="admin-files-delete-confirm" class="danger">Supprimer</button>
</div>
</div>
</div>
<div id="admin-files-folder-delete-dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="admin-files-folder-delete-title" aria-describedby="admin-files-folder-delete-text" hidden>
<div id="admin-files-folder-delete-backdrop" class="modal-backdrop"></div>
<div class="modal-panel">
<h3 id="admin-files-folder-delete-title">Supprimer le dossier ?</h3>
<p id="admin-files-folder-delete-text" class="muted modal-text"></p>
<div class="modal-actions">
<button type="button" id="admin-files-folder-delete-cancel" class="ghost">Annuler</button>
<button type="button" id="admin-files-folder-delete-confirm" class="danger">Supprimer</button>
</div>
</div>
</div>
<script src="/static/app.js" defer></script>`,
  });
}

function formatUsageNumber(value) {
  return String(nonNegativeCount(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

// Format court pour l'axe Y du graphique : 0, 950, 1,5 k, 12 k, 3,2 M.
export function formatCompactTokens(value) {
  const n = nonNegativeCount(value);
  if (n < 1000) return String(n);
  const trim = (v) => {
    const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
    const [whole, frac] = v.toFixed(digits).split('.');
    const trimmed = frac ? frac.replace(/0+$/, '') : '';
    return trimmed ? `${whole},${trimmed}` : whole;
  };
  if (n < 1000000) return `${trim(n / 1000)} k`;
  return `${trim(n / 1000000)} M`;
}

function usageChartAxisMax(max) {
  // Echelle minimale 4 et pas entiers : les 5 libelles (0..max) sont
  // strictement croissants et alignes sur les lignes de grille.
  const min = 4;
  if (!(max > min)) return min;
  const exp = Math.floor(Math.log10(max));
  const base = 10 ** exp;
  const frac = max / base;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  let axis = nice * base;
  if (axis < min) axis = min;
  const step = axis / 4;
  if (!Number.isInteger(step)) axis = Math.ceil(step) * 4;
  return axis;
}

function formatDayShort(dateKey) {
  const parts = String(dateKey || '').split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}` : String(dateKey || '');
}

function formatDayFull(dateKey) {
  const parts = String(dateKey || '').split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : String(dateKey || '');
}

function roundChart(value) {
  return Math.round(value * 100) / 100;
}

// Rendu SVG serveur du graphique d'evolution (aucune lib, aucun JS) :
// barres empilees par jour (30 colonnes) et par compte, legende texte,
// tableau textuel repliable, titres accessibles. Tout nom est echappe.
export function renderAdminUsageChart(series) {
  if (!series || typeof series !== 'object') return '';
  if (!series.available || !series.series) {
    return `<figure class="admin-usage-chart">
<figcaption>Évolution des tokens sur 30 jours</figcaption>
<p class="muted" role="status">Évolution indisponible (lecture des messages OpenCode incomplète ou en erreur).</p>
</figure>`;
  }
  const data = series.series;
  const days = Array.isArray(data.days) ? data.days : [];
  const accounts = (Array.isArray(data.accounts) ? data.accounts : []).filter(
    (name) =>
      typeof name === 'string' &&
      data.accountTotals &&
      nonNegativeCount(data.accountTotals[name]) > 0,
  );
  const accountStyles = accounts.map((username, index) => {
    const color = (index % USAGE_CHART_COLORS) + 1;
    const cycle = Math.floor(index / USAGE_CHART_COLORS);
    const patternKind = cycle === 0 ? 0 : ((cycle - 1) % USAGE_CHART_PATTERNS.length) + 1;
    return { username, index, color, patternKind };
  });
  const usedPatternKinds = [
    ...new Set(accountStyles.map((style) => style.patternKind).filter((kind) => kind > 0)),
  ].sort((a, b) => a - b);
  const range = days.length
    ? `${formatDayFull(days[0].date)} – ${formatDayFull(days[days.length - 1].date)}`
    : '';
  const caption = `Évolution des tokens par jour et par compte — 30 derniers jours (${escapeHtml(range)})`;
  if (!(data.total > 0)) {
    return `<figure class="admin-usage-chart">
<figcaption>${caption}</figcaption>
<p class="muted" role="status">Aucune consommation de tokens sur les 30 derniers jours.</p>
</figure>`;
  }
  const width = 380;
  const height = 250;
  const left = 44;
  const right = 6;
  const top = 10;
  const bottom = 34;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const baseY = top + plotH;
  const column = days.length > 0 ? plotW / days.length : plotW;
  const barW = Math.max(2, column * 0.68);
  const axisMax = usageChartAxisMax(data.maxDay || 0);
  const ratio = axisMax > 0 ? plotH / axisMax : 0;
  const gridParts = [];
  for (let step = 0; step <= 4; step += 1) {
    const tick = Math.round((axisMax * step) / 4);
    const y = roundChart(baseY - tick * ratio);
    gridParts.push(
      `<line class="usage-chart-grid" x1="${left}" y1="${y}" x2="${left + plotW}" y2="${y}"></line>`,
    );
    gridParts.push(
      `<text class="usage-chart-y-label" x="${left - 5}" y="${y}" text-anchor="end" dy="3">${escapeHtml(formatCompactTokens(tick))}</text>`,
    );
  }
  const defs = usedPatternKinds.length
    ? `<defs>${usedPatternKinds
        .map(
          (kind) =>
            `<pattern id="usage-chart-p-${kind}" patternUnits="userSpaceOnUse" width="6" height="6">${USAGE_CHART_PATTERNS[kind - 1]}</pattern>`,
        )
        .join('')}</defs>`
    : '';
  const columnParts = days.map((day, dayIndex) => {
    const x = roundChart(left + dayIndex * column + (column - barW) / 2);
    const segments = [];
    let cumulativePx = 0;
    accountStyles.forEach((style) => {
      const username = style.username;
      const value = day && day.byAccount ? nonNegativeCount(day.byAccount[username]) : 0;
      if (value <= 0) return;
      // Plancher 0,4 px (même règle que le client) : un petit compte positif
      // reste visible même avec un maxDay très grand (sinon height="0").
      // Empilement sur les HAUTEURS RENDUES (plancher inclus) : le haut vaut
      // baseY - cumulPx - h, donc le bas d'un segment du dessus touche
      // exactement le haut du segment du dessous ; le cumul des données n'est
      // pas modifié.
      const h = roundChart(Math.max(0.4, value * ratio));
      const y = roundChart(baseY - cumulativePx - h);
      const color = `chart-c${style.color}`;
      const patternAttr = style.patternKind
        ? ` data-pattern="usage-chart-p-${style.patternKind}"`
        : '';
      const title = `${formatDayFull(day.date)} · ${username} : ${formatUsageNumber(value)} tokens`;
      segments.push(
        `<rect class="usage-chart-seg ${color}" data-account="${escapeHtml(username)}" data-date="${escapeHtml(day.date)}"${patternAttr} x="${x}" y="${y}" width="${roundChart(barW)}" height="${h}"><title>${escapeHtml(title)}</title></rect>`,
      );
      if (style.patternKind) {
        segments.push(
          `<rect class="usage-chart-hatch-overlay" data-account="${escapeHtml(username)}" data-date="${escapeHtml(day.date)}" data-pattern="usage-chart-p-${style.patternKind}" x="${x}" y="${y}" width="${roundChart(barW)}" height="${h}" fill="url(#usage-chart-p-${style.patternKind})"></rect>`,
        );
      }
      cumulativePx = roundChart(cumulativePx + h);
    });
    return `<g class="usage-chart-day" data-date="${escapeHtml(day.date)}">${segments.join('')}</g>`;
  });
  const xIndexes = new Set();
  for (let index = 0; index < days.length; index += 5) xIndexes.add(index);
  if (days.length > 0) xIndexes.add(days.length - 1);
  const xLabels = [...xIndexes]
    .sort((a, b) => a - b)
    .map((index) => {
      const x = roundChart(left + index * column + column / 2);
      return `<text class="usage-chart-x-label" x="${x}" y="${baseY + 15}" text-anchor="middle">${escapeHtml(formatDayShort(days[index].date))}</text>`;
    })
    .join('');
  const svgTitle = `Évolution des tokens par jour et par compte du ${range}`;
  const svgDesc = `Barres empilées par jour sur 30 jours, une couleur par compte${usedPatternKinds.length ? ' et un motif au-delà de huit comptes' : ''} (${accounts.join(', ') || 'aucun'}). Total ${formatUsageNumber(data.total)} tokens, maximum journalier ${formatUsageNumber(data.maxDay)} tokens.`;
  const svg = `<svg class="admin-usage-svg" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="usage-chart-title usage-chart-desc">
<title id="usage-chart-title">${escapeHtml(svgTitle)}</title>
<desc id="usage-chart-desc">${escapeHtml(svgDesc)}</desc>
${defs}
${gridParts.join('\n')}
<line class="usage-chart-axis" x1="${left}" y1="${top}" x2="${left}" y2="${baseY}"></line>
<line class="usage-chart-axis" x1="${left}" y1="${baseY}" x2="${left + plotW}" y2="${baseY}"></line>
${columnParts.join('\n')}
${xLabels}
</svg>`;
  const legend = accountStyles.length
    ? `<ul class="admin-chart-legend">${accountStyles
        .map((style) => {
          const color = `chart-c${style.color}`;
          const total = data.accountTotals ? data.accountTotals[style.username] : 0;
          const swatch = style.patternKind
            ? `<span class="admin-chart-swatch admin-chart-swatch-pattern ${color}" aria-hidden="true"><svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><defs><pattern id="usage-chart-legend-p-${style.index}" patternUnits="userSpaceOnUse" width="6" height="6">${USAGE_CHART_PATTERNS[style.patternKind - 1]}</pattern></defs><rect width="10" height="10" fill="url(#usage-chart-legend-p-${style.index})"></rect></svg></span>`
            : `<span class="admin-chart-swatch ${color}" aria-hidden="true"></span>`;
          const patternAttr = style.patternKind
            ? ` data-pattern="usage-chart-p-${style.patternKind}"`
            : '';
          return `<li data-account="${escapeHtml(style.username)}"${patternAttr}>${swatch}<span>${escapeHtml(style.username)} <span class="muted">(${formatUsageNumber(total)} tokens)</span></span></li>`;
        })
        .join('')}</ul>`
    : '';
  const headerCells = `<th scope="col" role="columnheader">Date</th>${accounts
    .map((username) => `<th scope="col" role="columnheader">${escapeHtml(username)}</th>`)
    .join('')}<th scope="col" role="columnheader">Total</th>`;
  const dataRows = days
    .map((day) => {
      const cells = accounts
        .map(
          (username) =>
            `<td role="cell" data-label="${escapeHtml(username)}">${formatUsageNumber(day.byAccount ? day.byAccount[username] : 0)}</td>`,
        )
        .join('');
      return `<tr role="row"><th scope="row" role="rowheader" data-label="Date">${escapeHtml(formatDayFull(day.date))}</th>${cells}<td role="cell" data-label="Total">${formatUsageNumber(day.total)}</td></tr>`;
    })
    .join('\n');
  const details = `<details class="admin-chart-data"><summary>Voir les données du graphique (tableau)</summary><div class="table-wrap admin-table-wrap"><table class="admin-table admin-chart-table" role="table" aria-label="Données du graphique d'évolution des tokens">
<thead role="rowgroup"><tr role="row">${headerCells}</tr></thead>
<tbody role="rowgroup">${dataRows}</tbody>
</table></div></details>`;
  // Serie embarquee pour l'enrichissement client (ADR-0098) : bloc JSON non
  // execute, inoffensif, le SVG serveur ci-dessus reste le repli sans JS.
  const chartDays = days.map((day) => {
    const byAccount = {};
    accountStyles.forEach((style) => {
      Object.defineProperty(byAccount, style.username, {
        value: nonNegativeCount(day && day.byAccount ? day.byAccount[style.username] : 0),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    });
    return {
      date: day && typeof day.date === 'string' ? day.date : '',
      total: nonNegativeCount(day && day.total),
      byAccount,
    };
  });
  const chartAccounts = accountStyles.map((style) => ({
    name: style.username,
    color: style.color,
    pattern: style.patternKind,
    total: nonNegativeCount(data.accountTotals ? data.accountTotals[style.username] : 0),
  }));
  const chartPayload = escapeJsonForScript({
    days: chartDays,
    accounts: chartAccounts,
    total: nonNegativeCount(data.total),
    maxDay: nonNegativeCount(data.maxDay),
  });
  const chartJson = `<script type="application/json" id="admin-usage-chart-data">${chartPayload}</script>`;
  return `<figure class="admin-usage-chart">
<figcaption>${caption}</figcaption>
${svg}
${legend}
${chartJson}
${details}
</figure>`;
}

function renderAdminUsageSection(usage, series = null) {
  // `usage` absent (rendus d'erreur des POST admin, qui n'appellent pas
  // fetchOpencodeUsage) : aucune section, pas de faux diagnostic de panne.
  if (!usage || typeof usage !== 'object') return '';
  const summaryLine = `<summary><h2 id="admin-usage-title" class="admin-section-title">Usage par compte</h2><span class="admin-section-badge">30 jours</span></summary>`;
  const chartHtml = renderAdminUsageChart(series);
  if (!usage.available || !usage.summary) {
    return `<details class="admin-section">
${summaryLine}
<section class="admin-usage" aria-labelledby="admin-usage-title">
<p class="muted" role="status">Usage OpenCode indisponible (serveur injoignable ou réponse invalide).</p>
${chartHtml}
</section>
</details>`;
  }
  const summary = usage.summary;
  const usernameList = Object.keys(summary.accounts).sort((a, b) => a.localeCompare(b));
  const rows = usernameList
    .map((username) => {
      const entry = summary.accounts[username];
      const u = escapeHtml(username);
      const t = entry.tokens;
      return `<tr class="admin-usage-row" data-account="${u}" role="row">
<th scope="row" role="rowheader" data-label="Compte">${u}</th>
<td role="cell" data-label="Sessions">${formatUsageNumber(entry.sessions)}</td>
<td role="cell" data-label="Entrée">${formatUsageNumber(t.input)}</td>
<td role="cell" data-label="Sortie">${formatUsageNumber(t.output)}</td>
<td role="cell" data-label="Raisonnement">${formatUsageNumber(t.reasoning)}</td>
<td role="cell" data-label="Cache lu">${formatUsageNumber(t.cacheRead)}</td>
<td role="cell" data-label="Cache écrit">${formatUsageNumber(t.cacheWrite)}</td>
<td role="cell" data-label="Total">${formatUsageNumber(entry.total)}</td>
</tr>`;
    })
    .join('\n');
  const t = summary.total.tokens;
  const totalRow = `<tr class="admin-usage-total" role="row">
<th scope="row" role="rowheader" data-label="Compte">Total</th>
<td role="cell" data-label="Sessions">${formatUsageNumber(summary.total.sessions)}</td>
<td role="cell" data-label="Entrée">${formatUsageNumber(t.input)}</td>
<td role="cell" data-label="Sortie">${formatUsageNumber(t.output)}</td>
<td role="cell" data-label="Raisonnement">${formatUsageNumber(t.reasoning)}</td>
<td role="cell" data-label="Cache lu">${formatUsageNumber(t.cacheRead)}</td>
<td role="cell" data-label="Cache écrit">${formatUsageNumber(t.cacheWrite)}</td>
<td role="cell" data-label="Total">${formatUsageNumber(summary.total.total)}</td>
</tr>`;
  return `<details class="admin-section">
${summaryLine}
<section class="admin-usage" aria-labelledby="admin-usage-title">
<p class="muted">Sessions OpenCode et tokens consommés, cumulés depuis la création de chaque session (fils visibles et masqués).</p>
<div class="table-wrap admin-table-wrap"><table class="admin-table" role="table">
<caption class="muted">Compteurs de tokens déclarés par l'API OpenCode, aucun contenu de message.</caption>
<thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Compte</th><th scope="col" role="columnheader">Sessions</th><th scope="col" role="columnheader">Entrée</th><th scope="col" role="columnheader">Sortie</th><th scope="col" role="columnheader">Raisonnement</th><th scope="col" role="columnheader">Cache lu</th><th scope="col" role="columnheader">Cache écrit</th><th scope="col" role="columnheader">Total</th></tr></thead>
<tbody role="rowgroup">${rows}</tbody>
<tfoot role="rowgroup">${totalRow}</tfoot>
</table></div>
${chartHtml}
</section>
</details>`;
}

function renderAdminPage({ account, csrf, accounts, notice = '', error = '', usage = null, series = null }) {
  const list = Object.values(accounts).sort((a, b) => a.username.localeCompare(b.username));
  const rows = list
    .map((item) => {
      const u = escapeHtml(item.username);
      const mfa = item.totp && item.totp.confirmed ? 'inscrit' : 'non inscrit';
      const state = item.active ? 'actif' : 'désactivé';
      const threadCount = Array.isArray(item.threads) ? item.threads.length : 0;
      return `<tr role="row">
<td role="cell" data-label="Compte"><strong>${u}</strong><br><span class="muted">${escapeHtml(item.displayName || '')}</span></td>
<td role="cell" data-label="Rôle">${escapeHtml(item.role)}</td>
<td role="cell" data-label="État">${state}</td>
<td role="cell" data-label="MFA">TOTP ${mfa}</td>
<td role="cell" data-label="Discussions">${threadCount}</td>
<td class="actions" data-label="Actions" role="cell">
<form method="post" action="/admin/accounts/${u}/reset-password" class="action">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<input type="password" name="password" minlength="${MIN_MEMBER_PASSWORD}" maxlength="${MAX_PASSWORD_CHARS}" placeholder="Nouveau mot de passe (12+)" required aria-label="Nouveau mot de passe pour ${u}">
<button type="submit" class="ghost">Réinitialiser mot de passe</button>
</form>
<form method="post" action="/admin/accounts/${u}/reset-mfa" class="action">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<button type="submit" class="ghost">Réinitialiser MFA</button>
</form>
<form method="post" action="/admin/accounts/${u}/new-session" class="action">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<button type="submit" class="ghost">Nouvelle session OpenCode</button>
</form>
<form method="post" action="/admin/accounts/${u}/${item.active ? 'disable' : 'enable'}" class="action">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<button type="submit"${item.active ? ' class="danger"' : ' class="primary"'}>${item.active ? 'Désactiver' : 'Réactiver'}</button>
</form>
<a href="/admin/sessions/${u}">Lire les discussions</a>
</td>
</tr>`;
    })
    .join('\n');
  const noticeHtml = notice
    ? `<p class="notice" role="status">${escapeHtml(notice)}</p>`
    : '';
  const errorHtml = error
    ? `<p class="error" role="alert">${escapeHtml(error)}</p>`
    : '';
  const usageHtml = renderAdminUsageSection(usage, series);
  const accountCount = list.length;
  return layout({
    title: 'Administration',
    csrf,
    account,
    current: '/admin',
    content: `<h1>Administration</h1>
${noticeHtml}
${errorHtml}
<p class="admin-sessions-link"><a href="/admin/sessions">Voir les sessions OpenCode</a></p>
<details class="admin-section">
<summary><h2 class="admin-section-title">Gestion des comptes</h2><span class="admin-section-badge">${accountCount} compte${accountCount === 1 ? '' : 's'}</span></summary>
<div class="admin-section-body">
<div class="table-wrap admin-table-wrap"><table class="admin-table" role="table">
<caption class="muted">Comptes du portail familial et actions d'administration.</caption>
<thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Compte</th><th scope="col" role="columnheader">Rôle</th><th scope="col" role="columnheader">État</th><th scope="col" role="columnheader">MFA</th><th scope="col" role="columnheader">Discussions</th><th scope="col" role="columnheader">Actions</th></tr></thead>
<tbody role="rowgroup">${rows}</tbody>
</table></div>
</div>
</details>
${usageHtml}
<details class="admin-section">
<summary><h2 class="admin-section-title">Créer un compte membre</h2><span class="admin-section-badge">Accès membre</span></summary>
<div class="admin-section-body">
<form method="post" action="/admin/accounts" class="card">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<label>Identifiant (a-z, 0-9, _ et -, 2 à 32 caractères)
<input name="username" autocapitalize="none" maxlength="32" required>
</label>
<label>Nom d'affichage
<input name="displayName" maxlength="${MAX_DISPLAY_NAME_CHARS}" required>
</label>
<label>Mot de passe initial (12 caractères minimum)
<input type="password" name="password" minlength="${MIN_MEMBER_PASSWORD}" maxlength="${MAX_PASSWORD_CHARS}" required>
</label>
<button type="submit">Créer le compte</button>
</form>
</div>
</details>
<script src="/static/app.js" defer></script>`,
  });
}

function renderAdminSessionsPage({ account, csrf, accounts }) {
  const list = Object.values(accounts).sort((a, b) => a.username.localeCompare(b.username));
  const sections = list
    .map((item) => {
      const u = escapeHtml(item.username);
      const threads = Array.isArray(item.threads) ? item.threads : [];
      const threadRows = threads.length
        ? threads
            .map((thread) => {
              const title = escapeHtml(thread.title || DEFAULT_THREAD_TITLE);
              const href = `/admin/sessions/${u}/${encodeURIComponent(thread.id)}`;
              return `<li class="thread-admin-item"><a href="${escapeHtml(href)}">${title}</a> <span class="muted">créée ${escapeHtml(
                thread.createdAt || '',
              )} · activité ${escapeHtml(thread.lastAt || '')}</span></li>`;
            })
            .join('')
        : '<li class="muted">Aucune discussion.</li>';
      return `<section class="card"><h2>${escapeHtml(item.displayName || item.username)} <span class="muted">(${u})</span></h2>
<p class="muted">${escapeHtml(item.role)} · ${threads.length} discussion(s)</p>
<ul class="threads-list">${threadRows}</ul>
<p><a href="/admin/sessions/${u}">Voir les discussions de ${u}</a></p></section>`;
    })
    .join('\n');
  return layout({
    title: 'Sessions',
    csrf,
    account,
    current: '',
    content: `<h1>Sessions et discussions</h1>
<p><a href="/admin">Retour à l'administration</a></p>
${sections || '<p class="muted">Aucun compte.</p>'}`,
  });
}

function renderAdminAccountThreadsPage({ account, csrf, target, threads, error = '' }) {
  const errorHtml = error
    ? `<p class="error" role="alert">${escapeHtml(error)}</p>`
    : '';
  const rows = threads.length
    ? threads
        .map((thread) => {
          const title = escapeHtml(thread.title || DEFAULT_THREAD_TITLE);
          const href = `/admin/sessions/${encodeURIComponent(target.username)}/${encodeURIComponent(thread.id)}`;
          const session = thread.opencodeSessionId
            ? ''
            : ' <span class="muted">(sans session OpenCode)</span>';
          return `<li class="thread-admin-item"><a href="${escapeHtml(href)}">${title}</a>${session}<br><span class="muted">créée ${escapeHtml(
            thread.createdAt || '',
          )} · activité ${escapeHtml(thread.lastAt || '')}</span></li>`;
        })
        .join('')
    : '<li class="muted">Aucune discussion.</li>';
  return layout({
    title: `Discussions de ${target.username}`,
    csrf,
    account,
    current: '',
    content: `<h1>Discussions de ${escapeHtml(target.username)}</h1>
<p>Nom : ${escapeHtml(target.displayName || target.username)}</p>
<p><a href="/admin/sessions">Retour aux sessions</a> · <a href="/admin">Retour à l'administration</a></p>
${errorHtml}
<ul class="threads-list">${rows}</ul>`,
  });
}

function renderAdminThreadDetailPage({
  account,
  csrf,
  target,
  thread,
  messages,
  error = '',
}) {
  const errorHtml = error
    ? `<p class="error" role="alert">${escapeHtml(error)}</p>`
    : '';
  return layout({
    title: `Discussion de ${target.username}`,
    csrf,
    account,
    current: '',
    content: `<h1>${escapeHtml(thread.title || DEFAULT_THREAD_TITLE)}</h1>
<p class="admin-thread-meta">Compte : ${escapeHtml(target.username)} · créée ${
      thread.createdAt
        ? `<time datetime="${escapeHtml(String(thread.createdAt))}">${escapeHtml(String(thread.createdAt))}</time>`
        : ''
    } · activité ${
      thread.lastAt
        ? `<time datetime="${escapeHtml(String(thread.lastAt))}">${escapeHtml(String(thread.lastAt))}</time>`
        : ''
    }</p>
<p><a href="/admin/sessions/${encodeURIComponent(target.username)}">Retour aux discussions de ${escapeHtml(
      target.username,
    )}</a> · <a href="/admin/sessions">Retour aux sessions</a></p>
<p class="muted">Lecture seule.</p>
${errorHtml}
<section class="messages admin-thread-messages" id="admin-thread-messages">${renderMessagesHtml(messages)}</section>`,
  });
}

function renderStatusPage({ account = null, csrf = '', title, message, current = '' }) {
  return layout({
    title,
    csrf,
    account,
    current,
    content: `<h1>${escapeHtml(title)}</h1><p class="error" role="alert">${escapeHtml(message)}</p>`,
  });
}

// --- Cookies / requetes ---------------------------------------------------

function cookieString(name, value, options = {}) {
  const parts = [`${name}=${value}`, 'Path=/', 'SameSite=Lax'];
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  return parts.join('; ');
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = Object.create(null);
  if (typeof header !== 'string' || header.length === 0) return out;
  for (const chunk of header.split(';')) {
    const index = chunk.indexOf('=');
    if (index === -1) continue;
    const name = chunk.slice(0, index).trim();
    if (!name || Object.prototype.hasOwnProperty.call(out, name)) continue;
    out[name] = chunk.slice(index + 1).trim();
  }
  return out;
}

function appendSetCookie(res, value) {
  const previous = res.getHeader('Set-Cookie');
  if (!previous) res.setHeader('Set-Cookie', [value]);
  else if (Array.isArray(previous)) res.setHeader('Set-Cookie', [...previous, value]);
  else res.setHeader('Set-Cookie', [String(previous), value]);
}

function sendResponse(res, status, { headers = {}, body = '' } = {}) {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function sendHtml(res, status, html, extraHeaders = {}) {
  sendResponse(res, status, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...extraHeaders },
    body: html,
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  sendResponse(res, status, {
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
    body: JSON.stringify(data),
  });
}

function sendText(res, status, text) {
  sendResponse(res, status, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    body: text,
  });
}

function redirect(res, status, location) {
  sendResponse(res, status, { headers: { Location: location }, body: '' });
}

function checkOrigin(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const origin = req.headers.origin;
  if (!host || typeof origin !== 'string' || origin.length === 0) return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return parsed.host.toLowerCase() === host;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    const chunks = [];
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > limit) {
        finish(new HttpError(413, 'Requête trop volumineuse.'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) finish(null, Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => finish(err));
  });
}

function readBodyBuffer(req, limit, options = {}) {
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : UPLOAD_BODY_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    let timer = null;
    const chunks = [];
    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
      req.removeListener('close', onClose);
    };
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(value);
    };
    function onData(chunk) {
      if (settled) return;
      total += chunk.length;
      if (total > limit) {
        finish(
          new HttpError(
            413,
            `Fichier trop volumineux (${MAX_ATTACHMENT_BYTES / (1024 * 1024)} Mio maximum).`,
          ),
        );
        req.resume();
        return;
      }
      chunks.push(chunk);
    }
    function onEnd() {
      if (!settled) finish(null, Buffer.concat(chunks));
    }
    function onError(err) {
      finish(err);
    }
    function onAborted() {
      finish(new HttpError(400, 'Envoi de la pièce jointe interrompu.'));
    }
    function onClose() {
      if (settled) return;
      if (req.complete) finish(null, Buffer.concat(chunks));
      else finish(new HttpError(400, 'Envoi de la pièce jointe interrompu.'));
    }
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
    timer = setTimeout(() => {
      finish(new HttpError(408, "Envoi de la pièce jointe interrompu : délai dépassé."));
      try {
        req.destroy();
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

function parseForm(raw) {
  const params = new URLSearchParams(raw);
  const out = Object.create(null);
  for (const [key, value] of params) {
    if (!Object.prototype.hasOwnProperty.call(out, key)) out[key] = value;
  }
  return out;
}

function parseBodyData(raw, contentType) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (type === 'application/json') {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'JSON invalide.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, 'Objet JSON attendu.');
    }
    return parsed;
  }
  if (type === 'application/x-www-form-urlencoded' || type === '' || type === 'text/plain') {
    return parseForm(raw);
  }
  throw new HttpError(415, 'Type de contenu non accepté.');
}

// IP affichee dans le journal : en-tetes Cloudflare/proxy NON fiables pour
// bloquer (un pair qui atteint directement le portail peut les forger). Elle
// ne sert qu'au journal ; la limitation par pair utilise l'adresse du socket.
function clientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  const xff = req.headers['x-forwarded-for'];
  let value = '';
  if (typeof cf === 'string' && cf.trim()) value = cf.split(',')[0].trim();
  else if (typeof xff === 'string' && xff.trim()) value = xff.split(',')[0].trim();
  else value = req.socket?.remoteAddress || '';
  return sanitizeField(value, 64) || 'inconnue';
}

// Adresse non forgeable du pair TCP, utilisee pour le verrouillage par socket.
function socketAddress(req) {
  let value = req.socket?.remoteAddress || '';
  if (value.startsWith('::ffff:')) value = value.slice(7);
  return sanitizeField(value, 64) || 'inconnue';
}

function isValidDisplayName(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  if (charCount(trimmed) > MAX_DISPLAY_NAME_CHARS) return false;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) return false;
  return true;
}

function isValidPassword(value, minLength) {
  if (typeof value !== 'string') return false;
  const chars = charCount(value);
  return chars >= minLength && chars <= MAX_PASSWORD_CHARS;
}

function isValidUsername(value) {
  return (
    typeof value === 'string' &&
    USERNAME_RE.test(value) &&
    !RESERVED_USERNAMES.has(value)
  );
}

// --- Fabrique du portail --------------------------------------------------

export function createPortal(options = {}) {
  if (!options || typeof options !== 'object') throw new Error('options requises');
  if (!options.dataDir) throw new Error('dataDir requis');
  const dataDir = path.resolve(String(options.dataDir));
  const opencodeBase = String(options.opencodeBase || 'http://127.0.0.1:4096').replace(/\/+$/, '');
  const opencodePassword =
    options.opencodePassword == null ? '' : String(options.opencodePassword);
  const adminPassword =
    options.adminPassword == null ? '' : String(options.adminPassword);
  const host = String(options.host || '0.0.0.0');
  let configuredPort = options.port == null ? DEFAULT_PORT : Number(options.port);
  if (
    !Number.isInteger(configuredPort) ||
    (configuredPort !== 0 && (configuredPort < MIN_PORT || configuredPort > MAX_PORT))
  ) {
    throw new Error(`port invalide: ${options.port}`);
  }
  const secureCookies = options.secureCookies !== false;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const staticDir =
    options.staticDir || fileURLToPath(new URL('./family-portal/', import.meta.url));
  const atelierRoot = path.resolve(String(options.atelierRoot || '/data/atelier'));
  const taskTimeoutMs = isPositiveInt(options.taskTimeoutMs, DEFAULT_TASK_TIMEOUT_MS);
  const activityTimeoutMs = isPositiveInt(
    options.activityTimeoutMs,
    DEFAULT_ACTIVITY_TIMEOUT_MS,
  );
  const activityCacheMs = isPositiveInt(
    options.activityCacheMs,
    ACTIVITY_CACHE_TTL_MS,
  );
  // Hydratation de l'historique apres redemarrage : appel court borne et
  // memoire par fil pour ne pas marteler OpenCode au polling.
  const historyTimeoutMs = isPositiveInt(options.historyTimeoutMs, DEFAULT_HISTORY_TIMEOUT_MS);
  const historyRefreshMs = isPositiveInt(options.historyRefreshMs, DEFAULT_HISTORY_REFRESH_MS);
  // Tranche du long-poll /wait : valide finie > 0, plafonnee sous le
  // headersTimeout de Node/undici (300 s).
  const rawWaitSliceMs = Number(options.waitSliceMs);
  const waitSliceMs =
    Number.isFinite(rawWaitSliceMs) && rawWaitSliceMs > 0
      ? Math.min(rawWaitSliceMs, MAX_WAIT_SLICE_MS)
      : DEFAULT_WAIT_SLICE_MS;
  // Borne de la reprise quand l'etat "occupee" de la session reste
  // indeterminable (GET /api/session/<id> en erreur) : au-dela, on arrete
  // d'attendre et on affiche l'avertissement plutot qu'un attente infinie.
  const recoveryMaxProbes = isPositiveInt(options.recoveryMaxProbes, 30);
  const busyRetries = Number.isInteger(options.busyRetries) && options.busyRetries >= 0
    ? options.busyRetries
    : 2;
  const busyDelayMs = Number.isInteger(options.busyDelayMs) && options.busyDelayMs >= 0
    ? options.busyDelayMs
    : 1500;
  const lockoutThreshold = isPositiveInt(options.lockoutThreshold, 5);
  const lockoutBaseMs = isPositiveInt(options.lockoutBaseMs, 30000);
  const lockoutMaxMs = isPositiveInt(options.lockoutMaxMs, 15 * 60 * 1000);
  // Le socket du pair est partage par tous les utilisateurs derriere le tunnel
  // Cloudflare : seuil large (plusieurs dizaines d'echecs par minute) pour ne
  // pas bloquer la famille sur quelques erreurs. Le compte reste la barriere
  // stricte (lockoutThreshold ci-dessus).
  const socketFailureThreshold = isPositiveInt(options.socketFailureThreshold, 30);
  const socketFailureWindowMs = isPositiveInt(options.socketFailureWindowMs, 60000);
  const socketLockBaseMs = isPositiveInt(options.socketLockBaseMs, 60000);
  const socketLockMaxMs = isPositiveInt(options.socketLockMaxMs, 15 * 60 * 1000);
  const opencodeRequestTimeoutMs = isPositiveInt(options.requestTimeoutMs, 15000);
  // Arret d'un tour (ADR-0104) : delai de l'appel d'interruption OpenCode.
  const stopTimeoutMs = isPositiveInt(options.stopTimeoutMs, DEFAULT_STOP_TIMEOUT_MS);
  const usageTimeoutMs = isPositiveInt(options.usageTimeoutMs, DEFAULT_USAGE_TIMEOUT_MS);
  const usageCacheMs = isPositiveInt(options.usageCacheMs, DEFAULT_USAGE_CACHE_MS);
  const usageSeriesTimeoutMs = isPositiveInt(
    options.usageSeriesTimeoutMs,
    DEFAULT_USAGE_SERIES_TIMEOUT_MS,
  );
  const adminUsageTotalMs = isPositiveInt(options.adminUsageTotalMs, DEFAULT_ADMIN_USAGE_TOTAL_MS);
  const uploadBodyTimeoutMs = isPositiveInt(options.uploadBodyTimeoutMs, UPLOAD_BODY_TIMEOUT_MS);
  // Plafonds du listing recursif (options reservees aux tests).
  const maxListedFiles = isPositiveInt(options.maxListedFiles, MAX_LISTED_FILES);
  const maxListedFolders = isPositiveInt(options.maxListedFolders, MAX_LISTED_FOLDERS);
  const maxListEntriesVisited = isPositiveInt(
    options.maxListEntriesVisited,
    MAX_LIST_ENTRIES_VISITED,
  );
  const maxFolderDeleteEntries = isPositiveInt(
    options.maxFolderDeleteEntries,
    MAX_FOLDER_DELETE_ENTRIES,
  );
  const maxFolderDeleteDepth = isPositiveInt(
    options.maxFolderDeleteDepth,
    MAX_FOLDER_DELETE_DEPTH,
  );
  const qrencodeCommand =
    typeof options.qrencodeCommand === 'string' && options.qrencodeCommand
      ? options.qrencodeCommand
      : 'qrencode';

  const accountsFile = path.join(dataDir, 'accounts.json');
  const sessionsFile = path.join(dataDir, 'sessions.json');
  const logFile = path.join(dataDir, 'auth.log');

  let accounts = Object.create(null);
  let sessions = Object.create(null);
  const appStates = new Map();
  const pendingBackupPlain = new Map();
  const rateAccounts = new Map();
  const rateSockets = new Map();
  const uploadInFlight = new Map();
  const downloadInFlight = new Map();
  const titleSyncFailures = new Map();
  const historyAttempts = new Map();
  const historyInFlight = new Map();
  const activityCache = new Map();
  const activityInFlight = new Map();
  const draftAccumulators = new Map();
  // Cache memoire unique (TTL) de l'usage OpenCode par session (ADR-0090),
  // index partage avec la serie d'evolution (ADR-0091) ; cache separe pour la
  // serie elle-meme (succes complet seulement).
  let usageCache = null;
  let usageSeriesCache = null;
  let server = null;
  let actualPort = configuredPort;

  const authHeader =
    'Basic ' + Buffer.from(`opencode:${opencodePassword}`, 'utf8').toString('base64');

  // --- Etat disque (atomique tmp + rename, 600) ---------------------------

  function initDataDir() {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dataDir, 0o700);
    } catch {
      /* deja restreint */
    }
  }

  function atomicWriteJson(file, value) {
    const dir = path.dirname(file);
    initDataDir();
    const tmp = path.join(
      dir,
      `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
    );
    const payload = JSON.stringify(value, null, 2) + '\n';
    let fd = null;
    try {
      fd = fs.openSync(tmp, 'wx', 0o600);
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fchmodSync(fd, 0o600);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, file);
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* mode deja pose a la creation */
      }
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  function saveAccounts() {
    atomicWriteJson(accountsFile, { version: 1, accounts });
  }

  function saveSessions() {
    atomicWriteJson(sessionsFile, { version: 1, sessions });
  }

  function logAuth(entry) {
    try {
      initDataDir();
      const record = {
        ts: new Date(now()).toISOString(),
        event: sanitizeField(entry.event, 48),
        account: sanitizeField(entry.account, 64),
        result: sanitizeField(entry.result, 32),
        ip: sanitizeField(entry.ip, 64),
      };
      if (entry.actor !== undefined) record.actor = sanitizeField(entry.actor, 64);
      fs.appendFileSync(logFile, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
      try {
        fs.chmodSync(logFile, 0o600);
      } catch {
        /* ignore */
      }
    } catch {
      /* journal best effort, jamais de secret */
    }
  }

  function loadState() {
    initDataDir();
    const loadedAccounts = Object.create(null);
    if (fs.existsSync(accountsFile)) {
      let raw;
      try {
        raw = JSON.parse(fs.readFileSync(accountsFile, 'utf8'));
      } catch {
        throw new Error('fichier des comptes illisible ou invalide');
      }
      if (!raw || typeof raw !== 'object' || !raw.accounts || typeof raw.accounts !== 'object' || Array.isArray(raw.accounts)) {
        throw new Error('fichier des comptes invalide');
      }
      for (const [name, record] of Object.entries(raw.accounts)) {
        if (!isValidUsername(name) || !record || typeof record !== 'object' || Array.isArray(record)) continue;
        loadedAccounts[name] = record;
      }
    }
    accounts = loadedAccounts;
    if (Object.keys(accounts).length === 0) {
      if (charCount(adminPassword) < MIN_ADMIN_PASSWORD) {
        throw new Error(
          `portal_admin_password manquant ou trop court (${MIN_ADMIN_PASSWORD} caracteres minimum)`,
        );
      }
      const timestamp = new Date(now()).toISOString();
      accounts = Object.create(null);
      accounts.admin = {
        username: 'admin',
        displayName: 'Administrateur',
        role: 'admin',
        active: true,
        password: hashPassword(adminPassword),
        totp: null,
        backupCodes: [],
        sessionEpoch: 1,
        opencodeSessionId: null,
        threads: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      saveAccounts();
      logAuth({ event: 'bootstrap', account: 'admin', result: 'ok', ip: '-' });
    }
    let accountsChanged = false;
    for (const record of Object.values(accounts)) {
      if (!record || typeof record !== 'object') continue;
      if (Object.prototype.hasOwnProperty.call(record, 'pendingBackupCodes')) {
        delete record.pendingBackupCodes;
        accountsChanged = true;
      }
      if (!Array.isArray(record.backupCodes)) {
        record.backupCodes = [];
        accountsChanged = true;
      }
      if (normalizeAccountThreads(record)) accountsChanged = true;
    }
    if (accountsChanged) saveAccounts();
    try {
      fs.chmodSync(accountsFile, 0o600);
    } catch {
      /* ignore */
    }
    sessions = Object.create(null);
    if (fs.existsSync(sessionsFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
        if (raw && typeof raw === 'object' && raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions)) {
          for (const [key, value] of Object.entries(raw.sessions)) {
            if (!value || typeof value !== 'object') continue;
            if (!value.account || !value.kind || !Number.isFinite(value.expiresAt)) continue;
            sessions[key] = value;
          }
        }
      } catch {
        sessions = Object.create(null);
      }
    }
    const pruned = pruneSessions();
    if (!fs.existsSync(sessionsFile) || pruned) saveSessions();
    try {
      fs.chmodSync(sessionsFile, 0o600);
      if (fs.existsSync(logFile)) fs.chmodSync(logFile, 0o600);
    } catch {
      /* ignore */
    }
  }

  function pruneSessions() {
    let changed = false;
    const current = now();
    for (const [key, record] of Object.entries(sessions)) {
      if (record.expiresAt <= current) {
        delete sessions[key];
        changed = true;
      }
    }
    return changed;
  }

  // --- Sessions -----------------------------------------------------------

  function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
  }

  function makeSessionRecord(account, kind, { ttlMs, remember = false }) {
    return {
      account: account.username,
      kind,
      csrf: randomToken(24),
      createdAt: now(),
      expiresAt: now() + ttlMs,
      epoch: account.sessionEpoch,
      remember: Boolean(remember),
    };
  }

  function issueSession(res, account, kind, options = {}) {
    const token = randomToken(32);
    const record = makeSessionRecord(account, kind, options);
    sessions[hashToken(token)] = record;
    saveSessions();
    appSetSessionCookie(res, token, {
      remember: record.remember,
      pending: kind === 'pending',
    });
    return { token, key: hashToken(token), record };
  }

  function replaceSession(res, oldKey, account, kind, options = {}) {
    if (oldKey && sessions[oldKey]) delete sessions[oldKey];
    const token = randomToken(32);
    const record = makeSessionRecord(account, kind, options);
    const key = hashToken(token);
    sessions[key] = record;
    saveSessions();
    appSetSessionCookie(res, token, {
      remember: record.remember,
      pending: kind === 'pending',
    });
    return { token, key, record };
  }

  function deleteSessionKey(key) {
    if (key && sessions[key]) {
      delete sessions[key];
      saveSessions();
    }
  }

  function deleteSessionsForAccount(username, kinds = null) {
    let changed = false;
    for (const [key, record] of Object.entries(sessions)) {
      if (record.account !== username) continue;
      if (kinds && !kinds.includes(record.kind)) continue;
      delete sessions[key];
      changed = true;
    }
    if (changed) saveSessions();
  }

  function getSession(req) {
    const cookies = parseCookies(req);
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    const key = hashToken(token);
    const record = sessions[key];
    if (!record) return null;
    if (record.expiresAt <= now()) {
      deleteSessionKey(key);
      return null;
    }
    const account = accounts[record.account];
    if (!account || !account.active || record.epoch !== account.sessionEpoch) {
      deleteSessionKey(key);
      return null;
    }
    return {
      token,
      key,
      record,
      account,
      kind: record.kind,
      csrf: record.csrf,
      remember: Boolean(record.remember),
    };
  }

  function appSetSessionCookie(res, token, { remember = false, pending = false } = {}) {
    const opts = { secure: secureCookies };
    if (!pending && remember) opts.maxAge = Math.floor(REMEMBER_TTL_MS / 1000);
    appendSetCookie(res, cookieString(SESSION_COOKIE, token, opts));
  }

  function clearSessionCookie(res) {
    appendSetCookie(
      res,
      cookieString(SESSION_COOKIE, '', { secure: secureCookies, maxAge: 0 }),
    );
  }

  function ensureCsrfCookie(req, res) {
    const cookies = parseCookies(req);
    let token = cookies[CSRF_COOKIE];
    if (typeof token !== 'string' || token.length < 16) {
      token = randomToken(24);
      appendSetCookie(
        res,
        cookieString(CSRF_COOKIE, token, {
          secure: secureCookies,
          maxAge: 3600,
        }),
      );
    }
    return token;
  }

  // --- Limitation / verrouillage progressif -------------------------------

  function rateKeyAccount(username) {
    return String(username ?? '').toLowerCase().slice(0, 64);
  }

  function checkLock(map, key) {
    const entry = map.get(key);
    if (!entry || !entry.lockedUntil) return 0;
    const remaining = entry.lockedUntil - now();
    if (remaining <= 0) return 0;
    return remaining;
  }

  function recordFailure(map, key) {
    let entry = map.get(key);
    if (!entry) {
      entry = { failures: 0, lockedUntil: 0 };
      map.set(key, entry);
    }
    entry.failures += 1;
    if (entry.failures >= lockoutThreshold) {
      const exponent = Math.min(20, entry.failures - lockoutThreshold);
      const duration = Math.min(lockoutMaxMs, lockoutBaseMs * 2 ** exponent);
      entry.lockedUntil = now() + duration;
    }
    return entry;
  }

  function checkSocketLock(key) {
    const entry = rateSockets.get(key);
    if (!entry || !entry.lockedUntil) return 0;
    const remaining = entry.lockedUntil - now();
    if (remaining <= 0) return 0;
    return remaining;
  }

  // Echecs par socket dans une fenetre glissante ; verrou progressif si le
  // seuil large est depasse, sans etre remis a zero par une connexion reussie.
  function recordSocketFailure(key) {
    const current = now();
    let entry = rateSockets.get(key);
    if (!entry) {
      entry = { failures: [], lockedUntil: 0, strikes: 0, lastFailure: 0 };
      rateSockets.set(key, entry);
    }
    if (entry.lastFailure && current - entry.lastFailure > socketFailureWindowMs) {
      entry.failures = [];
      entry.strikes = 0;
    }
    entry.failures = entry.failures.filter((ts) => current - ts <= socketFailureWindowMs);
    entry.failures.push(current);
    entry.lastFailure = current;
    if (entry.failures.length >= socketFailureThreshold) {
      entry.strikes += 1;
      const exponent = Math.min(20, entry.strikes - 1);
      const duration = Math.min(socketLockMaxMs, socketLockBaseMs * 2 ** exponent);
      entry.lockedUntil = current + duration;
      entry.failures = [];
    }
    return entry;
  }

  function lockRemainingFor(socketKey, username) {
    const accountMs = username ? checkLock(rateAccounts, rateKeyAccount(username)) : 0;
    const socketMs = checkSocketLock(socketKey);
    return Math.max(accountMs, socketMs);
  }

  function recordAuthFailure(socketKey, username) {
    if (username) recordFailure(rateAccounts, rateKeyAccount(username));
    recordSocketFailure(socketKey);
  }

  function clearAuthFailure(_socketKey, username) {
    if (username) rateAccounts.delete(rateKeyAccount(username));
    // Les echecs du socket ne sont pas effaces par une connexion reussie :
    // l'adresse est partagee par toute la famille derriere le tunnel.
  }

  // --- OpenCode -----------------------------------------------------------

  async function opencodeRequest(
    method,
    pathname,
    { body, timeoutMs = opencodeRequestTimeoutMs, sessionGone = false, signal } = {},
  ) {
    const controller = new AbortController();
    let timedOut = false;
    let aborted = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, Math.max(1, timeoutMs));
    // Abandon demande par le portail (arret d'un tour, ADR-0104) : distinct
    // d'un delai, pour que l'appelant ne confonde pas arret et timeout.
    const onExternalAbort = () => {
      aborted = true;
      controller.abort();
    };
    if (signal) {
      if (signal.aborted) onExternalAbort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      const headers = { Authorization: authHeader, Accept: 'application/json' };
      let payload;
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      let response;
      try {
        response = await fetch(`${opencodeBase}${pathname}`, {
          method,
          headers,
          body: payload,
          signal: controller.signal,
        });
      } catch (err) {
        if (aborted) throw new OpencodeError('stopped', 'Tour interrompu.');
        // Un rejet de fetch pour delai (notre AbortController, le
        // headersTimeout/bodyTimeout d'undici ou son enveloppe TypeError
        // `err.cause`) est un timeout, jamais une indisponibilite.
        const errName = err && typeof err.name === 'string' ? err.name : '';
        const causeName = err && err.cause && typeof err.cause.name === 'string' ? err.cause.name : '';
        const fetchTimedOut =
          timedOut ||
          isTimeoutErrorName(errName) ||
          isTimeoutErrorName(causeName);
        if (fetchTimedOut) throw new OpencodeError('timeout', 'Delai OpenCode depasse.');
        throw new OpencodeError('unavailable', 'Serveur OpenCode injoignable.');
      }
      if (response.status === 401) {
        throw new OpencodeError('auth', 'Authentification OpenCode refusee.', 401);
      }
      if (response.status === 404 && sessionGone) {
        throw new OpencodeError('gone', 'Session OpenCode disparue.', 404);
      }
      if (response.status === 409) {
        throw new OpencodeError('busy', 'Agent OpenCode occupe.', 409);
      }
      if (response.status >= 400) {
        throw new OpencodeError('http', `OpenCode HTTP ${response.status}.`, response.status);
      }
      if (response.status === 204) return null;
      let text;
      try {
        text = await response.text();
      } catch (err) {
        if (aborted) throw new OpencodeError('stopped', 'Tour interrompu.');
        if (timedOut || isTimeoutErrorName(err && err.name) || isTimeoutErrorName(err && err.cause && err.cause.name)) throw new OpencodeError('timeout', 'Delai OpenCode depasse.');
        throw new OpencodeError('unavailable', 'Lecture de la reponse OpenCode impossible.');
      }
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch {
        throw new OpencodeError('http', 'Reponse OpenCode illisible.', response.status);
      }
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
  }

  // Usage par compte (ADR-0090) : `GET /api/session` pagine (200 par page,
  // 10 pages max = 2000 sessions, arret sur `!cursor.next` ou page vide, pas
  // sur la taille de page) donne les compteurs de toutes les sessions ; on ne
  // garde que id, tokens et `time` (created/updated, necessaires a la serie
  // 30 jours ADR-0091). Budget GLOBAL `usageTimeoutMs` partage entre les
  // pages (deadline, timeout par requete = temps restant). Toute pagination
  // incomplete (erreur, timeout, reponse invalide, boucle de curseur, 10 pages
  // avec suite) retourne `{available:false}` : pas de resultat partiel
  // silencieux, aucun contenu, aucune exception vers la page, rien en cache.
  async function fetchOpencodeSessionIndex() {
    const current = now();
    if (usageCache && current - usageCache.at < usageCacheMs) {
      return { available: true, entries: usageCache.entries };
    }
    const entries = new Map();
    const deadline = Date.now() + usageTimeoutMs;
    const seenCursors = new Set();
    let cursor = '';
    try {
      for (let page = 0; page < USAGE_MAX_PAGES; page += 1) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return { available: false, entries: null };
        const params = new URLSearchParams();
        params.set('limit', String(USAGE_PAGE_LIMIT));
        if (cursor) params.set('cursor', cursor);
        const payload = await opencodeRequest('GET', `/api/session?${params.toString()}`, {
          timeoutMs: Math.max(1, Math.min(opencodeRequestTimeoutMs, remaining)),
        });
        const list =
          payload && Array.isArray(payload.data)
            ? payload.data
            : Array.isArray(payload)
              ? payload
              : null;
        if (!list) throw new OpencodeError('http', 'Reponse usage OpenCode invalide.');
        for (const raw of list) {
          const entry = parseOpencodeSessionIndexEntry(raw);
          if (entry) entries.set(entry.id, entry);
        }
        const next =
          payload && payload.cursor && typeof payload.cursor.next === 'string'
            ? payload.cursor.next
            : '';
        if (!next || list.length === 0) {
          usageCache = { at: now(), entries };
          return { available: true, entries };
        }
        if (seenCursors.has(next)) break; // boucle de curseur : bornee, incomplete
        seenCursors.add(next);
        cursor = next;
      }
    } catch {
      return { available: false, entries: null };
    }
    return { available: false, entries: null };
  }

  async function fetchOpencodeUsage() {
    const index = await fetchOpencodeSessionIndex();
    if (!index.available) return { available: false, sessions: null };
    const sessions = new Map();
    for (const [id, entry] of index.entries) sessions.set(id, entry.tokens);
    return { available: true, sessions };
  }

  // Serie d'evolution 30 jours (ADR-0091, concurrence bornee ADR-0095) : pour
  // les seules sessions rattachees a un compte (visible + masque, dedupliquees)
  // et dont `time.updated >= debutFenetre`, lit les messages `type=assistant` en
  // ordre desc (200 max par page, maximum 8 pages par session et 200 pages au
  // total) et s'arrete des qu'un message sort de la fenetre ou que la page est
  // incomplete. Les sessions sont lues par un pool de `USAGE_SERIES_CONCURRENCY`
  // workers (pages d'une meme session sequentielles via le curseur) ; une page
  // reserve son creneau global avant la requete. Aucun contenu/titre/modele/
  // cout n'est conserve (le parseur ne retient que type, time.created et les 5
  // compteurs). Toute lecture incomplete (erreur, timeout, reponse invalide,
  // curseur en boucle, plafond de pages, budget epuise) retourne
  // `{available:false}` : pas de trace partiel trompeur, rien en cache, et plus
  // aucune nouvelle lecture n'est lancee des qu'une a echoue ou que la deadline
  // est passee. Succes complet mis en cache TTL.
  async function fetchOpencodeUsageSeries(accountsList, budgetMs) {
    const current = now();
    if (usageSeriesCache && current - usageSeriesCache.at < usageCacheMs) {
      return { available: true, series: usageSeriesCache.series };
    }
    const index = await fetchOpencodeSessionIndex();
    if (!index.available) return { available: false, series: null };
    const days = usageWindowDays(current, USAGE_SERIES_TIME_ZONE);
    const startMs = localDayStartMs(days[0], USAGE_SERIES_TIME_ZONE);
    const candidateIds = new Set();
    for (const account of Array.isArray(accountsList) ? accountsList : []) {
      for (const id of accountOpencodeSessionIds(account)) {
        const entry = index.entries.get(id);
        if (!entry) continue; // session disparue / non listee : ignoree
        const updated = entry.time && typeof entry.time.updated === 'number'
          ? entry.time.updated
          : 0;
        if (!(updated >= startMs)) continue; // hors fenetre : ignoree
        candidateIds.add(id);
      }
    }
    const ids = [...candidateIds].sort();
    const budget = Number.isFinite(budgetMs) ? budgetMs : usageSeriesTimeoutMs;
    const timeout = Math.max(0, Math.min(usageSeriesTimeoutMs, budget));
    if (ids.length > 0 && timeout <= 0) return { available: false, series: null };
    const deadline = Date.now() + timeout;
    let globalPages = 0;
    let aborted = false;
    let nextSession = 0;
    const messagesBySession = new Map();
    // Un worker traite des sessions entieres : les pages d'une meme session
    // restent sequentielles (curseur), seules les sessions sont parallelisees.
    const worker = async () => {
      while (!aborted && nextSession < ids.length) {
        const id = ids[nextSession];
        nextSession += 1;
        const collected = [];
        let cursor = '';
        let pages = 0;
        let done = false;
        const seenCursors = new Set();
        try {
          while (!done) {
            if (aborted) return;
            if (pages >= USAGE_SERIES_MAX_PAGES_PER_SESSION) {
              aborted = true;
              return;
            }
            if (globalPages >= USAGE_SERIES_MAX_PAGES) {
              aborted = true;
              return;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
              aborted = true;
              return;
            }
            // Creneau global reserve avant la requete : le plafond tient
            // strictement meme avec plusieurs workers en vol.
            globalPages += 1;
            pages += 1;
            const params = new URLSearchParams();
            params.set('limit', String(USAGE_SERIES_MESSAGE_LIMIT));
            params.set('type', 'assistant');
            if (cursor) params.set('cursor', cursor);
            else params.set('order', 'desc');
            const payload = await opencodeRequest(
              'GET',
              `/api/session/${encodeURIComponent(id)}/message?${params.toString()}`,
              {
                timeoutMs: Math.max(1, Math.min(opencodeRequestTimeoutMs, remaining)),
              },
            );
            const list =
              payload && Array.isArray(payload.data)
                ? payload.data
                : Array.isArray(payload)
                  ? payload
                  : null;
            if (!list) throw new OpencodeError('http', 'Reponse messages OpenCode invalide.');
            let pageOldest = Infinity;
            for (const raw of list) {
              if (raw && raw.time && typeof raw.time.created === 'number') {
                if (Number.isFinite(raw.time.created) && raw.time.created < pageOldest) {
                  pageOldest = raw.time.created;
                }
              }
              const parsed = parseOpencodeUsageMessage(raw);
              if (!parsed) continue;
              if (parsed.createdAt >= startMs) collected.push(parsed);
            }
            const next =
              payload && payload.cursor && typeof payload.cursor.next === 'string'
                ? payload.cursor.next
                : '';
            if (
              list.length === 0 ||
              pageOldest < startMs ||
              list.length < USAGE_SERIES_MESSAGE_LIMIT ||
              !next
            ) {
              done = true;
              break;
            }
            if (seenCursors.has(next)) {
              aborted = true;
              return;
            }
            seenCursors.add(next);
            cursor = next;
          }
          messagesBySession.set(id, collected);
        } catch {
          aborted = true;
          return;
        }
      }
    };
    const workerCount = Math.min(USAGE_SERIES_CONCURRENCY, ids.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (aborted) return { available: false, series: null };
    const series = buildUsageSeries(
      accountsList,
      index.entries,
      messagesBySession,
      current,
      USAGE_SERIES_TIME_ZONE,
    );
    usageSeriesCache = { at: now(), series };
    return { available: true, series };
  }

  function ensureAccountDir(username) {
    if (!isValidUsername(username)) throw new Error('compte invalide');
    fs.mkdirSync(atelierRoot, { recursive: true, mode: 0o700 });
    const rootReal = fs.realpathSync(atelierRoot);
    const candidate = path.join(rootReal, username);
    fs.mkdirSync(candidate, { recursive: true, mode: 0o700 });
    const dirReal = fs.realpathSync(candidate);
    if (
      dirReal !== candidate ||
      !dirReal.startsWith(rootReal + path.sep) ||
      path.basename(dirReal) !== username
    ) {
      throw new Error('dossier de compte refuse');
    }
    const stats = fs.statSync(dirReal);
    if (!stats.isDirectory()) throw new Error('dossier de compte invalide');
    try {
      fs.chmodSync(dirReal, 0o700);
    } catch {
      /* ignore */
    }
    return dirReal;
  }

  // Un segment de chemin : memes regles qu'un nom de fichier sans le test
  // d'extension. Refuse vide, cache, `..`, separateurs, controles et tout ce
  // qui sortirait du dossier courant.
  function isValidPathSegment(segment) {
    if (typeof segment !== 'string' || segment.length === 0) return false;
    if (charCount(segment) > MAX_FILE_NAME_CHARS) return false;
    if (segment.startsWith('.') || segment.includes('..')) return false;
    if (segment.includes('/') || segment.includes('\\')) return false;
    if (/[\u0000-\u001f\u007f-\u009f]/.test(segment)) return false;
    if (path.basename(segment) !== segment) return false;
    return true;
  }

  function isValidFileName(name) {
    if (!isValidPathSegment(name)) return false;
    return ALLOWED_FILE_EXTS.has(path.extname(name).toLowerCase());
  }

  // Chemin relatif d'un fichier de la galerie : 1 a 4 segments (au plus 3
  // niveau de dossiers puis le fichier), chaque segment conforme aux regles
  // d'un nom de fichier, extension finale autorisee, longueur bornee.
  function isValidFilePath(name) {
    if (typeof name !== 'string' || name.length === 0) return false;
    if (charCount(name) > MAX_FILE_PATH_CHARS) return false;
    const segments = name.split('/');
    if (segments.length < 1 || segments.length > MAX_FILE_SEGMENTS) return false;
    for (const segment of segments) {
      if (!isValidPathSegment(segment)) return false;
    }
    return ALLOWED_FILE_EXTS.has(path.extname(segments[segments.length - 1]).toLowerCase());
  }

  // Chemin relatif d'un dossier de la galerie : 1 a 4 segments conformes aux
  // regles d'un segment, sans exigence d'extension finale, longueur bornee.
  // Un segment upload-* est refuse (pieces jointes protegees, ADR-0097).
  function isValidFolderPath(name) {
    if (typeof name !== 'string' || name.length === 0) return false;
    if (charCount(name) > MAX_FILE_PATH_CHARS) return false;
    const segments = name.split('/');
    if (segments.length < 1 || segments.length > MAX_FILE_SEGMENTS) return false;
    for (const segment of segments) {
      if (!isValidPathSegment(segment)) return false;
      if (segment.startsWith('upload-')) return false;
    }
    return true;
  }

  // Resolution en lecture : le dossier du compte est un vrai dossier sous la
  // racine reelle de l'atelier (aucun symlink sur le chemin du compte).
  function resolveAccountDirRead(username) {
    if (!isValidUsername(username)) return null;
    let rootReal;
    try {
      rootReal = fs.realpathSync(atelierRoot);
    } catch {
      return null;
    }
    const candidate = path.join(rootReal, username);
    let dirReal;
    try {
      dirReal = fs.realpathSync(candidate);
    } catch {
      return null;
    }
    if (
      dirReal !== candidate ||
      path.dirname(dirReal) !== rootReal ||
      path.basename(dirReal) !== username
    ) {
      return null;
    }
    try {
      if (!fs.statSync(dirReal).isDirectory()) return null;
    } catch {
      return null;
    }
    return dirReal;
  }

  // Ouvre le dossier du compte par descripteur (racine reelle -> dossier du
  // compte, O_DIRECTORY|O_NOFOLLOW, verification readlink/fstat) puis le fichier
  // relativement a ce descripteur avec O_NOFOLLOW et verifie le descripteur
  // obtenu par fstat. Un symlink substitue sur le dossier du compte ou sur le
  // dernier composant n'est donc pas suivi. Risque residuel : remplacer la
  // racine /data/atelier (ou un dossier de compte avant l'ouverture de son
  // descripteur) exige un droit d'ecriture sur /data/atelier ou /data, reserve
  // a root/portail, hors de portee des membres et de l'agent.
  function openAccountDirFd(username) {
    if (!isValidUsername(username)) return { ok: false, status: 404 };
    let rootReal;
    try {
      rootReal = fs.realpathSync(atelierRoot);
    } catch {
      return { ok: false, status: 404 };
    }
    const dirFlags =
      fs.constants.O_RDONLY |
      (fs.constants.O_DIRECTORY || 0) |
      (fs.constants.O_NOFOLLOW || 0) |
      (fs.constants.O_NONBLOCK || 0);
    let rootFd = null;
    let dirFd = null;
    try {
      rootFd = fs.openSync(rootReal, dirFlags);
      if (!fs.fstatSync(rootFd).isDirectory()) throw new Error('racine');
      dirFd = fs.openSync(`/proc/self/fd/${rootFd}/${username}`, dirFlags);
      if (!fs.fstatSync(dirFd).isDirectory()) throw new Error('dossier');
      const openedPath = fs.readlinkSync(`/proc/self/fd/${dirFd}`);
      if (openedPath !== path.join(rootReal, username)) throw new Error('chemin');
      const fd = dirFd;
      dirFd = null;
      return { ok: true, fd, path: openedPath };
    } catch {
      return { ok: false, status: 404 };
    } finally {
      if (rootFd !== null) {
        try {
          fs.closeSync(rootFd);
        } catch {
          /* ignore */
        }
      }
      if (dirFd !== null) {
        try {
          fs.closeSync(dirFd);
        } catch {
          /* ignore */
        }
      }
    }
  }

  function closeFdsQuiet(fds) {
    while (fds.length > 0) {
      const fd = fds.pop();
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }

  // Ouvre le dossier parent d'un chemin relatif : dossier du compte par
  // descripteur (openAccountDirFd), puis chaque dossier intermediaire via
  // /proc/self/fd/<parent>/<segment> avec O_DIRECTORY|O_NOFOLLOW, verification
  // fstat et readlink. Retourne le fd parent, son chemin et le composant final ;
  // tous les descripteurs ouverts sont dans `fds` et fermes par l'appelant.
  function openAccountParentDir(username, segments) {
    const dir = openAccountDirFd(username);
    if (!dir.ok) return { ok: false, status: dir.status, reason: 'account' };
    const fds = [dir.fd];
    const dirFlags =
      fs.constants.O_RDONLY |
      (fs.constants.O_DIRECTORY || 0) |
      (fs.constants.O_NOFOLLOW || 0) |
      (fs.constants.O_NONBLOCK || 0);
    const parents = segments.slice(0, -1);
    let currentPath = dir.path;
    let currentFd = dir.fd;
    try {
      for (const segment of parents) {
        const target = `/proc/self/fd/${currentFd}/${segment}`;
        let fd;
        try {
          fd = fs.openSync(target, dirFlags);
        } catch (err) {
          closeFdsQuiet(fds);
          const missing = Boolean(err && err.code === 'ENOENT');
          return { ok: false, status: 404, reason: missing ? 'missing' : 'refused' };
        }
        fds.push(fd);
        let stats;
        let openedPath;
        try {
          stats = fs.fstatSync(fd);
          openedPath = fs.readlinkSync(`/proc/self/fd/${fd}`);
        } catch {
          closeFdsQuiet(fds);
          return { ok: false, status: 404, reason: 'refused' };
        }
        const expectedPath = path.join(currentPath, segment);
        if (!stats.isDirectory() || openedPath !== expectedPath) {
          closeFdsQuiet(fds);
          return { ok: false, status: 404, reason: 'refused' };
        }
        currentFd = fd;
        currentPath = expectedPath;
      }
      return {
        ok: true,
        parentFd: currentFd,
        parentPath: currentPath,
        base: segments[segments.length - 1],
        fds,
      };
    } catch {
      closeFdsQuiet(fds);
      return { ok: false, status: 404, reason: 'refused' };
    }
  }

  function openAccountFile(username, name) {
    if (!isValidFilePath(name)) return { ok: false, status: 400 };
    const segments = name.split('/');
    const parent = openAccountParentDir(username, segments);
    if (!parent.ok) return { ok: false, status: parent.status };
    const flags =
      fs.constants.O_RDONLY |
      (fs.constants.O_NOFOLLOW || 0) |
      (fs.constants.O_NONBLOCK || 0);
    let fd = null;
    try {
      fd = fs.openSync(`/proc/self/fd/${parent.parentFd}/${parent.base}`, flags);
      const stats = fs.fstatSync(fd);
      if (!stats.isFile()) throw new Error('non-fichier');
      const opened = {
        ok: true,
        fd,
        stats,
        name,
        path: path.join(parent.parentPath, parent.base),
      };
      fd = null;
      return opened;
    } catch {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
      return { ok: false, status: 404 };
    } finally {
      closeFdsQuiet(parent.fds);
    }
  }

  // Supprime un fichier regulier du dossier du compte, jamais hors de ce
  // dossier : le dossier parent est ouvert par descripteur (dossier du compte
  // puis dossiers intermediaires, O_DIRECTORY|O_NOFOLLOW), le fichier est
  // inspecte avec lstat (sans suivre un symlink final) puis supprime via
  // /proc/self/fd/<parentfd>/<base> (le composant final n'est pas suivi par
  // unlink). Repertoire, symlink ou autre type : refuse.
  function deleteAccountFile(username, name) {
    if (!isValidFilePath(name)) return { ok: false, error: 'Nom de fichier invalide.' };
    const segments = name.split('/');
    const parent = openAccountParentDir(username, segments);
    if (!parent.ok) {
      if (parent.reason === 'account') {
        return { ok: false, error: 'Dossier du compte introuvable.' };
      }
      if (parent.reason === 'missing') return { ok: false, error: 'Fichier introuvable.' };
      return { ok: false, error: 'Fichier refuse.' };
    }
    const target = `/proc/self/fd/${parent.parentFd}/${parent.base}`;
    try {
      let stats;
      try {
        stats = fs.lstatSync(target);
      } catch {
        return { ok: false, error: 'Fichier introuvable.' };
      }
      if (stats.isSymbolicLink() || !stats.isFile()) {
        return { ok: false, error: 'Fichier refuse.' };
      }
      try {
        fs.unlinkSync(target);
      } catch {
        return { ok: false, error: 'Suppression impossible.' };
      }
      return { ok: true };
    } finally {
      closeFdsQuiet(parent.fds);
    }
  }

  // Scan preflight complet d'un sous-arbre de dossier avant suppression
  // recursive (ADR-0097). Parcourt chaque dossier par son descripteur
  // (opendirSync sur /proc/self/fd/<fd>, readSync borne par entree) et
  // inspecte chaque entree par lstat via /proc/self/fd/<fd>/<nom> ; sous-
  // dossiers rouverts par descripteur (O_DIRECTORY|O_NOFOLLOW, fstat,
  // readlink). Refuse en echec ferme : lien symbolique, type ni regulier ni
  // dossier, nom cache ou upload-* a n'importe quel niveau, plus de
  // maxEntries entrees, plus de maxDepth segments depuis la racine du compte.
  // Retourne un arbre { files: [nom], dirs: [{ name, node }] } ; aucun fd
  // n'est conserve entre deux dossiers.
  function scanFolderForDeletion(rootFd, rootPath, startDepth, maxEntries, maxDepth) {
    const dirFlags =
      fs.constants.O_RDONLY |
      (fs.constants.O_DIRECTORY || 0) |
      (fs.constants.O_NOFOLLOW || 0) |
      (fs.constants.O_NONBLOCK || 0);
    const state = { entries: 0 };
    const scan = (dirFd, dirPath, depth) => {
      const node = { files: [], dirs: [] };
      let handle = null;
      try {
        try {
          handle = fs.opendirSync(`/proc/self/fd/${dirFd}`);
        } catch {
          return { ok: false, error: 'Dossier refuse (lecture impossible).' };
        }
        for (;;) {
          let entry;
          try {
            entry = handle.readSync();
          } catch {
            return { ok: false, error: 'Dossier refuse (lecture impossible).' };
          }
          if (entry === null) break;
          state.entries += 1;
          if (state.entries > maxEntries) {
            return { ok: false, error: 'Dossier trop volumineux à supprimer.' };
          }
          const name = entry.name;
          if (typeof name !== 'string' || name.length === 0) continue;
          if (name.startsWith('.') || name.startsWith('upload-')) {
            return { ok: false, error: 'Dossier refuse (fichier protege).' };
          }
          const target = `/proc/self/fd/${dirFd}/${name}`;
          let stats;
          try {
            stats = fs.lstatSync(target);
          } catch {
            return { ok: false, error: 'Dossier refuse (acces impossible).' };
          }
          if (stats.isSymbolicLink()) {
            return { ok: false, error: 'Dossier refuse (lien symbolique).' };
          }
          if (stats.isDirectory()) {
            if (depth + 1 > maxDepth) {
              return { ok: false, error: 'Dossier trop profond à supprimer.' };
            }
            const expectedPath = path.join(dirPath, name);
            let subFd = null;
            try {
              try {
                subFd = fs.openSync(target, dirFlags);
              } catch {
                return { ok: false, error: 'Dossier refuse (dossier attendu).' };
              }
              let subStats;
              let openedPath;
              try {
                subStats = fs.fstatSync(subFd);
                openedPath = fs.readlinkSync(`/proc/self/fd/${subFd}`);
              } catch {
                return { ok: false, error: 'Dossier refuse.' };
              }
              if (!subStats.isDirectory() || openedPath !== expectedPath) {
                return { ok: false, error: 'Dossier refuse.' };
              }
              const sub = scan(subFd, expectedPath, depth + 1);
              if (!sub.ok) return sub;
              node.dirs.push({ name, node: sub.node });
            } finally {
              if (subFd !== null) {
                try {
                  fs.closeSync(subFd);
                } catch {
                  /* ignore */
                }
              }
            }
          } else if (stats.isFile()) {
            node.files.push(name);
          } else {
            return { ok: false, error: 'Dossier refuse (type de fichier inattendu).' };
          }
        }
      } finally {
        if (handle !== null) {
          try {
            handle.closeSync();
          } catch {
            /* ignore */
          }
        }
      }
      return { ok: true, node };
    };
    return scan(rootFd, rootPath, startDepth);
  }

  // Suppression post-ordre a partir de l'arbre valide par le preflight :
  // unlink des fichiers via /proc/self/fd/<dirfd>/<nom>, puis pour chaque
  // sous-dossier ouverture par descripteur, suppression de son contenu et
  // rmdir via /proc/self/fd/<dirfd>/<nom> en remontant. Tous les descripteurs
  // sont fermes dans des finally.
  function executeFolderDeletion(dirFd, node, counters) {
    const dirFlags =
      fs.constants.O_RDONLY |
      (fs.constants.O_DIRECTORY || 0) |
      (fs.constants.O_NOFOLLOW || 0) |
      (fs.constants.O_NONBLOCK || 0);
    for (const name of node.files) {
      try {
        fs.unlinkSync(`/proc/self/fd/${dirFd}/${name}`);
      } catch {
        return false;
      }
      counters.deletedFiles += 1;
    }
    for (const sub of node.dirs) {
      let subFd = null;
      try {
        try {
          subFd = fs.openSync(`/proc/self/fd/${dirFd}/${sub.name}`, dirFlags);
        } catch {
          return false;
        }
        let stats;
        try {
          stats = fs.fstatSync(subFd);
        } catch {
          return false;
        }
        if (!stats.isDirectory()) return false;
        if (!executeFolderDeletion(subFd, sub.node, counters)) return false;
      } finally {
        if (subFd !== null) {
          try {
            fs.closeSync(subFd);
          } catch {
            /* ignore */
          }
        }
      }
      try {
        fs.rmdirSync(`/proc/self/fd/${dirFd}/${sub.name}`);
      } catch {
        return false;
      }
      counters.deletedFolders += 1;
    }
    return true;
  }

  // Supprime recursivement un dossier du compte apres preflight complet
  // (aucune suppression si une entree est refusee), puis rmdir du dossier
  // cible via /proc/self/fd/<parentfd>/<base>. Compteurs retournes :
  // deletedFiles (fichiers supprimes) et deletedFolders (sous-dossiers et
  // dossier cible). Un echec I/O en cours de suppression peut laisser un
  // etat partiel (consequence documentee, ADR-0097).
  function deleteAccountFolder(username, segments) {
    if (!Array.isArray(segments) || segments.length < 1 || segments.length > MAX_FILE_SEGMENTS) {
      return { ok: false, status: 400, error: 'Dossier invalide.' };
    }
    const rel = segments.join('/');
    if (!isValidFolderPath(rel)) {
      return { ok: false, status: 400, error: 'Dossier invalide.' };
    }
    const parent = openAccountParentDir(username, segments);
    if (!parent.ok) {
      if (parent.reason === 'account') {
        return { ok: false, status: 404, error: 'Dossier du compte introuvable.' };
      }
      if (parent.reason === 'missing') {
        return { ok: false, status: 404, error: 'Dossier introuvable.' };
      }
      return { ok: false, status: 400, error: 'Dossier refuse.' };
    }
    const target = `/proc/self/fd/${parent.parentFd}/${parent.base}`;
    const dirFlags =
      fs.constants.O_RDONLY |
      (fs.constants.O_DIRECTORY || 0) |
      (fs.constants.O_NOFOLLOW || 0) |
      (fs.constants.O_NONBLOCK || 0);
    let targetFd = null;
    try {
      let stats;
      try {
        stats = fs.lstatSync(target);
      } catch {
        return { ok: false, status: 404, error: 'Dossier introuvable.' };
      }
      if (stats.isSymbolicLink()) {
        return { ok: false, status: 400, error: 'Dossier refuse (lien symbolique).' };
      }
      if (!stats.isDirectory()) {
        return { ok: false, status: 400, error: 'Dossier refuse (dossier attendu).' };
      }
      try {
        targetFd = fs.openSync(target, dirFlags);
      } catch {
        return { ok: false, status: 400, error: 'Dossier refuse.' };
      }
      let targetStats;
      let openedPath;
      try {
        targetStats = fs.fstatSync(targetFd);
        openedPath = fs.readlinkSync(`/proc/self/fd/${targetFd}`);
      } catch {
        return { ok: false, status: 400, error: 'Dossier refuse.' };
      }
      const expectedPath = path.join(parent.parentPath, parent.base);
      if (!targetStats.isDirectory() || openedPath !== expectedPath) {
        return { ok: false, status: 400, error: 'Dossier refuse.' };
      }
      const preflight = scanFolderForDeletion(
        targetFd,
        expectedPath,
        segments.length,
        maxFolderDeleteEntries,
        maxFolderDeleteDepth,
      );
      if (!preflight.ok) {
        return { ok: false, status: 400, error: preflight.error };
      }
      const counters = { deletedFiles: 0, deletedFolders: 0 };
      if (!executeFolderDeletion(targetFd, preflight.node, counters)) {
        return { ok: false, status: 500, error: 'Suppression impossible.' };
      }
      try {
        fs.closeSync(targetFd);
        targetFd = null;
      } catch {
        /* ignore */
      }
      try {
        fs.rmdirSync(target);
      } catch {
        return { ok: false, status: 500, error: 'Suppression impossible.' };
      }
      counters.deletedFolders += 1;
      return {
        ok: true,
        deletedFiles: counters.deletedFiles,
        deletedFolders: counters.deletedFolders,
      };
    } finally {
      if (targetFd !== null) {
        try {
          fs.closeSync(targetFd);
        } catch {
          /* ignore */
        }
      }
      closeFdsQuiet(parent.fds);
    }
  }

  function accountAttachmentStats(username) {
    const dirReal = resolveAccountDirRead(username);
    if (!dirReal) return { uploadCount: 0, totalBytes: 0 };
    let entries;
    try {
      entries = fs.readdirSync(dirReal, { withFileTypes: true });
    } catch {
      return { uploadCount: 0, totalBytes: 0 };
    }
    let uploadCount = 0;
    let totalBytes = 0;
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      const full = path.join(dirReal, entry.name);
      let stats;
      try {
        stats = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (!stats.isFile()) continue;
      totalBytes += stats.size;
      if (entry.name.startsWith('upload-')) uploadCount += 1;
    }
    return { uploadCount, totalBytes };
  }

  function attachmentQuotaExceeded(username, incomingSize) {
    const { uploadCount, totalBytes } = accountAttachmentStats(username);
    if (uploadCount >= MAX_UPLOAD_FILES) return true;
    if (totalBytes >= MAX_UPLOAD_TOTAL_BYTES) return true;
    if (incomingSize > 0 && totalBytes + incomingSize > MAX_UPLOAD_TOTAL_BYTES) return true;
    return false;
  }

  function acquireUploadSlot(username) {
    const current = uploadInFlight.get(username) || 0;
    if (current >= MAX_CONCURRENT_UPLOADS_PER_ACCOUNT) return false;
    uploadInFlight.set(username, current + 1);
    return true;
  }

  function releaseUploadSlot(username) {
    const current = uploadInFlight.get(username) || 0;
    if (current <= 1) uploadInFlight.delete(username);
    else uploadInFlight.set(username, current - 1);
  }

  function writeAttachmentFile(username, ext, data) {
    const dirReal = ensureAccountDir(username);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const name = `upload-${crypto.randomBytes(8).toString('hex')}${ext}`;
      const target = path.join(dirReal, name);
      if (path.dirname(target) !== dirReal || path.basename(target) !== name) {
        throw new Error('chemin de piece jointe refuse');
      }
      let fd = null;
      try {
        fd = fs.openSync(target, 'wx', 0o644);
        const stats = fs.fstatSync(fd);
        if (!stats.isFile()) throw new Error('cible non fichier');
        fs.writeFileSync(fd, data);
        fs.fchmodSync(fd, 0o644);
        fs.closeSync(fd);
        fd = null;
        return { name, size: data.length };
      } catch (err) {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            /* ignore */
          }
          try {
            fs.unlinkSync(target);
          } catch {
            /* ignore */
          }
        }
        if (err && err.code === 'EEXIST') continue;
        throw err;
      }
    }
    throw new Error('nom de piece jointe indisponible');
  }

  // Liste recursive bornee (4 segments max, donc 3 niveaux de dossiers) :
  // chaque dossier est ouvert par descripteur (O_DIRECTORY|O_NOFOLLOW), puis
  // enumere de facon bornee avec opendirSync sur /proc/self/fd/<dirfd> et une
  // boucle readSync entree par entree (aucun readdirSync : le dossier n'est
  // jamais materialise en memoire avant le controle du plafond), le Dir etant
  // ferme dans un finally. Chaque entree est inspectee par un seul lstat via
  // /proc/self/fd/<dirfd>/<nom> (sans suivre de lien : symlinks ignores), les
  // noms invalides/caches et extensions refusees sont ignores. Plafonds :
  // maxListedFiles fichiers renvoyes (500 par defaut), maxListedFolders
  // dossiers listes (200 par defaut) et maxListEntriesVisited entrees
  // parcourues (2000 par defaut) ; l'arret est immediat au plafond (aucune
  // lecture d'entree au-dela), les fichiers non listes restent sur disque et
  // servis par leur chemin. Les fichiers renvoyes sont des chemins relatifs
  // `dossier/sous-dossier/fichier.ext`, tries par chemin ; les dossiers
  // renvoyes sont les chemins relatifs de tous les dossiers reels rencontres
  // (y compris vides, 1 a 4 segments ; un dossier de 4 segments est liste
  // mais non parcouru), tries par chemin.
  function listAccountFiles(username) {
    const dir = openAccountDirFd(username);
    if (!dir.ok) return { files: [], folders: [] };
    const dirFlags =
      fs.constants.O_RDONLY |
      (fs.constants.O_DIRECTORY || 0) |
      (fs.constants.O_NOFOLLOW || 0) |
      (fs.constants.O_NONBLOCK || 0);
    const out = [];
    const folders = [];
    let visited = 0;
    let stopped = false;
    const walk = (dirFd, dirPath, prefix) => {
      if (stopped) return;
      let handle = null;
      try {
        handle = fs.opendirSync(`/proc/self/fd/${dirFd}`);
        for (;;) {
          if (stopped) return;
          if (visited >= maxListEntriesVisited) {
            stopped = true;
            return;
          }
          let entry;
          try {
            entry = handle.readSync();
          } catch {
            return;
          }
          if (entry === null) return;
          visited += 1;
          const name = entry.name;
          if (!isValidPathSegment(name)) continue;
          const segments = [...prefix, name];
          if (segments.length > MAX_FILE_SEGMENTS) continue;
          const target = `/proc/self/fd/${dirFd}/${name}`;
          let stats;
          try {
            stats = fs.lstatSync(target);
          } catch {
            continue;
          }
          if (stats.isSymbolicLink()) continue;
          if (stats.isDirectory()) {
            let subFd = null;
            try {
              subFd = fs.openSync(target, dirFlags);
              if (!fs.fstatSync(subFd).isDirectory()) continue;
              const openedPath = fs.readlinkSync(`/proc/self/fd/${subFd}`);
              const expected = path.join(dirPath, name);
              if (openedPath !== expected) continue;
              folders.push(segments.join('/'));
              if (folders.length >= maxListedFolders) {
                stopped = true;
                return;
              }
              if (segments.length < MAX_FILE_SEGMENTS) {
                walk(subFd, expected, segments);
              }
            } catch {
              /* dossier refuse ou illisible : ignore */
            } finally {
              if (subFd !== null) {
                try {
                  fs.closeSync(subFd);
                } catch {
                  /* ignore */
                }
              }
            }
            continue;
          }
          if (!stats.isFile()) continue;
          const rel = segments.join('/');
          if (!isValidFilePath(rel)) continue;
          out.push({
            name: rel,
            size: stats.size,
            modified: stats.mtime.toISOString(),
            type: logicalFileType(rel),
          });
          if (out.length >= maxListedFiles) {
            stopped = true;
            return;
          }
        }
      } catch {
        /* dossier refuse ou illisible : ignore */
      } finally {
        if (handle !== null) {
          try {
            handle.closeSync();
          } catch {
            /* ignore */
          }
        }
      }
    };
    try {
      walk(dir.fd, dir.path, []);
    } finally {
      try {
        fs.closeSync(dir.fd);
      } catch {
        /* ignore */
      }
    }
    out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    folders.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return { files: out, folders };
  }

  // Telechargement en flux (jamais de lecture complete en memoire) depuis le
  // descripteur deja ouvert ; Content-Length vient du fstat.
  function sendFileDownload(res, opened) {
    const spec = downloadFileSpec(opened.name);
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': spec.contentType,
      'Content-Length': String(opened.stats.size),
      'Content-Disposition': contentDisposition(spec.disposition, opened.name),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    };
    res.writeHead(200, headers);
    const stream = fs.createReadStream(opened.path, { fd: opened.fd, autoClose: true });
    stream.on('error', () => {
      if (!res.writableEnded) res.destroy();
    });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.pipe(res);
  }

  function acquireDownloadSlot(username) {
    const current = downloadInFlight.get(username) || 0;
    if (current >= MAX_CONCURRENT_DOWNLOADS_PER_ACCOUNT) return false;
    downloadInFlight.set(username, current + 1);
    return true;
  }

  function releaseDownloadSlot(username) {
    const current = downloadInFlight.get(username) || 0;
    if (current <= 1) downloadInFlight.delete(username);
    else downloadInFlight.set(username, current - 1);
  }

  // Archive ZIP en flux (methode store) de la selection : chaque fichier est
  // ouvert par openAccountFile (descripteur, O_NOFOLLOW, dossier du compte),
  // les absents/refuses sont ignores et comptes dans X-Files-Skipped. Aucune
  // lecture complete en memoire ; le total est plafonne avant le premier octet
  // puis controle pendant le flux. Le preflight ouvre chaque fichier, releve
  // ses stats et referme aussitot le descripteur : aucun fd n'est conserve
  // entre deux entrees. Pendant le flux, chaque fichier est rouvert juste a
  // temps puis referme avant l'entree suivante (O(1) fd par requete). Un
  // fichier disparu entre le preflight et sa lecture interrompt le flux.
  // Un seul telechargement ZIP simultane par compte (429 sinon).
  async function sendZipSelection(res, entries, archiveName) {
    const accounts = [...new Set(entries.map((entry) => entry.account))];
    const acquired = [];
    const releaseSlots = () => {
      while (acquired.length > 0) releaseDownloadSlot(acquired.pop());
    };
    for (const username of accounts) {
      if (!acquireDownloadSlot(username)) {
        releaseSlots();
        sendJson(res, 429, {
          ok: false,
          error:
            "Un autre téléchargement d'archive est déjà en cours. Réessayez dans un instant.",
        });
        return;
      }
      acquired.push(username);
    }
    try {
      // Preflight : stats de chaque entree, aucun descripteur conserve.
      const selected = [];
      let skipped = 0;
      let totalBytes = 0;
      for (const entry of entries) {
        if (!isSafeZipEntryName(entry.entryName)) {
          skipped += 1;
          continue;
        }
        const file = openAccountFile(entry.account, entry.name);
        if (!file.ok) {
          skipped += 1;
          continue;
        }
        const stats = file.stats;
        try {
          fs.closeSync(file.fd);
        } catch {
          /* ignore */
        }
        totalBytes += stats.size;
        selected.push({
          account: entry.account,
          name: entry.name,
          entryName: entry.entryName,
          stats,
        });
      }
      const skippedHeaders = { 'X-Files-Skipped': String(skipped) };
      if (selected.length === 0) {
        sendJson(res, 404, { ok: false, error: 'Fichier introuvable.' }, skippedHeaders);
        return;
      }
      if (totalBytes > MAX_DOWNLOAD_TOTAL_BYTES) {
        sendJson(
          res,
          413,
          { ok: false, error: 'Sélection trop volumineuse (max 100 Mo).' },
          skippedHeaders,
        );
        return;
      }
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDisposition('attachment', archiveName),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'X-Files-Skipped': String(skipped),
      });
      let clientClosed = false;
      const onResClose = () => {
        clientClosed = true;
      };
      res.on('close', onResClose);
      res.on('error', onResClose);
      const central = [];
      let offset = 0;
      let dataWritten = 0;
      try {
        for (const item of selected) {
          if (clientClosed || res.destroyed) throw new Error('reponse fermee');
          // Reouverture juste a temps : le descripteur n'est ouvert que pour
          // la duree de cette entree.
          const reopened = openAccountFile(item.account, item.name);
          if (!reopened.ok) throw new Error('fichier indisponible');
          let fd = reopened.fd;
          let stream;
          try {
            stream = fs.createReadStream(reopened.path, { fd, autoClose: true });
            fd = null;
          } catch (err) {
            try {
              fs.closeSync(fd);
            } catch {
              /* ignore */
            }
            throw err;
          }
          const nameBuf = Buffer.from(item.entryName, 'utf8');
          const dos = zipDosDateTime(item.stats.mtime);
          const localOffset = offset;
          const local = Buffer.alloc(30);
          local.writeUInt32LE(ZIP_LOCAL_SIG, 0);
          local.writeUInt16LE(20, 4);
          local.writeUInt16LE(ZIP_FLAGS, 6);
          local.writeUInt16LE(0, 8);
          local.writeUInt16LE(dos.time, 10);
          local.writeUInt16LE(dos.date, 12);
          local.writeUInt32LE(0, 14);
          local.writeUInt32LE(0, 18);
          local.writeUInt32LE(0, 22);
          local.writeUInt16LE(nameBuf.length, 26);
          local.writeUInt16LE(0, 28);
          let crc = 0;
          let size = 0;
          const onStreamResClose = () => {
            if (!stream.destroyed) stream.destroy();
          };
          res.once('close', onStreamResClose);
          try {
            await writeZipChunk(res, local);
            await writeZipChunk(res, nameBuf);
            offset += 30 + nameBuf.length;
            for await (const chunk of stream) {
              if (clientClosed || res.destroyed) throw new Error('reponse fermee');
              crc = crc32Update(crc, chunk);
              size += chunk.length;
              dataWritten += chunk.length;
              if (dataWritten > MAX_DOWNLOAD_TOTAL_BYTES) {
                throw new Error('selection trop volumineuse');
              }
              await writeZipChunk(res, chunk);
            }
          } finally {
            res.removeListener('close', onStreamResClose);
            await new Promise((resolve) => {
              if (stream.closed) {
                resolve();
                return;
              }
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                resolve();
              };
              stream.once('close', finish);
              try {
                stream.destroy();
              } catch {
                finish();
              }
            });
          }
          offset += size;
          const descriptor = Buffer.alloc(16);
          descriptor.writeUInt32LE(ZIP_DESCRIPTOR_SIG, 0);
          descriptor.writeUInt32LE(crc >>> 0, 4);
          descriptor.writeUInt32LE(size >>> 0, 8);
          descriptor.writeUInt32LE(size >>> 0, 12);
          await writeZipChunk(res, descriptor);
          offset += 16;
          central.push({ nameBuf, dos, crc: crc >>> 0, size, localOffset });
        }
        const centralOffset = offset;
        for (const entry of central) {
          const header = Buffer.alloc(46);
          header.writeUInt32LE(ZIP_CENTRAL_SIG, 0);
          header.writeUInt16LE(20, 4);
          header.writeUInt16LE(20, 6);
          header.writeUInt16LE(ZIP_FLAGS, 8);
          header.writeUInt16LE(0, 10);
          header.writeUInt16LE(entry.dos.time, 12);
          header.writeUInt16LE(entry.dos.date, 14);
          header.writeUInt32LE(entry.crc, 16);
          header.writeUInt32LE(entry.size, 20);
          header.writeUInt32LE(entry.size, 24);
          header.writeUInt16LE(entry.nameBuf.length, 28);
          header.writeUInt16LE(0, 30);
          header.writeUInt16LE(0, 32);
          header.writeUInt16LE(0, 34);
          header.writeUInt16LE(0, 36);
          header.writeUInt32LE(0, 38);
          header.writeUInt32LE(entry.localOffset, 42);
          await writeZipChunk(res, header);
          await writeZipChunk(res, entry.nameBuf);
          offset += 46 + entry.nameBuf.length;
        }
        const centralSize = offset - centralOffset;
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(ZIP_EOCD_SIG, 0);
        eocd.writeUInt16LE(0, 4);
        eocd.writeUInt16LE(0, 6);
        eocd.writeUInt16LE(central.length, 8);
        eocd.writeUInt16LE(central.length, 10);
        eocd.writeUInt32LE(centralSize, 12);
        eocd.writeUInt32LE(centralOffset, 16);
        eocd.writeUInt16LE(0, 20);
        await writeZipChunk(res, eocd);
        res.end();
      } catch {
        if (!res.destroyed) res.destroy();
      } finally {
        res.removeListener('close', onResClose);
        res.removeListener('error', onResClose);
      }
    } finally {
      releaseSlots();
    }
  }

  function handleFilesPageGet(req, res, sess) {
    const authed = requireAuthPage(sess, res);
    if (!authed) return;
    const listing = listAccountFiles(authed.account.username);
    sendHtml(
      res,
      200,
      renderFilesPage({
        account: authed.account,
        csrf: authed.csrf,
        files: listing.files,
        folders: listing.folders,
      }),
    );
  }

  function handleMeFilesList(req, res, sess) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const listing = listAccountFiles(authed.account.username);
    sendJson(res, 200, {
      ok: true,
      account: authed.account.username,
      files: listing.files,
      folders: listing.folders,
    });
  }

  function decodePathSegment(raw) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return null;
    }
  }

  // Decode un chemin relatif dans l'URL : decoupage sur `/` AVANT decodage,
  // chaque segment decode separement (un `%2F` decode en `/` est refuse), puis
  // validation du chemin complet. Retourne null si invalide.
  function decodeFilePath(rawPath) {
    if (typeof rawPath !== 'string' || rawPath.length === 0) return null;
    const rawSegments = rawPath.split('/');
    if (rawSegments.length < 1 || rawSegments.length > MAX_FILE_SEGMENTS) return null;
    const segments = [];
    for (const rawSegment of rawSegments) {
      if (rawSegment.length === 0) return null;
      const decoded = decodePathSegment(rawSegment);
      if (decoded === null || decoded.length === 0) return null;
      if (decoded.includes('/') || decoded.includes('\\')) return null;
      if (decoded.includes('\u0000')) return null;
      segments.push(decoded);
    }
    const joined = segments.join('/');
    return isValidFilePath(joined) ? joined : null;
  }

  function handleMeFileDownload(req, res, sess, pathname) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = pathname.slice('/api/me/files/'.length);
    const name = decodeFilePath(raw);
    if (name === null) {
      sendJson(res, 400, { ok: false, error: 'Nom de fichier invalide.' });
      return;
    }
    const opened = openAccountFile(authed.account.username, name);
    if (!opened.ok) {
      sendJson(res, opened.status, {
        ok: false,
        error: opened.status === 400 ? 'Nom de fichier invalide.' : 'Fichier introuvable.',
      });
      return;
    }
    sendFileDownload(res, opened);
  }

  function handleAdminFilesPage(req, res, sess) {
    const list = Object.values(accounts).sort((a, b) => a.username.localeCompare(b.username));
    const groups = list.map((item) => {
      const listing = listAccountFiles(item.username);
      return { item, files: listing.files, folders: listing.folders };
    });
    sendHtml(
      res,
      200,
      renderAdminFilesPage({
        account: sess.account,
        csrf: sess.csrf,
        groups,
      }),
    );
  }

  function handleAdminFilesApi(req, res, sess, pathname) {
    const rest = pathname.slice('/api/admin/files/'.length);
    // Decoupage avant decodage : premier segment = compte, suite = chemin
    // relatif du fichier (1 a 4 segments, chaque segment decode separement).
    const slash = rest.indexOf('/');
    const rawAccount = slash === -1 ? rest : rest.slice(0, slash);
    const username = decodePathSegment(rawAccount);
    if (username === null || !isValidUsername(username)) {
      sendJson(res, 404, { ok: false, error: 'Compte introuvable.' });
      return;
    }
    if (!accounts[username]) {
      sendJson(res, 404, { ok: false, error: 'Compte introuvable.' });
      return;
    }
    if (slash === -1) {
      const listing = listAccountFiles(username);
      sendJson(res, 200, {
        ok: true,
        account: username,
        files: listing.files,
        folders: listing.folders,
      });
      return;
    }
    const rawPath = rest.slice(slash + 1);
    const name = decodeFilePath(rawPath);
    if (name === null) {
      sendJson(res, 400, { ok: false, error: 'Nom de fichier invalide.' });
      return;
    }
    const opened = openAccountFile(username, name);
    if (!opened.ok) {
      sendJson(res, opened.status, {
        ok: false,
        error: opened.status === 400 ? 'Nom de fichier invalide.' : 'Fichier introuvable.',
      });
      return;
    }
    sendFileDownload(res, opened);
  }

  const MAX_DELETE_BATCH = 100;

  function validateDeleteNames(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'Liste de noms requise.' };
    }
    const names = data.names;
    if (!Array.isArray(names) || names.length < 1 || names.length > MAX_DELETE_BATCH) {
      return {
        ok: false,
        error: `Liste de noms invalide (1 a ${MAX_DELETE_BATCH} fichiers).`,
      };
    }
    const seen = new Set();
    for (const name of names) {
      if (typeof name !== 'string' || !isValidFilePath(name)) {
        return { ok: false, error: 'Nom de fichier invalide.' };
      }
      if (seen.has(name)) {
        return { ok: false, error: 'Nom de fichier en double.' };
      }
      seen.add(name);
    }
    return { ok: true, names };
  }

  function validateThreadDeleteIds(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'Liste de discussions requise.' };
    }
    const ids = data.ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_THREADS_PER_ACCOUNT) {
      return {
        ok: false,
        error: `Liste de discussions invalide (1 a ${MAX_THREADS_PER_ACCOUNT} entrees).`,
      };
    }
    const seen = new Set();
    for (const id of ids) {
      if (typeof id !== 'string' || !THREAD_ID_RE.test(id)) {
        return { ok: false, error: 'Identifiant de discussion invalide.' };
      }
      if (seen.has(id)) {
        return { ok: false, error: 'Discussion en double.' };
      }
      seen.add(id);
    }
    return { ok: true, ids };
  }

  function validateAdminDeleteItems(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'Liste de fichiers requise.' };
    }
    const items = data.items;
    if (!Array.isArray(items) || items.length < 1 || items.length > MAX_DELETE_BATCH) {
      return {
        ok: false,
        error: `Liste de fichiers invalide (1 a ${MAX_DELETE_BATCH} entrees).`,
      };
    }
    const seen = new Set();
    const out = [];
    for (const item of items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { ok: false, error: 'Entree de fichier invalide.' };
      }
      const { account, name } = item;
      if (
        typeof account !== 'string' ||
        !isValidUsername(account) ||
        !Object.prototype.hasOwnProperty.call(accounts, account)
      ) {
        return { ok: false, error: 'Compte introuvable.' };
      }
      if (typeof name !== 'string' || !isValidFilePath(name)) {
        return { ok: false, error: 'Nom de fichier invalide.' };
      }
      const key = `${account}\u0000${name}`;
      if (seen.has(key)) {
        return { ok: false, error: 'Fichier en double.' };
      }
      seen.add(key);
      out.push({ account, name });
    }
    return { ok: true, items: out };
  }

  async function handleMeFilesDelete(req, res, sess, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const username = authed.account.username;
    const checked = validateDeleteNames(data);
    if (!checked.ok) {
      logAuth({ event: 'file_delete', account: username, result: 'error', ip });
      sendJson(res, 400, { ok: false, error: checked.error });
      return;
    }
    const deleted = [];
    const errors = [];
    for (const name of checked.names) {
      const outcome = deleteAccountFile(username, name);
      if (outcome.ok) deleted.push(name);
      else errors.push({ name, error: outcome.error });
    }
    logAuth({
      event: 'file_delete',
      account: username,
      result: errors.length === 0 ? 'ok' : 'error',
      ip,
    });
    sendJson(res, 200, { ok: true, deleted, errors });
  }

  async function handleAdminFilesDelete(req, res, sess, ip) {
    const raw = await readBody(req, MAX_API_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    if (!guardOriginAndCsrfJson(req, res, sess, data)) return;
    const actor = sess.account.username;
    const checked = validateAdminDeleteItems(data);
    if (!checked.ok) {
      logAuth({
        event: 'admin_file_delete',
        actor,
        account: '-',
        result: 'error',
        ip,
      });
      sendJson(res, 400, { ok: false, error: checked.error });
      return;
    }
    const deleted = [];
    const errors = [];
    for (const item of checked.items) {
      const outcome = deleteAccountFile(item.account, item.name);
      if (outcome.ok) {
        deleted.push({ account: item.account, name: item.name });
        logAuth({
          event: 'admin_file_delete',
          actor,
          account: item.account,
          result: 'ok',
          ip,
        });
      } else {
        errors.push({ account: item.account, name: item.name, error: outcome.error });
        logAuth({
          event: 'admin_file_delete',
          actor,
          account: item.account,
          result: 'error',
          ip,
        });
      }
    }
    sendJson(res, 200, { ok: true, deleted, errors });
  }

  // Suppression recursive d'un dossier (ADR-0097) : corps {path}. 401/403 par
  // requireAuthApi/guardOriginAndCsrfJson, 400 sur corps ou chemin invalide
  // ou refus de contenu, 404 dossier introuvable. Aucun chemin ni contenu
  // dans auth.log.
  async function handleMeFoldersDelete(req, res, sess, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const username = authed.account.username;
    const validBody = data !== null && typeof data === 'object' && !Array.isArray(data);
    const path = validBody && typeof data.path === 'string' ? data.path : null;
    if (!validBody || path === null || !isValidFolderPath(path)) {
      logAuth({ event: 'folder_delete', account: username, result: 'error', ip });
      sendJson(res, 400, { ok: false, error: 'Dossier invalide.' });
      return;
    }
    const outcome = deleteAccountFolder(username, path.split('/'));
    if (!outcome.ok) {
      logAuth({ event: 'folder_delete', account: username, result: 'error', ip });
      sendJson(res, outcome.status || 400, { ok: false, error: outcome.error });
      return;
    }
    logAuth({ event: 'folder_delete', account: username, result: 'ok', ip });
    sendJson(res, 200, {
      ok: true,
      deletedFiles: outcome.deletedFiles,
      deletedFolders: outcome.deletedFolders,
    });
  }

  // Suppression recursive d'un dossier d'un compte par l'admin : corps
  // {account, path}. Compte existant obligatoire, memes controles et memes
  // protections que la route membre.
  async function handleAdminFoldersDelete(req, res, sess, ip) {
    const raw = await readBody(req, MAX_API_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    if (!guardOriginAndCsrfJson(req, res, sess, data)) return;
    const actor = sess.account.username;
    const validBody = data !== null && typeof data === 'object' && !Array.isArray(data);
    const account = validBody && typeof data.account === 'string' ? data.account : null;
    const path = validBody && typeof data.path === 'string' ? data.path : null;
    const accountValid =
      account !== null &&
      isValidUsername(account) &&
      Object.prototype.hasOwnProperty.call(accounts, account);
    if (!validBody) {
      logAuth({ event: 'admin_folder_delete', actor, account: '-', result: 'error', ip });
      sendJson(res, 400, { ok: false, error: 'Dossier invalide.' });
      return;
    }
    if (!accountValid) {
      logAuth({ event: 'admin_folder_delete', actor, account: '-', result: 'error', ip });
      sendJson(res, 400, { ok: false, error: 'Compte introuvable.' });
      return;
    }
    if (path === null || !isValidFolderPath(path)) {
      logAuth({ event: 'admin_folder_delete', actor, account, result: 'error', ip });
      sendJson(res, 400, { ok: false, error: 'Dossier invalide.' });
      return;
    }
    const outcome = deleteAccountFolder(account, path.split('/'));
    if (!outcome.ok) {
      logAuth({ event: 'admin_folder_delete', actor, account, result: 'error', ip });
      sendJson(res, outcome.status || 400, { ok: false, error: outcome.error });
      return;
    }
    logAuth({ event: 'admin_folder_delete', actor, account, result: 'ok', ip });
    sendJson(res, 200, {
      ok: true,
      deletedFiles: outcome.deletedFiles,
      deletedFolders: outcome.deletedFolders,
    });
  }

  // Telechargement de la selection en archive ZIP (membre : son dossier ;
  // admin : chemins <compte>/<nom>). Memes controles que les suppressions ;
  // aucun evenement auth.log (comme le telechargement unitaire).
  async function handleMeFilesDownload(req, res, sess) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const checked = validateDeleteNames(data);
    if (!checked.ok) {
      sendJson(res, 400, { ok: false, error: checked.error });
      return;
    }
    const entries = checked.names.map((name) => ({
      account: authed.account.username,
      name,
      entryName: name,
    }));
    await sendZipSelection(res, entries, 'atelier-fichiers.zip');
  }

  async function handleAdminFilesDownload(req, res, sess) {
    const raw = await readBody(req, MAX_API_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    if (!guardOriginAndCsrfJson(req, res, sess, data)) return;
    const checked = validateAdminDeleteItems(data);
    if (!checked.ok) {
      sendJson(res, 400, { ok: false, error: checked.error });
      return;
    }
    const entries = checked.items.map((item) => ({
      account: item.account,
      name: item.name,
      entryName: `${item.account}/${item.name}`,
    }));
    await sendZipSelection(res, entries, 'atelier-fichiers-comptes.zip');
  }

  async function createOpencodeSessionFor(account) {
    const directory = ensureAccountDir(account.username);
    const data = await opencodeRequest('POST', '/api/session', {
      body: { agent: OPENCODE_AGENT, location: { directory } },
    });
    const id = data?.data?.id ?? data?.id;
    if (typeof id !== 'string' || id.length === 0) {
      throw new OpencodeError('http', 'Session OpenCode sans identifiant.');
    }
    return id;
  }

  function generateThreadId(account, extraIds = []) {
    const used = new Set();
    if (account && Array.isArray(account.threads)) {
      for (const thread of account.threads) {
        if (thread && typeof thread.id === 'string') used.add(thread.id);
      }
    }
    for (const id of extraIds) {
      if (typeof id === 'string') used.add(id);
    }
    for (;;) {
      const id = crypto.randomBytes(12).toString('base64url');
      if (THREAD_ID_RE.test(id) && !used.has(id)) return id;
    }
  }

  function latestThreadFor(account) {
    const threads = account && Array.isArray(account.threads) ? account.threads : [];
    let latest = null;
    for (const thread of threads) {
      if (!thread || typeof thread !== 'object') continue;
      if (!latest || String(thread.lastAt || '') >= String(latest.lastAt || '')) latest = thread;
    }
    return latest;
  }

  function findThreadById(account, threadId) {
    if (!account || typeof threadId !== 'string' || !THREAD_ID_RE.test(threadId)) return null;
    const threads = Array.isArray(account.threads) ? account.threads : [];
    return threads.find((thread) => thread && thread.id === threadId) || null;
  }

  function syncLegacyMirror(account) {
    const latest = latestThreadFor(account);
    const mirror = latest && latest.opencodeSessionId ? latest.opencodeSessionId : null;
    if (account.opencodeSessionId !== mirror) account.opencodeSessionId = mirror;
  }

  function normalizeAccountThreads(record) {
    const hadArray = Array.isArray(record.threads);
    const raw = hadArray ? record.threads : [];
    let changed = !hadArray;
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        changed = true;
        continue;
      }
      let id =
        typeof item.id === 'string' && THREAD_ID_RE.test(item.id) && !seen.has(item.id)
          ? item.id
          : null;
      if (!id) {
        id = generateThreadId(record, [...seen]);
        changed = true;
      }
      seen.add(id);
      const sessionId =
        typeof item.opencodeSessionId === 'string' && item.opencodeSessionId
          ? item.opencodeSessionId
          : null;
      const title = deriveThreadTitle(typeof item.title === 'string' ? item.title : '');
      const fallbackTs =
        typeof record.createdAt === 'string' && record.createdAt
          ? record.createdAt
          : new Date(now()).toISOString();
      const createdAt =
        typeof item.createdAt === 'string' && item.createdAt ? item.createdAt : fallbackTs;
      const lastAt =
        typeof item.lastAt === 'string' && item.lastAt ? item.lastAt : createdAt;
      const normalized = { id, opencodeSessionId: sessionId, title, createdAt, lastAt };
      if (item.titleManual === true) normalized.titleManual = true;
      if (JSON.stringify(normalized) !== JSON.stringify(item)) changed = true;
      out.push(normalized);
    }
    if (out.length === 0 && typeof record.opencodeSessionId === 'string' && record.opencodeSessionId) {
      const ts =
        typeof record.createdAt === 'string' && record.createdAt
          ? record.createdAt
          : new Date(now()).toISOString();
      out.push({
        id: generateThreadId(record, out.map((thread) => thread.id)),
        opencodeSessionId: record.opencodeSessionId,
        title: MIGRATED_THREAD_TITLE,
        createdAt: ts,
        lastAt: typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : ts,
      });
      changed = true;
    }
    const latest = latestThreadFor({ threads: out });
    const mirror = latest && latest.opencodeSessionId ? latest.opencodeSessionId : null;
    if (record.opencodeSessionId !== mirror) {
      record.opencodeSessionId = mirror;
      changed = true;
    }
    if (!hadArray || JSON.stringify(record.threads) !== JSON.stringify(out)) {
      record.threads = out;
      changed = true;
    }
    return changed;
  }

  function serializeThread(thread, busy) {
    return {
      id: thread.id,
      title: thread.title || DEFAULT_THREAD_TITLE,
      createdAt: thread.createdAt || '',
      lastAt: thread.lastAt || '',
      busy: Boolean(busy),
    };
  }

  function getAccountRuntime(username) {
    let runtime = appStates.get(username);
    if (!runtime) {
      runtime = {
        busyThreadId: null,
        turn: null,
        // Verrou par fil pendant l'attente de l'interruption d'un arret
        // (ADR-0104) ; l'identite monotone des tours vit sur l'etat du fil
        // (`state.turnSerial`).
        stoppingThreads: new Set(),
        threads: new Map(),
      };
      appStates.set(username, runtime);
    }
    return runtime;
  }

  function lastUserMessageIndex(list) {
    if (!Array.isArray(list)) return -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const message = list[i];
      if (message && message.role !== 'assistant') return i;
    }
    return -1;
  }

  function setStateMessages(state, list) {
    state.messages = Array.isArray(list) ? list : [];
    if (typeof state.turnId === 'string') {
      const boundary = lastUserMessageIndex(state.messages);
      state.turnBoundary = boundary >= 0 ? boundary : null;
    }
  }

  function resetThreadRuntimeState(state) {
    state.messages = [];
    state.lastError = null;
    state.recovering = false;
    state.historyUnavailable = false;
    state.recoveryUnknownProbes = 0;
    state.warningSettled = false;
    state.warningUnknownProbes = 0;
    state.promptAccepted = false;
    state.turnBoundary = null;
    state.stoppedTurn = false;
  }

  function getThreadRuntime(username, threadId) {
    const runtime = getAccountRuntime(username);
    let state = runtime.threads.get(threadId);
    if (!state) {
      state = {
        messages: [],
        lastError: null,
        recovering: false,
        historyUnavailable: false,
        recoveryUnknownProbes: 0,
        warningSettled: false,
        warningUnknownProbes: 0,
        promptAccepted: false,
        stoppedTurn: false,
        generation: 0,
        turnSerial: 0,
        turnSeq: 0,
        turnId: null,
        turnBoundary: null,
      };
      runtime.threads.set(threadId, state);
    }
    return state;
  }

  function touchThreadState(state) {
    state.generation = (Number.isInteger(state.generation) ? state.generation : 0) + 1;
  }

  function historyKey(username, threadId) {
    return `${username}:${threadId}`;
  }

  function dropThreadRuntime(username, threadId) {
    const runtime = appStates.get(username);
    if (runtime) runtime.threads.delete(threadId);
    historyAttempts.delete(historyKey(username, threadId));
  }

  function clearAccountHistoryAttempts(username) {
    const prefix = `${username}:`;
    for (const key of [...historyAttempts.keys()]) {
      if (key.startsWith(prefix)) historyAttempts.delete(key);
    }
  }

  function isAccountBusy(username) {
    const runtime = appStates.get(username);
    return Boolean(runtime && runtime.busyThreadId);
  }

  function isThreadBusy(username, threadId) {
    const runtime = appStates.get(username);
    return Boolean(runtime && runtime.busyThreadId === threadId);
  }

  async function ensureThreadSession(account, thread) {
    if (!thread) throw new OpencodeError('gone', 'Discussion indisponible.');
    if (typeof thread.opencodeSessionId === 'string' && thread.opencodeSessionId) {
      return thread.opencodeSessionId;
    }
    const id = await createOpencodeSessionFor(account);
    thread.opencodeSessionId = id;
    account.updatedAt = new Date(now()).toISOString();
    syncLegacyMirror(account);
    saveAccounts();
    return id;
  }

  function clearThreadSessionMapping(account, thread) {
    if (!thread) return null;
    const id = thread.opencodeSessionId;
    if (!id) return null;
    activityCache.delete(id);
    activityInFlight.delete(id);
    draftAccumulators.delete(id);
    thread.opencodeSessionId = null;
    account.updatedAt = new Date(now()).toISOString();
    syncLegacyMirror(account);
    saveAccounts();
    return id;
  }

  function ensureDefaultThread(account) {
    const existing = latestThreadFor(account);
    if (existing) return existing;
    const ts = new Date(now()).toISOString();
    const thread = {
      id: generateThreadId(account),
      opencodeSessionId: null,
      title: DEFAULT_THREAD_TITLE,
      createdAt: ts,
      lastAt: ts,
    };
    if (!Array.isArray(account.threads)) account.threads = [];
    account.threads.push(thread);
    account.updatedAt = ts;
    syncLegacyMirror(account);
    saveAccounts();
    return thread;
  }

  function forgetOpencodeSessionCaches(sessionId) {
    if (!sessionId) return;
    activityCache.delete(sessionId);
    activityInFlight.delete(sessionId);
    draftAccumulators.delete(sessionId);
  }

  function deleteOpencodeSessionBestEffort(sessionId) {
    if (!sessionId) return;
    // Purge le cache d'activite de cette session (supprimee ou remplacee).
    forgetOpencodeSessionCaches(sessionId);
    void opencodeRequest('DELETE', `/api/session/${encodeURIComponent(sessionId)}`, {
      timeoutMs: 5000,
    }).catch(() => {
      /* best effort */
    });
  }

  // Arret d'un tour (ADR-0104) : `POST /api/session/<id>/interrupt` du serveur
  // OpenCode 2.7.0 (aucune route `abort`), qui repond `{interrupted:boolean}`,
  // `false` quand rien ne tournait. Sans corps : la route ne prend qu'un
  // parametre de requete optionnel `resume`. Leve une OpencodeError ; a
  // l'appelant de decider (best effort cote arret de tour).
  async function interruptOpencodeSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return false;
    const payload = await opencodeRequest(
      'POST',
      `/api/session/${encodeURIComponent(sessionId)}/interrupt`,
      { timeoutMs: Math.min(opencodeRequestTimeoutMs, stopTimeoutMs), sessionGone: true },
    );
    const info =
      payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object'
        ? payload.data
        : payload;
    return Boolean(info && info.interrupted);
  }

  // Vidage des mappings de session d'un compte (desactivation admin et reset
  // de session admin) : fils visibles ET fils masques (ADR-0089) portent
  // chacun un opencodeSessionId, tous doivent etre purges.
  function clearAccountThreadSessions(account) {
    if (!account) return;
    const seen = new Set();
    for (const list of [account.threads, account.hiddenThreads]) {
      if (!Array.isArray(list)) continue;
      for (const thread of list) {
        if (!thread || typeof thread !== 'object') continue;
        const dropped = thread.opencodeSessionId;
        if (typeof dropped === 'string' && dropped && !seen.has(dropped)) {
          seen.add(dropped);
          deleteOpencodeSessionBestEffort(dropped);
        }
        thread.opencodeSessionId = null;
      }
    }
  }

  async function fetchOpencodeSessionBusy(sessionId, timeoutMs) {
    const options = {};
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      options.timeoutMs = Math.max(1, Math.min(opencodeRequestTimeoutMs, timeoutMs));
    }
    try {
      const payload = await opencodeRequest(
        'GET',
        `/api/session/${encodeURIComponent(sessionId)}`,
        options,
      );
      const info =
        payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object'
          ? payload.data
          : payload;
      return sessionBusyFromInfo(info);
    } catch {
      return null;
    }
  }

  async function fetchOpencodeMessages(sessionId, limit = 50, timeoutMs, sessionGone = false) {
    const options = {};
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      options.timeoutMs = Math.max(1, Math.min(opencodeRequestTimeoutMs, timeoutMs));
    }
    if (sessionGone) options.sessionGone = true;
    const data = await opencodeRequest(
      'GET',
      `/api/session/${encodeURIComponent(sessionId)}/message?order=desc&limit=${limit}`,
      options,
    );
    return extractOpencodeMessages(data);
  }

  async function fetchThreadActivity(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    const cached = activityCache.get(sessionId);
    if (cached && Date.now() - cached.at < activityCacheMs) {
      return { activity: cached.activity, draft: cached.draft };
    }
    const inFlight = activityInFlight.get(sessionId);
    if (inFlight) return inFlight;
    let task = null;
    task = (async () => {
      let activity = null;
      let draft = null;
      const previousEntry = draftAccumulators.get(sessionId);
      let draftState = previousEntry ? previousEntry.state : null;
      try {
        const data = await opencodeRequest(
          'GET',
          `/api/session/${encodeURIComponent(sessionId)}/message?order=desc&limit=${DRAFT_READ_LIMIT}`,
          { timeoutMs: Math.min(opencodeRequestTimeoutMs, activityTimeoutMs) },
        );
        activity = deriveActivityFromMessages(data);
        const accumulated = accumulateDraftFromMessages(data, draftState);
        draft = accumulated.draft;
        draftState = accumulated.state;
      } catch {
        activity = null;
        // Erreur transitoire : le brouillon deja accumule n'est pas efface.
        const preserved = accumulateDraftFromMessages([], draftState);
        draft = preserved.draft;
        draftState = preserved.state;
      }
      // Une session purgee/remplacee pendant l activite ne doit pas etre
      // reecrite par une reponse tardive : ne mettre en cache que si cette
      // promesse est toujours celle enregistree pour la session.
      if (activityInFlight.get(sessionId) === task) {
        if (activityCache.size >= 256) {
          const current = Date.now();
          for (const [key, entry] of activityCache) {
            if (current - entry.at >= activityCacheMs) activityCache.delete(key);
          }
          if (activityCache.size >= 256) activityCache.clear();
        }
        activityCache.set(sessionId, { at: Date.now(), activity, draft });
        if (draftState) {
          if (
            draftAccumulators.size >= DRAFT_ACCUMULATOR_MAX_SESSIONS &&
            !draftAccumulators.has(sessionId)
          ) {
            const current = Date.now();
            for (const [key, entry] of draftAccumulators) {
              if (current - entry.at >= activityCacheMs) draftAccumulators.delete(key);
            }
            if (draftAccumulators.size >= DRAFT_ACCUMULATOR_MAX_SESSIONS) {
              draftAccumulators.clear();
            }
          }
          draftAccumulators.set(sessionId, { at: Date.now(), state: draftState });
        } else {
          draftAccumulators.delete(sessionId);
        }
      }
      return { activity, draft };
    })();
    activityInFlight.set(sessionId, task);
    try {
      return await task;
    } finally {
      if (activityInFlight.get(sessionId) === task) activityInFlight.delete(sessionId);
    }
  }

  // Recharge l'historique d'un fil depuis OpenCode apres un redemarrage ou un
  // timeout de tour, avec un delai court borne et une memoire par fil (TTL)
  // pour eviter qu'un polling de 1,2 s n'appelle OpenCode a chaque requete.
  // `force` (bouton Rafraichir) ignore le retour anticipe, le TTL et
  // `warningSettled`, et sonde toujours l'etat de la session OpenCode.
  async function hydrateThreadHistory(account, thread, state, { force = false } = {}) {
    if (!account || !thread || !state) return;
    if (typeof thread.opencodeSessionId !== 'string' || !thread.opencodeSessionId) {
      state.historyUnavailable = false;
      return;
    }
    const username = account.username;
    if (isThreadBusy(username, thread.id)) return;
    const messages = Array.isArray(state.messages) ? state.messages : [];
    const recovering = state.recovering === true;
    // Un fil qui ne porte que l'avertissement "sans reponse" (dernier message
    // user sans reponse assistant, fil libre) continue a etre reinterroge au
    // rythme du TTL : la vraie reponse arrivee plus tard doit etre recuperee.
    const waitingWarning =
      !recovering &&
      state.lastError === NO_REPLY_WARNING &&
      messagesAwaitAssistantReply(messages);
    if (!force) {
      if (messages.length > 0 && !recovering) {
        if (!waitingWarning) return;
        // Session deja constatee au repos sans reponse assistant : plus aucune
        // relecture periodique (l'avertissement reste affiche).
        if (state.warningSettled === true) return;
      }
    }
    const key = historyKey(username, thread.id);
    const existing = historyInFlight.get(key);
    if (existing) {
      try {
        await existing;
      } catch {
        /* deja traite par la requete en cours */
      }
      if (!force) return;
    }
    if (!force) {
      const lastAt = historyAttempts.get(key);
      if (typeof lastAt === 'number' && Date.now() - lastAt < historyRefreshMs) return;
    }
    historyAttempts.set(key, Date.now());
    const sessionId = thread.opencodeSessionId;
    const startGeneration = Number.isInteger(state.generation) ? state.generation : 0;
    const task = (async () => {
      const wasRecovering = state.recovering === true;
      const wasWaitingWarning = waitingWarning;
      const needsProbe = force || wasRecovering || wasWaitingWarning;
      let sessionBusy = null;
      let unknownProbes = 0;
      let probeExhausted = false;
      if (needsProbe) {
        const counterField =
          wasRecovering || force ? 'recoveryUnknownProbes' : 'warningUnknownProbes';
        unknownProbes = Number.isInteger(state[counterField]) ? state[counterField] : 0;
        if (unknownProbes >= recoveryMaxProbes) {
          probeExhausted = true;
        } else {
          // Sonde d'abord : la lecture des messages qui suit est posterieure
          // a la sonde, donc une reponse arrivee juste avant la sonde est vue
          // et ne declenche jamais l'avertissement sur un instantane perime.
          sessionBusy = await fetchOpencodeSessionBusy(
            sessionId,
            Math.min(opencodeRequestTimeoutMs, historyTimeoutMs),
          );
          if (sessionBusy === null) {
            unknownProbes += 1;
            if (unknownProbes >= recoveryMaxProbes) probeExhausted = true;
          }
        }
      }
      let fetched = null;
      let error = null;
      try {
        fetched = await fetchOpencodeMessages(
          sessionId,
          50,
          Math.min(opencodeRequestTimeoutMs, historyTimeoutMs),
          true,
        );
      } catch (err) {
        error = err;
      }
      historyInFlight.delete(key);
      historyAttempts.set(key, Date.now());
      // Course avec un tour demarre pendant les appels : ne jamais ecraser le
      // message utilisateur pousse ni l'etat/erreur du tour en cours.
      const safeToApply =
        findThreadById(account, thread.id) === thread &&
        thread.opencodeSessionId === sessionId &&
        !isThreadBusy(username, thread.id) &&
        (Number.isInteger(state.generation) ? state.generation : 0) === startGeneration;
      if (error) {
        if (!safeToApply) return;
        if (error instanceof OpencodeError && error.kind === 'gone') {
          const dropped = clearThreadSessionMapping(account, thread);
          deleteOpencodeSessionBestEffort(dropped);
          resetThreadRuntimeState(state);
          state.lastError = taskErrorMessage(error);
          touchThreadState(state);
          historyAttempts.delete(key);
          return;
        }
        if (state.historyUnavailable !== true) {
          state.historyUnavailable = true;
          touchThreadState(state);
        }
        return;
      }
      if (!safeToApply) return;
      const list = Array.isArray(fetched) ? fetched : [];
      // Arret demande par l'utilisateur (ADR-0104) : le fil est au repos avec
      // la seule question ; relire OpenCode ne doit pas conclure « sans
      // reponse » (rafraichissement force, hydratation). Le marqueur tombe des
      // qu'une reponse assistant existe ou qu'un nouveau tour demarre.
      const stoppedByUser = state.stoppedTurn === true;
      if (state.historyUnavailable !== false) state.historyUnavailable = false;
      if (messagesHaveAssistantReply(list)) {
        // Reponse assistant presente : elle remplace le fil et efface
        // l'avertissement ou la reprise, jamais l'inverse.
        if (list.length > 0) setStateMessages(state, list);
        state.recovering = false;
        state.lastError = null;
        state.recoveryUnknownProbes = 0;
        state.warningSettled = false;
        state.warningUnknownProbes = 0;
        state.stoppedTurn = false;
      } else if (force) {
        // Rafraichissement force : la sonde d'etat a toujours ete faite.
        if (list.length > 0) setStateMessages(state, list);
        if (!messagesAwaitAssistantReply(state.messages)) {
          state.recovering = false;
          state.lastError = null;
          state.recoveryUnknownProbes = 0;
          state.warningSettled = false;
          state.warningUnknownProbes = 0;
        } else if (sessionBusy === true) {
          // Session occupee : la reponse viendra ; la reprise normale reprend —
          // sauf apres un arret demande par l'utilisateur (marqueur), ou le fil
          // reste au repos et n'est plus interroge periodiquement.
          state.recovering = !stoppedByUser;
          state.lastError = null;
          state.recoveryUnknownProbes = 0;
          state.warningSettled = false;
          state.warningUnknownProbes = 0;
        } else if (sessionBusy === false || probeExhausted) {
          // Session au repos sans reponse assistant : conclure une fois, sauf
          // tour arrete par l'utilisateur.
          state.recovering = false;
          state.lastError = stoppedByUser ? null : NO_REPLY_WARNING;
          state.recoveryUnknownProbes = 0;
          state.warningSettled = true;
          state.warningUnknownProbes = 0;
        } else {
          // Etat indeterminable : reprise bornee par recoveryMaxProbes.
          state.recovering = true;
          state.lastError = null;
          state.recoveryUnknownProbes = unknownProbes;
          state.warningSettled = false;
          state.warningUnknownProbes = 0;
        }
      } else if (wasRecovering) {
        if (list.length > 0) setStateMessages(state, list);
        if (sessionBusy === false || probeExhausted) {
          // Session au repos (ou etat indeterminable au-dela de la borne) et
          // toujours aucune reponse assistant : on conclut une seule fois,
          // sauf tour arrete par l'utilisateur.
          state.recovering = false;
          state.recoveryUnknownProbes = 0;
          state.lastError = stoppedByUser ? null : NO_REPLY_WARNING;
          state.warningSettled = true;
          state.warningUnknownProbes = 0;
        } else if (sessionBusy === null) {
          state.recoveryUnknownProbes = unknownProbes;
        } else {
          state.recoveryUnknownProbes = 0;
        }
      } else if (wasWaitingWarning) {
        if (list.length > 0) setStateMessages(state, list);
        if (sessionBusy === false || probeExhausted) {
          // Session au repos sans reponse assistant : l'avertissement reste
          // affiche, plus aucune relecture periodique.
          state.warningSettled = true;
          state.warningUnknownProbes = 0;
          state.recoveryUnknownProbes = 0;
          if (!state.lastError && !stoppedByUser) state.lastError = NO_REPLY_WARNING;
        } else if (sessionBusy === null) {
          state.warningUnknownProbes = unknownProbes;
        } else {
          state.warningUnknownProbes = 0;
        }
      } else if (list.length > 0) {
        state.recovering = false;
        state.recoveryUnknownProbes = 0;
        setStateMessages(state, list);
        if (messagesAwaitAssistantReply(list)) {
          // Tour termine sans reponse assistant : expliquer plutot que
          // laisser un fil muet ; ne pas ecraser une erreur deja posee, ni
          // conclure sur un tour que l'utilisateur a arrete.
          if (!state.lastError && !stoppedByUser) state.lastError = NO_REPLY_WARNING;
          state.warningSettled = false;
          state.warningUnknownProbes = 0;
        } else {
          state.lastError = null;
          state.warningSettled = false;
          state.warningUnknownProbes = 0;
        }
      } else {
        // Liste vide sans avertissement en attente : fil reellement vide.
        state.recovering = false;
        setStateMessages(state, []);
        state.recoveryUnknownProbes = 0;
        state.warningSettled = false;
        state.warningUnknownProbes = 0;
      }
      touchThreadState(state);
      // En reprise, on continue a interroger OpenCode (TTL) tant que la liste
      // ne contient pas de reponse assistant apres le dernier message user.
    })();
    historyInFlight.set(key, task);
    await task;
  }

  async function fetchOpencodeTitle(sessionId, timeoutMs) {
    if (typeof sessionId !== 'string' || !sessionId) return { ok: false, title: '' };
    const limit = Math.min(
      opencodeRequestTimeoutMs,
      3000,
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 3000,
    );
    try {
      const data = await opencodeRequest(
        'GET',
        `/api/session/${encodeURIComponent(sessionId)}`,
        { timeoutMs: Math.max(1, limit) },
      );
      return { ok: true, title: extractOpencodeTitle(data) };
    } catch {
      return { ok: false, title: '' };
    }
  }

  async function syncThreadTitle(account, thread, options = {}) {
    if (!account || !thread || thread.titleManual === true) {
      return { ok: false, reason: 'skip', title: '' };
    }
    if (!thread.opencodeSessionId) return { ok: false, reason: 'skip', title: '' };
    const fetched = await fetchOpencodeTitle(thread.opencodeSessionId, options.timeoutMs);
    if (!fetched.ok) return { ok: false, reason: 'error', title: '' };
    if (!fetched.title) return { ok: true, reason: 'empty', title: '' };
    if (thread.titleManual === true) return { ok: false, reason: 'skip', title: '' };
    if (!Array.isArray(account.threads) || !account.threads.includes(thread)) {
      return { ok: false, reason: 'gone', title: '' };
    }
    const title = fetched.title;
    if (thread.title === title) return { ok: true, reason: 'unchanged', title };
    thread.title = title;
    account.updatedAt = new Date(now()).toISOString();
    syncLegacyMirror(account);
    saveAccounts();
    return { ok: true, reason: 'updated', title };
  }

  function threadNeedsTitleSync(thread) {
    if (!thread || typeof thread !== 'object') return false;
    if (thread.titleManual === true) return false;
    if (typeof thread.opencodeSessionId !== 'string' || !thread.opencodeSessionId) return false;
    const title = typeof thread.title === 'string' ? thread.title.trim() : '';
    return (
      !title || title === DEFAULT_THREAD_TITLE || title === MIGRATED_THREAD_TITLE
    );
  }

  function pruneTitleSyncFailures() {
    const current = now();
    for (const [key, ts] of titleSyncFailures) {
      if (
        typeof ts !== 'number' ||
        current - ts >= TITLE_SYNC_FAILURE_TTL_MS ||
        current < ts
      ) {
        titleSyncFailures.delete(key);
      }
    }
  }

  async function syncMissingThreadTitles(account) {
    if (!account || !Array.isArray(account.threads)) return;
    pruneTitleSyncFailures();
    const username = account.username;
    const started = Date.now();
    let calls = 0;
    for (const thread of account.threads) {
      if (!threadNeedsTitleSync(thread)) continue;
      if (calls >= TITLE_SYNC_MAX_CALLS) break;
      const remaining = TITLE_SYNC_BUDGET_MS - (Date.now() - started);
      if (remaining <= 0) break;
      const key = `${username}:${thread.id}`;
      const failedAt = titleSyncFailures.get(key);
      if (
        typeof failedAt === 'number' &&
        now() - failedAt >= 0 &&
        now() - failedAt < TITLE_SYNC_FAILURE_TTL_MS
      ) {
        continue;
      }
      calls += 1;
      let result;
      try {
        result = await syncThreadTitle(account, thread, { timeoutMs: remaining });
      } catch {
        result = { ok: false, reason: 'error', title: '' };
      }
      if (!result || !result.ok) {
        titleSyncFailures.set(key, now());
      } else if (result.reason === 'empty') {
        titleSyncFailures.set(key, now());
      } else {
        titleSyncFailures.delete(key);
      }
    }
  }

  function taskErrorMessage(err) {
    if (err instanceof OpencodeError) {
      switch (err.kind) {
        case 'auth':
          return "Le service OpenCode a refusé l'authentification. Prévenez l'administrateur.";
        case 'unavailable':
          return 'Le service OpenCode est injoignable. Réessayez dans un instant.';
        case 'timeout':
          return 'La réponse met plus de temps que prévu. Réessayez ou rouvrez la discussion dans un instant.';
        case 'busy':
          return "L'agent travaille encore, réessayez dans un instant.";
        case 'gone':
          return 'La session a disparu. Renvoyez votre message.';
        default:
          return 'Le service OpenCode a renvoyé une erreur. Réessayez.';
      }
    }
    return 'Une erreur interne est survenue. Réessayez.';
  }

  // `signal` (ADR-0104) : le POST /prompt porte le signal du tour, pour qu'un
  // arret demande pendant l'envoi annule la requete au lieu de laisser
  // l'agent demarrer apres la liberation du compte.
  async function submitPromptToOpencode(account, thread, text, signal) {
    let sessionId = await ensureThreadSession(account, thread);
    let recreated = 0;
    let busyAttempts = 0;
    for (;;) {
      try {
        await opencodeRequest(
          'POST',
          `/api/session/${encodeURIComponent(sessionId)}/prompt`,
          { body: { text }, sessionGone: true, signal },
        );
        return sessionId;
      } catch (err) {
        if (err instanceof OpencodeError && err.kind === 'gone') {
          const dropped = clearThreadSessionMapping(account, thread);
          if (recreated === 0) {
            deleteOpencodeSessionBestEffort(dropped);
            recreated = 1;
            sessionId = await ensureThreadSession(account, thread);
            continue;
          }
          deleteOpencodeSessionBestEffort(dropped);
          throw err;
        }
        if (err instanceof OpencodeError && err.kind === 'busy' && busyAttempts < busyRetries) {
          busyAttempts += 1;
          await sleep(busyDelayMs);
          continue;
        }
        throw err;
      }
    }
  }

  // Verrou par fil pendant l'attente de l'interruption d'un arret (ADR-0104) :
  // l'interruption porte sur la *session*, pas sur le tour, donc un nouveau
  // tour du meme fil demarre pendant l'appel verrait son /prompt tue par elle.
  // Seule la route d'arret le tient, autour de son unique appel reseau, borne
  // par `stopTimeoutMs` : le fil est refuse (409) au plus ce delai, et le
  // verrou tombe dans un `finally`.
  function beginStopping(runtime, threadId) {
    runtime.stoppingThreads.add(threadId);
  }

  function endStopping(runtime, threadId) {
    runtime.stoppingThreads.delete(threadId);
  }

  function isStopping(runtime, threadId) {
    return runtime.stoppingThreads.has(threadId);
  }

  // Tour en cours d'un compte (ADR-0104) : `turn` porte le fil, le drapeau
  // d'arret demande par l'utilisateur et l'AbortController qui relache le
  // long-poll /wait. Un seul tour actif par compte (`runtime.turn`, comme
  // `runtime.busyThreadId`). `seq` est un numero **monotone par fil** (porte
  // par l'etat du fil, pas par le compte) : « rien depuis » et « un tour a
  // demarre puis fini » ne se confondent jamais sur ce fil, et un tour d'un
  // autre fil du compte ne change rien a cette identite.
  function createTurn(state, threadId) {
    const seq = (Number.isInteger(state.turnSerial) ? state.turnSerial : 0) + 1;
    state.turnSerial = seq;
    return { seq, threadId, stopped: false, controller: new AbortController() };
  }

  // Remise au repos d'un fil dont le tour vient d'etre arrete par l'utilisateur
  // (ADR-0104) : un seul lieu de verite, partage par la route d'arret et par
  // les deux fins du tour (nominale et « arretee »). Aucun compteur de reprise
  // n'est arme, `lastError` est vide. Le marqueur `stoppedTurn` fait sauter la
  // conclusion NO_REPLY_WARNING des relectures ulterieures (rafraichissement
  // force, hydratation) tant qu'aucun tour n'a repris le fil ; il est efface au
  // demarrage du tour suivant.
  function resetStoppedThreadState(state) {
    state.promptAccepted = false;
    state.recovering = false;
    state.historyUnavailable = false;
    state.recoveryUnknownProbes = 0;
    state.warningSettled = false;
    state.warningUnknownProbes = 0;
    state.lastError = null;
    state.stoppedTurn = true;
    touchThreadState(state);
  }

  // Fin d'un tour arrete (ADR-0104) : etat au repos, seconde interruption
  // idempotente, puis relecture du seul texte deja produit par l'agent.
  // `state` est par fil, pas par tour : la liberation anticipee du compte par
  // la route permet a un tour B de demarrer — et de finir — sur le meme fil
  // pendant ce traitement. Toute ecriture est donc subordonnee a l'identite
  // monotone du tour *de ce fil* (`state.turnSerial === turn.seq`, distinct du
  // compteur `state.turnSeq` qui numerote les `turnId`), avant et apres chaque
  // await : un tour plus recent sur ce fil, meme termine, ne redevient jamais
  // « courant », et un tour d'un autre fil n'y change rien.
  async function settleStoppedTurn(username, threadId, state, turn, sessionId) {
    const isCurrentTurn = () =>
      Boolean(turn) && state.turnSerial === turn.seq;
    if (!isCurrentTurn()) return;
    resetStoppedThreadState(state);
    historyAttempts.delete(historyKey(username, threadId));
    if (!sessionId) return;
    // Generation lue avant l'interruption : la garde couvre ainsi un tour
    // demarre pendant l'appel.
    const stoppedGeneration = Number.isInteger(state.generation) ? state.generation : 0;
    // Seconde interruption (idempotente, sans effet si l'agent est deja
    // arrete) : elle n'a lieu que si la session est connue, c'est-a-dire
    // quand le POST /prompt avait deja rendu son identifiant. Si ce POST a ete
    // annule par le signal du tour avant de le rendre, `sessionId` vaut null,
    // la fonction sort plus haut et l'agent a pu demarrer cote OpenCode sans
    // que le portail connaisse la session (limite connue, ADR-0104). Elle ne
    // prend pas le verrou d'arret (le fil doit rester utilisable des la reponse
    // de la route) : un tour demarre sur ce fil pendant cet appel est detecte
    // apres coup par l'identite et n'est ni relu ni ecrase ; l'interruption
    // elle-meme porte sur la session et peut l'atteindre.
    try {
      await interruptOpencodeSession(sessionId);
    } catch {
      /* best effort, comme dans handleMeThreadStop */
    }
    // Un tour a pu demarrer pendant l'interruption : ne pas lire OpenCode ni
    // ecraser son instantane.
    if (!isCurrentTurn()) return;
    try {
      const fetched = await fetchOpencodeMessages(sessionId, 50);
      const current = Number.isInteger(state.generation) ? state.generation : 0;
      // Course avec un nouveau tour ou un changement de fil : ne jamais
      // ecraser l'instantane d'un tour demarre entre-temps.
      if (fetched.length > 0 && current === stoppedGeneration && isCurrentTurn()) {
        setStateMessages(state, fetched);
        touchThreadState(state);
      }
    } catch {
      /* messages deja en place : l'arret ne depend pas de cette lecture */
    }
  }

  async function runPromptTask(username, threadId, text, turn) {
    const account = accounts[username];
    const runtime = getAccountRuntime(username);
    const state = getThreadRuntime(username, threadId);
    let thread = null;
    let sessionId = null;
    try {
      if (!account || !account.active) {
        throw new OpencodeError('gone', 'Compte indisponible.');
      }
      thread = findThreadById(account, threadId);
      if (!thread) throw new OpencodeError('gone', 'Discussion indisponible.');
      const realStart = Date.now();
      const signal = turn ? turn.controller.signal : undefined;
      sessionId = await submitPromptToOpencode(account, thread, text, signal);
      state.promptAccepted = true;
      // Long-poll /wait par tranches sous le headersTimeout d'undici : une
      // tranche qui expire alors que le budget n'est pas epuise relance
      // l'attente ; un seul POST /prompt a ete envoye.
      const deadline = realStart + taskTimeoutMs;
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new OpencodeError('timeout', 'Delai OpenCode depasse.');
        }
        try {
          await opencodeRequest(
            'POST',
            `/api/experimental/session/${encodeURIComponent(sessionId)}/wait`,
            {
              timeoutMs: Math.min(remaining, waitSliceMs),
              sessionGone: true,
              signal,
            },
          );
          break;
        } catch (err) {
          if (
            err instanceof OpencodeError &&
            err.kind === 'timeout' &&
            deadline - Date.now() > 0
          ) {
            continue;
          }
          throw err;
        }
      }
      // Arret demande par l'utilisateur (ADR-0104) : l'interruption cote
      // OpenCode peut faire aboutir le /wait en 200 (la boucle sort par
      // `break`), et l'arret peut aussi tomber pendant la lecture ci-dessous.
      // Un seul point de controle, teste : apres cette lecture, le chemin
      // nominal ne pose jamais NO_REPLY_WARNING sur un tour arrete.
      const fetched = await fetchOpencodeMessages(sessionId, 50);
      if (turn && turn.stopped === true) {
        await settleStoppedTurn(username, threadId, state, turn, sessionId);
        return;
      }
      if (fetched.length > 0) setStateMessages(state, fetched);
      state.recovering = false;
      state.historyUnavailable = false;
      state.recoveryUnknownProbes = 0;
      state.warningSettled = false;
      state.warningUnknownProbes = 0;
      state.lastError = messagesHaveAssistantReply(state.messages) ? null : NO_REPLY_WARNING;
      touchThreadState(state);
      historyAttempts.delete(historyKey(username, threadId));
      try {
        await syncThreadTitle(account, thread);
      } catch {
        /* titre OpenCode best effort : le titre derive reste en repli */
      }
    } catch (err) {
      const stopped =
        (err instanceof OpencodeError && err.kind === 'stopped') ||
        Boolean(turn && turn.stopped === true);
      if (stopped) {
        await settleStoppedTurn(username, threadId, state, turn, sessionId);
      } else {
        // Seule une session explicitement disparue (404/sessionGone) efface le
        // mapping et supprime la session. Un timeout ou une erreur transitoire
        // conserve la correspondance et les messages ; un timeout marque le fil
        // `recovering` pour que l'hydratation recupere la reponse plus tard.
        const isGone = err instanceof OpencodeError && err.kind === 'gone';
        if (isGone) {
          if (account && thread) {
            const dropped = thread.opencodeSessionId;
            try {
              clearThreadSessionMapping(account, thread);
            } catch {
              /* le mapping en memoire est deja efface avant la sauvegarde */
            }
            deleteOpencodeSessionBestEffort(dropped);
          }
          state.recovering = false;
          state.warningSettled = false;
          state.warningUnknownProbes = 0;
          state.recoveryUnknownProbes = 0;
        } else if (err instanceof OpencodeError && err.kind === 'timeout') {
          state.recovering = true;
          state.recoveryUnknownProbes = 0;
          state.warningSettled = false;
          state.warningUnknownProbes = 0;
        }
        // Un 409 ou une erreur transitoire apres un envoi pendant une reprise
        // conserve l'etat `recovering` tant que la reponse attendue n'est pas la.
        state.lastError = taskErrorMessage(err);
        touchThreadState(state);
      }
    } finally {
      // Le tour n'est libere que s'il est encore le tour courant : un arret a
      // deja rendu le compte disponible, un nouveau tour peut avoir demarre —
      // et l'etat etant par fil, son `promptAccepted` ne doit pas etre efface.
      if (runtime.turn === turn) {
        state.promptAccepted = false;
        runtime.turn = null;
        if (runtime.busyThreadId === threadId) runtime.busyThreadId = null;
      }
    }
  }

  function startPromptInThread(username, thread, text) {
    const runtime = getAccountRuntime(username);
    if (runtime.busyThreadId) return false;
    const account = accounts[username];
    const hadState = runtime.threads.has(thread.id);
    const state = getThreadRuntime(username, thread.id);
    const ts = new Date(now()).toISOString();
    const firstMessage = state.messages.length === 0;
    const prevTitle = thread.title;
    const prevLastAt = thread.lastAt;
    const prevLastError = state.lastError;
    const prevRecovering = state.recovering;
    const prevHistoryUnavailable = state.historyUnavailable;
    const prevRecoveryUnknownProbes = state.recoveryUnknownProbes;
    const prevWarningSettled = state.warningSettled;
    const prevWarningUnknownProbes = state.warningUnknownProbes;
    const prevPromptAccepted = state.promptAccepted === true;
    const prevStoppedTurn = state.stoppedTurn === true;
    const prevMessagesLength = state.messages.length;
    const prevTurnSeq = state.turnSeq;
    const prevTurnSerial = state.turnSerial;
    const prevTurnId = state.turnId;
    const prevTurnBoundary = state.turnBoundary;
    const prevUpdatedAt = account ? account.updatedAt : undefined;
    const prevMirror = account ? account.opencodeSessionId : undefined;
    runtime.busyThreadId = thread.id;
    const turn = createTurn(state, thread.id);
    runtime.turn = turn;
    try {
      state.lastError = null;
      // Le tour n est pas encore accepte par OpenCode : aucune activite de
      // l ancien assistant ne doit etre exposee tant que le POST /prompt
      // n a pas reussi.
      state.promptAccepted = false;
      // Un tour reprend le fil : le marqueur d'arret ne fait plus sauter la
      // conclusion « sans reponse », qui redevient legitime pour ce tour.
      state.stoppedTurn = false;
      // Ne pas effacer `recovering` au demarrage : si le prompt echoue en 409
      // ou indisponible, la reponse d'un tour precedent reste a recuperer.
      state.historyUnavailable = false;
      state.recoveryUnknownProbes = 0;
      state.warningSettled = false;
      state.warningUnknownProbes = 0;
      if (firstMessage && thread.titleManual !== true && thread.title === DEFAULT_THREAD_TITLE) {
        thread.title = deriveThreadTitle(text);
      }
      state.messages.push({ role: 'user', text });
      const nextTurnSeq = (Number.isInteger(state.turnSeq) ? state.turnSeq : 0) + 1;
      state.turnSeq = nextTurnSeq;
      state.turnId = `t${nextTurnSeq}-${ts}`;
      state.turnBoundary = state.messages.length - 1;
      touchThreadState(state);
      thread.lastAt = ts;
      if (account) {
        account.updatedAt = ts;
        syncLegacyMirror(account);
        saveAccounts();
      }
    } catch (err) {
      if (runtime.busyThreadId === thread.id) runtime.busyThreadId = null;
      if (runtime.turn === turn) runtime.turn = null;
      state.lastError = prevLastError;
      state.recovering = prevRecovering;
      state.historyUnavailable = prevHistoryUnavailable;
      state.recoveryUnknownProbes = prevRecoveryUnknownProbes;
      state.warningSettled = prevWarningSettled;
      state.warningUnknownProbes = prevWarningUnknownProbes;
      state.promptAccepted = prevPromptAccepted;
      state.stoppedTurn = prevStoppedTurn;
      state.messages.length = prevMessagesLength;
      state.turnSeq = prevTurnSeq;
      // `createTurn` a deja incremente le numero du fil : sans restauration, un
      // demarrage rate invaliderait `isCurrentTurn()` pour le reglement d'un
      // tour arrete encore en cours (relecture et seconde interruption).
      state.turnSerial = prevTurnSerial;
      state.turnId = prevTurnId;
      state.turnBoundary = prevTurnBoundary;
      touchThreadState(state);
      thread.title = prevTitle;
      thread.lastAt = prevLastAt;
      if (account) {
        account.updatedAt = prevUpdatedAt;
        account.opencodeSessionId = prevMirror;
      }
      if (!hadState) runtime.threads.delete(thread.id);
      throw err;
    }
    try {
      Promise.resolve()
        .then(() => runPromptTask(username, thread.id, text, turn))
        .catch(() => {
          if (runtime.turn === turn) {
            runtime.turn = null;
            if (runtime.busyThreadId === thread.id) runtime.busyThreadId = null;
          }
        });
    } catch (err) {
      if (runtime.busyThreadId === thread.id) runtime.busyThreadId = null;
      if (runtime.turn === turn) runtime.turn = null;
      throw err;
    }
    return true;
  }

  // --- Handlers HTML/API --------------------------------------------------

  function renderLoginError(res, status, csrf, message, extraHeaders = {}) {
    sendHtml(res, status, renderLoginPage({ csrf, error: message }), extraHeaders);
  }

  function pendingRoute(account) {
    return account.totp && account.totp.confirmed ? '/auth/totp' : '/setup/totp';
  }

  function requireAuthPage(sess, res) {
    if (!sess) {
      redirect(res, 303, '/login');
      return null;
    }
    if (sess.kind !== 'auth') {
      redirect(res, 303, pendingRoute(sess.account));
      return null;
    }
    return sess;
  }

  function requireAdminPage(sess, res) {
    const authed = requireAuthPage(sess, res);
    if (!authed) return null;
    if (authed.account.role !== 'admin') {
      sendHtml(
        res,
        403,
        renderStatusPage({
          account: authed.account,
          csrf: authed.csrf,
          title: 'Accès refusé',
          message: "Cette page est réservée à l'administrateur.",
          current: '',
        }),
      );
      return null;
    }
    return authed;
  }

  function requireAuthApi(sess, res) {
    if (!sess || sess.kind !== 'auth') {
      sendJson(res, 401, { ok: false, error: 'Authentification requise.' });
      return null;
    }
    return sess;
  }

  function guardOriginAndCsrf(req, res, sess, bodyFields) {
    if (!checkOrigin(req)) {
      sendHtml(
        res,
        403,
        renderStatusPage({
          account: sess?.account || null,
          csrf: sess?.csrf || '',
          title: 'Accès refusé',
          message: 'Origine refusée.',
        }),
      );
      return false;
    }
    const headerToken = req.headers['x-csrf-token'];
    const candidate =
      (typeof headerToken === 'string' && headerToken) ||
      (bodyFields && typeof bodyFields._csrf === 'string' ? bodyFields._csrf : '');
    if (!safeEqualStr(candidate, sess.csrf)) {
      sendHtml(
        res,
        403,
        renderStatusPage({
          account: sess.account,
          csrf: sess.csrf,
          title: 'Accès refusé',
          message: 'Jeton CSRF invalide.',
        }),
      );
      return false;
    }
    return true;
  }

  function guardOriginAndCsrfJson(req, res, sess, bodyFields) {
    if (!checkOrigin(req)) {
      sendJson(res, 403, { ok: false, error: 'Origine refusée.' });
      return false;
    }
    const headerToken = req.headers['x-csrf-token'];
    const candidate =
      (typeof headerToken === 'string' && headerToken) ||
      (bodyFields && typeof bodyFields._csrf === 'string' ? bodyFields._csrf : '');
    if (!safeEqualStr(candidate, sess.csrf)) {
      sendJson(res, 403, { ok: false, error: 'Jeton CSRF invalide.' });
      return false;
    }
    return true;
  }

  function handleLoginGet(req, res, sess) {
    if (sess) {
      if (sess.kind === 'auth') {
        redirect(res, 303, '/');
        return;
      }
      redirect(res, 303, pendingRoute(sess.account));
      return;
    }
    const csrf = ensureCsrfCookie(req, res);
    sendHtml(res, 200, renderLoginPage({ csrf }));
  }

  async function handleLoginPost(req, res, sess, ip) {
    const socketKey = socketAddress(req);
    const csrfCookie = parseCookies(req)[CSRF_COOKIE] || '';
    const raw = await readBody(req, MAX_FORM_BYTES);
    const fields = parseForm(raw);
    if (!checkOrigin(req)) {
      logAuth({ event: 'login', account: sanitizeField(fields.username, 64), result: 'origin_refused', ip });
      sendHtml(res, 403, renderLoginPage({ csrf: csrfCookie, error: 'Origine refusée.' }));
      return;
    }
    if (!csrfCookie || !safeEqualStr(fields._csrf || '', csrfCookie)) {
      logAuth({ event: 'login', account: sanitizeField(fields.username, 64), result: 'csrf_refused', ip });
      sendHtml(res, 403, renderLoginPage({ csrf: csrfCookie, error: 'Jeton CSRF invalide.' }));
      return;
    }
    const username = typeof fields.username === 'string' ? fields.username.trim() : '';
    const password = typeof fields.password === 'string' ? fields.password : '';
    const remember = Boolean(fields.remember);
    if (username.length === 0 || username.length > 64 || password.length === 0 || charCount(password) > MAX_PASSWORD_CHARS) {
      recordAuthFailure(socketKey, username || '');
      logAuth({ event: 'login', account: sanitizeField(username, 64), result: 'invalid_input', ip });
      renderLoginError(res, 401, csrfCookie, 'Identifiant ou mot de passe incorrect.');
      return;
    }
    const remaining = lockRemainingFor(socketKey, username);
    if (remaining > 0) {
      logAuth({ event: 'login', account: sanitizeField(username, 64), result: 'locked', ip });
      const seconds = Math.ceil(remaining / 1000);
      renderLoginError(
        res,
        429,
        csrfCookie,
        `Trop de tentatives. Réessayez dans ${seconds} s.`,
        { 'Retry-After': String(seconds) },
      );
      return;
    }
    const account = accounts[username];
    const record = account ? account.password : dummyRecord();
    const passwordOk = verifyPassword(password, record);
    if (!account || !account.active || !passwordOk) {
      recordAuthFailure(socketKey, username);
      logAuth({
        event: 'login',
        account: sanitizeField(username, 64),
        result: account && !account.active ? 'inactive' : 'failed',
        ip,
      });
      renderLoginError(res, 401, csrfCookie, 'Identifiant ou mot de passe incorrect.');
      return;
    }
    clearAuthFailure(socketKey, username);
    if (sess) deleteSessionKey(sess.key);
    deleteSessionsForAccount(account.username, ['pending']);
    const issued = issueSession(res, account, 'pending', {
      ttlMs: PRE_MFA_TTL_MS,
      remember,
    });
    logAuth({ event: 'login', account: account.username, result: 'ok', ip });
    redirect(res, 303, pendingRoute(account));
    return issued;
  }

  function setupTotpPage(req, res, sess, error = '') {
    const account = sess.account;
    if (!account.totp || !account.totp.secret) {
      account.totp = {
        secret: generateTotpSecret(),
        confirmed: false,
        lastStep: null,
      };
      account.updatedAt = new Date(now()).toISOString();
    }
    if (!Array.isArray(account.backupCodes)) account.backupCodes = [];
    let plainCodes = pendingBackupPlain.get(account.username);
    if (!Array.isArray(plainCodes) || plainCodes.length === 0) {
      plainCodes = generateBackupCodes();
      pendingBackupPlain.set(account.username, plainCodes);
      account.backupCodes = plainCodes.map((code) => hashBackupCode(normalizeBackupCode(code)));
      account.updatedAt = new Date(now()).toISOString();
    }
    saveAccounts();
    const secret = account.totp.secret;
    const otpauth = buildOtpauthUrl(account.username, secret);
    const qrDataUri = renderQrDataUri(otpauth, qrencodeCommand);
    sendHtml(
      res,
      200,
      renderSetupTotpPage({
        csrf: sess.csrf,
        accountName: account.username,
        secret,
        otpauth,
        qrDataUri,
        backupCodes: plainCodes,
        error,
      }),
    );
  }

  function handleSetupGet(req, res, sess) {
    if (!sess) {
      redirect(res, 303, '/login');
      return;
    }
    if (sess.kind === 'auth') {
      redirect(res, 303, '/');
      return;
    }
    if (sess.account.totp && sess.account.totp.confirmed) {
      redirect(res, 303, '/auth/totp');
      return;
    }
    setupTotpPage(req, res, sess);
  }

  async function handleSetupPost(req, res, sess, ip) {
    const socketKey = socketAddress(req);
    if (!sess) {
      redirect(res, 303, '/login');
      return;
    }
    if (sess.kind !== 'pending') {
      redirect(res, 303, '/');
      return;
    }
    const account = sess.account;
    const raw = await readBody(req, MAX_FORM_BYTES);
    const fields = parseForm(raw);
    if (!checkOrigin(req)) {
      logAuth({ event: 'mfa_setup', account: account.username, result: 'origin_refused', ip });
      sendHtml(res, 403, renderStatusPage({
        account: null,
        csrf: sess.csrf,
        title: 'Accès refusé',
        message: 'Origine refusée.',
      }));
      return;
    }
    if (!safeEqualStr(fields._csrf || '', sess.csrf)) {
      logAuth({ event: 'mfa_setup', account: account.username, result: 'csrf_refused', ip });
      sendHtml(
        res,
        403,
        renderSetupTotpPage({
          csrf: sess.csrf,
          accountName: account.username,
          secret: account.totp?.secret || '',
          otpauth: buildOtpauthUrl(account.username, account.totp?.secret || ''),
          qrDataUri: null,
          backupCodes: pendingBackupPlain.get(account.username) || [],
          error: 'Jeton CSRF invalide.',
        }),
      );
      return;
    }
    if (account.totp && account.totp.confirmed) {
      redirect(res, 303, '/auth/totp');
      return;
    }
    const remaining = lockRemainingFor(socketKey, account.username);
    if (remaining > 0) {
      logAuth({ event: 'mfa_setup', account: account.username, result: 'locked', ip });
      const seconds = Math.ceil(remaining / 1000);
      setupTotpPage(req, res, sess, `Trop de tentatives. Réessayez dans ${seconds} s.`);
      return;
    }
    if (!account.totp || !account.totp.secret) {
      setupTotpPage(req, res, sess);
      return;
    }
    const code = String(fields.code || '').trim();
    const verdict = verifyTotp(account.totp.secret, code, now(), account.totp.lastStep);
    if (!verdict.ok) {
      recordAuthFailure(socketKey, account.username);
      logAuth({ event: 'mfa_setup', account: account.username, result: verdict.replay ? 'replay' : 'failed', ip });
      setupTotpPage(req, res, sess, 'Code invalide. Réessayez.');
      return;
    }
    clearAuthFailure(socketKey, account.username);
    account.totp.confirmed = true;
    account.totp.lastStep = verdict.step;
    pendingBackupPlain.delete(account.username);
    account.updatedAt = new Date(now()).toISOString();
    saveAccounts();
    const issued = replaceSession(res, sess.key, account, 'auth', {
      ttlMs: sess.remember ? REMEMBER_TTL_MS : AUTH_TTL_MS,
      remember: sess.remember,
    });
    logAuth({ event: 'mfa_setup', account: account.username, result: 'ok', ip });
    redirect(res, 303, account.role === 'admin' ? '/admin' : '/app');
    return issued;
  }

  function handleTotpGet(req, res, sess) {
    if (!sess) {
      redirect(res, 303, '/login');
      return;
    }
    if (sess.kind === 'auth') {
      redirect(res, 303, '/');
      return;
    }
    if (!sess.account.totp || !sess.account.totp.confirmed) {
      redirect(res, 303, '/setup/totp');
      return;
    }
    sendHtml(res, 200, renderTotpPage({ csrf: sess.csrf }));
  }

  async function handleTotpPost(req, res, sess, ip) {
    const socketKey = socketAddress(req);
    if (!sess) {
      redirect(res, 303, '/login');
      return;
    }
    if (sess.kind !== 'pending') {
      redirect(res, 303, '/');
      return;
    }
    const account = sess.account;
    const raw = await readBody(req, MAX_FORM_BYTES);
    const fields = parseForm(raw);
    if (!checkOrigin(req)) {
      logAuth({ event: 'mfa', account: account.username, result: 'origin_refused', ip });
      sendHtml(res, 403, renderTotpPage({ csrf: sess.csrf, error: 'Origine refusée.' }));
      return;
    }
    if (!safeEqualStr(fields._csrf || '', sess.csrf)) {
      logAuth({ event: 'mfa', account: account.username, result: 'csrf_refused', ip });
      sendHtml(res, 403, renderTotpPage({ csrf: sess.csrf, error: 'Jeton CSRF invalide.' }));
      return;
    }
    if (!account.totp || !account.totp.confirmed) {
      redirect(res, 303, '/setup/totp');
      return;
    }
    const remaining = lockRemainingFor(socketKey, account.username);
    if (remaining > 0) {
      logAuth({ event: 'mfa', account: account.username, result: 'locked', ip });
      const seconds = Math.ceil(remaining / 1000);
      sendHtml(
        res,
        429,
        renderTotpPage({
          csrf: sess.csrf,
          error: `Trop de tentatives. Réessayez dans ${seconds} s.`,
        }),
        { 'Retry-After': String(seconds) },
      );
      return;
    }
    const code = String(fields.code || '').trim();
    let ok = false;
    let method = 'totp';
    if (/^\d{6}$/.test(code)) {
      const verdict = verifyTotp(account.totp.secret, code, now(), account.totp.lastStep);
      if (verdict.ok) {
        account.totp.lastStep = verdict.step;
        ok = true;
      } else if (verdict.replay) {
        logAuth({ event: 'mfa', account: account.username, result: 'replay', ip });
      }
    } else {
      const normalized = normalizeBackupCode(code);
      if (normalized.length === 10) {
        const list = Array.isArray(account.backupCodes) ? account.backupCodes : [];
        for (let i = 0; i < list.length; i += 1) {
          if (verifyBackupCode(normalized, list[i])) {
            list.splice(i, 1);
            account.backupCodes = list;
            ok = true;
            method = 'backup';
            break;
          }
        }
      }
    }
    if (!ok) {
      recordAuthFailure(socketKey, account.username);
      logAuth({ event: 'mfa', account: account.username, result: 'failed', ip });
      sendHtml(res, 401, renderTotpPage({ csrf: sess.csrf, error: 'Code invalide.' }));
      return;
    }
    clearAuthFailure(socketKey, account.username);
    account.updatedAt = new Date(now()).toISOString();
    saveAccounts();
    replaceSession(res, sess.key, account, 'auth', {
      ttlMs: sess.remember ? REMEMBER_TTL_MS : AUTH_TTL_MS,
      remember: sess.remember,
    });
    logAuth({ event: 'mfa', account: account.username, result: method, ip });
    redirect(res, 303, account.role === 'admin' ? '/admin' : '/app');
  }

  async function handleLogout(req, res, sess) {
    if (sess) {
      if (!checkOrigin(req)) {
        sendHtml(
          res,
          403,
          renderStatusPage({
            account: sess.account,
            csrf: sess.csrf,
            title: 'Accès refusé',
            message: 'Origine refusée.',
          }),
        );
        return;
      }
      const raw = await readBody(req, MAX_FORM_BYTES).catch(() => '');
      const fields = parseForm(raw);
      if (!safeEqualStr(fields._csrf || '', sess.csrf)) {
        sendHtml(
          res,
          403,
          renderStatusPage({
            account: sess.account,
            csrf: sess.csrf,
            title: 'Accès refusé',
            message: 'Jeton CSRF invalide.',
          }),
        );
        return;
      }
      deleteSessionKey(sess.key);
      logAuth({ event: 'logout', account: sess.account.username, result: 'ok', ip: clientIp(req) });
    }
    clearSessionCookie(res);
    redirect(res, 303, '/login');
  }

  function sortedThreadsFor(account) {
    const threads = Array.isArray(account.threads) ? account.threads.slice() : [];
    threads.sort((a, b) => {
      const la = String(a.lastAt || '');
      const lb = String(b.lastAt || '');
      if (la !== lb) return la < lb ? 1 : -1;
      const ca = String(a.createdAt || '');
      const cb = String(b.createdAt || '');
      if (ca !== cb) return ca < cb ? 1 : -1;
      return 0;
    });
    return threads;
  }

  async function handleAppGet(req, res, sess, url) {
    const authed = requireAuthPage(sess, res);
    if (!authed) return;
    const username = authed.account.username;
    await syncMissingThreadTitles(authed.account).catch(() => {});
    const threads = sortedThreadsFor(authed.account);
    let current = null;
    const requested =
      url && typeof url.searchParams?.get === 'function' ? url.searchParams.get('thread') : null;
    if (requested) current = findThreadById(authed.account, requested);
    if (!current) current = latestThreadFor(authed.account);
    const state = current
      ? getThreadRuntime(username, current.id)
      : { messages: [], lastError: null, recovering: false, historyUnavailable: false };
    const busy = current ? isThreadBusy(username, current.id) : false;
    const accountBusy = isAccountBusy(username);
    sendHtml(
      res,
      200,
      renderAppPage({
        account: authed.account,
        csrf: authed.csrf,
        threads: threads.map((thread) => ({
          id: thread.id,
          title: thread.title || DEFAULT_THREAD_TITLE,
          createdAt: thread.createdAt || '',
          lastAt: thread.lastAt || '',
        })),
        currentThread: current,
        messages: state.messages,
        busy,
        accountBusy,
        lastError: state.lastError,
        historyUnavailable: state.historyUnavailable === true,
        recovering: state.recovering === true,
      }),
    );
  }

  async function handleMeState(req, res, sess) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const username = authed.account.username;
    const current = latestThreadFor(authed.account);
    const state = current
      ? getThreadRuntime(username, current.id)
      : {
          messages: [],
          lastError: null,
          recovering: false,
          historyUnavailable: false,
          promptAccepted: false,
        };
    const busy = current ? isThreadBusy(username, current.id) : false;
    if (current) {
      await hydrateThreadHistory(authed.account, current, state).catch(() => {});
    }
    const live =
      busy &&
      state.promptAccepted === true &&
      current &&
      typeof current.opencodeSessionId === 'string' &&
      current.opencodeSessionId
        ? await fetchThreadActivity(current.opencodeSessionId)
        : null;
    const activity = live ? live.activity : null;
    const draft = live ? live.draft : null;
    sendJson(res, 200, {
      ok: true,
      account: username,
      displayName: authed.account.displayName,
      role: authed.account.role,
      threadId: current ? current.id : null,
      title: current ? current.title || DEFAULT_THREAD_TITLE : null,
      busy,
      activity,
      draft,
      accountBusy: isAccountBusy(username),
      messages: state.messages,
      turnId: typeof state.turnId === 'string' ? state.turnId : null,
      turnBoundary: Number.isInteger(state.turnBoundary) ? state.turnBoundary : null,
      lastError: state.lastError,
      recovering: Boolean(state.recovering),
      historyUnavailable: state.historyUnavailable === true,
    });
  }

  function validateMessageData(data, res) {
    const text = data.text;
    if (typeof text !== 'string') {
      sendJson(res, 400, { ok: false, error: 'Texte requis.' });
      return null;
    }
    if (charCount(text) > MAX_MESSAGE_CHARS) {
      sendJson(res, 400, {
        ok: false,
        error: `Message trop long (${MAX_MESSAGE_CHARS} caractères maximum).`,
      });
      return null;
    }
    if (text.trim().length === 0) {
      sendJson(res, 400, { ok: false, error: 'Message vide.' });
      return null;
    }
    return text;
  }

  async function handleMeMessages(req, res, sess, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const text = validateMessageData(data, res);
    if (text === null) return;
    const username = authed.account.username;
    const runtime = getAccountRuntime(username);
    // Le fil que cette route historique vise est celui que `ensureDefaultThread`
    // designerait : le verrou d'arret (ADR-0104) s'y applique comme sur
    // `POST /api/me/threads/<id>/messages`, sinon la porte resterait ouverte.
    const stoppingThreadId = latestThreadFor(authed.account)?.id || null;
    if (stoppingThreadId && isStopping(runtime, stoppingThreadId)) {
      sendJson(res, 409, {
        ok: false,
        error: "L'arrêt de l'atelier est en cours. Réessayez dans un instant.",
      });
      return;
    }
    if (runtime.busyThreadId) {
      const error =
        runtime.busyThreadId === latestThreadFor(authed.account)?.id
          ? "L'agent travaille encore."
          : 'Une réponse est déjà en cours dans une autre discussion.';
      sendJson(res, 409, { ok: false, error });
      return;
    }
    const thread = ensureDefaultThread(authed.account);
    let started;
    try {
      started = startPromptInThread(username, thread, text);
    } catch {
      sendJson(res, 500, {
        ok: false,
        error: "Enregistrement de la discussion impossible. Réessayez.",
      });
      return;
    }
    if (!started) {
      sendJson(res, 409, { ok: false, error: "L'agent travaille encore." });
      return;
    }
    logAuth({ event: 'message', account: username, result: 'accepted', ip });
    sendJson(res, 202, {
      ok: true,
      busy: true,
      threadId: thread.id,
      turnId: typeof getThreadRuntime(username, thread.id).turnId === 'string'
        ? getThreadRuntime(username, thread.id).turnId
        : null,
    });
  }

  async function handleMeNewSession(req, res, sess, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_FORM_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    const wantsHtml = String(req.headers.accept || '').includes('text/html');
    const check = wantsHtml
      ? guardOriginAndCsrf(req, res, authed, data)
      : guardOriginAndCsrfJson(req, res, authed, data);
    if (!check) return;
    const username = authed.account.username;
    if (isAccountBusy(username)) {
      if (wantsHtml) {
        sendHtml(
          res,
          409,
          renderStatusPage({
            account: authed.account,
            csrf: authed.csrf,
            title: 'Agent occupé',
            message: "L'agent travaille encore.",
            current: '',
          }),
        );
      } else {
        sendJson(res, 409, { ok: false, error: "L'agent travaille encore." });
      }
      return;
    }
    const current = latestThreadFor(authed.account);
    if (current) {
      const dropped = clearThreadSessionMapping(authed.account, current);
      deleteOpencodeSessionBestEffort(dropped);
      const state = getThreadRuntime(username, current.id);
      resetThreadRuntimeState(state);
      touchThreadState(state);
      historyAttempts.delete(historyKey(username, current.id));
    }
    logAuth({ event: 'new_session', account: username, result: 'ok', ip });
    if (wantsHtml) redirect(res, 303, '/app');
    else sendJson(res, 200, { ok: true });
  }

  async function handleMeThreadsList(req, res, sess) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const username = authed.account.username;
    await syncMissingThreadTitles(authed.account).catch(() => {});
    const threads = sortedThreadsFor(authed.account).map((thread) =>
      serializeThread(thread, isThreadBusy(username, thread.id)),
    );
    sendJson(res, 200, {
      ok: true,
      account: username,
      displayName: authed.account.displayName,
      role: authed.account.role,
      busy: isAccountBusy(username),
      threads,
    });
  }

  async function handleMeThreadsCreate(req, res, sess, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data =
      raw.trim().length > 0
        ? parseBodyData(raw, req.headers['content-type'])
        : { _csrf: String(req.headers['x-csrf-token'] || '') };
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const account = authed.account;
    const username = account.username;
    const limitMessage = `Limite de ${MAX_THREADS_PER_ACCOUNT} discussions atteinte. Supprimez une discussion pour en créer une nouvelle.`;
    if (Array.isArray(account.threads) && account.threads.length >= MAX_THREADS_PER_ACCOUNT) {
      sendJson(res, 409, { ok: false, error: limitMessage });
      return;
    }
    let sessionId;
    try {
      sessionId = await createOpencodeSessionFor(account);
    } catch (err) {
      logAuth({ event: 'thread_create', account: username, result: 'error', ip });
      sendJson(res, 502, {
        ok: false,
        error: `Impossible de créer la discussion : ${taskErrorMessage(err)}`,
      });
      return;
    }
    if (Array.isArray(account.threads) && account.threads.length >= MAX_THREADS_PER_ACCOUNT) {
      deleteOpencodeSessionBestEffort(sessionId);
      sendJson(res, 409, { ok: false, error: limitMessage });
      return;
    }
    const ts = new Date(now()).toISOString();
    const thread = {
      id: generateThreadId(account),
      opencodeSessionId: sessionId,
      title: DEFAULT_THREAD_TITLE,
      createdAt: ts,
      lastAt: ts,
    };
    if (!Array.isArray(account.threads)) account.threads = [];
    account.threads.push(thread);
    account.updatedAt = ts;
    syncLegacyMirror(account);
    saveAccounts();
    logAuth({ event: 'thread_create', account: username, result: 'ok', ip });
    sendJson(res, 201, { ok: true, thread: serializeThread(thread, false) });
  }

  async function threadStatePayload(account, thread, state) {
    const username = account.username;
    const busy = isThreadBusy(username, thread.id);
    const live =
      busy &&
      state.promptAccepted === true &&
      typeof thread.opencodeSessionId === 'string' &&
      thread.opencodeSessionId
        ? await fetchThreadActivity(thread.opencodeSessionId)
        : null;
    const activity = live ? live.activity : null;
    const draft = live ? live.draft : null;
    return {
      ok: true,
      account: username,
      displayName: account.displayName,
      role: account.role,
      threadId: thread.id,
      title: thread.title || DEFAULT_THREAD_TITLE,
      busy,
      activity,
      draft,
      accountBusy: isAccountBusy(username),
      messages: state.messages,
      turnId: typeof state.turnId === 'string' ? state.turnId : null,
      turnBoundary: Number.isInteger(state.turnBoundary) ? state.turnBoundary : null,
      lastError: state.lastError,
      recovering: Boolean(state.recovering),
      historyUnavailable: state.historyUnavailable === true,
    };
  }

  async function handleMeThreadState(req, res, sess, threadId) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const thread = findThreadById(authed.account, threadId);
    if (!thread) {
      sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
      return;
    }
    const username = authed.account.username;
    const state = getThreadRuntime(username, thread.id);
    await hydrateThreadHistory(authed.account, thread, state).catch(() => {});
    sendJson(res, 200, await threadStatePayload(authed.account, thread, state));
  }

  async function handleMeThreadRefresh(req, res, sess, threadId) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data =
      raw.trim().length > 0
        ? parseBodyData(raw, req.headers['content-type'])
        : { _csrf: String(req.headers['x-csrf-token'] || '') };
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const thread = findThreadById(authed.account, threadId);
    if (!thread) {
      sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
      return;
    }
    const username = authed.account.username;
    const state = getThreadRuntime(username, thread.id);
    await hydrateThreadHistory(authed.account, thread, state, { force: true }).catch(() => {});
    sendJson(res, 200, await threadStatePayload(authed.account, thread, state));
  }

  async function handleMeThreadMessages(req, res, sess, threadId, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const thread = findThreadById(authed.account, threadId);
    if (!thread) {
      sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
      return;
    }
    const text = validateMessageData(data, res);
    if (text === null) return;
    const username = authed.account.username;
    const runtime = getAccountRuntime(username);
    // Arret en cours sur CE fil (ADR-0104) : l'interruption OpenCode porte sur
    // la session, pas sur le tour — un nouveau tour du meme fil partirait se
    // faire tuer par l'interruption du tour arrete. Verrou borne par
    // stopTimeoutMs (`handleMeThreadStop`) et limite a ce fil : les autres
    // fils du compte restent libres.
    if (isStopping(runtime, thread.id)) {
      sendJson(res, 409, {
        ok: false,
        error: "L'arrêt de l'atelier est en cours. Réessayez dans un instant.",
      });
      return;
    }
    if (runtime.busyThreadId) {
      const error =
        runtime.busyThreadId === thread.id
          ? "L'agent travaille encore."
          : 'Une réponse est déjà en cours dans une autre discussion.';
      sendJson(res, 409, { ok: false, error });
      return;
    }
    let started;
    try {
      started = startPromptInThread(username, thread, text);
    } catch {
      sendJson(res, 500, {
        ok: false,
        error: "Enregistrement de la discussion impossible. Réessayez.",
      });
      return;
    }
    if (!started) {
      sendJson(res, 409, { ok: false, error: "L'agent travaille encore." });
      return;
    }
    logAuth({ event: 'message', account: username, result: 'accepted', ip });
    sendJson(res, 202, {
      ok: true,
      busy: true,
      threadId: thread.id,
      turnId: typeof getThreadRuntime(username, thread.id).turnId === 'string'
        ? getThreadRuntime(username, thread.id).turnId
        : null,
    });
  }

  async function handleMeThreadRename(req, res, sess, threadId, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data =
      raw.trim().length > 0
        ? parseBodyData(raw, req.headers['content-type'])
        : { _csrf: String(req.headers['x-csrf-token'] || '') };
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const thread = findThreadById(authed.account, threadId);
    if (!thread) {
      sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
      return;
    }
    const title = normalizeManualThreadTitle(data.title);
    if (title === null) {
      sendJson(res, 400, {
        ok: false,
        error: `Titre invalide (1 à ${MAX_THREAD_TITLE_CHARS} caractères, sans caractère de contrôle).`,
      });
      return;
    }
    thread.title = title;
    thread.titleManual = true;
    authed.account.updatedAt = new Date(now()).toISOString();
    syncLegacyMirror(authed.account);
    saveAccounts();
    logAuth({
      event: 'thread_rename',
      account: authed.account.username,
      result: 'ok',
      ip,
    });
    sendJson(res, 200, {
      ok: true,
      thread: serializeThread(
        thread,
        isThreadBusy(authed.account.username, thread.id),
      ),
    });
  }

  // Arret du tour en cours (ADR-0104) : `Origin` et jeton CSRF d'abord
  // (`guardOriginAndCsrfJson`, 403), puis le fil cherche dans les fils du seul
  // appelant (`findThreadById`, 404 sinon). Marque le tour arrete, libere le
  // compte et relache l'attente (long-poll /wait et /prompt en vol), puis
  // interrompt cote OpenCode — best effort, borne — et laisse le fil au repos.
  // `stopped:false` (200) quand rien ne tournait : l'appel est idempotent, un
  // clic tardif n'est pas une erreur.
  async function handleMeThreadStop(req, res, sess, threadId, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data =
      raw.trim().length > 0
        ? parseBodyData(raw, req.headers['content-type'])
        : { _csrf: String(req.headers['x-csrf-token'] || '') };
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const thread = findThreadById(authed.account, threadId);
    if (!thread) {
      sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
      return;
    }
    const username = authed.account.username;
    const runtime = getAccountRuntime(username);
    const turn =
      runtime.turn && runtime.turn.threadId === thread.id && runtime.busyThreadId === thread.id
        ? runtime.turn
        : null;
    if (!turn) {
      sendJson(res, 200, { ok: true, stopped: false });
      return;
    }
    // Marque l'arret avant tout await : si le long-poll aboutit pendant
    // l'appel d'interruption, runPromptTask prend deja le chemin « arrete ».
    turn.stopped = true;
    // Libere le compte et relache l'attente AVANT l'appel reseau : le fil ne
    // reste pas « occupe » (409 pour un nouveau message) le temps de
    // l'interruption, bornee a stopTimeoutMs. Le signal du tour annule aussi le
    // POST /prompt s'il est encore en vol (le /wait, lui, est abandonne).
    if (runtime.turn === turn) runtime.turn = null;
    if (runtime.busyThreadId === thread.id) runtime.busyThreadId = null;
    turn.controller.abort();
    resetStoppedThreadState(getThreadRuntime(username, thread.id));
    // Interruption cote OpenCode ensuite, best effort et bornee : un serveur
    // qui refuse ou ne repond pas ne retient ni le fil ni le compte, et
    // `interrupted` (reponse HTTP seulement) reste false. Pendant cet appel, le
    // fil est verrouille (`stoppingThreads`) : l'interruption porte sur la
    // session, un nouveau tour du meme fil demarre maintenant verrait son
    // /prompt tue par elle. Le verrou tombe dans tous les cas (finally), et
    // l'appel est borne par stopTimeoutMs : aucun fil ne reste bloque.
    let interrupted = false;
    beginStopping(runtime, thread.id);
    try {
      interrupted = await interruptOpencodeSession(thread.opencodeSessionId);
    } catch {
      interrupted = false;
    } finally {
      endStopping(runtime, thread.id);
    }
    logAuth({ event: 'thread_stop', account: username, result: 'ok', ip });
    sendJson(res, 200, { ok: true, stopped: true, interrupted });
  }

  async function handleMeThreadAttachments(req, res, sess, threadId, url, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) {
      req.resume();
      return;
    }
    if (!guardOriginAndCsrfJson(req, res, authed, null)) {
      req.resume();
      return;
    }
    const thread = findThreadById(authed.account, threadId);
    if (!thread) {
      req.resume();
      sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
      return;
    }
    const queryName = url && url.searchParams ? url.searchParams.get('name') : null;
    let rawName = queryName;
    if (rawName === null) {
      const headerName = req.headers['x-file-name'];
      if (typeof headerName === 'string' && headerName.length > 0) {
        try {
          rawName = decodeURIComponent(headerName);
        } catch {
          rawName = headerName;
        }
      }
    }
    const parsedName = parseUploadName(rawName);
    if (!parsedName.ok) {
      req.resume();
      sendJson(res, parsedName.status, { ok: false, error: parsedName.error });
      return;
    }
    const username = authed.account.username;
    if (!acquireUploadSlot(username)) {
      req.resume();
      sendJson(res, 429, {
        ok: false,
        error: 'Un autre envoi de pièce jointe est déjà en cours. Réessayez dans un instant.',
      });
      return;
    }
    try {
      const clHeader = req.headers['content-length'];
      let declared = null;
      if (typeof clHeader === 'string' && /^[0-9]+$/.test(clHeader.trim())) {
        declared = Number(clHeader.trim());
      }
      if (declared !== null && declared > MAX_ATTACHMENT_BYTES) {
        req.resume();
        sendJson(res, 413, {
          ok: false,
          error: `Fichier trop volumineux (${MAX_ATTACHMENT_BYTES / (1024 * 1024)} Mio maximum).`,
        });
        return;
      }
      const quotaMessage = `Quota de pièces jointes atteint (${MAX_UPLOAD_FILES} fichiers ou ${MAX_UPLOAD_TOTAL_BYTES / (1024 * 1024)} Mio par compte).`;
      const stats = accountAttachmentStats(username);
      if (
        stats.uploadCount >= MAX_UPLOAD_FILES ||
        stats.totalBytes >= MAX_UPLOAD_TOTAL_BYTES ||
        (declared !== null && stats.totalBytes + declared > MAX_UPLOAD_TOTAL_BYTES)
      ) {
        req.resume();
        logAuth({ event: 'attachment', account: username, result: 'quota', ip });
        sendJson(res, 409, { ok: false, error: quotaMessage });
        return;
      }
      let body;
      try {
        body = await readBodyBuffer(req, MAX_ATTACHMENT_BYTES, {
          timeoutMs: uploadBodyTimeoutMs,
        });
      } catch (err) {
        if (!res.writableEnded && !res.destroyed) {
          if (err instanceof HttpError) {
            sendJson(res, err.status, { ok: false, error: err.message });
          } else {
            sendJson(res, 500, {
              ok: false,
              error: 'Lecture de la pièce jointe impossible. Réessayez.',
            });
          }
        }
        return;
      }
      const verdict = validateUploadContent(parsedName.ext, parsedName.kind, body);
      if (!verdict.ok) {
        sendJson(res, verdict.status, { ok: false, error: verdict.error });
        return;
      }
      if (attachmentQuotaExceeded(username, body.length)) {
        logAuth({ event: 'attachment', account: username, result: 'quota', ip });
        sendJson(res, 409, { ok: false, error: quotaMessage });
        return;
      }
      let written;
      try {
        written = writeAttachmentFile(username, parsedName.ext, body);
      } catch {
        sendJson(res, 500, {
          ok: false,
          error: "Enregistrement de la pièce jointe impossible. Réessayez.",
        });
        return;
      }
      logAuth({ event: 'attachment', account: username, result: 'uploaded', ip });
      sendJson(res, 201, {
        ok: true,
        name: written.name,
        size: written.size,
        kind: parsedName.kind,
      });
    } finally {
      releaseUploadSlot(username);
    }
  }

  async function handleMeThreadDelete(req, res, sess, threadId, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data =
      raw.trim().length > 0
        ? parseBodyData(raw, req.headers['content-type'])
        : { _csrf: String(req.headers['x-csrf-token'] || '') };
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const thread = findThreadById(authed.account, threadId);
    if (!thread) {
      sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
      return;
    }
    const username = authed.account.username;
    if (isThreadBusy(username, thread.id)) {
      sendJson(res, 409, {
        ok: false,
        error: 'Une réponse est déjà en cours dans cette discussion.',
      });
      return;
    }
    const account = authed.account;
    const previousThreads = account.threads;
    const previousHiddenThreads = account.hiddenThreads;
    const previousUpdatedAt = account.updatedAt;
    const previousMirror = account.opencodeSessionId;
    const ts = new Date(now()).toISOString();
    account.threads = (Array.isArray(previousThreads) ? previousThreads : []).filter(
      (item) => !item || item.id !== thread.id,
    );
    account.hiddenThreads = Array.isArray(previousHiddenThreads)
      ? previousHiddenThreads.slice()
      : [];
    thread.hiddenAt = ts;
    account.hiddenThreads.push(thread);
    account.updatedAt = ts;
    syncLegacyMirror(account);
    try {
      saveAccounts();
    } catch (err) {
      account.threads = previousThreads;
      if (previousHiddenThreads === undefined) delete account.hiddenThreads;
      else account.hiddenThreads = previousHiddenThreads;
      delete thread.hiddenAt;
      account.updatedAt = previousUpdatedAt;
      account.opencodeSessionId = previousMirror;
      throw err;
    }
    // Supprimer une discussion la masque seulement : l'objet complet (dont
    // opencodeSessionId) passe dans hiddenThreads, la session OpenCode et ses
    // donnees sont conservees (ADR-0089) ; seuls runtime et caches locaux
    // sont oublies apres la sauvegarde.
    dropThreadRuntime(username, thread.id);
    forgetOpencodeSessionCaches(thread.opencodeSessionId);
    logAuth({ event: 'thread_delete', account: username, result: 'ok', ip });
    sendJson(res, 200, { ok: true });
  }

  async function handleMeThreadsDelete(req, res, sess, ip) {
    const authed = requireAuthApi(sess, res);
    if (!authed) return;
    const raw = await readBody(req, MAX_API_BYTES);
    const data = parseBodyData(raw, req.headers['content-type']);
    if (!guardOriginAndCsrfJson(req, res, authed, data)) return;
    const username = authed.account.username;
    const checked = validateThreadDeleteIds(data);
    if (!checked.ok) {
      logAuth({ event: 'thread_delete', account: username, result: 'error', ip });
      sendJson(res, 400, { ok: false, error: checked.error });
      return;
    }
    const account = authed.account;
    const deleted = [];
    const errors = [];
    for (const id of checked.ids) {
      const thread = findThreadById(account, id);
      if (!thread) {
        errors.push({ id, error: 'Discussion introuvable.' });
        continue;
      }
      if (isThreadBusy(username, thread.id)) {
        errors.push({
          id,
          error: 'Une réponse est déjà en cours dans cette discussion.',
        });
        continue;
      }
      deleted.push(id);
    }
    if (deleted.length > 0) {
      const deletedIds = new Set(deleted);
      const previousThreads = account.threads;
      const previousHiddenThreads = account.hiddenThreads;
      const previousUpdatedAt = account.updatedAt;
      const previousMirror = account.opencodeSessionId;
      const ts = new Date(now()).toISOString();
      const removedThreads = (Array.isArray(previousThreads) ? previousThreads : []).filter(
        (thread) => thread && deletedIds.has(thread.id),
      );
      account.threads = (Array.isArray(previousThreads) ? previousThreads : []).filter(
        (thread) => !thread || !deletedIds.has(thread.id),
      );
      account.hiddenThreads = Array.isArray(previousHiddenThreads)
        ? previousHiddenThreads.slice()
        : [];
      for (const thread of removedThreads) {
        thread.hiddenAt = ts;
        account.hiddenThreads.push(thread);
      }
      account.updatedAt = ts;
      syncLegacyMirror(account);
      try {
        saveAccounts();
      } catch (err) {
        account.threads = previousThreads;
        if (previousHiddenThreads === undefined) delete account.hiddenThreads;
        else account.hiddenThreads = previousHiddenThreads;
        for (const thread of removedThreads) delete thread.hiddenAt;
        account.updatedAt = previousUpdatedAt;
        account.opencodeSessionId = previousMirror;
        throw err;
      }
      for (const id of deleted) dropThreadRuntime(username, id);
      // Aucune requete DELETE a OpenCode : on oublie seulement les caches
      // locaux des sessions des discussions masquees (ADR-0089).
      for (const thread of removedThreads) {
        forgetOpencodeSessionCaches(thread.opencodeSessionId);
      }
    }
    logAuth({
      event: 'thread_delete',
      account: username,
      result: errors.length === 0 ? 'ok' : 'error',
      ip,
    });
    sendJson(res, 200, { ok: true, deleted, errors });
  }

  async function handleAdminAccountsCreate(req, res, sess, ip) {
    const raw = await readBody(req, MAX_FORM_BYTES);
    const fields = parseForm(raw);
    if (!guardOriginAndCsrf(req, res, sess, fields)) return;
    const username = typeof fields.username === 'string' ? fields.username.trim() : '';
    const displayName = typeof fields.displayName === 'string' ? fields.displayName.trim() : '';
    const password = typeof fields.password === 'string' ? fields.password : '';
    const renderError = (message) => {
      sendHtml(
        res,
        400,
        renderAdminPage({
          account: sess.account,
          csrf: sess.csrf,
          accounts,
          error: message,
        }),
      );
    };
    if (!isValidUsername(username)) {
      logAuth({ event: 'admin_create_account', actor: sess.account.username, account: username, result: 'invalid_username', ip });
      renderError('Identifiant invalide : 2 à 32 caractères a-z, 0-9, _ ou - (noms réservés exclus).');
      return;
    }
    if (!isValidDisplayName(displayName)) {
      logAuth({ event: 'admin_create_account', actor: sess.account.username, account: username, result: 'invalid_name', ip });
      renderError("Nom d'affichage invalide (1 à 64 caractères, sans caractère de contrôle).");
      return;
    }
    if (!isValidPassword(password, MIN_MEMBER_PASSWORD)) {
      logAuth({ event: 'admin_create_account', actor: sess.account.username, account: username, result: 'invalid_password', ip });
      renderError(`Mot de passe invalide (${MIN_MEMBER_PASSWORD} caractères minimum).`);
      return;
    }
    if (accounts[username]) {
      logAuth({ event: 'admin_create_account', actor: sess.account.username, account: username, result: 'exists', ip });
      renderError('Ce compte existe déjà.');
      return;
    }
    const timestamp = new Date(now()).toISOString();
    accounts[username] = {
      username,
      displayName,
      role: 'member',
      active: true,
      password: hashPassword(password),
      totp: null,
      backupCodes: [],
      sessionEpoch: 1,
      opencodeSessionId: null,
      threads: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    saveAccounts();
    logAuth({ event: 'admin_create_account', actor: sess.account.username, account: username, result: 'ok', ip });
    redirect(res, 303, '/admin?ok=created');
  }

  async function handleAdminAccountAction(req, res, sess, action, accountId, ip) {
    const target = isValidUsername(accountId) ? accounts[accountId] : undefined;
    if (!target) {
      sendHtml(
        res,
        404,
        renderAdminPage({
          account: sess.account,
          csrf: sess.csrf,
          accounts,
          error: 'Compte introuvable.',
        }),
      );
      return;
    }
    const raw = await readBody(req, MAX_FORM_BYTES);
    const fields = parseForm(raw);
    if (!guardOriginAndCsrf(req, res, sess, fields)) return;

    if (action === 'reset-password') {
      const password = typeof fields.password === 'string' ? fields.password : '';
      if (!isValidPassword(password, MIN_MEMBER_PASSWORD)) {
        logAuth({ event: 'admin_reset_password', actor: sess.account.username, account: accountId, result: 'invalid_password', ip });
        sendHtml(
          res,
          400,
          renderAdminPage({
            account: sess.account,
            csrf: sess.csrf,
            accounts,
            error: `Mot de passe invalide (${MIN_MEMBER_PASSWORD} caractères minimum).`,
          }),
        );
        return;
      }
      target.password = hashPassword(password);
      invalidateAccount(target);
      logAuth({ event: 'admin_reset_password', actor: sess.account.username, account: accountId, result: 'ok', ip });
      redirect(res, 303, '/admin?ok=password_reset');
      return;
    }
    if (action === 'reset-mfa') {
      target.totp = null;
      target.backupCodes = [];
      pendingBackupPlain.delete(target.username);
      invalidateAccount(target);
      logAuth({ event: 'admin_reset_mfa', actor: sess.account.username, account: accountId, result: 'ok', ip });
      redirect(res, 303, '/admin?ok=mfa_reset');
      return;
    }
    if (action === 'disable') {
      if (target.username === sess.account.username) {
        logAuth({ event: 'admin_disable', actor: sess.account.username, account: accountId, result: 'self_refused', ip });
        sendHtml(
          res,
          400,
          renderAdminPage({
            account: sess.account,
            csrf: sess.csrf,
            accounts,
            error: 'Impossible de désactiver votre propre compte.',
          }),
        );
        return;
      }
      if (isAccountBusy(accountId)) {
        logAuth({ event: 'admin_disable', actor: sess.account.username, account: accountId, result: 'busy', ip });
        sendHtml(
          res,
          409,
          renderAdminPage({
            account: sess.account,
            csrf: sess.csrf,
            accounts,
            error: "L'agent travaille encore pour ce compte. Réessayez une fois le tour terminé.",
          }),
        );
        return;
      }
      target.active = false;
      pendingBackupPlain.delete(target.username);
      clearAccountThreadSessions(target);
      syncLegacyMirror(target);
      invalidateAccount(target);
      const runtime = appStates.get(accountId);
      if (runtime) runtime.threads.clear();
      clearAccountHistoryAttempts(accountId);
      logAuth({ event: 'admin_disable', actor: sess.account.username, account: accountId, result: 'ok', ip });
      redirect(res, 303, '/admin?ok=disabled');
      return;
    }
    if (action === 'enable') {
      target.active = true;
      target.updatedAt = new Date(now()).toISOString();
      saveAccounts();
      logAuth({ event: 'admin_enable', actor: sess.account.username, account: accountId, result: 'ok', ip });
      redirect(res, 303, '/admin?ok=enabled');
      return;
    }
    if (action === 'new-session') {
      if (isAccountBusy(accountId)) {
        sendHtml(
          res,
          409,
          renderAdminPage({
            account: sess.account,
            csrf: sess.csrf,
            accounts,
            error: "L'agent travaille encore pour ce compte.",
          }),
        );
        return;
      }
      clearAccountThreadSessions(target);
      syncLegacyMirror(target);
      target.updatedAt = new Date(now()).toISOString();
      saveAccounts();
      const runtime = appStates.get(accountId);
      if (runtime) runtime.threads.clear();
      clearAccountHistoryAttempts(accountId);
      logAuth({ event: 'admin_reset_session', actor: sess.account.username, account: accountId, result: 'ok', ip });
      redirect(res, 303, '/admin?ok=session_reset');
      return;
    }
    sendHtml(
      res,
      404,
      renderStatusPage({
        account: sess.account,
        csrf: sess.csrf,
        title: 'Introuvable',
        message: 'Action inconnue.',
        current: '',
      }),
    );
  }

  function invalidateAccount(account) {
    account.sessionEpoch = (account.sessionEpoch || 0) + 1;
    account.updatedAt = new Date(now()).toISOString();
    saveAccounts();
    deleteSessionsForAccount(account.username);
  }

  async function handleAdminPage(req, res, sess, url) {
    const okCode = url.searchParams.get('ok');
    const notice =
      typeof okCode === 'string' && Object.hasOwn(ADMIN_NOTICES, okCode)
        ? ADMIN_NOTICES[okCode]
        : '';
    // Budget total partage entre le tableau d'usage (liste des sessions) et
    // la serie 30 jours : la seconde ne recoit que le temps restant
    // (DEFAULT_ADMIN_USAGE_TOTAL_MS, ADR-0091).
    const startedAt = Date.now();
    const ownership = Object.values(accounts);
    const usageResult = await fetchOpencodeUsage();
    const usage = usageResult.available
      ? {
          available: true,
          summary: summarizeAccountUsage(ownership, usageResult.sessions),
        }
      : { available: false, summary: null };
    const elapsed = Date.now() - startedAt;
    const seriesBudget = Math.max(0, adminUsageTotalMs - elapsed);
    const seriesResult = usageResult.available
      ? await fetchOpencodeUsageSeries(ownership, seriesBudget)
      : { available: false, series: null };
    const series = seriesResult.available
      ? { available: true, series: seriesResult.series }
      : { available: false, series: null };
    sendHtml(
      res,
      200,
      renderAdminPage({
        account: sess.account,
        csrf: sess.csrf,
        accounts,
        notice,
        usage,
        series,
      }),
    );
  }

  function handleAdminSessionsPage(req, res, sess) {
    sendHtml(
      res,
      200,
      renderAdminSessionsPage({
        account: sess.account,
        csrf: sess.csrf,
        accounts,
      }),
    );
  }

  function handleAdminAccountThreads(req, res, sess, accountId) {
    const target = isValidUsername(accountId) ? accounts[accountId] : undefined;
    if (!target) {
      sendHtml(
        res,
        404,
        renderStatusPage({
          account: sess.account,
          csrf: sess.csrf,
          title: 'Introuvable',
          message: 'Compte introuvable.',
          current: '',
        }),
      );
      return;
    }
    sendHtml(
      res,
      200,
      renderAdminAccountThreadsPage({
        account: sess.account,
        csrf: sess.csrf,
        target,
        threads: sortedThreadsFor(target),
      }),
    );
  }

  async function handleAdminThreadDetail(req, res, sess, accountId, threadId, ip) {
    const target = isValidUsername(accountId) ? accounts[accountId] : undefined;
    if (!target) {
      sendHtml(
        res,
        404,
        renderStatusPage({
          account: sess.account,
          csrf: sess.csrf,
          title: 'Introuvable',
          message: 'Compte introuvable.',
          current: '',
        }),
      );
      return;
    }
    const thread = findThreadById(target, threadId);
    if (!thread) {
      sendHtml(
        res,
        404,
        renderStatusPage({
          account: sess.account,
          csrf: sess.csrf,
          title: 'Introuvable',
          message: 'Discussion introuvable.',
          current: '',
        }),
      );
      return;
    }
    let messages = [];
    let error = '';
    if (!thread.opencodeSessionId) {
      error = "Aucune session OpenCode n'est associée à cette discussion.";
    } else {
      try {
        messages = await fetchOpencodeMessages(
          thread.opencodeSessionId,
          100,
          Math.min(opencodeRequestTimeoutMs, historyTimeoutMs),
        );
        logAuth({ event: 'admin_view_thread', actor: sess.account.username, account: accountId, result: 'ok', ip });
      } catch (err) {
        error = taskErrorMessage(err);
        logAuth({ event: 'admin_view_thread', actor: sess.account.username, account: accountId, result: 'error', ip });
      }
    }
    sendHtml(
      res,
      200,
      renderAdminThreadDetailPage({
        account: sess.account,
        csrf: sess.csrf,
        target,
        thread,
        messages,
        error,
      }),
    );
  }

  function serveStatic(res, name) {
    if (!Object.prototype.hasOwnProperty.call(STATIC_FILES, name)) {
      sendText(res, 404, 'Introuvable');
      return;
    }
    let content;
    try {
      content = fs.readFileSync(path.join(staticDir, name));
    } catch {
      sendText(res, 404, 'Introuvable');
      return;
    }
    sendResponse(res, 200, {
      headers: {
        'Content-Type': STATIC_FILES[name],
        'Content-Length': String(content.length),
      },
      body: content,
    });
  }

  function servePublicRootFile(res, name) {
    const type = PUBLIC_ROOT_FILES[name];
    if (!type) {
      sendText(res, 404, 'Introuvable');
      return;
    }
    let content;
    try {
      content = fs.readFileSync(path.join(staticDir, name));
    } catch {
      sendText(res, 404, 'Introuvable');
      return;
    }
    const headers = {
      'Content-Type': type,
      'Content-Length': String(content.length),
    };
    if (name === 'sw.js') headers['Service-Worker-Allowed'] = '/';
    sendResponse(res, 200, { headers, body: content });
  }

  // --- Routage ------------------------------------------------------------

  async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendText(res, 400, 'Requête invalide');
      return;
    }
    const pathname = url.pathname;
    const method = req.method || 'GET';
    const ip = clientIp(req);

    if (pathname.startsWith('/static/')) {
      if (method !== 'GET') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      serveStatic(res, pathname.slice('/static/'.length));
      return;
    }

    if (pathname === '/manifest.webmanifest' || pathname === '/sw.js') {
      if (method !== 'GET') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      servePublicRootFile(res, pathname.slice(1));
      return;
    }

    const sess = getSession(req);

    if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
      if (!sess || sess.kind !== 'auth') {
        sendJson(res, 401, { ok: false, error: 'Authentification requise.' });
        return;
      }
      if (sess.account.role !== 'admin') {
        sendJson(res, 403, { ok: false, error: 'Accès refusé.' });
        return;
      }
      // Seuls POST sont interceptes ici : GET /api/admin/files/delete et
      // /api/admin/files/download retombent dans /api/admin/files* (compte
      // nomme « delete » ou « download »), PUT/DELETE y donnent 405.
      if (pathname === '/api/admin/files/delete' && method === 'POST') {
        await handleAdminFilesDelete(req, res, sess, ip);
        return;
      }
      if (pathname === '/api/admin/files/download' && method === 'POST') {
        await handleAdminFilesDownload(req, res, sess);
        return;
      }
      if (pathname === '/api/admin/folders/delete') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
          return;
        }
        await handleAdminFoldersDelete(req, res, sess, ip);
        return;
      }
      if (pathname === '/api/admin/files' || pathname.startsWith('/api/admin/files/')) {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
          return;
        }
        if (pathname === '/api/admin/files') {
          sendJson(res, 400, { ok: false, error: 'Compte requis.' });
          return;
        }
        handleAdminFilesApi(req, res, sess, pathname);
        return;
      }
      sendJson(res, 404, { ok: false, error: 'Introuvable.' });
      return;
    }

    if (pathname === '/login') {
      if (method === 'GET') {
        handleLoginGet(req, res, sess);
        return;
      }
      if (method === 'POST') {
        await handleLoginPost(req, res, sess, ip);
        return;
      }
      sendText(res, 405, 'Méthode non autorisée');
      return;
    }

    if (pathname === '/auth/login') {
      if (method !== 'POST') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      await handleLoginPost(req, res, sess, ip);
      return;
    }

    if (pathname === '/auth/logout') {
      if (method !== 'POST') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      await handleLogout(req, res, sess);
      return;
    }

    if (pathname === '/setup/totp') {
      if (method === 'GET') {
        handleSetupGet(req, res, sess);
        return;
      }
      if (method === 'POST') {
        await handleSetupPost(req, res, sess, ip);
        return;
      }
      sendText(res, 405, 'Méthode non autorisée');
      return;
    }

    if (pathname === '/auth/totp') {
      if (method === 'GET') {
        handleTotpGet(req, res, sess);
        return;
      }
      if (method === 'POST') {
        await handleTotpPost(req, res, sess, ip);
        return;
      }
      sendText(res, 405, 'Méthode non autorisée');
      return;
    }

    if (pathname === '/') {
      if (method !== 'GET') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      if (!sess) {
        redirect(res, 303, '/login');
        return;
      }
      if (sess.kind !== 'auth') {
        redirect(res, 303, pendingRoute(sess.account));
        return;
      }
      redirect(res, 303, sess.account.role === 'admin' ? '/admin' : '/app');
      return;
    }

    if (pathname === '/app') {
      if (method !== 'GET') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      await handleAppGet(req, res, sess, url);
      return;
    }

    if (pathname === '/app/files') {
      if (method !== 'GET') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      handleFilesPageGet(req, res, sess);
      return;
    }

    if (pathname === '/api/me/files') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
        return;
      }
      handleMeFilesList(req, res, sess);
      return;
    }

    if (pathname === '/api/me/files/delete') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
        return;
      }
      await handleMeFilesDelete(req, res, sess, ip);
      return;
    }

    if (pathname === '/api/me/folders/delete') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
        return;
      }
      await handleMeFoldersDelete(req, res, sess, ip);
      return;
    }

    if (pathname === '/api/me/files/download') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
        return;
      }
      await handleMeFilesDownload(req, res, sess);
      return;
    }

    if (pathname.startsWith('/api/me/files/')) {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
        return;
      }
      handleMeFileDownload(req, res, sess, pathname);
      return;
    }

    if (pathname === '/api/me/state') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
        return;
      }
      await handleMeState(req, res, sess);
      return;
    }

    if (pathname === '/api/me/messages') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
        return;
      }
      await handleMeMessages(req, res, sess, ip);
      return;
    }

    if (pathname === '/api/me/new-session') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
        return;
      }
      await handleMeNewSession(req, res, sess, ip);
      return;
    }

    if (pathname === '/api/me/threads') {
      if (method === 'GET') {
        await handleMeThreadsList(req, res, sess);
        return;
      }
      if (method === 'POST') {
        await handleMeThreadsCreate(req, res, sess, ip);
        return;
      }
      sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
      return;
    }

    if (pathname === '/api/me/threads/delete') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
        return;
      }
      await handleMeThreadsDelete(req, res, sess, ip);
      return;
    }

    if (pathname.startsWith('/api/me/threads/')) {
      const rest = pathname.slice('/api/me/threads/'.length);
      const segments = rest.split('/');
      if (segments.length === 2 && segments[1] === 'state') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
          return;
        }
        const threadId = decodePathSegment(segments[0]);
        if (threadId === null) {
          sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
          return;
        }
        await handleMeThreadState(req, res, sess, threadId);
        return;
      }
      if (segments.length === 2 && segments[1] === 'messages') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
          return;
        }
        const threadId = decodePathSegment(segments[0]);
        if (threadId === null) {
          sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
          return;
        }
        await handleMeThreadMessages(req, res, sess, threadId, ip);
        return;
      }
      if (segments.length === 2 && segments[1] === 'refresh') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
          return;
        }
        const threadId = decodePathSegment(segments[0]);
        if (threadId === null) {
          sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
          return;
        }
        await handleMeThreadRefresh(req, res, sess, threadId);
        return;
      }
      if (segments.length === 2 && segments[1] === 'rename') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
          return;
        }
        const threadId = decodePathSegment(segments[0]);
        if (threadId === null) {
          sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
          return;
        }
        await handleMeThreadRename(req, res, sess, threadId, ip);
        return;
      }
      if (segments.length === 2 && segments[1] === 'stop') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
          return;
        }
        const threadId = decodePathSegment(segments[0]);
        if (threadId === null) {
          sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
          return;
        }
        await handleMeThreadStop(req, res, sess, threadId, ip);
        return;
      }
      if (segments.length === 2 && segments[1] === 'attachments') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
          return;
        }
        const threadId = decodePathSegment(segments[0]);
        if (threadId === null) {
          sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
          return;
        }
        await handleMeThreadAttachments(req, res, sess, threadId, url, ip);
        return;
      }
      if (segments.length === 1) {
        if (method !== 'DELETE') {
          sendJson(res, 405, { ok: false, error: 'Méthode non autorisée.' });
          return;
        }
        const threadId = decodePathSegment(segments[0]);
        if (threadId === null) {
          sendJson(res, 404, { ok: false, error: 'Discussion introuvable.' });
          return;
        }
        await handleMeThreadDelete(req, res, sess, threadId, ip);
        return;
      }
      sendJson(res, 404, { ok: false, error: 'Introuvable.' });
      return;
    }

    if (pathname === '/admin') {
      if (method !== 'GET') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      const authed = requireAdminPage(sess, res);
      if (!authed) return;
      await handleAdminPage(req, res, authed, url);
      return;
    }

    if (pathname === '/admin/files') {
      if (method !== 'GET') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      const authed = requireAdminPage(sess, res);
      if (!authed) return;
      handleAdminFilesPage(req, res, authed);
      return;
    }

    if (pathname === '/admin/sessions') {
      if (method !== 'GET') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      const authed = requireAdminPage(sess, res);
      if (!authed) return;
      handleAdminSessionsPage(req, res, authed);
      return;
    }

    if (pathname.startsWith('/admin/sessions/')) {
      if (method !== 'GET') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      const authed = requireAdminPage(sess, res);
      if (!authed) return;
      const rest = pathname.slice('/admin/sessions/'.length);
      const segments = rest.split('/');
      if (segments.length === 1) {
        const rawId = decodePathSegment(segments[0]);
        if (rawId === null || !isValidUsername(rawId) || rawId.includes('/')) {
          sendText(res, 404, 'Introuvable');
          return;
        }
        handleAdminAccountThreads(req, res, authed, rawId);
        return;
      }
      if (segments.length === 2) {
        const rawId = decodePathSegment(segments[0]);
        const threadId = decodePathSegment(segments[1]);
        if (
          rawId === null ||
          threadId === null ||
          !isValidUsername(rawId) ||
          rawId.includes('/') ||
          !THREAD_ID_RE.test(threadId)
        ) {
          sendText(res, 404, 'Introuvable');
          return;
        }
        await handleAdminThreadDetail(req, res, authed, rawId, threadId, ip);
        return;
      }
      sendText(res, 404, 'Introuvable');
      return;
    }

    if (pathname === '/admin/accounts') {
      if (method !== 'POST') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      const authed = requireAdminPage(sess, res);
      if (!authed) return;
      await handleAdminAccountsCreate(req, res, authed, ip);
      return;
    }

    const actionMatch = pathname.match(
      /^\/admin\/accounts\/([a-z0-9_-]{2,32})\/(reset-password|reset-mfa|disable|enable|new-session)$/,
    );
    if (actionMatch) {
      if (method !== 'POST') {
        sendText(res, 405, 'Méthode non autorisée');
        return;
      }
      const authed = requireAdminPage(sess, res);
      if (!authed) return;
      await handleAdminAccountAction(req, res, authed, actionMatch[2], actionMatch[1], ip);
      return;
    }

    sendText(res, 404, 'Introuvable');
  }

  function handleError(res, err) {
    if (err instanceof HttpError) {
      if (res.headersSent) {
        res.end();
        return;
      }
      sendText(res, err.status, err.message);
      return;
    }
    if (!res.headersSent) {
      sendText(res, 500, 'Erreur interne');
    } else {
      res.end();
    }
  }

  async function start() {
    loadState();
    server = http.createServer((req, res) => {
      handleRequest(req, res).catch((err) => handleError(res, err));
    });
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(configuredPort, host);
    });
    const address = server.address();
    actualPort =
      address && typeof address === 'object' && Number.isInteger(address.port)
        ? address.port
        : configuredPort;
    return { port: actualPort, host };
  }

  async function stop() {
    if (!server) return;
    const target = server;
    server = null;
    if (typeof target.closeAllConnections === 'function') target.closeAllConnections();
    await new Promise((resolve) => target.close(() => resolve()));
  }

  return {
    start,
    stop,
    get port() {
      return actualPort;
    },
    get host() {
      return host;
    },
  };
}

// --- Lancement reel -------------------------------------------------------

export async function main() {
  const optionsPath = '/data/options.json';
  const servicePath = '/data/home/.config/opencode/service.json';
  let options;
  try {
    options = JSON.parse(fs.readFileSync(optionsPath, 'utf8'));
  } catch {
    throw new Error(`options illisibles: ${optionsPath}`);
  }
  if (!options || typeof options !== 'object') throw new Error('options invalides');
  let service;
  try {
    service = JSON.parse(fs.readFileSync(servicePath, 'utf8'));
  } catch {
    throw new Error(`configuration du service OpenCode illisible: ${servicePath}`);
  }
  const opencodePassword =
    service && typeof service.password === 'string' ? service.password : '';
  if (!opencodePassword) {
    throw new Error('mot de passe du service OpenCode absent');
  }
  const rawPort =
    options.portal_port == null || options.portal_port === ''
      ? DEFAULT_PORT
      : Number(options.portal_port);
  if (!Number.isInteger(rawPort) || rawPort < MIN_PORT || rawPort > MAX_PORT) {
    throw new Error(`portal_port invalide (${MIN_PORT}-${MAX_PORT})`);
  }
  const adminPassword =
    typeof options.portal_admin_password === 'string' ? options.portal_admin_password : '';
  const portal = createPortal({
    dataDir: '/data/portal',
    opencodeBase: 'http://127.0.0.1:4096',
    opencodePassword,
    adminPassword,
    port: rawPort,
    host: '0.0.0.0',
    secureCookies: true,
    atelierRoot: '/data/atelier',
  });
  const { port } = await portal.start();
  process.stderr.write(`[portail] ecoute sur 0.0.0.0:${port}\n`);
  const shutdown = () => {
    portal
      .stop()
      .catch(() => {})
      .finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return portal;
}

const isDirect =
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirect) {
  main().catch((err) => {
    const message = err && err.message ? err.message : String(err);
    process.stderr.write(`[portail] erreur: ${message}\n`);
    process.exit(1);
  });
}

// Rejet fetch pour delai : le nom undici (TimeoutError, HeadersTimeoutError,
// BodyTimeoutError) peut etre direct ou porte par err.cause quand undici
// enveloppe l'erreur dans un TypeError('fetch failed').
function isTimeoutErrorName(name) {
  return (
    name === 'TimeoutError' ||
    name === 'HeadersTimeoutError' ||
    name === 'BodyTimeoutError'
  );
}
