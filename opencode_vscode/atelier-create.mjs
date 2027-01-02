#!/usr/bin/env node
/**
 * atelier-create.mjs — creation locale de fichiers pour l'atelier familial.
 *
 * Appele uniquement par /etc/atelier-create.sh, avec quatre arguments fixes :
 *   node /etc/atelier-create.mjs <demande.json> <type> <dossier> <nom>
 *
 * La demande a deja ete validee par le wrapper et deplacee dans le dossier de
 * session ; ce script la revalide, puis produit :
 *   - pptx  : une presentation PowerPoint 16:9 (PptxGenJS, /node_modules) avec
 *             themes, mises en page (title, section, bullets, two-columns,
 *             image, image-text, quote, table, chart), masque de contenu,
 *             notes et numero de page « x / n » ;
 *   - chart : un graphe SVG inline (bar, line, pie, doughnut, area, stacked-bar)
 *             rendu en PNG par Chromium ;
 *   - image : SVG ecrit tel quel, ou rendu PNG par Chromium ;
 *   - html  : contenu ecrit tel quel, ou page HTML5 structuree (title, blocks,
 *             theme), echappee, CSS embarquee, aucune ressource externe ;
 *   - preview : apercu PNG local d'un fichier de session (html/htm/svg/images
 *             via Chromium ; pptx/odp via LibreOffice headless + pdftoppm),
 *             ecrits dans le dossier de session, avec une derniere ligne
 *             stdout `REPORT: {json}`.
 *
 * Aucun acces reseau : le contexte Playwright n'autorise que data:, blob: et
 * about:blank (ou les fichiers du dossier de session en apercu), les
 * WebSockets sont fermees, JavaScript est desactive, et tout le reste est
 * refuse. Les fichiers produits restent dans le dossier de session ; des
 * temporaires ephemeres (profil et PDF de conversion LibreOffice, profil
 * Chromium) sont crees dans le dossier temporaire systeme puis supprimes.
 * Les chemins absolus produits sont ecrits sur stdout, un par ligne ; les
 * erreurs sur stderr avec un code de sortie 1.
 *
 * Modes de verification locaux, sans production de fichier : `--validate
 * <demande.json>` revalide une demande ; `--themes` imprime la table THEMES en
 * JSON sur stdout. Le wrapper appelle toujours le mode a quatre arguments :
 * ces modes ne sont pas accessibles a l'agent.
 */
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const TYPES = ['pptx', 'chart', 'image', 'html', 'preview'];
const SLIDE_LAYOUTS = ['title', 'section', 'bullets', 'two-columns', 'image', 'image-text', 'quote', 'table', 'chart'];
const CHART_TYPES = ['bar', 'line', 'pie', 'doughnut', 'area', 'stacked-bar'];
const THEME_FONTS = ['Inter', 'JetBrains Mono', 'DejaVu Sans', 'Liberation Sans', 'Liberation Serif'];
// Themes nommes (`theme` en chaine dans la demande) : douze palettes, toutes
// verifiees pour un contraste texte/fond et primaire/fond >= 4,5:1 (WCAG AA)
// et pour l'encre derivee du primaire (contrastText, ci-dessous). Six sont
// inspirees de palettes publiques (nord : Nord, retro : Gruvbox clair,
// aubergine : Dracula, moka : Catppuccin Mocha, solaire : Solarized sombre,
// ardoise : One Dark) ; les six autres (foret, ocean, sable, nuit, futuriste,
// papier) sont originales. Le primaire de `solaire` est eclairci (#4ec3b9 au
// lieu du #2aa198 de Solarized) pour que l'encre derivee reste lisible.
const THEMES = {
  foret: { primary: '#1f6f43', accent: '#a16207', background: '#f0f7f0', text: '#102a1a', font: 'Inter' },
  ocean: { primary: '#0e6b85', accent: '#b45309', background: '#f0f6f9', text: '#0d2b3a', font: 'Inter' },
  sable: { primary: '#7c5a2a', accent: '#b23a48', background: '#f7f1e3', text: '#2b241b', font: 'Liberation Serif' },
  nuit: { primary: '#7aa2ff', accent: '#fbbf24', background: '#0f172a', text: '#e6edf7', font: 'Inter' },
  futuriste: { primary: '#22d3ee', accent: '#ff5cf0', background: '#0b1020', text: '#e5f2ff', font: 'Inter' },
  papier: { primary: '#1f4e79', accent: '#9b1c1c', background: '#faf6ec', text: '#1f1b16', font: 'Liberation Serif' },
  nord: { primary: '#88c0d0', accent: '#ebcb8b', background: '#2e3440', text: '#d8dee9', font: 'Inter' },
  retro: { primary: '#076678', accent: '#af3a03', background: '#fbf1c7', text: '#282828', font: 'Inter' },
  aubergine: { primary: '#bd93f9', accent: '#ff79c6', background: '#282a36', text: '#f8f8f2', font: 'Inter' },
  moka: { primary: '#89b4fa', accent: '#fab387', background: '#1e1e2e', text: '#cdd6f4', font: 'Inter' },
  solaire: { primary: '#4ec3b9', accent: '#b58900', background: '#002b36', text: '#839496', font: 'Inter' },
  ardoise: { primary: '#61afef', accent: '#e5c07b', background: '#282c34', text: '#abb2bf', font: 'Inter' },
};
const THEME_NAMES = Object.keys(THEMES);
const MAX_TEXT_CHARS = 300;
const MAX_NOTES_CHARS = 500;
const MAX_CAPTION_CHARS = 300;
const MAX_HEADING_CHARS = 300;
const MAX_PARAGRAPH_CHARS = 400;
const MAX_CELL_CHARS = 120;
const MAX_QUOTE_CHARS = 500;
const MAX_AUTHOR_CHARS = 200;
const MAX_SVG_BYTES = 131072;
const MAX_HTML_BYTES = 262144;
const MAX_REQUEST_BYTES = 2097152;
const MAX_ASSET_BYTES = 5 * 1024 * 1024;
const MAX_OFFICE_BYTES = 64 * 1024 * 1024;
const MAX_NUMBER_ABS = 1e12;
const MIN_SIDE = 200;
const MAX_SIDE = 2048;
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const CHART_WIDTH = 1280;
const CHART_HEIGHT = 800;
const CHART_SCALE = 2;
const CHART_MIN_WIDTH = 640;
const CHART_MAX_WIDTH = 2048;
const CHART_MIN_HEIGHT = 480;
const CHART_MAX_HEIGHT = 1536;
const MAX_OUTPUT_SIDE = 4096;
const MAX_AXIS_TICKS = 1000;
const PREVIEW_MIN_WIDTH = 320;
const PREVIEW_MAX_WIDTH = 2048;
const PREVIEW_DEFAULT_WIDTH = 1280;
const PREVIEW_DEFAULT_DPI = 110;
const MIN_DPI = 72;
const MAX_DPI = 200;
const MAX_PAGES = 20;
const PAGE_CSP = "default-src 'none'; img-src data: blob: file:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; font-src data:; media-src 'none'; object-src 'none'";
const DOC_CSP = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; font-src data:; media-src 'none'; object-src 'none'";
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'svg'];
const PREVIEW_EXTS = ['html', 'htm', 'svg', 'png', 'jpg', 'jpeg', 'webp', 'pptx', 'odp'];
const OFFICE_EXTS = ['pptx', 'odp'];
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

function checkBool(value, label) {
  if (typeof value !== 'boolean') fail(`${label} : booleen attendu`);
  return value;
}

function checkColor(value, label) {
  if (typeof value !== 'string') fail(`${label} : couleur #rrggbb attendue`);
  if (!/^#[0-9A-Fa-f]{6}$/.test(value)) fail(`${label} : couleur #rrggbb attendue`);
  return value;
}

function checkRelFile(value, label, exts) {
  if (typeof value !== 'string') fail(`${label} : texte attendu`);
  const chars = Array.from(value).length;
  if (chars < 1 || chars > 128) fail(`${label} : nom de fichier invalide (1 a 128 caracteres)`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) {
    fail(`${label} : chemin relatif simple attendu`);
  }
  const ext = value.split('.').pop().toLowerCase();
  if (!value.includes('.') || !exts.includes(ext)) fail(`${label} : extension non supportee`);
  return value;
}

function validateTheme(theme, label) {
  if (typeof theme === 'string') {
    if (!has(THEMES, theme)) {
      fail(`${label} : theme inconnu: ${theme} (${THEME_NAMES.join(', ')})`);
    }
    return;
  }
  checkKeys(theme, ['primary', 'accent', 'background', 'text', 'font'], label);
  if (has(theme, 'primary')) checkColor(theme.primary, `${label}.primary`);
  if (has(theme, 'accent')) checkColor(theme.accent, `${label}.accent`);
  if (has(theme, 'background')) checkColor(theme.background, `${label}.background`);
  if (has(theme, 'text')) checkColor(theme.text, `${label}.text`);
  if (has(theme, 'font')) {
    if (typeof theme.font !== 'string') fail(`${label}.font : texte attendu`);
    if (!THEME_FONTS.includes(theme.font)) fail(`${label}.font : police non autorisee`);
  }
}

function validateSvgString(value, label) {
  checkBytes(value, label, MAX_SVG_BYTES);
  parseSvgViewBox(value, label);
  return value;
}

function validateImageRef(obj, label) {
  if (has(obj, 'svg') && has(obj, 'file')) fail(`${label} : svg ou file, pas les deux`);
  if (has(obj, 'svg')) {
    validateSvgString(obj.svg, `${label}.svg`);
  } else if (has(obj, 'file')) {
    checkRelFile(obj.file, `${label}.file`, IMAGE_EXTS);
  } else {
    fail(`${label} : svg ou file requis`);
  }
}

function validateBullet(bullet) {
  if (typeof bullet === 'string') {
    checkString(bullet, 'bullet', MAX_TEXT_CHARS);
  } else if (isObject(bullet)) {
    checkKeys(bullet, ['text', 'level'], 'bullet');
    checkString(bullet.text, 'bullet.text', MAX_TEXT_CHARS);
    if (has(bullet, 'level')) checkInt(bullet.level, 'bullet.level', 0, 2);
  } else {
    fail('bullet : texte ou objet {text, level} attendu');
  }
}

function validateBullets(value, label) {
  if (!Array.isArray(value)) fail(`${label} : liste attendue`);
  if (value.length > 12) fail(`${label} : 12 puces maximum`);
  value.forEach((bullet) => validateBullet(bullet));
}

function validateTableShape(table, prefix) {
  if (!Array.isArray(table.headers)) fail(`${prefix}.headers : liste attendue`);
  if (table.headers.length < 2) fail(`${prefix}.headers : 2 colonnes minimum`);
  if (table.headers.length > 6) fail(`${prefix}.headers : 6 colonnes maximum`);
  table.headers.forEach((cell) => checkString(cell, `${prefix}.headers`, MAX_CELL_CHARS));
  if (!Array.isArray(table.rows)) fail(`${prefix}.rows : liste attendue`);
  if (table.rows.length < 1) fail(`${prefix}.rows : 1 ligne minimum`);
  if (table.rows.length > 20) fail(`${prefix}.rows : 20 lignes maximum`);
  table.rows.forEach((row) => {
    if (!Array.isArray(row)) fail(`${prefix}.rows : liste de cellules attendue`);
    if (row.length !== table.headers.length) {
      fail(`${prefix}.rows : nombre de cellules different de headers`);
    }
    row.forEach((cell) => checkString(cell, `${prefix}.rows`, MAX_CELL_CHARS));
  });
}

function validateTable(slide) {
  validateTableShape(slide, 'slide');
}

function validateChartCore(req, label) {
  if (has(req, 'title')) checkString(req.title, 'title', MAX_TEXT_CHARS);
  if (has(req, 'xLabel')) checkString(req.xLabel, 'xLabel', 100);
  if (has(req, 'yLabel')) checkString(req.yLabel, 'yLabel', 100);
  if (has(req, 'unit')) checkString(req.unit, 'unit', 20);
  if (has(req, 'legend')) checkBool(req.legend, 'legend');
  if (has(req, 'palette')) {
    if (!Array.isArray(req.palette)) fail('palette : liste attendue');
    if (req.palette.length < 1) fail('palette : au moins 1 couleur');
    if (req.palette.length > 8) fail('palette : 8 couleurs maximum');
    req.palette.forEach((color) => checkColor(color, 'palette'));
  }
  if (has(req, 'width')) checkInt(req.width, 'width', CHART_MIN_WIDTH, CHART_MAX_WIDTH);
  if (has(req, 'height')) checkInt(req.height, 'height', CHART_MIN_HEIGHT, CHART_MAX_HEIGHT);
  if (has(req, 'scale')) checkInt(req.scale, 'scale', 1, 2);
  if (typeof req.chart !== 'string') {
    fail(`${label} : bar, line, pie, doughnut, area ou stacked-bar attendu`);
  }
  if (!CHART_TYPES.includes(req.chart)) {
    fail(`${label} : bar, line, pie, doughnut, area ou stacked-bar attendu`);
  }
  if (!Array.isArray(req.labels)) fail('labels : liste attendue');
  if (req.labels.length < 1 || req.labels.length > 50) {
    fail('labels : 1 a 50 etiquettes attendues');
  }
  req.labels.forEach((labelValue) => checkString(labelValue, 'labels', MAX_TEXT_CHARS));
  if (!Array.isArray(req.datasets)) fail('datasets : liste attendue');
  if (req.datasets.length < 1 || req.datasets.length > 3) {
    fail('datasets : 1 a 3 series attendues');
  }
  if ((req.chart === 'pie' || req.chart === 'doughnut') && req.datasets.length !== 1) {
    fail('datasets : les graphes pie et doughnut exigent exactement 1 serie');
  }
  req.datasets.forEach((dataset, index) => {
    checkKeys(dataset, ['label', 'values'], `dataset[${index}]`);
    if (has(dataset, 'label')) checkString(dataset.label, 'dataset.label', MAX_TEXT_CHARS);
    if (!Array.isArray(dataset.values)) fail('dataset.values : liste attendue');
    if (dataset.values.length !== req.labels.length) {
      fail('dataset.values : longueur differente de labels');
    }
    dataset.values.forEach((value) => checkNumber(value, 'dataset.values'));
  });
}

function validateChart(req) {
  checkKeys(req, [
    'type', 'name', 'chart', 'title', 'xLabel', 'yLabel', 'unit', 'legend',
    'palette', 'width', 'height', 'scale', 'labels', 'datasets',
  ], 'chart');
  validateChartCore(req, 'chart');
}

function validateSlideChart(chart) {
  checkKeys(chart, [
    'chart', 'title', 'xLabel', 'yLabel', 'unit', 'legend', 'palette',
    'width', 'height', 'scale', 'labels', 'datasets',
  ], 'slide.chart');
  validateChartCore(chart, 'slide.chart');
}

function validateSlide(slide) {
  if (!isObject(slide)) fail('slide : objet attendu');
  let layout = 'bullets';
  if (has(slide, 'layout')) {
    if (typeof slide.layout !== 'string') fail('slide.layout : texte attendu');
    if (!SLIDE_LAYOUTS.includes(slide.layout)) {
      fail('slide.layout : title, section, bullets, two-columns, image, image-text, quote, table ou chart attendu');
    }
    layout = slide.layout;
  }
  let extras = [];
  if (layout === 'bullets') extras = ['bullets'];
  else if (layout === 'two-columns') extras = ['columns'];
  else if (layout === 'image') extras = ['svg', 'file', 'caption'];
  else if (layout === 'image-text') extras = ['svg', 'file', 'caption', 'bullets'];
  else if (layout === 'quote') extras = ['text', 'author'];
  else if (layout === 'table') extras = ['headers', 'rows'];
  else if (layout === 'chart') extras = ['chart'];
  checkKeys(slide, ['title', 'notes', 'layout', ...extras], 'slide');
  if (layout === 'title' || layout === 'section') {
    checkString(slide.title, 'slide.title', MAX_TEXT_CHARS);
  } else if (has(slide, 'title')) {
    checkString(slide.title, 'slide.title', MAX_TEXT_CHARS);
  }
  if (has(slide, 'notes')) checkString(slide.notes, 'slide.notes', MAX_NOTES_CHARS);
  if (layout === 'bullets') {
    if (has(slide, 'bullets')) validateBullets(slide.bullets, 'slide.bullets');
  } else if (layout === 'two-columns') {
    if (!Array.isArray(slide.columns)) fail('slide.columns : liste attendue');
    if (slide.columns.length < 2) fail('slide.columns : 2 colonnes minimum');
    if (slide.columns.length > 3) fail('slide.columns : 3 colonnes maximum');
    slide.columns.forEach((column, index) => {
      checkKeys(column, ['title', 'bullets'], `slide.columns[${index}]`);
      if (has(column, 'title')) checkString(column.title, 'column.title', MAX_TEXT_CHARS);
      if (has(column, 'bullets')) validateBullets(column.bullets, 'column.bullets');
      else fail('column.bullets : liste attendue');
    });
  } else if (layout === 'image') {
    validateImageRef(slide, 'slide');
    if (has(slide, 'caption')) checkString(slide.caption, 'slide.caption', MAX_CAPTION_CHARS);
  } else if (layout === 'image-text') {
    validateImageRef(slide, 'slide');
    if (has(slide, 'caption')) checkString(slide.caption, 'slide.caption', MAX_CAPTION_CHARS);
    if (has(slide, 'bullets')) validateBullets(slide.bullets, 'slide.bullets');
  } else if (layout === 'quote') {
    if (has(slide, 'text')) checkString(slide.text, 'slide.text', MAX_QUOTE_CHARS);
    else fail('slide.text : texte requis pour quote');
    if (has(slide, 'author')) checkString(slide.author, 'slide.author', MAX_AUTHOR_CHARS);
  } else if (layout === 'table') {
    validateTable(slide);
  } else if (layout === 'chart') {
    if (has(slide, 'chart')) validateSlideChart(slide.chart);
    else fail('slide.chart : objet requis pour le layout chart');
  }
}

function validatePptx(req) {
  checkKeys(req, ['type', 'name', 'title', 'subtitle', 'slides', 'theme'], 'pptx');
  checkString(req.title, 'title', MAX_TEXT_CHARS);
  if (has(req, 'subtitle')) checkString(req.subtitle, 'subtitle', MAX_TEXT_CHARS);
  if (has(req, 'theme')) validateTheme(req.theme, 'theme');
  if (!Array.isArray(req.slides)) fail('slides : liste attendue');
  if (req.slides.length < 1 || req.slides.length > 20) {
    fail('slides : 1 a 20 diapositives attendues');
  }
  req.slides.forEach((slide) => validateSlide(slide));
}

function validateImage(req) {
  checkKeys(req, ['type', 'name', 'format', 'svg', 'width', 'height'], 'image');
  if (has(req, 'format')) {
    if (typeof req.format !== 'string' || !['png', 'svg'].includes(req.format)) {
      fail('format : png ou svg attendu');
    }
  }
  validateSvgString(req.svg, 'svg');
  if (has(req, 'width')) checkInt(req.width, 'width', MIN_SIDE, MAX_SIDE);
  if (has(req, 'height')) checkInt(req.height, 'height', MIN_SIDE, MAX_SIDE);
}

function validateHtmlBlock(block, index) {
  const label = `blocks[${index}]`;
  checkKeys(block, ['heading', 'paragraphs', 'bullets', 'image', 'table', 'callout'], label);
  if (has(block, 'heading')) checkString(block.heading, 'block.heading', MAX_HEADING_CHARS);
  if (has(block, 'paragraphs')) {
    if (!Array.isArray(block.paragraphs)) fail('block.paragraphs : liste attendue');
    if (block.paragraphs.length < 1) fail('block.paragraphs : 1 paragraphe minimum');
    if (block.paragraphs.length > 20) fail('block.paragraphs : 20 paragraphes maximum');
    block.paragraphs.forEach((p) => checkString(p, 'block.paragraphs', MAX_PARAGRAPH_CHARS));
  }
  if (has(block, 'bullets')) {
    if (!Array.isArray(block.bullets)) fail('block.bullets : liste attendue');
    if (block.bullets.length > 12) fail('block.bullets : 12 puces maximum');
    block.bullets.forEach((b) => checkString(b, 'block.bullets', MAX_TEXT_CHARS));
  }
  if (has(block, 'image')) {
    const image = block.image;
    checkKeys(image, ['svg', 'file', 'caption'], 'block.image');
    validateImageRef(image, 'block.image');
    if (has(image, 'caption')) checkString(image.caption, 'block.image.caption', MAX_CAPTION_CHARS);
  }
  if (has(block, 'table')) {
    const table = block.table;
    checkKeys(table, ['headers', 'rows'], 'block.table');
    validateTableShape(table, 'block.table');
  }
  if (has(block, 'callout')) checkString(block.callout, 'block.callout', MAX_PARAGRAPH_CHARS);
}

function validateHtml(req) {
  if (has(req, 'content')) {
    checkKeys(req, ['type', 'name', 'content'], 'html');
    checkBytes(req.content, 'content', MAX_HTML_BYTES);
  } else {
    checkKeys(req, ['type', 'name', 'title', 'subtitle', 'theme', 'blocks'], 'html');
    checkString(req.title, 'title', MAX_TEXT_CHARS);
    if (has(req, 'subtitle')) checkString(req.subtitle, 'subtitle', MAX_TEXT_CHARS);
    if (has(req, 'theme')) validateTheme(req.theme, 'theme');
    if (!Array.isArray(req.blocks)) fail('blocks : liste attendue');
    if (req.blocks.length < 1) fail('blocks : 1 bloc minimum');
    if (req.blocks.length > 20) fail('blocks : 20 blocs maximum');
    req.blocks.forEach((block, index) => validateHtmlBlock(block, index));
  }
}

function validatePreview(req) {
  checkKeys(req, [
    'type', 'name', 'source', 'pages', 'dpi', 'width', 'fullPage', 'scale',
  ], 'preview');
  checkRelFile(req.source, 'source', PREVIEW_EXTS);
  if (has(req, 'pages')) {
    if (!Array.isArray(req.pages)) fail('pages : liste attendue');
    if (req.pages.length < 1) fail('pages : au moins 1 page');
    if (req.pages.length > MAX_PAGES) fail(`pages : ${MAX_PAGES} pages maximum`);
    const seen = new Set();
    req.pages.forEach((page) => {
      checkInt(page, 'pages', 1, 10000);
      if (seen.has(page)) fail('pages : page en double');
      seen.add(page);
    });
  }
  if (has(req, 'dpi')) checkInt(req.dpi, 'dpi', MIN_DPI, MAX_DPI);
  if (has(req, 'width')) checkInt(req.width, 'width', PREVIEW_MIN_WIDTH, PREVIEW_MAX_WIDTH);
  if (has(req, 'fullPage')) checkBool(req.fullPage, 'fullPage');
  if (has(req, 'scale')) checkInt(req.scale, 'scale', 1, 2);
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
  else if (req.type === 'html') validateHtml(req);
  else validatePreview(req);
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

async function freePreviewBase(outDir, baseName, pages) {
  let index = 1;
  for (;;) {
    const base = index === 1 ? baseName : `${baseName}-${index}`;
    let free = true;
    for (const page of pages) {
      try {
        await fs.lstat(path.join(outDir, `${base}-${page}.png`));
        free = false;
        break;
      } catch (err) {
        if (!err || err.code !== 'ENOENT') throw err;
      }
    }
    if (free) return base;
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

async function resolveSessionFile(outDir, relName, exts, label) {
  if (typeof relName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(relName)
      || relName.includes('/') || relName.includes('\\')) {
    fail(`${label} : chemin relatif simple attendu`);
  }
  const candidate = path.join(outDir, relName);
  let lst;
  try {
    lst = await fs.lstat(candidate);
  } catch {
    fail(`${label} introuvable : ${relName}`);
  }
  if (lst.isSymbolicLink()) fail(`${label} interdit (lien symbolique) : ${relName}`);
  if (!lst.isFile()) fail(`${label} invalide (fichier regulier attendu) : ${relName}`);
  let real;
  try {
    real = await fs.realpath(candidate);
  } catch {
    fail(`${label} introuvable : ${relName}`);
  }
  if (path.dirname(real) !== outDir) fail(`${label} hors du dossier de session : ${relName}`);
  const ext = path.extname(real).slice(1).toLowerCase();
  if (!exts.includes(ext)) fail(`${label} : extension non supportee : ${relName}`);
  return { real, ext, size: lst.size };
}

async function readSessionAsset(outDir, relName, exts, label, maxBytes = MAX_ASSET_BYTES) {
  const info = await resolveSessionFile(outDir, relName, exts, label);
  if (info.size > maxBytes) {
    fail(`${label} : fichier trop volumineux (max ${maxBytes} octets) : ${relName}`);
  }
  let buffer;
  try {
    buffer = await fs.readFile(info.real);
  } catch (err) {
    fail(`${label} illisible : ${(err && err.message) || err}`);
  }
  return { ...info, buffer };
}

function mimeForExt(ext) {
  const e = String(ext).toLowerCase();
  if (e === 'png') return 'image/png';
  if (e === 'jpg' || e === 'jpeg') return 'image/jpeg';
  if (e === 'webp') return 'image/webp';
  if (e === 'svg') return 'image/svg+xml';
  if (e === 'html' || e === 'htm') return 'text/html; charset=utf-8';
  return 'application/octet-stream';
}

function imageDimensions(buffer, ext) {
  const e = String(ext).toLowerCase();
  try {
    if (e === 'png') {
      if (buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47
          && buffer.toString('ascii', 12, 16) === 'IHDR') {
        const width = buffer.readUInt32BE(16);
        const height = buffer.readUInt32BE(20);
        if (width > 0 && height > 0) return { width, height };
      }
    } else if (e === 'jpg' || e === 'jpeg') {
      let i = 2;
      while (i + 9 < buffer.length) {
        if (buffer[i] !== 0xff) { i += 1; continue; }
        let marker = buffer[i + 1];
        while (marker === 0xff && i + 2 < buffer.length) { i += 1; marker = buffer[i + 1]; }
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
    } else if (e === 'webp') {
      if (buffer.length >= 30 && buffer.toString('ascii', 0, 4) === 'RIFF'
          && buffer.toString('ascii', 8, 12) === 'WEBP') {
        const chunk = buffer.toString('ascii', 12, 16);
        if (chunk === 'VP8 ') {
          const width = buffer.readUInt16LE(26) & 0x3fff;
          const height = buffer.readUInt16LE(28) & 0x3fff;
          if (width > 0 && height > 0) return { width, height };
        } else if (chunk === 'VP8L' && buffer.length >= 25) {
          const b0 = buffer[21];
          const b1 = buffer[22];
          const b2 = buffer[23];
          const b3 = buffer[24];
          const width = 1 + (((b1 & 0x3f) << 8) | b0);
          const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
          if (width > 0 && height > 0) return { width, height };
        } else if (chunk === 'VP8X' && buffer.length >= 30) {
          const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
          const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
          if (width > 0 && height > 0) return { width, height };
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

function parseSvgLength(value) {
  if (typeof value !== 'string') return null;
  const m = /^\s*([0-9]*\.?[0-9]+)\s*(px)?\s*$/i.exec(value);
  if (!m) return null;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseSvgViewBox(svgText, label = 'svg') {
  if (typeof svgText !== 'string') return null;
  const tag = /<svg\b[^>]*>/i.exec(svgText);
  if (!tag) return null;
  const m = /\bviewBox\s*=\s*["']([^"']*)["']/i.exec(tag[0]);
  if (!m) return null;
  const tokens = m[1].trim().split(/[\s,]+/).filter((token) => token.length > 0);
  if (tokens.length !== 4) fail(`${label} : viewBox invalide (4 nombres attendus)`);
  const numRe = /^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
  const nums = tokens.map((token) => {
    if (!numRe.test(token)) fail(`${label} : viewBox invalide (nombres attendus)`);
    const num = Number(token);
    if (!Number.isFinite(num)) fail(`${label} : viewBox invalide (nombres finis attendus)`);
    return num;
  });
  if (!(nums[2] > 0) || !(nums[3] > 0)) {
    fail(`${label} : viewBox invalide (largeur et hauteur positives attendues)`);
  }
  return { minX: nums[0], minY: nums[1], width: nums[2], height: nums[3] };
}

function svgSize(svgText, label = 'svg') {
  if (typeof svgText !== 'string') return null;
  const tag = /<svg\b[^>]*>/i.exec(svgText);
  if (!tag) return null;
  const attr = (name) => {
    const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag[0]);
    return m ? m[1] : null;
  };
  let width = parseSvgLength(attr('width'));
  let height = parseSvgLength(attr('height'));
  const vb = parseSvgViewBox(svgText, label);
  if (vb) {
    if (!width && !height) {
      width = vb.width;
      height = vb.height;
    } else if (!height && width) {
      height = (width * vb.height) / vb.width;
    } else if (!width && height) {
      width = (height * vb.width) / vb.height;
    }
  }
  if (width && height && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return { width, height };
  }
  return null;
}

function svgRenderSize(svgText) {
  const size = svgSize(svgText) || { width: 1280, height: 720 };
  const maxSide = 1400;
  const scale = Math.min(1, maxSide / Math.max(size.width, size.height));
  return {
    width: Math.max(64, Math.round(size.width * scale)),
    height: Math.max(64, Math.round(size.height * scale)),
  };
}

function svgTitle(svgText) {
  if (typeof svgText !== 'string') return '';
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(svgText);
  if (!m) return '';
  const text = m[1]
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
  return Array.from(text).slice(0, MAX_TEXT_CHARS).join('');
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateLabel(value, maxChars) {
  const chars = Array.from(String(value));
  if (chars.length <= maxChars) return String(value);
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function formatNumber(value, decimals = 2) {
  if (!Number.isFinite(value)) return '?';
  const rounded = Number(value.toFixed(decimals));
  const negative = rounded < 0;
  const [intPart, fracPart = ''] = Math.abs(rounded).toFixed(decimals).split('.');
  const frac = fracPart.replace(/0+$/, '');
  const intStr = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  return `${negative ? '\u2212' : ''}${intStr}${frac ? `,${frac}` : ''}`;
}

function withUnit(text, unit) {
  if (!unit) return text;
  const u = String(unit);
  return /^[%°]/.test(u) ? `${text}${u}` : `${text} ${u}`;
}

function documentHtml(body) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${DOC_CSP}">
<style>
html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #ffffff; }
svg { display: block; width: 100%; height: 100%; }
</style>
</head>
<body>${body}</body>
</html>`;
}

function documentRasterHtml(dataUri) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${DOC_CSP}">
<style>
html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #ffffff; }
img { display: block; width: 100%; height: 100%; object-fit: contain; }
</style>
</head>
<body><img src="${dataUri}" alt=""></body>
</html>`;
}

// ---------------------------------------------------------------------------
// Chart engine
// ---------------------------------------------------------------------------

function chartConfig(req) {
  return {
    chart: req.chart,
    title: has(req, 'title') ? req.title : '',
    xLabel: has(req, 'xLabel') ? req.xLabel : '',
    yLabel: has(req, 'yLabel') ? req.yLabel : '',
    unit: has(req, 'unit') ? req.unit : '',
    legend: has(req, 'legend') ? req.legend : null,
    palette: has(req, 'palette') ? req.palette : PALETTE,
    width: has(req, 'width') ? req.width : CHART_WIDTH,
    height: has(req, 'height') ? req.height : CHART_HEIGHT,
    scale: has(req, 'scale') ? req.scale : CHART_SCALE,
  };
}

function niceStep(rawStep) {
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let base;
  if (norm <= 1) base = 1;
  else if (norm <= 2) base = 2;
  else if (norm <= 2.5) base = 2.5;
  else if (norm <= 5) base = 5;
  else base = 10;
  return base * mag;
}

function niceAxis(min, max, tickCount) {
  let lo = min;
  let hi = max;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
  if (lo === hi) {
    const pad = lo === 0 ? 1 : Math.abs(lo) * 0.5;
    lo -= pad;
    hi += pad;
  }
  if (hi < lo) {
    const tmp = lo;
    lo = hi;
    hi = tmp;
  }
  const safeTicks = Math.max(1, Math.round(tickCount));
  let step = niceStep((hi - lo) / safeTicks);
  if (!(step > 0) || !Number.isFinite(step)) step = (hi - lo) / safeTicks;
  let niceMin = Math.floor(lo / step) * step;
  let niceMax = Math.ceil(hi / step) * step;
  let count = Math.round((niceMax - niceMin) / step);
  for (let guard = 0; guard < 20 && count > safeTicks * 2; guard += 1) {
    step *= 2;
    niceMin = Math.floor(lo / step) * step;
    niceMax = Math.ceil(hi / step) * step;
    count = Math.round((niceMax - niceMin) / step);
  }
  if (!Number.isFinite(niceMin) || !Number.isFinite(niceMax) || !(niceMax > niceMin)) {
    niceMin = lo;
    niceMax = hi;
  } else {
    niceMin = Math.abs(niceMin) < 1e-12 ? 0 : Number(niceMin.toPrecision(12));
    niceMax = Number(niceMax.toPrecision(12));
  }
  // L'arrondi toPrecision(12) peut collapser deux bornes proches a forte
  // magnitude (ex. 1e12 a faible ecart) : on recontrole et on force un ecart.
  let span = niceMax - niceMin;
  if (!(niceMax > niceMin) || !Number.isFinite(span)) {
    niceMin = lo;
    niceMax = hi;
    span = niceMax - niceMin;
  }
  if (!(niceMax > niceMin) || !Number.isFinite(span)) {
    niceMin = lo;
    niceMax = hi;
    if (!(niceMax > niceMin)) {
      const pad = Math.max(Math.abs(lo) * 1e-6, Number.MIN_VALUE * 16);
      niceMin = lo - pad;
      niceMax = hi + pad;
    }
    span = niceMax - niceMin;
    step = span / safeTicks;
    if (!Number.isFinite(step) || !(step > 0)) step = span;
  } else {
    if (!Number.isFinite(step) || !(step > 0) || step > span) {
      step = span / safeTicks;
    }
    if (!Number.isFinite(step) || !(step > 0)) step = span;
  }
  count = Math.max(1, Math.round(span / step));
  if (!Number.isFinite(count) || !Number.isInteger(count) || count > MAX_AXIS_TICKS) {
    // Repli sur un pas unique non nul, puis sur un domaine sur.
    if (span > 0 && Number.isFinite(span)) {
      step = span;
      count = 1;
    } else {
      niceMin = 0;
      niceMax = 1;
      step = 1 / safeTicks;
      count = safeTicks;
      span = 1;
    }
  }
  if (!Number.isFinite(niceMin) || !Number.isFinite(niceMax) || !(niceMax > niceMin)
      || !Number.isFinite(span) || !(span > 0)
      || !Number.isFinite(step) || !(step > 0)
      || !Number.isFinite(count) || !Number.isInteger(count)
      || count < 1 || count > MAX_AXIS_TICKS) {
    fail('chart : echelle Y invalide (pas ou bornes non finies)');
  }
  return { min: niceMin, max: niceMax, step, count };
}

function tickFormat(step) {
  const absStep = Math.abs(step);
  if (!Number.isFinite(absStep) || !(absStep > 0) || absStep < 1e-9) {
    return { scientific: true };
  }
  for (let d = 0; d <= 6; d += 1) {
    if (Math.abs(Number(step.toFixed(d)) - step) <= Math.max(absStep * 1e-6, 1e-12)) {
      return { decimals: d };
    }
  }
  return { scientific: true };
}

function formatScientific(value) {
  if (!Number.isFinite(value)) return '?';
  if (value === 0) return '0';
  const [mantPart, expPart] = value.toExponential(2).split('e');
  const mant = String(Number.parseFloat(mantPart));
  const mantStr = mant.replace('.', ',').replace('-', '\u2212');
  const expStr = String(Number.parseInt(expPart, 10)).replace('-', '\u2212');
  return `${mantStr}e${expStr}`;
}

function formatAxisTick(value, fmt) {
  return fmt.scientific ? formatScientific(value) : formatNumber(value, fmt.decimals);
}

function computeAxisRange(req) {
  const stacked = req.chart === 'stacked-bar';
  const allValues = [];
  if (stacked) {
    for (let i = 0; i < req.labels.length; i += 1) {
      let pos = 0;
      let neg = 0;
      for (const dataset of req.datasets) {
        const value = dataset.values[i];
        if (value >= 0) pos += value;
        else neg += value;
      }
      allValues.push(pos, neg);
    }
  } else {
    for (const dataset of req.datasets) {
      for (const value of dataset.values) allValues.push(value);
    }
  }
  let dataMin = Math.min(...allValues);
  let dataMax = Math.max(...allValues);
  if (req.chart === 'bar' || stacked) {
    dataMin = Math.min(0, dataMin);
    dataMax = Math.max(0, dataMax);
  } else if (dataMin === dataMax) {
    const pad = Math.abs(dataMin) > 0 ? Math.abs(dataMin) * 0.5 : 1;
    dataMin -= pad;
    dataMax += pad;
  } else {
    const pad = (dataMax - dataMin) * 0.08;
    dataMin -= pad;
    dataMax += pad;
  }
  return niceAxis(dataMin, dataMax, 5);
}

function buildAxesChart(req, axis, box) {
  const {
    left, top, plotW, plotH, font, palette, unit, rotate, maxChars,
    tickTexts, yTickFont,
  } = box;
  const { labels, datasets, chart } = req;
  const min = axis.min;
  const max = axis.max;
  const range = max - min;
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(range > 0) || !Number.isFinite(range)
      || !Number.isFinite(axis.step) || !(axis.step > 0)
      || !Number.isFinite(axis.count) || !Number.isInteger(axis.count)
      || axis.count < 1 || axis.count > MAX_AXIS_TICKS) {
    fail('chart : echelle Y invalide (bornes, pas ou graduation)');
  }
  const yOf = (value) => top + plotH - ((value - min) / range) * plotH;
  const parts = [];
  for (let i = 0; i <= axis.count && i <= MAX_AXIS_TICKS; i += 1) {
    const value = min + axis.step * i;
    if (value > max + axis.step * 0.001) break;
    const y = yOf(value);
    const isZero = Math.abs(value) < 1e-9;
    parts.push(`<line x1="${left}" y1="${y.toFixed(2)}" x2="${(left + plotW).toFixed(2)}" y2="${y.toFixed(2)}" stroke="${isZero ? '#cbd5e1' : '#e5e7eb'}" stroke-width="${isZero ? 1.4 : 1}"/>`);
    parts.push(`<line x1="${left - 5}" y1="${y.toFixed(2)}" x2="${left}" y2="${y.toFixed(2)}" stroke="#9ca3af" stroke-width="1"/>`);
    const txt = tickTexts[i] !== undefined ? tickTexts[i] : withUnit(formatAxisTick(value, box.tickFmt), unit);
    parts.push(`<text x="${(left - 10).toFixed(2)}" y="${(y + yTickFont * 0.36).toFixed(2)}" text-anchor="end" font-size="${yTickFont}" fill="#374151" ${font}>${escapeXml(txt)}</text>`);
  }
  const count = labels.length;
  const band = plotW / count;
  if (chart !== 'bar' && chart !== 'stacked-bar') {
    labels.forEach((_, index) => {
      const x = left + band * (index + 0.5);
      parts.push(`<line x1="${x.toFixed(2)}" y1="${top.toFixed(2)}" x2="${x.toFixed(2)}" y2="${(top + plotH).toFixed(2)}" stroke="#f1f5f9" stroke-width="1"/>`);
    });
  }
  parts.push(`<line x1="${left}" y1="${top.toFixed(2)}" x2="${left}" y2="${(top + plotH).toFixed(2)}" stroke="#94a3b8" stroke-width="1.5"/>`);
  parts.push(`<line x1="${left}" y1="${(top + plotH).toFixed(2)}" x2="${(left + plotW).toFixed(2)}" y2="${(top + plotH).toFixed(2)}" stroke="#94a3b8" stroke-width="1.5"/>`);
  labels.forEach((label, index) => {
    const x = left + band * (index + 0.5);
    const text = escapeXml(truncateLabel(label, maxChars));
    if (rotate) {
      const y = top + plotH + 16;
      parts.push(`<line x1="${x.toFixed(2)}" y1="${(top + plotH).toFixed(2)}" x2="${x.toFixed(2)}" y2="${(top + plotH + 5).toFixed(2)}" stroke="#94a3b8" stroke-width="1"/>`);
      parts.push(`<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" text-anchor="end" font-size="14" fill="#374151" transform="rotate(-30 ${x.toFixed(2)} ${y.toFixed(2)})" ${font}>${text}</text>`);
    } else {
      parts.push(`<line x1="${x.toFixed(2)}" y1="${(top + plotH).toFixed(2)}" x2="${x.toFixed(2)}" y2="${(top + plotH + 5).toFixed(2)}" stroke="#94a3b8" stroke-width="1"/>`);
      parts.push(`<text x="${x.toFixed(2)}" y="${(top + plotH + 22).toFixed(2)}" text-anchor="middle" font-size="14" fill="#374151" ${font}>${text}</text>`);
    }
  });
  if (chart === 'bar') {
    const zeroY = Math.max(top, Math.min(top + plotH, yOf(0)));
    const groupW = band * 0.72;
    const seriesCount = datasets.length;
    const barW = Math.max(1.5, groupW / seriesCount);
    datasets.forEach((dataset, di) => {
      const color = palette[di % palette.length];
      dataset.values.forEach((value, index) => {
        if (value === 0) return;
        const cx = left + band * (index + 0.5);
        const x = cx - groupW / 2 + di * barW;
        const y = yOf(value);
        const yTop = Math.min(y, zeroY);
        const height = Math.max(1, Math.abs(zeroY - y));
        parts.push(`<rect x="${x.toFixed(2)}" y="${yTop.toFixed(2)}" width="${Math.max(1, barW - 1).toFixed(2)}" height="${height.toFixed(2)}" fill="${color}" rx="2"/>`);
      });
    });
  } else if (chart === 'stacked-bar') {
    const zeroY = yOf(0);
    const groupW = band * 0.68;
    labels.forEach((_, index) => {
      let posY = zeroY;
      let negY = zeroY;
      datasets.forEach((dataset, di) => {
        const value = dataset.values[index];
        if (value === 0) return;
        const color = palette[di % palette.length];
        const height = (Math.abs(value) / range) * plotH;
        const x = left + band * (index + 0.5) - groupW / 2;
        if (value > 0) {
          const y = posY - height;
          parts.push(`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${groupW.toFixed(2)}" height="${Math.max(1, height).toFixed(2)}" fill="${color}" stroke="#ffffff" stroke-width="1"/>`);
          posY = y;
        } else {
          parts.push(`<rect x="${x.toFixed(2)}" y="${negY.toFixed(2)}" width="${groupW.toFixed(2)}" height="${Math.max(1, height).toFixed(2)}" fill="${color}" stroke="#ffffff" stroke-width="1"/>`);
          negY += height;
        }
      });
    });
  } else {
    const baseY = min <= 0 && max >= 0 ? yOf(0) : top + plotH;
    if (chart === 'area') {
      datasets.forEach((dataset, di) => {
        const color = palette[di % palette.length];
        const points = dataset.values.map((value, index) => [
          left + band * (index + 0.5),
          yOf(value),
        ]);
        if (points.length > 1) {
          const line = points
            .map((point, index) => `${index === 0 ? 'M' : 'L'}${point[0].toFixed(2)} ${point[1].toFixed(2)}`)
            .join(' ');
          const area = `${line} L${points[points.length - 1][0].toFixed(2)} ${baseY.toFixed(2)} L${points[0][0].toFixed(2)} ${baseY.toFixed(2)} Z`;
          parts.push(`<path d="${area}" fill="${color}" fill-opacity="0.22" stroke="none"/>`);
        }
      });
    }
    datasets.forEach((dataset, di) => {
      const color = palette[di % palette.length];
      const points = dataset.values.map((value, index) => [
        left + band * (index + 0.5),
        yOf(value),
      ]);
      if (points.length > 1) {
        const dAttr = points
          .map((point, index) => `${index === 0 ? 'M' : 'L'}${point[0].toFixed(2)} ${point[1].toFixed(2)}`)
          .join(' ');
        parts.push(`<path d="${dAttr}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`);
      }
      points.forEach((point) => {
        parts.push(`<circle cx="${point[0].toFixed(2)}" cy="${point[1].toFixed(2)}" r="4.5" fill="${color}" stroke="#ffffff" stroke-width="1.5"/>`);
      });
    });
  }
  return parts.join('\n');
}

function buildPie(req, cfg, box) {
  const {
    left, top, plotW, plotH, font, palette, showLegend,
  } = box;
  const dataset = req.datasets[0];
  const { labels } = req;
  const values = dataset.values.map((value) => (value > 0 ? value : 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) fail('chart pie : la somme des valeurs doit etre strictement positive');
  const isDoughnut = req.chart === 'doughnut';
  const unit = cfg.unit;
  let legendW = 0;
  if (showLegend) legendW = Math.min(plotW * 0.48, 420);
  const pieAreaW = plotW - legendW;
  const cx = left + pieAreaW / 2;
  const cy = top + plotH / 2;
  const radius = Math.max(20, Math.min(pieAreaW * 0.42, plotH * 0.42));
  const parts = [];
  let angle = -Math.PI / 2;
  values.forEach((value, index) => {
    if (value <= 0) return;
    const sweep = (value / total) * Math.PI * 2;
    const color = palette[index % palette.length];
    if (sweep >= Math.PI * 2 - 1e-6) {
      parts.push(`<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${radius.toFixed(2)}" fill="${color}"/>`);
    } else {
      const x1 = cx + radius * Math.cos(angle);
      const y1 = cy + radius * Math.sin(angle);
      const x2 = cx + radius * Math.cos(angle + sweep);
      const y2 = cy + radius * Math.sin(angle + sweep);
      const large = sweep > Math.PI ? 1 : 0;
      parts.push(`<path d="M${cx.toFixed(2)} ${cy.toFixed(2)} L${x1.toFixed(2)} ${y1.toFixed(2)} A${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${color}" stroke="#ffffff" stroke-width="2"/>`);
    }
    angle += sweep;
  });
  if (isDoughnut) {
    const inner = radius * 0.56;
    parts.push(`<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${inner.toFixed(2)}" fill="#ffffff" stroke="#e5e7eb" stroke-width="1"/>`);
    if (inner >= 58) {
      const totalFont = Math.max(12, Math.min(22, inner * 0.26));
      parts.push(`<text x="${cx.toFixed(2)}" y="${(cy + totalFont * 0.1).toFixed(2)}" text-anchor="middle" font-size="${totalFont.toFixed(1)}" font-weight="bold" fill="#111827" ${font}>${escapeXml(withUnit(formatNumber(total, 1), unit))}</text>`);
      parts.push(`<text x="${cx.toFixed(2)}" y="${(cy + totalFont * 0.1 + totalFont * 0.95).toFixed(2)}" text-anchor="middle" font-size="${Math.max(9, Math.round(totalFont * 0.52))}" fill="#6b7280" ${font}>total</text>`);
    }
  }
  if (showLegend) {
    const lineHeight = Math.min(30, plotH / Math.max(1, labels.length));
    const fontSize = Math.max(10, Math.min(16, lineHeight * 0.6));
    const charW = fontSize * 0.55;
    const maxAbs = Math.max(...dataset.values.map((value) => Math.abs(value)));
    const sample = `${withUnit(formatNumber(maxAbs, 1), unit)} (100%)`;
    const swatch = lineHeight * 0.55;
    const reserved = swatch + 8 + Array.from(sample).length * charW + 10;
    const labelMaxDigits = Math.max(4, Math.min(28, Math.floor((legendW - reserved) / charW)));
    const lx = left + pieAreaW + 20;
    const startY = top + (plotH - labels.length * lineHeight) / 2 + lineHeight * 0.7;
    labels.forEach((label, index) => {
      const y = startY + index * lineHeight;
      const color = palette[index % palette.length];
      const value = dataset.values[index];
      const pct = (Math.max(0, value) / total) * 100;
      parts.push(`<rect x="${lx.toFixed(2)}" y="${(y - swatch * 0.8).toFixed(2)}" width="${swatch.toFixed(2)}" height="${swatch.toFixed(2)}" fill="${color}"/>`);
      const text = `${truncateLabel(label, labelMaxDigits)} — ${withUnit(formatNumber(value, 1), unit)} (${formatNumber(pct, 1)}%)`;
      parts.push(`<text x="${(lx + swatch + 8).toFixed(2)}" y="${y.toFixed(2)}" font-size="${fontSize.toFixed(1)}" fill="#374151" ${font}>${escapeXml(text)}</text>`);
    });
  }
  return parts.join('\n');
}

export function buildChartSvg(req) {
  const cfg = chartConfig(req);
  const width = cfg.width;
  const height = cfg.height;
  const palette = cfg.palette;
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>`);
  const font = 'font-family="DejaVu Sans, Arial, sans-serif"';
  const titleSize = Math.max(16, Math.min(30, Math.round(30 * Math.min(1, width / 1280))));
  let cursorY = 16;
  if (cfg.title) {
    const maxTitleChars = Math.max(8, Math.floor((width - 60) / (titleSize * 0.6)));
    const titleText = truncateLabel(cfg.title, maxTitleChars);
    parts.push(`<text x="${(width / 2).toFixed(2)}" y="${(cursorY + titleSize).toFixed(2)}" text-anchor="middle" font-size="${titleSize}" font-weight="bold" fill="#111827" ${font}>${escapeXml(titleText)}</text>`);
    cursorY += titleSize + 18;
  }
  const isPie = req.chart === 'pie' || req.chart === 'doughnut';
  const hasAnyLabel = req.datasets.length > 1
    || req.datasets.some((dataset) => typeof dataset.label === 'string' && dataset.label.length > 0);
  let showLegend;
  if (cfg.legend !== null) showLegend = cfg.legend;
  else showLegend = isPie ? true : hasAnyLabel;
  if (!isPie && showLegend) {
    const items = req.datasets.map((dataset, index) => (
      typeof dataset.label === 'string' && dataset.label.length > 0
        ? dataset.label
        : `serie ${index + 1}`
    ));
    const fs = 14;
    const maxWidth = width - 80;
    let x = 40;
    let row = 0;
    const entries = [];
    items.forEach((label, index) => {
      const short = truncateLabel(label, 28);
      const entryW = 20 + Array.from(short).length * fs * 0.6 + 28;
      if (x + entryW > 40 + maxWidth && x > 40) {
        row += 1;
        x = 40;
      }
      entries.push({ x, y: cursorY + row * 24 + 12, short, color: palette[index % palette.length] });
      x += entryW;
    });
    const legendHeight = (row + 1) * 24;
    entries.forEach((entry) => {
      parts.push(`<rect x="${entry.x.toFixed(2)}" y="${(entry.y - 11).toFixed(2)}" width="14" height="14" fill="${entry.color}"/>`);
      parts.push(`<text x="${(entry.x + 20).toFixed(2)}" y="${(entry.y + 1).toFixed(2)}" font-size="14" fill="#374151" ${font}>${escapeXml(entry.short)}</text>`);
    });
    cursorY += legendHeight + 8;
  }
  if (isPie) {
    const left = 40;
    const top = cursorY + 10;
    const plotW = width - left - 40;
    const plotH = height - top - 24;
    if (plotH < 80 || plotW < 120) fail('chart : zone de trace trop petite');
    parts.push(buildPie(req, cfg, {
      left, top, plotW, plotH, font, palette, showLegend,
    }));
  } else {
    const axis = computeAxisRange(req);
    const tickFmt = tickFormat(axis.step);
    const tickValues = [];
    for (let i = 0; i <= axis.count && i <= MAX_AXIS_TICKS; i += 1) {
      const value = axis.min + axis.step * i;
      if (value > axis.max + axis.step * 0.001) break;
      tickValues.push(value);
    }
    let tickTexts = tickValues.map((value) => withUnit(formatAxisTick(value, tickFmt), cfg.unit));
    let maxTickChars = Math.max(...tickTexts.map((txt) => Array.from(txt).length), 0);
    const yLabelWidth = cfg.yLabel ? 26 : 0;
    const maxLeft = Math.max(110, Math.min(Math.round(width * 0.42), width - 152));
    const labelBudget = Math.max(40, maxLeft - 22 - yLabelWidth);
    let yTickFont = 14;
    if (maxTickChars * (yTickFont * 0.58) > labelBudget) {
      yTickFont = Math.max(9, Math.floor(labelBudget / Math.max(1, maxTickChars) / 0.58));
      const fitChars = Math.max(4, Math.floor(labelBudget / (yTickFont * 0.58)));
      tickTexts = tickTexts.map((txt) => truncateLabel(txt, fitChars));
      maxTickChars = Math.max(...tickTexts.map((txt) => Array.from(txt).length), 0);
    }
    const left = Math.min(
      maxLeft,
      Math.max(64, 22 + maxTickChars * (yTickFont * 0.58) + yLabelWidth),
    );
    const right = 32;
    const plotW = width - left - right;
    const count = req.labels.length;
    const band = plotW / count;
    const charW = 14 * 0.58;
    const maxNonRotated = Math.max(4, Math.floor((band - 8) / charW));
    const longest = Math.max(...req.labels.map((label) => Array.from(label).length));
    const rotate = count > 6 || longest > maxNonRotated;
    let maxChars = rotate ? 24 : maxNonRotated;
    if (rotate) {
      if (count > 25) maxChars = Math.min(maxChars, 5);
      else if (count > 15) maxChars = Math.min(maxChars, 8);
      else if (count > 10) maxChars = Math.min(maxChars, 12);
    }
    let tickHeight = 28;
    if (rotate) {
      const longestTrunc = Math.min(longest, maxChars);
      tickHeight = Math.min(110, Math.max(36, Math.round(longestTrunc * charW * 0.5) + 26));
    }
    const xLabelHeight = cfg.xLabel ? 26 : 0;
    const bottom = 18 + tickHeight + xLabelHeight;
    const top = cursorY + 10;
    const plotH = height - top - bottom;
    if (plotH < 80 || plotW < 80) fail('chart : zone de trace trop petite');
    const box = {
      left,
      top,
      plotW,
      plotH,
      font,
      palette,
      unit: cfg.unit,
      tickFmt,
      tickTexts,
      yTickFont,
      rotate,
      maxChars,
    };
    parts.push(buildAxesChart(req, axis, box));
    if (cfg.xLabel) {
      const maxL = Math.max(8, Math.floor(plotW / 9));
      parts.push(`<text x="${(left + plotW / 2).toFixed(2)}" y="${(height - 10).toFixed(2)}" text-anchor="middle" font-size="15" font-weight="bold" fill="#374151" ${font}>${escapeXml(truncateLabel(cfg.xLabel, maxL))}</text>`);
    }
    if (cfg.yLabel) {
      const maxL = Math.max(8, Math.floor(plotH / 9));
      const cy = top + plotH / 2;
      parts.push(`<text x="18" y="${cy.toFixed(2)}" text-anchor="middle" font-size="15" font-weight="bold" fill="#374151" transform="rotate(-90 18 ${cy.toFixed(2)})" ${font}>${escapeXml(truncateLabel(cfg.yLabel, maxL))}</text>`);
    }
  }
  parts.push('</svg>');
  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// Chromium / Playwright helpers (offline, JS disabled, routes blocked)
// ---------------------------------------------------------------------------

let sharedBrowser = null;

async function getBrowser() {
  if (sharedBrowser) return sharedBrowser;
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
  try {
    sharedBrowser = await chromium.launch({ headless: true, args: rootArgs });
  } catch (err) {
    fail('impossible de lancer Chromium (playwright) : ' + ((err && err.message) || err));
  }
  return sharedBrowser;
}

async function closeBrowser() {
  if (sharedBrowser) {
    const browser = sharedBrowser;
    sharedBrowser = null;
    await browser.close().catch(() => {});
  }
}

async function installLocalOnlyRoutes(context, allowRoot = null) {
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (/^(data|blob):/i.test(url)) return route.continue();
    if (/^about:blank(?:[?#].*)?$/i.test(url)) return route.continue();
    if (allowRoot && /^file:/i.test(url)) {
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
      if (!resolved.startsWith(allowRoot + path.sep)) return route.abort();
      let st;
      try {
        st = await fs.stat(resolved);
      } catch {
        return route.abort();
      }
      if (!st.isFile() || st.size > MAX_ASSET_BYTES) return route.abort();
      let body;
      try {
        body = await fs.readFile(resolved);
      } catch {
        return route.abort();
      }
      return route.fulfill({
        status: 200,
        body,
        headers: {
          'content-type': mimeForExt(path.extname(resolved).slice(1)),
          'content-security-policy': PAGE_CSP,
        },
      });
    }
    return route.abort();
  });
  if (typeof context.routeWebSocket === 'function') {
    await context.routeWebSocket('**/*', (ws) =>
      ws.close({ code: 1008, reason: 'reseau interdit' }).catch(() => {}),
    );
  }
}

async function fontsReady(page) {
  await page
    .evaluate(async () => {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
    })
    .catch(() => {});
}

async function captureHtml(html, {
  width, height, scale = 1, fullPage = false,
}) {
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    javaScriptEnabled: false,
  });
  try {
    await context.setOffline(true);
    await installLocalOnlyRoutes(context, null);
    const page = await context.newPage();
    try {
      await page.setContent(html, { waitUntil: 'load', timeout: 30000 });
    } catch (err) {
      fail(`rendu impossible : ${(err && err.message) || err}`);
    }
    await fontsReady(page);
    try {
      if (fullPage) return await page.screenshot({ fullPage: true, type: 'png' });
      return await page.screenshot({
        type: 'png',
        clip: { x: 0, y: 0, width, height },
      });
    } catch (err) {
      fail(`capture impossible : ${(err && err.message) || err}`);
    }
  } finally {
    await context.close().catch(() => {});
  }
}

async function capturePreviewHtml(fileReal, outDir, { width, scale, fullPage }) {
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width, height: 800 },
    deviceScaleFactor: scale,
    javaScriptEnabled: false,
  });
  try {
    await context.setOffline(true);
    await installLocalOnlyRoutes(context, outDir);
    const page = await context.newPage();
    try {
      await page.goto(pathToFileURL(fileReal).href, { waitUntil: 'load', timeout: 30000 });
    } catch (err) {
      fail(`chargement impossible : ${fileReal} (${(err && err.message) || err})`);
    }
    await fontsReady(page);
    if (fullPage) {
      let metrics;
      try {
        metrics = await page.evaluate(() => {
          const de = document.documentElement;
          const body = document.body;
          const w = Math.max(
            de ? de.scrollWidth : 0,
            body ? body.scrollWidth : 0,
            window.innerWidth || 0,
          );
          const h = Math.max(
            de ? de.scrollHeight : 0,
            body ? body.scrollHeight : 0,
            window.innerHeight || 0,
          );
          return { w, h };
        });
      } catch (err) {
        fail(`apercu : dimensions de la page illisibles : ${(err && err.message) || err}`);
      }
      if (!metrics
          || !Number.isFinite(metrics.w) || !Number.isFinite(metrics.h)
          || metrics.w <= 0 || metrics.h <= 0) {
        fail('apercu : dimensions de la page invalides');
      }
      const outW = Math.ceil(metrics.w * scale);
      const outH = Math.ceil(metrics.h * scale);
      if (outW > MAX_OUTPUT_SIDE || outH > MAX_OUTPUT_SIDE) {
        fail(`page trop grande (${metrics.w}x${metrics.h} px x ${scale} = ${outW}x${outH}, max ${MAX_OUTPUT_SIDE} px par cote) : reduire width/scale ou simplifier la page`);
      }
    }
    const title = await page.title().catch(() => '');
    try {
      if (fullPage) return { buffer: await page.screenshot({ fullPage: true, type: 'png' }), title };
      return {
        buffer: await page.screenshot({
          type: 'png',
          clip: { x: 0, y: 0, width, height: 800 },
        }),
        title,
      };
    } catch (err) {
      fail(`capture impossible : ${(err && err.message) || err}`);
    }
  } finally {
    await context.close().catch(() => {});
  }
}

function verifyPngBuffer(buffer, label) {
  const dims = imageDimensions(buffer, 'png');
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    fail(`${label} : dimensions PNG illisibles`);
  }
  if (dims.width > MAX_OUTPUT_SIDE || dims.height > MAX_OUTPUT_SIDE) {
    fail(`${label} : dimensions PNG hors bornes (${dims.width}x${dims.height}, max ${MAX_OUTPUT_SIDE} px par cote)`);
  }
  return dims;
}

async function verifyPngFileDimensions(outPath, label) {
  let header;
  try {
    const handle = await fs.open(outPath, 'r');
    try {
      header = Buffer.alloc(24);
      const { bytesRead } = await handle.read(header, 0, 24, 0);
      if (bytesRead < 24) header = null;
    } finally {
      await handle.close().catch(() => {});
    }
  } catch (err) {
    fail(`${label} : lecture PNG impossible : ${(err && err.message) || err}`);
  }
  const dims = header ? imageDimensions(header, 'png') : null;
  if (!dims || dims.width <= 0 || dims.height <= 0) fail(`${label} : dimensions PNG illisibles`);
  if (dims.width > MAX_OUTPUT_SIDE || dims.height > MAX_OUTPUT_SIDE) {
    fail(`${label} : dimensions PNG hors bornes (${dims.width}x${dims.height}, max ${MAX_OUTPUT_SIDE} px par cote)`);
  }
  return dims;
}

async function writePng(buffer, outPath, label) {
  try {
    await fs.writeFile(outPath, buffer, { flag: 'wx' });
  } catch (err) {
    if (err && err.code === 'EEXIST') fail(`${label} : fichier deja present: ${outPath}`);
    fail(`${label} : ecriture impossible : ${(err && err.message) || err}`);
  }
  await verifyOutput(outPath, label);
}

async function renderHtmlToPng(html, outPath, width, height, scale = 1) {
  const buffer = await captureHtml(html, { width, height, scale });
  verifyPngBuffer(buffer, 'image PNG');
  await writePng(buffer, outPath, 'image PNG');
}

async function renderChartPng(req, outPath) {
  const cfg = chartConfig(req);
  if (cfg.width * cfg.scale > MAX_OUTPUT_SIDE || cfg.height * cfg.scale > MAX_OUTPUT_SIDE) {
    fail('chart : sortie au-dela de 4096 px');
  }
  const svg = buildChartSvg(req);
  const buffer = await captureHtml(documentHtml(svg), {
    width: cfg.width,
    height: cfg.height,
    scale: cfg.scale,
  });
  verifyPngBuffer(buffer, 'chart');
  await writePng(buffer, outPath, 'image PNG');
}

// ---------------------------------------------------------------------------
// PPTX (PptxGenJS, 16:9)
// ---------------------------------------------------------------------------

const PPTX_W = 13.333;
const PPTX_H = 7.5;

function hexColor(value) {
  return String(value).replace('#', '').toUpperCase();
}

function themeOf(req) {
  if (typeof req.theme === 'string' && has(THEMES, req.theme)) {
    return { ...THEMES[req.theme] };
  }
  const t = isObject(req.theme) ? req.theme : {};
  return {
    primary: has(t, 'primary') ? t.primary : '#1d4ed8',
    accent: has(t, 'accent') ? t.accent : '#f59e0b',
    background: has(t, 'background') ? t.background : '#ffffff',
    text: has(t, 'text') ? t.text : '#111827',
    font: has(t, 'font') ? t.font : 'Inter',
  };
}

function contrastText(colorHex) {
  const raw = hexColor(colorHex);
  const r = Number.parseInt(raw.slice(0, 2), 16) || 0;
  const g = Number.parseInt(raw.slice(2, 4), 16) || 0;
  const b = Number.parseInt(raw.slice(4, 6), 16) || 0;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.6 ? '111827' : 'FFFFFF';
}

function mixHex(colorA, colorB, weightA = 0.5) {
  const a = hexColor(colorA);
  const b = hexColor(colorB);
  const w = Math.max(0, Math.min(1, weightA));
  const raw = [0, 2, 4].map((start) => {
    const va = Number.parseInt(a.slice(start, start + 2), 16) || 0;
    const vb = Number.parseInt(b.slice(start, start + 2), 16) || 0;
    return Math.round(va * w + vb * (1 - w)).toString(16).padStart(2, '0');
  });
  return raw.join('').toUpperCase();
}

const BULLET_GLYPHS = ['2022', '2013', '00B7'];

function bulletFontSizeFor(baseSize, level) {
  return Math.max(10, baseSize - level * 2);
}

function normalizeBullets(bullets) {
  return (bullets || []).map((bullet) => (
    typeof bullet === 'string'
      ? { text: bullet, level: 0 }
      : { text: bullet.text, level: has(bullet, 'level') ? bullet.level : 0 }
  ));
}

function estimateBulletFontSize(bullets, widthIn, heightIn, maxSize = 20) {
  const candidates = [20, 18, 17, 16, 14, 12, 11, 10].filter((size) => size <= maxSize);
  if (candidates.length === 0) candidates.push(maxSize);
  for (const size of candidates) {
    let totalLines = 0;
    for (const bullet of bullets) {
      const level = Math.min(bullet.level, 2);
      const bulletSize = bulletFontSizeFor(size, level);
      const indentIn = 0.32 + level * 0.32;
      const avail = Math.max(1, widthIn - indentIn);
      const charW = (bulletSize / 72) * 0.52;
      const perLine = Math.max(8, Math.floor(avail / charW));
      totalLines += Math.max(1, Math.ceil(Array.from(bullet.text).length / perLine));
    }
    const lineH = (size * 1.35) / 72;
    const spacing = (bullets.length * 5) / 72;
    if (totalLines * lineH + spacing <= heightIn) return size;
  }
  return 10;
}

function addBulletsText(pptx, slide, bullets, box, theme, maxSize = 20) {
  if (!bullets || bullets.length === 0) return;
  const normalized = normalizeBullets(bullets);
  const fontSize = estimateBulletFontSize(normalized, box.w, box.h, maxSize);
  const runs = normalized.map((bullet) => {
    const level = Math.min(bullet.level, 2);
    return {
      text: bullet.text,
      options: {
        bullet: {
          type: 'bullet',
          characterCode: BULLET_GLYPHS[level],
          indent: 12 + level * 6,
        },
        indentLevel: level,
        fontSize: bulletFontSizeFor(fontSize, level),
        breakLine: true,
        paraSpaceAfter: 6,
      },
    };
  });
  slide.addText(runs, {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    fontFace: theme.font,
    fontSize,
    color: hexColor(theme.text),
    valign: 'top',
    margin: 0,
    fit: 'shrink',
    lineSpacingMultiple: 1.08,
  });
}

function addTitle(slide, title, theme) {
  if (typeof title !== 'string' || title.length === 0) return;
  const len = Array.from(title).length;
  let fontSize = 28;
  if (len > 120) fontSize = 20;
  else if (len > 70) fontSize = 22;
  else if (len > 40) fontSize = 24;
  slide.addText(title, {
    x: 0.65,
    y: 0.36,
    w: 12.03,
    h: 0.85,
    fontFace: theme.font,
    fontSize,
    bold: true,
    color: hexColor(theme.primary),
    valign: 'middle',
    align: 'left',
    margin: 0,
    fit: 'shrink',
  });
}

function bodyBox(slideReq) {
  const hasTitle = typeof slideReq.title === 'string' && slideReq.title.length > 0;
  const y = hasTitle ? 1.42 : 0.5;
  return { x: 0.65, y, w: 12.03, h: 6.9 - y };
}

function fitContain(imgW, imgH, box) {
  const ratio = Math.min(box.w / imgW, box.h / imgH);
  const w = imgW * ratio;
  const h = imgH * ratio;
  return {
    x: box.x + (box.w - w) / 2,
    y: box.y + (box.h - h) / 2,
    w,
    h,
  };
}

function addCoverSlide(pptx, req, theme) {
  const slide = pptx.addSlide();
  const bg = hexColor(theme.background);
  const primary = hexColor(theme.primary);
  const accent = hexColor(theme.accent);
  const textCol = hexColor(theme.text);
  slide.background = { color: bg };
  slide.addShape(pptx.ShapeType.rect, {
    x: 0, y: 0, w: 0.35, h: PPTX_H, fill: { color: primary }, line: { type: 'none' },
  });
  slide.addShape(pptx.ShapeType.rect, {
    x: 0, y: PPTX_H - 1.15, w: PPTX_W, h: 0.12, fill: { color: accent }, line: { type: 'none' },
  });
  const titleLen = Array.from(req.title).length;
  const titleSize = titleLen > 120 ? 30 : (titleLen > 60 ? 36 : 44);
  slide.addText(req.title, {
    x: 0.9,
    y: 2.05,
    w: 11.6,
    h: 1.75,
    fontFace: theme.font,
    fontSize: titleSize,
    bold: true,
    color: textCol,
    align: 'center',
    valign: 'middle',
    margin: 0,
    fit: 'shrink',
  });
  slide.addShape(pptx.ShapeType.rect, {
    x: PPTX_W / 2 - 0.55,
    y: 4.05,
    w: 1.1,
    h: 0.07,
    fill: { color: accent },
    line: { type: 'none' },
  });
  if (typeof req.subtitle === 'string' && req.subtitle.length > 0) {
    slide.addText(req.subtitle, {
      x: 0.9,
      y: 4.35,
      w: 11.6,
      h: 0.95,
      fontFace: theme.font,
      fontSize: 22,
      color: textCol,
      align: 'center',
      valign: 'middle',
      margin: 0,
      fit: 'shrink',
    });
  }
}

const CONTENT_MASTER = 'ATELIER_CONTENT';

function defineContentMaster(pptx, theme) {
  const primary = hexColor(theme.primary);
  const accent = hexColor(theme.accent);
  const textCol = hexColor(theme.text);
  pptx.defineSlideMaster({
    title: CONTENT_MASTER,
    background: { color: hexColor(theme.background) },
    objects: [
      {
        rect: {
          x: 0, y: 0, w: PPTX_W, h: 0.12,
          fill: { color: accent }, line: { type: 'none' },
        },
      },
      {
        rect: {
          x: 0, y: 0, w: 2.4, h: 0.12,
          fill: { color: primary }, line: { type: 'none' },
        },
      },
      {
        rect: {
          x: 0.65,
          y: 7.08,
          w: 12.03,
          h: 0.012,
          fill: { color: textCol, transparency: 78 },
          line: { type: 'none' },
        },
      },
    ],
  });
}

function addSlideChrome(slide, theme, pageNumber, pageTotal) {
  const textCol = hexColor(theme.text);
  slide.addText(`${pageNumber} / ${pageTotal}`, {
    x: 11.35,
    y: 7.12,
    w: 1.33,
    h: 0.26,
    fontFace: theme.font,
    fontSize: 10,
    align: 'right',
    color: textCol,
    margin: 0,
    valign: 'middle',
  });
}

async function prepareSlideImage(slideReq, outDir) {
  if (has(slideReq, 'svg')) {
    const dims = svgRenderSize(slideReq.svg);
    const buffer = await captureHtml(documentHtml(slideReq.svg), {
      width: dims.width,
      height: dims.height,
      scale: 1,
    });
    return {
      data: `image/png;base64,${buffer.toString('base64')}`,
      width: dims.width,
      height: dims.height,
    };
  }
  const asset = await readSessionAsset(outDir, slideReq.file, IMAGE_EXTS, 'slide.file');
  if (asset.ext === 'svg') {
    const text = asset.buffer.toString('utf8');
    const dims = svgRenderSize(text);
    const buffer = await captureHtml(documentHtml(text), {
      width: dims.width,
      height: dims.height,
      scale: 1,
    });
    return {
      data: `image/png;base64,${buffer.toString('base64')}`,
      width: dims.width,
      height: dims.height,
    };
  }
  const dims = imageDimensions(asset.buffer, asset.ext);
  if (!dims) fail(`slide.file : dimensions image illisibles : ${slideReq.file}`);
  return {
    data: `${mimeForExt(asset.ext)};base64,${asset.buffer.toString('base64')}`,
    width: dims.width,
    height: dims.height,
  };
}

function tableLayout(headers, rows, widthIn, heightIn) {
  const cols = headers.length;
  const colW = widthIn / cols;
  const all = [headers, ...rows];
  for (const fontSize of [16, 14, 13, 12, 11, 10, 9, 8, 7, 6]) {
    const margin = fontSize >= 9 ? 0.06 : 0.03;
    const padY = fontSize >= 9 ? 0.1 : 0.07;
    const charW = (fontSize / 72) * 0.58;
    const perLine = Math.max(6, Math.floor((colW - margin * 2 - 0.04) / charW));
    const rowH = [];
    let total = 0;
    for (const row of all) {
      let maxLines = 1;
      for (const cell of row) {
        maxLines = Math.max(maxLines, Math.ceil(Array.from(cell).length / perLine));
      }
      const h = maxLines * ((fontSize * 1.32) / 72) + padY;
      rowH.push(h);
      total += h;
    }
    if (total <= heightIn) return { fontSize, colW, rowH, margin };
  }
  return null;
}

function addTableSlide(slide, slideReq, theme, box, pptx) {
  const headers = slideReq.headers;
  const rows = slideReq.rows;
  const layout = tableLayout(headers, rows, box.w, box.h);
  if (!layout) {
    fail('slide.table : contenu trop volumineux pour tenir sur une diapositive (reduire cellules, lignes ou colonnes)');
  }
  const primary = hexColor(theme.primary);
  const textCol = hexColor(theme.text);
  const bg = hexColor(theme.background);
  const headerText = contrastText(theme.primary);
  const borderColor = mixHex(theme.text, theme.background, 0.35);
  const headerRow = headers.map((cell) => ({
    text: cell,
    options: {
      bold: true,
      color: headerText,
      fill: { color: primary },
      align: 'left',
      valign: 'middle',
    },
  }));
  const bodyRows = rows.map((row, rowIndex) => row.map((cell) => ({
    text: cell,
    options: {
      color: textCol,
      fill: rowIndex % 2 === 0
        ? { color: bg }
        : { color: primary, transparency: 88 },
      align: 'left',
      valign: 'middle',
    },
  })));
  const tableOpts = {
    x: box.x,
    y: box.y,
    w: box.w,
    colW: layout.colW,
    fontFace: theme.font,
    fontSize: layout.fontSize,
    color: textCol,
    border: { type: 'solid', pt: 0.75, color: borderColor },
    autoPage: false,
    valign: 'middle',
    margin: layout.margin,
    rowH: layout.rowH,
  };
  slide.addTable([headerRow, ...bodyRows], tableOpts);
}

async function addContentSlide(pptx, slideReq, layout, theme, outDir, pageNumber, pageTotal) {
  const slide = pptx.addSlide({ masterName: CONTENT_MASTER });
  const font = theme.font;
  const primary = hexColor(theme.primary);
  const accent = hexColor(theme.accent);
  const textCol = hexColor(theme.text);
  addSlideChrome(slide, theme, pageNumber, pageTotal);
  if (has(slideReq, 'notes')) slide.addNotes(slideReq.notes);
  const box = bodyBox(slideReq);

  if (layout === 'title') {
    const len = Array.from(slideReq.title).length;
    const fontSize = len > 100 ? 28 : (len > 40 ? 34 : 40);
    slide.addText(slideReq.title, {
      x: 0.9,
      y: 2.35,
      w: 11.53,
      h: 1.85,
      fontFace: font,
      fontSize,
      bold: true,
      color: primary,
      align: 'center',
      valign: 'middle',
      margin: 0,
      fit: 'shrink',
    });
    slide.addShape(pptx.ShapeType.rect, {
      x: PPTX_W / 2 - 0.55,
      y: 4.45,
      w: 1.1,
      h: 0.07,
      fill: { color: accent },
      line: { type: 'none' },
    });
    return;
  }

  if (layout === 'section') {
    slide.addShape(pptx.ShapeType.rect, {
      x: 0, y: 0, w: 0.35, h: PPTX_H, fill: { color: primary }, line: { type: 'none' },
    });
    const len = Array.from(slideReq.title).length;
    const fontSize = len > 100 ? 26 : (len > 40 ? 32 : 36);
    slide.addText(slideReq.title, {
      x: 0.95,
      y: 2.4,
      w: 11.4,
      h: 1.7,
      fontFace: font,
      fontSize,
      bold: true,
      color: primary,
      align: 'left',
      valign: 'middle',
      margin: 0,
      fit: 'shrink',
    });
    slide.addShape(pptx.ShapeType.rect, {
      x: 0.98, y: 4.25, w: 1.4, h: 0.08, fill: { color: accent }, line: { type: 'none' },
    });
    return;
  }

  addTitle(slide, slideReq.title, theme);

  if (layout === 'bullets') {
    addBulletsText(pptx, slide, slideReq.bullets || [], box, theme, 20);
    return;
  }

  if (layout === 'two-columns') {
    const columns = slideReq.columns;
    const gap = 0.3;
    const colW = (box.w - gap * (columns.length - 1)) / columns.length;
    columns.forEach((column, index) => {
      const x = box.x + index * (colW + gap);
      slide.addShape(pptx.ShapeType.roundRect, {
        x,
        y: box.y,
        w: colW,
        h: box.h,
        rectRadius: 0.06,
        fill: { color: primary, transparency: 93 },
        line: { color: mixHex(theme.primary, theme.background, 0.55), width: 1 },
      });
      let bulletY = box.y + 0.18;
      let bulletH = box.h - 0.36;
      if (has(column, 'title')) {
        slide.addText(column.title, {
          x: x + 0.2,
          y: box.y + 0.16,
          w: colW - 0.4,
          h: 0.62,
          fontFace: font,
          fontSize: 18,
          bold: true,
          color: primary,
          valign: 'middle',
          margin: 0,
          fit: 'shrink',
        });
        bulletY = box.y + 0.85;
        bulletH = box.h - 1.05;
      }
      addBulletsText(
        pptx,
        slide,
        column.bullets,
        { x: x + 0.2, y: bulletY, w: colW - 0.4, h: bulletH },
        theme,
        17,
      );
    });
    return;
  }

  if (layout === 'image') {
    const image = await prepareSlideImage(slideReq, outDir);
    const hasCaption = has(slideReq, 'caption') && slideReq.caption.length > 0;
    const imageBox = {
      x: box.x + 0.15,
      y: box.y,
      w: box.w - 0.3,
      h: hasCaption ? box.h - 0.55 : box.h,
    };
    const fit = fitContain(image.width, image.height, imageBox);
    slide.addImage({ data: image.data, ...fit });
    if (hasCaption) {
      slide.addText(slideReq.caption, {
        x: box.x,
        y: box.y + box.h - 0.45,
        w: box.w,
        h: 0.4,
        fontFace: font,
        fontSize: 14,
        italic: true,
        color: textCol,
        align: 'center',
        valign: 'middle',
        margin: 0,
        fit: 'shrink',
      });
    }
    return;
  }

  if (layout === 'image-text') {
    const image = await prepareSlideImage(slideReq, outDir);
    const hasCaption = has(slideReq, 'caption') && slideReq.caption.length > 0;
    const gap = 0.35;
    const imageW = (box.w - gap) * 0.45;
    const textW = box.w - gap - imageW;
    const captionH = hasCaption ? 0.5 : 0;
    const imageBox = { x: box.x, y: box.y, w: imageW, h: box.h - captionH };
    const fit = fitContain(image.width, image.height, imageBox);
    slide.addImage({ data: image.data, ...fit });
    if (hasCaption) {
      slide.addText(slideReq.caption, {
        x: imageBox.x,
        y: box.y + box.h - 0.45,
        w: imageW,
        h: 0.4,
        fontFace: font,
        fontSize: 14,
        italic: true,
        color: textCol,
        align: 'center',
        valign: 'middle',
        margin: 0,
        fit: 'shrink',
      });
    }
    addBulletsText(
      pptx,
      slide,
      slideReq.bullets || [],
      { x: box.x + imageW + gap, y: box.y, w: textW, h: box.h },
      theme,
      18,
    );
    return;
  }

  if (layout === 'quote') {
    const len = Array.from(slideReq.text).length;
    const fontSize = len > 300 ? 20 : (len > 160 ? 26 : (len > 80 ? 30 : 36));
    slide.addShape(pptx.ShapeType.rect, {
      x: 1.1, y: box.y + 0.25, w: 0.09, h: Math.min(2.6, box.h - 1.1),
      fill: { color: accent }, line: { type: 'none' },
    });
    slide.addText(slideReq.text, {
      x: 1.5,
      y: box.y + 0.1,
      w: 10.8,
      h: Math.min(3.4, box.h - 0.9),
      fontFace: font,
      fontSize,
      italic: true,
      color: primary,
      valign: 'middle',
      align: 'left',
      margin: 0,
      fit: 'shrink',
    });
    if (has(slideReq, 'author')) {
      slide.addText(`— ${slideReq.author}`, {
        x: 1.5,
        y: box.y + box.h - 0.6,
        w: 10.8,
        h: 0.5,
        fontFace: font,
        fontSize: 18,
        italic: true,
        color: textCol,
        align: 'right',
        valign: 'middle',
        margin: 0,
        fit: 'shrink',
      });
    }
    return;
  }

  if (layout === 'table') {
    addTableSlide(slide, slideReq, theme, box, pptx);
    return;
  }

  if (layout === 'chart') {
    const chartReq = slideReq.chart;
    const cfg = chartConfig(chartReq);
    const svg = buildChartSvg(chartReq);
    const buffer = await captureHtml(documentHtml(svg), {
      width: cfg.width,
      height: cfg.height,
      scale: cfg.scale,
    });
    const fit = fitContain(cfg.width, cfg.height, {
      x: box.x, y: box.y, w: box.w, h: box.h,
    });
    slide.addImage({ data: `image/png;base64,${buffer.toString('base64')}`, ...fit });
  }
}

async function writePptx(req, outPath, outDir) {
  let PptxGenJS;
  try {
    const mod = await import('pptxgenjs');
    PptxGenJS = mod.default;
  } catch (err) {
    fail("module npm 'pptxgenjs' introuvable ou illisible : " + ((err && err.message) || err));
  }
  if (typeof PptxGenJS !== 'function') fail("module npm 'pptxgenjs' invalide");
  const theme = themeOf(req);
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = req.title;
  pptx.author = 'Atelier';
  defineContentMaster(pptx, theme);
  addCoverSlide(pptx, req, theme);
  const pageTotal = 1 + req.slides.length;
  let pageNumber = 2;
  for (const slideReq of req.slides) {
    const layout = has(slideReq, 'layout') ? slideReq.layout : 'bullets';
    await addContentSlide(pptx, slideReq, layout, theme, outDir, pageNumber, pageTotal);
    pageNumber += 1;
  }
  try {
    await pptx.writeFile({ fileName: outPath });
  } catch (err) {
    fail(`ecriture PPTX impossible : ${(err && err.message) || err}`);
  }
  await verifyOutput(outPath, 'pptx');
}

// ---------------------------------------------------------------------------
// HTML structure
// ---------------------------------------------------------------------------

const HTML_CSP = DOC_CSP;

async function structuredBlockHtml(block, outDir) {
  const pieces = [];
  if (has(block, 'heading')) pieces.push(`<h2>${escapeHtml(block.heading)}</h2>`);
  if (has(block, 'paragraphs')) {
    for (const paragraph of block.paragraphs) {
      pieces.push(`<p>${escapeHtml(paragraph)}</p>`);
    }
  }
  if (has(block, 'bullets')) {
    const items = block.bullets.map((bullet) => `      <li>${escapeHtml(bullet)}</li>`).join('\n');
    pieces.push(`<ul>\n${items}\n    </ul>`);
  }
  if (has(block, 'table')) {
    const table = block.table;
    const head = table.headers
      .map((cell) => `<th scope="col">${escapeHtml(cell)}</th>`)
      .join('');
    const rows = table.rows
      .map((row) => `        <tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
      .join('\n');
    pieces.push(
      `<div class="table-wrap"><table>\n      <thead><tr>${head}</tr></thead>\n      <tbody>\n${rows}\n      </tbody>\n    </table></div>`,
    );
  }
  if (has(block, 'callout')) {
    pieces.push(`<aside class="callout">${escapeHtml(block.callout)}</aside>`);
  }
  if (has(block, 'image')) {
    const image = block.image;
    let media;
    if (has(image, 'svg')) {
      media = `<div class="svg-wrap">${image.svg}</div>`;
    } else {
      const asset = await readSessionAsset(outDir, image.file, IMAGE_EXTS, 'block.image.file');
      const dataUri = `data:${mimeForExt(asset.ext)};base64,${asset.buffer.toString('base64')}`;
      const alt = has(image, 'caption') ? escapeHtml(image.caption) : '';
      media = `<img src="${dataUri}" alt="${alt}">`;
    }
    const caption = has(image, 'caption')
      ? `<figcaption>${escapeHtml(image.caption)}</figcaption>`
      : '';
    pieces.push(`<figure>${media}${caption}</figure>`);
  }
  if (pieces.length === 0) return '';
  return `<section class="block">\n    ${pieces.join('\n    ')}\n  </section>`;
}

async function buildStructuredHtml(req, outDir) {
  const theme = themeOf(req);
  const primary = theme.primary;
  const accent = theme.accent;
  const background = theme.background;
  const text = theme.text;
  const fontStack = `'${theme.font.replace(/'/g, '')}', ${/Serif$/.test(theme.font) ? "'DejaVu Serif', Georgia, serif" : "'DejaVu Sans', Arial, sans-serif"}`; const fontFaceCss = inlineFontFace(theme.font);
  const blocks = [];
  for (const block of req.blocks) {
    const html = await structuredBlockHtml(block, outDir);
    if (html) blocks.push(html);
  }
  const subtitle = has(req, 'subtitle')
    ? `\n      <p class="subtitle">${escapeHtml(req.subtitle)}</p>`
    : '';
  const borderColor = `#${mixHex(theme.text, theme.background, 0.3)}`;
  const zebra = `${primary}12`;
  const headerInk = `#${contrastText(theme.primary)}`;
  const css = `
    ${fontFaceCss}@page { margin: 15mm; }
    * { box-sizing: border-box; }
    html { background: ${background}; -webkit-text-size-adjust: 100%; }
    body {
      margin: 0;
      padding: 36px 22px 52px;
      background: ${background};
      color: ${text};
      font-family: ${fontStack};
      font-size: 17px;
      line-height: 1.62;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    main { max-width: 860px; margin: 0 auto; }
    header {
      margin: 0 0 30px;
      padding: 0 0 18px;
      border-bottom: 3px solid ${accent};
    }
    h1 {
      margin: 0 0 10px;
      font-size: clamp(1.8rem, 4vw, 2.5rem);
      line-height: 1.15;
      letter-spacing: -0.01em;
      color: ${primary};
    }
    .subtitle { margin: 0; font-size: 1.1rem; opacity: 0.82; }
    section.block { margin: 0 0 28px; }
    section.block > :last-child { margin-bottom: 0; }
    h2 {
      margin: 0 0 12px;
      padding-left: 10px;
      border-left: 5px solid ${accent};
      font-size: 1.3rem;
      line-height: 1.25;
      color: ${primary};
    }
    p { margin: 0 0 13px; }
    ul { margin: 0 0 13px; padding-left: 1.4em; }
    li { margin: 4px 0; }
    figure { margin: 18px 0; text-align: center; }
    figure .svg-wrap svg, figure img {
      display: block;
      max-width: 100%;
      height: auto;
      margin: 0 auto;
    }
    figcaption {
      margin-top: 8px;
      font-size: 0.9rem;
      font-style: italic;
      opacity: 0.75;
    }
    .table-wrap { margin: 18px 0; }
    table { width: 100%; border-collapse: collapse; font-size: 0.95rem; }
    th, td {
      padding: 8px 10px;
      border: 1px solid ${borderColor};
      text-align: left;
      vertical-align: top;
    }
    th { background: ${primary}; color: ${headerInk}; font-weight: 700; }
    tbody tr:nth-child(even) { background: ${zebra}; }
    .callout {
      margin: 14px 0;
      padding: 12px 16px;
      border-left: 5px solid ${accent};
      background: ${primary}1a;
      border-radius: 0 6px 6px 0;
    }
    @media print {
      body { padding: 0; font-size: 12pt; background: #ffffff; }
      main { max-width: none; }
      section.block, figure, .callout, .table-wrap, table, tr {
        break-inside: avoid;
        page-break-inside: avoid;
      }
      thead { display: table-header-group; }
      h2 { break-after: avoid; page-break-after: avoid; }
    }
  `;
  return `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${HTML_CSP}">
  <title>${escapeHtml(req.title)}</title>
  <style>${css}
  </style>
</head>
<body>
  <main>
    <header>
      <h1>${escapeHtml(req.title)}</h1>${subtitle}
    </header>
    ${blocks.join('\n    ')}
  </main>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// Preview (PNG local des fichiers de session)
// ---------------------------------------------------------------------------

function describeSpawnError(tool, err, packageHint) {
  if (err && err.code === 'ENOENT') {
    return `${tool} introuvable (${packageHint}) : image sans le binaire ?`;
  }
  if (err && err.code === 'ETIMEDOUT') {
    return `${tool} a depasse le temps imparti`;
  }
  return `${tool} n'a pas pu etre lance : ${(err && err.message) || err}`;
}

function spawnDetail(res) {
  return ((res.stderr || '') + (res.stdout || '')).trim().split('\n')[0] || `code ${res.status}`;
}

async function previewOffice(req, source, outDir, baseName) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-preview-'));
  const warnings = [];
  const produced = [];
  let result = null;
  try {
    if (source.size > MAX_OFFICE_BYTES) {
      fail(`source : fichier trop volumineux (max ${MAX_OFFICE_BYTES} octets) : ${req.source}`);
    }
    const input = path.join(tmpDir, `source.${source.ext}`);
    await fs.copyFile(source.real, input);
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
        timeout: 180000,
        maxBuffer: 8 * 1024 * 1024,
        killSignal: 'SIGKILL',
        env: { ...process.env, HOME: tmpDir },
      },
    );
    if (res.error) fail(describeSpawnError('soffice', res.error, 'paquet libreoffice-impress'));
    if (res.status !== 0) fail(`soffice a echoue : ${spawnDetail(res)}`);
    let pdfPath = path.join(outTmp, 'source.pdf');
    let expectedStat = null;
    try {
      expectedStat = await fs.stat(pdfPath);
    } catch {
      expectedStat = null;
    }
    if (!expectedStat || !expectedStat.isFile()) {
      const entries = await fs.readdir(outTmp).catch(() => []);
      const pdfName = entries.find((entry) => entry.toLowerCase().endsWith('.pdf'));
      if (!pdfName) {
        const detail = ((res.stderr || '') + (res.stdout || '')).trim().slice(0, 300);
        fail(`LibreOffice n'a produit aucun PDF${detail ? ` : ${detail}` : ''}`);
      }
      pdfPath = path.join(outTmp, pdfName);
    }
    const info = spawnSync('pdfinfo', [pdfPath], {
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 4 * 1024 * 1024,
      killSignal: 'SIGKILL',
    });
    if (info.error) fail(describeSpawnError('pdfinfo', info.error, 'paquet poppler-utils'));
    if (info.status !== 0) fail(`pdfinfo a echoue : ${spawnDetail(info)}`);
    const countMatch = /^Pages:\s+([0-9]+)\s*$/im.exec(info.stdout || '');
    if (!countMatch) fail('pdfinfo : nombre de pages introuvable');
    const total = Number.parseInt(countMatch[1], 10);
    if (total < 1) fail('le document ne contient aucune page');
    let selected;
    if (has(req, 'pages')) {
      for (const page of req.pages) {
        if (page > total) fail(`pages : page ${page} au-dela du document (${total} pages)`);
      }
      selected = [...req.pages];
    } else {
      const last = Math.min(total, MAX_PAGES);
      if (total > MAX_PAGES) {
        warnings.push(`${total} pages : les ${MAX_PAGES} premieres sont rendues (utiliser pages pour choisir)`);
      }
      selected = [];
      for (let p = 1; p <= last; p += 1) selected.push(p);
    }
    const dpi = has(req, 'dpi') ? req.dpi : PREVIEW_DEFAULT_DPI;
    const base = await freePreviewBase(outDir, baseName, selected);
    for (const page of selected) {
      const outPath = path.join(outDir, `${base}-${page}.png`);
      const prefix = outPath.slice(0, -'.png'.length);
      const render = spawnSync(
        'pdftoppm',
        ['-r', String(dpi), '-png', '-f', String(page), '-l', String(page), '-singlefile', pdfPath, prefix],
        {
          encoding: 'utf8',
          timeout: 120000,
          maxBuffer: 4 * 1024 * 1024,
          killSignal: 'SIGKILL',
        },
      );
      if (render.error) fail(describeSpawnError('pdftoppm', render.error, 'paquet poppler-utils'));
      if (render.status !== 0) {
        fail(`pdftoppm a echoue pour la page ${page} : ${spawnDetail(render)}`);
      }
      produced.push(outPath);
      let st;
      try {
        st = await fs.stat(outPath);
      } catch {
        fail(`pdftoppm n'a produit aucune image pour la page ${page}`);
      }
      if (!st.isFile() || st.size === 0) fail(`image vide pour la page ${page}`);
      await verifyPngFileDimensions(outPath, 'apercu PNG');
    }
    let title = '';
    const titleMatch = /^Title:\s*(.+)$/im.exec(info.stdout || '');
    if (titleMatch) {
      const candidate = titleMatch[1].trim();
      if (candidate && !/^(none|sans titre|untitled)$/i.test(candidate)) {
        title = Array.from(candidate).slice(0, MAX_TEXT_CHARS).join('');
      }
    }
    result = { produced, title, warnings };
    return result;
  } catch (err) {
    for (const producedPath of produced) {
      await fs.rm(producedPath, { force: true }).catch(() => {});
    }
    throw err;
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      if (result) result.warnings.push('nettoyage du repertoire temporaire incomplet');
    }
    if (existsSync(tmpDir)) {
      if (result) result.warnings.push('repertoire temporaire restant apres nettoyage');
      rmSync(tmpDir, { recursive: true, force: true, maxRetries: 1 });
    }
  }
}

async function createPreview(req, outDir, baseName) {
  const source = await resolveSessionFile(outDir, req.source, PREVIEW_EXTS, 'source');
  const warnings = [];
  if (OFFICE_EXTS.includes(source.ext)) {
    for (const key of ['width', 'fullPage', 'scale']) {
      if (has(req, key)) warnings.push(`${key} ignore pour une source ${source.ext}`);
    }
    const result = await previewOffice(req, source, outDir, baseName);
    result.warnings.unshift(...warnings);
    return result;
  }
  for (const key of ['pages', 'dpi']) {
    if (has(req, key)) warnings.push(`${key} ignore pour une source non paginee`);
  }
  if (source.size > MAX_ASSET_BYTES) {
    fail(`source : fichier trop volumineux (max ${MAX_ASSET_BYTES} octets) : ${req.source}`);
  }
  const width = has(req, 'width') ? req.width : PREVIEW_DEFAULT_WIDTH;
  const scale = has(req, 'scale') ? req.scale : 1;
  const fullPage = has(req, 'fullPage') ? req.fullPage : false;
  if (width * scale > MAX_OUTPUT_SIDE) fail('apercu : largeur de sortie au-dela de 4096 px');
  const base = await freePreviewBase(outDir, baseName, [1]);
  const outPath = path.join(outDir, `${base}-1.png`);
  let title = '';
  try {
    if (source.ext === 'html' || source.ext === 'htm') {
      const capture = await capturePreviewHtml(source.real, outDir, { width, scale, fullPage });
      verifyPngBuffer(capture.buffer, 'apercu PNG');
      await writePng(capture.buffer, outPath, 'apercu PNG');
      title = Array.from((capture.title || '').trim()).slice(0, MAX_TEXT_CHARS).join('');
    } else if (source.ext === 'svg') {
      const text = await fs.readFile(source.real, 'utf8');
      title = svgTitle(text);
      const size = svgSize(text, 'source') || { width: 1280, height: 720 };
      const height = Math.round((width * size.height) / size.width);
      if (height * scale > MAX_OUTPUT_SIDE) {
        fail(`apercu trop haut (${height * scale} px, max ${MAX_OUTPUT_SIDE}) : reduire width ou scale`);
      }
      const safeHeight = Math.max(64, height);
      const buffer = await captureHtml(documentHtml(text), { width, height: safeHeight, scale });
      verifyPngBuffer(buffer, 'apercu PNG');
      await writePng(buffer, outPath, 'apercu PNG');
    } else {
      const buffer = await fs.readFile(source.real);
      const dims = imageDimensions(buffer, source.ext);
      if (!dims) fail(`source : dimensions image illisibles : ${req.source}`);
      const height = Math.round((width * dims.height) / dims.width);
      if (height * scale > MAX_OUTPUT_SIDE) {
        fail(`apercu trop haut (${height * scale} px, max ${MAX_OUTPUT_SIDE}) : reduire width ou scale`);
      }
      const safeHeight = Math.max(64, height);
      const dataUri = `data:${mimeForExt(source.ext)};base64,${buffer.toString('base64')}`;
      const shot = await captureHtml(documentRasterHtml(dataUri), {
        width,
        height: safeHeight,
        scale,
      });
      verifyPngBuffer(shot, 'apercu PNG');
      await writePng(shot, outPath, 'apercu PNG');
    }
  } catch (err) {
    await fs.rm(outPath, { force: true }).catch(() => {});
    throw err;
  }
  const result = { produced: [outPath], title, warnings };
  return result;
}

// ---------------------------------------------------------------------------
// Creation dispatch
// ---------------------------------------------------------------------------

async function createFile(req, type, outDir, name) {
  let outPath = null;
  try {
    if (type === 'pptx') {
      outPath = await uniqueOutputPath(outDir, name, '.pptx');
      await writePptx(req, outPath, outDir);
    } else if (type === 'chart') {
      outPath = await uniqueOutputPath(outDir, name, '.png');
      await renderChartPng(req, outPath);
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
    } else if (type === 'html') {
      outPath = await uniqueOutputPath(outDir, name, '.html');
      if (has(req, 'content')) {
        await fs.writeFile(outPath, req.content, 'utf8');
      } else {
        const html = await buildStructuredHtml(req, outDir);
        await fs.writeFile(outPath, html, 'utf8');
      }
      await verifyOutput(outPath, 'HTML');
    } else {
      fail(`type invalide: ${type}`);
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
  if (argv[0] === '--themes') {
    if (argv.length !== 1) fail('usage: atelier-create.mjs --themes');
    console.log(JSON.stringify(THEMES, null, 2));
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
  try {
    if (type === 'preview') {
      const result = await createPreview(req, outDir, name);
      for (const producedPath of result.produced) console.log(producedPath);
      const report = { pages: result.produced.length };
      if (result.title) report.title = result.title;
      report.warnings = result.warnings;
      console.log(`REPORT: ${JSON.stringify(report)}`);
    } else {
      const outPath = await createFile(req, type, outDir, name);
      console.log(outPath);
    }
  } finally {
    await closeBrowser();
  }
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

// Polices auto-hebergees des documents (ADR-0108). La fiche HTML autonome
// porte sa police en base64 : la variable Inter (poids 100-900) pour les
// themes sans-serif, et rien pour les themes serif (papier, sable), qui
// gardent une pile serif ('Liberation Serif', 'DejaVu Serif', Georgia, serif) ;
// la CSP autorise font-src data: ; le fichier vient de family-portal/fonts.
function inlineFontFace(font) {
  if (font !== 'Inter') return '';
  let buf;
  try {
    buf = readFileSync(fileURLToPath(new URL('./family-portal/fonts/inter-variable.woff2', import.meta.url)));
  } catch {
    fail('police Inter introuvable dans l image : family-portal/fonts/inter-variable.woff2');
  }
  return `@font-face {
  font-family: "Inter";
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
  src: url(data:font/woff2;base64,${buf.toString('base64')}) format("woff2");
}
`;
}
