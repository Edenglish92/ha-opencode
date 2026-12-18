#!/usr/bin/env node
/**
 * playwright-capture.mjs — rendus visuels locaux (ADR-0047).
 *
 * Appelé uniquement par /etc/playwright-capture.sh, après validation des
 * arguments et du fichier (realpath confiné au workspace). Sous-commandes :
 *
 *   node playwright-capture.mjs page --root <racine> <fichier> [--viewport <WxH>] [--full-page] [--wait-ms <n>]
 *   node playwright-capture.mjs pdf --root <racine> <fichier> [--pages <spec>] [--dpi <n>]
 *   node playwright-capture.mjs office --root <racine> <fichier> [--pages <spec>] [--dpi <n>]
 *
 * `--root` est la racine canonique du workspace (passée par le wrapper) : les
 * fichiers d'entrée et toute requête `file:` du rendu Chromium doivent rester
 * dessous ; les autres schémas (`data:`, `blob:`, `about:blank`) sont admis, le
 * reste (http, https, ws, wss, file hors racine) est bloqué au niveau du
 * contexte (pages et popups).
 *
 * Sortie : <racine>/captures/ (validé par le wrapper). Les chemins PNG produits
 * sont écrits sur stdout, un par ligne ; les erreurs sur stderr avec un code de
 * sortie 1.
 *
 * Dépendances : Node >= 18 (ESM), Chromium/Playwright pour `page` (module
 * résolu depuis /node_modules de l'image), poppler-utils (pdfinfo, pdftoppm)
 * pour `pdf` et `office`, LibreOffice Impress (soffice) pour `office`.
 */
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const MAX_PAGES = 20;
const MIN_DPI = 72;
const MAX_DPI = 300;
const DEFAULT_DPI = 110;
const MIN_SIDE = 200;
const MAX_SIDE = 4096;
const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const MAX_WAIT_MS = 15000;
const DEFAULT_ROOT = '/share/opencode';
const PAGE_EXTS = ['.html', '.htm', '.svg', '.png', '.jpg', '.jpeg', '.webp'];
const PDF_EXTS = ['.pdf'];
const OFFICE_EXTS = ['.pptx', '.odp'];
const SOFFICE_TIMEOUT_MS = 180000;

class CaptureError extends Error {}

function fail(message) {
  throw new CaptureError(message);
}

function usage() {
  return [
    'usage: playwright-capture.mjs page --root <racine> <fichier> [--viewport <WxH>] [--full-page] [--wait-ms <n>]',
    '       playwright-capture.mjs pdf --root <racine> <fichier> [--pages <spec>] [--dpi <n>]',
    '       playwright-capture.mjs office --root <racine> <fichier> [--pages <spec>] [--dpi <n>]',
  ].join('\n');
}

function requireInt(value, label, min, max) {
  if (!/^[0-9]{1,5}$/.test(value)) fail(`${label} : valeur numerique invalide`);
  const n = Number.parseInt(value, 10);
  if (n < min || n > max) fail(`${label} : hors bornes (${min}-${max})`);
  return n;
}

function parseViewport(value) {
  const m = /^([0-9]{1,4})x([0-9]{1,4})$/.exec(value);
  if (!m) fail('--viewport : format attendu <largeur>x<hauteur> (ex. 1280x800)');
  const width = requireInt(m[1], '--viewport largeur', MIN_SIDE, MAX_SIDE);
  const height = requireInt(m[2], '--viewport hauteur', MIN_SIDE, MAX_SIDE);
  return { width, height };
}

function parseSpecExpanded(spec) {
  if (!/^[0-9]+(-[0-9]+)?(,[0-9]+(-[0-9]+)?)*$/.test(spec)) {
    fail('--pages : specification invalide (ex. 1, 1-3, 2,4-5)');
  }
  if (spec.length > 200) fail('--pages : specification trop longue');
  const pages = [];
  const seen = new Set();
  const addPage = (p) => {
    if (seen.has(p)) fail(`--pages : page ${p} en double`);
    seen.add(p);
    pages.push(p);
    if (pages.length > MAX_PAGES) fail(`--pages : ${MAX_PAGES} pages maximum`);
  };
  for (const part of spec.split(',')) {
    if (part.includes('-')) {
      const [aRaw, bRaw] = part.split('-');
      const a = Number.parseInt(aRaw, 10);
      const b = Number.parseInt(bRaw, 10);
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < a || b > 10000) {
        fail('--pages : plage invalide');
      }
      for (let p = a; p <= b; p += 1) addPage(p);
    } else {
      const p = Number.parseInt(part, 10);
      if (!Number.isSafeInteger(p) || p < 1) fail('--pages : page invalide');
      addPage(p);
    }
  }
  return pages;
}

function extractRoot(argv) {
  let root = DEFAULT_ROOT;
  let rootSeen = false;
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      if (rootSeen) fail('--root en double');
      if (i + 1 >= argv.length) fail('--root : valeur manquante');
      root = argv[i + 1];
      rootSeen = true;
      i += 1;
    } else if (arg.startsWith('--root=')) {
      if (rootSeen) fail('--root en double');
      root = arg.slice('--root='.length);
      rootSeen = true;
    } else {
      rest.push(arg);
    }
  }
  return { root, rest };
}

async function resolveRoot(root) {
  const abs = path.resolve(root);
  let real;
  try {
    real = await fs.realpath(abs);
  } catch {
    fail(`racine introuvable : ${abs}`);
  }
  let st;
  try {
    st = await fs.stat(real);
  } catch {
    fail(`racine introuvable : ${abs}`);
  }
  if (!st.isDirectory()) fail(`la racine n'est pas un dossier : ${real}`);
  return real;
}

function isUnderRoot(realPath, rootReal) {
  return realPath === rootReal || realPath.startsWith(rootReal + path.sep);
}

function hasGitSegment(realPath, rootReal) {
  const rel = path.relative(rootReal, realPath);
  return rel.split(path.sep).includes('.git');
}

async function assertLocalFile(file, allowedExts, label, rootReal) {
  let real;
  try {
    real = await fs.realpath(path.resolve(file));
  } catch {
    fail(`${label} introuvable : ${file}`);
  }
  let st;
  try {
    st = await fs.stat(real);
  } catch {
    fail(`${label} introuvable : ${file}`);
  }
  if (!st.isFile()) fail(`${label} n'est pas un fichier regulier : ${real}`);
  if (!isUnderRoot(real, rootReal) || real === rootReal) {
    fail(`${label} hors de la racine : ${real}`);
  }
  if (hasGitSegment(real, rootReal)) fail(`${label} interdit (.git) : ${real}`);
  const ext = path.extname(real).toLowerCase();
  if (!allowedExts.includes(ext)) {
    fail(`extension non supportee pour ${label} : ${ext || '(aucune)'} (attendu: ${allowedExts.join(', ')})`);
  }
  return real;
}

function safeBase(file) {
  const raw = path.basename(file, path.extname(file));
  const cleaned = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'capture';
}

function outputStem(realPath) {
  const hash = createHash('sha256').update(realPath).digest('hex').slice(0, 8);
  return `${safeBase(realPath)}-${hash}`;
}

function capturesDirFor(rootReal) {
  return path.join(rootReal, 'captures');
}

function describeSpawnError(tool, err, packageHint) {
  if (err && err.code === 'ENOENT') {
    return `${tool} introuvable (${packageHint}) : image sans le binaire ?`;
  }
  if (err && err.code === 'ETIMEDOUT') {
    return `${tool} a depasse le temps imparti`;
  }
  return `${tool} n'a pas pu etre lance : ${(err && err.message) || err}`;
}

function parseDocArgs(argv, cmd) {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log(usage());
    process.exit(0);
  }
  const { root, rest } = extractRoot(argv);
  let file = null;
  let pages = null;
  let dpi = DEFAULT_DPI;
  let pagesSeen = false;
  let dpiSeen = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--pages') {
      if (pagesSeen) fail('--pages en double');
      if (i + 1 >= rest.length) fail('--pages : valeur manquante');
      pages = parseSpecExpanded(rest[i + 1]);
      pagesSeen = true;
      i += 1;
    } else if (arg.startsWith('--pages=')) {
      if (pagesSeen) fail('--pages en double');
      pages = parseSpecExpanded(arg.slice('--pages='.length));
      pagesSeen = true;
    } else if (arg === '--dpi') {
      if (dpiSeen) fail('--dpi en double');
      if (i + 1 >= rest.length) fail('--dpi : valeur manquante');
      dpi = requireInt(rest[i + 1], '--dpi', MIN_DPI, MAX_DPI);
      dpiSeen = true;
      i += 1;
    } else if (arg.startsWith('--dpi=')) {
      if (dpiSeen) fail('--dpi en double');
      dpi = requireInt(arg.slice('--dpi='.length), '--dpi', MIN_DPI, MAX_DPI);
      dpiSeen = true;
    } else if (arg.startsWith('-')) {
      fail(`option inconnue: ${arg} (voir --help)`);
    } else if (file === null) {
      file = path.resolve(arg);
    } else {
      fail('un seul fichier attendu');
    }
  }
  if (file === null) fail(`fichier manquant: ${cmd} <fichier> ...`);
  return { root, file, pages, dpi };
}

function parsePageArgs(argv) {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log(usage());
    process.exit(0);
  }
  const { root, rest } = extractRoot(argv);
  let file = null;
  let viewport = DEFAULT_VIEWPORT;
  let viewportSeen = false;
  let fullPage = false;
  let fullSeen = false;
  let waitMs = 0;
  let waitSeen = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--viewport') {
      if (viewportSeen) fail('--viewport en double');
      if (i + 1 >= rest.length) fail('--viewport : valeur manquante');
      viewport = parseViewport(rest[i + 1]);
      viewportSeen = true;
      i += 1;
    } else if (arg.startsWith('--viewport=')) {
      if (viewportSeen) fail('--viewport en double');
      viewport = parseViewport(arg.slice('--viewport='.length));
      viewportSeen = true;
    } else if (arg === '--full-page') {
      if (fullSeen) fail('--full-page en double');
      fullPage = true;
      fullSeen = true;
    } else if (arg === '--wait-ms') {
      if (waitSeen) fail('--wait-ms en double');
      if (i + 1 >= rest.length) fail('--wait-ms : valeur manquante');
      waitMs = requireInt(rest[i + 1], '--wait-ms', 0, MAX_WAIT_MS);
      waitSeen = true;
      i += 1;
    } else if (arg.startsWith('--wait-ms=')) {
      if (waitSeen) fail('--wait-ms en double');
      waitMs = requireInt(arg.slice('--wait-ms='.length), '--wait-ms', 0, MAX_WAIT_MS);
      waitSeen = true;
    } else if (arg.startsWith('-')) {
      fail(`option inconnue: ${arg} (voir --help)`);
    } else if (file === null) {
      file = path.resolve(arg);
    } else {
      fail('un seul fichier attendu');
    }
  }
  if (file === null) fail('fichier manquant: page <fichier> ...');
  return { root, file, viewport, fullPage, waitMs };
}

/**
 * Installe sur le CONTEXTE le filtrage réseau : toute page du contexte,
 * popups comprises, passe par ce routeur.
 *  - data:, blob:, about:blank/about:srcdoc : admis (pas de réseau) ;
 *  - file: : admis seulement si le chemin réel (symlinks résolus) reste sous
 *    rootReal et hors d'un segment .git ;
 *  - tout le reste (http, https, ws, wss, ftp, file hors racine, etc.) : abort.
 * Les WebSockets sont coupés via context.routeWebSocket quand l'API existe.
 */
export async function installLocalOnlyRoutes(context, rootReal) {
  const root = path.resolve(rootReal);
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (/^(data|blob):/i.test(url)) return route.continue();
    if (/^about:(blank|srcdoc)$/i.test(url)) return route.continue();
    if (!/^file:/i.test(url)) return route.abort();
    let localPath;
    try {
      localPath = fileURLToPath(url);
    } catch {
      return route.abort();
    }
    let resolved;
    try {
      resolved = await fs.realpath(path.resolve(localPath));
    } catch {
      return route.abort();
    }
    if (!isUnderRoot(resolved, root) || resolved === root) return route.abort();
    if (hasGitSegment(resolved, root)) return route.abort();
    return route.continue();
  });
  if (typeof context.routeWebSocket === 'function') {
    await context.routeWebSocket('**/*', (ws) =>
      ws.close({ code: 1008, reason: 'reseau interdit' }).catch(() => {}),
    );
  }
}

async function renderPage(args) {
  const { file, viewport, fullPage, waitMs } = args;
  const rootReal = await resolveRoot(args.root);
  const real = await assertLocalFile(file, PAGE_EXTS, 'page', rootReal);
  const outDir = capturesDirFor(rootReal);
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch (err) {
    fail("module npm 'playwright' introuvable ou illisible : " + ((err && err.message) || err));
  }
  await fs.mkdir(outDir, { recursive: true });
  const isLinuxRoot = process.platform === 'linux'
    && typeof process.getuid === 'function'
    && process.getuid() === 0;
  const rootArgs = isLinuxRoot ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: rootArgs });
  } catch (err) {
    fail('impossible de lancer Chromium (playwright) : ' + ((err && err.message) || err));
  }
  try {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    try {
      await installLocalOnlyRoutes(context, rootReal);
      const page = await context.newPage();
      const fileUrl = pathToFileURL(real).href;
      try {
        await page.goto(fileUrl, { waitUntil: 'load', timeout: 30000 });
      } catch (err) {
        fail(`chargement impossible : ${real} (${(err && err.message) || err})`);
      }
      await page
        .evaluate(async () => {
          if (document.fonts && document.fonts.ready) {
            await document.fonts.ready;
          }
        })
        .catch(() => {});
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      const outPath = path.join(
        outDir,
        `${outputStem(real)}-${viewport.width}x${viewport.height}${fullPage ? '-full' : ''}.png`,
      );
      try {
        await page.screenshot({ path: outPath, fullPage, type: 'png' });
      } catch (err) {
        fail(`capture impossible : ${(err && err.message) || err}`);
      }
      console.log(outPath);
      return [outPath];
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

function pdfPageCount(pdfPath) {
  const res = spawnSync('pdfinfo', [pdfPath], {
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (res.error) {
    fail(describeSpawnError('pdfinfo', res.error, 'paquet poppler-utils'));
  }
  if (res.status !== 0) {
    const detail = ((res.stderr || '') + (res.stdout || '')).trim().split('\n')[0] || `code ${res.status}`;
    fail(`pdfinfo a echoue : ${detail}`);
  }
  const m = /^Pages:\s+([0-9]+)\s*$/im.exec(res.stdout || '');
  if (!m) fail('pdfinfo : nombre de pages introuvable');
  return Number.parseInt(m[1], 10);
}

async function renderPdfPages(pdfPath, { pages, dpi, baseName, outDir }) {
  const total = pdfPageCount(pdfPath);
  if (total < 1) fail('le PDF ne contient aucune page');
  let selected;
  if (pages === null) {
    const last = Math.min(total, MAX_PAGES);
    if (total > MAX_PAGES) {
      console.error(
        `[playwright-capture] info: ${total} pages, rendu des ${MAX_PAGES} premieres (utiliser --pages pour choisir)`,
      );
    }
    selected = [];
    for (let p = 1; p <= last; p += 1) selected.push(p);
  } else {
    for (const p of pages) {
      if (p > total) fail(`--pages : page ${p} au-dela du document (${total} pages)`);
    }
    selected = pages;
  }
  await fs.mkdir(outDir, { recursive: true });
  const produced = [];
  for (const p of selected) {
    const outPath = path.join(outDir, `${baseName}-p${p}.png`);
    const prefix = outPath.slice(0, -'.png'.length);
    const res = spawnSync(
      'pdftoppm',
      ['-r', String(dpi), '-png', '-f', String(p), '-l', String(p), '-singlefile', pdfPath, prefix],
      { encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
    );
    if (res.error) {
      fail(describeSpawnError('pdftoppm', res.error, 'paquet poppler-utils'));
    }
    if (res.status !== 0) {
      const detail = ((res.stderr || '') + (res.stdout || '')).trim().split('\n')[0] || `code ${res.status}`;
      fail(`pdftoppm a echoue pour la page ${p} : ${detail}`);
    }
    let st;
    try {
      st = await fs.stat(outPath);
    } catch {
      fail(`pdftoppm n'a produit aucune image pour la page ${p}`);
    }
    if (!st.isFile() || st.size === 0) fail(`image vide pour la page ${p}`);
    produced.push(outPath);
    console.log(outPath);
  }
  return produced;
}

async function renderPdf(args) {
  const { file, pages, dpi } = args;
  const rootReal = await resolveRoot(args.root);
  const real = await assertLocalFile(file, PDF_EXTS, 'pdf', rootReal);
  return renderPdfPages(real, {
    pages,
    dpi,
    baseName: outputStem(real),
    outDir: capturesDirFor(rootReal),
  });
}

async function renderOffice(args) {
  const { file, pages, dpi } = args;
  const rootReal = await resolveRoot(args.root);
  const real = await assertLocalFile(file, OFFICE_EXTS, 'office', rootReal);
  const outDir = capturesDirFor(rootReal);
  const baseName = outputStem(real);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'playwright-office-'));
  try {
    const input = path.join(tmpDir, path.basename(real));
    await fs.copyFile(real, input);
    const profileDir = path.join(tmpDir, 'profile');
    const outTmp = path.join(tmpDir, 'out');
    await fs.mkdir(profileDir, { recursive: true });
    await fs.mkdir(outTmp, { recursive: true });
    const profileUrl = pathToFileURL(profileDir).href;
    const res = spawnSync(
      'soffice',
      [
        '--headless',
        '--norestore',
        '--nologo',
        '--nodefault',
        '--nolockcheck',
        `-env:UserInstallation=${profileUrl}`,
        '--convert-to',
        'pdf',
        '--outdir',
        outTmp,
        input,
      ],
      {
        encoding: 'utf8',
        timeout: SOFFICE_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        killSignal: 'SIGKILL',
        env: { ...process.env, HOME: tmpDir },
      },
    );
    if (res.error) {
      fail(describeSpawnError('soffice', res.error, 'paquet libreoffice-impress'));
    }
    if (res.status !== 0) {
      const detail = ((res.stderr || '') + (res.stdout || '')).trim().split('\n')[0] || `code ${res.status}`;
      fail(`soffice a echoue : ${detail}`);
    }
    const expected = path.join(outTmp, `${path.basename(real, path.extname(real))}.pdf`);
    let pdfPath = expected;
    let expectedStat = null;
    try {
      expectedStat = await fs.stat(pdfPath);
    } catch {
      expectedStat = null;
    }
    if (!expectedStat || !expectedStat.isFile()) {
      const entries = await fs.readdir(outTmp);
      const pdf = entries.find((e) => e.toLowerCase().endsWith('.pdf'));
      if (!pdf) {
        const detail = ((res.stderr || '') + (res.stdout || '')).trim().slice(0, 300);
        fail(`LibreOffice n'a produit aucun PDF${detail ? ` : ${detail}` : ''}`);
      }
      pdfPath = path.join(outTmp, pdf);
    }
    return await renderPdfPages(pdfPath, { pages, dpi, baseName, outDir });
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true, maxRetries: 2 });
    } catch (err) {
      console.error(
        `[playwright-capture] avertissement: nettoyage impossible de ${tmpDir} : ${(err && err.message) || err}`,
      );
    }
    if (existsSync(tmpDir)) {
      console.error(`[playwright-capture] avertissement: repertoire temporaire restant : ${tmpDir}`);
    }
  }
}

export async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help') {
    console.log(usage());
    return;
  }
  const rest = argv.slice(1);
  let produced;
  if (cmd === 'page') {
    produced = await renderPage(parsePageArgs(rest));
  } else if (cmd === 'pdf') {
    produced = await renderPdf(parseDocArgs(rest, 'pdf'));
  } else if (cmd === 'office') {
    produced = await renderOffice(parseDocArgs(rest, 'office'));
  } else {
    fail(`sous-commande inconnue: ${cmd}`);
  }
  if (!produced || produced.length === 0) {
    fail('aucune image produite');
  }
}

const isDirectRun = Boolean(process.argv[1])
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main().catch((err) => {
    const message = err instanceof CaptureError ? err.message : ((err && err.message) || String(err));
    console.error(`[playwright-capture] erreur: ${message}`);
    process.exit(1);
  });
}
