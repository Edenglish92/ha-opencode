#!/usr/bin/env node
/**
 * Tests hermetiques du portail famille (opencode_vscode/family-portal.mjs).
 * Localhost uniquement, repertoire de donnees temporaire, horloge TOTP
 * injectable et faux serveur OpenCode local. Aucun acces reseau externe.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  createPortal,
  totpCode,
  deriveActivityFromMessages,
  deriveDraftFromMessages,
  accumulateDraftFromMessages,
  DRAFT_MAX_ENTRIES,
  DRAFT_READ_LIMIT,
  DEFAULT_ACTIVITY_TIMEOUT_MS,
  DEFAULT_ACTIVITY_CACHE_MS,
  DEFAULT_TASK_TIMEOUT_MS,
  DEFAULT_HISTORY_TIMEOUT_MS,
  DEFAULT_HISTORY_REFRESH_MS,
  DEFAULT_WAIT_SLICE_MS,
  DEFAULT_USAGE_TIMEOUT_MS,
  DEFAULT_USAGE_CACHE_MS,
  DEFAULT_USAGE_SERIES_TIMEOUT_MS,
  DEFAULT_ADMIN_USAGE_TOTAL_MS,
  MAX_LISTED_FILES,
  MAX_LISTED_FOLDERS,
  MAX_LIST_ENTRIES_VISITED,
  MAX_FOLDER_DELETE_ENTRIES,
  MAX_FOLDER_DELETE_DEPTH,
  USAGE_SERIES_DAYS,
  USAGE_SERIES_CONCURRENCY,
  USAGE_SERIES_MAX_PAGES,
  parseOpencodeUsageSession,
  parseOpencodeSessionIndexEntry,
  extractOpencodeUsageSessions,
  buildOpencodeUsageMap,
  accountOpencodeSessionIds,
  opencodeTokensTotal,
  summarizeAccountUsage,
  usageDayKey,
  usageWindowDays,
  localDayStartMs,
  parseOpencodeUsageMessage,
  buildUsageSeries,
  formatCompactTokens,
  renderAdminUsageChart,
} from '../opencode_vscode/family-portal.mjs';

const ADMIN_PASSWORD = 'admin-portal-password-123456';
const FAKE_PASSWORD = 'opencode-fake-password-xyz';
const MEMBER_PASSWORD = 'lea-password-12345';
const TEST_TIME = 1_800_000_000_000; // horloge fixe (ms)
const CSP =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
  "img-src 'self' data:; connect-src 'self'; form-action 'self'; " +
  "manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; " +
  "font-src 'self' data:; frame-src 'self'";

// --- TOTP independant (pour ne pas tester le portail avec son propre code) --

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeB32(secret) {
  const clean = secret.toUpperCase().replace(/=+$/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const index = B32.indexOf(ch);
    assert.notEqual(index, -1, `caractere base32 invalide: ${ch}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function expectedTotp(secret, timeMs, digits = 6) {
  const step = Math.floor(timeMs / 1000 / 30);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', decodeB32(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

// --- Faux serveur OpenCode local ------------------------------------------

async function startFakeOpencode() {
  const fake = {
    url: '',
    requests: [],
    waitDelayMs: 0,
    waitGate: null,
    waitHandler: null,
    trackWaitAbort: false,
    waitAborted: false,
    trackPromptAbort: false,
    promptAborted: false,
    promptHandler: null,
    interruptHandler: null,
    sessionInfo: null,
    messageData: null,
    messageHandler: null,
    messageGate: null,
    messageDelayMs: 0,
    sessionCounter: 0,
    sessionTitles: null,
    sessionTitle: null,
    sessionTitleGate: null,
    sessionList: null,
    sessionListHandler: null,
    sessionListGate: null,
    sessionListDelayMs: 0,
  };
  const server = http.createServer(async (req, res) => {
    res.on('error', () => {});
    req.on('error', () => {});
    let raw = '';
    try {
      for await (const chunk of req) raw += chunk;
    } catch {
      return;
    }
    let json = null;
    if (raw) {
      try {
        json = JSON.parse(raw);
      } catch {
        json = null;
      }
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const record = {
      method: req.method,
      path: url.pathname,
      search: url.search,
      body: json,
      raw,
      authorization: req.headers.authorization,
      accept: req.headers.accept,
    };
    fake.requests.push(record);
    const expectedAuth =
      'Basic ' + Buffer.from(`opencode:${FAKE_PASSWORD}`).toString('base64');
    const send = (status, payload) => {
      if (res.writableEnded || res.destroyed) return;
      if (payload === undefined) {
        res.writeHead(status);
        res.end();
      } else {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      }
    };
    if (req.headers.authorization !== expectedAuth) {
      send(401, { error: 'unauthorized' });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/session') {
      fake.sessionCounter += 1;
      const id = `ses_test_${fake.sessionCounter}`;
      send(200, { data: { id } });
      return;
    }
    const promptMatch = url.pathname.match(/^\/api\/session\/([^/]+)\/prompt$/);
    if (req.method === 'POST' && promptMatch) {
      // Arret pendant l'envoi (ADR-0104) : le portail annule le POST /prompt
      // en vol par le signal du tour ; la connexion se ferme sans reponse.
      if (fake.trackPromptAbort) {
        res.on('close', () => {
          if (!res.writableEnded) fake.promptAborted = true;
        });
        req.on('aborted', () => {
          fake.promptAborted = true;
        });
      }
      if (fake.promptHandler) {
        const outcome = await fake.promptHandler(promptMatch[1], record, fake);
        if (outcome) {
          if (outcome.delay) await new Promise((r) => setTimeout(r, outcome.delay));
          send(outcome.status ?? 200, outcome.body ?? {});
          return;
        }
      }
      send(200, { data: {} });
      return;
    }
    const waitMatch = url.pathname.match(/^\/api\/experimental\/session\/([^/]+)\/wait$/);
    if (req.method === 'POST' && waitMatch) {
      // Arret d'un tour (ADR-0104) : le portail relache le long-poll en
      // abandonnant la requete ; la connexion se ferme avant toute reponse.
      if (fake.trackWaitAbort) {
        res.on('close', () => {
          if (!res.writableEnded) fake.waitAborted = true;
        });
        req.on('aborted', () => {
          fake.waitAborted = true;
        });
      }
      if (fake.waitGate) await fake.waitGate;
      if (fake.waitHandler) {
        const outcome = await fake.waitHandler(waitMatch[1], record, fake);
        if (outcome) {
          if (outcome.delay) await new Promise((r) => setTimeout(r, outcome.delay));
          send(outcome.status ?? 200, outcome.body ?? {});
          return;
        }
      }
      if (fake.waitDelayMs > 0) {
        await new Promise((r) => setTimeout(r, fake.waitDelayMs));
      }
      send(200, { data: {} });
      return;
    }
    const messageMatch = url.pathname.match(/^\/api\/session\/([^/]+)\/message$/);
    // Arret d'un tour (ADR-0104) : la seule route du serveur OpenCode 2.7.0 est
    // POST /api/session/<id>/interrupt (aucune route /abort).
    const interruptMatch = url.pathname.match(/^\/api\/session\/([^/]+)\/interrupt$/);
    if (req.method === 'POST' && interruptMatch) {
      if (fake.interruptHandler) {
        const outcome = await fake.interruptHandler(interruptMatch[1], record, fake);
        if (outcome) {
          if (outcome.delay) await new Promise((r) => setTimeout(r, outcome.delay));
          send(outcome.status ?? 200, outcome.body ?? {});
          return;
        }
      }
      send(200, { data: { interrupted: true } });
      return;
    }
    if (req.method === 'GET' && messageMatch) {
      if (fake.messageGate) await fake.messageGate;
      if (fake.messageDelayMs > 0) {
        await new Promise((r) => setTimeout(r, fake.messageDelayMs));
      }
      if (fake.messageHandler) {
        const outcome = await fake.messageHandler(messageMatch[1], record, fake);
        if (outcome) {
          if (outcome.delay) await new Promise((r) => setTimeout(r, outcome.delay));
          send(outcome.status ?? 200, outcome.body ?? {});
          return;
        }
      }
      let data = [];
      if (typeof fake.messageData === 'function') data = fake.messageData(messageMatch[1]);
      else if (Array.isArray(fake.messageData)) data = fake.messageData;
      send(200, { data });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/session') {
      if (fake.sessionListGate) await fake.sessionListGate;
      if (fake.sessionListDelayMs > 0) {
        await new Promise((r) => setTimeout(r, fake.sessionListDelayMs));
      }
      if (fake.sessionListHandler) {
        const outcome = await fake.sessionListHandler(record, url.searchParams, fake);
        if (outcome) {
          if (outcome.delay) await new Promise((r) => setTimeout(r, outcome.delay));
          send(outcome.status ?? 200, outcome.body ?? {});
          return;
        }
      }
      let payload = { data: [] };
      if (typeof fake.sessionList === 'function') payload = fake.sessionList(url.searchParams, fake);
      else if (fake.sessionList !== null && fake.sessionList !== undefined) {
        payload = fake.sessionList;
      }
      send(200, payload);
      return;
    }
    const sessionMatch = url.pathname.match(/^\/api\/session\/([^/]+)$/);
    if (req.method === 'GET' && sessionMatch) {
      if (fake.sessionTitleGate) await fake.sessionTitleGate;
      const sessionId = sessionMatch[1];
      if (fake.sessionInfo) {
        let info;
        if (typeof fake.sessionInfo === 'function') info = fake.sessionInfo(sessionId);
        else if (Object.prototype.hasOwnProperty.call(fake.sessionInfo, sessionId)) {
          info = fake.sessionInfo[sessionId];
        }
        if (info !== undefined && info !== null) {
          send(200, { data: info });
          return;
        }
      }
      let entry;
      if (typeof fake.sessionTitle === 'function') entry = fake.sessionTitle(sessionId);
      else if (
        fake.sessionTitles &&
        Object.prototype.hasOwnProperty.call(fake.sessionTitles, sessionId)
      ) {
        entry = fake.sessionTitles[sessionId];
      }
      if (entry === undefined || entry === null) {
        send(404, { error: 'not found' });
        return;
      }
      if (typeof entry === 'object') {
        send(entry.status ?? 200, entry.body ?? {});
        return;
      }
      send(200, { data: { id: sessionId, title: String(entry) } });
      return;
    }
    if (req.method === 'DELETE' && /^\/api\/session\/[^/]+$/.test(url.pathname)) {
      send(204);
      return;
    }
    send(404, { error: 'not found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = async () => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve()));
  };
  return fake;
}

// --- Harness portail ------------------------------------------------------

async function startPortal(overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'family-portal-test-'));
  const dataDir = path.join(root, 'portal');
  const atelierRoot = path.join(root, 'atelier');
  const fake = overrides.fake || (await startFakeOpencode());
  const clock = { time: overrides.startTime ?? TEST_TIME };
  if (typeof overrides.seed === 'function') {
    overrides.seed({ root, dataDir, atelierRoot });
  }
  const portalOptions = {
    dataDir,
    opencodeBase: fake.url,
    opencodePassword: FAKE_PASSWORD,
    adminPassword: ADMIN_PASSWORD,
    port: 0,
    host: '127.0.0.1',
    secureCookies: true,
    now: () => clock.time,
    atelierRoot,
    busyDelayMs: 5,
    busyRetries: 1,
    taskTimeoutMs: 5000,
    ...(overrides.portal || {}),
  };
  const portal = createPortal(portalOptions);
  const info = await portal.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;
  return {
    root,
    dataDir,
    atelierRoot,
    fake,
    clock,
    portal,
    baseUrl,
    async close() {
      await portal.stop();
      await fake.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

// --- Client HTTP avec jar de cookies manuel -------------------------------

function makeClient(baseUrl) {
  const cookies = new Map();
  function cookieHeader() {
    return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async function request(pathname, opts = {}) {
    const method = opts.method || 'GET';
    const headers = { ...(opts.headers || {}) };
    if (cookies.size > 0) headers.Cookie = cookieHeader();
    if (method !== 'GET') {
      if (opts.origin !== null) headers.Origin = opts.origin ?? baseUrl;
      if (opts.csrf) headers['X-CSRF-Token'] = opts.csrf;
    }
    let payload;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(opts.json);
    } else if (opts.form !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(opts.form).toString();
    } else if (opts.body !== undefined) {
      payload = opts.body;
    }
    const res = await fetch(baseUrl + pathname, {
      method,
      headers,
      body: payload,
      redirect: 'manual',
    });
    const setCookies =
      typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const pair = sc.split(';')[0];
      const index = pair.indexOf('=');
      if (index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value === '' || /(?:^|;\s*)Max-Age=0(?:\s|;|$)/i.test(sc)) cookies.delete(name);
      else cookies.set(name, value);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    const text = bytes.toString('utf8');
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { status: res.status, headers: res.headers, text, bytes, data, setCookies };
  }
  return {
    cookies,
    request,
    get: (p, o = {}) => request(p, { ...o, method: 'GET' }),
    post: (p, o = {}) => request(p, { ...o, method: 'POST' }),
  };
}

// Requete brute de televersement dont le corps peut etre retenu ou omis
// (verifie les refus avant lecture et la limite sans Content-Length).
function rawUploadStart(baseUrl, { path: reqPath, headers = {}, contentLength } = {}) {
  const target = new URL(reqPath, baseUrl);
  let settled = false;
  let resolveResp;
  let rejectResp;
  const response = new Promise((resolve, reject) => {
    resolveResp = resolve;
    rejectResp = reject;
  });
  const req = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method: 'POST',
      headers: {
        ...(contentLength !== undefined ? { 'Content-Length': contentLength } : {}),
        ...headers,
      },
    },
    (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => {
        if (settled) return;
        settled = true;
        let data = null;
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
        resolveResp({ status: res.statusCode, headers: res.headers, text, data });
      });
    },
  );
  req.on('error', (err) => {
    if (settled) return;
    settled = true;
    rejectResp(err);
  });
  req.on('close', () => {
    if (settled) return;
    settled = true;
    rejectResp(new Error('requete fermee sans reponse'));
  });
  return { req, response };
}

function rawUploadHeaders(baseUrl, client, csrf) {
  const cookie = [...client.cookies.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  return {
    Cookie: cookie,
    Origin: baseUrl,
    'X-CSRF-Token': csrf,
    'Content-Type': 'application/octet-stream',
  };
}

// Requete brute (en-tetes libres, dont Host) pour verifier le controle
// d'Origine derriere un proxy public.
function rawHttp(baseUrl, { method = 'GET', path: reqPath = '/', headers = {}, body = '' } = {}) {
  const target = new URL(reqPath, baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method,
        headers: {
          ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
          ...headers,
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, text });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

// Requete brute JSON dont la reponse en flux peut etre suspendue (pour tenir un
// creneau de telechargement) ou coupee en cours d'archive.
function rawJsonPost(baseUrl, client, csrf, reqPath, json, { pause = false } = {}) {
  const target = new URL(reqPath, baseUrl);
  const payload = JSON.stringify(json);
  const req = http.request({
    hostname: target.hostname,
    port: target.port,
    path: target.pathname + target.search,
    method: 'POST',
    headers: {
      Cookie: [...client.cookies.entries()]
        .map(([k, v]) => `${k}=${v}`)
        .join('; '),
      Origin: baseUrl,
      'X-CSRF-Token': csrf,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
    },
  });
  const response = new Promise((resolve, reject) => {
    req.once('response', (res) => {
      if (pause) res.pause();
      resolve(res);
    });
    req.once('error', reject);
  });
  req.end(payload);
  return { req, response };
}

// Nombre de descripteurs ouverts dans le processus de test (le portail tourne
// dans le meme processus) : un telechargement ne doit pas en laisser derriere
// lui.
function selfFdCount() {
  return fs.readdirSync('/proc/self/fd').length;
}

// Trace des ouvertures/fermetures sous une racine (et via /proc/self/fd) :
// mesure le nombre maximal de descripteurs ouverts en meme temps et ceux qui
// restent ouverts a la fin.
function installFdWatch(roots) {
  const original = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    close: fs.close,
    createReadStream: fs.createReadStream,
  };
  const active = new Map();
  let maxActive = 0;
  let opens = 0;
  const tracked = (target) => {
    const str = String(target);
    return roots.some((root) => str.startsWith(root)) || str.startsWith('/proc/self/fd/');
  };
  const markClosed = (fd) => {
    active.delete(fd);
  };
  fs.openSync = function (target, flags, ...args) {
    const fd = original.openSync.call(fs, target, flags, ...args);
    if (tracked(target)) {
      opens += 1;
      active.set(fd, String(target));
      if (active.size > maxActive) maxActive = active.size;
    }
    return fd;
  };
  fs.closeSync = function (fd, ...args) {
    markClosed(fd);
    return original.closeSync.call(fs, fd, ...args);
  };
  fs.close = function (fd, ...args) {
    markClosed(fd);
    return original.close.call(fs, fd, ...args);
  };
  fs.createReadStream = function (target, options, ...args) {
    const stream = original.createReadStream.call(fs, target, options, ...args);
    if (options && typeof options.fd === 'number' && active.has(options.fd)) {
      const fd = options.fd;
      stream.once('close', () => markClosed(fd));
    }
    return stream;
  };
  return {
    get maxActive() {
      return maxActive;
    },
    get opens() {
      return opens;
    },
    get activeCount() {
      return active.size;
    },
    activeTargets() {
      return [...active.values()];
    },
    restore() {
      fs.openSync = original.openSync;
      fs.closeSync = original.closeSync;
      fs.close = original.close;
      fs.createReadStream = original.createReadStream;
    },
  };
}

// --- Petits utilitaires ---------------------------------------------------

function extractCsrf(html) {
  const match =
    html.match(/name="_csrf" value="([^"]+)"/) ||
    html.match(/name="csrf-token" content="([^"]+)"/) ||
    html.match(/data-csrf="([^"]+)"/);
  assert.ok(match, 'jeton CSRF absent de la page');
  return match[1];
}

function extractTotpSecret(html) {
  const match = html.match(/id="totp-secret">([A-Z2-7]+)</);
  assert.ok(match, 'cle TOTP base32 absente');
  return match[1];
}

function extractBackupCodes(html) {
  const codes = [];
  const re = /<li><code>([A-Z0-9-]+)<\/code><\/li>/g;
  let match;
  while ((match = re.exec(html)) !== null) codes.push(match[1]);
  return codes;
}

function extractOtpauth(html) {
  const match = html.match(/data-otpauth="([^"]+)"/);
  assert.ok(match, 'URL otpauth absente');
  return match[1].replace(/&amp;/g, '&');
}

async function loginPassword(client, username, password, opts = {}) {
  const page = await client.get('/login', { headers: opts.headers });
  assert.equal(page.status, 200, 'GET /login doit repondre 200');
  const csrf = extractCsrf(page.text);
  return client.post('/auth/login', {
    form: {
      _csrf: opts.csrf ?? csrf,
      username,
      password,
      ...(opts.remember ? { remember: '1' } : {}),
    },
    headers: opts.headers,
    origin: opts.origin,
  });
}

async function enrollInitial(client, timeMs, opts = {}) {
  const page = await client.get('/setup/totp');
  assert.equal(page.status, 200, 'GET /setup/totp doit repondre 200');
  const secret = extractTotpSecret(page.text);
  const csrf = extractCsrf(page.text);
  const backupCodes = extractBackupCodes(page.text);
  const otpauth = extractOtpauth(page.text);
  const code = opts.code ?? expectedTotp(secret, timeMs);
  const res = await client.post('/setup/totp', {
    form: { _csrf: csrf, code },
    origin: opts.origin,
  });
  return { page, secret, csrf, backupCodes, otpauth, code, res };
}

async function loginAndEnroll(client, username, password, timeMs, opts = {}) {
  const login = await loginPassword(client, username, password, opts);
  assert.equal(login.status, 303, `connexion ${username} doit rediriger (303)`);
  assert.equal(login.headers.get('location'), '/setup/totp');
  const enrolled = await enrollInitial(client, timeMs, opts);
  assert.equal(enrolled.res.status, 303, 'activation TOTP doit rediriger');
  return { login, ...enrolled };
}

async function loginWithTotp(client, username, password, timeMs, opts = {}) {
  const login = await loginPassword(client, username, password, opts);
  assert.equal(login.status, 303);
  assert.equal(login.headers.get('location'), '/auth/totp');
  const page = await client.get('/auth/totp');
  assert.equal(page.status, 200);
  const csrf = extractCsrf(page.text);
  const secret = opts.secret;
  const code = opts.code ?? expectedTotp(secret, timeMs);
  const res = await client.post('/auth/totp', { form: { _csrf: csrf, code } });
  return { login, page, csrf, code, res };
}

async function logoutClient(client) {
  const page = await client.get('/');
  assert.equal(page.status, 303);
  // Prend le jeton CSRF de la page authentifiee (app ou admin).
  const authed = await client.get(page.headers.get('location'));
  assert.equal(authed.status, 200);
  const csrf = extractCsrf(authed.text);
  return client.post('/auth/logout', { form: { _csrf: csrf } });
}

async function adminCreateMember(adminClient, username, password, displayName = 'Membre') {
  const page = await adminClient.get('/admin');
  assert.equal(page.status, 200);
  const csrf = extractCsrf(page.text);
  return adminClient.post('/admin/accounts', {
    form: { _csrf: csrf, username, displayName, password },
  });
}

async function adminAction(adminClient, account, action, fields = {}) {
  const page = await adminClient.get('/admin');
  assert.equal(page.status, 200);
  const csrf = extractCsrf(page.text);
  return adminClient.post(`/admin/accounts/${account}/${action}`, {
    form: { _csrf: csrf, ...fields },
  });
}

async function waitForState(client, predicate = (state) => !state.busy, timeoutMs = 4000) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    const res = await client.get('/api/me/state');
    if (res.status !== 200) throw new Error(`state HTTP ${res.status}`);
    last = res.data;
    if (predicate(last)) return last;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`state non atteint: ${JSON.stringify(last)}`);
}

async function waitForCondition(predicate, timeoutMs = 3000, intervalMs = 20) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('condition non atteinte dans le delai');
}

async function sendMessage(client, text, opts = {}) {
  const app = await client.get('/app');
  assert.equal(app.status, 200);
  const csrf = opts.csrf ?? extractCsrf(app.text);
  return client.post('/api/me/messages', {
    json: opts.json ?? { text },
    csrf,
    origin: opts.origin,
    headers: opts.headers,
  });
}

async function pageCsrf(client) {
  const app = await client.get('/app');
  assert.equal(app.status, 200);
  return extractCsrf(app.text);
}

async function createThread(client, opts = {}) {
  const csrf = opts.csrf === undefined ? await pageCsrf(client) : opts.csrf;
  return client.post('/api/me/threads', {
    json: opts.json ?? {},
    csrf: csrf === null ? '' : csrf,
    origin: opts.origin,
    headers: opts.headers,
  });
}

async function sendThreadMessage(client, threadId, text, opts = {}) {
  const csrf = opts.csrf === undefined ? await pageCsrf(client) : opts.csrf;
  return client.post(`/api/me/threads/${encodeURIComponent(threadId)}/messages`, {
    json: opts.json ?? { text },
    csrf: csrf === null ? '' : csrf,
    origin: opts.origin,
    headers: opts.headers,
  });
}

async function deleteThread(client, threadId, opts = {}) {
  const csrf = opts.csrf === undefined ? await pageCsrf(client) : opts.csrf;
  return client.request(`/api/me/threads/${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
    csrf: csrf === null ? '' : csrf,
    origin: opts.origin,
    headers: opts.headers,
  });
}

async function uploadAttachment(client, threadId, name, data, opts = {}) {
  const csrf = opts.csrf === undefined ? await pageCsrf(client) : opts.csrf;
  const query = opts.noName ? '' : `?name=${encodeURIComponent(name)}`;
  const headers = {
    'Content-Type': opts.contentType || 'application/octet-stream',
    ...(opts.headers || {}),
  };
  return client.request(
    `/api/me/threads/${encodeURIComponent(threadId)}/attachments${query}`,
    {
      method: 'POST',
      body: data,
      csrf: csrf === null ? '' : csrf,
      origin: opts.origin,
      headers,
    },
  );
}

async function renameThread(client, threadId, title, opts = {}) {
  const csrf = opts.csrf === undefined ? await pageCsrf(client) : opts.csrf;
  return client.post(`/api/me/threads/${encodeURIComponent(threadId)}/rename`, {
    json: opts.json ?? { title },
    csrf: csrf === null ? '' : csrf,
    origin: opts.origin,
    headers: opts.headers,
  });
}

async function stopThread(client, threadId, opts = {}) {
  const csrf = opts.csrf === undefined ? await pageCsrf(client) : opts.csrf;
  return client.post(`/api/me/threads/${encodeURIComponent(threadId)}/stop`, {
    json: opts.json ?? {},
    csrf: csrf === null ? '' : csrf,
    origin: opts.origin,
    headers: opts.headers,
  });
}

async function getThreadState(client, threadId) {
  return client.get(`/api/me/threads/${encodeURIComponent(threadId)}/state`);
}

async function refreshThread(client, threadId, opts = {}) {
  const csrf = opts.csrf === undefined ? await pageCsrf(client) : opts.csrf;
  return client.post(`/api/me/threads/${encodeURIComponent(threadId)}/refresh`, {
    json: opts.json ?? {},
    csrf: csrf === null ? '' : csrf,
    origin: opts.origin,
    headers: opts.headers,
  });
}

async function waitForThreadState(
  client,
  threadId,
  predicate = (state) => !state.busy && !state.accountBusy,
  timeoutMs = 4000,
) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    const res = await getThreadState(client, threadId);
    if (res.status !== 200) throw new Error(`thread state HTTP ${res.status}`);
    last = res.data;
    if (predicate(last)) return last;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`thread state non atteint: ${JSON.stringify(last)}`);
}

function scryptRecord(password) {
  const salt = crypto.randomBytes(16);
  const N = 16384;
  const r = 8;
  const p = 1;
  const keylen = 64;
  const hash = crypto.scryptSync(password, salt, keylen, { N, r, p });
  return {
    alg: 'scrypt',
    N,
    r,
    p,
    keylen,
    salt: salt.toString('hex'),
    hash: hash.toString('hex'),
  };
}

function readAccounts(harness) {
  return JSON.parse(fs.readFileSync(path.join(harness.dataDir, 'accounts.json'), 'utf8'));
}

function readLog(harness) {
  const file = path.join(harness.dataDir, 'auth.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

// ---------------------------------------------------------------------------
// 1. Bootstrap, hachage scrypt, etat prive
// ---------------------------------------------------------------------------

test('bootstrap admin, scrypt avec sel, fichiers 600 et repertoire 700', async () => {
  const harness = await startPortal();
  try {
    const dirMode = fs.statSync(harness.dataDir).mode & 0o777;
    assert.equal(dirMode, 0o700, 'dataDir doit etre en 700');
    const accountsFile = path.join(harness.dataDir, 'accounts.json');
    const sessionsFile = path.join(harness.dataDir, 'sessions.json');
    assert.equal(fs.statSync(accountsFile).mode & 0o777, 0o600);
    assert.equal(fs.statSync(sessionsFile).mode & 0o777, 0o600);
    const raw = fs.readFileSync(accountsFile, 'utf8');
    assert.ok(!raw.includes(ADMIN_PASSWORD), 'le mot de passe admin ne doit jamais etre stocke en clair');
    const data = JSON.parse(raw);
    const admin = data.accounts.admin;
    assert.equal(admin.role, 'admin');
    assert.equal(admin.active, true);
    assert.equal(admin.totp, null);
    assert.equal(admin.password.alg, 'scrypt');
    assert.match(admin.password.salt, /^[0-9a-f]{32}$/);
    assert.match(admin.password.hash, /^[0-9a-f]{128}$/);
    const derived = crypto.scryptSync(
      ADMIN_PASSWORD,
      Buffer.from(admin.password.salt, 'hex'),
      admin.password.keylen,
      { N: admin.password.N, r: admin.password.r, p: admin.password.p },
    );
    assert.equal(derived.toString('hex'), admin.password.hash, 'le hash scrypt doit correspondre');
    assert.ok(!/admin-portal-password/.test(readLog(harness)));
  } finally {
    await harness.close();
  }

  // Bootstrap refuse sans mot de passe admin ou trop court.
  for (const bad of ['', 'court-123456789', '123456789012345']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-portal-bad-'));
    try {
      const portal = createPortal({
        dataDir: path.join(dir, 'portal'),
        opencodeBase: 'http://127.0.0.1:1',
        opencodePassword: 'x',
        adminPassword: bad,
        port: 0,
        host: '127.0.0.1',
      });
      await assert.rejects(() => portal.start(), /portal_admin_password/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// 2. TOTP : vecteurs RFC 6238, tolerance +/-1, anti-rejeu
// ---------------------------------------------------------------------------

test('TOTP : vecteurs RFC 6238 et verification', () => {
  const seed = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  assert.equal(totpCode(seed, 59000, { digits: 8 }), '94287082');
  assert.equal(totpCode(seed, 1111111109000, { digits: 8 }), '07081804');
  assert.equal(totpCode(seed, 1111111111000, { digits: 8 }), '14050471');
  assert.equal(totpCode(seed, 1234567890000, { digits: 8 }), '89005924');
  assert.equal(totpCode(seed, 2000000000000, { digits: 8 }), '69279037');
  assert.equal(totpCode(seed, 20000000000 * 1000, { digits: 8 }), '65353130');
  assert.equal(totpCode(seed, 59000), '287082');
  assert.equal(totpCode(seed, 59000), expectedTotp(seed, 59000));
});

test('TOTP portail : tolerance +/-1 pas, anti-rejeu et rotation de session', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    const t = harness.clock.time;
    const login = await loginPassword(admin, 'admin', ADMIN_PASSWORD, { remember: true });
    assert.equal(login.status, 303);
    assert.equal(login.headers.get('location'), '/setup/totp');
    const pendingToken = admin.cookies.get('fp_session');
    assert.ok(pendingToken);
    const cookieHeader = login.setCookies.join('\n');
    assert.match(cookieHeader, /HttpOnly/);
    assert.match(cookieHeader, /SameSite=Lax/);
    assert.match(cookieHeader, /Secure/);
    assert.match(cookieHeader, /Path=\//);
    assert.ok(!/Max-Age=/.test(cookieHeader), 'session pre-MFA sans Max-Age');

    const page = await admin.get('/setup/totp');
    const secret = extractTotpSecret(page.text);
    const csrf = extractCsrf(page.text);
    // Tolerance -1 : code du pas precedent accepte a l'activation (lastStep null).
    const codeMinus1 = expectedTotp(secret, t - 30000);
    const activate = await admin.post('/setup/totp', { form: { _csrf: csrf, code: codeMinus1 } });
    assert.equal(activate.status, 303);
    assert.equal(activate.headers.get('location'), '/admin');
    const authToken = admin.cookies.get('fp_session');
    assert.notEqual(authToken, pendingToken, 'rotation du jeton de session a la connexion');
    const authCookie = activate.setCookies.find((c) => c.startsWith('fp_session='));
    assert.match(authCookie, /Max-Age=2592000/, 'cookie rester connecte 30 jours');

    // Rejeu du code deja utilise (pas S-1) refuse.
    let logout = await logoutClient(admin);
    assert.equal(logout.status, 303);
    assert.equal(logout.headers.get('location'), '/login');
    const replayLogin = await loginPassword(admin, 'admin', ADMIN_PASSWORD);
    assert.equal(replayLogin.status, 303);
    assert.equal(replayLogin.headers.get('location'), '/auth/totp');
    const totpPage = await admin.get('/auth/totp');
    const totpCsrf = extractCsrf(totpPage.text);
    const replay = await admin.post('/auth/totp', {
      form: { _csrf: totpCsrf, code: codeMinus1 },
    });
    assert.equal(replay.status, 401, 'code deja consomme refuse (anti-rejeu)');
    // Code du pas courant S accepte (S > S-1).
    const codeNow = expectedTotp(secret, t);
    assert.notEqual(codeNow, codeMinus1);
    const okNow = await admin.post('/auth/totp', { form: { _csrf: totpCsrf, code: codeNow } });
    assert.equal(okNow.status, 303);
    assert.equal(okNow.headers.get('location'), '/admin');

    // Rejeu du code S refuse, puis tolerance +1 : code S+1 accepte.
    logout = await logoutClient(admin);
    assert.equal(logout.status, 303);
    await loginPassword(admin, 'admin', ADMIN_PASSWORD);
    const totpPage2 = await admin.get('/auth/totp');
    const totpCsrf2 = extractCsrf(totpPage2.text);
    const replay2 = await admin.post('/auth/totp', { form: { _csrf: totpCsrf2, code: codeNow } });
    assert.equal(replay2.status, 401);
    const codePlus1 = expectedTotp(secret, t + 30000);
    const okPlus1 = await admin.post('/auth/totp', {
      form: { _csrf: totpCsrf2, code: codePlus1 },
    });
    assert.equal(okPlus1.status, 303);

    // Code hors tolerance (S+3) refuse (compte deja authentifie : on repart).
    logout = await logoutClient(admin);
    assert.equal(logout.status, 303);
    await loginPassword(admin, 'admin', ADMIN_PASSWORD);
    const totpPage3 = await admin.get('/auth/totp');
    const totpCsrf3 = extractCsrf(totpPage3.text);
    const tooFar = await admin.post('/auth/totp', {
      form: { _csrf: totpCsrf3, code: expectedTotp(secret, t + 90000) },
    });
    assert.equal(tooFar.status, 401);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Codes de secours : 10 codes haches, usage unique, QR/otpauth
// ---------------------------------------------------------------------------

test('codes de secours : 10 codes, haches, affiches une fois, consommation unique', async () => {
  const qrDir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-portal-qr-'));
  const qrCommand = path.join(qrDir, 'qrencode');
  fs.writeFileSync(
    qrCommand,
    '#!/bin/sh\nprintf \'<svg xmlns="http://www.w3.org/2000/svg"><!-- FAKE-QR-MARKER --></svg>\'\n',
    { mode: 0o755 },
  );
  fs.chmodSync(qrCommand, 0o755);
  const harness = await startPortal({ portal: { qrencodeCommand: qrCommand } });
  try {
    const admin = makeClient(harness.baseUrl);
    const login = await loginPassword(admin, 'admin', ADMIN_PASSWORD);
    assert.equal(login.status, 303);
    assert.equal(login.headers.get('location'), '/setup/totp');
    const page = await admin.get('/setup/totp');
    assert.equal(page.status, 200);
    const secret = extractTotpSecret(page.text);
    const setupCsrf = extractCsrf(page.text);
    const backupCodes = extractBackupCodes(page.text);
    const otpauth = extractOtpauth(page.text);
    assert.match(secret, /^[A-Z2-7]{32}$/);
    assert.equal(backupCodes.length, 10, '10 codes de secours affiches');
    assert.equal(new Set(backupCodes).size, 10, 'codes de secours uniques');
    for (const code of backupCodes) assert.match(code, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
    assert.match(otpauth, /^otpauth:\/\/totp\/Atelier%20Famille:admin\?secret=[A-Z2-7]+&issuer=/);
    assert.ok(otpauth.includes(`secret=${secret}`));
    assert.ok(page.text.includes('Clé base32'));
    assert.ok(page.text.includes('otpauth://totp/Atelier%20Famille:admin'));
    const qrMatch = page.text.match(
      /<img class="qr-img" src="data:image\/svg\+xml;base64,([^"]+)"/,
    );
    assert.ok(qrMatch, 'image QR servie en data URI SVG');
    const qrSvg = Buffer.from(qrMatch[1], 'base64').toString('utf8');
    assert.ok(qrSvg.includes('<svg'), 'balise SVG du QR presente');
    assert.ok(qrSvg.includes('FAKE-QR-MARKER'), 'QR produit par qrencode (marqueur present)');
    assert.match(page.text, /data-otpauth="otpauth:\/\/totp\//);

    // Avant activation : codes en clair uniquement en memoire, jamais sur disque.
    const rawBefore = JSON.stringify(readAccounts(harness));
    for (const code of backupCodes) assert.ok(!rawBefore.includes(code), 'code de secours en clair sur disque');

    const res = await admin.post('/setup/totp', {
      form: { _csrf: setupCsrf, code: expectedTotp(secret, harness.clock.time) },
    });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/admin');

    const stored = readAccounts(harness).accounts.admin;
    assert.equal(stored.totp.confirmed, true);
    assert.ok(!('pendingBackupCodes' in stored), 'aucun code en clair dans l etat');
    assert.equal(stored.backupCodes.length, 10);
    for (const entry of stored.backupCodes) {
      assert.match(entry.salt, /^[0-9a-f]{32}$/);
      assert.match(entry.hash, /^[0-9a-f]{64}$/);
    }
    const rawAccounts = JSON.stringify(readAccounts(harness));
    for (const code of backupCodes) assert.ok(!rawAccounts.includes(code));

    // Utilisation d'un code de secours (saisie tolerante : minuscules sans tiret).
    await logoutClient(admin);
    const login2 = await loginPassword(admin, 'admin', ADMIN_PASSWORD);
    assert.equal(login2.headers.get('location'), '/auth/totp');
    const totpPage = await admin.get('/auth/totp');
    const csrf = extractCsrf(totpPage.text);
    const firstInput = backupCodes[0].toLowerCase().replace('-', ' ');
    const useFirst = await admin.post('/auth/totp', { form: { _csrf: csrf, code: firstInput } });
    assert.equal(useFirst.status, 303);
    assert.equal(useFirst.headers.get('location'), '/admin');
    assert.equal(readAccounts(harness).accounts.admin.backupCodes.length, 9, 'code consomme');

    // Le meme code ne fonctionne plus.
    await logoutClient(admin);
    await loginPassword(admin, 'admin', ADMIN_PASSWORD);
    const totpPage2 = await admin.get('/auth/totp');
    const csrf2 = extractCsrf(totpPage2.text);
    const reuse = await admin.post('/auth/totp', {
      form: { _csrf: csrf2, code: backupCodes[0] },
    });
    assert.equal(reuse.status, 401, 'code de secours a usage unique');
    const useSecond = await admin.post('/auth/totp', {
      form: { _csrf: csrf2, code: backupCodes[1] },
    });
    assert.equal(useSecond.status, 303);
    assert.equal(readAccounts(harness).accounts.admin.backupCodes.length, 8);

    // Annuler une session pre-MFA : formulaire POST /auth/logout avec CSRF.
    assert.equal((await logoutClient(admin)).status, 303);
    const cancelLogin = await loginPassword(admin, 'admin', ADMIN_PASSWORD);
    assert.equal(cancelLogin.status, 303);
    assert.equal(cancelLogin.headers.get('location'), '/auth/totp');
    const cancelPage = await admin.get('/auth/totp');
    assert.equal(cancelPage.status, 200);
    assert.ok(
      !cancelPage.text.includes('href="/auth/logout"'),
      'aucun lien GET vers /auth/logout',
    );
    assert.match(cancelPage.text, /<form method="post" action="\/auth\/logout"/);
    const cancelCsrf = extractCsrf(cancelPage.text);
    const cancelled = await admin.post('/auth/logout', { form: { _csrf: cancelCsrf } });
    assert.equal(cancelled.status, 303);
    assert.equal(cancelled.headers.get('location'), '/login');
    assert.equal((await admin.get('/api/me/state')).status, 401);
    const afterCancel = await admin.get('/auth/totp');
    assert.equal(afterCancel.status, 303);
    assert.equal(afterCancel.headers.get('location'), '/login');

    const log = readLog(harness);
    assert.ok(!log.includes(secret), 'secret TOTP jamais journalise');
    for (const code of backupCodes) assert.ok(!log.includes(code), 'code de secours jamais journalise');
  } finally {
    await harness.close();
    fs.rmSync(qrDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. Pre-MFA, CSRF, Origin, expiration courte
// ---------------------------------------------------------------------------

test('session pre-MFA sans acces applicatif, expiree a 10 min, Origin/CSRF refuses', async () => {
  const harness = await startPortal();
  try {
    const anon = makeClient(harness.baseUrl);
    // CSRF ou Origin invalide sur /auth/login.
    const page = await anon.get('/login');
    const csrf = extractCsrf(page.text);
    const badOrigin = await anon.post('/auth/login', {
      form: { _csrf: csrf, username: 'admin', password: ADMIN_PASSWORD },
      origin: 'https://evil.example',
    });
    assert.equal(badOrigin.status, 403);
    const missingOrigin = await anon.post('/auth/login', {
      form: { _csrf: csrf, username: 'admin', password: ADMIN_PASSWORD },
      origin: null,
    });
    assert.equal(missingOrigin.status, 403);
    const badCsrf = await anon.post('/auth/login', {
      form: { _csrf: 'mauvais', username: 'admin', password: ADMIN_PASSWORD },
    });
    assert.equal(badCsrf.status, 403);
    const noCsrfCookie = await loginPassword(anon, 'admin', ADMIN_PASSWORD, { csrf: 'invalide' });
    assert.equal(noCsrfCookie.status, 403);

    const prevTokenCount = anon.cookies.size;
    const login = await loginPassword(anon, 'admin', ADMIN_PASSWORD);
    assert.equal(login.status, 303);
    assert.equal(login.headers.get('location'), '/setup/totp');
    assert.ok(anon.cookies.get('fp_session'));
    assert.ok(prevTokenCount >= 1);

    // Routes applicatives interdites en session pre-MFA.
    const app = await anon.get('/app');
    assert.equal(app.status, 303);
    assert.equal(app.headers.get('location'), '/setup/totp');
    assert.ok(!app.text.includes('Votre message'));
    const adminPage = await anon.get('/admin');
    assert.equal(adminPage.status, 303);
    assert.equal(adminPage.headers.get('location'), '/setup/totp');
    const state = await anon.get('/api/me/state');
    assert.equal(state.status, 401);
    const message = await anon.post('/api/me/messages', { json: { text: 'coucou' } });
    assert.equal(message.status, 401);

    // Expiration de la session pre-MFA (<= 10 min).
    harness.clock.time += 10 * 60 * 1000 + 1000;
    const expired = await anon.get('/setup/totp');
    assert.equal(expired.status, 303);
    assert.equal(expired.headers.get('location'), '/login');
    const expiredState = await anon.get('/api/me/state');
    assert.equal(expiredState.status, 401);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 4b. Referrer-Policy same-origin et Origine reelle d'un POST de formulaire
// ---------------------------------------------------------------------------

test('Referrer-Policy same-origin et controle d Origine sur POST de formulaire', async () => {
  const harness = await startPortal();
  try {
    // Les pages portent same-origin et non no-referrer.
    const loginPage = await rawHttp(harness.baseUrl, { path: '/login' });
    assert.equal(loginPage.status, 200);
    assert.equal(loginPage.headers['referrer-policy'], 'same-origin');
    assert.notEqual(loginPage.headers['referrer-policy'], 'no-referrer');
    const setCookies = [].concat(loginPage.headers['set-cookie'] || []);
    const csrfCookie = setCookies
      .map((c) => c.split(';')[0])
      .find((c) => c.startsWith('fp_csrf='));
    assert.ok(csrfCookie, 'cookie fp_csrf absent de /login');
    const csrf = extractCsrf(loginPage.text);

    // Derriere le proxy public, Host et Origin https://<host> concordent.
    const publicHost = 'famille.orcel.org';
    const form = (origin, host) =>
      rawHttp(harness.baseUrl, {
        method: 'POST',
        path: '/auth/login',
        headers: {
          Host: host,
          Origin: origin,
          Cookie: csrfCookie,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          _csrf: csrf,
          username: 'admin',
          password: ADMIN_PASSWORD,
        }).toString(),
      });

    const accepted = await form(`https://${publicHost}`, publicHost);
    assert.equal(accepted.status, 303, 'Origin https://<Host> doit passer le controle');
    assert.equal(accepted.headers.location, '/setup/totp');

    const nullOrigin = await form('null', publicHost);
    assert.equal(nullOrigin.status, 403, 'Origin: null doit etre refuse');
    assert.ok(nullOrigin.text.includes('Origine refusée.'), 'message Origine refusee attendu');

    const otherOrigin = await form('https://evil.example', publicHost);
    assert.equal(otherOrigin.status, 403, 'un autre hote doit etre refuse');
    assert.ok(otherOrigin.text.includes('Origine refusée.'), 'message Origine refusee attendu');

    const otherHost = await form(`https://${publicHost}`, 'autre.orcel.org');
    assert.equal(otherHost.status, 403, 'Host different de l Origin doit etre refuse');
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Membres, admin, echappement HTML, sessions OpenCode, aucun relais
// ---------------------------------------------------------------------------

test('membres : admin seul, 403 admin, OpenCode impose agent/dossier, sessions et echappement', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);

    // Validation des entrees de creation.
    const invalidUsernames = [
      'a',
      'A_b',
      'lea!',
      'a b',
      'léa',
      'x'.repeat(33),
      '../etc',
      '',
      '__proto__',
      'prototype',
      'constructor',
    ];
    for (const username of invalidUsernames) {
      const res = await adminCreateMember(admin, username, MEMBER_PASSWORD, 'Test');
      assert.equal(res.status, 400, `identifiant invalide accepte: ${username}`);
    }
    // Noms reserves : creation refusee, routes sur compte reserve/inconnu = 404,
    // et Object.prototype n'est jamais mute.
    for (const reserved of ['__proto__', 'prototype', 'constructor']) {
      const page = await admin.get('/admin');
      const csrf = extractCsrf(page.text);
      const actionRes = await admin.post(`/admin/accounts/${reserved}/enable`, {
        form: { _csrf: csrf },
      });
      assert.equal(actionRes.status, 404, `route action sur ${reserved} doit rendre 404`);
      const readRes = await admin.get(`/admin/sessions/${reserved}`);
      assert.equal(readRes.status, 404, `lecture session ${reserved} doit rendre 404`);
    }
    assert.equal(Object.prototype.active, undefined, 'Object.prototype non mute');
    assert.ok(!Object.prototype.hasOwnProperty.call(Object.prototype, 'active'));
    const shortPw = await adminCreateMember(admin, 'lea', 'court-12345', 'Lea');
    assert.equal(shortPw.status, 400, 'mot de passe < 12 refuse');
    const hostileName = '<img src=x onerror=alert(1)>';
    const created = await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, hostileName);
    assert.equal(created.status, 303);
    assert.equal(created.headers.get('location'), '/admin?ok=created');
    const duplicate = await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea');
    assert.equal(duplicate.status, 400);
    const adminStored = readAccounts(harness).accounts.lea;
    assert.equal(adminStored.role, 'member');
    assert.equal(adminStored.active, true);
    assert.equal(adminStored.password.alg, 'scrypt');
    const rawAccounts = JSON.stringify(readAccounts(harness));
    assert.ok(!rawAccounts.includes(MEMBER_PASSWORD), 'mot de passe membre non stocke en clair');

    // Connexion membre et inscription TOTP.
    const lea = makeClient(harness.baseUrl);
    const leaEnroll = await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const leaSecret = leaEnroll.secret;
    const leaBackupCodes = leaEnroll.backupCodes;
    assert.equal(leaEnroll.res.headers.get('location'), '/app');

    // En-tetes de securite et page /app mobile.
    const app = await lea.get('/app');
    assert.equal(app.status, 200);
    assert.equal(app.headers.get('content-security-policy'), CSP);
    assert.equal(app.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(app.headers.get('referrer-policy'), 'same-origin');
    assert.notEqual(app.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(app.headers.get('x-frame-options'), 'DENY');
    assert.equal(app.headers.get('cache-control'), 'no-store');
    assert.ok(!app.text.includes(hostileName), 'nom hostile non echappe dans /app');
    assert.ok(app.text.includes('&lt;img src=x onerror=alert(1)&gt;'), 'nom affiche echappe');
    assert.ok(!/\<script\>/i.test(app.text), 'aucun script inline');
    assert.ok(app.text.includes('<script src="/static/app.js" defer></script>'));

    // Assets statiques servis, CSP script-src self.
    const css = await lea.get('/static/app.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    const js = await lea.get('/static/app.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    const badStatic = await lea.get('/static/..%2Ffamily-portal.mjs');
    assert.equal(badStatic.status, 404);

    // Un membre recoit 403 sur toutes les routes admin et /api/admin/*.
    for (const [method, route] of [
      ['GET', '/admin'],
      ['GET', '/admin/sessions'],
      ['GET', '/admin/sessions/admin'],
      ['POST', '/admin/accounts'],
      ['POST', '/admin/accounts/admin/disable'],
      ['POST', '/admin/accounts/admin/reset-password'],
      ['GET', '/api/admin/accounts'],
      ['POST', '/api/admin/anything'],
      ['GET', '/api/admin'],
    ]) {
      const appPage = await lea.get('/app');
      const csrf = extractCsrf(appPage.text);
      const res = await lea.request(route, {
        method,
        ...(method === 'POST' ? { form: { _csrf: csrf } } : {}),
      });
      assert.equal(res.status, 403, `membre sur ${method} ${route} doit recevoir 403`);
    }
    // Aucune route de relais de l'API OpenCode.
    for (const [method, route] of [
      ['GET', '/api/session'],
      ['POST', '/api/session'],
      ['GET', '/api/session/ses_test_1/message'],
      ['POST', '/api/session/ses_test_1/prompt'],
      ['POST', '/api/experimental/session/ses_test_1/wait'],
    ]) {
      const res = await lea.request(route, { method, ...(method === 'POST' ? { json: {} } : {}) });
      assert.equal(res.status, 404, `relais OpenCode interdit: ${method} ${route}`);
    }

    // CSRF/Origin refuses sur /api/me/messages.
    {
      const appPage = await lea.get('/app');
      const csrf = extractCsrf(appPage.text);
      const badOrigin = await lea.post('/api/me/messages', {
        json: { text: 'test' },
        csrf,
        origin: 'https://evil.example',
      });
      assert.equal(badOrigin.status, 403);
      const badCsrf = await lea.post('/api/me/messages', {
        json: { text: 'test' },
        csrf: 'mauvais',
      });
      assert.equal(badCsrf.status, 403);
      const empty = await sendMessage(lea, '   ');
      assert.equal(empty.status, 400);
      const tooLong = await sendMessage(lea, 'x'.repeat(4001));
      assert.equal(tooLong.status, 400);
      const notString = await lea.post('/api/me/messages', {
        json: { text: 42 },
        csrf,
      });
      assert.equal(notString.status, 400);
    }

    // Session OpenCode : agent et dossier imposes par le serveur.
    const userText = 'Bonjour atelier';
    const hostileAssistant = '<script>alert("xss")</script> & "guillemets"';
    harness.fake.messageData = (sessionId) => {
      if (sessionId === 'ses_test_2') {
        return [
          { type: 'assistant', content: [{ type: 'text', text: 'Réponse de Tom' }] },
          { type: 'user', content: [{ type: 'text', text: 'Salut Tom' }] },
        ];
      }
      return [
        { type: 'assistant', content: [{ type: 'text', text: hostileAssistant }] },
        { type: 'user', content: [{ type: 'text', text: userText }] },
      ];
    };
    const send = await sendMessage(lea, userText, {
      json: { text: userText, agent: 'evil', directory: '/etc', location: { directory: '/etc' } },
    });
    assert.equal(send.status, 202);
    assert.equal(send.data.ok, true);
    const after = await waitForState(lea);
    assert.equal(after.account, 'lea');
    assert.equal(after.role, 'member');
    assert.equal(after.busy, false);
    assert.equal(after.lastError, null);
    assert.equal(after.messages.length, 2);
    assert.equal(after.messages[0].role, 'user');
    assert.equal(after.messages[1].role, 'assistant');
    assert.equal(after.messages[1].text, hostileAssistant);

    const createCall = harness.fake.requests.find(
      (r) => r.method === 'POST' && r.path === '/api/session',
    );
    assert.ok(createCall, 'POST /api/session appele');
    const expectedDir = fs.realpathSync(path.join(harness.atelierRoot, 'lea'));
    assert.deepEqual(createCall.body, {
      agent: 'atelier',
      location: { directory: expectedDir },
    });
    assert.ok(fs.statSync(expectedDir).isDirectory());
    assert.equal(fs.statSync(expectedDir).mode & 0o777, 0o700);
    const promptCall = harness.fake.requests.find(
      (r) => r.method === 'POST' && r.path.endsWith('/prompt'),
    );
    assert.deepEqual(promptCall.body, { text: userText });
    assert.ok(
      harness.fake.requests.some(
        (r) => r.method === 'POST' && r.path === '/api/experimental/session/ses_test_1/wait',
      ),
    );
    assert.equal(readAccounts(harness).accounts.lea.opencodeSessionId, 'ses_test_1');

    // Le message hostile est echappe dans /app et dans la lecture admin.
    const appAfter = await lea.get('/app');
    assert.ok(appAfter.text.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
    assert.ok(!appAfter.text.includes(hostileAssistant));

    // Le membre ne peut pas lire la session d'un autre compte.
    const forbiddenRead = await lea.get('/admin/sessions/admin');
    assert.equal(forbiddenRead.status, 403);

    // Admin : cree tom et lit toutes les sessions (lea et tom).
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);
    const tomSend = await sendMessage(tom, 'Salut Tom');
    assert.equal(tomSend.status, 202);
    const tomState = await waitForState(tom);
    assert.equal(tomState.messages[0].text, 'Salut Tom');
    assert.equal(tomState.messages[1].text, 'Réponse de Tom');
    assert.equal(readAccounts(harness).accounts.tom.opencodeSessionId, 'ses_test_2');

    const leaThreads = await lea.get('/api/me/threads');
    assert.equal(leaThreads.status, 200);
    assert.equal(leaThreads.data.threads.length, 1);
    const leaThreadId = leaThreads.data.threads[0].id;
    const tomThreads = await tom.get('/api/me/threads');
    assert.equal(tomThreads.status, 200);
    assert.equal(tomThreads.data.threads.length, 1);
    const tomThreadId = tomThreads.data.threads[0].id;

    const sessionsPage = await admin.get('/admin/sessions');
    assert.equal(sessionsPage.status, 200);
    assert.ok(sessionsPage.text.includes('Bonjour atelier'));
    assert.ok(sessionsPage.text.includes('Salut Tom'));
    assert.ok(!sessionsPage.text.includes('ses_test_1'), 'id OpenCode non expose');
    assert.ok(!sessionsPage.text.includes('ses_test_2'), 'id OpenCode non expose');
    const leaSessionPage = await admin.get('/admin/sessions/lea');
    assert.equal(leaSessionPage.status, 200);
    assert.ok(leaSessionPage.text.includes('Bonjour atelier'));
    assert.ok(!leaSessionPage.text.includes('ses_test_1'), 'id OpenCode non expose');
    const leaThreadPage = await admin.get(`/admin/sessions/lea/${leaThreadId}`);
    assert.equal(leaThreadPage.status, 200);
    assert.ok(leaThreadPage.text.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
    assert.ok(!leaThreadPage.text.includes(hostileAssistant));
    assert.ok(leaThreadPage.text.includes('Bonjour atelier'));
    assert.ok(!leaThreadPage.text.includes('ses_test_1'));
    const tomSessionPage = await admin.get('/admin/sessions/tom');
    assert.equal(tomSessionPage.status, 200);
    assert.ok(tomSessionPage.text.includes('Salut Tom'));
    const tomThreadPage = await admin.get(`/admin/sessions/tom/${tomThreadId}`);
    assert.equal(tomThreadPage.status, 200);
    assert.ok(tomThreadPage.text.includes('Réponse de Tom'));
    assert.ok(tomThreadPage.text.includes('Salut Tom'));
    const missingSession = await admin.get('/admin/sessions/inconnu');
    assert.equal(missingSession.status, 404);

    // Entrez exactement 4000 caracteres acceptes (le faux serveur repond).
    const maxText = 'a'.repeat(4000);
    const maxSend = await sendMessage(lea, maxText);
    assert.equal(maxSend.status, 202);
    await waitForState(lea);

    // Admin : formulaire POST admin protege CSRF/Origin.
    {
      const page = await admin.get('/admin');
      const csrf = extractCsrf(page.text);
      const bad = await admin.post('/admin/accounts', {
        form: { _csrf: 'mauvais', username: 'zoe', displayName: 'Zoe', password: 'zoe-password-12345' },
      });
      assert.equal(bad.status, 403);
      const badOrigin = await admin.post('/admin/accounts', {
        form: { _csrf: csrf, username: 'zoe', displayName: 'Zoe', password: 'zoe-password-12345' },
        origin: 'https://evil.example',
      });
      assert.equal(badOrigin.status, 403);
    }

    // Journal : aucun secret ni contenu de message.
    const log = readLog(harness);
    for (const forbidden of [
      ADMIN_PASSWORD,
      MEMBER_PASSWORD,
      'tom-password-12345',
      leaSecret,
      'Bonjour atelier',
      hostileAssistant,
      ...leaBackupCodes,
    ]) {
      assert.ok(!log.includes(forbidden), `secret/contenu journalise: ${forbidden.slice(0, 12)}`);
    }
    for (const line of log.trim().split('\n')) {
      const entry = JSON.parse(line);
      assert.ok(entry.event && entry.result && typeof entry.ip === 'string');
    }
    assert.equal(fs.statSync(path.join(harness.dataDir, 'auth.log')).mode & 0o777, 0o600);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 6. Invalidation des sessions : logout, reset mot de passe, reset MFA,
//    desactivation ; cookie Secure desactivable
// ---------------------------------------------------------------------------

test('invalidation des sessions et cookie Secure desactivable en test', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const tom = makeClient(harness.baseUrl);
    const tomEnroll = await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);
    const tomSecret = tomEnroll.secret;
    const oldTomToken = tom.cookies.get('fp_session');
    assert.ok(oldTomToken);
    assert.equal((await tom.get('/api/me/state')).status, 200);

    // Reset mot de passe : ancienne session invalidee, nouveau mot de passe requis.
    const resetPw = await adminAction(admin, 'tom', 'reset-password', {
      password: 'tom-new-password-67890',
    });
    assert.equal(resetPw.status, 303);
    assert.equal(resetPw.headers.get('location'), '/admin?ok=password_reset');
    const oldSession = await tom.get('/api/me/state');
    assert.equal(oldSession.status, 401, 'session invalidee apres reset mot de passe');
    // Reutiliser l'ancien jeton de cookie ne restaure rien.
    tom.cookies.set('fp_session', oldTomToken);
    assert.equal((await tom.get('/api/me/state')).status, 401);
    tom.cookies.delete('fp_session');
    const oldPw = await loginPassword(tom, 'tom', 'tom-password-12345');
    assert.equal(oldPw.status, 401);
    const newPw = await loginPassword(tom, 'tom', 'tom-new-password-67890');
    assert.equal(newPw.status, 303);
    assert.equal(newPw.headers.get('location'), '/auth/totp');

    // Reset MFA : session invalidee, TOTP efface, prochaine connexion -> setup.
    tom.cookies.delete('fp_session');
    const resetMfa = await adminAction(admin, 'tom', 'reset-mfa');
    assert.equal(resetMfa.status, 303);
    assert.equal(resetMfa.headers.get('location'), '/admin?ok=mfa_reset');
    const stored = readAccounts(harness).accounts.tom;
    assert.equal(stored.totp, null);
    assert.deepEqual(stored.backupCodes, []);
    const mfaLogin = await loginPassword(tom, 'tom', 'tom-new-password-67890');
    assert.equal(mfaLogin.status, 303);
    assert.equal(mfaLogin.headers.get('location'), '/setup/totp');
    // L'ancien code TOTP ne passe plus : il faut re-inscrire.
    const reEnroll = await enrollInitial(tom, harness.clock.time);
    assert.equal(reEnroll.res.status, 303);

    // Desactivation : session invalidee, connexion refusee.
    const disable = await adminAction(admin, 'tom', 'disable');
    assert.equal(disable.status, 303);
    assert.equal(disable.headers.get('location'), '/admin?ok=disabled');
    assert.equal((await tom.get('/api/me/state')).status, 401);
    tom.cookies.delete('fp_session');
    const disabledLogin = await loginPassword(tom, 'tom', 'tom-new-password-67890');
    assert.equal(disabledLogin.status, 401);
    // Reaactivation : connexion possible.
    const enable = await adminAction(admin, 'tom', 'enable');
    assert.equal(enable.status, 303);
    const enabledLogin = await loginPassword(tom, 'tom', 'tom-new-password-67890');
    assert.equal(enabledLogin.status, 303);
    assert.equal(enabledLogin.headers.get('location'), '/auth/totp');
    // Auto-desactivation refusee.
    const selfDisable = await adminAction(admin, 'admin', 'disable');
    assert.equal(selfDisable.status, 400);

    // Logout : jeton supprime cote serveur, ancien cookie rejoue = 401.
    const logout = await logoutClient(tom);
    assert.equal(logout.status, 303);
    assert.equal(logout.headers.get('location'), '/login');
    const cleared = logout.setCookies.find((c) => c.startsWith('fp_session='));
    assert.ok(cleared && /Max-Age=0/.test(cleared));
    assert.equal((await tom.get('/api/me/state')).status, 401);
    // Le code TOTP de tom n'est plus jamais accepte sur une session disparue.
    assert.ok(tomSecret);
  } finally {
    await harness.close();
  }

  // Cookie sans Secure quand secureCookies:false (tests).
  const insecure = await startPortal({ portal: { secureCookies: false } });
  try {
    const client = makeClient(insecure.baseUrl);
    const page = await client.get('/login');
    assert.equal(page.status, 200);
    const cookie = page.setCookies.find((c) => c.startsWith('fp_csrf='));
    assert.ok(cookie);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.ok(!/;\s*Secure/.test(cookie), 'Secure absent quand desactive en test');
  } finally {
    await insecure.close();
  }
});

// ---------------------------------------------------------------------------
// 7. Verrouillage progressif par compte (strict) et par socket (large)
// ---------------------------------------------------------------------------

test('verrouillage progressif par compte, independant des en-tetes IP', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);

    const attacker = makeClient(harness.baseUrl);
    const tryLogin = async (username, password, forwarded) =>
      loginPassword(attacker, username, password, {
        headers: forwarded ? { 'CF-Connecting-IP': forwarded } : {},
      });

    // 5 echecs sur lea : le COMPTE lea est verrouille (barriere stricte).
    for (let i = 1; i <= 5; i += 1) {
      const res = await tryLogin('lea', 'mauvais-mot-de-passe', `10.0.0.${i}`);
      assert.equal(res.status, 401, `echec ${i} doit etre refuse`);
    }
    // Le socket n'a que 5 echecs (< seuil large) : tom, sans echec, passe.
    const other = makeClient(harness.baseUrl);
    const tomOk = await loginPassword(other, 'tom', 'tom-password-12345', {
      headers: { 'CF-Connecting-IP': '10.0.0.50' },
    });
    assert.equal(tomOk.status, 303);
    assert.equal(tomOk.headers.get('location'), '/setup/totp');
    // lea reste verrouille meme avec un autre en-tete IP.
    const lockedAccount = await tryLogin('lea', MEMBER_PASSWORD, '10.0.0.99');
    assert.equal(lockedAccount.status, 429, 'compte verrouille');
    assert.ok(Number(lockedAccount.headers.get('retry-after')) >= 1);

    // Apres le delai (30 s au premier palier), une nouvelle erreur allonge le verrou.
    harness.clock.time += 31_000;
    const failure6 = await tryLogin('lea', 'encore-mauvais', '10.0.0.98');
    assert.equal(failure6.status, 401);
    const lockedLonger = await tryLogin('lea', MEMBER_PASSWORD, '10.0.0.97');
    assert.equal(lockedLonger.status, 429);
    assert.ok(
      Number(lockedLonger.headers.get('retry-after')) > 30,
      'verrou progressif : palier suivant plus long (60 s)',
    );

    // Bon mot de passe apres expiration du second verrou : connexion OK.
    harness.clock.time += 62_000;
    const recovered = await tryLogin('lea', MEMBER_PASSWORD, '10.0.0.96');
    assert.equal(recovered.status, 303);
    assert.equal(recovered.headers.get('location'), '/setup/totp');

    const log = readLog(harness);
    assert.ok(!log.includes('mauvais-mot-de-passe'));
    assert.ok(!log.includes(MEMBER_PASSWORD));
    assert.ok(log.includes('"result":"locked"'), 'verrouillage journalise');
  } finally {
    await harness.close();
  }
});

test('verrouillage par socket non forgeable, seuil large', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);

    const attacker = makeClient(harness.baseUrl);
    // Echecs sur des comptes distincts depuis le meme socket, avec des en-tetes
    // CF varies : ils ne doivent pas permettre de contourner le compteur socket.
    for (let i = 1; i <= 30; i += 1) {
      const res = await loginPassword(attacker, `ghost${i}`, 'mauvais-mot-de-passe', {
        headers: { 'CF-Connecting-IP': `10.1.0.${i}` },
      });
      assert.equal(res.status, 401, `echec socket ${i} doit etre refuse`);
    }
    const lockedSocket = await loginPassword(attacker, 'tom', 'tom-password-12345', {
      headers: { 'CF-Connecting-IP': '10.2.0.1' },
    });
    assert.equal(lockedSocket.status, 429, 'socket verrouille malgre un en-tete CF different');
    assert.ok(Number(lockedSocket.headers.get('retry-after')) >= 1);

    harness.clock.time += 61_000;
    const recovered = await loginPassword(attacker, 'tom', 'tom-password-12345', {
      headers: { 'CF-Connecting-IP': '10.2.0.2' },
    });
    assert.equal(recovered.status, 303);
    assert.equal(recovered.headers.get('location'), '/setup/totp');

    const log = readLog(harness);
    assert.ok(!log.includes('mauvais-mot-de-passe'));
    assert.ok(log.includes('"result":"locked"'));
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 8. OpenCode : 404 session disparue recreee, 409 occupe, requete non bloquante,
//    delai d'attente, erreur reseau
// ---------------------------------------------------------------------------

test('OpenCode : 404 recree la session, 409 occupe, POST non bloquant', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse OK' }] },
      { type: 'user', content: [{ type: 'text', text: 'Bonjour' }] },
    ];

    // 404 sur le premier prompt : la session est recreee et le prompt rejoue.
    harness.fake.promptHandler = async (sessionId) => {
      if (sessionId === 'ses_test_1') return { status: 404, body: { error: 'gone' } };
      return null;
    };
    const first = await sendMessage(lea, 'Bonjour');
    assert.equal(first.status, 202);
    const state1 = await waitForState(lea);
    assert.equal(state1.lastError, null);
    assert.equal(state1.messages[1].text, 'Reponse OK');
    const sessionsCreated = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === '/api/session',
    );
    assert.equal(sessionsCreated.length, 2, 'session recreee apres 404');
    assert.equal(readAccounts(harness).accounts.lea.opencodeSessionId, 'ses_test_2');

    // 409 occupe : reessai puis message clair si toujours occupe.
    harness.fake.promptHandler = async () => ({ status: 409, body: { error: 'busy' } });
    const busySend = await sendMessage(lea, 'Encore');
    assert.equal(busySend.status, 202);
    const state2 = await waitForState(lea);
    assert.match(state2.lastError, /travaille encore/);
    assert.equal(state2.busy, false);
    const promptCallsAfterBusy = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path.endsWith('/prompt'),
    );
    assert.ok(promptCallsAfterBusy.length >= 4, '409 reessaie avant de rendre erreur');
    harness.fake.promptHandler = null;

    // POST /api/me/messages ne bloque pas : le faux serveur retient le wait
    // derriere une promesse controlee ; le 202 doit arriver avant sa liberation.
    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    let guardTimer;
    const firstSettled = await Promise.race([
      sendMessage(lea, 'Question lente').then((res) => ({ res })),
      new Promise((resolve) => {
        guardTimer = setTimeout(() => resolve({ timeout: true }), 2000);
      }),
    ]);
    clearTimeout(guardTimer);
    assert.ok(!firstSettled.timeout, 'POST doit repondre sans attendre la fin du wait');
    assert.equal(firstSettled.res.status, 202);
    const stateBusy = await lea.get('/api/me/state');
    assert.equal(stateBusy.status, 200);
    assert.equal(stateBusy.data.busy, true, 'state indique occupé pendant le traitement');
    const conflict = await sendMessage(lea, 'Pendant occupe');
    assert.equal(conflict.status, 409, 'second message refuse pendant le traitement');
    assert.match(conflict.data.error, /travaille encore/);
    releaseWait();
    harness.fake.waitGate = null;
    const state3 = await waitForState(lea, undefined, 5000);
    assert.equal(state3.busy, false);
    assert.equal(state3.lastError, null);
    assert.equal(state3.messages[1].text, 'Reponse OK');
  } finally {
    await harness.close();
  }
});

test('OpenCode : delai depasse, erreur reseau et session inexistante', async () => {
  // Delai d'attente court injecte.
  const timeoutHarness = await startPortal({ portal: { taskTimeoutMs: 150 } });
  try {
    const admin = makeClient(timeoutHarness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, timeoutHarness.clock.time);
    assert.equal(
      (await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status,
      303,
    );
    const lea = makeClient(timeoutHarness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, timeoutHarness.clock.time);
    timeoutHarness.fake.waitDelayMs = 1000;
    const send = await sendMessage(lea, 'Trop long');
    assert.equal(send.status, 202);
    const state = await waitForState(lea, undefined, 3000);
    assert.match(state.lastError, /plus de temps/);
    assert.equal(state.busy, false);
    assert.equal(
      readAccounts(timeoutHarness).accounts.lea.opencodeSessionId,
      'ses_test_1',
      'mapping conserve apres timeout',
    );
    assert.ok(
      !timeoutHarness.fake.requests.some(
        (r) => r.method === 'DELETE' && r.path.startsWith('/api/session/'),
      ),
      'aucun DELETE de session apres timeout',
    );
  } finally {
    await timeoutHarness.close();
  }

  // Serveur OpenCode injoignable.
  const closedServer = http.createServer();
  await new Promise((resolve) => closedServer.listen(0, '127.0.0.1', resolve));
  const closedPort = closedServer.address().port;
  await new Promise((resolve) => closedServer.close(() => resolve()));
  const offlineHarness = await startPortal({
    portal: { opencodeBase: `http://127.0.0.1:${closedPort}`, taskTimeoutMs: 1000 },
  });
  try {
    const admin = makeClient(offlineHarness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, offlineHarness.clock.time);
    assert.equal(
      (await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status,
      303,
    );
    const lea = makeClient(offlineHarness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, offlineHarness.clock.time);
    const send = await sendMessage(lea, 'Reseau coupe');
    assert.equal(send.status, 202);
    const state = await waitForState(lea, undefined, 3000);
    assert.match(state.lastError, /injoignable/);
    assert.equal(state.busy, false);
    // Lecture admin d'une discussion : aucune session associee, message clair.
    const leaThreads = await lea.get('/api/me/threads');
    assert.equal(leaThreads.status, 200);
    assert.equal(leaThreads.data.threads.length, 1);
    const adminThreadsPage = await admin.get('/admin/sessions/lea');
    assert.equal(adminThreadsPage.status, 200);
    assert.ok(adminThreadsPage.text.includes('Reseau coupe'));
    const adminPage = await admin.get(`/admin/sessions/lea/${leaThreads.data.threads[0].id}`);
    assert.equal(adminPage.status, 200);
    assert.ok(adminPage.text.includes('Aucune session OpenCode'));
  } finally {
    await offlineHarness.close();
  }
});

// ---------------------------------------------------------------------------
// 9. Galerie par personne : fichiers autorises, liens, admin, 403 membre
// ---------------------------------------------------------------------------

test('galerie par personne : membre limite a son dossier, admin tous les comptes, telechargements surs', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);

    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(tomDir, { recursive: true });
    const files = {
      'photo.png': Buffer.from('89504e470d0a1a0a', 'hex'),
      'note.html': Buffer.from('<script>alert(1)</script>'),
      'logo.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      'deck.pptx': Buffer.from('PPTX-BYTES'),
      'affiche été.png': Buffer.from('PNG-ACCENTS'),
      "l'atelier d'été.html": Buffer.from('<p>Atelier</p>'),
      'résumé final.pptx': Buffer.from('PPTX-ACCENTS'),
    };
    for (const [name, data] of Object.entries(files)) {
      fs.writeFileSync(path.join(leaDir, name), data);
    }
    fs.writeFileSync(path.join(leaDir, 'ignore.txt'), 'pas autorise');
    fs.writeFileSync(path.join(leaDir, '.atelier-request.json'), '{"secret":true}');
    fs.writeFileSync(path.join(leaDir, '.cache.png'), 'cache');
    fs.mkdirSync(path.join(leaDir, 'subdir'));
    fs.writeFileSync(path.join(leaDir, 'subdir', 'nested.png'), 'nested');
    const tomSecret = Buffer.from('SECRET-TOM');
    fs.writeFileSync(path.join(tomDir, 'secret.png'), tomSecret);
    fs.symlinkSync(path.join(leaDir, 'photo.png'), path.join(leaDir, 'link.png'));
    fs.symlinkSync(path.join(tomDir, 'secret.png'), path.join(tomDir, 'link-tom.png'));

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    const page = await lea.get('/app/files');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.ok(page.text.includes('id="gallery"'));
    assert.ok(page.text.includes('data-files-url="/api/me/files"'));
    assert.match(page.text, /<link rel="manifest" href="\/manifest.webmanifest">/);
    assert.match(page.text, /<meta name="theme-color"/);
    assert.ok(page.text.includes('<script src="/static/app.js" defer></script>'));
    assert.ok(!page.text.includes('photo.png'), 'liste rendue par app.js, pas injectee en HTML');

    const expectedNames = [...Object.keys(files), 'subdir/nested.png'].sort();
    const list = await lea.get('/api/me/files');
    assert.equal(list.status, 200);
    assert.equal(list.data.ok, true);
    assert.equal(list.data.account, 'lea');
    assert.deepEqual(
      list.data.files.map((f) => f.name),
      expectedNames,
    );
    const byName = Object.fromEntries(list.data.files.map((f) => [f.name, f]));
    for (const [name, data] of Object.entries(files)) {
      assert.equal(byName[name].size, data.length, `taille ${name}`);
      assert.ok(!Number.isNaN(Date.parse(byName[name].modified)), `date ${name}`);
      assert.equal(typeof byName[name].type, 'string', `type ${name}`);
    }
    for (const hidden of [
      'ignore.txt',
      '.atelier-request.json',
      '.cache.png',
      'link.png',
      'subdir',
      'subdir/nested.png.tmp',
    ]) {
      assert.ok(!byName[hidden], `${hidden} ne doit pas etre liste`);
    }
    assert.ok(byName['subdir/nested.png'], 'fichier en sous-dossier liste en chemin relatif');
    assert.equal(byName['subdir/nested.png'].size, Buffer.byteLength('nested'));

    // Le compte n'est jamais pris depuis la requete cote membre.
    const listQuery = await lea.get('/api/me/files?account=tom');
    assert.equal(listQuery.status, 200);
    assert.deepEqual(
      listQuery.data.files.map((f) => f.name),
      list.data.files.map((f) => f.name),
    );

    // PNG en image/png (apercu), autres en piece jointe + octet-stream.
    const png = await lea.get('/api/me/files/photo.png');
    assert.equal(png.status, 200);
    assert.equal(png.headers.get('content-type'), 'image/png');
    assert.equal(png.headers.get('content-length'), String(files['photo.png'].length));
    assert.equal(png.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(png.headers.get('cache-control'), 'no-store');
    assert.match(png.headers.get('content-disposition') || '', /^inline/);
    assert.deepEqual(png.bytes, files['photo.png']);

    // Le telechargement ouvre le dossier par descripteur puis le fichier une
    // seule fois (O_NOFOLLOW), verifie le descripteur par fstat, streame depuis
    // ce descripteur et doit le fermer en fin de flux. Le suivi compte les
    // ouvertures/fermetures par generation de fd (closeSync et close async)
    // pour ne pas dependre du numero de fd ni d'une fenetre de setImmediate.
    const waitFor = (promise, message, timeoutMs = 2000) => {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      });
      return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    };
    const installFdTrace = ({ streamFor = null } = {}) => {
      const original = {
        openSync: fs.openSync,
        fstatSync: fs.fstatSync,
        closeSync: fs.closeSync,
        close: fs.close,
        createReadStream: fs.createReadStream,
      };
      const trace = { records: [], active: new Map(), open: null, stream: null };
      const markClosed = (fd) => {
        const record = trace.active.get(fd);
        if (!record) return;
        trace.active.delete(fd);
        record.closed = true;
        record.resolveClosed();
      };
      const addRecord = (target, fd, flags) => {
        let resolveClosed;
        const closedPromise = new Promise((resolve) => {
          resolveClosed = resolve;
        });
        const record = { target, fd, flags, closed: false, closedPromise, resolveClosed };
        trace.records.push(record);
        trace.active.set(fd, record);
        return record;
      };
      fs.openSync = function (target, flags, ...args) {
        const fd = original.openSync.call(fs, target, flags, ...args);
        const targetStr = String(target);
        if (
          targetStr.startsWith(harness.atelierRoot) ||
          targetStr.startsWith('/proc/self/fd/')
        ) {
          const record = addRecord(targetStr, fd, flags);
          if (
            streamFor &&
            targetStr.endsWith(path.sep + streamFor) &&
            typeof flags === 'number'
          ) {
            trace.open = record;
          }
        }
        return fd;
      };
      fs.fstatSync = function (fd, ...args) {
        const stats = original.fstatSync.call(fs, fd, ...args);
        if (trace.open && fd === trace.open.fd) {
          trace.fstatFd = fd;
          trace.fstatSize = stats.size;
        }
        return stats;
      };
      fs.closeSync = function (fd, ...args) {
        markClosed(fd);
        return original.closeSync.call(fs, fd, ...args);
      };
      fs.close = function (fd, ...args) {
        markClosed(fd);
        return original.close.call(fs, fd, ...args);
      };
      fs.createReadStream = function (target, options, ...args) {
        const stream = original.createReadStream.call(fs, target, options, ...args);
        if (
          options &&
          typeof options.fd === 'number' &&
          trace.open &&
          options.fd === trace.open.fd
        ) {
          let resolveClosed;
          const closed = new Promise((resolve) => {
            resolveClosed = resolve;
          });
          stream.once('close', () => {
            markClosed(options.fd);
            resolveClosed();
          });
          trace.stream = { fd: options.fd, autoClose: options.autoClose, closed };
        }
        return stream;
      };
      return {
        trace,
        restore() {
          fs.openSync = original.openSync;
          fs.fstatSync = original.fstatSync;
          fs.closeSync = original.closeSync;
          fs.close = original.close;
          fs.createReadStream = original.createReadStream;
        },
      };
    };
    const downloadTracer = installFdTrace({ streamFor: 'photo.png' });
    let tracedDownload;
    let reuseFd = null;
    try {
      tracedDownload = await lea.get('/api/me/files/photo.png');
      assert.ok(downloadTracer.trace.stream, 'createReadStream sur le descripteur ouvert');
      await waitFor(
        downloadTracer.trace.stream.closed,
        `flux non ferme apres 2 s (fd ${downloadTracer.trace.open && downloadTracer.trace.open.fd})`,
      );
      // Reutilise le plus petit fd libre apres la fermeture : le test ne doit
      // pas dependre du numero de fd ni d'un fstatSync sur un fd nu.
      reuseFd = fs.openSync('/dev/null', 'r');
      assert.ok(
        downloadTracer.trace.records.every((record) => record.closed),
        'tous les fds traces sont fermes malgre la reutilisation du numero',
      );
      fs.closeSync(reuseFd);
      reuseFd = null;
    } finally {
      if (reuseFd !== null) {
        try {
          fs.closeSync(reuseFd);
        } catch {
          /* ignore */
        }
      }
      downloadTracer.restore();
    }
    assert.equal(tracedDownload.status, 200);
    assert.deepEqual(tracedDownload.bytes, files['photo.png']);
    const trace = downloadTracer.trace;
    assert.ok(trace.open, 'openSync appele pour le telechargement');
    assert.ok(trace.open.flags & fs.constants.O_NOFOLLOW, 'O_NOFOLLOW utilise');
    assert.equal(trace.fstatFd, trace.open.fd, 'fstat sur le descripteur ouvert');
    assert.equal(trace.fstatSize, files['photo.png'].length);
    assert.deepEqual(
      trace.stream && { fd: trace.stream.fd, autoClose: trace.stream.autoClose },
      { fd: trace.open.fd, autoClose: true },
    );
    assert.ok(trace.records.length > 0, 'ouvertures tracees');
    for (const record of trace.records) {
      await waitFor(
        record.closedPromise,
        `fd ${record.fd} non ferme (${record.target}) apres la reponse`,
      );
    }
    assert.equal(trace.open.closed, true, 'descripteur du fichier ferme');

    // La liste ferme aussi ses descripteurs (closeSync dans listAccountFiles et
    // pour les descripteurs de dossier).
    const listTracer = installFdTrace();
    let tracedList;
    let listReuseFd = null;
    try {
      tracedList = await lea.get('/api/me/files');
      listReuseFd = fs.openSync('/dev/null', 'r');
      assert.ok(
        listTracer.trace.records.every((record) => record.closed),
        'tous les fds de la liste sont fermes malgre la reutilisation du numero',
      );
      fs.closeSync(listReuseFd);
      listReuseFd = null;
    } finally {
      if (listReuseFd !== null) {
        try {
          fs.closeSync(listReuseFd);
        } catch {
          /* ignore */
        }
      }
      listTracer.restore();
    }
    assert.equal(tracedList.status, 200);
    const listTrace = listTracer.trace;
    assert.ok(listTrace.records.length > 0, 'descripteurs ouverts pendant listAccountFiles');
    for (const record of listTrace.records) {
      await waitFor(
        record.closedPromise,
        `fd ${record.fd} non ferme apres listAccountFiles (${record.target})`,
      );
    }

    for (const name of ['note.html', 'logo.svg', 'deck.pptx']) {
      const res = await lea.get(`/api/me/files/${name}`);
      assert.equal(res.status, 200, `telechargement ${name}`);
      assert.equal(res.headers.get('content-type'), 'application/octet-stream', name);
      assert.match(res.headers.get('content-disposition') || '', /^attachment/, name);
      assert.equal(res.headers.get('content-length'), String(files[name].length), name);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', name);
      assert.equal(res.headers.get('cache-control'), 'no-store', name);
      assert.deepEqual(res.bytes, files[name]);
    }

    // Noms Unicode (espace, accents, apostrophe) : listes, telecharges et
    // Content-Disposition avec repli ASCII + filename* RFC 5987.
    const accentPngName = 'affiche été.png';
    const accentPng = await lea.get(`/api/me/files/${encodeURIComponent(accentPngName)}`);
    assert.equal(accentPng.status, 200);
    assert.equal(accentPng.headers.get('content-type'), 'image/png');
    assert.match(
      accentPng.headers.get('content-disposition') || '',
      /filename\*=UTF-8''affiche%20%C3%A9t%C3%A9\.png/,
    );
    assert.deepEqual(accentPng.bytes, files[accentPngName]);

    const accentHtmlName = "l'atelier d'été.html";
    const accentHtml = await lea.get(`/api/me/files/${encodeURIComponent(accentHtmlName)}`);
    assert.equal(accentHtml.status, 200);
    assert.equal(accentHtml.headers.get('content-type'), 'application/octet-stream');
    const accentDisposition = accentHtml.headers.get('content-disposition') || '';
    assert.match(accentDisposition, /^attachment;/);
    assert.ok(accentDisposition.includes('filename="l\'atelier d\'ete.html"'));
    assert.ok(
      accentDisposition.includes(
        "filename*=UTF-8''l%27atelier%20d%27%C3%A9t%C3%A9.html",
      ),
    );
    assert.deepEqual(accentHtml.bytes, files[accentHtmlName]);

    // Refus : traversal, noms invalides, extension, cache, symlink, dossier,
    // fichier d'un autre compte.
    for (const route of [
      '/api/me/files/a%2fb.png',
      '/api/me/files/..%2f..%2fetc%2fpasswd',
      `/api/me/files/${encodeURIComponent('../evasion.png')}`,
      `/api/me/files/${encodeURIComponent('a/b.png')}`,
      `/api/me/files/${encodeURIComponent('a\\b.png')}`,
      `/api/me/files/${encodeURIComponent('nul\u0000.png')}`,
      `/api/me/files/${encodeURIComponent('.cache.png')}`,
      `/api/me/files/${encodeURIComponent(`${'x'.repeat(121)}.png`)}`,
      '/api/me/files/bad..png',
      '/api/me/files/.atelier-request.json',
      '/api/me/files/ignore.txt',
      '/api/me/files/link.png',
      '/api/me/files/subdir',
      '/api/me/files/secret.png',
      '/api/me/files/tom%2fsecret.png',
    ]) {
      const res = await lea.get(route);
      assert.ok([400, 404].includes(res.status), `${route} -> ${res.status}`);
      assert.notEqual(res.status, 200);
    }
    assert.equal((await lea.get('/api/me/files/link.png')).status, 404);
    assert.equal((await lea.get('/api/me/files/secret.png')).status, 404);

    // Membre : 403 sur toute la surface admin fichiers.
    const memberAdminPage = await lea.get('/admin/files');
    assert.equal(memberAdminPage.status, 403);
    for (const route of [
      '/api/admin/files/lea',
      '/api/admin/files/tom',
      '/api/admin/files/tom/secret.png',
      '/api/admin/files/lea/photo.png',
    ]) {
      const res = await lea.get(route);
      assert.equal(res.status, 403, `membre ${route}`);
    }

    const anon = makeClient(harness.baseUrl);
    assert.equal((await anon.get('/api/admin/files/lea')).status, 401);
    assert.equal((await anon.get('/api/me/files')).status, 401);
    assert.equal((await anon.get('/admin/files')).status, 303);
    const anonFiles = await anon.get('/app/files');
    assert.equal(anonFiles.status, 303);
    assert.equal(anonFiles.headers.get('location'), '/login');

    // Admin : page et API pour tous les comptes.
    const adminPage = await admin.get('/admin/files');
    assert.equal(adminPage.status, 200);
    assert.ok(adminPage.text.includes('photo.png'));
    assert.ok(adminPage.text.includes('secret.png'));
    assert.ok(adminPage.text.includes('Lea'));
    assert.ok(adminPage.text.includes('Tom'));
    assert.ok(adminPage.text.includes('alt="Aperçu de photo.png"'), 'alt admin coherent');
    assert.ok(adminPage.text.includes('title="Aperçu de photo.png"'));
    assert.ok(!adminPage.text.includes('.atelier-request.json'));

    const adminLea = await admin.get('/api/admin/files/lea');
    assert.equal(adminLea.status, 200);
    assert.equal(adminLea.data.account, 'lea');
    assert.deepEqual(
      adminLea.data.files.map((f) => f.name),
      expectedNames,
    );
    const adminAccent = await admin.get(
      `/api/admin/files/lea/${encodeURIComponent('affiche été.png')}`,
    );
    assert.equal(adminAccent.status, 200);
    assert.deepEqual(adminAccent.bytes, files['affiche été.png']);
    const adminTom = await admin.get('/api/admin/files/tom');
    assert.equal(adminTom.status, 200);
    assert.deepEqual(adminTom.data.files.map((f) => f.name), ['secret.png']);
    const adminTomFile = await admin.get('/api/admin/files/tom/secret.png');
    assert.equal(adminTomFile.status, 200);
    assert.equal(adminTomFile.headers.get('content-type'), 'image/png');
    assert.deepEqual(adminTomFile.bytes, tomSecret);
    const adminHtml = await admin.get('/api/admin/files/lea/note.html');
    assert.equal(adminHtml.status, 200);
    assert.equal(adminHtml.headers.get('content-type'), 'application/octet-stream');
    assert.match(adminHtml.headers.get('content-disposition') || '', /^attachment/);

    assert.equal((await admin.get('/api/admin/files/inconnu')).status, 404);
    assert.equal((await admin.get('/api/admin/files/lea/link.png')).status, 404);
    assert.equal((await admin.get('/api/admin/files/tom/link-tom.png')).status, 404);
    const adminTraversal = await admin.get('/api/admin/files/lea/a%2fb.png');
    assert.ok([400, 404].includes(adminTraversal.status));

    // Annonces admin : cles du prototype refusees.
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const res = await admin.get(`/admin?ok=${key}`);
      assert.equal(res.status, 200);
      assert.ok(!res.text.includes('<p class="notice"'), `?ok=${key} affiche une annonce`);
      assert.ok(
        !/native code|function Object|function toString/.test(res.text),
        `?ok=${key} fuite de fonction`,
      );
    }
    const notice = await admin.get('/admin?ok=created');
    assert.equal(notice.status, 200);
    assert.ok(notice.text.includes('<p class="notice"'));
    assert.ok(notice.text.includes('Compte membre créé.'));
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 9b. Suppression de fichiers : membre (son dossier uniquement)
// ---------------------------------------------------------------------------

test('suppression fichiers membre : 401/403/400, lot, absent, symlink, dossier isole, journal', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);

    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(tomDir, { recursive: true });
    const leaFiles = {
      'photo.png': Buffer.from('89504e470d0a1a0a', 'hex'),
      'keep.png': Buffer.from('KEEP'),
      'note.html': Buffer.from('<p>Note</p>'),
      'logo.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      'deck.pptx': Buffer.from('PPTX-BYTES'),
      'affiche été.png': Buffer.from('PNG-ACCENTS'),
      'upload-0123456789abcdef.png': Buffer.from('89504e470d0a1a0a', 'hex'),
      'ignore.txt': Buffer.from('pas autorise'),
    };
    for (const [name, data] of Object.entries(leaFiles)) {
      fs.writeFileSync(path.join(leaDir, name), data);
    }
    fs.mkdirSync(path.join(leaDir, 'subdir.png'));
    const outside = path.join(harness.root, 'outside.png');
    fs.writeFileSync(outside, 'OUTSIDE');
    fs.symlinkSync(outside, path.join(leaDir, 'link.png'));
    const tomPhoto = Buffer.from('SECRET-TOM-PHOTO');
    fs.writeFileSync(path.join(tomDir, 'photo.png'), tomPhoto);

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const csrf = await pageCsrf(lea);
    const photoPath = path.join(leaDir, 'photo.png');
    const postDelete = (names, opts = {}) =>
      lea.post('/api/me/files/delete', {
        json: opts.json !== undefined ? opts.json : { names },
        csrf: opts.csrf === undefined ? csrf : opts.csrf,
        origin: opts.origin,
        headers: opts.headers,
      });

    // Sans session : 401.
    const anon = makeClient(harness.baseUrl);
    const anonRes = await anon.post('/api/me/files/delete', {
      json: { names: ['photo.png'] },
      csrf: 'x',
    });
    assert.equal(anonRes.status, 401);
    assert.ok(fs.existsSync(photoPath));

    // GET sur la route : 405 (pas capture par /api/me/files/<nom>).
    assert.equal((await lea.get('/api/me/files/delete')).status, 405);
    assert.equal(
      (await lea.post('/api/me/files/photo.png', { json: {}, csrf })).status,
      405,
    );

    // CSRF ou Origin invalide : 403, rien supprime.
    assert.equal((await postDelete(['photo.png'], { csrf: 'mauvais' })).status, 403);
    assert.equal((await postDelete(['photo.png'], { csrf: '' })).status, 403);
    assert.equal(
      (await postDelete(['photo.png'], { origin: 'http://evil.test' })).status,
      403,
    );
    assert.equal(
      (await lea.post('/api/me/files/delete', {
        json: { names: ['photo.png'] },
        csrf,
        origin: null,
      })).status,
      403,
    );
    assert.ok(fs.existsSync(photoPath), 'photo.png intact apres refus CSRF/Origin');

    // Entrees invalides : 400 sans aucune suppression.
    const tooMany = Array.from({ length: 101 }, (_, i) => `f${i}.png`);
    const invalidBodies = [
      { json: {} },
      { json: { names: 'photo.png' } },
      { json: { names: [] } },
      { json: { names: tooMany } },
      { json: { names: [42] } },
      { json: { names: [null] } },
      { json: { names: ['../photo.png'] } },
      { json: { names: ['a//b.png'] } },
      { json: { names: ['a/../b.png'] } },
      { json: { names: ['a/b/c/d/e.png'] } },
      { json: { names: ['a\\b.png'] } },
      { json: { names: ['.cache.png'] } },
      { json: { names: ['bad..png'] } },
      { json: { names: ['nul\u0000.png'] } },
      { json: { names: [`${'x'.repeat(121)}.png`] } },
      { json: { names: ['ignore.txt'] } },
      { json: { names: ['photo.png', 'photo.png'] } },
      { json: { names: ['photo.png', '../photo.png'] } },
      { json: { names: ['photo.png', 'a//b.png'] } },
    ];
    for (const entry of invalidBodies) {
      const res = await postDelete(null, entry);
      assert.equal(res.status, 400, `corps invalide ${JSON.stringify(entry.json)}`);
      assert.equal(res.data?.ok, false);
      assert.ok(fs.existsSync(photoPath), 'photo.png intact apres 400');
      assert.ok(fs.existsSync(path.join(leaDir, 'keep.png')));
    }

    // Lot valide (y compris upload-*, .pptx, .html, .svg, .png accentue).
    const batch = [
      'upload-0123456789abcdef.png',
      'deck.pptx',
      'note.html',
      'logo.svg',
      'affiche été.png',
      'photo.png',
    ];
    const batchRes = await postDelete(batch);
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.data.ok, true);
    assert.deepEqual(batchRes.data.deleted, batch);
    assert.deepEqual(batchRes.data.errors, []);
    for (const name of batch) {
      assert.ok(!fs.existsSync(path.join(leaDir, name)), `${name} supprime`);
    }
    assert.ok(fs.existsSync(path.join(leaDir, 'keep.png')));
    assert.ok(fs.existsSync(path.join(leaDir, 'ignore.txt')), 'ignore.txt non touche');
    assert.ok(fs.existsSync(path.join(tomDir, 'photo.png')), 'photo.png de tom intact');
    assert.deepEqual(fs.readFileSync(path.join(tomDir, 'photo.png')), tomPhoto);

    const list = await lea.get('/api/me/files');
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.data.files.map((f) => f.name),
      ['keep.png'],
    );

    // Nom absent + nom valide dans le meme lot : 200, erreur par entree.
    const mixedRes = await postDelete(['absent.png', 'keep.png']);
    assert.equal(mixedRes.status, 200);
    assert.equal(mixedRes.data.ok, true);
    assert.deepEqual(mixedRes.data.deleted, ['keep.png']);
    assert.equal(mixedRes.data.errors.length, 1);
    assert.equal(mixedRes.data.errors[0].name, 'absent.png');
    assert.equal(typeof mixedRes.data.errors[0].error, 'string');
    assert.ok(mixedRes.data.errors[0].error.length > 0);
    assert.ok(!fs.existsSync(path.join(leaDir, 'keep.png')));

    // Symlink et repertoire refuses (nom valide, erreur par entree).
    const linkRes = await postDelete(['link.png']);
    assert.equal(linkRes.status, 200);
    assert.deepEqual(linkRes.data.deleted, []);
    assert.equal(linkRes.data.errors.length, 1);
    assert.equal(linkRes.data.errors[0].name, 'link.png');
    assert.ok(fs.lstatSync(path.join(leaDir, 'link.png')).isSymbolicLink());
    assert.ok(fs.existsSync(outside), 'cible du symlink intacte');
    const dirRes = await postDelete(['subdir.png']);
    assert.equal(dirRes.status, 200);
    assert.deepEqual(dirRes.data.deleted, []);
    assert.equal(dirRes.data.errors.length, 1);
    assert.ok(fs.statSync(path.join(leaDir, 'subdir.png')).isDirectory());

    // Journal : evenements file_delete, aucun contenu de fichier.
    const log = readLog(harness);
    assert.ok(log.includes('"event":"file_delete"'));
    assert.ok(log.includes('"account":"lea"'));
    assert.ok(!log.includes('SECRET-TOM-PHOTO'));
    assert.ok(!log.includes('PNG-ACCENTS'));
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 9c. Suppression de fichiers : admin (plusieurs comptes)
// ---------------------------------------------------------------------------

test('suppression fichiers admin : 401/403/400, lot multi-comptes, absent, symlink, journal', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);

    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(tomDir, { recursive: true });
    fs.writeFileSync(path.join(leaDir, 'a.png'), 'A');
    fs.writeFileSync(path.join(leaDir, 'b.png'), 'B');
    fs.writeFileSync(path.join(tomDir, 'c.png'), 'C');
    fs.writeFileSync(path.join(tomDir, 'secret.png'), 'TOM-SECRET');
    const outside = path.join(harness.root, 'outside.png');
    fs.writeFileSync(outside, 'OUTSIDE');
    fs.symlinkSync(outside, path.join(tomDir, 'link.png'));

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    const adminPage = await admin.get('/admin');
    assert.equal(adminPage.status, 200);
    const adminCsrf = extractCsrf(adminPage.text);
    const postAdminDelete = (items, opts = {}) =>
      admin.post('/api/admin/files/delete', {
        json: opts.json !== undefined ? opts.json : { items },
        csrf: opts.csrf === undefined ? adminCsrf : opts.csrf,
        origin: opts.origin,
        headers: opts.headers,
      });

    // Sans session : 401.
    const anon = makeClient(harness.baseUrl);
    const anonRes = await anon.post('/api/admin/files/delete', {
      json: { items: [{ account: 'lea', name: 'a.png' }] },
      csrf: 'x',
    });
    assert.equal(anonRes.status, 401);

    // Membre non admin : 403.
    const leaCsrf = await pageCsrf(lea);
    const memberRes = await lea.post('/api/admin/files/delete', {
      json: { items: [{ account: 'lea', name: 'a.png' }] },
      csrf: leaCsrf,
    });
    assert.equal(memberRes.status, 403);
    assert.ok(fs.existsSync(path.join(leaDir, 'a.png')));

    // GET /api/admin/files/delete n'est pas intercepte (POST seul) : il
    // retombe dans /api/admin/files* ; sans compte « delete » c'est 404
    // « Compte introuvable. », et PUT/DELETE y donnent 405.
    const getDelete = await admin.get('/api/admin/files/delete');
    assert.equal(getDelete.status, 404);
    assert.deepEqual(getDelete.data, { ok: false, error: 'Compte introuvable.' });
    assert.equal(
      (await admin.request('/api/admin/files/delete', { method: 'PUT' })).status,
      405,
    );
    assert.equal(
      (await admin.request('/api/admin/files/delete', { method: 'DELETE' })).status,
      405,
    );

    // Un compte membre nomme « delete » : GET /api/admin/files/delete liste
    // ses fichiers (meme repli que « download »).
    assert.equal((await adminCreateMember(admin, 'delete', MEMBER_PASSWORD, 'Delete')).status, 303);
    const deleteDir = path.join(harness.atelierRoot, 'delete');
    fs.mkdirSync(deleteDir, { recursive: true });
    fs.writeFileSync(path.join(deleteDir, 'dans-delete.png'), 'D');
    const getDeleteList = await admin.get('/api/admin/files/delete');
    assert.equal(getDeleteList.status, 200);
    assert.equal(getDeleteList.data.account, 'delete');
    assert.deepEqual(getDeleteList.data.files.map((f) => f.name), ['dans-delete.png']);

    // CSRF / Origin invalides : 403.
    assert.equal(
      (await postAdminDelete([{ account: 'lea', name: 'a.png' }], { csrf: 'mauvais' })).status,
      403,
    );
    assert.equal(
      (await postAdminDelete([{ account: 'lea', name: 'a.png' }], { origin: 'http://evil.test' })).status,
      403,
    );
    assert.equal(
      (await admin.post('/api/admin/files/delete', {
        json: { items: [{ account: 'lea', name: 'a.png' }] },
        csrf: adminCsrf,
        origin: null,
      })).status,
      403,
    );
    assert.ok(fs.existsSync(path.join(leaDir, 'a.png')));

    // Entrees invalides : 400 sans aucune suppression.
    const tooMany = Array.from({ length: 101 }, (_, i) => ({
      account: 'lea',
      name: `f${i}.png`,
    }));
    const invalidBodies = [
      { json: {} },
      { json: { items: 'lea/a.png' } },
      { json: { items: [] } },
      { json: { items: tooMany } },
      { json: { items: ['a.png'] } },
      { json: { items: [{ account: 'inconnu', name: 'a.png' }] } },
      { json: { items: [{ account: '../lea', name: 'a.png' }] } },
      { json: { items: [{ account: 'lea', name: '../a.png' }] } },
      { json: { items: [{ account: 'lea', name: 'a//b.png' }] } },
      { json: { items: [{ account: 'lea', name: 'a/b/c/d/e.png' }] } },
      { json: { items: [{ account: 'lea', name: 'dossier/ignore.txt' }] } },
      { json: { items: [{ account: 'lea', name: 'ignore.txt' }] } },
      { json: { items: [{ account: 'lea', name: '.cache.png' }] } },
      { json: { items: [{ account: 'lea', name: 42 }] } },
      { json: { items: [{ account: 'lea' }] } },
      { json: { items: [{ account: 'lea', name: 'a.png' }, { account: 'lea', name: 'a.png' }] } },
      { json: { items: [{ account: 'lea', name: 'a.png' }, { account: 'inconnu', name: 'b.png' }] } },
      { json: { items: [{ account: 'lea', name: 'a.png' }, { account: 'lea', name: '../a.png' }] } },
    ];
    for (const entry of invalidBodies) {
      const res = await postAdminDelete(null, entry);
      assert.equal(res.status, 400, `corps invalide ${JSON.stringify(entry.json)}`);
      assert.equal(res.data?.ok, false);
      assert.ok(fs.existsSync(path.join(leaDir, 'a.png')), 'a.png intact apres 400');
      assert.ok(fs.existsSync(path.join(leaDir, 'b.png')));
      assert.ok(fs.existsSync(path.join(tomDir, 'c.png')));
    }

    // Lot multi-comptes.
    const batch = [
      { account: 'lea', name: 'a.png' },
      { account: 'tom', name: 'c.png' },
      { account: 'lea', name: 'b.png' },
    ];
    const batchRes = await postAdminDelete(batch);
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.data.ok, true);
    assert.deepEqual(batchRes.data.deleted, batch);
    assert.deepEqual(batchRes.data.errors, []);
    assert.ok(!fs.existsSync(path.join(leaDir, 'a.png')));
    assert.ok(!fs.existsSync(path.join(leaDir, 'b.png')));
    assert.ok(!fs.existsSync(path.join(tomDir, 'c.png')));
    assert.ok(fs.existsSync(path.join(tomDir, 'secret.png')), 'secret.png non touche');

    // Nom absent + nom present : 200, erreur par entree.
    const mixedRes = await postAdminDelete([
      { account: 'tom', name: 'absent.png' },
      { account: 'tom', name: 'secret.png' },
    ]);
    assert.equal(mixedRes.status, 200);
    assert.equal(mixedRes.data.ok, true);
    assert.deepEqual(mixedRes.data.deleted, [{ account: 'tom', name: 'secret.png' }]);
    assert.equal(mixedRes.data.errors.length, 1);
    assert.equal(mixedRes.data.errors[0].account, 'tom');
    assert.equal(mixedRes.data.errors[0].name, 'absent.png');
    assert.equal(typeof mixedRes.data.errors[0].error, 'string');
    assert.ok(!fs.existsSync(path.join(tomDir, 'secret.png')));

    // Symlink refuse.
    const linkRes = await postAdminDelete([{ account: 'tom', name: 'link.png' }]);
    assert.equal(linkRes.status, 200);
    assert.deepEqual(linkRes.data.deleted, []);
    assert.equal(linkRes.data.errors.length, 1);
    assert.equal(linkRes.data.errors[0].name, 'link.png');
    assert.ok(fs.lstatSync(path.join(tomDir, 'link.png')).isSymbolicLink());
    assert.ok(fs.existsSync(outside));

    // Les routes GET admin fichiers restent intactes.
    assert.equal((await admin.get('/api/admin/files/lea')).status, 200);
    const tomList = await admin.get('/api/admin/files/tom');
    assert.equal(tomList.status, 200);
    assert.deepEqual(tomList.data.files.map((f) => f.name), []);
    assert.equal((await admin.get('/api/admin/files/tom/link.png')).status, 404);

    const log = readLog(harness);
    assert.ok(log.includes('"event":"admin_file_delete"'));
    assert.ok(log.includes('"actor":"admin"'));
    assert.ok(!log.includes('TOM-SECRET'));
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 9d. Telechargement de la selection (ZIP en flux) : membre et admin
// ---------------------------------------------------------------------------

function testCrc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

// Relit une archive ZIP store produite par le portail : EOCD, repertoire
// central, en-tetes locaux, data descriptors et contenu.
function parseZipArchive(buf) {
  assert.ok(buf.length >= 22, 'archive ZIP non vide');
  const eocdOffset = buf.length - 22;
  assert.equal(buf.readUInt32LE(eocdOffset), 0x06054b50, 'signature EOCD');
  assert.equal(buf.readUInt16LE(eocdOffset + 4), 0, 'disque EOCD');
  assert.equal(buf.readUInt16LE(eocdOffset + 6), 0, 'disque repertoire central');
  const countDisk = buf.readUInt16LE(eocdOffset + 8);
  const count = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const commentLen = buf.readUInt16LE(eocdOffset + 20);
  assert.equal(countDisk, count, 'entrees sur ce disque');
  assert.equal(commentLen, 0, 'commentaire EOCD vide');
  assert.equal(cdOffset + cdSize, eocdOffset, 'repertoire central contigu a l EOCD');
  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i += 1) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, 'signature entree centrale');
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLenEntry = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, 'signature en-tete local');
    const localFlags = buf.readUInt16LE(localOffset + 6);
    const localMethod = buf.readUInt16LE(localOffset + 8);
    const localCrc = buf.readUInt32LE(localOffset + 14);
    const localComp = buf.readUInt32LE(localOffset + 18);
    const localUncomp = buf.readUInt32LE(localOffset + 22);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const localName = buf
      .subarray(localOffset + 30, localOffset + 30 + localNameLen)
      .toString('utf8');
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = buf.subarray(dataStart, dataStart + compSize);
    const descOffset = dataStart + compSize;
    assert.equal(buf.readUInt32LE(descOffset), 0x08074b50, 'signature data descriptor');
    const descCrc = buf.readUInt32LE(descOffset + 4);
    const descComp = buf.readUInt32LE(descOffset + 8);
    const descUncomp = buf.readUInt32LE(descOffset + 12);
    entries.push({
      name,
      localName,
      flags,
      localFlags,
      method,
      localMethod,
      crc,
      compSize,
      uncompSize,
      localCrc,
      localComp,
      localUncomp,
      descCrc,
      descComp,
      descUncomp,
      data,
      localOffset,
    });
    pos += 46 + nameLen + extraLen + commentLenEntry;
  }
  assert.equal(pos, cdOffset + cdSize, 'taille du repertoire central');
  return { entries, count, cdOffset, cdSize };
}

function assertZipEntry(entry, expectedName, expectedData) {
  assert.equal(entry.name, expectedName, 'nom dans le repertoire central');
  assert.equal(entry.localName, expectedName, 'nom dans l en-tete local');
  assert.equal(entry.method, 0, 'methode store');
  assert.equal(entry.localMethod, 0, 'methode store locale');
  assert.equal(entry.flags & 0x0808, 0x0808, 'drapeaux data descriptor + UTF-8');
  assert.equal(entry.localFlags & 0x0808, 0x0808, 'drapeaux locaux');
  assert.equal(entry.localCrc, 0, 'CRC nul dans l en-tete local');
  assert.equal(entry.localComp, 0, 'taille compressee nulle dans l en-tete local');
  assert.equal(entry.localUncomp, 0, 'taille reelle nulle dans l en-tete local');
  assert.equal(entry.compSize, expectedData.length, 'taille compressee');
  assert.equal(entry.uncompSize, expectedData.length, 'taille reelle');
  assert.equal(entry.crc, testCrc32(expectedData), 'CRC32 central');
  assert.equal(entry.descCrc, entry.crc, 'CRC32 data descriptor');
  assert.equal(entry.descComp, expectedData.length, 'taille data descriptor');
  assert.equal(entry.descUncomp, expectedData.length, 'taille reelle data descriptor');
  assert.deepEqual(Buffer.from(entry.data), expectedData, 'contenu identique octet pour octet');
}

test('telechargement selection membre 0.25.0 : ZIP en flux, en-tetes, skipped, erreurs et plafond', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);

    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(tomDir, { recursive: true });
    const photo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
    const note = Buffer.from('<p>Note</p>');
    const accent = Buffer.from('PNG-ACCENTS');
    const deck = Buffer.from('PPTX-BYTES');
    const empty = Buffer.alloc(0);
    fs.writeFileSync(path.join(leaDir, 'photo.png'), photo);
    fs.writeFileSync(path.join(leaDir, 'note.html'), note);
    fs.writeFileSync(path.join(leaDir, 'affiche été.png'), accent);
    fs.writeFileSync(path.join(leaDir, 'deck.pptx'), deck);
    fs.writeFileSync(path.join(leaDir, 'vide.png'), empty);
    fs.writeFileSync(path.join(leaDir, 'keep.png'), 'KEEP');
    fs.writeFileSync(path.join(leaDir, 'a:b.png'), Buffer.from('COLON'));
    fs.mkdirSync(path.join(leaDir, 'subdir.png'));
    const outside = path.join(harness.root, 'outside.png');
    fs.writeFileSync(outside, 'OUTSIDE');
    fs.symlinkSync(outside, path.join(leaDir, 'link.png'));
    fs.writeFileSync(path.join(tomDir, 'secret.png'), 'TOM-SECRET');

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const csrf = await pageCsrf(lea);
    const postDownload = (names, opts = {}) =>
      lea.post('/api/me/files/download', {
        json: opts.json !== undefined ? opts.json : { names },
        csrf: opts.csrf === undefined ? csrf : opts.csrf,
        origin: opts.origin,
        headers: opts.headers,
      });

    // Sans session : 401.
    const anon = makeClient(harness.baseUrl);
    const anonRes = await anon.post('/api/me/files/download', {
      json: { names: ['photo.png'] },
      csrf: 'x',
    });
    assert.equal(anonRes.status, 401);

    // Methode : 405 (GET et PUT), et la route n'est pas capturee comme nom.
    assert.equal((await lea.get('/api/me/files/download')).status, 405);
    assert.equal(
      (await lea.request('/api/me/files/download', { method: 'PUT' })).status,
      405,
    );
    assert.equal(
      (await lea.post('/api/me/files/photo.png', { json: {}, csrf })).status,
      405,
    );

    // CSRF ou Origin invalide : 403.
    assert.equal((await postDownload(['photo.png'], { csrf: 'mauvais' })).status, 403);
    assert.equal((await postDownload(['photo.png'], { csrf: '' })).status, 403);
    assert.equal(
      (await postDownload(['photo.png'], { origin: 'http://evil.test' })).status,
      403,
    );
    assert.equal(
      (await lea.post('/api/me/files/download', {
        json: { names: ['photo.png'] },
        csrf,
        origin: null,
      })).status,
      403,
    );

    // Corps invalides : 400.
    const tooMany = Array.from({ length: 101 }, (_, i) => `f${i}.png`);
    const invalidBodies = [
      { json: {} },
      { json: { names: 'photo.png' } },
      { json: { names: [] } },
      { json: { names: tooMany } },
      { json: { names: [42] } },
      { json: { names: [null] } },
      { json: { names: ['../photo.png'] } },
      { json: { names: ['a//b.png'] } },
      { json: { names: ['a/../b.png'] } },
      { json: { names: ['a/b/c/d/e.png'] } },
      { json: { names: ['a\\b.png'] } },
      { json: { names: ['.cache.png'] } },
      { json: { names: ['bad..png'] } },
      { json: { names: ['nul\u0000.png'] } },
      { json: { names: ['ignore.txt'] } },
      { json: { names: ['photo.png', 'photo.png'] } },
      { json: { names: ['photo.png', '../photo.png'] } },
    ];
    for (const entry of invalidBodies) {
      const res = await postDownload(null, entry);
      assert.equal(res.status, 400, `corps invalide ${JSON.stringify(entry.json)}`);
      assert.equal(res.data?.ok, false);
    }

    // Aucun fichier trouve : 404 JSON, comptage dans X-Files-Skipped.
    const noneRes = await postDownload(['absent.png']);
    assert.equal(noneRes.status, 404);
    assert.deepEqual(noneRes.data, { ok: false, error: 'Fichier introuvable.' });
    assert.equal(noneRes.headers.get('x-files-skipped'), '1', 'en-tete present sur le 404');
    const noneMulti = await postDownload(['absent.png', 'link.png', 'subdir.png']);
    assert.equal(noneMulti.status, 404);
    assert.equal(noneMulti.headers.get('x-files-skipped'), '3');

    // Journal inchange par les telechargements (comme le telechargement unitaire).
    const logBefore = readLog(harness);

    // Archive valide : en-tetes, contenu, ordre, noms accentues et vide.
    const selected = ['photo.png', 'note.html', 'affiche été.png', 'deck.pptx', 'vide.png'];
    const res = await postDownload(selected);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-files-skipped'), '0');
    assert.equal(res.headers.get('content-length'), null, 'pas de Content-Length');
    assert.equal(res.headers.get('transfer-encoding'), 'chunked', 'flux chunked');
    assert.match(
      res.headers.get('content-disposition') || '',
      /^attachment; filename="atelier-fichiers\.zip"/,
    );
    const archive = parseZipArchive(res.bytes);
    assert.equal(archive.count, selected.length);
    assert.deepEqual(
      archive.entries.map((entry) => entry.name),
      selected,
    );
    assertZipEntry(archive.entries[0], 'photo.png', photo);
    assertZipEntry(archive.entries[1], 'note.html', note);
    assertZipEntry(archive.entries[2], 'affiche été.png', accent);
    assertZipEntry(archive.entries[3], 'deck.pptx', deck);
    assertZipEntry(archive.entries[4], 'vide.png', empty);

    // Fichier absent ignore : X-Files-Skipped: 1, contenu reduit.
    const partial = await postDownload(['absent.png', 'photo.png']);
    assert.equal(partial.status, 200);
    assert.equal(partial.headers.get('x-files-skipped'), '1');
    const partialZip = parseZipArchive(partial.bytes);
    assert.equal(partialZip.count, 1);
    assertZipEntry(partialZip.entries[0], 'photo.png', photo);

    // Symlink et repertoire refuses (ignores), jamais hors du dossier du compte.
    const refused = await postDownload(['link.png', 'subdir.png', 'keep.png']);
    assert.equal(refused.status, 200);
    assert.equal(refused.headers.get('x-files-skipped'), '2');
    const refusedZip = parseZipArchive(refused.bytes);
    assert.equal(refusedZip.count, 1);
    assertZipEntry(refusedZip.entries[0], 'keep.png', Buffer.from('KEEP'));
    assert.ok(fs.existsSync(outside), 'cible du symlink intacte');

    // Nom avec deux-points (prefixe de lecteur Windows) : refuse par
    // isSafeZipEntryName, ignore, compte et absent de l'archive.
    const colon = await postDownload(['a:b.png', 'photo.png']);
    assert.equal(colon.status, 200);
    assert.equal(colon.headers.get('x-files-skipped'), '1');
    const colonZip = parseZipArchive(colon.bytes);
    assert.equal(colonZip.count, 1);
    assertZipEntry(colonZip.entries[0], 'photo.png', photo);
    assert.ok(
      !colonZip.entries.some((entry) => entry.name === 'a:b.png'),
      'entree avec deux-points absente de l archive',
    );
    // Seul fichier refuse : 404, ignore et compte.
    const colonOnly = await postDownload(['a:b.png']);
    assert.equal(colonOnly.status, 404);
    assert.equal(colonOnly.headers.get('x-files-skipped'), '1');

    // Plafond total 100 Mio : 413 JSON avant tout octet (fichier creux).
    const bigPath = path.join(leaDir, 'big.png');
    fs.writeFileSync(bigPath, '');
    fs.truncateSync(bigPath, 100 * 1024 * 1024 + 1);
    const tooBig = await postDownload(['big.png']);
    assert.equal(tooBig.status, 413);
    assert.deepEqual(tooBig.data, {
      ok: false,
      error: 'Sélection trop volumineuse (max 100 Mo).',
    });
    assert.equal(tooBig.headers.get('x-files-skipped'), '0', 'en-tete present sur le 413');
    const tooBigMixed = await postDownload(['absent.png', 'photo.png', 'big.png']);
    assert.equal(tooBigMixed.status, 413);
    assert.equal(tooBigMixed.data?.ok, false);
    assert.equal(tooBigMixed.headers.get('x-files-skipped'), '1', 'comptage conserve sur le 413');
    fs.rmSync(bigPath);

    // Aucun nouvel evenement auth.log pour un telechargement.
    assert.equal(readLog(harness), logBefore, 'aucun evenement auth.log ajoute');
  } finally {
    await harness.close();
  }
});

test('telechargement selection admin 0.25.0 : 403 membre, multi-comptes, skipped, erreurs et plafond', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);

    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(tomDir, { recursive: true });
    const a = Buffer.from('A-BYTES');
    const b = Buffer.from('<p>B</p>');
    const c = Buffer.from('C-BYTES');
    fs.writeFileSync(path.join(leaDir, 'a.png'), a);
    fs.writeFileSync(path.join(leaDir, 'b.html'), b);
    fs.writeFileSync(path.join(tomDir, 'c.png'), c);
    fs.writeFileSync(path.join(tomDir, 'secret.png'), 'TOM-SECRET');
    const outside = path.join(harness.root, 'outside.png');
    fs.writeFileSync(outside, 'OUTSIDE');
    fs.symlinkSync(outside, path.join(tomDir, 'link.png'));

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const leaCsrf = await pageCsrf(lea);

    const adminPage = await admin.get('/admin');
    assert.equal(adminPage.status, 200);
    const adminCsrf = extractCsrf(adminPage.text);
    const postAdminDownload = (items, opts = {}) =>
      admin.post('/api/admin/files/download', {
        json: opts.json !== undefined ? opts.json : { items },
        csrf: opts.csrf === undefined ? adminCsrf : opts.csrf,
        origin: opts.origin,
        headers: opts.headers,
      });

    // Sans session : 401 ; membre non admin : 403.
    const anon = makeClient(harness.baseUrl);
    assert.equal(
      (await anon.post('/api/admin/files/download', {
        json: { items: [{ account: 'lea', name: 'a.png' }] },
        csrf: 'x',
      })).status,
      401,
    );
    assert.equal(
      (await lea.post('/api/admin/files/download', {
        json: { items: [{ account: 'lea', name: 'a.png' }] },
        csrf: leaCsrf,
      })).status,
      403,
    );

    // GET n'est pas intercepte par la route de telechargement : il retombe
    // dans /api/admin/files* ; aucun compte download n'existe ici, d'ou 404 « Compte introuvable. » et 405 sur PUT/DELETE.
    const getDownload = await admin.get('/api/admin/files/download');
    assert.equal(getDownload.status, 404);
    assert.deepEqual(getDownload.data, { ok: false, error: 'Compte introuvable.' });
    // Les autres methodes que POST restent refusees par /api/admin/files*.
    assert.equal(
      (await admin.request('/api/admin/files/download', { method: 'PUT' })).status,
      405,
    );
    assert.equal(
      (await admin.request('/api/admin/files/download', { method: 'DELETE' })).status,
      405,
    );

    // CSRF / Origin invalides : 403.
    assert.equal(
      (await postAdminDownload([{ account: 'lea', name: 'a.png' }], { csrf: 'mauvais' })).status,
      403,
    );
    assert.equal(
      (await postAdminDownload([{ account: 'lea', name: 'a.png' }], { origin: 'http://evil.test' }))
        .status,
      403,
    );
    assert.equal(
      (await admin.post('/api/admin/files/download', {
        json: { items: [{ account: 'lea', name: 'a.png' }] },
        csrf: adminCsrf,
        origin: null,
      })).status,
      403,
    );

    // Corps invalides : 400 (compte inconnu valide comme pour la suppression).
    const tooMany = Array.from({ length: 101 }, (_, i) => ({
      account: 'lea',
      name: `f${i}.png`,
    }));
    const invalidBodies = [
      { json: {} },
      { json: { items: 'lea/a.png' } },
      { json: { items: [] } },
      { json: { items: tooMany } },
      { json: { items: ['a.png'] } },
      { json: { items: [{ account: 'inconnu', name: 'a.png' }] } },
      { json: { items: [{ account: '../lea', name: 'a.png' }] } },
      { json: { items: [{ account: 'lea', name: '../a.png' }] } },
      { json: { items: [{ account: 'lea', name: 'a//b.png' }] } },
      { json: { items: [{ account: 'lea', name: 'a/b/c/d/e.png' }] } },
      { json: { items: [{ account: 'lea', name: 'dossier/ignore.txt' }] } },
      { json: { items: [{ account: 'lea', name: 'ignore.txt' }] } },
      { json: { items: [{ account: 'lea', name: '.cache.png' }] } },
      { json: { items: [{ account: 'lea', name: 42 }] } },
      { json: { items: [{ account: 'lea' }] } },
      { json: { items: [{ account: 'lea', name: 'a.png' }, { account: 'lea', name: 'a.png' }] } },
      { json: { items: [{ account: 'lea', name: 'a.png' }, { account: 'inconnu', name: 'b.png' }] } },
    ];
    for (const entry of invalidBodies) {
      const res = await postAdminDownload(null, entry);
      assert.equal(res.status, 400, `corps invalide ${JSON.stringify(entry.json)}`);
      assert.equal(res.data?.ok, false);
    }

    // Aucun fichier trouve : 404 JSON, comptage dans X-Files-Skipped.
    const noneRes = await postAdminDownload([{ account: 'tom', name: 'absent.png' }]);
    assert.equal(noneRes.status, 404);
    assert.deepEqual(noneRes.data, { ok: false, error: 'Fichier introuvable.' });
    assert.equal(noneRes.headers.get('x-files-skipped'), '1', 'en-tete present sur le 404');
    const noneMulti = await postAdminDownload([
      { account: 'tom', name: 'absent.png' },
      { account: 'tom', name: 'link.png' },
    ]);
    assert.equal(noneMulti.status, 404);
    assert.equal(noneMulti.headers.get('x-files-skipped'), '2');

    const logBefore = readLog(harness);

    // Archive multi-comptes : chemins <compte>/<nom>.
    const items = [
      { account: 'lea', name: 'a.png' },
      { account: 'tom', name: 'c.png' },
      { account: 'lea', name: 'b.html' },
    ];
    const res = await postAdminDownload(items);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-files-skipped'), '0');
    assert.equal(res.headers.get('content-length'), null, 'pas de Content-Length');
    assert.equal(res.headers.get('transfer-encoding'), 'chunked', 'flux chunked');
    assert.match(
      res.headers.get('content-disposition') || '',
      /^attachment; filename="atelier-fichiers-comptes\.zip"/,
    );
    const archive = parseZipArchive(res.bytes);
    assert.equal(archive.count, 3);
    assert.deepEqual(
      archive.entries.map((entry) => entry.name),
      ['lea/a.png', 'tom/c.png', 'lea/b.html'],
    );
    assertZipEntry(archive.entries[0], 'lea/a.png', a);
    assertZipEntry(archive.entries[1], 'tom/c.png', c);
    assertZipEntry(archive.entries[2], 'lea/b.html', b);

    // Fichier absent et symlink ignores : X-Files-Skipped: 2.
    const partial = await postAdminDownload([
      { account: 'tom', name: 'absent.png' },
      { account: 'tom', name: 'link.png' },
      { account: 'tom', name: 'secret.png' },
    ]);
    assert.equal(partial.status, 200);
    assert.equal(partial.headers.get('x-files-skipped'), '2');
    const partialZip = parseZipArchive(partial.bytes);
    assert.equal(partialZip.count, 1);
    assertZipEntry(partialZip.entries[0], 'tom/secret.png', Buffer.from('TOM-SECRET'));
    assert.ok(fs.existsSync(outside), 'cible du symlink intacte');

    // Plafond total 100 Mio : 413 JSON avant tout octet.
    const bigPath = path.join(tomDir, 'big.png');
    fs.writeFileSync(bigPath, '');
    fs.truncateSync(bigPath, 100 * 1024 * 1024 + 1);
    const tooBig = await postAdminDownload([{ account: 'tom', name: 'big.png' }]);
    assert.equal(tooBig.status, 413);
    assert.deepEqual(tooBig.data, {
      ok: false,
      error: 'Sélection trop volumineuse (max 100 Mo).',
    });
    assert.equal(tooBig.headers.get('x-files-skipped'), '0', 'en-tete present sur le 413');
    const tooBigMixed = await postAdminDownload([
      { account: 'tom', name: 'absent.png' },
      { account: 'tom', name: 'big.png' },
    ]);
    assert.equal(tooBigMixed.status, 413);
    assert.equal(tooBigMixed.headers.get('x-files-skipped'), '1', 'comptage conserve sur le 413');
    fs.rmSync(bigPath);

    // Aucun evenement auth.log ajoute.
    assert.equal(readLog(harness), logBefore, 'aucun evenement auth.log ajoute');
  } finally {
    await harness.close();
  }
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(fn, message, timeoutMs = 4000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last) return last;
    await sleep(25);
  }
  assert.fail(`${message} (dernier resultat : ${JSON.stringify(last)})`);
}

async function waitForFdBase(expected, label, timeoutMs = 4000) {
  const start = Date.now();
  let count = selfFdCount();
  while (count !== expected && Date.now() - start < timeoutMs) {
    await sleep(25);
    count = selfFdCount();
  }
  assert.equal(count, expected, `${label} : ${count} descripteurs au lieu de ${expected}`);
}

test('telechargement selection 0.25.0 : preflight sans descripteur conserve, O(1) dans le flux, aucun fd residuel', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(leaDir, { recursive: true });
    const names = [];
    for (let i = 0; i < 12; i += 1) {
      const name = `f${i}.png`;
      names.push(name);
      fs.writeFileSync(path.join(leaDir, name), Buffer.alloc(4096, 0x41 + i));
    }
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const csrf = await pageCsrf(lea);
    const adminCsrf = extractCsrf((await admin.get('/admin')).text);

    // Prealable : stabiliser les sockets keep-alive avant la mesure de base.
    assert.equal((await lea.get('/api/me/files')).status, 200);
    assert.equal((await admin.get('/api/admin/files/lea')).status, 200);
    const baseFds = selfFdCount();

    const watch = installFdWatch([harness.atelierRoot]);
    let member;
    let adminRes;
    try {
      member = await lea.post('/api/me/files/download', { json: { names }, csrf });
      assert.equal(member.status, 200);
      assert.equal(member.headers.get('content-length'), null, 'pas de Content-Length');
      assert.equal(member.headers.get('transfer-encoding'), 'chunked', 'flux chunked');
      const memberZip = parseZipArchive(member.bytes);
      assert.equal(memberZip.count, names.length);
      assert.equal(
        watch.maxActive <= 2,
        true,
        `au plus deux descripteurs a la fois (vu ${watch.maxActive})`,
      );
      assert.equal(watch.activeCount, 0, 'aucun descripteur ouvert entre deux requetes');
      adminRes = await admin.post('/api/admin/files/download', {
        json: { items: names.map((name) => ({ account: 'lea', name })) },
        csrf: adminCsrf,
      });
      assert.equal(adminRes.status, 200);
      assert.equal(adminRes.headers.get('content-length'), null, 'pas de Content-Length admin');
      assert.equal(adminRes.headers.get('transfer-encoding'), 'chunked', 'flux chunked admin');
      const adminZip = parseZipArchive(adminRes.bytes);
      assert.equal(adminZip.count, names.length);
      // Laisse passer les evenements 'close' des flux avant de conclure.
      const until = Date.now();
      while (watch.activeCount !== 0 && Date.now() - until < 1000) await sleep(10);
    } finally {
      watch.restore();
    }
    // Plancher large : chaque openAccountFile trace 3 ouvertures (racine, dossier,
    // fichier), d'ou plus d'un passage par entree (preflight puis lecture) sur les deux requetes ; O(1) et absence de fuite = maxActive <= 2, activeCount === 0 et retour de /proc/self/fd a la base.
    assert.ok(
      watch.opens >= names.length * 4,
      `relecture juste a temps (${watch.opens} ouvertures tracees)`,
    );
    assert.ok(watch.maxActive <= 2, `O(1) descripteurs (max ${watch.maxActive})`);
    assert.equal(watch.activeCount, 0, 'tous les descripteurs traces sont fermes');

    // Retour au niveau de base des descripteurs du processus.
    await waitForFdBase(baseFds, 'apres telechargement ZIP membre et admin');
  } finally {
    await harness.close();
  }
});

test('telechargement selection 0.25.0 : coupure client en cours d archive et 1 ZIP simultane par compte', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(leaDir, { recursive: true });
    const petit = Buffer.from('PETIT');
    fs.writeFileSync(path.join(leaDir, 'petit.png'), petit);
    // Plusieurs Mio : le serveur est bloque en back-pressure des que le client
    // suspend la lecture, donc le creneau de telechargement reste tenu.
    const gros = Buffer.alloc(16 * 1024 * 1024, 0x62);
    fs.writeFileSync(path.join(leaDir, 'gros.png'), gros);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const csrf = await pageCsrf(lea);
    assert.equal((await lea.get('/api/me/files')).status, 200);
    const baseFds = selfFdCount();

    // 1 ZIP simultane par compte.
    const first = rawJsonPost(
      harness.baseUrl,
      lea,
      csrf,
      '/api/me/files/download',
      { names: ['gros.png'] },
      { pause: true },
    );
    const firstRes = await first.response;
    firstRes.on('error', () => {});
    assert.equal(firstRes.statusCode, 200);
    assert.equal(firstRes.headers['content-length'], undefined);
    assert.equal(firstRes.headers['transfer-encoding'], 'chunked');
    const busy = await lea.post('/api/me/files/download', { json: { names: ['petit.png'] }, csrf });
    assert.equal(busy.status, 429, 'second telechargement refuse pendant le premier');
    assert.deepEqual(busy.data, {
      ok: false,
      error: "Un autre téléchargement d'archive est déjà en cours. Réessayez dans un instant.",
    });

    // Coupure du client apres les premiers octets de l archive.
    let abortedBytes = 0;
    const aborted = new Promise((resolve) => {
      firstRes.once('data', (chunk) => {
        abortedBytes = chunk.length;
        firstRes.destroy();
        first.req.destroy();
        resolve();
      });
    });
    firstRes.resume();
    await aborted;
    assert.ok(abortedBytes > 0, 'des octets avaient ete recus avant la coupure');

    // Le serveur repond encore et le creneau est libere.
    const resumed = await waitUntil(async () => {
      const res = await lea.post('/api/me/files/download', {
        json: { names: ['petit.png'] },
        csrf,
      });
      return res.status === 200 ? res : null;
    }, 'creneau libere apres coupure client');
    const resumedZip = parseZipArchive(resumed.bytes);
    assert.equal(resumedZip.count, 1);
    assertZipEntry(resumedZip.entries[0], 'petit.png', petit);
    const list = await lea.get('/api/me/files');
    assert.equal(list.status, 200, 'le serveur repond encore apres la coupure');

    // Aucun descripteur residuel apres la coupure.
    await waitForFdBase(baseFds, 'apres coupure client en cours d archive');
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 10. PWA : manifest, service worker public et icones reelles
// ---------------------------------------------------------------------------

test('PWA : manifest, service worker et icones publics sans session', async () => {
  const harness = await startPortal();
  try {
    const anon = makeClient(harness.baseUrl);

    const manifestRes = await anon.get('/manifest.webmanifest');
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type'), /^application\/manifest\+json/);
    assert.equal(manifestRes.headers.get('x-content-type-options'), 'nosniff');
    const manifest = JSON.parse(manifestRes.text);
    assert.equal(manifest.name, 'Atelier Famille');
    assert.equal(manifest.short_name, 'Atelier');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.lang, 'fr');
    assert.match(manifest.background_color, /^#[0-9a-fA-F]{6}$/);
    assert.match(manifest.theme_color, /^#[0-9a-fA-F]{6}$/);
    const sizes = new Set(manifest.icons.map((icon) => icon.sizes));
    assert.ok(sizes.has('192x192'));
    assert.ok(sizes.has('512x512'));
    for (const icon of manifest.icons) {
      assert.equal(icon.type, 'image/png');
      assert.match(icon.src, /^\/static\/icon-/);
      assert.ok(icon.purpose === 'any' || icon.purpose === 'maskable');
    }
    assert.ok(manifest.icons.some((icon) => icon.purpose === 'any'));
    assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'));

    for (const size of [192, 512]) {
      for (const prefix of ['icon', 'icon-maskable']) {
        const res = await anon.get(`/static/${prefix}-${size}.png`);
        assert.equal(res.status, 200, `${prefix}-${size}.png`);
        assert.equal(res.headers.get('content-type'), 'image/png');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.equal(res.bytes.readUInt32BE(16), size);
        assert.equal(res.bytes.readUInt32BE(20), size);
      }
    }

    for (const font of ['inter-variable', 'jetbrains-mono-regular', 'jetbrains-mono-bold']) {
      const res = await anon.get(`/static/fonts/${font}.woff2`);
      assert.equal(res.status, 200, `${font}.woff2`);
      assert.equal(res.headers.get('content-type'), 'font/woff2');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('content-security-policy'), CSP);
      assert.equal(res.bytes.subarray(0, 4).toString('latin1'), 'wOF2');
    }

    const sw = await anon.get('/sw.js');
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get('content-type'), /^application\/javascript/);
    assert.equal(sw.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(sw.text.includes('/static/app.css'));
    assert.ok(sw.text.includes('/static/theme.js'));
    assert.ok(sw.text.includes('/static/app.js'));
    assert.ok(sw.text.includes('/static/icon-192.png'));
    assert.ok(sw.text.includes('/static/icon-512.png'));
    assert.ok(sw.text.includes('/static/fonts/inter-variable.woff2'));
    assert.ok(sw.text.includes('/static/fonts/jetbrains-mono-regular.woff2'));
    assert.ok(sw.text.includes('/static/fonts/jetbrains-mono-bold.woff2'));
    assert.ok(!sw.text.includes('/api/'));

    // Comportement du service worker : install/activate, network-first sur
    // app.js/app.css/pwa.js, cache-first sur les icones, aucun cache API ni
    // navigation. Les ressources statiques sont les seules interceptees.
    const cacheNameMatch = sw.text.match(/const CACHE_NAME = '([^']+)'/);
    assert.ok(cacheNameMatch, 'CACHE_NAME present dans sw.js');
    const cacheName = cacheNameMatch[1];
    const listeners = {};
    const cacheStore = new Map();
    const deletedCaches = [];
    const addAllCalls = [];
    let addAllShouldFail = false;
    let offline = false;
    let forceNotOk = false;
    let putShouldFail = false;
    let skipWaitingCalled = 0;
    let claimCalled = 0;
    const makeResponse = (body, opts = {}) => ({
      ok: opts.ok !== false,
      type: opts.type || 'basic',
      body,
      clone() {
        return makeResponse(body, opts);
      },
    });
    const cacheObj = {
      async addAll(list) {
        addAllCalls.push([...list]);
        if (addAllShouldFail) throw new Error('asset manquant');
        for (const item of list) {
          cacheStore.set(`http://portal.test${item}`, makeResponse(`cached:${item}`));
        }
      },
      async put(req, res) {
        if (putShouldFail) throw new Error('cache plein');
        const key = typeof req === 'string' ? req : req.url;
        cacheStore.set(key, res);
      },
    };
    const cachesFake = {
      async open() {
        return cacheObj;
      },
      async keys() {
        return ['atelier-static-v1', cacheName];
      },
      async delete(name) {
        deletedCaches.push(name);
        return true;
      },
      async match(req) {
        const key = typeof req === 'string' ? req : req.url;
        return cacheStore.get(key);
      },
    };
    const fetched = [];
    let networkPayload = 'network';
    let networkVersion = 0;
    const fetchFake = async (req) => {
      const key = typeof req === 'string' ? req : req.url;
      fetched.push(key);
      if (offline) throw new Error('offline');
      if (forceNotOk) {
        return makeResponse('network-500', { ok: false, type: 'basic' });
      }
      networkVersion += 1;
      return makeResponse(`${networkPayload}-${networkVersion}`);
    };
    const selfFake = {
      location: { origin: 'http://portal.test' },
      clients: {
        async claim() {
          claimCalled += 1;
        },
      },
      async skipWaiting() {
        skipWaitingCalled += 1;
      },
      addEventListener(type, fn) {
        if (!listeners[type]) listeners[type] = [];
        listeners[type].push(fn);
      },
    };
    const context = vm.createContext({
      self: selfFake,
      caches: cachesFake,
      fetch: fetchFake,
      URL,
      Set,
      Promise,
    });
    vm.runInContext(sw.text, context, { filename: 'sw.js' });
    assert.equal(listeners.install.length, 1);
    assert.equal(listeners.activate.length, 1);
    assert.equal(listeners.fetch.length, 1);

    const runWaitUntil = async (type) => {
      let waited = null;
      listeners[type][0]({
        waitUntil(promise) {
          waited = promise;
        },
      });
      assert.ok(waited, `waitUntil present pour ${type}`);
      await waited;
    };

    // install : addAll rejette si un asset manque, puis liste exacte attendue.
    addAllShouldFail = true;
    await assert.rejects(() => runWaitUntil('install'), /asset manquant/);
    addAllShouldFail = false;
    await runWaitUntil('install');
    assert.equal(addAllCalls.length, 2);
    assert.deepEqual(addAllCalls[1], [
      '/static/app.css',
      '/static/theme.js',
      '/static/markdown.js',
      '/static/app.js',
      '/static/pwa.js',
      '/static/icon-192.png',
      '/static/icon-512.png',
      '/static/icon-maskable-192.png',
      '/static/icon-maskable-512.png',
      '/static/fonts/inter-variable.woff2',
      '/static/fonts/jetbrains-mono-regular.woff2',
      '/static/fonts/jetbrains-mono-bold.woff2',
    ]);
    assert.equal(skipWaitingCalled, 1);

    // activate : purge les anciens caches, garde le courant, clients.claim.
    await runWaitUntil('activate');
    assert.deepEqual(deletedCaches, ['atelier-static-v1']);
    assert.equal(claimCalled, 1);

    const fetchHandler = listeners.fetch[0];
    const dispatch = async (url, method = 'GET') => {
      let responded = null;
      let result = null;
      const waited = [];
      fetchHandler({
        request: { url, method },
        respondWith(promise) {
          responded = promise;
        },
        waitUntil(promise) {
          waited.push(promise);
        },
      });
      if (responded) result = await responded;
      await Promise.all(waited);
      return { intercepted: responded !== null, result };
    };

    for (const [url, method] of [
      ['http://portal.test/api/me/state', 'GET'],
      ['http://portal.test/api/admin/files/lea', 'GET'],
      ['http://portal.test/app', 'GET'],
      ['http://portal.test/login', 'GET'],
      ['http://portal.test/', 'GET'],
      ['http://portal.test/static/app.js', 'POST'],
      ['https://evil.example/static/app.js', 'GET'],
    ]) {
      const before = fetched.length;
      const outcome = await dispatch(url, method);
      assert.equal(outcome.intercepted, false, `SW ne doit pas intercepter ${method} ${url}`);
      assert.equal(fetched.length, before);
    }

    // app.js network-first : la reponse reseau recente est servie et remplace
    // l'ancienne en cache ; hors ligne le cache (derniere connue) est servi.
    cacheStore.set('http://portal.test/static/app.js', makeResponse('ancienne'));
    networkPayload = 'app';
    const firstApp = await dispatch('http://portal.test/static/app.js');
    assert.equal(firstApp.intercepted, true);
    assert.match(firstApp.result.body, /^app-\d+$/);
    assert.equal(
      cacheStore.get('http://portal.test/static/app.js').body,
      firstApp.result.body,
    );
    const secondApp = await dispatch('http://portal.test/static/app.js');
    assert.equal(secondApp.intercepted, true);
    assert.notEqual(secondApp.result.body, firstApp.result.body, 'reponse reseau plus recente servie');
    assert.equal(
      cacheStore.get('http://portal.test/static/app.js').body,
      secondApp.result.body,
    );
    offline = true;
    const offlineApp = await dispatch('http://portal.test/static/app.js');
    assert.equal(offlineApp.intercepted, true);
    assert.equal(offlineApp.result.body, secondApp.result.body, 'repli sur le cache hors ligne');
    offline = false;

    // Echec de cache.put : la reponse reseau fraiche est quand meme servie et
    // waitUntil ne rejette pas ; le cache reste inchange.
    putShouldFail = true;
    networkPayload = 'fresh';
    const freshApp = await dispatch('http://portal.test/static/app.js');
    putShouldFail = false;
    assert.equal(freshApp.intercepted, true);
    assert.match(freshApp.result.body, /^fresh-\d+$/);
    assert.equal(
      cacheStore.get('http://portal.test/static/app.js').body,
      secondApp.result.body,
    );

    // Reponse non-ok (500) : renvoyee telle quelle, sans repli cache ni mise en
    // cache (le cache deja present n'est pas servi a la place).
    forceNotOk = true;
    const cachedBeforeNotOk = cacheStore.get('http://portal.test/static/app.js');
    const notOkApp = await dispatch('http://portal.test/static/app.js');
    forceNotOk = false;
    assert.equal(notOkApp.intercepted, true);
    assert.equal(notOkApp.result.ok, false);
    assert.equal(notOkApp.result.body, 'network-500');
    assert.equal(cacheStore.get('http://portal.test/static/app.js'), cachedBeforeNotOk);

    // app.css, theme.js et pwa.js aussi network-first et mis en cache.
    for (const [asset, label] of [
      ['/static/app.css', 'css'],
      ['/static/theme.js', 'theme'],
      ['/static/pwa.js', 'pwa'],
    ]) {
      networkPayload = label;
      const res = await dispatch(`http://portal.test${asset}`);
      assert.equal(res.intercepted, true);
      assert.match(res.result.body, new RegExp(`^${label}-\\d+$`));
      assert.equal(cacheStore.get(`http://portal.test${asset}`).body, res.result.body);
    }

    // Icones cache-first : servie depuis le cache pre-rempli par install.
    const beforeIcon = fetched.length;
    const iconRes = await dispatch('http://portal.test/static/icon-192.png');
    assert.equal(iconRes.intercepted, true);
    assert.equal(fetched.length, beforeIcon, 'icone servie depuis le cache');
    assert.equal(iconRes.result.body, 'cached:/static/icon-192.png');
    assert.ok(!cacheStore.has('http://portal.test/api/me/state'));

    // Pages HTML : manifest + theme-color + pwa.js (enregistrement) partout.
    const loginPage = await anon.get('/login');
    assert.equal(loginPage.status, 200);
    assert.match(loginPage.text, /<link rel="manifest" href="\/manifest.webmanifest">/);
    assert.match(loginPage.text, /<meta name="theme-color" content="#2563eb">/);
    assert.ok(loginPage.text.includes('<script src="/static/pwa.js" defer></script>'));
    // Pages non connectees : menu Theme present, theme.js avant app.css, pas d'inline.
    assert.match(loginPage.text, /<header class="bar">[\s\S]*?data-theme-option="dark"/);
    assert.ok(loginPage.text.includes('data-accent-option="violet"'));
    assert.ok(
      loginPage.text.indexOf('<script src="/static/theme.js"></script>') <
        loginPage.text.indexOf('<link rel="stylesheet" href="/static/app.css">'),
      'theme.js avant app.css sur /login',
    );
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(loginPage.text), 'aucun script inline sur /login');
    const pwaJs = await anon.get('/static/pwa.js');
    assert.equal(pwaJs.status, 200);
    assert.match(pwaJs.headers.get('content-type'), /javascript/);
    assert.ok(pwaJs.text.includes("navigator.serviceWorker.register('/sw.js'"));
    assert.ok(pwaJs.text.includes('window.isSecureContext'));

    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    for (const pagePath of ['/app', '/app/files', '/admin', '/admin/files']) {
      const res = await admin.get(pagePath);
      assert.equal(res.status, 200, pagePath);
      assert.match(res.text, /<link rel="manifest" href="\/manifest.webmanifest">/, pagePath);
      assert.ok(
        res.text.includes('<script src="/static/pwa.js" defer></script>'),
        `${pagePath} inclut pwa.js`,
      );
    }
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// En-tetes des appels sortants vers l'API OpenCode
// ---------------------------------------------------------------------------

test('OpenCode API : Accept JSON et Basic sur tous les appels du portail', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    const created = await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea');
    assert.equal(created.status, 303, 'creation membre doit rediriger');

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    // Cree la session OpenCode, envoie prompt + wait, lit les messages.
    const sent = await sendMessage(lea, 'bonjour');
    assert.equal(sent.status, 202, 'envoi message doit repondre 202');
    await waitForState(lea);

    // Nouvelle session : declenche le DELETE de la session OpenCode.
    const appPage = await lea.get('/app');
    assert.equal(appPage.status, 200);
    const csrf = extractCsrf(appPage.text);
    const reset = await lea.post('/api/me/new-session', { json: {}, csrf });
    assert.equal(reset.status, 200, 'nouvelle session doit repondre 200');
    await waitForCondition(async () =>
      harness.fake.requests.some((r) => r.method === 'DELETE'),
    );

    const methods = new Set(harness.fake.requests.map((r) => r.method));
    assert.ok(harness.fake.requests.some((r) => r.method === 'POST' && r.path === '/api/session'));
    assert.ok(harness.fake.requests.some((r) => r.method === 'POST' && /\/prompt$/.test(r.path)));
    assert.ok(harness.fake.requests.some((r) => r.method === 'POST' && /\/wait$/.test(r.path)));
    assert.ok(harness.fake.requests.some((r) => r.method === 'GET' && /\/message$/.test(r.path)));
    assert.ok(methods.has('DELETE'), 'DELETE de session attendu');

    const expectedAuth =
      'Basic ' + Buffer.from(`opencode:${FAKE_PASSWORD}`).toString('base64');
    assert.ok(harness.fake.requests.length > 0, 'aucun appel OpenCode observe');
    for (const call of harness.fake.requests) {
      assert.equal(
        call.authorization,
        expectedAuth,
        `${call.method} ${call.path} : Basic opencode attendu`,
      );
      assert.equal(
        call.accept,
        'application/json',
        `${call.method} ${call.path} : Accept: application/json attendu`,
      );
    }
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 11. Discussions multiples par compte (fils, migration, isolation, admin)
// ---------------------------------------------------------------------------

test('discussions : migration de la session OpenCode existante en premier fil', async () => {
  const legacyPassword = 'lea-password-12345';
  const harness = await startPortal({
    seed({ dataDir }) {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dataDir, 0o700);
      const ts = new Date(TEST_TIME).toISOString();
      const account = {
        username: 'lea',
        displayName: 'Lea',
        role: 'member',
        active: true,
        password: scryptRecord(legacyPassword),
        totp: null,
        backupCodes: [],
        sessionEpoch: 1,
        opencodeSessionId: 'ses_legacy_1',
        createdAt: ts,
        updatedAt: ts,
      };
      fs.writeFileSync(
        path.join(dataDir, 'accounts.json'),
        JSON.stringify({ version: 1, accounts: { lea: account } }, null, 2) + '\n',
        { mode: 0o600 },
      );
      fs.chmodSync(path.join(dataDir, 'accounts.json'), 0o600);
    },
  });
  let secondPortal = null;
  try {
    const lea = makeClient(harness.baseUrl);
    const leaEnroll = await loginAndEnroll(lea, 'lea', legacyPassword, harness.clock.time);

    const threads = await lea.get('/api/me/threads');
    assert.equal(threads.status, 200);
    assert.equal(threads.data.threads.length, 1, 'session existante migree en premier fil');
    const thread = threads.data.threads[0];
    assert.equal(thread.title, 'Discussion');
    assert.ok(thread.id && thread.id !== 'ses_legacy_1');
    assert.ok(!threads.text.includes('ses_legacy_1'), 'id OpenCode jamais expose');
    assert.ok(!/opencodeSessionId/.test(threads.text), 'mapping OpenCode non expose');

    const stored = readAccounts(harness).accounts.lea;
    assert.equal(stored.threads.length, 1);
    assert.equal(stored.threads[0].opencodeSessionId, 'ses_legacy_1');
    assert.equal(stored.threads[0].title, 'Discussion');
    assert.equal(fs.statSync(path.join(harness.dataDir, 'accounts.json')).mode & 0o777, 0o600);

    harness.fake.messageData = [];
    const sent = await sendThreadMessage(lea, thread.id, 'Bonjour apres migration');
    assert.equal(sent.status, 202);
    await waitForThreadState(lea, thread.id);
    const createCalls = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === '/api/session',
    );
    assert.equal(createCalls.length, 0, 'session existante reutilisee sans recreation');
    const promptCalls = harness.fake.requests.filter(
      (r) => r.method === 'POST' && /\/prompt$/.test(r.path),
    );
    assert.equal(promptCalls.length, 1);
    assert.equal(promptCalls[0].path, '/api/session/ses_legacy_1/prompt');
    assert.equal(readAccounts(harness).accounts.lea.threads[0].title, 'Discussion');
    assert.ok(!readLog(harness).includes('ses_legacy_1'), 'id OpenCode jamais journalise');

    // Deuxieme demarrage sur le meme dataDir : pas de duplication ni de perte.
    await harness.portal.stop();
    secondPortal = createPortal({
      dataDir: harness.dataDir,
      opencodeBase: harness.fake.url,
      opencodePassword: FAKE_PASSWORD,
      adminPassword: ADMIN_PASSWORD,
      port: 0,
      host: '127.0.0.1',
      secureCookies: true,
      now: () => harness.clock.time,
      atelierRoot: harness.atelierRoot,
      busyDelayMs: 5,
      busyRetries: 1,
      taskTimeoutMs: 5000,
    });
    const info2 = await secondPortal.start();
    const base2 = `http://127.0.0.1:${info2.port}`;
    harness.clock.time += 30_000;
    const lea2 = makeClient(base2);
    const relogin = await loginWithTotp(lea2, 'lea', legacyPassword, harness.clock.time, {
      secret: leaEnroll.secret,
    });
    assert.equal(relogin.res.status, 303);

    const threads2 = await lea2.get('/api/me/threads');
    assert.equal(threads2.status, 200);
    assert.equal(threads2.data.threads.length, 1, 'aucune duplication au redemarrage');
    assert.equal(threads2.data.threads[0].id, thread.id, 'meme id de fil');
    assert.ok(!threads2.text.includes('ses_legacy_1'));
    const stored2 = readAccounts(harness).accounts.lea;
    assert.equal(stored2.threads.length, 1);
    assert.equal(stored2.threads[0].opencodeSessionId, 'ses_legacy_1', 'meme session conservee');

    assert.equal((await sendThreadMessage(lea2, thread.id, 'Apres redemarrage')).status, 202);
    await waitForThreadState(lea2, thread.id);
    const createCalls2 = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === '/api/session',
    );
    assert.equal(createCalls2.length, 0, 'toujours aucune session recreee');
    const promptCalls2 = harness.fake.requests.filter(
      (r) => r.method === 'POST' && /\/prompt$/.test(r.path),
    );
    assert.equal(promptCalls2.length, 2);
    assert.ok(promptCalls2.every((r) => r.path === '/api/session/ses_legacy_1/prompt'));
    assert.ok(!readLog(harness).includes('ses_legacy_1'), 'auth.log sans id OpenCode');
    assert.ok(!/ses_test_/.test(readLog(harness)), 'auth.log sans id OpenCode');
  } finally {
    if (secondPortal) await secondPortal.stop();
    await harness.close();
  }
});

test('discussions : creer, lister, envoyer, supprimer, plafond et CSRF/Origin', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    // Aucune session OpenCode creee a la connexion : creation paresseuse.
    const initial = await lea.get('/api/me/threads');
    assert.equal(initial.status, 200);
    assert.deepEqual(initial.data.threads, []);
    assert.equal(
      harness.fake.requests.filter((r) => r.method === 'POST' && r.path === '/api/session').length,
      0,
    );

    // Auth requise sur les routes de fils.
    const anon = makeClient(harness.baseUrl);
    assert.equal((await anon.get('/api/me/threads')).status, 401);
    assert.equal((await anon.post('/api/me/threads', { json: {} })).status, 401);
    assert.equal((await anon.get('/api/me/threads/abcdefgh/state')).status, 401);
    assert.equal((await anon.post('/api/me/threads/abcdefgh/messages', { json: { text: 'x' } })).status, 401);
    assert.equal((await anon.request('/api/me/threads/abcdefgh', { method: 'DELETE' })).status, 401);

    // CSRF / Origin refuses sur POST /api/me/threads, sans creer de session.
    assert.equal((await createThread(lea, { csrf: 'mauvais' })).status, 403);
    assert.equal((await createThread(lea, { csrf: null })).status, 403);
    assert.equal((await createThread(lea, { origin: 'https://evil.example' })).status, 403);
    assert.equal(
      harness.fake.requests.filter((r) => r.method === 'POST' && r.path === '/api/session').length,
      0,
    );

    // Creation : agent atelier et dossier imposes par le serveur, champs client ignores.
    const created = await createThread(lea, {
      json: { opencodeSessionId: 'evil', agent: 'evil', directory: '/etc', location: { directory: '/etc' } },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.ok, true);
    const thread = created.data.thread;
    assert.ok(thread && typeof thread.id === 'string' && thread.id.length >= 8);
    assert.equal(thread.title, 'Nouvelle discussion');
    assert.ok(!created.text.includes('ses_test_'), 'id OpenCode absent de la reponse');
    assert.ok(!/opencodeSessionId/.test(created.text));
    const createCall = harness.fake.requests.find(
      (r) => r.method === 'POST' && r.path === '/api/session',
    );
    assert.deepEqual(createCall.body, {
      agent: 'atelier',
      location: { directory: fs.realpathSync(path.join(harness.atelierRoot, 'lea')) },
    });
    assert.equal(fs.statSync(path.join(harness.atelierRoot, 'lea')).mode & 0o777, 0o700);

    const listed = await lea.get('/api/me/threads');
    assert.equal(listed.status, 200);
    assert.equal(listed.data.threads.length, 1);
    assert.equal(listed.data.threads[0].id, thread.id);
    assert.ok(!listed.text.includes('ses_test_'));
    assert.ok(!/opencodeSessionId/.test(listed.text));

    // CSRF/Origin/validation sur l'envoi dans un fil.
    assert.equal((await sendThreadMessage(lea, thread.id, 'test', { csrf: 'mauvais' })).status, 403);
    assert.equal(
      (await sendThreadMessage(lea, thread.id, 'test', { origin: 'https://evil.example' })).status,
      403,
    );
    assert.equal((await sendThreadMessage(lea, thread.id, '   ')).status, 400);
    assert.equal((await sendThreadMessage(lea, thread.id, 'x'.repeat(4001))).status, 400);
    assert.equal(
      harness.fake.requests.filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path)).length,
      0,
    );

    // Envoi : le titre derive du premier message.
    harness.fake.messageData = [];
    const text = '   Bonjour   atelier\nsur deux lignes   ';
    const sent = await sendThreadMessage(lea, thread.id, text);
    assert.equal(sent.status, 202);
    assert.equal(sent.data.busy, true);
    const done = await waitForThreadState(lea, thread.id);
    assert.equal(done.messages[0].role, 'user');
    assert.equal(done.messages[0].text, text);
    const promptCall = harness.fake.requests.find(
      (r) => r.method === 'POST' && r.path.endsWith('/prompt'),
    );
    assert.deepEqual(promptCall.body, { text });
    assert.equal(promptCall.path, '/api/session/ses_test_1/prompt');
    const titled = await lea.get('/api/me/threads');
    assert.equal(titled.data.threads[0].title, 'Bonjour atelier sur deux lignes');

    // Suppression : CSRF/Origin requis.
    assert.equal((await deleteThread(lea, thread.id, { csrf: 'mauvais' })).status, 403);
    assert.equal((await deleteThread(lea, thread.id, { csrf: null })).status, 403);
    assert.equal(
      (await deleteThread(lea, thread.id, { origin: 'https://evil.example' })).status,
      403,
    );
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 1);

    // Suppression reelle : masquage dans hiddenThreads, aucun DELETE OpenCode.
    const deleted = await deleteThread(lea, thread.id);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.data.ok, true);
    assert.ok(
      !harness.fake.requests.some(
        (r) => r.method === 'DELETE' && String(r.path).startsWith('/api/session/'),
      ),
      'aucun DELETE de session OpenCode lors du masquage',
    );
    assert.deepEqual((await lea.get('/api/me/threads')).data.threads, []);
    assert.equal((await getThreadState(lea, thread.id)).status, 404);
    assert.equal((await deleteThread(lea, thread.id)).status, 404, 'fil masque inaccessible');
    const hiddenUnit = readAccounts(harness).accounts.lea.hiddenThreads;
    assert.equal(Array.isArray(hiddenUnit), true);
    assert.equal(hiddenUnit.length, 1);
    assert.equal(hiddenUnit[0].id, thread.id);
    assert.equal(hiddenUnit[0].opencodeSessionId, 'ses_test_1');
    assert.equal(typeof hiddenUnit[0].title, 'string');
    assert.equal(typeof hiddenUnit[0].createdAt, 'string');
    assert.equal(typeof hiddenUnit[0].lastAt, 'string');
    assert.equal(typeof hiddenUnit[0].hiddenAt, 'string');
    assert.ok(!Number.isNaN(Date.parse(hiddenUnit[0].hiddenAt)), 'hiddenAt ISO');
    assert.ok(!readAccounts(harness).accounts.lea.threads.some((t) => t.id === thread.id));

    // Plafond de 40 fils par compte (ADR-0105) ; la suppression libere une place.
    const createdIds = [];
    for (let i = 0; i < 40; i += 1) {
      const res = await createThread(lea);
      assert.equal(res.status, 201, `creation fil ${i + 1}`);
      createdIds.push(res.data.thread.id);
    }
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 40);
    const beforeCap = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === '/api/session',
    ).length;
    const overCap = await createThread(lea);
    assert.equal(overCap.status, 409);
    assert.match(overCap.data.error, /Limite de 40 discussions/);
    assert.equal(
      harness.fake.requests.filter((r) => r.method === 'POST' && r.path === '/api/session').length,
      beforeCap,
      'aucune session OpenCode creee au-dela du plafond',
    );
    assert.equal((await deleteThread(lea, createdIds[0])).status, 200);
    assert.ok(
      readAccounts(harness).accounts.lea.hiddenThreads.some((t) => t.id === createdIds[0]),
      'fil masque libere une place visible',
    );
    assert.equal((await createThread(lea)).status, 201);
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 40);
  } finally {
    await harness.close();
  }
});

test('discussions : titres derives (60 max), echappes dans /app et /admin, app.js sans innerHTML', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];

    const hostile = '  <img src=x onerror=alert(1)>  ';
    const first = await createThread(lea);
    const firstId = first.data.thread.id;
    assert.equal((await sendThreadMessage(lea, firstId, hostile)).status, 202);
    await waitForThreadState(lea, firstId);
    let list = await lea.get('/api/me/threads');
    let t = list.data.threads.find((item) => item.id === firstId);
    assert.equal(t.title, '<img src=x onerror=alert(1)>');

    const appPage = await lea.get(`/app?thread=${encodeURIComponent(firstId)}`);
    assert.equal(appPage.status, 200);
    assert.ok(appPage.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!appPage.text.includes('<img src=x onerror=alert(1)>'));
    const adminList = await admin.get('/admin/sessions/lea');
    assert.equal(adminList.status, 200);
    assert.ok(adminList.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!adminList.text.includes('<img src=x onerror=alert(1)>'));
    const adminDetail = await admin.get(`/admin/sessions/lea/${firstId}`);
    assert.equal(adminDetail.status, 200);
    assert.ok(adminDetail.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!adminDetail.text.includes('<img src=x onerror=alert(1)>'));

    const second = await createThread(lea);
    const secondId = second.data.thread.id;
    const longText = `  ${'a'.repeat(100)}\n`;
    assert.equal((await sendThreadMessage(lea, secondId, longText)).status, 202);
    await waitForThreadState(lea, secondId);
    list = await lea.get('/api/me/threads');
    t = list.data.threads.find((item) => item.id === secondId);
    assert.equal(t.title, `${'a'.repeat(59)}…`);
    assert.equal(Array.from(t.title).length, 60);
    assert.equal((await sendThreadMessage(lea, secondId, 'Autre sujet')).status, 202);
    await waitForThreadState(lea, secondId);
    list = await lea.get('/api/me/threads');
    t = list.data.threads.find((item) => item.id === secondId);
    assert.equal(t.title, `${'a'.repeat(59)}…`, 'titre fixe apres le premier message');

    const js = await lea.get('/static/app.js');
    assert.equal(js.status, 200);
    assert.ok(!js.text.includes('innerHTML'), 'aucun innerHTML dans app.js');
    assert.ok(js.text.includes('textContent'));
    assert.ok(js.text.includes('Nouvelle discussion'));
  } finally {
    await harness.close();
  }
});

test('discussions : un seul tour actif par compte, 409 autre fil, suppression refusee pendant un tour', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    const threadA = (await createThread(lea)).data.thread;
    const threadB = (await createThread(lea)).data.thread;
    harness.fake.messageData = (sessionId) =>
      sessionId === 'ses_test_1'
        ? [
            { type: 'assistant', content: [{ type: 'text', text: 'Reponse A' }] },
            { type: 'user', content: [{ type: 'text', text: 'Question A' }] },
          ]
        : [
            { type: 'assistant', content: [{ type: 'text', text: 'Reponse B' }] },
            { type: 'user', content: [{ type: 'text', text: 'Question B' }] },
          ];

    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    const sendA = await sendThreadMessage(lea, threadA.id, 'Question A');
    assert.equal(sendA.status, 202);
    const stateA = await getThreadState(lea, threadA.id);
    assert.equal(stateA.status, 200);
    assert.equal(stateA.data.busy, true);
    assert.equal(stateA.data.accountBusy, true);
    const stateB = await getThreadState(lea, threadB.id);
    assert.equal(stateB.status, 200);
    assert.equal(stateB.data.busy, false);
    assert.equal(stateB.data.accountBusy, true);

    const sendB = await sendThreadMessage(lea, threadB.id, 'Question B');
    assert.equal(sendB.status, 409);
    assert.equal(sendB.data.error, 'Une réponse est déjà en cours dans une autre discussion.');
    const sendA2 = await sendThreadMessage(lea, threadA.id, 'Encore A');
    assert.equal(sendA2.status, 409);
    assert.match(sendA2.data.error, /travaille encore/);
    const deleteBusy = await deleteThread(lea, threadA.id);
    assert.equal(deleteBusy.status, 409);
    assert.match(deleteBusy.data.error, /déjà en cours/);

    // Creer un fil pendant un tour est autorise sans perturber le fil occupe.
    const createDuring = await createThread(lea);
    assert.equal(createDuring.status, 201);
    const threadC = createDuring.data.thread;
    const stateADuring = await getThreadState(lea, threadA.id);
    assert.equal(stateADuring.data.busy, true, 'fil occupe toujours actif apres creation');
    assert.equal(stateADuring.data.accountBusy, true);
    const stateCDuring = await getThreadState(lea, threadC.id);
    assert.equal(stateCDuring.data.busy, false);
    assert.equal(stateCDuring.data.accountBusy, true);

    // Supprimer un autre fil pendant un tour est autorise ; le tour occupe continue.
    const deleteOther = await deleteThread(lea, threadC.id);
    assert.equal(deleteOther.status, 200);
    assert.ok(
      !harness.fake.requests.some(
        (r) => r.method === 'DELETE' && String(r.path).startsWith('/api/session/'),
      ),
      'aucun DELETE de session pour un autre fil masque',
    );
    assert.ok(
      readAccounts(harness).accounts.lea.hiddenThreads.some((t) => t.id === threadC.id),
      'fil C masque dans hiddenThreads',
    );
    const stateAAfterOtherDelete = await getThreadState(lea, threadA.id);
    assert.equal(stateAAfterOtherDelete.data.busy, true, 'tour du fil occupe non perturbe');
    const threadsDuring = await lea.get('/api/me/threads');
    assert.ok(!threadsDuring.data.threads.some((t) => t.id === threadC.id));
    assert.ok(threadsDuring.data.threads.some((t) => t.id === threadA.id && t.busy === true));

    const promptPaths = harness.fake.requests
      .filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path))
      .map((r) => r.path);
    assert.deepEqual(promptPaths, ['/api/session/ses_test_1/prompt'], 'aucun prompt concurrent');

    releaseWait();
    harness.fake.waitGate = null;
    const doneA = await waitForThreadState(lea, threadA.id, undefined, 5000);
    assert.equal(doneA.busy, false);
    assert.equal(doneA.accountBusy, false);
    assert.equal(doneA.messages[1].text, 'Reponse A');

    const sendB2 = await sendThreadMessage(lea, threadB.id, 'Question B');
    assert.equal(sendB2.status, 202);
    const doneB = await waitForThreadState(lea, threadB.id, undefined, 5000);
    assert.equal(doneB.messages[1].text, 'Reponse B');
    const allPrompts = harness.fake.requests
      .filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path))
      .map((r) => r.path);
    assert.ok(allPrompts.includes('/api/session/ses_test_2/prompt'));
  } finally {
    await harness.close();
  }
});

test('discussions : 404 recree la session dans le bon fil et suppression retire le mapping', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = (sessionId) => [
      { type: 'assistant', content: [{ type: 'text', text: `Reponse ${sessionId}` }] },
      { type: 'user', content: [{ type: 'text', text: 'Question' }] },
    ];

    const threadA = (await createThread(lea)).data.thread;
    const threadB = (await createThread(lea)).data.thread;
    let stored = readAccounts(harness).accounts.lea;
    assert.equal(stored.threads.find((t) => t.id === threadA.id).opencodeSessionId, 'ses_test_1');
    assert.equal(stored.threads.find((t) => t.id === threadB.id).opencodeSessionId, 'ses_test_2');

    harness.fake.promptHandler = async (sessionId) => {
      if (sessionId === 'ses_test_1') return { status: 404, body: { error: 'gone' } };
      return null;
    };
    assert.equal((await sendThreadMessage(lea, threadA.id, 'Message A')).status, 202);
    const doneA = await waitForThreadState(lea, threadA.id);
    assert.equal(doneA.lastError, null);
    stored = readAccounts(harness).accounts.lea;
    assert.equal(stored.threads.find((t) => t.id === threadA.id).opencodeSessionId, 'ses_test_3');
    assert.equal(stored.threads.find((t) => t.id === threadB.id).opencodeSessionId, 'ses_test_2');
    const createdCalls = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === '/api/session',
    );
    assert.equal(createdCalls.length, 3, 'une seule session recreee pour le fil A');
    const promptsA = harness.fake.requests
      .filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path))
      .map((r) => r.path);
    assert.deepEqual(promptsA, [
      '/api/session/ses_test_1/prompt',
      '/api/session/ses_test_3/prompt',
    ]);

    harness.fake.promptHandler = null;
    assert.equal((await sendThreadMessage(lea, threadB.id, 'Message B')).status, 202);
    await waitForThreadState(lea, threadB.id);
    stored = readAccounts(harness).accounts.lea;
    assert.equal(stored.threads.find((t) => t.id === threadB.id).opencodeSessionId, 'ses_test_2');
    const promptsB = harness.fake.requests
      .filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path))
      .map((r) => r.path);
    assert.equal(promptsB[promptsB.length - 1], '/api/session/ses_test_2/prompt');

    // Masquage : la session OpenCode et son mapping masque sont conserves.
    assert.equal((await deleteThread(lea, threadA.id)).status, 200);
    assert.ok(
      !harness.fake.requests.some(
        (r) =>
          r.method === 'DELETE' &&
          (r.path === '/api/session/ses_test_3' || r.path === '/api/session/ses_test_2'),
      ),
      'aucun DELETE des sessions des fils masques',
    );
    stored = readAccounts(harness).accounts.lea;
    assert.equal(stored.threads.length, 1);
    assert.equal(stored.threads[0].id, threadB.id);
    assert.equal(stored.threads.find((t) => t.id === threadA.id), undefined);
    assert.equal(
      stored.hiddenThreads.find((t) => t.id === threadA.id).opencodeSessionId,
      'ses_test_3',
    );
    assert.equal((await getThreadState(lea, threadA.id)).status, 404);
    assert.equal((await deleteThread(lea, threadB.id)).status, 200);
    stored = readAccounts(harness).accounts.lea;
    assert.equal(
      stored.hiddenThreads.find((t) => t.id === threadB.id).opencodeSessionId,
      'ses_test_2',
    );
    const deletedSessionsAfter = harness.fake.requests
      .filter((r) => r.method === 'DELETE' && String(r.path).startsWith('/api/session/'))
      .map((r) => r.path);
    assert.deepEqual(
      deletedSessionsAfter,
      ['/api/session/ses_test_1'],
      'seule la session disparue (404) est supprimee ; aucun DELETE des fils masques',
    );
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 0);
  } finally {
    await harness.close();
  }
});

test('discussions : isolation entre membres, admin voit tout, jamais d id OpenCode', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const lea = makeClient(harness.baseUrl);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);

    const hostileAssistant = '<script>alert("xss")</script>';
    harness.fake.messageData = (sessionId) =>
      sessionId === 'ses_test_1'
        ? [
            { type: 'assistant', content: [{ type: 'text', text: hostileAssistant }] },
            { type: 'user', content: [{ type: 'text', text: 'Message de Lea' }] },
          ]
        : [
            { type: 'assistant', content: [{ type: 'text', text: 'Reponse Tom' }] },
            { type: 'user', content: [{ type: 'text', text: 'Message de Tom' }] },
          ];

    const leaThread = (await createThread(lea)).data.thread;
    const tomThread = (await createThread(tom)).data.thread;
    assert.equal((await sendThreadMessage(lea, leaThread.id, 'Message de Lea')).status, 202);
    await waitForThreadState(lea, leaThread.id);
    assert.equal((await sendThreadMessage(tom, tomThread.id, 'Message de Tom')).status, 202);
    await waitForThreadState(tom, tomThread.id);

    const leaList = await lea.get('/api/me/threads');
    assert.deepEqual(leaList.data.threads.map((t) => t.id), [leaThread.id]);
    assert.ok(!/ses_test_/.test(leaList.text));
    assert.ok(!/opencodeSessionId/.test(leaList.text));
    const tomList = await tom.get('/api/me/threads');
    assert.deepEqual(tomList.data.threads.map((t) => t.id), [tomThread.id]);
    assert.ok(!/ses_test_/.test(tomList.text));

    const tomReadsLea = await getThreadState(tom, leaThread.id);
    assert.equal(tomReadsLea.status, 404);
    assert.ok(!/ses_test_|Message de Lea/.test(tomReadsLea.text));
    const beforePrompts = harness.fake.requests.filter(
      (r) => r.method === 'POST' && /\/prompt$/.test(r.path),
    ).length;
    const tomWritesLea = await sendThreadMessage(tom, leaThread.id, 'Intrusion');
    assert.equal(tomWritesLea.status, 404);
    assert.equal(
      harness.fake.requests.filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path)).length,
      beforePrompts,
      'aucun prompt declenche sur le fil d autrui',
    );
    assert.equal((await deleteThread(tom, leaThread.id)).status, 404);
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 1);
    assert.equal((await getThreadState(tom, 'ses_test_1')).status, 404, 'id OpenCode refuse comme id de fil');
    assert.equal(
      (await sendThreadMessage(tom, tomThread.id, 'Test', {
        json: { text: 'Test', opencodeSessionId: 'ses_test_1', threadId: leaThread.id },
      })).status,
      202,
    );
    await waitForThreadState(tom, tomThread.id);

    // Admin : lecture de tous les comptes et fils, aucun id OpenCode, membre 403.
    const adminSessions = await admin.get('/admin/sessions');
    assert.equal(adminSessions.status, 200);
    assert.ok(adminSessions.text.includes('Message de Lea'));
    assert.ok(adminSessions.text.includes('Message de Tom'));
    assert.ok(!/ses_test_/.test(adminSessions.text));
    const adminLea = await admin.get('/admin/sessions/lea');
    assert.equal(adminLea.status, 200);
    assert.ok(adminLea.text.includes('Message de Lea'));
    assert.ok(!/ses_test_/.test(adminLea.text));
    const adminLeaThread = await admin.get(`/admin/sessions/lea/${leaThread.id}`);
    assert.equal(adminLeaThread.status, 200);
    assert.ok(adminLeaThread.text.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
    assert.ok(!adminLeaThread.text.includes(hostileAssistant));
    assert.ok(adminLeaThread.text.includes('Message de Lea'));
    assert.ok(!/ses_test_/.test(adminLeaThread.text));
    assert.ok(!adminLeaThread.text.includes('<textarea'));
    assert.ok(
      adminLeaThread.text.includes('class="messages admin-thread-messages"'),
      'detail admin : conteneur de conversation',
    );
    assert.match(adminLeaThread.text, /<time datetime="[^"]+">[^<]+<\/time>/, 'date/heure du fil');
    assert.ok(adminLeaThread.text.includes('class="msg-bubble"'), 'bulles de conversation admin');
    assert.ok(adminLeaThread.text.includes('class="role">Atelier'), 'role assistant admin');
    assert.ok(adminLeaThread.text.includes('class="role">Vous'), 'role utilisateur admin');
    assert.ok(!adminLeaThread.text.includes('copy-btn'), 'aucun bouton Copier inerte en lecture seule');
    const adminTomThread = await admin.get(`/admin/sessions/tom/${tomThread.id}`);
    assert.equal(adminTomThread.status, 200);
    assert.ok(adminTomThread.text.includes('Reponse Tom'));
    assert.ok(adminTomThread.text.includes('Message de Tom'));
    assert.equal((await admin.get('/admin/sessions/lea/ses_test_1')).status, 404);
    assert.equal((await admin.get('/admin/sessions/lea/inconnu12')).status, 404);

    for (const route of [
      '/admin/sessions',
      '/admin/sessions/lea',
      `/admin/sessions/lea/${leaThread.id}`,
      `/admin/sessions/tom/${tomThread.id}`,
    ]) {
      const res = await tom.get(route);
      assert.equal(res.status, 403, `membre ${route} doit recevoir 403`);
    }
  } finally {
    await harness.close();
  }
});

test('discussions : timeout non destructif conserve le mapping, libere le busy et reprend par hydratation', async () => {
  // Cas 1 : depassement du delai de tache juste apres la reponse du prompt.
  const harness1 = await startPortal({
    portal: { taskTimeoutMs: 300, requestTimeoutMs: 5000, historyRefreshMs: 80 },
  });
  try {
    const admin = makeClient(harness1.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness1.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness1.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness1.clock.time);
    harness1.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    harness1.fake.promptHandler = async () => ({ delay: 400, status: 200, body: {} });

    const sent = await sendThreadMessage(lea, thread.id, 'Trop lent');
    assert.equal(sent.status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.busy, false);
    assert.equal(failed.accountBusy, false);
    assert.match(failed.lastError, /plus de temps/);
    assert.equal(failed.recovering, true, 'fil marque en reprise apres timeout');
    assert.equal(
      readAccounts(harness1).accounts.lea.threads[0].opencodeSessionId,
      'ses_test_1',
      'mapping de session conserve apres timeout',
    );
    assert.ok(
      !harness1.fake.requests.some(
        (r) => r.method === 'DELETE' && r.path.startsWith('/api/session/'),
      ),
      'aucun DELETE de session apres timeout',
    );

    // Liste partielle : seul le message user est publie, la reponse assistant
    // n'est pas encore la -> recovering reste vrai et l'hydratation continue.
    harness1.fake.promptHandler = null;
    harness1.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Trop lent' }] },
    ];
    await new Promise((resolve) => setTimeout(resolve, 120));
    const partial = await waitForThreadState(
      lea,
      thread.id,
      (state) => state.messages.length === 1 && state.messages[0].role === 'user',
      3000,
    );
    assert.equal(partial.messages[0].text, 'Trop lent');
    assert.equal(partial.recovering, true, 'liste partielle : reprise maintenue');
    assert.match(partial.lastError, /plus de temps/);

    // Puis la reponse assistant arrive ; apres le TTL, GET state l'hydrate
    // depuis OpenCode sans renvoyer de message.
    harness1.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse tardive' }] },
      { type: 'user', content: [{ type: 'text', text: 'Trop lent' }] },
    ];
    await new Promise((resolve) => setTimeout(resolve, 120));
    const recovered = await waitForThreadState(
      lea,
      thread.id,
      (state) => state.messages.length === 2 && state.recovering === false,
      3000,
    );
    assert.equal(recovered.messages[0].role, 'user');
    assert.equal(recovered.messages[0].text, 'Trop lent');
    assert.equal(recovered.messages[1].role, 'assistant');
    assert.equal(recovered.messages[1].text, 'Reponse tardive');
    assert.equal(recovered.recovering, false, 'reprise effacee apres hydratation');
    assert.equal(recovered.lastError, null);
    assert.equal(
      readAccounts(harness1).accounts.lea.threads[0].opencodeSessionId,
      'ses_test_1',
      'meme session conservee apres reprise',
    );

    // Un nouvel envoi utilise toujours la meme session (pas de recreation).
    harness1.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse au nouvel essai' }] },
      { type: 'user', content: [{ type: 'text', text: 'Nouvel essai' }] },
    ];
    const retry = await sendThreadMessage(lea, thread.id, 'Nouvel essai');
    assert.equal(retry.status, 202, 'le fil peut renvoyer apres timeout');
    const done = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(done.busy, false);
    assert.equal(done.lastError, null);
    assert.equal(
      readAccounts(harness1).accounts.lea.threads[0].opencodeSessionId,
      'ses_test_1',
      'pas de nouvelle session au renvoi',
    );
    const prompts = harness1.fake.requests
      .filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path))
      .map((r) => r.path);
    assert.deepEqual(prompts, ['/api/session/ses_test_1/prompt', '/api/session/ses_test_1/prompt']);
  } finally {
    await harness1.close();
  }

  // Cas 2 : timeout de la requete prompt elle-meme : mapping conserve.
  const harness2 = await startPortal({
    portal: { taskTimeoutMs: 5000, requestTimeoutMs: 150 },
  });
  try {
    const admin = makeClient(harness2.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness2.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness2.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness2.clock.time);
    harness2.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    harness2.fake.promptHandler = async () => ({ delay: 400, status: 200, body: {} });

    assert.equal((await sendThreadMessage(lea, thread.id, 'Prompt bloque')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.busy, false);
    assert.equal(failed.accountBusy, false);
    assert.match(failed.lastError, /plus de temps/);
    assert.equal(
      readAccounts(harness2).accounts.lea.threads[0].opencodeSessionId,
      'ses_test_1',
      'mapping conserve apres timeout du prompt',
    );
    assert.ok(
      !harness2.fake.requests.some(
        (r) => r.method === 'DELETE' && r.path.startsWith('/api/session/'),
      ),
      'aucun DELETE de session apres timeout du prompt',
    );
    harness2.fake.promptHandler = null;
    harness2.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse apres timeout' }] },
      { type: 'user', content: [{ type: 'text', text: 'Apres timeout prompt' }] },
    ];
    assert.equal((await sendThreadMessage(lea, thread.id, 'Apres timeout prompt')).status, 202);
    const done = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(done.lastError, null);
    assert.equal(done.busy, false);
  } finally {
    await harness2.close();
  }
});

test('discussions : session disparue (404) efface le mapping et supprime best effort', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    // La session disparait cote OpenCode (404 au prompt, y compris recreee).
    harness.fake.promptHandler = async () => ({ status: 404, body: { error: 'gone' } });

    assert.equal((await sendThreadMessage(lea, thread.id, 'Session perdue')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.busy, false);
    assert.equal(failed.accountBusy, false);
    assert.match(failed.lastError, /disparu/i);
    assert.equal(
      readAccounts(harness).accounts.lea.threads[0].opencodeSessionId,
      null,
      'mapping efface quand la session a disparu',
    );
    await waitForCondition(
      () =>
        harness.fake.requests.some(
          (r) => r.method === 'DELETE' && r.path === '/api/session/ses_test_1',
        ) &&
        harness.fake.requests.some(
          (r) => r.method === 'DELETE' && r.path === '/api/session/ses_test_2',
        ),
      3000,
    );
    assert.ok(
      harness.fake.requests.some(
        (r) => r.method === 'DELETE' && r.path === '/api/session/ses_test_1',
      ),
      'session d origine disparue supprimee best effort',
    );
    assert.ok(
      harness.fake.requests.some(
        (r) => r.method === 'DELETE' && r.path === '/api/session/ses_test_2',
      ),
      'session recreee puis disparue supprimee best effort',
    );
  } finally {
    await harness.close();
  }
});

test('discussions : echec de sauvegarde ne bloque pas le busy et renvoie 500 clair', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;

    const originalRenameSync = fs.renameSync;
    let failAccountsWrite = true;
    fs.renameSync = function (src, dst) {
      if (failAccountsWrite && String(dst).endsWith('accounts.json')) {
        failAccountsWrite = false;
        throw new Error('disque plein');
      }
      return originalRenameSync.call(fs, src, dst);
    };
    let failed;
    try {
      failed = await sendThreadMessage(lea, thread.id, 'Echec sauvegarde');
    } finally {
      fs.renameSync = originalRenameSync;
    }
    assert.equal(failed.status, 500);
    assert.match(failed.data.error, /Enregistrement de la discussion impossible/);

    const stateAfter = await getThreadState(lea, thread.id);
    assert.equal(stateAfter.status, 200);
    assert.equal(stateAfter.data.busy, false, 'busy libere apres echec de sauvegarde');
    assert.equal(stateAfter.data.accountBusy, false);
    assert.equal(stateAfter.data.messages.length, 0, 'message non conserve apres rollback');
    assert.equal(stateAfter.data.lastError, null);
    const threadsAfter = await lea.get('/api/me/threads');
    assert.equal(threadsAfter.data.threads[0].title, 'Nouvelle discussion', 'titre non modifie');
    assert.equal(
      harness.fake.requests.filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path)).length,
      0,
      'aucune tache OpenCode lancee',
    );

    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse apres echec' }] },
      { type: 'user', content: [{ type: 'text', text: 'Apres echec' }] },
    ];
    const retry = await sendThreadMessage(lea, thread.id, 'Apres echec');
    assert.equal(retry.status, 202, 'le POST suivant peut repartir');
    const done = await waitForThreadState(lea, thread.id);
    assert.equal(done.busy, false);
    assert.equal(done.lastError, null);
    assert.equal(done.messages[0].text, 'Apres echec');
    assert.equal(
      (await lea.get('/api/me/threads')).data.threads[0].title,
      'Apres echec',
    );
    assert.equal(
      harness.fake.requests.filter((r) => r.method === 'POST' && r.path === '/api/session').length,
      1,
      'la session existante du fil est reutilisee',
    );
  } finally {
    await harness.close();
  }
});

test('admin : desactivation refusee pendant un tour, puis propre apres la fin', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    const leaEnroll = await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;

    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    assert.equal((await sendThreadMessage(lea, thread.id, 'Tour long')).status, 202);
    const busyState = await getThreadState(lea, thread.id);
    assert.equal(busyState.data.busy, true);

    const refused = await adminAction(admin, 'lea', 'disable');
    assert.equal(refused.status, 409);
    assert.ok(refused.text.includes('travaille encore pour ce compte'));
    assert.equal(readAccounts(harness).accounts.lea.active, true, 'compte toujours actif');
    assert.equal((await getThreadState(lea, thread.id)).data.busy, true);

    releaseWait();
    harness.fake.waitGate = null;
    const done = await waitForThreadState(lea, thread.id, undefined, 5000);
    assert.equal(done.busy, false);
    assert.equal(done.accountBusy, false);

    const disabled = await adminAction(admin, 'lea', 'disable');
    assert.equal(disabled.status, 303);
    assert.equal(disabled.headers.get('location'), '/admin?ok=disabled');
    await waitForCondition(
      () =>
        harness.fake.requests.some(
          (r) => r.method === 'DELETE' && r.path === '/api/session/ses_test_1',
        ),
      3000,
    );
    const stored = readAccounts(harness).accounts.lea;
    assert.equal(stored.active, false);
    assert.equal(stored.threads[0].opencodeSessionId, null, 'aucune session orpheline conservee');

    const enabled = await adminAction(admin, 'lea', 'enable');
    assert.equal(enabled.status, 303);
    assert.equal(readAccounts(harness).accounts.lea.active, true);
    harness.clock.time += 30_000;
    const lea2 = makeClient(harness.baseUrl);
    const relogin = await loginWithTotp(lea2, 'lea', MEMBER_PASSWORD, harness.clock.time, {
      secret: leaEnroll.secret,
    });
    assert.equal(relogin.res.status, 303);
    const stateAfter = await getThreadState(lea2, thread.id);
    assert.equal(stateAfter.status, 200);
    assert.equal(stateAfter.data.busy, false);
    assert.equal(stateAfter.data.accountBusy, false);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 12. Pieces jointes : upload binaire valide, galerie, isolation, refus
// ---------------------------------------------------------------------------

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPEG_BYTES = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([4, 0, 0, 0]),
  Buffer.from('WEBP', 'latin1'),
]);
const GIF_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');

function countUploadFiles(dir) {
  if (!fs.existsSync(dir)) return 0;
  return fs
    .readdirSync(dir)
    .filter((name) => name.startsWith('upload-')).length;
}

test('pieces jointes : upload valide, nom genere, galerie, isolation et refus', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);

    const created = await createThread(lea);
    assert.equal(created.status, 201);
    const threadId = created.data.thread.id;
    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');

    const samples = [
      { name: 'photo.png', data: PNG_BYTES, ext: '.png', kind: 'image', mime: 'image/png' },
      { name: 'photo.jpg', data: JPEG_BYTES, ext: '.jpg', kind: 'image', mime: 'image/jpeg' },
      { name: 'photo.jpeg', data: JPEG_BYTES, ext: '.jpeg', kind: 'image', mime: 'image/jpeg' },
      { name: 'logo.webp', data: WEBP_BYTES, ext: '.webp', kind: 'image', mime: 'image/webp' },
      { name: 'anim.gif', data: GIF_BYTES, ext: '.gif', kind: 'image', mime: 'image/gif' },
      { name: 'notes.txt', data: Buffer.from('Bonjour été\nligne 2\n', 'utf8'), ext: '.txt', kind: 'document' },
      { name: 'fiche.md', data: Buffer.from('# Titre\n\nTexte\n', 'utf8'), ext: '.md', kind: 'document' },
      { name: 'donnees.csv', data: Buffer.from('a,b\n1,2\n', 'utf8'), ext: '.csv', kind: 'document' },
    ];
    const uploaded = [];
    for (const sample of samples) {
      const res = await uploadAttachment(lea, threadId, sample.name, sample.data);
      assert.equal(res.status, 201, `upload ${sample.name}: ${res.text}`);
      assert.equal(res.data.ok, true);
      assert.equal(res.data.kind, sample.kind, sample.name);
      assert.equal(res.data.size, sample.data.length, sample.name);
      assert.match(res.data.name, new RegExp(`^upload-[0-9a-f]{16}\\${sample.ext}$`));
      assert.notEqual(res.data.name, sample.name, 'le nom fourni ne sert pas de nom stocke');
      assert.ok(!res.text.includes(sample.name), 'nom original non renvoye');
      const stored = path.join(leaDir, res.data.name);
      assert.equal(fs.existsSync(stored), true, `fichier stocke ${sample.name}`);
      assert.equal(fs.readFileSync(stored).equals(sample.data), true);
      assert.equal(fs.statSync(stored).mode & 0o777, 0o644, 'mode 644 attendu');
      uploaded.push({ ...sample, storedName: res.data.name });
    }

    // Repli en-tete X-File-Name encode quand la query est absente.
    const headerUpload = await uploadAttachment(lea, threadId, '', PNG_BYTES, {
      noName: true,
      headers: { 'X-File-Name': encodeURIComponent('en-tete.png') },
    });
    assert.equal(headerUpload.status, 201, headerUpload.text);
    assert.match(headerUpload.data.name, /^upload-[0-9a-f]{16}\.png$/);
    uploaded.push({
      name: 'en-tete.png',
      data: PNG_BYTES,
      ext: '.png',
      kind: 'image',
      mime: 'image/png',
      storedName: headerUpload.data.name,
    });

    // Galerie : images raster listees et servies inline ; textes absents.
    const list = await lea.get('/api/me/files');
    assert.equal(list.status, 200);
    const listedNames = list.data.files.map((f) => f.name);
    for (const item of uploaded) {
      if (item.kind === 'image') {
        assert.ok(listedNames.includes(item.storedName), `image ${item.storedName} listee`);
        const file = await lea.get(`/api/me/files/${encodeURIComponent(item.storedName)}`);
        assert.equal(file.status, 200, item.storedName);
        assert.equal(file.headers.get('content-type'), item.mime);
        assert.match(file.headers.get('content-disposition') || '', /^inline/);
        assert.deepEqual(file.bytes, item.data);
      } else {
        assert.ok(!listedNames.includes(item.storedName), `document ${item.storedName} hors galerie`);
        const file = await lea.get(`/api/me/files/${encodeURIComponent(item.storedName)}`);
        assert.notEqual(file.status, 200, 'document texte non servi par la galerie');
      }
    }

    // Isolation : les fichiers d'un compte sont invisibles/non servis a l'autre.
    const tomList = await tom.get('/api/me/files');
    assert.equal(tomList.status, 200);
    assert.equal(tomList.data.files.length, 0);
    const tomReads = await tom.get(
      `/api/me/files/${encodeURIComponent(uploaded[0].storedName)}`,
    );
    assert.equal(tomReads.status, 404);

    // Appartenance du fil : tom ne peut pas joindre au fil de lea.
    const beforeTomUploadDir = countUploadFiles(leaDir);
    const tomUploadsLea = await uploadAttachment(tom, threadId, 'intrusion.png', PNG_BYTES);
    assert.equal(tomUploadsLea.status, 404);
    assert.equal(countUploadFiles(leaDir), beforeTomUploadDir, 'aucun fichier ecrit chez lea');
    assert.equal(countUploadFiles(tomDir), 0, 'aucun fichier ecrit chez tom');

    // Auth, CSRF et Origine.
    const anon = makeClient(harness.baseUrl);
    const anonUpload = await anon.post(
      `/api/me/threads/${encodeURIComponent(threadId)}/attachments?name=a.png`,
      { body: PNG_BYTES, csrf: 'inconnu' },
    );
    assert.equal(anonUpload.status, 401);
    assert.equal((await uploadAttachment(lea, threadId, 'a.png', PNG_BYTES, { csrf: 'mauvais' })).status, 403);
    assert.equal((await uploadAttachment(lea, threadId, 'a.png', PNG_BYTES, { csrf: null })).status, 403);
    assert.equal(
      (await uploadAttachment(lea, threadId, 'a.png', PNG_BYTES, { origin: 'https://evil.example' })).status,
      403,
    );
    assert.equal((await uploadAttachment(lea, threadId, 'a.png', PNG_BYTES, { origin: null })).status, 403);
    assert.equal((await uploadAttachment(lea, 'abcdefgh', 'a.png', PNG_BYTES)).status, 404);

    // Noms non fiables : traversee et controles refuses, rien n'est ecrit.
    const beforeBad = countUploadFiles(leaDir);
    for (const badName of ['../evil.png', 'sous/dir.png', 'a\\b.png', 'a\nb.png', '.cache.png', '..']) {
      const res = await uploadAttachment(lea, threadId, badName, PNG_BYTES);
      assert.equal(res.status, 400, `nom refuse ${JSON.stringify(badName)}`);
    }
    const badHeader = await uploadAttachment(lea, threadId, '', PNG_BYTES, {
      noName: true,
      headers: { 'X-File-Name': encodeURIComponent('../evil.png') },
    });
    assert.equal(badHeader.status, 400);
    assert.equal(countUploadFiles(leaDir), beforeBad);

    // Extensions interdites refusees avec message clair.
    for (const name of ['evil.svg', 'page.html', 'doc.pdf', 'doc.docx', 'arch.zip', 'run.exe']) {
      const res = await uploadAttachment(lea, threadId, name, Buffer.from('donnees'));
      assert.equal(res.status, 415, `extension refusee ${name}`);
      assert.match(res.data.error, /non accepté/);
    }

    // Faux contenus : magic bytes / UTF-8 / octet NUL refuses.
    const beforeMagic = countUploadFiles(leaDir);
    const fakePng = await uploadAttachment(lea, threadId, 'faux.png', Buffer.from('pas un png'));
    assert.equal(fakePng.status, 415);
    const pngAsText = await uploadAttachment(lea, threadId, 'faux.txt', PNG_BYTES);
    assert.equal(pngAsText.status, 415);
    const nulText = await uploadAttachment(lea, threadId, 'nul.txt', Buffer.from('ok\x00bad'));
    assert.equal(nulText.status, 415);
    const emptyUpload = await uploadAttachment(lea, threadId, 'vide.txt', Buffer.alloc(0));
    assert.equal(emptyUpload.status, 400);
    assert.equal(countUploadFiles(leaDir), beforeMagic, 'aucun fichier refuse ecrit');

    // Taille : plus de 5 Mio refuse en 413.
    const huge = Buffer.alloc(5 * 1024 * 1024 + 1, 0x41);
    const tooBig = await uploadAttachment(lea, threadId, 'enorme.txt', huge);
    assert.equal(tooBig.status, 413);
    assert.match(tooBig.data.error, /volumineux/i);

    // Le journal ne contient jamais le nom original ni le contenu.
    const log = readLog(harness);
    assert.ok(!log.includes('photo.png'));
    assert.ok(!log.includes('Bonjour été'));
    assert.equal(fs.statSync(path.join(leaDir, uploaded[0].storedName)).mode & 0o777, 0o644);
  } finally {
    await harness.close();
  }
});

test('pieces jointes : quota par compte (100 fichiers upload-* ou 100 Mio)', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const threadId = (await createThread(lea)).data.thread.id;
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(leaDir, { recursive: true });
    const created = [];
    for (let i = 0; i < 100; i += 1) {
      const name = `upload-${i.toString(16).padStart(16, '0')}.png`;
      fs.writeFileSync(path.join(leaDir, name), PNG_BYTES);
      created.push(name);
    }
    const countQuota = await uploadAttachment(lea, threadId, 'un.png', PNG_BYTES);
    assert.equal(countQuota.status, 409);
    assert.match(countQuota.data.error, /Quota de pièces jointes/);
    for (const name of created) fs.unlinkSync(path.join(leaDir, name));

    const bigFd = fs.openSync(path.join(leaDir, 'upload-ffffffffffffffff.png'), 'w');
    fs.ftruncateSync(bigFd, 100 * 1024 * 1024);
    fs.closeSync(bigFd);
    const sizeQuota = await uploadAttachment(lea, threadId, 'un.png', PNG_BYTES);
    assert.equal(sizeQuota.status, 409);
    assert.match(sizeQuota.data.error, /Quota de pièces jointes/);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 13. Titres OpenCode, repli, troncature et echappement
// ---------------------------------------------------------------------------

test('titres : reprise du title OpenCode, troncature, repli et echappement', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = (sessionId) => [
      { type: 'assistant', content: [{ type: 'text', text: `Reponse ${sessionId}` }] },
      { type: 'user', content: [{ type: 'text', text: 'Question' }] },
    ];
    harness.fake.sessionTitles = {};

    const thread1 = (await createThread(lea)).data.thread;
    assert.equal(thread1.title, 'Nouvelle discussion');
    harness.fake.sessionTitles.ses_test_1 = '  <b>Titre   OpenCode</b>  ';
    const list1 = await lea.get('/api/me/threads');
    assert.equal(list1.status, 200);
    assert.equal(list1.data.threads[0].title, '<b>Titre OpenCode</b>');
    assert.ok(!/ses_test_|opencodeSessionId/.test(list1.text), 'id OpenCode non expose');
    assert.equal(
      readAccounts(harness).accounts.lea.threads[0].title,
      '<b>Titre OpenCode</b>',
    );
    const appPage = await lea.get(`/app?thread=${encodeURIComponent(thread1.id)}`);
    assert.equal(appPage.status, 200);
    assert.ok(appPage.text.includes('&lt;b&gt;Titre OpenCode&lt;/b&gt;'));
    assert.ok(!appPage.text.includes('<b>Titre OpenCode</b>'));
    const adminList = await admin.get('/admin/sessions/lea');
    assert.ok(adminList.text.includes('&lt;b&gt;Titre OpenCode&lt;/b&gt;'));
    assert.ok(!adminList.text.includes('<b>Titre OpenCode</b>'));

    // Rafraichissement apres chaque tour termine.
    const thread2 = (await createThread(lea)).data.thread;
    harness.fake.sessionTitles.ses_test_2 = 'Titre apres tour';
    assert.equal((await sendThreadMessage(lea, thread2.id, 'Premier message')).status, 202);
    await waitForThreadState(lea, thread2.id);
    let list2 = await lea.get('/api/me/threads');
    let t2 = list2.data.threads.find((t) => t.id === thread2.id);
    assert.equal(t2.title, 'Titre apres tour');

    harness.fake.sessionTitles.ses_test_2 = 'x'.repeat(100);
    assert.equal((await sendThreadMessage(lea, thread2.id, 'Deuxieme message')).status, 202);
    await waitForThreadState(lea, thread2.id);
    list2 = await lea.get('/api/me/threads');
    t2 = list2.data.threads.find((t) => t.id === thread2.id);
    assert.equal(t2.title, `${'x'.repeat(59)}…`);
    assert.equal(Array.from(t2.title).length, 60);

    // Repli : titre absent (404), erreur HTTP, titre vide -> derivation premier message.
    const thread3 = (await createThread(lea)).data.thread;
    assert.equal((await sendThreadMessage(lea, thread3.id, 'Titre de repli')).status, 202);
    await waitForThreadState(lea, thread3.id);
    const thread4 = (await createThread(lea)).data.thread;
    harness.fake.sessionTitles.ses_test_4 = { status: 500, body: { error: 'boom' } };
    assert.equal((await sendThreadMessage(lea, thread4.id, 'Repli erreur')).status, 202);
    const state4 = await waitForThreadState(lea, thread4.id);
    assert.equal(state4.lastError, null, 'erreur de titre non bloquante');
    const thread5 = (await createThread(lea)).data.thread;
    harness.fake.sessionTitles.ses_test_5 = '';
    assert.equal((await sendThreadMessage(lea, thread5.id, 'Titre vide')).status, 202);
    await waitForThreadState(lea, thread5.id);
    const list3 = await lea.get('/api/me/threads');
    assert.equal(list3.data.threads.find((t) => t.id === thread3.id).title, 'Titre de repli');
    assert.equal(list3.data.threads.find((t) => t.id === thread4.id).title, 'Repli erreur');
    assert.equal(list3.data.threads.find((t) => t.id === thread5.id).title, 'Titre vide');
    assert.ok(!/ses_test_|opencodeSessionId/.test(list3.text));
    assert.ok(
      harness.fake.requests.some(
        (r) => r.method === 'GET' && r.path === '/api/session/ses_test_1',
      ),
      'titre lu via GET /api/session/<id>',
    );
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 14. Renommage manuel et persistance face a la synchro OpenCode
// ---------------------------------------------------------------------------

test('renommage manuel : validation, CSRF, ownership, echappement et persistance', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);
    harness.fake.messageData = [];
    harness.fake.sessionTitles = {};

    const thread = (await createThread(lea)).data.thread;
    harness.fake.sessionTitles.ses_test_1 = 'Titre OpenCode initial';
    const renamed = await renameThread(lea, thread.id, '  Mon    titre\u0007  ');
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.data.ok, true);
    assert.equal(renamed.data.thread.title, 'Mon titre');
    assert.ok(!/ses_test_|opencodeSessionId/.test(renamed.text));
    let stored = readAccounts(harness).accounts.lea.threads[0];
    assert.equal(stored.title, 'Mon titre');
    assert.equal(stored.titleManual, true);

    // Une synchro OpenCode ulterieure n'ecrase plus le titre manuel.
    assert.equal((await sendThreadMessage(lea, thread.id, 'Question')).status, 202);
    await waitForThreadState(lea, thread.id);
    harness.fake.sessionTitles.ses_test_1 = 'Titre OpenCode suivant';
    const listAfterTurn = await lea.get('/api/me/threads');
    assert.equal(listAfterTurn.data.threads[0].title, 'Mon titre');
    stored = readAccounts(harness).accounts.lea.threads[0];
    assert.equal(stored.title, 'Mon titre');
    assert.equal(stored.titleManual, true);

    // Validation : longueur 1-60, controles retires, espaces normalises, vide refuse.
    for (const bad of ['', '   ', '\u0001\u0002', 'x'.repeat(61)]) {
      const res = await renameThread(lea, thread.id, bad);
      assert.equal(res.status, 400, `titre refuse ${JSON.stringify(bad)}`);
    }
    assert.equal((await renameThread(lea, thread.id, 42)).status, 400);
    assert.equal((await renameThread(lea, thread.id, 'a'.repeat(60))).status, 200);
    assert.equal(
      (await lea.get('/api/me/threads')).data.threads[0].title,
      'a'.repeat(60),
    );
    assert.equal((await renameThread(lea, thread.id, 'Z')).status, 200);
    const spaced = await renameThread(lea, thread.id, '  un   titre\npropre  ');
    assert.equal(spaced.status, 200);
    assert.equal(spaced.data.thread.title, 'un titre propre');

    // CSRF, Origine, authentification.
    assert.equal((await renameThread(lea, thread.id, 't', { csrf: 'mauvais' })).status, 403);
    assert.equal((await renameThread(lea, thread.id, 't', { csrf: null })).status, 403);
    assert.equal(
      (await renameThread(lea, thread.id, 't', { origin: 'https://evil.example' })).status,
      403,
    );
    assert.equal((await renameThread(lea, thread.id, 't', { origin: null })).status, 403);
    const anon = makeClient(harness.baseUrl);
    const anonRename = await anon.post(
      `/api/me/threads/${encodeURIComponent(thread.id)}/rename`,
      { json: { title: 'anon' }, csrf: 'inconnu' },
    );
    assert.equal(anonRename.status, 401);

    // Appartenance : tom ne peut pas renommer le fil de lea ; fil inconnu -> 404.
    assert.equal((await renameThread(tom, thread.id, 'Intrusion')).status, 404);
    assert.equal((await renameThread(lea, 'abcdefgh', 'Inconnu')).status, 404);
    assert.equal(
      (await lea.get('/api/me/threads')).data.threads[0].title,
      'un titre propre',
    );

    // Echappement a l'affichage (liste, /app, admin).
    const hostile = '<img src=x onerror=alert(1)>';
    const hostileRename = await renameThread(lea, thread.id, hostile);
    assert.equal(hostileRename.status, 200);
    assert.equal(hostileRename.data.thread.title, hostile);
    const appPage = await lea.get(`/app?thread=${encodeURIComponent(thread.id)}`);
    assert.ok(appPage.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!appPage.text.includes(hostile));
    const adminList = await admin.get('/admin/sessions/lea');
    assert.ok(adminList.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!adminList.text.includes(hostile));
    const adminDetail = await admin.get(`/admin/sessions/lea/${thread.id}`);
    assert.ok(adminDetail.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!adminDetail.text.includes(hostile));
    assert.ok(!/ses_test_|opencodeSessionId/.test(appPage.text));
    assert.ok(appPage.text.includes('Joindre'));
    assert.ok(appPage.text.includes('id="attach-input"'));
    assert.ok(appPage.text.includes('multiple'));
    assert.match(
      appPage.text,
      /accept="image\/png,image\/jpeg,image\/webp,image\/gif,\.txt,\.md,\.csv"/,
    );
    const js = await lea.get('/static/app.js');
    assert.ok(js.text.includes('Renommer'));
    assert.ok(js.text.includes('attachmentLine'));
    assert.ok(js.text.includes('textContent'));
    assert.ok(!js.text.includes('innerHTML'));

    const log = readLog(harness);
    assert.ok(!log.includes('ses_test_'));
    assert.ok(!log.includes('Titre OpenCode'));
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 15. Migration : fils existants sans titleManual prennent le titre OpenCode
// ---------------------------------------------------------------------------

test('titres : migration des fils existants sans titleManual', async () => {
  const legacyPassword = 'lea-password-12345';
  const ts = new Date(TEST_TIME).toISOString();
  const harness = await startPortal({
    seed({ dataDir }) {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dataDir, 0o700);
      const account = {
        username: 'lea',
        displayName: 'Lea',
        role: 'member',
        active: true,
        password: scryptRecord(legacyPassword),
        totp: null,
        backupCodes: [],
        sessionEpoch: 1,
        opencodeSessionId: 'ses_legacy_1',
        threads: [
          {
            id: 'threadmigr01',
            opencodeSessionId: 'ses_legacy_1',
            title: 'Discussion',
            createdAt: ts,
            lastAt: ts,
          },
          {
            id: 'threadmanual2',
            opencodeSessionId: 'ses_legacy_2',
            title: 'Titre manuel',
            titleManual: true,
            createdAt: ts,
            lastAt: ts,
          },
          {
            id: 'threadderive3',
            opencodeSessionId: 'ses_legacy_3',
            title: 'Ancien derive',
            createdAt: ts,
            lastAt: ts,
          },
        ],
        createdAt: ts,
        updatedAt: ts,
      };
      fs.writeFileSync(
        path.join(dataDir, 'accounts.json'),
        JSON.stringify({ version: 1, accounts: { lea: account } }, null, 2) + '\n',
        { mode: 0o600 },
      );
      fs.chmodSync(path.join(dataDir, 'accounts.json'), 0o600);
    },
  });
  try {
    const lea = makeClient(harness.baseUrl);
    const enrolled = await loginAndEnroll(lea, 'lea', legacyPassword, harness.clock.time);
    assert.equal(enrolled.res.status, 303);
    harness.fake.messageData = [];
    harness.fake.sessionTitles = {
      ses_legacy_1: 'Titre migre 1',
      ses_legacy_2: 'Ne doit pas ecraser',
      ses_legacy_3: 'Titre migration 3',
    };
    const list = await lea.get('/api/me/threads');
    assert.equal(list.status, 200);
    const byId = Object.fromEntries(list.data.threads.map((t) => [t.id, t]));
    assert.equal(byId.threadmigr01.title, 'Titre migre 1');
    assert.equal(byId.threadmanual2.title, 'Titre manuel');
    assert.equal(byId.threadderive3.title, 'Ancien derive');
    assert.ok(!/ses_legacy_|opencodeSessionId/.test(list.text));
    let stored = readAccounts(harness).accounts.lea;
    assert.equal(stored.threads.find((t) => t.id === 'threadmigr01').title, 'Titre migre 1');
    assert.notEqual(stored.threads.find((t) => t.id === 'threadmigr01').titleManual, true);
    assert.equal(stored.threads.find((t) => t.id === 'threadmanual2').titleManual, true);

    // Un fil existant derive prend le titre OpenCode apres le tour suivant.
    assert.equal((await sendThreadMessage(lea, 'threadderive3', 'Suite')).status, 202);
    await waitForThreadState(lea, 'threadderive3');
    const list2 = await lea.get('/api/me/threads');
    const byId2 = Object.fromEntries(list2.data.threads.map((t) => [t.id, t]));
    assert.equal(byId2.threadderive3.title, 'Titre migration 3');
    stored = readAccounts(harness).accounts.lea;
    assert.equal(stored.threads.find((t) => t.id === 'threadderive3').title, 'Titre migration 3');
    assert.equal(stored.threads.find((t) => t.id === 'threadmanual2').title, 'Titre manuel');
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 16. Revue 0.13.1 : upload borne avant lecture, concurrence, 413 JSON
// ---------------------------------------------------------------------------

test('pieces jointes : quota verifie avant lecture du corps', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const threadId = (await createThread(lea)).data.thread.id;
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(leaDir, { recursive: true });
    for (let i = 0; i < 100; i += 1) {
      fs.writeFileSync(
        path.join(leaDir, `upload-${i.toString(16).padStart(16, '0')}.png`),
        PNG_BYTES,
      );
    }
    const csrf = await pageCsrf(lea);
    const headers = rawUploadHeaders(harness.baseUrl, lea, csrf);
    const up = rawUploadStart(harness.baseUrl, {
      path: `/api/me/threads/${encodeURIComponent(threadId)}/attachments?name=test.png`,
      headers,
      contentLength: 5 * 1024 * 1024,
    });
    up.req.flushHeaders();
    // Le corps n'est jamais envoye : le refus doit arriver sans attendre sa lecture.
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('refus quota non recu sans corps')), 1000);
    });
    let res;
    try {
      res = await Promise.race([up.response, timeout]);
    } finally {
      clearTimeout(timer);
      up.req.destroy();
    }
    assert.equal(res.status, 409);
    assert.match(res.headers['content-type'] || '', /^application\/json/);
    assert.equal(res.data && res.data.ok, false);
    assert.match(res.data.error, /Quota de pièces jointes/);
  } finally {
    await harness.close();
  }
});

test('pieces jointes : second upload concurrent refuse (429 JSON), creneau libere ensuite', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const threadId = (await createThread(lea)).data.thread.id;
    const csrf = await pageCsrf(lea);
    const first = rawUploadStart(harness.baseUrl, {
      path: `/api/me/threads/${encodeURIComponent(threadId)}/attachments?name=premier.png`,
      headers: rawUploadHeaders(harness.baseUrl, lea, csrf),
      contentLength: PNG_BYTES.length,
    });
    first.req.flushHeaders();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const second = await uploadAttachment(lea, threadId, 'second.png', PNG_BYTES, {
      csrf,
    });
    assert.equal(second.status, 429);
    assert.match(second.headers.get('content-type') || '', /^application\/json/);
    assert.equal(second.data && second.data.ok, false);
    assert.match(second.data.error, /déjà en cours/);

    first.req.end(PNG_BYTES);
    const firstRes = await first.response;
    assert.equal(firstRes.status, 201);
    assert.equal(firstRes.data && firstRes.data.ok, true);
    assert.match(firstRes.data.name, /^upload-[0-9a-f]{16}\.png$/);

    // Le creneau en vol est libere en finally : un nouvel envoi passe.
    const third = await uploadAttachment(lea, threadId, 'troisieme.png', PNG_BYTES, {
      csrf,
    });
    assert.equal(third.status, 201);
    assert.equal(countUploadFiles(path.join(harness.atelierRoot, 'lea')), 2);
  } finally {
    await harness.close();
  }
});

test('pieces jointes : depassement sans Content-Length -> 413 JSON (pas text/plain)', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const threadId = (await createThread(lea)).data.thread.id;
    const csrf = await pageCsrf(lea);
    const headers = {
      ...rawUploadHeaders(harness.baseUrl, lea, csrf),
      'Transfer-Encoding': 'chunked',
    };
    const up = rawUploadStart(harness.baseUrl, {
      path: `/api/me/threads/${encodeURIComponent(threadId)}/attachments?name=grand.txt`,
      headers,
    });
    up.req.end(Buffer.alloc(5 * 1024 * 1024 + 1024, 0x41));
    const res = await up.response;
    assert.equal(res.status, 413);
    assert.match(res.headers['content-type'] || '', /^application\/json/);
    assert.equal(res.data && res.data.ok, false);
    assert.match(res.data.error, /volumineux/i);
    assert.ok(!res.text.includes('text/plain'));
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 17. Revue 0.13.1 : synchro des titres bornee et memoire courte des echecs
// ---------------------------------------------------------------------------

test('titres : GET /api/me/threads et GET /app bornes quand OpenCode ne repond pas', async () => {
  const harness = await startPortal();
  let releaseGate = null;
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    harness.fake.sessionTitles = {};
    const thread = (await createThread(lea)).data.thread;
    assert.equal(thread.title, 'Nouvelle discussion');
    harness.fake.sessionTitleGate = new Promise((resolve) => {
      releaseGate = resolve;
    });
    const countTitleRequests = () =>
      harness.fake.requests.filter(
        (r) => r.method === 'GET' && /^\/api\/session\/ses_test_\d+$/.test(r.path),
      ).length;

    const before = countTitleRequests();
    const t0 = Date.now();
    const list = await lea.get('/api/me/threads');
    const listMs = Date.now() - t0;
    assert.equal(list.status, 200);
    assert.ok(listMs < 1500, `GET /api/me/threads borne (${listMs} ms)`);
    assert.equal(list.data.threads[0].title, 'Nouvelle discussion');
    const afterFirst = countTitleRequests();
    assert.ok(afterFirst - before >= 1, 'un appel titre tente');
    assert.ok(afterFirst - before <= 2, 'au plus deux appels par requete');

    // Memoire courte : le chargement immediat suivant ne retente pas.
    const t1 = Date.now();
    const list2 = await lea.get('/api/me/threads');
    const list2Ms = Date.now() - t1;
    assert.equal(list2.status, 200);
    assert.ok(list2Ms < 500, `second chargement rapide (${list2Ms} ms)`);
    assert.equal(countTitleRequests(), afterFirst, 'aucune nouvelle tentative immediate');

    // Apres expiration de la memoire courte, GET /app reste lui aussi borne.
    harness.clock.time += 61_000;
    const t2 = Date.now();
    const app = await lea.get('/app');
    const appMs = Date.now() - t2;
    assert.equal(app.status, 200);
    assert.ok(appMs < 1500, `GET /app borne (${appMs} ms)`);
    assert.ok(countTitleRequests() > afterFirst, 'GET /app a retente apres expiration');
  } finally {
    if (releaseGate) releaseGate();
    harness.fake.sessionTitleGate = null;
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 18. Re-revue 0.13.1 : abandon/timeout d'upload, plafond titres, backoff par fil
// ---------------------------------------------------------------------------

test('pieces jointes : abandon du client libere le creneau d upload', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const threadId = (await createThread(lea)).data.thread.id;
    const csrf = await pageCsrf(lea);
    const first = rawUploadStart(harness.baseUrl, {
      path: `/api/me/threads/${encodeURIComponent(threadId)}/attachments?name=abandon.png`,
      headers: rawUploadHeaders(harness.baseUrl, lea, csrf),
      contentLength: PNG_BYTES.length,
    });
    const firstOutcome = first.response.then(
      (res) => ({ res }),
      (err) => ({ err }),
    );
    first.req.write(PNG_BYTES.subarray(0, 4));
    await new Promise((resolve) => setTimeout(resolve, 200));
    first.req.destroy();
    await firstOutcome;
    await new Promise((resolve) => setTimeout(resolve, 200));

    const leaDir = path.join(harness.atelierRoot, 'lea');
    assert.equal(countUploadFiles(leaDir), 0, 'aucun fichier partiel ecrit');
    const second = await uploadAttachment(lea, threadId, 'suivant.png', PNG_BYTES, {
      csrf,
    });
    assert.equal(second.status, 201, second.text);
    assert.equal(countUploadFiles(leaDir), 1);
  } finally {
    await harness.close();
  }
});

test('pieces jointes : timeout de corps libere le creneau (delai injecte court)', async () => {
  const harness = await startPortal({ portal: { uploadBodyTimeoutMs: 150 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const threadId = (await createThread(lea)).data.thread.id;
    const csrf = await pageCsrf(lea);
    const first = rawUploadStart(harness.baseUrl, {
      path: `/api/me/threads/${encodeURIComponent(threadId)}/attachments?name=lent.png`,
      headers: rawUploadHeaders(harness.baseUrl, lea, csrf),
      contentLength: PNG_BYTES.length,
    });
    const firstOutcome = first.response.then(
      (res) => ({ res }),
      (err) => ({ err }),
    );
    first.req.write(PNG_BYTES.subarray(0, 4));
    const started = Date.now();
    let timer;
    const guarded = await Promise.race([
      firstOutcome,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ timeout: true }), 1200);
      }),
    ]);
    clearTimeout(timer);
    assert.ok(!guarded.timeout, 'le timeout serveur doit clore la requete');
    assert.ok(Date.now() - started < 1200);
    if (guarded.res) assert.equal(guarded.res.status, 408);
    first.req.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const leaDir = path.join(harness.atelierRoot, 'lea');
    assert.equal(countUploadFiles(leaDir), 0);
    const second = await uploadAttachment(lea, threadId, 'apres-timeout.png', PNG_BYTES, {
      csrf,
    });
    assert.equal(second.status, 201, second.text);
    assert.equal(countUploadFiles(leaDir), 1);
  } finally {
    await harness.close();
  }
});

test('titres : au plus deux appels OpenCode par requete, plafond verifie', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const csrf = await pageCsrf(lea);
    const t1 = (await createThread(lea, { csrf })).data.thread;
    const t2 = (await createThread(lea, { csrf })).data.thread;
    const t3 = (await createThread(lea, { csrf })).data.thread;
    harness.fake.sessionTitles = {
      ses_test_1: 'Titre 1',
      ses_test_2: 'Titre 2',
      ses_test_3: 'Titre 3',
    };
    const countTitleCalls = () =>
      harness.fake.requests.filter(
        (r) => r.method === 'GET' && /^\/api\/session\/ses_test_\d+$/.test(r.path),
      ).length;

    const before = countTitleCalls();
    const first = await lea.get('/api/me/threads');
    const delta1 = countTitleCalls() - before;
    assert.equal(first.status, 200);
    assert.ok(delta1 >= 1 && delta1 <= 2, `appels par requete = ${delta1}`);
    const defaultCount = first.data.threads.filter(
      (t) => t.title === 'Nouvelle discussion',
    ).length;
    assert.ok(defaultCount >= 1, 'au moins un fil non synchronise (plafond atteint)');

    const before2 = countTitleCalls();
    const second = await lea.get('/api/me/threads');
    const delta2 = countTitleCalls() - before2;
    assert.equal(second.status, 200);
    assert.ok(delta2 >= 1 && delta2 <= 2, `appels seconde requete = ${delta2}`);
    const byId = Object.fromEntries(second.data.threads.map((t) => [t.id, t]));
    assert.equal(byId[t1.id].title, 'Titre 1');
    assert.equal(byId[t2.id].title, 'Titre 2');
    assert.equal(byId[t3.id].title, 'Titre 3');
    assert.equal(countTitleCalls() - before, 3, 'trois appels au total, deux par requete');
  } finally {
    await harness.close();
  }
});

test('titres : backoff d erreur par fil, autres fils et autres comptes non bloques', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);
    const leaCsrf = await pageCsrf(lea);
    const leaA = (await createThread(lea, { csrf: leaCsrf })).data.thread;
    const leaC = (await createThread(lea, { csrf: leaCsrf })).data.thread;
    const tomCsrf = await pageCsrf(tom);
    const tomB = (await createThread(tom, { csrf: tomCsrf })).data.thread;
    harness.fake.sessionTitles = {
      ses_test_1: { status: 500, body: { error: 'boom' } },
      ses_test_2: 'Titre Lea 2',
      ses_test_3: 'Titre Tom',
    };
    const countCallsFor = (sessionId) =>
      harness.fake.requests.filter(
        (r) => r.method === 'GET' && r.path === `/api/session/${sessionId}`,
      ).length;

    // Erreur sur leaA : leaC (meme compte) est quand meme synchronise.
    const leaFirst = await lea.get('/api/me/threads');
    assert.equal(leaFirst.status, 200);
    const leaById = Object.fromEntries(leaFirst.data.threads.map((t) => [t.id, t]));
    assert.equal(leaById[leaA.id].title, 'Nouvelle discussion');
    assert.equal(leaById[leaC.id].title, 'Titre Lea 2');

    // Un autre compte n'est pas bloque par le backoff de leaA.
    const tomFirst = await tom.get('/api/me/threads');
    assert.equal(tomFirst.status, 200);
    assert.equal(tomFirst.data.threads[0].title, 'Titre Tom');
    assert.equal(tomFirst.data.threads[0].id, tomB.id);

    // Le fil en echec n'est pas retente immediatement.
    const failedCalls = countCallsFor('ses_test_1');
    assert.equal(failedCalls, 1);
    await lea.get('/api/me/threads');
    assert.equal(countCallsFor('ses_test_1'), failedCalls, 'aucun retry immediat du fil en echec');

    // Apres expiration de la memoire courte, le fil est retente et recupere son titre.
    harness.fake.sessionTitles.ses_test_1 = 'Titre Lea 1';
    harness.clock.time += 61_000;
    const leaAfter = await lea.get('/api/me/threads');
    const afterById = Object.fromEntries(leaAfter.data.threads.map((t) => [t.id, t]));
    assert.equal(afterById[leaA.id].title, 'Titre Lea 1');
    assert.ok(countCallsFor('ses_test_1') >= 2, 'retry apres expiration du backoff');
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 19. Revue 0.13.2 : hydratation apres redemarrage, TTL, timeout non destructif
// ---------------------------------------------------------------------------

test('discussions : redemarrage recharge l historique depuis OpenCode (fil et admin)', async () => {
  const harness = await startPortal();
  let secondPortal = null;
  try {
    const admin = makeClient(harness.baseUrl);
    const adminEnroll = await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    const leaEnroll = await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = (sessionId) =>
      sessionId === 'ses_test_1'
        ? [
            { type: 'assistant', content: [{ type: 'text', text: 'Reponse persistee' }] },
            { type: 'user', content: [{ type: 'text', text: 'Question persistee' }] },
          ]
        : [];
    const thread = (await createThread(lea)).data.thread;
    assert.equal((await sendThreadMessage(lea, thread.id, 'Question persistee')).status, 202);
    const done = await waitForThreadState(lea, thread.id);
    assert.equal(done.messages.length, 2);

    // Redemarrage : nouvelle instance du portail sur le meme dataDir, etat
    // memoire appStates vide ; le faux OpenCode garde les messages.
    await harness.portal.stop();
    secondPortal = createPortal({
      dataDir: harness.dataDir,
      opencodeBase: harness.fake.url,
      opencodePassword: FAKE_PASSWORD,
      adminPassword: ADMIN_PASSWORD,
      port: 0,
      host: '127.0.0.1',
      secureCookies: true,
      now: () => harness.clock.time,
      atelierRoot: harness.atelierRoot,
      busyDelayMs: 5,
      busyRetries: 1,
      taskTimeoutMs: 5000,
    });
    const info2 = await secondPortal.start();
    const base2 = `http://127.0.0.1:${info2.port}`;
    harness.clock.time += 30_000;

    const lea2 = makeClient(base2);
    assert.equal(
      (
        await loginWithTotp(lea2, 'lea', MEMBER_PASSWORD, harness.clock.time, {
          secret: leaEnroll.secret,
        })
      ).res.status,
      303,
    );
    const messageCallsBefore = harness.fake.requests.filter(
      (r) => r.method === 'GET' && /\/message$/.test(r.path),
    ).length;
    const state = await getThreadState(lea2, thread.id);
    assert.equal(state.status, 200);
    assert.equal(state.data.messages.length, 2);
    assert.equal(state.data.messages[0].role, 'user');
    assert.equal(state.data.messages[0].text, 'Question persistee');
    assert.equal(state.data.messages[1].role, 'assistant');
    assert.equal(state.data.messages[1].text, 'Reponse persistee');
    assert.equal(state.data.historyUnavailable, false);
    assert.equal(state.data.recovering, false);
    const messageCallsAfter = harness.fake.requests.filter(
      (r) => r.method === 'GET' && /\/message$/.test(r.path),
    ).length;
    assert.ok(messageCallsAfter > messageCallsBefore, 'historique recharge depuis OpenCode');

    const admin2 = makeClient(base2);
    assert.equal(
      (
        await loginWithTotp(admin2, 'admin', ADMIN_PASSWORD, harness.clock.time, {
          secret: adminEnroll.secret,
        })
      ).res.status,
      303,
    );
    const adminView = await admin2.get(`/admin/sessions/lea/${thread.id}`);
    assert.equal(adminView.status, 200);
    assert.ok(adminView.text.includes('Question persistee'));
    assert.ok(adminView.text.includes('Reponse persistee'));
    assert.ok(!/ses_test_/.test(adminView.text));
  } finally {
    if (secondPortal) await secondPortal.stop();
    await harness.close();
  }
});

test('discussions : session vide hydrate une fois puis respecte le TTL', async () => {
  const harness = await startPortal({ portal: { historyRefreshMs: 120 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    const countMessageCalls = () =>
      harness.fake.requests.filter(
        (r) => r.method === 'GET' && /\/message$/.test(r.path),
      ).length;

    const first = await getThreadState(lea, thread.id);
    assert.equal(first.status, 200);
    assert.deepEqual(first.data.messages, []);
    assert.equal(first.data.historyUnavailable, false);
    assert.equal(countMessageCalls(), 1);
    for (let i = 0; i < 5; i += 1) {
      const again = await getThreadState(lea, thread.id);
      assert.equal(again.status, 200);
      assert.deepEqual(again.data.messages, []);
    }
    assert.equal(countMessageCalls(), 1, 'aucune rafale pendant le TTL');
    await new Promise((resolve) => setTimeout(resolve, 160));
    const later = await getThreadState(lea, thread.id);
    assert.equal(later.status, 200);
    assert.deepEqual(later.data.messages, []);
    assert.equal(countMessageCalls(), 2, 'nouvel essai apres expiration du TTL');

    const js = await lea.get('/static/app.js');
    assert.equal(js.status, 200);
    assert.ok(js.text.includes('Historique indisponible pour le moment.'));
    assert.ok(js.text.includes("Réponse en attente de l'agent…"));
  } finally {
    await harness.close();
  }
});

test('discussions : hydratation bornee par historyTimeoutMs et historyUnavailable si OpenCode lent ou injoignable', async () => {
  // requestTimeoutMs volontairement grand : c'est historyTimeoutMs qui borne.
  const harness = await startPortal({
    portal: { historyTimeoutMs: 150, requestTimeoutMs: 5000, historyRefreshMs: 5000 },
  });
  let releaseGate = null;
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    harness.fake.messageGate = new Promise((resolve) => {
      releaseGate = resolve;
    });

    const t0 = Date.now();
    const res = await getThreadState(lea, thread.id);
    const elapsed = Date.now() - t0;
    assert.equal(res.status, 200);
    assert.ok(elapsed >= 100, `hydratation attendue ~historyTimeoutMs (${elapsed} ms)`);
    assert.ok(elapsed < 1500, `hydratation bornee par historyTimeoutMs (${elapsed} ms)`);
    assert.deepEqual(res.data.messages, []);
    assert.equal(res.data.historyUnavailable, true);
    assert.equal(res.data.lastError, null);
    assert.equal(res.data.busy, false);
    const app = await lea.get('/app');
    assert.equal(app.status, 200);
    assert.ok(app.text.includes('Historique indisponible pour le moment.'));
  } finally {
    if (releaseGate) releaseGate();
    harness.fake.messageGate = null;
    await harness.close();
  }

  // OpenCode injoignable : hydratation rapide en erreur, state intact.
  const closedServer = http.createServer();
  await new Promise((resolve) => closedServer.listen(0, '127.0.0.1', resolve));
  const closedPort = closedServer.address().port;
  await new Promise((resolve) => closedServer.close(() => resolve()));
  const offline = await startPortal({
    portal: { opencodeBase: `http://127.0.0.1:${closedPort}`, historyTimeoutMs: 150 },
    seed({ dataDir }) {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dataDir, 0o700);
      const ts = new Date(TEST_TIME).toISOString();
      const account = {
        username: 'lea',
        displayName: 'Lea',
        role: 'member',
        active: true,
        password: scryptRecord(MEMBER_PASSWORD),
        totp: null,
        backupCodes: [],
        sessionEpoch: 1,
        createdAt: ts,
        updatedAt: ts,
        threads: [
          {
            id: 'thread0001',
            opencodeSessionId: 'ses_offline_1',
            title: 'Fil hors ligne',
            createdAt: ts,
            lastAt: ts,
          },
        ],
      };
      fs.writeFileSync(
        path.join(dataDir, 'accounts.json'),
        JSON.stringify({ version: 1, accounts: { lea: account } }, null, 2) + '\n',
        { mode: 0o600 },
      );
      fs.chmodSync(path.join(dataDir, 'accounts.json'), 0o600);
    },
  });
  try {
    const lea = makeClient(offline.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, offline.clock.time);
    const t0 = Date.now();
    const res = await getThreadState(lea, 'thread0001');
    const elapsed = Date.now() - t0;
    assert.equal(res.status, 200);
    assert.ok(elapsed < 2000, `hydratation hors ligne bornee (${elapsed} ms)`);
    assert.deepEqual(res.data.messages, []);
    assert.equal(res.data.historyUnavailable, true);
    assert.equal(res.data.lastError, null);
  } finally {
    await offline.close();
  }
});

test('discussions : delais par defaut 900000 ms et hydratation 4000/10000 ms', async () => {
  assert.equal(DEFAULT_TASK_TIMEOUT_MS, 900000);
  assert.equal(DEFAULT_HISTORY_TIMEOUT_MS, 4000);
  assert.equal(DEFAULT_HISTORY_REFRESH_MS, 10000);
});

test('discussions : nouvel envoi pendant la reprise et OpenCode 409 : reessais bornes et reprise conservee', async () => {
  const harness = await startPortal({
    portal: { taskTimeoutMs: 250, historyRefreshMs: 400 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    harness.fake.waitDelayMs = 1000;

    assert.equal((await sendThreadMessage(lea, thread.id, 'Premier tour long')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.busy, false);
    assert.equal(failed.recovering, true);
    assert.equal(
      readAccounts(harness).accounts.lea.threads[0].opencodeSessionId,
      'ses_test_1',
    );

    // OpenCode est encore occupe (409) quand l'utilisateur renvoie aussitot.
    harness.fake.waitDelayMs = 0;
    harness.fake.promptHandler = async () => ({ status: 409, body: { error: 'busy' } });
    const promptsBefore = harness.fake.requests.filter(
      (r) => r.method === 'POST' && /\/prompt$/.test(r.path),
    ).length;
    assert.equal((await sendThreadMessage(lea, thread.id, 'Pendant la reprise')).status, 202);
    const busy = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(busy.busy, false);
    assert.equal(busy.accountBusy, false);
    assert.match(busy.lastError, /travaille encore/);
    assert.equal(busy.recovering, true, 'reprise conservee apres 409');
    const promptsAfter = harness.fake.requests.filter(
      (r) => r.method === 'POST' && /\/prompt$/.test(r.path),
    ).length;
    assert.equal(promptsAfter - promptsBefore, 2, 'busyRetries=1 : deux tentatives, pas de boucle');
    assert.equal(
      readAccounts(harness).accounts.lea.threads[0].opencodeSessionId,
      'ses_test_1',
      'mapping conserve apres 409',
    );
    assert.ok(
      !harness.fake.requests.some(
        (r) => r.method === 'DELETE' && r.path.startsWith('/api/session/'),
      ),
      'aucun DELETE de session apres 409',
    );

    // La reponse du tour initial arrive enfin : l'hydratation la recupere.
    harness.fake.promptHandler = null;
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse initiale' }] },
      { type: 'user', content: [{ type: 'text', text: 'Premier tour long' }] },
    ];
    await new Promise((resolve) => setTimeout(resolve, 450));
    const recovered = await waitForThreadState(
      lea,
      thread.id,
      (state) => state.messages.length === 2 && state.recovering === false,
      3000,
    );
    assert.equal(recovered.messages[0].role, 'user');
    assert.equal(recovered.messages[0].text, 'Premier tour long');
    assert.equal(recovered.messages[1].role, 'assistant');
    assert.equal(recovered.messages[1].text, 'Reponse initiale');
    assert.equal(recovered.recovering, false);
    assert.equal(recovered.lastError, null);
  } finally {
    await harness.close();
  }
});

test('discussions : 404 sur GET message efface le mapping sans historyUnavailable en boucle', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    assert.equal(
      readAccounts(harness).accounts.lea.threads[0].opencodeSessionId,
      'ses_test_1',
    );
    harness.fake.messageHandler = async () => ({ status: 404, body: { error: 'not found' } });
    const countMessageCalls = () =>
      harness.fake.requests.filter(
        (r) => r.method === 'GET' && /\/message$/.test(r.path),
      ).length;
    const callsBefore = countMessageCalls();

    const res = await getThreadState(lea, thread.id);
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.messages, []);
    assert.equal(res.data.historyUnavailable, false, 'pas de boucle Historique indisponible');
    assert.equal(res.data.recovering, false);
    assert.match(res.data.lastError, /disparu/i);
    assert.equal(
      readAccounts(harness).accounts.lea.threads[0].opencodeSessionId,
      null,
      'mapping efface sur 404 d hydratation',
    );
    await waitForCondition(
      () =>
        harness.fake.requests.some(
          (r) => r.method === 'DELETE' && r.path === '/api/session/ses_test_1',
        ),
      3000,
    );
    assert.equal(countMessageCalls(), callsBefore + 1);
    const again = await getThreadState(lea, thread.id);
    assert.equal(again.status, 200);
    assert.deepEqual(again.data.messages, []);
    assert.equal(again.data.historyUnavailable, false);
    assert.equal(countMessageCalls(), callsBefore + 1, 'aucun nouvel appel apres effacement');
  } finally {
    await harness.close();
  }
});

test('discussions : un POST pendant une hydratation lente ne perd pas le message utilisateur', async () => {
  const harness = await startPortal({
    portal: { requestTimeoutMs: 5000, historyTimeoutMs: 4000, historyRefreshMs: 5000 },
  });
  let releaseGate = null;
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    const stale = [
      { type: 'assistant', content: [{ type: 'text', text: 'Ancienne reponse' }] },
      { type: 'user', content: [{ type: 'text', text: 'Ancien message' }] },
    ];
    let firstMessageRequest = true;
    harness.fake.messageHandler = async () => {
      if (firstMessageRequest) {
        firstMessageRequest = false;
        await new Promise((resolve) => {
          releaseGate = resolve;
        });
        return { status: 200, body: { data: stale } };
      }
      return null;
    };
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse finale' }] },
      { type: 'user', content: [{ type: 'text', text: 'Message pendant hydratation' }] },
    ];

    // Hydratation lente declenchee par GET state sur un fil vide.
    const pending = getThreadState(lea, thread.id);
    await waitForCondition(() => typeof releaseGate === 'function', 3000);

    // Un tour demarre et se termine pendant que l'hydratation est en vol.
    assert.equal(
      (await sendThreadMessage(lea, thread.id, 'Message pendant hydratation')).status,
      202,
    );
    const done = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(done.messages.length, 2);
    assert.equal(done.messages[0].text, 'Message pendant hydratation');
    assert.equal(done.messages[1].text, 'Reponse finale');

    // L'hydratation tardive (donnees perimees) ne doit rien ecraser.
    releaseGate();
    const late = await pending;
    assert.equal(late.status, 200);
    assert.equal(late.data.messages.length, 2);
    assert.equal(late.data.messages[0].text, 'Message pendant hydratation');
    assert.equal(late.data.messages[1].text, 'Reponse finale');
    assert.ok(!late.text.includes('Ancien message'));
  } finally {
    if (releaseGate) releaseGate();
    harness.fake.messageHandler = null;
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 20. Tour sans reponse assistant (limite d'etapes / outil bloque)
// ---------------------------------------------------------------------------

test('discussions : un tour termine sans reponse assistant pose un avertissement clair', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Identifie cette voiture' }] },
    ];
    const thread = (await createThread(lea)).data.thread;
    assert.equal(
      (await sendThreadMessage(lea, thread.id, 'Identifie cette voiture')).status,
      202,
    );
    const done = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(done.busy, false);
    assert.equal(done.recovering, false, 'recovering reste faux apres un tour termine');
    assert.match(done.lastError, /s'est arrêté sans répondre/);
    assert.match(done.lastError, /limite d'étapes ou outil bloqué/);
    assert.match(done.lastError, /Reformulez ou simplifiez la demande/);
    assert.equal(done.messages.length, 1);
    assert.equal(done.messages[0].role, 'user');

    const app = await lea.get(`/app?thread=${encodeURIComponent(thread.id)}`);
    assert.equal(app.status, 200);
    assert.ok(app.text.includes('outil bloqué'));
    assert.ok(app.text.includes('arrêté sans répondre'));
  } finally {
    await harness.close();
  }
});

test('discussions : un tour avec reponse assistant ne pose aucun avertissement', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: "C'est une Citroën 2CV." }] },
      { type: 'user', content: [{ type: 'text', text: 'Identifie cette voiture' }] },
    ];
    const thread = (await createThread(lea)).data.thread;
    assert.equal(
      (await sendThreadMessage(lea, thread.id, 'Identifie cette voiture')).status,
      202,
    );
    const done = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(done.busy, false);
    assert.equal(done.recovering, false);
    assert.equal(done.lastError, null);
    assert.equal(done.messages.length, 2);
    assert.equal(done.messages[1].role, 'assistant');
  } finally {
    await harness.close();
  }
});

test('discussions : hydratation sans reponse assistant pose l avertissement, pas pour un fil repondu ou vide', async () => {
  const harness = await startPortal({ portal: { historyRefreshMs: 50 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const emptyThread = (await createThread(lea)).data.thread;
    const brokenThread = (await createThread(lea)).data.thread;
    const okThread = (await createThread(lea)).data.thread;
    const sessions = readAccounts(harness).accounts.lea.threads;
    const sessionOf = (id) => sessions.find((t) => t.id === id).opencodeSessionId;
    const emptySession = sessionOf(emptyThread.id);
    const brokenSession = sessionOf(brokenThread.id);
    const okSession = sessionOf(okThread.id);
    harness.fake.messageData = (sessionId) => {
      if (sessionId === brokenSession) {
        return [{ type: 'user', content: [{ type: 'text', text: 'Identifie cette voiture' }] }];
      }
      if (sessionId === okSession) {
        return [
          { type: 'assistant', content: [{ type: 'text', text: "C'est une 2CV." }] },
          { type: 'user', content: [{ type: 'text', text: 'Et celle-ci ?' }] },
        ];
      }
      return [];
    };

    const empty = await getThreadState(lea, emptyThread.id);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.data.messages, []);
    assert.equal(empty.data.lastError, null, 'fil vide : aucun avertissement');
    assert.equal(empty.data.busy, false);

    const broken = await getThreadState(lea, brokenThread.id);
    assert.equal(broken.status, 200);
    assert.equal(broken.data.messages.length, 1);
    assert.equal(broken.data.messages[0].role, 'user');
    assert.equal(broken.data.recovering, false);
    assert.equal(broken.data.busy, false);
    assert.match(broken.data.lastError, /s'est arrêté sans répondre/);
    assert.match(broken.data.lastError, /Reformulez ou simplifiez la demande/);

    const ok = await getThreadState(lea, okThread.id);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.messages.length, 2);
    assert.equal(ok.data.messages[1].role, 'assistant');
    assert.equal(ok.data.lastError, null, 'fil repondu : aucun avertissement');
    assert.equal(ok.data.recovering, false);
    assert.ok(emptySession && brokenSession && okSession);
  } finally {
    await harness.close();
  }
});

test('discussions : hydratation OpenCode 2.6.4 user texte plat + assistant content en [user, assistant]', async () => {
  const harness = await startPortal({ portal: { historyRefreshMs: 50 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse assistant' }] },
      { type: 'user', text: 'Question utilisateur' },
    ];
    const state = await getThreadState(lea, thread.id);
    assert.equal(state.status, 200);
    assert.deepEqual(state.data.messages, [
      { role: 'user', text: 'Question utilisateur' },
      { role: 'assistant', text: 'Reponse assistant' },
    ]);
    assert.equal(state.data.lastError, null, 'fil repondu : aucun avertissement');
  } finally {
    await harness.close();
  }
});

test('discussions : hydratation OpenCode 2.6.4 user texte plat seul en [user] avec avertissement', async () => {
  const harness = await startPortal({ portal: { historyRefreshMs: 50 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    harness.fake.messageData = [{ type: 'user', text: 'Question sans reponse' }];
    const state = await getThreadState(lea, thread.id);
    assert.equal(state.status, 200);
    assert.deepEqual(state.data.messages, [
      { role: 'user', text: 'Question sans reponse' },
    ]);
    assert.match(state.data.lastError, /s'est arrêté sans répondre/);
    assert.match(state.data.lastError, /Reformulez ou simplifiez la demande/);
  } finally {
    await harness.close();
  }
});

test('discussions : hydratation OpenCode 2.6.4 user texte plat suivi d une reponse : aucun avertissement', async () => {
  const harness = await startPortal({ portal: { historyRefreshMs: 50 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Voici la reponse' }] },
      { type: 'user', text: 'Voici ma question' },
    ];
    const state = await getThreadState(lea, thread.id);
    assert.equal(state.status, 200);
    assert.equal(state.data.messages.length, 2);
    assert.equal(state.data.messages[0].role, 'user');
    assert.equal(state.data.messages[0].text, 'Voici ma question');
    assert.equal(state.data.messages[1].role, 'assistant');
    assert.equal(state.data.messages[1].text, 'Voici la reponse');
    assert.equal(state.data.lastError, null, 'reponse presente : aucun avertissement');
  } finally {
    await harness.close();
  }
});

test('discussions : une reponse arrivee apres l avertissement d hydratation remplace le fil', async () => {
  const harness = await startPortal({ portal: { historyRefreshMs: 50 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    const countMessageCalls = () =>
      harness.fake.requests.filter(
        (r) => r.method === 'GET' && /\/message$/.test(r.path),
      ).length;

    harness.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Identifie cette voiture' }] },
    ];
    const warned = await getThreadState(lea, thread.id);
    assert.equal(warned.status, 200);
    assert.equal(warned.data.messages.length, 1);
    assert.equal(warned.data.recovering, false);
    assert.match(warned.data.lastError, /s'est arrêté sans répondre/);
    const callsAfterWarning = countMessageCalls();

    // La vraie reponse arrive plus tard : au-dela du TTL, l'hydratation doit
    // reinterroger OpenCode malgre l'avertissement et remplacer le fil.
    await new Promise((resolve) => setTimeout(resolve, 80));
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: "C'est une Citroën 2CV." }] },
      { type: 'user', content: [{ type: 'text', text: 'Identifie cette voiture' }] },
    ];
    const replied = await getThreadState(lea, thread.id);
    assert.equal(replied.status, 200);
    assert.ok(countMessageCalls() > callsAfterWarning, 'hydratation reinterrogee apres TTL');
    assert.equal(replied.data.messages.length, 2);
    assert.equal(replied.data.messages[0].role, 'user');
    assert.equal(replied.data.messages[1].role, 'assistant');
    assert.equal(replied.data.messages[1].text, "C'est une Citroën 2CV.");
    assert.equal(replied.data.lastError, null, 'avertissement efface par la reponse');
    assert.equal(replied.data.recovering, false);
  } finally {
    await harness.close();
  }
});

test('discussions : reprise, session encore occupee garde l erreur existante ; idle sans texte pose l avertissement', async () => {
  const harness = await startPortal({
    portal: { taskTimeoutMs: 250, requestTimeoutMs: 5000, historyRefreshMs: 120 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    const sid = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    harness.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Tour long' }] },
    ];
    harness.fake.sessionInfo = {
      [sid]: { id: sid, time: { created: 1000, updated: 2000, busy: 3000, idle: 2000 } },
    };
    harness.fake.waitDelayMs = 1000;

    assert.equal((await sendThreadMessage(lea, thread.id, 'Tour long')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.busy, false);
    assert.equal(failed.recovering, true);
    assert.match(failed.lastError, /plus de temps/);

    // Session encore occupee : la reprise continue et l'erreur existante
    // n'est pas remplacee par l'avertissement d'hydratation.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const busy = await getThreadState(lea, thread.id);
    assert.equal(busy.status, 200);
    assert.equal(busy.data.recovering, true, 'session occupee : reprise maintenue');
    assert.match(busy.data.lastError, /plus de temps/, 'erreur existante non ecrasee');
    assert.ok(!/s'est arrêté sans répondre/.test(busy.data.lastError));

    // Session au repos et toujours aucun texte assistant : on conclut.
    harness.fake.sessionInfo[sid] = {
      id: sid,
      time: { created: 1000, updated: 4000, busy: 2000, idle: 4000 },
    };
    await new Promise((resolve) => setTimeout(resolve, 150));
    const finished = await waitForThreadState(
      lea,
      thread.id,
      (state) => state.recovering === false && !state.busy,
      4000,
    );
    assert.equal(finished.recovering, false);
    assert.match(finished.lastError, /s'est arrêté sans répondre/);
    assert.equal(finished.messages.length, 1);
    assert.equal(finished.messages[0].role, 'user');
  } finally {
    await harness.close();
  }
});

test('discussions : reprise, session idle avec reponse assistant donne un fil complet sans avertissement', async () => {
  const harness = await startPortal({
    portal: { taskTimeoutMs: 250, requestTimeoutMs: 5000, historyRefreshMs: 120 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    const sid = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    harness.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Tour long' }] },
    ];
    harness.fake.sessionInfo = {
      [sid]: { id: sid, time: { created: 1000, updated: 2000, busy: 3000, idle: 2000 } },
    };
    harness.fake.waitDelayMs = 1000;

    assert.equal((await sendThreadMessage(lea, thread.id, 'Tour long')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.recovering, true);
    assert.match(failed.lastError, /plus de temps/);

    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse enfin' }] },
      { type: 'user', content: [{ type: 'text', text: 'Tour long' }] },
    ];
    harness.fake.sessionInfo[sid] = {
      id: sid,
      time: { created: 1000, updated: 4000, busy: 2000, idle: 4000 },
    };
    await new Promise((resolve) => setTimeout(resolve, 150));
    const recovered = await waitForThreadState(
      lea,
      thread.id,
      (state) => state.recovering === false && !state.busy,
      4000,
    );
    assert.equal(recovered.messages.length, 2);
    assert.equal(recovered.messages[0].role, 'user');
    assert.equal(recovered.messages[1].role, 'assistant');
    assert.equal(recovered.messages[1].text, 'Reponse enfin');
    assert.equal(recovered.recovering, false);
    assert.equal(recovered.lastError, null);
  } finally {
    await harness.close();
  }
});

test('discussions : reprise bornee quand l etat occupee de la session reste indeterminable', async () => {
  const harness = await startPortal({
    portal: {
      taskTimeoutMs: 250,
      requestTimeoutMs: 5000,
      historyRefreshMs: 60,
      recoveryMaxProbes: 2,
    },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    harness.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Tour long' }] },
    ];
    // Aucune sessionInfo : GET /api/session/<id> repond 404 (etat indetermine).
    harness.fake.waitDelayMs = 1000;

    assert.equal((await sendThreadMessage(lea, thread.id, 'Tour long')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.recovering, true);

    const finished = await waitForThreadState(
      lea,
      thread.id,
      (state) => state.recovering === false && !state.busy,
      5000,
    );
    assert.equal(finished.recovering, false, 'reprise bornee : pas d attente infinie');
    assert.match(finished.lastError, /s'est arrêté sans répondre/);
  } finally {
    await harness.close();
  }
});

test('discussions : reprise, reponse publiee entre la lecture precedente et la sonde : aucun faux avertissement', async () => {
  const harness = await startPortal({
    portal: { taskTimeoutMs: 250, requestTimeoutMs: 5000, historyRefreshMs: 120 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    const sid = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    const userOnly = [{ type: 'user', content: [{ type: 'text', text: 'Tour long' }] }];
    const withReply = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse juste a temps' }] },
      { type: 'user', content: [{ type: 'text', text: 'Tour long' }] },
    ];
    harness.fake.messageData = userOnly;
    harness.fake.sessionInfo = {
      [sid]: { id: sid, time: { created: 1000, updated: 2000, busy: 3000, idle: 2000 } },
    };
    harness.fake.waitDelayMs = 1000;

    assert.equal((await sendThreadMessage(lea, thread.id, 'Tour long')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.recovering, true);
    assert.match(failed.lastError, /plus de temps/);

    // La reponse devient disponible au moment exact de la sonde de session
    // (qui repond "au repos") : la relecture des messages posterieure a la
    // sonde doit la voir et ne jamais poser l'avertissement.
    let replyReady = false;
    let probeCalls = 0;
    harness.fake.sessionInfo = (sessionId) => {
      if (sessionId !== sid) return undefined;
      probeCalls += 1;
      replyReady = true;
      return { id: sid, time: { created: 1000, updated: 4000, busy: 2000, idle: 4000 } };
    };
    harness.fake.messageData = () => (replyReady ? withReply : userOnly);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const state = await getThreadState(lea, thread.id);
    assert.equal(state.status, 200);
    assert.ok(probeCalls > 0, 'sonde de session interrogee');
    assert.equal(state.data.messages.length, 2);
    assert.equal(state.data.messages[0].role, 'user');
    assert.equal(state.data.messages[1].role, 'assistant');
    assert.equal(state.data.messages[1].text, 'Reponse juste a temps');
    assert.equal(state.data.lastError, null, 'aucun avertissement sur instantane perime');
    assert.equal(state.data.recovering, false);
  } finally {
    await harness.close();
  }
});

test('discussions : fil sans reponse et session idle : plus aucun appel GET /message apres conclusion', async () => {
  const harness = await startPortal({ portal: { historyRefreshMs: 50 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    const sid = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    harness.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Identifie cette voiture' }] },
    ];
    harness.fake.sessionInfo = {
      [sid]: { id: sid, time: { created: 1000, updated: 4000, busy: 2000, idle: 4000 } },
    };
    const countMessageCalls = () =>
      harness.fake.requests.filter(
        (r) => r.method === 'GET' && /\/message$/.test(r.path),
      ).length;

    const first = await getThreadState(lea, thread.id);
    assert.equal(first.status, 200);
    assert.match(first.data.lastError, /s'est arrêté sans répondre/);
    const afterFirst = countMessageCalls();
    assert.equal(afterFirst, 1);

    await new Promise((resolve) => setTimeout(resolve, 80));
    const second = await getThreadState(lea, thread.id);
    assert.match(second.data.lastError, /s'est arrêté sans répondre/);
    assert.equal(second.data.messages.length, 1);
    assert.equal(second.data.recovering, false);
    const afterSecond = countMessageCalls();
    assert.ok(afterSecond > afterFirst, 'une relecture apres TTL avant conclusion');

    await new Promise((resolve) => setTimeout(resolve, 80));
    const third = await getThreadState(lea, thread.id);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const fourth = await getThreadState(lea, thread.id);
    assert.equal(
      countMessageCalls(),
      afterSecond,
      'session idle constatee : plus aucun GET /message aux requetes suivantes',
    );
    assert.match(third.data.lastError, /s'est arrêté sans répondre/);
    assert.match(fourth.data.lastError, /s'est arrêté sans répondre/);
    assert.equal(fourth.data.messages.length, 1);
    assert.equal(fourth.data.recovering, false);
  } finally {
    await harness.close();
  }
});

test('discussions : fil sans reponse et session encore occupee : les essais continuent', async () => {
  const harness = await startPortal({ portal: { historyRefreshMs: 50 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    const sid = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    harness.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Identifie cette voiture' }] },
    ];
    harness.fake.sessionInfo = {
      [sid]: { id: sid, time: { created: 1000, updated: 2000, busy: 3000, idle: 2000 } },
    };
    const countMessageCalls = () =>
      harness.fake.requests.filter(
        (r) => r.method === 'GET' && /\/message$/.test(r.path),
      ).length;

    const first = await getThreadState(lea, thread.id);
    assert.match(first.data.lastError, /s'est arrêté sans répondre/);
    const afterFirst = countMessageCalls();

    await new Promise((resolve) => setTimeout(resolve, 80));
    const second = await getThreadState(lea, thread.id);
    const afterSecond = countMessageCalls();
    assert.ok(afterSecond > afterFirst, 'session occupee : nouvel essai apres TTL');
    assert.match(second.data.lastError, /s'est arrêté sans répondre/);

    await new Promise((resolve) => setTimeout(resolve, 80));
    const third = await getThreadState(lea, thread.id);
    assert.ok(
      countMessageCalls() > afterSecond,
      'session encore occupee : les essais continuent',
    );
    assert.match(third.data.lastError, /s'est arrêté sans répondre/);
    assert.equal(third.data.recovering, false);
  } finally {
    await harness.close();
  }
});

test('discussions : nouvelle session remet a zero tout l etat du fil (messages, erreurs, reprise, compteurs)', async () => {
  const harness = await startPortal({ portal: { historyRefreshMs: 50 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    const sid = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    harness.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Identifie cette voiture' }] },
    ];
    harness.fake.sessionInfo = {
      [sid]: { id: sid, time: { created: 1000, updated: 4000, busy: 2000, idle: 4000 } },
    };
    // Amene le fil dans l'etat avertissement pose + session idle constatee.
    await getThreadState(lea, thread.id);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const settled = await getThreadState(lea, thread.id);
    assert.match(settled.data.lastError, /s'est arrêté sans répondre/);
    assert.equal(settled.data.messages.length, 1);

    const csrf = await pageCsrf(lea);
    const reset = await lea.post('/api/me/new-session', { json: {}, csrf });
    assert.equal(reset.status, 200);
    assert.equal(
      readAccounts(harness).accounts.lea.threads[0].opencodeSessionId,
      null,
      'mapping OpenCode efface',
    );

    const state = await getThreadState(lea, thread.id);
    assert.equal(state.status, 200);
    assert.deepEqual(state.data.messages, []);
    assert.equal(state.data.lastError, null, 'avertissement efface');
    assert.equal(state.data.recovering, false);
    assert.equal(state.data.historyUnavailable, false);
    assert.equal(state.data.busy, false);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const again = await getThreadState(lea, thread.id);
    assert.equal(again.data.lastError, null);
    assert.deepEqual(again.data.messages, []);
    assert.equal(again.data.recovering, false);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 18. Refonte visuelle phase 1 : parseur Markdown maison et socle /app
// ---------------------------------------------------------------------------

function makeFakeDocument() {
  return {
    createElement(tag) {
      return {
        nodeType: 1,
        tagName: String(tag).toLowerCase(),
        className: '',
        attributes: {},
        children: [],
        _text: '',
        get textContent() {
          if (this.children.length === 0) return this._text;
          return this._text + this.children.map((child) => child.textContent || '').join('');
        },
        set textContent(value) {
          this._text = String(value == null ? '' : value);
          this.children = [];
        },
        setAttribute(name, value) {
          this.attributes[String(name)] = String(value);
        },
        getAttribute(name) {
          return Object.prototype.hasOwnProperty.call(this.attributes, String(name))
            ? this.attributes[String(name)]
            : null;
        },
        appendChild(child) {
          this.children.push(child);
          return child;
        },
      };
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text == null ? '' : text) };
    },
  };
}

function walkFakeNodes(nodes, visit) {
  for (const node of nodes) {
    visit(node);
    if (node && Array.isArray(node.children)) walkFakeNodes(node.children, visit);
  }
}

function collectFakeTags(nodes) {
  const tags = [];
  walkFakeNodes(nodes, (node) => {
    if (node && node.nodeType === 1) tags.push(node.tagName);
  });
  return tags;
}

function collectFakeText(nodes) {
  let text = '';
  walkFakeNodes(nodes, (node) => {
    if (node && node.nodeType === 3) text += node.textContent;
    if (node && node.nodeType === 1 && node.children.length === 0 && node._text) {
      text += node._text;
    }
  });
  return text;
}

test('Markdown maison : titres, listes, styles, code, citations, liens http(s) et echappement hostile', () => {
  const source = fs.readFileSync(
    new URL('../opencode_vscode/family-portal/markdown.js', import.meta.url),
    'utf8',
  );
  assert.ok(!source.includes('innerHTML'), 'markdown.js ne doit pas utiliser innerHTML');
  const context = vm.createContext({});
  vm.runInContext(source, context, { filename: 'markdown.js' });
  const md = context.AtelierMarkdown;
  assert.ok(md && typeof md.renderMarkdown === 'function');
  assert.ok(md && typeof md.parseMarkdown === 'function');

  assert.equal(md.safeUrl('https://example.org/x'), 'https://example.org/x');
  assert.equal(md.safeUrl('http://example.org/x'), 'http://example.org/x');
  assert.equal(md.safeUrl('javascript:alert(1)'), '');
  assert.equal(md.safeUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(md.safeUrl('http://exa\nmple.org/x'), '');
  assert.equal(md.safeUrl('https://exa mple.org/x'), '');

  const doc = makeFakeDocument();
  const hostile = [
    '# Titre <script>alert(1)</script>',
    '',
    '<img src=x onerror=alert(1)>',
    '',
    '<svg onload=alert(1)></svg><iframe srcdoc="<script>alert(1)</script>"></iframe>',
    '',
    '<a href="javascript:alert(1)" onclick="alert(2)">danger</a>',
    '',
    '[clic](javascript:alert(1)) [data](data:text/html,<script>alert(9)</script>) [http](http://example.org/insecure) [ok](https://example.org/a?b=1&c=2) <https://example.com/x>',
    '',
    'Entites &lt;b&gt; et &amp; restent du texte.',
    '',
    '```html',
    '<img src=y onerror=1>',
    '```',
    '',
    '> citation **gras** *ital* `code`',
  ].join('\n');
  // La fixture contient bien du HTML et du JS actifs, pas seulement du texte inerte.
  assert.match(hostile, /<script>alert\(1\)<\/script>/);
  assert.match(hostile, /onerror=alert\(1\)/);
  assert.match(hostile, /onload=alert\(1\)/);
  assert.match(hostile, /javascript:alert\(1\)/);
  assert.match(hostile, /srcdoc="<script>/);
  const nodes = md.renderMarkdown(doc, hostile);
  const tags = collectFakeTags(nodes);
  for (const forbidden of ['script', 'img', 'iframe', 'object', 'embed', 'style', 'svg']) {
    assert.ok(!tags.includes(forbidden), `balise interdite rendue: ${forbidden}`);
  }
  const allowedTags = new Set([
    'h1',
    'h2',
    'p',
    'a',
    'code',
    'pre',
    'blockquote',
    'strong',
    'em',
    'ul',
    'ol',
    'li',
    'hr',
    'br',
  ]);
  for (const tag of tags) {
    assert.ok(allowedTags.has(tag), `balise inattendue rendue depuis la fixture hostile: ${tag}`);
  }
  walkFakeNodes(nodes, (node) => {
    if (!node || node.nodeType !== 1) return;
    for (const [name, value] of Object.entries(node.attributes || {})) {
      assert.ok(!/^on/i.test(name), `attribut evenement rendu: ${name}`);
      assert.ok(
        !['src', 'srcdoc', 'style'].includes(String(name).toLowerCase()),
        `attribut dangereux rendu: ${name}`,
      );
      assert.ok(!/^\s*javascript:/i.test(String(value)), `URL javascript rendue: ${value}`);
      assert.ok(!/^\s*data:/i.test(String(value)), `URL data rendue: ${value}`);
    }
  });
  const text = collectFakeText(nodes);
  assert.ok(text.includes('<img src=x onerror=alert(1)>'), 'HTML texte conserve et echappe');
  assert.ok(text.includes('javascript:alert(1)'), 'javascript: reste du texte');
  assert.ok(text.includes('&lt;b&gt;'), 'entites non decodees');
  assert.ok(text.includes('<img src=y onerror=1>'), 'code fence conserve en texte');
  assert.ok(text.includes('<svg onload=alert(1)>'), 'svg actif conserve en texte');
  assert.ok(text.includes('data:text/html'), 'data: reste du texte');

  const anchors = [];
  walkFakeNodes(nodes, (node) => {
    if (node && node.nodeType === 1 && node.tagName === 'a') anchors.push(node);
  });
  assert.deepEqual(
    anchors.map((anchor) => anchor.attributes.href),
    [
      'http://example.org/insecure',
      'https://example.org/a?b=1&c=2',
      'https://example.com/x',
    ],
    'seuls http:// et https:// deviennent des ancres (javascript: et data: refuses)',
  );
  for (const anchor of anchors) {
    assert.match(anchor.attributes.href, /^https?:\/\//);
    assert.equal(anchor.attributes.rel, 'noopener noreferrer');
    assert.equal(anchor.attributes.target, '_blank');
  }

  const rich = md.renderMarkdown(
    makeFakeDocument(),
    [
      '## Sous-titre',
      '',
      '- un',
      '- deux',
      '',
      '1. premier',
      '2. second',
      '',
      '**gras** et *ital* et `code inline`',
      '',
      '```js',
      'const x = 1;',
      '```',
      '',
      '> une citation',
      '',
      '---',
    ].join('\n'),
  );
  const richTags = collectFakeTags(rich);
  for (const tag of ['h2', 'ul', 'ol', 'li', 'strong', 'em', 'code', 'pre', 'blockquote', 'hr']) {
    assert.ok(richTags.includes(tag), `balise attendue: ${tag}`);
  }
  let preText = '';
  walkFakeNodes(rich, (node) => {
    if (node && node.nodeType === 1 && node.tagName === 'code') preText += node.textContent;
  });
  assert.ok(preText.includes('const x = 1;'));
});

test('Markdown : image locale /api/me/files uniquement, alt echappe et liens intacts', () => {
  const source = fs.readFileSync(
    new URL('../opencode_vscode/family-portal/markdown.js', import.meta.url),
    'utf8',
  );
  assert.ok(!source.includes('innerHTML'), 'markdown.js ne doit pas utiliser innerHTML');
  const context = vm.createContext({});
  vm.runInContext(source, context, { filename: 'markdown.js' });
  const md = context.AtelierMarkdown;
  assert.ok(md && typeof md.safeImageUrl === 'function');
  assert.equal(md.safeImageUrl('/api/me/files/image-web.png'), '/api/me/files/image-web.png');
  assert.equal(md.safeImageUrl('/api/me/files/IMAGE.PNG'), '/api/me/files/IMAGE.PNG');
  for (const bad of [
    'https://example.org/x.png',
    'http://example.org/x.png',
    'data:image/png;base64,AAAA',
    '/api/me/files/../image-web.png',
    '/api/me/files/a/b.png',
    '/api/me/files/a%2Fb.png',
    '/api/me/files/image-web.png?x=1',
    '/api/me/files/image-web.png#x',
    '/api/me/files/schema.svg',
    '/api/me/files/page.html',
    '/api/me/files/.hidden.png',
    '/static/icon-192.png',
    'api/me/files/image-web.png',
  ]) {
    assert.equal(md.safeImageUrl(bad), '', `URL d image refusee attendue: ${bad}`);
  }

  const nodes = md.renderMarkdown(
    makeFakeDocument(),
    [
      '[lien](https://example.org/x)',
      '',
      '![Un chat](/api/me/files/image-web.png)',
      '',
      '![Photo distante](https://example.org/x.png)',
      '',
      '![Data](data:image/png;base64,AAAA)',
      '',
      '![Traversee](/api/me/files/../image-web.png)',
      '',
      '![Autre chemin](/static/icon-192.png)',
      '',
      '![Requete](/api/me/files/image-web.png?x=1)',
      '',
      '![Svg](/api/me/files/schema.svg)',
      '',
      '![Un \\] chat <script>alert(1)</script>](/api/me/files/image-web-2.png)',
    ].join('\n'),
  );
  const imgs = [];
  const anchors = [];
  walkFakeNodes(nodes, (node) => {
    if (!node || node.nodeType !== 1) return;
    if (node.tagName === 'img') imgs.push(node);
    if (node.tagName === 'a') anchors.push(node);
  });
  assert.equal(imgs.length, 2, 'deux images locales rendues');
  assert.equal(anchors.length, 1, 'le lien http reste rendu');
  assert.equal(anchors[0].attributes.href, 'https://example.org/x');
  assert.equal(imgs[0].attributes.src, '/api/me/files/image-web.png');
  assert.equal(imgs[0].attributes.alt, 'Un chat');
  assert.equal(imgs[0].attributes.loading, 'lazy');
  assert.equal(imgs[0].className, 'markdown-image');
  assert.equal(imgs[1].attributes.src, '/api/me/files/image-web-2.png');
  assert.equal(imgs[1].attributes.alt, 'Un ] chat <script>alert(1)</script>');
  assert.equal(imgs[1].attributes.loading, 'lazy');
  for (const img of imgs) {
    for (const [name, value] of Object.entries(img.attributes || {})) {
      assert.ok(!/^on/i.test(name), `attribut evenement rendu: ${name}`);
      assert.ok(
        !/^\s*(?:javascript|data):/i.test(String(value)),
        `valeur dangereuse rendue: ${value}`,
      );
    }
  }
  assert.ok(!collectFakeTags(nodes).includes('script'), 'aucune balise script');
  const text = collectFakeText(nodes);
  for (const literal of [
    '![Photo distante](https://example.org/x.png)',
    '![Data](data:image/png;base64,AAAA)',
    '![Traversee](/api/me/files/../image-web.png)',
    '![Autre chemin](/static/icon-192.png)',
    '![Requete](/api/me/files/image-web.png?x=1)',
    '![Svg](/api/me/files/schema.svg)',
  ]) {
    assert.ok(text.includes(literal), `texte litteral attendu: ${literal}`);
  }
});

test('Markdown maison : profondeur de recursion bornee pour les citations imbriquees', () => {
  const source = fs.readFileSync(
    new URL('../opencode_vscode/family-portal/markdown.js', import.meta.url),
    'utf8',
  );
  const context = vm.createContext({});
  vm.runInContext(source, context, { filename: 'markdown.js' });
  const md = context.AtelierMarkdown;
  const deepQuote = `${'> '.repeat(5000)}profond`;
  let parsed;
  assert.doesNotThrow(() => {
    parsed = md.parseMarkdown(deepQuote);
  }, 'une citation tres profonde ne doit pas deborder la pile');
  assert.ok(Array.isArray(parsed) && parsed.length > 0);
  const nodes = md.renderMarkdown(makeFakeDocument(), deepQuote);
  let maxQuoteDepth = 0;
  const visit = (list, depth) => {
    for (const node of list) {
      let nextDepth = depth;
      if (node && node.nodeType === 1 && node.tagName === 'blockquote') {
        nextDepth = depth + 1;
        if (nextDepth > maxQuoteDepth) maxQuoteDepth = nextDepth;
      }
      if (node && Array.isArray(node.children)) visit(node.children, nextDepth);
    }
  };
  visit(nodes, 0);
  assert.ok(maxQuoteDepth >= 1, 'la citation reste rendue');
  assert.ok(maxQuoteDepth <= 8, `profondeur maximale depassee: ${maxQuoteDepth}`);
  assert.ok(collectFakeText(nodes).includes('profond'), 'le texte profond est conserve');
});

test('UI phase 1 : correctifs de revue (horodatage direct, rendu robuste, focus, defilement, awaitingReply, URL, modale)', () => {
  const appSource = fs.readFileSync(
    new URL('../opencode_vscode/family-portal/app.js', import.meta.url),
    'utf8',
  );
  // 1. Horodatage uniquement sur evenement live (POST ou assistant pendant
  //    l'attente) ; aucune dependance a l'hydratation ni a un compteur.
  assert.ok(!appSource.includes('messageStamps[stampKey]'));
  assert.ok(!appSource.includes('historyHydrated'));
  assert.ok(!appSource.includes('maxSeenMessages'));
  assert.ok(!appSource.includes('awaitingBaseAssistantCount'));
  assert.ok(!appSource.includes('countAssistantMessages'));
  assert.match(appSource, /var AWAITING_MAX_MS = 960000;/);
  assert.match(appSource, /pendingSent = \{\s*text: sentText,\s*stamp: sentStamp,/);
  assert.match(appSource, /if \(stamp\) \{\s*var timeEl = document\.createElement\('time'\);/);
  const renderStart = appSource.indexOf('function renderMessages(');
  const renderEnd = appSource.indexOf('\n    function charLength(', renderStart);
  const renderBody = appSource.slice(renderStart, renderEnd);
  assert.ok(!renderBody.includes('prev.text === text'), 'le stamp live survit a un changement de texte');
  assert.match(renderBody, /var sameRole = Boolean\(prior && prior\.role === role\);/);
  assert.match(renderBody, /var priorLive = Boolean\(sameRole && prior\.live\);/);
  assert.match(
    renderBody,
    /if \(sameRole && \(prior\.live \|\| prior\.text === text\) && prior\.stamp\) \{[\s\S]*?stamp = prior\.stamp;/,
  );
  assert.match(
    renderBody,
    /role === 'assistant' &&\s*allowAssistantStamp &&\s*!priorLive &&\s*\(beyondBase \|\| !seen\)/,
  );
  assert.match(renderBody, /liveAssistant = true;/);
  assert.match(renderBody, /pendingSent\.threadId === selectedThreadId/);
  assert.match(renderBody, /pendingSent\.generation === viewGeneration/);
  assert.match(renderBody, /Array\.isArray\(awaitingContext\.base\)/);
  assert.match(renderBody, /var newFloor = Math\.min\(previous\.length, baseLength\);/);
  assert.match(renderBody, /for \(var p = list\.length - 1; p >= newFloor; p -= 1\)/);
  assert.match(renderBody, /!\(messageStamps\[p\] && messageStamps\[p\]\.stamp\)/);
  assert.match(renderBody, /if \(pendingIndex !== -1\) pendingSent = null;/);
  assert.match(renderBody, /var nextStamps = messageStamps\.slice\(\);/);
  assert.match(
    renderBody,
    /nextStamps\[s\] = \{\s*role: nextPrevious\[s\]\.role,\s*stamp: stamps\[s\] \|\| null,\s*text: nextPrevious\[s\]\.text,\s*live: Boolean\(stamps\[s\]\),\s*\};/,
  );
  assert.match(renderBody, /if \(copy !== null && copy === lastMessages\) return \{ liveAssistant: false \};/);
  assert.match(renderBody, /return \{ liveAssistant: liveAssistant \};/);
  assert.equal(
    (renderBody.match(/new Date\(\)/g) || []).length,
    1,
    'renderMessages ne cree une heure que pour un assistant live',
  );
  assert.ok(!/if \(pendingSent\) \{[\s\S]*?pendingSent = null;\s*\}/.test(renderBody), 'pas de purge hasardeuse');
  // 2. Parseur protege par try/catch et memoisation apres rendu complet.
  assert.match(
    appSource,
    /try \{\s*var nodes = markdown\.renderMarkdown\(document, raw\);[\s\S]*?\} catch \(err\) \{[\s\S]*?textEl\.textContent = raw;/,
  );
  assert.ok(renderBody.indexOf('lastMessages = copy;') > renderBody.indexOf('if (stick) scrollToBottom();'));
  // 3. Liste de pieces jointes reconstruite seulement si sa signature change.
  assert.match(appSource, /signature === attachSignature/);
  assert.match(appSource, /querySelectorAll\('\.attach-remove'\)/);
  // 4. Defilement automatique seulement si l'utilisateur etait pres du bas.
  assert.ok(!renderBody.includes('previousCount'));
  assert.match(renderBody, /if \(stick\) scrollToBottom\(\);/);
  // 5. awaitingReply borne : signaux terminaux + delai plafond + 409.
  assert.ok(appSource.includes('awaitingSawBusy'));
  assert.match(appSource, /function awaitingExpired\(\)/);
  assert.match(appSource, /Date\.now\(\) - awaitingContext\.startedAt >= AWAITING_MAX_MS/);
  const clearStart = appSource.indexOf('function clearAwaitingReply()');
  const clearEnd = appSource.indexOf('\n    function awaitingExpired(', clearStart);
  assert.match(
    appSource.slice(clearStart, clearEnd),
    /pendingSent = null;/,
    'clearAwaitingReply purge pendingSent',
  );
  // Course poll/POST : base capturee au submit et traitee a l'armement.
  assert.match(appSource, /var submitBase = previousMessages\.slice\(\);/);
  assert.match(appSource, /var submitThreadId = selectedThreadId;/);
  assert.match(appSource, /var submitGeneration = viewGeneration;/);
  assert.match(
    appSource,
    /submitThreadId === activeThreadId && submitGeneration === sendViewGeneration\s*\?\s*submitBase\s*:\s*\[\]/,
  );
  assert.match(appSource, /startedAt: sentStamp\.getTime\(\),\s*base: sendBase,/);
  assert.match(appSource, /generation: sendViewGeneration,\s*base: sendBase,/);
  assert.match(
    appSource,
    /if \(previousMessages\.length > sendBase\.length\) \{\s*lastMessages = null;\s*var raced = renderMessages\(previousMessages, 'Aucun message\.', true\);\s*if \(raced\.liveAssistant\) clearAwaitingReply\(\);/,
  );
  assert.match(appSource, /viewGeneration \+= 1;/);
  assert.match(appSource, /sendViewGeneration = viewGeneration;/);
  assert.match(
    appSource,
    /selectedThreadId !== activeThreadId \|\| viewGeneration !== sendViewGeneration/,
  );
  const resetStart = appSource.indexOf('function resetThreadView()');
  const resetEnd = appSource.indexOf('\n    function renderState(', resetStart);
  assert.match(appSource.slice(resetStart, resetEnd), /viewGeneration \+= 1;/, 'resetThreadView incremente la generation de vue');
  assert.match(appSource.slice(resetStart, resetEnd), /clearAwaitingReply\(\);/);
  assert.match(appSource.slice(resetStart, resetEnd), /renderMessages\(\[\], 'Aucun message\.'\);/);
  const resetRefreshStart = appSource.indexOf('function refreshThreads()');
  const resetRefreshEnd = appSource.indexOf('\n    function schedule(', resetRefreshStart);
  assert.match(
    appSource.slice(resetRefreshStart, resetRefreshEnd),
    /resetThreadView\(\);\s*restartPoll\(\);/,
    'refreshThreads relance le polling apres reset',
  );
  const renderStateStart = appSource.indexOf('function renderState(data)');
  const renderStateBody = appSource.slice(
    renderStateStart,
    appSource.indexOf('\n    function refreshThreads(', renderStateStart),
  );
  assert.ok(
    !/var wasBusy[^;]*;\s*awaitingReply = false;/.test(renderStateBody),
    'renderState ne remet plus awaitingReply a false sans preuve serveur',
  );
  assert.ok(
    !/function renderState\(data\) \{\s*(?:var [^\n]*\n\s*)*clearAwaitingReply\(\)/.test(appSource),
    'aucun clearAwaitingReply inconditionnel en tete de renderState',
  );
  assert.ok(renderStateBody.indexOf('clearAwaitingReply()') > renderStateBody.indexOf('if (renderResult.liveAssistant)'));
  assert.match(renderStateBody, /awaitingExpired\(\);/);
  assert.match(renderStateBody, /var renderResult = renderMessages\(/);
  assert.match(renderStateBody, /awaitingReply,\s*\);/);
  assert.match(renderStateBody, /if \(renderResult\.liveAssistant\) \{\s*clearAwaitingReply\(\);/);
  assert.match(renderStateBody, /else if \(data\.lastError\) \{\s*clearAwaitingReply\(\);/);
  assert.match(
    renderStateBody,
    /awaitingSawBusy && !busy && !accountBusy && !data\.recovering/,
    'awaitingReply reste arme tant que recovering est vrai',
  );
  const pollStart = appSource.indexOf('function poll()');
  const pollEnd = appSource.indexOf('\n    function restartPoll(', pollStart);
  assert.match(appSource.slice(pollStart, pollEnd), /awaitingExpired\(\)/, 'le plafond est verifie a chaque poll');
  const submitStart = appSource.indexOf('var sendViewGeneration = -1;');
  const submitEnd = appSource.indexOf('\n    var hashThread = locationThreadId();', submitStart);
  assert.match(
    appSource.slice(submitStart, submitEnd),
    /\.catch\(function \(err\) \{\s*if \(\s*err &&\s*err\.status === 409 &&\s*selectedThreadId === activeThreadId &&\s*viewGeneration === sendViewGeneration\s*\) \{\s*clearAwaitingReply\(\);/,
    'le 409 est traite dans le catch du POST avec fil et generation',
  );
  // 6. setLocationThread retire le parametre thread perime de la query et
  //    locationThreadId n'interprete plus ?thread= (seul le hash compte).
  assert.match(appSource, /params\.delete\('thread'\)/);
  assert.ok(!appSource.includes('window.location.pathname + window.location.search'));
  const locationStart = appSource.indexOf('function locationThreadId()');
  const locationEnd = appSource.indexOf('\n    function setLocationThread(', locationStart);
  const locationBody = appSource.slice(locationStart, locationEnd);
  assert.ok(!locationBody.includes("params.get('thread')"));
  assert.match(locationBody, /window\.location\.hash/);
  // 7. Modale : focus initial sur Annuler, piege de focus, focus rendu au declencheur.
  assert.match(appSource, /confirmCancel\.focus\(\)/);
  assert.ok(!appSource.includes('confirmOk.focus()'));
  assert.match(appSource, /trapConfirmFocus\(event\)/);
  assert.match(appSource, /confirmTrigger = document\.activeElement/);
  assert.match(appSource, /trigger\.focus\(\)/);
});

test('UI phase 1 : /app moderne, themes, Markdown statique, CSP et manifest synchronises', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);

    const app = await admin.get('/app');
    assert.equal(app.status, 200);
    assert.equal(app.headers.get('content-security-policy'), CSP);
    assert.match(app.text, /<meta name="theme-color" content="#2563eb">/);
    assert.match(app.text, /<meta name="color-scheme" content="light dark">/);
    for (const option of ['light', 'dark', 'system']) {
      assert.ok(app.text.includes(`data-theme-option="${option}"`), `theme ${option}`);
    }
    for (const option of ['blue', 'violet', 'amber']) {
      assert.ok(app.text.includes(`data-accent-option="${option}"`), `accent ${option}`);
    }
    const markdownIndex = app.text.indexOf('<script src="/static/markdown.js" defer></script>');
    const appIndex = app.text.indexOf('<script src="/static/app.js" defer></script>');
    assert.ok(markdownIndex > 0, 'markdown.js charge');
    assert.ok(appIndex > markdownIndex, 'markdown.js charge avant app.js');
    for (const id of [
      'drawer-toggle',
      'threads-panel',
      'thread-title',
      'messages',
      'typing',
      'chat-form',
      'attach-input',
      'attach-list',
      'rename-form',
      'toasts',
      'confirm-dialog',
    ]) {
      assert.ok(app.text.includes(`id="${id}"`), `element ${id}`);
    }
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(app.text), 'aucun script inline');
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(app.text), 'aucun attribut evenement inline');

    const markdownRes = await admin.get('/static/markdown.js');
    assert.equal(markdownRes.status, 200);
    assert.match(markdownRes.headers.get('content-type'), /javascript/);
    assert.equal(markdownRes.headers.get('x-content-type-options'), 'nosniff');

    const appJs = await admin.get('/static/app.js');
    assert.equal(appJs.status, 200);
    assert.ok(!appJs.text.includes('innerHTML'), 'aucun innerHTML dans app.js');
    assert.ok(
      !/(?:^|[^A-Za-z0-9_$])(?:window\s*\.\s*)?confirm\s*\(/m.test(appJs.text),
      'aucun appel confirm() (nu ou window.confirm) dans app.js',
    );
    assert.ok(
      !/(?:^|[^A-Za-z0-9_$])(?:window\s*\.\s*)?prompt\s*\(/m.test(appJs.text),
      'aucun appel prompt() (nu ou window.prompt) dans app.js',
    );
    assert.ok(appJs.text.includes('renderMarkdown'));
    assert.ok(appJs.text.includes('textContent'));
    assert.ok(appJs.text.includes('updateTyping'));
    assert.ok(app.text.includes("L'atelier travaille…"));
    assert.ok(app.text.includes('aria-label="Joindre un fichier"'), 'label Joindre accessible');

    // Phase 2 : #messages muet (role log sans aria-live), annonceur dedie,
    // toasts avec role=status et modale decrite.
    const messagesTagMatch = app.text.match(/<div id="messages"[^>]*>/);
    assert.ok(messagesTagMatch, 'balise #messages presente');
    assert.match(messagesTagMatch[0], /role="log"/);
    assert.match(messagesTagMatch[0], /aria-live="off"/, 'role log neutralise par aria-live=off');
    assert.ok(
      !/aria-live="(?:polite|assertive)"/.test(messagesTagMatch[0]),
      'aucune annonce live sur #messages',
    );
    assert.match(
      app.text,
      /<div id="live-announcer" class="sr-only" aria-live="polite" aria-atomic="true"><\/div>/,
    );
    assert.match(
      app.text,
      /<div id="toasts" class="toasts" role="status" aria-live="polite" aria-atomic="false"><\/div>/,
    );
    assert.match(
      app.text,
      /<div id="confirm-dialog"[^>]*aria-labelledby="confirm-title" aria-describedby="confirm-text"/,
    );
    assert.match(app.text, /<p id="confirm-text"/);

    // theme.js charge dans le <head> avant app.css, sans defer.
    const themeIndex = app.text.indexOf('<script src="/static/theme.js"></script>');
    const cssIndex = app.text.indexOf('<link rel="stylesheet" href="/static/app.css">');
    assert.ok(themeIndex > 0, 'theme.js charge sans defer');
    assert.ok(cssIndex > themeIndex, 'theme.js charge avant app.css');
    assert.match(app.text, /<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">/);

    const themeJs = await admin.get('/static/theme.js');
    assert.equal(themeJs.status, 200);
    assert.match(themeJs.headers.get('content-type'), /javascript/);
    assert.equal(themeJs.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(themeJs.text.includes('localStorage'));
    assert.ok(themeJs.text.includes('theme-color'));
    assert.ok(themeJs.text.includes('data-theme'));

    const pwaJs = await admin.get('/static/pwa.js');
    assert.equal(pwaJs.status, 200);
    assert.ok(pwaJs.text.includes('AtelierThemeCore'), 'pwa.js partage la logique de theme.js');
    assert.ok(!pwaJs.text.includes('THEME_COLORS'), 'pwa.js ne duplique pas la table de couleurs');

    const css = await admin.get('/static/app.css');
    assert.equal(css.status, 200);
    assert.ok(css.text.includes('[data-theme="dark"]'));
    assert.ok(css.text.includes('[data-accent="violet"]'));
    assert.ok(css.text.includes('[data-accent="amber"]'));
    assert.ok(!/https?:\/\//.test(css.text), 'aucune ressource externe dans app.css');
    assert.ok(!/@import\b/.test(css.text), 'aucun @import dans app.css');

    const manifestRes = await admin.get('/manifest.webmanifest');
    const manifest = JSON.parse(manifestRes.text);
    assert.equal(manifest.theme_color, '#2563eb', 'theme_color synchronise avec le meta');
    assert.equal(manifest.display, 'standalone');

    const sw = await admin.get('/sw.js');
    assert.ok(sw.text.includes('/static/markdown.js'));
    assert.match(sw.text, /const CACHE_NAME = 'atelier-static-v\d+'/);

    for (const pagePath of ['/app/files', '/admin', '/admin/files']) {
      const page = await admin.get(pagePath);
      assert.equal(page.status, 200, pagePath);
      assert.ok(page.text.includes('data-theme-option="dark"'), `themes sur ${pagePath}`);
      assert.ok(page.text.includes('data-accent-option="violet"'), `accents sur ${pagePath}`);
    }
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 21. Attente d'un tour long par tranches et rafraichissement force
// ---------------------------------------------------------------------------

test('discussions : tour long attendu par tranches de /wait sans repeter le prompt', async () => {
  assert.equal(DEFAULT_WAIT_SLICE_MS, 120000, 'tranche par defaut 120 s');
  const harness = await startPortal({
    portal: { taskTimeoutMs: 5000, waitSliceMs: 80 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Tour long termine' }] },
      { type: 'user', content: [{ type: 'text', text: 'Travail long' }] },
    ];
    const thread = (await createThread(lea)).data.thread;
    let waitCalls = 0;
    harness.fake.waitHandler = async () => {
      waitCalls += 1;
      if (waitCalls === 1) {
        // Premiere tranche : le serveur repond apres l'expiration du client.
        return { delay: 500, status: 200, body: {} };
      }
      return { status: 200, body: {} };
    };
    assert.equal((await sendThreadMessage(lea, thread.id, 'Travail long')).status, 202);
    const done = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(done.busy, false);
    assert.equal(done.recovering, false);
    assert.equal(done.lastError, null, 'aucun lastError apres tranches');
    assert.equal(done.messages[1].role, 'assistant');
    assert.equal(done.messages[1].text, 'Tour long termine');
    const waits = harness.fake.requests.filter(
      (r) => r.method === 'POST' && /\/wait$/.test(r.path),
    );
    assert.ok(waits.length >= 2, `au moins deux appels /wait (recu ${waits.length})`);
    const prompts = harness.fake.requests.filter(
      (r) => r.method === 'POST' && /\/prompt$/.test(r.path),
    );
    assert.equal(prompts.length, 1, 'un seul POST /prompt');
  } finally {
    await harness.close();
  }
});

test('OpenCode : un rejet fetch TypeError cause HeadersTimeoutError est classe timeout, pas injoignable', async () => {
  const harness = await startPortal({ portal: { taskTimeoutMs: 3000 } });
  const originalFetch = globalThis.fetch;
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    globalThis.fetch = async (url, init) => {
      if (typeof url === 'string' && /\/prompt$/.test(url)) {
        const err = new TypeError('fetch failed');
        err.cause = new Error('Headers Timeout Error');
        err.cause.name = 'HeadersTimeoutError'; throw err;
      }
      return originalFetch(url, init);
    };
    assert.equal((await sendThreadMessage(lea, thread.id, 'Headers trop lent')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.busy, false);
    assert.match(failed.lastError, /plus de temps/);
    assert.doesNotMatch(failed.lastError, /injoignable/);
    assert.equal(failed.recovering, true, 'timeout marque le fil en reprise');
  } finally {
    globalThis.fetch = originalFetch;
    await harness.close();
  }
});

test('rafraichissement : 401 sans session, 403 CSRF/Origin, 404 fil d un autre compte', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal(
      (await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status,
      303,
    );
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;

    const anon = makeClient(harness.baseUrl);
    const noSession = await anon.post(
      `/api/me/threads/${encodeURIComponent(thread.id)}/refresh`,
      { json: {}, csrf: 'jeton-quelconque' },
    );
    assert.equal(noSession.status, 401);

    assert.equal((await refreshThread(lea, thread.id, { csrf: null })).status, 403);
    assert.equal((await refreshThread(lea, thread.id, { csrf: 'mauvais-jeton' })).status, 403);
    assert.equal((await refreshThread(lea, thread.id, { origin: null })).status, 403);
    assert.equal(
      (await refreshThread(lea, thread.id, { origin: 'http://evil.example' })).status,
      403,
    );

    const foreign = await refreshThread(tom, thread.id);
    assert.equal(foreign.status, 404);
  } finally {
    await harness.close();
  }
});

test('rafraichissement : fil user seul + injoignable puis [user, assistant] sans nouveau prompt', async () => {
  const harness = await startPortal({ portal: { taskTimeoutMs: 2000 } });
  const originalFetch = globalThis.fetch;
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    globalThis.fetch = async (url, init) => {
      if (typeof url === 'string' && /\/wait$/.test(url)) {
        throw new TypeError('fetch failed');
      }
      return originalFetch(url, init);
    };
    assert.equal((await sendThreadMessage(lea, thread.id, 'Question perdue')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.busy, false);
    assert.match(failed.lastError, /injoignable/);
    globalThis.fetch = originalFetch;

    const countPrompts = () =>
      harness.fake.requests.filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path))
        .length;
    const promptsBefore = countPrompts();
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'text', text: 'Reponse retrouvee' }] },
      { type: 'user', content: [{ type: 'text', text: 'Question perdue' }] },
    ];
    const refreshed = await refreshThread(lea, thread.id);
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.data.ok, true);
    assert.equal(refreshed.data.threadId, thread.id);
    assert.equal(refreshed.data.title, 'Question perdue');
    assert.equal(refreshed.data.displayName, 'Lea');
    assert.equal(refreshed.data.role, 'member');
    assert.equal(refreshed.data.busy, false);
    assert.equal(refreshed.data.recovering, false);
    assert.equal(refreshed.data.lastError, null);
    assert.equal(refreshed.data.historyUnavailable, false);
    assert.deepEqual(refreshed.data.messages, [
      { role: 'user', text: 'Question perdue' },
      { role: 'assistant', text: 'Reponse retrouvee' },
    ]);
    assert.equal(countPrompts(), promptsBefore, 'aucun POST /prompt au rafraichissement');
  } finally {
    globalThis.fetch = originalFetch;
    await harness.close();
  }
});

test('rafraichissement : sonde session occupee puis au repos sans reponse assistant', async () => {
  const harness = await startPortal({
    portal: { taskTimeoutMs: 250, historyRefreshMs: 10000 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [
      { type: 'user', content: [{ type: 'text', text: 'Travail lent' }] },
    ];
    const thread = (await createThread(lea)).data.thread;
    harness.fake.promptHandler = async () => ({ delay: 400, status: 200, body: {} });
    assert.equal((await sendThreadMessage(lea, thread.id, 'Travail lent')).status, 202);
    const timedOut = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(timedOut.recovering, true);
    assert.match(timedOut.lastError, /plus de temps/);
    harness.fake.promptHandler = null;
    const countPrompts = () =>
      harness.fake.requests.filter((r) => r.method === 'POST' && /\/prompt$/.test(r.path))
        .length;
    const promptsBefore = countPrompts();

    // Session occupee : la reponse viendra, la reprise reprend sans erreur.
    harness.fake.sessionInfo = (sessionId) => ({
      id: sessionId,
      time: { busy: 2000, idle: 1000 },
    });
    const busyRefresh = await refreshThread(lea, thread.id);
    assert.equal(busyRefresh.status, 200);
    assert.equal(busyRefresh.data.recovering, true);
    assert.equal(busyRefresh.data.lastError, null);
    assert.equal(busyRefresh.data.messages.length, 1);
    assert.equal(busyRefresh.data.messages[0].text, 'Travail lent');
    assert.equal(countPrompts(), promptsBefore, 'aucun POST /prompt');

    // Session au repos sans reponse assistant : avertissement conclu une fois.
    harness.fake.sessionInfo = (sessionId) => ({
      id: sessionId,
      time: { busy: 1000, idle: 2000 },
    });
    const restRefresh = await refreshThread(lea, thread.id);
    assert.equal(restRefresh.status, 200);
    assert.equal(restRefresh.data.recovering, false);
    assert.match(restRefresh.data.lastError, /s'est arrêté sans répondre/);
    assert.match(restRefresh.data.lastError, /Reformulez ou simplifiez la demande/);
    assert.equal(restRefresh.data.messages.length, 1);
    assert.equal(countPrompts(), promptsBefore, 'aucun POST /prompt');
  } finally {
    await harness.close();
  }
});

test('rafraichissement : fil localement occupe renvoie l etat sans hydrater', async () => {
  const harness = await startPortal({ portal: { taskTimeoutMs: 5000 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    harness.fake.promptHandler = async () => ({ status: 200, body: {} });
    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    assert.equal((await sendThreadMessage(lea, thread.id, 'En cours')).status, 202);
    // Attendre que le POST /prompt soit accepte et que le long-poll /wait soit
    // engage (le fil est alors occupe avec promptAccepted=true).
    await waitForCondition(
      () =>
        harness.fake.requests.some(
          (r) => r.method === 'POST' && /\/wait$/.test(r.path),
        ),
      3000,
    );
    const countHydrationReads = () =>
      harness.fake.requests.filter(
        (r) =>
          r.method === 'GET' &&
          ((/\/message$/.test(r.path) && !/[?&]limit=10(&|$)/.test(r.search || '')) ||
            /^\/api\/session\/ses_test_\d+$/.test(r.path)),
      ).length;
    const countActivityReads = () =>
      harness.fake.requests.filter(
        (r) =>
          r.method === 'GET' &&
          /\/message$/.test(r.path) &&
          /[?&]limit=10(&|$)/.test(r.search || ''),
      ).length;
    const readsBefore = countHydrationReads();
    const activityBefore = countActivityReads();
    const refreshed = await refreshThread(lea, thread.id);
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.data.busy, true);
    assert.equal(refreshed.data.messages.length, 1);
    assert.equal(refreshed.data.messages[0].text, 'En cours');
    assert.equal(
      countHydrationReads(),
      readsBefore,
      'aucune sonde ni lecture historique pendant un fil occupe',
    );
    assert.equal(
      countActivityReads(),
      activityBefore + 1,
      'seule la lecture activite bornee est effectuee pendant le tour',
    );
    releaseWait();
    harness.fake.waitGate = null;
    const done = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(done.busy, false);
  } finally {
    await harness.close();
  }
});

test('coque /app : bouton Rafraichir, app.js appelle /refresh sans innerHTML', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    const app = await lea.get(`/app?thread=${encodeURIComponent(thread.id)}`);
    assert.equal(app.status, 200);
    assert.ok(app.text.includes('id="refresh-btn"'), 'bouton refresh-btn present');
    assert.ok(
      app.text.includes('aria-label="Rafraîchir la discussion"'),
      'aria-label du bouton Rafraichir',
    );
    assert.ok(/id="refresh-btn"[^>]*>\s*<svg/.test(app.text), 'icone SVG inline dans le bouton');
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(app.text), 'aucun script inline');
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(app.text), 'aucun attribut evenement inline');

    const js = await lea.get('/static/app.js');
    assert.equal(js.status, 200);
    assert.ok(!js.text.includes('innerHTML'), 'aucun innerHTML dans app.js');
    assert.ok(js.text.includes('/refresh'), 'app.js appelle la route /refresh');
    assert.ok(js.text.includes('Discussion actualisée.'));
    assert.ok(js.text.includes('refresh-btn'));
    assert.ok(!/<script/i.test(js.text), 'pas de balise script injectee dans app.js');
  } finally {
    await harness.close();
  }
});

test('OpenCode : une lecture response.text en BodyTimeoutError est classe timeout', async () => {
  const harness = await startPortal({ portal: { taskTimeoutMs: 3000 } });
  const originalFetch = globalThis.fetch;
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];
    const thread = (await createThread(lea)).data.thread;
    globalThis.fetch = async (url, init) => {
      if (typeof url === 'string' && /\/prompt$/.test(url)) {
        return {
          status: 200,
          ok: true,
          async text() {
            const err = new TypeError('fetch failed');
            err.cause = new Error('Body Timeout Error');
            err.cause.name = 'BodyTimeoutError';
            throw err;
          },
        };
      }
      return originalFetch(url, init);
    };
    assert.equal((await sendThreadMessage(lea, thread.id, 'Corps trop lent')).status, 202);
    const failed = await waitForThreadState(lea, thread.id, undefined, 4000);
    assert.equal(failed.busy, false);
    assert.match(failed.lastError, /plus de temps/);
    assert.doesNotMatch(failed.lastError, /injoignable/);
    assert.equal(failed.recovering, true, 'timeout de lecture marque le fil en reprise');
  } finally {
    globalThis.fetch = originalFetch;
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 22. Accessibilite et polissage du portail (0.14.2)
// ---------------------------------------------------------------------------

const PORTAL_STATIC_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'opencode_vscode',
  'family-portal',
);

function parseRootVars(cssText) {
  const clean = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = new Map();
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let block;
  while ((block = blockRe.exec(clean)) !== null) {
    const selector = block[1].trim().replace(/\s+/g, ' ');
    if (!selector.startsWith(':root')) continue;
    const vars = rules.get(selector) || {};
    const varRe = /--([a-z0-9-]+)\s*:\s*([^;]+);/g;
    let item;
    while ((item = varRe.exec(block[2])) !== null) {
      vars[`--${item[1]}`] = item[2].trim();
    }
    rules.set(selector, vars);
  }
  return rules;
}

function mobileBlockRules(cssText) {
  const media = cssText.indexOf('@media (max-width: 859px)');
  assert.ok(media !== -1, 'bloc mobile present');
  const open = cssText.indexOf('{', media);
  let depth = 0;
  let close = -1;
  for (let i = open; i < cssText.length; i += 1) {
    if (cssText[i] === '{') depth += 1;
    else if (cssText[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  assert.ok(close > open, 'bloc mobile ferme');
  const body = cssText.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRe.exec(body)) !== null) {
    rules.push({
      selectors: match[1]
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
      declarations: match[2],
    });
  }
  return rules;
}

function assertMobileTapTargets(cssText, selectors) {
  const rules = mobileBlockRules(cssText);
  for (const selector of selectors) {
    const rule = rules.find(
      (item) =>
        item.selectors.includes(selector) &&
        /min-height\s*:\s*44px/.test(item.declarations) &&
        /min-width\s*:\s*44px/.test(item.declarations),
    );
    assert.ok(rule, `cible tactile mobile 44x44 (regle dediee): ${selector}`);
  }
}

function extractShowToastCalls(source) {
  const calls = [];
  const re = /\bshowToast\(/g;
  let match;
  while ((match = re.exec(source)) !== null) {
    if (source.slice(Math.max(0, match.index - 9), match.index) === 'function ') continue;
    let i = match.index + match[0].length;
    let depth = 1;
    let quote = null;
    const start = i;
    for (; i < source.length; i += 1) {
      const ch = source[i];
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    calls.push(source.slice(start, i).replace(/\s+/g, ' ').trim());
  }
  return calls;
}

function resolveVars(rules, selectors) {
  const out = {};
  for (const selector of selectors) Object.assign(out, rules.get(selector) || {});
  return out;
}

function srgbToLinear(channel) {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex).trim());
  assert.ok(match, `couleur hexadecimale attendue: ${hex}`);
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 0xff;
  const g = (value >> 8) & 0xff;
  const b = value & 0xff;
  return (
    0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
  );
}

function contrastRatio(foreground, background) {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('UI 0.14.2 (statique) : contrastes WCAG, regles 44 px mobiles, focus, theme sombre et mouvement reduit', async () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const rules = parseRootVars(cssText);

  assert.ok(rules.has(':root'), 'bloc :root clair present');
  assert.ok(rules.has(':root[data-theme="dark"]'), 'bloc :root sombre present');
  for (const accent of ['violet', 'amber']) {
    assert.ok(rules.has(`:root[data-accent="${accent}"]`), `accent clair ${accent}`);
    assert.ok(
      rules.has(`:root[data-theme="dark"][data-accent="${accent}"]`),
      `accent sombre explicite ${accent}`,
    );
    assert.ok(
      rules.has(`:root:not([data-theme])[data-accent="${accent}"]`),
      `accent sombre systeme ${accent}`,
    );
  }

  const accentSelectors = {
    blue: [],
    violet: [':root[data-accent="violet"]'],
    amber: [':root[data-accent="amber"]'],
  };
  const combos = [];
  for (const accent of ['blue', 'violet', 'amber']) {
    combos.push([
      `light/${accent}`,
      resolveVars(rules, [':root', ...accentSelectors[accent]]),
    ]);
    combos.push([
      `dark/${accent}`,
      resolveVars(rules, [
        ':root',
        ...accentSelectors[accent],
        ':root[data-theme="dark"]',
        ...(accent === 'blue' ? [] : [`:root[data-theme="dark"][data-accent="${accent}"]`]),
      ]),
    ]);
  }
  for (const accent of ['blue', 'violet', 'amber']) {
    combos.push([
      `system-dark/${accent}`,
      resolveVars(rules, [
        ':root',
        ...accentSelectors[accent],
        ':root:not([data-theme])',
        ...(accent === 'blue' ? [] : [`:root:not([data-theme])[data-accent="${accent}"]`]),
      ]),
    ]);
  }

  const textPairs = [
    ['--fg', '--bg'],
    ['--fg', '--card'],
    ['--fg', '--bg-elev'],
    ['--fg', '--accent-soft'],
    ['--accent', '--bg'],
    ['--accent', '--card'],
    ['--accent', '--bg-elev'],
    ['--muted', '--bg'],
    ['--muted', '--card'],
    ['--muted', '--bg-elev'],
    ['--error', '--bg'],
    ['--error', '--card'],
    ['--error', '--bg-elev'],
    ['--error', '--error-soft'],
    ['--on-accent', '--accent'],
    ['--user-fg', '--user-bubble'],
    ['--on-danger', '--danger-bg'],
    ['--on-success', '--success-bg'],
  ];

  for (const [label, vars] of combos) {
    for (const surface of ['--card', '--bg-elev']) {
      const ratio = contrastRatio(vars['--border-strong'], vars[surface]);
      assert.ok(
        ratio >= 3,
        `${label}: --border-strong sur ${surface} = ${ratio.toFixed(2)} (< 3)`,
      );
    }
    for (const [fg, bg] of textPairs) {
      const ratio = contrastRatio(vars[fg], vars[bg]);
      assert.ok(ratio >= 4.5, `${label}: ${fg} sur ${bg} = ${ratio.toFixed(2)} (< 4.5)`);
    }
  }

  // Focus visible : plus de outline:none sur le composer, focus sur le label Joindre.
  assert.ok(
    !/\.composer\s+textarea:focus\s*\{[^}]*outline\s*:\s*none/.test(cssText),
    'le textarea du composer ne masque plus son focus',
  );
  assert.ok(
    cssText.includes('#attach-input:focus-visible + .attach-label'),
    'focus visible sur le label Joindre',
  );

  // Mouvement reduit : animation supprimee explicitement.
  const reduceBlock = cssText.slice(
    cssText.indexOf('@media (prefers-reduced-motion: reduce)'),
  );
  assert.ok(reduceBlock.includes('.icon-btn.is-refreshing .icon'), 'spinner refresh neutralise');
  assert.ok(/animation\s*:\s*none\s*!important/.test(reduceBlock), 'animation: none !important');

  // Cibles tactiles mobiles sous 860 px : chaque selecteur liste doit etre
  // present dans une regle du bloc mobile avec min-height ET min-width 44px.
  assertMobileTapTargets(cssText, [
    '.thread-action',
    '.thread-open',
    '.theme-options button',
    '.copy-btn',
    '.code-copy',
    '.attach-remove',
    '.attach-label',
    '.bar nav a',
    '.bar nav button',
    '.theme-menu summary',
    '.suggestion',
    'button.linklike',
    '.new-thread',
    '.send-btn',
    '.icon-btn',
    '.action button',
    'label.check',
    'td.actions a',
    'button',
    'main p a',
    '.file-name',
    '.thread-admin-item a',
  ]);
  const mobileRules = mobileBlockRules(cssText);
  assert.ok(
    mobileRules.some(
      (rule) =>
        rule.selectors.includes('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"])') &&
        /min-height\s*:\s*44px/.test(rule.declarations),
    ),
    'champs de saisie mobiles a minima 44px de haut',
  );

  // Layout chat en flex : plus de hauteur calc(100dvh - ...) et safe-area en haut.
  assert.ok(!/\.chat-shell\s*\{[^}]*calc\(100d?vh\s*-/.test(cssText), 'chat-shell sans hauteur calc');
  const withoutMobileThemePanel = cssText.replace(
    /@media \(max-width: 600px\) \{[\s\S]*?\n\}\n/,
    '',
  );
  assert.ok(
    !/calc\(100d?vh\s*-/.test(withoutMobileThemePanel),
    'aucune hauteur calc(100dvh - ...) hors max-height du panneau menu mobile',
  );
  assert.match(
    cssText,
    /@media \(max-width: 600px\) \{[\s\S]*?\.theme-panel\s*\{[^}]*max-height:\s*calc\(100dvh -/,
    'max-height du panneau menu mobile bornee',
  );
  assert.ok(cssText.includes('env(safe-area-inset-top)'), 'marge safe-area en haut');
  assert.ok(cssText.includes('env(safe-area-inset-bottom)'), 'safe-area bas conservee');

  // Contraste non textuel applique aux contours porteurs de sens.
  assert.match(
    cssText,
    /input\[type="text"\][^{]*\{[^}]*border:\s*1px solid var\(--border-strong\)/,
    'champs avec --border-strong',
  );
  assert.match(cssText, /\.composer-box\s*\{[^}]*border:\s*1px solid var\(--border-strong\)/);
  assert.match(cssText, /button\.ghost\s*\{[^}]*border:\s*1px solid var\(--border-strong\)/);
  assert.match(cssText, /button\.linklike\s*\{[^}]*border:\s*1px solid var\(--border-strong\)/);

  // theme.js sans dependance et charge avant app.css, pwa.js partage sa logique.
  const themeJs = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'theme.js'), 'utf8');
  assert.ok(themeJs.includes('AtelierThemeCore'));
  assert.ok(!/\bimport\s|\brequire\s*\(/.test(themeJs), 'theme.js sans dependance');
  const pwaJs = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'pwa.js'), 'utf8');
  assert.ok(pwaJs.includes('AtelierThemeCore'));
  const swJs = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'sw.js'), 'utf8');
  assert.match(swJs, /const CACHE_NAME = 'atelier-static-v6'/);
  assert.ok(swJs.includes('/static/theme.js'));
});

test('UI 0.14.2 phase 2 (statique) : tiroir inerte, modale, toasts, hors-ligne, annonceur et copie', () => {
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');

  // 1. Tiroir mobile : inert, focus initial, piege Tab factorise, restitution.
  assert.match(
    appSource,
    /function setInert\(node, value\) \{[\s\S]*?node\.setAttribute\('inert', ''\);[\s\S]*?node\.removeAttribute\('inert'\);/,
  );
  const syncStart = appSource.indexOf('function syncOverlayInert()');
  const syncEnd = appSource.indexOf('\n    function detachToast(', syncStart);
  const syncBody = appSource.slice(syncStart, syncEnd);
  assert.match(syncBody, /var modalOpen = Boolean\(confirmDialog && !confirmDialog\.hidden\);/);
  assert.match(syncBody, /var drawerOpen = chat\.classList\.contains\('drawer-open'\);/);
  assert.match(syncBody, /setInert\(chatMain, modalOpen \|\| drawerOpen\);/);
  assert.match(syncBody, /setInert\(threadsPanel, modalOpen\);/);
  assert.match(syncBody, /setInert\(barEl, modalOpen\);/);
  assert.match(syncBody, /document\.body\.classList\.toggle\('modal-open', modalOpen\)/);

  const openStart = appSource.indexOf('function openDrawer()');
  const openEnd = appSource.indexOf('\n    function closeDrawer(', openStart);
  const openBody = appSource.slice(openStart, openEnd);
  assert.match(openBody, /syncOverlayInert\(\);/);
  assert.match(openBody, /focusableElements\(threadsPanel\)/);
  assert.match(openBody, /var target = drawerClose \|\| focusables\[0\] \|\| null;/);
  assert.match(openBody, /target\.focus\(\);/);

  const closeStart = appSource.indexOf('function closeDrawer(');
  const closeEnd = appSource.indexOf('\n    function isNearBottom(', closeStart);
  const closeBody = appSource.slice(closeStart, closeEnd);
  assert.match(closeBody, /var wasOpen = chat\.classList\.contains\('drawer-open'\);/);
  assert.match(closeBody, /syncOverlayInert\(\);/);
  assert.match(closeBody, /drawerToggle\.focus\(\);/);
  assert.match(closeBody, /restoreFocus !== false/);

  assert.match(appSource, /function focusableElements\(container\)/);
  assert.match(appSource, /function trapFocus\(container, event\)/);
  assert.match(appSource, /function trapConfirmFocus\(event\) \{[\s\S]*?trapFocus\(confirmDialog, event\);/);
  assert.match(appSource, /function trapDrawerFocus\(event\) \{[\s\S]*?trapFocus\(threadsPanel, event\);/);
  assert.match(appSource, /trapConfirmFocus\(event\);/);
  assert.match(appSource, /trapDrawerFocus\(event\)/);
  assert.match(appSource, /window\.matchMedia\('\(min-width: 860px\)'\)/);
  assert.match(appSource, /function handleDesktopQuery\(\) \{[\s\S]*?closeDrawer\(false\);/);
  assert.match(appSource, /desktopQuery\.addEventListener\('change', handleDesktopQuery\)/);

  // 2. Modale : inert au reste de l'interface, verrou de scroll, focus conserve.
  const askStart = appSource.indexOf('function askConfirm(');
  const askEnd = appSource.indexOf('\n    function focusableElements(', askStart);
  const askBody = appSource.slice(askStart, askEnd);
  assert.match(askBody, /confirmDialog\.hidden = false;\s*syncOverlayInert\(\);/);
  assert.match(askBody, /confirmCancel\.focus\(\);/);
  const settleStart = appSource.indexOf('function settleConfirm(value)');
  const settleEnd = appSource.indexOf('\n    function askConfirm(', settleStart);
  const settleBody = appSource.slice(settleStart, settleEnd);
  assert.match(settleBody, /confirmDialog\.hidden = true;\s*syncOverlayInert\(\);/);
  assert.match(settleBody, /trigger\.focus\(\);/);
  assert.match(cssText, /body\.modal-open\s*\{[^}]*overflow:\s*hidden/);

  // 3. Toasts : max 3, bouton Fermer accessible, pause/reprise.
  assert.match(appSource, /var MAX_TOASTS = 3;/);
  assert.match(appSource, /var TOAST_DURATION_MS = 4200;/);
  assert.match(
    appSource,
    /while \(toastsEl\.children\.length >= MAX_TOASTS\) \{\s*detachToast\(toastsEl\.firstElementChild\);/,
  );
  assert.match(appSource, /close\.setAttribute\('aria-label', 'Fermer la notification'\);/);
  assert.match(appSource, /close\.addEventListener\('click', function \(\)/);
  assert.match(appSource, /toast\.addEventListener\('mouseenter', function \(\) \{\s*pauseToast\(toast\);/);
  assert.match(appSource, /toast\.addEventListener\('mouseleave', function \(\) \{\s*resumeToast\(toast\);/);
  assert.match(appSource, /toast\.addEventListener\('focusin', function \(\) \{\s*pauseToast\(toast\);/);
  assert.match(appSource, /toast\.addEventListener\('focusout', function \(event\) \{/);
  assert.match(appSource, /function pauseToast\(toast\) \{[\s\S]*?window\.clearTimeout\(state\.timer\);/);
  assert.match(appSource, /function resumeToast\(toast\) \{[\s\S]*?state\.timer = window\.setTimeout\(/);
  assert.match(
    cssText,
    /\.toasts\s*\{[^}]*bottom:\s*calc\(var\(--composer-h, 7rem\) \+ 4\.25rem\)/,
  );
  assert.match(cssText, /\.toast-close\s*\{/);
  assertMobileTapTargets(cssText, ['.toast-close']);

  // Hors-ligne : aucun toast, #status (role=status) est le seul canal live.
  assert.ok(!appSource.includes('offlineToast'), 'aucune reference de toast hors-ligne');
  assert.ok(!appSource.includes('options.silent'), 'aucun chemin silent dans showToast');
  assert.match(appSource, /function showToast\(message, kind\) \{/);
  assert.ok(
    !appSource.includes("toast.setAttribute('role'"),
    'pas de role live imbrique dans le conteneur #toasts',
  );
  const showOfflineStart = appSource.indexOf('function showOffline()');
  const showOfflineEnd = appSource.indexOf('\n    function clearOffline(', showOfflineStart);
  const showOfflineBody = appSource.slice(showOfflineStart, showOfflineEnd);
  assert.match(
    showOfflineBody,
    /setText\(statusEl, 'Connexion perdue, nouvelle tentative…'\);/,
  );
  assert.ok(!showOfflineBody.includes('showToast'), 'showOffline ne cree aucun toast');
  const clearOfflineStart = appSource.indexOf('function clearOffline()');
  const clearOfflineEnd = appSource.indexOf('\n    function locationThreadId(', clearOfflineStart);
  const clearOfflineBody = appSource.slice(clearOfflineStart, clearOfflineEnd);
  assert.match(
    clearOfflineBody,
    /if \(statusEl && statusEl\.textContent === 'Connexion perdue, nouvelle tentative…'\) \{\s*setText\(statusEl, 'Prêt\.'\);\s*\}/,
    'clearOffline remplace le statut hors-ligne sans attendre le prochain poll',
  );
  const detachStart = appSource.indexOf('function detachToast(toast)');
  const detachEnd = appSource.indexOf('\n    function pauseToast(', detachStart);
  const detachBody = appSource.slice(detachStart, detachEnd);
  assert.match(detachBody, /window\.clearTimeout\(state\.timer\);/);
  assert.match(detachBody, /toast\.parentNode\.removeChild\(toast\);/);
  assert.ok(!detachBody.includes('offlineToast'));

  // 4. Etats : attente, ecritures conditionnelles, hors-ligne unique.
  assert.match(
    appSource,
    /function setText\(node, value\) \{[\s\S]*?if \(node\.textContent !== next\) node\.textContent = next;/,
  );
  const renderStateStart = appSource.indexOf('function renderState(data)');
  const renderStateBody = appSource.slice(
    renderStateStart,
    appSource.indexOf('\n    function refreshThreads(', renderStateStart),
  );
  assert.match(
    renderStateBody,
    /else if \(data\.recovering \|\| awaitingReply\) nextStatus = "Réponse en attente de l'agent…";/,
  );
  assert.match(renderStateBody, /setText\(statusEl, nextStatus\);/);
  assert.match(renderStateBody, /setText\(errorEl, data\.lastError \? String\(data\.lastError\) : ''\);/);
  assert.match(
    appSource,
    /function showOffline\(\) \{\s*if \(offline\) return;[\s\S]*?setText\(statusEl, 'Connexion perdue, nouvelle tentative…'\);\s*\}/,
  );
  assert.match(
    appSource,
    /function clearOffline\(\) \{\s*offline = false;[\s\S]*?setText\(statusEl, 'Prêt\.'\);/,
  );
  const pollStart = appSource.indexOf('function poll()');
  const pollEnd = appSource.indexOf('\n    function restartPoll(', pollStart);
  const pollBody = appSource.slice(pollStart, pollEnd);
  assert.match(pollBody, /\.then\(function \(data\) \{\s*if \(generation !== pollGeneration \|\| threadId !== selectedThreadId\) return;\s*clearOffline\(\);/);
  const catchIndex = pollBody.indexOf('.catch(function (err)');
  const catchBody = pollBody.slice(catchIndex, pollBody.indexOf('.finally(', catchIndex));
  assert.match(
    catchBody,
    /if \(generation === pollGeneration && threadId === selectedThreadId\) clearOffline\(\);/,
    'branche auth : ne leve hors-ligne que pour le fil courant',
  );
  assert.match(
    catchBody,
    /if \(generation !== pollGeneration \|\| threadId !== selectedThreadId\) return;[\s\S]*?var httpResponse = Boolean\(err && typeof err\.status === 'number'\);\s*if \(httpResponse\) clearOffline\(\);\s*if \(err && err\.status === 404\)/,
    'garde de generation evaluee avant clearOffline ; toute reponse HTTP (dont 404) leve l etat hors-ligne',
  );
  assert.match(catchBody, /if \(!httpResponse\) showOffline\(\);\s*schedule\(4000\);/);
  assert.equal(
    (pollBody.match(/showToast\(/g) || []).length,
    0,
    'le poll ne spamme pas de toast a chaque tentative',
  );

  // 6. Pas de double annonce : #error[role=alert] porte seul ces erreurs.
  // Analyse des vrais appels showToast (mono/multiligne) et de leurs arguments.
  const toastCalls = extractShowToastCalls(appSource);
  assert.ok(toastCalls.length > 0, 'des appels showToast ponctuels subsistent');
  const errorToastCalls = toastCalls.filter((call) => /,\s*'error'\s*,?\s*$/.test(call));
  assert.ok(errorToastCalls.length > 0);
  assert.ok(
    !errorToastCalls.some((call) => /MAX_ATTACHMENTS|pièces jointes maximum par message/.test(call)),
    'pas de toast error pour le plafond de pieces jointes (texte concatene)',
  );
  assert.ok(
    !errorToastCalls.some((call) => /'Écrivez un message ou joignez un fichier\.'/.test(call)),
    'pas de toast error pour le message vide',
  );
  assert.ok(
    !errorToastCalls.some((call) => /MAX_MESSAGE_CHARS|Message trop long avec les pièces jointes/.test(call)),
    'pas de toast error pour le message trop long (texte concatene/multiligne)',
  );
  assert.ok(
    !errorToastCalls.some((call) => /^(?:String\()?err\.message\)?, 'error',?$/.test(call)),
    'pas de toast error dupliquant err.message (fil ou echec d envoi)',
  );
  assert.ok(
    !errorToastCalls.some((call) => /String\(data\.lastError\)/.test(call)),
    'pas de toast error dupliquant data.lastError deja dans #error',
  );
  assert.ok(
    !toastCalls.some((call) => /Connexion perdue/.test(call)),
    'aucun toast hors-ligne (un seul canal live #status)',
  );

  // 5. Annonceur : nouvelle reponse ou stabilisation finale, texte borne.
  assert.match(appSource, /var announcerEl = document\.getElementById\('live-announcer'\);/);
  assert.match(appSource, /var announcementCounter = 0;/);
  assert.match(appSource, /var lastAnnouncementText = '';/);
  assert.match(appSource, /function truncateAnnouncement\(text\) \{[\s\S]*?if \(clean\.length > 200\) return clean\.slice\(0, 199\) \+ '…';/);
  assert.match(
    appSource,
    /function nextAnnouncementText\(previous, summary\) \{[\s\S]*?if \(message === previous\) message \+= '\\u200B';[\s\S]*?return message;/,
    'variation invisible quand deux annonces consecutives sont identiques',
  );
  assert.match(
    appSource,
    /function announceReply\(text\) \{[\s\S]*?announcementCounter \+= 1;[\s\S]*?var message = nextAnnouncementText\(lastAnnouncementText, summary\);[\s\S]*?lastAnnouncementText = message;[\s\S]*?announcerEl\.replaceChildren\(\);[\s\S]*?node\.setAttribute\('data-announcement', String\(announcementCounter\)\);[\s\S]*?node\.textContent = message;[\s\S]*?announcerEl\.appendChild\(node\);/,
    'annonce par nouveau noeud + compteur, sans setText deduplicateur',
  );
  assert.ok(
    !/function announceReply\(text\) \{[\s\S]*?setText\(announcerEl/.test(appSource),
    'announceReply ne depend plus de setText',
  );
  // Verification comportementale : deux reponses identiques produisent deux
  // textes annonces distincts (suffixe invisible alterne).
  const nextStart = appSource.indexOf('function nextAnnouncementText(previous, summary)');
  const nextEnd = appSource.indexOf('\n    function announceReply(', nextStart);
  const nextContext = vm.createContext({});
  vm.runInContext(
    `${appSource.slice(nextStart, nextEnd)}\nthis.nextAnnouncementText = nextAnnouncementText;`,
    nextContext,
  );
  const firstAnnouncement = nextContext.nextAnnouncementText('', 'Réponse identique');
  const secondAnnouncement = nextContext.nextAnnouncementText(firstAnnouncement, 'Réponse identique');
  const thirdAnnouncement = nextContext.nextAnnouncementText(secondAnnouncement, 'Réponse identique');
  assert.notEqual(firstAnnouncement, secondAnnouncement, 'annonce 1 et 2 differentes');
  assert.notEqual(secondAnnouncement, thirdAnnouncement, 'annonce 2 et 3 differentes');
  assert.equal(firstAnnouncement.replace(/\u200B/g, ''), secondAnnouncement.replace(/\u200B/g, ''));
  const announceStart = appSource.indexOf('function announceAssistantUpdates(messages, isFinal)');
  const announceEnd = appSource.indexOf('\n    function resetThreadView(', announceStart);
  const announceBody = appSource.slice(announceStart, announceEnd);
  assert.match(announceBody, /if \(announcementGeneration !== viewGeneration\) \{[\s\S]*?return;/);
  assert.match(announceBody, /if \(!prior\) \{[\s\S]*?announceReply\(entry\.text\);/);
  assert.match(announceBody, /else if \(isFinal && prior\.spoke !== entry\.text\) \{[\s\S]*?announceReply\(entry\.text\);/);
  assert.match(
    renderStateBody,
    /announceAssistantUpdates\(\s*data\.messages,\s*!busy && !accountBusy && !data\.recovering && !awaitingReply,\s*\);/,
  );
  safeSliceCheck: {
    const renderMessagesStart = appSource.indexOf('function renderMessages(');
    const renderMessagesEnd = appSource.indexOf('\n    function charLength(', renderMessagesStart);
    assert.ok(
      !appSource.slice(renderMessagesStart, renderMessagesEnd).includes('announceReply'),
      'renderMessages n annonce pas a chaque rendu',
    );
  }

  // 6. Copie : repli sur echec de l'API et retrait garanti dans finally.
  const fallbackStart = appSource.indexOf('function fallbackCopyText(value)');
  const fallbackEnd = appSource.indexOf('\n  function copyText(', fallbackStart);
  const fallbackBody = appSource.slice(fallbackStart, fallbackEnd);
  assert.match(fallbackBody, /finally \{[\s\S]*?document\.body\.removeChild\(area\);[\s\S]*?\}/);
  assert.match(
    appSource,
    /return navigator\.clipboard\.writeText\(value\)\.catch\(function \(\) \{\s*return fallbackCopyText\(value\);\s*\}\);/,
  );
});

// ---------------------------------------------------------------------------
// 23. Markdown : tableaux pipe, barre, langage et echappement hostile (0.14.2)
// ---------------------------------------------------------------------------

test('Markdown 0.14.2 : tableaux pipe bornes, barre ~~, langage de code et cellules hostiles', () => {
  const source = fs.readFileSync(
    new URL('../opencode_vscode/family-portal/markdown.js', import.meta.url),
    'utf8',
  );
  assert.ok(!source.includes('innerHTML'), 'markdown.js sans innerHTML');
  const context = vm.createContext({});
  vm.runInContext(source, context, { filename: 'markdown.js' });
  const md = context.AtelierMarkdown;

  const tableFixture = [
    '| Nom | Lien | Note |',
    '| --- | :---: | ---: |',
    '| **Alice** | [ok](https://example.org/x) | ~~ancien~~ |',
    '| <img src=x onerror=alert(1)> | <script>alert(1)</script> | [bad](javascript:alert(1)) |',
  ].join('\n');
  const tableNodes = md.renderMarkdown(makeFakeDocument(), tableFixture);
  const tags = collectFakeTags(tableNodes);
  for (const tag of ['div', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'strong', 'del', 'a']) {
    assert.ok(tags.includes(tag), `balise table/barre attendue: ${tag}`);
  }
  for (const forbidden of ['script', 'img', 'iframe']) {
    assert.ok(!tags.includes(forbidden), `balise interdite dans une cellule: ${forbidden}`);
  }
  let table = null;
  walkFakeNodes(tableNodes, (node) => {
    if (node && node.nodeType === 1 && node.tagName === 'table' && !table) table = node;
  });
  assert.ok(table, 'table rendue');
  const thead = table.children.find((child) => child.tagName === 'thead');
  const tbody = table.children.find((child) => child.tagName === 'tbody');
  assert.ok(thead && tbody, 'thead et tbody presents');
  const headerRow = thead.children[0];
  assert.equal(headerRow.children.length, 3, 'trois colonnes d en-tete');
  assert.equal(tbody.children.length, 2, 'deux lignes de donnees');
  assert.equal(tbody.children[0].children.length, 3, 'lignes normalisees a trois colonnes');

  let cellText = collectFakeText(tableNodes);
  assert.ok(cellText.includes('<img src=x onerror=alert(1)>'), 'balise img conservee en texte');
  assert.ok(cellText.includes('<script>alert(1)</script>'), 'script conserve en texte');
  assert.ok(cellText.includes('ancien'), 'texte barre present');

  const anchors = [];
  walkFakeNodes(tableNodes, (node) => {
    if (node && node.nodeType === 1 && node.tagName === 'a') anchors.push(node);
  });
  assert.ok(anchors.length >= 1, 'lien sur rendu');
  for (const anchor of anchors) {
    assert.match(anchor.attributes.href, /^https?:\/\//);
    assert.equal(anchor.attributes.rel, 'noopener noreferrer');
  }
  walkFakeNodes(tableNodes, (node) => {
    if (!node || node.nodeType !== 1) return;
    for (const [name, value] of Object.entries(node.attributes || {})) {
      assert.ok(!/^on/i.test(name), `attribut evenement rendu: ${name}`);
      assert.ok(!/^\s*javascript:/i.test(String(value)), `URL javascript rendue: ${value}`);
    }
  });

  // Colonnes bornees a 8.
  const wideHeader = Array.from({ length: 15 }, (_, i) => `c${i}`).join(' | ');
  const wideSep = Array.from({ length: 15 }, () => '---').join(' | ');
  const wideTable = md.renderMarkdown(
    makeFakeDocument(),
    `| ${wideHeader} |\n| ${wideSep} |\n| ${Array.from({ length: 15 }, (_, i) => `v${i}`).join(' | ')} |`,
  );
  let thCount = 0;
  let tdCount = 0;
  walkFakeNodes(wideTable, (node) => {
    if (!node || node.nodeType !== 1) return;
    if (node.tagName === 'th') thCount += 1;
    if (node.tagName === 'td') tdCount += 1;
  });
  assert.equal(thCount, 8, 'colonnes d en-tete bornees a 8');
  assert.equal(tdCount, 8, 'cellules bornees a 8');

  // Barre et langage de bloc de code.
  const richNodes = md.renderMarkdown(
    makeFakeDocument(),
    '~~texte barre~~ et https://example.org/x\n\n```javascript\nconst x = 1;\n```',
  );
  const richTags = collectFakeTags(richNodes);
  assert.ok(richTags.includes('del'), 'barré rendu en del');
  let preNode = null;
  let codeNode = null;
  walkFakeNodes(richNodes, (node) => {
    if (!node || node.nodeType !== 1) return;
    if (node.tagName === 'pre') preNode = node;
    if (node.tagName === 'code' && node.attributes) codeNode = node;
  });
  assert.ok(preNode && preNode.attributes['data-lang'] === 'javascript');
  assert.ok(codeNode && codeNode.attributes['data-lang'] === 'javascript');
  assert.equal(codeNode.className, 'language-javascript');

  // Table sans separateur valide : reste un paragraphe, pas de table.
  const notTable = md.renderMarkdown(makeFakeDocument(), '| a | b |\n| pas un separateur |');
  assert.ok(!collectFakeTags(notTable).includes('table'));
});

// ---------------------------------------------------------------------------
// 24. Finitions UI 0.14.2 (phase 3) : classes, galerie, code, revenir en bas
// ---------------------------------------------------------------------------

test('UI 0.14.2 phase 3 (statique) : classes CSS, menu anon, galerie, markdown et bouton bas', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const portalSource = fs.readFileSync(
    new URL('../opencode_vscode/family-portal.mjs', import.meta.url),
    'utf8',
  );
  const markdownSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'markdown.js'), 'utf8');

  // 12a. .empty, .primary, hierarchie admin, doublon .thread-title supprime.
  assert.match(cssText, /\.empty\s*\{[^}]*text-align:\s*center/);
  assert.match(cssText, /\.primary\s*\{[^}]*background:\s*var\(--accent\)/);
  assert.equal(
    (cssText.match(/(?:^|\n)\.thread-title\s*\{/g) || []).length,
    1,
    'une seule definition de .thread-title',
  );
  assert.ok(portalSource.includes('class="ghost">Réinitialiser mot de passe</button>'));
  assert.ok(portalSource.includes('class="ghost">Réinitialiser MFA</button>'));
  assert.ok(portalSource.includes('class="ghost">Nouvelle session OpenCode</button>'));
  assert.ok(portalSource.includes("item.active ? ' class=\"danger\"' : ' class=\"primary\"'"));
  assert.ok(
    portalSource.includes('/admin/accounts/${u}/${item.active ? \'disable\' : \'enable\'}'),
  );

  // 12b. Menu Theme sur les pages non connectees (layout sans compte).
  assert.match(
    portalSource,
    /} else \{\s*header =\s*`<header class="bar">` \+[\s\S]*?\$\{themeMenuHtml\(\)\}<\/nav><\/header>`;/,
  );
  assert.ok(portalSource.includes("'theme.js': 'text/javascript; charset=utf-8'"));

  // 12c. Galerie/admin : alt/title identiques, apercus bornes, tuiles harmonisees.
  assert.match(appSource, /img\.alt = 'Aperçu de ' \+ name;/);
  assert.match(appSource, /img\.title = 'Aperçu de ' \+ name;/);
  assert.match(
    portalSource,
    /alt="Aperçu de \$\{escapeHtml\(\s*file\.name,\s*\)\}" title="Aperçu de \$\{escapeHtml\(file\.name\)\}"/,
  );
  assert.match(cssText, /\.file-preview\s*\{[^}]*max-height:\s*220px/);
  assert.match(cssText, /\.file-preview\s*\{[^}]*object-fit:\s*cover/);
  assert.match(cssText, /\.files\s*\{[^}]*display:\s*grid/);
  assert.match(cssText, /\.file\s*\{[^}]*min-width:\s*0/);
  assert.match(portalSource, /class="messages admin-thread-messages"/);
  assert.match(portalSource, /<time datetime="\$\{escapeHtml\(String\(thread\.createdAt\)\)\}"/);
  assert.ok(!portalSource.includes('copy-btn'), 'pas de bouton Copier cote serveur admin');

  // 13b. Code : langage + place reservee au bouton Copier.
  assert.match(markdownSource, /pre\.setAttribute\('data-lang', block\.lang\);/);
  assert.match(markdownSource, /code\.className = 'language-' \+ block\.lang;/);
  assert.match(cssText, /\.code-wrap pre\s*\{[^}]*padding-right:\s*5\.75rem/);
  assert.match(cssText, /\.code-wrap pre\[data-lang\]::before\s*\{[^}]*content:\s*attr\(data-lang\)/);

  // 13c. Bouton Revenir en bas.
  assert.match(portalSource, /id="scroll-bottom" class="scroll-bottom" aria-label="Revenir en bas" title="Revenir en bas" hidden/);
  assert.ok(portalSource.includes("down: '<path d=\"M12 5v14\"/><path d=\"M19 12l-7 7-7-7\"/>'"));
  assert.match(
    portalSource,
    /id="scroll-bottom"[^>]*>\$\{svgIcon\('down'\)\}<\/button>/,
  );
  assert.match(appSource, /function updateScrollBottomButton\(\) \{[\s\S]*?messagesEl\.querySelector\('\.msg'\)[\s\S]*?scrollBottomBtn\.hidden = !\(hasMessages && !isNearBottom\(\)\);/);
  assert.match(appSource, /function prefersReducedMotion\(\) \{[\s\S]*?prefers-reduced-motion: reduce/);
  assert.match(appSource, /var behavior = prefersReducedMotion\(\) \? 'auto' : 'smooth';/);
  assert.match(appSource, /messagesEl\.scrollTo\(\{ top: messagesEl\.scrollHeight, behavior: behavior \}\);/);
  assert.ok(appSource.includes("scrollBottomBtn.addEventListener('click'"));
  assert.match(cssText, /\.scroll-bottom\s*\{[^}]*min-width:\s*44px/);
  assert.match(cssText, /\.scroll-bottom\s*\{[^}]*min-height:\s*44px/);
  assertMobileTapTargets(cssText, ['.scroll-bottom']);

  // 7a. Menu Theme : focus rendu au summary quand le details se referme.
  const pwaSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'pwa.js'), 'utf8');
  assert.match(pwaSource, /function restoreThemeMenuFocus\(details\) \{[\s\S]*?var summary = details\.querySelector\('summary'\);[\s\S]*?details\.contains && active && details\.contains\(active\)[\s\S]*?summary\.focus\(\);/);
  assert.match(pwaSource, /function closeThemeMenu\(details\) \{[\s\S]*?details\.open = false;[\s\S]*?restoreThemeMenuFocus\(details\);/);
  assert.match(pwaSource, /event\.key !== 'Escape'[\s\S]*?event\.preventDefault\(\);[\s\S]*?closeThemeMenu\(details\);/);
  assert.match(pwaSource, /details\.theme-menu/);
});

// ---------------------------------------------------------------------------
// 24. Activite lisible d'un tour en cours (0.14.3)
// ---------------------------------------------------------------------------

function activityToolPart(name, status, input) {
  return { type: 'tool', name, state: { status, input } };
}

function activityCreateAssistant(type, title, opts = {}) {
  const request = { type, ...(title === undefined ? {} : { title }) };
  return {
    role: opts.roleField ? 'assistant' : undefined,
    type: opts.roleField ? undefined : 'assistant',
    content: [
      activityToolPart(opts.requestTool || 'edit', 'completed', {
        [opts.pathKey || 'path']: '/data/atelier/lea/.atelier-request.json',
        [opts.bodyKey || 'newString']: opts.invalidJson
          ? '{ pas du json'
          : JSON.stringify(request),
      }),
      activityToolPart('shell', opts.status || 'running', {
        command: opts.command || '/etc/atelier-create.sh',
      }),
    ],
  };
}

function activityWebAssistant(type, extra = {}, opts = {}) {
  return {
    type: 'assistant',
    content: [
      activityToolPart('write', 'completed', {
        filePath: '/data/atelier/lea/.atelier-web-request.json',
        content: opts.invalidJson ? 'not-json' : JSON.stringify({ type, ...extra }),
      }),
      activityToolPart('shell', opts.status || 'running', {
        command: '/etc/atelier-web.sh',
      }),
    ],
  };
}

test('activite : extraction cree pptx/chart/image/html/preview et replis surs', () => {
  assert.equal(
    deriveActivityFromMessages({ data: [activityCreateAssistant('pptx', 'Voyage à Lyon')] }),
    'Création de la présentation : Voyage à Lyon',
  );
  assert.equal(
    deriveActivityFromMessages([activityCreateAssistant('chart', 'Ventes 2026')]),
    'Création du graphique : Ventes 2026',
  );
  assert.equal(
    deriveActivityFromMessages({ data: [activityCreateAssistant('image', undefined)] }),
    "Création de l'image",
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [activityCreateAssistant('html', "Page d'accueil")],
    }),
    "Création de la page HTML : Page d'accueil",
  );
  assert.equal(
    deriveActivityFromMessages({ data: [activityCreateAssistant('preview', undefined)] }),
    "Génération de l'aperçu",
  );
  // Le schema differe selon l'outil : write + filePath + content, role explicite.
  assert.equal(
    deriveActivityFromMessages({
      data: [
        activityCreateAssistant('pptx', 'Rapport', {
          requestTool: 'write',
          pathKey: 'filePath',
          bodyKey: 'content',
          roleField: true,
        }),
      ],
    }),
    'Création de la présentation : Rapport',
  );

  // Replis : type inconnu, JSON illisible, aucune part edit/write anterieure.
  assert.equal(
    deriveActivityFromMessages({ data: [activityCreateAssistant('pdf', 'Doc')] }),
    'Création du document…',
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [activityCreateAssistant('pptx', 'X', { invalidJson: true })],
    }),
    'Création du document…',
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [
        {
          type: 'assistant',
          content: [activityToolPart('shell', 'running', { command: '/etc/atelier-create.sh' })],
        },
      ],
    }),
    'Création du document…',
  );

  // Detail assaini (controles retires, espaces normalises) et tronque a ~60.
  const dirty = deriveActivityFromMessages({
    data: [activityCreateAssistant('pptx', '  Titre\u0000 avec\tcontrôle\u0007  ')],
  });
  assert.equal(dirty, 'Création de la présentation : Titre avec contrôle');
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(dirty));
  const longTitle = 'A'.repeat(120);
  const truncated = deriveActivityFromMessages({
    data: [activityCreateAssistant('pptx', longTitle)],
  });
  const detail = truncated.slice('Création de la présentation : '.length);
  assert.equal(Array.from(detail).length, 60);
  assert.ok(detail.endsWith('…'));
  assert.equal(Array.from(detail).filter((ch) => ch === 'A').length, 59);

  // Seule la derniere part tool active compte ; completed/error ignorees.
  assert.equal(
    deriveActivityFromMessages({
      data: [
        {
          type: 'assistant',
          content: [
            activityCreateAssistant('pptx', 'Ancien').content[0],
            activityCreateAssistant('pptx', 'Ancien').content[1],
            activityToolPart('shell', 'completed', { command: '/etc/atelier-create.sh' }),
            activityToolPart('read', 'pending', {
              path: '/data/atelier/lea/upload-123.png',
            }),
          ],
        },
      ],
    }),
    "Lecture d'une pièce jointe…",
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [
        {
          type: 'assistant',
          content: [activityToolPart('shell', 'streaming', { command: '' })],
        },
      ],
    }),
    "Préparation de l'action…",
  );
});

test('brouillon : deriveDraftFromMessages extrait le texte assistant en cours', () => {
  // Texte assistant en cours, meme selection que l activite (messages desc).
  assert.equal(
    deriveDraftFromMessages({
      data: [
        {
          type: 'assistant',
          content: [
            { type: 'reasoning', text: 'je reflechis' },
            { type: 'text', text: 'Voici le debut de la reponse' },
          ],
        },
        { type: 'user', content: [{ type: 'text', text: 'Question' }] },
      ],
    }),
    'Voici le debut de la reponse',
  );
  // Un message idle plus recent annule le brouillon.
  assert.equal(
    deriveDraftFromMessages({
      data: [
        { type: 'idle' },
        { type: 'assistant', content: [{ type: 'text', text: 'Ancienne reponse' }] },
      ],
    }),
    null,
  );
  // Un message utilisateur en tete ne reutilise jamais l ancienne reponse.
  assert.equal(
    deriveDraftFromMessages([
      { type: 'user', content: [{ type: 'text', text: 'Nouvelle question' }] },
      { type: 'assistant', content: [{ type: 'text', text: 'Ancienne reponse' }] },
    ]),
    null,
  );
  // Message assistant sans part texte : null.
  assert.equal(
    deriveDraftFromMessages({
      data: [
        {
          type: 'assistant',
          content: [
            { type: 'reasoning', text: 'analyse' },
            activityToolPart('shell', 'running', { command: '/etc/atelier-create.sh' }),
          ],
        },
      ],
    }),
    null,
  );
  // Plusieurs parts texte jointes par un saut de ligne, trim global.
  assert.equal(
    deriveDraftFromMessages({
      data: [
        {
          type: 'assistant',
          content: [
            { type: 'text', text: '  Premiere partie' },
            { type: 'reasoning', text: 'pause' },
            { type: 'text', text: 'Deuxieme partie  ' },
          ],
        },
      ],
    }),
    'Premiere partie\nDeuxieme partie',
  );
  // Forme {messages} et troncature au plafond de 12 000 caracteres.
  const long = deriveDraftFromMessages({
    messages: [
      {
        info: { role: 'assistant' },
        parts: [{ type: 'text', text: 'x'.repeat(12500) }],
      },
    ],
  });
  assert.equal(long.length, 12000);
  assert.ok(/^x+$/.test(long));
  // Tour multi-etapes : cumule les textes de tous les messages assistant,
  // remis dans l ordre chronologique (les messages arrivent du plus recent).
  assert.equal(
    deriveDraftFromMessages({
      data: [
        { type: 'assistant', content: [{ type: 'reasoning', text: 'outil en cours' }] },
        { type: 'assistant', content: [{ type: 'text', text: 'Deuxieme etape' }] },
        { type: 'assistant', content: [{ type: 'text', text: 'Premiere etape' }] },
        { type: 'user', content: [{ type: 'text', text: 'Question' }] },
      ],
    }),
    'Premiere etape\nDeuxieme etape',
  );
  // Le dernier message utilisateur borne le tour : l ancien tour est ignore.
  assert.equal(
    deriveDraftFromMessages({
      data: [
        { type: 'assistant', content: [{ type: 'text', text: 'Tour courant' }] },
        { type: 'user', content: [{ type: 'text', text: 'Nouvelle question' }] },
        { type: 'assistant', content: [{ type: 'text', text: 'Ancien tour' }] },
      ],
    }),
    'Tour courant',
  );
  // Un marqueur idle plus ancien borne aussi la collecte.
  assert.equal(
    deriveDraftFromMessages({
      data: [
        { type: 'assistant', content: [{ type: 'text', text: 'Tour courant' }] },
        { type: 'idle' },
        { type: 'assistant', content: [{ type: 'text', text: 'Ancien tour' }] },
      ],
    }),
    'Tour courant',
  );
  // Plusieurs messages assistant sans aucun texte : null.
  assert.equal(
    deriveDraftFromMessages({
      data: [
        { type: 'assistant', content: [{ type: 'reasoning', text: 'a' }] },
        { type: 'assistant', content: [activityToolPart('shell', 'running', { command: '' })] },
        { type: 'user', content: [{ type: 'text', text: 'Question' }] },
      ],
    }),
    null,
  );
});

test('brouillon : accumulateur par tour conserve le texte hors fenetre, repart au nouveau tour et plafonne', () => {
  const user1 = { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Fais un site' }] };
  const text1 = {
    type: 'assistant',
    id: 'a1',
    content: [{ type: 'text', text: 'Je commence par le plan' }],
  };
  const tool1 = {
    type: 'assistant',
    id: 'tool-1',
    content: [{ type: 'reasoning', text: 'outil' }],
  };
  // tool1 est plus recent que text1 : il reste dans la fenetre glissee
  // suivante et sert de recouvrement quand text1 en sort.
  let res = accumulateDraftFromMessages({ data: [tool1, text1, user1] });
  assert.equal(res.draft, 'Je commence par le plan');
  let state = res.state;

  // La fenetre glisse : 10 messages plus recents sans texte ni user, le
  // message texte initial est sorti de la fenetre mais reste accumule.
  const newerTools = Array.from({ length: 9 }, (_, i) => ({
    type: 'assistant',
    id: `tool-${i + 2}`,
    content: [{ type: 'reasoning', text: 'etape outil' }],
  }));
  res = accumulateDraftFromMessages({ data: [...newerTools, tool1] }, state);
  assert.equal(res.draft, 'Je commence par le plan');
  state = res.state;

  // Un texte assistant ulterieur du meme tour s'ajoute a la suite.
  const textLate = {
    type: 'assistant',
    id: 'a2',
    content: [{ type: 'text', text: 'Le site est pret' }],
  };
  res = accumulateDraftFromMessages(
    { data: [textLate, newerTools[0], newerTools[1]] },
    state,
  );
  assert.equal(res.draft, 'Je commence par le plan\nLe site est pret');
  state = res.state;

  // Nouveau message user (forme info.id/info.role) : remise a zero.
  const user2 = {
    info: { id: 'u2', role: 'user' },
    parts: [{ type: 'text', text: 'Autre demande' }],
  };
  res = accumulateDraftFromMessages({ data: [user2, textLate] }, state);
  assert.equal(res.draft, null, 'nouveau tour sans assistant : aucun ancien texte');
  state = res.state;
  const text2 = {
    info: { id: 'a4', role: 'assistant' },
    parts: [{ type: 'text', text: 'Nouveau tour' }],
  };
  res = accumulateDraftFromMessages({ data: [text2, user2] }, state);
  assert.equal(res.draft, 'Nouveau tour');
  state = res.state;

  // Un message dont le texte grandit (meme id) est mis a jour sans doublon.
  const grown = {
    info: { id: 'a4', role: 'assistant' },
    parts: [{ type: 'text', text: 'Nouveau tour developpe' }],
  };
  res = accumulateDraftFromMessages({ data: [grown, user2] }, state);
  assert.equal(res.draft, 'Nouveau tour developpe');
  state = res.state;
  assert.equal(
    res.state.entries.filter((entry) => entry.key === 'id:a4').length,
    1,
    'aucune duplication du message assistant',
  );

  // Repli sans id : role + texte user, et croissance par prefixe sans doublon.
  const userNoId = { type: 'user', content: [{ type: 'text', text: 'Sans id' }] };
  const m1 = { type: 'assistant', content: [{ type: 'text', text: 'Debut' }] };
  let fb = accumulateDraftFromMessages({ data: [m1, userNoId] });
  assert.equal(fb.draft, 'Debut');
  const m2 = { type: 'assistant', content: [{ type: 'text', text: 'Debut et suite' }] };
  fb = accumulateDraftFromMessages({ data: [m2, userNoId] }, fb.state);
  assert.equal(fb.draft, 'Debut et suite');
  assert.equal(fb.state.entries.length, 1, 'croissance sans id : une seule entree');

  // null avant tout texte assistant ; un message assistant sans texte n'ajoute rien.
  const user3 = { type: 'user', id: 'u3', content: [{ type: 'text', text: 'Rien' }] };
  res = accumulateDraftFromMessages({
    data: [
      { type: 'assistant', id: 'empty', content: [{ type: 'reasoning', text: 'x' }] },
      user3,
    ],
  });
  assert.equal(res.draft, null);

  // Plafond de 12 000 caracteres sur les textes accumules.
  const user4 = { type: 'user', id: 'u4', content: [{ type: 'text', text: 'Long' }] };
  const long1 = {
    type: 'assistant',
    id: 'long1',
    content: [{ type: 'text', text: 'x'.repeat(8000) }],
  };
  const long2 = {
    type: 'assistant',
    id: 'long2',
    content: [{ type: 'text', text: 'y'.repeat(8000) }],
  };
  res = accumulateDraftFromMessages({ data: [long2, long1, user4] });
  assert.equal(res.draft.length, 12000);
  assert.ok(res.draft.startsWith('x'.repeat(8000)));
  assert.ok(/^y+$/.test(res.draft.slice(8001)));

  // Isolation par session : deux etats distincts ne partagent pas leurs textes.
  const sessionAMessage = {
    type: 'assistant',
    id: 'a-sess',
    content: [{ type: 'text', text: 'Session A' }],
  };
  const sessionA = accumulateDraftFromMessages({
    data: [sessionAMessage, { type: 'user', id: 'u-sess-a', content: [{ type: 'text', text: 'A' }] }],
  });
  const sessionB = accumulateDraftFromMessages({
    data: [
      { type: 'assistant', id: 'b-sess', content: [{ type: 'text', text: 'Session B' }] },
      { type: 'user', id: 'u-sess-b', content: [{ type: 'text', text: 'B' }] },
    ],
  });
  assert.equal(sessionA.draft, 'Session A');
  assert.equal(sessionB.draft, 'Session B');
  const sessionAUpdate = accumulateDraftFromMessages(
    {
      data: [
        { type: 'assistant', id: 'tool-x', content: [{ type: 'reasoning', text: 'x' }] },
        sessionAMessage,
      ],
    },
    sessionA.state,
  );
  assert.equal(sessionAUpdate.draft, 'Session A');
  assert.equal(sessionB.draft, 'Session B');

  // Un idle plus recent que tout assistant termine le tour : null.
  res = accumulateDraftFromMessages(
    { data: [{ type: 'idle' }, text1] },
    { turnKey: 'id:u1', entries: [{ key: 'id:a1', text: 'Ancien', explicit: true }] },
  );
  assert.equal(res.draft, null);
  assert.equal(res.state, null);
});

test('brouillon : accumulateur borne entrees et texte stocke, garde les messages sans id et leur ordre', () => {
  assert.ok(DRAFT_MAX_ENTRIES >= 60 && DRAFT_MAX_ENTRIES <= 80);
  const messages = Array.from({ length: 95 }, (_, i) => ({
    type: 'assistant',
    id: `m-${i}`,
    content: [{ type: 'text', text: `msg ${i}` }],
  }));
  const user = { type: 'user', id: 'u-cap', content: [{ type: 'text', text: 'Beaucoup' }] };
  let res = accumulateDraftFromMessages({ data: [...messages.slice().reverse(), user] });
  assert.equal(res.state.entries.length, DRAFT_MAX_ENTRIES);
  assert.equal(res.state.entries[0].key, 'id:m-15', 'les plus anciennes entrees sont retirees');
  assert.equal(res.state.entries[res.state.entries.length - 1].key, 'id:m-94');

  const longMessages = [0, 1, 2].map((i) => ({
    type: 'assistant',
    id: `long-${i}`,
    content: [{ type: 'text', text: String.fromCharCode(97 + i).repeat(8000) }],
  }));
  res = accumulateDraftFromMessages({
    data: [...longMessages.slice().reverse(), { type: 'user', id: 'u-long', content: [{ type: 'text', text: 'Long' }] }],
  });
  const storedText = res.state.entries.reduce((sum, entry) => sum + entry.text.length, 0);
  assert.ok(storedText <= 12000, `texte stocke borne : ${storedText}`);
  assert.equal(res.draft.length, 12000);

  // Deux messages assistant sans id et de meme texte restent deux entrees
  // distinctes, dans l ordre.
  const sameUser = { type: 'user', content: [{ type: 'text', text: 'Deux messages' }] };
  const dup1 = { type: 'assistant', content: [{ type: 'text', text: 'Meme' }] };
  const dup2 = { type: 'assistant', content: [{ type: 'text', text: 'Meme' }] };
  res = accumulateDraftFromMessages({ data: [dup2, dup1, sameUser] });
  assert.equal(res.draft, 'Meme\nMeme');
  assert.equal(res.state.entries.length, 2);
  assert.equal(new Set(res.state.entries.map((entry) => entry.key)).size, 2);

  // Un message outil sans texte ni id conserve sa position ; son texte
  // complete plus tard met a jour la meme entree, a la meme place.
  const toolUser = { type: 'user', id: 'u-tool', content: [{ type: 'text', text: 'Outil' }] };
  const toolEmpty = {
    type: 'assistant',
    content: [{ type: 'reasoning', text: 'x' }],
  };
  const second = {
    type: 'assistant',
    content: [{ type: 'text', text: 'Deuxieme' }],
  };
  res = accumulateDraftFromMessages({ data: [second, toolEmpty, toolUser] });
  assert.equal(res.draft, 'Deuxieme');
  assert.equal(res.state.entries.length, 2);
  const toolFilled = {
    type: 'assistant',
    content: [{ type: 'text', text: 'Premier' }],
  };
  res = accumulateDraftFromMessages({ data: [second, toolFilled, toolUser] }, res.state);
  assert.equal(res.draft, 'Premier\nDeuxieme');
  assert.equal(res.state.entries.length, 2);
});

test('brouillon : nouveau tour sans id, tour naissant, frontiere idle et reset sans recouvrement', () => {
  const sameText = 'Encore';
  const oldAssistant = { type: 'assistant', id: 'old-a', content: [{ type: 'text', text: 'Ancien' }] };
  const oldUser = { type: 'user', content: [{ type: 'text', text: sameText }] };
  let res = accumulateDraftFromMessages({ data: [oldAssistant, oldUser] });
  assert.equal(res.draft, 'Ancien');
  assert.equal(res.state.turnKey, 'fallback:user:Encore#1');
  let state = res.state;

  // Nouveau tour rapide, meme texte user sans id et assistant deja present :
  // aucun recouvrement avec l ancien assistant memorise -> reset.
  const fastNewAssistant = {
    type: 'assistant',
    id: 'fast-new',
    content: [{ type: 'text', text: 'Tour rapide' }],
  };
  const fastUser = { type: 'user', content: [{ type: 'text', text: sameText }] };
  res = accumulateDraftFromMessages({ data: [fastNewAssistant, fastUser] }, state);
  assert.equal(res.draft, 'Tour rapide', 'nouveau tour rapide sans id : reset');
  state = res.state;

  // Tour naissant sans id, meme texte user, aucun assistant apres le user :
  // reset malgre la cle identique.
  res = accumulateDraftFromMessages({ data: [oldUser] }, state);
  assert.equal(res.draft, null, 'tour naissant meme texte sans id : reset');
  state = res.state;

  // Deux messages user identiques sans id coexistent : cles distinctes et
  // nouveau tour detecte.
  const newUser = { type: 'user', content: [{ type: 'text', text: sameText }] };
  const newAssistant = { type: 'assistant', id: 'new-a', content: [{ type: 'text', text: 'Nouveau' }] };
  res = accumulateDraftFromMessages(
    { data: [newAssistant, newUser, oldAssistant, oldUser] },
    state,
  );
  assert.equal(res.draft, 'Nouveau');
  assert.equal(res.state.turnKey, 'fallback:user:Encore#2');

  // Un idle dans la fenetre est une frontiere : seuls les assistants plus
  // recents sont conserves, l ancien etat n est jamais fusionne.
  state = accumulateDraftFromMessages({
    data: [
      { type: 'assistant', id: 'pre-idle', content: [{ type: 'text', text: 'Avant' }] },
      oldUser,
    ],
  }).state;
  const afterIdle = {
    type: 'assistant',
    id: 'post-idle',
    content: [{ type: 'text', text: 'Apres' }],
  };
  res = accumulateDraftFromMessages(
    { data: [afterIdle, { type: 'idle' }, { type: 'assistant', id: 'before-idle', content: [{ type: 'text', text: 'Avant' }] }] },
    state,
  );
  assert.equal(res.draft, 'Apres');

  // Fenetre sans user et sans aucun recouvrement avec l etat memorise :
  // nouveau tour, reset.
  state = accumulateDraftFromMessages({
    data: [
      { type: 'assistant', id: 'memo', content: [{ type: 'text', text: 'Memoire' }] },
      oldUser,
    ],
  }).state;
  res = accumulateDraftFromMessages(
    { data: [{ type: 'assistant', id: 'autre', content: [{ type: 'text', text: 'Autre' }] }] },
    state,
  );
  assert.equal(res.draft, 'Autre', 'fenetre sans user sans recouvrement : reset');

  // Fenetre glissee normale sans user mais avec recouvrement : conserve.
  const memoMessage = { type: 'assistant', id: 'memo', content: [{ type: 'text', text: 'Memoire' }] };
  res = accumulateDraftFromMessages(
    {
      data: [
        { type: 'assistant', id: 'suite', content: [{ type: 'text', text: 'Suite' }] },
        memoMessage,
      ],
    },
    state,
  );
  assert.equal(res.draft, 'Memoire\nSuite');
});

test('brouillon : fenetre glissee conserve le draft via les endpoints et purge statique', async () => {
  const portalText = fs.readFileSync(
    new URL('../opencode_vscode/family-portal.mjs', import.meta.url),
    'utf8',
  );
  assert.equal(DRAFT_READ_LIMIT, 10);
  assert.match(portalText, /const draftAccumulators = new Map\(\);/);
  assert.match(portalText, /DRAFT_ACCUMULATOR_MAX_SESSIONS = 256/);
  assert.match(
    portalText,
    /activityCache\.delete\(id\);\s*activityInFlight\.delete\(id\);\s*draftAccumulators\.delete\(id\);/,
  );
  assert.match(
    portalText,
    /activityCache\.delete\(sessionId\);\s*activityInFlight\.delete\(sessionId\);\s*draftAccumulators\.delete\(sessionId\);/,
  );
  assert.match(portalText, /draftAccumulators\.(get|set)\(sessionId/);

  const harness = await startPortal({
    portal: { taskTimeoutMs: 5000, activityCacheMs: 30 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;

    let currentWindow = [
      {
        type: 'assistant',
        id: 'keep-1',
        content: [{ type: 'reasoning', text: 'outil de recouvrement' }],
      },
      {
        type: 'assistant',
        id: 'a1',
        content: [{ type: 'text', text: 'Texte initial du tour' }],
      },
      { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Question longue' }] },
    ];
    harness.fake.messageData = () => currentWindow;
    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    assert.equal((await sendThreadMessage(lea, thread.id, 'Question longue')).status, 202);
    const first = await waitForThreadState(
      lea,
      thread.id,
      (state) => state.busy === true && state.draft === 'Texte initial du tour',
      4000,
    );
    assert.equal(first.draft, 'Texte initial du tour');

    // Fenetre de 10 messages plus recents : le message texte est sorti,
    // keep-1 (plus recent que lui) reste en tete de fenetre.
    const newerIntegrationTools = Array.from({ length: 9 }, (_, i) => ({
      type: 'assistant',
      id: `tool-${i + 10}`,
      content: [{ type: 'reasoning', text: 'outil' }],
    }));
    currentWindow = [
      ...newerIntegrationTools,
      {
        type: 'assistant',
        id: 'keep-1',
        content: [{ type: 'reasoning', text: 'outil de recouvrement' }],
      },
    ];
    await new Promise((resolve) => setTimeout(resolve, 60));
    const overflow = await getThreadState(lea, thread.id);
    assert.equal(overflow.status, 200);
    assert.equal(overflow.data.draft, 'Texte initial du tour');

    // Nouveau message user dans la fenetre : le tour repart de zero.
    currentWindow = [
      { type: 'user', id: 'u2', content: [{ type: 'text', text: 'Nouveau tour' }] },
      { type: 'assistant', id: 'a1', content: [{ type: 'text', text: 'Texte initial du tour' }] },
    ];
    await new Promise((resolve) => setTimeout(resolve, 60));
    const reset = await getThreadState(lea, thread.id);
    assert.equal(reset.data.draft, null, 'nouveau tour : aucun texte du tour precedent');

    releaseWait();
    harness.fake.waitGate = null;
    await waitForThreadState(lea, thread.id, (state) => !state.busy, 5000);
  } finally {
    await harness.close();
  }
});

test('activite : web search/fetch, lectures, ecritures, glob et outils inconnus', () => {
  assert.equal(
    deriveActivityFromMessages({
      data: [activityWebAssistant('search', { query: '  météo\tLyon\u0007  ' })],
    }),
    'Recherche sur le web : météo Lyon',
  );
  const longQuery = deriveActivityFromMessages({
    data: [activityWebAssistant('search', { query: 'requête ' + 'x'.repeat(90) })],
  });
  const queryDetail = longQuery.slice('Recherche sur le web : '.length);
  assert.equal(Array.from(queryDetail).length, 60);
  assert.ok(queryDetail.endsWith('…'));
  assert.equal(
    deriveActivityFromMessages({
      data: [activityWebAssistant('fetch', { url: 'https://example.org/prive?token=t' })],
    }),
    "Lecture d'une page web",
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [activityWebAssistant('search', {})],
    }),
    'Recherche sur le web',
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [activityWebAssistant('autre', { query: 'x' })],
    }),
    'Recherche sur le web…',
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [activityWebAssistant('search', {}, { invalidJson: true })],
    }),
    'Recherche sur le web…',
  );
  // La requete web inattendue ou l URL ne fuit jamais dans l activite.
  const webFetch = deriveActivityFromMessages({
    data: [activityWebAssistant('fetch', { url: 'https://example.org/prive?token=t' })],
  });
  assert.ok(!webFetch.includes('example.org'));
  assert.ok(!webFetch.includes('token'));

  // Streaming sans input : libelle generique par outil, jamais la commande.
  const shellSecret = deriveActivityFromMessages({
    data: [
      {
        type: 'assistant',
        content: [
          activityToolPart('shell', 'streaming', {
            command: '/usr/bin/curl https://exemple.test --token SECRET123',
          }),
        ],
      },
    ],
  });
  assert.equal(shellSecret, "Préparation de l'action…");
  assert.ok(!shellSecret.includes('SECRET123'));
  assert.ok(!shellSecret.includes('curl'));

  const cases = [
    [activityToolPart('read', 'streaming', {}), "Lecture d'un fichier…"],
    [
      activityToolPart('read', 'running', { path: '/data/atelier/lea/upload-piece.png' }),
      "Lecture d'une pièce jointe…",
    ],
    [
      activityToolPart('read', 'running', { filePath: 'C:\\data\\upload-doc.txt' }),
      "Lecture d'une pièce jointe…",
    ],
    [activityToolPart('read', 'running', { path: '/prive/secret.txt' }), "Lecture d'un fichier…"],
    [activityToolPart('edit', 'streaming', {}), "Écriture d'un fichier…"],
    [activityToolPart('write', 'running', { path: '/tmp/notes.md' }), "Écriture d'un fichier…"],
    [
      activityToolPart('edit', 'running', {
        path: '/data/atelier/lea/.atelier-request.json',
        newString: JSON.stringify({ type: 'chart', title: 'Camembert' }),
      }),
      'Création du graphique : Camembert',
    ],
    [
      activityToolPart('write', 'running', {
        filePath: '/data/atelier/lea/.atelier-request.json',
        content: JSON.stringify({ type: 'inconnu' }),
      }),
      'Préparation de la création…',
    ],
    [
      activityToolPart('edit', 'running', {
        path: '/data/atelier/lea/.atelier-request.json',
        newString: '{ illisible',
      }),
      'Préparation de la création…',
    ],
    [
      activityToolPart('edit', 'running', {
        path: '/data/atelier/lea/.atelier-web-request.json',
        newString: JSON.stringify({ type: 'search', query: 'Recette tarte' }),
      }),
      'Recherche sur le web : Recette tarte',
    ],
    [
      activityToolPart('write', 'running', {
        filePath: '/data/atelier/lea/.atelier-web-request.json',
        content: JSON.stringify({ type: 'fetch', url: 'https://example.org/a' }),
      }),
      "Lecture d'une page web",
    ],
    [
      activityToolPart('write', 'running', {
        filePath: '/data/atelier/lea/.atelier-web-request.json',
        content: JSON.stringify({ type: 'inconnu' }),
      }),
      'Préparation de la recherche…',
    ],
    [
      activityToolPart('edit', 'running', {
        path: '/data/atelier/lea/.atelier-web-request.json',
        newString: 'pas json',
      }),
      'Préparation de la recherche…',
    ],
    [activityToolPart('glob', 'running', { pattern: '**/*.pptx' }), 'Recherche dans les fichiers…'],
    [activityToolPart('autre_outil', 'running', { x: 1 }), 'Traitement en cours…'],
  ];
  for (const [part, expected] of cases) {
    const activity = deriveActivityFromMessages({
      data: [{ type: 'assistant', content: [part] }],
    });
    assert.equal(activity, expected, `outil ${part.name} (${part.state.status})`);
    assert.ok(!activity.includes('/data/atelier'), 'aucun chemin brut');
    assert.ok(!activity.includes('/etc/'), 'aucune commande brute');
  }
});

test('activite : reasoning, texte, tour fini (idle) et absence d assistant', () => {
  const assistant = (...parts) => ({ data: [{ type: 'assistant', content: parts }] });
  assert.equal(deriveActivityFromMessages(assistant({ type: 'reasoning', text: 'x' })), 'Analyse et rédaction…');
  assert.equal(
    deriveActivityFromMessages(assistant({ type: 'reasoning', text: 'x' }, { type: 'text', text: 'y' })),
    'Rédaction de la réponse…',
  );
  assert.equal(
    deriveActivityFromMessages(assistant({ type: 'text', text: 'y' }, { type: 'reasoning', text: 'x' })),
    'Analyse et rédaction…',
  );
  assert.equal(
    deriveActivityFromMessages(
      assistant(
        { type: 'reasoning', text: 'x' },
        activityToolPart('shell', 'completed', { command: '/etc/atelier-create.sh' }),
      ),
    ),
    'Analyse et rédaction…',
  );
  assert.equal(
    deriveActivityFromMessages(
      assistant(activityToolPart('shell', 'completed', { command: '/etc/atelier-create.sh' })),
    ),
    null,
    'outil termine sans texte : aucune activite annoncee',
  );
  assert.equal(deriveActivityFromMessages({ data: [{ type: 'assistant', content: [] }] }), null);
  assert.equal(deriveActivityFromMessages({ data: [] }), null);
  assert.equal(deriveActivityFromMessages(null), null);
  // Message assistant au format {info:{role}, parts:[...]}.
  assert.equal(
    deriveActivityFromMessages({
      data: [{ info: { role: 'assistant' }, parts: [{ type: 'reasoning', text: 'x' }] }],
    }),
    'Analyse et rédaction…',
    'info.role + parts reasoning',
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [
        {
          info: { role: 'assistant' },
          parts: [activityToolPart('glob', 'running', { pattern: '**/*.md' })],
        },
      ],
    }),
    'Recherche dans les fichiers…',
    'info.role + parts outil actif',
  );
  // Un message user plus recent que l assistant empeche de reutiliser
  // l ancienne reponse comme statut du nouveau tour.
  assert.equal(
    deriveActivityFromMessages({
      data: [
        { type: 'user', text: 'Nouvelle question' },
        { type: 'assistant', content: [{ type: 'reasoning', text: 'ancienne' }] },
      ],
    }),
    null,
    'user en tete avant assistant',
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [
        { info: { role: 'user' }, parts: [{ type: 'text', text: 'Question' }] },
        { info: { role: 'assistant' }, parts: [{ type: 'reasoning', text: 'ancienne' }] },
      ],
    }),
    null,
    'info.role user en tete avant assistant',
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [
        { type: 'assistant', content: [{ type: 'reasoning', text: 'en cours' }] },
        { type: 'user', text: 'Question precedente' },
      ],
    }),
    'Analyse et rédaction…',
    'assistant plus recent que l ancien message user',
  );
  assert.equal(
    deriveActivityFromMessages({ data: [{ type: 'user', text: 'Bonjour' }] }),
    null,
    'aucun assistant',
  );
  assert.equal(
    deriveActivityFromMessages({
      data: [
        { type: 'idle' },
        { type: 'assistant', content: [{ type: 'text', text: 'Termine' }] },
      ],
    }),
    null,
    'tour fini (idle)',
  );
  assert.equal(deriveActivityFromMessages({ data: [{ type: 'idle' }] }), null);
  assert.equal(
    deriveActivityFromMessages({
      messages: [{ type: 'assistant', content: [{ type: 'reasoning', text: 'x' }] }],
    }),
    'Analyse et rédaction…',
    'enveloppe {messages:[...]} acceptee',
  );
  // Assistant plus ancien que les 5 premiers messages : ignore.
  // Les 5 premiers messages n ont ni assistant ni user (sinon la regle user
  // en tete expliquerait deja le null) : seule la borne de lecture joue.
  assert.equal(
    deriveActivityFromMessages({
      data: [
        { type: 'event', n: 1 },
        { type: 'event', n: 2 },
        { type: 'event', n: 3 },
        { type: 'event', n: 4 },
        { type: 'event', n: 5 },
        { type: 'assistant', content: [{ type: 'reasoning', text: 'sixieme' }] },
      ],
    }),
    null,
    'assistant au 6e message ignore par la borne des 5 premiers',
  );
});

test('activite : /api/me/state et /threads/<id>/state exposent activity seulement pendant un tour', async () => {
  const harness = await startPortal({ portal: { taskTimeoutMs: 5000 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    const presentationData = [
      {
        type: 'assistant',
        content: [
          { type: 'reasoning', text: 'Je prepare la demande' },
          activityToolPart('edit', 'completed', {
            path: '/data/atelier/lea/.atelier-request.json',
            newString: JSON.stringify({ type: 'pptx', title: 'Sortie scolaire' }),
          }),
          activityToolPart('shell', 'running', { command: '/etc/atelier-create.sh' }),
        ],
      },
    ];
    harness.fake.messageData = presentationData;
    const thread = (await createThread(lea)).data.thread;
    const sid = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    const countActivityFetches = () =>
      harness.fake.requests.filter(
        (r) =>
          r.method === 'GET' &&
          /\/message$/.test(r.path) &&
          /[?&]order=desc(&|$)/.test(r.search) &&
          /[?&]limit=10(&|$)/.test(r.search),
      ).length;

    // Hors tour, meme avec des parts d outil actives cote OpenCode : null.
    const idleState = await lea.get('/api/me/state');
    assert.equal(idleState.status, 200);
    assert.equal(idleState.data.busy, false);
    assert.equal(idleState.data.activity, null);
    const idleThread = await getThreadState(lea, thread.id);
    assert.equal(idleThread.status, 200);
    assert.equal(idleThread.data.busy, false);
    assert.equal(idleThread.data.activity, null);
    assert.equal(countActivityFetches(), 0, 'aucune lecture activite hors tour');

    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    const sent = await sendThreadMessage(lea, thread.id, 'Fais une presentation sur la sortie');
    assert.equal(sent.status, 202);

    const beforeBusy = countActivityFetches();
    const busyState = await lea.get('/api/me/state');
    assert.equal(busyState.status, 200);
    assert.equal(busyState.data.busy, true);
    assert.equal(busyState.data.activity, 'Création de la présentation : Sortie scolaire');
    assert.ok(!busyState.data.activity.includes('/etc/atelier-create.sh'));
    assert.ok(!busyState.data.activity.includes('.atelier-request.json'));
    assert.equal(busyState.data.lastError, null, 'activity ne touche pas lastError');
    assert.equal(busyState.data.recovering, false, 'activity ne touche pas recovering');
    assert.deepEqual(
      busyState.data.messages,
      [{ role: 'user', text: 'Fais une presentation sur la sortie' }],
      'activity ne touche pas messages',
    );
    assert.ok(countActivityFetches() >= beforeBusy + 1, 'lecture activite pendant le tour');
    const activityRequest = harness.fake.requests.find(
      (r) =>
        r.method === 'GET' &&
        /\/message$/.test(r.path) &&
        /[?&]limit=10(&|$)/.test(r.search),
    );
    assert.ok(activityRequest, 'GET /message limit=10 effectue');
    assert.equal(activityRequest.path, `/api/session/${sid}/message`);
    assert.equal(activityRequest.search, '?order=desc&limit=10');
    const afterFirstBusy = countActivityFetches();

    const threadBusy = await getThreadState(lea, thread.id);
    assert.equal(threadBusy.status, 200);
    assert.equal(threadBusy.data.busy, true);
    assert.equal(threadBusy.data.activity, 'Création de la présentation : Sortie scolaire');
    assert.equal(threadBusy.data.lastError, null);
    assert.equal(threadBusy.data.recovering, false);
    assert.equal(
      countActivityFetches(),
      afterFirstBusy,
      'cache court par session : pas de nouvelle lecture immediate',
    );

    // Le rafraichissement manuel pendant un tour rend l'activite reelle
    // (meme calcul que /state), sans repasser a null.
    const refreshed = await refreshThread(lea, thread.id);
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.data.busy, true);
    assert.ok(Object.prototype.hasOwnProperty.call(refreshed.data, 'activity'));
    assert.equal(refreshed.data.activity, 'Création de la présentation : Sortie scolaire');
    assert.ok(
      countActivityFetches() <= afterFirstBusy + 1,
      'refresh : au plus une lecture activite bornee',
    );

    releaseWait();
    harness.fake.waitGate = null;
    const done = await waitForThreadState(lea, thread.id, (state) => !state.busy, 5000);
    assert.equal(done.busy, false);
    assert.equal(done.activity, null, 'tour termine : activity null');
    const idleAgain = await lea.get('/api/me/state');
    assert.equal(idleAgain.status, 200);
    assert.equal(idleAgain.data.busy, false);
    assert.equal(idleAgain.data.activity, null);
  } finally {
    await harness.close();
  }
});

test('activite : timeout reellement borne sur /api/me/state et /threads/<id>/state (reponse differee -> activity null)', async () => {
  const portalText = fs.readFileSync(
    new URL('../opencode_vscode/family-portal.mjs', import.meta.url),
    'utf8',
  );
  assert.equal(DEFAULT_ACTIVITY_TIMEOUT_MS, 2000);
  assert.equal(DEFAULT_ACTIVITY_CACHE_MS, 2000);
  assert.ok(!portalText.includes('const ACTIVITY_TIMEOUT_MS'), 'constante morte retiree');
  assert.match(
    portalText,
    /isPositiveInt\(\s*options\.activityTimeoutMs,\s*DEFAULT_ACTIVITY_TIMEOUT_MS,?\s*\)/,
  );

  async function runSlowCase(endpoint) {
    const harness = await startPortal({
      portal: { taskTimeoutMs: 5000, activityTimeoutMs: 120 },
    });
    try {
      const admin = makeClient(harness.baseUrl);
      await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
      assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
      const lea = makeClient(harness.baseUrl);
      await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
      const thread = (await createThread(lea)).data.thread;
      const slowActivity = [
        { type: 'assistant', content: [{ type: 'reasoning', text: 'reponse lente' }] },
      ];
      // Le faux serveur ne repond qu au-dela de la borne de 120 ms.
      harness.fake.messageHandler = async (sessionId, record) => {
        if (record && /[?&]limit=10(&|$)/.test(record.search || '')) {
          return { delay: 400, status: 200, body: { data: slowActivity } };
        }
        return null;
      };
      let releaseWait;
      harness.fake.waitGate = new Promise((resolve) => {
        releaseWait = resolve;
      });
      assert.equal((await sendThreadMessage(lea, thread.id, 'Travail lent')).status, 202);
      const t0 = Date.now();
      const res =
        endpoint === 'state'
          ? await lea.get('/api/me/state')
          : await getThreadState(lea, thread.id);
      const elapsed = Date.now() - t0;
      assert.equal(res.status, 200);
      assert.equal(res.data.busy, true);
      assert.equal(
        res.data.activity,
        null,
        `reponse differee au-dela de 120 ms : activity null (${endpoint})`,
      );
      assert.ok(
        elapsed < 350,
        `${endpoint} borne par activityTimeoutMs (${elapsed} ms pour une reponse a 400 ms)`,
      );
      assert.equal(res.data.lastError, null);
      assert.equal(res.data.recovering, false);
      releaseWait();
      harness.fake.waitGate = null;
      await waitForThreadState(lea, thread.id, (item) => !item.busy, 5000);
      // Laisse la reponse differee du faux serveur se terminer proprement.
      await new Promise((resolve) => setTimeout(resolve, 300));
    } finally {
      await harness.close();
    }
  }

  await runSlowCase('state');
  await runSlowCase('thread');
});

test('activite : lectures en vol dedupliquees par session et cache 2 s', async () => {
  const portalText = fs.readFileSync(
    new URL('../opencode_vscode/family-portal.mjs', import.meta.url),
    'utf8',
  );
  assert.equal(DEFAULT_ACTIVITY_CACHE_MS, 2000);
  assert.match(
    portalText,
    /isPositiveInt\(\s*options\.activityCacheMs,\s*ACTIVITY_CACHE_TTL_MS,?\s*\)/,
  );
  const harness = await startPortal({ portal: { taskTimeoutMs: 5000 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'reasoning', text: 'en cours' }] },
    ];
    harness.fake.messageHandler = async (sessionId, record) => {
      if (record && /[?&]limit=10(&|$)/.test(record.search || '')) {
        await new Promise((resolve) => setTimeout(resolve, 180));
        return null;
      }
      return null;
    };
    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    assert.equal((await sendThreadMessage(lea, thread.id, 'Tour en cours')).status, 202);
    const countActivityFetches = () =>
      harness.fake.requests.filter(
        (r) =>
          r.method === 'GET' &&
          /\/message$/.test(r.path) &&
          /[?&]limit=10(&|$)/.test(r.search || ''),
      ).length;

    const [fromState, fromThread] = await Promise.all([
      lea.get('/api/me/state'),
      getThreadState(lea, thread.id),
    ]);
    assert.equal(fromState.data.activity, 'Analyse et rédaction…');
    assert.equal(fromThread.data.activity, 'Analyse et rédaction…');
    assert.equal(
      countActivityFetches(),
      1,
      'deux requetes concurrentes partagent la meme lecture en vol',
    );

    const cached = await lea.get('/api/me/state');
    assert.equal(cached.data.activity, 'Analyse et rédaction…');
    assert.equal(countActivityFetches(), 1, 'cache par session : aucune nouvelle lecture');
    releaseWait();
    harness.fake.waitGate = null;
    await waitForThreadState(lea, thread.id, (item) => !item.busy, 5000);
    await new Promise((resolve) => setTimeout(resolve, 60));
  } finally {
    await harness.close();
  }
});

test('activite : cache activityCacheMs injecte expire et relance une lecture', async () => {
  const portalText = fs.readFileSync(
    new URL('../opencode_vscode/family-portal.mjs', import.meta.url),
    'utf8',
  );
  assert.equal(DEFAULT_ACTIVITY_CACHE_MS, 2000);
  assert.match(
    portalText,
    /isPositiveInt\(\s*options\.activityCacheMs,\s*ACTIVITY_CACHE_TTL_MS,?\s*\)/,
  );
  const harness = await startPortal({ portal: { taskTimeoutMs: 5000, activityCacheMs: 80 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    harness.fake.messageData = [
      { type: 'assistant', content: [{ type: 'reasoning', text: 'en cours' }] },
    ];
    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    assert.equal((await sendThreadMessage(lea, thread.id, 'Tour long')).status, 202);
    const countActivityFetches = () =>
      harness.fake.requests.filter(
        (r) =>
          r.method === 'GET' &&
          /\/message$/.test(r.path) &&
          /[?&]limit=10(&|$)/.test(r.search || ''),
      ).length;

    const first = await waitForThreadState(
      lea,
      thread.id,
      (state) => state.busy === true && state.activity === 'Analyse et rédaction…',
      4000,
    );
    assert.equal(first.activity, 'Analyse et rédaction…');
    const afterFirst = countActivityFetches();
    assert.equal(afterFirst, 1, 'premiere lecture activite');

    const hit = await lea.get('/api/me/state');
    assert.equal(hit.data.activity, 'Analyse et rédaction…');
    assert.equal(countActivityFetches(), afterFirst, 'hit de cache avant expiration');

    await new Promise((resolve) => setTimeout(resolve, 130));
    const expired = await lea.get('/api/me/state');
    assert.equal(expired.data.activity, 'Analyse et rédaction…');
    assert.equal(
      countActivityFetches(),
      afterFirst + 1,
      'nouvelle lecture apres expiration de activityCacheMs',
    );
    releaseWait();
    harness.fake.waitGate = null;
    await waitForThreadState(lea, thread.id, (state) => !state.busy, 5000);
  } finally {
    await harness.close();
  }
});

test('activite : promptAccepted masque l ancien statut avant acceptation, echec non bloquant puis activite reelle', async () => {
  const portalText = fs.readFileSync(
    new URL('../opencode_vscode/family-portal.mjs', import.meta.url),
    'utf8',
  );
  assert.match(portalText, /state\.promptAccepted = false;/);
  assert.match(portalText, /state\.promptAccepted = true;/);
  assert.match(portalText, /state\.promptAccepted === true/);
  const harness = await startPortal({ portal: { taskTimeoutMs: 5000 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    harness.fake.messageData = [
      {
        type: 'assistant',
        content: [
          { type: 'text', text: 'Brouillon en cours' },
          { type: 'reasoning', text: 'ancien tour' },
        ],
      },
    ];

    // 1) Echec avant acceptation du prompt : le drapeau ne bloque pas la suite.
    harness.fake.promptHandler = async () => ({ status: 500, body: { error: 'boom' } });
    assert.equal((await sendThreadMessage(lea, thread.id, 'Echec prompt')).status, 202);
    const failed = await waitForThreadState(
      lea,
      thread.id,
      (state) => !state.busy && !state.accountBusy,
      4000,
    );
    assert.equal(failed.busy, false);
    assert.equal(failed.activity, null);
    assert.equal(failed.draft, null);
    assert.ok(failed.lastError, 'erreur du prompt avant acceptation visible');

    // 2) Tour bloque avant acceptation du POST /prompt : l ancien assistant
    // existe cote OpenCode mais ne doit pas etre expose comme activite.
    let releasePrompt = null;
    harness.fake.promptHandler = async () => {
      await new Promise((resolve) => {
        releasePrompt = resolve;
      });
      return { status: 200, body: {} };
    };
    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    const countActivityFetches = () =>
      harness.fake.requests.filter(
        (r) =>
          r.method === 'GET' &&
          /\/message$/.test(r.path) &&
          /[?&]limit=10(&|$)/.test(r.search || ''),
      ).length;
    const before = countActivityFetches();
    assert.equal((await sendThreadMessage(lea, thread.id, 'Tour a accepter')).status, 202);
    await waitForCondition(() => typeof releasePrompt === 'function', 2000);
    const pending = await lea.get('/api/me/state');
    assert.equal(pending.data.busy, true);
    assert.equal(
      pending.data.activity,
      null,
      'promptAccepted=false : ancien assistant masque',
    );
    assert.equal(
      pending.data.draft,
      null,
      'promptAccepted=false : ancien brouillon masque',
    );
    assert.equal(
      countActivityFetches(),
      before,
      'aucune lecture activite avant acceptation du prompt',
    );

    // 3) Acceptation : le libelle apparait des le poll suivant.
    releasePrompt();
    const accepted = await waitForThreadState(
      lea,
      thread.id,
      (state) =>
        state.busy === true &&
        state.activity === 'Analyse et rédaction…' &&
        state.draft === 'Brouillon en cours',
      4000,
    );
    assert.equal(accepted.activity, 'Analyse et rédaction…');
    assert.equal(accepted.draft, 'Brouillon en cours');
    assert.ok(countActivityFetches() > before, 'lecture activite apres acceptation');
    releaseWait();
    harness.fake.waitGate = null;
    const done = await waitForThreadState(lea, thread.id, (state) => !state.busy, 5000);
    assert.equal(done.draft, null, 'plus de brouillon une fois le tour termine');
  } finally {
    await harness.close();
  }
});

test('UI activite : #typing-label, #status et libelle de travail suivent data.activity', () => {
  const portalSource = fs.readFileSync(
    new URL('../opencode_vscode/family-portal.mjs', import.meta.url),
    'utf8',
  );
  const appSource = fs.readFileSync(
    new URL('../opencode_vscode/family-portal/app.js', import.meta.url),
    'utf8',
  );
  const cssText = fs.readFileSync(
    new URL('../opencode_vscode/family-portal/app.css', import.meta.url),
    'utf8',
  );
  // #typing n est plus une zone live : #status (role=status) annonce seul.
  assert.match(
    portalSource,
    /<div id="typing" class="typing" aria-hidden="true" hidden data-phase="sent"><span class="spinner" aria-hidden="true"><\/span><span class="typing-body"><span id="typing-label">L'atelier travaille…<\/span><span class="typing-steps" aria-hidden="true"><span class="typing-step"><\/span><span class="typing-step"><\/span><span class="typing-step"><\/span><\/span><\/span><span id="typing-elapsed" class="typing-elapsed" aria-hidden="true"><\/span><\/div>/,
  );
  // Etapes et duree de l'indicateur (ADR-0109) : ni script ni style en ligne.
  assert.ok(!/<div id="typing"[^>]*\bstyle=/.test(portalSource));
  assert.ok(!/id="typing"[^>]*\bon[a-z]+=/.test(portalSource));
  assert.ok(!/id="typing"[^>]*role="status"/.test(portalSource), 'pas de role status sur #typing');
  assert.match(appSource, /var typingLabelEl = document\.getElementById\('typing-label'\);/);
  assert.match(appSource, /var lastActivity = null;/);
  assert.ok(!appSource.includes('innerHTML'));
  assert.match(cssText, /#typing-label\s*\{/);

  const renderStateStart = appSource.indexOf('function renderState(data)');
  const renderStateBody = appSource.slice(
    renderStateStart,
    appSource.indexOf('\n    function refreshThreads(', renderStateStart),
  );
  assert.match(
    renderStateBody,
    /var activity =\s*typeof data\.activity === 'string' && data\.activity\.trim\(\) \? data\.activity : null;\s*lastActivity = activity;/,
  );
  assert.match(
    renderStateBody,
    /if \(busy\) nextStatus = activity \|\| "L'agent travaille encore…";/,
  );
  assert.match(renderStateBody, /setText\(statusEl, nextStatus\);/);
  const noThreadStart = appSource.indexOf('function renderNoThreadState()');
  const noThreadEnd = appSource.indexOf('\n    function updateThreadTitle(', noThreadStart);
  assert.match(appSource.slice(noThreadStart, noThreadEnd), /lastActivity = null;/);
  const resetStart = appSource.indexOf('function resetThreadView()');
  const resetEnd = appSource.indexOf('\n    function renderState(', resetStart);
  assert.match(appSource.slice(resetStart, resetEnd), /lastActivity = null;/);

  const setTextStart = appSource.indexOf('function setText(node, value)');
  const setTextEnd = appSource.indexOf('\n    function setInert(', setTextStart);
  const setTextSource = appSource.slice(setTextStart, setTextEnd);
  const updateTypingStart = appSource.indexOf('function updateTyping()');
  const updateTypingEnd = appSource.indexOf('\n    function autoGrow(', updateTypingStart);
  const updateTypingSource = appSource.slice(updateTypingStart, updateTypingEnd);
  assert.match(
    updateTypingSource,
    /if \(typingLabelEl\) setText\(typingLabelEl, lastActivity \|\| "L'atelier travaille…"\);/,
  );
  assert.match(
    updateTypingSource,
    /if \(typingEl\) \{ typingEl\.hidden = !\(lastBusy === true \|\| awaitingReply === true\); updateTypingSteps\(lastBusy === true, awaitingReply === true, lastActivity\); \}/,
  );
  const stepsStart = appSource.indexOf('function updateTypingSteps(');
  const stepsEnd = appSource.indexOf('\n  }\n', stepsStart);
  assert.ok(stepsStart > 0 && stepsEnd > stepsStart, 'fonctions d etapes presentes (ADR-0109)');
  const stepsSource = appSource.slice(stepsStart, stepsEnd);
  assert.match(stepsSource, /function resetTypingTimer\(\)/);
  assert.match(stepsSource, /function renderTypingElapsed\(\)/);
  assert.match(stepsSource, /var phase = busy \? \(activity \? 'active' : 'working'\) : \(awaiting \? 'sent' : 'idle'\);/);

  const context = vm.createContext({});
  vm.runInContext(
    [
      "var typingEl = { hidden: true, attrs: {}, setAttribute: function (k, v) { this.attrs[k] = v; } };",
      "var typingLabelEl = { textContent: '' };",
      "var typingElapsedEl = { textContent: '' };",
      'var typingShownAt = 0;',
      'var typingTimer = null;',
      'var timers = [];',
      'var setInterval = function (fn) { timers.push(fn); return timers.length; };',
      'var clearInterval = function () { timers.length = 0; };',
      'var now = 1700000000000;',
      'Date.now = function () { return now; };',
      'var lastBusy = false;',
      'var awaitingReply = false;',
      'var lastActivity = null;',
      setTextSource,
      updateTypingSource,
      stepsSource,
      'updateTyping();',
      'var first = { hidden: typingEl.hidden, label: typingLabelEl.textContent, phase: typingEl.attrs["data-phase"], elapsed: typingElapsedEl.textContent, timers: timers.length };',
      'lastBusy = true;',
      'updateTyping();',
      'var second = { hidden: typingEl.hidden, label: typingLabelEl.textContent, phase: typingEl.attrs["data-phase"], elapsed: typingElapsedEl.textContent, timers: timers.length };',
      'now += 3000; timers[0]();',
      'var ticked = { elapsed: typingElapsedEl.textContent };',
      'lastActivity = "Création de la présentation : Sortie scolaire";',
      'updateTyping();',
      'var active = { hidden: typingEl.hidden, label: typingLabelEl.textContent, phase: typingEl.attrs["data-phase"], elapsed: typingElapsedEl.textContent };',
      'lastBusy = false;',
      'lastActivity = null;',
      'awaitingReply = true;',
      'updateTyping();',
      'var sent = { hidden: typingEl.hidden, label: typingLabelEl.textContent, phase: typingEl.attrs["data-phase"] };',
      'awaitingReply = false;',
      'updateTyping();',
      'var last = { hidden: typingEl.hidden, label: typingLabelEl.textContent, phase: typingEl.attrs["data-phase"], elapsed: typingElapsedEl.textContent, timers: timers.length };',
      'this.__activityUi = { first: first, second: second, ticked: ticked, active: active, sent: sent, last: last };',
    ].join('\n'),
    context,
  );
  const result = context.__activityUi;
  assert.equal(result.first.hidden, true);
  assert.equal(result.first.label, "L'atelier travaille…");
  assert.equal(result.first.phase, 'idle');
  assert.equal(result.first.elapsed, '');
  assert.equal(result.first.timers, 0);
  assert.equal(result.second.hidden, false);
  assert.equal(result.second.phase, 'working');
  assert.equal(result.second.elapsed, '0 s');
  assert.equal(result.second.timers, 1, 'un seul minuteur, pas un par rendu');
  assert.equal(result.ticked.elapsed, '3 s');
  assert.equal(result.active.hidden, false);
  assert.equal(result.active.label, 'Création de la présentation : Sortie scolaire');
  assert.equal(result.active.phase, 'active');
  assert.equal(result.active.elapsed, '3 s');
  assert.equal(result.sent.phase, 'sent');
  assert.equal(result.sent.label, "L'atelier travaille…");
  assert.equal(result.last.hidden, true);
  assert.equal(result.last.phase, 'idle');
  assert.equal(result.last.elapsed, '');
  assert.equal(result.last.timers, 0, 'minuteur libere quand le bloc est masque');
});

// ---------------------------------------------------------------------------
// 25. Styles de design (0.14.3) : classic/flat/3d/glass/paper
// ---------------------------------------------------------------------------

const DESIGN_STYLES = ['classic', 'flat', '3d', 'glass', 'paper'];

function makeThemeVmTest(stored = {}, matchesDark = false) {
  const storage = new Map(Object.entries(stored));
  const attrs = {};
  const dataset = {};
  let styleValue = '';
  Object.defineProperty(dataset, 'style', {
    get() {
      return styleValue;
    },
    set(value) {
      styleValue = String(value);
      attrs['data-style'] = styleValue;
    },
  });
  const root = {
    dataset,
    style: {},
    setAttribute(name, value) {
      attrs[String(name)] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
  };
  const meta = {
    content: '#2563eb',
    setAttribute(name, value) {
      if (name === 'content') this.content = String(value);
    },
    getAttribute(name) {
      return name === 'content' ? this.content : null;
    },
  };
  const document = {
    documentElement: root,
    querySelector(selector) {
      return selector === 'meta[name="theme-color"]' ? meta : null;
    },
  };
  const localStorage = {
    getItem(key) {
      return storage.has(key) ? storage.get(key) : null;
    },
    setItem(key, value) {
      storage.set(String(key), String(value));
    },
  };
  const mediaQuery = {
    matches: matchesDark,
    addEventListener() {},
    addListener() {},
  };
  const window = {
    localStorage,
    matchMedia() {
      return mediaQuery;
    },
  };
  const context = vm.createContext({ window, document });
  return { context, storage, root, attrs, meta };
}

test('Design : theme.js valide atelier-style, applique data-style avant le CSS et expose AtelierThemeCore', () => {
  const source = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'theme.js'), 'utf8');

  for (const style of DESIGN_STYLES) {
    const harness = makeThemeVmTest({ 'atelier-style': style });
    vm.runInContext(source, harness.context, { filename: 'theme.js' });
    assert.equal(harness.root.dataset.style, style, `data-style pour ${style}`);
    assert.equal(harness.attrs['data-style'], style, `attribut data-style pour ${style}`);
    const core = harness.context.window.AtelierThemeCore;
    assert.ok(core, 'AtelierThemeCore expose');
    assert.equal(core.STYLE_KEY, 'atelier-style');
    assert.equal(core.STYLE_DEFAULT, 'classic');
    assert.equal(core.normalizeStyle(style), style);
    assert.equal(core.currentStyle(), style);
    assert.equal(core.courant(), style);
    assert.equal(core.styles, core.STYLE_VALUES);
  }

  // Valeur absente, invalide ou heritee d Object.prototype : repli classique.
  for (const stored of [{}, { 'atelier-style': 'neon' }, { 'atelier-style': 'toString' }, { 'atelier-style': '' }]) {
    const harness = makeThemeVmTest(stored);
    vm.runInContext(source, harness.context, { filename: 'theme.js' });
    const core = harness.context.window.AtelierThemeCore;
    assert.equal(harness.root.dataset.style, 'classic');
    assert.equal(core.normalizeStyle('inconnu'), 'classic');
    assert.equal(core.normalizeStyle(undefined), 'classic');
    assert.equal(core.normalizeStyle('toString'), 'classic');
    assert.equal(core.currentStyle(), 'classic');
  }

  const harness = makeThemeVmTest();
  vm.runInContext(source, harness.context, { filename: 'theme.js' });
  const core = harness.context.window.AtelierThemeCore;
  assert.deepEqual(Object.keys(core.STYLE_VALUES).sort(), [...DESIGN_STYLES].sort());
  assert.equal(typeof core.applyStyle, 'function');
  assert.equal(typeof core.setStyle, 'function');
  assert.equal(typeof core.apply, 'function');
  assert.equal(typeof core.set, 'function');
  assert.equal(typeof core.courant, 'function');

  // setStyle valide et persiste ; une valeur invalide est ignoree sans ecrasement.
  assert.equal(core.setStyle('glass'), 'glass');
  assert.equal(harness.root.dataset.style, 'glass');
  assert.equal(harness.storage.get('atelier-style'), 'glass');
  assert.equal(core.currentStyle(), 'glass');
  assert.equal(core.setStyle('neon'), null);
  assert.equal(harness.root.dataset.style, 'glass');
  assert.equal(harness.storage.get('atelier-style'), 'glass');
  assert.equal(core.set('paper'), 'paper');
  assert.equal(harness.root.dataset.style, 'paper');
  assert.equal(harness.storage.get('atelier-style'), 'paper');
  assert.equal(core.apply('flat'), 'flat');
  assert.equal(harness.root.dataset.style, 'flat');
  assert.equal(harness.storage.get('atelier-style'), 'paper', 'apply ne persiste pas');
});

test('Design : pwa.js câble les boutons data-style-option, aria-pressed et clic', () => {
  const themeSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'theme.js'), 'utf8');
  const pwaSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'pwa.js'), 'utf8');
  assert.ok(pwaSource.includes('data-style-option'));
  assert.ok(pwaSource.includes('STYLE_KEY'));

  function makeButton(attr, value, details) {
    const attrs = { [attr]: value, 'aria-pressed': 'false' };
    const listeners = {};
    return {
      attrs,
      addEventListener(type, fn) {
        listeners[type] = fn;
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      },
      setAttribute(name, value) {
        attrs[String(name)] = String(value);
      },
      closest(selector) {
        return selector === 'details' ? details : null;
      },
      click() {
        if (listeners.click) listeners.click({ currentTarget: this });
      },
    };
  }

  const summary = { focus() {} };
  const details = {
    open: true,
    addEventListener() {},
    querySelector(selector) {
      return selector === 'summary' ? summary : null;
    },
  };
  const themeButtons = ['light', 'dark', 'system'].map((value) =>
    makeButton('data-theme-option', value, details),
  );
  const accentButtons = ['blue', 'violet', 'amber'].map((value) =>
    makeButton('data-accent-option', value, details),
  );
  const styleButtons = [...DESIGN_STYLES, 'neon'].map((value) =>
    makeButton('data-style-option', value, details),
  );
  const document = {
    readyState: 'complete',
    activeElement: null,
    body: {},
    documentElement: null,
    querySelector() {
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-theme-option]') return themeButtons;
      if (selector === '[data-accent-option]') return accentButtons;
      if (selector === '[data-style-option]') return styleButtons;
      if (selector === 'details.theme-menu') return [details];
      return [];
    },
    addEventListener() {},
  };
  document.activeElement = document.body;

  const storage = new Map();
  const root = {
    dataset: {},
    style: {},
    setAttribute() {},
    getAttribute() {
      return null;
    },
  };
  document.documentElement = root;
  const localStorage = {
    getItem(key) {
      return storage.has(key) ? storage.get(key) : null;
    },
    setItem(key, value) {
      storage.set(String(key), String(value));
    },
  };
  const mediaQuery = { matches: false, addEventListener() {}, addListener() {} };
  const window = {
    localStorage,
    matchMedia() {
      return mediaQuery;
    },
    isSecureContext: false,
    addEventListener() {},
  };
  const context = vm.createContext({
    window,
    document,
    navigator: {},
    console,
  });
  vm.runInContext(themeSource, context, { filename: 'theme.js' });
  vm.runInContext(pwaSource, context, { filename: 'pwa.js' });

  const buttonFor = (value) =>
    styleButtons.find((button) => button.attrs['data-style-option'] === value);
  assert.equal(root.dataset.style, 'classic');
  assert.equal(buttonFor('classic').attrs['aria-pressed'], 'true');
  for (const style of ['flat', '3d', 'glass', 'paper', 'neon']) {
    assert.equal(buttonFor(style).attrs['aria-pressed'], 'false', `aria-pressed ${style}`);
  }

  buttonFor('glass').click();
  assert.equal(root.dataset.style, 'glass');
  assert.equal(storage.get('atelier-style'), 'glass');
  assert.equal(buttonFor('glass').attrs['aria-pressed'], 'true');
  assert.equal(buttonFor('classic').attrs['aria-pressed'], 'false');
  assert.equal(window.AtelierTheme.getStyle(), 'glass');

  buttonFor('3d').click();
  assert.equal(root.dataset.style, '3d');
  assert.equal(storage.get('atelier-style'), '3d');
  assert.equal(buttonFor('3d').attrs['aria-pressed'], 'true');
  assert.equal(buttonFor('glass').attrs['aria-pressed'], 'false');

  // Valeur hors liste (defense en profondeur) : aucun changement d etat.
  buttonFor('neon').click();
  assert.equal(root.dataset.style, '3d');
  assert.equal(storage.get('atelier-style'), '3d');
  assert.equal(buttonFor('neon').attrs['aria-pressed'], 'false');
});

test('Design : menu Theme contient les 5 styles sur /app et les pages anonymes', async () => {
  const harness = await startPortal();
  try {
    const anon = makeClient(harness.baseUrl);
    const login = await anon.get('/login');
    assert.equal(login.status, 200);
    assert.ok(login.text.includes('<p class="theme-label">Design</p>'));
    assert.ok(login.text.includes('aria-label="Design"'));
    for (const [style, label] of [
      ['classic', 'Classique'],
      ['flat', 'Flat'],
      ['3d', '3D'],
      ['glass', 'Verre'],
      ['paper', 'Papier'],
    ]) {
      assert.ok(
        login.text.includes(
          `<button type="button" data-style-option="${style}" aria-pressed="false">${label}</button>`,
        ),
        `/login : style ${style}`,
      );
    }

    // Pages pre-MFA (setup puis TOTP) : meme menu Design partout.
    const pending = makeClient(harness.baseUrl);
    const pendingLogin = await loginPassword(pending, 'admin', ADMIN_PASSWORD);
    assert.equal(pendingLogin.status, 303);
    assert.equal(pendingLogin.headers.get('location'), '/setup/totp');
    const setupPage = await pending.get('/setup/totp');
    assert.equal(setupPage.status, 200);
    assert.ok(setupPage.text.includes('<p class="theme-label">Design</p>'), 'Design sur /setup/totp');
    for (const style of DESIGN_STYLES) {
      assert.ok(
        setupPage.text.includes(`data-style-option="${style}" aria-pressed="false"`),
        `/setup/totp : bouton ${style}`,
      );
    }

    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    const totpClient = makeClient(harness.baseUrl);
    const totpLogin = await loginPassword(totpClient, 'admin', ADMIN_PASSWORD);
    assert.equal(totpLogin.status, 303);
    assert.equal(totpLogin.headers.get('location'), '/auth/totp');
    const totpPage = await totpClient.get('/auth/totp');
    assert.equal(totpPage.status, 200);
    assert.ok(totpPage.text.includes('<p class="theme-label">Design</p>'), 'Design sur /auth/totp');
    for (const style of DESIGN_STYLES) {
      assert.ok(
        totpPage.text.includes(`data-style-option="${style}" aria-pressed="false"`),
        `/auth/totp : bouton ${style}`,
      );
    }

    for (const pagePath of ['/app', '/app/files', '/admin', '/admin/files']) {
      const page = await admin.get(pagePath);
      assert.equal(page.status, 200, pagePath);
      assert.ok(page.text.includes('<p class="theme-label">Design</p>'), `Design sur ${pagePath}`);
      assert.ok(page.text.includes('aria-label="Design"'), `groupe Design sur ${pagePath}`);
      for (const style of DESIGN_STYLES) {
        assert.ok(
          page.text.includes(`data-style-option="${style}" aria-pressed="false"`),
          `${pagePath} : bouton ${style}`,
        );
      }
    }
  } finally {
    await harness.close();
  }
});

function extractDesignDeclarations(cssText, style) {
  const clean = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = new RegExp(`:root\\[data-style="${style}"\\][^{]*\\{([^}]*)\\}`, 'g');
  const parts = [];
  let match;
  while ((match = re.exec(clean)) !== null) parts.push(match[1]);
  return parts.join('\n');
}

test('Design CSS : flat/3d/glass/paper, composants, variables texte intactes, mouvement reduit et SW v5', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const swJs = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'sw.js'), 'utf8');
  assert.ok(swJs.includes("const CACHE_NAME = 'atelier-static-v6'"));

  const components = [
    '.bar',
    '.chat-shell',
    '.composer-box',
    '.msg-bubble',
    '.modal-panel',
    '.toasts .toast',
    '.card',
    '.file',
    '.admin-thread-messages',
    'button',
  ];
  for (const style of ['flat', '3d', 'glass', 'paper']) {
    assert.ok(cssText.includes(`:root[data-style="${style}"]`), `bloc ${style}`);
    for (const component of components) {
      assert.ok(
        cssText.includes(`:root[data-style="${style}"] ${component}`),
        `${style} couvre ${component}`,
      );
    }
  }

  // Aucun style ne redefinit une variable de couleur de texte.
  const styleRules = [
    ...cssText.matchAll(/:root\[data-style="(?:flat|3d|glass|paper)"\][^{]*\{([^}]*)\}/g),
  ];
  assert.ok(styleRules.length > 0);
  const allStyleDeclarations = styleRules.map((match) => match[1]).join('\n');
  assert.ok(
    !/--(?:fg|fg-soft|accent|accent-hover|accent-soft|on-accent|muted|error|error-soft|user-fg|on-danger|on-success)\s*:/.test(
      allStyleDeclarations,
    ),
    'aucune variable de couleur de texte redefinie par un style',
  );

  // flat : faibles rayons, bordures franches, aucune ombre ni degrade.
  const flatDecls = extractDesignDeclarations(cssText, 'flat');
  assert.match(flatDecls, /border-radius:\s*2px/);
  assert.match(flatDecls, /border-color:\s*var\(--border-strong\)/);
  assert.match(flatDecls, /box-shadow:\s*none/);
  assert.match(flatDecls, /background-image:\s*none/);
  const flatShadows = flatDecls.match(/box-shadow\s*:[^;]+/g) || [];
  assert.ok(flatShadows.length > 0);
  assert.ok(
    flatShadows.every((declaration) => /none/.test(declaration)),
    'flat n herite d aucune ombre decorative',
  );

  // 3d : ombres multiples, degrades legers, transition courte, active enfonce.
  const relief3d = extractDesignDeclarations(cssText, '3d');
  assert.match(relief3d, /--relief-shadow:\s*[\s\S]*?rgba/);
  assert.match(relief3d, /--relief-shadow-pressed:/);
  assert.match(relief3d, /--relief-gradient:\s*linear-gradient\(/);
  assert.match(relief3d, /--relief-duration:\s*0\.12s/);
  assert.match(relief3d, /box-shadow:\s*var\(--relief-shadow\)/);
  assert.match(relief3d, /background-image:\s*var\(--relief-gradient\)/);
  assert.match(relief3d, /transition:[^;]*var\(--relief-duration\)/);
  assert.match(
    cssText,
    /:root\[data-style="3d"\] button:active:not\(:disabled\)[\s\S]*?\{[\s\S]*?transform:\s*translateY\(1px\);\s*box-shadow:\s*var\(--relief-shadow-pressed\);/,
  );
  assert.ok(cssText.includes(':root[data-style="3d"][data-theme="dark"]'));

  // glass : surfaces translucides, backdrop-filter + -webkit-, fond decoratif,
  // repli opaque @supports not.
  const glassDecls = extractDesignDeclarations(cssText, 'glass');
  assert.match(glassDecls, /--glass-bg:\s*rgba\(/);
  assert.match(glassDecls, /--glass-bg-strong:\s*rgba\(/);
  assert.match(glassDecls, /--glass-bg-opaque:\s*#[0-9a-f]{6}/i);
  assert.match(glassDecls, /--glass-deco-a:\s*#[0-9a-f]{6}/i);
  assert.match(glassDecls, /--glass-deco-b:\s*#[0-9a-f]{6}/i);
  assert.match(glassDecls, /-webkit-backdrop-filter:\s*blur\(/);
  assert.match(glassDecls, /backdrop-filter:\s*blur\([^;]*saturate\(/);
  assert.match(glassDecls, /radial-gradient\(/);
  const supportsIndex = cssText.indexOf('@supports not (backdrop-filter: blur(1px))');
  assert.ok(supportsIndex > 0, 'bloc @supports not backdrop-filter present');
  const fallbackBlock = cssText.slice(supportsIndex, cssText.indexOf('\n}\n\n:root[data-style="paper"]', supportsIndex));
  assert.match(fallbackBlock, /background:\s*var\(--glass-bg-opaque\)/);
  assert.match(fallbackBlock, /backdrop-filter:\s*none/);
  assert.match(cssText, /:root\[data-style="glass"\]\[data-theme="dark"\]/);

  // paper : tons chauds en degrades CSS, coins peu arrondis, ombre douce,
  // titres serif systeme, aucune image externe.
  const paperDecls = extractDesignDeclarations(cssText, 'paper');
  assert.match(paperDecls, /--paper-wash:\s*linear-gradient\(/);
  assert.match(paperDecls, /--paper-shadow:\s*0 1px 2px/);
  assert.match(paperDecls, /--paper-serif:\s*Georgia,\s*"Times New Roman",\s*Times,\s*serif/);
  assert.match(paperDecls, /font-family:\s*var\(--paper-serif\)/);
  assert.match(paperDecls, /border-radius:\s*4px/);
  assert.match(paperDecls, /box-shadow:\s*var\(--paper-shadow\)/);
  assert.ok(!/url\s*\(/i.test(paperDecls), 'paper sans image externe');
  assert.ok(!/https?:\/\//i.test(paperDecls), 'paper sans URL');
  assert.ok(cssText.includes(':root[data-style="paper"][data-theme="dark"]'));

  // Mouvement reduit et cibles 44 px toujours presents apres les styles.
  const reduceBlock = cssText.slice(cssText.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reduceBlock, /transition-duration:\s*0\.01ms\s*!important/);
  assert.match(reduceBlock, /animation-duration:\s*0\.01ms\s*!important/);
  assert.ok(cssText.indexOf(':root[data-style="3d"]') < cssText.indexOf('@media (prefers-reduced-motion: reduce)'));
  assertMobileTapTargets(cssText, ['.theme-options button', 'button', '.scroll-bottom', '.send-btn']);
});

function parseCssColorForTest(value) {
  const text = String(value).trim();
  const hexMatch = /^#([0-9a-f]{6})$/i.exec(text);
  if (hexMatch) {
    return {
      rgb: [
        parseInt(hexMatch[1].slice(0, 2), 16),
        parseInt(hexMatch[1].slice(2, 4), 16),
        parseInt(hexMatch[1].slice(4, 6), 16),
      ],
      a: 1,
    };
  }
  const rgbaMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/.exec(
    text,
  );
  assert.ok(rgbaMatch, `couleur analysable: ${value}`);
  return {
    rgb: [Number(rgbaMatch[1]), Number(rgbaMatch[2]), Number(rgbaMatch[3])],
    a: rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]),
  };
}

function compositeOverHex(foreground, background) {
  const fg = parseCssColorForTest(foreground);
  const bg = parseCssColorForTest(background);
  assert.equal(bg.a, 1, `fond de base opaque attendu: ${background}`);
  const rgb = fg.rgb.map((channel, index) =>
    Math.round(channel * fg.a + bg.rgb[index] * (1 - fg.a)),
  );
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

test('Design WCAG : surfaces glass composees sur --bg et degrades de base, 2 themes x 3 accents >= 4,5:1', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const rules = parseRootVars(cssText);
  assert.ok(rules.has(':root[data-style="glass"]'));
  assert.ok(rules.has(':root[data-style="glass"][data-theme="dark"]'));

  for (const theme of ['light', 'dark']) {
    for (const accent of ['blue', 'violet', 'amber']) {
      const selectors = [':root'];
      if (accent !== 'blue') selectors.push(`:root[data-accent="${accent}"]`);
      if (theme === 'dark') {
        selectors.push(':root[data-theme="dark"]');
        if (accent !== 'blue') {
          selectors.push(`:root[data-theme="dark"][data-accent="${accent}"]`);
        }
      }
      selectors.push(':root[data-style="glass"]');
      if (theme === 'dark') selectors.push(':root[data-style="glass"][data-theme="dark"]');
      const vars = resolveVars(rules, selectors);

      const baseSurfaces = ['--bg', '--glass-deco-a', '--glass-deco-b'];
      const glassSurfaces = ['--glass-bg', '--glass-bg-strong', '--glass-bg-opaque'];
      const textVars = ['--fg', '--fg-soft', '--muted', '--error', '--accent', '--user-fg'];

      for (const base of baseSurfaces) {
        for (const surface of glassSurfaces) {
          const effective = compositeOverHex(vars[surface], vars[base]);
          for (const textVar of textVars) {
            const ratio = contrastRatio(vars[textVar], effective);
            assert.ok(
              ratio >= 4.5,
              `${theme}/${accent} ${textVar} sur ${surface} compose sur ${base} = ${ratio.toFixed(2)} (< 4.5)`,
            );
          }
        }
      }
    }
  }
});

test('UI 0.14.3 (correctifs) : --bar-h/--composer-h mesures, toasts au-dessus de Revenir en bas, menu mobile', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const rules = parseRootVars(cssText);

  // Replis CSS raisonnables avant mesure / sans JS.
  const rootVars = rules.get(':root');
  assert.equal(rootVars['--bar-h'], '3.5rem');
  assert.equal(rootVars['--composer-h'], '7rem');

  // #toasts : juste au-dessus du bouton Revenir en bas, jamais sur l'en-tete.
  const toastsRuleMatch = /\.toasts\s*\{([^}]*)\}/.exec(cssText);
  assert.ok(toastsRuleMatch, 'regle .toasts presente');
  const toastsRule = toastsRuleMatch[1];
  assert.match(toastsRule, /position:\s*fixed/);
  assert.match(toastsRule, /top:\s*auto/);
  assert.ok(!/top:\s*calc/.test(toastsRule), 'plus de placement en haut sous la barre');
  assert.match(
    toastsRule,
    /bottom:\s*calc\(var\(--composer-h, 7rem\) \+ 4\.25rem\);/,
  );
  assert.ok(
    !/env\(safe-area-inset/.test(toastsRule),
    'aucun double comptage de l encoche dans .toasts',
  );
  assert.match(toastsRule, /right:\s*1rem/);
  assert.match(toastsRule, /left:\s*auto/);
  assert.match(toastsRule, /max-width:\s*min\(420px, calc\(100vw - 2rem\)\)/);
  assert.ok(!/bottom:\s*calc\(7rem/.test(toastsRule), 'plus de bottom fixe a 7rem');
  assert.ok(!/translateX\(-50%\)/.test(toastsRule), 'plus de centrage horizontal fixe');
  // 4.25rem place le bas des toasts au-dessus du bouton de 44 px (0.75 + 2.75rem).
  assert.ok(4.25 > 0.75 + 44 / 16, 'reserve toasts superieure au bouton Revenir en bas');

  // #scroll-bottom : juste au-dessus du composer (et typing/error cumules).
  const scrollRuleMatch = /\.scroll-bottom\s*\{([^}]*)\}/.exec(cssText);
  assert.ok(scrollRuleMatch, 'regle .scroll-bottom presente');
  const scrollRule = scrollRuleMatch[1];
  assert.match(
    scrollRule,
    /bottom:\s*calc\(var\(--composer-h, 7rem\) \+ 0\.75rem\);/,
  );
  assert.ok(
    !/env\(safe-area-inset/.test(scrollRule),
    'aucun double comptage de l encoche dans .scroll-bottom',
  );
  assert.match(scrollRule, /right:\s*1rem/);
  assert.ok(!/bottom:\s*calc\(5\.5rem/.test(scrollRule), 'plus de bottom fixe a 5.5rem');

  // app.js : mesure du composer via ResizeObserver + resize, --composer-h seul.
  assert.match(appSource, /function initLayoutMetrics\(\)/);
  assert.match(appSource, /new ResizeObserver\(/);
  assert.match(appSource, /window\.addEventListener\('resize', measure\)/);
  assert.ok(
    !appSource.includes("setProperty('--bar-h'"),
    'app.js n observe plus la barre : pwa.js la mesure sur toutes les pages',
  );
  assert.match(appSource, /root\.style\.setProperty\('--composer-h', composerH \+ 'px'\)/);
  assert.match(
    appSource,
    /visibleHeight\(formEl\) \+ visibleHeight\(typingEl\) \+ visibleHeight\(errorEl\)/,
  );
  assert.match(appSource, /function visibleHeight\(node\) \{\s*if \(!node \|\| node\.hidden\) return 0;/);
  assert.match(appSource, /initLayoutMetrics\(\);\s*initChat\(\);\s*initGallery\(\);/);

  // pwa.js : mesure universelle de la barre (toutes pages via layout()).
  const pwaSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'pwa.js'), 'utf8');
  assert.match(pwaSource, /function initBarMetrics\(\)/);
  assert.match(pwaSource, /document\.querySelector\('\.bar'\)/);
  assert.match(pwaSource, /new ResizeObserver\(measureBar\)/);
  assert.match(pwaSource, /window\.addEventListener\('resize', measureBar\)/);
  assert.match(pwaSource, /root\.style\.setProperty\('--bar-h', barH \+ 'px'\)/);
  assert.match(pwaSource, /DOMContentLoaded/);
  assert.match(pwaSource, /initBarMetrics\(\);/);

  // Comportement app.js : les hauteurs visibles sont additionnees et republiees.
  const metricsStart = appSource.indexOf('var layoutMeasure = null;');
  const metricsEnd = appSource.indexOf('\n  function initGallery()', metricsStart);
  assert.ok(metricsStart > 0 && metricsEnd > metricsStart);
  const metricsSource = appSource.slice(metricsStart, metricsEnd);
  const cssProps = {};
  const root = {
    style: {
      setProperty(name, value) {
        cssProps[name] = String(value);
      },
    },
  };
  const formNode = { hidden: false, offsetHeight: 130 };
  const typingNode = { hidden: true, offsetHeight: 28 };
  const errorNode = { hidden: false, offsetHeight: 18 };
  const windowListeners = {};
  const observedNodes = [];
  let resizeObserverCallback = null;
  function FakeResizeObserver(callback) {
    resizeObserverCallback = callback;
    this.observe = (node) => observedNodes.push(node);
  }
  const metricsContext = vm.createContext({
    document: {
      documentElement: root,
      getElementById(id) {
        if (id === 'chat-form') return formNode;
        if (id === 'typing') return typingNode;
        if (id === 'error') return errorNode;
        return null;
      },
    },
    window: {
      addEventListener(type, fn) {
        windowListeners[type] = fn;
      },
    },
    ResizeObserver: FakeResizeObserver,
  });
  vm.runInContext(
    `${metricsSource}\ninitLayoutMetrics();\nthis.__measure = layoutMeasure;`,
    metricsContext,
  );
  assert.equal(cssProps['--composer-h'], '148px', 'form 130 + error 18 (typing masque)');
  assert.equal(cssProps['--bar-h'], undefined, 'bar-h non pose par app.js');
  assert.deepEqual(observedNodes, [formNode, typingNode, errorNode]);
  assert.equal(typeof windowListeners.resize, 'function', 'ecoute resize posee');
  assert.equal(typeof metricsContext.__measure, 'function');

  // Typing visible puis erreur masquee : la somme suit l etat reel.
  typingNode.hidden = false;
  resizeObserverCallback();
  assert.equal(cssProps['--composer-h'], '176px', 'form 130 + typing 28 + error 18');
  errorNode.hidden = true;
  windowListeners.resize();
  assert.equal(cssProps['--composer-h'], '158px', 'form 130 + typing 28');

  // Comportement pwa.js : --bar-h mesuree et mise a jour.
  const barSourceStart = pwaSource.indexOf('function initBarMetrics()');
  const barSourceEnd = pwaSource.indexOf('\n\n  initBarMetrics();', barSourceStart);
  assert.ok(barSourceStart > 0 && barSourceEnd > barSourceStart);
  const barSource = pwaSource.slice(barSourceStart, barSourceEnd);
  const barProps = {};
  const barRoot = {
    style: {
      setProperty(name, value) {
        barProps[name] = String(value);
      },
    },
  };
  const barNode = { offsetHeight: 64 };
  const barWindowListeners = {};
  const observedBarNodes = [];
  let barResizeCallback = null;
  function BarResizeObserver(callback) {
    barResizeCallback = callback;
    this.observe = (node) => observedBarNodes.push(node);
  }
  const barContext = vm.createContext({
    document: {
      documentElement: barRoot,
      readyState: 'complete',
      querySelector(selector) {
        return selector === '.bar' ? barNode : null;
      },
      addEventListener() {},
    },
    window: {
      addEventListener(type, fn) {
        barWindowListeners[type] = fn;
      },
    },
    ResizeObserver: BarResizeObserver,
  });
  vm.runInContext(`${barSource}\ninitBarMetrics();`, barContext);
  assert.equal(barProps['--bar-h'], '64px');
  assert.deepEqual(observedBarNodes, [barNode]);
  barNode.offsetHeight = 70;
  barResizeCallback();
  assert.equal(barProps['--bar-h'], '70px');
  barNode.offsetHeight = 66;
  barWindowListeners.resize();
  assert.equal(barProps['--bar-h'], '66px');

  // Menu Theme : panneau fixe sous la barre sous 600 px, aligne a droite au bureau.
  assert.match(cssText, /\.theme-panel\s*\{[^}]*position:\s*absolute;[^}]*right:\s*0;/);
  const mobilePanelIndex = cssText.indexOf('@media (max-width: 600px)');
  assert.ok(mobilePanelIndex > 0, 'media mobile menu theme present');
  const mobilePanelBlock = cssText.slice(
    mobilePanelIndex,
    cssText.indexOf('\n}\n', mobilePanelIndex),
  );
  assert.match(mobilePanelBlock, /\.theme-panel\s*\{/);
  assert.match(mobilePanelBlock, /position:\s*fixed/);
  assert.match(mobilePanelBlock, /left:\s*0\.5rem/);
  assert.match(mobilePanelBlock, /right:\s*0\.5rem/);
  assert.match(
    mobilePanelBlock,
    /top:\s*calc\(var\(--bar-h, 3\.5rem\) \+ 0\.5rem\);/,
  );
  assert.match(mobilePanelBlock, /width:\s*auto/);
  assert.match(mobilePanelBlock, /max-width:\s*none/);
  assert.match(
    mobilePanelBlock,
    /max-height:\s*calc\(100dvh - var\(--bar-h, 3\.5rem\) - 1rem\);/,
  );
  assert.match(mobilePanelBlock, /overflow-y:\s*auto/);
  assert.ok(
    !/env\(safe-area-inset/.test(mobilePanelBlock),
    'aucun double comptage de l encoche dans le panneau menu mobile',
  );

  // Groupe Design en grille reguliere 3 colonnes ; Theme/Palette inchanges.
  assert.match(
    cssText,
    /\.theme-options\[aria-label="Design"\]\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/,
  );
  assert.match(cssText, /\.theme-options\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;/);
  // Statut long : tronque proprement dans l en-tete sans deborder.
  const headerRule = /\.chat-header\s*\{([^}]*)\}/.exec(cssText);
  assert.ok(headerRule, 'regle .chat-header presente');
  assert.match(headerRule[1], /min-width:\s*0;/);
  const statusRule = /\.chat-header \.status\s*\{([^}]*)\}/.exec(cssText);
  assert.ok(statusRule, 'regle .chat-header .status presente');
  assert.match(statusRule[1], /white-space:\s*nowrap;/);
  assert.match(statusRule[1], /overflow:\s*hidden;/);
  assert.match(statusRule[1], /text-overflow:\s*ellipsis;/);
  assert.match(statusRule[1], /min-width:\s*0;/);
  assert.match(statusRule[1], /flex:\s*0 1 auto;/);

  // Les regles des styles design ne touchent pas ces positions.
  assert.ok(!/data-style="[^"]+"\][^{]*\.toasts[^{]*\{[^}]*(?:top|bottom|left|right):/.test(cssText));
});

test('Design systeme sombre : styles alignes sur le dark explicite, contraste glass et .bar sans bloc conteneur', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const rules = parseRootVars(cssText);
  for (const style of ['flat', '3d', 'glass', 'paper']) {
    assert.ok(
      rules.has(`:root:not([data-theme])[data-style="${style}"]`),
      `style ${style} en theme systeme sombre`,
    );
  }

  const styleVarNames = {
    '3d': ['--relief-shadow', '--relief-shadow-pressed', '--relief-gradient', '--relief-duration'],
    glass: [
      '--glass-bg',
      '--glass-bg-strong',
      '--glass-bg-opaque',
      '--glass-border',
      '--glass-highlight',
      '--glass-shadow',
      '--glass-deco-a',
      '--glass-deco-b',
    ],
    paper: ['--paper-wash', '--paper-shadow', '--paper-serif'],
  };
  const paletteNames = [
    '--bg',
    '--bg-elev',
    '--card',
    '--fg',
    '--fg-soft',
    '--muted',
    '--accent',
    '--accent-hover',
    '--accent-soft',
    '--on-accent',
    '--user-bubble',
    '--user-fg',
    '--error',
    '--error-soft',
  ];
  function resolveStyleVars(theme, accent, style) {
    const selectors = [':root'];
    if (accent !== 'blue') selectors.push(`:root[data-accent="${accent}"]`);
    if (theme === 'dark') {
      selectors.push(':root[data-theme="dark"]');
      if (accent !== 'blue') selectors.push(`:root[data-theme="dark"][data-accent="${accent}"]`);
    } else {
      selectors.push(':root:not([data-theme])');
      if (accent !== 'blue') {
        selectors.push(`:root:not([data-theme])[data-accent="${accent}"]`);
      }
    }
    selectors.push(`:root[data-style="${style}"]`);
    if (theme === 'dark') selectors.push(`:root[data-style="${style}"][data-theme="dark"]`);
    else selectors.push(`:root:not([data-theme])[data-style="${style}"]`);
    return resolveVars(rules, selectors);
  }

  for (const accent of ['blue', 'violet', 'amber']) {
    const darkPalette = resolveStyleVars('dark', accent, 'classic');
    const systemDarkPalette = resolveStyleVars('system-dark', accent, 'classic');
    for (const key of paletteNames) {
      assert.equal(
        systemDarkPalette[key],
        darkPalette[key],
        `${key} identique en system-dark/${accent} et dark/${accent}`,
      );
    }
    const normalizeVar = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
    for (const style of ['3d', 'glass', 'paper']) {
      const darkVars = resolveStyleVars('dark', accent, style);
      const systemDarkVars = resolveStyleVars('system-dark', accent, style);
      for (const key of styleVarNames[style]) {
        assert.equal(
          normalizeVar(systemDarkVars[key]),
          normalizeVar(darkVars[key]),
          `${style} ${key} identique en system-dark/${accent} et dark/${accent}`,
        );
      }
    }

    // Surfaces glass composees en system-dark : contrastes AA.
    const vars = resolveStyleVars('system-dark', accent, 'glass');
    for (const base of ['--bg', '--glass-deco-a', '--glass-deco-b']) {
      for (const surface of ['--glass-bg', '--glass-bg-strong', '--glass-bg-opaque']) {
        const effective = compositeOverHex(vars[surface], vars[base]);
        for (const textVar of ['--fg', '--fg-soft', '--muted', '--error', '--accent', '--user-fg']) {
          const ratio = contrastRatio(vars[textVar], effective);
          assert.ok(
            ratio >= 4.5,
            `system-dark/${accent} ${textVar} sur ${surface} compose sur ${base} = ${ratio.toFixed(2)} (< 4.5)`,
          );
        }
      }
    }
  }

  // Aucun bloc de style (y compris system-dark) ne redefinit de couleur texte.
  const styleRules = [
    ...cssText.matchAll(/:root[^{}]*\[data-style="(?:flat|3d|glass|paper)"\][^{]*\{([^}]*)\}/g),
  ];
  assert.ok(styleRules.length > 0);
  const styleDeclarations = styleRules.map((match) => match[1]).join('\n');
  assert.ok(
    !/--(?:fg|fg-soft|accent|accent-hover|accent-soft|on-accent|muted|error|error-soft|user-fg|on-danger|on-success)\s*:/.test(
      styleDeclarations,
    ),
    'aucune variable de couleur de texte redefinie par un style ou son override sombre',
  );

  // .bar ne doit creer ni bloc conteneur ni pile au-dessus du panneau mobile :
  // pas de backdrop-filter/filter/transform/perspective/contain sur .bar.
  const cleanCss = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const rulesList = [...cleanCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const propertyValues = (declarations, property, withWebkit = false) => {
    const re = new RegExp(
      `(?:^|;)\\s*${withWebkit ? '(?:-webkit-)?' : ''}${property}\\s*:\\s*([^;]+)`,
      'g',
    );
    return [...declarations.matchAll(re)].map((match) => match[1].trim().toLowerCase());
  };
  for (const match of rulesList) {
    const selector = match[1];
    const declarations = match[2];
    if (!/(?:^|[,\s])\.bar(?![-\w])/.test(selector)) continue;
    for (const value of propertyValues(declarations, 'backdrop-filter', true)) {
      assert.equal(
        value,
        'none',
        `backdrop-filter non neutralise sur ${selector.trim().slice(0, 80)}`,
      );
    }
    for (const value of propertyValues(declarations, 'filter', true)) {
      assert.equal(value, 'none', `filter interdit sur ${selector.trim().slice(0, 80)}`);
    }
    for (const property of ['transform', 'perspective', 'contain', 'will-change']) {
      for (const value of propertyValues(declarations, property)) {
        assert.ok(
          value === 'none' || value === 'auto',
          `${property} interdit sur ${selector.trim().slice(0, 80)}`,
        );
      }
    }
  }
  const glassBarRule = /:root\[data-style="glass"\] \.bar\s*\{([^}]*)\}/.exec(cssText);
  assert.ok(glassBarRule, 'regle glass .bar dediee');
  assert.match(glassBarRule[1], /background:\s*var\(--glass-bg\)/);
  assert.ok(!/backdrop-filter/.test(glassBarRule[1]), 'pas de backdrop-filter sur glass .bar');

  const baseBarRule = /(?:^|\n)\.bar\s*\{([^}]*)\}/.exec(cleanCss);
  const toastsRule = /(?:^|\n)\.toasts\s*\{([^}]*)\}/.exec(cleanCss);
  const themePanelRule = /(?:^|\n)\.theme-panel\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(baseBarRule && toastsRule && themePanelRule);
  const zIndexOf = (declarations) => {
    const m = /z-index\s*:\s*(\d+)/.exec(declarations);
    assert.ok(m, 'z-index present');
    return Number(m[1]);
  };
  const barZ = zIndexOf(baseBarRule[1]);
  const toastsZ = zIndexOf(toastsRule[1]);
  const panelZ = zIndexOf(themePanelRule[1]);
  assert.ok(barZ > toastsZ, 'contexte .bar au-dessus des toasts');
  assert.ok(panelZ > toastsZ, 'panneau theme au-dessus des toasts');

  const htmlBodyRule = /(?:^|\n)html,\s*\nbody\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(htmlBodyRule, 'bloc html/body present');
  assert.ok(
    !/(?:^|;)\s*(?:transform|filter|perspective|contain|will-change)\s*:/.test(htmlBodyRule[1]),
    'aucun ancetre html/body ne cree de bloc conteneur',
  );
});

// ---------------------------------------------------------------------------
// 26. Navigation 0.14.4 : libelles clarifiees, page courante non cliquable,
//     actions de fil etirees sur toute la hauteur
// ---------------------------------------------------------------------------

function extractNav(html) {
  const match = /<nav>([\s\S]*?)<\/nav>/.exec(html);
  assert.ok(match, 'balise nav presente');
  return match[1];
}

test('Nav 0.14.4 : libelles admin/membre, page courante en span, liens croises conserves', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);

    const adminPages = [
      { path: '/app', label: 'Discussion', currentHref: '/app' },
      { path: '/app/files', label: 'Ma galerie', currentHref: '/app/files' },
      { path: '/admin', label: 'Administration', currentHref: '/admin' },
      { path: '/admin/files', label: 'Fichiers des comptes', currentHref: '/admin/files' },
    ];
    const adminHrefs = ['/admin', '/admin/files', '/app', '/app/files'];
    for (const { path: pagePath, label, currentHref } of adminPages) {
      const res = await admin.get(pagePath);
      assert.equal(res.status, 200, pagePath);
      const nav = extractNav(res.text);
      for (const text of ['Administration', 'Fichiers des comptes', 'Discussion', 'Ma galerie']) {
        assert.ok(nav.includes(text), `${pagePath} : libelle ${text}`);
      }
      assert.ok(
        nav.includes(`<span class="nav-current" aria-current="page">${label}</span>`),
        `${pagePath} : page courante ${label}`,
      );
      assert.ok(!nav.includes(`<a href="${currentHref}">`), `${pagePath} : pas de lien vers la page courante`);
      const anchors = [...nav.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(
        anchors,
        adminHrefs.filter((href) => href !== currentHref),
        `${pagePath} : seuls les autres liens restent cliquables`,
      );
    }

    // Pages admin secondaires (/admin/sessions*) : aucune page courante,
    // Administration reste un lien vers /admin.
    for (const pagePath of ['/admin/sessions', '/admin/sessions/lea']) {
      const res = await admin.get(pagePath);
      assert.equal(res.status, 200, pagePath);
      const nav = extractNav(res.text);
      assert.ok(!nav.includes('nav-current'), `${pagePath} : pas de span nav-current`);
      assert.ok(!nav.includes('aria-current="page"'), `${pagePath} : pas d aria-current`);
      assert.ok(
        nav.includes('<a href="/admin">Administration</a>'),
        `${pagePath} : Administration reste un lien`,
      );
      const anchors = [...nav.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(anchors, adminHrefs, `${pagePath} : tous les liens restent cliquables`);
    }

    // /admin : plus de lien redondant vers les fichiers, sessions conserve.
    const adminPage = await admin.get('/admin');
    assert.ok(!adminPage.text.includes('Voir les fichiers des comptes'));
    assert.ok(adminPage.text.includes('<a href="/admin/sessions">Voir les sessions OpenCode</a>'));
    // Liens croises : Fichiers des comptes depuis /admin et /admin/sessions*,
    // Administration depuis /admin/files.
    for (const pagePath of ['/admin', '/admin/sessions', '/admin/sessions/lea']) {
      const res = await admin.get(pagePath);
      const nav = extractNav(res.text);
      assert.ok(nav.includes('<a href="/admin/files">Fichiers des comptes</a>'), `${pagePath} -> fichiers`);
    }
    const filesPage = await admin.get('/admin/files');
    assert.ok(extractNav(filesPage.text).includes('<a href="/admin">Administration</a>'));

    // Membre : seulement Discussion + Ma galerie.
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const memberPages = [
      { path: '/app', label: 'Discussion', currentHref: '/app' },
      { path: '/app/files', label: 'Ma galerie', currentHref: '/app/files' },
    ];
    const memberHrefs = ['/app', '/app/files'];
    for (const { path: pagePath, label, currentHref } of memberPages) {
      const res = await lea.get(pagePath);
      assert.equal(res.status, 200, pagePath);
      const nav = extractNav(res.text);
      assert.ok(nav.includes('Discussion'));
      assert.ok(nav.includes('Ma galerie'));
      assert.ok(!nav.includes('Administration'), `${pagePath} : pas de libelle admin`);
      assert.ok(!nav.includes('Fichiers des comptes'), `${pagePath} : pas de libelle fichiers admin`);
      assert.ok(!nav.includes('href="/admin'), `${pagePath} : aucun lien admin`);
      assert.ok(
        nav.includes(`<span class="nav-current" aria-current="page">${label}</span>`),
        `${pagePath} : page courante ${label}`,
      );
      assert.ok(!nav.includes(`<a href="${currentHref}">`));
      const anchors = [...nav.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(anchors, memberHrefs.filter((href) => href !== currentHref));
    }

    // Page de statut (403 membre sur /admin) : aucune page courante.
    const denied = await lea.get('/admin');
    assert.equal(denied.status, 403);
    const deniedNav = extractNav(denied.text);
    assert.ok(!deniedNav.includes('nav-current'), 'statut : pas de nav-current');
    assert.ok(!deniedNav.includes('aria-current="page"'), 'statut : pas d aria-current');

    // Pages anonymes sans compte : aucun lien de navigation ni page courante.
    const anon = makeClient(harness.baseUrl);
    const loginPage = await anon.get('/login');
    assert.equal(loginPage.status, 200);
    assert.ok(!loginPage.text.includes('nav-current'));
    assert.ok(!loginPage.text.includes('href="/app"'));
    assert.ok(!loginPage.text.includes('href="/admin"'));
  } finally {
    await harness.close();
  }
});

test('Nav et actions de fil 0.14.4 (statique) : CSS etire, styles sans override, 44 px mobiles', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const cleanCss = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleList = [...cleanCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].replace(/\s+/g, ' ').trim(),
    declarations: m[2],
  }));
  const declarationValues = (declarations, property) =>
    [...declarations.matchAll(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g'))].map((m) =>
      m[1].trim(),
    );

  const actionsRule = /(?:^|\n)\.thread-actions\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(actionsRule, 'regle .thread-actions presente');
  assert.match(actionsRule[1], /align-items:\s*stretch/);
  assert.match(actionsRule[1], /align-self:\s*stretch/);

  const actionRule = /(?:^|\n)\.thread-action\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(actionRule, 'regle .thread-action presente');
  assert.match(actionRule[1], /align-self:\s*stretch/);
  assert.match(actionRule[1], /height:\s*auto/);
  assert.match(actionRule[1], /min-width:\s*40px/);
  assert.match(actionRule[1], /min-height:\s*40px/);
  assert.match(actionRule[1], /box-sizing:\s*border-box/);

  // Aucune regle (style ou autre) ne reimpose une hauteur/alignement contraire.
  for (const { selector, declarations } of ruleList) {
    const selectors = selector.split(',').map((s) => s.trim());
    if (selectors.some((s) => /\.thread-actions(?![\w-])/.test(s))) {
      for (const value of declarationValues(declarations, 'align-items')) {
        assert.equal(value, 'stretch', `align-items contraire sur ${selector}`);
      }
      for (const value of declarationValues(declarations, 'align-self')) {
        assert.equal(value, 'stretch', `align-self contraire sur ${selector}`);
      }
      for (const property of ['min-width', 'min-height']) {
        for (const value of declarationValues(declarations, property)) {
          assert.ok(
            parseFloat(value) >= 40,
            `${property} contraire (${value}) sur ${selector}`,
          );
        }
      }
      assert.equal(
        declarationValues(declarations, 'flex').length,
        0,
        `flex inattendu sur ${selector}`,
      );
    }
    if (selectors.some((s) => /\.thread-action(?![\w-])/.test(s))) {
      for (const value of declarationValues(declarations, 'align-self')) {
        assert.equal(value, 'stretch', `align-self contraire sur ${selector}`);
      }
      for (const value of declarationValues(declarations, 'height')) {
        assert.equal(value, 'auto', `hauteur contraire sur ${selector}`);
      }
      for (const property of ['min-width', 'min-height']) {
        for (const value of declarationValues(declarations, property)) {
          assert.ok(
            parseFloat(value) >= 40,
            `${property} contraire (${value}) sur ${selector}`,
          );
        }
      }
      assert.equal(
        declarationValues(declarations, 'flex').length,
        0,
        `flex inattendu sur ${selector}`,
      );
    }
  }
  // Aucun bloc de style ne touche taille, alignement ou flex des actions.
  for (const { selector, declarations } of ruleList) {
    if (!/data-style=/.test(selector)) continue;
    if (!/(?:\.thread-action(?![\w-])|\.thread-actions(?![\w-])|\.thread-open(?![\w-]))/.test(selector)) {
      continue;
    }
    assert.ok(
      !/(?:^|;)\s*(?:height|max-height|min-height|min-width|flex|flex-grow|flex-shrink|flex-basis|align-items|align-self)\s*:/.test(
        declarations,
      ),
      `un style ne casse pas l etirement : ${selector}`,
    );
  }

  // Page courante de la nav : meme gabarit que les liens, non interactive.
  const navCurrentRule = /(?:^|\n)\.bar nav \.nav-current\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(navCurrentRule, 'regle .bar nav .nav-current presente');
  assert.match(navCurrentRule[1], /display:\s*inline-flex/);
  assert.match(navCurrentRule[1], /min-height:\s*40px/);
  assert.match(navCurrentRule[1], /padding:\s*0\.35rem 0\.55rem/);
  assert.match(navCurrentRule[1], /color:\s*var\(--fg\)/);
  assert.match(navCurrentRule[1], /cursor:\s*default/);

  // Cibles tactiles 44 px conservees en mobile.
  assertMobileTapTargets(cssText, [
    '.thread-action',
    '.thread-open',
    '.bar nav a',
    '.bar nav .nav-current',
  ]);

  // Contraste AA du libelle courant (--fg sur --accent-soft) dans les deux themes.
  const rules = parseRootVars(cssText);
  const combos = [
    [':root'],
    [':root', ':root[data-accent="violet"]'],
    [':root', ':root[data-accent="amber"]'],
    [':root[data-theme="dark"]'],
    [':root[data-theme="dark"]', ':root[data-theme="dark"][data-accent="violet"]'],
    [':root[data-theme="dark"]', ':root[data-theme="dark"][data-accent="amber"]'],
  ];
  for (const selectors of combos) {
    const vars = resolveVars(rules, selectors);
    const ratio = contrastRatio(vars['--fg'], vars['--accent-soft']);
    assert.ok(ratio >= 4.5, `${selectors.join(' + ')} : --fg sur --accent-soft = ${ratio.toFixed(2)}`);
  }
});

// ---------------------------------------------------------------------------
// 27. Galerie 0.14.4 : filtre par type, tri, compteur et helpers testables
// ---------------------------------------------------------------------------

test('Galerie 0.14.4 : controles serveur presents dans /app/files et câblage JS', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    const page = await admin.get('/app/files');
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('class="gallery-controls"'));
    assert.ok(
      page.text.indexOf('class="gallery-controls"') < page.text.indexOf('id="gallery"'),
      'controles au-dessus de #gallery',
    );
    assert.ok(page.text.includes('<label for="gallery-type">Type</label>'));
    assert.ok(page.text.includes('<select id="gallery-type">'));
    for (const [value, label] of [
      ['all', 'Tous'],
      ['image', 'Images'],
      ['presentation', 'Présentations'],
      ['web', 'Pages web'],
    ]) {
      assert.ok(
        page.text.includes(`<option value="${value}"${value === 'all' ? ' selected' : ''}>${label}</option>`),
        `option type ${value}`,
      );
    }
    assert.ok(page.text.includes('<label for="gallery-sort">Trier</label>'));
    assert.ok(page.text.includes('<select id="gallery-sort">'));
    for (const [value, label] of [
      ['recent', 'Plus récents d\'abord'],
      ['oldest', 'Plus anciens d\'abord'],
      ['name-asc', 'Nom (A→Z)'],
      ['name-desc', 'Nom (Z→A)'],
      ['size-desc', 'Taille (gros → petits)'],
      ['size-asc', 'Taille (petits → gros)'],
    ]) {
      assert.ok(
        page.text.includes(`<option value="${value}"${value === 'recent' ? ' selected' : ''}>${label}</option>`),
        `option tri ${value}`,
      );
    }
    for (const id of ['gallery-status', 'gallery-error', 'gallery-list']) {
      assert.ok(page.text.includes(`id="${id}"`), `element ${id} conserve`);
    }
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(page.text), 'aucun script inline');
    const scriptIndex = page.text.indexOf('<script src="/static/app.js" defer></script>');
    assert.ok(scriptIndex > page.text.indexOf('id="gallery"'), 'app.js charge apres la galerie');

    const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
    assert.ok(!appSource.includes('innerHTML'), 'aucun innerHTML dans app.js');
    assert.match(appSource, /document\.getElementById\('gallery-type'\)/);
    assert.match(appSource, /document\.getElementById\('gallery-sort'\)/);
    assert.match(appSource, /typeEl\.addEventListener\('change', renderCurrent\)/);
    assert.match(appSource, /sortEl\.addEventListener\('change', renderCurrent\)/);
    assert.match(appSource, /sortGalleryFiles\(filterGalleryFiles\(currentFiles, type\), sort\)/);
    assert.match(appSource, /galleryStatusText\(currentFiles\.length, visible\.length, filtered\)/);
    assert.match(appSource, /var loaded = false;/);
    assert.match(appSource, /function renderCurrent\(\) \{\s*if \(!loaded\) return;/);
    assert.match(appSource, /loaded = true;\s*renderCurrent\(\);/);
    assert.match(appSource, /var filtered = type !== 'all';/);
  } finally {
    await harness.close();
  }
});

test('Galerie 0.14.4 (VM) : categories, tris deterministes, filtre vide et compteurs', () => {
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const start = appSource.indexOf('var GALLERY_CATEGORIES');
  const end = appSource.indexOf('\n  function renderGallery(');
  assert.ok(start > 0 && end > start, 'helpers galerie extractibles');
  const context = vm.createContext({});
  vm.runInContext(
    `${appSource.slice(start, end)}\nthis.__gallery = { galleryCategory, filterGalleryFiles, sortGalleryFiles, galleryStatusText };`,
    context,
  );
  const { galleryCategory, filterGalleryFiles, sortGalleryFiles, galleryStatusText } = context.__gallery;

  const files = [
    { name: 'b.PNG', size: 300, modified: '2026-01-02T10:00:00.000Z' },
    { name: 'a.jpg', size: 100, modified: '2026-01-02T10:00:00.000Z' },
    { name: 'c.JPEG', size: 200, modified: '2026-01-01T10:00:00.000Z' },
    { name: 'd.WebP', size: 400, modified: '2026-01-03T10:00:00.000Z' },
    { name: 'e.gif', size: 500, modified: '2025-12-31T10:00:00.000Z' },
    { name: 'f.SVG', size: 50, modified: 'pas-une-date' },
    { name: 'g.pptx', size: 900, modified: '2026-01-04T10:00:00.000Z' },
    { name: 'h.HTML', size: 700, modified: '2026-01-05T10:00:00.000Z' },
    { name: 'i.txt', size: 10, modified: '2026-01-06T10:00:00.000Z' },
    { name: 'sans-extension', size: 20, modified: '2026-01-07T10:00:00.000Z' },
  ];
  const names = (list) => list.map((f) => f.name);

  // Categories par extension, insensibles a la casse.
  for (const name of ['b.PNG', 'a.jpg', 'c.JPEG', 'd.WebP', 'e.gif', 'f.SVG']) {
    assert.equal(galleryCategory({ name }), 'image', name);
  }
  assert.equal(galleryCategory({ name: 'g.pptx' }), 'presentation');
  assert.equal(galleryCategory({ name: 'h.HTML' }), 'web');
  assert.equal(galleryCategory({ name: 'i.txt' }), 'other');
  assert.equal(galleryCategory({ name: 'sans-extension' }), 'other');
  assert.equal(galleryCategory(null), 'other');

  // Filtres.
  assert.equal(filterGalleryFiles(files, 'all').length, files.length);
  assert.deepEqual(
    names(filterGalleryFiles(files, 'image')).sort(),
    ['a.jpg', 'b.PNG', 'c.JPEG', 'd.WebP', 'e.gif', 'f.SVG'],
  );
  assert.deepEqual(names(filterGalleryFiles(files, 'presentation')), ['g.pptx']);
  assert.deepEqual(names(filterGalleryFiles(files, 'web')), ['h.HTML']);
  assert.deepEqual(names(filterGalleryFiles(files, 'inconnu')), []);
  assert.equal(filterGalleryFiles(null, 'all').length, 0);

  // Tri recent : date decroissante, dates egales -> nom croissant, dates
  // invalides en fin de liste.
  const recent = names(sortGalleryFiles(files, 'recent'));
  assert.equal(recent[0], 'sans-extension');
  assert.equal(recent[1], 'i.txt');
  assert.equal(recent[recent.length - 1], 'f.SVG');
  assert.ok(recent.indexOf('a.jpg') < recent.indexOf('b.PNG'), 'egalite de date : repli nom');
  assert.ok(recent.indexOf('h.HTML') < recent.indexOf('g.pptx'));
  assert.ok(recent.indexOf('g.pptx') < recent.indexOf('d.WebP'));
  assert.ok(recent.indexOf('d.WebP') < recent.indexOf('a.jpg'));
  assert.ok(recent.indexOf('c.JPEG') < recent.indexOf('e.gif'));

  // Tri oldest : date croissante, invalide toujours en fin.
  const oldest = names(sortGalleryFiles(files, 'oldest'));
  assert.equal(oldest[0], 'e.gif');
  assert.equal(oldest[oldest.length - 1], 'f.SVG');
  assert.ok(oldest.indexOf('c.JPEG') < oldest.indexOf('a.jpg'));
  assert.ok(oldest.indexOf('a.jpg') < oldest.indexOf('b.PNG'));
  assert.ok(oldest.indexOf('b.PNG') < oldest.indexOf('d.WebP'));
  assert.ok(oldest.indexOf('d.WebP') < oldest.indexOf('g.pptx'));
  assert.ok(oldest.indexOf('g.pptx') < oldest.indexOf('h.HTML'));
  assert.ok(oldest.indexOf('h.HTML') < oldest.indexOf('i.txt'));

  // Tri par nom (localeCompare fr, numerique).
  assert.deepEqual(
    names(sortGalleryFiles(files, 'name-asc')),
    ['a.jpg', 'b.PNG', 'c.JPEG', 'd.WebP', 'e.gif', 'f.SVG', 'g.pptx', 'h.HTML', 'i.txt', 'sans-extension'],
  );
  assert.deepEqual(
    names(sortGalleryFiles(files, 'name-desc')),
    ['sans-extension', 'i.txt', 'h.HTML', 'g.pptx', 'f.SVG', 'e.gif', 'd.WebP', 'c.JPEG', 'b.PNG', 'a.jpg'],
  );
  const numeric = [
    { name: 'photo10.png', size: 1, modified: '2026-01-01T00:00:00.000Z' },
    { name: 'photo2.png', size: 1, modified: '2026-01-01T00:00:00.000Z' },
  ];
  assert.deepEqual(names(sortGalleryFiles(numeric, 'name-asc')), ['photo2.png', 'photo10.png']);

  // Tris par taille.
  assert.deepEqual(
    names(sortGalleryFiles(files, 'size-desc')),
    ['g.pptx', 'h.HTML', 'e.gif', 'd.WebP', 'b.PNG', 'c.JPEG', 'a.jpg', 'f.SVG', 'sans-extension', 'i.txt'],
  );
  assert.deepEqual(
    names(sortGalleryFiles(files, 'size-asc')),
    ['i.txt', 'sans-extension', 'f.SVG', 'a.jpg', 'c.JPEG', 'b.PNG', 'd.WebP', 'e.gif', 'h.HTML', 'g.pptx'],
  );

  // Egalites de date et de taille : repli deterministe par nom.
  const ties = [
    { name: 'zeta.png', size: 5, modified: '2026-01-01T00:00:00.000Z' },
    { name: 'alpha.png', size: 5, modified: '2026-01-01T00:00:00.000Z' },
    { name: 'beta.png', size: 5, modified: '2026-01-01T00:00:00.000Z' },
  ];
  for (const mode of ['recent', 'oldest', 'size-desc', 'size-asc']) {
    assert.deepEqual(names(sortGalleryFiles(ties, mode)), ['alpha.png', 'beta.png', 'zeta.png'], mode);
  }
  const invalid = [
    { name: 'z.png', size: 1, modified: 'xx' },
    { name: 'a.png', size: 1, modified: null },
  ];
  assert.deepEqual(names(sortGalleryFiles(invalid, 'recent')), ['a.png', 'z.png']);
  assert.deepEqual(names(sortGalleryFiles(invalid, 'oldest')), ['a.png', 'z.png']);

  // Compteurs et etats vides.
  assert.equal(galleryStatusText(0, 0, false), 'Aucun fichier.');
  assert.equal(galleryStatusText(0, 0, true), 'Aucun fichier.');
  assert.equal(galleryStatusText(1, 1, false), '1 fichier.');
  assert.equal(galleryStatusText(3, 3, false), '3 fichiers.');
  assert.equal(galleryStatusText(3, 1, true), '1 fichier affiché sur 3.');
  assert.equal(galleryStatusText(3, 2, true), '2 fichiers affichés sur 3.');
  assert.equal(galleryStatusText(3, 0, true), 'Aucun fichier pour ce filtre.');
  // Tri seul (type = all, filtered=false) : compteur simple, jamais "affiche sur".
  assert.equal(galleryStatusText(6, 6, false), '6 fichiers.');
  assert.equal(galleryStatusText(1, 1, false), '1 fichier.');
  // Filtre Type actif (meme si tous les fichiers passent) : "affiche sur".
  assert.equal(galleryStatusText(6, 6, true), '6 fichiers affichés sur 6.');
  // Filtre sans resultat : la liste filtree est vide et le message est visible.
  const emptyFiltered = filterGalleryFiles(
    [{ name: 'photo.png', size: 10, modified: '2026-01-01T00:00:00.000Z' }],
    'web',
  );
  assert.equal(emptyFiltered.length, 0);
  assert.equal(galleryStatusText(1, emptyFiltered.length, true), 'Aucun fichier pour ce filtre.');
});

test('Galerie 0.14.4 (VM initGallery) : change avant chargement et tri seul vs filtre actif', async () => {
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const start = appSource.indexOf('var GALLERY_CATEGORIES');
  const end = appSource.indexOf('\n  function initChat(');
  assert.ok(start > 0 && end > start, 'helpers + initGallery extractibles');

  function makeNode(tag) {
    return {
      tagName: tag || '',
      className: '',
      textContent: '',
      children: [],
      attributes: {},
      listeners: {},
      hidden: false,
      value: '',
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
          ? this.attributes[name]
          : null;
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      replaceChildren() {
        this.children = [];
      },
      addEventListener(type, fn) {
        this.listeners[type] = fn;
      },
    };
  }

  const nodes = {
    gallery: makeNode('section'),
    'gallery-list': makeNode('ul'),
    'gallery-status': makeNode('p'),
    'gallery-error': makeNode('p'),
    'gallery-type': makeNode('select'),
    'gallery-sort': makeNode('select'),
  };
  nodes.gallery.setAttribute('data-files-url', '/api/me/files');
  nodes['gallery-type'].value = 'all';
  nodes['gallery-sort'].value = 'recent';
  nodes['gallery-status'].textContent = 'Chargement…';

  let resolveFetch;
  const fetchPromise = new Promise((resolve) => {
    resolveFetch = resolve;
  });
  const context = vm.createContext({
    document: {
      getElementById(id) {
        return nodes[id] || null;
      },
      createElement(tag) {
        return makeNode(tag);
      },
    },
    window: { location: { href: '' } },
    fetch() {
      return fetchPromise;
    },
    formatSize: () => '1 Ko',
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: () => false,
    isRasterFile: () => false,
  });
  vm.runInContext(`${appSource.slice(start, end)}\nthis.__initGallery = initGallery;`, context);
  context.__initGallery();

  // change avant le chargement : rien de trompeur, "Chargement…" conserve.
  nodes['gallery-type'].value = 'image';
  nodes['gallery-sort'].value = 'name-desc';
  nodes['gallery-type'].listeners.change();
  nodes['gallery-sort'].listeners.change();
  assert.equal(nodes['gallery-status'].textContent, 'Chargement…');
  assert.equal(nodes['gallery-list'].children.length, 0);

  // Chargement : les choix courants sont appliques (image + name-desc).
  resolveFetch({
    status: 200,
    ok: true,
    json: () =>
      Promise.resolve({
        files: [
          { name: 'page.html', size: 100, modified: '2026-01-03T00:00:00.000Z', type: 'text/html' },
          { name: 'photo.png', size: 300, modified: '2026-01-01T00:00:00.000Z', type: 'image/png' },
        ],
      }),
  });
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.equal(nodes['gallery-status'].textContent, '1 fichier affiché sur 2.');
  assert.equal(nodes['gallery-list'].children.length, 1);

  // Type = all + tri actif : "2 fichiers." (pas de "affiche sur").
  nodes['gallery-type'].value = 'all';
  nodes['gallery-type'].listeners.change();
  assert.equal(nodes['gallery-status'].textContent, '2 fichiers.');
  assert.equal(nodes['gallery-list'].children.length, 2);
  assert.deepEqual(
    nodes['gallery-list'].children.map((item) => item.children[0].children[1].textContent),
    ['photo.png', 'page.html'],
    'tri name-desc applique',
  );

  // Changement de tri seul : compteur simple, liste re-triee.
  nodes['gallery-sort'].value = 'recent';
  nodes['gallery-sort'].listeners.change();
  assert.equal(nodes['gallery-status'].textContent, '2 fichiers.');
  assert.equal(nodes['gallery-list'].children.length, 2);
  assert.deepEqual(
    nodes['gallery-list'].children.map((item) => item.children[0].children[1].textContent),
    ['page.html', 'photo.png'],
    'tri recent applique',
  );

  // Filtre Type actif sans resultat : message dedie et liste vide.
  nodes['gallery-type'].value = 'presentation';
  nodes['gallery-type'].listeners.change();
  assert.equal(nodes['gallery-status'].textContent, 'Aucun fichier pour ce filtre.');
  assert.equal(nodes['gallery-list'].children.length, 0);
});

test('Galerie 0.14.4 (statique) : CSS controles responsive, sans couleur de texte ajoutee, 44 px mobile', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const cleanCss = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const controlsRule = /(?:^|\n)\.gallery-controls\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(controlsRule, 'regle .gallery-controls presente');
  assert.match(controlsRule[1], /display:\s*flex/);
  assert.match(controlsRule[1], /flex-wrap:\s*wrap/);
  assert.match(controlsRule[1], /gap:\s*0\.75rem/);
  const fieldRule = /(?:^|\n)\.gallery-field\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(fieldRule, 'regle .gallery-field presente');
  assert.match(fieldRule[1], /flex:\s*1 1 12rem/);
  assert.match(fieldRule[1], /min-width:\s*0/);
  // Aucune couleur de texte de base n'est redefinie par les controles.
  assert.ok(!/(?:^|;)\s*(?:color|--fg|--fg-soft|--muted)\s*:/.test(controlsRule[1]));
  assert.ok(!/(?:^|;)\s*(?:color|--fg|--fg-soft|--muted)\s*:/.test(fieldRule[1]));
  const labelRule = /(?:^|\n)\.gallery-controls label\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(labelRule, 'regle label controles presente');
  assert.ok(!/(?:^|;)\s*color\s*:/.test(labelRule[1]));

  // Les selects gardent la cible 44 px sur mobile (regle existante).
  const mobileRules = mobileBlockRules(cssText);
  assert.ok(
    mobileRules.some(
      (rule) => rule.selectors.includes('select') && /min-height\s*:\s*44px/.test(rule.declarations),
    ),
    'select mobile a minima 44px de haut',
  );
  assert.ok(!/https?:\/\//.test(cssText), 'aucune ressource externe dans app.css');
});

// ---------------------------------------------------------------------------
// 28. Galerie 0.14.5 : visionneuse integree (/app/files uniquement)
// ---------------------------------------------------------------------------

test('Galerie 0.14.5 : markup de la visionneuse dans /app/files, admin inchange', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    const page = await admin.get('/app/files');
    assert.equal(page.status, 200);
    assert.ok(
      page.text.includes(
        '<div id="viewer-dialog" class="modal viewer" role="dialog" aria-modal="true" aria-labelledby="viewer-title" hidden>',
      ),
      'modale visionneuse masquee et decrite',
    );
    assert.ok(page.text.includes('id="viewer-backdrop" class="modal-backdrop" data-viewer-close'));
    assert.ok(page.text.includes('class="modal-panel viewer-panel" role="document"'));
    assert.ok(page.text.includes('<h3 id="viewer-title" class="viewer-title"></h3>'));
    assert.ok(page.text.includes('id="viewer-close"'));
    assert.ok(page.text.includes('aria-label="Fermer l\'aperçu"'));
    assert.ok(page.text.includes('id="viewer-body" class="viewer-body"'));
    assert.ok(page.text.includes('id="viewer-meta" class="viewer-meta"'));
    assert.ok(page.text.includes('id="viewer-position" class="viewer-position"'));
    assert.ok(page.text.includes('id="viewer-prev"'));
    assert.ok(page.text.includes('>Précédent</button>'));
    assert.ok(page.text.includes('id="viewer-next"'));
    assert.ok(page.text.includes('>Suivant</button>'));
    assert.match(
      page.text,
      /<a id="viewer-download"[^>]*href="#" download>Télécharger<\/a>/,
    );
    // Hors de la barre (la modale reste hors .bar, fixed non casse).
    assert.ok(
      page.text.indexOf('id="viewer-dialog"') > page.text.indexOf('</header>'),
      'modale hors de .bar',
    );
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(page.text), 'aucun script inline');
    assert.ok(
      page.text.indexOf('id="viewer-dialog"') < page.text.indexOf('<script src="/static/app.js" defer></script>'),
      'visionneuse presente avant app.js',
    );

    // /admin/files n'embarque pas la visionneuse membre.
    const adminFiles = await admin.get('/admin/files');
    assert.equal(adminFiles.status, 200);
    assert.ok(!adminFiles.text.includes('id="viewer-dialog"'), 'admin inchange');
  } finally {
    await harness.close();
  }
});

test('Galerie 0.14.5 (statique) : JS visionneuse (types, sandbox, srcdoc, clavier) et CSS', () => {
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const cleanCss = cssText.replace(/\/\*[\s\S]*?\*\//g, '');

  // Aucune injection HTML ; carte avec lien direct de telechargement.
  assert.ok(!appSource.includes('innerHTML'), 'aucun innerHTML dans app.js');
  assert.match(appSource, /function viewerKind\(file\)/);
  assert.match(appSource, /var VIEWER_HTML_MAX_BYTES = 1024 \* 1024;/);
  assert.match(appSource, /var VIEWER_ERROR_TEXT = 'Aperçu indisponible pour ce fichier\.';/);
  assert.match(appSource, /var VIEWER_LOADING_TEXT = "Chargement de l'aperçu…";/);
  assert.match(appSource, /var VIEWER_UNSUPPORTED_TEXT = 'Aperçu intégré indisponible pour ce format\.';/);
  assert.match(appSource, /link\.setAttribute\('aria-haspopup', 'dialog'\);/);
  assert.match(appSource, /download\.className = 'file-download';/);
  assert.match(appSource, /download\.setAttribute\('download', name\);/);
  assert.match(appSource, /download\.textContent = 'Télécharger';/);
  assert.match(appSource, /renderGallery\(visible, filesUrl, listEl, openViewerAt\);/);

  // Image / SVG -> img ; HTML -> fetch same-origin puis iframe bac a sable.
  assert.match(appSource, /img\.className = 'viewer-image';/);
  assert.match(appSource, /img\.setAttribute\('decoding', 'async'\);/);
  assert.match(
    appSource,
    /img\.addEventListener\('error', function \(\) \{\s*handleViewerImageError\(url, seq\);/,
  );
  assert.match(
    appSource,
    /img\.addEventListener\('error', function \(\) \{\s*showCardPreviewError\(item, img, url\);/,
  );
  const cardErrorStart = appSource.indexOf('function showCardPreviewError(');
  const cardErrorBody = appSource.slice(
    cardErrorStart,
    appSource.indexOf('\n  function viewerKind(', cardErrorStart),
  );
  assert.match(cardErrorBody, /fetch\(url, \{ credentials: 'same-origin' \}\)/);
  assert.match(cardErrorBody, /if \(response && response\.status === 401\) \{\s*window\.location\.href = '\/login';/);
  assert.match(cardErrorBody, /note\.setAttribute\('role', 'alert'\);/);
  assert.match(appSource, /function handleViewerImageError\(url, seq\)/);
  assert.match(appSource, /if \(response && response\.status === 401\) \{\s*window\.location\.href = '\/login';/);
  assert.match(appSource, /fetch\(url, \{ credentials: 'same-origin' \}\)/);
  assert.match(appSource, /if \(response\.status === 401\) \{\s*window\.location\.href = '\/login';/);
  assert.match(appSource, /if \(!response\.ok\) throw new Error\('http'\);/);
  assert.match(appSource, /frame\.setAttribute\('sandbox', 'allow-same-origin'\);/);
  const sandboxAttrs = [...appSource.matchAll(/setAttribute\('sandbox',\s*'([^']*)'\)/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(sandboxAttrs, ['allow-same-origin'], 'sandbox = allow-same-origin seul');
  assert.ok(
    !/setAttribute\('sandbox',\s*'[^']*(?:allow-scripts|allow-forms|allow-popups|allow-modals)/.test(
      appSource,
    ),
    'aucun jeton sandbox dangereux',
  );
  assert.match(appSource, /frame\.setAttribute\('referrerpolicy', 'no-referrer'\);/);
  assert.match(appSource, /frame\.srcdoc = viewerSrcdocWithCsp\(text\);/);
  assert.match(
    appSource,
    /var VIEWER_SRCDOC_CSP =\s*"default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " \+\s*"font-src 'self' data:; navigate-to 'none'; base-uri 'none'; form-action 'none'";/,
  );
  assert.match(appSource, /navigate-to 'none'; base-uri 'none'; form-action 'none'/);
  assert.match(appSource, /http-equiv="Content-Security-Policy"/);
  assert.match(appSource, /function viewerSrcdocWithCsp\(html\)/);
  assert.match(appSource, /new DOMParser\(\)\.parseFromString\(text, 'text\/html'\)/);
  assert.match(appSource, /doc\.head\.insertBefore\(meta, doc\.head\.firstChild \|\| null\);/);
  assert.match(appSource, /stripViewerDocumentNavigation\(doc\);/);
  assert.match(appSource, /doc\.querySelectorAll\('base, meta'\)/);
  assert.match(appSource, /equiv\.toLowerCase\(\) === 'refresh'/);
  assert.match(appSource, /stripViewerHtmlNavigationFallback\(text\)/);
  assert.match(appSource, /doctype \+ root\.outerHTML/);
  assert.ok(!/var headMatch = \/<head/.test(appSource), 'plus d insertion par regex <head>');
  assert.match(appSource, /frameDoc\.addEventListener\('click', blockViewerFrameNavigation, true\);/);
  assert.match(appSource, /frameDoc\.addEventListener\('auxclick', blockViewerFrameNavigation, true\);/);
  assert.match(appSource, /function blockViewerFrameNavigation\(event\)/);
  assert.match(appSource, /target\.closest\('a, area'\)/);
  assert.match(appSource, /function loadSvgPreview\(url, name, seq, declaredSize\)/);
  assert.match(appSource, /'data:image\/svg\+xml;charset=utf-8,' \+ encodeURIComponent\(text\)/);
  assert.match(appSource, /fetch\(url, \{ credentials: 'same-origin' \}\)/);
  assert.match(appSource, /kind === 'svg'/);
  assert.match(appSource, /loadSvgPreview\(url, name, seq, file && file\.size\)/);
  assert.match(appSource, /function isEditableViewerTarget\(target\)/);
  assert.match(
    appSource,
    /tag === 'INPUT' \|\| tag === 'TEXTAREA' \|\| tag === 'SELECT'/,
  );
  assert.match(appSource, /target\.isContentEditable === true/);
  assert.match(appSource, /var editable = isEditableViewerTarget\(event\.target\);/);
  assert.match(appSource, /if \(!editable && key === 'ArrowLeft'\)/);
  assert.match(appSource, /if \(!editable && key === 'ArrowRight'\)/);
  assert.match(appSource, /previewLink\.className = 'file-preview-link';/);
  assert.match(appSource, /previewLink\.setAttribute\('download', name\);/);
  assert.match(appSource, /previewLink\.appendChild\(img\);/);
  assert.match(appSource, /openFromCard\(event, previewLink\)/);
  assert.match(cleanCss, /\.gallery \.file-preview-link\s*\{[^}]*display:\s*block/);
  assert.match(appSource, /frame\.setAttribute\('sandbox', 'allow-same-origin'\);/);
  assert.match(appSource, /frame\.addEventListener\('load', function \(\) \{/);
  assert.match(appSource, /frameDoc\.addEventListener\('keydown', onViewerKeydown\);/);
  assert.ok(!/frame\.innerHTML/.test(appSource));
  assert.match(appSource, /declaredSize > VIEWER_HTML_MAX_BYTES/);
  assert.match(appSource, /function viewerTextBytes\(text\)/);
  assert.match(appSource, /new TextEncoder\(\)\.encode\(value\)\.length/);
  assert.match(appSource, /if \(viewerTextBytes\(text\) > VIEWER_HTML_MAX_BYTES\) throw new Error\('size'\);/);
  assert.match(appSource, /viewerTitle\.setAttribute\('title', name\);/);
  assert.match(appSource, /function isPlainViewerClick\(event\)/);
  assert.match(
    appSource,
    /event\.button === 0 &&\s*!event\.metaKey &&\s*!event\.ctrlKey &&\s*!event\.shiftKey &&\s*!event\.altKey/,
  );

  // Navigation, clavier, focus, inert et verrou de scroll.
  assert.match(appSource, /viewerPrev\.disabled = index <= 0;/);
  assert.match(appSource, /viewerNext\.disabled = index >= visibleFiles\.length - 1;/);
  assert.match(appSource, /textContent = \(index \+ 1\) \+ ' sur ' \+ visibleFiles\.length;/);
  assert.match(appSource, /key === 'Escape' \|\| key === 'Esc'/);
  assert.match(appSource, /key === 'ArrowLeft'/);
  assert.match(appSource, /key === 'ArrowRight'/);
  assert.match(appSource, /trapFocus\(viewerDialog, event\);/);
  assert.match(appSource, /viewerBackdrop\.addEventListener\('click', closeViewer\)/);
  assert.match(appSource, /viewerDialog\.hidden = false;\s*setViewerBackgroundInert\(true\);/);
  assert.match(appSource, /sibling\.setAttribute\('inert', ''\);/);
  assert.match(appSource, /document\.body\.classList\.toggle\('modal-open', Boolean\(active\)\);/);
  assert.match(appSource, /viewerClose\.focus\(\)/);
  assert.match(appSource, /trigger\.focus\(\);/);
  assert.match(appSource, /function focusableElements\(container\)/);
  assert.match(appSource, /function trapFocus\(container, event\)/);

  // CSS : modale, corps, image/iframe, panneau info, styles et 44 px.
  assert.match(cleanCss, /\.modal\.viewer\s*\{[^}]*z-index:\s*120/);
  const viewerRule = /(?:^|\n)\.modal\.viewer\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(viewerRule);
  assert.ok(!/backdrop-filter/.test(viewerRule[1]), 'aucun backdrop-filter sur la modale');
  const viewerPanelRule = /\.modal-panel\.viewer-panel\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(viewerPanelRule, 'regle .viewer-panel presente');
  assert.match(viewerPanelRule[1], /display:\s*flex/);
  assert.match(viewerPanelRule[1], /flex-direction:\s*column/);
  assert.match(cleanCss, /\.viewer-body\s*\{[^}]*flex:\s*1 1 auto/);
  assert.match(cleanCss, /\.viewer-image\s*\{[^}]*max-width:\s*100%/);
  assert.match(cleanCss, /\.viewer-image\s*\{[^}]*object-fit:\s*contain/);
  assert.match(cleanCss, /\.viewer-frame\s*\{[^}]*width:\s*100%/);
  assert.match(cleanCss, /\.viewer-frame\s*\{[^}]*height:\s*100%/);
  assert.match(cleanCss, /\.viewer-info\s*\{[^}]*align-items:\s*center/);
  assert.match(cleanCss, /\.viewer-info\s*\{[^}]*justify-content:\s*center/);
  assert.match(cleanCss, /\.viewer-actions\s*\{[^}]*display:\s*flex/);
  assert.match(cleanCss, /\.file-download\s*\{[^}]*display:\s*inline-flex/);
  const viewerTitleRule = /\.viewer-panel \.viewer-title\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(viewerTitleRule, 'regle .viewer-title presente');
  assert.match(viewerTitleRule[1], /white-space:\s*normal/);
  assert.match(viewerTitleRule[1], /overflow-wrap:\s*anywhere/);
  assert.ok(!/text-overflow:\s*ellipsis/.test(viewerTitleRule[1]), 'pas d ellipsis sur le titre');
  const viewerMetaRule = /\.viewer-meta,\s*\.viewer-position\s*\{([^}]*)\}/.exec(cleanCss);
  assert.ok(viewerMetaRule, 'regle .viewer-meta presente');
  assert.match(viewerMetaRule[1], /overflow-wrap:\s*anywhere/);
  assert.match(cleanCss, /\.file-preview-error\s*\{[^}]*overflow-wrap:\s*anywhere/);
  for (const style of ['flat', '3d', 'glass', 'paper']) {
    assert.ok(
      cleanCss.includes(`:root[data-style="${style}"] .viewer-panel`),
      `style ${style} couvre .viewer-panel`,
    );
  }
  assert.ok(
    cleanCss.includes('background: var(--glass-bg-opaque);'),
    'repli glass conserve',
  );
  const reduceBlock = cssText.slice(cssText.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(reduceBlock.includes('.viewer-panel'), 'mouvement reduit couvre la visionneuse');
  assertMobileTapTargets(cssText, ['.file-download', '.viewer-download', '.viewer-actions button']);
  assert.ok(!/https?:\/\//.test(cssText), 'aucune ressource externe dans app.css');

  // Les regles de la visionneuse ne redefinissent aucune couleur de texte de base.
  const viewerRules = [...cleanCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) =>
    /\.viewer|\.file-download|\.file-actions/.test(m[1]),
  );
  for (const [, selector, declarations] of viewerRules) {
    assert.ok(
      !/(?:^|;)\s*(?:--fg|--fg-soft|--muted|--bg|--card)\s*:/.test(declarations),
      `pas de redefinition de variable de base: ${selector.trim()}`,
    );
  }
});

test('Galerie 0.14.5 (VM) : helpers visionneuse et carte fichier', async () => {
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const start = appSource.indexOf('function focusableElements(');
  const end = appSource.indexOf('\n  var layoutMeasure = null;', start);
  assert.ok(start > 0 && end > start, 'helpers + renderGallery extractibles');

  function makeNode(tag) {
    return {
      tagName: String(tag || '').toUpperCase(),
      className: '',
      textContent: '',
      children: [],
      parentNode: null,
      attributes: {},
      listeners: {},
      hidden: false,
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
          ? this.attributes[name]
          : null;
      },
      appendChild(child) {
        if (child.parentNode && typeof child.parentNode.replaceChild === 'function') {
          const idx = child.parentNode.children.indexOf(child);
          if (idx !== -1) child.parentNode.children[idx] = null;
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      replaceChild(newChild, oldChild) {
        const idx = this.children.indexOf(oldChild);
        if (idx === -1) return oldChild;
        this.children[idx] = newChild;
        newChild.parentNode = this;
        oldChild.parentNode = null;
        return oldChild;
      },
      replaceChildren() {
        this.children = [];
      },
      addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
      },
    };
  }

  // Mini DOMParser pour tester le chemin reel (head, commentaires, sans head, fragment).
  function maskComments(value) {
    return value.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length));
  }
  function serializeFake(node) {
    if (!node || node.tagName !== 'META') return '';
    const attrs = node.attributes || {};
    return `<meta http-equiv="${attrs['http-equiv']}" content="${attrs.content}">`;
  }
  function FakeDOMParser() {}
  FakeDOMParser.prototype.parseFromString = function (text) {
    const masked = maskComments(text);
    const headOpen = /<head(?:\s[^>]*)?>/i.exec(masked);
    const headClose = headOpen
      ? /<\/head\s*>/i.exec(masked.slice(headOpen.index + headOpen[0].length))
      : null;
    let headInner = '';
    if (headOpen && headClose) {
      const hStart = headOpen.index + headOpen[0].length;
      headInner = text.slice(hStart, hStart + headClose.index);
    }
    const bodyOpen = /<body(?:\s[^>]*)?>/i.exec(masked);
    const bodyClose = bodyOpen
      ? /<\/body\s*>/i.exec(masked.slice(bodyOpen.index + bodyOpen[0].length))
      : null;
    let bodyInner = '';
    if (bodyOpen && bodyClose) {
      const bStart = bodyOpen.index + bodyOpen[0].length;
      bodyInner = text.slice(bStart, bStart + bodyClose.index);
    } else if (!/<html(?:\s[^>]*)?>/i.test(masked)) {
      bodyInner = text;
    }
    const parseAttrs = (tag) => {
      const attrs = {};
      const re = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
      let m;
      while ((m = re.exec(tag)) !== null) {
        attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
      }
      return attrs;
    };
    const doc = {
      doctype: /<!doctype\s+html/i.test(masked) ? { name: 'html' } : null,
      head: {
        inner: headInner,
        firstChild: headInner ? {} : null,
        insertBefore(node) {
          this.inner = serializeFake(node) + this.inner;
          this.firstChild = node;
          return node;
        },
      },
      documentElement: {},
      createElement(tag) {
        return {
          tagName: String(tag).toUpperCase(),
          attributes: {},
          setAttribute(key, value) {
            this.attributes[key] = String(value);
          },
        };
      },
      querySelectorAll(selector) {
        const wanted = selector.split(',').map((s) => s.trim().toLowerCase());
        const out = [];
        const scan = (getInner, setInner, which) => {
          const inner = getInner();
          const re = /<(base|meta)\b[^>]*>/gi;
          let match;
          while ((match = re.exec(inner)) !== null) {
            const tagName = match[1].toUpperCase();
            if (!wanted.includes(tagName.toLowerCase())) continue;
            const attrs = parseAttrs(match[0]);
            const parent = {
              removeChild() {
                if (which === 'head') doc.head.inner = doc.head.inner.replace(match[0], '');
                else setInner(getInner().replace(match[0], ''));
              },
            };
            out.push({
              tagName,
              parentNode: parent,
              getAttribute(name) {
                const key = String(name).toLowerCase();
                return Object.prototype.hasOwnProperty.call(attrs, key) ? attrs[key] : null;
              },
            });
          }
        };
        scan(() => doc.head.inner, () => {}, 'head');
        scan(
          () => bodyInner,
          (value) => {
            bodyInner = value;
          },
          'body',
        );
        return out;
      },
    };
    Object.defineProperty(doc.documentElement, 'outerHTML', {
      get() {
        return `<html><head>${doc.head.inner}</head><body>${bodyInner}</body></html>`;
      },
    });
    return doc;
  }

  const windowMock = { location: { href: '' } };
  const fetchCalls = [];
  const context = vm.createContext({
    document: { createElement: (tag) => makeNode(tag) },
    DOMParser: FakeDOMParser,
    TextEncoder: globalThis.TextEncoder,
    window: windowMock,
    fetch(url, options) {
      fetchCalls.push({ url, options });
      return Promise.resolve({ status: 401, ok: false });
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: (name) => /\.(png|jpe?g|webp|gif)$/i.test(name),
    isRasterFile: () => false,
  });
  vm.runInContext(
    `${appSource.slice(start, end)}\nthis.__viewer = { viewerKind, viewerMetaText, renderGallery, viewerSrcdocWithCsp, viewerTextBytes, isPlainViewerClick, blockViewerFrameNavigation };`,
    context,
  );
  const {
    viewerKind,
    viewerMetaText,
    renderGallery,
    viewerSrcdocWithCsp,
    viewerTextBytes,
    isPlainViewerClick,
    blockViewerFrameNavigation,
  } = context.__viewer;

  // CSP injectee via DOMParser dans doc.head (en premier), puis serialisation.
  const cspMeta =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' data:; style-src \'self\' \'unsafe-inline\'; font-src \'self\' data:; navigate-to \'none\'; base-uri \'none\'; form-action \'none\'">';
  assert.ok(cspMeta.includes("'self'"), 'CSP autorise self');
  assert.ok(cspMeta.includes("navigate-to 'none'"), 'CSP srcdoc interdit la navigation');
  assert.ok(cspMeta.includes("base-uri 'none'; form-action 'none'"), 'CSP srcdoc borne base/forms');
  const withHead = viewerSrcdocWithCsp(
    '<!doctype html><html><head><title>x</title></head><body>ok</body></html>',
  );
  assert.equal(
    withHead,
    `<!DOCTYPE html><html><head>${cspMeta}<title>x</title></head><body>ok</body></html>`,
    'head normal : meta inseree en premier dans head',
  );
  const tricky = viewerSrcdocWithCsp(
    '<!doctype html><!-- <head> --><html><head><title>x</title></head><body><p>ok</p></body></html>',
  );
  assert.ok(
    tricky.includes(`<head>${cspMeta}<title>x</title></head>`),
    'commentaire piegeux ignore : meta dans le vrai head',
  );
  assert.equal(
    (tricky.match(/Content-Security-Policy/g) || []).length,
    1,
    'une seule meta CSP',
  );
  const noHead = viewerSrcdocWithCsp('<html><body><p>x</p></body></html>');
  assert.equal(
    noHead,
    `<!DOCTYPE html><html><head>${cspMeta}</head><body><p>x</p></body></html>`,
    'html sans head : head cree par le parseur',
  );
  const fragment = viewerSrcdocWithCsp('<p>fragment</p>');
  assert.equal(
    fragment,
    `<!DOCTYPE html><html><head>${cspMeta}</head><body><p>fragment</p></body></html>`,
    'fragment enveloppe par le parseur',
  );
  // Meta refresh et base retires du document previsualise.
  const malicious = viewerSrcdocWithCsp(
    '<!doctype html><html><head><base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=https://evil.test"><meta http-equiv="Refresh" content="0;url=https://evil2.test"><title>x</title></head><body><base href="#x"><meta http-equiv="refresh" content="0"><p>ok</p></body></html>',
  );
  assert.ok(!/http-equiv=["']?refresh/i.test(malicious), 'meta refresh retiree');
  assert.ok(!/<base\b/i.test(malicious), 'balise base retiree');
  assert.ok(malicious.includes(cspMeta), 'meta CSP conservee');
  assert.ok(malicious.includes('<title>x</title>'), 'titre conserve');
  assert.ok(malicious.includes('<p>ok</p>'), 'corps conserve');
  assert.equal((malicious.match(/Content-Security-Policy/g) || []).length, 1);
  // Repli sans DOMParser : enveloppe minimale avec la meta, refresh/base retires.
  const fallbackContext = vm.createContext({
    document: { createElement: (tag) => makeNode(tag) },
    TextEncoder: globalThis.TextEncoder,
    formatSize: () => '',
    formatDate: () => '',
    iconFor: () => '📄',
    isRasterName: () => false,
    isRasterFile: () => false,
  });
  vm.runInContext(
    `${appSource.slice(start, end)}\nthis.__fallback = { viewerSrcdocWithCsp };`,
    fallbackContext,
  );
  assert.equal(
    fallbackContext.__fallback.viewerSrcdocWithCsp('<p>fragment</p>'),
    `<!doctype html><html><head>${cspMeta}</head><body><p>fragment</p></body></html>`,
    'repli DOMParser absent',
  );
  const fallbackMalicious = fallbackContext.__fallback.viewerSrcdocWithCsp(
    '<base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=https://evil.test"><p>ok</p>',
  );
  assert.ok(!/refresh/i.test(fallbackMalicious), 'repli : refresh retiree');
  assert.ok(!/<base\b/i.test(fallbackMalicious), 'repli : base retiree');
  assert.ok(fallbackMalicious.includes('<p>ok</p>'));

  // Clic sur un lien (y compris ancre SVG sans href reconnu) : preventDefault.
  let navPrevented = false;
  blockViewerFrameNavigation({
    target: { closest: () => ({ tagName: 'A' }) },
    preventDefault() {
      navPrevented = true;
    },
  });
  assert.ok(navPrevented, 'clic sur a sans href intercepte');
  let navSvgPrevented = false;
  blockViewerFrameNavigation({
    target: { closest: () => ({ tagName: 'a', xlinkHref: 'https://evil.test/' }) },
    preventDefault() {
      navSvgPrevented = true;
    },
  });
  assert.ok(navSvgPrevented, 'clic sur ancre SVG xlink intercepte');
  let navAreaPrevented = false;
  blockViewerFrameNavigation({
    target: { closest: () => ({ tagName: 'AREA' }) },
    preventDefault() {
      navAreaPrevented = true;
    },
  });
  assert.ok(navAreaPrevented, 'clic sur area intercepte');
  let navPlain = false;
  blockViewerFrameNavigation({
    target: { closest: () => null },
    preventDefault() {
      navPlain = true;
    },
  });
  assert.equal(navPlain, false, 'clic hors lien non intercepte');
  let navWalk = false;
  const svgAnchor = { nodeType: 1, tagName: 'a' };
  blockViewerFrameNavigation({
    target: { nodeType: 1, tagName: 'SPAN', parentNode: svgAnchor },
    preventDefault() {
      navWalk = true;
    },
  });
  assert.ok(navWalk, 'repli parent walk intercepte une ancre SVG');
  let navMiddle = false;
  blockViewerFrameNavigation({
    type: 'auxclick',
    target: { closest: () => ({ tagName: 'A' }) },
    preventDefault() {
      navMiddle = true;
    },
  });
  assert.ok(navMiddle, 'clic milieu (auxclick) intercepte');

  // Octets UTF-8 reels (pas la longueur UTF-16).
  assert.equal(viewerTextBytes('é'), 2);
  assert.equal(viewerTextBytes('abc'), 3);
  assert.equal(viewerTextBytes(''), 0);

  // Clic gauche simple uniquement.
  assert.equal(isPlainViewerClick({ button: 0 }), true);
  assert.equal(isPlainViewerClick({ button: 1 }), false);
  assert.equal(isPlainViewerClick({ button: 0, ctrlKey: true }), false);
  assert.equal(isPlainViewerClick({ button: 0, metaKey: true }), false);
  assert.equal(isPlainViewerClick({ button: 0, shiftKey: true }), false);
  assert.equal(isPlainViewerClick({ button: 0, altKey: true }), false);
  assert.equal(isPlainViewerClick(null), false);

  for (const name of ['a.png', 'b.JPG', 'c.jpeg', 'd.WebP', 'e.GIF']) {
    assert.equal(viewerKind({ name }), 'image', name);
  }
  assert.equal(viewerKind({ name: 'f.SVG' }), 'svg');
  assert.equal(viewerKind({ name: 'g.HTML' }), 'html');
  assert.equal(viewerKind({ name: 'h.PPTX' }), 'pptx');
  assert.equal(viewerKind({ name: 'i.txt' }), 'other');
  assert.equal(viewerKind({ name: 'sans-extension' }), 'other');
  assert.equal(viewerKind(null), 'other');

  assert.equal(
    viewerMetaText({ name: 'a.png', size: 2048, modified: '2026-01-01', type: 'image/png' }),
    '2048 o · date · image/png',
  );
  assert.equal(viewerMetaText({ name: 'x.svg', size: 10 }), '10 o · date · image/svg+xml');
  assert.equal(viewerMetaText(null), '');

  const listEl = makeNode('ul');
  const opened = [];
  renderGallery(
    [
      { name: 'mon fichier.png', size: 10, modified: '2026-01-01', type: 'image/png' },
      { name: 'doc.pptx', size: 20, modified: '2026-01-01', type: 'presentation' },
    ],
    '/api/me/files',
    listEl,
    (index, trigger) => opened.push({ index, trigger }),
  );
  assert.equal(listEl.children.length, 2);
  const card0 = listEl.children[0];
  const head0 = card0.children[0];
  const link0 = head0.children[1];
  assert.equal(link0.className, 'file-name');
  assert.equal(link0.href, '/api/me/files/mon%20fichier.png');
  assert.equal(link0.getAttribute('download'), 'mon fichier.png');
  assert.equal(link0.getAttribute('aria-haspopup'), 'dialog');
  const previewLink0 = card0.children.find((c) => c.className === 'file-preview-link');
  assert.ok(previewLink0, 'lien d apercu present');
  assert.equal(previewLink0.href, '/api/me/files/mon%20fichier.png');
  assert.equal(previewLink0.getAttribute('download'), 'mon fichier.png');
  assert.equal(previewLink0.getAttribute('aria-haspopup'), 'dialog');
  const preview0 = previewLink0.children[0];
  assert.equal(preview0.className, 'file-preview');
  assert.ok(preview0, 'apercu image present');
  assert.equal(preview0.src, '/api/me/files/mon%20fichier.png');
  const actions0 = card0.children.find((c) => c.className === 'file-actions');
  assert.ok(actions0, 'actions de carte presentes');
  const download0 = actions0.children[0];
  assert.equal(download0.className, 'file-download');
  assert.ok(download0, 'lien de telechargement direct present');
  assert.equal(download0.href, '/api/me/files/mon%20fichier.png');
  assert.equal(download0.getAttribute('download'), 'mon fichier.png');
  assert.equal(download0.textContent, 'Télécharger');
  assert.equal(download0.listeners.click, undefined, 'telecharger n ouvre pas la visionneuse');

  const card1 = listEl.children[1];
  assert.equal(card1.children.find((c) => c.className === 'file-preview-link'), undefined);
  const actions1 = card1.children.find((c) => c.className === 'file-actions');
  assert.ok(actions1);
  const download1 = actions1.children[0];
  assert.equal(download1.className, 'file-download');

  let prevented = false;
  link0.listeners.click[0]({
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: () => (prevented = true),
  });
  assert.ok(prevented, 'clic .file-name neutralise le telechargement');
  assert.equal(opened.length, 1);
  assert.equal(opened[0].index, 0);
  assert.equal(opened[0].trigger, link0);

  // L'apercu est un lien .file-preview-link : il passe ce lien focusable, jamais l'img.
  let previewPrevented = false;
  previewLink0.listeners.click[0]({
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: () => (previewPrevented = true),
  });
  assert.ok(previewPrevented);
  assert.equal(opened.length, 2);
  assert.equal(opened[1].trigger, previewLink0);
  assert.notEqual(opened[1].trigger, preview0);
  assert.equal(opened[1].index, 0);
  assert.equal(preview0.listeners.click, undefined, 'img sans gestionnaire propre');

  // Clics modifies / non gauche : comportement natif conserve, pas d ouverture.
  const beforeModifier = opened.length;
  let modifierPrevented = false;
  for (const extra of [
    { button: 1 },
    { button: 0, metaKey: true },
    { button: 0, ctrlKey: true },
    { button: 0, shiftKey: true },
    { button: 0, altKey: true },
  ]) {
    link0.listeners.click[0](
      Object.assign({}, extra, {
        preventDefault() {
          modifierPrevented = true;
        },
      }),
    );
    previewLink0.listeners.click[0](
      Object.assign({}, extra, {
        preventDefault() {
          modifierPrevented = true;
        },
      }),
    );
  }
  assert.equal(opened.length, beforeModifier, 'aucune ouverture sur clic modifie');
  assert.equal(modifierPrevented, false, 'preventDefault non appele sur clic modifie');

  // Erreur d'apercu de carte : remplacement reel du lien d apercu + 401 -> /login.
  const previewIndex = card0.children.indexOf(previewLink0);
  preview0.listeners.error[0]();
  assert.equal(preview0.hidden, true);
  const previewError = card0.children[previewIndex];
  assert.ok(previewError, 'noeud d erreur a la place de l apercu');
  assert.equal(previewError.className, 'file-preview-error');
  assert.equal(previewError.parentNode, card0, 'remplacement via replaceChild');
  assert.equal(previewLink0.parentNode, null, 'lien d apercu retire du parent');
  assert.equal(card0.children.includes(previewLink0), false);
  assert.equal(card0.children.includes(preview0), false);
  assert.equal(previewError.getAttribute('role'), 'alert');
  assert.equal(previewError.textContent, 'Aperçu indisponible pour ce fichier.');
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  const previewFetch = fetchCalls.find((call) => call.url === '/api/me/files/mon%20fichier.png');
  assert.ok(previewFetch, 'fetch de verification appele');
  assert.equal(previewFetch.options.credentials, 'same-origin');
  assert.equal(windowMock.location.href, '/login', '401 sur apercu de carte -> /login');
});

test('Galerie 0.14.5 (VM initGallery) : visionneuse (image, svg, html sandbox, pptx, erreurs, clavier, inert)', async () => {
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const start = appSource.indexOf('function focusableElements(');
  const end = appSource.indexOf('\n  function initChat(', start);
  assert.ok(start > 0 && end > start, 'helpers + initGallery extractibles');

  const documentMock = {};
  function makeNode(tag, id) {
    const node = {
      tagName: String(tag || '').toUpperCase(),
      id: id || '',
      className: '',
      textContent: '',
      children: [],
      parentNode: null,
      attributes: {},
      listeners: {},
      hidden: false,
      disabled: false,
      value: '',
      href: '',
      srcdoc: '',
      alt: '',
      src: '',
      focused: false,
      classList: {
        values: new Set(),
        add(name) {
          this.values.add(name);
        },
        remove(name) {
          this.values.delete(name);
        },
        toggle(name, active) {
          if (active) this.values.add(name);
          else this.values.delete(name);
        },
        contains(name) {
          return this.values.has(name);
        },
      },
      setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'id') this.id = String(value);
        if (name === 'class') this.className = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
          ? this.attributes[name]
          : null;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      appendChild(child) {
        if (child.parentNode) {
          const idx = child.parentNode.children.indexOf(child);
          if (idx !== -1) child.parentNode.children.splice(idx, 1);
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      replaceChildren() {
        this.children.forEach((child) => {
          child.parentNode = null;
        });
        this.children = [];
        for (let i = 0; i < arguments.length; i += 1) this.appendChild(arguments[i]);
      },
      addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
      },
      focus() {
        if (this.tagName === 'IMG') throw new Error('IMG non focusable');
        this.focused = true;
        documentMock.activeElement = this;
      },
      contains(other) {
        if (!other) return false;
        if (other === this) return true;
        return this.children.some((child) => child.contains(other));
      },
      querySelectorAll(selector) {
        const selectors = selector.split(',').map((s) => s.trim());
        const out = [];
        const matches = (n) =>
          selectors.some((sel) => {
            if (sel === 'button:not([disabled])') return n.tagName === 'BUTTON' && n.disabled !== true;
            if (sel === '[href]') {
              return Boolean(n.href) || Object.prototype.hasOwnProperty.call(n.attributes, 'href');
            }
            if (sel === 'input:not([disabled])') return n.tagName === 'INPUT' && n.disabled !== true;
            if (sel === 'select:not([disabled])') return n.tagName === 'SELECT' && n.disabled !== true;
            if (sel === 'textarea:not([disabled])') {
              return n.tagName === 'TEXTAREA' && n.disabled !== true;
            }
            if (sel === '[tabindex]:not([tabindex="-1"])') {
              return Boolean(n.attributes.tabindex) && n.attributes.tabindex !== '-1';
            }
            return false;
          });
        const walk = (n) => {
          n.children.forEach((child) => {
            if (matches(child)) out.push(child);
            walk(child);
          });
        };
        walk(this);
        return out;
      },
    };
    return node;
  }

  const body = makeNode('body');
  const bar = makeNode('header');
  bar.className = 'bar';
  const main = makeNode('main');
  const heading = makeNode('h1');
  const controls = makeNode('div');
  controls.className = 'gallery-controls';
  const gallery = makeNode('section', 'gallery');
  gallery.setAttribute('data-files-url', '/api/me/files');
  const statusEl = makeNode('p', 'gallery-status');
  statusEl.textContent = 'Chargement…';
  const errorEl = makeNode('p', 'gallery-error');
  const typeEl = makeNode('select', 'gallery-type');
  typeEl.value = 'all';
  const sortEl = makeNode('select', 'gallery-sort');
  sortEl.value = 'recent';
  const listEl = makeNode('ul', 'gallery-list');
  gallery.appendChild(statusEl);
  gallery.appendChild(errorEl);
  gallery.appendChild(listEl);
  main.appendChild(heading);
  main.appendChild(controls);
  main.appendChild(gallery);

  const dialog = makeNode('div', 'viewer-dialog');
  dialog.hidden = true;
  const backdrop = makeNode('div', 'viewer-backdrop');
  const panel = makeNode('div');
  panel.className = 'modal-panel viewer-panel';
  const title = makeNode('h3', 'viewer-title');
  const closeBtn = makeNode('button', 'viewer-close');
  const vbody = makeNode('div', 'viewer-body');
  const meta = makeNode('p', 'viewer-meta');
  const position = makeNode('p', 'viewer-position');
  const prev = makeNode('button', 'viewer-prev');
  const next = makeNode('button', 'viewer-next');
  const download = makeNode('a', 'viewer-download');
  download.href = '#';
  const actions = makeNode('div');
  actions.className = 'viewer-actions';
  actions.appendChild(prev);
  actions.appendChild(next);
  actions.appendChild(download);
  panel.appendChild(title);
  panel.appendChild(closeBtn);
  panel.appendChild(vbody);
  panel.appendChild(meta);
  panel.appendChild(position);
  panel.appendChild(actions);
  dialog.appendChild(backdrop);
  dialog.appendChild(panel);
  main.appendChild(dialog);
  body.appendChild(bar);
  body.appendChild(main);

  const nodes = {
    gallery,
    'gallery-list': listEl,
    'gallery-status': statusEl,
    'gallery-error': errorEl,
    'gallery-type': typeEl,
    'gallery-sort': sortEl,
    'viewer-dialog': dialog,
    'viewer-backdrop': backdrop,
    'viewer-title': title,
    'viewer-close': closeBtn,
    'viewer-body': vbody,
    'viewer-meta': meta,
    'viewer-position': position,
    'viewer-prev': prev,
    'viewer-next': next,
    'viewer-download': download,
  };
  const docListeners = {};
  documentMock.body = body;
  documentMock.activeElement = heading;
  documentMock.getElementById = (id) => nodes[id] || null;
  documentMock.createElement = (tag) => makeNode(tag);
  documentMock.addEventListener = (type, fn) => {
    if (!docListeners[type]) docListeners[type] = [];
    docListeners[type].push(fn);
  };

  const files = [
    { name: 'a.png', size: 100, modified: '2026-05-01T00:00:00.000Z', type: 'image/png' },
    { name: 'b.html', size: 200, modified: '2026-04-01T00:00:00.000Z', type: 'text/html' },
    { name: 'c.svg', size: 300, modified: '2026-03-01T00:00:00.000Z', type: 'image/svg+xml' },
    { name: 'd.pptx', size: 400, modified: '2026-02-01T00:00:00.000Z', type: 'presentation' },
    { name: 'e.txt', size: 500, modified: '2026-01-01T00:00:00.000Z', type: 'text/plain' },
    {
      name: 'big.html',
      size: 2 * 1024 * 1024,
      modified: '2025-12-01T00:00:00.000Z',
      type: 'text/html',
    },
  ];
  const fetchCalls = [];
  let htmlFetchImpl = null;
  let svgFetchImpl = null;
  const defaultSvg = '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="5" r="4"/></svg>';
  const windowMock = { location: { href: '' } };
  function fetchMock(url, options) {
    fetchCalls.push({ url, options });
    if (url === '/api/me/files') {
      return Promise.resolve({
        status: 200,
        ok: true,
        headers: { get: () => null },
        json: () => Promise.resolve({ files }),
      });
    }
    if (url === '/api/me/files/c.svg') {
      if (typeof svgFetchImpl === 'function') return svgFetchImpl(url, options);
      return Promise.resolve({
        status: 200,
        ok: true,
        headers: { get: () => null },
        text: () => Promise.resolve(defaultSvg),
      });
    }
    if (typeof htmlFetchImpl === 'function') return htmlFetchImpl(url, options);
    return Promise.reject(new Error('fetch inattendu: ' + url));
  }

  const context = vm.createContext({
    document: documentMock,
    window: windowMock,
    fetch: fetchMock,
    TextEncoder: globalThis.TextEncoder,
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: (name) => /\.(png|jpe?g|webp|gif)$/i.test(name),
    isRasterFile: () => false,
  });
  vm.runInContext(
    `${appSource.slice(start, end)}\nthis.__initGallery = initGallery;`,
    context,
  );
  context.__initGallery();

  const flush = async () => {
    for (let i = 0; i < 16; i += 1) await Promise.resolve();
  };
  await flush();

  assert.equal(listEl.children.length, 6);
  const cardLink = (index) => listEl.children[index].children[0].children[1];
  const click = (node, event) => {
    const fullEvent = Object.assign(
      {
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault() {},
      },
      event || {},
    );
    (node.listeners.click || []).forEach((fn) => fn(fullEvent));
    return fullEvent;
  };
  const press = (key, extra = {}) => {
    const event = {
      key,
      shiftKey: Boolean(extra.shiftKey),
      target: extra.target,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    (docListeners.keydown || []).forEach((fn) => fn(event));
    return event;
  };
  assert.equal((docListeners.keydown || []).length, 1, 'ecouteur clavier unique (reutilisable)');

  // Ouverture image depuis .file-name.
  const linkA = cardLink(0);
  let prevented = false;
  click(linkA, {
    preventDefault() {
      prevented = true;
    },
  });
  assert.ok(prevented);
  assert.equal(dialog.hidden, false);
  assert.equal(title.textContent, 'a.png');
  assert.equal(title.getAttribute('title'), 'a.png', 'titre complet en attribut title');
  assert.equal(position.textContent, '1 sur 6');
  assert.equal(prev.disabled, true);
  assert.equal(next.disabled, false);
  assert.equal(download.href, '/api/me/files/a.png');
  assert.equal(download.getAttribute('download'), 'a.png');
  assert.match(meta.textContent, /100 o · date · image\/png/);
  assert.equal(documentMock.activeElement, closeBtn, 'focus initial sur Fermer');
  assert.ok(body.classList.contains('modal-open'), 'scroll du body verrouille');
  assert.equal(bar.getAttribute('inert'), '', 'barre inerte');
  assert.equal(heading.getAttribute('inert'), '');
  assert.equal(gallery.getAttribute('inert'), '');
  assert.equal(dialog.getAttribute('inert'), null);
  const imgA = vbody.children[0];
  assert.equal(imgA.tagName, 'IMG');
  assert.equal(imgA.src, '/api/me/files/a.png');
  assert.equal(imgA.alt, 'a.png');
  assert.equal(imgA.getAttribute('decoding'), 'async');

  // Bornes : fleche gauche a l'index 0 sans effet.
  press('ArrowLeft');
  assert.equal(position.textContent, '1 sur 6');
  assert.equal(vbody.children[0].src, '/api/me/files/a.png');

  // Erreur d'image : message lisible (jamais d'image cassee muette), Telecharger conserve.
  htmlFetchImpl = () =>
    Promise.resolve({ status: 200, ok: true, headers: { get: () => null }, text: () => Promise.resolve('') });
  imgA.listeners.error[0]();
  await flush();
  assert.equal(vbody.children[0].textContent, 'Aperçu indisponible pour ce fichier.');
  assert.equal(vbody.children[0].getAttribute('role'), 'alert');
  assert.equal(download.href, '/api/me/files/a.png');

  // Fleche droite -> HTML : chargement, puis iframe bac a sable + srcdoc.
  let resolveHtml;
  htmlFetchImpl = (url, options) => {
    assert.equal(url, '/api/me/files/b.html');
    assert.equal(options.credentials, 'same-origin');
    return new Promise((resolve) => {
      resolveHtml = resolve;
    });
  };
  press('ArrowRight');
  assert.equal(position.textContent, '2 sur 6');
  assert.equal(prev.disabled, false);
  assert.equal(vbody.children[0].textContent, "Chargement de l'aperçu…");
  resolveHtml({
    status: 200,
    ok: true,
    headers: { get: () => '12' },
    text: () => Promise.resolve('<h1>Bonjour</h1>'),
  });
  await flush();
  const frame = vbody.children[0];
  assert.equal(frame.tagName, 'IFRAME');
  assert.equal(frame.getAttribute('sandbox'), 'allow-same-origin', 'sandbox allow-same-origin seul');
  assert.ok(!/allow-scripts|allow-forms|allow-popups|allow-modals/.test(frame.getAttribute('sandbox')));
  assert.equal(frame.getAttribute('referrerpolicy'), 'no-referrer');
  assert.equal(frame.getAttribute('title'), 'b.html');
  assert.equal(frame.className, 'viewer-frame');
  assert.match(
    frame.srcdoc,
    /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; navigate-to 'none'; base-uri 'none'; form-action 'none'"><\/head><body><h1>Bonjour<\/h1><\/body><\/html>$/,
    'srcdoc enveloppe avec la meta CSP',
  );
  assert.ok(frame.srcdoc.includes("img-src 'self' data:"), 'CSP srcdoc autorise self');
  assert.ok(frame.srcdoc.includes("navigate-to 'none'"), 'CSP srcdoc interdit la navigation');

  // Relais clavier + interception des clics depuis l'iframe (load + contentDocument).
  assert.equal((frame.listeners.load || []).length, 1, 'ecouteur load pose sur l iframe');
  frame.contentDocument = null;
  frame.listeners.load[0]({});
  const frameDoc = {
    listeners: {},
    captures: {},
    addEventListener(type, fn, capture) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(fn);
      if (capture) this.captures[type] = true;
    },
  };
  frame.contentDocument = frameDoc;
  frame.listeners.load[0]({});
  assert.equal((frameDoc.listeners.keydown || []).length, 1, 'keydown ecoute dans l iframe');
  assert.equal((frameDoc.listeners.click || []).length, 1, 'click ecoute dans l iframe');
  assert.equal((frameDoc.listeners.auxclick || []).length, 1, 'auxclick ecoute dans l iframe');
  assert.equal(frameDoc.captures.click, true, 'click capture dans l iframe');
  assert.equal(frameDoc.captures.auxclick, true, 'auxclick capture dans l iframe');
  let frameNavPrevented = false;
  frameDoc.listeners.click[0]({
    target: { closest: () => ({ tagName: 'a', xlinkHref: 'https://evil.test/' }) },
    preventDefault() {
      frameNavPrevented = true;
    },
  });
  assert.ok(frameNavPrevented, 'clic sur ancre SVG intercepte dans le cadre');
  let frameNavMiddle = false;
  frameDoc.listeners.auxclick[0]({
    type: 'auxclick',
    target: { closest: () => ({ tagName: 'A' }) },
    preventDefault() {
      frameNavMiddle = true;
    },
  });
  assert.ok(frameNavMiddle, 'clic milieu intercepte dans le cadre');
  let frameNavOther = false;
  frameDoc.listeners.click[0]({
    target: { closest: () => null },
    preventDefault() {
      frameNavOther = true;
    },
  });
  assert.equal(frameNavOther, false, 'clic hors lien non intercepte');

  // Dans l'iframe, fleches ignorees depuis un champ editable.
  frameDoc.listeners.keydown[0]({ key: 'ArrowRight', target: { tagName: 'INPUT' }, preventDefault() {} });
  assert.equal(position.textContent, '2 sur 6', 'fleche droite ignoree dans INPUT');
  frameDoc.listeners.keydown[0]({ key: 'ArrowLeft', target: { tagName: 'TEXTAREA' }, preventDefault() {} });
  assert.equal(position.textContent, '2 sur 6', 'fleche gauche ignoree dans TEXTAREA');
  frameDoc.listeners.keydown[0]({ key: 'ArrowRight', target: { tagName: 'SELECT' }, preventDefault() {} });
  assert.equal(position.textContent, '2 sur 6', 'fleche droite ignoree dans SELECT');
  frameDoc.listeners.keydown[0]({ key: 'ArrowRight', target: { isContentEditable: true }, preventDefault() {} });
  assert.equal(position.textContent, '2 sur 6', 'fleche droite ignoree si contentEditable');

  // Fleche droite depuis l'iframe (cible non editable) -> SVG : chargement puis data URI.
  let resolveSvg;
  svgFetchImpl = (url, options) => {
    assert.equal(url, '/api/me/files/c.svg');
    assert.equal(options.credentials, 'same-origin');
    return new Promise((resolve) => {
      resolveSvg = resolve;
    });
  };
  frameDoc.listeners.keydown[0]({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(position.textContent, '3 sur 6');
  assert.equal(vbody.children[0].textContent, "Chargement de l'aperçu…");
  const svgText = '<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>';
  resolveSvg({
    status: 200,
    ok: true,
    headers: { get: () => null },
    text: () => Promise.resolve(svgText),
  });
  await flush();
  const imgSvg = vbody.children[0];
  assert.equal(imgSvg.tagName, 'IMG');
  assert.equal(imgSvg.src, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText));
  assert.equal(imgSvg.alt, 'c.svg');
  assert.equal(imgSvg.className, 'viewer-image');
  assert.equal(imgSvg.getAttribute('decoding'), 'async');
  assert.ok(imgSvg.listeners.error[0], 'onerror conserve sur l image SVG');

  // SVG reponse non ok : message + Telecharger, sans image cassee.
  svgFetchImpl = () =>
    Promise.resolve({
      status: 500,
      ok: false,
      headers: { get: () => null },
      text: () => Promise.resolve(''),
    });
  press('ArrowRight');
  assert.equal(position.textContent, '4 sur 6');
  press('ArrowLeft');
  await flush();
  assert.equal(position.textContent, '3 sur 6');
  assert.equal(vbody.children[0].textContent, 'Aperçu indisponible pour ce fichier.');
  assert.equal(vbody.children[0].getAttribute('role'), 'alert');
  assert.equal(download.getAttribute('download'), 'c.svg');

  // SVG 401 -> redirection /login.
  svgFetchImpl = () =>
    Promise.resolve({
      status: 401,
      ok: false,
      headers: { get: () => null },
      text: () => Promise.resolve(''),
    });
  windowMock.location.href = '';
  press('ArrowRight');
  press('ArrowLeft');
  await flush();
  assert.equal(windowMock.location.href, '/login');

  // SVG > 1 Mio en octets UTF-8 refuse.
  const bigSvg = 'é'.repeat(600 * 1024);
  svgFetchImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: () => Promise.resolve(bigSvg),
    });
  press('ArrowRight');
  press('ArrowLeft');
  await flush();
  assert.equal(vbody.children[0].textContent, 'Aperçu indisponible pour ce fichier.');

  // Retour au SVG par defaut pour la suite du scenario.
  svgFetchImpl = null;
  windowMock.location.href = '';
  press('ArrowRight');
  press('ArrowLeft');
  await flush();
  assert.equal(position.textContent, '3 sur 6');
  assert.equal(vbody.children[0].tagName, 'IMG');

  // Plafond 1 Mio en octets UTF-8 reels : 600 Ki caracteres 'é' = 1,2 Mio
  // (text.length < 1 Mio, donc seul le comptage d'octets refuse).
  const multibyte = 'é'.repeat(600 * 1024);
  assert.ok(multibyte.length < 1024 * 1024);
  htmlFetchImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: () => Promise.resolve(multibyte),
    });
  press('ArrowLeft');
  await flush();
  assert.equal(position.textContent, '2 sur 6');
  assert.equal(vbody.children[0].textContent, 'Aperçu indisponible pour ce fichier.');
  press('ArrowRight');
  await flush();
  assert.equal(position.textContent, '3 sur 6');
  assert.equal(vbody.children[0].tagName, 'IMG');

  // PPTX -> panneau d'information.
  press('ArrowRight');
  const info = vbody.children[0];
  assert.equal(info.className, 'viewer-info');
  const infoTexts = [];
  const collect = (node) => {
    if (node.textContent) infoTexts.push(node.textContent);
    node.children.forEach(collect);
  };
  collect(info);
  assert.ok(infoTexts.includes('d.pptx'));
  assert.ok(infoTexts.includes('Aperçu intégré indisponible pour ce format.'));
  assert.equal(download.getAttribute('download'), 'd.pptx');

  // Autre format texte -> aussi panneau d'information.
  press('ArrowRight');
  assert.equal(vbody.children[0].className, 'viewer-info');
  assert.equal(position.textContent, '5 sur 6');

  // Dernier element : next desactive, Bornes, et HTML > 1 Mio refuse sans fetch.
  const callsBeforeBig = fetchCalls.length;
  press('ArrowRight');
  assert.equal(position.textContent, '6 sur 6');
  assert.equal(next.disabled, true);
  assert.equal(prev.disabled, false);
  assert.equal(vbody.children[0].textContent, 'Aperçu indisponible pour ce fichier.');
  assert.equal(fetchCalls.length, callsBeforeBig, 'plafond 1 Mio verifie avant fetch');
  press('ArrowRight');
  assert.equal(position.textContent, '6 sur 6');

  // Reponse HTTP non ok -> message d'erreur.
  htmlFetchImpl = () =>
    Promise.resolve({
      status: 500,
      ok: false,
      headers: { get: () => null },
      text: () => Promise.resolve('x'),
    });
  for (let i = 0; i < 4; i += 1) press('ArrowLeft');
  await flush();
  assert.equal(position.textContent, '2 sur 6');
  assert.equal(vbody.children[0].textContent, 'Aperçu indisponible pour ce fichier.');

  // 401 -> redirection /login.
  press('ArrowLeft');
  htmlFetchImpl = () =>
    Promise.resolve({
      status: 401,
      ok: false,
      headers: { get: () => null },
      text: () => Promise.resolve(''),
    });
  press('ArrowRight');
  await flush();
  assert.equal(windowMock.location.href, '/login');

  // Reponse perimee ignoree apres fermeture.
  press('ArrowLeft');
  let resolveStale;
  htmlFetchImpl = () =>
    new Promise((resolve) => {
      resolveStale = resolve;
    });
  press('ArrowRight');
  const esc = press('Escape');
  assert.ok(esc.defaultPrevented);
  assert.equal(dialog.hidden, true);
  assert.equal(body.classList.contains('modal-open'), false);
  assert.equal(bar.getAttribute('inert'), null, 'inert retire a la fermeture');
  assert.equal(heading.getAttribute('inert'), null);
  assert.equal(gallery.getAttribute('inert'), null);
  assert.equal(vbody.children.length, 0);
  assert.equal(linkA.focused, true, 'focus restitue au declencheur');
  resolveStale({
    status: 200,
    ok: true,
    headers: { get: () => null },
    text: () => Promise.resolve('<p>vieux</p>'),
  });
  await flush();
  assert.equal(vbody.children.length, 0, 'reponse perimee ignoree');

  // Reouverture via le lien d'apercu .file-preview-link (focusable), jamais l'img.
  const cardA = listEl.children[0];
  const previewLink = cardA.children.find((c) => c.className === 'file-preview-link');
  assert.ok(previewLink, 'lien d apercu present');
  assert.equal(previewLink.href, '/api/me/files/a.png');
  assert.equal(previewLink.getAttribute('download'), 'a.png');
  assert.equal(previewLink.getAttribute('aria-haspopup'), 'dialog');
  const preview = previewLink.children[0];
  assert.equal(preview.className, 'file-preview');
  linkA.focused = false;
  previewLink.focused = false;
  preview.focused = false;
  let ctrlPrevented = false;
  click(previewLink, {
    ctrlKey: true,
    preventDefault() {
      ctrlPrevented = true;
    },
  });
  assert.equal(dialog.hidden, true, 'Ctrl+clic sur l apercu n ouvre pas la modale');
  assert.equal(ctrlPrevented, false);
  click(previewLink, { preventDefault() {} });
  assert.equal(dialog.hidden, false);
  assert.equal(position.textContent, '1 sur 6');
  click(backdrop, {});
  assert.equal(dialog.hidden, true);
  assert.equal(previewLink.focused, true, 'focus restitue au lien d apercu declencheur');
  assert.equal(linkA.focused, false, 'autre lien non focalise');
  assert.equal(preview.focused, false, 'img jamais declencheur focusable');

  // Telechargement direct de la carte : aucun ecouteur d'ouverture.
  const actionsA = cardA.children.find((c) => c.className === 'file-actions');
  assert.ok(actionsA);
  const cardDownload = actionsA.children[0];
  assert.equal(cardDownload.className, 'file-download');
  assert.equal(cardDownload.getAttribute('download'), 'a.png');
  assert.equal(cardDownload.listeners.click, undefined);

  // Reutilisation : reouverture, piege de focus Tab, boutons Precedent/Suivant, Echap.
  click(linkA, { preventDefault() {} });
  assert.equal(dialog.hidden, false);
  documentMock.activeElement = download;
  const tabEvent = press('Tab');
  assert.ok(tabEvent.defaultPrevented, 'Tab piege dans la modale');
  assert.equal(documentMock.activeElement, closeBtn, 'Tab depuis le dernier ramene au premier');
  const shiftTab = press('Tab', { shiftKey: true });
  assert.ok(shiftTab.defaultPrevented);
  assert.equal(documentMock.activeElement, download, 'Shift+Tab depuis le premier va au dernier');

  htmlFetchImpl = () => new Promise(() => {});
  click(next, {});
  assert.equal(position.textContent, '2 sur 6');
  click(prev, {});
  assert.equal(position.textContent, '1 sur 6');
  press('Escape');
  assert.equal(dialog.hidden, true);
  click(closeBtn, {});
  assert.equal(dialog.hidden, true, 'bouton Fermer ferme (deja ferme)');

  // Erreur d'image avec statut 401 -> redirection /login, message conserve.
  click(linkA, { preventDefault() {} });
  const imgEnd = vbody.children[0];
  assert.equal(imgEnd.tagName, 'IMG');
  windowMock.location.href = '';
  htmlFetchImpl = () =>
    Promise.resolve({
      status: 401,
      ok: false,
      headers: { get: () => null },
      text: () => Promise.resolve(''),
    });
  imgEnd.listeners.error[0]();
  await flush();
  assert.equal(windowMock.location.href, '/login');
  assert.equal(vbody.children[0].textContent, 'Aperçu indisponible pour ce fichier.');

  // Escape reste actif meme depuis un champ editable.
  press('Escape', { target: { tagName: 'INPUT' } });
  assert.equal(dialog.hidden, true, 'Escape ferme meme depuis INPUT');

  // Fermeture par le bouton #viewer-close.
  click(linkA, { preventDefault() {} });
  click(closeBtn, {});
  assert.equal(dialog.hidden, true);
});

// ---------------------------------------------------------------------------
// 29. Galerie 0.14.6 : selection, suppression (membre et admin), CSS
// ---------------------------------------------------------------------------

function createVmDom() {
  const docListeners = {};
  const byId = {};
  const doc = {};

  function makeClassList(node) {
    function tokens() {
      return String(node.className || '')
        .split(/\s+/)
        .filter(Boolean);
    }
    function write(list) {
      node.className = list.join(' ');
    }
    return {
      add(name) {
        const list = tokens();
        if (list.indexOf(name) === -1) list.push(name);
        write(list);
      },
      remove(name) {
        write(tokens().filter((item) => item !== name));
      },
      toggle(name, force) {
        const list = tokens();
        const has = list.indexOf(name) !== -1;
        const want = force === undefined ? !has : Boolean(force);
        if (want && !has) list.push(name);
        if (!want && has) {
          const idx = list.indexOf(name);
          list.splice(idx, 1);
        }
        write(list);
        return want;
      },
      contains(name) {
        return tokens().indexOf(name) !== -1;
      },
    };
  }

  function makeNode(tag, id) {
    const node = {
      tagName: String(tag || '').toUpperCase(),
      id: id || '',
      className: '',
      textContent: '',
      children: [],
      parentNode: null,
      attributes: {},
      listeners: {},
      hidden: false,
      disabled: false,
      checked: false,
      indeterminate: false,
      value: '',
      href: '',
      focused: false,
      setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'id') this.id = String(value);
        if (name === 'class') this.className = String(value);
        if (name === 'href') this.href = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
          ? this.attributes[name]
          : null;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) {
          const idx = child.parentNode.children.indexOf(child);
          if (idx !== -1) child.parentNode.children.splice(idx, 1);
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) {
          this.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      replaceChild(newChild, oldChild) {
        const idx = this.children.indexOf(oldChild);
        if (idx === -1) return oldChild;
        this.children[idx] = newChild;
        newChild.parentNode = this;
        oldChild.parentNode = null;
        return oldChild;
      },
      replaceChildren() {
        this.children.forEach((child) => {
          child.parentNode = null;
        });
        this.children = [];
        for (let i = 0; i < arguments.length; i += 1) this.appendChild(arguments[i]);
      },
      addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
      },
      focus() {
        this.focused = true;
        doc.activeElement = this;
      },
      click() {
        this.clicked = (this.clicked || 0) + 1;
        doc.lastClicked = this;
      },
      contains(other) {
        if (!other) return false;
        if (other === this) return true;
        return this.children.some((child) => child.contains(other));
      },
      querySelectorAll(selector) {
        const selectors = selector.split(',').map((s) => s.trim());
        const out = [];
        const matches = (n) =>
          selectors.some((sel) => {
            if (sel === 'button:not([disabled])') return n.tagName === 'BUTTON' && n.disabled !== true;
            if (sel === '[href]') {
              return Boolean(n.href) || Object.prototype.hasOwnProperty.call(n.attributes, 'href');
            }
            if (sel === 'input:not([disabled])') return n.tagName === 'INPUT' && n.disabled !== true;
            if (sel === 'select:not([disabled])') return n.tagName === 'SELECT' && n.disabled !== true;
            if (sel === 'textarea:not([disabled])') return n.tagName === 'TEXTAREA' && n.disabled !== true;
            if (sel === '[tabindex]:not([tabindex="-1"])') {
              return Boolean(n.attributes.tabindex) && n.attributes.tabindex !== '-1';
            }
            return false;
          });
        const walk = (n) => {
          n.children.forEach((child) => {
            if (matches(child)) out.push(child);
            walk(child);
          });
        };
        walk(this);
        return out;
      },
    };
    node.classList = makeClassList(node);
    if (id) byId[id] = node;
    return node;
  }

  function el(tag, opts = {}) {
    const node = makeNode(tag, opts.id);
    if (opts.className) node.className = opts.className;
    if (opts.text !== undefined) node.textContent = String(opts.text);
    if (opts.attrs) {
      for (const [key, value] of Object.entries(opts.attrs)) node.setAttribute(key, value);
    }
    if (opts.hidden) node.hidden = true;
    if (opts.disabled) node.disabled = true;
    if (opts.value !== undefined) node.value = opts.value;
    if (opts.parent) opts.parent.appendChild(node);
    return node;
  }

  const meta = el('meta', { attrs: { name: 'csrf-token', content: 'csrf-test' } });
  const body = el('body');
  doc.body = body;
  doc.activeElement = body;
  doc.getElementById = (id) => byId[id] || null;
  doc.createElement = (tag) => makeNode(tag);
  doc.addEventListener = (type, fn) => {
    if (!docListeners[type]) docListeners[type] = [];
    docListeners[type].push(fn);
  };
  doc.querySelector = (selector) =>
    selector === 'meta[name="csrf-token"]' ? meta : null;

  function fireKeydown(key, extra = {}) {
    const event = Object.assign(
      {
        key,
        shiftKey: false,
        target: body,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      },
      extra,
    );
    (docListeners.keydown || []).forEach((fn) => fn(event));
    return event;
  }

  return { doc, byId, el, makeNode, body, meta, fireKeydown };
}

function vmAppSource() {
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const start = appSource.indexOf('function focusableElements(');
  const end = appSource.indexOf('\n  function initChat(', start);
  assert.ok(start > 0 && end > start, 'helpers, initGallery et initAdminFiles extractibles');
  return appSource.slice(start, end);
}

function clickNode(node, extra = {}) {
  const event = Object.assign(
    {
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault() {},
      stopPropagation() {},
    },
    extra,
  );
  (node.listeners.click || []).forEach((fn) => fn(event));
  return event;
}

function changeNode(node) {
  (node.listeners.change || []).forEach((fn) => fn({ target: node }));
}

async function flushPromises() {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

function buildGalleryFixture() {
  const dom = createVmDom();
  const bar = dom.el('header', { className: 'bar', parent: dom.body });
  const main = dom.el('main', { parent: dom.body });
  const gallery = dom.el('section', {
    id: 'gallery',
    className: 'gallery',
    attrs: {
      'data-files-url': '/api/me/files',
      'data-download-url': '/api/me/files/download',
    },
    parent: main,
  });
  const breadcrumbEl = dom.el('nav', { id: 'gallery-breadcrumb', className: 'folder-breadcrumb', hidden: true, parent: gallery });
  const foldersEl = dom.el('ul', { id: 'gallery-folders', className: 'folders', parent: gallery });
  const statusEl = dom.el('p', { id: 'gallery-status', className: 'status', text: 'Chargement…', parent: gallery });
  const errorEl = dom.el('p', { id: 'gallery-error', className: 'error', parent: gallery });
  const listEl = dom.el('ul', { id: 'gallery-list', className: 'files', parent: gallery });
  const selectAll = dom.el('input', { id: 'gallery-select-all', parent: main });
  const selectedCount = dom.el('span', { id: 'gallery-selected-count', text: '0 sélectionné', parent: main });
  const downloadSelected = dom.el('button', {
    id: 'gallery-download-selected',
    className: 'primary',
    disabled: true,
    parent: main,
  });
  const deleteSelected = dom.el('button', {
    id: 'gallery-delete-selected',
    className: 'danger',
    disabled: true,
    parent: main,
  });
  const actionStatus = dom.el('span', { id: 'gallery-action-status', parent: main });
  const typeEl = dom.el('select', { id: 'gallery-type', value: 'all', parent: main });
  const sortEl = dom.el('select', { id: 'gallery-sort', value: 'recent', parent: main });

  const dialog = dom.el('div', {
    id: 'gallery-delete-dialog',
    className: 'modal',
    hidden: true,
    parent: main,
  });
  const backdrop = dom.el('div', { id: 'gallery-delete-backdrop', className: 'modal-backdrop', parent: dialog });
  const text = dom.el('p', { id: 'gallery-delete-text', parent: dialog });
  const cancel = dom.el('button', { id: 'gallery-delete-cancel', className: 'ghost', parent: dialog });
  const confirm = dom.el('button', { id: 'gallery-delete-confirm', className: 'danger', parent: dialog });

  const folderDialog = dom.el('div', {
    id: 'gallery-folder-delete-dialog',
    className: 'modal',
    hidden: true,
    parent: main,
  });
  const folderBackdrop = dom.el('div', { id: 'gallery-folder-delete-backdrop', className: 'modal-backdrop', parent: folderDialog });
  const folderText = dom.el('p', { id: 'gallery-folder-delete-text', parent: folderDialog });
  const folderCancel = dom.el('button', { id: 'gallery-folder-delete-cancel', className: 'ghost', parent: folderDialog });
  const folderConfirm = dom.el('button', { id: 'gallery-folder-delete-confirm', className: 'danger', parent: folderDialog });

  const viewer = dom.el('div', { id: 'viewer-dialog', className: 'modal viewer', hidden: true, parent: main });
  const viewerBackdrop = dom.el('div', { id: 'viewer-backdrop', parent: viewer });
  const viewerTitle = dom.el('h3', { id: 'viewer-title', parent: viewer });
  const viewerClose = dom.el('button', { id: 'viewer-close', parent: viewer });
  const viewerBody = dom.el('div', { id: 'viewer-body', parent: viewer });
  const viewerMeta = dom.el('p', { id: 'viewer-meta', parent: viewer });
  const viewerPosition = dom.el('p', { id: 'viewer-position', parent: viewer });
  const viewerPrev = dom.el('button', { id: 'viewer-prev', parent: viewer });
  const viewerNext = dom.el('button', { id: 'viewer-next', parent: viewer });
  const viewerDownload = dom.el('a', { id: 'viewer-download', href: '#', parent: viewer });

  return {
    ...dom,
    bar,
    main,
    gallery,
    breadcrumbEl,
    foldersEl,
    statusEl,
    errorEl,
    listEl,
    selectAll,
    selectedCount,
    downloadSelected,
    deleteSelected,
    actionStatus,
    typeEl,
    sortEl,
    dialog,
    backdrop,
    text,
    cancel,
    confirm,
    folderDialog,
    folderBackdrop,
    folderText,
    folderCancel,
    folderConfirm,
    viewer,
    viewerBackdrop,
    viewerTitle,
    viewerClose,
    viewerBody,
    viewerMeta,
    viewerPosition,
    viewerPrev,
    viewerNext,
    viewerDownload,
  };
}

function galleryCardNames(listEl) {
  return listEl.children
    .filter((child) => child.className.split(/\s+/).includes('file'))
    .map((card) => card.getAttribute('data-name'));
}

test('Galerie 0.14.6 : markup selection/modale dans /app/files et admin inchange', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.writeFileSync(path.join(leaDir, 'photo.png'), 'x');

    const page = await admin.get('/app/files');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-security-policy'), CSP, 'CSP inchangee');
    assert.ok(page.text.includes('class="gallery-selection"'));
    assert.ok(
      page.text.includes('<label><input type="checkbox" id="gallery-select-all"> Tout sélectionner</label>'),
    );
    assert.match(page.text, /id="gallery-selected-count"[^>]*aria-live="polite"/);
    assert.match(
      page.text,
      /<button type="button" id="gallery-delete-selected" class="danger" disabled>Supprimer la sélection<\/button>/,
    );
    assert.match(page.text, /id="gallery-action-status"[^>]*role="status"/);
    assert.match(page.text, /id="gallery-error"[^>]*role="alert"/);
    assert.ok(
      page.text.indexOf('class="gallery-controls"') <
        page.text.indexOf('class="gallery-selection"'),
    );
    assert.ok(
      page.text.indexOf('class="gallery-selection"') < page.text.indexOf('id="gallery"'),
    );
    assert.ok(
      page.text.includes(
        '<div id="gallery-delete-dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="gallery-delete-title" aria-describedby="gallery-delete-text" hidden>',
      ),
    );
    assert.ok(page.text.includes('id="gallery-delete-backdrop" class="modal-backdrop"'));
    assert.ok(page.text.includes('class="modal-panel"'));
    assert.ok(page.text.includes('<h3 id="gallery-delete-title">'));
    assert.ok(page.text.includes('id="gallery-delete-text"'));
    assert.ok(page.text.includes('id="gallery-delete-cancel" class="ghost">Annuler</button>'));
    assert.ok(page.text.includes('id="gallery-delete-confirm" class="danger">Supprimer</button>'));
    assert.ok(
      page.text.indexOf('id="gallery-delete-dialog"') >
        page.text.indexOf('</header>'),
      'modale hors de la barre',
    );
    assert.ok(
      page.text.indexOf('id="gallery-delete-dialog"') <
        page.text.indexOf('<script src="/static/app.js" defer></script>'),
      'modale avant app.js',
    );
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(page.text), 'aucun script inline');

    const adminFiles = await admin.get('/admin/files');
    assert.equal(adminFiles.status, 200);
    assert.ok(adminFiles.text.includes('<script src="/static/app.js" defer></script>'));
    assert.ok(!adminFiles.text.includes('id="viewer-dialog"'), 'pas de visionneuse membre');
    assert.ok(!adminFiles.text.includes('id="gallery"'), 'pas de galerie membre');
    assert.ok(!adminFiles.text.includes('id="chat-form"'), 'pas de chat');
    assert.ok(!adminFiles.text.includes('id="gallery-delete-dialog"'));

    const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
    assert.ok(!appSource.includes('innerHTML'), 'aucun innerHTML dans app.js');
    assert.match(appSource, /function initAdminFiles\(\) \{[\s\S]*?var root = document\.getElementById\('admin-files'\);\s*if \(!root\) return;/);
    assert.match(appSource, /initAdminFiles\(\);/);
    assert.match(appSource, /'\/api\/me\/files\/delete'/);
    assert.match(appSource, /'\/api\/admin\/files\/delete'/);
    assert.match(appSource, /'X-CSRF-Token': csrf/);
    assert.match(appSource, /JSON\.stringify\(\{ names: names \}\)/);
    assert.match(appSource, /JSON\.stringify\(\{ items: payload \}\)/);
  } finally {
    await harness.close();
  }
});

test('Admin 0.14.6 : markup controles, data-*, cases/boutons et app.js dans /admin/files', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(tomDir, { recursive: true });
    fs.writeFileSync(path.join(leaDir, 'photo.png'), '89504e470d0a1a0a', 'hex');
    fs.writeFileSync(path.join(tomDir, 'secret.png'), 'x');

    const page = await admin.get('/admin/files');
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('class="gallery-controls admin-files-controls"'));
    assert.ok(page.text.includes('<label for="admin-files-type">Type</label>'));
    assert.ok(page.text.includes('<select id="admin-files-type">'));
    assert.ok(page.text.includes('<label for="admin-files-sort">Trier</label>'));
    assert.ok(page.text.includes('<select id="admin-files-sort">'));
    for (const [value, label] of [
      ['all', 'Tous'],
      ['image', 'Images'],
      ['presentation', 'Présentations'],
      ['web', 'Pages web'],
    ]) {
      assert.ok(
        page.text.includes(
          `<option value="${value}"${value === 'all' ? ' selected' : ''}>${label}</option>`,
        ),
        `option admin type ${value}`,
      );
    }
    for (const [value, label] of [
      ['recent', 'Plus récents d\'abord'],
      ['oldest', 'Plus anciens d\'abord'],
      ['name-asc', 'Nom (A→Z)'],
      ['name-desc', 'Nom (Z→A)'],
      ['size-desc', 'Taille (gros → petits)'],
      ['size-asc', 'Taille (petits → gros)'],
    ]) {
      assert.ok(
        page.text.includes(
          `<option value="${value}"${value === 'recent' ? ' selected' : ''}>${label}</option>`,
        ),
        `option admin tri ${value}`,
      );
    }
    assert.ok(
      page.text.includes('<label><input type="checkbox" id="admin-files-select-all"> Tout sélectionner</label>'),
    );
    assert.match(page.text, /id="admin-files-selected-count"[^>]*aria-live="polite"/);
    assert.match(
      page.text,
      /<button type="button" id="admin-files-delete-selected" class="danger" disabled>Supprimer la sélection<\/button>/,
    );
    assert.match(page.text, /id="admin-files-action-status"[^>]*role="status"/);
    assert.match(page.text, /id="admin-files-status"[^>]*role="status"/);
    assert.match(page.text, /id="admin-files-error"[^>]*role="alert"/);
    assert.ok(page.text.includes('id="admin-files"'));
    assert.ok(
      page.text.includes(
        '<div id="admin-files-delete-dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="admin-files-delete-title" aria-describedby="admin-files-delete-text" hidden>',
      ),
    );
    assert.ok(page.text.includes('id="admin-files-delete-backdrop" class="modal-backdrop"'));
    assert.ok(page.text.includes('id="admin-files-delete-text"'));
    assert.ok(page.text.includes('id="admin-files-delete-cancel" class="ghost">Annuler</button>'));
    assert.ok(page.text.includes('id="admin-files-delete-confirm" class="danger">Supprimer</button>'));
    assert.ok(page.text.includes('<script src="/static/app.js" defer></script>'));
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(page.text), 'aucun script inline');

    assert.match(page.text, /<section class="card admin-files-account" data-account="lea">/);
    assert.match(page.text, /<section class="card admin-files-account" data-account="tom">/);
    assert.match(
      page.text,
      /<li class="file" data-account="lea" data-name="photo\.png" data-size="\d+" data-modified="[^"]+">/,
    );
    assert.ok(
      page.text.includes(
        'class="file-select" aria-label="Sélectionner photo.png" data-account="lea" data-name="photo.png"',
      ),
    );
    assert.ok(
      page.text.includes(
        'class="file-delete" aria-label="Supprimer photo.png" title="Supprimer photo.png" data-account="lea" data-name="photo.png"',
      ),
    );
    assert.ok(page.text.includes('class="muted admin-files-empty" data-empty="empty" hidden>Aucun fichier listé dans ce dossier.</li>'));
    assert.ok(
      page.text.includes('class="muted admin-files-empty" data-empty="filtered" hidden>Aucun fichier pour ce filtre.</p>'),
    );
  } finally {
    await harness.close();
  }
});

test('Galerie 0.14.6 (VM initGallery) : selection, modale, suppression, rechargement et visionneuse', async () => {
  const fixture = buildGalleryFixture();
  let listFiles = [
    { name: 'a.png', size: 100, modified: '2026-06-06T00:00:00.000Z', type: 'image/png' },
    { name: 'b.html', size: 200, modified: '2026-06-05T00:00:00.000Z', type: 'text/html' },
    { name: 'c.svg', size: 300, modified: '2026-06-04T00:00:00.000Z', type: 'image/svg+xml' },
    { name: 'd.pptx', size: 400, modified: '2026-06-03T00:00:00.000Z', type: 'presentation' },
    { name: 'e.png', size: 500, modified: '2026-06-02T00:00:00.000Z', type: 'image/png' },
    { name: 'f.html', size: 600, modified: '2026-06-01T00:00:00.000Z', type: 'text/html' },
  ];
  const fetchCalls = [];
  let deleteImpl = null;
  const windowMock = { location: { href: '' } };
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/me/files') {
        return Promise.resolve({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ files: listFiles }),
        });
      }
      if (url === '/api/me/files/delete') {
        return deleteImpl(url, options);
      }
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: (name) => /\.(png|jpe?g|webp|gif)$/i.test(name),
    isRasterFile: () => false,
  });
  vm.runInContext(
    `${vmAppSource()}\nthis.__gallery = { initGallery, deleteDialogMessage };`,
    context,
  );
  context.__gallery.initGallery();
  await flushPromises();

  // Message de confirmation : max 5 noms puis ellipse.
  const message6 = context.__gallery.deleteDialogMessage([
    'a.png',
    'b.html',
    'c.svg',
    'd.pptx',
    'e.png',
    'f.html',
  ]);
  assert.ok(message6.startsWith('Supprimer 6 fichiers ? Cette action est définitive.'));
  assert.ok(message6.includes('a.png, b.html, c.svg, d.pptx, e.png …'));
  assert.ok(!message6.includes('f.html'));

  assert.equal(fixture.listEl.children.length, 6);
  assert.equal(fixture.statusEl.textContent, '6 fichiers.');
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  assert.equal(fixture.deleteSelected.disabled, true);

  // Tout sélectionner : cases, compteur, bouton, classes.
  fixture.selectAll.checked = true;
  changeNode(fixture.selectAll);
  assert.equal(fixture.selectedCount.textContent, '6 sélectionnés');
  assert.equal(fixture.deleteSelected.disabled, false);
  assert.equal(fixture.selectAll.indeterminate, false);
  for (const card of fixture.listEl.children) {
    assert.ok(card.classList.contains('selected'), 'carte selectionnee');
    const labels = [];
    (function walk(node) {
      node.children.forEach((child) => {
        if (child.className.split(/\s+/).includes('file-select-label')) labels.push(child);
        walk(child);
      });
    })(card);
    assert.equal(labels.length, 1, 'un label .file-select-label par carte');
    assert.equal(labels[0].children.length, 1, 'une case dans le label');
    const box = labels[0].children[0];
    assert.ok(box.className.split(/\s+/).includes('file-select'));
    assert.equal(box.checked, true, 'case .file-select cochee');
  }
  fixture.selectAll.checked = false;
  changeNode(fixture.selectAll);
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  assert.equal(fixture.deleteSelected.disabled, true);

  // Selection individuelle + indeterminate.
  const cardA = fixture.listEl.children[0];
  const cardB = fixture.listEl.children[1];
  const boxOf = (card) => {
    let found = null;
    (function walk(node) {
      node.children.forEach((child) => {
        if (!found && child.className.split(/\s+/).includes('file-select')) found = child;
        walk(child);
      });
    })(card);
    return found;
  };
  const boxA = boxOf(cardA);
  const boxB = boxOf(cardB);
  assert.equal(boxA.getAttribute('aria-label'), 'Sélectionner a.png');
  boxA.checked = true;
  changeNode(boxA);
  assert.equal(fixture.selectedCount.textContent, '1 sélectionné');
  assert.equal(fixture.selectAll.indeterminate, true);
  assert.ok(cardA.classList.contains('selected'));
  boxB.checked = true;
  changeNode(boxB);
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés');

  // Changement de filtre : selection videe.
  fixture.typeEl.value = 'image';
  changeNode(fixture.typeEl);
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  assert.equal(fixture.deleteSelected.disabled, true);
  assert.equal(fixture.selectAll.indeterminate, false);
  assert.equal(fixture.statusEl.textContent, '3 fichiers affichés sur 6.');
  assert.deepEqual(galleryCardNames(fixture.listEl), ['a.png', 'c.svg', 'e.png']);

  // Changement de tri : selection videe aussi.
  const imageBox = boxOf(fixture.listEl.children[0]);
  imageBox.checked = true;
  changeNode(imageBox);
  assert.equal(fixture.selectedCount.textContent, '1 sélectionné');
  fixture.sortEl.value = 'name-desc';
  changeNode(fixture.sortEl);
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  fixture.typeEl.value = 'all';
  changeNode(fixture.typeEl);
  fixture.sortEl.value = 'recent';
  changeNode(fixture.sortEl);
  assert.equal(fixture.statusEl.textContent, '6 fichiers.');

  // Modale de confirmation en lot : texte, focus Annuler, inert, scroll.
  fixture.selectAll.checked = true;
  changeNode(fixture.selectAll);
  clickNode(fixture.deleteSelected);
  assert.equal(fixture.dialog.hidden, false);
  assert.ok(fixture.text.textContent.startsWith('Supprimer 6 fichiers ? Cette action est définitive.'));
  assert.ok(fixture.text.textContent.includes('…'));
  assert.ok(!fixture.text.textContent.includes('f.html'));
  assert.equal(fixture.cancel.focused, true, 'focus initial sur Annuler');
  assert.equal(fixture.body.classList.contains('modal-open'), true);
  assert.equal(fixture.bar.getAttribute('inert'), '');
  assert.equal(fixture.gallery.getAttribute('inert'), '');

  // Echap ferme et restitue le focus.
  const esc = fixture.fireKeydown('Escape');
  assert.ok(esc.defaultPrevented);
  assert.equal(fixture.dialog.hidden, true);
  assert.equal(fixture.body.classList.contains('modal-open'), false);
  assert.equal(fixture.bar.getAttribute('inert'), null);
  assert.equal(fixture.gallery.getAttribute('inert'), null);
  assert.equal(fixture.deleteSelected.focused, true, 'focus rendu au declencheur');

  // Backdrop ferme.
  clickNode(fixture.deleteSelected);
  assert.equal(fixture.dialog.hidden, false);
  clickNode(fixture.backdrop);
  assert.equal(fixture.dialog.hidden, true);
  assert.equal(fixture.deleteSelected.focused, true);

  // Suppression individuelle : visionneuse ouverte sur le fichier supprime.
  fixture.selectAll.checked = false;
  changeNode(fixture.selectAll);
  clickNode(fixture.listEl.children[0].children[0].children[1], { preventDefault() {} });
  assert.equal(fixture.viewer.hidden, false, 'visionneuse ouverte');
  const deleteA = (() => {
    let found = null;
    (function walk(node) {
      node.children.forEach((child) => {
        if (!found && child.className.split(/\s+/).includes('file-delete')) found = child;
        walk(child);
      });
    })(fixture.listEl.children[0]);
    return found;
  })();
  assert.equal(deleteA.getAttribute('aria-label'), 'Supprimer a.png');
  assert.equal(deleteA.getAttribute('title'), 'Supprimer a.png');
  clickNode(deleteA);
  assert.equal(fixture.dialog.hidden, false);
  assert.ok(fixture.text.textContent.startsWith('Supprimer 1 fichier ? Cette action est définitive.'));
  assert.ok(fixture.text.textContent.includes('a.png'));

  // Annuler sur une suppression individuelle : focus rendu au bouton .file-delete.
  clickNode(fixture.cancel);
  assert.equal(fixture.dialog.hidden, true);
  assert.equal(fixture.doc.activeElement, deleteA, 'Annuler rend le focus au declencheur');
  clickNode(deleteA);
  assert.equal(fixture.dialog.hidden, false);

  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ ok: true, deleted: ['a.png'], errors: [] }),
    });
  listFiles = listFiles.filter((file) => file.name !== 'a.png');
  const confirmCallsBefore = fetchCalls.length;
  clickNode(fixture.confirm);
  await flushPromises();
  const deleteCall = fetchCalls
    .slice(confirmCallsBefore)
    .find((call) => call.url === '/api/me/files/delete');
  assert.ok(deleteCall, 'POST suppression envoye');
  assert.equal(deleteCall.options.method, 'POST');
  assert.equal(deleteCall.options.credentials, 'same-origin');
  assert.equal(deleteCall.options.headers['X-CSRF-Token'], 'csrf-test');
  assert.equal(deleteCall.options.headers['Content-Type'], 'application/json');
  assert.equal(deleteCall.options.headers.Accept, 'application/json');
  assert.deepEqual(JSON.parse(deleteCall.options.body), { names: ['a.png'] });
  assert.equal(fixture.dialog.hidden, true, 'modale fermee apres succes');
  assert.equal(fixture.viewer.hidden, true, 'visionneuse fermee si fichier supprime');
  assert.equal(fixture.actionStatus.textContent, '1 fichier supprimé.');
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  assert.equal(fixture.listEl.children.length, 5);
  assert.equal(fixture.statusEl.textContent, '5 fichiers.');
  const nextCardLink = fixture.listEl.children[0].children[0].children[1];
  assert.equal(nextCardLink.textContent, 'b.html');
  assert.equal(fixture.doc.activeElement, nextCardLink, 'focus sur la carte suivante apres suppression');
  assert.notEqual(fixture.doc.activeElement, deleteA, 'jamais sur le bouton detache');
  assert.equal(
    fetchCalls.filter((call) => call.url === '/api/me/files').length,
    2,
    'galerie rechargee',
  );

  // Succes partiel avec erreurs.
  const deleteB = (() => {
    let found = null;
    (function walk(node) {
      node.children.forEach((child) => {
        if (!found && child.className.split(/\s+/).includes('file-delete')) found = child;
        walk(child);
      });
    })(fixture.listEl.children[0]);
    return found;
  })();
  clickNode(deleteB);
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          deleted: ['b.html'],
          errors: [{ name: 'absent.png', error: 'Fichier introuvable.' }],
        }),
    });
  listFiles = listFiles.filter((file) => file.name !== 'b.html');
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.actionStatus.textContent, '1 fichier supprimé. 1 erreur.');
  assert.equal(fixture.listEl.children.length, 4);

  // Erreur HTTP : #gallery-error, modale fermee, bouton reactive.
  clickNode(deleteB);
  deleteImpl = () =>
    Promise.resolve({
      status: 403,
      ok: false,
      json: () => Promise.resolve({ ok: false, error: 'Accès refusé.' }),
    });
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.dialog.hidden, true);
  assert.equal(fixture.errorEl.textContent, 'Suppression impossible. Accès refusé.');
  assert.equal(fixture.confirm.disabled, false);
  assert.equal(fixture.listEl.children.length, 4, 'liste inchangee apres erreur');

  // Erreur reseau.
  clickNode(deleteB);
  deleteImpl = () => Promise.reject(new Error('reseau'));
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Suppression impossible. reseau');
  assert.equal(fixture.dialog.hidden, true);

  // 401 -> /login.
  windowMock.location.href = '';
  clickNode(deleteB);
  deleteImpl = () => Promise.resolve({ status: 401, ok: false, json: () => Promise.resolve(null) });
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(windowMock.location.href, '/login');

  // Suppression de la derniere carte : focus sur la precedente.
  windowMock.location.href = '';
  const lastDelete = (() => {
    let found = null;
    (function walk(node) {
      node.children.forEach((child) => {
        if (!found && child.className.split(/\s+/).includes('file-delete')) found = child;
        walk(child);
      });
    })(fixture.listEl.children[fixture.listEl.children.length - 1]);
    return found;
  })();
  clickNode(lastDelete);
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ ok: true, deleted: ['f.html'], errors: [] }),
    });
  listFiles = listFiles.filter((file) => file.name !== 'f.html');
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.listEl.children.length, 3);
  const previousCardLink =
    fixture.listEl.children[2].children[0].children[1];
  assert.equal(previousCardLink.textContent, 'e.png');
  assert.equal(
    fixture.doc.activeElement,
    previousCardLink,
    'focus sur la carte precedente quand la derniere est supprimee',
  );

  // Plus aucune carte : focus sur #gallery-select-all.
  const firstDelete = (() => {
    let found = null;
    (function walk(node) {
      node.children.forEach((child) => {
        if (!found && child.className.split(/\s+/).includes('file-delete')) found = child;
        walk(child);
      });
    })(fixture.listEl.children[0]);
    return found;
  })();
  clickNode(firstDelete);
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ ok: true, deleted: ['c.svg'], errors: [] }),
    });
  listFiles = [];
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.listEl.children.length, 0);
  assert.equal(fixture.doc.activeElement, fixture.selectAll, 'repli focus sur Tout selectionner');
});

function buildAdminFixture(withDefaults = true) {
  const dom = createVmDom();
  const bar = dom.el('header', { className: 'bar', parent: dom.body });
  const main = dom.el('main', { parent: dom.body });
  const typeEl = dom.el('select', { id: 'admin-files-type', value: 'all', parent: main });
  const sortEl = dom.el('select', { id: 'admin-files-sort', value: 'recent', parent: main });
  const selectAll = dom.el('input', { id: 'admin-files-select-all', parent: main });
  const selectedCount = dom.el('span', { id: 'admin-files-selected-count', text: '0 sélectionné', parent: main });
  const downloadSelected = dom.el('button', {
    id: 'admin-files-download-selected',
    className: 'primary',
    disabled: true,
    parent: main,
  });
  const deleteSelected = dom.el('button', {
    id: 'admin-files-delete-selected',
    className: 'danger',
    disabled: true,
    parent: main,
  });
  const actionStatus = dom.el('span', { id: 'admin-files-action-status', parent: main });
  const statusEl = dom.el('p', { id: 'admin-files-status', parent: main });
  const errorEl = dom.el('p', { id: 'admin-files-error', parent: main });
  const root = dom.el('div', {
    id: 'admin-files',
    attrs: {
      'data-delete-url': '/api/admin/files/delete',
      'data-download-url': '/api/admin/files/download',
    },
    parent: main,
  });

  const dialog = dom.el('div', {
    id: 'admin-files-delete-dialog',
    className: 'modal',
    hidden: true,
    parent: main,
  });
  const backdrop = dom.el('div', { id: 'admin-files-delete-backdrop', className: 'modal-backdrop', parent: dialog });
  const text = dom.el('p', { id: 'admin-files-delete-text', parent: dialog });
  const cancel = dom.el('button', { id: 'admin-files-delete-cancel', className: 'ghost', parent: dialog });
  const confirm = dom.el('button', { id: 'admin-files-delete-confirm', className: 'danger', parent: dialog });

  const folderDialog = dom.el('div', {
    id: 'admin-files-folder-delete-dialog',
    className: 'modal',
    hidden: true,
    parent: main,
  });
  const folderBackdrop = dom.el('div', { id: 'admin-files-folder-delete-backdrop', className: 'modal-backdrop', parent: folderDialog });
  const folderText = dom.el('p', { id: 'admin-files-folder-delete-text', parent: folderDialog });
  const folderCancel = dom.el('button', { id: 'admin-files-folder-delete-cancel', className: 'ghost', parent: folderDialog });
  const folderConfirm = dom.el('button', { id: 'admin-files-folder-delete-confirm', className: 'danger', parent: folderDialog });

  const sections = {};
  function addAccount(account, files, folders = []) {
    const section = dom.el('section', {
      className: 'card admin-files-account',
      attrs: { 'data-account': account },
      parent: root,
    });
    const breadcrumb = dom.el('nav', {
      className: 'folder-breadcrumb',
      attrs: { 'data-account': account },
      parent: section,
    });
    breadcrumb.hidden = true;
    const foldersUl = dom.el('ul', {
      className: 'folders',
      attrs: { 'data-account': account },
      parent: section,
    });
    const folderItems = {};
    for (const folder of folders) {
      const direct = !folder.includes('/');
      const li = dom.el('li', {
        className: 'folder',
        attrs: { 'data-account': account, 'data-path': folder },
        parent: foldersUl,
      });
      if (!direct) li.hidden = true;
      const btn = dom.el('button', {
        className: 'folder-open',
        attrs: {
          'aria-label': 'Ouvrir le dossier ' + folder,
          'data-account': account,
          'data-path': folder,
        },
        parent: li,
      });
      const nameEl = dom.el('span', {
        className: 'folder-name',
        text: folder.split('/').pop(),
        parent: btn,
      });
      const countEl = dom.el('span', {
        className: 'folder-count',
        parent: btn,
      });
      const count = files.filter((f) => f.name.startsWith(folder + '/')).length;
      countEl.textContent = count + (count > 1 ? ' fichiers' : ' fichier');
      const del = dom.el('button', {
        className: 'folder-delete',
        attrs: {
          'aria-label': 'Supprimer le dossier ' + folder,
          title: 'Supprimer le dossier ' + folder,
          'data-account': account,
          'data-path': folder,
        },
        parent: li,
      });
      folderItems[folder] = { li, btn, nameEl, countEl, del };
    }
    const ul = dom.el('ul', {
      className: 'files',
      attrs: { 'data-account': account },
      parent: section,
    });
    const items = {};
    for (const file of files) {
      const li = dom.el('li', {
        className: 'file',
        attrs: {
          'data-account': account,
          'data-name': file.name,
          'data-size': String(file.size),
          'data-modified': file.modified,
        },
        parent: ul,
      });
      const fileName = dom.el('a', {
        className: 'file-name',
        text: file.name,
        attrs: { href: '/fichier/' + file.name, download: file.name },
        parent: li,
      });
      const label = dom.el('label', { className: 'file-select-label', parent: li });
      const box = dom.el('input', {
        className: 'file-select',
        attrs: {
          'aria-label': 'Sélectionner ' + file.name,
          'data-account': account,
          'data-name': file.name,
        },
        parent: label,
      });
      const del = dom.el('button', {
        className: 'file-delete',
        attrs: {
          'aria-label': 'Supprimer ' + file.name,
          title: 'Supprimer ' + file.name,
          'data-account': account,
          'data-name': file.name,
        },
        parent: li,
      });
      items[file.name] = { li, fileName, box, del };
    }
    const emptyNone = dom.el('li', {
      className: 'muted admin-files-empty',
      attrs: { 'data-empty': 'empty' },
      text: 'Aucun fichier listé dans ce dossier.',
      parent: ul,
    });
    emptyNone.hidden = files.length > 0;
    const emptyFiltered = dom.el('p', {
      className: 'muted admin-files-empty',
      attrs: { 'data-empty': 'filtered' },
      text: 'Aucun fichier pour ce filtre.',
      parent: section,
    });
    emptyFiltered.hidden = true;
    sections[account] = { section, ul, items, emptyNone, emptyFiltered, breadcrumb, foldersUl, folderItems };
  }

  if (withDefaults) {
    addAccount('lea', [
      { name: 'a.png', size: 100, modified: '2026-01-03T00:00:00.000Z' },
      { name: 'b.html', size: 200, modified: '2026-01-02T00:00:00.000Z' },
      { name: 'c.pptx', size: 300, modified: '2026-01-01T00:00:00.000Z' },
    ]);
    addAccount('tom', [
      { name: 'd.png', size: 50, modified: '2026-01-04T00:00:00.000Z' },
      { name: 'e.html', size: 150, modified: '2026-01-05T03:00:00.000Z' },
    ]);
    addAccount('zoe', []);
  }

  return {
    ...dom,
    bar,
    main,
    root,
    typeEl,
    sortEl,
    selectAll,
    selectedCount,
    downloadSelected,
    deleteSelected,
    actionStatus,
    statusEl,
    errorEl,
    dialog,
    backdrop,
    text,
    cancel,
    confirm,
    folderDialog,
    folderBackdrop,
    folderText,
    folderCancel,
    folderConfirm,
    sections,
    addAccount,
  };
}

function visibleFileNames(ul) {
  return ul.children
    .filter(
      (child) =>
        child.className.split(/\s+/).includes('file') && child.hidden !== true,
    )
    .map((child) => child.getAttribute('data-name'));
}

test('Admin 0.14.6 (VM initAdminFiles) : filtre/tri par compte, selection multi-comptes, suppression DOM', async () => {
  const fixture = buildAdminFixture();
  const fetchCalls = [];
  let deleteImpl = null;
  const windowMock = { location: { href: '' } };
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/admin/files/delete') return deleteImpl(url, options);
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: () => false,
    isRasterFile: () => false,
  });
  vm.runInContext(
    `${vmAppSource()}\nthis.__admin = { initAdminFiles, initGallery };`,
    context,
  );
  // initGallery sans #gallery : retour immediat, aucun fetch.
  context.__admin.initGallery();
  assert.equal(fetchCalls.length, 0);
  context.__admin.initAdminFiles();

  // Tri recent par defaut, par compte ; compte vide garde son message.
  assert.deepEqual(visibleFileNames(fixture.sections.lea.ul), ['a.png', 'b.html', 'c.pptx']);
  assert.deepEqual(visibleFileNames(fixture.sections.tom.ul), ['e.html', 'd.png']);
  assert.deepEqual(visibleFileNames(fixture.sections.zoe.ul), []);
  assert.equal(fixture.sections.zoe.emptyNone.hidden, false);
  assert.equal(fixture.sections.zoe.emptyFiltered.hidden, true);
  assert.equal(fixture.statusEl.textContent, '5 fichiers.');
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  assert.equal(fixture.deleteSelected.disabled, true);

  // Filtre Type : par compte, message "Aucun fichier pour ce filtre.".
  fixture.typeEl.value = 'presentation';
  changeNode(fixture.typeEl);
  assert.deepEqual(visibleFileNames(fixture.sections.lea.ul), ['c.pptx']);
  assert.equal(fixture.sections.lea.emptyNone.hidden, true);
  assert.equal(fixture.sections.lea.emptyFiltered.hidden, true);
  assert.deepEqual(visibleFileNames(fixture.sections.tom.ul), []);
  assert.equal(fixture.sections.tom.emptyNone.hidden, true);
  assert.equal(fixture.sections.tom.emptyFiltered.hidden, false);
  assert.equal(fixture.sections.zoe.emptyNone.hidden, false);
  assert.equal(fixture.sections.zoe.emptyFiltered.hidden, true);
  assert.equal(fixture.statusEl.textContent, '1 fichier affiché sur 5.');

  fixture.typeEl.value = 'image';
  changeNode(fixture.typeEl);
  assert.deepEqual(visibleFileNames(fixture.sections.lea.ul), ['a.png']);
  assert.deepEqual(visibleFileNames(fixture.sections.tom.ul), ['d.png']);
  assert.equal(fixture.statusEl.textContent, '2 fichiers affichés sur 5.');

  fixture.typeEl.value = 'all';
  changeNode(fixture.typeEl);
  assert.equal(fixture.statusEl.textContent, '5 fichiers.');
  assert.equal(fixture.sections.tom.emptyFiltered.hidden, true);

  // Tri par nom par compte.
  fixture.sortEl.value = 'name-asc';
  changeNode(fixture.sortEl);
  assert.deepEqual(visibleFileNames(fixture.sections.lea.ul), ['a.png', 'b.html', 'c.pptx']);
  assert.deepEqual(visibleFileNames(fixture.sections.tom.ul), ['d.png', 'e.html']);

  // Selection multi-comptes + indeterminate.
  fixture.sections.lea.items['a.png'].box.checked = true;
  changeNode(fixture.sections.lea.items['a.png'].box);
  fixture.sections.tom.items['d.png'].box.checked = true;
  changeNode(fixture.sections.tom.items['d.png'].box);
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés');
  assert.equal(fixture.selectAll.indeterminate, true);
  assert.equal(fixture.selectAll.checked, false);
  assert.equal(fixture.deleteSelected.disabled, false);
  assert.ok(fixture.sections.lea.items['a.png'].li.classList.contains('selected'));
  assert.ok(fixture.sections.tom.items['d.png'].li.classList.contains('selected'));

  // Tout selectionner sur les fichiers affiches, puis tout decocher.
  fixture.selectAll.checked = true;
  changeNode(fixture.selectAll);
  assert.equal(fixture.selectedCount.textContent, '5 sélectionnés');
  fixture.selectAll.checked = false;
  changeNode(fixture.selectAll);
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');

  // Changement de filtre/tri : selection videe.
  fixture.sections.lea.items['a.png'].box.checked = true;
  changeNode(fixture.sections.lea.items['a.png'].box);
  fixture.typeEl.value = 'web';
  changeNode(fixture.typeEl);
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  fixture.typeEl.value = 'all';
  changeNode(fixture.typeEl);
  fixture.sections.lea.items['a.png'].box.checked = true;
  changeNode(fixture.sections.lea.items['a.png'].box);
  fixture.sortEl.value = 'recent';
  changeNode(fixture.sortEl);
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');

  // Suppression en lot multi-comptes : modale, Echap, confirmation.
  fixture.sections.lea.items['a.png'].box.checked = true;
  changeNode(fixture.sections.lea.items['a.png'].box);
  fixture.sections.tom.items['d.png'].box.checked = true;
  changeNode(fixture.sections.tom.items['d.png'].box);
  clickNode(fixture.deleteSelected);
  assert.equal(fixture.dialog.hidden, false);
  assert.ok(fixture.text.textContent.startsWith('Supprimer 2 fichiers ? Cette action est définitive.'));
  assert.ok(fixture.text.textContent.includes('tom/d.png'));
  assert.ok(fixture.text.textContent.includes('lea/a.png'));
  assert.equal(fixture.cancel.focused, true);
  assert.equal(fixture.body.classList.contains('modal-open'), true);
  assert.equal(fixture.bar.getAttribute('inert'), '');
  assert.equal(fixture.root.getAttribute('inert'), '');
  const esc = fixture.fireKeydown('Escape');
  assert.ok(esc.defaultPrevented);
  assert.equal(fixture.dialog.hidden, true);
  assert.equal(fixture.bar.getAttribute('inert'), null);
  assert.equal(fixture.root.getAttribute('inert'), null);
  assert.equal(fixture.body.classList.contains('modal-open'), false);
  assert.equal(fixture.deleteSelected.focused, true);

  clickNode(fixture.deleteSelected);
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          deleted: [
            { account: 'lea', name: 'a.png' },
            { account: 'tom', name: 'd.png' },
          ],
          errors: [],
        }),
    });
  clickNode(fixture.confirm);
  await flushPromises();
  const batchCall = fetchCalls.find((call) => call.url === '/api/admin/files/delete');
  assert.ok(batchCall, 'POST suppression admin envoye');
  assert.equal(batchCall.options.method, 'POST');
  assert.equal(batchCall.options.credentials, 'same-origin');
  assert.equal(batchCall.options.headers['X-CSRF-Token'], 'csrf-test');
  assert.equal(batchCall.options.headers['Content-Type'], 'application/json');
  assert.equal(batchCall.options.headers.Accept, 'application/json');
  assert.deepEqual(JSON.parse(batchCall.options.body), {
    items: [
      { account: 'tom', name: 'd.png' },
      { account: 'lea', name: 'a.png' },
    ],
  });
  assert.equal(fixture.dialog.hidden, true);
  assert.equal(fixture.actionStatus.textContent, '2 fichiers supprimés.');
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  assert.equal(fixture.statusEl.textContent, '3 fichiers.');
  assert.equal(fixture.sections.lea.ul.children.includes(fixture.sections.lea.items['a.png'].li), false);
  assert.equal(fixture.sections.tom.ul.children.includes(fixture.sections.tom.items['d.png'].li), false);
  assert.equal(
    fixture.doc.activeElement,
    fixture.deleteSelected,
    'lot : focus reste sur Supprimer la selection',
  );

  // Suppression individuelle : Annuler rend le focus au bouton .file-delete.
  clickNode(fixture.sections.lea.items['b.html'].del);
  assert.equal(fixture.dialog.hidden, false);
  assert.ok(fixture.text.textContent.includes('lea/b.html'));
  clickNode(fixture.cancel);
  assert.equal(fixture.dialog.hidden, true);
  assert.equal(
    fixture.doc.activeElement,
    fixture.sections.lea.items['b.html'].del,
    'Annuler rend le focus au declencheur',
  );
  clickNode(fixture.sections.lea.items['b.html'].del);
  assert.equal(fixture.dialog.hidden, false);
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          deleted: [{ account: 'lea', name: 'b.html' }],
          errors: [],
        }),
    });
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.actionStatus.textContent, '1 fichier supprimé.');
  assert.equal(fixture.statusEl.textContent, '2 fichiers.');
  assert.equal(fixture.sections.lea.ul.children.includes(fixture.sections.lea.items['b.html'].li), false);
  assert.equal(
    fixture.doc.activeElement,
    fixture.sections.lea.items['c.pptx'].fileName,
    'focus sur le fichier suivant de la meme section',
  );
  assert.notEqual(
    fixture.doc.activeElement,
    fixture.sections.lea.items['b.html'].del,
    'jamais sur un bouton retire du DOM',
  );

  // Erreur 403 : message, element conserve.
  clickNode(fixture.sections.tom.items['e.html'].del);
  deleteImpl = () =>
    Promise.resolve({
      status: 403,
      ok: false,
      json: () => Promise.resolve({ ok: false, error: 'Accès refusé.' }),
    });
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Suppression impossible. Accès refusé.');
  assert.equal(fixture.dialog.hidden, true);
  assert.equal(fixture.sections.tom.ul.children.includes(fixture.sections.tom.items['e.html'].li), true);
  assert.equal(fixture.statusEl.textContent, '2 fichiers.');

  // Erreur reseau.
  clickNode(fixture.sections.tom.items['e.html'].del);
  deleteImpl = () => Promise.reject(new Error('reseau'));
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Suppression impossible. reseau');
  assert.equal(fixture.sections.tom.ul.children.includes(fixture.sections.tom.items['e.html'].li), true);

  // 401 -> /login.
  windowMock.location.href = '';
  clickNode(fixture.sections.tom.items['e.html'].del);
  deleteImpl = () => Promise.resolve({ status: 401, ok: false, json: () => Promise.resolve(null) });
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(windowMock.location.href, '/login');

  // Compte vide apres suppression de tous ses fichiers : message "Aucun fichier.".
  clickNode(fixture.sections.lea.items['c.pptx'].del);
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          deleted: [{ account: 'lea', name: 'c.pptx' }],
          errors: [],
        }),
    });
  clickNode(fixture.confirm);
  await flushPromises();
  assert.deepEqual(visibleFileNames(fixture.sections.lea.ul), []);
  assert.equal(fixture.sections.lea.emptyNone.hidden, false);
  assert.equal(fixture.sections.lea.emptyFiltered.hidden, true);
  assert.equal(fixture.statusEl.textContent, '1 fichier.');
  assert.equal(
    fixture.doc.activeElement,
    fixture.selectAll,
    'section vide : repli focus sur Tout selectionner',
  );

  clickNode(fixture.sections.tom.items['e.html'].del);
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          deleted: [{ account: 'tom', name: 'e.html' }],
          errors: [],
        }),
    });
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.sections.tom.emptyNone.hidden, false);
  assert.equal(fixture.statusEl.textContent, 'Aucun fichier.');
});

function vmHeaders(map) {
  const lower = {};
  for (const [key, value] of Object.entries(map || {})) {
    lower[String(key).toLowerCase()] = String(value);
  }
  return {
    get(name) {
      const key = String(name).toLowerCase();
      return Object.prototype.hasOwnProperty.call(lower, key) ? lower[key] : null;
    },
  };
}

test('Galerie/Admin 0.25.0 : markup bouton Telecharger la selection et data-download-url', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.writeFileSync(path.join(leaDir, 'photo.png'), 'x');

    const page = await admin.get('/app/files');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-security-policy'), CSP, 'CSP inchangee');
    const downloadBtn =
      '<button type="button" id="gallery-download-selected" class="primary" disabled>Télécharger la sélection</button>';
    const deleteBtn =
      '<button type="button" id="gallery-delete-selected" class="danger" disabled>Supprimer la sélection</button>';
    assert.ok(page.text.includes(downloadBtn));
    assert.ok(page.text.includes(deleteBtn));
    assert.ok(
      page.text.indexOf(downloadBtn) < page.text.indexOf(deleteBtn),
      'bouton telecharger avant supprimer',
    );
    assert.ok(page.text.includes('data-download-url="/api/me/files/download"'));
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(page.text), 'aucun script inline');

    const adminFiles = await admin.get('/admin/files');
    assert.equal(adminFiles.status, 200);
    const adminDownload =
      '<button type="button" id="admin-files-download-selected" class="primary" disabled>Télécharger la sélection</button>';
    const adminDelete =
      '<button type="button" id="admin-files-delete-selected" class="danger" disabled>Supprimer la sélection</button>';
    assert.ok(adminFiles.text.includes(adminDownload));
    assert.ok(adminFiles.text.includes(adminDelete));
    assert.ok(
      adminFiles.text.indexOf(adminDownload) < adminFiles.text.indexOf(adminDelete),
      'bouton telecharger avant supprimer (admin)',
    );
    assert.ok(adminFiles.text.includes('data-download-url="/api/admin/files/download"'));
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(adminFiles.text), 'aucun script inline');

    const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
    assert.ok(!appSource.includes('innerHTML'), 'aucun innerHTML dans app.js');
    assert.match(appSource, /'\/api\/me\/files\/download'/);
    assert.match(appSource, /'\/api\/admin\/files\/download'/);
    assert.match(appSource, /Accept: 'application\/zip, application\/json'/);
  } finally {
    await harness.close();
  }
});

test('Galerie 0.25.0 (VM initGallery) : telechargement de la selection, en-tetes, skipped et erreurs', async () => {
  const fixture = buildGalleryFixture();
  const listFiles = [
    { name: 'a.png', size: 100, modified: '2026-06-06T00:00:00.000Z', type: 'image/png' },
    { name: 'b.html', size: 200, modified: '2026-06-05T00:00:00.000Z', type: 'text/html' },
  ];
  const fetchCalls = [];
  let downloadImpl = null;
  const windowMock = { location: { href: '' } };
  const createdUrls = [];
  const revokedUrls = [];
  const timeouts = [];
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    URL: {
      createObjectURL(blob) {
        const url = 'blob:mock-' + (createdUrls.length + 1);
        createdUrls.push({ url, blob });
        return url;
      },
      revokeObjectURL(url) {
        revokedUrls.push(url);
      },
    },
    setTimeout(fn, ms) {
      timeouts.push({ fn, ms });
      return timeouts.length;
    },
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/me/files') {
        return Promise.resolve({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ files: listFiles }),
        });
      }
      if (url === '/api/me/files/download') return downloadImpl(url, options);
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: (name) => /\.(png|jpe?g|webp|gif)$/i.test(name),
    isRasterFile: () => false,
  });
  vm.runInContext(`${vmAppSource()}\nthis.__gallery = { initGallery };`, context);
  context.__gallery.initGallery();
  await flushPromises();

  assert.equal(fixture.downloadSelected.disabled, true, 'desactive a selection vide');
  fixture.selectAll.checked = true;
  changeNode(fixture.selectAll);
  assert.equal(fixture.downloadSelected.disabled, false, 'active avec selection');

  const blob = { marker: 'zip' };
  downloadImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: vmHeaders({
        'Content-Disposition': 'attachment; filename="atelier-fichiers.zip"',
        'X-Files-Skipped': '0',
      }),
      blob: () => Promise.resolve(blob),
    });
  const before = fetchCalls.length;
  clickNode(fixture.downloadSelected);
  await flushPromises();
  const call = fetchCalls.slice(before).find((c) => c.url === '/api/me/files/download');
  assert.ok(call, 'POST telechargement envoye');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.credentials, 'same-origin');
  assert.equal(call.options.headers['Content-Type'], 'application/json');
  assert.equal(call.options.headers.Accept, 'application/zip, application/json');
  assert.equal(call.options.headers['X-CSRF-Token'], 'csrf-test');
  assert.deepEqual(JSON.parse(call.options.body), { names: ['a.png', 'b.html'] });
  assert.equal(createdUrls.length, 1);
  assert.equal(createdUrls[0].blob, blob);
  const anchor = fixture.doc.lastClicked;
  assert.ok(anchor, 'ancre cliquee');
  assert.equal(anchor.tagName, 'A');
  assert.equal(anchor.href, 'blob:mock-1');
  assert.equal(anchor.download, 'atelier-fichiers.zip');
  assert.equal(anchor.clicked, 1);
  assert.equal(fixture.body.children.includes(anchor), false, 'ancre retiree du DOM');
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 1000);
  timeouts[0].fn();
  assert.deepEqual(revokedUrls, ['blob:mock-1']);
  assert.equal(fixture.actionStatus.textContent, '2 fichiers téléchargés.');
  assert.equal(fixture.errorEl.textContent, '');
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés', 'selection conservee');
  assert.equal(fixture.downloadSelected.disabled, false, 'bouton restaure');

  // Fichier ignore : X-Files-Skipped affiche, nom lu dans Content-Disposition.
  downloadImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: vmHeaders({
        'Content-Disposition': 'attachment; filename="autre.zip"',
        'X-Files-Skipped': '1',
      }),
      blob: () => Promise.resolve(blob),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(fixture.actionStatus.textContent, '1 fichier téléchargé. 1 fichier ignoré.');
  assert.equal(fixture.doc.lastClicked.download, 'autre.zip');

  // Repli sur le nom fixe sans Content-Disposition.
  downloadImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: vmHeaders({}),
      blob: () => Promise.resolve(blob),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(fixture.doc.lastClicked.download, 'atelier-fichiers.zip');

  // Bouton desactive pendant la preparation puis restaure.
  let resolveDownload;
  downloadImpl = () =>
    new Promise((resolve) => {
      resolveDownload = resolve;
    });
  clickNode(fixture.downloadSelected);
  assert.equal(fixture.downloadSelected.disabled, true, 'desactive pendant la preparation');
  resolveDownload({
    status: 200,
    ok: true,
    headers: vmHeaders({}),
    blob: () => Promise.resolve(blob),
  });
  await flushPromises();
  assert.equal(fixture.downloadSelected.disabled, false, 'bouton restaure apres succes');

  // Erreur HTTP : message dans #gallery-error, selection conservee.
  fixture.errorEl.textContent = 'ancien';
  downloadImpl = () =>
    Promise.resolve({
      status: 403,
      ok: false,
      json: () => Promise.resolve({ ok: false, error: 'Accès refusé.' }),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Téléchargement impossible. Accès refusé.');
  assert.equal(fixture.downloadSelected.disabled, false);
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés');

  // Corps non JSON (500 texte) : repli HTTP <status>, aucune SyntaxError.
  downloadImpl = () =>
    Promise.resolve({
      status: 500,
      ok: false,
      headers: vmHeaders({}),
      json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON')),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Téléchargement impossible. HTTP 500');

  // 404 avec fichiers ignores : X-Files-Skipped ajoute au message d'erreur.
  downloadImpl = () =>
    Promise.resolve({
      status: 404,
      ok: false,
      headers: vmHeaders({ 'X-Files-Skipped': '2' }),
      json: () => Promise.resolve({ ok: false, error: 'Fichier introuvable.' }),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(
    fixture.errorEl.textContent,
    'Téléchargement impossible. Fichier introuvable. 2 fichiers ignorés.',
  );

  // 413 avec un fichier ignore (singulier).
  downloadImpl = () =>
    Promise.resolve({
      status: 413,
      ok: false,
      headers: vmHeaders({ 'X-Files-Skipped': '1' }),
      json: () => Promise.resolve({ ok: false, error: 'Sélection trop volumineuse (max 100 Mo).' }),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(
    fixture.errorEl.textContent,
    'Téléchargement impossible. Sélection trop volumineuse (max 100 Mo). 1 fichier ignoré.',
  );

  // Erreur reseau.
  downloadImpl = () => Promise.reject(new Error('reseau'));
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Téléchargement impossible. reseau');

  // 401 -> /login.
  windowMock.location.href = '';
  downloadImpl = () =>
    Promise.resolve({ status: 401, ok: false, json: () => Promise.resolve(null) });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(windowMock.location.href, '/login');
});

test('Admin 0.25.0 (VM initAdminFiles) : telechargement multi-comptes, skipped et erreurs', async () => {
  const fixture = buildAdminFixture();
  const fetchCalls = [];
  let downloadImpl = null;
  const windowMock = { location: { href: '' } };
  const createdUrls = [];
  const revokedUrls = [];
  const timeouts = [];
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    URL: {
      createObjectURL(blob) {
        const url = 'blob:admin-' + (createdUrls.length + 1);
        createdUrls.push({ url, blob });
        return url;
      },
      revokeObjectURL(url) {
        revokedUrls.push(url);
      },
    },
    setTimeout(fn, ms) {
      timeouts.push({ fn, ms });
      return timeouts.length;
    },
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/admin/files/download') return downloadImpl(url, options);
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: () => false,
    isRasterFile: () => false,
  });
  vm.runInContext(`${vmAppSource()}\nthis.__admin = { initAdminFiles };`, context);
  context.__admin.initAdminFiles();
  await flushPromises();

  assert.equal(fixture.downloadSelected.disabled, true, 'desactive a selection vide');
  const boxLea = fixture.sections.lea.items['a.png'].box;
  const boxTom = fixture.sections.tom.items['d.png'].box;
  boxLea.checked = true;
  changeNode(boxLea);
  boxTom.checked = true;
  changeNode(boxTom);
  assert.equal(fixture.downloadSelected.disabled, false, 'active avec selection');
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés');

  const blob = { marker: 'zip-admin' };
  downloadImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: vmHeaders({
        'Content-Disposition': 'attachment; filename="atelier-fichiers-comptes.zip"',
        'X-Files-Skipped': '0',
      }),
      blob: () => Promise.resolve(blob),
    });
  const before = fetchCalls.length;
  clickNode(fixture.downloadSelected);
  await flushPromises();
  const call = fetchCalls.slice(before).find((c) => c.url === '/api/admin/files/download');
  assert.ok(call, 'POST telechargement admin envoye');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.credentials, 'same-origin');
  assert.equal(call.options.headers['Content-Type'], 'application/json');
  assert.equal(call.options.headers.Accept, 'application/zip, application/json');
  assert.equal(call.options.headers['X-CSRF-Token'], 'csrf-test');
  assert.deepEqual(JSON.parse(call.options.body), {
    items: [
      { account: 'tom', name: 'd.png' },
      { account: 'lea', name: 'a.png' },
    ],
  });
  assert.equal(createdUrls.length, 1);
  assert.equal(createdUrls[0].blob, blob);
  const anchor = fixture.doc.lastClicked;
  assert.ok(anchor, 'ancre cliquee');
  assert.equal(anchor.tagName, 'A');
  assert.equal(anchor.href, 'blob:admin-1');
  assert.equal(anchor.download, 'atelier-fichiers-comptes.zip');
  assert.equal(anchor.clicked, 1);
  assert.equal(fixture.body.children.includes(anchor), false, 'ancre retiree du DOM');
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 1000);
  timeouts[0].fn();
  assert.deepEqual(revokedUrls, ['blob:admin-1']);
  assert.equal(fixture.actionStatus.textContent, '2 fichiers téléchargés.');
  assert.equal(fixture.errorEl.textContent, '');
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés', 'selection conservee');
  assert.equal(fixture.downloadSelected.disabled, false, 'bouton restaure');
  assert.equal(boxLea.checked, true, 'case lea conservee');
  assert.equal(boxTom.checked, true, 'case tom conservee');

  // Fichier ignore.
  downloadImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: vmHeaders({ 'X-Files-Skipped': '1' }),
      blob: () => Promise.resolve(blob),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(fixture.actionStatus.textContent, '1 fichier téléchargé. 1 fichier ignoré.');
  assert.equal(fixture.doc.lastClicked.download, 'atelier-fichiers-comptes.zip');

  // Erreur HTTP : message dans #admin-files-error.
  downloadImpl = () =>
    Promise.resolve({
      status: 403,
      ok: false,
      json: () => Promise.resolve({ ok: false, error: 'Accès refusé.' }),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Téléchargement impossible. Accès refusé.');
  assert.equal(fixture.downloadSelected.disabled, false);
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés');

  // Corps non JSON (500 texte) : repli HTTP <status>, aucune SyntaxError.
  downloadImpl = () =>
    Promise.resolve({
      status: 500,
      ok: false,
      headers: vmHeaders({}),
      json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON')),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Téléchargement impossible. HTTP 500');

  // 413 avec fichiers ignores : X-Files-Skipped ajoute au message d'erreur.
  downloadImpl = () =>
    Promise.resolve({
      status: 413,
      ok: false,
      headers: vmHeaders({ 'X-Files-Skipped': '3' }),
      json: () => Promise.resolve({ ok: false, error: 'Sélection trop volumineuse (max 100 Mo).' }),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(
    fixture.errorEl.textContent,
    'Téléchargement impossible. Sélection trop volumineuse (max 100 Mo). 3 fichiers ignorés.',
  );

  // Erreur reseau.
  downloadImpl = () => Promise.reject(new Error('reseau'));
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Téléchargement impossible. reseau');

  // 401 -> /login.
  windowMock.location.href = '';
  downloadImpl = () =>
    Promise.resolve({ status: 401, ok: false, json: () => Promise.resolve(null) });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  assert.equal(windowMock.location.href, '/login');
});

test('Galerie/Admin 0.14.6 (statique) : CSS 44 px, styles preserves, aucune ressource externe', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const cleanCss = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');

  for (const selector of [
    '.gallery-selection',
    '.file-select-label',
    '.file-select',
    '.file-delete',
    '.file.selected',
    '.modal-text',
    '.admin-files-account',
  ]) {
    assert.ok(cleanCss.includes(selector + ' {') || cleanCss.includes(selector + ','), `regle ${selector}`);
  }
  assert.match(cleanCss, /\.gallery-selection\s*\{[^}]*display:\s*flex/);
  assert.match(cleanCss, /\.gallery-selection\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(cleanCss, /\.file-select-label\s*\{[^}]*min-width:\s*40px/);
  assert.match(cleanCss, /\.file-delete\s*\{[^}]*min-width:\s*40px/);
  assert.match(cleanCss, /\.file\.selected\s*\{[^}]*border-color:\s*var\(--accent\)/);
  assert.match(cleanCss, /\.modal-text\s*\{[^}]*white-space:\s*pre-line/);

  // Cibles tactiles 44 px en mobile pour cases et boutons de suppression.
  assertMobileTapTargets(cssText, ['.file-select-label', '.file-delete', '.gallery-selection label']);

  // Aucune couleur de texte de base redefinie par les styles.
  const styleRules = [
    ...cssText.matchAll(/:root[^{}]*\[data-style="(?:flat|3d|glass|paper)"\][^{]*\{([^}]*)\}/g),
  ];
  assert.ok(styleRules.length > 0);
  const styleDeclarations = styleRules.map((match) => match[1]).join('\n');
  assert.ok(
    !/--(?:fg|fg-soft|accent|accent-hover|accent-soft|on-accent|muted|error|error-soft|user-fg|on-danger|on-success)\s*:/.test(
      styleDeclarations,
    ),
    'aucune variable de couleur de texte redefinie par un style',
  );
  assert.ok(!/https?:\/\//.test(cssText), 'aucune ressource externe dans app.css');
  assert.ok(!/@import\b/.test(cssText), 'aucun @import dans app.css');
  assert.ok(!appSource.includes('innerHTML'), 'aucun innerHTML dans app.js');
  assert.ok(
    !/(?:^|[^A-Za-z0-9_$])(?:window\s*\.\s*)?confirm\s*\(/m.test(appSource),
    'aucun appel confirm() dans app.js',
  );
});

// ---------------------------------------------------------------------------
// 42. Suppression multiple de discussions (0.21.0)
// ---------------------------------------------------------------------------

async function deleteThreadsBatch(client, ids, opts = {}) {
  const csrf = opts.csrf === undefined ? await pageCsrf(client) : opts.csrf;
  return client.post('/api/me/threads/delete', {
    json: opts.json !== undefined ? opts.json : { ids },
    csrf: csrf === null ? '' : csrf,
    origin: opts.origin,
    headers: opts.headers,
  });
}

function collectNodesByClass(node, cls, out = []) {
  if (!node) return out;
  const classes = String(node.className || '').split(/\s+/);
  if (classes.includes(cls)) out.push(node);
  (node.children || []).forEach((child) => collectNodesByClass(child, cls, out));
  return out;
}

test('discussions 0.21.0 : POST /api/me/threads/delete (401/403/400/405, lot mixte, busy, persistance, plafond)', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);

    const threadA = (await createThread(lea)).data.thread;
    const threadB = (await createThread(lea)).data.thread;
    const threadTom = (await createThread(tom)).data.thread;
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 2);

    // Sans session : 401.
    const anon = makeClient(harness.baseUrl);
    const anonRes = await anon.post('/api/me/threads/delete', {
      json: { ids: [threadA.id] },
      csrf: 'x',
    });
    assert.equal(anonRes.status, 401);

    // Autres methodes : 405 (route exacte avant /api/me/threads/<id>).
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      const res = await lea.request('/api/me/threads/delete', { method });
      assert.equal(res.status, 405, `methode ${method}`);
    }
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 2);
    assert.equal(
      (await deleteThread(lea, 'zzzzzzzzzzzz')).status,
      404,
      'DELETE /api/me/threads/<id> inchangee',
    );

    // CSRF / Origin refuses : 403, rien supprime.
    const csrfLea = await pageCsrf(lea);
    assert.equal((await deleteThreadsBatch(lea, [threadA.id], { csrf: 'mauvais' })).status, 403);
    assert.equal((await deleteThreadsBatch(lea, [threadA.id], { csrf: '' })).status, 403);
    assert.equal(
      (await deleteThreadsBatch(lea, [threadA.id], { origin: 'https://evil.example' })).status,
      403,
    );
    assert.equal(
      (await lea.post('/api/me/threads/delete', {
        json: { ids: [threadA.id] },
        csrf: csrfLea,
        origin: null,
      })).status,
      403,
    );
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 2);

    // Corps invalides : 400 sans aucune suppression.
    const tooMany = Array.from({ length: 41 }, (_, i) => `threadid${String(i).padStart(4, '0')}`);
    const invalidBodies = [
      { json: {} },
      { json: { ids: 'abcdefgh' } },
      { json: { ids: [] } },
      { json: { ids: tooMany } },
      { json: { ids: [42] } },
      { json: { ids: [null] } },
      { json: { ids: ['court'] } },
      { json: { ids: ['a/b/cdefg'] } },
      { json: { ids: ['../abcdefgh'] } },
      { json: { ids: ['a'.repeat(65)] } },
      { json: { ids: [threadA.id, threadA.id] } },
    ];
    for (const entry of invalidBodies) {
      const res = await deleteThreadsBatch(lea, null, entry);
      assert.equal(res.status, 400, `corps invalide ${JSON.stringify(entry.json)}`);
      assert.equal(res.data?.ok, false, `reponse invalide ${JSON.stringify(entry.json)}`);
      assert.equal(typeof res.data?.error, 'string');
    }
    assert.equal((await deleteThreadsBatch(lea, null, { json: [] })).status, 400);
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 2);
    assert.equal((await tom.get('/api/me/threads')).data.threads.length, 1);

    // Lot mixte : fil occupe (409 unitaire), inconnu, et fil valide.
    harness.fake.messageData = [];
    let releaseWait;
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    assert.equal((await sendThreadMessage(lea, threadA.id, 'Question A')).status, 202);
    const busyRes = await deleteThreadsBatch(lea, [threadA.id, 'zzzzzzzzzzzz', threadB.id]);
    assert.equal(busyRes.status, 200);
    assert.equal(busyRes.data.ok, true);
    assert.deepEqual(busyRes.data.deleted, [threadB.id]);
    assert.equal(busyRes.data.errors.length, 2);
    const busyErr = busyRes.data.errors.find((entry) => entry.id === threadA.id);
    assert.ok(busyErr, 'erreur par entree pour le fil occupe');
    assert.match(busyErr.error, /déjà en cours/);
    const unknownErr = busyRes.data.errors.find((entry) => entry.id === 'zzzzzzzzzzzz');
    assert.ok(unknownErr, 'erreur par entree pour le fil inconnu');
    assert.equal(unknownErr.error, 'Discussion introuvable.');

    assert.ok(
      !harness.fake.requests.some(
        (r) =>
          r.method === 'DELETE' &&
          (String(r.path).startsWith('/api/session/') || String(r.path).startsWith('/api/me/files')),
      ),
      'aucun DELETE OpenCode ni fichier lors du masquage du lot',
    );
    const storedBatch = readAccounts(harness).accounts;
    assert.equal(storedBatch.lea.hiddenThreads.length, 1);
    assert.equal(storedBatch.lea.hiddenThreads[0].id, threadB.id);
    assert.equal(storedBatch.lea.hiddenThreads[0].opencodeSessionId, 'ses_test_2');
    assert.equal(typeof storedBatch.lea.hiddenThreads[0].hiddenAt, 'string');
    const listDuring = await lea.get('/api/me/threads');
    assert.ok(listDuring.data.threads.some((t) => t.id === threadA.id && t.busy === true));
    assert.ok(!listDuring.data.threads.some((t) => t.id === threadB.id));
    assert.equal((await getThreadState(lea, threadB.id)).status, 404, 'fil masque inaccessible');
    assert.equal((await tom.get('/api/me/threads')).data.threads[0].id, threadTom.id);
    const storedMid = readAccounts(harness).accounts;
    assert.ok(!storedMid.lea.threads.some((t) => t.id === threadB.id));
    assert.ok(storedMid.lea.threads.some((t) => t.id === threadA.id));
    assert.equal(storedMid.lea.opencodeSessionId, 'ses_test_1', 'miroir du fil restant');
    assert.deepEqual(storedMid.tom.threads.map((t) => t.id), [threadTom.id]);

    releaseWait();
    harness.fake.waitGate = null;
    await waitForThreadState(lea, threadA.id);

    // Fil libere : masquage par lot, session OpenCode conservee.
    const resA = await deleteThreadsBatch(lea, [threadA.id]);
    assert.equal(resA.status, 200);
    assert.deepEqual(resA.data.deleted, [threadA.id]);
    assert.deepEqual(resA.data.errors, []);
    assert.deepEqual((await lea.get('/api/me/threads')).data.threads, []);
    assert.equal((await getThreadState(lea, threadA.id)).status, 404);
    assert.deepEqual(readAccounts(harness).accounts.lea.threads, []);
    const hiddenAfterA = readAccounts(harness).accounts.lea.hiddenThreads;
    assert.equal(hiddenAfterA.find((t) => t.id === threadA.id).opencodeSessionId, 'ses_test_1');
    assert.ok(
      !harness.fake.requests.some(
        (r) => r.method === 'DELETE' && String(r.path).startsWith('/api/session/'),
      ),
      'aucun DELETE OpenCode apres masquage par lot',
    );
    assert.equal((await tom.get('/api/me/threads')).data.threads.length, 1, 'tom intact');

    // Route unitaire conservee : DELETE /api/me/threads/<id>.
    const single = (await createThread(lea)).data.thread;
    assert.equal((await deleteThread(lea, single.id)).status, 200);
    const hiddenSingle = readAccounts(harness).accounts.lea.hiddenThreads.find(
      (t) => t.id === single.id,
    );
    assert.ok(hiddenSingle, 'fil unitaire masque');
    assert.equal(typeof hiddenSingle.opencodeSessionId, 'string');

    // Plafond : 40 fils visibles, lot de 40 accepte, 41 refuse en 400.
    const ids40 = [];
    for (let i = 0; i < 40; i += 1) {
      const res = await createThread(lea);
      assert.equal(res.status, 201, `creation lot ${i + 1}`);
      ids40.push(res.data.thread.id);
    }
    assert.equal((await lea.get('/api/me/threads')).data.threads.length, 40);
    const all40 = await deleteThreadsBatch(lea, ids40);
    assert.equal(all40.status, 200);
    assert.equal(all40.data.deleted.length, 40);
    assert.deepEqual(all40.data.errors, []);
    assert.deepEqual((await lea.get('/api/me/threads')).data.threads, []);
    assert.deepEqual(readAccounts(harness).accounts.lea.threads, []);
    const hiddenAll = readAccounts(harness).accounts.lea.hiddenThreads;
    for (const id of ids40) assert.ok(hiddenAll.some((t) => t.id === id), `masque ${id}`);
    // Les sessions OpenCode ne sont jamais supprimees par le masquage.
    assert.equal(
      harness.fake.requests.filter(
        (r) => r.method === 'DELETE' && String(r.path).startsWith('/api/session/'),
      ).length,
      0,
      'aucune requete DELETE OpenCode sur toute la suppression de discussions',
    );

    // Journal : evenement thread_delete, jamais d id OpenCode.
    const log = readLog(harness);
    assert.ok(log.includes('"event":"thread_delete"'));
    assert.ok(!/ses_test_/.test(log), 'auth.log sans id de session OpenCode');
  } finally {
    await harness.close();
  }
});

test('discussions 0.21.0 : markup cases et barre de selection dans /app, CSS 44 px et JS', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    harness.fake.messageData = [];

    const first = (await createThread(lea)).data.thread;
    const second = (await createThread(lea)).data.thread;
    const hostile = '  <b>titre</b> & "guillemets"  ';
    assert.equal((await sendThreadMessage(lea, first.id, hostile)).status, 202);
    await waitForThreadState(lea, first.id);

    const app = await lea.get(`/app?thread=${encodeURIComponent(first.id)}`);
    assert.equal(app.status, 200);

    // Barre de selection au-dessus de la liste.
    const selectionIdx = app.text.indexOf('<div id="threads-selection" class="threads-selection">');
    const listIdx = app.text.indexOf('<ul id="threads-list"');
    assert.ok(selectionIdx > 0 && listIdx > selectionIdx, 'barre avant #threads-list');
    assert.match(
      app.text,
      /<button type="button" id="threads-select-all" class="ghost">Tout sélectionner<\/button>/,
    );
    assert.match(
      app.text,
      /<span id="threads-selected-count" class="selection-count" aria-live="polite">0 sélectionné<\/span>/,
    );
    assert.match(
      app.text,
      /<button type="button" id="threads-delete-selected" class="danger" disabled>Supprimer la sélection<\/button>/,
    );
    assert.match(app.text, /<span id="threads-action-status" class="status" role="status"><\/span>/);

    // Une case par fil, dans un label, avec aria-label echappe.
    const boxes = [...app.text.matchAll(/<input type="checkbox" class="thread-select" data-thread-id="([^"]+)" aria-label="Sélectionner ([^"]*)">/g)];
    assert.equal(boxes.length, 2, 'deux cases .thread-select');
    assert.deepEqual(
      boxes.map((m) => m[1]).sort(),
      [first.id, second.id].sort(),
    );
    const escaped = boxes.find((m) => m[1] === first.id);
    assert.equal(escaped[2], '&lt;b&gt;titre&lt;/b&gt; &amp; &quot;guillemets&quot;');
    assert.ok(
      app.text.includes(
        `<label class="thread-select-label" title="Sélectionner &lt;b&gt;titre&lt;/b&gt; &amp; &quot;guillemets&quot;"><input type="checkbox" class="thread-select" data-thread-id="${first.id}" aria-label="Sélectionner &lt;b&gt;titre&lt;/b&gt; &amp; &quot;guillemets&quot;"></label>`,
      ),
    );
    assert.ok(
      app.text.includes(
        `<label class="thread-select-label" title="Sélectionner Nouvelle discussion"><input type="checkbox" class="thread-select" data-thread-id="${second.id}" aria-label="Sélectionner Nouvelle discussion"></label>`,
      ),
    );
    assert.ok(app.text.includes('<p id="threads-error" class="error" role="alert"></p>'));
    assert.ok(app.text.includes('<h3 id="confirm-title">Supprimer cette discussion ?</h3>'));
    assert.ok(!app.text.includes('<b>titre</b>'), 'titre hostile echappe');

    // Client : selection, modale et route batch.
    const appJs = await lea.get('/static/app.js');
    assert.equal(appJs.status, 200);
    assert.ok(appJs.text.includes("requestJson('/api/me/threads/delete'"), 'route batch appelee');
    assert.ok(appJs.text.includes("'X-CSRF-Token': csrf"));
    assert.ok(appJs.text.includes("credentials: 'same-origin'"));
    assert.ok(appJs.text.includes("'threads-select-all'"));
    assert.ok(appJs.text.includes("'threads-delete-selected'"));
    assert.ok(appJs.text.includes("'threads-selected-count'"));
    assert.ok(appJs.text.includes("'Sélectionner ' + title"));
    assert.ok(appJs.text.includes("'Tout désélectionner'"));
    assert.ok(!appJs.text.includes('innerHTML'), 'aucun innerHTML dans app.js');
    assert.ok(
      !/(?:^|[^A-Za-z0-9_$])(?:window\s*\.\s*)?confirm\s*\(/m.test(appJs.text),
      'aucun confirm() dans app.js',
    );

    const css = await lea.get('/static/app.css');
    assert.equal(css.status, 200);
    for (const selector of ['.threads-selection', '.thread-select-label', '.thread-select']) {
      assert.ok(css.text.includes(selector + ' {'), `regle ${selector}`);
    }
    assert.match(css.text, /\.threads-selection\s*\{[^}]*display:\s*flex/);
    assert.match(css.text, /\.threads-selection\s*\{[^}]*flex-wrap:\s*wrap/);
    assert.match(css.text, /\.thread-select-label\s*\{[^}]*min-width:\s*40px/);
    assert.match(css.text, /\.thread-select:disabled\s*\{[^}]*opacity/);
    assertMobileTapTargets(css.text, [
      '.thread-select-label',
      '.threads-selection button',
      '.thread-open',
      '.thread-action',
    ]);
    assert.ok(!/https?:\/\//.test(css.text), 'aucune ressource externe dans app.css');
    assert.ok(!/@import\b/.test(css.text), 'aucun @import dans app.css');
  } finally {
    await harness.close();
  }
});

function buildChatFixture(initialThreads) {
  const documentMock = {};
  const byId = {};
  const docListeners = {};
  const winListeners = {};

  function makeClassList(node) {
    function tokens() {
      return String(node.className || '')
        .split(/\s+/)
        .filter(Boolean);
    }
    function write(list) {
      node.className = list.join(' ');
    }
    return {
      add(name) {
        const list = tokens();
        if (list.indexOf(name) === -1) list.push(name);
        write(list);
      },
      remove(name) {
        write(tokens().filter((item) => item !== name));
      },
      toggle(name, force) {
        const list = tokens();
        const has = list.indexOf(name) !== -1;
        const want = force === undefined ? !has : Boolean(force);
        if (want && !has) list.push(name);
        if (!want && has) list.splice(list.indexOf(name), 1);
        write(list);
        return want;
      },
      contains(name) {
        return tokens().indexOf(name) !== -1;
      },
    };
  }

  function makeNode(tag, id) {
    const node = {
      tagName: String(tag || '').toUpperCase(),
      id: id || '',
      className: '',
      textContent: '',
      children: [],
      parentNode: null,
      attributes: {},
      listeners: {},
      hidden: false,
      disabled: false,
      checked: false,
      indeterminate: false,
      value: '',
      href: '',
      type: '',
      style: {},
      focused: false,
      scrollHeight: 0,
      scrollTop: 0,
      clientHeight: 0,
      offsetHeight: 0,
      setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'id') this.id = String(value);
        if (name === 'class') this.className = String(value);
        if (name === 'href') this.href = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
          ? this.attributes[name]
          : null;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) {
          const idx = child.parentNode.children.indexOf(child);
          if (idx !== -1) child.parentNode.children.splice(idx, 1);
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!child) return child;
        if (child.parentNode) {
          const idx = child.parentNode.children.indexOf(child);
          if (idx !== -1) child.parentNode.children.splice(idx, 1);
        }
        child.parentNode = this;
        const at = this.children.indexOf(ref);
        if (at === -1) this.children.push(child);
        else this.children.splice(at, 0, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) {
          this.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      replaceChildren() {
        this.children.forEach((child) => {
          child.parentNode = null;
        });
        this.children = [];
        for (let i = 0; i < arguments.length; i += 1) this.appendChild(arguments[i]);
      },
      contains(other) {
        if (!other) return false;
        if (other === this) return true;
        return this.children.some((child) => child.contains(other));
      },
      addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
      },
      focus() {
        if (this.disabled) return;
        this.focused = true;
        documentMock.activeElement = this;
      },
      querySelector(selector) {
        if (selector === 'button[type="submit"]' && this.__submitBtn) return this.__submitBtn;
        if (selector === '.msg' || selector === '.msg-draft' || selector === 'code') return null;
        return null;
      },
      querySelectorAll(selector) {
        const selectors = selector.split(',').map((s) => s.trim());
        const out = [];
        const matches = (n) =>
          selectors.some((sel) => {
            if (sel === 'button:not([disabled])') return n.tagName === 'BUTTON' && n.disabled !== true;
            if (sel === '[href]') {
              return Boolean(n.href) || Object.prototype.hasOwnProperty.call(n.attributes, 'href');
            }
            if (sel === 'input:not([disabled])') return n.tagName === 'INPUT' && n.disabled !== true;
            if (sel === 'select:not([disabled])') return n.tagName === 'SELECT' && n.disabled !== true;
            if (sel === 'textarea:not([disabled])') {
              return n.tagName === 'TEXTAREA' && n.disabled !== true;
            }
            if (sel === '[tabindex]:not([tabindex="-1"])') {
              return Boolean(n.attributes.tabindex) && n.attributes.tabindex !== '-1';
            }
            return false;
          });
        const walk = (n) => {
          n.children.forEach((child) => {
            if (matches(child)) out.push(child);
            walk(child);
          });
        };
        walk(this);
        return out;
      },
      closest() {
        return null;
      },
    };
    node.classList = makeClassList(node);
    if (id) byId[id] = node;
    return node;
  }

  const el = (tag, opts = {}) => {
    const node = makeNode(tag, opts.id);
    if (opts.className) node.className = opts.className;
    if (opts.text !== undefined) node.textContent = String(opts.text);
    if (opts.attrs) {
      for (const [key, value] of Object.entries(opts.attrs)) node.setAttribute(key, value);
    }
    if (opts.hidden) node.hidden = true;
    if (opts.disabled) node.disabled = true;
    if (opts.parent) opts.parent.appendChild(node);
    return node;
  };

  const body = el('body');
  const chat = el('div', {
    id: 'chat',
    className: 'chat-shell',
    attrs: {
      'data-csrf': 'csrf-test',
      'data-threads-url': '/api/me/threads',
      'data-thread-id': initialThreads[0] ? initialThreads[0].id : '',
    },
    parent: body,
  });
  const threadsPanel = el('aside', { id: 'threads-panel', className: 'sidebar', parent: chat });
  const chatMain = el('div', { className: 'chat-main', parent: chat });
  chat.querySelector = (selector) => (selector === '.chat-main' ? chatMain : null);

  const newThreadBtn = el('button', { id: 'new-thread', text: 'Nouvelle discussion', parent: threadsPanel });
  const threadsStatusEl = el('p', { id: 'threads-status', parent: threadsPanel });
  const threadsErrorEl = el('p', {
    id: 'threads-error',
    attrs: { role: 'alert' },
    parent: threadsPanel,
  });
  const threadsSelectAllBtn = el('button', {
    id: 'threads-select-all',
    text: 'Tout sélectionner',
    parent: threadsPanel,
  });
  const threadsSelectedCountEl = el('span', {
    id: 'threads-selected-count',
    text: '0 sélectionné',
    attrs: { 'aria-live': 'polite' },
    parent: threadsPanel,
  });
  const threadsDeleteSelectedBtn = el('button', {
    id: 'threads-delete-selected',
    disabled: true,
    parent: threadsPanel,
  });
  const threadsActionStatusEl = el('span', {
    id: 'threads-action-status',
    parent: threadsPanel,
  });
  const threadsListEl = el('ul', { id: 'threads-list', className: 'threads-list', parent: threadsPanel });
  const drawerClose = el('button', { id: 'drawer-close', parent: threadsPanel });
  const drawerToggle = el('button', { id: 'drawer-toggle', parent: chatMain });
  const drawerBackdrop = el('div', { id: 'drawer-backdrop', hidden: true, parent: chat });

  const messagesEl = el('div', { id: 'messages', parent: chatMain });
  const statusEl = el('span', { id: 'status', parent: chatMain });
  const errorEl = el('p', { id: 'error', parent: chatMain });
  const typingEl = el('div', { id: 'typing', hidden: true, parent: chatMain });
  const typingLabelEl = el('span', { id: 'typing-label', parent: typingEl });
  const announcerEl = el('div', { id: 'live-announcer', parent: chatMain });
  const threadTitleEl = el('h2', { id: 'thread-title', parent: chatMain });
  const renameBtn = el('button', { id: 'rename-thread', parent: chatMain });
  const refreshBtn = el('button', { id: 'refresh-btn', parent: chatMain });
  const scrollBottomBtn = el('button', { id: 'scroll-bottom', hidden: true, parent: chatMain });
  const titleWrap = el('div', { className: 'chat-title-wrap', parent: chatMain });
  const attachLabel = el('label', { className: 'attach-label', parent: chatMain });

  const form = el('form', { id: 'chat-form', parent: chatMain });
  const input = el('textarea', { id: 'text', parent: form });
  const submitBtn = el('button', { parent: form });
  submitBtn.type = 'submit';
  form.__submitBtn = submitBtn;
  const attachInput = el('input', { id: 'attach-input', parent: form });
  const attachListEl = el('ul', { id: 'attach-list', parent: form });

  const renameForm = el('form', { id: 'rename-form', hidden: true, parent: chatMain });
  const renameInput = el('input', { id: 'rename-input', parent: renameForm });
  const renameCancel = el('button', { id: 'rename-cancel', parent: renameForm });

  const toastsEl = el('div', { id: 'toasts', parent: body });
  const meta = el('meta', { attrs: { name: 'csrf-token', content: 'csrf-test' } });
  const bar = el('header', { className: 'bar', parent: body });
  const confirmDialog = el('div', { id: 'confirm-dialog', hidden: true, parent: body });
  const confirmTitle = el('h3', {
    id: 'confirm-title',
    text: 'Supprimer cette discussion ?',
    parent: confirmDialog,
  });
  const confirmText = el('p', { id: 'confirm-text', parent: confirmDialog });
  const confirmOk = el('button', { id: 'confirm-ok', parent: confirmDialog });
  const confirmCancel = el('button', { id: 'confirm-cancel', parent: confirmDialog });
  const confirmBackdrop = el('div', { attrs: { 'data-confirm-cancel': '' }, parent: confirmDialog });

  documentMock.body = body;
  documentMock.activeElement = body;
  documentMock.title = '';
  documentMock.getElementById = (id) => byId[id] || null;
  documentMock.createElement = (tag) => makeNode(tag);
  documentMock.createElementNS = (ns, tag) => makeNode(tag);
  documentMock.addEventListener = (type, fn) => {
    if (!docListeners[type]) docListeners[type] = [];
    docListeners[type].push(fn);
  };
  documentMock.querySelector = (selector) => {
    if (selector === 'meta[name="csrf-token"]') return meta;
    if (selector === '.attach-label') return attachLabel;
    if (selector === '.chat-title-wrap') return titleWrap;
    if (selector === '.bar') return bar;
    return null;
  };

  const windowMock = {
    location: { href: '', pathname: '/app', search: '', hash: '' },
    history: {
      lastUrl: '',
      replaceState(state, title, url) {
        this.lastUrl = url;
        const hashIdx = url.indexOf('#');
        windowMock.location.hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
        const searchIdx = url.indexOf('?');
        windowMock.location.search =
          searchIdx >= 0 ? url.slice(searchIdx, hashIdx >= 0 ? hashIdx : url.length) : '';
      },
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    addEventListener(type, fn) {
      if (!winListeners[type]) winListeners[type] = [];
      winListeners[type].push(fn);
    },
    matchMedia() {
      return { matches: false, addEventListener() {}, addListener() {} };
    },
  };

  const fetchCalls = [];
  let currentThreads = initialThreads.map((thread) => ({ ...thread }));
  const jsonResponse = (data, status = 200) =>
    Promise.resolve({
      status,
      ok: status >= 200 && status < 300,
      json: () => Promise.resolve(data),
    });

  function clickNode(node, extra = {}) {
    const event = Object.assign(
      {
        target: node,
        preventDefault() {},
        stopPropagation() {},
      },
      extra,
    );
    (node.listeners.click || []).forEach((fn) => fn(event));
    return event;
  }

  function changeNode(node) {
    (node.listeners.change || []).forEach((fn) => fn({ target: node }));
  }

  function fireKeydown(key, extra = {}) {
    const event = Object.assign(
      {
        key,
        shiftKey: false,
        target: nodeOfActive(),
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      },
      extra,
    );
    (docListeners.keydown || []).forEach((fn) => fn(event));
    return event;
  }

  function nodeOfActive() {
    return documentMock.activeElement || body;
  }

  return {
    documentMock,
    windowMock,
    body,
    chatMain,
    threadsPanel,
    bar,
    confirmDialog,
    confirmTitle,
    confirmText,
    confirmOk,
    confirmCancel,
    confirmBackdrop,
    threadsListEl,
    threadsSelectAllBtn,
    threadsSelectedCountEl,
    threadsDeleteSelectedBtn,
    threadsActionStatusEl,
    threadsErrorEl,
    threadsStatusEl,
    newThreadBtn,
    messagesEl,
    statusEl,
    fetchCalls,
    clickNode,
    changeNode,
    fireKeydown,
    jsonResponse,
    get currentThreads() {
      return currentThreads;
    },
    set currentThreads(value) {
      currentThreads = value;
    },
  };
}

function vmChatSource() {
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const start = appSource.indexOf('function focusableElements(');
  const end = appSource.indexOf('\n  initLayoutMetrics();', start);
  assert.ok(start > 0 && end > start, 'helpers, initGallery, initAdminFiles et initChat extractibles');
  return appSource.slice(start, end);
}

test('discussions 0.21.0 (VM initChat) : selection, re-rendu, busy, modale, lot, erreurs et focus', async () => {
  const initialThreads = [
    { id: 'thread-one', title: 'Alpha', createdAt: '2026-12-24T10:00:00.000Z', lastAt: '2026-12-24T10:00:00.000Z', busy: false },
    { id: 'thread-two', title: 'Beta', createdAt: '2026-12-24T10:01:00.000Z', lastAt: '2026-12-24T10:01:00.000Z', busy: false },
    { id: 'thread-three', title: 'Gamma', createdAt: '2026-12-24T10:02:00.000Z', lastAt: '2026-12-24T10:02:00.000Z', busy: true },
    { id: 'thread-four', title: 'Delta', createdAt: '2026-12-24T10:03:00.000Z', lastAt: '2026-12-24T10:03:00.000Z', busy: false },
  ];
  const fixture = buildChatFixture(initialThreads);
  let deleteImpl = () => Promise.reject(new Error('suppression non configuree'));
  function fetchMock(url, options = {}) {
    fixture.fetchCalls.push({ url, options });
    if (url === '/api/me/threads' && (!options.method || options.method === 'GET')) {
      return fixture.jsonResponse({
        ok: true,
        threads: fixture.currentThreads.map((thread) => ({ ...thread })),
      });
    }
    const stateMatch = /^\/api\/me\/threads\/([^/]+)\/state$/.exec(url);
    if (stateMatch) {
      const id = decodeURIComponent(stateMatch[1]);
      const thread = fixture.currentThreads.find((item) => item.id === id);
      return fixture.jsonResponse({
        ok: true,
        threadId: id,
        title: thread ? thread.title : 'Nouvelle discussion',
        busy: Boolean(thread && thread.busy),
        accountBusy: false,
        messages: [],
        lastError: null,
        recovering: false,
        historyUnavailable: false,
        activity: null,
        draft: null,
      });
    }
    if (url === '/api/me/threads/delete') return deleteImpl(url, options);
    return Promise.reject(new Error('fetch inattendu: ' + url));
  }
  const context = vm.createContext({
    document: fixture.documentMock,
    window: fixture.windowMock,
    URLSearchParams: globalThis.URLSearchParams,
    fetch: fetchMock,
    formatDate: () => 'date',
    formatTime: () => '12:00',
    svgIcon: () => fixture.documentMock.createElement('svg'),
  });

  vm.runInContext(`${vmChatSource()}\nthis.__initChat = initChat;`, context);
  context.__initChat();
  await flushPromises();
  await flushPromises();

  const { threadsListEl, threadsSelectAllBtn, threadsSelectedCountEl, threadsDeleteSelectedBtn } = fixture;
  const boxFor = (id) =>
    collectNodesByClass(threadsListEl, 'thread-select').find(
      (box) => box.getAttribute('data-thread-id') === id,
    );
  const itemFor = (id) =>
    collectNodesByClass(threadsListEl, 'thread-item').find(
      (li) => li.getAttribute('data-thread-id') === id,
    );

  // Cases dans un label, etat busy desactive.
  assert.equal(
    collectNodesByClass(threadsListEl, 'thread-item').length,
    4,
    `liste vide ? error=${fixture.threadsErrorEl.textContent} status=${fixture.statusEl.textContent} children=${threadsListEl.children.length} fetch=${fixture.fetchCalls.map((c) => c.url).join(',')}`,
  );
  assert.equal(collectNodesByClass(threadsListEl, 'thread-select-label').length, 4);
  assert.equal(collectNodesByClass(threadsListEl, 'thread-select').length, 4);
  assert.equal(boxFor('thread-one').getAttribute('aria-label'), 'Sélectionner Alpha');
  assert.equal(boxFor('thread-three').disabled, true, 'fil occupe non selectionnable');
  assert.equal(boxFor('thread-one').disabled, false);
  assert.equal(threadsSelectedCountEl.textContent, '0 sélectionné');
  assert.equal(threadsDeleteSelectedBtn.disabled, true);
  assert.equal(threadsSelectAllBtn.textContent, 'Tout sélectionner');

  // Tout selectionner ignore le fil occupe.
  fixture.clickNode(threadsSelectAllBtn);
  assert.equal(boxFor('thread-one').checked, true);
  assert.equal(boxFor('thread-two').checked, true);
  assert.equal(boxFor('thread-four').checked, true);
  assert.equal(boxFor('thread-three').checked, false);
  assert.equal(threadsSelectedCountEl.textContent, '3 sélectionnés');
  assert.equal(threadsDeleteSelectedBtn.disabled, false);
  assert.equal(threadsSelectAllBtn.textContent, 'Tout désélectionner');
  fixture.clickNode(threadsSelectAllBtn);
  assert.equal(threadsSelectedCountEl.textContent, '0 sélectionné');
  assert.equal(threadsDeleteSelectedBtn.disabled, true);
  assert.equal(threadsSelectAllBtn.textContent, 'Tout sélectionner');

  // Selection individuelle.
  const boxOne = boxFor('thread-one');
  const boxTwo = boxFor('thread-two');
  boxOne.checked = true;
  fixture.changeNode(boxOne);
  boxTwo.checked = true;
  fixture.changeNode(boxTwo);
  assert.equal(threadsSelectedCountEl.textContent, '2 sélectionnés');
  assert.equal(threadsDeleteSelectedBtn.disabled, false);

  // Re-rendu (clic sur un fil) : la selection survit.
  const openTwo = collectNodesByClass(itemFor('thread-two'), 'thread-open')[0];
  fixture.clickNode(openTwo);
  await flushPromises();
  assert.equal(itemFor('thread-two').classList.contains('active'), true);
  assert.equal(boxFor('thread-one').checked, true, 'selection conservee apres re-rendu');
  assert.equal(boxFor('thread-two').checked, true);
  assert.equal(boxFor('thread-four').checked, false);
  assert.equal(threadsSelectedCountEl.textContent, '2 sélectionnés');

  // Modale de confirmation : texte, focus Annuler, inert, Echap, backdrop.
  fixture.documentMock.activeElement = threadsDeleteSelectedBtn;
  fixture.clickNode(threadsDeleteSelectedBtn);
  assert.equal(fixture.confirmDialog.hidden, false);
  assert.equal(fixture.confirmTitle.textContent, 'Supprimer 2 discussions ?');
  assert.equal(
    fixture.confirmText.textContent,
    'Supprimer 2 discussions ? Elle n\'apparaîtra plus dans vos discussions. (Alpha, Beta)',
  );
  assert.equal(fixture.documentMock.activeElement, fixture.confirmCancel, 'focus initial Annuler');
  assert.equal(fixture.body.classList.contains('modal-open'), true);
  assert.equal(fixture.chatMain.getAttribute('inert'), '');
  assert.equal(fixture.threadsPanel.getAttribute('inert'), '');
  assert.equal(fixture.bar.getAttribute('inert'), '');
  assert.equal(fixture.confirmDialog.getAttribute('inert'), null);
  const esc = fixture.fireKeydown('Escape');
  assert.equal(fixture.confirmDialog.hidden, true, 'Echap ferme la modale');
  assert.equal(fixture.body.classList.contains('modal-open'), false);
  assert.equal(fixture.chatMain.getAttribute('inert'), null);
  assert.equal(fixture.threadsPanel.getAttribute('inert'), null);
  assert.equal(fixture.bar.getAttribute('inert'), null);
  assert.equal(fixture.documentMock.activeElement, threadsDeleteSelectedBtn, 'focus rendu');
  fixture.clickNode(threadsDeleteSelectedBtn);
  assert.equal(fixture.confirmDialog.hidden, false);
  fixture.clickNode(fixture.confirmDialog, { target: fixture.confirmBackdrop });
  assert.equal(fixture.confirmDialog.hidden, true, 'backdrop ferme la modale');
  assert.equal(fixture.documentMock.activeElement, threadsDeleteSelectedBtn);

  // Confirmation du lot : requete, retrait local, fil actif supprime, focus.
  fixture.clickNode(threadsDeleteSelectedBtn);
  deleteImpl = (url, options) => {
    const bodyData = JSON.parse(options.body);
    assert.deepEqual(bodyData, { ids: ['thread-one', 'thread-two'] });
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.headers['X-CSRF-Token'], 'csrf-test');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.equal(options.headers.Accept, 'application/json');
    fixture.currentThreads = fixture.currentThreads.filter(
      (thread) => thread.id !== 'thread-one' && thread.id !== 'thread-two',
    );
    return fixture.jsonResponse({ ok: true, deleted: ['thread-one', 'thread-two'], errors: [] });
  };
  fixture.clickNode(fixture.confirmOk);
  await flushPromises();
  await flushPromises();
  const deleteCalls = fixture.fetchCalls.filter((call) => call.url === '/api/me/threads/delete');
  assert.ok(deleteCalls.length >= 1, 'POST /api/me/threads/delete envoye');
  assert.equal(fixture.threadsActionStatusEl.textContent, '2 discussions supprimées.');
  assert.equal(fixture.threadsErrorEl.textContent, '');
  assert.equal(collectNodesByClass(threadsListEl, 'thread-item').length, 2);
  assert.equal(collectNodesByClass(threadsListEl, 'thread-empty').length, 0);
  assert.equal(boxFor('thread-one'), undefined);
  assert.equal(boxFor('thread-two'), undefined);
  assert.equal(threadsSelectedCountEl.textContent, '0 sélectionné');
  assert.equal(threadsDeleteSelectedBtn.disabled, true);
  assert.equal(threadsSelectAllBtn.disabled, false);
  assert.equal(threadsSelectAllBtn.textContent, 'Tout sélectionner');
  assert.match(fixture.windowMock.history.lastUrl, /#thread=thread-three$/, 'URL sur un fil vivant');
  assert.ok(!fixture.windowMock.history.lastUrl.includes('thread-two'), 'aucun fil mort dans URL');
  assert.equal(fixture.documentMock.activeElement, threadsSelectAllBtn, 'focus apres suppression');

  // Lot mixte : erreur par entree affichee en role=alert, selection conservee.
  fixture.clickNode(threadsSelectAllBtn);
  assert.equal(threadsSelectedCountEl.textContent, '1 sélectionné');
  deleteImpl = () =>
    fixture.jsonResponse({
      ok: true,
      deleted: [],
      errors: [
        { id: 'thread-four', error: 'Une réponse est déjà en cours dans cette discussion.' },
      ],
    });
  fixture.documentMock.activeElement = threadsDeleteSelectedBtn;
  fixture.clickNode(threadsDeleteSelectedBtn);
  assert.equal(fixture.confirmTitle.textContent, 'Supprimer cette discussion ?');
  assert.equal(
    fixture.confirmText.textContent,
    'Supprimer 1 discussion ? Elle n\'apparaîtra plus dans vos discussions. (Delta)',
  );
  fixture.clickNode(fixture.confirmOk);
  await flushPromises();
  await flushPromises();
  assert.equal(
    fixture.threadsActionStatusEl.textContent,
    '0 discussion supprimée. 1 erreur.',
  );
  assert.equal(
    fixture.threadsErrorEl.textContent,
    'Delta : Une réponse est déjà en cours dans cette discussion.',
  );
  assert.equal(fixture.threadsErrorEl.getAttribute('role'), 'alert', 'canal erreur role=alert');
  assert.equal(threadsSelectedCountEl.textContent, '1 sélectionné');
  assert.equal(threadsDeleteSelectedBtn.disabled, false);
  assert.equal(boxFor('thread-four').checked, true);

  // Erreur HTTP : message dans #threads-error, selection conservee.
  deleteImpl = () =>
    Promise.resolve({
      status: 403,
      ok: false,
      json: () => Promise.resolve({ ok: false, error: 'Jeton CSRF invalide.' }),
    });
  fixture.clickNode(threadsDeleteSelectedBtn);
  fixture.clickNode(fixture.confirmOk);
  await flushPromises();
  await flushPromises();
  assert.equal(
    fixture.threadsErrorEl.textContent,
    'Suppression impossible. Jeton CSRF invalide.',
  );
  assert.equal(threadsSelectedCountEl.textContent, '1 sélectionné');
  assert.equal(threadsDeleteSelectedBtn.disabled, false);

  // Dernier fil supprime : etat vide, URL nettoyee, focus repli.
  deleteImpl = () => {
    fixture.currentThreads = [];
    return fixture.jsonResponse({ ok: true, deleted: ['thread-four'], errors: [] });
  };
  fixture.clickNode(threadsDeleteSelectedBtn);
  fixture.clickNode(fixture.confirmOk);
  await flushPromises();
  await flushPromises();
  await flushPromises();
  assert.equal(fixture.threadsActionStatusEl.textContent, '1 discussion supprimée.');
  assert.equal(collectNodesByClass(threadsListEl, 'thread-empty').length, 1);
  assert.equal(threadsListEl.children[0].textContent, 'Aucune discussion.');
  assert.equal(threadsSelectedCountEl.textContent, '0 sélectionné');
  assert.equal(threadsDeleteSelectedBtn.disabled, true);
  assert.ok(!fixture.windowMock.history.lastUrl.includes('#thread='), 'URL sans fil mort');
  assert.equal(fixture.documentMock.activeElement, fixture.newThreadBtn, 'focus repli');

  // 401 : redirection /login.
  fixture.currentThreads = [{ id: 'thread-five', title: 'Epsilon', createdAt: '', lastAt: '', busy: false }];
  // Re-synchronise la liste par un nouveau rendu: on relance un clic sur le bouton
  // de selection apres avoir force refresh via un hashchange? Plus simple : on
  // verifie directement la branche 401 sur une nouvelle instance legere.
  const fixture2 = buildChatFixture([
    { id: 'thread-one', title: 'Alpha', createdAt: '2026-12-24T10:00:00.000Z', lastAt: '2026-12-24T10:00:00.000Z', busy: false },
  ]);
  const context2 = vm.createContext({
    document: fixture2.documentMock,
    window: fixture2.windowMock,
    URLSearchParams: globalThis.URLSearchParams,
    fetch: (url, options = {}) => {
      fixture2.fetchCalls.push({ url, options });
      if (url === '/api/me/threads') {
        return fixture2.jsonResponse({ ok: true, threads: fixture2.currentThreads.map((t) => ({ ...t })) });
      }
      const stateMatch = /^\/api\/me\/threads\/([^/]+)\/state$/.exec(url);
      if (stateMatch) {
        return fixture2.jsonResponse({
          ok: true,
          threadId: decodeURIComponent(stateMatch[1]),
          title: 'Alpha',
          busy: false,
          accountBusy: false,
          messages: [],
          lastError: null,
          recovering: false,
          historyUnavailable: false,
          activity: null,
          draft: null,
        });
      }
      if (url === '/api/me/threads/delete') {
        return Promise.resolve({
          status: 401,
          ok: false,
          json: () => Promise.resolve({ ok: false, error: 'session' }),
        });
      }
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatDate: () => 'date',
    formatTime: () => '12:00',
    svgIcon: () => fixture2.documentMock.createElement('svg'),
  });
  vm.runInContext(`${vmChatSource()}\nthis.__initChat = initChat;`, context2);
  context2.__initChat();
  await flushPromises();
  await flushPromises();
  fixture2.clickNode(fixture2.threadsSelectAllBtn);
  assert.equal(fixture2.threadsSelectedCountEl.textContent, '1 sélectionné');
  fixture2.clickNode(fixture2.threadsDeleteSelectedBtn);
  fixture2.clickNode(fixture2.confirmOk);
  await flushPromises();
  await flushPromises();
  assert.equal(fixture2.windowMock.location.href, '/login', '401 redirige vers /login');
});

test('discussions 0.21.0 : echec de sauvegarde du lot ne supprime aucune session OpenCode', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;
    assert.deepEqual(
      readAccounts(harness).accounts.lea.threads.map((t) => t.id),
      [thread.id],
    );

    const originalRenameSync = fs.renameSync;
    let failAccountsWrite = true;
    fs.renameSync = function (src, dst) {
      if (failAccountsWrite && String(dst).endsWith('accounts.json')) {
        failAccountsWrite = false;
        throw new Error('disque plein');
      }
      return originalRenameSync.call(fs, src, dst);
    };
    let failed;
    try {
      failed = await deleteThreadsBatch(lea, [thread.id]);
    } finally {
      fs.renameSync = originalRenameSync;
    }
    assert.equal(failed.status, 500);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(
      harness.fake.requests.filter(
        (r) => r.method === 'DELETE' && r.path.startsWith('/api/session/'),
      ).length,
      0,
      'aucune session OpenCode supprimee si la sauvegarde echoue',
    );
    assert.deepEqual(
      readAccounts(harness).accounts.lea.threads.map((t) => t.id),
      [thread.id],
      'accounts.json conserve le fil apres echec de sauvegarde',
    );
    assert.equal(
      readAccounts(harness).accounts.lea.hiddenThreads,
      undefined,
      'aucun hiddenThreads persiste apres echec de sauvegarde',
    );
    assert.equal(
      readAccounts(harness).accounts.lea.threads[0].opencodeSessionId,
      'ses_test_1',
      'mapping OpenCode du fil intact sur disque',
    );
    assert.equal(
      readAccounts(harness).accounts.lea.opencodeSessionId,
      'ses_test_1',
      'miroir du compte intact sur disque',
    );
    const afterFail = await lea.get('/api/me/threads');
    assert.equal(afterFail.status, 200);
    assert.deepEqual(
      afterFail.data.threads.map((t) => t.id),
      [thread.id],
      'GET /api/me/threads liste toujours le fil apres echec de sauvegarde',
    );
    assert.equal((await getThreadState(lea, thread.id)).status, 200);
    assert.ok(!readLog(harness).includes('"event":"thread_delete"'));

    // Reessai apres suppression du verrou disque : le lot masque le fil,
    // sans aucune requete DELETE vers OpenCode.
    fs.renameSync = originalRenameSync;
    const retried = await deleteThreadsBatch(lea, [thread.id]);
    assert.equal(retried.status, 200);
    assert.deepEqual(retried.data.deleted, [thread.id]);
    assert.deepEqual(retried.data.errors, []);
    assert.equal(
      harness.fake.requests.filter(
        (r) => r.method === 'DELETE' && String(r.path).startsWith('/api/session/'),
      ).length,
      0,
      'aucune session OpenCode supprimee apres masquage',
    );
    assert.deepEqual((await lea.get('/api/me/threads')).data.threads, []);
    assert.equal((await getThreadState(lea, thread.id)).status, 404);
    const stored = readAccounts(harness).accounts.lea;
    assert.deepEqual(stored.threads, []);
    assert.equal(stored.opencodeSessionId, null);
    assert.equal(stored.hiddenThreads.length, 1);
    assert.equal(stored.hiddenThreads[0].id, thread.id);
    assert.equal(stored.hiddenThreads[0].opencodeSessionId, 'ses_test_1');
    assert.equal(typeof stored.hiddenThreads[0].hiddenAt, 'string');
    assert.ok(readLog(harness).includes('"event":"thread_delete"'));
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 28. Reponses vivantes de l'atelier (0.22.0, ADR-0088)
// ---------------------------------------------------------------------------

test('reponses vivantes 0.22.0 : style Markdown, emoticones, exception texte simple, animation une seule fois', () => {
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const atelier = JSON.parse(
    fs.readFileSync(path.join(PORTAL_STATIC_DIR, '..', 'config', 'atelier-agent.json'), 'utf8'),
  );

  // 1. Prompt : section de style vivante, emoticones, exception texte simple.
  const sys = atelier.system;
  for (const needle of [
    '## Style de la réponse',
    '**Par défaut — réponse vivante**',
    '**Émoticônes**',
    '**Exception texte simple**',
    '**texte brut strict**',
    'aucune syntaxe Markdown',
    '**aucun émoji**',
    '**aucune image**',
    'aucun appel au wrapper web pour le type `image`',
    'pas de titre décoratif',
    '**Rendu supporté**',
    'lisible pour un enfant comme pour un adulte',
  ]) {
    assert.ok(sys.includes(needle), `prompt atelier: ${needle}`);
  }
  for (const needle of [
    '3 images web pertinentes (maximum 4)',
    '**Placement dans la réponse**',
    'la **réponse par défaut** est une image **générée**',
    '**images web** restent pour les **sujets réels ou existants**',
    '"quality":"best"',
    "quota quotidien d'images haute qualité atteint",
  ]) {
    assert.ok(sys.includes(needle), `prompt atelier (ADR-0103) conserve: ${needle}`);
  }
  // ADR-0103 : les clauses d'ADR-0085 (génération uniquement sur demande) ont disparu
  // de la section « Génération d'images » (la formule peut subsister ailleurs, ex. rmdir).
  const genSection = sys.split("## Génération d'images")[1].split('## Protocole web')[0];
  for (const needle of [
    'uniquement sur demande explicite',
    '**Jamais automatique**',
    'jamais en repli',
    'veux-tu que je génère une image ?',
  ]) {
    assert.ok(!genSection.includes(needle), `prompt atelier: clause ADR-0085 retirée absente (${needle})`);
  }

  // 2. CSS : Markdown enrichi, animation d arrivee et mouvement reduit.
  const cleanCss = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(cleanCss, /\.markdown-body h1\s*\{[^}]*border-bottom:\s*2px solid var\(--accent\)/);
  assert.match(cleanCss, /\.markdown-body h2\s*\{[^}]*border-bottom:\s*1px solid var\(--border\)/);
  assert.match(cleanCss, /\.markdown-body h3\s*\{[^}]*border-left:\s*3px solid var\(--accent\)/);
  assert.match(cleanCss, /\.markdown-body blockquote\s*\{[^}]*border:\s*1px solid var\(--border\)/);
  assert.match(cleanCss, /\.markdown-body blockquote\s*\{[^}]*background:\s*var\(--accent-soft\)/);
  assert.match(cleanCss, /\.markdown-body th\s*\{[^}]*background:\s*var\(--accent-soft\)/);
  assert.match(cleanCss, /\.markdown-body th\s*\{[^}]*color:\s*var\(--fg\)/);
  assert.match(cleanCss, /\.markdown-body tbody tr:nth-child\(even\)\s*\{[^}]*background:\s*var\(--bg\)/);
  assert.match(cleanCss, /\.markdown-body strong\s*\{[^}]*font-weight:\s*700;[^}]*color:\s*var\(--fg\)/);
  assert.match(cleanCss, /\.markdown-body a\s*\{[^}]*transition:\s*color 0\.15s ease/);
  assert.match(cleanCss, /\.markdown-body a:hover\s*\{[^}]*color:\s*var\(--accent-hover\)/);
  assert.match(
    cleanCss,
    /\.markdown-body img\.markdown-image\s*\{[^}]*transition:\s*transform 0\.2s ease, box-shadow 0\.2s ease/,
  );
  assert.match(
    cleanCss,
    /\.markdown-body img\.markdown-image:hover\s*\{[^}]*transform:\s*scale\(1\.01\);[^}]*box-shadow:\s*var\(--shadow\)/,
  );
  assert.match(cleanCss, /\.markdown-body li\s*\{[^}]*margin:\s*0\.3rem 0/);
  assert.match(cleanCss, /\.msg\.msg-enter\s*\{[^}]*animation:\s*msg-enter 0\.2s ease-out both/);
  assert.match(
    cleanCss,
    /@keyframes msg-enter\s*\{\s*from\s*\{[^}]*opacity:\s*0;[^}]*transform:\s*translateY\(4px\);[^}]*\}\s*to\s*\{[^}]*opacity:\s*1;[^}]*transform:\s*none;/,
  );
  const reduceBlock = cssText.slice(cssText.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(reduceBlock.includes('.msg-enter'), 'animation d arrivee neutralisee en mouvement reduit');
  assert.match(reduceBlock, /animation:\s*none\s*!important/);
  assert.ok(!/https?:\/\//.test(cssText), 'aucune ressource externe dans app.css');
  assert.ok(!/@import\b/.test(cssText), 'aucun @import dans app.css');
  assertMobileTapTargets(cssText, ['.copy-btn', '.scroll-bottom', '.thread-open', '.thread-action']);

  // 3. JS : registre par fil, borne a 200 cles, vide au changement de fil ;
  //    frontiere de tour fournie par le serveur (turnId + turnBoundary) ;
  //    le brouillon brut reste sans classe d animation.
  assert.match(appSource, /var assistantEnterSeen = new Set\(\);/);
  assert.match(appSource, /var ASSISTANT_ENTER_MAX = 200;/);
  assert.match(appSource, /var lastTurnId = null;/);
  assert.match(appSource, /var lastTurnBoundary = -1;/);
  assert.match(appSource, /awaitingContext\.turnId/);
  assert.ok(!appSource.includes('awaitingContext.text'));
  const resetStart = appSource.indexOf('function resetThreadView()');
  const resetEnd = appSource.indexOf('\n    function renderState(', resetStart);
  assert.match(appSource.slice(resetStart, resetEnd), /resetAssistantEnter\(\);/, 'resetThreadView vide le registre');
  assert.match(appSource.slice(resetStart, resetEnd), /lastTurnId = null;/, 'resetThreadView efface turnId');
  const draftStart = appSource.indexOf('function renderDraftBubble(draft)');
  const draftEnd = appSource.indexOf('\n    function charLength(', draftStart);
  const draftBody = appSource.slice(draftStart, draftEnd);
  assert.match(draftBody, /existing\.className = 'msg msg-assistant msg-draft';/);
  assert.ok(!draftBody.includes('msg-enter'), 'le brouillon ne porte jamais la classe d animation');
  assert.ok(!appSource.includes('innerHTML'));

  const portalSource = fs.readFileSync(
    path.join(PORTAL_STATIC_DIR, '..', 'family-portal.mjs'),
    'utf8',
  );
  assert.match(portalSource, /function setStateMessages\(state, list\)/);
  assert.match(portalSource, /state\.turnId = \`t\$\{nextTurnSeq\}-\$\{ts\}\`;/);
  assert.match(portalSource, /state\.turnBoundary = state\.messages\.length - 1;/);
  assert.match(portalSource, /turnId: typeof state\.turnId === 'string' \? state\.turnId : null,/);
  assert.match(portalSource, /turnBoundary: Number\.isInteger\(state\.turnBoundary\) \? state\.turnBoundary : null,/);
  assert.match(portalSource, /turnId: typeof getThreadRuntime\(username, thread\.id\)\.turnId === 'string'/);

  // 4. VM : historique non anime, reponse du tour courant animee une seule
  //    fois (y compris fil neuf et homonymie), purge bornee, reset de fil.
  const fixture = buildChatFixture([
    {
      id: 'thread-one',
      title: 'Alpha',
      createdAt: '2026-12-24T10:00:00.000Z',
      lastAt: '2026-12-24T10:00:00.000Z',
      busy: false,
    },
  ]);
  const start = appSource.indexOf('function resetAssistantEnter(');
  const end = appSource.indexOf('\n    function renderDraftBubble(', start);
  assert.ok(start > 0 && end > start, 'helpers et renderMessages extractibles');
  const context = vm.createContext({
    document: fixture.documentMock,
    messagesEl: fixture.messagesEl,
    window: { AtelierMarkdown: undefined },
    isNearBottom: () => true,
    scrollToBottom: () => {},
    updateScrollBottomButton: () => {},
    addCodeCopyButtons: () => {},
    renderEmptyState: () => {},
    svgIcon: () => fixture.documentMock.createElement('svg'),
    formatTime: () => '12:00',
    copyText: () => Promise.resolve(),
    showToast: () => {},
  });
  vm.runInContext(
    `var lastMessages = null;
var previousMessages = [];
var messageStamps = [];
var pendingSent = null;
var awaitingContext = null;
var awaitingReply = false;
var selectedThreadId = 'thread-one';
var viewGeneration = 0;
var lastTurnId = null;
var lastTurnBoundary = -1;
var assistantEnterSeen = new Set();
var ASSISTANT_ENTER_MAX = 200;
${appSource.slice(start, end)}
this.__renderMessages = renderMessages;
this.__resetAssistantEnter = resetAssistantEnter;
this.__rememberAssistantEnter = rememberAssistantEnter;
this.__seenSize = () => assistantEnterSeen.size;
this.__seenHas = (key) => assistantEnterSeen.has(key);
this.__clearCache = () => { lastMessages = null; };
this.__setTurn = (turnId, boundary) => {
  lastTurnId = typeof turnId === 'string' ? turnId : null;
  lastTurnBoundary = Number.isInteger(boundary) ? boundary : -1;
};
this.__setAwaitingReply = (value, turnId) => {
  awaitingReply = Boolean(value);
  awaitingContext = value
    ? {
        threadId: selectedThreadId,
        generation: viewGeneration,
        startedAt: Date.now(),
        base: [],
        turnId: typeof turnId === 'string' ? turnId : null,
      }
    : null;
};
this.__simulateThreadReset = () => {
  lastMessages = null;
  previousMessages = [];
  messageStamps = [];
  pendingSent = null;
  awaitingContext = null;
  awaitingReply = false;
  lastTurnId = null;
  lastTurnBoundary = -1;
  resetAssistantEnter();
};`,
    context,
    { filename: 'renderMessages.js' },
  );

  const articles = () =>
    fixture.messagesEl.children.filter((node) => node.tagName === 'ARTICLE');
  const enterMarked = () =>
    articles().filter((node) => String(node.className).split(/\s+/).includes('msg-enter'));
  const textOf = (node) => {
    let out = String(node.textContent || '');
    for (const child of node.children) out += '\n' + textOf(child);
    return out;
  };

  const history = [
    { role: 'user', text: 'Bonjour' },
    { role: 'assistant', text: 'Bonjour ! 👋 Comment puis-je aider ?' },
  ];
  context.__renderMessages(history, 'Aucun message.', false);
  assert.equal(articles().length, 2);
  assert.equal(enterMarked().length, 0, 'historique non anime au premier rendu');
  assert.equal(context.__seenSize(), 1, 'historique enregistre comme deja vu');

  context.__clearCache();
  context.__renderMessages(
    [...history, { role: 'user', text: 'Une question' }],
    'Aucun message.',
    false,
  );
  assert.equal(enterMarked().length, 0, 'aucune animation rejouee sur l historique');

  // Tour courant : turnId serveur + frontiere (index du message utilisateur).
  const withReply = [
    ...history,
    { role: 'user', text: 'Une question' },
    { role: 'assistant', text: 'Voici une reponse vivante.' },
  ];
  context.__setAwaitingReply(true, 'turn-q');
  context.__setTurn('turn-q', 2);
  context.__clearCache();
  context.__renderMessages(withReply, 'Aucun message.', false);
  const marked = enterMarked();
  assert.equal(marked.length, 1, 'seule la nouvelle reponse assistant est animee');
  assert.ok(String(marked[0].className).includes('msg-assistant'));
  assert.ok(textOf(marked[0]).includes('Voici une reponse vivante.'));
  assert.equal(context.__seenSize(), 2, 'la nouvelle reponse est marquee vue');
  context.__setAwaitingReply(false);

  context.__clearCache();
  context.__renderMessages([...withReply, { role: 'user', text: 'Merci' }], 'Aucun message.', false);
  assert.equal(enterMarked().length, 0, 'animation non rejouee au re-rendu ni au poll');

  // Changement de fil : registre vide ; historique du nouveau fil non anime.
  context.__simulateThreadReset();
  assert.equal(context.__seenSize(), 0, 'registre vide au changement de fil');
  context.__renderMessages([], 'Aucun message.', false);
  assert.equal(enterMarked().length, 0);
  context.__clearCache();
  context.__renderMessages(history, 'Aucun message.', false);
  assert.equal(enterMarked().length, 0, 'historique d un fil existant non anime apres un rendu vide');
  assert.equal(context.__seenSize(), 1);

  // Fil neuf : liste vide, message utilisateur, puis premiere reponse animee.
  context.__simulateThreadReset();
  context.__renderMessages([], 'Aucun message.', false);
  context.__setAwaitingReply(true, 'turn-new');
  context.__setTurn('turn-new', 0);
  const newUser = { role: 'user', text: 'Bonjour, fil neuf' };
  context.__clearCache();
  context.__renderMessages([newUser], 'Aucun message.', false);
  assert.equal(enterMarked().length, 0, 'message utilisateur jamais anime');
  const firstReply = { role: 'assistant', text: 'Premiere reponse du fil neuf.' };
  context.__clearCache();
  context.__renderMessages([newUser, firstReply], 'Aucun message.', false);
  const newThreadMarked = enterMarked();
  assert.equal(newThreadMarked.length, 1, 'premiere reponse d un fil neuf animee');
  assert.ok(textOf(newThreadMarked[0]).includes('Premiere reponse du fil neuf.'));
  assert.ok(String(newThreadMarked[0].className).includes('msg-assistant'));
  context.__clearCache();
  context.__renderMessages([newUser, firstReply], 'Aucun message.', false);
  assert.equal(enterMarked().length, 0, 'premiere reponse non rejouee au poll');

  // Fil neuf en un seul rendu : premiere reponse animee.
  context.__simulateThreadReset();
  context.__setAwaitingReply(true, 'turn-new2');
  context.__setTurn('turn-new2', 0);
  context.__renderMessages([newUser, firstReply], 'Aucun message.', false);
  assert.equal(enterMarked().length, 1, 'premiere reponse d un fil neuf animee meme en un seul rendu');
  context.__setAwaitingReply(false);

  // Reponse suivante du meme fil : animee une fois.
  const secondUser = { role: 'user', text: 'Et ensuite ?' };
  context.__setAwaitingReply(true, 'turn-2');
  context.__setTurn('turn-2', 2);
  context.__clearCache();
  context.__renderMessages([newUser, firstReply, secondUser], 'Aucun message.', false);
  assert.equal(enterMarked().length, 0);
  const secondReply = { role: 'assistant', text: 'Deuxieme reponse vivante.' };
  context.__clearCache();
  context.__renderMessages([newUser, firstReply, secondUser, secondReply], 'Aucun message.', false);
  const secondMarked = enterMarked();
  assert.equal(secondMarked.length, 1, 'reponse suivante animee');
  assert.ok(textOf(secondMarked[0]).includes('Deuxieme reponse vivante.'));
  context.__setAwaitingReply(false);
  context.__clearCache();
  context.__renderMessages(
    [newUser, firstReply, secondUser, secondReply, { role: 'user', text: 'Merci' }],
    'Aucun message.',
    false,
  );
  assert.equal(enterMarked().length, 0, 'aucun rejeu de la deuxieme reponse');

  // Poll d avant envoi (turnId precedent) ou frontiere absente : rien anime.
  context.__simulateThreadReset();
  context.__renderMessages(history, 'Aucun message.', false);
  context.__setAwaitingReply(true, 'turn-live');
  context.__setTurn('turn-old', 0);
  context.__clearCache();
  context.__renderMessages(history, 'Aucun message.', false);
  assert.equal(enterMarked().length, 0, 'poll d avant envoi (turnId precedent) non anime');
  context.__setTurn('turn-live', -1);
  context.__clearCache();
  context.__renderMessages(history, 'Aucun message.', false);
  assert.equal(enterMarked().length, 0, 'frontiere absente non animee');
  context.__setAwaitingReply(false);

  // Homonymie (a) : historique seul pendant l attente, avec un ancien message
  // utilisateur identique au texte envoye : aucun message anime.
  const oldHomonym = [
    { role: 'user', text: 'Merci' },
    { role: 'assistant', text: 'Ancienne reponse un' },
  ];
  context.__simulateThreadReset();
  context.__renderMessages([], 'Aucun message.', false);
  context.__setAwaitingReply(true, 'turn-hom-new');
  context.__setTurn('turn-hom-old', 0);
  context.__clearCache();
  context.__renderMessages(oldHomonym, 'Aucun message.', false);
  assert.equal(enterMarked().length, 0, 'homonymie : historique seul pendant l attente non anime');

  // Homonymie (b) : historique complet + nouvel envoi homonyme + nouvelle
  // reponse pendant l attente : seule la reponse du tour courant est animee.
  const homonymReply = { role: 'assistant', text: 'Nouvelle reponse au Merci.' };
  const homonymFull = [
    ...oldHomonym,
    { role: 'user', text: 'Merci' },
    homonymReply,
  ];
  context.__setTurn('turn-hom-new', 2);
  context.__clearCache();
  context.__renderMessages(homonymFull, 'Aucun message.', false);
  const homonymMarked = enterMarked();
  assert.equal(homonymMarked.length, 1, 'homonymie : seule la reponse du tour animee');
  assert.ok(textOf(homonymMarked[0]).includes('Nouvelle reponse au Merci.'));
  assert.ok(!textOf(homonymMarked[0]).includes('Ancienne reponse'));
  context.__clearCache();
  context.__renderMessages(
    [...homonymFull, { role: 'user', text: 'Suite' }],
    'Aucun message.',
    false,
  );
  assert.equal(enterMarked().length, 0, 'homonymie : aucun rejeu apres le tour');
  context.__setAwaitingReply(false);

  // Homonymie en un seul rendu : seule la reponse du tour courant est animee.
  context.__simulateThreadReset();
  context.__renderMessages([], 'Aucun message.', false);
  context.__setAwaitingReply(true, 'turn-hom-single');
  context.__setTurn('turn-hom-single', 2);
  context.__clearCache();
  context.__renderMessages(homonymFull, 'Aucun message.', false);
  const homonymSingleMarked = enterMarked();
  assert.equal(homonymSingleMarked.length, 1, 'homonymie un seul rendu : seule la reponse du tour');
  assert.ok(textOf(homonymSingleMarked[0]).includes('Nouvelle reponse au Merci.'));
  assert.ok(!textOf(homonymSingleMarked[0]).includes('Ancienne reponse'));
  context.__setAwaitingReply(false);

  // Envoi avant chargement de l historique (sans homonymie) : historique seul
  // non anime, puis historique complet + reponse du tour : seule la reponse
  // du tour est animee (deux rendus puis un seul rendu).
  const oldHistory = [
    { role: 'user', text: 'Ancienne question' },
    { role: 'assistant', text: 'Ancienne reponse un' },
    { role: 'user', text: 'Deuxieme ancienne question' },
    { role: 'assistant', text: 'Ancienne reponse deux' },
  ];
  const lateSent = 'Question envoyee avant chargement';
  const lateReply = { role: 'assistant', text: 'Reponse du tour en cours.' };
  const lateFull = [...oldHistory, { role: 'user', text: lateSent }, lateReply];
  context.__simulateThreadReset();
  context.__renderMessages([], 'Aucun message.', false);
  context.__setAwaitingReply(true, 'turn-late');
  context.__setTurn('turn-old-late', 1);
  context.__clearCache();
  context.__renderMessages(oldHistory, 'Aucun message.', false);
  assert.equal(enterMarked().length, 0, 'historique seul charge pendant l attente non anime');
  context.__setTurn('turn-late', oldHistory.length);
  context.__clearCache();
  context.__renderMessages(lateFull, 'Aucun message.', false);
  const lateMarked = enterMarked();
  assert.equal(lateMarked.length, 1, 'seule la reponse du tour en cours est animee');
  assert.ok(textOf(lateMarked[0]).includes('Reponse du tour en cours.'));
  assert.ok(!textOf(lateMarked[0]).includes('Ancienne reponse'));
  context.__clearCache();
  context.__renderMessages([...lateFull, { role: 'user', text: 'Suite' }], 'Aucun message.', false);
  assert.equal(enterMarked().length, 0, 'aucun rejeu apres le tour');
  context.__setAwaitingReply(false);

  context.__simulateThreadReset();
  context.__renderMessages([], 'Aucun message.', false);
  context.__setAwaitingReply(true, 'turn-late-single');
  context.__setTurn('turn-late-single', oldHistory.length);
  context.__clearCache();
  context.__renderMessages(lateFull, 'Aucun message.', false);
  const lateSingleMarked = enterMarked();
  assert.equal(lateSingleMarked.length, 1, 'un seul rendu tardif : seule la reponse du tour animee');
  assert.ok(textOf(lateSingleMarked[0]).includes('Reponse du tour en cours.'));
  context.__setAwaitingReply(false);

  // Purge bornee : jamais plus de 200 cles, la plus ancienne sort d abord.
  for (let i = 0; i < 210; i += 1) context.__rememberAssistantEnter('cle-' + i);
  assert.ok(context.__seenSize() <= 200, 'Set borne a 200 entrees');
  assert.equal(context.__seenHas('cle-0'), false, 'cle la plus ancienne purgee');
  assert.equal(context.__seenHas('cle-209'), true, 'cle la plus recente conservee');
});

test('discussions 0.22.0 : supprimer une discussion la masque dans hiddenThreads sans toucher a la session OpenCode', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    const threadA = (await createThread(lea)).data.thread;
    const threadB = (await createThread(lea)).data.thread;
    const threadC = (await createThread(lea)).data.thread;
    const storedBefore = readAccounts(harness).accounts.lea;
    const sessionA = storedBefore.threads.find((t) => t.id === threadA.id).opencodeSessionId;
    const sessionB = storedBefore.threads.find((t) => t.id === threadB.id).opencodeSessionId;
    const sessionC = storedBefore.threads.find((t) => t.id === threadC.id).opencodeSessionId;
    assert.equal(typeof sessionA, 'string');

    // Un fichier attache au compte ne doit pas disparaitre avec la discussion.
    const upload = await uploadAttachment(lea, threadA.id, 'photo.png', PNG_BYTES);
    assert.equal(upload.status, 201);
    const storedName = upload.data.name;

    // Unitaire : le fil passe dans hiddenThreads, la session est conservee.
    const delA = await deleteThread(lea, threadA.id);
    assert.equal(delA.status, 200);
    assert.equal((await getThreadState(lea, threadA.id)).status, 404);
    assert.equal((await deleteThread(lea, threadA.id)).status, 404, 'fil masque inaccessible');
    assert.equal((await renameThread(lea, threadA.id, 'Renomme')).status, 404);
    assert.equal((await sendThreadMessage(lea, threadA.id, 'Question')).status, 404);
    let stored = readAccounts(harness).accounts.lea;
    assert.equal(stored.hiddenThreads.length, 1);
    assert.equal(stored.hiddenThreads[0].id, threadA.id);
    assert.equal(stored.hiddenThreads[0].title, threadA.title || 'Nouvelle discussion');
    assert.equal(stored.hiddenThreads[0].opencodeSessionId, sessionA);
    assert.equal(typeof stored.hiddenThreads[0].createdAt, 'string');
    assert.equal(typeof stored.hiddenThreads[0].lastAt, 'string');
    assert.equal(typeof stored.hiddenThreads[0].hiddenAt, 'string');
    assert.ok(!Number.isNaN(Date.parse(stored.hiddenThreads[0].hiddenAt)));

    // Lot : B et C masques a leur tour, sessions conservees.
    const delBatch = await deleteThreadsBatch(lea, [threadB.id, threadC.id]);
    assert.equal(delBatch.status, 200);
    assert.deepEqual(delBatch.data.deleted, [threadB.id, threadC.id]);
    assert.deepEqual(delBatch.data.errors, []);
    stored = readAccounts(harness).accounts.lea;
    assert.deepEqual(stored.threads, []);
    assert.equal(stored.opencodeSessionId, null);
    assert.equal(stored.hiddenThreads.length, 3);
    assert.equal(stored.hiddenThreads.find((t) => t.id === threadB.id).opencodeSessionId, sessionB);
    assert.equal(stored.hiddenThreads.find((t) => t.id === threadC.id).opencodeSessionId, sessionC);
    assert.equal((await getThreadState(lea, threadB.id)).status, 404);
    assert.equal((await getThreadState(lea, threadC.id)).status, 404);
    assert.deepEqual((await lea.get('/api/me/threads')).data.threads, []);

    // Aucune requete de suppression (ni session OpenCode ni fichier), fichier intact.
    assert.ok(
      !harness.fake.requests.some(
        (r) => r.method === 'DELETE' && String(r.path).startsWith('/api/session/'),
      ),
      'aucune session OpenCode supprimee par le masquage',
    );
    assert.ok(
      !harness.fake.requests.some(
        (r) => r.method === 'DELETE' && String(r.path).startsWith('/api/me/files'),
      ),
      'aucun fichier supprime par le masquage',
    );
    const files = await lea.get('/api/me/files');
    assert.equal(files.status, 200);
    assert.ok(files.data.files.some((f) => f.name === storedName), 'fichier attache conserve');
  } finally {
    await harness.close();
  }
});

test('discussions 0.22.0 : disable et new-session admin purgent aussi les sessions des fils masques', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);

    const leaThread = (await createThread(lea)).data.thread;
    const leaSession = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    assert.equal(typeof leaSession, 'string');
    assert.equal((await deleteThread(lea, leaThread.id)).status, 200);
    let storedLea = readAccounts(harness).accounts.lea;
    assert.equal(storedLea.threads.length, 0);
    assert.equal(storedLea.hiddenThreads.length, 1);
    assert.equal(storedLea.hiddenThreads[0].opencodeSessionId, leaSession);

    const tomThread = (await createThread(tom)).data.thread;
    const tomSession = readAccounts(harness).accounts.tom.threads[0].opencodeSessionId;
    assert.equal(typeof tomSession, 'string');
    assert.equal((await deleteThread(tom, tomThread.id)).status, 200);
    let storedTom = readAccounts(harness).accounts.tom;
    assert.equal(storedTom.hiddenThreads[0].opencodeSessionId, tomSession);
    assert.ok(
      !harness.fake.requests.some(
        (r) =>
          r.method === 'DELETE' &&
          (r.path === '/api/session/' + leaSession || r.path === '/api/session/' + tomSession),
      ),
      'aucune suppression avant les actions admin',
    );

    // Desactivation admin : la session du fil masque est supprimee et le
    // mapping est vide, comme pour un fil visible.
    const disabled = await adminAction(admin, 'lea', 'disable');
    assert.equal(disabled.status, 303);
    assert.equal(disabled.headers.get('location'), '/admin?ok=disabled');
    await waitForCondition(
      () =>
        harness.fake.requests.some(
          (r) => r.method === 'DELETE' && r.path === '/api/session/' + leaSession,
        ),
      3000,
    );
    storedLea = readAccounts(harness).accounts.lea;
    assert.equal(storedLea.active, false);
    assert.equal(storedLea.threads.length, 0);
    assert.equal(storedLea.hiddenThreads.length, 1);
    assert.equal(storedLea.hiddenThreads[0].opencodeSessionId, null, 'mapping du fil masque vide');
    assert.equal(storedLea.opencodeSessionId, null);

    // Reset/new-session admin sur tom : meme purge du fil masque.
    const reset = await adminAction(admin, 'tom', 'new-session');
    assert.equal(reset.status, 303);
    assert.equal(reset.headers.get('location'), '/admin?ok=session_reset');
    await waitForCondition(
      () =>
        harness.fake.requests.some(
          (r) => r.method === 'DELETE' && r.path === '/api/session/' + tomSession,
        ),
      3000,
    );
    storedTom = readAccounts(harness).accounts.tom;
    assert.equal(storedTom.threads.length, 0);
    assert.equal(storedTom.hiddenThreads.length, 1);
    assert.equal(storedTom.hiddenThreads[0].opencodeSessionId, null, 'mapping du fil masque vide');
    assert.equal(storedTom.opencodeSessionId, null);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 0.23.0 — ADR-0090 : usage par compte (sessions et tokens OpenCode)
// ---------------------------------------------------------------------------

test('usage 0.23.0 : parsing des tokens de session OpenCode sans contenu', () => {
  assert.equal(DEFAULT_USAGE_TIMEOUT_MS, 4000);
  assert.equal(DEFAULT_USAGE_CACHE_MS, 60000);
  const parsed = parseOpencodeUsageSession({
    id: 'ses_a',
    title: 'TITRE SECRET',
    model: { id: 'modele-x' },
    content: [{ type: 'text', text: 'CONTENU SECRET' }],
    cost: 0,
    tokens: { input: 10, output: 20, reasoning: 5, cache: { read: 100, write: 7 } },
  });
  assert.deepEqual(parsed, {
    id: 'ses_a',
    tokens: { input: 10, output: 20, reasoning: 5, cacheRead: 100, cacheWrite: 7 },
  });
  assert.ok(!('title' in parsed) && !('content' in parsed) && !('model' in parsed));
  assert.deepEqual(
    parseOpencodeUsageSession({
      id: 'ses_b',
      tokens: { input: -3, output: '12', reasoning: null, cache: { read: 'x', write: 2.9 } },
    }),
    { id: 'ses_b', tokens: { input: 0, output: 12, reasoning: 0, cacheRead: 0, cacheWrite: 2 } },
  );
  assert.deepEqual(parseOpencodeUsageSession({ id: 'ses_c' }).tokens, {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
  });
  assert.equal(parseOpencodeUsageSession({}), null);
  assert.equal(parseOpencodeUsageSession({ id: '' }), null);
  assert.equal(parseOpencodeUsageSession(null), null);
  assert.equal(opencodeTokensTotal({ input: 1, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5 }), 15);
  const extracted = extractOpencodeUsageSessions({
    data: [
      { id: 'ses_a', tokens: { input: 1 } },
      { id: '' },
      null,
      { id: 'ses_b' },
    ],
  });
  assert.equal(extracted.length, 2);
  const map = buildOpencodeUsageMap(extracted);
  assert.ok(map.has('ses_a') && map.has('ses_b'));
  assert.equal(map.get('ses_a').input, 1);
  assert.equal(map.get('ses_b').input, 0);
});

test('usage 0.23.0 : agregation par compte (visible, masque, disparue, sans session)', () => {
  const accountsList = [
    {
      username: 'lea',
      threads: [
        { opencodeSessionId: 's1' },
        { opencodeSessionId: 's1' },
        { opencodeSessionId: 'gone' },
        { opencodeSessionId: null },
      ],
      hiddenThreads: [{ opencodeSessionId: 's2' }, { opencodeSessionId: null }],
    },
    { username: 'tom', threads: [], hiddenThreads: [] },
    { username: 'zoe', threads: [{ opencodeSessionId: 's3' }], hiddenThreads: [] },
    { username: 'sansListe' },
  ];
  assert.deepEqual(
    [...accountOpencodeSessionIds(accountsList[0])].sort(),
    ['gone', 's1', 's2'],
  );
  const map = buildOpencodeUsageMap([
    { id: 's1', tokens: { input: 1, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5 } },
    { id: 's2', tokens: { input: 10, output: 20, reasoning: 30, cacheRead: 40, cacheWrite: 50 } },
    { id: 's3', tokens: { input: 100, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 } },
  ]);
  const summary = summarizeAccountUsage(accountsList, map);
  assert.deepEqual(summary.accounts.lea, {
    sessions: 2,
    tokens: { input: 11, output: 22, reasoning: 33, cacheRead: 44, cacheWrite: 55 },
    total: 165,
  });
  assert.deepEqual(summary.accounts.tom, {
    sessions: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    total: 0,
  });
  assert.equal(summary.accounts.zoe.sessions, 1);
  assert.equal(summary.accounts.zoe.total, 100);
  assert.equal(summary.accounts.sansListe.sessions, 0);
  assert.equal(summary.accounts.sansListe.total, 0);
  assert.equal(summary.total.sessions, 3);
  assert.equal(summary.total.total, 265);
  assert.deepEqual(summary.total.tokens, {
    input: 111,
    output: 22,
    reasoning: 33,
    cacheRead: 44,
    cacheWrite: 55,
  });
});

test('usage 0.23.0 : /admin affiche sessions et tokens par compte, admin seul, sans contenu', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    // Lea : 1 fil visible + 2 fils masques (compte a 3 sessions OpenCode).
    const t1 = (await createThread(lea)).data.thread;
    const t2 = (await createThread(lea)).data.thread;
    const t3 = (await createThread(lea)).data.thread;
    assert.equal((await deleteThread(lea, t2.id)).status, 200);
    assert.equal((await deleteThread(lea, t3.id)).status, 200);
    const storedLea = readAccounts(harness).accounts.lea;
    const visibleSes = storedLea.threads[0].opencodeSessionId;
    const hiddenSessions = storedLea.hiddenThreads.map((t) => t.opencodeSessionId);
    assert.equal(storedLea.threads.length, 1);
    assert.equal(storedLea.hiddenThreads.length, 2);
    assert.equal(typeof visibleSes, 'string');
    assert.ok(hiddenSessions.every((id) => typeof id === 'string' && id));
    const presentHidden = hiddenSessions[0];
    const goneSes = hiddenSessions[1];

    harness.fake.sessionList = {
      data: [
        {
          id: visibleSes,
          title: 'SECRET-TITRE-VISIBLE',
          content: [{ type: 'text', text: 'SECRET-CONTENU-MESSAGE' }],
          model: { id: 'secret-modele' },
          tokens: { input: 1000, output: 200, reasoning: 30, cache: { read: 4000, write: 5 } },
        },
        {
          id: presentHidden,
          title: 'SECRET-TITRE-MASQUE',
          tokens: { input: 10, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
        },
      ],
      cursor: { previous: '', next: '' },
    };
    // Le cache (TTL 60 s) a ete rempli par les GET /admin precedents : on
    // depasse le TTL pour forcer une lecture fraiche de la liste.
    harness.clock.time += DEFAULT_USAGE_CACHE_MS + 1000;
    const beforeRequests = harness.fake.requests.length;
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.match(page.text, /Usage par compte/);
    assert.match(page.text, /Sessions OpenCode et tokens consommés/);
    const rowFor = (username) => {
      const match = page.text.match(
        new RegExp(`<tr class="admin-usage-row" data-account="${username}"[^>]*>([\\s\\S]*?)</tr>`),
      );
      assert.ok(match, `ligne d'usage pour ${username}`);
      return [...match[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1]);
    };
    // sessions, entree, sortie, raisonnement, cache lu, cache ecrit, total
    assert.deepEqual(rowFor('lea'), ['2', '1 010', '202', '33', '4 004', '10', '5 259']);
    assert.deepEqual(rowFor('tom'), ['0', '0', '0', '0', '0', '0', '0']);
    assert.deepEqual(rowFor('admin'), ['0', '0', '0', '0', '0', '0', '0']);
    const totalMatch = page.text.match(
      /<tr class="admin-usage-total"[^>]*>([\s\S]*?)<\/tr>/,
    );
    assert.ok(totalMatch);
    assert.deepEqual(
      [...totalMatch[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1]),
      ['2', '1 010', '202', '33', '4 004', '10', '5 259'],
    );
    // Aucun contenu, titre ou modele de session n'est affiche.
    for (const forbidden of [
      'SECRET-TITRE-VISIBLE',
      'SECRET-TITRE-MASQUE',
      'SECRET-CONTENU-MESSAGE',
      'secret-modele',
      visibleSes,
      presentHidden,
      goneSes,
    ]) {
      assert.ok(!page.text.includes(forbidden), `ne doit pas fuiter ${forbidden}`);
    }
    // Lecture unique et bornee de la liste des sessions, aucune ecriture.
    const reqs = harness.fake.requests.slice(beforeRequests);
    const listReqs = reqs.filter((r) => r.method === 'GET' && r.path === '/api/session');
    assert.equal(listReqs.length, 1);
    assert.match(listReqs[0].search, /[?&]limit=200(&|$)/);
    assert.ok(
      !reqs.some((r) => r.path.includes('/message') || r.method === 'DELETE' || r.method === 'POST'),
      'aucune lecture de message ni ecriture',
    );

    // Acces reserve : membre 403, anonyme redirige; /api/admin 401/403.
    assert.equal((await lea.get('/admin')).status, 403);
    assert.equal((await makeClient(harness.baseUrl).get('/admin')).status, 303);
    assert.equal((await makeClient(harness.baseUrl).get('/api/admin')).status, 401);
    assert.equal((await lea.get('/api/admin')).status, 403);
  } finally {
    await harness.close();
  }
});

test('usage 0.23.0 : degradation OpenCode, cache TTL, pagination par curseur', async () => {
  const harness = await startPortal({ portal: { usageCacheMs: 1000 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    const countList = () =>
      harness.fake.requests.filter((r) => r.method === 'GET' && r.path === '/api/session').length;

    // OpenCode en erreur : la page /admin reste 200 et affiche « indisponible ».
    harness.fake.sessionListHandler = () => ({ status: 500, body: { error: 'boom' } });
    const unavailable = await admin.get('/admin');
    assert.equal(unavailable.status, 200);
    assert.match(unavailable.text, /Usage OpenCode indisponible/);
    assert.match(unavailable.text, /Créer un compte membre/);
    assert.ok(!unavailable.text.includes('boom'));
    const afterError = countList();
    assert.equal(afterError, 1, 'echec non mis en cache');
    await admin.get('/admin');
    assert.equal(countList(), 2, 'un echec est retente au chargement suivant');

    // Succes : deux pages (200 + curseur), puis cache tant que le TTL court.
    harness.fake.sessionListHandler = null;
    harness.fake.sessionList = (params) => {
      if (params.get('cursor')) {
        return { data: [{ id: 'extra', tokens: { input: 1 } }], cursor: { next: '' } };
      }
      return {
        data: Array.from({ length: 200 }, (_, i) => ({ id: `p${i}`, tokens: { input: 1 } })),
        cursor: { next: 'CUR1' },
      };
    };
    const beforeOk = countList();
    const ok = await admin.get('/admin');
    assert.equal(ok.status, 200);
    assert.match(ok.text, /Usage par compte/);
    const afterOk = countList();
    assert.equal(afterOk, beforeOk + 2, 'deux pages de 200 + curseur');
    const pageReqs = harness.fake.requests
      .filter((r) => r.method === 'GET' && r.path === '/api/session')
      .slice(beforeOk);
    assert.equal(pageReqs.length, 2);
    assert.match(pageReqs[1].search, /cursor=CUR1/);
    await admin.get('/admin');
    assert.equal(countList(), afterOk, 'cache memoire : aucun appel supplementaire');

    // TTL expire : nouvel appel.
    harness.clock.time += 1001;
    await admin.get('/admin');
    assert.equal(countList(), afterOk + 2, 'cache expire apres 1000 ms');
  } finally {
    await harness.close();
  }
});

test('usage 0.23.0 : rendu erreur admin sans faux « indisponible »', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.match(page.text, /Usage par compte/);
    const csrf = extractCsrf(page.text);
    // POST admin en erreur : renderAdminPage sans usage -> aucune section,
    // aucun diagnostic de panne a cote du message d'erreur.
    const duplicate = await admin.post('/admin/accounts', {
      form: { _csrf: csrf, username: 'lea', displayName: 'Lea', password: MEMBER_PASSWORD },
    });
    assert.equal(duplicate.status, 400);
    assert.match(duplicate.text, /Ce compte existe déjà\./);
    assert.ok(!duplicate.text.includes('Usage OpenCode indisponible'));
    assert.ok(!duplicate.text.includes('Usage par compte'));
  } finally {
    await harness.close();
  }
});

test('usage 0.23.0 : page courte avec curseur, budget global, curseur en boucle', async () => {
  const harness = await startPortal({ portal: { usageTimeoutMs: 200, usageCacheMs: 1000 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    await createThread(lea);
    const leaSession = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    const listReqs = () =>
      harness.fake.requests.filter((r) => r.method === 'GET' && r.path === '/api/session');

    // (a) Page courte (< 200) MAIS cursor.next present : la page suivante est
    // bien lue (pas d'arret sur la taille de page).
    harness.fake.sessionList = (params) => {
      if (!params.get('cursor')) {
        return {
          data: [{ id: 'page1-autre', tokens: { input: 99 } }],
          cursor: { next: 'CUR1' },
        };
      }
      return {
        data: [{ id: leaSession, tokens: { input: 7, output: 3 } }],
        cursor: { next: '' },
      };
    };
    harness.clock.time += 1001;
    const beforeShort = listReqs().length;
    const shortPage = await admin.get('/admin');
    assert.equal(shortPage.status, 200);
    assert.match(shortPage.text, /Usage par compte/);
    const shortReqs = listReqs().slice(beforeShort);
    assert.equal(shortReqs.length, 2, 'les deux pages sont lues');
    assert.equal(shortReqs[0].search.includes('cursor='), false);
    assert.match(shortReqs[1].search, /cursor=CUR1/);
    const leaRow = shortPage.text.match(
      /<tr class="admin-usage-row" data-account="lea"[^>]*>([\s\S]*?)<\/tr>/,
    );
    assert.ok(leaRow);
    assert.deepEqual(
      [...leaRow[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1]),
      ['1', '7', '3', '0', '0', '0', '10'],
      'tokens de la seconde page agreges',
    );

    // (b) Curseur en boucle : borne (2 requetes), aucun resultat partiel
    // silencieux -> « indisponible », pas 10 pages.
    harness.fake.sessionList = () => ({
      data: [{ id: 'boucle', tokens: { input: 1 } }],
      cursor: { next: 'LOOP' },
    });
    harness.clock.time += 1001;
    const beforeLoop = listReqs().length;
    const loopPage = await admin.get('/admin');
    assert.equal(loopPage.status, 200);
    assert.match(loopPage.text, /Usage OpenCode indisponible/);
    assert.equal(listReqs().length - beforeLoop, 2, 'boucle de curseur bornee');

    // (c) Budget GLOBAL entre les pages : 2 pages a 130 ms, budget 200 ms ->
    // la 2e page est coupee (timeout = temps restant), total borne et
    // « indisponible » (pas de resultat partiel).
    harness.fake.sessionListDelayMs = 130;
    harness.fake.sessionList = (params) => ({
      data: [{ id: 'lent', tokens: { input: 1 } }],
      cursor: { next: params.get('cursor') ? 'C2' : 'C1' },
    });
    harness.clock.time += 1001;
    const beforeBudget = listReqs().length;
    const startedAt = Date.now();
    const slowPage = await admin.get('/admin');
    const elapsed = Date.now() - startedAt;
    assert.equal(slowPage.status, 200);
    assert.match(slowPage.text, /Usage OpenCode indisponible/);
    assert.ok(elapsed < 380, `budget global respecte (${elapsed} ms)`);
    assert.equal(listReqs().length - beforeBudget, 2, 'deuxieme page tentee puis coupee');
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 0.24.0 — ADR-0091 : graphique d'evolution des tokens 30 jours + ADR-0092
// ---------------------------------------------------------------------------

test('usage 0.24.0 : parsing messages, fuseau, fenetre 30 jours et agregation', () => {
  // Plafonds releves par ADR-0095 (0.27.0) : 12 s / 16 s au lieu de 6 s / 8 s.
  assert.equal(DEFAULT_USAGE_SERIES_TIMEOUT_MS, 12000);
  assert.equal(DEFAULT_ADMIN_USAGE_TOTAL_MS, 16000);
  assert.equal(USAGE_SERIES_DAYS, 30);

  // Fuseau : 23:30 UTC le 24 -> 00:30 Europe/Paris le 25 (jour local suivant).
  assert.equal(usageDayKey(Date.parse('2026-12-24T23:30:00Z')), '2026-12-25');
  assert.equal(usageDayKey(Date.parse('2026-12-24T22:59:59Z')), '2026-12-24');
  assert.equal(usageDayKey(Date.parse('2026-12-24T23:30:00Z'), 'UTC'), '2026-12-24');

  const now = Date.parse('2026-12-25T12:00:00Z');
  const days = usageWindowDays(now);
  assert.equal(days.length, 30);
  assert.equal(days[0], '2026-11-26');
  assert.equal(days[29], '2026-12-25');
  const start = localDayStartMs(days[0]);
  assert.equal(start, Date.parse('2026-11-25T23:00:00Z'));
  // Changement d'heure : minuit local ete = 22:00 UTC la veille.
  assert.equal(localDayStartMs('2026-07-15'), Date.parse('2026-07-14T22:00:00Z'));

  // Message assistant complet = 5 compteurs additionnes ; rien d'autre retenu.
  const parsed = parseOpencodeUsageMessage({
    type: 'assistant',
    finish: 'stop',
    time: { created: 1798154630000, completed: 1798154631000 },
    tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
    content: [{ type: 'text', text: 'SECRET' }],
    model: { id: 'SECRET-MODELE' },
    cost: 1.5,
  });
  assert.deepEqual(parsed, {
    createdAt: 1798154630000,
    tokens: { input: 1, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5 },
    total: 15,
  });
  assert.ok(!('content' in parsed) && !('model' in parsed) && !('cost' in parsed));
  // Incomplet (sans finish ou sans tokens), user, sans time : ignores.
  for (const bad of [
    { type: 'assistant', time: { created: 1 }, tokens: { input: 9 } },
    { type: 'assistant', finish: 'stop', time: { created: 1 } },
    { type: 'assistant', finish: '', time: { created: 1 }, tokens: { input: 9 } },
    { type: 'user', time: { created: 1 } },
    { type: 'assistant', finish: 'stop', time: {}, tokens: { input: 9 } },
    null,
  ]) {
    assert.equal(parseOpencodeUsageMessage(bad), null);
  }
  assert.deepEqual(
    parseOpencodeSessionIndexEntry({
      id: 's1',
      title: 'SECRET',
      tokens: { input: 1 },
      time: { created: 10, updated: 20, viewed: 30 },
    }),
    {
      id: 's1',
      tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      time: { created: 10, updated: 20 },
    },
  );

  // Agregation : visible + hidden, dedup, disparue ignoree, session hors
  // fenetre ignoree, messages plus vieux que la fenetre coupes, bornes
  // incluses/exclues, total = somme des 5 compteurs.
  const accountsList = [
    {
      username: 'lea',
      threads: [
        { opencodeSessionId: 's1' },
        { opencodeSessionId: 's1' },
        { opencodeSessionId: 'gone' },
      ],
      hiddenThreads: [{ opencodeSessionId: 's2' }],
    },
    { username: 'tom', threads: [{ opencodeSessionId: 's3' }], hiddenThreads: [] },
    { username: 'zoe', threads: [{ opencodeSessionId: 'gone' }], hiddenThreads: [] },
  ];
  const entries = new Map([
    ['s1', { id: 's1', tokens: {}, time: { created: start, updated: start + 10 } }],
    ['s2', { id: 's2', tokens: {}, time: { created: start, updated: start + 10 } }],
    ['s3', { id: 's3', tokens: {}, time: { created: start - 5000, updated: start - 1 } }],
  ]);
  const mk = (ms, total) =>
    parseOpencodeUsageMessage({
      type: 'assistant',
      finish: 'stop',
      time: { created: ms },
      tokens: { input: total },
    });
  const endOfTodayLocal = Date.parse('2026-12-25T22:59:59Z');
  const nextLocalDay = Date.parse('2026-12-25T23:00:00Z');
  const messagesBySession = new Map([
    [
      's1',
      [
        mk(start, 10), // borne incluse -> 26/11
        mk(start - 1, 30), // plus vieux -> coupe
        mk(Date.parse('2026-12-24T23:30:00Z'), 20), // 25/12 local
        mk(endOfTodayLocal, 5), // 25/12 local, borne haute incluse
        mk(nextLocalDay, 40), // 26/12 local -> hors fenetre
      ],
    ],
    ['s2', [mk(Date.parse('2026-11-26T09:00:00Z'), 7)]],
    ['s3', [mk(start, 100)]], // session hors fenetre -> ignoree
    ['unmapped', [mk(start, 1000)]],
  ]);
  const series = buildUsageSeries(accountsList, entries, messagesBySession, now);
  assert.deepEqual(series.accounts, ['lea', 'tom', 'zoe']);
  assert.equal(series.days.length, 30);
  assert.deepEqual(series.days[0], {
    date: '2026-11-26',
    byAccount: { lea: 17 },
    total: 17,
  });
  assert.deepEqual(series.days[28], { date: '2026-12-24', byAccount: {}, total: 0 });
  assert.deepEqual(series.days[29], {
    date: '2026-12-25',
    byAccount: { lea: 25 },
    total: 25,
  });
  assert.equal(series.accountTotals.lea, 42);
  assert.equal(series.accountTotals.tom, 0);
  assert.equal(series.accountTotals.zoe, 0);
  assert.equal(series.total, 42);
  assert.equal(series.maxDay, 25);
  assert.equal(series.days.reduce((sum, day) => sum + day.total, 0), series.total);
});

test('usage 0.24.0 : rendu SVG (barres empilees, legende, axe, accessibilite, echappement)', () => {
  assert.equal(formatCompactTokens(0), '0');
  assert.equal(formatCompactTokens(950), '950');
  assert.equal(formatCompactTokens(1500), '1,5 k');
  assert.equal(formatCompactTokens(12345), '12,3 k');
  assert.equal(formatCompactTokens(150000), '150 k');
  assert.equal(formatCompactTokens(2000000), '2 M');

  assert.equal(renderAdminUsageChart(null), '');
  const unavailable = renderAdminUsageChart({ available: false, series: null });
  assert.match(unavailable, /Évolution indisponible/);
  assert.ok(!unavailable.includes('<svg'));

  const now = Date.parse('2026-12-25T12:00:00Z');
  const empty = buildUsageSeries(
    [{ username: 'lea', threads: [], hiddenThreads: [] }],
    new Map(),
    new Map(),
    now,
  );
  const emptyHtml = renderAdminUsageChart({ available: true, series: empty });
  assert.match(emptyHtml, /Aucune consommation de tokens sur les 30 derniers jours/);
  assert.ok(!emptyHtml.includes('<svg'));

  const hostile = 'lea<script>"&';
  const accountsList = [
    { username: hostile, threads: [{ opencodeSessionId: 's1' }], hiddenThreads: [] },
    { username: 'tom', threads: [{ opencodeSessionId: 's2' }], hiddenThreads: [] },
  ];
  const entries = new Map([
    ['s1', { id: 's1', tokens: {}, time: { created: now, updated: now } }],
    ['s2', { id: 's2', tokens: {}, time: { created: now, updated: now } }],
  ]);
  const mk = (ms, total) =>
    parseOpencodeUsageMessage({
      type: 'assistant',
      finish: 'stop',
      time: { created: ms },
      tokens: { input: total },
    });
  const today = Date.parse('2026-12-25T09:00:00Z');
  const series = buildUsageSeries(
    accountsList,
    entries,
    new Map([
      ['s1', [mk(today, 25)]],
      ['s2', [mk(today, 100)]],
    ]),
    now,
  );
  const html = renderAdminUsageChart({ available: true, series });
  assert.match(html, /<figure class="admin-usage-chart">/);
  assert.match(html, /<figcaption>Évolution des tokens par jour et par compte/);
  assert.match(
    html,
    /<svg class="admin-usage-svg" viewBox="0 0 380 250" role="img" aria-labelledby="usage-chart-title usage-chart-desc">/,
  );
  assert.match(html, /<title id="usage-chart-title">/);
  assert.match(html, /<desc id="usage-chart-desc">/);
  assert.equal([...html.matchAll(/<g class="usage-chart-day" data-date="/g)].length, 30);
  assert.match(html, /class="usage-chart-axis"/);
  assert.match(html, /class="usage-chart-grid"/);
  assert.match(html, /usage-chart-y-label/);
  assert.match(html, /usage-chart-x-label/);
  // Legende texte par compte + nom echappe (jamais de balise brute).
  assert.match(html, /class="admin-chart-legend"/);
  assert.ok(html.includes('lea&lt;script&gt;&quot;&amp;'));
  assert.ok(!html.includes('<script>'));
  assert.match(html, /<span class="muted">\(25 tokens\)<\/span>/);
  assert.match(html, /<span class="muted">\(100 tokens\)<\/span>/);
  // Tableau textuel accessible repliable.
  assert.match(html, /<details class="admin-chart-data">/);
  assert.match(
    html,
    /<table class="admin-table admin-chart-table" role="table" aria-label="Données du graphique d'évolution des tokens">/,
  );
  assert.match(
    html,
    /<thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Date<\/th>/,
  );
  assert.match(html, /<tbody role="rowgroup"><tr role="row">/);
  assert.match(html, /<th scope="row" role="rowheader" data-label="Date">25\/12\/2026<\/th>/);
  assert.match(html, /<td role="cell" data-label="Total">/);

  // Hauteurs proportionnelles et empilement (tom au-dessus de lea).
  const rects = [
    ...html.matchAll(
      /<rect class="usage-chart-seg (chart-c\d)" data-account="([^"]*)" data-date="([^"]*)" x="[^"]*" y="([^"]*)" width="[^"]*" height="([^"]*)">/g,
    ),
  ];
  assert.equal(rects.length, 2);
  const lea = rects.find((m) => m[2].includes('lea'));
  const tom = rects.find((m) => m[2] === 'tom');
  assert.ok(lea && tom);
  const hLea = Number(lea[5]);
  const hTom = Number(tom[5]);
  assert.ok(hLea > 0 && hTom > 0);
  assert.ok(Math.abs(hTom / hLea - 4) < 0.02, `ratio hauteurs ${hTom}/${hLea}`);
  assert.ok(Number(tom[4]) < Number(lea[4]), 'tom empile au-dessus de lea');
  // Segment avec <title> jour + compte + tokens.
  assert.match(html, /<title>25\/12\/2026 · tom : 100 tokens<\/title>/);
});

test('usage 0.24.0 : /admin graphique, pagination messages desc/curseur, cache, admin seul', async () => {
  const harness = await startPortal({ portal: { usageCacheMs: 1000 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(tom, 'tom', 'tom-password-12345', harness.clock.time);

    const leaThread = await createThread(lea);
    const leaSession = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    const tomThread = await createThread(tom);
    const tomSession = readAccounts(harness).accounts.tom.threads[0].opencodeSessionId;
    assert.equal((await deleteThread(tom, tomThread.data.thread.id)).status, 200);

    const clockNow = harness.clock.time;
    const startMs = localDayStartMs(usageWindowDays(clockNow)[0]);
    assert.ok(startMs < clockNow);
    harness.fake.sessionList = () => ({
      data: [
        {
          id: leaSession,
          title: 'SECRET-TITRE-LEA',
          time: { created: clockNow - 10000, updated: clockNow },
          tokens: { input: 25, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        {
          id: tomSession,
          title: 'SECRET-TITRE-TOM',
          time: { created: clockNow - 10000, updated: clockNow },
          tokens: { input: 100, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      ],
      cursor: { previous: '', next: '' },
    });
    const assistantPage = (count, baseTime, cursorOut) => ({
      data: Array.from({ length: count }, (_, i) => ({
        type: 'assistant',
        finish: 'stop',
        agent: 'SECRET-AGENT',
        model: { id: 'SECRET-MODELE' },
        content: [{ type: 'text', text: 'SECRET-CONTENU' }],
        time: { created: baseTime - i * 1000, completed: baseTime - i * 1000 + 5 },
        tokens: {
          input: i === 0 ? 1 : 0,
          output: i === 0 ? 2 : 0,
          reasoning: i === 0 ? 3 : 0,
          cache: { read: i === 0 ? 4 : 0, write: i === 0 ? 5 : 0 },
        },
      })),
      cursor: { previous: '', next: cursorOut },
    });
    harness.fake.messageHandler = (sessionId, record) => {
      const params = new URLSearchParams(record.search);
      if (sessionId === leaSession) {
        if (!params.get('cursor')) {
          return { status: 200, body: assistantPage(200, clockNow, 'NEXT1') };
        }
        if (params.get('cursor') === 'NEXT1') {
          return {
            status: 200,
            body: {
              data: [
                {
                  type: 'assistant',
                  finish: 'stop',
                  time: { created: clockNow - 300000, completed: clockNow - 299000 },
                  tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                  content: [{ type: 'text', text: 'SECRET-CONTENU-2' }],
                },
                {
                  type: 'assistant',
                  finish: 'stop',
                  time: { created: startMs - 1000 },
                  tokens: { input: 999 },
                },
              ],
              cursor: { previous: '', next: 'IGNORED' },
            },
          };
        }
        return { status: 404, body: { error: 'unexpected cursor' } };
      }
      if (sessionId === tomSession) {
        return {
          status: 200,
          body: {
            data: [
              {
                type: 'assistant',
                finish: 'stop',
                time: { created: clockNow - 1000, completed: clockNow - 900 },
                tokens: { input: 100, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              },
            ],
            cursor: { previous: '', next: 'SHOULD_NOT_FOLLOW' },
          },
        };
      }
      return { status: 404, body: { error: 'unexpected session' } };
    };

    harness.clock.time += 1001; // expire les caches remplis par les GET /admin precedents
    const before = harness.fake.requests.length;
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.match(page.text, /<figure class="admin-usage-chart">/);
    assert.match(page.text, /<svg class="admin-usage-svg"/);
    const today = usageDayKey(clockNow);
    const dayGroup = page.text.match(
      new RegExp(`<g class="usage-chart-day" data-date="${today}">([\\s\\S]*?)</g>`),
    );
    assert.ok(dayGroup, 'groupe du jour present');
    const segs = [
      ...dayGroup[1].matchAll(
        /<rect class="usage-chart-seg (chart-c\d)" data-account="([^"]*)"[^>]*height="([^"]*)"/g,
      ),
    ];
    assert.deepEqual(segs.map((m) => m[2]).sort(), ['lea', 'tom']);
    const heights = Object.fromEntries(segs.map((m) => [m[2], Number(m[3])]));
    assert.ok(Math.abs(heights.tom / heights.lea - 4) < 0.02, 'hauteurs proportionnelles 100/25');
    // Totaux : 25 (lea, somme des 5 champs + page 2) et 100 (tom masque).
    assert.match(page.text, /lea <span class="muted">\(25 tokens\)<\/span>/);
    assert.match(page.text, /tom <span class="muted">\(100 tokens\)<\/span>/);
    // Aucun contenu, titre, modele ni identifiant de session n'est rendu.
    for (const forbidden of [
      'SECRET-TITRE-LEA',
      'SECRET-TITRE-TOM',
      'SECRET-CONTENU',
      'SECRET-MODELE',
      'SECRET-AGENT',
      leaSession,
      tomSession,
    ]) {
      assert.ok(!page.text.includes(forbidden), `ne doit pas fuiter ${forbidden}`);
    }
    // Un seul GET /api/session (index partage usage + serie) ; messages desc.
    const reqs = harness.fake.requests.slice(before);
    const listReqs = reqs.filter((r) => r.method === 'GET' && r.path === '/api/session');
    assert.equal(listReqs.length, 1, 'index de sessions partage');
    assert.ok(!reqs.some((r) => r.method === 'POST' || r.method === 'DELETE'));
    const msgReqs = reqs.filter((r) => r.method === 'GET' && /\/message$/.test(r.path));
    assert.equal(
      msgReqs.length,
      3,
      '2 pages lea + 1 page tom, pas de page vide ni curseur court suivi',
    );
    const leaReqs = msgReqs.filter((r) => r.path === `/api/session/${leaSession}/message`);
    assert.equal(leaReqs.length, 2);
    const first = new URLSearchParams(leaReqs[0].search);
    assert.equal(first.get('order'), 'desc');
    assert.equal(first.get('limit'), '200');
    assert.equal(first.get('type'), 'assistant');
    assert.equal(first.get('cursor'), null);
    const second = new URLSearchParams(leaReqs[1].search);
    assert.equal(second.get('cursor'), 'NEXT1');
    assert.equal(second.get('type'), 'assistant');
    assert.equal(second.get('order'), null, 'order interdit avec cursor');
    const tomReqs = msgReqs.filter((r) => r.path === `/api/session/${tomSession}/message`);
    assert.equal(tomReqs.length, 1, 'page courte : curseur non suivi');

    // Cache : second chargement sans nouvelle requete messages ni liste.
    const atCache = harness.fake.requests.length;
    const cached = await admin.get('/admin');
    assert.equal(cached.status, 200);
    assert.match(cached.text, /admin-usage-chart/);
    assert.equal(harness.fake.requests.length, atCache, 'cache memoire : aucun appel supplementaire');

    // TTL expire : nouvelle lecture des messages.
    harness.clock.time += 1001;
    await admin.get('/admin');
    const refreshMsgs = harness.fake.requests
      .slice(atCache)
      .filter((r) => r.method === 'GET' && /\/message$/.test(r.path));
    assert.equal(refreshMsgs.length, 3, 'lecture retentee apres le TTL');

    // Acces reserve : membre 403, anonyme redirige.
    assert.equal((await lea.get('/admin')).status, 403);
    assert.equal((await makeClient(harness.baseUrl).get('/admin')).status, 303);
    assert.ok(leaThread && leaSession);
  } finally {
    await harness.close();
  }
});

test('usage 0.24.0 : serie indisponible (erreur, timeout, boucle) sans casser le tableau', async () => {
  const harness = await startPortal({
    portal: { usageCacheMs: 1000, usageSeriesTimeoutMs: 150, adminUsageTotalMs: 5000 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    await createThread(lea);
    const leaSession = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    const now = harness.clock.time;
    harness.fake.sessionList = () => ({
      data: [
        {
          id: leaSession,
          title: 'SECRET-TITRE',
          time: { created: now - 1000, updated: now },
          tokens: { input: 42, output: 8, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      ],
      cursor: { previous: '', next: '' },
    });
    const rowValues = (text) => {
      const match = text.match(
        /<tr class="admin-usage-row" data-account="lea"[^>]*>([\s\S]*?)<\/tr>/,
      );
      assert.ok(match);
      return [...match[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1]);
    };
    const assertDegraded = (text) => {
      assert.match(text, /Usage par compte/);
      assert.deepEqual(rowValues(text), ['1', '42', '8', '0', '0', '0', '50']);
      assert.match(text, /Évolution indisponible/);
      assert.ok(!text.includes('<svg class="admin-usage-svg"'));
      assert.ok(!text.includes('SECRET-TITRE'));
      assert.match(text, /Créer un compte membre/);
    };

    // (a) Erreur HTTP sur les messages : tableau intact, figure indisponible.
    harness.fake.messageHandler = () => ({ status: 500, body: { error: 'SECRET-ERREUR' } });
    harness.clock.time += 1001;
    const errored = await admin.get('/admin');
    assert.equal(errored.status, 200);
    assertDegraded(errored.text);
    assert.ok(!errored.text.includes('SECRET-ERREUR'));
    const afterError = harness.fake.requests.length;
    // Echec non mis en cache : un second chargement retente.
    harness.clock.time += 1001;
    await admin.get('/admin');
    assert.ok(
      harness.fake.requests.slice(afterError).some((r) => /\/message$/.test(r.path)),
      'echec retente',
    );

    // (b) Timeout (delai 400 ms > budget serie 150 ms) : borne et degrade.
    harness.fake.messageHandler = () => ({
      delay: 400,
      status: 200,
      body: { data: [], cursor: { next: '' } },
    });
    harness.clock.time += 1001;
    const beforeSlow = harness.fake.requests.length;
    const startedAt = Date.now();
    const slow = await admin.get('/admin');
    const elapsed = Date.now() - startedAt;
    assert.equal(slow.status, 200);
    assertDegraded(slow.text);
    assert.ok(elapsed < 380, `budget serie respecte (${elapsed} ms)`);
    assert.ok(
      harness.fake.requests.slice(beforeSlow).some((r) => /\/message$/.test(r.path)),
    );

    // (c) Curseur en boucle : 2 requetes max puis indisponible.
    harness.fake.messageHandler = () => ({
      status: 200,
      body: {
        data: Array.from({ length: 200 }, (_, i) => ({
          type: 'assistant',
          finish: 'stop',
          time: { created: now - i * 1000 },
          tokens: { input: 0 },
        })),
        cursor: { previous: '', next: 'LOOP' },
      },
    });
    harness.clock.time += 1001;
    const beforeLoop = harness.fake.requests.length;
    const loop = await admin.get('/admin');
    assert.equal(loop.status, 200);
    assertDegraded(loop.text);
    assert.equal(
      harness.fake.requests
        .slice(beforeLoop)
        .filter((r) => /\/message$/.test(r.path)).length,
      2,
      'boucle de curseur bornee a deux requetes',
    );
  } finally {
    await harness.close();
  }
});

test('usage 0.24.0 : /admin mobile — data-label, thead conserve, CSS cartes 859 px et SVG', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    // Deux tableaux admin avec wrapper, classe dediee et roles ARIA explicites.
    assert.match(
      page.text,
      /<div class="table-wrap admin-table-wrap"><table class="admin-table" role="table">/,
    );
    assert.match(
      page.text,
      /<caption class="muted">Comptes du portail familial et actions d'administration\.<\/caption>/,
    );
    const usageSection = page.text.slice(page.text.indexOf('<section class="admin-usage"'));
    assert.match(
      usageSection,
      /<div class="table-wrap admin-table-wrap"><table class="admin-table" role="table">/,
    );
    assert.match(
      usageSection,
      /<caption class="muted">Compteurs de tokens déclarés par l'API OpenCode, aucun contenu de message\.<\/caption>/,
    );
    // Header accessible conserve (thead non supprime) + roles explicites.
    assert.match(
      page.text,
      /<thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Compte<\/th><th scope="col" role="columnheader">Rôle<\/th><th scope="col" role="columnheader">État<\/th><th scope="col" role="columnheader">MFA<\/th><th scope="col" role="columnheader">Discussions<\/th><th scope="col" role="columnheader">Actions<\/th><\/tr><\/thead>/,
    );
    assert.match(
      page.text,
      /<tbody role="rowgroup"><tr role="row">/,
    );
    assert.match(
      usageSection,
      /<thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Compte<\/th><th scope="col" role="columnheader">Sessions<\/th><th scope="col" role="columnheader">Entrée<\/th>/,
    );
    assert.match(usageSection, /<tbody role="rowgroup">/);
    assert.match(
      usageSection,
      /<tr class="admin-usage-row" data-account="lea" role="row">/,
    );
    assert.match(usageSection, /<tfoot role="rowgroup"><tr class="admin-usage-total" role="row">/);
    // Comptes : chaque cellule porte data-label + role=cell.
    for (const label of ['Compte', 'Rôle', 'État', 'MFA', 'Discussions']) {
      assert.match(
        page.text,
        new RegExp(`<td role="cell" data-label="${label}">`),
        `comptes ${label}`,
      );
    }
    assert.match(page.text, /<td class="actions" data-label="Actions" role="cell">/);
    // Usage : ligne compte et ligne Total (scope=row + role=rowheader).
    for (const label of [
      'Sessions',
      'Entrée',
      'Sortie',
      'Raisonnement',
      'Cache lu',
      'Cache écrit',
      'Total',
    ]) {
      assert.ok(
        usageSection.includes(`<td role="cell" data-label="${label}">`),
        `usage ${label}`,
      );
    }
    assert.match(usageSection, /<th scope="row" role="rowheader" data-label="Compte">lea<\/th>/);
    assert.match(usageSection, /<th scope="row" role="rowheader" data-label="Compte">Total<\/th>/);
    // Aucune cellule admin sans role explicite, aucun conflit avec scope.
    const adminBody = page.text.slice(
      page.text.indexOf('<h2 class="admin-section-title">Gestion des comptes</h2>'),
      page.text.indexOf('<h2 class="admin-section-title">Créer un compte membre</h2>'),
    );
    assert.equal([...adminBody.matchAll(/<th scope="col">/g)].length, 0);
    assert.equal([...adminBody.matchAll(/<th scope="col" role="columnheader">/g)].length, 14);
    assert.equal([...adminBody.matchAll(/<th scope="row">/g)].length, 0);
    assert.equal([...adminBody.matchAll(/<th scope="row" role="rowheader"/g)].length, 3);
    assert.equal([...adminBody.matchAll(/<td(?![^>]*role="cell")/g)].length, 0);
    assert.equal([...adminBody.matchAll(/<tr(?![^>]*role="row")/g)].length, 0);
    assert.equal([...adminBody.matchAll(/<table(?![^>]*role="table")/g)].length, 0);

    // CSS : bloc mobile <= 859 px en cartes, thead masque visuellement (pas
    // display:none), libelles ::before, actions pleine largeur >= 44 px,
    // wrapper sans scroll horizontal, graphique responsive, themes sombres.
    const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
    assert.match(cssText, /main > \.table-wrap \{\n  flex-shrink: 0;\n\}/);
    const start = cssText.indexOf('/* Administration mobile (ADR-0092)');
    assert.ok(start >= 0, 'bloc mobile admin present');
    const block = cssText.slice(
      start,
      cssText.indexOf('@media (prefers-reduced-motion: reduce)', start),
    );
    assert.match(block, /@media \(max-width: 859px\)/);
    assert.match(block, /\.admin-table-wrap \{\n    overflow-x: visible;/);
    assert.match(
      block,
      /\.admin-table thead \{\n    position: absolute;[\s\S]*?clip: rect\(0, 0, 0, 0\);/,
    );
    assert.ok(!/\.admin-table thead \{[^}]*display: none/.test(block));
    assert.match(
      block,
      /\.admin-table td\[data-label\]::before,\n  \.admin-table th\[data-label\]::before \{\n    content: attr\(data-label\);/,
    );
    assert.match(block, /\.admin-table td\.actions,\n  \.admin-table th\.actions \{\n    min-width: 0;/);
    assert.match(block, /\.admin-table \.action button,[\s\S]*?min-height: 44px;/);
    assert.match(block, /\.admin-usage-svg \{\n    max-width: 100%;\n  \}/);
    assert.match(cssText, /--chart-1: #1d4ed8;/);
    assert.match(cssText, /--chart-1: #60a5fa;/);
    assert.match(cssText, /\.admin-usage-svg \{[\s\S]*?max-width: 560px;/);
  } finally {
    await harness.close();
  }
});

test('usage 0.24.0 : graphique au-dela de 8 comptes, motifs SVG distincts', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  const today = Date.parse('2026-12-25T09:00:00Z');
  const accountsList = Array.from({ length: 17 }, (_, index) => ({
    username: `u${String(index).padStart(2, '0')}`,
    threads: [{ opencodeSessionId: `s${index}` }],
    hiddenThreads: [],
  }));
  const entries = new Map(
    accountsList.map((_, index) => [
      `s${index}`,
      { id: `s${index}`, tokens: {}, time: { created: now, updated: now } },
    ]),
  );
  const messagesBySession = new Map(
    accountsList.map((_, index) => [
      `s${index}`,
      [
        parseOpencodeUsageMessage({
          type: 'assistant',
          finish: 'stop',
          time: { created: today },
          tokens: { input: 10 + index },
        }),
      ],
    ]),
  );
  const series = buildUsageSeries(accountsList, entries, messagesBySession, now);
  const html = renderAdminUsageChart({ available: true, series });
  assert.match(html, /<defs><pattern id="usage-chart-p-1" /);
  assert.match(html, /<pattern id="usage-chart-p-2" /);
  assert.match(html, /un motif au-delà de huit comptes/);
  // 17 comptes : 17 segments de base, 9 surimpressions (index 8..16).
  const baseSegments = [
    ...html.matchAll(
      /<rect class="usage-chart-seg (chart-c\d)" data-account="([^"]*)" data-date="[^"]*"(?: data-pattern="([^"]*)")? x="/g,
    ),
  ];
  assert.equal(baseSegments.length, 17);
  const combos = new Set(baseSegments.map((m) => `${m[1]}|${m[3] || 'solid'}`));
  assert.equal(combos.size, 17, 'combinaisons couleur+motif uniques');
  const overlays = [
    ...html.matchAll(
      /<rect class="usage-chart-hatch-overlay" data-account="([^"]*)" data-date="[^"]*" data-pattern="(usage-chart-p-\d+)"/g,
    ),
  ];
  assert.equal(overlays.length, 9);
  assert.equal(overlays.filter((m) => m[2] === 'usage-chart-p-1').length, 8);
  assert.equal(overlays.filter((m) => m[2] === 'usage-chart-p-2').length, 1);
  // Surimpressions alignees sur leur segment (mêmes x/y/width/height).
  const segGeom = new Map(
    [
      ...html.matchAll(
        /<rect class="usage-chart-seg [^"]*" data-account="([^"]*)" data-date="([^"]*)"[^>]* x="([^"]*)" y="([^"]*)" width="([^"]*)" height="([^"]*)"/g,
      ),
    ].map((m) => [`${m[1]}|${m[2]}`, [m[3], m[4], m[5], m[6]]]),
  );
  for (const matchOverlay of html.matchAll(
    /<rect class="usage-chart-hatch-overlay" data-account="([^"]*)" data-date="([^"]*)" data-pattern="[^"]*" x="([^"]*)" y="([^"]*)" width="([^"]*)" height="([^"]*)"/g,
  )) {
    const key = `${matchOverlay[1]}|${matchOverlay[2]}`;
    assert.deepEqual(
      [matchOverlay[3], matchOverlay[4], matchOverlay[5], matchOverlay[6]],
      segGeom.get(key),
      `surimpression alignee ${key}`,
    );
  }
  const byUser = Object.fromEntries(
    baseSegments.map((m) => [m[2], { color: m[1], pattern: m[3] || '' }]),
  );
  // Index 0 et 8 partagent la couleur chart-c1 mais pas le motif.
  assert.equal(byUser.u00.color, 'chart-c1');
  assert.equal(byUser.u00.pattern, '');
  assert.equal(byUser.u08.color, 'chart-c1');
  assert.equal(byUser.u08.pattern, 'usage-chart-p-1');
  assert.equal(byUser.u16.color, 'chart-c1');
  assert.equal(byUser.u16.pattern, 'usage-chart-p-2');
  // Legende : 8 aplats + 9 motifs avec des ids uniques et surs.
  const legendStart = html.indexOf('<ul class="admin-chart-legend">');
  const legend = html.slice(legendStart, html.indexOf('</ul>', legendStart));
  assert.equal(
    [...legend.matchAll(/<span class="admin-chart-swatch chart-c\d" aria-hidden="true"><\/span>/g)]
      .length,
    8,
  );
  assert.equal([...legend.matchAll(/admin-chart-swatch-pattern/g)].length, 9);
  const legendIds = [
    ...legend.matchAll(/<pattern id="(usage-chart-legend-p-\d+)"/g),
  ].map((m) => m[1]);
  assert.equal(legendIds.length, 9);
  assert.equal(new Set(legendIds).size, 9);
  assert.ok(legendIds.every((id) => /^usage-chart-legend-p-\d+$/.test(id)));
  assert.equal([...legend.matchAll(/ data-pattern="usage-chart-p-\d+"/g)].length, 9);
});

test('usage 0.24.0 : graduations Y entieres, croissantes et alignees sur la grille', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  const today = Date.parse('2026-12-25T09:00:00Z');
  const renderFor = (amount) => {
    const accountsList = [
      { username: 'lea', threads: [{ opencodeSessionId: 's' }], hiddenThreads: [] },
    ];
    const entries = new Map([
      ['s', { id: 's', tokens: {}, time: { created: now, updated: now } }],
    ]);
    const message = parseOpencodeUsageMessage({
      type: 'assistant',
      finish: 'stop',
      time: { created: today },
      tokens: { input: amount },
    });
    const series = buildUsageSeries(
      accountsList,
      entries,
      new Map([['s', [message]]]),
      now,
    );
    return renderAdminUsageChart({ available: true, series });
  };
  const labelsOf = (html) =>
    [
      ...html.matchAll(
        /<text class="usage-chart-y-label" x="[^"]*" y="([^"]*)" text-anchor="end" dy="3">([^<]*)<\/text>/g,
      ),
    ].map((m) => ({ y: Number(m[1]), text: m[2] }));
  const linesOf = (html) =>
    [
      ...html.matchAll(
        /<line class="usage-chart-grid" x1="[^"]*" y1="([^"]*)" x2="[^"]*" y2="([^"]*)"><\/line>/g,
      ),
    ].map((m) => ({ y1: Number(m[1]), y2: Number(m[2]) }));
  const parseCompact = (text) => {
    const parts = text.replace(/\u00a0/g, ' ').split(' ');
    const num = Number(parts[0].replace(',', '.'));
    const unit = parts[1] || '';
    return num * (unit === 'k' ? 1e3 : unit === 'M' ? 1e6 : 1);
  };
  // Petits volumes : echelle minimale 4, libelles entiers 0..4.
  for (const amount of [1, 2, 3]) {
    const html = renderFor(amount);
    const labels = labelsOf(html);
    assert.equal(labels.length, 5, `5 graduations pour max ${amount}`);
    assert.deepEqual(labels.map((label) => label.text), ['0', '1', '2', '3', '4']);
    const lines = linesOf(html);
    assert.equal(lines.length, 5);
    assert.deepEqual(labels.map((label) => label.y), lines.map((line) => line.y1));
  }
  // Autres volumes (dont max = 4 et tres grand) : croissants, uniques, alignes.
  for (const amount of [4, 5, 12, 2500000, 2000000000]) {
    const html = renderFor(amount);
    const labels = labelsOf(html);
    assert.equal(labels.length, 5, `5 graduations pour max ${amount}`);
    const values = labels.map((label) => parseCompact(label.text));
    for (let index = 1; index < values.length; index += 1) {
      assert.ok(
        values[index] > values[index - 1],
        `libelles strictement croissants pour max ${amount}: ${labels.map((l) => l.text)}`,
      );
    }
    assert.equal(new Set(labels.map((label) => label.text)).size, 5);
    const lines = linesOf(html);
    assert.equal(lines.length, 5);
    assert.deepEqual(labels.map((label) => label.y), lines.map((line) => line.y1));
  }
});

// ---------------------------------------------------------------------------
// 0.27.0 — ADR-0095 : serie 30 jours en lectures paralleles bornees entre
// sessions, plafonds releves (200 pages, 12 s / 16 s).
// ---------------------------------------------------------------------------

// Prepare un compte admin deja enrole et des comptes membres portant chacun N
// fils (donc N sessions OpenCode mappees), pour depasser les anciens plafonds
// sans 85 creations d'API. Retourne les identifiants de session dans l'ordre.
function seedThreadAccounts({ dataDir, adminPassword, members, sessionBase }) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dataDir, 0o700);
  const ts = new Date(TEST_TIME).toISOString();
  const accounts = Object.create(null);
  accounts.admin = {
    username: 'admin',
    displayName: 'Administrateur',
    role: 'admin',
    active: true,
    password: scryptRecord(adminPassword),
    totp: null,
    backupCodes: [],
    sessionEpoch: 1,
    opencodeSessionId: null,
    threads: [],
    createdAt: ts,
    updatedAt: ts,
  };
  const sessionIds = [];
  for (const [index, spec] of members.entries()) {
    const threads = [];
    for (let t = 0; t < spec.count; t += 1) {
      const suffix = `${index}${String(t).padStart(2, '0')}`;
      const id = `ses_${sessionBase}_${suffix}`;
      sessionIds.push(id);
      threads.push({
        id: `thread${sessionBase}${suffix}`,
        opencodeSessionId: id,
        title: `Fil ${t + 1}`,
        createdAt: ts,
        lastAt: ts,
      });
    }
    accounts[spec.username] = {
      username: spec.username,
      displayName: spec.username,
      role: 'member',
      active: true,
      password: scryptRecord(MEMBER_PASSWORD),
      totp: null,
      backupCodes: [],
      sessionEpoch: 1,
      opencodeSessionId: threads.length ? threads[threads.length - 1].opencodeSessionId : null,
      threads,
      createdAt: ts,
      updatedAt: ts,
    };
  }
  fs.writeFileSync(
    path.join(dataDir, 'accounts.json'),
    JSON.stringify({ version: 1, accounts }, null, 2) + '\n',
    { mode: 0o600 },
  );
  fs.chmodSync(path.join(dataDir, 'accounts.json'), 0o600);
  return sessionIds;
}

// Installe un faux OpenCode qui compte les requetes de messages simultanees.
// `barrier` : nombre de requetes simultanement en vol attendu avant de liberer
// les reponses, avec un delai de surete `safetyMs` (jamais une pause courte :
// une implementation sequentielle laisse la surete expirer et echoue la borne,
// au lieu de produire un faux echec sur une machine CI chargee). Le minuteur
// de surete ne s'arme qu'a la PREMIERE requete de messages : l'installation du
// faux et la connexion/TOTP de l'admin (scrypt) ne le declenchent jamais.
// `failSession`/`failDelayMs` : reponse HTTP 500 retardee pour une session.
// `pagesFor(sessionId, curseur)` : pages renvoyees (defaut : page courte).
function installMessageFake(harness, sessionIds, options = {}) {
  const {
    pauseMs = 0,
    barrier = 0,
    safetyMs = 1500,
    failSession = null,
    failDelayMs = 0,
    pagesFor = null,
  } = options;
  const clockNow = harness.clock.time;
  const stats = {
    inFlight: 0,
    maxInFlight: 0,
    starts: [],
    total: 0,
    firstStart: 0,
    safetyFired: false,
    barrierMet: barrier <= 1,
  };
  let releaseGate = () => {};
  const gate =
    barrier > 1
      ? new Promise((resolve) => {
          releaseGate = resolve;
        })
      : Promise.resolve();
  let safetyTimer = null;
  const armSafety = () => {
    if (barrier <= 1 || safetyTimer || stats.barrierMet) return;
    safetyTimer = setTimeout(() => {
      if (!stats.barrierMet) {
        stats.safetyFired = true;
        releaseGate();
      }
    }, safetyMs);
    if (typeof safetyTimer.unref === 'function') safetyTimer.unref();
  };
  const assistantMessage = (created) => ({
    type: 'assistant',
    finish: 'stop',
    time: { created, completed: created + 100 },
    tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  const defaultOutcome = () => ({
    status: 200,
    body: {
      data: [assistantMessage(clockNow - 500)],
      cursor: { previous: '', next: 'SHOULD_NOT_FOLLOW' },
    },
  });
  harness.fake.sessionList = () => ({
    data: sessionIds.map((id) => ({
      id,
      title: 'SECRET-TITRE',
      time: { created: clockNow - 5000, updated: clockNow },
      tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })),
    cursor: { previous: '', next: '' },
  });
  harness.fake.messageHandler = async (sessionId, record) => {
    const params = new URLSearchParams(record.search);
    stats.total += 1;
    const startedAtMs = Date.now();
    stats.starts.push(startedAtMs);
    if (!stats.firstStart) stats.firstStart = startedAtMs;
    stats.inFlight += 1;
    if (stats.inFlight > stats.maxInFlight) stats.maxInFlight = stats.inFlight;
    try {
      if (barrier > 1 && !stats.barrierMet) {
        armSafety();
        if (stats.inFlight >= barrier) {
          stats.barrierMet = true;
          if (safetyTimer) clearTimeout(safetyTimer);
          releaseGate();
        }
        await gate;
      }
      if (failSession && sessionId === failSession) {
        if (failDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, failDelayMs));
        return { status: 500, body: { error: 'SECRET-ERREUR' } };
      }
      if (pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
      if (typeof pagesFor === 'function') {
        return pagesFor(sessionId, params.get('cursor') || '');
      }
      return defaultOutcome();
    } finally {
      stats.inFlight -= 1;
    }
  };
  return stats;
}

test('usage 0.27.0 : constantes — concurrence bornee et plafonds releves', () => {
  assert.equal(USAGE_SERIES_CONCURRENCY, 4);
  assert.equal(USAGE_SERIES_MAX_PAGES, 200);
  assert.equal(DEFAULT_USAGE_SERIES_TIMEOUT_MS, 12000);
  assert.equal(DEFAULT_ADMIN_USAGE_TOTAL_MS, 16000);
});

test('usage 0.27.0 : 85 sessions lues en entier, au-dela de l ancien plafond de 80', async () => {
  let sessionIds = [];
  const harness = await startPortal({
    seed({ dataDir }) {
      sessionIds = seedThreadAccounts({
        dataDir,
        adminPassword: ADMIN_PASSWORD,
        members: [
          { username: 'm1', count: 17 },
          { username: 'm2', count: 17 },
          { username: 'm3', count: 17 },
          { username: 'm4', count: 17 },
          { username: 'm5', count: 17 },
        ],
        sessionBase: 'many',
      });
    },
  });
  try {
    assert.equal(sessionIds.length, 85);
    installMessageFake(harness, sessionIds);
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    const before = harness.fake.requests.length;
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.match(page.text, /<figure class="admin-usage-chart">/);
    assert.match(page.text, /<svg class="admin-usage-svg"/);
    assert.ok(!page.text.includes('Évolution indisponible'));
    assert.ok(!page.text.includes('SECRET-TITRE'));
    const msgReqs = harness.fake.requests
      .slice(before)
      .filter((r) => r.method === 'GET' && /\/message$/.test(r.path));
    assert.equal(msgReqs.length, 85, 'une page courte par session, curseur non suivi');
    assert.ok(msgReqs.length > 80, 'les 85 sessions sont lues au-dela de l ancien plafond');
    // Legende : 17 sessions x 10 tokens = 170 par compte ; 5 x 170 = 850 au total.
    for (const username of ['m1', 'm2', 'm3', 'm4', 'm5']) {
      assert.ok(
        page.text.includes(`${username} <span class="muted">(170 tokens)</span>`),
        `legende ${username}`,
      );
    }
    assert.match(page.text, /Total 850 tokens/);
  } finally {
    await harness.close();
  }
});

test('usage 0.27.0 : concurrence bornee (jamais plus de N en vol) et deadline respectee', async () => {
  let sessionIds = [];
  const seed = ({ dataDir }) => {
    sessionIds = seedThreadAccounts({
      dataDir,
      adminPassword: ADMIN_PASSWORD,
      members: [
        { username: 'c1', count: 20 },
        { username: 'c2', count: 20 },
      ],
      sessionBase: 'conc',
    });
  };
  // (1) Serie complete, barriere deterministe : le faux serveur retient ses
  // reponses tant que les N requetes du pool ne sont pas simultanement en vol
  // (delai de surete seulement, aucune pause courte). Une implementation
  // sequentielle comme un pool reduit a moins de N workers laissent la surete
  // expirer et echouent la borne.
  const okHarness = await startPortal({ seed });
  try {
    assert.equal(sessionIds.length, 40);
    const stats = installMessageFake(okHarness, sessionIds, {
      barrier: USAGE_SERIES_CONCURRENCY,
    });
    const admin = makeClient(okHarness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, okHarness.clock.time);
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.match(page.text, /<svg class="admin-usage-svg"/);
    assert.ok(!page.text.includes('Évolution indisponible'));
    assert.equal(stats.total, 40, 'une page par session');
    assert.ok(stats.barrierMet, 'barriere de concurrence franchie');
    assert.ok(!stats.safetyFired, 'aucune attente de surete : lecture reellement parallele');
    assert.ok(
      stats.maxInFlight <= USAGE_SERIES_CONCURRENCY,
      `jamais plus de ${USAGE_SERIES_CONCURRENCY} requetes en vol (vu ${stats.maxInFlight})`,
    );
    assert.equal(
      stats.maxInFlight,
      USAGE_SERIES_CONCURRENCY,
      `le pool remplit ses ${USAGE_SERIES_CONCURRENCY} creneaux (vu ${stats.maxInFlight})`,
    );
    assert.equal(stats.inFlight, 0, 'plus aucune requete en vol apres la reponse');
  } finally {
    await okHarness.close();
  }
  // (2) Budget serie 250 ms, 40 sessions a 100 ms par page et la meme barriere
  // (N requetes en vol) : la lecture demarre donc vraiment, la deadline la
  // coupe, la serie est indisponible et aucune requete n'est lancee apres.
  const slowHarness = await startPortal({
    portal: { usageSeriesTimeoutMs: 250, adminUsageTotalMs: 5000 },
    seed,
  });
  try {
    const stats = installMessageFake(slowHarness, sessionIds, {
      barrier: USAGE_SERIES_CONCURRENCY,
      pauseMs: 100,
    });
    const admin = makeClient(slowHarness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, slowHarness.clock.time);
    const startedAt = Date.now();
    const page = await admin.get('/admin');
    const elapsed = Date.now() - startedAt;
    assert.equal(page.status, 200);
    assert.match(page.text, /Évolution indisponible/);
    assert.ok(!page.text.includes('<svg class="admin-usage-svg"'));
    assert.ok(stats.barrierMet, 'barriere de concurrence franchie');
    assert.ok(
      stats.maxInFlight <= USAGE_SERIES_CONCURRENCY,
      `borne de concurrence respectee (vu ${stats.maxInFlight})`,
    );
    assert.equal(
      stats.maxInFlight,
      USAGE_SERIES_CONCURRENCY,
      `les ${USAGE_SERIES_CONCURRENCY} creneaux du pool sont remplis (vu ${stats.maxInFlight})`,
    );
    assert.ok(
      stats.total >= USAGE_SERIES_CONCURRENCY,
      `la lecture a demarre (${stats.total} requetes)`,
    );
    assert.ok(stats.total < 40, `lecture coupee par la deadline (${stats.total} requetes)`);
    assert.ok(
      stats.total <= USAGE_SERIES_CONCURRENCY * 3,
      `au plus trois vagues avant la deadline (${stats.total})`,
    );
    assert.ok(elapsed < 900, `budget serie respecte (${elapsed} ms)`);
    // Le budget serie (250 ms) court depuis le calcul de la deadline, juste
    // avant la premiere requete de messages : aucune requete ne demarre plus de
    // 250 ms (+ petite marge) apres celle-ci.
    assert.ok(stats.firstStart > 0, 'au moins une requete a demarre');
    const lastStart = Math.max(...stats.starts);
    assert.ok(
      lastStart - stats.firstStart <= 250 + 100,
      `derniere requete lancee a ${lastStart - stats.firstStart} ms de la premiere`,
    );
  } finally {
    await slowHarness.close();
  }
});

test('usage 0.27.0 : erreur d une session en parallele -> indisponible, sans serie partielle ni cache', async () => {
  let sessionIds = [];
  const harness = await startPortal({
    seed({ dataDir }) {
      sessionIds = seedThreadAccounts({
        dataDir,
        adminPassword: ADMIN_PASSWORD,
        members: [{ username: 'e1', count: 12 }],
        sessionBase: 'err',
      });
    },
  });
  try {
    assert.equal(sessionIds.length, 12);
    // La session en erreur n'est pas la premiere triee et sa reponse 500 est
    // retardee de 30 ms alors que les autres lectures durent 120 ms : l'echec
    // tombe pendant que d'autres lectures sont en vol. Une boucle sequentielle
    // ne peut ni franchir la barriere ni depasser une requete en vol.
    const failingId = sessionIds[3];
    assert.notEqual(failingId, sessionIds[0]);
    const stats = installMessageFake(harness, sessionIds, {
      barrier: USAGE_SERIES_CONCURRENCY,
      pauseMs: 120,
      failSession: failingId,
      failDelayMs: 30,
    });
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    const before = harness.fake.requests.length;
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.match(page.text, /Usage par compte/);
    assert.match(page.text, /Évolution indisponible/);
    assert.ok(!page.text.includes('<svg class="admin-usage-svg"'));
    assert.ok(!page.text.includes('SECRET-ERREUR'));
    // Les lectures en vol se reglent dans `Promise.all` avant la reponse : plus
    // aucune requete de messages n'est encore en vol a la fin du rendu.
    assert.equal(
      stats.inFlight,
      0,
      `requetes en vol terminees avant la reponse (${stats.inFlight})`,
    );
    const firstMsgs = harness.fake.requests
      .slice(before)
      .filter((r) => r.method === 'GET' && /\/message$/.test(r.path));
    assert.ok(stats.barrierMet, 'barriere de concurrence franchie');
    assert.ok(
      stats.maxInFlight >= 2,
      `echec pendant des lectures en vol (vu ${stats.maxInFlight})`,
    );
    assert.ok(
      stats.maxInFlight <= USAGE_SERIES_CONCURRENCY,
      `borne de concurrence respectee (vu ${stats.maxInFlight})`,
    );
    assert.equal(
      stats.maxInFlight,
      USAGE_SERIES_CONCURRENCY,
      `le pool remplit ses ${USAGE_SERIES_CONCURRENCY} creneaux (vu ${stats.maxInFlight})`,
    );
    assert.ok(
      firstMsgs.length <= USAGE_SERIES_CONCURRENCY,
      `aucune nouvelle session lancee apres l echec (${firstMsgs.length} requetes)`,
    );
    assert.ok(firstMsgs.length < sessionIds.length, 'lecture arretee, pas les 12 sessions');
    // Echec non mis en cache : le chargement suivant relance les lectures.
    const afterFailure = harness.fake.requests.length;
    const second = await admin.get('/admin');
    assert.equal(second.status, 200);
    assert.match(second.text, /Évolution indisponible/);
    assert.ok(!second.text.includes('<svg class="admin-usage-svg"'));
    const retried = harness.fake.requests
      .slice(afterFailure)
      .filter((r) => r.method === 'GET' && /\/message$/.test(r.path));
    assert.ok(retried.length >= 1, 'echec jamais mis en cache');
  } finally {
    await harness.close();
  }
});

test('usage 0.27.0 : plafond de 8 pages par session depasse -> indisponible, sans serie partielle', async () => {
  let sessionIds = [];
  const harness = await startPortal({
    seed({ dataDir }) {
      sessionIds = seedThreadAccounts({
        dataDir,
        adminPassword: ADMIN_PASSWORD,
        members: [{ username: 'p1', count: 1 }],
        sessionBase: 'pcap',
      });
    },
  });
  try {
    assert.equal(sessionIds.length, 1);
    const clockNow = harness.clock.time;
    // Chaque page renvoie 200 messages assistant dans la fenetre et un curseur
    // neuf : ni page vide/courte, ni message trop ancien, ni curseur en boucle
    // n'arrete la lecture. Seul le plafond de 8 pages par session le fait.
    const stats = installMessageFake(harness, sessionIds, {
      pagesFor(_sessionId, cursor) {
        const index = cursor ? Number(cursor.slice(1)) + 1 : 1;
        return {
          status: 200,
          body: {
            data: Array.from({ length: 200 }, (_, i) => ({
              type: 'assistant',
              finish: 'stop',
              time: { created: clockNow - 1000 - i, completed: clockNow - 900 - i },
              tokens: { input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            })),
            cursor: { previous: '', next: `C${index}` },
          },
        };
      },
    });
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    const before = harness.fake.requests.length;
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.match(page.text, /Usage par compte/);
    assert.match(page.text, /Évolution indisponible/);
    assert.ok(!page.text.includes('<svg class="admin-usage-svg"'), 'aucune serie partielle');
    const msgReqs = harness.fake.requests
      .slice(before)
      .filter((r) => r.method === 'GET' && /\/message$/.test(r.path));
    assert.equal(msgReqs.length, 8, '8 pages lues, la 9e page jamais demandee');
    assert.equal(stats.total, 8);
    const first = new URLSearchParams(msgReqs[0].search);
    assert.equal(first.get('order'), 'desc');
    assert.equal(first.get('cursor'), null);
    const last = new URLSearchParams(msgReqs[7].search);
    assert.equal(last.get('cursor'), 'C7');
    // Echec du plafond non mis en cache : le chargement suivant relance les 8 pages.
    const afterCap = harness.fake.requests.length;
    const second = await admin.get('/admin');
    assert.equal(second.status, 200);
    assert.match(second.text, /Évolution indisponible/);
    const retried = harness.fake.requests
      .slice(afterCap)
      .filter((r) => r.method === 'GET' && /\/message$/.test(r.path));
    assert.equal(retried.length, 8, 'plafond jamais mis en cache');
  } finally {
    await harness.close();
  }
});

test('usage 0.27.0 : plafond global de 200 pages depasse -> indisponible, au plus 200 pages servies', async () => {
  let sessionIds = [];
  const harness = await startPortal({
    seed({ dataDir }) {
      const members = [];
      for (let index = 1; index <= 10; index += 1) {
        members.push({ username: `g${String(index).padStart(2, '0')}`, count: 20 });
      }
      members.push({ username: 'g11', count: 1 });
      sessionIds = seedThreadAccounts({
        dataDir,
        adminPassword: ADMIN_PASSWORD,
        members,
        sessionBase: 'gcap',
      });
    },
  });
  try {
    assert.equal(sessionIds.length, 201);
    // 201 sessions a une page courte chacune : le plafond global de 200 pages
    // est depasse, la serie doit echouer sans jamais demander une 201e page.
    const stats = installMessageFake(harness, sessionIds);
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    const before = harness.fake.requests.length;
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.match(page.text, /Usage par compte/);
    assert.match(page.text, /Évolution indisponible/);
    assert.ok(!page.text.includes('<svg class="admin-usage-svg"'), 'aucune serie partielle');
    const msgReqs = harness.fake.requests
      .slice(before)
      .filter((r) => r.method === 'GET' && /\/message$/.test(r.path));
    assert.ok(
      msgReqs.length <= USAGE_SERIES_MAX_PAGES,
      `jamais plus de ${USAGE_SERIES_MAX_PAGES} pages servies (${msgReqs.length})`,
    );
    assert.equal(msgReqs.length, 200, 'les 200 creneaux sont consommes avant l arret');
    assert.equal(stats.total, 200);
    // Echec du plafond non mis en cache : un second chargement retente.
    const afterCap = harness.fake.requests.length;
    const second = await admin.get('/admin');
    assert.equal(second.status, 200);
    assert.match(second.text, /Évolution indisponible/);
    const retried = harness.fake.requests
      .slice(afterCap)
      .filter((r) => r.method === 'GET' && /\/message$/.test(r.path));
    assert.ok(retried.length >= 1, 'plafond global jamais mis en cache');
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 0.26.0 — Fichiers ranges en sous-dossiers par l'agent atelier (chemins
// relatifs) : listing recursif, URLs par segment, ZIP, suppression, UI.
// ---------------------------------------------------------------------------

test('atelier 0.26.0 : chemins relatifs — listing recursif, confinement, telechargements, ZIP et suppressions', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);

    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');
    const outside = path.join(harness.root, 'outside');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(tomDir, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const write = (base, rel, data) => {
      const full = path.join(base, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, data);
      return full;
    };
    const content = {
      racine: Buffer.from('RACINE'),
      nid: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
      note: Buffer.from('<p>Note</p>'),
      profond: Buffer.from('PROFOND'),
      accent: Buffer.from('ACCENT-NID'),
      zipA: Buffer.from('ZIP-A'),
      zipB: Buffer.from('ZIP-B'),
      upload: Buffer.from('UPLOAD'),
      secret: Buffer.from('SECRET-OUTSIDE'),
      tomSecret: Buffer.from('SECRET-TOM'),
    };
    write(leaDir, 'racine.png', content.racine);
    write(leaDir, 'exposes/abeilles/photo-nid.png', content.nid);
    write(leaDir, 'exposes/abeilles/note.html', content.note);
    write(leaDir, 'a/b/c/fichier.png', content.profond);
    write(leaDir, 'dossier été/photo été.png', content.accent);
    write(leaDir, 'exposes/zip-a.png', content.zipA);
    write(leaDir, 'exposes/abeilles/zip-b.png', content.zipB);
    write(leaDir, 'upload-abc123.png', content.upload);
    write(leaDir, 'exposes/ignore.txt', 'IGNORE');
    write(leaDir, 'exposes/.cache.png', 'CACHE');
    write(leaDir, 'exposes/a..b.png', 'DOUBLE-POINT');
    write(leaDir, '.cache/hidden.png', 'HIDDEN-DIR');
    write(leaDir, 'a/b/c/d/trop.png', 'TROP-PROFOND');
    fs.mkdirSync(path.join(leaDir, 'exposes/sous.png'));
    write(outside, 'secret.png', content.secret);
    write(tomDir, 'sous/secret.png', content.tomSecret);
    fs.symlinkSync(path.join(outside, 'secret.png'), path.join(leaDir, 'exposes/lien.png'));
    fs.symlinkSync(outside, path.join(leaDir, 'lien-dossier'));

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const csrf = await pageCsrf(lea);

    const expectedNames = [
      'a/b/c/fichier.png',
      'dossier été/photo été.png',
      'exposes/abeilles/note.html',
      'exposes/abeilles/photo-nid.png',
      'exposes/abeilles/zip-b.png',
      'exposes/zip-a.png',
      'racine.png',
      'upload-abc123.png',
    ];
    const list = await lea.get('/api/me/files');
    assert.equal(list.status, 200);
    assert.deepEqual(list.data.files.map((f) => f.name), expectedNames);
    const byName = Object.fromEntries(list.data.files.map((f) => [f.name, f]));
    assert.equal(byName['exposes/abeilles/photo-nid.png'].size, content.nid.length);
    assert.equal(byName['exposes/abeilles/photo-nid.png'].type, 'image/png');
    assert.equal(byName['exposes/abeilles/note.html'].type, 'text/html');
    assert.equal(byName['a/b/c/fichier.png'].size, content.profond.length);
    assert.equal(byName['dossier été/photo été.png'].type, 'image/png');
    assert.ok(!Number.isNaN(Date.parse(byName['exposes/abeilles/photo-nid.png'].modified)));
    for (const absent of [
      'exposes/ignore.txt',
      'exposes/.cache.png',
      'exposes/a..b.png',
      '.cache/hidden.png',
      'a/b/c/d/trop.png',
      'exposes/lien.png',
      'lien-dossier/secret.png',
      'exposes/sous.png',
    ]) {
      assert.ok(!byName[absent], `${absent} ne doit pas etre liste`);
    }

    const adminList = await admin.get('/api/admin/files/lea');
    assert.equal(adminList.status, 200);
    assert.deepEqual(adminList.data.files.map((f) => f.name), expectedNames);

    // Telechargements et apercus sur chemins relatifs (segments encodes).
    const nestedPng = await lea.get('/api/me/files/exposes/abeilles/photo-nid.png');
    assert.equal(nestedPng.status, 200);
    assert.equal(nestedPng.headers.get('content-type'), 'image/png');
    assert.deepEqual(nestedPng.bytes, content.nid);
    const deep = await lea.get('/api/me/files/a/b/c/fichier.png');
    assert.equal(deep.status, 200);
    assert.deepEqual(deep.bytes, content.profond);
    const accentUrl = `/api/me/files/${encodeURIComponent('dossier été')}/${encodeURIComponent('photo été.png')}`;
    const accent = await lea.get(accentUrl);
    assert.equal(accent.status, 200);
    assert.equal(accent.headers.get('content-type'), 'image/png');
    assert.deepEqual(accent.bytes, content.accent);
    const adminAccent = await admin.get(
      `/api/admin/files/lea/${encodeURIComponent('dossier été')}/${encodeURIComponent('photo été.png')}`,
    );
    assert.equal(adminAccent.status, 200);
    assert.deepEqual(adminAccent.bytes, content.accent);
    const adminDeep = await admin.get('/api/admin/files/lea/a/b/c/fichier.png');
    assert.equal(adminDeep.status, 200);
    assert.deepEqual(adminDeep.bytes, content.profond);

    // Refus : traversee, segments encodes, profondeur, cache, extension,
    // symlinks intermediaire et final, dossier, chemin vide.
    const refused = [
      ['/api/me/files/a/b/c/d/trop.png', 400],
      ['/api/me/files/exposes/%2e%2e%2fracine.png', 400],
      [`/api/me/files/${encodeURIComponent('../racine.png')}`, 400],
      ['/api/me/files/exposes%2Fabeilles%2Fphoto-nid.png', 400],
      [`/api/me/files/${encodeURIComponent('exposes/abeilles/photo-nid.png')}`, 400],
      ['/api/me/files/.cache/hidden.png', 400],
      ['/api/me/files/exposes/.cache.png', 400],
      ['/api/me/files/exposes/a..b.png', 400],
      ['/api/me/files/exposes/ignore.txt', 400],
      ['/api/me/files/exposes/', 400],
      ['/api/me/files/exposes//photo.png', 400],
      ['/api/me/files/exposes/lien.png', 404],
      ['/api/me/files/lien-dossier/secret.png', 404],
      ['/api/me/files/exposes/sous.png', 404],
    ];
    for (const [route, status] of refused) {
      const res = await lea.get(route);
      assert.equal(res.status, status, `${route} -> ${res.status}`);
    }
    for (const [route, status] of [
      ['/api/admin/files/lea/a%2fb.png', 400],
      ['/api/admin/files/lea/a/b/c/d/trop.png', 400],
      ['/api/admin/files/lea/exposes/a..b.png', 400],
      ['/api/admin/files/lea/lien-dossier/secret.png', 404],
      ['/api/admin/files/lea/exposes/lien.png', 404],
    ]) {
      const res = await admin.get(route);
      assert.equal(res.status, status, `${route} -> ${res.status}`);
    }

    // ZIP membre : entrees = chemins relatifs membres ; chemin profond et
    // accents conserves ; symlink intermediaire ignore et compte.
    const postDownload = (names) =>
      lea.post('/api/me/files/download', { json: { names }, csrf });
    const zipRes = await postDownload([
      'exposes/zip-a.png',
      'exposes/abeilles/zip-b.png',
      'a/b/c/fichier.png',
      'dossier été/photo été.png',
    ]);
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('x-files-skipped'), '0');
    const archive = parseZipArchive(zipRes.bytes);
    assert.equal(archive.count, 4);
    assert.deepEqual(
      archive.entries.map((entry) => entry.name),
      [
        'exposes/zip-a.png',
        'exposes/abeilles/zip-b.png',
        'a/b/c/fichier.png',
        'dossier été/photo été.png',
      ],
    );
    assertZipEntry(archive.entries[0], 'exposes/zip-a.png', content.zipA);
    assertZipEntry(archive.entries[1], 'exposes/abeilles/zip-b.png', content.zipB);
    assertZipEntry(archive.entries[2], 'a/b/c/fichier.png', content.profond);
    assertZipEntry(archive.entries[3], 'dossier été/photo été.png', content.accent);
    const zipPartial = await postDownload(['lien-dossier/secret.png', 'exposes/zip-a.png']);
    assert.equal(zipPartial.status, 200);
    assert.equal(zipPartial.headers.get('x-files-skipped'), '1');
    const partialArchive = parseZipArchive(zipPartial.bytes);
    assert.equal(partialArchive.count, 1);
    assertZipEntry(partialArchive.entries[0], 'exposes/zip-a.png', content.zipA);

    // ZIP admin : entrees <compte>/<chemin relatif>.
    const adminZip = await admin.post('/api/admin/files/download', {
      json: {
        items: [
          { account: 'lea', name: 'exposes/zip-a.png' },
          { account: 'tom', name: 'sous/secret.png' },
          { account: 'lea', name: 'exposes/abeilles/zip-b.png' },
        ],
      },
      csrf: await pageCsrf(admin),
    });
    assert.equal(adminZip.status, 200);
    assert.equal(adminZip.headers.get('x-files-skipped'), '0');
    const adminArchive = parseZipArchive(adminZip.bytes);
    assert.deepEqual(
      adminArchive.entries.map((entry) => entry.name),
      ['lea/exposes/zip-a.png', 'tom/sous/secret.png', 'lea/exposes/abeilles/zip-b.png'],
    );
    assertZipEntry(adminArchive.entries[0], 'lea/exposes/zip-a.png', content.zipA);
    assertZipEntry(adminArchive.entries[1], 'tom/sous/secret.png', content.tomSecret);
    assertZipEntry(adminArchive.entries[2], 'lea/exposes/abeilles/zip-b.png', content.zipB);
    const adminZipPartial = await admin.post('/api/admin/files/download', {
      json: {
        items: [
          { account: 'lea', name: 'lien-dossier/secret.png' },
          { account: 'lea', name: 'exposes/zip-a.png' },
        ],
      },
      csrf: await pageCsrf(admin),
    });
    assert.equal(adminZipPartial.status, 200);
    assert.equal(adminZipPartial.headers.get('x-files-skipped'), '1');

    // Suppression membre : chemin relatif supprime, symlinks/dossiers refuses.
    const postDelete = (names) =>
      lea.post('/api/me/files/delete', { json: { names }, csrf });
    const delNested = await postDelete(['exposes/abeilles/note.html']);
    assert.equal(delNested.status, 200);
    assert.deepEqual(delNested.data.deleted, ['exposes/abeilles/note.html']);
    assert.deepEqual(delNested.data.errors, []);
    assert.ok(!fs.existsSync(path.join(leaDir, 'exposes/abeilles/note.html')));
    for (const [name, errorText] of [
      ['exposes/abeilles/absent.png', 'Fichier introuvable.'],
      ['exposes/sous.png', 'Fichier refuse.'],
      ['exposes/lien.png', 'Fichier refuse.'],
      ['lien-dossier/secret.png', 'Fichier refuse.'],
    ]) {
      const res = await postDelete([name]);
      assert.equal(res.status, 200, name);
      assert.deepEqual(res.data.deleted, [], name);
      assert.equal(res.data.errors.length, 1, name);
      assert.equal(res.data.errors[0].name, name);
      assert.equal(res.data.errors[0].error, errorText, name);
    }
    assert.ok(fs.statSync(path.join(leaDir, 'exposes/sous.png')).isDirectory());
    assert.ok(fs.lstatSync(path.join(leaDir, 'exposes/lien.png')).isSymbolicLink());
    assert.deepEqual(fs.readFileSync(path.join(outside, 'secret.png')), content.secret);

    // Suppression admin : chemin relatif et refus du symlink intermediaire.
    const adminCsrf = await pageCsrf(admin);
    const adminDel = await admin.post('/api/admin/files/delete', {
      json: { items: [{ account: 'lea', name: 'exposes/abeilles/photo-nid.png' }] },
      csrf: adminCsrf,
    });
    assert.equal(adminDel.status, 200);
    assert.deepEqual(adminDel.data.deleted, [
      { account: 'lea', name: 'exposes/abeilles/photo-nid.png' },
    ]);
    assert.ok(!fs.existsSync(path.join(leaDir, 'exposes/abeilles/photo-nid.png')));
    const adminDelSymlink = await admin.post('/api/admin/files/delete', {
      json: { items: [{ account: 'lea', name: 'lien-dossier/secret.png' }] },
      csrf: adminCsrf,
    });
    assert.equal(adminDelSymlink.status, 200);
    assert.deepEqual(adminDelSymlink.data.deleted, []);
    assert.equal(adminDelSymlink.data.errors.length, 1);
    assert.deepEqual(fs.readFileSync(path.join(outside, 'secret.png')), content.secret);

    // Une suppression imbriquee invalide (traversee) reste un 400 global.
    const delBad = await postDelete(['exposes/../racine.png']);
    assert.equal(delBad.status, 400);
    assert.ok(fs.existsSync(path.join(leaDir, 'racine.png')));
    const adminDelBad = await admin.post('/api/admin/files/delete', {
      json: { items: [{ account: 'lea', name: 'a/b/c/d/trop.png' }] },
      csrf: adminCsrf,
    });
    assert.equal(adminDelBad.status, 400);
  } finally {
    await harness.close();
  }
});

test('atelier 0.26.0 : listing borne (plafonds fichiers/entrees) et aucun fd residuel membre/admin', async () => {
  assert.equal(MAX_LISTED_FILES, 500);
  assert.equal(MAX_LIST_ENTRIES_VISITED, 2000);
  const harness = await startPortal({
    portal: { maxListedFiles: 6, maxListEntriesVisited: 50 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(path.join(leaDir, 'a'), { recursive: true });
    fs.mkdirSync(path.join(leaDir, 'b'), { recursive: true });
    for (let i = 0; i < 9; i += 1) {
      const rel = i % 2 === 0 ? `a/f${i}.png` : `b/f${i}.png`;
      fs.writeFileSync(path.join(leaDir, rel), Buffer.alloc(1024, 65));
    }
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    const watch = installFdWatch([harness.atelierRoot]);
    const baseFds = selfFdCount();
    let memberList;
    let adminList;
    const started = Date.now();
    try {
      memberList = await lea.get('/api/me/files');
      adminList = await admin.get('/api/admin/files/lea');
    } finally {
      watch.restore();
    }
    const elapsed = Date.now() - started;
    assert.equal(memberList.status, 200);
    assert.equal(adminList.status, 200);
    assert.equal(memberList.data.files.length, 6, 'plafond fichiers membre');
    assert.equal(adminList.data.files.length, 6, 'plafond fichiers admin');
    const names = memberList.data.files.map((f) => f.name);
    assert.deepEqual(names, [...names].sort(), 'selection triee par chemin');
    assert.deepEqual(adminList.data.files.map((f) => f.name), names);
    // Le listing n'ouvre que des dossiers : racine + compte + 2 sous-dossiers
    // par appel, aucun fichier (pas d'openAccountFile par entree).
    assert.ok(
      watch.opens <= 8,
      `ouvertures du listing : ${watch.opens} (dossiers seulement, 8 max)`,
    );
    assert.equal(
      watch.activeCount,
      0,
      `fd du listing restant ouverts : ${watch.activeTargets().join(',')}`,
    );
    assert.equal(selfFdCount(), baseFds, 'descripteurs du processus apres listing');
    assert.ok(elapsed < 2000, `listing borne trop lent : ${elapsed} ms`);
  } finally {
    await harness.close();
  }
});

test('atelier 0.26.0 : listing borne par les entrees parcourees', async () => {
  const harness = await startPortal({
    portal: { maxListedFiles: 100, maxListEntriesVisited: 3 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(leaDir, { recursive: true });
    for (let i = 0; i < 8; i += 1) {
      fs.writeFileSync(path.join(leaDir, `f${i}.png`), Buffer.alloc(64, 66));
    }
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    // Instrumente opendirSync/readSync : prouve que l'enumeration s'arrete
    // apres maxListEntriesVisited lectures (3 sur 8 entrees), sans materialiser
    // le dossier, et que chaque Dir est ferme (aucun fd residuel).
    const originalOpendirSync = fs.opendirSync;
    const dirs = [];
    fs.opendirSync = function (target, ...args) {
      const handle = originalOpendirSync.call(fs, target, ...args);
      const readSync = handle.readSync.bind(handle);
      const closeSync = handle.closeSync.bind(handle);
      const record = { target: String(target), reads: 0, closed: false };
      dirs.push(record);
      handle.readSync = function (...readArgs) {
        record.reads += 1;
        return readSync(...readArgs);
      };
      handle.closeSync = function (...closeArgs) {
        record.closed = true;
        return closeSync(...closeArgs);
      };
      return handle;
    };
    const baseFds = selfFdCount();
    let list;
    let adminList;
    try {
      list = await lea.get('/api/me/files');
      adminList = await admin.get('/api/admin/files/lea');
    } finally {
      fs.opendirSync = originalOpendirSync;
    }
    assert.equal(list.status, 200);
    assert.equal(list.data.files.length, 3, 'plafond d entrees parcourees');
    assert.equal(adminList.status, 200);
    assert.equal(adminList.data.files.length, 3, 'plafond d entrees parcourees admin');
    assert.equal(dirs.length, 2, 'un Dir par listing (membre et admin)');
    assert.deepEqual(dirs.map((d) => d.reads), [3, 3], 'arret apres 3 lecture(s) sur 8');
    assert.ok(dirs.every((d) => d.closed), 'chaque Dir est ferme dans finally');
    assert.equal(selfFdCount(), baseFds, 'aucun descripteur de dossier residuel');
  } finally {
    await harness.close();
  }
});

test('atelier 0.26.0 : markup admin des chemins relatifs — href par segment et data-name relatif', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    const nested = path.join(leaDir, 'exposes été', 'photo été.png');
    fs.mkdirSync(path.dirname(nested), { recursive: true });
    fs.writeFileSync(nested, Buffer.from('PNG'));
    fs.writeFileSync(path.join(leaDir, 'racine.png'), Buffer.from('RACINE'));

    const page = await admin.get('/admin/files');
    assert.equal(page.status, 200);
    const relative = 'exposes été/photo été.png';
    const href = '/api/admin/files/lea/exposes%20%C3%A9t%C3%A9/photo%20%C3%A9t%C3%A9.png';
    assert.ok(page.text.includes(`href="${href}"`), 'href admin encode par segment');
    assert.ok(!page.text.includes('exposes%20%C3%A9t%C3%A9%2Fphoto'), 'pas de %2F dans le href');
    assert.ok(page.text.includes(`data-name="${relative}"`), 'data-name relatif conserve');
    assert.ok(
      page.text.includes(`class="file-name" href="${href}" download="${relative}"`) ||
        page.text.includes(`<a class="file-name" href="${href}" download="${relative}">${relative}</a>`),
      'lien admin relatif',
    );
    assert.ok(
      page.text.includes(`alt="Aperçu de ${relative}"`) &&
        page.text.includes(`title="Aperçu de ${relative}"`),
      'alt/title admin avec chemin relatif',
    );
    assert.ok(
      page.text.includes(
        `class="file-select" aria-label="Sélectionner ${relative}" data-account="lea" data-name="${relative}"`,
      ),
      'case admin data-name relatif',
    );
    assert.ok(
      page.text.includes(
        `class="file-delete" aria-label="Supprimer ${relative}" title="Supprimer ${relative}" data-account="lea" data-name="${relative}"`,
      ),
      'bouton supprimer admin data-name relatif',
    );
  } finally {
    await harness.close();
  }
});

test('atelier 0.26.0 (VM initGallery) : cartes, URLs, visionneuse, ZIP et suppression sur chemins relatifs', async () => {
  const fixture = buildGalleryFixture();
  const nestedName = 'dossier/photo été.png';
  const encodedUrl = '/api/me/files/dossier/photo%20%C3%A9t%C3%A9.png';
  const rootName = 'racine.png';
  let listFiles = [
    { name: nestedName, size: 123, modified: '2026-06-06T00:00:00.000Z', type: 'image/png' },
    { name: rootName, size: 45, modified: '2026-06-05T00:00:00.000Z', type: 'image/png' },
  ];
  const listFolders = ['dossier'];
  const fetchCalls = [];
  let downloadImpl = null;
  let deleteImpl = null;
  const windowMock = { location: { href: '' } };
  const createdUrls = [];
  const timeouts = [];
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    URL: {
      createObjectURL(blob) {
        const url = 'blob:mock-' + (createdUrls.length + 1);
        createdUrls.push({ url, blob });
        return url;
      },
      revokeObjectURL() {},
    },
    setTimeout(fn, ms) {
      timeouts.push({ fn, ms });
      return timeouts.length;
    },
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/me/files') {
        return Promise.resolve({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ files: listFiles, folders: listFolders }),
        });
      }
      if (url === '/api/me/files/download') return downloadImpl(url, options);
      if (url === '/api/me/files/delete') return deleteImpl(url, options);
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: (name) => /\.(png|jpe?g|webp|gif)$/i.test(name),
    isRasterFile: () => false,
  });
  vm.runInContext(`${vmAppSource()}\nthis.__gallery = { initGallery };`, context);
  context.__gallery.initGallery();
  await flushPromises();

  // Racine : dossier visible avec compteur recursif, fichier racine seul.
  assert.equal(fixture.breadcrumbEl.hidden, true);
  assert.equal(fixture.listEl.children.length, 1);
  assert.equal(fixture.listEl.children[0].getAttribute('data-name'), rootName);
  assert.equal(fixture.foldersEl.children.length, 1);
  const folderLi = fixture.foldersEl.children[0];
  assert.equal(folderLi.className, 'folder');
  assert.equal(folderLi.getAttribute('data-path'), 'dossier');
  const folderBtn = folderLi.children[0];
  assert.equal(folderBtn.className, 'folder-open');
  assert.equal(folderBtn.getAttribute('aria-label'), 'Ouvrir le dossier dossier');
  const folderNameEl = folderBtn.children.find((c) => c.className === 'folder-name');
  const folderCountEl = folderBtn.children.find((c) => c.className === 'folder-count');
  assert.equal(folderNameEl.textContent, 'dossier');
  assert.equal(folderCountEl.textContent, '1 fichier');

  // Entree clavier (Entree) : navigation dans le dossier, fil d'Ariane.
  const enterEvent = { key: 'Enter', preventDefault() {} };
  (folderBtn.listeners.keydown || []).forEach((fn) => fn(enterEvent));
  assert.equal(fixture.breadcrumbEl.hidden, false);
  assert.equal(fixture.foldersEl.children.length, 0);
  const crumbList = fixture.breadcrumbEl.children[0];
  assert.equal(crumbList.children.length, 3);
  assert.equal(crumbList.children[0].children[0].textContent, 'Tous les fichiers');
  assert.equal(crumbList.children[1].getAttribute('aria-hidden'), 'true');
  assert.equal(crumbList.children[2].children[0].textContent, 'dossier');
  assert.equal(crumbList.children[2].children[0].getAttribute('aria-current'), 'page');
  assert.equal(fixture.listEl.children.length, 1);

  const card0 = fixture.listEl.children[0];
  assert.equal(card0.getAttribute('data-name'), nestedName);
  const head0 = card0.children[0];
  const link0 = head0.children[1];
  assert.equal(link0.textContent, nestedName, 'chemin relatif affiche');
  assert.equal(link0.href, encodedUrl, 'URL encodee par segment');
  assert.equal(link0.getAttribute('download'), nestedName);
  const previewLink = card0.children.find((c) => c.className === 'file-preview-link');
  assert.ok(previewLink, 'apercu present');
  assert.equal(previewLink.href, encodedUrl);
  assert.equal(previewLink.children[0].src, encodedUrl);
  const actions = card0.children.find((c) => c.className === 'file-actions');
  const download = actions.children[0];
  assert.equal(download.href, encodedUrl);
  assert.equal(download.getAttribute('download'), nestedName);
  const selectBox = (() => {
    let found = null;
    (function walk(node) {
      node.children.forEach((child) => {
        if (!found && child.className.split(/\s+/).includes('file-select')) found = child;
        walk(child);
      });
    })(card0);
    return found;
  })();
  assert.equal(selectBox.getAttribute('data-name'), nestedName);
  assert.equal(selectBox.getAttribute('aria-label'), 'Sélectionner ' + nestedName);

  // Visionneuse : titre, image et lien de telechargement sur le chemin relatif.
  clickNode(link0, { preventDefault() {} });
  assert.equal(fixture.viewer.hidden, false);
  assert.equal(fixture.viewerTitle.textContent, nestedName);
  assert.equal(fixture.viewerDownload.href, encodedUrl);
  assert.equal(fixture.viewerDownload.getAttribute('download'), nestedName);
  assert.equal(fixture.viewerBody.children[0].src, encodedUrl);
  clickNode(fixture.viewerClose);

  // Selection et ZIP : le nom relatif est transmis tel quel dans {names}.
  selectBox.checked = true;
  changeNode(selectBox);
  assert.equal(fixture.selectedCount.textContent, '1 sélectionné');
  assert.equal(fixture.downloadSelected.disabled, false);
  downloadImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: vmHeaders({
        'Content-Disposition': 'attachment; filename="atelier-fichiers.zip"',
        'X-Files-Skipped': '0',
      }),
      blob: () => Promise.resolve({ marker: 'zip' }),
    });
  const beforeDownload = fetchCalls.length;
  clickNode(fixture.downloadSelected);
  await flushPromises();
  const downloadCall = fetchCalls
    .slice(beforeDownload)
    .find((call) => call.url === '/api/me/files/download');
  assert.ok(downloadCall, 'POST ZIP envoye');
  assert.deepEqual(JSON.parse(downloadCall.options.body), { names: [nestedName] });
  assert.equal(fixture.actionStatus.textContent, '1 fichier téléchargé.');
  timeouts.forEach((entry) => entry.fn());

  // Suppression : nom relatif dans le dialogue, le POST et le rechargement.
  const deleteBtn = (() => {
    let found = null;
    (function walk(node) {
      node.children.forEach((child) => {
        if (!found && child.className.split(/\s+/).includes('file-delete')) found = child;
        walk(child);
      });
    })(card0);
    return found;
  })();
  assert.equal(deleteBtn.getAttribute('aria-label'), 'Supprimer ' + nestedName);
  clickNode(deleteBtn);
  assert.equal(fixture.dialog.hidden, false);
  assert.ok(fixture.text.textContent.includes(nestedName), 'dialogue avec chemin relatif');
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ ok: true, deleted: [nestedName], errors: [] }),
    });
  listFiles = listFiles.filter((file) => file.name !== nestedName);
  const beforeDelete = fetchCalls.length;
  clickNode(fixture.confirm);
  await flushPromises();
  const deleteCall = fetchCalls
    .slice(beforeDelete)
    .find((call) => call.url === '/api/me/files/delete');
  assert.ok(deleteCall, 'POST suppression envoye');
  assert.deepEqual(JSON.parse(deleteCall.options.body), { names: [nestedName] });
  assert.equal(fixture.dialog.hidden, true);
  assert.equal(fixture.actionStatus.textContent, '1 fichier supprimé.');
  // Toujours dans le dossier courant apres suppression (vide ici).
  assert.equal(fixture.listEl.children.length, 0);
  assert.equal(fixture.statusEl.textContent, 'Aucun fichier listé dans ce dossier.');
  assert.equal(
    fetchCalls.filter((call) => call.url === '/api/me/files').length,
    2,
    'galerie rechargee',
  );
  // Retour racine par le fil d'Ariane : dossier toujours visible, compteur 0.
  const rootCrumb = fixture.breadcrumbEl.children[0].children[0].children[0];
  clickNode(rootCrumb);
  assert.equal(fixture.breadcrumbEl.hidden, true);
  assert.equal(fixture.listEl.children.length, 1);
  assert.equal(fixture.listEl.children[0].getAttribute('data-name'), rootName);
  assert.equal(fixture.foldersEl.children.length, 1);
  const rootFolderCount = fixture.foldersEl.children[0].children[0].children.find(
    (c) => c.className === 'folder-count',
  );
  assert.equal(rootFolderCount.textContent, '0 fichier');
});

test('atelier 0.26.0 (VM initAdminFiles) : selection, ZIP et suppression admin avec chemins relatifs', async () => {
  const fixture = buildAdminFixture();
  const nestedName = 'dossier/photo été.png';
  fixture.addAccount(
    'nina',
    [{ name: nestedName, size: 123, modified: '2026-01-05T00:00:00.000Z' }],
    ['dossier'],
  );
  const fetchCalls = [];
  let downloadImpl = null;
  let deleteImpl = null;
  const windowMock = { location: { href: '' } };
  const createdUrls = [];
  const timeouts = [];
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    URL: {
      createObjectURL(blob) {
        const url = 'blob:mock-' + (createdUrls.length + 1);
        createdUrls.push({ url, blob });
        return url;
      },
      revokeObjectURL() {},
    },
    setTimeout(fn, ms) {
      timeouts.push({ fn, ms });
      return timeouts.length;
    },
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/admin/files/download') return downloadImpl(url, options);
      if (url === '/api/admin/files/delete') return deleteImpl(url, options);
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: () => false,
    isRasterFile: () => false,
  });
  vm.runInContext(`${vmAppSource()}\nthis.__admin = { initAdminFiles };`, context);
  context.__admin.initAdminFiles();
  await flushPromises();

  // Racine : le dossier est visible, le fichier imbrique ne l'est pas.
  const ninaSection = fixture.sections.nina;
  assert.equal(ninaSection.folderItems.dossier.li.hidden, false);
  assert.equal(ninaSection.breadcrumb.hidden, true);
  assert.equal(ninaSection.items[nestedName].li.hidden, true);
  assert.equal(ninaSection.folderItems.dossier.countEl.textContent, '1 fichier');
  clickNode(ninaSection.folderItems.dossier.btn);
  assert.equal(ninaSection.breadcrumb.hidden, false);
  assert.equal(ninaSection.folderItems.dossier.li.hidden, true);
  assert.equal(ninaSection.items[nestedName].li.hidden, false);

  const item = fixture.sections.nina.items[nestedName];
  assert.ok(item, 'carte admin du chemin relatif');
  assert.equal(item.li.getAttribute('data-name'), nestedName);
  item.box.checked = true;
  changeNode(item.box);
  assert.equal(fixture.selectedCount.textContent, '1 sélectionné');
  assert.equal(fixture.downloadSelected.disabled, false);

  downloadImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: vmHeaders({
        'Content-Disposition': 'attachment; filename="atelier-fichiers-comptes.zip"',
        'X-Files-Skipped': '0',
      }),
      blob: () => Promise.resolve({ marker: 'zip' }),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  const downloadCall = fetchCalls.find((call) => call.url === '/api/admin/files/download');
  assert.ok(downloadCall, 'POST ZIP admin envoye');
  assert.deepEqual(JSON.parse(downloadCall.options.body), {
    items: [{ account: 'nina', name: nestedName }],
  });
  assert.equal(fixture.actionStatus.textContent, '1 fichier téléchargé.');
  timeouts.forEach((entry) => entry.fn());

  clickNode(item.del);
  assert.equal(fixture.dialog.hidden, false);
  assert.ok(
    fixture.text.textContent.includes('nina/' + nestedName),
    'dialogue admin avec compte et chemin relatif',
  );
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          deleted: [{ account: 'nina', name: nestedName }],
          errors: [],
        }),
    });
  clickNode(fixture.confirm);
  await flushPromises();
  const deleteCall = fetchCalls.find((call) => call.url === '/api/admin/files/delete');
  assert.ok(deleteCall, 'POST suppression admin envoye');
  assert.deepEqual(JSON.parse(deleteCall.options.body), {
    items: [{ account: 'nina', name: nestedName }],
  });
  assert.equal(fixture.sections.nina.items[nestedName].li.parentNode, null);
  assert.equal(fixture.actionStatus.textContent, '1 fichier supprimé.');
  assert.equal(ninaSection.breadcrumb.hidden, false, 'reste dans le dossier courant');
});

// ---------------------------------------------------------------------------
// 0.28.0 — Dossiers navigables (galerie + admin) et batch atelier (ADR-0096).
// ---------------------------------------------------------------------------

test('atelier 0.28.0 : dossiers listes (vides, profondeur 4, caches/liens exclus) exposes API et pages', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    const outside = path.join(harness.tmpRoot || harness.root, 'outside');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const write = (base, rel, data) => {
      const full = path.join(base, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, data);
      return full;
    };
    write(leaDir, 'racine.png', 'RACINE');
    write(leaDir, 'a/b/c/fichier.png', 'PROFOND');
    write(leaDir, 'a/b/c/d/interdit.png', 'TROP-PROFOND');
    fs.mkdirSync(path.join(leaDir, 'a/b/c/d/e'), { recursive: true });
    fs.mkdirSync(path.join(leaDir, 'vide'), { recursive: true });
    write(leaDir, 'exposes/abeilles/photo-nid.png', 'NID');
    fs.mkdirSync(path.join(leaDir, 'exposes/vide'), { recursive: true });
    const hostile = 'hostile <b>&"x"';
    write(leaDir, `${hostile}/evil.png`, 'EVIL');
    write(leaDir, '.cache/cache.png', 'CACHE');
    write(leaDir, 'exposes/.cache.png', 'CACHE');
    write(leaDir, 'exposes/a..b.png', 'POINTS');
    write(outside, 'secret.png', 'SECRET');
    fs.symlinkSync(outside, path.join(leaDir, 'exposes/lien-dossier'));
    fs.symlinkSync(path.join(outside, 'secret.png'), path.join(leaDir, 'exposes/lien.png'));

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);

    const expectedFolders = [
      'a',
      'a/b',
      'a/b/c',
      'a/b/c/d',
      'exposes',
      'exposes/abeilles',
      'exposes/vide',
      hostile,
      'vide',
    ].sort();
    const expectedNames = [
      'a/b/c/fichier.png',
      'exposes/abeilles/photo-nid.png',
      `${hostile}/evil.png`,
      'racine.png',
    ].sort();

    const list = await lea.get('/api/me/files');
    assert.equal(list.status, 200);
    assert.deepEqual(list.data.files.map((f) => f.name), expectedNames);
    assert.deepEqual(list.data.folders, expectedFolders);
    assert.ok(list.data.folders.includes('vide'), 'dossier vide liste');
    assert.ok(list.data.folders.includes('exposes/vide'), 'sous-dossier vide liste');
    assert.ok(list.data.folders.includes('a/b/c/d'), 'dossier profondeur 4 liste');
    assert.ok(!list.data.folders.includes('a/b/c/d/e'), 'profondeur 5 ignoree');
    const listedNames = list.data.files.map((f) => f.name);
    assert.ok(!listedNames.includes('a/b/c/d/interdit.png'), 'dossier profondeur 4 non parcouru');
    assert.ok(!list.data.folders.includes('.cache'));
    assert.ok(!list.data.folders.includes('exposes/lien-dossier'));
    assert.ok(!list.data.folders.some((f) => f.includes('lien')));
    assert.ok(!listedNames.some((n) => n.includes('.cache') || n.includes('a..b') || n.includes('lien')));

    const adminList = await admin.get('/api/admin/files/lea');
    assert.equal(adminList.status, 200);
    assert.equal(adminList.data.account, 'lea');
    assert.deepEqual(adminList.data.files.map((f) => f.name), expectedNames);
    assert.deepEqual(adminList.data.folders, expectedFolders);

    const adminPage = await admin.get('/admin/files');
    assert.equal(adminPage.status, 200);
    assert.match(adminPage.text, /<section class="card admin-files-account" data-account="lea">/);
    assert.ok(adminPage.text.includes('id="gallery-breadcrumb"') === false);
    assert.match(adminPage.text, /class="folder-breadcrumb"[^>]*data-account="lea"/);
    assert.ok(
      adminPage.text.includes(
        `<li class="folder" data-account="lea" data-path="${hostile.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`,
      ),
      'dossier hostile echappe dans les attributs admin',
    );
    assert.ok(
      adminPage.text.includes(
        `aria-label="Ouvrir le dossier ${hostile.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`,
      ),
      'aria-label dossier echappe',
    );
    assert.ok(adminPage.text.includes('data-account="lea" data-path="vide"'), 'dossier vide admin present');
    assert.ok(adminPage.text.includes('data-account="lea" data-path="a/b/c/d" hidden'), 'dossier profond masque a la racine');
    assert.ok(!adminPage.text.includes('Dossier vide'), 'libelle Dossier vide retire');
    assert.ok(
      adminPage.text.includes(
        '<span class="folder-name">d</span><span class="folder-count">0 fichier</span>',
      ),
      'dossier profondeur 4 non parcouru : compteur 0 fichier non trompeur',
    );
    const rootFileLi = /<li class="file"[^>]*data-name="racine\.png"[^>]*>/.exec(adminPage.text);
    assert.ok(rootFileLi && !/\bhidden\b/.test(rootFileLi[0]), 'fichier racine admin non masque');
    const nestedFileLi = /<li class="file"[^>]*data-name="exposes\/abeilles\/photo-nid\.png"[^>]*>/.exec(
      adminPage.text,
    );
    assert.ok(
      nestedFileLi && /\bhidden\b/.test(nestedFileLi[0]),
      'fichier imbrique admin masque initialement (vue racine)',
    );
    assert.ok(!adminPage.text.includes(`<span class="folder-name">${hostile}</span>`), 'nom hostile non brut');

    const galleryPage = await lea.get('/app/files');
    assert.equal(galleryPage.status, 200);
    assert.ok(galleryPage.text.includes('id="gallery-folders" class="folders"'));
    assert.ok(galleryPage.text.includes('id="gallery-breadcrumb" class="folder-breadcrumb"'));
    assert.ok(galleryPage.text.includes('class="folder-open" data-path="vide"'));
    assert.ok(galleryPage.text.includes('data-path="vide"'));
    assert.ok(!galleryPage.text.includes('Dossier vide'), 'libelle Dossier vide absent de la galerie');
    assert.ok(
      galleryPage.text.includes('<span class="folder-count">0 fichier</span>'),
      'compteur dossier vide serveur',
    );
    assert.ok(
      galleryPage.text.includes(`data-path="${hostile.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`),
      'dossier hostile echappe dans la galerie',
    );
    assert.ok(!galleryPage.text.includes(`<span class="folder-name">${hostile}</span>`), 'nom hostile galerie non brut');
  } finally {
    await harness.close();
  }
});

test('atelier 0.28.0 : plafond maxListedFolders (200 par defaut) borne le listing', async () => {
  assert.equal(MAX_LISTED_FOLDERS, 200);
  // Chaine de dossiers a un seul enfant par niveau : l'ordre de lecture de
  // readdir ne change pas le resultat, les listes attendues sont donc exactes.
  // - plafond 4 (> 3 dossiers) : aucun arret, tous les fichiers sont rendus,
  //   y compris g.png voisin d un sous-dossier et les fichiers de d3 (4 segments) ;
  // - plafond 3 (atteint sur d3) : d3 est liste mais non parcouru, ses fichiers
  //   sont exclus et rien au-dela n apparait.
  const scenarios = [
    {
      maxListedFolders: 4,
      tree: ['d1/d2/d3', 'd1/d2/g.png', 'd1/d2/d3/f2.png', 'd1/d2/d3/f3.png'],
      folders: ['d1', 'd1/d2', 'd1/d2/d3'],
      files: ['d1/d2/d3/f2.png', 'd1/d2/d3/f3.png', 'd1/d2/g.png'],
      label: 'sous le plafond : aucun fichier perdu',
    },
    {
      maxListedFolders: 3,
      tree: ['d1/d2/d3', 'd1/d2/d3/f2.png', 'd1/d2/d3/f3.png'],
      folders: ['d1', 'd1/d2', 'd1/d2/d3'],
      files: [],
      label: 'au plafond : d3 liste mais non parcouru, ses fichiers exclus',
    },
  ];
  for (const scenario of scenarios) {
    const harness = await startPortal({
      portal: { maxListedFolders: scenario.maxListedFolders },
    });
    try {
      const admin = makeClient(harness.baseUrl);
      await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
      assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
      const leaDir = path.join(harness.atelierRoot, 'lea');
      fs.mkdirSync(leaDir, { recursive: true });
      for (const rel of scenario.tree) {
        const full = path.join(leaDir, rel);
        if (rel.endsWith('.png')) fs.writeFileSync(full, 'x');
        else fs.mkdirSync(full, { recursive: true });
      }
      const lea = makeClient(harness.baseUrl);
      await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
      const baseFds = selfFdCount();
      const list = await lea.get('/api/me/files');
      const adminList = await admin.get('/api/admin/files/lea');
      assert.equal(list.status, 200);
      assert.equal(adminList.status, 200);
      assert.deepEqual(list.data.folders, scenario.folders, `dossiers membre exacts (${scenario.label})`);
      assert.deepEqual(
        adminList.data.folders,
        scenario.folders,
        `dossiers admin exacts (${scenario.label})`,
      );
      assert.deepEqual(
        list.data.files.map((f) => f.name),
        scenario.files,
        `fichiers membre exacts (${scenario.label})`,
      );
      assert.deepEqual(
        adminList.data.files.map((f) => f.name),
        scenario.files,
        `fichiers admin exacts (${scenario.label})`,
      );
      assert.equal(selfFdCount(), baseFds, 'aucun fd residuel apres plafond dossiers');
    } finally {
      await harness.close();
    }
  }
});

test('atelier 0.28.0 (VM initGallery) : dossiers, fil d\'Ariane, vue courante, selection, ZIP, viewer, retour racine et echappement', async () => {
  const fixture = buildGalleryFixture();
  const hostile = 'hostile <img src=x onerror=1>';
  let folders = ['a', 'a/b', 'exposes', 'exposes/abeilles', hostile, 'vide'];
  let files = [
    { name: 'a/img.png', size: 10, modified: '2026-01-02T00:00:00.000Z', type: 'image/png' },
    { name: 'a/doc.pptx', size: 20, modified: '2026-01-03T00:00:00.000Z', type: 'presentation' },
    { name: 'a/b/profond.html', size: 30, modified: '2026-01-01T00:00:00.000Z', type: 'text/html' },
    { name: 'exposes/abeilles/fleur.png', size: 40, modified: '2026-01-04T00:00:00.000Z', type: 'image/png' },
    { name: `${hostile}/evil.png`, size: 50, modified: '2026-01-05T00:00:00.000Z', type: 'image/png' },
    { name: 'racine.png', size: 60, modified: '2026-01-06T00:00:00.000Z', type: 'image/png' },
    { name: 'notes.html', size: 70, modified: '2026-01-07T00:00:00.000Z', type: 'text/html' },
  ];
  const fetchCalls = [];
  let downloadImpl = null;
  let deleteImpl = null;
  const windowMock = { location: { href: '' } };
  const createdUrls = [];
  const timeouts = [];
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    URL: {
      createObjectURL(blob) {
        const url = 'blob:mock-' + (createdUrls.length + 1);
        createdUrls.push({ url, blob });
        return url;
      },
      revokeObjectURL() {},
    },
    setTimeout(fn, ms) {
      timeouts.push({ fn, ms });
      return timeouts.length;
    },
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/me/files') {
        return Promise.resolve({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ files: files.slice(), folders: folders.slice() }),
        });
      }
      if (url === '/api/me/files/download') return downloadImpl(url, options);
      if (url === '/api/me/files/delete') return deleteImpl(url, options);
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: (name) => /\.(png|jpe?g|webp|gif)$/i.test(name),
    isRasterFile: () => false,
  });
  vm.runInContext(`${vmAppSource()}\nthis.__gallery = { initGallery };`, context);
  context.__gallery.initGallery();
  await flushPromises();

  function findClass(root, cls) {
    let found = null;
    (function walk(node) {
      const children = node.children || [];
      for (const child of children) {
        if (!found && String(child.className || '').split(/\s+/).includes(cls)) found = child;
        walk(child);
      }
    })(root);
    return found;
  }
  function folderLi(path) {
    return fixture.foldersEl.children.find((li) => li.getAttribute('data-path') === path) || null;
  }
  function folderCount(path) {
    const li = folderLi(path);
    assert.ok(li, `dossier ${path} affiche`);
    return findClass(li, 'folder-count').textContent;
  }
  function card(name) {
    return fixture.listEl.children.find((c) => c.getAttribute('data-name') === name) || null;
  }
  function openFolder(path) {
    clickNode(folderLi(path).children[0]);
  }

  // Racine : dossiers directs visibles avec compteurs recursifs, y compris vide,
  // noms via textContent (aucun balisage injecte).
  assert.equal(fixture.breadcrumbEl.hidden, true);
  assert.deepEqual(
    fixture.foldersEl.children.map((li) => li.getAttribute('data-path')),
    ['a', 'exposes', hostile, 'vide'],
  );
  assert.equal(folderCount('a'), '3 fichiers');
  assert.equal(folderCount('exposes'), '1 fichier');
  assert.equal(folderCount('vide'), '0 fichier');
  assert.equal(folderCount(hostile), '1 fichier');
  const hostileName = findClass(folderLi(hostile).children[0], 'folder-name');
  assert.equal(hostileName.textContent, hostile);
  assert.equal(hostileName.children.length, 0, 'nom hostile non interprete comme balise');
  assert.equal(hostileName.tagName, 'SPAN');
  assert.equal(fixture.listEl.children.length, 2);
  assert.equal(fixture.statusEl.textContent, '2 fichiers.');

  // Clavier : Entree puis Espace sur .folder-open ouvrent les dossiers.
  let keyPrevented = false;
  const exposesBtn = folderLi('exposes').children[0];
  (exposesBtn.listeners.keydown || []).forEach((fn) =>
    fn({
      key: 'Enter',
      preventDefault() {
        keyPrevented = true;
      },
    }),
  );
  assert.equal(keyPrevented, true);
  assert.equal(fixture.breadcrumbEl.hidden, false);
  assert.deepEqual(
    fixture.foldersEl.children.map((li) => li.getAttribute('data-path')),
    ['exposes/abeilles'],
  );
  keyPrevented = false;
  const abeillesBtn = folderLi('exposes/abeilles').children[0];
  (abeillesBtn.listeners.keydown || []).forEach((fn) =>
    fn({
      key: ' ',
      preventDefault() {
        keyPrevented = true;
      },
    }),
  );
  assert.equal(keyPrevented, true);
  assert.deepEqual(
    fixture.listEl.children.map((c) => c.getAttribute('data-name')),
    ['exposes/abeilles/fleur.png'],
  );
  assert.equal(fixture.statusEl.textContent, '1 fichier.');
  clickNode(fixture.breadcrumbEl.children[0].children[0].children[0]);
  assert.equal(fixture.breadcrumbEl.hidden, true);

  // Selection racine puis changement de dossier : selection videe.
  const rootBox = findClass(card('notes.html'), 'file-select');
  rootBox.checked = true;
  changeNode(rootBox);
  assert.equal(fixture.selectedCount.textContent, '1 sélectionné');
  openFolder('a');
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  assert.equal(fixture.downloadSelected.disabled, true);
  assert.equal(fixture.breadcrumbEl.hidden, false);
  assert.deepEqual(
    fixture.foldersEl.children.map((li) => li.getAttribute('data-path')),
    ['a/b'],
  );
  assert.equal(folderCount('a/b'), '1 fichier');
  assert.deepEqual(
    fixture.listEl.children.map((c) => c.getAttribute('data-name')),
    ['a/doc.pptx', 'a/img.png'],
  );

  // Type/Tri s'appliquent a la vue courante ; dossiers restent visibles.
  fixture.typeEl.value = 'presentation';
  changeNode(fixture.typeEl);
  assert.equal(fixture.foldersEl.children.length, 1, 'dossier toujours visible sous filtre');
  assert.deepEqual(
    fixture.listEl.children.map((c) => c.getAttribute('data-name')),
    ['a/doc.pptx'],
  );
  assert.equal(fixture.statusEl.textContent, '1 fichier affiché sur 2.');
  fixture.typeEl.value = 'all';
  changeNode(fixture.typeEl);
  fixture.sortEl.value = 'name-asc';
  changeNode(fixture.sortEl);
  assert.deepEqual(
    fixture.listEl.children.map((c) => c.getAttribute('data-name')),
    ['a/doc.pptx', 'a/img.png'],
  );
  // Tout selectionner = fichiers visibles du dossier courant uniquement.
  fixture.selectAll.checked = true;
  changeNode(fixture.selectAll);
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés');
  assert.ok(!fixture.selectedCount.textContent.includes('3'));

  // Viewer borne aux fichiers de la vue courante.
  clickNode(card('a/doc.pptx').children[0].children[1], { preventDefault() {} });
  assert.equal(fixture.viewer.hidden, false);
  assert.equal(fixture.viewerPosition.textContent, '1 sur 2');
  assert.equal(fixture.viewerNext.disabled, false);
  clickNode(fixture.viewerNext);
  assert.equal(fixture.viewerTitle.textContent, 'a/img.png');
  assert.equal(fixture.viewerPosition.textContent, '2 sur 2');
  assert.equal(fixture.viewerNext.disabled, true);
  assert.equal(fixture.viewerPrev.disabled, false);
  clickNode(fixture.viewerClose);

  // Fil d'Ariane : ancetre cliquable, segment courant non cliquable.
  openFolder('a/b');
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
  const crumbList = fixture.breadcrumbEl.children[0];
  assert.equal(crumbList.children.length, 5);
  assert.equal(crumbList.children[2].children[0].textContent, 'a');
  assert.equal(crumbList.children[4].children[0].tagName, 'SPAN');
  clickNode(crumbList.children[2].children[0]);
  assert.deepEqual(
    fixture.listEl.children.map((c) => c.getAttribute('data-name')),
    ['a/doc.pptx', 'a/img.png'],
  );

  // Selection courante, ZIP et suppression sur chemins relatifs complets.
  const imgBox = findClass(card('a/img.png'), 'file-select');
  imgBox.checked = true;
  changeNode(imgBox);
  assert.equal(fixture.selectedCount.textContent, '1 sélectionné');
  downloadImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      headers: vmHeaders({
        'Content-Disposition': 'attachment; filename="atelier-fichiers.zip"',
        'X-Files-Skipped': '0',
      }),
      blob: () => Promise.resolve({ marker: 'zip' }),
    });
  clickNode(fixture.downloadSelected);
  await flushPromises();
  const downloadCall = fetchCalls.find((call) => call.url === '/api/me/files/download');
  assert.ok(downloadCall);
  assert.deepEqual(JSON.parse(downloadCall.options.body), { names: ['a/img.png'] });
  timeouts.forEach((entry) => entry.fn());

  const imgDelete = findClass(card('a/img.png'), 'file-delete');
  clickNode(imgDelete);
  assert.equal(fixture.dialog.hidden, false);
  assert.ok(fixture.text.textContent.includes('a/img.png'));
  deleteImpl = () => {
    files = files.filter((f) => f.name !== 'a/img.png');
    return Promise.resolve({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ ok: true, deleted: ['a/img.png'], errors: [] }),
    });
  };
  clickNode(fixture.confirm);
  await flushPromises();
  const deleteCall = fetchCalls.find((call) => call.url === '/api/me/files/delete');
  assert.deepEqual(JSON.parse(deleteCall.options.body), { names: ['a/img.png'] });
  assert.equal(fixture.breadcrumbEl.hidden, false, 'reste dans le dossier courant');
  assert.deepEqual(
    fixture.listEl.children.map((c) => c.getAttribute('data-name')),
    ['a/doc.pptx'],
  );
  assert.equal(fixture.statusEl.textContent, '1 fichier.');

  // Dossier vide : message dedie.
  clickNode(fixture.breadcrumbEl.children[0].children[0].children[0]);
  openFolder('vide');
  assert.equal(fixture.foldersEl.children.length, 0);
  assert.equal(fixture.listEl.children.length, 0);
  assert.equal(fixture.statusEl.textContent, 'Aucun fichier listé dans ce dossier.');
  assert.equal(fixture.breadcrumbEl.children[0].children[2].children[0].textContent, 'vide');

  // Dossier courant disparu au rechargement : retour racine (ici via la
  // suppression qui retire aussi le dossier des listes).
  clickNode(fixture.breadcrumbEl.children[0].children[0].children[0]);
  openFolder('exposes');
  openFolder('exposes/abeilles');
  assert.equal(fixture.listEl.children.length, 1);
  const fleurDelete = findClass(card('exposes/abeilles/fleur.png'), 'file-delete');
  clickNode(fleurDelete);
  deleteImpl = () => {
    files = files.filter((f) => f.name !== 'exposes/abeilles/fleur.png');
    folders = folders.filter((f) => f !== 'exposes/abeilles');
    return Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve({ ok: true, deleted: ['exposes/abeilles/fleur.png'], errors: [] }),
    });
  };
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(fixture.breadcrumbEl.hidden, true, 'retour racine si dossier disparu');
  assert.deepEqual(
    fixture.foldersEl.children.map((li) => li.getAttribute('data-path')),
    ['a', 'exposes', hostile, 'vide'],
  );
  assert.deepEqual(
    fixture.listEl.children.map((c) => c.getAttribute('data-name')),
    ['notes.html', 'racine.png'],
  );
  assert.equal(fixture.statusEl.textContent, '2 fichiers.');
});

test('atelier 0.28.0 (VM initAdminFiles) : navigation independante par compte, filtres, selection multi-comptes, vides et echappement', async () => {
  const fixture = buildAdminFixture(false);
  const hostile = 'hostile <b>&"x"';
  fixture.addAccount(
    'lea',
    [
      { name: 'racine.png', size: 10, modified: '2026-01-01T00:00:00.000Z' },
      { name: 'dossier/img.png', size: 20, modified: '2026-01-02T00:00:00.000Z' },
      { name: 'dossier/doc.pptx', size: 30, modified: '2026-01-03T00:00:00.000Z' },
      { name: 'dossier/sous/profond.html', size: 40, modified: '2026-01-04T00:00:00.000Z' },
      { name: `${hostile}/evil.png`, size: 50, modified: '2026-01-05T00:00:00.000Z' },
    ],
    ['dossier', 'dossier/sous', 'vide', hostile],
  );
  fixture.addAccount(
    'tom',
    [
      { name: 'x.png', size: 60, modified: '2026-01-06T00:00:00.000Z' },
      { name: 'autre/y.pptx', size: 70, modified: '2026-01-07T00:00:00.000Z' },
    ],
    ['autre'],
  );
  const fetchCalls = [];
  let deleteImpl = null;
  const windowMock = { location: { href: '' } };
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/admin/files/delete') return deleteImpl(url, options);
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: () => false,
    isRasterFile: () => false,
  });
  vm.runInContext(`${vmAppSource()}\nthis.__admin = { initAdminFiles };`, context);
  context.__admin.initAdminFiles();
  await flushPromises();

  const lea = fixture.sections.lea;
  const tom = fixture.sections.tom;
  function itemVisible(section, name) {
    return section.items[name] && section.items[name].li.hidden === false;
  }
  function clickRootCrumb(section) {
    clickNode(section.breadcrumb.children[0].children[0].children[0]);
  }

  // Racine independante par compte : seuls les fichiers racine sont visibles.
  assert.equal(itemVisible(lea, 'racine.png'), true);
  assert.equal(itemVisible(lea, 'dossier/img.png'), false);
  assert.equal(itemVisible(lea, 'dossier/doc.pptx'), false);
  assert.equal(itemVisible(tom, 'x.png'), true);
  assert.equal(itemVisible(tom, 'autre/y.pptx'), false);
  assert.equal(lea.folderItems.dossier.li.hidden, false);
  assert.equal(lea.folderItems['dossier/sous'].li.hidden, true);
  assert.equal(lea.folderItems.vide.li.hidden, false);
  assert.equal(lea.folderItems.vide.countEl.textContent, '0 fichier');
  assert.equal(lea.folderItems.dossier.countEl.textContent, '3 fichiers');
  assert.equal(lea.folderItems[hostile].nameEl.textContent, hostile);
  assert.equal(lea.folderItems[hostile].nameEl.children.length, 0);
  assert.equal(lea.breadcrumb.hidden, true);
  assert.equal(tom.breadcrumb.hidden, true);
  assert.equal(fixture.statusEl.textContent, '2 fichiers.');

  // Selection multi-comptes, puis changement de dossier d'un compte : seule
  // la selection de ce compte est videe, l'autre est conservee.
  lea.items['racine.png'].box.checked = true;
  changeNode(lea.items['racine.png'].box);
  tom.items['x.png'].box.checked = true;
  changeNode(tom.items['x.png'].box);
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés');
  clickNode(lea.folderItems.dossier.btn);
  assert.equal(fixture.selectedCount.textContent, '1 sélectionné');
  assert.equal(tom.items['x.png'].box.checked, true);
  assert.equal(lea.items['racine.png'].li.classList.contains('selected'), false);
  assert.equal(lea.breadcrumb.hidden, false);
  assert.equal(tom.breadcrumb.hidden, true);
  assert.equal(lea.folderItems.dossier.li.hidden, true, 'dossier courant non liste');
  assert.equal(lea.folderItems['dossier/sous'].li.hidden, false);
  assert.equal(itemVisible(lea, 'racine.png'), false);
  assert.deepEqual(visibleFileNames(lea.ul), ['dossier/doc.pptx', 'dossier/img.png']);
  assert.deepEqual(visibleFileNames(tom.ul), ['x.png']);
  assert.equal(fixture.statusEl.textContent, '3 fichiers.');

  // Filtres/Tri globaux appliques a chaque vue courante ; dossiers visibles.
  fixture.typeEl.value = 'presentation';
  changeNode(fixture.typeEl);
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné', 'Type vide la selection');
  assert.equal(tom.items['x.png'].box.checked, false, 'case decochee apres Type');
  assert.equal(lea.items['racine.png'].box.checked, false, 'case lea decochee apres Type');
  assert.equal(lea.folderItems['dossier/sous'].li.hidden, false, 'dossier visible sous filtre');
  assert.deepEqual(visibleFileNames(lea.ul), ['dossier/doc.pptx']);
  assert.deepEqual(visibleFileNames(tom.ul), []);
  assert.equal(lea.emptyFiltered.hidden, true);
  assert.equal(lea.emptyNone.hidden, true);
  assert.equal(tom.emptyFiltered.hidden, false);
  assert.equal(tom.emptyNone.hidden, true);
  assert.equal(fixture.statusEl.textContent, '1 fichier affiché sur 3.');
  fixture.typeEl.value = 'all';
  changeNode(fixture.typeEl);
  // Selection multi-comptes sur les vues courantes, puis Tri : tout est vide.
  lea.items['dossier/doc.pptx'].box.checked = true;
  changeNode(lea.items['dossier/doc.pptx'].box);
  tom.items['x.png'].box.checked = true;
  changeNode(tom.items['x.png'].box);
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés');
  fixture.sortEl.value = 'name-asc';
  changeNode(fixture.sortEl);
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné', 'Tri vide la selection');
  assert.equal(tom.items['x.png'].box.checked, false, 'case tom decochee apres Tri');
  assert.equal(lea.items['dossier/doc.pptx'].box.checked, false, 'case lea decochee apres Tri');
  assert.equal(
    lea.items['dossier/doc.pptx'].li.classList.contains('selected'),
    false,
    'classe selected retiree apres Tri',
  );
  assert.deepEqual(visibleFileNames(lea.ul), ['dossier/doc.pptx', 'dossier/img.png']);

  // Navigation independante : lea dans dossier/sous, tom dans autre ; fil
  // d'Ariane distinct par compte.
  clickNode(lea.folderItems['dossier/sous'].btn);
  assert.equal(lea.breadcrumb.hidden, false);
  assert.equal(lea.breadcrumb.children[0].children.length, 5);
  assert.equal(lea.breadcrumb.children[0].children[4].children[0].textContent, 'sous');
  assert.deepEqual(visibleFileNames(lea.ul), ['dossier/sous/profond.html']);
  clickNode(tom.folderItems.autre.btn);
  assert.equal(tom.breadcrumb.hidden, false);
  assert.equal(tom.breadcrumb.children[0].children[2].children[0].textContent, 'autre');
  assert.equal(lea.breadcrumb.children[0].children[2].children[0].textContent, 'dossier');
  assert.deepEqual(visibleFileNames(tom.ul), ['autre/y.pptx']);
  assert.equal(fixture.statusEl.textContent, '2 fichiers.');

  // Retour racine par le fil d'Ariane puis dossier vide : etat vide du compte.
  clickRootCrumb(lea);
  assert.equal(lea.breadcrumb.hidden, true);
  assert.equal(lea.folderItems.dossier.li.hidden, false);
  clickNode(lea.folderItems.vide.btn);
  assert.equal(lea.emptyNone.hidden, false);
  assert.equal(lea.emptyFiltered.hidden, true);
  assert.deepEqual(visibleFileNames(lea.ul), []);
  assert.equal(fixture.statusEl.textContent, '1 fichier.');

  // Tout selectionner = fichiers visibles de toutes les vues courantes
  // (ici tom/autre y.pptx uniquement).
  fixture.selectAll.checked = true;
  changeNode(fixture.selectAll);
  assert.equal(fixture.selectedCount.textContent, '1 sélectionné');
  assert.equal(tom.items['autre/y.pptx'].box.checked, true);
  assert.ok(!lea.items['racine.png'].box.checked);

  // Suppression d'un fichier admin : reste dans la vue courante du compte.
  clickNode(tom.items['autre/y.pptx'].del);
  assert.equal(fixture.dialog.hidden, false);
  assert.ok(fixture.text.textContent.includes('tom/autre/y.pptx'));
  deleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          deleted: [{ account: 'tom', name: 'autre/y.pptx' }],
          errors: [],
        }),
    });
  clickNode(fixture.confirm);
  await flushPromises();
  assert.equal(tom.items['autre/y.pptx'].li.parentNode, null);
  assert.equal(tom.breadcrumb.hidden, false, 'tom reste dans autre');
  assert.equal(tom.emptyNone.hidden, false, 'vue courante vide');
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné');
});

// ---------------------------------------------------------------------------
// 0.29.0 — Suppression recursive d'un dossier (galerie, admin, atelier) ADR-0097.
// ---------------------------------------------------------------------------

test('atelier 0.29.0 : suppression de dossier membre (401/403/405/400/404, protections, recursif, journal)', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');
    const outside = path.join(harness.root, 'outside');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(tomDir, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const write = (base, rel, data) => {
      const full = path.join(base, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, data);
      return full;
    };
    write(leaDir, 'src/a.png', 'SRC-A');
    write(leaDir, 'src/sib.png', 'SRC-SIB');
    write(leaDir, 'src/sous/b.html', '<p>SRC-B</p>');
    write(leaDir, 'src/sous/profond/c.pptx', 'SRC-C');
    write(leaDir, 'keep/garde.png', 'KEEP');
    fs.mkdirSync(path.join(leaDir, 'vide'), { recursive: true });
    write(leaDir, 'tags/z.png', 'Z');
    write(leaDir, 'tags/.cache.png', 'HIDDEN');
    write(leaDir, 'cont/upload-x.png', 'UPLOAD');
    write(leaDir, 'upload-cont/upload-y.png', 'UP-UPLOAD');
    write(leaDir, 'sym/ok.png', 'SYM-OK');
    write(outside, 'secret.png', 'SECRET');
    fs.symlinkSync(path.join(outside, 'secret.png'), path.join(leaDir, 'sym/lien.png'));
    fs.symlinkSync(outside, path.join(leaDir, 'linkdir'));
    write(leaDir, 'upload-dir/sous/x.png', 'UP');
    write(tomDir, 'photo.png', 'TOM-PHOTO');

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const csrf = await pageCsrf(lea);
    const postDelete = (json, opts = {}) =>
      lea.post('/api/me/folders/delete', {
        json,
        csrf: opts.csrf === undefined ? csrf : opts.csrf,
        origin: opts.origin,
      });

    // 401 sans session.
    const anon = makeClient(harness.baseUrl);
    assert.equal(
      (await anon.post('/api/me/folders/delete', { json: { path: 'vide' }, csrf: 'x' })).status,
      401,
    );
    // 405 sur les autres methodes (route dediee, aucune capture dynamique).
    assert.equal((await lea.get('/api/me/folders/delete')).status, 405);
    assert.equal(
      (await lea.request('/api/me/folders/delete', { method: 'PUT', csrf })).status,
      405,
    );
    assert.equal(
      (await lea.request('/api/me/folders/delete', { method: 'DELETE', csrf })).status,
      405,
    );
    // CSRF / Origin : 403, rien supprime.
    assert.equal((await postDelete({ path: 'src' }, { csrf: 'mauvais' })).status, 403);
    assert.equal((await postDelete({ path: 'src' }, { origin: 'http://evil.test' })).status, 403);
    assert.equal(
      (await lea.post('/api/me/folders/delete', { json: { path: 'src' }, csrf, origin: null }))
        .status,
      403,
    );
    assert.ok(fs.existsSync(path.join(leaDir, 'src/a.png')));

    // Corps/chemins invalides : 400 sans aucune suppression.
    const invalidBodies = [
      { json: {} },
      { json: { path: 42 } },
      { json: { path: ['src'] } },
      { json: { path: '' } },
      { json: { path: '/' } },
      { json: { path: '.' } },
      { json: { path: '.cache' } },
      { json: { path: 'a/../b' } },
      { json: { path: 'src//sous' } },
      { json: { path: 'src/' } },
      { json: { path: 'src\\sous' } },
      { json: { path: 'a/b/c/d/e' } },
      { json: { path: 'upload-x' } },
      { json: { path: 'upload-dir/sous' } },
      { json: { path: 'x'.repeat(241) } },
      { json: { path: 'a\u0000b' } },
    ];
    for (const entry of invalidBodies) {
      const res = await postDelete(entry.json);
      assert.equal(res.status, 400, `corps invalide ${JSON.stringify(entry.json)}`);
      assert.equal(res.data?.ok, false);
      assert.ok(fs.existsSync(path.join(leaDir, 'src/a.png')), 'src intact apres 400');
    }
    const nullBody = await postDelete(null);
    assert.equal(nullBody.status, 400);
    assert.ok(fs.existsSync(path.join(leaDir, 'src/a.png')));

    // 404 dossier introuvable (racine du compte jamais supprimable).
    const absent = await postDelete({ path: 'absent' });
    assert.equal(absent.status, 404);
    assert.equal(absent.data?.error, 'Dossier introuvable.');
    const absentNested = await postDelete({ path: 'src/absent' });
    assert.equal(absentNested.status, 404);
    // Fichier present au chemin : refuse (dossier attendu), 400.
    const fileTarget = await postDelete({ path: 'src/a.png' });
    assert.equal(fileTarget.status, 400);
    assert.equal(fileTarget.data?.error, 'Dossier refuse (dossier attendu).');
    assert.ok(fs.existsSync(path.join(leaDir, 'src/a.png')));

    // Symlink (dossier cible) refuse, cible hors compte intacte.
    const linkDir = await postDelete({ path: 'linkdir' });
    assert.equal(linkDir.status, 400);
    assert.equal(linkDir.data?.error, 'Dossier refuse (lien symbolique).');
    assert.ok(fs.lstatSync(path.join(leaDir, 'linkdir')).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(outside, 'secret.png')));

    // Preflight : contenu protege (cache, upload-*, symlink) refuse sans rien
    // supprimer, meme les fichiers valides voisins.
    const hidden = await postDelete({ path: 'tags' });
    assert.equal(hidden.status, 400);
    assert.equal(hidden.data?.error, 'Dossier refuse (fichier protege).');
    assert.ok(fs.existsSync(path.join(leaDir, 'tags/z.png')));
    assert.ok(fs.existsSync(path.join(leaDir, 'tags/.cache.png')));
    const upload = await postDelete({ path: 'cont' });
    assert.equal(upload.status, 400);
    assert.equal(upload.data?.error, 'Dossier refuse (fichier protege).');
    assert.ok(fs.existsSync(path.join(leaDir, 'cont/upload-x.png')));
    const uploadDir = await postDelete({ path: 'upload-cont' });
    assert.equal(uploadDir.status, 400);
    assert.equal(uploadDir.data?.error, 'Dossier invalide.');
    assert.ok(fs.existsSync(path.join(leaDir, 'upload-cont/upload-y.png')));
    const sym = await postDelete({ path: 'sym' });
    assert.equal(sym.status, 400);
    assert.equal(sym.data?.error, 'Dossier refuse (lien symbolique).');
    assert.ok(fs.existsSync(path.join(leaDir, 'sym/ok.png')));
    assert.ok(fs.lstatSync(path.join(leaDir, 'sym/lien.png')).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(outside, 'secret.png')));

    // Suppression recursive reelle : 4 fichiers, 3 dossiers (sous, profond, src).
    const res = await postDelete({ path: 'src' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, {
      ok: true,
      deletedFiles: 4,
      deletedFolders: 3,
    });
    assert.ok(!fs.existsSync(path.join(leaDir, 'src')));
    assert.ok(fs.existsSync(path.join(leaDir, 'keep/garde.png')), 'voisin conserve');
    assert.ok(fs.existsSync(path.join(leaDir, 'vide')), 'dossier vide voisin conserve');
    assert.ok(fs.existsSync(path.join(tomDir, 'photo.png')), 'autre compte intact');
    assert.ok(fs.existsSync(path.join(outside, 'secret.png')), 'hors compte intact');

    const list = await lea.get('/api/me/files');
    assert.equal(list.status, 200);
    assert.ok(!list.data.files.some((f) => f.name.startsWith('src/')));
    assert.ok(!list.data.folders.some((f) => f === 'src' || f.startsWith('src/')));

    // Journal : evenements folder_delete, aucun chemin ni contenu.
    const log = readLog(harness);
    assert.ok(log.includes('"event":"folder_delete"'));
    assert.match(log, /"event":"folder_delete","account":"lea","result":"ok"/);
    assert.match(log, /"event":"folder_delete","account":"lea","result":"error"/);
    assert.ok(!log.includes('"path"'));
    assert.ok(!log.includes('src/a.png'));
    assert.ok(!log.includes('SRC-A'));
    assert.ok(!log.includes('TOM-PHOTO'));
  } finally {
    await harness.close();
  }
});

test('atelier 0.29.0 : suppression de dossier admin (401/403/405/400/404, isolation, journal)', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', 'tom-password-12345', 'Tom')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    const tomDir = path.join(harness.atelierRoot, 'tom');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(tomDir, { recursive: true });
    const write = (base, rel, data) => {
      const full = path.join(base, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, data);
    };
    write(leaDir, 'dossier/a.png', 'LEA-A');
    write(leaDir, 'dossier/sous/b.png', 'LEA-B');
    write(leaDir, 'garde.png', 'LEA-GARDE');
    write(tomDir, 'dossier/t.png', 'TOM-T');
    write(tomDir, 'dossier/sous/u.png', 'TOM-U');

    const adminPage = await admin.get('/admin/files');
    assert.equal(adminPage.status, 200);
    const adminCsrf = extractCsrf(adminPage.text);
    const postDelete = (json, opts = {}) =>
      admin.post('/api/admin/folders/delete', {
        json,
        csrf: opts.csrf === undefined ? adminCsrf : opts.csrf,
        origin: opts.origin,
      });

    // 401 sans session, 403 membre non admin.
    const anon = makeClient(harness.baseUrl);
    assert.equal(
      (await anon.post('/api/admin/folders/delete', {
        json: { account: 'lea', path: 'dossier' },
        csrf: 'x',
      })).status,
      401,
    );
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const leaCsrf = await pageCsrf(lea);
    assert.equal(
      (await lea.post('/api/admin/folders/delete', {
        json: { account: 'lea', path: 'dossier' },
        csrf: leaCsrf,
      })).status,
      403,
    );
    assert.ok(fs.existsSync(path.join(leaDir, 'dossier/a.png')));

    // 405 sur les autres methodes.
    assert.equal((await admin.get('/api/admin/folders/delete')).status, 405);
    assert.equal(
      (await admin.request('/api/admin/folders/delete', { method: 'PUT', csrf: adminCsrf }))
        .status,
      405,
    );
    assert.equal(
      (await admin.request('/api/admin/folders/delete', { method: 'DELETE', csrf: adminCsrf }))
        .status,
      405,
    );
    // CSRF / Origin : 403.
    assert.equal(
      (await postDelete({ account: 'lea', path: 'dossier' }, { csrf: 'mauvais' })).status,
      403,
    );
    assert.equal(
      (await postDelete({ account: 'lea', path: 'dossier' }, { origin: 'http://evil.test' }))
        .status,
      403,
    );
    assert.ok(fs.existsSync(path.join(leaDir, 'dossier/a.png')));

    // Corps invalides : 400.
    const invalidBodies = [
      {},
      { path: 'dossier' },
      { account: 'lea' },
      { account: 'inconnu', path: 'dossier' },
      { account: '../lea', path: 'dossier' },
      { account: 'lea', path: '' },
      { account: 'lea', path: '../dossier' },
      { account: 'lea', path: 'dossier//sous' },
      { account: 'lea', path: 'a/b/c/d/e' },
      { account: 'lea', path: 'upload-x' },
      { account: 'lea', path: '.cache' },
      { account: 'lea', path: 42 },
      { account: 42, path: 'dossier' },
    ];
    for (const body of invalidBodies) {
      const res = await postDelete(body);
      assert.equal(res.status, 400, `corps invalide ${JSON.stringify(body)}`);
      assert.equal(res.data?.ok, false);
      assert.ok(fs.existsSync(path.join(leaDir, 'dossier/a.png')));
      assert.ok(fs.existsSync(path.join(tomDir, 'dossier/t.png')));
    }
    const nullAdminBody = await postDelete(null);
    assert.equal(nullAdminBody.status, 400);
    assert.ok(fs.existsSync(path.join(leaDir, 'dossier/a.png')));

    // 404 dossier introuvable.
    const absent = await postDelete({ account: 'lea', path: 'absent' });
    assert.equal(absent.status, 404);
    assert.equal(absent.data?.error, 'Dossier introuvable.');

    // Suppression du dossier de lea uniquement : tom au meme chemin intact.
    const res = await postDelete({ account: 'lea', path: 'dossier' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { ok: true, deletedFiles: 2, deletedFolders: 2 });
    assert.ok(!fs.existsSync(path.join(leaDir, 'dossier')));
    assert.ok(fs.existsSync(path.join(leaDir, 'garde.png')));
    assert.ok(fs.existsSync(path.join(tomDir, 'dossier/t.png')), 'tom isole');
    assert.ok(fs.existsSync(path.join(tomDir, 'dossier/sous/u.png')), 'tom sous isole');

    const log = readLog(harness);
    assert.ok(log.includes('"event":"admin_folder_delete"'));
    assert.match(
      log,
      /"event":"admin_folder_delete"[^}]*"account":"lea"[^}]*"result":"ok"[^}]*"actor":"admin"/,
    );
    assert.ok(log.includes('"result":"error"'));
    assert.ok(!log.includes('"path"'));
    assert.ok(!log.includes('LEA-A'));
    assert.ok(!log.includes('TOM-T'));
  } finally {
    await harness.close();
  }
});

test('atelier 0.29.0 : plafonds de suppression (entrees et profondeur) refusent avant toute suppression', async () => {
  assert.equal(MAX_FOLDER_DELETE_ENTRIES, 2000);
  assert.equal(MAX_FOLDER_DELETE_DEPTH, 16);
  const harness = await startPortal({
    portal: { maxFolderDeleteEntries: 3, maxFolderDeleteDepth: 3 },
  });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(leaDir, { recursive: true });
    fs.mkdirSync(path.join(leaDir, 'gros'), { recursive: true });
    for (let i = 1; i <= 4; i += 1) {
      fs.writeFileSync(path.join(leaDir, 'gros', `f${i}.png`), 'x');
    }
    fs.mkdirSync(path.join(leaDir, 'profond/a/b/c'), { recursive: true });
    fs.writeFileSync(path.join(leaDir, 'profond/a/b/c/prof.png'), 'x');
    fs.mkdirSync(path.join(leaDir, 'petit'), { recursive: true });
    fs.writeFileSync(path.join(leaDir, 'petit/p1.png'), 'x');
    fs.writeFileSync(path.join(leaDir, 'petit/p2.png'), 'x');

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const csrf = await pageCsrf(lea);
    const postDelete = (pathValue) =>
      lea.post('/api/me/folders/delete', { json: { path: pathValue }, csrf });

    const tooMany = await postDelete('gros');
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.data?.error, 'Dossier trop volumineux à supprimer.');
    assert.equal(fs.readdirSync(path.join(leaDir, 'gros')).length, 4, 'gros intact');
    const tooDeep = await postDelete('profond');
    assert.equal(tooDeep.status, 400);
    assert.equal(tooDeep.data?.error, 'Dossier trop profond à supprimer.');
    assert.ok(fs.existsSync(path.join(leaDir, 'profond/a/b/c/prof.png')));
    const petit = await postDelete('petit');
    assert.equal(petit.status, 200);
    assert.deepEqual(petit.data, { ok: true, deletedFiles: 2, deletedFolders: 1 });
    assert.ok(!fs.existsSync(path.join(leaDir, 'petit')));
  } finally {
    await harness.close();
  }
});

test('atelier 0.29.0 : markup boutons .folder-delete, modales dediees, CSS 44 px et app.js', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const leaDir = path.join(harness.atelierRoot, 'lea');
    fs.mkdirSync(path.join(leaDir, 'exposes', 'abeilles'), { recursive: true });
    fs.writeFileSync(path.join(leaDir, 'exposes', 'abeilles', 'fleur.png'), 'x');
    const hostile = 'hostile <b>&"x"';
    fs.mkdirSync(path.join(leaDir, hostile), { recursive: true });
    fs.writeFileSync(path.join(leaDir, hostile, 'evil.png'), 'x');
    const hostileEsc = hostile
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const page = await lea.get('/app/files');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-security-policy'), CSP, 'CSP inchangee');
    assert.ok(
      page.text.includes(
        'class="folder-delete" data-path="exposes" aria-label="Supprimer le dossier exposes" title="Supprimer le dossier exposes"',
      ),
      'bouton suppression dossier galerie',
    );
    assert.ok(
      page.text.includes(
        `class="folder-delete" data-path="${hostileEsc}" aria-label="Supprimer le dossier ${hostileEsc}" title="Supprimer le dossier ${hostileEsc}"`,
      ),
      'bouton suppression dossier galerie echappe',
    );
    assert.ok(
      page.text.includes(
        '<div id="gallery-folder-delete-dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="gallery-folder-delete-title" aria-describedby="gallery-folder-delete-text" hidden>',
      ),
    );
    assert.ok(
      page.text.includes('<h3 id="gallery-folder-delete-title">Supprimer le dossier ?</h3>'),
    );
    assert.ok(page.text.includes('id="gallery-folder-delete-backdrop" class="modal-backdrop"'));
    assert.ok(page.text.includes('id="gallery-folder-delete-text" class="muted modal-text"'));
    assert.ok(
      page.text.includes('id="gallery-folder-delete-cancel" class="ghost">Annuler</button>'),
    );
    assert.ok(
      page.text.includes('id="gallery-folder-delete-confirm" class="danger">Supprimer</button>'),
    );
    assert.ok(
      page.text.indexOf('id="gallery-folder-delete-dialog"') <
        page.text.indexOf('<script src="/static/app.js" defer></script>'),
      'modale avant app.js',
    );
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(page.text), 'aucun script inline');

    const adminPage = await admin.get('/admin/files');
    assert.equal(adminPage.status, 200);
    assert.ok(
      adminPage.text.includes(
        'class="folder-delete" data-account="lea" data-path="exposes" aria-label="Supprimer le dossier exposes" title="Supprimer le dossier exposes"',
      ),
      'bouton suppression dossier admin',
    );
    assert.ok(
      adminPage.text.includes(
        `class="folder-delete" data-account="lea" data-path="${hostileEsc}" aria-label="Supprimer le dossier ${hostileEsc}" title="Supprimer le dossier ${hostileEsc}"`,
      ),
    );
    assert.ok(
      adminPage.text.includes(
        '<div id="admin-files-folder-delete-dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="admin-files-folder-delete-title" aria-describedby="admin-files-folder-delete-text" hidden>',
      ),
    );
    assert.ok(
      adminPage.text.includes(
        '<h3 id="admin-files-folder-delete-title">Supprimer le dossier ?</h3>',
      ),
    );
    assert.ok(
      adminPage.text.includes('id="admin-files-folder-delete-cancel" class="ghost">Annuler</button>'),
    );
    assert.ok(
      adminPage.text.includes(
        'id="admin-files-folder-delete-confirm" class="danger">Supprimer</button>',
      ),
    );

    const css = fs.readFileSync(
      path.join(PORTAL_STATIC_DIR, 'app.css'),
      'utf8',
    );
    assert.match(css, /\.folder-delete\s*\{[\s\S]*?min-height:\s*40px/);
    assert.match(css, /\.folder-delete:focus-visible\s*\{[\s\S]*?outline:\s*2px solid var\(--accent\)/);
    assert.match(
      css,
      /@media \(max-width: 859px\)[\s\S]*?\.folder-open,\s*\n\s*\.folder-delete,\s*\n\s*\.folder-crumb,[\s\S]*?min-height: 44px;/,
    );
    const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
    assert.ok(!appSource.includes('innerHTML'), 'aucun innerHTML dans app.js');
    assert.match(appSource, /'\/api\/me\/folders\/delete'/);
    assert.match(appSource, /'\/api\/admin\/folders\/delete'/);
    assert.match(appSource, /function folderDeleteMessage\(path, count\)/);
    assert.match(appSource, /function createFolderDeleteDialog\(cfg\)/);
    assert.ok(appSource.includes('Dossier supprimé.'));
    assert.ok(appSource.includes('Le dossier et tout son contenu seront supprimés définitivement.'));
  } finally {
    await harness.close();
  }
});

test('atelier 0.29.0 (VM initGallery) : suppression de dossier confirmee, rechargement, focus, erreurs et echappement', async () => {
  const fixture = buildGalleryFixture();
  const hostile = 'hostile <b>&"q"';
  let folders = ['a', 'a/b', 'exposes', 'exposes/abeilles', 'vide', hostile];
  let files = [
    { name: 'a/img.png', size: 10, modified: '2026-01-02T00:00:00.000Z', type: 'image/png' },
    { name: 'exposes/abeilles/fleur.png', size: 20, modified: '2026-01-03T00:00:00.000Z', type: 'image/png' },
    { name: 'exposes/note.png', size: 30, modified: '2026-01-04T00:00:00.000Z', type: 'image/png' },
    { name: `${hostile}/evil.png`, size: 40, modified: '2026-01-05T00:00:00.000Z', type: 'image/png' },
    { name: 'racine.png', size: 50, modified: '2026-01-06T00:00:00.000Z', type: 'image/png' },
    { name: 'notes.html', size: 60, modified: '2026-01-07T00:00:00.000Z', type: 'text/html' },
  ];
  const fetchCalls = [];
  let folderDeleteImpl = null;
  const windowMock = { location: { href: '' } };
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/me/files') {
        return Promise.resolve({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ files: files.slice(), folders: folders.slice() }),
        });
      }
      if (url === '/api/me/folders/delete') return folderDeleteImpl(url, options);
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: (name) => /\.(png|jpe?g|webp|gif)$/i.test(name),
    isRasterFile: () => false,
  });
  vm.runInContext(
    `${vmAppSource()}\nthis.__gallery = { initGallery, folderDeleteMessage };`,
    context,
  );
  context.__gallery.initGallery();
  await flushPromises();

  const message0 = context.__gallery.folderDeleteMessage('x', 0);
  assert.ok(message0.includes('Dossier : x'));
  assert.ok(!message0.includes('fichier'));
  assert.ok(message0.includes('Le dossier et tout son contenu seront supprimés définitivement.'));
  assert.ok(context.__gallery.folderDeleteMessage('x', 1).includes('1 fichier listé sous ce dossier.'));
  assert.ok(
    context.__gallery.folderDeleteMessage('x', 3).includes('3 fichiers listés sous ce dossier.'),
  );

  function folderLi(pathValue) {
    return fixture.foldersEl.children.find((li) => li.getAttribute('data-path') === pathValue) || null;
  }
  function openBtn(pathValue) {
    return folderLi(pathValue).children[0];
  }
  function delBtn(pathValue) {
    return folderLi(pathValue).children[1];
  }
  function card(name) {
    return fixture.listEl.children.find((c) => c.getAttribute('data-name') === name) || null;
  }
  function boxOf(cardEl) {
    let found = null;
    (function walk(node) {
      node.children.forEach((child) => {
        if (!found && String(child.className || '').split(/\s+/).includes('file-select')) found = child;
        walk(child);
      });
    })(cardEl);
    return found;
  }
  const folderDeleteCalls = () => fetchCalls.filter((c) => c.url === '/api/me/folders/delete');
  function metaOf(cardEl) {
    const metas = [];
    (function walk(node) {
      node.children.forEach((child) => {
        if (String(child.className || '').split(/\s+/).includes('file-meta')) metas.push(child);
        walk(child);
      });
    })(cardEl);
    return metas;
  }
  for (const cardEl of fixture.listEl.children) {
    const metas = metaOf(cardEl);
    assert.equal(metas.length, 1, 'un seul .file-meta par carte fichier');
  }
  assert.equal(metaOf(card('notes.html'))[0].textContent, '60 o · date');

  // Ouvre la modale sans ouvrir le dossier, focus initial sur Annuler, inert.
  const exposesDel = delBtn('exposes');
  assert.equal(exposesDel.className, 'folder-delete');
  assert.equal(exposesDel.getAttribute('aria-label'), 'Supprimer le dossier exposes');
  assert.equal(exposesDel.getAttribute('title'), 'Supprimer le dossier exposes');
  let stopCalled = false;
  clickNode(exposesDel, {
    stopPropagation() {
      stopCalled = true;
    },
  });
  assert.equal(stopCalled, true, 'stopPropagation sur le bouton');
  assert.equal(fixture.folderDialog.hidden, false);
  assert.equal(fixture.breadcrumbEl.hidden, true, 'le dossier ne s ouvre pas');
  assert.ok(fixture.folderText.textContent.includes('exposes'));
  assert.ok(fixture.folderText.textContent.includes('2 fichiers listés sous ce dossier.'));
  assert.ok(
    fixture.folderText.textContent.includes(
      'Le dossier et tout son contenu seront supprimés définitivement.',
    ),
  );
  assert.equal(fixture.doc.activeElement, fixture.folderCancel, 'focus initial Annuler');
  assert.notEqual(fixture.gallery.getAttribute('inert'), null, 'arriere-plan inert');
  assert.equal(folderDeleteCalls().length, 0, 'aucune requete avant confirmation');

  // Annuler : ferme, focus rendu au declencheur, aucune requete.
  clickNode(fixture.folderCancel);
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(fixture.gallery.getAttribute('inert'), null);
  assert.equal(fixture.doc.activeElement, exposesDel, 'focus rendu au declencheur');
  assert.equal(folderDeleteCalls().length, 0);

  // Echap et backdrop ferment sans envoyer.
  clickNode(delBtn('exposes'));
  assert.equal(fixture.folderDialog.hidden, false);
  fixture.fireKeydown('Escape');
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(folderDeleteCalls().length, 0);
  clickNode(delBtn('exposes'));
  clickNode(fixture.folderBackdrop);
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(folderDeleteCalls().length, 0);

  // Selection courante puis confirmation : POST JSON + CSRF, rechargement,
  // statut, selection rafraichie, focus sur le bouton suivant.
  const notesBox = boxOf(card('notes.html'));
  notesBox.checked = true;
  changeNode(notesBox);
  assert.equal(fixture.selectedCount.textContent, '1 sélectionné');
  clickNode(delBtn('exposes'));
  folderDeleteImpl = (url, options) => {
    files = files.filter((f) => !f.name.startsWith('exposes/'));
    folders = folders.filter((f) => f !== 'exposes' && !f.startsWith('exposes/'));
    return Promise.resolve({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ ok: true, deletedFiles: 2, deletedFolders: 2 }),
    });
  };
  clickNode(fixture.folderConfirm);
  await flushPromises();
  const call = folderDeleteCalls()[0];
  assert.ok(call, 'requete de suppression envoyee');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.credentials, 'same-origin');
  assert.equal(call.options.headers['X-CSRF-Token'], 'csrf-test');
  assert.equal(call.options.headers['Content-Type'], 'application/json');
  assert.equal(call.options.headers.Accept, 'application/json');
  assert.deepEqual(JSON.parse(call.options.body), { path: 'exposes' });
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(fixture.actionStatus.textContent, 'Dossier supprimé.');
  assert.equal(fixture.errorEl.textContent, '');
  assert.equal(fixture.selectedCount.textContent, '0 sélectionné', 'selection rafraichie');
  assert.equal(fixture.breadcrumbEl.hidden, true, 'reste a la racine');
  assert.equal(folderLi('exposes'), null);
  assert.ok(folderLi('a'));
  assert.ok(folderLi('vide'));
  assert.ok(!fixture.listEl.children.some((c) => c.getAttribute('data-name').startsWith('exposes/')));
  assert.ok(card('notes.html'));
  assert.ok(card('racine.png'));
  assert.equal(
    fixture.doc.activeElement,
    openBtn(hostile),
    'focus sur le dossier suivant apres rechargement',
  );

  // Chemin hostile : texte en textContent, aucune balise interpretee.
  clickNode(delBtn(hostile));
  assert.equal(fixture.folderDialog.hidden, false);
  assert.ok(fixture.folderText.textContent.includes(hostile));
  assert.ok(fixture.folderText.textContent.includes('1 fichier listé sous ce dossier.'));
  assert.equal(fixture.folderText.children.length, 0, 'chemin hostile non interprete');
  fixture.fireKeydown('Escape');

  // Erreur HTTP : message dans #gallery-error, dossier conserve, focus rendu.
  folderDeleteImpl = () =>
    Promise.resolve({
      status: 400,
      ok: false,
      json: () => Promise.resolve({ ok: false, error: 'Dossier refuse.' }),
    });
  clickNode(delBtn('a'));
  clickNode(fixture.folderConfirm);
  await flushPromises();
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(fixture.errorEl.textContent, 'Suppression impossible. Dossier refuse.');
  assert.ok(folderLi('a'), 'dossier intact apres erreur');
  assert.equal(fixture.doc.activeElement, delBtn('a'), 'focus rendu apres erreur');

  // Erreur reseau : meme chemin d'erreur.
  folderDeleteImpl = () => Promise.reject(new Error('reseau'));
  clickNode(delBtn('a'));
  clickNode(fixture.folderConfirm);
  await flushPromises();
  assert.equal(fixture.errorEl.textContent, 'Suppression impossible. reseau');

  // 401 : redirection /login, aucune erreur affichee.
  fixture.errorEl.textContent = '';
  windowMock.location.href = '';
  folderDeleteImpl = () =>
    Promise.resolve({ status: 401, ok: false, json: () => Promise.resolve({}) });
  clickNode(delBtn('a'));
  clickNode(fixture.folderConfirm);
  await flushPromises();
  assert.equal(windowMock.location.href, '/login');
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(fixture.errorEl.textContent, '');
  assert.ok(folderLi('a'));
});

test('atelier 0.29.0 (VM initAdminFiles) : suppression de dossier par compte, DOM retire, selection isolee, focus et etats vides', async () => {
  const fixture = buildAdminFixture(false);
  const hostile = 'hostile <b>&"q"';
  fixture.addAccount(
    'lea',
    [
      { name: 'dossier/a.png', size: 10, modified: '2026-01-01T00:00:00.000Z' },
      { name: 'dossier/sous/b.png', size: 20, modified: '2026-01-02T00:00:00.000Z' },
      { name: 'racine.png', size: 30, modified: '2026-01-03T00:00:00.000Z' },
      { name: 'autre/c.png', size: 40, modified: '2026-01-04T00:00:00.000Z' },
      { name: `${hostile}/evil.png`, size: 50, modified: '2026-01-05T00:00:00.000Z' },
    ],
    ['dossier', 'dossier/sous', 'autre', 'vide', hostile],
  );
  fixture.addAccount(
    'tom',
    [
      { name: 'dossier/t.png', size: 60, modified: '2026-01-06T00:00:00.000Z' },
      { name: 'autre/u.png', size: 70, modified: '2026-01-07T00:00:00.000Z' },
    ],
    ['dossier', 'autre'],
  );
  fixture.addAccount(
    'zoe',
    [{ name: 'seul/x.png', size: 80, modified: '2026-01-08T00:00:00.000Z' }],
    ['seul'],
  );
  const fetchCalls = [];
  let folderDeleteImpl = null;
  const windowMock = { location: { href: '' } };
  const context = vm.createContext({
    document: fixture.doc,
    window: windowMock,
    fetch(url, options) {
      fetchCalls.push({ url, options });
      if (url === '/api/admin/folders/delete') return folderDeleteImpl(url, options);
      return Promise.reject(new Error('fetch inattendu: ' + url));
    },
    formatSize: (bytes) => (typeof bytes === 'number' ? bytes + ' o' : ''),
    formatDate: () => 'date',
    iconFor: () => '📄',
    isRasterName: () => false,
    isRasterFile: () => false,
  });
  vm.runInContext(`${vmAppSource()}\nthis.__admin = { initAdminFiles };`, context);
  context.__admin.initAdminFiles();
  await flushPromises();

  const lea = fixture.sections.lea;
  const tom = fixture.sections.tom;
  const zoe = fixture.sections.zoe;
  const folderDeleteCalls = () => fetchCalls.filter((c) => c.url === '/api/admin/folders/delete');

  // Selection multi-comptes : lea racine + tom dans dossier (vue independante).
  lea.items['racine.png'].box.checked = true;
  changeNode(lea.items['racine.png'].box);
  clickNode(tom.folderItems.dossier.btn);
  assert.equal(tom.breadcrumb.hidden, false);
  tom.items['dossier/t.png'].box.checked = true;
  changeNode(tom.items['dossier/t.png'].box);
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés');

  // Modale admin : stopPropagation, pas d'ouverture du dossier, focus Annuler.
  let stopCalled = false;
  clickNode(lea.folderItems.dossier.del, {
    stopPropagation() {
      stopCalled = true;
    },
  });
  assert.equal(stopCalled, true);
  assert.equal(fixture.folderDialog.hidden, false);
  assert.equal(lea.breadcrumb.hidden, true, 'le dossier lea ne s ouvre pas');
  assert.ok(fixture.folderText.textContent.includes('dossier'));
  assert.ok(fixture.folderText.textContent.includes('2 fichiers listés sous ce dossier.'));
  assert.equal(fixture.doc.activeElement, fixture.folderCancel);
  assert.equal(folderDeleteCalls().length, 0);

  // Annuler, Echap, backdrop : rien envoye, focus rendu.
  clickNode(fixture.folderCancel);
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(fixture.doc.activeElement, lea.folderItems.dossier.del);
  clickNode(lea.folderItems.dossier.del);
  fixture.fireKeydown('Escape');
  assert.equal(fixture.folderDialog.hidden, true);
  clickNode(lea.folderItems.dossier.del);
  clickNode(fixture.folderBackdrop);
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(folderDeleteCalls().length, 0);

  // Chemin hostile non interprete.
  clickNode(lea.folderItems[hostile].del);
  assert.equal(fixture.folderDialog.hidden, false);
  assert.ok(fixture.folderText.textContent.includes(hostile));
  assert.ok(fixture.folderText.textContent.includes('1 fichier listé sous ce dossier.'));
  assert.equal(fixture.folderText.children.length, 0);
  fixture.fireKeydown('Escape');

  // Confirmation : POST {account, path} + CSRF, DOM du compte retire, tom
  // isole, compteurs et selection de lea conservee pour les fichiers restants.
  clickNode(lea.folderItems.dossier.del);
  folderDeleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ ok: true, deletedFiles: 2, deletedFolders: 2 }),
    });
  clickNode(fixture.folderConfirm);
  await flushPromises();
  const call = folderDeleteCalls()[0];
  assert.ok(call);
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.credentials, 'same-origin');
  assert.equal(call.options.headers['X-CSRF-Token'], 'csrf-test');
  assert.equal(call.options.headers['Content-Type'], 'application/json');
  assert.equal(call.options.headers.Accept, 'application/json');
  assert.deepEqual(JSON.parse(call.options.body), { account: 'lea', path: 'dossier' });
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(fixture.actionStatus.textContent, 'Dossier supprimé.');
  assert.equal(fixture.errorEl.textContent, '');
  assert.equal(lea.folderItems.dossier.li.parentNode, null);
  assert.equal(lea.folderItems['dossier/sous'].li.parentNode, null);
  assert.equal(lea.items['dossier/a.png'].li.parentNode, null);
  assert.equal(lea.items['dossier/sous/b.png'].li.parentNode, null);
  assert.ok(lea.items['racine.png'].li.parentNode);
  assert.ok(lea.folderItems.autre.li.parentNode);
  assert.ok(lea.folderItems.vide.li.parentNode);
  assert.ok(tom.folderItems.dossier.li.parentNode, 'tom dossier intact');
  assert.ok(tom.items['dossier/t.png'].li.parentNode, 'tom fichier intact');
  assert.equal(tom.breadcrumb.hidden, false, 'tom reste dans dossier');
  assert.equal(lea.folderItems.autre.countEl.textContent, '1 fichier');
  assert.equal(fixture.selectedCount.textContent, '2 sélectionnés', 'selection non concernee conservee');
  assert.equal(lea.items['racine.png'].box.checked, true);
  assert.equal(tom.items['dossier/t.png'].box.checked, true);
  assert.equal(
    fixture.doc.activeElement,
    lea.folderItems.autre.btn,
    'focus sur le dossier suivant du compte',
  );

  // Erreur HTTP : message dans #admin-files-error, DOM intact, focus rendu.
  folderDeleteImpl = () =>
    Promise.resolve({
      status: 400,
      ok: false,
      json: () => Promise.resolve({ ok: false, error: 'Dossier refuse.' }),
    });
  clickNode(lea.folderItems.autre.del);
  clickNode(fixture.folderConfirm);
  await flushPromises();
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(fixture.errorEl.textContent, 'Suppression impossible. Dossier refuse.');
  assert.ok(lea.folderItems.autre.li.parentNode);
  assert.equal(fixture.doc.activeElement, lea.folderItems.autre.del);

  // 401 : redirection /login, ni erreur ni suppression DOM.
  fixture.errorEl.textContent = '';
  windowMock.location.href = '';
  folderDeleteImpl = () =>
    Promise.resolve({ status: 401, ok: false, json: () => Promise.resolve({}) });
  clickNode(lea.folderItems.vide.del);
  clickNode(fixture.folderConfirm);
  await flushPromises();
  assert.equal(windowMock.location.href, '/login');
  assert.equal(fixture.folderDialog.hidden, true);
  assert.equal(fixture.errorEl.textContent, '');
  assert.ok(lea.folderItems.vide.li.parentNode);

  // Etat vide apres suppression du seul dossier de zoe, focus de repli.
  folderDeleteImpl = () =>
    Promise.resolve({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ ok: true, deletedFiles: 1, deletedFolders: 1 }),
    });
  assert.equal(zoe.emptyNone.hidden, true);
  clickNode(zoe.folderItems.seul.del);
  clickNode(fixture.folderConfirm);
  await flushPromises();
  assert.equal(zoe.folderItems.seul.li.parentNode, null);
  assert.equal(zoe.items['seul/x.png'].li.parentNode, null);
  assert.equal(zoe.emptyNone.hidden, false, 'etat vide affiche');
  assert.equal(fixture.doc.activeElement, fixture.selectAll, 'focus de repli');
});

// ---------------------------------------------------------------------------
// 0.30.0 — ADR-0098 : graphique d'usage interactif (client) et sections
// repliables de /admin.
// ---------------------------------------------------------------------------

function usageChartTestDates() {
  const dates = [];
  for (let i = 0; i < 30; i += 1) {
    dates.push(new Date(Date.UTC(2026, 10, 26 + i)).toISOString().slice(0, 10));
  }
  return dates;
}

function usageChartTestPayload({ extraAccounts = 0 } = {}) {
  const dates = usageChartTestDates();
  const accounts = [
    { name: 'lea', color: 1, pattern: 0, total: 10 },
    { name: 'tom', color: 2, pattern: 0, total: 6 },
  ];
  for (let i = 0; i < extraAccounts; i += 1) {
    accounts.push({ name: `u${i}`, color: 1, pattern: 1, total: 1 });
  }
  const days = dates.map((date, index) => {
    const byAccount = {};
    if (index === 0) {
      byAccount.lea = 4;
      byAccount.tom = 5;
    } else if (index === 1) {
      byAccount.lea = 5;
    } else if (index === 2) {
      byAccount.lea = 1;
      byAccount.tom = 1;
    }
    for (let i = 0; i < extraAccounts; i += 1) {
      if (index === 3) byAccount[`u${i}`] = 1;
    }
    const total = Object.values(byAccount).reduce((sum, value) => sum + value, 0);
    return { date, total, byAccount };
  });
  const total = accounts.reduce((sum, account) => sum + account.total, 0);
  const maxDay = days.reduce((max, day) => Math.max(max, day.total), 0);
  return { days, accounts, total, maxDay };
}

function buildUsageChartFixture(payload, options = {}) {
  const dom = createVmDom();
  const doc = dom.doc;
  doc.createElementNS = (ns, tag) => dom.makeNode(tag);
  const figure = dom.el('figure', { className: 'admin-usage-chart', parent: dom.body });
  dom.el('figcaption', { text: 'Évolution des tokens sur 30 jours', parent: figure });
  const svg = dom.el('svg', { className: 'admin-usage-svg', parent: figure });
  svg.setAttribute('viewBox', '0 0 380 250');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-labelledby', 'usage-chart-title usage-chart-desc');
  dom.el('ul', { className: 'admin-chart-legend', parent: figure });
  const data = dom.el('script', { id: 'admin-usage-chart-data', parent: figure });
  data.textContent = JSON.stringify(payload);
  dom.el('details', { className: 'admin-chart-data', parent: figure });
  const windowMock = {
    location: { href: '' },
    matchMedia(query) {
      return {
        matches: Boolean(options.reducedMotion) && String(query).includes('prefers-reduced-motion'),
      };
    },
  };
  const context = vm.createContext({ document: doc, window: windowMock });
  vm.runInContext(
    `${vmAppSource()}\nthis.__usageChart = { initAdminUsageChart };`,
    context,
  );
  return {
    ...dom,
    figure,
    svg,
    data,
    context,
    windowMock,
    init() {
      context.__usageChart.initAdminUsageChart();
    },
  };
}

function walkNodes(root, visit) {
  for (const child of root.children || []) {
    visit(child);
    walkNodes(child, visit);
  }
}

function nodesByClass(root, cls) {
  const out = [];
  walkNodes(root, (node) => {
    if (String(node.className || '').split(/\s+/).includes(cls)) out.push(node);
  });
  return out;
}

function nodesByTag(root, tag) {
  const wanted = String(tag).toUpperCase();
  const out = [];
  walkNodes(root, (node) => {
    if (node.tagName === wanted) out.push(node);
  });
  return out;
}

function nodeText(root) {
  let text = String(root.textContent || '');
  for (const child of root.children || []) text += nodeText(child);
  return text;
}

function fireNodeEvent(node, type) {
  (node.listeners[type] || []).forEach((fn) => fn({ target: node }));
}

function yLabelsOf(svg) {
  return nodesByClass(svg, 'usage-chart-y-label').map((node) => node.textContent);
}

test('admin 0.30.0 : bloc JSON du graphique inoffensif et structure', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  const hostile = 'lea<script>"&</script>\u2028\u2029';
  const escapedHostile = hostile
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const accountsList = [
    { username: hostile, threads: [{ opencodeSessionId: 's1' }], hiddenThreads: [] },
    { username: 'tom', threads: [{ opencodeSessionId: 's2' }], hiddenThreads: [] },
  ];
  const entries = new Map([
    ['s1', { id: 's1', tokens: {}, time: { created: now, updated: now } }],
    ['s2', { id: 's2', tokens: {}, time: { created: now, updated: now } }],
  ]);
  const mk = (ms, total) =>
    parseOpencodeUsageMessage({
      type: 'assistant',
      finish: 'stop',
      time: { created: ms },
      tokens: { input: total },
    });
  const today = Date.parse('2026-12-25T09:00:00Z');
  const series = buildUsageSeries(
    accountsList,
    entries,
    new Map([
      ['s1', [mk(today, 25)]],
      ['s2', [mk(today, 100)]],
    ]),
    now,
  );
  const html = renderAdminUsageChart({ available: true, series });
  const match = html.match(
    /<script type="application\/json" id="admin-usage-chart-data">([\s\S]*?)<\/script>/,
  );
  assert.ok(match, 'bloc JSON present');
  const raw = match[1];
  assert.ok(!raw.includes('<'), 'aucun < brut dans le bloc JSON');
  assert.ok(!raw.includes('>'), 'aucun > brut dans le bloc JSON');
  assert.ok(!raw.includes('&'), 'aucun & brut dans le bloc JSON');
  assert.ok(raw.includes('\\u003c'), 'echappe en \\u003c');
  assert.ok(raw.includes('\\u0026'), 'echappe en \\u0026');
  assert.ok(raw.includes('\\u2028'), 'U+2028 echappe en \\u2028');
  assert.ok(raw.includes('\\u2029'), 'U+2029 echappe en \\u2029');
  assert.ok(!raw.includes('\u2028') && !raw.includes('\u2029'), 'aucun U+2028/U+2029 brut');
  assert.ok(!raw.includes('</script>'), 'aucune fermeture de script brute');
  // Le nom hostile reste echappe partout dans le HTML serveur.
  assert.ok(html.includes(`data-account="${escapedHostile}"`), 'data-account echappe');
  assert.ok(html.includes(` · ${escapedHostile} : 25 tokens`), 'titre de segment echappe');
  assert.ok(html.includes(`<desc id="usage-chart-desc">`), 'desc presente');
  assert.ok(html.slice(html.indexOf('<desc id="usage-chart-desc">')).includes(escapedHostile), 'desc echappee');
  assert.ok(html.includes(`<li data-account="${escapedHostile}"`), 'legende echappee');
  assert.ok(html.includes(`<th scope="col" role="columnheader">${escapedHostile}</th>`), 'en-tete tableau echappe');
  assert.ok(html.includes(`data-label="${escapedHostile}"`), 'cellule data-label echappee');
  assert.ok(!html.includes('lea<script>'), 'aucune balise script brute');
  assert.equal([...html.matchAll(/<script/gi)].length, 1, 'un seul bloc script (JSON)');
  assert.equal([...html.matchAll(/<\/script>/gi)].length, 1, 'une seule fermeture de script');

  const payload = JSON.parse(raw);
  assert.equal(payload.days.length, 30);
  assert.equal(payload.accounts.length, 2);
  const hostileEntry = payload.accounts.find((account) => account.name === hostile);
  assert.ok(hostileEntry, 'nom hostile restitue par JSON.parse');
  assert.equal(hostileEntry.color, 1);
  assert.equal(hostileEntry.pattern, 0);
  assert.equal(hostileEntry.total, 25);
  assert.equal(payload.accounts.find((account) => account.name === 'tom').total, 100);
  assert.equal(payload.total, 125);
  assert.equal(payload.maxDay, 125);
  const lastDay = payload.days[payload.days.length - 1];
  assert.equal(lastDay.date, '2026-12-25');
  assert.equal(lastDay.byAccount[hostile], 25);
  assert.equal(lastDay.byAccount.tom, 100);
  // Repli sans JS : SVG serveur, legende, tableau conserves.
  assert.match(html, /<svg class="admin-usage-svg" viewBox="0 0 380 250" role="img"/);
  assert.match(html, /<ul class="admin-chart-legend">/);
  assert.match(html, /<details class="admin-chart-data">/);
  // Etats sans graphique : aucun bloc JSON.
  assert.ok(
    !renderAdminUsageChart({ available: false, series: null }).includes('admin-usage-chart-data'),
  );
  // 30 jours a zero : etat vide, aucun SVG.
  const zeroSeries = buildUsageSeries(accountsList, entries, new Map(), now);
  const zeroHtml = renderAdminUsageChart({ available: true, series: zeroSeries });
  assert.match(zeroHtml, /Aucune consommation de tokens sur les 30 derniers jours/);
  assert.ok(!zeroHtml.includes('<svg'));
  // Tres grands nombres : un segment positif minuscule garde 0,4 px de haut.
  const hugeEntries = new Map([
    ['s1', { id: 's1', tokens: {}, time: { created: now, updated: now } }],
    ['s2', { id: 's2', tokens: {}, time: { created: now, updated: now } }],
  ]);
  const hugeSeries = buildUsageSeries(
    [
      { username: 'a_petit', threads: [{ opencodeSessionId: 's1' }], hiddenThreads: [] },
      { username: 'gros', threads: [{ opencodeSessionId: 's2' }], hiddenThreads: [] },
    ],
    hugeEntries,
    new Map([
      ['s1', [mk(today, 1)]],
      ['s2', [mk(today, 2000000000)]],
    ]),
    now,
  );
  const hugeHtml = renderAdminUsageChart({ available: true, series: hugeSeries });
  const segRects = [
    ...hugeHtml.matchAll(
      /<rect class="usage-chart-seg[^>]*data-account="([^"]*)"[^>]*\by="([^"]*)"[^>]*height="([^"]*)"/g,
    ),
  ].map((matchSeg) => ({
    account: matchSeg[1],
    y: Number(matchSeg[2]),
    h: Number(matchSeg[3]),
  }));
  assert.ok(segRects.length >= 2, 'segments presents');
  assert.ok(
    segRects.every((seg) => seg.h >= 0.4),
    `hauteurs plancher 0,4: ${segRects.map((seg) => seg.h)}`,
  );
  assert.ok(segRects.some((seg) => seg.h < 1), 'petit segment au plancher');
  // Plancher sans depassement : bas des barres <= baseY (216) et petit = 216.
  assert.ok(
    segRects.every((seg) => Math.round((seg.y + seg.h) * 100) / 100 <= 216),
    `bas <= 216: ${segRects.map((seg) => seg.y + seg.h)}`,
  );
  const petitSeg = segRects.find((seg) => seg.account === 'a_petit');
  assert.ok(petitSeg, 'segment petit present (premier = bas de pile)');
  assert.equal(
    Math.round((petitSeg.y + petitSeg.h) * 100) / 100,
    216,
    'bas du petit segment sur baseY serveur',
  );
  // Occlusion : le segment du dessus commence exactement au haut du petit.
  const grosSeg = segRects.find((seg) => seg.account === 'gros');
  assert.ok(grosSeg, 'segment gros present');
  assert.ok(grosSeg.h > 1, 'gros segment non plancher');
  const round2 = (value) => Math.round(value * 100) / 100;
  assert.equal(
    round2(grosSeg.y + grosSeg.h),
    round2(petitSeg.y),
    'bas du segment du dessus == haut du petit segment (serveur)',
  );
});

test('admin 0.30.0 : trois sections repliables, app.js et bloc JSON sur /admin', async () => {
  const harness = await startPortal({ portal: { usageCacheMs: 1000 } });
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    await createThread(lea);
    const leaSession = readAccounts(harness).accounts.lea.threads[0].opencodeSessionId;
    const now = harness.clock.time;
    harness.fake.sessionList = () => ({
      data: [
        {
          id: leaSession,
          time: { created: now - 1000, updated: now },
          tokens: { input: 42, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      ],
      cursor: { previous: '', next: '' },
    });
    harness.fake.messageHandler = (sessionId) =>
      sessionId === leaSession
        ? {
            status: 200,
            body: {
              data: [
                {
                  type: 'assistant',
                  finish: 'stop',
                  time: { created: now - 500, completed: now - 400 },
                  tokens: { input: 42, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                },
              ],
              cursor: { previous: '', next: '' },
            },
          }
        : { status: 404, body: { error: 'unexpected session' } };
    harness.clock.time += 1001;
    const page = await admin.get('/admin');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-security-policy'), CSP, 'CSP inchangee');
    const detailsOpen = [...page.text.matchAll(/<details class="admin-section"/g)];
    assert.equal(detailsOpen.length, 3, 'trois sections repliables');
    assert.ok(
      !/<details class="admin-section"[^>]*\bopen\b/.test(page.text),
      'sections fermees par defaut',
    );
    assert.ok(
      page.text.includes(
        '<summary><h2 class="admin-section-title">Gestion des comptes</h2><span class="admin-section-badge">2 comptes</span></summary>',
      ),
    );
    assert.ok(
      page.text.includes(
        '<summary><h2 id="admin-usage-title" class="admin-section-title">Usage par compte</h2><span class="admin-section-badge">30 jours</span></summary>',
      ),
    );
    assert.ok(
      page.text.includes(
        '<summary><h2 class="admin-section-title">Créer un compte membre</h2><span class="admin-section-badge">Accès membre</span></summary>',
      ),
    );
    assert.match(
      page.text,
      /<section class="admin-usage" aria-labelledby="admin-usage-title">/,
    );
    assert.ok(
      page.text.indexOf(
        '<p class="admin-sessions-link"><a href="/admin/sessions">Voir les sessions OpenCode</a></p>',
      ) < page.text.indexOf('<details class="admin-section">'),
      'lien sessions visible avant les sections',
    );
    assert.ok(page.text.includes('<script src="/static/app.js" defer></script>'));
    assert.ok(
      page.text.lastIndexOf('</details>') <
        page.text.indexOf('<script src="/static/app.js" defer></script>'),
      'script apres le contenu',
    );
    const jsonMatch = page.text.match(
      /<script type="application\/json" id="admin-usage-chart-data">([\s\S]*?)<\/script>/,
    );
    assert.ok(jsonMatch, 'bloc JSON present');
    assert.ok(!/<\/?script/i.test(jsonMatch[1]), 'aucune balise script dans le JSON');
    assert.ok(!jsonMatch[1].includes('<') && !jsonMatch[1].includes('&'), 'JSON inoffensif');
    const payload = JSON.parse(jsonMatch[1]);
    assert.equal(payload.days.length, 30);
    assert.equal(payload.accounts.length, 1);
    assert.equal(payload.accounts[0].name, 'lea');
    assert.equal(payload.accounts[0].total, 42);
    assert.equal(payload.total, 42);
    assert.equal(payload.accounts[0].color, 1);
    assert.equal(payload.accounts[0].pattern, 0);
    assert.equal(typeof payload.days[0].byAccount, 'object');
    // Repli serveur toujours present.
    assert.match(page.text, /<svg class="admin-usage-svg" viewBox="0 0 380 250" role="img"/);
    assert.match(page.text, /<title id="usage-chart-title">/);
    assert.match(page.text, /<desc id="usage-chart-desc">/);
    assert.match(page.text, /<details class="admin-chart-data">/);
    // CSS : sections, controles du graphique et reduced motion.
    const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
    for (const needle of [
      '.admin-section {',
      '.admin-section[open] > summary::after',
      '.admin-section-badge {',
      '.admin-sessions-link a {',
      '.usage-chart-modes {',
      '.usage-chart-legend-item[aria-pressed="false"]',
      '.usage-chart-tooltip {',
      '.usage-chart-bar {',
      '.usage-chart-line-draw {',
      '.usage-chart-point-focus.is-active',
      '.chart-stop-1 { stop-color: var(--chart-1); }',
      '.chart-stroke-1 { stroke: var(--chart-1); }',
      '.usage-chart-reduced .usage-chart-bar',
      '@media (prefers-reduced-motion: reduce)',
    ]) {
      assert.ok(cssText.includes(needle), `CSS ${needle}`);
    }
    // Defenses flex, focus et debordement de la legende.
    const sectionRule = cssText.slice(
      cssText.indexOf('.admin-section {'),
      cssText.indexOf('}', cssText.indexOf('.admin-section {')),
    );
    assert.match(sectionRule, /flex-shrink: 0;/, 'flex-shrink sur .admin-section');
    assert.ok(!/overflow:\s*hidden/.test(sectionRule), 'pas d overflow hidden sur .admin-section');
    assert.match(cssText, /main > \.admin-section \{\n  flex-shrink: 0;\n\}/);
    assert.match(
      cssText,
      /\.admin-section > summary:focus-visible \{\n  outline-offset: -2px;\n\}/,
    );
    assert.match(
      cssText,
      /button\.usage-chart-legend-item \{[\s\S]*?min-width: 0;[\s\S]*?max-width: 100%;/,
    );
    assert.match(
      cssText,
      /\.usage-chart-legend-name \{[\s\S]*?overflow-wrap: anywhere;/,
    );
    assert.ok(
      !cssText.includes('usage-chart-reduced.admin-section'),
      'selecteur reduced-motion mort retire',
    );
    assert.match(
      cssText,
      /\.usage-chart-tooltip \{[\s\S]*?left: 50%;[\s\S]*?transform: translateX\(-50%\);/,
    );
    const tooltipRule = cssText.slice(
      cssText.indexOf('.usage-chart-tooltip {'),
      cssText.indexOf('}', cssText.indexOf('.usage-chart-tooltip {')),
    );
    assert.match(tooltipRule, /min-width: 0;/);
    assert.match(tooltipRule, /max-width: min\(250px, 100%\);/);
    assert.match(tooltipRule, /overflow-wrap: anywhere;/);
    const legendTotalRule = cssText.slice(
      cssText.indexOf('.usage-chart-legend-total {'),
      cssText.indexOf('}', cssText.indexOf('.usage-chart-legend-total {')),
    );
    assert.match(legendTotalRule, /flex: 0 1 auto;/);
    assert.match(legendTotalRule, /min-width: 0;/);
    assert.match(legendTotalRule, /overflow-wrap: anywhere;/);
    const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
    assert.ok(!appSource.includes('innerHTML'), 'aucun innerHTML dans app.js');
    assert.ok(!cssText.includes('innerHTML'), 'aucun innerHTML dans app.css');
    assert.match(
      appSource,
      /function initAdminUsageChart\(\) \{[\s\S]*?var dataEl = document\.getElementById\('admin-usage-chart-data'\);\s*if \(!dataEl\) return;/,
    );
    assert.match(appSource, /initAdminUsageChart\(\);/);
    assert.match(appSource, /usage-chart-legend-item/);
    assert.match(appSource, /aria-pressed/);
    assert.match(appSource, /prefers-reduced-motion: reduce/);
  } finally {
    await harness.close();
  }
});

test('admin 0.30.0 (VM initAdminUsageChart) : barres, courbes, legende, echelle auto, infobulle', () => {
  const fixture = buildUsageChartFixture(usageChartTestPayload());
  fixture.init();
  const { svg, figure } = fixture;

  // Mode par defaut : barres empilees, selecteur et legende accessibles.
  const modeButtons = nodesByClass(figure, 'usage-chart-mode');
  assert.equal(modeButtons.length, 2);
  assert.equal(modeButtons[0].getAttribute('type'), 'button');
  assert.equal(modeButtons[1].getAttribute('type'), 'button');
  assert.equal(modeButtons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(modeButtons[1].getAttribute('aria-pressed'), 'false');
  assert.equal(modeButtons[0].textContent, 'Barres');
  assert.equal(modeButtons[1].textContent, 'Courbes');
  const legendButtons = nodesByClass(figure, 'usage-chart-legend-item');
  assert.equal(legendButtons.length, 2);
  assert.ok(legendButtons.every((button) => button.getAttribute('type') === 'button'));
  assert.ok(legendButtons.every((button) => button.getAttribute('aria-pressed') === 'true'));
  assert.ok(nodeText(legendButtons[0]).includes('lea'));
  assert.ok(nodeText(legendButtons[1]).includes('tom'));
  assert.ok(nodeText(legendButtons[0]).includes('(10 tokens)'));
  // Titre et desc mis a jour.
  const titleNodes = nodesByTag(svg, 'title');
  const descNodes = nodesByTag(svg, 'desc');
  assert.equal(titleNodes.length, 1);
  assert.equal(titleNodes[0].getAttribute('id'), 'usage-chart-title');
  assert.equal(descNodes[0].getAttribute('id'), 'usage-chart-desc');
  assert.ok(titleNodes[0].textContent.includes('26/11/2026'));
  assert.ok(descNodes[0].textContent.includes('Barres empilées par jour'));
  assert.ok(descNodes[0].textContent.includes('lea, tom'));
  assert.ok(descNodes[0].textContent.includes('Total 16 tokens'));
  assert.ok(descNodes[0].textContent.includes('maximum 9 tokens'));
  // Echelle barres empilees : max quotidien de la somme = 9 -> 12.
  assert.deepEqual(yLabelsOf(svg), ['0', '3', '6', '9', '12']);
  assert.equal(nodesByClass(svg, 'usage-chart-grid').length, 5);
  assert.equal(nodesByClass(svg, 'usage-chart-axis').length, 2);
  assert.ok(nodesByClass(svg, 'usage-chart-bar').length >= 2);
  assert.ok(nodesByClass(svg, 'usage-chart-bar-top').some((node) => node.tagName === 'PATH'));
  assert.equal(nodesByTag(svg, 'lineargradient').length, 2);
  assert.ok(nodesByClass(svg, 'chart-stop-1').length >= 1);
  assert.ok(nodesByClass(svg, 'chart-stop-2').length >= 1);
  const bars = nodesByClass(svg, 'usage-chart-bar');
  assert.ok(
    bars.some((node) => String(node.getAttribute('fill')).startsWith('url(#usage-chart-grad-')),
  );
  assert.equal(nodesByClass(svg, 'usage-chart-hit').length, 30);
  assert.equal(nodesByClass(svg, 'usage-chart-x-label').length, 7);

  // Infobulle au survol d'une colonne (jour 0 : lea 4 + tom 5).
  const tooltip = nodesByClass(figure, 'usage-chart-tooltip')[0];
  assert.ok(tooltip);
  assert.equal(tooltip.getAttribute('aria-hidden'), 'true');
  assert.equal(tooltip.hidden, true);
  tooltip.style = {};
  const hits = nodesByClass(svg, 'usage-chart-hit');
  fireNodeEvent(hits[0], 'pointerenter');
  assert.equal(tooltip.hidden, false);
  assert.ok(tooltip.textContent.includes('26/11/2026'));
  assert.ok(tooltip.textContent.includes('lea : 4 tokens'));
  assert.ok(tooltip.textContent.includes('tom : 5 tokens'));
  assert.ok(tooltip.textContent.includes('Total : 9 tokens'));
  // Repli sans mesures : colonne reelle (x=44+col/2 -> 13,0 %) et bornes.
  assert.equal(tooltip.style.left, '13.0%');
  assert.equal(tooltip.style.transform, 'translateX(-13.0%)');
  fireNodeEvent(hits[29], 'pointerenter');
  assert.equal(tooltip.style.left, '97.0%');
  assert.equal(tooltip.style.transform, 'translateX(-97.0%)');
  // Navigateur reel : centrage en px sur la colonne puis clamp [tipW/2+4, figW-tipW/2-4].
  figure.clientWidth = 358;
  tooltip.offsetWidth = 200;
  fireNodeEvent(hits[0], 'pointerenter');
  assert.equal(tooltip.style.left, '104px');
  assert.equal(tooltip.style.transform, 'translateX(-50%)');
  fireNodeEvent(hits[29], 'pointerenter');
  assert.equal(tooltip.style.left, '254px');
  for (const hit of hits) {
    fireNodeEvent(hit, 'pointerenter');
    const leftPx = Number(String(tooltip.style.left).replace('px', ''));
    assert.ok(leftPx >= 104 && leftPx <= 254, `infobulle bornee: ${tooltip.style.left}`);
  }
  delete figure.clientWidth;
  delete tooltip.offsetWidth;
  // SVG centre dans une figure plus large (> 560 px) : ancrage sur les rects
  // reels du SVG, pas sur la largeur de la figure.
  svg.getBoundingClientRect = () => ({ left: 200, top: 0, width: 560, height: 340 });
  figure.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 400 });
  tooltip.offsetWidth = 200;
  fireNodeEvent(hits[0], 'pointerenter');
  assert.equal(tooltip.style.left, '272.95px', 'centre sur la colonne du SVG centre');
  assert.equal(tooltip.style.transform, 'translateX(-50%)');
  fireNodeEvent(hits[29], 'pointerenter');
  assert.equal(tooltip.style.left, '743.05px');
  // Boite plus large que la figure : left 0 + transform none, bornee par CSS.
  figure.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 400 });
  svg.getBoundingClientRect = () => ({ left: 10, top: 0, width: 180, height: 340 });
  tooltip.offsetWidth = 200;
  fireNodeEvent(hits[0], 'pointerenter');
  assert.equal(tooltip.style.left, '0');
  assert.equal(tooltip.style.transform, 'none');
  // Meme regle avec le repli figure.clientWidth.
  delete svg.getBoundingClientRect;
  delete figure.getBoundingClientRect;
  figure.clientWidth = 200;
  tooltip.offsetWidth = 200;
  fireNodeEvent(hits[0], 'pointerenter');
  assert.equal(tooltip.style.left, '0');
  assert.equal(tooltip.style.transform, 'none');
  delete figure.clientWidth;
  delete tooltip.offsetWidth;
  fireNodeEvent(hits[0], 'pointerleave');
  assert.equal(tooltip.hidden, true);
  // L'infobulle ouverte est masquee par un changement de mode.
  fireNodeEvent(hits[0], 'pointerenter');
  assert.equal(tooltip.hidden, false);
  clickNode(modeButtons[1]);
  assert.equal(tooltip.hidden, true, 'infobulle masquee au changement de mode');

  // Courbes : echelle sur le max quotidien d'un compte visible = 5 -> 8.
  clickNode(modeButtons[1]);
  assert.equal(modeButtons[0].getAttribute('aria-pressed'), 'false');
  assert.equal(modeButtons[1].getAttribute('aria-pressed'), 'true');
  assert.equal(nodesByClass(svg, 'usage-chart-bar').length, 0);
  assert.deepEqual(yLabelsOf(svg), ['0', '2', '4', '6', '8']);
  const lines = nodesByClass(svg, 'usage-chart-line');
  assert.equal(lines.length, 2);
  assert.ok(lines.some((line) => line.className.includes('chart-stroke-1')));
  assert.ok(lines.some((line) => line.className.includes('chart-stroke-2')));
  assert.ok(lines.every((line) => /\sC/.test(String(line.getAttribute('d')))), 'trace lisse');
  assert.ok(nodesByClass(svg, 'usage-chart-point').length >= 4);
  const focusPoints = nodesByClass(svg, 'usage-chart-point-focus');
  assert.equal(focusPoints.length, 2);
  assert.ok(focusPoints.every((node) => !node.classList.contains('is-active')));
  assert.ok(nodesByTag(svg, 'desc')[0].textContent.includes('Courbes lissées par compte'));
  // Survol d'un point / colonne : point accentue actif.
  fireNodeEvent(nodesByClass(svg, 'usage-chart-hit')[0], 'pointerenter');
  assert.ok(focusPoints.every((node) => node.classList.contains('is-active')));
  fireNodeEvent(nodesByClass(svg, 'usage-chart-hit')[0], 'pointerleave');
  assert.ok(focusPoints.every((node) => !node.classList.contains('is-active')));

  // Retour barres puis masquage de tom : echelle recalculee sur le max de lea (5 -> 8).
  clickNode(modeButtons[0]);
  assert.equal(modeButtons[0].getAttribute('aria-pressed'), 'true');
  assert.deepEqual(yLabelsOf(svg), ['0', '3', '6', '9', '12']);
  const tomButton = nodesByClass(figure, 'usage-chart-legend-item').find(
    (button) => button.getAttribute('data-account') === 'tom',
  );
  fireNodeEvent(nodesByClass(svg, 'usage-chart-hit')[0], 'pointerenter');
  assert.equal(tooltip.hidden, false);
  clickNode(tomButton);
  assert.equal(tooltip.hidden, true, 'infobulle masquee au clic legende');
  assert.equal(tomButton.getAttribute('aria-pressed'), 'false');
  assert.ok(tomButton.classList.contains('is-hidden'));
  assert.deepEqual(yLabelsOf(svg), ['0', '2', '4', '6', '8']);
  assert.ok(!nodesByTag(svg, 'desc')[0].textContent.includes('tom'));
  assert.ok(nodesByTag(svg, 'desc')[0].textContent.includes('maximum 5 tokens'));
  const segAccounts = new Set(
    nodesByClass(svg, 'usage-chart-bar').map((node) => node.getAttribute('data-account')),
  );
  assert.ok(segAccounts.has('lea'));
  assert.ok(!segAccounts.has('tom'));

  // Tous masques : message dans la figure, annonce aria-live, reafficher.
  const leaButton = nodesByClass(figure, 'usage-chart-legend-item').find(
    (button) => button.getAttribute('data-account') === 'lea',
  );
  clickNode(leaButton);
  const emptyMsg = nodesByClass(figure, 'usage-chart-empty')[0];
  const announcer = nodesByClass(figure, 'usage-chart-announce')[0];
  assert.ok(emptyMsg);
  assert.equal(emptyMsg.hidden, false);
  assert.equal(emptyMsg.textContent, 'Aucun compte sélectionné.');
  assert.equal(svg.getAttribute('hidden'), '', 'attribut hidden SVG present');
  assert.equal(announcer.getAttribute('aria-live'), 'polite');
  assert.ok(announcer.textContent.includes('Aucun compte sélectionné.'));
  assert.ok(nodesByTag(svg, 'desc')[0].textContent.includes('Aucun compte sélectionné.'));
  clickNode(leaButton);
  assert.equal(leaButton.getAttribute('aria-pressed'), 'true');
  assert.equal(emptyMsg.hidden, true);
  assert.equal(svg.getAttribute('hidden'), null, 'attribut hidden SVG retire');
  assert.ok(announcer.textContent.includes('affiché'));

  // 30 jours a zero : plancher d'echelle 4, aucune barre.
  const zeroPayload = {
    days: usageChartTestDates().map((date) => ({ date, total: 0, byAccount: {} })),
    accounts: [{ name: 'lea', color: 1, pattern: 0, total: 0 }],
    total: 0,
    maxDay: 0,
  };
  const zeroFixture = buildUsageChartFixture(zeroPayload);
  zeroFixture.init();
  assert.deepEqual(yLabelsOf(zeroFixture.svg), ['0', '1', '2', '3', '4']);
  assert.equal(nodesByClass(zeroFixture.svg, 'usage-chart-bar').length, 0);

  // Tres grands nombres : echelle compacte et plancher de hauteur client.
  const hugePayload = {
    days: usageChartTestDates().map((date, index) => ({
      date,
      total: index === 0 ? 2000000000 : index === 1 ? 1 : 0,
      byAccount:
        index === 0 ? { big: 2000000000 } : index === 1 ? { small: 1 } : {},
    })),
    accounts: [
      { name: 'big', color: 1, pattern: 0, total: 2000000000 },
      { name: 'small', color: 2, pattern: 0, total: 1 },
    ],
    total: 2000000001,
    maxDay: 2000000000,
  };
  const hugeFixture = buildUsageChartFixture(hugePayload);
  hugeFixture.init();
  const hugeLabels = yLabelsOf(hugeFixture.svg);
  assert.equal(hugeLabels.length, 5);
  assert.equal(hugeLabels[0], '0');
  assert.ok(hugeLabels[4].includes('M'), `libelle compact M: ${hugeLabels.join(', ')}`);
  const smallBar = nodesByClass(hugeFixture.svg, 'usage-chart-bar-top').find(
    (node) => node.getAttribute('data-account') === 'small',
  );
  assert.ok(smallBar, 'barre du petit compte presente');
  const smallPath = String(smallBar.getAttribute('d') || '');
  const smallStart = /^M[^ ]+ ([^ ]+)/.exec(smallPath);
  assert.ok(smallStart, 'chemin de barre lisible');
  assert.equal(
    Number(smallStart[1]),
    216,
    'plancher 0,4 px sans depassement sous baseY (serveur et client = 216)',
  );
  assert.ok(!smallPath.includes('216.4'), 'plus de depassement sous l axe');
  const hugeLegend = nodeText(nodesByClass(hugeFixture.figure, 'usage-chart-legend-item')[0]);
  assert.ok(hugeLegend.includes('2 000 000 000 tokens'), `total extreme lisible: ${hugeLegend}`);
  const smallTooltip = nodesByClass(hugeFixture.figure, 'usage-chart-tooltip')[0];
  smallTooltip.style = {};
  fireNodeEvent(nodesByClass(hugeFixture.svg, 'usage-chart-hit')[0], 'pointerenter');
  assert.ok(smallTooltip.textContent.includes('2 000 000 000 tokens'));
  // Identifiant long non cassable : present tel quel dans legende et infobulle
  // (la cesure est assuree par CSS overflow-wrap: anywhere, verifie plus haut).
  const longName = 'x'.repeat(32);
  const longFixture = buildUsageChartFixture({
    days: usageChartTestDates().map((date, index) => ({
      date,
      total: index === 0 ? 1 : 0,
      byAccount: index === 0 ? { [longName]: 1 } : {},
    })),
    accounts: [{ name: longName, color: 1, pattern: 0, total: 1 }],
    total: 1,
    maxDay: 1,
  });
  longFixture.init();
  assert.equal(
    nodesByClass(longFixture.figure, 'usage-chart-legend-name')[0].textContent,
    longName,
  );
  const longTooltip = nodesByClass(longFixture.figure, 'usage-chart-tooltip')[0];
  longTooltip.style = {};
  fireNodeEvent(nodesByClass(longFixture.svg, 'usage-chart-hit')[0], 'pointerenter');
  assert.ok(longTooltip.textContent.includes(longName + ' : 1 tokens'));
  assert.equal(longTooltip.style.transform, 'translateX(-13.0%)');

  // Pile avec plancher : petit segment (motif) sous un gros segment. Le haut
  // du segment du dessus touche le haut du petit, le bas de pile reste baseY
  // et la surimpression est alignee sur son segment.
  const stackSmall = 'a_small';
  const stackFixture = buildUsageChartFixture({
    days: usageChartTestDates().map((date, index) => ({
      date,
      total: index === 0 ? 2000000001 : 0,
      byAccount: index === 0 ? { [stackSmall]: 1, big: 2000000000 } : {},
    })),
    accounts: [
      { name: stackSmall, color: 1, pattern: 1, total: 1 },
      { name: 'big', color: 2, pattern: 0, total: 2000000000 },
    ],
    total: 2000000001,
    maxDay: 2000000001,
  });
  stackFixture.init();
  const stackBars = nodesByClass(stackFixture.svg, 'usage-chart-bar').filter(
    (node) => node.getAttribute('data-account') === stackSmall,
  );
  const smallBase = stackBars.find(
    (node) => !String(node.className).includes('usage-chart-hatch-overlay'),
  );
  const smallOverlay = stackBars.find((node) =>
    String(node.className).includes('usage-chart-hatch-overlay'),
  );
  assert.ok(smallBase, 'segment de base du petit compte');
  assert.ok(smallOverlay, 'surimpression du petit compte');
  for (const attr of ['x', 'y', 'width', 'height']) {
    assert.equal(smallOverlay.getAttribute(attr), smallBase.getAttribute(attr), `overlay ${attr}`);
  }
  assert.equal(Number(smallBase.getAttribute('y')), 215.6);
  assert.equal(Number(smallBase.getAttribute('height')), 0.4);
  assert.equal(
    Math.round((Number(smallBase.getAttribute('y')) + Number(smallBase.getAttribute('height'))) * 100) /
      100,
    216,
    'bas de pile client sur baseY',
  );
  const stackBig = nodesByClass(stackFixture.svg, 'usage-chart-bar-top').find(
    (node) => node.getAttribute('data-account') === 'big',
  );
  assert.ok(stackBig, 'gros segment au-dessus');
  const stackBigStart = /^M[^ ]+ ([^ ]+)/.exec(String(stackBig.getAttribute('d') || ''));
  assert.ok(stackBigStart, 'chemin du gros segment lisible');
  assert.equal(
    Number(stackBigStart[1]),
    Number(smallBase.getAttribute('y')),
    'bas du segment du dessus == haut du petit segment (client)',
  );
});

test('admin 0.30.0 (VM initAdminUsageChart) : motifs >8 comptes, reduced motion, garde', () => {
  const payload = usageChartTestPayload({ extraAccounts: 1 });
  const fixture = buildUsageChartFixture(payload, { reducedMotion: true });
  fixture.init();
  const { svg, figure } = fixture;
  assert.ok(figure.classList.contains('usage-chart-reduced'), 'classe reduced motion');
  assert.ok(
    nodesByTag(svg, 'pattern').some(
      (pattern) => pattern.getAttribute('id') === 'usage-chart-p-1',
    ),
    'motif SVG pour les comptes au-dela de 8',
  );
  assert.ok(nodesByClass(svg, 'usage-chart-hatch-overlay').length >= 1, 'surimpression motif');
  const linesBtn = nodesByClass(figure, 'usage-chart-mode')[1];
  clickNode(linesBtn);
  const patterned = nodesByClass(svg, 'usage-chart-line').find(
    (line) => String(line.getAttribute('stroke-dasharray') || '').length > 0,
  );
  assert.ok(patterned, 'tirets distincts sur la courbe du compte a motif');
  // Garde : sans bloc JSON, sortie immediate sans erreur ni modification.
  const emptyDom = createVmDom();
  emptyDom.doc.createElementNS = (ns, tag) => emptyDom.makeNode(tag);
  const context = vm.createContext({ document: emptyDom.doc, window: {} });
  vm.runInContext(
    `${vmAppSource()}\nthis.__usageChart = { initAdminUsageChart };`,
    context,
  );
  assert.doesNotThrow(() => context.__usageChart.initAdminUsageChart());
});

// ---------------------------------------------------------------------------
// 27. Echelle typographique, cibles tactiles 40 px et .file-meta (0.32.0)
// ---------------------------------------------------------------------------

test('design-ui 0.32.0 (statique) : jetons --fs-*, aucune taille litterale < 16px, cibles 40 px, .file-meta', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const rootVars = parseRootVars(cssText).get(':root');
  assert.ok(rootVars, 'bloc :root present');

  // 1. Echelle de rapport 1,25 (base 16px).
  assert.equal(rootVars['--fs-meta'], '0.8rem');
  assert.equal(rootVars['--fs-body'], '1rem');
  assert.equal(rootVars['--fs-h3'], '1.25rem');
  assert.equal(rootVars['--fs-h2'], '1.5625rem');
  assert.equal(rootVars['--fs-h1'], '1.953rem');

  // Regles de base uniquement : on retire les blocs @media (imbriques compris).
  const cleanCss = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  let baseCss = '';
  for (let i = 0; i < cleanCss.length; ) {
    const at = cleanCss.indexOf('@media', i);
    if (at === -1) {
      baseCss += cleanCss.slice(i);
      break;
    }
    baseCss += cleanCss.slice(i, at);
    let j = cleanCss.indexOf('{', at);
    let depth = 0;
    for (; j < cleanCss.length; j += 1) {
      if (cleanCss[j] === '{') depth += 1;
      else if (cleanCss[j] === '}') {
        depth -= 1;
        if (depth === 0) {
          j += 1;
          break;
        }
      }
    }
    i = j;
  }
  const ruleList = [...baseCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1]
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
    declarations: m[2],
  }));
  const valuesOf = (declarations, property) =>
    [...declarations.matchAll(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g'))].map((m) =>
      m[1].trim(),
    );
  const rulesFor = (selector) => ruleList.filter((rule) => rule.selectors.includes(selector));

  // 2. Aucune declaration font-size litterale hors jetons et exceptions.
  const tokenValue = /^var\(--fs-(?:meta|body|h3|h2|h1)\)$/;
  const tokenCalc = /^calc\(var\(--fs-(?:meta|body|h3|h2|h1)\) \* [0-9.]+\)$/;
  let tokenUses = 0;
  for (const rule of ruleList) {
    for (const value of valuesOf(rule.declarations, 'font-size')) {
      if (tokenValue.test(value) || tokenCalc.test(value)) {
        tokenUses += 1;
        continue;
      }
      if (value === 'inherit') continue;
      const isHtmlBody =
        value === '16px' && rule.selectors.every((s) => s === 'html' || s === 'body');
      const isSvgAxis = value === '10px' && rule.selectors.includes('.admin-usage-svg text');
      assert.ok(
        isHtmlBody || isSvgAxis,
        `font-size litterale hors jetons: ${rule.selectors.join(', ')} -> ${value}`,
      );
    }
  }
  assert.ok(tokenUses >= 40, `jetons --fs-* employes (${tokenUses} declarations)`);

  // 3. Cibles tactiles de base >= 40x40 px (la liste mobile 44 px reste a part).
  const baseTargets = [
    '.theme-options button',
    '.copy-btn',
    '.code-copy',
    '.attach-remove',
    '.toast-close',
    'button.usage-chart-mode',
    'button.usage-chart-legend-item',
    '.file-download',
    '.attach-label',
    '.folder-open',
    '.folder-crumb',
    '.action button',
    '.threads-panel summary',
    'button.linklike',
  ];
  for (const selector of baseTargets) {
    const rules = rulesFor(selector);
    assert.ok(rules.length > 0, `regle de base presente: ${selector}`);
    const sized = rules.some((rule) => {
      const heights = [...valuesOf(rule.declarations, 'min-height'), ...valuesOf(rule.declarations, 'height')];
      return heights.some((value) => parseFloat(value) >= 40);
    });
    assert.ok(sized, `cible tactile de base >= 40px: ${selector}`);
  }
  // Largeur minimale >= 40px uniquement pour les controles carres qui la
  // declarent : les autres gardent leur largeur naturelle de texte.
  for (const selector of ['.toast-close', '.thread-select-label']) {
    const sized = rulesFor(selector).some((rule) =>
      [...valuesOf(rule.declarations, 'min-width'), ...valuesOf(rule.declarations, 'width')].some(
        (value) => parseFloat(value) >= 40,
      ),
    );
    assert.ok(sized, `largeur de base >= 40px: ${selector}`);
  }
  // La case elle-meme reste petite : le label porte la cible 40x40.
  const threadSelectLabel = rulesFor('.thread-select-label');
  assert.ok(
    threadSelectLabel.some(
      (rule) =>
        valuesOf(rule.declarations, 'min-height').some((v) => parseFloat(v) >= 40) &&
        valuesOf(rule.declarations, 'min-width').some((v) => parseFloat(v) >= 40),
    ),
    '.thread-select-label porte la cible 40x40',
  );
  for (const rule of rulesFor('.thread-select')) {
    for (const property of ['min-height', 'min-width', 'height', 'width']) {
      for (const value of valuesOf(rule.declarations, property)) {
        assert.ok(
          parseFloat(value) < 40,
          `.thread-select non agrandie (${property}: ${value})`,
        );
      }
    }
  }

  // 4. .file-meta : type MIME long coupe proprement.
  const fileMeta = rulesFor('.file-meta');
  assert.ok(fileMeta.length > 0, 'regle .file-meta presente');
  assert.ok(
    fileMeta.some((rule) => /overflow-wrap\s*:\s*anywhere/.test(rule.declarations)),
    '.file-meta porte overflow-wrap: anywhere',
  );

  // 5. Equilibrage des titres et paragraphes.
  assert.ok(
    ruleList.some(
      (rule) =>
        /text-wrap\s*:\s*balance/.test(rule.declarations) &&
        rule.selectors.includes('h1') &&
        rule.selectors.includes('h2') &&
        rule.selectors.includes('h3') &&
        rule.selectors.includes('.markdown-body h3'),
    ),
    'text-wrap: balance sur h1/h2/h3 (y compris markdown)',
  );
  assert.ok(
    ruleList.some(
      (rule) =>
        /text-wrap\s*:\s*pretty/.test(rule.declarations) &&
        rule.selectors.includes('.markdown-body p') &&
        rule.selectors.includes('.msg-bubble p'),
    ),
    'text-wrap: pretty sur les paragraphes',
  );
});

// ---------------------------------------------------------------------------
// 42. Arret d'un tour de l'atelier (0.36.0, ADR-0104)
// ---------------------------------------------------------------------------

test('arret 0.36.0 : POST /api/me/threads/<id>/stop — 401, 403 CSRF/Origine, 404 hors proprietaire, 405', async () => {
  const harness = await startPortal();
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    assert.equal((await adminCreateMember(admin, 'tom', MEMBER_PASSWORD, 'Tom')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const tom = makeClient(harness.baseUrl);
    await loginAndEnroll(tom, 'tom', MEMBER_PASSWORD, harness.clock.time);

    const thread = (await createThread(lea)).data.thread;
    const csrfLea = await pageCsrf(lea);
    const stopPath = `/api/me/threads/${encodeURIComponent(thread.id)}/stop`;

    // Non authentifie : 401, avant toute lecture du corps.
    const anon = makeClient(harness.baseUrl);
    const unauthenticated = await anon.post(stopPath, { json: {}, csrf: csrfLea });
    assert.equal(unauthenticated.status, 401);

    // Sans jeton CSRF (ni en-tete ni corps) : 403.
    const noCsrf = await lea.post(stopPath, { json: {}, csrf: '' });
    assert.equal(noCsrf.status, 403);
    assert.match(noCsrf.data.error, /CSRF/);
    assert.equal((await stopThread(lea, thread.id, { csrf: 'mauvais-jeton' })).status, 403);

    // Origine etrangere : 403.
    assert.equal(
      (await stopThread(lea, thread.id, { origin: 'https://exemple.invalid' })).status,
      403,
    );

    // Fil d'un autre compte : 404 (findThreadById ne cherche que ses fils) et
    // aucune interruption n'est envoyee a OpenCode.
    const otherOwned = await stopThread(tom, thread.id);
    assert.equal(otherOwned.status, 404);
    assert.ok(
      !harness.fake.requests.some((r) => String(r.path).endsWith('/interrupt')),
      'aucune interruption pour le fil d un autre compte',
    );

    // Methode autre que POST : 405.
    assert.equal((await lea.get(stopPath)).status, 405);

    // Rien ne tourne : 200 idempotent, stopped=false, aucune interruption.
    const idle = await stopThread(lea, thread.id, { csrf: csrfLea });
    assert.equal(idle.status, 200);
    assert.equal(idle.data.stopped, false);
    assert.ok(
      !harness.fake.requests.some((r) => String(r.path).endsWith('/interrupt')),
      'aucune interruption quand rien ne tourne',
    );

    // Le fil reste intact : un message part normalement.
    assert.equal((await sendThreadMessage(lea, thread.id, 'Bonjour')).status, 202);
    const state = await waitForThreadState(lea, thread.id, (s) => !s.busy && !s.accountBusy, 5000);
    assert.equal(state.busy, false);
  } finally {
    await harness.close();
  }
});

test('arret 0.36.0 (statique) : bouton Arreter dans le compositeur, cible 44 px, contraste AA et cablage app.js', () => {
  const portalSource = fs.readFileSync(
    path.join(PORTAL_STATIC_DIR, '..', 'family-portal.mjs'),
    'utf8',
  );
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');

  // 1. Markup servi par le portail : bouton du compositeur, type=button (ne
  // soumet pas le formulaire), masque par defaut, libelle accessible.
  assert.ok(
    portalSource.includes(
      '<button type="button" id="stop-turn" class="stop-btn" aria-label="Arrêter la réponse de l\'atelier" hidden>Arrêter</button>',
    ),
    'bouton Arreter dans le compositeur (/app)',
  );
  const composerStart = portalSource.indexOf('<form id="chat-form"');
  const stopIndex = portalSource.indexOf('id="stop-turn"');
  const sendIndex = portalSource.indexOf('class="send-btn"', composerStart);
  assert.ok(composerStart > 0 && stopIndex > composerStart, 'bouton dans le formulaire du compositeur');
  assert.ok(stopIndex < sendIndex, 'bouton avant le bouton Envoyer');
  assert.ok(
    !/<script(?![^>]*\bsrc=)[^>]*>/i.test(portalSource.slice(composerStart, stopIndex)),
    'aucun script inline autour du bouton',
  );

  // 2. app.js : element recupere, visibilite liee au seul etat `busy`, appel
  // de la route /stop avec le jeton CSRF, aucun innerHTML.
  assert.ok(appSource.includes("var stopBtn = document.getElementById('stop-turn');"));
  assert.ok(
    appSource.includes('if (stopBtn) stopBtn.hidden = lastBusy !== true;'),
    'visible seulement quand l atelier travaille (busy)',
  );
  assert.ok(appSource.includes("+ '/stop',"), 'route /stop appelee');
  assert.ok(appSource.includes("'X-CSRF-Token': csrf"), 'jeton CSRF joint');
  assert.ok(appSource.includes("showToast('Atelier arrêté.', 'success')"));
  assert.ok(!appSource.includes('innerHTML'), 'aucun innerHTML dans app.js');

  // 3. CSS : cible tactile 44 px, jetons de danger, aucune couleur litterale
  // dans la regle, contraste AA dans les themes clair et sombre.
  const block = /\.stop-btn\s*\{([^}]*)\}/.exec(cssText);
  assert.ok(block, 'regle .stop-btn presente');
  assert.match(block[1], /min-height:\s*44px/);
  assert.match(block[1], /min-width:\s*44px/);
  assert.match(block[1], /background:\s*var\(--danger-bg\)/);
  assert.match(block[1], /color:\s*var\(--on-danger\)/);
  assert.match(block[1], /font-size:\s*var\(--fs-body\)/);
  assert.ok(!/#[0-9a-f]{3,6}/i.test(block[1]), 'aucune couleur litterale dans .stop-btn');
  const rules = parseRootVars(cssText);
  for (const [label, selectors] of [
    ['clair', [':root']],
    ['sombre', [':root', ':root[data-theme="dark"]']],
  ]) {
    const vars = resolveVars(rules, selectors);
    const ratio = contrastRatio(vars['--on-danger'], vars['--danger-bg']);
    assert.ok(ratio >= 4.5, `${label}: on-danger sur danger-bg = ${ratio.toFixed(2)} (< 4.5)`);
  }
  // Le mouvement reduit neutralise deja toutes les transitions et animations.
  const reduceBlock = cssText.slice(cssText.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(/transition-duration\s*:\s*0\.01ms\s*!important/.test(reduceBlock));
});

test('arret 0.36.0 : un tour actif est interrompu, le long-poll est relache, le fil revient au repos', async () => {
  const harness = await startPortal();
  let releaseWait = null;
  try {
    const admin = makeClient(harness.baseUrl);
    await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
    assert.equal((await adminCreateMember(admin, 'lea', MEMBER_PASSWORD, 'Lea')).status, 303);
    const lea = makeClient(harness.baseUrl);
    await loginAndEnroll(lea, 'lea', MEMBER_PASSWORD, harness.clock.time);
    const thread = (await createThread(lea)).data.thread;

    // Historique OpenCode du tour : la question seule, aucune reponse.
    harness.fake.messageData = [
      { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Question longue' }] },
    ];

    // Long-poll /wait retenu par le faux serveur : le tour reste ouvert.
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    harness.fake.trackWaitAbort = true;
    assert.equal((await sendThreadMessage(lea, thread.id, 'Question longue')).status, 202);
    const running = await waitForThreadState(lea, thread.id, (s) => s.busy === true, 4000);
    assert.equal(running.busy, true);
    const sessionId = readAccounts(harness).accounts.lea.threads.find(
      (t) => t.id === thread.id,
    ).opencodeSessionId;
    assert.equal(typeof sessionId, 'string');

    // Arret : repond sans attendre la fin du long-poll retenu.
    let guardTimer;
    const settled = await Promise.race([
      stopThread(lea, thread.id).then((res) => ({ res })),
      new Promise((resolve) => {
        guardTimer = setTimeout(() => resolve({ timeout: true }), 2000);
      }),
    ]);
    clearTimeout(guardTimer);
    assert.ok(!settled.timeout, 'POST /stop ne doit pas attendre le long-poll');
    assert.equal(settled.res.status, 200);
    assert.equal(settled.res.data.stopped, true);
    assert.equal(settled.res.data.interrupted, true);

    // OpenCode est interrompu sur la seule route connue du serveur 2.7.0 : la
    // route du portail, puis l'interruption idempotente du chemin « arrete »
    // (aucune autre route, jamais /abort).
    const interrupts = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === `/api/session/${sessionId}/interrupt`,
    );
    assert.ok(interrupts.length >= 1, 'interruption OpenCode envoyee');
    assert.ok(
      !harness.fake.requests.some((r) => /\/abort$/.test(String(r.path))),
      'aucune route /abort appelee',
    );

    // Le long-poll /wait est relache cote portail : la requete est abandonnee.
    await waitForCondition(() => harness.fake.waitAborted === true, 2000);

    // Fil au repos : plus occupe, aucune reprise, aucun message fantome.
    const after = await getThreadState(lea, thread.id);
    assert.equal(after.status, 200);
    assert.equal(after.data.busy, false);
    assert.equal(after.data.accountBusy, false);
    assert.equal(after.data.recovering, false);
    assert.equal(after.data.lastError, null, 'aucun avertissement sans reponse');
    assert.equal(after.data.draft, null);
    assert.deepEqual(
      after.data.messages.map((m) => ({ role: m.role, text: m.text })),
      [{ role: 'user', text: 'Question longue' }],
      'historique : la question, aucune reponse fantome',
    );
    const state = await lea.get('/api/me/state');
    assert.equal(state.status, 200);
    assert.equal(state.data.busy, false);
    assert.equal(state.data.accountBusy, false);

    // Journal : evenement thread_stop, aucun identifiant de session OpenCode.
    const log = readLog(harness);
    assert.ok(log.includes('"event":"thread_stop"'));
    assert.ok(!log.includes(sessionId), 'aucun identifiant OpenCode journalise');

    // Le compte est libre : un message suivant repart (pas de 409).
    releaseWait();
    releaseWait = null;
    harness.fake.waitGate = null;
    assert.equal((await sendThreadMessage(lea, thread.id, 'Question suivante')).status, 202);
    const next = await waitForThreadState(lea, thread.id, (s) => !s.busy && !s.accountBusy, 5000);
    assert.equal(next.busy, false);
  } finally {
    if (releaseWait) releaseWait();
    await harness.close();
  }
});

// Prepare un compte membre `lea` avec un fil et une session OpenCode : renvoie
// le client et le fil.
async function stopFixture(harness, username = 'lea') {
  const admin = makeClient(harness.baseUrl);
  await loginAndEnroll(admin, 'admin', ADMIN_PASSWORD, harness.clock.time);
  assert.equal((await adminCreateMember(admin, username, MEMBER_PASSWORD, 'Lea')).status, 303);
  const member = makeClient(harness.baseUrl);
  await loginAndEnroll(member, username, MEMBER_PASSWORD, harness.clock.time);
  const thread = (await createThread(member)).data.thread;
  return { admin, member, thread };
}

test('arret 0.36.0 : arret pendant l envoi du /prompt — requete annulee, fil au repos', async () => {
  const harness = await startPortal();
  try {
    const { member, thread } = await stopFixture(harness);
    harness.fake.messageData = [
      { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Question' }] },
    ];
    // POST /prompt retenu : l'arret tombe pendant l'envoi.
    harness.fake.trackPromptAbort = true;
    harness.fake.promptHandler = async () => ({ delay: 600, body: { data: {} } });
    assert.equal((await sendThreadMessage(member, thread.id, 'Question')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);

    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);

    // Le /prompt en vol porte le signal du tour : la requete est abandonnee,
    // aucun /wait n'est ouvert et l'agent n'est jamais attendu.
    await waitForCondition(() => harness.fake.promptAborted === true, 2000);
    assert.ok(
      !harness.fake.requests.some((r) => String(r.path).endsWith('/wait')),
      'aucun long-poll /wait ouvert apres un /prompt annule',
    );
    const after = await getThreadState(member, thread.id);
    assert.equal(after.status, 200);
    assert.equal(after.data.busy, false);
    assert.equal(after.data.recovering, false);
    assert.equal(after.data.lastError, null, 'aucun avertissement sans reponse');
    assert.deepEqual(
      after.data.messages.map((m) => ({ role: m.role, text: m.text })),
      [{ role: 'user', text: 'Question' }],
    );

    // Le compte est libre des la reponse d'arret.
    harness.fake.promptHandler = null;
    assert.equal((await sendThreadMessage(member, thread.id, 'Question suivante')).status, 202);
    const next = await waitForThreadState(member, thread.id, (s) => !s.busy && !s.accountBusy, 5000);
    assert.equal(next.busy, false);
  } finally {
    await harness.close();
  }
});

test('arret 0.36.0 : arret juste apres un /wait 200 (lecture des messages en cours) — aucun NO_REPLY_WARNING', async () => {
  const harness = await startPortal();
  let releaseMessage = null;
  try {
    const { member, thread } = await stopFixture(harness);
    harness.fake.messageData = [
      { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Question' }] },
    ];
    // Seule la lecture de fin de tour (limit=50) est retenue : le /wait a deja
    // abouti en 200, l'arret tombe donc dans le chemin nominal.
    const messageGate = new Promise((resolve) => {
      releaseMessage = resolve;
    });
    harness.fake.messageHandler = async (sessionId, record) => {
      if (!/limit=50/.test(String(record.search || ''))) return null;
      await messageGate;
      return null;
    };
    assert.equal((await sendThreadMessage(member, thread.id, 'Question')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);
    await waitForCondition(
      () =>
        harness.fake.requests.some(
          (r) => String(r.path).endsWith('/wait') && r.method === 'POST',
        ),
      2000,
    );

    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);

    // La lecture retenue se termine : le chemin nominal reprend avec un tour
    // marque arrete et ne doit pas poser NO_REPLY_WARNING.
    releaseMessage();
    releaseMessage = null;
    await waitForCondition(
      () =>
        harness.fake.requests.filter(
          (r) =>
            String(r.path).endsWith('/message') && /limit=50/.test(String(r.search || '')),
        ).length >= 2,
      3000,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = await getThreadState(member, thread.id);
    assert.equal(after.status, 200);
    assert.equal(after.data.lastError, null, 'aucun NO_REPLY_WARNING apres un arret');
    assert.equal(after.data.busy, false);
    assert.equal(after.data.recovering, false);
    assert.deepEqual(
      after.data.messages.map((m) => ({ role: m.role, text: m.text })),
      [{ role: 'user', text: 'Question' }],
    );
  } finally {
    if (releaseMessage) releaseMessage();
    await harness.close();
  }
});

test('arret 0.36.0 : /interrupt en erreur puis en delai — best effort, fil et compte liberes', async () => {
  // 1) Le serveur OpenCode refuse l'interruption (HTTP 500).
  const harness = await startPortal();
  let releaseWaitA = null;
  try {
    const { member, thread } = await stopFixture(harness);
    harness.fake.interruptHandler = async () => ({ status: 500, body: { error: 'boom' } });
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWaitA = resolve;
    });
    assert.equal((await sendThreadMessage(member, thread.id, 'Question')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);
    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);
    assert.equal(stopped.data.interrupted, false, 'echec d interruption : interrupted=false');
    const after = await getThreadState(member, thread.id);
    assert.equal(after.data.busy, false);
    assert.equal(after.data.recovering, false);
    assert.equal(after.data.lastError, null);
    assert.ok(readLog(harness).includes('"event":"thread_stop"'), 'arret journalise');
    releaseWaitA();
    releaseWaitA = null;
    harness.fake.waitGate = null;
  } finally {
    if (releaseWaitA) releaseWaitA();
    await harness.close();
  }

  // 2) L'interruption pend : la reponse d'arret reste bornee par stopTimeoutMs.
  const slow = await startPortal({ portal: { stopTimeoutMs: 300 } });
  let releaseInterrupt = null;
  let releaseWaitB = null;
  try {
    const { member, thread } = await stopFixture(slow);
    const interruptGate = new Promise((resolve) => {
      releaseInterrupt = resolve;
    });
    slow.fake.interruptHandler = async () => {
      await interruptGate;
      return { body: { data: { interrupted: true } } };
    };
    slow.fake.waitGate = new Promise((resolve) => {
      releaseWaitB = resolve;
    });
    assert.equal((await sendThreadMessage(member, thread.id, 'Question')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);
    const started = Date.now();
    const stopped = await stopThread(member, thread.id);
    const elapsed = Date.now() - started;
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);
    assert.equal(
      stopped.data.interrupted,
      false,
      'interruption non confirmee dans le delai : interrupted=false',
    );
    // Borne serree : stopTimeoutMs (300 ms) plus une marge courte de charge
    // machine. La reponse a bien attendu l'interruption (>= 270 ms) et s'est
    // arretee a sa borne (< 550 ms), loin du delai par defaut de 5 s.
    const interruptsSlow = slow.fake.requests.filter(
      (r) => r.method === 'POST' && String(r.path).endsWith('/interrupt'),
    );
    assert.ok(interruptsSlow.length >= 1, 'appel /interrupt ouvert avant la borne');
    assert.ok(
      elapsed >= 270 && elapsed < 550,
      `reponse d'arret bornee par stopTimeoutMs=300 (${elapsed} ms)`,
    );
    const after = await getThreadState(member, thread.id);
    assert.equal(after.data.busy, false);
    assert.equal(after.data.lastError, null);
    releaseInterrupt();
    releaseInterrupt = null;
    releaseWaitB();
    releaseWaitB = null;
    slow.fake.waitGate = null;
  } finally {
    if (releaseInterrupt) releaseInterrupt();
    if (releaseWaitB) releaseWaitB();
    await slow.close();
  }
});

test('arret 0.36.0 : compte libere avant la fin de /interrupt ; le fil est verrouille le temps de l interruption', async () => {
  const harness = await startPortal();
  let releaseWait = null;
  let releaseInterrupt = null;
  try {
    const { member, thread } = await stopFixture(harness);
    const other = (await createThread(member)).data.thread;
    harness.fake.messageData = [
      { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Question longue' }] },
    ];
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    const interruptGate = new Promise((resolve) => {
      releaseInterrupt = resolve;
    });
    harness.fake.interruptHandler = async () => {
      await interruptGate;
      return { body: { data: { interrupted: true } } };
    };
    assert.equal((await sendThreadMessage(member, thread.id, 'Question longue')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);

    // L'arret est envoye, mais /interrupt pend encore.
    const stopPromise = stopThread(member, thread.id);
    const freed = await waitForThreadState(
      member,
      thread.id,
      (s) => s.busy === false && s.accountBusy === false,
      2000,
    );
    assert.equal(freed.busy, false, 'compte libere sans attendre /interrupt');
    assert.equal(freed.lastError, null);

    // Le fil arrete est verrouille pendant l'interruption : son /prompt
    // partirait se faire tuer par elle (elle porte sur la session, pas sur le
    // tour). 409 explicite, distinct du « travaille encore ».
    const blocked = await sendThreadMessage(member, thread.id, 'Question suivante');
    assert.equal(blocked.status, 409);
    assert.match(String(blocked.data.error), /arrêt .* en cours/i);

    // Un autre fil du meme compte reste libre : 202.
    releaseWait();
    releaseWait = null;
    harness.fake.waitGate = null;
    assert.equal((await sendThreadMessage(member, other.id, 'Autre fil')).status, 202);
    await waitForThreadState(member, other.id, (s) => !s.busy && !s.accountBusy, 5000);

    // L'interruption se termine : la reponse d'arret arrive, le fil se libere.
    releaseInterrupt();
    releaseInterrupt = null;
    const stopped = await stopPromise;
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);
    assert.equal(stopped.data.interrupted, true);
    assert.equal((await sendThreadMessage(member, thread.id, 'Question suivante')).status, 202);
    await waitForThreadState(member, thread.id, (s) => !s.busy && !s.accountBusy, 5000);
  } finally {
    if (releaseWait) releaseWait();
    if (releaseInterrupt) releaseInterrupt();
    await harness.close();
  }
});

test('arret 0.36.0 : un demarrage de tour rate pendant le reglement d un tour arrete ne le coupe pas', async () => {
  const harness = await startPortal();
  let releaseA = null;
  const originalRenameSync = fs.renameSync;
  let failAccountsWrite = false;
  fs.renameSync = function (src, dst) {
    if (failAccountsWrite && String(dst).endsWith('accounts.json')) {
      failAccountsWrite = false;
      throw new Error('disque plein');
    }
    return originalRenameSync.call(fs, src, dst);
  };
  try {
    const { member, thread } = await stopFixture(harness);
    const stored = readAccounts(harness).accounts.lea.threads;
    const sessionA = stored.find((t) => t.id === thread.id).opencodeSessionId;
    assert.equal(typeof sessionA, 'string');
    // Seule la premiere lecture de fin de tour du fil A est retenue.
    const gateA = new Promise((resolve) => {
      releaseA = resolve;
    });
    let readsA = 0;
    harness.fake.messageHandler = async (sessionId, record) => {
      if (!/limit=50/.test(String(record.search || ''))) return null;
      if (sessionId !== sessionA) return null;
      readsA += 1;
      if (readsA === 1) await gateA;
      return {
        status: 200,
        body: {
          data: [{ type: 'user', id: 'a1', content: [{ type: 'text', text: 'Marqueur A' }] }],
        },
      };
    };
    assert.equal((await sendThreadMessage(member, thread.id, 'Question A')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);
    await waitForCondition(() => readsA === 1, 2000);

    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);
    const interruptsAfterStop = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === `/api/session/${sessionA}/interrupt`,
    ).length;

    // Demarrage de tour qui echoue : `saveAccounts` jette, `startPromptInThread`
    // restaure l'etat du fil — numero de tour compris.
    failAccountsWrite = true;
    const failedStart = await sendThreadMessage(member, thread.id, 'Question ratee');
    assert.equal(failedStart.status, 500);
    failAccountsWrite = false;

    // La lecture de A se termine : son reglement doit aller au bout (l'echec de
    // demarrage n'a pas invalide le numero de tour du fil).
    releaseA();
    releaseA = null;
    await new Promise((resolve) => setTimeout(resolve, 200));
    const afterA = await getThreadState(member, thread.id);
    assert.equal(afterA.status, 200);
    assert.deepEqual(
      afterA.data.messages.map((m) => m.text),
      ['Marqueur A'],
      'le texte relu du tour arrete est applique malgre le demarrage rate',
    );
    const interruptsAfter = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === `/api/session/${sessionA}/interrupt`,
    ).length;
    assert.equal(
      interruptsAfter,
      interruptsAfterStop + 1,
      'la seconde interruption du tour arrete est bien envoyee',
    );
  } finally {
    fs.renameSync = originalRenameSync;
    if (releaseA) releaseA();
    await harness.close();
  }
});

test('arret 0.36.0 : un tour B demarre et termine pendant le reglement de A ne redevient pas courant', async () => {
  const harness = await startPortal();
  let releaseA = null;
  try {
    const { member, thread } = await stopFixture(harness);
    // Lecture 1 : lecture de fin de tour de A, retenue. Les suivantes portent
    // l'historique reel du fil apres le tour B (question sans reponse).
    const gateA = new Promise((resolve) => {
      releaseA = resolve;
    });
    let reads = 0;
    harness.fake.messageHandler = async (sessionId, record) => {
      if (!/limit=50/.test(String(record.search || ''))) return null;
      reads += 1;
      if (reads === 1) {
        await gateA;
        return {
          status: 200,
          body: {
            data: [{ type: 'user', id: 'a1', content: [{ type: 'text', text: 'Marqueur A' }] }],
          },
        };
      }
      return {
        status: 200,
        body: {
          data: [{ type: 'user', id: 'b1', content: [{ type: 'text', text: 'Question B' }] }],
        },
      };
    };
    assert.equal((await sendThreadMessage(member, thread.id, 'Question A')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);
    await waitForCondition(() => reads === 1, 2000);

    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);

    // Tour B complet sur le meme fil pendant que A est encore dans sa lecture :
    // il repart d'un tour neuf et se termine (sans reponse assistant).
    assert.equal((await sendThreadMessage(member, thread.id, 'Question B')).status, 202);
    const endedB = await waitForThreadState(
      member,
      thread.id,
      (s) => !s.busy && !s.accountBusy,
      5000,
    );
    assert.match(String(endedB.lastError), /sans répondre/);

    // La lecture de A se termine : son reglement ne doit rien ecrire, B n'est
    // plus le tour courant (identite monotone), meme s'il est deja termine.
    releaseA();
    releaseA = null;
    await new Promise((resolve) => setTimeout(resolve, 200));
    const after = await getThreadState(member, thread.id);
    assert.equal(after.status, 200);
    assert.match(
      String(after.data.lastError),
      /sans répondre/,
      'l avertissement du tour B survit au reglement du tour A',
    );
    assert.deepEqual(
      after.data.messages.map((m) => m.text),
      ['Question B'],
      'le fil du tour B reste intact',
    );
  } finally {
    if (releaseA) releaseA();
    await harness.close();
  }
});

test('arret 0.36.0 : arret apres la fin du tour — 200 stopped:false, reponse conservee', async () => {
  const harness = await startPortal();
  try {
    const { member, thread } = await stopFixture(harness);
    harness.fake.messageData = [
      { type: 'assistant', id: 'a1', content: [{ type: 'text', text: 'Reponse complete' }] },
      { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Question' }] },
    ];
    assert.equal((await sendThreadMessage(member, thread.id, 'Question')).status, 202);
    const idle = await waitForThreadState(
      member,
      thread.id,
      (s) => !s.busy && !s.accountBusy,
      5000,
    );
    assert.equal(idle.lastError, null);

    // Le tour est termine : l'arret tardif est un no-op, la reponse reste.
    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, false);
    assert.ok(
      !harness.fake.requests.some((r) => String(r.path).endsWith('/interrupt')),
      'aucune interruption envoyee pour un tour deja termine',
    );
    const after = await getThreadState(member, thread.id);
    assert.equal(after.data.lastError, null);
    assert.deepEqual(
      after.data.messages.map((m) => ({ role: m.role, text: m.text })),
      [
        { role: 'user', text: 'Question' },
        { role: 'assistant', text: 'Reponse complete' },
      ],
    );
  } finally {
    await harness.close();
  }
});

test('arret 0.36.0 : un tour demarre pendant l arret n est ni remis a zero ni ecrase', async () => {
  const harness = await startPortal();
  let releaseA = null;
  let releaseB = null;
  try {
    const { member, thread } = await stopFixture(harness);
    const gateA = new Promise((resolve) => {
      releaseA = resolve;
    });
    const gateB = new Promise((resolve) => {
      releaseB = resolve;
    });
    let reads = 0;
    // La lecture de fin de tour du tour A est retenue ; celle du tour B aussi.
    // Une eventuelle relecture du reglement de A (3e lecture) repondrait tout
    // de suite « Marqueur A » : c'est ce que la garde d'identite doit empecher.
    harness.fake.messageHandler = async (sessionId, record) => {
      if (!/limit=50/.test(String(record.search || ''))) return null;
      reads += 1;
      if (reads === 1) {
        await gateA;
        return {
          status: 200,
          body: {
            data: [{ type: 'user', id: 'a1', content: [{ type: 'text', text: 'Marqueur A' }] }],
          },
        };
      }
      if (reads === 2) {
        await gateB;
        return {
          status: 200,
          body: {
            data: [{ type: 'user', id: 'b1', content: [{ type: 'text', text: 'Marqueur B' }] }],
          },
        };
      }
      return {
        status: 200,
        body: {
          data: [{ type: 'user', id: 'a1', content: [{ type: 'text', text: 'Marqueur A' }] }],
        },
      };
    };
    assert.equal((await sendThreadMessage(member, thread.id, 'Question A')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);
    // Le /wait de A a rendu 200 : le tour est dans sa lecture, retenue.
    await waitForCondition(() => reads === 1, 2000);

    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);

    // Tour B sur le meme fil, avant que le reglement de A ne reprenne.
    assert.equal((await sendThreadMessage(member, thread.id, 'Question B')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);

    // La lecture de A se termine : son reglement doit s'abstenir, B est courant.
    releaseA();
    releaseA = null;
    await new Promise((resolve) => setTimeout(resolve, 200));
    const during = await getThreadState(member, thread.id);
    assert.equal(during.status, 200);
    assert.ok(
      !during.data.messages.some((m) => m.text === 'Marqueur A'),
      'l instantane du tour arrete n ecrase pas le fil du tour B',
    );
    assert.ok(
      during.data.messages.some((m) => m.text === 'Question B'),
      'le message du tour B est conserve',
    );
    assert.equal(during.data.busy, true, 'le tour B reste en cours, non remis a zero');

    releaseB();
    releaseB = null;
    await waitForThreadState(member, thread.id, (s) => !s.busy && !s.accountBusy, 5000);
  } finally {
    if (releaseA) releaseA();
    if (releaseB) releaseB();
    await harness.close();
  }
});

test('arret 0.36.0 : un message envoye juste apres la reponse d arret est accepte (la seconde interruption ne verrouille pas)', async () => {
  const harness = await startPortal();
  let releaseWait = null;
  let releaseSecond = null;
  try {
    const { member, thread } = await stopFixture(harness);
    harness.fake.messageData = [
      { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Question longue' }] },
    ];
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    // La premiere interruption (route) repond tout de suite ; la seconde
    // (reglement du tour arrete) reste en suspens.
    const secondGate = new Promise((resolve) => {
      releaseSecond = resolve;
    });
    let interrupts = 0;
    harness.fake.interruptHandler = async () => {
      interrupts += 1;
      if (interrupts === 1) return { body: { data: { interrupted: true } } };
      await secondGate;
      return { body: { data: { interrupted: true } } };
    };
    assert.equal((await sendThreadMessage(member, thread.id, 'Question longue')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);
    const started = Date.now();
    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);
    assert.ok(Date.now() - started < 1000, 'la reponse d arret ne depend pas de la seconde interruption');

    // La seconde interruption (reglement du tour arrete) est en vol et reste
    // en suspens : le fil doit malgre tout rester utilisable.
    await waitForCondition(() => interrupts >= 2, 2000);
    releaseWait();
    releaseWait = null;
    harness.fake.waitGate = null;
    assert.equal(
      (await sendThreadMessage(member, thread.id, 'Question suivante')).status,
      202,
      'la seconde interruption ne verrouille pas le fil',
    );
    await waitForThreadState(member, thread.id, (s) => !s.busy && !s.accountBusy, 5000);
    releaseSecond();
    releaseSecond = null;
  } finally {
    if (releaseWait) releaseWait();
    if (releaseSecond) releaseSecond();
    await harness.close();
  }
});

test('arret 0.36.0 : la route historique /api/me/messages respecte le verrou d arret', async () => {
  const harness = await startPortal();
  let releaseInterrupt = null;
  let releaseWait = null;
  try {
    const { member, thread } = await stopFixture(harness);
    harness.fake.messageData = [
      { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Question longue' }] },
    ];
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    const interruptGate = new Promise((resolve) => {
      releaseInterrupt = resolve;
    });
    harness.fake.interruptHandler = async () => {
      await interruptGate;
      return { body: { data: { interrupted: true } } };
    };
    assert.equal((await sendThreadMessage(member, thread.id, 'Question longue')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);

    const stopPromise = stopThread(member, thread.id);
    await waitForThreadState(
      member,
      thread.id,
      (s) => s.busy === false && s.accountBusy === false,
      2000,
    );

    // La route historique vise le fil le plus recent : c'est le fil arrete, et
    // son verrou doit s'appliquer aussi par cette porte.
    const legacy = await sendMessage(member, 'Question par la route historique');
    assert.equal(legacy.status, 409);
    assert.match(String(legacy.data.error), /arrêt .* en cours/i);
    assert.ok(
      !harness.fake.requests.some(
        (r) =>
          r.method === 'POST' &&
          String(r.path).endsWith('/prompt') &&
          r.body &&
          r.body.text === 'Question par la route historique',
      ),
      'aucun /prompt envoye par la route historique pendant le verrou',
    );

    releaseWait();
    releaseWait = null;
    harness.fake.waitGate = null;
    releaseInterrupt();
    releaseInterrupt = null;
    const stopped = await stopPromise;
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);

    // Verrou leve : la route historique repart normalement.
    const again = await sendMessage(member, 'Question apres le verrou');
    assert.equal(again.status, 202);
    await waitForThreadState(member, thread.id, (s) => !s.busy && !s.accountBusy, 5000);
  } finally {
    if (releaseWait) releaseWait();
    if (releaseInterrupt) releaseInterrupt();
    await harness.close();
  }
});

test('arret 0.36.0 : un tour sur un autre fil pendant le reglement de A ne coupe pas celui-ci', async () => {
  const harness = await startPortal();
  let releaseA = null;
  try {
    const { member, thread } = await stopFixture(harness);
    const other = (await createThread(member)).data.thread;
    const stored = readAccounts(harness).accounts.lea.threads;
    const sessionA = stored.find((t) => t.id === thread.id).opencodeSessionId;
    const sessionB = stored.find((t) => t.id === other.id).opencodeSessionId;
    assert.equal(typeof sessionA, 'string');
    assert.equal(typeof sessionB, 'string');
    // Seule la premiere lecture du fil A est retenue.
    const gateA = new Promise((resolve) => {
      releaseA = resolve;
    });
    let readsA = 0;
    harness.fake.messageHandler = async (sessionId, record) => {
      if (!/limit=50/.test(String(record.search || ''))) return null;
      if (sessionId === sessionA) {
        readsA += 1;
        if (readsA === 1) await gateA;
        return {
          status: 200,
          body: {
            data: [{ type: 'user', id: 'a1', content: [{ type: 'text', text: 'Marqueur A' }] }],
          },
        };
      }
      return null;
    };
    assert.equal((await sendThreadMessage(member, thread.id, 'Question A')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);
    await waitForCondition(() => readsA === 1, 2000);

    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);
    const interruptsAfterStop = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === `/api/session/${sessionA}/interrupt`,
    ).length;

    // Tour B sur un AUTRE fil du meme compte, pendant que A est en suspens.
    assert.equal((await sendThreadMessage(member, other.id, 'Question B')).status, 202);
    await waitForThreadState(member, other.id, (s) => !s.busy && !s.accountBusy, 5000);

    // La lecture de A se termine : son reglement doit aller au bout.
    releaseA();
    releaseA = null;
    await new Promise((resolve) => setTimeout(resolve, 200));
    const afterA = await getThreadState(member, thread.id);
    assert.equal(afterA.status, 200);
    assert.deepEqual(
      afterA.data.messages.map((m) => m.text),
      ['Marqueur A'],
      'le texte relu du tour A est applique malgre le tour B sur un autre fil',
    );
    const interruptsAfter = harness.fake.requests.filter(
      (r) => r.method === 'POST' && r.path === `/api/session/${sessionA}/interrupt`,
    ).length;
    assert.equal(
      interruptsAfter,
      interruptsAfterStop + 1,
      'la seconde interruption du fil A est bien envoyee',
    );
  } finally {
    if (releaseA) releaseA();
    await harness.close();
  }
});

test('arret 0.36.0 : deux POST /stop concurrents — un seul stoppe, l autre rend stopped:false', async () => {
  const harness = await startPortal();
  let releaseWait = null;
  try {
    const { member, thread } = await stopFixture(harness);
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    assert.equal((await sendThreadMessage(member, thread.id, 'Question longue')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);

    const csrf = await pageCsrf(member);
    const stopPath = `/api/me/threads/${encodeURIComponent(thread.id)}/stop`;
    const [first, second] = await Promise.all([
      member.post(stopPath, { json: {}, csrf }),
      member.post(stopPath, { json: {}, csrf }),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const answers = [first.data, second.data];
    assert.equal(
      answers.filter((data) => data.stopped === true).length,
      1,
      'un seul arret effectif',
    );
    assert.equal(
      answers.filter((data) => data.stopped === false).length,
      1,
      'le second appel est un no-op idempotent',
    );
    const after = await getThreadState(member, thread.id);
    assert.equal(after.data.busy, false);
    assert.equal(after.data.lastError, null);
    releaseWait();
    releaseWait = null;
    harness.fake.waitGate = null;
  } finally {
    if (releaseWait) releaseWait();
    await harness.close();
  }
});

test('arret 0.36.0 : rafraichissement force apres un arret — aucun NO_REPLY_WARNING, un nouveau tour le rend possible', async () => {
  const harness = await startPortal();
  let releaseWait = null;
  try {
    const { member, thread } = await stopFixture(harness);
    harness.fake.messageData = [
      { type: 'user', id: 'u1', content: [{ type: 'text', text: 'Question longue' }] },
    ];
    harness.fake.waitGate = new Promise((resolve) => {
      releaseWait = resolve;
    });
    assert.equal((await sendThreadMessage(member, thread.id, 'Question longue')).status, 202);
    await waitForThreadState(member, thread.id, (s) => s.busy === true, 4000);
    const sessionId = readAccounts(harness).accounts.lea.threads.find(
      (t) => t.id === thread.id,
    ).opencodeSessionId;
    const stopped = await stopThread(member, thread.id);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);

    // Session OpenCode au repos : un rafraichissement force conclurait
    // normalement « L'agent s'est arrete sans repondre ».
    harness.fake.sessionInfo = { [sessionId]: { id: sessionId, time: { idle: 1000 } } };
    const refreshed = await refreshThread(member, thread.id);
    assert.equal(refreshed.status, 200);
    assert.equal(
      refreshed.data.lastError,
      null,
      'aucun avertissement sans reponse apres un arret',
    );
    assert.equal(refreshed.data.recovering, false);
    assert.deepEqual(
      refreshed.data.messages.map((m) => m.text),
      ['Question longue'],
    );

    // Un second rafraichissement ne conclut pas davantage.
    const again = await refreshThread(member, thread.id);
    assert.equal(again.data.lastError, null);

    // Session encore occupee cote OpenCode (l'agent a continue apres
    // l'interruption) : le fil arrete reste au repos, sans reprise periodique.
    harness.fake.sessionInfo = {
      [sessionId]: { id: sessionId, time: { busy: 2000, idle: 1000 } },
    };
    const busyRefresh = await refreshThread(member, thread.id);
    assert.equal(busyRefresh.status, 200);
    assert.equal(busyRefresh.data.lastError, null);
    assert.equal(
      busyRefresh.data.recovering,
      false,
      'aucune reprise armee pour un fil arrete par l utilisateur',
    );

    // Un nouveau tour reprend le fil : la conclusion redevient legitime.
    releaseWait();
    releaseWait = null;
    harness.fake.waitGate = null;
    assert.equal((await sendThreadMessage(member, thread.id, 'Question 2')).status, 202);
    const next = await waitForThreadState(
      member,
      thread.id,
      (s) => !s.busy && !s.accountBusy,
      5000,
    );
    assert.match(String(next.lastError), /sans répondre/);
  } finally {
    if (releaseWait) releaseWait();
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// 43. Graphique d'usage : la courbe ne passe jamais sous l'axe du zero (0.36.0,
//     ADR-0106)
// ---------------------------------------------------------------------------

test('graphique 0.36.0 (VM initAdminUsageChart) : la courbe reste au-dessus de baseY (points et points de controle)', () => {
  // Serie piege : un plateau nul (0, 0), un pic (5), puis une pente montante
  // des tokens vers le pic et une descente vers 0 (0, 0, 5, 2, 0, 0...). Le
  // segment qui MONTE apres le plateau nul a un delta negatif : l'ancien
  // bornage (3 * run signe) y forcait |m| = 3|delta| et faisait plonger les
  // points de controle sous l'axe (ADR-0106).
  const dates = usageChartTestDates();
  const days = dates.map((date, index) => {
    const byAccount = {};
    if (index === 2) byAccount.lea = 5;
    if (index === 3) byAccount.lea = 2;
    const total = Object.values(byAccount).reduce((sum, value) => sum + value, 0);
    return { date, total, byAccount };
  });
  const payload = {
    days,
    accounts: [{ name: 'lea', color: 1, pattern: 0, total: 7 }],
    total: 7,
    maxDay: 5,
  };
  const fixture = buildUsageChartFixture(payload);
  fixture.init();
  const { svg, figure } = fixture;
  const modeButtons = nodesByClass(figure, 'usage-chart-mode');
  clickNode(modeButtons[1]);
  const lines = nodesByClass(svg, 'usage-chart-line');
  assert.equal(lines.length, 1);
  const d = String(lines[0].getAttribute('d'));
  assert.ok(/\sC/.test(d), 'trace lisse');
  // baseY du graphique (viewBox 380x250, haut 10, bas 34) : 216.
  const baseY = 10 + (250 - 10 - 34);
  const nums = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  // M x y puis sextuplets C c1x c1y c2x c2y x y : les y sont aux indices impairs.
  const ys = nums.filter((_, index) => index % 2 === 1);
  assert.ok(ys.length >= 2, 'au moins deux ordonnees');
  const worst = Math.max(...ys);
  assert.ok(
    worst <= baseY,
    `aucun point ni point de controle sous baseY=${baseY} (pire y = ${worst})`,
  );
  // Le demi-trait (1,8 px, bouts ronds) est retire par le cadre de decoupe.
  assert.equal(lines[0].getAttribute('clip-path'), 'url(#usage-chart-clip)');
  const clips = nodesByTag(svg, 'clippath');
  assert.equal(clips.length, 1);
  const clipRect = nodesByTag(clips[0], 'rect')[0];
  assert.ok(clipRect, 'rect du clipPath present');
  // Le cadre doit couvrir le graphe : x 0, y 0, largeur du viewBox (380),
  // hauteur baseY. Un rect degenere (largeur ou hauteur nulle) ne rognerait
  // rien : ces quatre attributs sont donc asserts.
  assert.equal(clipRect.getAttribute('x'), '0');
  assert.equal(clipRect.getAttribute('y'), '0');
  assert.equal(clipRect.getAttribute('width'), '380');
  assert.equal(clipRect.getAttribute('height'), String(baseY), 'bas du cadre sur baseY');
  // Bas effectif du cadre, lu sur le rect (et non sur la constante baseY) :
  // si le rect est degenere ou trop haut, le bas peint suit et l'assertion
  // tombe ; de meme si le clip-path manque sur l'element.
  const clipBottom =
    Number(clipRect.getAttribute('y')) + Number(clipRect.getAttribute('height'));
  const paintedBottom = (node) => {
    const cy = Number(node.getAttribute('cy'));
    const r = Number(node.getAttribute('r'));
    const clipped = node.getAttribute('clip-path') === 'url(#usage-chart-clip)';
    return clipped ? Math.min(cy + r, clipBottom) : cy + r;
  };
  const points = nodesByClass(svg, 'usage-chart-point');
  assert.ok(points.length >= 2);
  assert.ok(
    points.every((node) => paintedBottom(node) <= baseY),
    'bas peint des marqueurs au-dessus de baseY',
  );
  assert.ok(
    points.every((node) => node.getAttribute('clip-path') === 'url(#usage-chart-clip)'),
    'marqueurs decoupes comme le trace',
  );
  const foci = nodesByClass(svg, 'usage-chart-point-focus');
  assert.equal(foci.length, 1);
  assert.equal(foci[0].getAttribute('r'), '3.4');
  assert.equal(foci[0].getAttribute('clip-path'), 'url(#usage-chart-clip)');
  assert.ok(paintedBottom(foci[0]) <= baseY, 'focus au-dessus de baseY');
});

test('graphique 0.36.0 (VM initAdminUsageChart) : marqueurs d une petite valeur sur une echelle large restent rognés a baseY', () => {
  // Echelle large (1000) et petite valeur positive (1) : cy = 215.79, bas du
  // marqueur 217.49 et du focus 219.19, sous baseY=216 sans le clip (ADR-0106).
  const dates = usageChartTestDates();
  const days = dates.map((date, index) => {
    const byAccount = {};
    if (index === 0) byAccount.lea = 1000;
    if (index === 1) byAccount.lea = 1;
    const total = Object.values(byAccount).reduce((sum, value) => sum + value, 0);
    return { date, total, byAccount };
  });
  const fixture = buildUsageChartFixture({
    days,
    accounts: [{ name: 'lea', color: 1, pattern: 0, total: 1001 }],
    total: 1001,
    maxDay: 1000,
  });
  fixture.init();
  const modeButtons = nodesByClass(fixture.figure, 'usage-chart-mode');
  clickNode(modeButtons[1]);
  const baseY = 10 + (250 - 10 - 34);
  const points = nodesByClass(fixture.svg, 'usage-chart-point');
  assert.equal(points.length, 2);
  const falling = points.find((node) => Number(node.getAttribute('cy')) > baseY - 3);
  assert.ok(falling, 'un marqueur proche de l axe');
  assert.ok(
    Number(falling.getAttribute('cy')) + Number(falling.getAttribute('r')) > baseY,
    'le marqueur depasse geomeriquement sous baseY',
  );
  assert.equal(
    falling.getAttribute('clip-path'),
    'url(#usage-chart-clip)',
    'et il est rogne par le cadre',
  );
  // Bas peint : jamais sous baseY. Le bas du cadre est lu sur le rect du
  // clipPath (un rect degenere ferait tomber l'assertion, comme un clip-path
  // absent) et son etendue est verifiee.
  const clipRect = nodesByTag(fixture.svg, 'clippath')[0]
    ? nodesByTag(nodesByTag(fixture.svg, 'clippath')[0], 'rect')[0]
    : null;
  assert.ok(clipRect, 'rect du clipPath present');
  assert.equal(clipRect.getAttribute('x'), '0');
  assert.equal(clipRect.getAttribute('y'), '0');
  assert.equal(clipRect.getAttribute('width'), '380');
  const clipBottom =
    Number(clipRect.getAttribute('y')) + Number(clipRect.getAttribute('height'));
  assert.equal(clipBottom, baseY, 'bas du cadre sur baseY');
  for (const node of points) {
    const bottom = node.getAttribute('clip-path') === 'url(#usage-chart-clip)'
      ? Math.min(Number(node.getAttribute('cy')) + Number(node.getAttribute('r')), clipBottom)
      : Number(node.getAttribute('cy')) + Number(node.getAttribute('r'));
    assert.ok(bottom <= baseY, `bas peint <= ${baseY} (${bottom})`);
  }
  const foci = nodesByClass(fixture.svg, 'usage-chart-point-focus');
  assert.equal(foci.length, 1);
  assert.equal(foci[0].getAttribute('clip-path'), 'url(#usage-chart-clip)');
});

test('graphique 0.36.0 : repli serveur inchange — barres posees sur baseY, aucune courbe', () => {
  // Le repli SVG serveur ne trace que des barres empilees (pas de courbe) :
  // le bas d'une pile reste sur baseY (216), donc rien sous l'axe.
  const html = renderAdminUsageChart({
    available: true,
    series: {
      days: [
        { date: '2026-11-26', total: 5, byAccount: { lea: 5 } },
        { date: '2026-11-27', total: 0, byAccount: {} },
        { date: '2026-11-28', total: 2, byAccount: { lea: 2 } },
      ],
      accounts: ['lea'],
      accountTotals: { lea: 7 },
      total: 7,
      maxDay: 5,
    },
  });
  assert.ok(!/usage-chart-line/.test(html), 'aucune courbe dans le repli serveur');
  const rects = [
    ...html.matchAll(/<rect class="usage-chart-seg[^>]*\by="([^"]*)"[^>]*height="([^"]*)"/g),
  ].map((m) => ({ y: Number(m[1]), h: Number(m[2]) }));
  assert.equal(rects.length, 2);
  const baseY = 10 + (250 - 10 - 34);
  for (const rect of rects) {
    assert.ok(rect.y + rect.h <= baseY, `bas de barre <= ${baseY} (${rect.y + rect.h})`);
  }
});

// ---------------------------------------------------------------------------
// 44. Lot 1 0.37.0 : polices auto-hebergees Inter et JetBrains Mono (ADR-0108)
// ---------------------------------------------------------------------------

test('polices 0.37.0 : Inter et JetBrains Mono auto-hebergees, OFL jointes, CSP inchangee, SW v6', async () => {
  const css = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const swJs = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'sw.js'), 'utf8');

  // Piles de polices : la police auto-hebergee en tete, les replis systeme
  // restent derriere (hors ligne, machine sans la police).
  assert.match(css, /--font-sans:\s*"Inter",\s*system-ui,/);
  assert.match(css, /--font-mono:\s*"JetBrains Mono",\s*ui-monospace,/);

  // Trois @font-face, tous en font-display: swap et en woff2 meme origine ;
  // declarations ajoutees en fin de feuille, apres le bouton Arreter (0.36.0).
  const faces = css.match(/@font-face\s*\{[^}]*\}/g) || [];
  assert.equal(faces.length, 3, 'trois declarations @font-face');
  for (const face of faces) {
    assert.ok(face.includes('font-display: swap'), face.slice(0, 80));
    assert.match(face, /src: url\("\/static\/fonts\/[a-z0-9-]+\.woff2"\) format\("woff2"\);/);
    assert.ok(!/https?:\/\//.test(face), 'aucune origine externe');
  }
  assert.ok(
    faces.some((f) => f.includes('font-family: "Inter"') && f.includes('font-weight: 100 900')),
    'Inter variable 100-900',
  );
  assert.ok(
    faces.some((f) => f.includes('font-family: "JetBrains Mono"') && f.includes('font-weight: 400')),
    'JetBrains Mono 400',
  );
  assert.ok(
    faces.some((f) => f.includes('font-family: "JetBrains Mono"') && f.includes('font-weight: 700')),
    'JetBrains Mono 700',
  );
  const firstFace = css.indexOf('@font-face');
  const stopRule = css.indexOf('.stop-btn:hover:not(:disabled)');
  assert.ok(stopRule > 0 && firstFace > stopRule, '@font-face en fin de feuille');
  assert.ok(!/https?:\/\//.test(css), 'aucune ressource externe dans app.css');

  // Licences OFL 1.1 jointes aux fichiers de police.
  for (const name of ['OFL-Inter.txt', 'OFL-JetBrainsMono.txt']) {
    const txt = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'fonts', name), 'utf8');
    assert.match(txt, /Copyright/);
    assert.match(txt, /SIL Open Font License, Version 1\.1/);
  }

  // Service worker : polices en cache-first, version v6.
  assert.ok(swJs.includes("const CACHE_NAME = 'atelier-static-v6'"));
  for (const font of ['inter-variable', 'jetbrains-mono-regular', 'jetbrains-mono-bold']) {
    assert.ok(swJs.includes(`/static/fonts/${font}.woff2`), font);
  }

  // Servies sans session, avec le bon type et la CSP inchangee (font-src
  // 'self' data:), et 404 pour un nom hors liste.
  const harness = await startPortal();
  try {
    const anon = makeClient(harness.baseUrl);
    for (const font of ['inter-variable', 'jetbrains-mono-regular', 'jetbrains-mono-bold']) {
      const res = await anon.get(`/static/fonts/${font}.woff2`);
      assert.equal(res.status, 200, font);
      assert.equal(res.headers.get('content-type'), 'font/woff2');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('content-security-policy'), CSP);
      assert.equal(res.bytes.subarray(0, 4).toString('latin1'), 'wOF2');
      assert.ok(res.bytes.length > 50000, `taille plancher ${font}`);
    }
    const absent = await anon.get('/static/fonts/absent.woff2');
    assert.equal(absent.status, 404);
  } finally {
    await harness.close();
  }
});


// ---------------------------------------------------------------------------
// 45. Lot 3 0.37.0 : base visuelle du fil (ADR-0109)
// ---------------------------------------------------------------------------

test('fil 0.37.0 (statique) : jetons rayon/ombre/mouvement, base classic, etapes, curseur, chips, AA clair et sombre', () => {
  const cssText = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.css'), 'utf8');
  const appSource = fs.readFileSync(path.join(PORTAL_STATIC_DIR, 'app.js'), 'utf8');
  const portalSource = fs.readFileSync(
    new URL('../opencode_vscode/family-portal.mjs', import.meta.url),
    'utf8',
  );
  const vars = parseRootVars(cssText);
  const light = vars.get(':root');
  const dark = vars.get(':root[data-theme="dark"]');
  assert.ok(light && dark);

  // 1. Jetons de la base : rayons 6/8/10/14, trois ombres, une courbe, trois durees.
  assert.equal(light['--radius-xs'], '6px');
  assert.equal(light['--radius-sm'], '8px');
  assert.equal(light['--radius-md'], '10px');
  assert.equal(light['--radius-lg'], '14px');
  for (const name of ['--shadow-hairline', '--shadow-raised', '--shadow-overlay']) {
    assert.ok(light[name], `${name} defini en clair`);
    assert.ok(dark[name], `${name} defini en sombre`);
    assert.notEqual(light[name], dark[name], `${name} differe en sombre`);
  }
  assert.equal(light['--ease-standard'], 'cubic-bezier(0.23, 1, 0.32, 1)');
  for (const dur of ['--dur-fast', '--dur-base', '--dur-slow']) assert.match(light[dur], /^\d+ms$/);
  assert.ok((cssText.match(/var\(--ease-standard\)/g) || []).length >= 6, 'ease-standard employee');

  // 2. Keyframes de la base.
  for (const name of ['shimmer', 'fade-up', 'pop-in', 'caret-blink']) {
    assert.match(cssText, new RegExp(`@keyframes ${name}\\s*\\{`), `@keyframes ${name}`);
  }

  // 3. Base classic : bulle rayon 14, coin colle 6, filet signature 2 px a
  //    gauche des seules reponses de l'atelier.
  const assistantRule = [...cssText.matchAll(/\.msg-assistant \.msg-bubble\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(
    assistantRule.some((d) => /border-left:\s*2px solid var\(--accent\)/.test(d)),
    'filet signature sur la bulle atelier',
  );
  assert.ok(assistantRule.some((d) => /border-bottom-left-radius:\s*var\(--radius-xs\)/.test(d)));
  assert.ok(/\.msg-user \.msg-bubble\s*\{[^}]*border-bottom-right-radius:\s*var\(--radius-xs\)/.test(cssText));
  assert.ok(/\.empty-mark\s*\{[^}]*border-radius:\s*var\(--radius-lg\)/.test(cssText));

  // 4. Curseur de streaming : caret-blink et queue lumineuse.
  const draftRules = [...cssText.matchAll(/\.msg-draft \.text::after\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(
    draftRules.some((d) => /animation:\s*caret-blink 1\.05s var\(--ease-standard\) infinite/.test(d)),
  );
  assert.ok(draftRules.some((d) => /box-shadow:\s*0 0 0\.35em currentColor/.test(d)), 'queue du curseur');

  // 5. Indicateur a etapes : panneau, trois pas, phases, duree.
  assert.ok(/\.typing\s*\{[^}]*background:\s*var\(--card\)/.test(cssText));
  assert.ok(/\.typing\s*\{[^}]*border-radius:\s*var\(--radius-md\)/.test(cssText));
  assert.ok(/\.typing\s*\{[^}]*animation:\s*fade-up var\(--dur-base\) var\(--ease-standard\)/.test(cssText));
  assert.match(cssText, /\.typing\[data-phase="sent"\] \.typing-step:nth-child\(1\)/);
  assert.match(cssText, /\.typing\[data-phase="active"\] \.typing-step:nth-child\(3\)/);
  // Progression lisible par phase (relecture 0.37.0) : un seul pas courant par
  // phase (accent + shimmer), les pas passes sont pleins et sans animation, les
  // pas futurs restent a --border. Aucune fausse progression.
  const currentStep = cssText.match(
    /\.typing\[data-phase="sent"\] \.typing-step:nth-child\(1\),\n\.typing\[data-phase="working"\] \.typing-step:nth-child\(2\),\n\.typing\[data-phase="active"\] \.typing-step:nth-child\(3\) \{([^}]*)\}/,
  );
  assert.ok(currentStep, 'pas courant par phase');
  assert.match(currentStep[1], /animation: shimmer 1\.4s linear infinite/);
  assert.match(currentStep[1], /background-image: linear-gradient/);
  const doneStep = cssText.match(
    /\.typing\[data-phase="working"\] \.typing-step:nth-child\(1\),\n\.typing\[data-phase="active"\] \.typing-step:nth-child\(1\),\n\.typing\[data-phase="active"\] \.typing-step:nth-child\(2\) \{([^}]*)\}/,
  );
  assert.ok(doneStep, 'pas passes par phase');
  assert.match(doneStep[1], /background: var\(--accent\)/);
  assert.match(doneStep[1], /background-image: none/);
  assert.match(doneStep[1], /animation: none/);
  // Les anciennes regles qui allumaient les trois pas en phase active ont disparu.
  assert.ok(
    !/\.typing\[data-phase="active"\] \.typing-step:nth-child\(1\),\n\.typing\[data-phase="active"\] \.typing-step:nth-child\(2\),\n\.typing\[data-phase="active"\] \.typing-step:nth-child\(3\) \{/.test(
      cssText,
    ),
    'plus de trois pas identiques en phase active',
  );
  const typingMarkup = portalSource.match(/<div id="typing"[\s\S]*?<\/div>/)[0];
  assert.equal((typingMarkup.match(/class="typing-step"/g) || []).length, 3, 'trois pas');
  assert.ok(typingMarkup.includes('id="typing-elapsed"'));

  // 6. Chips de l'etat vide : rayon 14, filet puis sureleve, pop-in en cascade,
  //    cible 40 px conservee, texte seul construit en DOM.
  assert.ok(/\.suggestion\s*\{[^}]*border-radius:\s*var\(--radius-lg\)/.test(cssText));
  assert.ok(/\.suggestion\s*\{[^}]*box-shadow:\s*var\(--shadow-hairline\)/.test(cssText));
  assert.ok(/\.suggestion\s*\{[^}]*animation:\s*pop-in var\(--dur-base\) var\(--ease-standard\)/.test(cssText));
  // Etats des chips a specificite (0,1,0) via :where() (relecture 0.37.0) : les
  // surcouches de style (0,3,0) gagnent aussi en :hover/:focus-visible/:active.
  assert.ok(
    /\.suggestion:where\(:hover:not\(:disabled\)\),\n\.suggestion:where\(:focus-visible\) \{\n  transform: translateY\(-1px\);\n  box-shadow: var\(--shadow-raised\);\n\}/.test(cssText),
    'survol de chip par :where()',
  );
  assert.ok(
    /\.suggestion:where\(:active:not\(:disabled\)\) \{\n  transform: translateY\(0\);\n  box-shadow: var\(--shadow-hairline\);\n\}/.test(cssText),
    'etat actif de chip par :where()',
  );
  assert.ok(
    !/\.suggestion:hover:not\(:disabled\),\n\.suggestion:focus-visible \{/.test(cssText),
    'aucun etat de chip a specificite 0,3,0',
  );
  assert.ok(/\.suggestion:nth-child\(3\)\s*\{[^}]*animation-delay:\s*80ms/.test(cssText));
  assert.ok(/\.suggestion\s*\{[^}]*min-height:\s*40px/.test(cssText), 'cible 40 px de la chip');
  assert.match(appSource, /btn\.textContent = suggestion;/);

  // 7. prefers-reduced-motion neutralise les nouvelles animations.
  const reduceBlocks = [
    ...cssText.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g),
  ].map((m) => m[1]);
  assert.ok(reduceBlocks.length >= 2, 'bloc mouvement reduit supplementaire');
  const extraReduce = reduceBlocks[reduceBlocks.length - 1];
  const reduceSels = new Set();
  for (const m of extraReduce.matchAll(/([^{}]+)\{/g)) {
    for (const part of m[1].split(',')) reduceSels.add(part.trim().replace(/\s+/g, ' '));
  }
  for (const sel of ['.typing', '.typing-step', '.suggestion', '.msg-draft .text::after', '.msg-bubble']) {
    assert.ok(reduceSels.has(sel), `mouvement reduit (selecteur exact): ${sel}`);
  }
  assert.ok(extraReduce.includes('animation: none !important'));
  assert.ok(extraReduce.includes('transition: none !important'), 'transitions neutralisees');
  assert.match(
    extraReduce,
    /\.suggestion:hover:not\(:disabled\),\n\s*\.suggestion:focus-visible \{\n\s*transform: none;/,
    'le sursaut de survol est annule sous mouvement reduit',
  );

  // 7bis. Gouttieres alignees (relecture 0.37.0) : compositeur et panneau
  // #typing prennent la marge laterale de .messages a chaque largeur.
  const gutterBlock = cssText.slice(cssText.indexOf('Gouttieres alignees (ADR-0109)'));
  for (const gutter of ['0.85rem', '1.25rem', '1.5rem']) {
    assert.ok(gutterBlock.includes('padding-left: ' + gutter + ';'), `composer padding-left ${gutter}`);
    assert.ok(gutterBlock.includes('margin-left: ' + gutter + ';'), `typing margin-left ${gutter}`);
  }
  assert.ok(gutterBlock.includes('@media (max-width: 599px)'));
  assert.ok(gutterBlock.includes('@media (min-width: 600px) and (max-width: 859px)'));
  assert.ok(gutterBlock.includes('@media (min-width: 860px)'));

  // 7ter. Libelle du compositeur sur une ligne : la classe neutralise le
  // `label { flex-direction: column }` d'element (app.css:449-454) ; le
  // `aria-label` et la cible 44x44 a toutes les largeurs sont conserves.
  assert.match(
    cssText,
    /\.attach-label \{\n  flex-direction: row;\n  white-space: nowrap;\n  min-width: 44px;\n  min-height: 44px;\n\}/,
    '.attach-label en ligne, cible 44x44',
  );
  assert.ok(portalSource.includes('class="icon-btn attach-label"'), 'label attach-label servi');
  assert.ok(portalSource.includes('aria-label="Joindre un fichier"'), 'aria-label du label');
  assert.ok(portalSource.includes('<span>Joindre</span>'), 'libelle Joindre dans un span');
  assert.ok(portalSource.includes('title="Joindre un fichier"'), 'title du label conserve');
  assert.match(cssText, /\nlabel \{\n  display: flex;\n  flex-direction: column;/);
  assert.match(
    cssText,
    /@media \(max-width: 599px\) \{\n  \.attach-label span \{\n    display: none;\n  \}\n\}/,
    'texte du label masque sous 600 px (max-width: 599px)',
  );
  // La restauration des 600 px vient du @media (min-width: 600px) deja present
  // dans origin/main (:3134-3143, .attach-label span ET .send-btn .send-label),
  // pas d'un doublon ajoute en fin de feuille.
  assert.match(
    cssText,
    /@media \(min-width: 600px\) \{\n  table th,\n  table td \{\n    padding: 0\.6rem;\n  \}\n\n  \.attach-label span,\n  \.send-btn \.send-label \{\n    display: inline;\n  \}/,
    'regle 600 px existante couvrant .attach-label span et .send-btn .send-label',
  );
  assert.ok(
    !/@media \(min-width: 600px\) \{\n  \.attach-label span \{/.test(cssText),
    'pas de doublon ajoute du @media (min-width: 600px) pour .attach-label span',
  );

  // 8. Surcouches des autres styles intactes : specificite superieure, elles
  //    continuent de gagner sur la base.
  for (const style of ['flat', '3d', 'glass', 'paper']) {
    assert.ok(cssText.includes(`:root[data-style="${style}"] .msg-bubble`), `surcouche ${style} .msg-bubble`);
    assert.ok(cssText.includes(`:root[data-style="${style}"] .suggestion`), `surcouche ${style} .suggestion`);
  }

  // 8bis. Preuve de cascade (relecture 0.37.0) : la specificite des etats de la
  // base chip est celle de .suggestion (0,1,0, via :where()) ; chaque surcouche
  // de style (0,3,0) la depasse donc, y compris en :hover/:focus-visible/:active.
  // Retrait de :where(...) par comptage de parentheses : la regex [^)]*
  // s'arretait au premier ')' de :where(:hover:not(:disabled)).
  const stripWhere = (sel) => {
    let out = '';
    let i = 0;
    while (i < sel.length) {
      if (sel.startsWith(':where(', i)) {
        let depth = 0;
        let j = i + ':where('.length - 1;
        for (; j < sel.length; j += 1) {
          if (sel[j] === '(') depth += 1;
          else if (sel[j] === ')') {
            depth -= 1;
            if (depth === 0) break;
          }
        }
        i = j + 1;
        continue;
      }
      out += sel[i];
      i += 1;
    }
    return out;
  };
  const specOf = (sel) => {
    const stripped = stripWhere(sel);
    const ids = (stripped.match(/#[A-Za-z0-9_-]+/g) || []).length;
    const cls = (stripped.match(/\.[A-Za-z0-9_-]+|\[[^\]]+\]|:[A-Za-z-]+|:not\(/g) || []).length;
    return [ids, cls];
  };
  const specBase = specOf('.suggestion');
  assert.ok(
    specOf('.suggestion:hover:not(:disabled)')[1] > specBase[1],
    'sans :where() le survol depasserait la base (0,4,0 contre 0,1,0)',
  );
  for (const sel of [
    '.suggestion:where(:hover:not(:disabled))',
    '.suggestion:where(:focus-visible)',
    '.suggestion:where(:active:not(:disabled))',
  ]) {
    assert.deepEqual(specOf(sel), specBase, `specificite de ${sel} egale a la base`);
  }
  const baseRestIdx = cssText.lastIndexOf('\n.suggestion {\n  display: inline-flex;');
  const hoverIdx = cssText.indexOf('\n.suggestion:where(:hover:not(:disabled)),');
  assert.ok(baseRestIdx > 0 && hoverIdx > baseRestIdx, 'survol de base apres la base');
  for (const style of ['flat', '3d', 'glass', 'paper']) {
    const overlay = specOf(`:root[data-style="${style}"] .suggestion`);
    assert.ok(
      overlay[1] > specBase[1],
      `surcouche ${style} .suggestion (${overlay}) depasse les etats de la base (${specBase})`,
    );
  }
  // .empty-mark : la pastille de la base (14 px, hairline) ne vaut que pour
  // classic ; flat la remet a 2 px sans ombre, 3d/glass/paper gardent 16 px
  // sans ombre (rendu d'avant le lot 3, comme .empty).
  assert.ok(cssText.includes(':root[data-style="flat"] .empty-mark'));
  const emptyOverlay = cssText.match(
    /:root\[data-style="3d"\] \.empty-mark,\n:root\[data-style="glass"\] \.empty-mark,\n:root\[data-style="paper"\] \.empty-mark \{\n  border-radius: 16px;\n  box-shadow: none;\n\}/,
  );
  assert.ok(emptyOverlay, 'pastille .empty-mark couverte en 3d/glass/paper');

  // 9. Contrastes AA : filet d'accent sur la bulle atelier et pas actifs >= 3:1
  //    (elements d'interface), --muted sur --card >= 4,5:1 (texte), clair,
  //    sombre et les deux accents.
  const contrast = (a, b) => {
    const lin = (c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const lum = (hex) => {
      const n = Number.parseInt(hex.slice(1), 16);
      return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    };
    const la = lum(a);
    const lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const accentPairs = [
    [light['--accent'], light['--assistant-bubble'], 'accent/bulle clair'],
    [dark['--accent'], dark['--assistant-bubble'], 'accent/bulle sombre'],
    [vars.get(':root[data-accent="violet"]')['--accent'], light['--assistant-bubble'], 'accent violet clair'],
    [vars.get(':root[data-accent="amber"]')['--accent'], light['--assistant-bubble'], 'accent ambre clair'],
    [
      vars.get(':root[data-theme="dark"][data-accent="violet"]')['--accent'],
      dark['--assistant-bubble'],
      'accent violet sombre',
    ],
    [
      vars.get(':root[data-theme="dark"][data-accent="amber"]')['--accent'],
      dark['--assistant-bubble'],
      'accent ambre sombre',
    ],
  ];
  for (const [a, b, label] of accentPairs) {
    assert.ok(contrast(a, b) >= 3, `${label}: ${contrast(a, b).toFixed(2)}:1 >= 3:1`);
  }
  assert.ok(contrast(light['--muted'], light['--card']) >= 4.5, 'muted/card clair >= 4,5:1');
  assert.ok(contrast(dark['--muted'], dark['--card']) >= 4.5, 'muted/card sombre >= 4,5:1');
  assert.ok(contrast(light['--accent'], light['--card']) >= 3, 'pas actif accent/card clair >= 3:1');
  assert.ok(contrast(dark['--accent'], dark['--card']) >= 3, 'pas actif accent/card sombre >= 3:1');

  // 10. CSP inchangee et aucun script en ligne dans la page du fil.
  assert.match(portalSource, /script-src 'self'/);
  assert.ok(!/script-src[^;"]*unsafe-inline/.test(portalSource));
  assert.ok(!appSource.includes('innerHTML'));
});
