#!/usr/bin/env node
/**
 * atelier-image.mjs — generation d'images pour l'atelier familial et l'agent
 * image de l'app VS Code.
 *
 * Appele uniquement par /etc/atelier-image.sh, avec deux arguments fixes :
 *   node /etc/atelier-image.mjs <demande.json> <type>
 *
 * La demande a deja ete validee par le wrapper et deplacee dans le dossier de
 * sortie ; ce script la revalide. Le jeton et l'identifiant de compte
 * Cloudflare sont lus dans /data/options.json (options atelier_image_token et
 * atelier_image_account_id), jamais dans l'environnement ni dans argv.
 *
 * Fournisseur par defaut : Cloudflare Workers AI, hote fixe api.cloudflare.com,
 * modele @cf/black-forest-labs/flux-1-schnell. La reponse base64 JPEG est
 * decodee, controlee (signature, taille, dimensions), convertie en PNG par le
 * Chromium de l'image (hors ligne, JavaScript desactive), puis ecrite dans le
 * dossier de sortie sous <name>.png (defaut image.png).
 *
 * Routage (mode famille et mode app VS Code /share/opencode/images) :
 *   - quality "best" -> Muse Image 2 direct (sans consommer le quota Workers AI) ;
 *   - sinon Workers AI tant que le quota local du jour reste disponible ;
 *     quota local atteint ou reponse fournisseur HTTP 429 -> repli Muse Image 2 ;
 *   - aucune autre erreur Workers AI (reseau, HTTP 400, refus de contenu...)
 *     ne declenche de repli ;
 *   - Muse utilise la cle active de l'API OpenCode lue par
 *     `opencode auth export` (jamais affichee, jamais dans l'environnement ni
 *     argv).
 *
 * Quotas suivis dans /data/portal/image-quota.json : Workers AI 8/jour par
 * compte et 30/jour global en mode famille, 20/jour au total pour l'app VS
 * Code ; Muse 10/jour par compte et 40/jour global en mode famille, aucun
 * plafond quotidien en mode app VS Code (compteurs Muse incrementes a titre
 * d'information seulement).
 *
 * Erreurs sur stderr avec le prefixe [atelier-image], code 1. Aucun secret
 * n'est journalise.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const OPTIONS_PATH = '/data/options.json';
export const QUOTA_PATH = '/data/portal/image-quota.json';
export const DAILY_ACCOUNT_LIMIT = 8;
export const DAILY_GLOBAL_LIMIT = 30;
export const MAIN_DAILY_ACCOUNT_LIMIT = 20;
export const MAIN_DAILY_GLOBAL_LIMIT = 20;
export const MUSE_DAILY_ACCOUNT_LIMIT = 10;
export const MUSE_DAILY_GLOBAL_LIMIT = 40;
export const MAIN_IMAGES_DIR = '/share/opencode/images';
export const MAX_PROMPT_CHARS = 500;
const MAX_REQUEST_BYTES = 65536;
const DEADLINE_MS = 30000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_IMAGE_SIDE = 4096;
const PROVIDER_HOST = 'api.cloudflare.com';
const PROVIDER_MODEL = '@cf/black-forest-labs/flux-1-schnell';
export const MUSE_HOST = 'opencode.ai';
export const MUSE_PATH = '/inference/openai/v1/images/generations';
export const MUSE_MODEL = 'muse-image-2.0';
export const OPENCODE_BIN = '/data/bin/opencode';
const AUTH_TIMEOUT_MS = 10000;
const AUTH_MAX_BUFFER = 1024 * 1024;
const AUTH_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/data/bin';
const AUTH_HOME = '/data/home';

export class AtelierImageError extends Error {}

function fail(message) {
  throw new AtelierImageError(message);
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

export function validateImageRequest(req) {
  if (!isObject(req)) fail('demande : objet JSON attendu');
  if (!has(req, 'type')) fail('type : champ requis');
  if (typeof req.type !== 'string') fail('type : texte attendu');
  if (req.type !== 'image') fail('type : image attendu');
  checkKeys(req, ['type', 'prompt', 'name', 'quality'], 'image');
  if (typeof req.prompt !== 'string') fail('prompt : texte attendu');
  const promptChars = Array.from(req.prompt);
  if (promptChars.length < 1) fail('prompt : texte vide');
  if (promptChars.length > MAX_PROMPT_CHARS) {
    fail(`prompt : texte trop long (max ${MAX_PROMPT_CHARS} caracteres)`);
  }
  for (const ch of promptChars) {
    const cp = ch.codePointAt(0);
    if (cp < 32 || cp === 127 || (cp >= 128 && cp <= 159)) {
      fail('prompt : caracteres de controle interdits');
    }
  }
  if (has(req, 'name')) {
    if (typeof req.name !== 'string') fail('name : texte attendu');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(req.name)) {
      fail('name : forme invalide (1 a 40 caracteres [A-Za-z0-9_-], debut alphanumerique)');
    }
  }
  if (has(req, 'quality')) {
    if (typeof req.quality !== 'string') fail('quality : texte attendu');
    if (req.quality !== 'best') fail('quality : valeur invalide (seule valeur admise: best)');
  }
  return req;
}

async function loadRequest(file, expectedType = null) {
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
  } catch {
    fail('demande illisible');
  }
  let req;
  try {
    req = JSON.parse(raw);
  } catch {
    fail('demande JSON invalide');
  }
  validateImageRequest(req);
  if (expectedType !== null && req.type !== expectedType) {
    fail(`type attendu: ${expectedType}`);
  }
  return req;
}

export function extractImageConfig(rawOptions) {
  const options = isObject(rawOptions) ? rawOptions : {};
  const token = typeof options.atelier_image_token === 'string' ? options.atelier_image_token : '';
  const accountId = typeof options.atelier_image_account_id === 'string'
    ? options.atelier_image_account_id
    : '';
  if (!token.trim() || !accountId.trim()) {
    fail("génération d'images non configurée (atelier_image_token et atelier_image_account_id requis)");
  }
  if (!/^[0-9a-f]{32}$/i.test(accountId)) {
    fail('atelier_image_account_id invalide (32 caracteres hexadecimaux attendus)');
  }
  return { token, accountId };
}

export async function readImageOptions(optionsPath = OPTIONS_PATH) {
  let raw;
  try {
    raw = await fs.readFile(optionsPath, 'utf8');
  } catch {
    fail("génération d'images non configurée (options illisibles)");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("génération d'images non configurée (options invalides)");
  }
  return extractImageConfig(parsed);
}

export function utcDate(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function normalizeQuota(quota, date = utcDate()) {
  if (!isObject(quota) || quota.date !== date) {
    return { date, global: 0, accounts: {}, museGlobal: 0, museAccounts: {} };
  }
  const global = Number.isInteger(quota.global) && quota.global >= 0 ? quota.global : 0;
  const accounts = {};
  if (isObject(quota.accounts)) {
    for (const [account, count] of Object.entries(quota.accounts)) {
      if (typeof account === 'string' && Number.isInteger(count) && count >= 0) {
        accounts[account] = count;
      }
    }
  }
  // Champs Muse optionnels : un fichier existant sans ces champs reste lisible.
  const museGlobal = Number.isInteger(quota.museGlobal) && quota.museGlobal >= 0
    ? quota.museGlobal
    : 0;
  const museAccounts = {};
  if (isObject(quota.museAccounts)) {
    for (const [account, count] of Object.entries(quota.museAccounts)) {
      if (typeof account === 'string' && Number.isInteger(count) && count >= 0) {
        museAccounts[account] = count;
      }
    }
  }
  return { date, global, accounts, museGlobal, museAccounts };
}

export function globalLimitForOutDir(outDir) {
  return path.resolve(outDir) === MAIN_IMAGES_DIR ? MAIN_DAILY_GLOBAL_LIMIT : DAILY_GLOBAL_LIMIT;
}

export function accountLimitForOutDir(outDir) {
  return path.resolve(outDir) === MAIN_IMAGES_DIR ? MAIN_DAILY_ACCOUNT_LIMIT : DAILY_ACCOUNT_LIMIT;
}

export function museGlobalLimitForOutDir(outDir) {
  return path.resolve(outDir) === MAIN_IMAGES_DIR ? Infinity : MUSE_DAILY_GLOBAL_LIMIT;
}

export function museAccountLimitForOutDir(outDir) {
  return path.resolve(outDir) === MAIN_IMAGES_DIR ? Infinity : MUSE_DAILY_ACCOUNT_LIMIT;
}

export function hasWorkerQuota(quota, account, date = utcDate(), globalLimit = DAILY_GLOBAL_LIMIT, accountLimit = DAILY_ACCOUNT_LIMIT) {
  const state = normalizeQuota(quota, date);
  if (state.global >= globalLimit) return false;
  const used = Number.isInteger(state.accounts[account]) ? state.accounts[account] : 0;
  return used < accountLimit;
}

export function assertQuotaAvailable(quota, account, date = utcDate(), globalLimit = DAILY_GLOBAL_LIMIT, accountLimit = DAILY_ACCOUNT_LIMIT) {
  const state = normalizeQuota(quota, date);
  if (state.global >= globalLimit) {
    fail(`quota global d'images atteint (${globalLimit}/jour)`);
  }
  const used = Number.isInteger(state.accounts[account]) ? state.accounts[account] : 0;
  if (used >= accountLimit) {
    fail(`quota d'images atteint pour ce compte (${accountLimit}/jour)`);
  }
  return state;
}

export function assertMuseQuotaAvailable(quota, account, date = utcDate(), globalLimit = MUSE_DAILY_GLOBAL_LIMIT, accountLimit = MUSE_DAILY_ACCOUNT_LIMIT) {
  const state = normalizeQuota(quota, date);
  // Un plafond Infinity (mode app VS Code) ne refuse jamais.
  if (Number.isFinite(globalLimit) && state.museGlobal >= globalLimit) {
    fail(`quota quotidien d'images haute qualité atteint (${globalLimit}/jour au total)`);
  }
  const used = Number.isInteger(state.museAccounts[account]) ? state.museAccounts[account] : 0;
  if (Number.isFinite(accountLimit) && used >= accountLimit) {
    fail(`quota quotidien d'images haute qualité atteint (${accountLimit}/jour et par compte, réessayer demain)`);
  }
  return state;
}

export function incrementQuota(quota, account, date = utcDate()) {
  const state = normalizeQuota(quota, date);
  state.global += 1;
  state.accounts[account] = (Number.isInteger(state.accounts[account]) ? state.accounts[account] : 0) + 1;
  return state;
}

export function incrementMuseQuota(quota, account, date = utcDate()) {
  const state = normalizeQuota(quota, date);
  state.museGlobal = (Number.isInteger(state.museGlobal) ? state.museGlobal : 0) + 1;
  state.museAccounts[account] = (Number.isInteger(state.museAccounts[account])
    ? state.museAccounts[account]
    : 0) + 1;
  return state;
}

export async function readQuota(quotaPath = QUOTA_PATH) {
  let raw;
  try {
    raw = await fs.readFile(quotaPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    fail('quota images illisible');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail('quota images illisible');
  }
  if (!isObject(parsed)) fail('quota images illisible');
  return parsed;
}

export async function writeQuota(quota, quotaPath = QUOTA_PATH) {
  await fs.mkdir(path.dirname(quotaPath), { recursive: true, mode: 0o700 });
  const tmp = `${quotaPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(quota)}\n`, { flag: 'wx', mode: 0o600 });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, quotaPath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function postToProvider(config, prompt) {
  const body = Buffer.from(JSON.stringify({ prompt, steps: 4 }), 'utf8');
  const providerPath = `/client/v4/accounts/${config.accountId}/ai/run/${PROVIDER_MODEL}`;
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let req = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (err) {
        try {
          if (req) req.destroy();
        } catch {
          /* deja ferme */
        }
        reject(err);
      } else {
        resolve(value);
      }
    };
    req = https.request(
      {
        hostname: PROVIDER_HOST,
        port: 443,
        path: providerPath,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Content-Length': body.length,
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          if (settled) return;
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            res.destroy();
            finish(new AtelierImageError('reponse fournisseur trop volumineuse (max 4 Mio)'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          finish(null, { status, body: Buffer.concat(chunks, total).toString('utf8') });
        });
        res.on('error', (err) => {
          finish(new AtelierImageError(`lecture reponse fournisseur impossible: ${(err && err.message) || err}`));
        });
      },
    );
    timer = setTimeout(() => {
      finish(new AtelierImageError('delai fournisseur depasse (30 s)'));
    }, DEADLINE_MS);
    req.on('error', (err) => {
      finish(new AtelierImageError(`connexion fournisseur impossible: ${(err && err.message) || err}`));
    });
    req.end(body);
  });
}

async function callProvider(config, prompt) {
  const response = await postToProvider(config, prompt);
  if (response.status === 429) {
    const err = new AtelierImageError('quota fournisseur atteint (HTTP 429)');
    err.providerStatus = 429;
    throw err;
  }
  if (response.status === 402) {
    fail('paiement requis par le fournisseur (HTTP 402) : aucun repli payant');
  }
  if (response.status < 200 || response.status >= 300) {
    fail(`reponse fournisseur HTTP ${response.status}`);
  }
  let payload;
  try {
    payload = JSON.parse(response.body);
  } catch {
    fail('reponse fournisseur illisible');
  }
  if (!isObject(payload) || payload.success !== true) {
    fail('reponse fournisseur en echec');
  }
  const image = payload.result && typeof payload.result === 'object' ? payload.result.image : null;
  if (typeof image !== 'string' || image.length === 0) {
    fail('reponse fournisseur sans image');
  }
  return image;
}

function decodeJpegBase64(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('image absente dans la reponse');
  }
  const compact = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    fail('image base64 invalide');
  }
  if (Math.floor((compact.length * 3) / 4) > MAX_IMAGE_BYTES + 3) {
    fail(`image trop volumineuse (max ${MAX_IMAGE_BYTES} octets)`);
  }
  const buffer = Buffer.from(compact, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    fail(`image trop volumineuse (max ${MAX_IMAGE_BYTES} octets)`);
  }
  if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    fail('image JPEG invalide (signature attendue)');
  }
  return buffer;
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

function verifyPngBuffer(buffer, label = 'PNG converti') {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(signature)
      || buffer.toString('ascii', 12, 16) !== 'IHDR') {
    fail(`${label} invalide`);
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < 1 || height < 1) fail(`${label} invalide`);
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) {
    fail(`image trop grande (${width}x${height}, max ${MAX_IMAGE_SIDE} px par cote)`);
  }
  return { width, height };
}

async function convertJpegToPng(jpegBuffer, width, height) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch (err) {
    fail(`Chromium indisponible : ${(err && err.message) || err}`);
  }
  const isLinuxRoot = process.platform === 'linux'
    && typeof process.getuid === 'function'
    && process.getuid() === 0;
  const rootArgs = isLinuxRoot ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: rootArgs });
  } catch (err) {
    fail(`impossible de lancer Chromium : ${(err && err.message) || err}`);
  }
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      javaScriptEnabled: false,
    });
    try {
      await context.setOffline(true);
      await context.route('**/*', (route) => {
        const url = route.request().url();
        if (/^(data|blob):/i.test(url) || /^about:blank(?:[?#].*)?$/i.test(url)) {
          return route.continue();
        }
        return route.abort();
      });
      const page = await context.newPage();
      const dataUri = `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}img{display:block;width:${width}px;height:${height}px}</style></head><body><img src="${dataUri}"></body></html>`;
      await page.setContent(html, { waitUntil: 'load', timeout: 30000 });
      return await page.screenshot({ type: 'png' });
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

async function writePngExclusive(outDir, name, buffer) {
  const base = name;
  for (let index = 1; index <= 10000; index += 1) {
    const stem = index === 1 ? base : `${base}-${index}`;
    const candidate = path.join(outDir, `${stem}.png`);
    if (path.dirname(candidate) !== outDir) fail('chemin de sortie invalide');
    try {
      await fs.writeFile(candidate, buffer, { flag: 'wx', mode: 0o644 });
      await fs.chmod(candidate, 0o644);
      return candidate;
    } catch (err) {
      if (err && err.code === 'EEXIST') continue;
      await fs.rm(candidate, { force: true }).catch(() => {});
      throw err;
    }
  }
  fail('trop de collisions de nom de sortie');
  return null;
}

export function buildMuseRequest(key, prompt) {
  const body = Buffer.from(JSON.stringify({
    model: MUSE_MODEL,
    prompt,
    size: '1024x1024',
    output_format: 'png',
  }), 'utf8');
  return {
    hostname: MUSE_HOST,
    port: 443,
    path: MUSE_PATH,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Content-Length': body.length,
    },
    body,
  };
}

function postToMuse(key, prompt) {
  const spec = buildMuseRequest(key, prompt);
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let req = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (err) {
        try {
          if (req) req.destroy();
        } catch {
          /* deja ferme */
        }
        reject(err);
      } else {
        resolve(value);
      }
    };
    req = https.request(
      {
        hostname: spec.hostname,
        port: spec.port,
        path: spec.path,
        method: spec.method,
        headers: spec.headers,
      },
      (res) => {
        const status = res.statusCode || 0;
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          if (settled) return;
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            res.destroy();
            finish(new AtelierImageError('reponse fournisseur Muse trop volumineuse (max 4 Mio)'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          finish(null, { status, body: Buffer.concat(chunks, total).toString('utf8') });
        });
        res.on('error', (err) => {
          finish(new AtelierImageError(`lecture reponse fournisseur Muse impossible: ${(err && err.message) || err}`));
        });
      },
    );
    timer = setTimeout(() => {
      finish(new AtelierImageError('delai fournisseur Muse depasse (30 s)'));
    }, DEADLINE_MS);
    req.on('error', (err) => {
      finish(new AtelierImageError(`connexion fournisseur Muse impossible: ${(err && err.message) || err}`));
    });
    req.end(spec.body);
  });
}

async function callMuse(key, prompt, onPaid) {
  const response = await postToMuse(key, prompt);
  if (response.status === 402) {
    fail('paiement requis par le fournisseur Muse (HTTP 402)');
  }
  if (response.status === 429) {
    fail('quota fournisseur Muse atteint (HTTP 429)');
  }
  if (response.status < 200 || response.status >= 300) {
    fail(`reponse fournisseur Muse HTTP ${response.status}`);
  }
  // Statut 2xx = appel paye : le quota est compte avant tout parsing du corps.
  await onPaid();
  let payload;
  try {
    payload = JSON.parse(response.body);
  } catch {
    fail('reponse fournisseur Muse illisible');
  }
  return extractMuseImageBase64(payload);
}

export function extractMuseImageBase64(payload) {
  if (!isObject(payload)) fail('reponse fournisseur Muse illisible');
  const data = Array.isArray(payload.data) ? payload.data : null;
  const first = data && data.length > 0 ? data[0] : null;
  if (!isObject(first) || typeof first.b64_json !== 'string' || first.b64_json.trim().length === 0) {
    fail('reponse fournisseur Muse sans image');
  }
  return first.b64_json;
}

export function decodePngBase64(value, label = 'PNG Muse') {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('image absente dans la reponse');
  }
  const compact = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    fail('image base64 invalide');
  }
  if (Math.floor((compact.length * 3) / 4) > MAX_IMAGE_BYTES + 3) {
    fail(`image trop volumineuse (max ${MAX_IMAGE_BYTES} octets)`);
  }
  const buffer = Buffer.from(compact, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    fail(`image trop volumineuse (max ${MAX_IMAGE_BYTES} octets)`);
  }
  verifyPngBuffer(buffer, label);
  return buffer;
}

export function extractActiveOpencodeKey(authJson) {
  let parsed;
  try {
    parsed = JSON.parse(authJson);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  for (const entry of parsed) {
    if (!isObject(entry) || entry.active !== true) continue;
    if (entry.integrationID !== 'opencode' && entry.integrationID !== 'opencode-go') continue;
    const value = entry.value;
    if (!isObject(value) || value.type !== 'key') continue;
    const key = value.key;
    if (typeof key !== 'string' || !/^[A-Za-z0-9._-]+$/.test(key)) {
      fail('clé API OpenCode invalide (caractères inattendus) : refusée');
    }
    return key;
  }
  return null;
}

export function readOpencodeKey(spawnImpl = spawnSync) {
  let result;
  try {
    result = spawnImpl(OPENCODE_BIN, ['auth', 'export'], {
      env: { PATH: AUTH_PATH, HOME: AUTH_HOME },
      timeout: AUTH_TIMEOUT_MS,
      maxBuffer: AUTH_MAX_BUFFER,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
  if (!result || result.error || result.status !== 0 || typeof result.stdout !== 'string') {
    return null;
  }
  return extractActiveOpencodeKey(result.stdout);
}

export function requireMuseKey(spawnImpl = spawnSync) {
  const key = readOpencodeKey(spawnImpl);
  if (!key) {
    fail("clé API OpenCode introuvable (opencode auth export) : génération d'image haute qualité indisponible");
  }
  return key;
}

export function shouldFallbackToMuse(err) {
  return err instanceof AtelierImageError && err.providerStatus === 429;
}

export function planRoute({ request, outDir, account, quota, date = utcDate() }) {
  const quality = has(request, 'quality') ? request.quality : null;
  if (quality === 'best') return 'muse';
  const globalLimit = globalLimitForOutDir(outDir);
  const accountLimit = accountLimitForOutDir(outDir);
  return hasWorkerQuota(quota, account, date, globalLimit, accountLimit) ? 'workers' : 'muse';
}

async function generateWorkers(req, outDir, account, quota, today) {
  const config = await readImageOptions();
  const globalLimit = globalLimitForOutDir(outDir);
  const accountLimit = accountLimitForOutDir(outDir);
  assertQuotaAvailable(quota, account, today, globalLimit, accountLimit);
  const imageBase64 = await callProvider(config, req.prompt);
  const jpeg = decodeJpegBase64(imageBase64);
  const dimensions = readJpegDimensions(jpeg);
  if (!dimensions) fail('image JPEG invalide (dimensions illisibles)');
  if (dimensions.width > MAX_IMAGE_SIDE || dimensions.height > MAX_IMAGE_SIDE) {
    fail(`image trop grande (${dimensions.width}x${dimensions.height}, max ${MAX_IMAGE_SIDE} px par cote)`);
  }
  const png = await convertJpegToPng(jpeg, dimensions.width, dimensions.height);
  verifyPngBuffer(png);
  let outPath = null;
  try {
    outPath = await writePngExclusive(outDir, req.name || 'image', png);
    const updated = incrementQuota(quota, account, today);
    await writeQuota(updated);
    process.stdout.write(`${outPath}\n`);
  } catch (err) {
    if (outPath) await fs.rm(outPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function generateMuse(req, outDir, account, quota, today) {
  assertMuseQuotaAvailable(
    quota,
    account,
    today,
    museGlobalLimitForOutDir(outDir),
    museAccountLimitForOutDir(outDir),
  );
  const key = requireMuseKey();
  // Appel fournisseur paye des le statut 2xx : onPaid compte et persiste le
  // quota Muse avant le parsing du corps, le decodage et l'ecriture locale.
  // Un echec de writeQuota propage l'erreur (aucune image ecrite) ; un 2xx
  // inexploitable ou un PNG/ecriture en echec garde le quota compte.
  const imageBase64 = await callMuse(key, req.prompt, async () => {
    const updated = incrementMuseQuota(quota, account, today);
    await writeQuota(updated);
  });
  const png = decodePngBase64(imageBase64, 'PNG Muse');
  let outPath = null;
  try {
    outPath = await writePngExclusive(outDir, req.name || 'image', png);
    process.stdout.write(`${outPath}\n`);
  } catch (err) {
    if (outPath) await fs.rm(outPath, { force: true }).catch(() => {});
    throw err;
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

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--validate') {
    if (argv.length !== 2) fail('usage: atelier-image.mjs --validate <demande.json>');
    await loadRequest(argv[1], null);
    return;
  }
  if (argv.length !== 2) fail('usage: atelier-image.mjs <demande.json> <type>');
  const [jsonPath, expectedType] = argv;
  if (expectedType !== 'image') fail(`type invalide: ${expectedType}`);
  const req = await loadRequest(jsonPath, expectedType);
  const outDir = await resolveOutDir(jsonPath);
  const account = path.basename(outDir);
  const today = utcDate();
  const quota = await readQuota();
  const route = planRoute({ request: req, outDir, account, quota, date: today });
  if (route === 'muse') {
    if (!(has(req, 'quality') && req.quality === 'best')) {
      // Repli sur quota : Workers AI doit etre configure ; l'echec de
      // configuration arrive avant le repli (seul quality "best" s'en passe).
      await readImageOptions();
    }
    await generateMuse(req, outDir, account, quota, today);
    return;
  }
  try {
    await generateWorkers(req, outDir, account, quota, today);
  } catch (err) {
    if (!shouldFallbackToMuse(err)) throw err;
    await generateMuse(req, outDir, account, quota, today);
  }
}

const isDirectRun = Boolean(process.argv[1])
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main().catch((err) => {
    const message = err instanceof AtelierImageError ? err.message : ((err && err.message) || String(err));
    console.error(`[atelier-image] erreur: ${message}`);
    process.exit(1);
  });
}
