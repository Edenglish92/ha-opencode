#!/usr/bin/env node
/**
 * atelier-create.mjs — creation locale de fichiers pour l'atelier familial.
 *
 * Appele uniquement par /etc/atelier-create.sh, avec quatre arguments fixes :
 *   node /etc/atelier-create.mjs <demande.json> <type> <dossier> <nom>
 *
 * La demande a deja ete validee par le wrapper et deplacee dans le dossier de
 * session ; ce script la revalide, puis produit :
 *   - pptx  : une presentation PowerPoint (PptxGenJS, /node_modules) ;
 *   - chart : un graphe SVG inline (bar/line/pie) rendu en PNG par Chromium ;
 *   - image : SVG ecrit tel quel, ou rendu PNG par Chromium ;
 *   - html  : contenu ecrit tel quel en .html.
 *
 * Aucun acces reseau : le contexte Playwright n'autorise que data:, blob: et
 * about:blank, les WebSockets sont fermees, et tout le reste est refuse.
 * Aucun acces hors du dossier de sortie passe par le wrapper. Les chemins
 * absolus produits sont ecrits sur stdout, un par ligne ; les erreurs sur
 * stderr avec un code de sortie 1.
 */
import { pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';

const TYPES = ['pptx', 'chart', 'image', 'html'];
const MAX_TEXT_CHARS = 300;
const MAX_SVG_BYTES = 131072;
const MAX_HTML_BYTES = 262144;
const MAX_REQUEST_BYTES = 2097152;
const MAX_NUMBER_ABS = 1e12;
const MIN_SIDE = 200;
const MAX_SIDE = 2048;
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const CHART_WIDTH = 1280;
const CHART_HEIGHT = 800;
const PALETTE = [
  '#2563eb',
  '#dc2626',
  '#16a34a',
  '#d97706',
  '#7c3aed',
  '#0891b2',
  '#db2777',
  '#65a30d',
];

class AtelierError extends Error {}

function fail(message) {
  throw new AtelierError(message);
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

function checkString(value, label, maxChars) {
  if (typeof value !== 'string') fail(`${label} : texte attendu`);
  if (Array.from(value).length > maxChars) {
    fail(`${label} : texte trop long (max ${maxChars} caracteres)`);
  }
  return value;
}

function checkBytes(value, label, maxBytes) {
  if (typeof value !== 'string') fail(`${label} : texte attendu`);
  if (Buffer.byteLength(value, 'utf8') > maxBytes) {
    fail(`${label} : trop volumineux (max ${maxBytes} octets)`);
  }
  return value;
}

function checkNumber(value, label) {
  if (typeof value !== 'number') fail(`${label} : nombre attendu`);
  if (!Number.isFinite(value)) fail(`${label} : nombre fini attendu`);
  if (Math.abs(value) > MAX_NUMBER_ABS) fail(`${label} : nombre hors bornes (|v| <= 1e12)`);
  return value;
}

function checkInt(value, label, min, max) {
  if (typeof value !== 'number') fail(`${label} : nombre entier attendu`);
  if (!Number.isFinite(value)) fail(`${label} : nombre fini attendu`);
  if (!Number.isInteger(value)) fail(`${label} : nombre entier attendu`);
  if (Math.abs(value) > MAX_NUMBER_ABS) fail(`${label} : nombre hors bornes (|v| <= 1e12)`);
  if (value < min || value > max) fail(`${label} : hors bornes (${min}-${max})`);
  return value;
}

function checkName(req) {
  if (!has(req, 'name')) return '';
  const { name } = req;
  if (typeof name !== 'string') fail('name : texte attendu');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name)) {
    fail('name : forme invalide (1 a 40 caracteres [A-Za-z0-9_-], debut alphanumerique)');
  }
  return name;
}

function validatePptx(req) {
  checkKeys(req, ['type', 'name', 'title', 'subtitle', 'slides'], 'pptx');
  checkString(req.title, 'title', MAX_TEXT_CHARS);
  if (has(req, 'subtitle')) checkString(req.subtitle, 'subtitle', MAX_TEXT_CHARS);
  if (!Array.isArray(req.slides)) fail('slides : liste attendue');
  if (req.slides.length < 1 || req.slides.length > 20) {
    fail('slides : 1 a 20 diapositives attendues');
  }
  req.slides.forEach((slide, index) => {
    const label = `slides[${index}]`;
    checkKeys(slide, ['title', 'bullets', 'notes'], label);
    if (has(slide, 'title')) checkString(slide.title, 'slide.title', MAX_TEXT_CHARS);
    if (has(slide, 'notes')) checkString(slide.notes, 'slide.notes', MAX_TEXT_CHARS);
    if (!Array.isArray(slide.bullets)) fail('slide.bullets : liste attendue');
    if (slide.bullets.length > 12) fail('slide.bullets : 12 puces maximum');
    slide.bullets.forEach((bullet) => checkString(bullet, 'slide.bullets', MAX_TEXT_CHARS));
  });
}

function validateChart(req) {
  checkKeys(req, ['type', 'name', 'chart', 'title', 'labels', 'datasets'], 'chart');
  if (has(req, 'title')) checkString(req.title, 'title', MAX_TEXT_CHARS);
  if (typeof req.chart !== 'string' || !['bar', 'line', 'pie'].includes(req.chart)) {
    fail('chart : bar, line ou pie attendu');
  }
  if (!Array.isArray(req.labels)) fail('labels : liste attendue');
  if (req.labels.length < 1 || req.labels.length > 50) {
    fail('labels : 1 a 50 etiquettes attendues');
  }
  req.labels.forEach((label) => checkString(label, 'labels', MAX_TEXT_CHARS));
  if (!Array.isArray(req.datasets)) fail('datasets : liste attendue');
  if (req.datasets.length < 1 || req.datasets.length > 3) {
    fail('datasets : 1 a 3 series attendues');
  }
  if (req.chart === 'pie' && req.datasets.length !== 1) {
    fail('datasets : le graphe pie exige exactement 1 serie');
  }
  req.datasets.forEach((dataset, index) => {
    checkKeys(dataset, ['label', 'values'], `datasets[${index}]`);
    if (has(dataset, 'label')) checkString(dataset.label, 'dataset.label', MAX_TEXT_CHARS);
    if (!Array.isArray(dataset.values)) fail('dataset.values : liste attendue');
    if (dataset.values.length !== req.labels.length) {
      fail('dataset.values : longueur differente de labels');
    }
    dataset.values.forEach((value) => checkNumber(value, 'dataset.values'));
  });
}

function validateImage(req) {
  checkKeys(req, ['type', 'name', 'format', 'svg', 'width', 'height'], 'image');
  if (has(req, 'format')) {
    if (typeof req.format !== 'string' || !['png', 'svg'].includes(req.format)) {
      fail('format : png ou svg attendu');
    }
  }
  checkBytes(req.svg, 'svg', MAX_SVG_BYTES);
  if (has(req, 'width')) checkInt(req.width, 'width', MIN_SIDE, MAX_SIDE);
  if (has(req, 'height')) checkInt(req.height, 'height', MIN_SIDE, MAX_SIDE);
}

function validateHtml(req) {
  checkKeys(req, ['type', 'name', 'content'], 'html');
  checkBytes(req.content, 'content', MAX_HTML_BYTES);
}

function validateRequest(req) {
  if (!isObject(req)) fail('demande : objet JSON attendu');
  if (!has(req, 'type')) fail('type : champ requis');
  if (typeof req.type !== 'string') fail('type : texte attendu');
  if (!TYPES.includes(req.type)) fail(`type inconnu: ${req.type}`);
  checkName(req);
  if (req.type === 'pptx') validatePptx(req);
  else if (req.type === 'chart') validateChart(req);
  else if (req.type === 'image') validateImage(req);
  else validateHtml(req);
}

async function resolveOutDir(arg) {
  if (!path.isAbsolute(arg)) fail('dossier de sortie invalide');
  let real;
  try {
    real = await fs.realpath(arg);
  } catch {
    fail(`dossier de sortie introuvable: ${arg}`);
  }
  let st;
  try {
    st = await fs.stat(real);
  } catch {
    fail(`dossier de sortie introuvable: ${arg}`);
  }
  if (!st.isDirectory()) fail(`dossier de sortie invalide: ${real}`);
  return real;
}

async function loadRequest(file, expectedType = null, outDir = null) {
  let lst;
  try {
    lst = await fs.lstat(file);
  } catch {
    fail(`demande introuvable: ${file}`);
  }
  if (!lst.isFile() || lst.isSymbolicLink()) {
    fail('demande invalide (fichier regulier attendu)');
  }
  if (lst.size > MAX_REQUEST_BYTES) fail('demande trop volumineuse');
  let real;
  try {
    real = await fs.realpath(file);
  } catch {
    fail(`demande introuvable: ${file}`);
  }
  if (outDir !== null && path.dirname(real) !== outDir) fail('demande hors du dossier de sortie');
  let raw;
  try {
    raw = await fs.readFile(real, 'utf8');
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

async function uniqueOutputPath(outDir, base, ext) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(base)) fail('nom invalide');
  let index = 1;
  for (;;) {
    const suffix = index === 1 ? base : `${base}-${index}`;
    const candidate = path.join(outDir, `${suffix}${ext}`);
    if (path.dirname(candidate) !== outDir) fail('chemin de sortie invalide');
    try {
      await fs.lstat(candidate);
    } catch (err) {
      if (err && err.code === 'ENOENT') return candidate;
      throw err;
    }
    index += 1;
    if (index > 10000) fail('trop de collisions de nom de sortie');
  }
}

async function verifyOutput(outPath, label) {
  let st;
  try {
    st = await fs.stat(outPath);
  } catch {
    fail(`${label} : fichier non produit: ${outPath}`);
  }
  if (!st.isFile() || st.size === 0) fail(`${label} : fichier vide: ${outPath}`);
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmtNum(value) {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(2)));
}

function truncateLabel(value, maxChars) {
  const chars = Array.from(value);
  if (chars.length <= maxChars) return value;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function documentHtml(body) {
  const csp = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; font-src 'none'; media-src 'none'; object-src 'none'";
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #ffffff; }
svg { display: block; width: 100%; height: 100%; }
</style>
</head>
<body>${body}</body>
</html>`;
}

function buildAxesChart(req, box) {
  const { left, top, plotW, plotH, font } = box;
  const { labels, datasets } = req;
  const allValues = [];
  for (const dataset of datasets) {
    for (const value of dataset.values) allValues.push(value);
  }
  let min;
  let max;
  if (req.chart === 'bar') {
    min = Math.min(0, ...allValues);
    max = Math.max(0, ...allValues);
  } else {
    min = Math.min(...allValues);
    max = Math.max(...allValues);
    if (min === max) {
      const pad = Math.abs(min) > 0 ? Math.abs(min) * 0.5 : 1;
      min -= pad;
      max += pad;
    } else {
      const pad = (max - min) * 0.08;
      min -= pad;
      max += pad;
    }
  }
  if (min === max) max = min + 1;
  const yOf = (value) => top + plotH - ((value - min) / (max - min)) * plotH;
  const parts = [];
  const ticks = 5;
  for (let i = 0; i <= ticks; i += 1) {
    const value = min + ((max - min) * i) / ticks;
    const y = yOf(value);
    parts.push(
      `<line x1="${left}" y1="${y.toFixed(2)}" x2="${left + plotW}" y2="${y.toFixed(2)}" stroke="#e5e7eb" stroke-width="1"/>`,
    );
    parts.push(
      `<text x="${left - 12}" y="${(y + 5).toFixed(2)}" text-anchor="end" font-size="14" fill="#4b5563" ${font}>${escapeXml(fmtNum(value))}</text>`,
    );
  }
  parts.push(
    `<line x1="${left}" y1="${top}" x2="${left}" y2="${top + plotH}" stroke="#9ca3af" stroke-width="1.5"/>`,
  );
  parts.push(
    `<line x1="${left}" y1="${top + plotH}" x2="${left + plotW}" y2="${top + plotH}" stroke="#9ca3af" stroke-width="1.5"/>`,
  );
  const count = labels.length;
  const band = plotW / count;
  const maxChars = count > 12 ? 8 : (count > 6 ? 12 : 18);
  const rotate = count > 6;
  labels.forEach((label, index) => {
    const x = left + band * (index + 0.5);
    const text = escapeXml(truncateLabel(label, maxChars));
    if (rotate) {
      const y = top + plotH + 18;
      parts.push(
        `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" text-anchor="end" font-size="14" fill="#374151" transform="rotate(-25 ${x.toFixed(2)} ${y.toFixed(2)})" ${font}>${text}</text>`,
      );
    } else {
      parts.push(
        `<text x="${x.toFixed(2)}" y="${(top + plotH + 24).toFixed(2)}" text-anchor="middle" font-size="14" fill="#374151" ${font}>${text}</text>`,
      );
    }
  });
  if (req.chart === 'bar') {
    const zeroY = yOf(0);
    const groupW = band * 0.72;
    const seriesCount = datasets.length;
    const barW = Math.max(2, groupW / seriesCount);
    datasets.forEach((dataset, di) => {
      const color = PALETTE[di % PALETTE.length];
      dataset.values.forEach((value, index) => {
        const cx = left + band * (index + 0.5);
        const x = cx - groupW / 2 + di * barW;
        const y = yOf(value);
        const yTop = Math.min(y, zeroY);
        const height = Math.max(0, Math.abs(zeroY - y));
        parts.push(
          `<rect x="${x.toFixed(2)}" y="${yTop.toFixed(2)}" width="${barW.toFixed(2)}" height="${height.toFixed(2)}" fill="${color}"/>`,
        );
      });
    });
  } else {
    datasets.forEach((dataset, di) => {
      const color = PALETTE[di % PALETTE.length];
      const points = dataset.values.map((value, index) => [
        left + band * (index + 0.5),
        yOf(value),
      ]);
      if (points.length > 1) {
        const dAttr = points
          .map((point, index) => `${index === 0 ? 'M' : 'L'}${point[0].toFixed(2)} ${point[1].toFixed(2)}`)
          .join(' ');
        parts.push(
          `<path d="${dAttr}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`,
        );
      }
      points.forEach((point) => {
        parts.push(
          `<circle cx="${point[0].toFixed(2)}" cy="${point[1].toFixed(2)}" r="4.5" fill="${color}"/>`,
        );
      });
    });
  }
  const showLegend = datasets.length > 1
    || datasets.some((dataset) => typeof dataset.label === 'string' && dataset.label.length > 0);
  if (showLegend) {
    let lx = left;
    const ly = Math.max(28, top - 18);
    datasets.forEach((dataset, di) => {
      const label = typeof dataset.label === 'string' && dataset.label.length > 0
        ? dataset.label
        : `serie ${di + 1}`;
      const short = truncateLabel(label, 28);
      const color = PALETTE[di % PALETTE.length];
      parts.push(`<rect x="${lx}" y="${ly - 11}" width="14" height="14" fill="${color}"/>`);
      parts.push(
        `<text x="${lx + 20}" y="${ly + 1}" font-size="14" fill="#374151" ${font}>${escapeXml(short)}</text>`,
      );
      lx += 34 + Array.from(short).length * 8;
    });
  }
  return parts.join('\n');
}

function buildPie(req, box) {
  const { left, top, plotW, plotH, font } = box;
  const dataset = req.datasets[0];
  const { labels } = req;
  const values = dataset.values.map((value) => (value > 0 ? value : 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) fail('chart pie : la somme des valeurs doit etre strictement positive');
  const cx = left + plotW * 0.34;
  const cy = top + plotH / 2;
  const radius = Math.max(20, Math.min(plotW * 0.26, plotH * 0.4));
  const parts = [];
  let angle = -Math.PI / 2;
  values.forEach((value, index) => {
    if (value <= 0) return;
    const sweep = (value / total) * Math.PI * 2;
    const color = PALETTE[index % PALETTE.length];
    if (sweep >= Math.PI * 2 - 1e-6) {
      parts.push(
        `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${radius.toFixed(2)}" fill="${color}"/>`,
      );
    } else {
      const x1 = cx + radius * Math.cos(angle);
      const y1 = cy + radius * Math.sin(angle);
      const x2 = cx + radius * Math.cos(angle + sweep);
      const y2 = cy + radius * Math.sin(angle + sweep);
      const large = sweep > Math.PI ? 1 : 0;
      parts.push(
        `<path d="M${cx.toFixed(2)} ${cy.toFixed(2)} L${x1.toFixed(2)} ${y1.toFixed(2)} A${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${color}" stroke="#ffffff" stroke-width="2"/>`,
      );
    }
    angle += sweep;
  });
  const lx = left + plotW * 0.64;
  const lineHeight = Math.min(30, plotH / Math.max(1, labels.length));
  const fontSize = Math.max(10, Math.min(16, lineHeight * 0.6));
  const startY = top + (plotH - labels.length * lineHeight) / 2 + lineHeight * 0.7;
  labels.forEach((label, index) => {
    const y = startY + index * lineHeight;
    const color = PALETTE[index % PALETTE.length];
    const value = dataset.values[index];
    const pct = (Math.max(0, value) / total) * 100;
    parts.push(
      `<rect x="${lx.toFixed(2)}" y="${(y - lineHeight * 0.55).toFixed(2)}" width="${(lineHeight * 0.55).toFixed(2)}" height="${(lineHeight * 0.55).toFixed(2)}" fill="${color}"/>`,
    );
    const text = `${truncateLabel(label, 24)} — ${fmtNum(value)} (${fmtNum(pct)}%)`;
    parts.push(
      `<text x="${(lx + lineHeight * 0.8).toFixed(2)}" y="${y.toFixed(2)}" font-size="${fontSize.toFixed(1)}" fill="#374151" ${font}>${escapeXml(text)}</text>`,
    );
  });
  return parts.join('\n');
}

function buildChartSvg(req) {
  const width = CHART_WIDTH;
  const height = CHART_HEIGHT;
  const parts = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
  );
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>`);
  const font = 'font-family="DejaVu Sans, Arial, sans-serif"';
  let top = 40;
  if (typeof req.title === 'string' && req.title.length > 0) {
    parts.push(
      `<text x="${width / 2}" y="58" text-anchor="middle" font-size="30" font-weight="bold" fill="#111827" ${font}>${escapeXml(req.title)}</text>`,
    );
    top = 95;
  }
  const left = 90;
  const right = 60;
  const bottom = 115;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const box = { left, top, plotW, plotH, font };
  if (req.chart === 'pie') parts.push(buildPie(req, box));
  else parts.push(buildAxesChart(req, box));
  parts.push('</svg>');
  return parts.join('\n');
}

async function installLocalOnlyRoutes(context) {
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (/^(data|blob):/i.test(url)) return route.continue();
    if (/^about:blank(?:[?#].*)?$/i.test(url)) return route.continue();
    return route.abort();
  });
  if (typeof context.routeWebSocket === 'function') {
    await context.routeWebSocket('**/*', (ws) =>
      ws.close({ code: 1008, reason: 'reseau interdit' }).catch(() => {}),
    );
  }
}

async function renderHtmlToPng(html, outPath, width, height) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch (err) {
    fail("module npm 'playwright' introuvable ou illisible : " + ((err && err.message) || err));
  }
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
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      javaScriptEnabled: false,
    });
    try {
      await context.setOffline(true);
      await installLocalOnlyRoutes(context);
      const page = await context.newPage();
      try {
        await page.setContent(html, { waitUntil: 'load', timeout: 30000 });
      } catch (err) {
        fail(`rendu impossible : ${(err && err.message) || err}`);
      }
      await page
        .evaluate(async () => {
          if (document.fonts && document.fonts.ready) {
            await document.fonts.ready;
          }
        })
        .catch(() => {});
      try {
        await page.screenshot({
          path: outPath,
          type: 'png',
          clip: { x: 0, y: 0, width, height },
        });
      } catch (err) {
        fail(`capture impossible : ${(err && err.message) || err}`);
      }
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
  await verifyOutput(outPath, 'image PNG');
}

async function writePptx(req, outPath) {
  let PptxGenJS;
  try {
    const mod = await import('pptxgenjs');
    PptxGenJS = mod.default;
  } catch (err) {
    fail("module npm 'pptxgenjs' introuvable ou illisible : " + ((err && err.message) || err));
  }
  if (typeof PptxGenJS !== 'function') fail("module npm 'pptxgenjs' invalide");
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  const cover = pptx.addSlide();
  cover.addText(req.title, {
    x: 0.6,
    y: 2.2,
    w: 12.13,
    h: 1.6,
    fontSize: 36,
    bold: true,
    align: 'center',
    valign: 'middle',
    color: '1F2937',
  });
  if (typeof req.subtitle === 'string') {
    cover.addText(req.subtitle, {
      x: 0.8,
      y: 4.0,
      w: 11.73,
      h: 0.9,
      fontSize: 20,
      align: 'center',
      valign: 'middle',
      color: '4B5563',
    });
  }
  for (const slideReq of req.slides) {
    const slide = pptx.addSlide();
    let top = 0.45;
    let bodyHeight = 6.3;
    if (typeof slideReq.title === 'string') {
      slide.addText(slideReq.title, {
        x: 0.55,
        y: top,
        w: 12.23,
        h: 0.85,
        fontSize: 26,
        bold: true,
        color: '1F2937',
      });
      top += 0.95;
      bodyHeight -= 0.95;
    }
    if (slideReq.bullets.length > 0) {
      const runs = slideReq.bullets.map((bullet) => ({
        text: bullet,
        options: { bullet: true, breakLine: true },
      }));
      slide.addText(runs, {
        x: 0.75,
        y: top,
        w: 11.83,
        h: Math.max(1.0, bodyHeight),
        fontSize: 18,
        color: '111827',
        valign: 'top',
      });
    }
    if (typeof slideReq.notes === 'string') slide.addNotes(slideReq.notes);
  }
  try {
    await pptx.writeFile({ fileName: outPath });
  } catch (err) {
    fail(`ecriture PPTX impossible : ${(err && err.message) || err}`);
  }
  await verifyOutput(outPath, 'pptx');
}

async function createFile(req, type, outDir, name) {
  let outPath = null;
  try {
    if (type === 'pptx') {
      outPath = await uniqueOutputPath(outDir, name, '.pptx');
      await writePptx(req, outPath);
    } else if (type === 'chart') {
      outPath = await uniqueOutputPath(outDir, name, '.png');
      const html = documentHtml(buildChartSvg(req));
      await renderHtmlToPng(html, outPath, CHART_WIDTH, CHART_HEIGHT);
    } else if (type === 'image') {
      const format = has(req, 'format') ? req.format : 'png';
      if (format === 'svg') {
        outPath = await uniqueOutputPath(outDir, name, '.svg');
        await fs.writeFile(outPath, req.svg, 'utf8');
        await verifyOutput(outPath, 'image SVG');
      } else {
        outPath = await uniqueOutputPath(outDir, name, '.png');
        const width = has(req, 'width') ? req.width : DEFAULT_WIDTH;
        const height = has(req, 'height') ? req.height : DEFAULT_HEIGHT;
        await renderHtmlToPng(documentHtml(req.svg), outPath, width, height);
      }
    } else {
      outPath = await uniqueOutputPath(outDir, name, '.html');
      await fs.writeFile(outPath, req.content, 'utf8');
      await verifyOutput(outPath, 'HTML');
    }
    return outPath;
  } catch (err) {
    if (outPath) await fs.rm(outPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--validate') {
    if (argv.length !== 2) {
      fail('usage: atelier-create.mjs --validate <demande.json>');
    }
    await loadRequest(argv[1], null, null);
    return;
  }
  if (argv.length !== 4) {
    fail('usage: atelier-create.mjs <demande.json> <type> <dossier> <nom>');
  }
  const [jsonPath, type, outDirArg, name] = argv;
  if (!TYPES.includes(type)) fail(`type invalide: ${type}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) fail(`nom invalide: ${name}`);
  const outDir = await resolveOutDir(outDirArg);
  const req = await loadRequest(jsonPath, type, outDir);
  const outPath = await createFile(req, type, outDir, name);
  console.log(outPath);
}

const isDirectRun = Boolean(process.argv[1])
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main().catch((err) => {
    const message = err instanceof AtelierError ? err.message : ((err && err.message) || String(err));
    console.error(`[atelier-create] erreur: ${message}`);
    process.exit(1);
  });
}
