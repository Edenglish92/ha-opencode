#!/usr/bin/env node
/**
 * atelier-files.mjs — organisation locale des fichiers de l'atelier familial.
 *
 * Appele uniquement par /etc/atelier-files.sh, avec trois arguments fixes :
 *   node /etc/atelier-files.mjs <demande.json> <type> <dossier-session>
 *
 * La demande a deja ete validee par le wrapper et deplacee dans le dossier de
 * session ; ce script la revalide puis execute une seule operation dans la
 * racine de session reelle :
 *   - mkdir  : cree un dossier (et les parents manquants), refuse si la cible
 *              existe deja (fichier, dossier ou lien) ;
 *   - move   : deplace ou renomme un fichier regulier ou un dossier reel ;
 *              le parent de destination doit exister, la destination ne doit
 *              pas exister (lstat puis renameSync : fenetre de course assumee
 *              sans RENAME_NOREPLACE ; le portail ecrit et supprime bien dans
 *              ce dossier (pieces jointes upload-*, suppressions), mais aucun
 *              ecrivain concurrent ne peut creer une destination valide, les
 *              noms upload-* etant refuses en destination), l'extension d'un
 *              fichier est conservee (casse ignoree) et un dossier ne peut
 *              entrer dans lui-meme ;
 *   - delete : supprime un fichier regulier (jamais dossier, lien, cache ou
 *              upload-*) ;
 *   - rmdir  : supprime un dossier vide uniquement (jamais recursif), jamais
 *              la racine, un lien, un nom cache ou upload-*.
 *
 * Chemins : relatifs, 1 a 4 segments, separateur `/`, chaque segment
 * ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$, 240 caracteres au plus, aucun segment
 * cache, aucun segment contenant `..`, aucun composant final upload-*.
 *
 * Confinement : la racine de session est ouverte par descripteur
 * (O_DIRECTORY|O_NOFOLLOW) ; chaque dossier intermediaire est ouvert par
 * descripteur via /proc/self/fd/<parent>/<segment> avec
 * O_RDONLY|O_DIRECTORY|O_NOFOLLOW et verification fstat ; les operations
 * portent sur le composant final via /proc/self/fd/<parent>/<base> (mkdir,
 * rename, lstat+unlink, lecture de dossier+rmdir). Tous les descripteurs sont
 * fermes dans un finally. Aucune sortie de la racine n'est possible, meme par
 * un lien symbolique ou une course.
 *
 * Sortie : chemin absolu de la cible affectee (creee, destination ou
 * supprimee) sur stdout, une ligne ; erreurs sur stderr avec le prefixe
 * [atelier-files], code 1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TYPES = ['mkdir', 'move', 'delete', 'rmdir'];
const MAX_REQUEST_BYTES = 65536;
const MAX_PATH_CHARS = 240;
const MAX_SEGMENTS = 4;
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ACCOUNT_RE = /^[A-Za-z0-9_-]+$/;
const UPLOAD_PREFIX = 'upload-';
const DIR_FLAGS =
  fs.constants.O_RDONLY |
  (fs.constants.O_DIRECTORY || 0) |
  (fs.constants.O_NOFOLLOW || 0) |
  (fs.constants.O_NONBLOCK || 0);

class AtelierFilesError extends Error {}

function fail(message) {
  throw new AtelierFilesError(message);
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

function checkPath(value, label) {
  if (typeof value !== 'string') fail(`${label} : texte attendu`);
  if (Array.from(value).length < 1) fail(`${label} : chemin vide`);
  if (value.length > MAX_PATH_CHARS) {
    fail(`${label} : chemin trop long (max ${MAX_PATH_CHARS} caracteres)`);
  }
  if (value.includes('\\')) fail(`${label} : separateur interdit`);
  const segments = value.split('/');
  if (segments.length < 1 || segments.length > MAX_SEGMENTS) {
    fail(`${label} : 1 a ${MAX_SEGMENTS} segments attendus`);
  }
  for (const segment of segments) {
    if (segment.length === 0) fail(`${label} : segment vide interdit`);
    if (segment.startsWith('.')) fail(`${label} : segment cache interdit`);
    if (segment.includes('..')) fail(`${label} : segment .. interdit`);
    if (!SEGMENT_RE.test(segment)) {
      fail(`${label} : segment invalide (1 a 64 caracteres, [A-Za-z0-9][A-Za-z0-9._-]*)`);
    }
  }
  if (segments[segments.length - 1].startsWith(UPLOAD_PREFIX)) {
    fail(`${label} : nom upload-* interdit`);
  }
  return segments;
}

function validateRequest(req) {
  if (!isObject(req)) fail('demande : objet JSON attendu');
  if (!has(req, 'type')) fail('type : champ requis');
  if (typeof req.type !== 'string') fail('type : texte attendu');
  if (!TYPES.includes(req.type)) fail(`type inconnu: ${req.type}`);
  if (req.type === 'move') {
    checkKeys(req, ['type', 'from', 'to'], 'move');
    return {
      type: 'move',
      from: checkPath(req.from, 'from'),
      to: checkPath(req.to, 'to'),
    };
  }
  checkKeys(req, ['type', 'path'], req.type);
  return { type: req.type, path: checkPath(req.path, 'path') };
}

async function resolveRoot(arg) {
  if (typeof arg !== 'string' || !path.isAbsolute(arg)) {
    fail('dossier de session invalide');
  }
  let real;
  try {
    real = await fs.promises.realpath(arg);
  } catch {
    fail(`dossier de session introuvable: ${arg}`);
  }
  let stats;
  try {
    stats = await fs.promises.stat(real);
  } catch {
    fail(`dossier de session introuvable: ${arg}`);
  }
  if (!stats.isDirectory()) fail(`dossier de session invalide: ${real}`);
  if (!ACCOUNT_RE.test(path.basename(real))) {
    fail('dossier de session invalide (nom [A-Za-z0-9_-]+ attendu)');
  }
  return real;
}

async function loadRequest(file, expectedType = null, outDir = null) {
  let lst;
  try {
    lst = await fs.promises.lstat(file);
  } catch {
    fail(`demande introuvable: ${file}`);
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    fail('demande invalide (fichier regulier attendu)');
  }
  if (lst.size > MAX_REQUEST_BYTES) fail('demande trop volumineuse');
  let real;
  try {
    real = await fs.promises.realpath(file);
  } catch {
    fail(`demande introuvable: ${file}`);
  }
  if (outDir !== null && path.dirname(real) !== outDir) {
    fail('demande hors du dossier de session');
  }
  let raw;
  try {
    raw = await fs.promises.readFile(real, 'utf8');
  } catch (err) {
    fail(`demande illisible: ${(err && err.message) || err}`);
  }
  let req;
  try {
    req = JSON.parse(raw);
  } catch {
    fail('demande : JSON invalide');
  }
  const parsed = validateRequest(req);
  if (expectedType !== null && parsed.type !== expectedType) {
    fail(`type transmis (${expectedType}) different de la demande (${parsed.type})`);
  }
  return parsed;
}

function closeQuiet(fd) {
  if (fd === null || fd === undefined) return;
  try {
    fs.closeSync(fd);
  } catch {
    /* ignore */
  }
}

function closeAll(fds) {
  while (fds.length > 0) closeQuiet(fds.pop());
}

function isErrno(err, code) {
  return Boolean(err && typeof err === 'object' && err.code === code);
}

function relText(segments) {
  return segments.join('/');
}

function openRootFd(rootReal) {
  let fd = null;
  try {
    fd = fs.openSync(rootReal, DIR_FLAGS);
    if (!fs.fstatSync(fd).isDirectory()) throw new AtelierFilesError('racine non dossier');
    const opened = fs.readlinkSync(`/proc/self/fd/${fd}`);
    if (opened !== rootReal) throw new AtelierFilesError('racine divergente');
    return fd;
  } catch (err) {
    closeQuiet(fd);
    if (err instanceof AtelierFilesError) throw err;
    fail(`racine de session inaccessible: ${rootReal}`);
  }
  return null;
}

// Ouvre les dossiers listes par `segments` sous `rootFd`, un par un, chaque
// ouverture par descripteur avec O_DIRECTORY|O_NOFOLLOW et verification fstat.
// Avec `create`, un dossier intermediaire manquant est cree (mode par defaut
// soumis a umask 077 du wrapper) puis rouvert : une cible existante mais qui
// n'est pas un vrai dossier (fichier, lien) est refusee.
function openDirSegments(rootFd, segments, opened, { create, label }) {
  let fd = rootFd;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const prefix = relText(segments.slice(0, index + 1));
    const target = `/proc/self/fd/${fd}/${segment}`;
    if (create) {
      let next = null;
      try {
        next = fs.openSync(target, DIR_FLAGS);
      } catch (err) {
        if (!isErrno(err, 'ENOENT')) {
          fail(`${label} : chemin refuse (lien symbolique ou non-dossier) : ${prefix}`);
        }
        try {
          fs.mkdirSync(target);
        } catch (mkErr) {
          if (!isErrno(mkErr, 'EEXIST')) {
            fail(`${label} : creation du dossier impossible : ${prefix}`);
          }
        }
        try {
          next = fs.openSync(target, DIR_FLAGS);
        } catch {
          fail(`${label} : chemin refuse (lien symbolique ou non-dossier) : ${prefix}`);
        }
      }
      opened.push(next);
      if (!fs.fstatSync(next).isDirectory()) {
        fail(`${label} : dossier attendu : ${prefix}`);
      }
      fd = next;
    } else {
      let next = null;
      try {
        next = fs.openSync(target, DIR_FLAGS);
      } catch (err) {
        if (isErrno(err, 'ENOENT')) {
          fail(`${label} : dossier introuvable : ${prefix}`);
        }
        fail(`${label} : chemin refuse (lien symbolique ou non-dossier) : ${prefix}`);
      }
      opened.push(next);
      if (!fs.fstatSync(next).isDirectory()) {
        fail(`${label} : dossier attendu : ${prefix}`);
      }
      fd = next;
    }
  }
  return fd;
}

function splitFinal(segments) {
  return {
    parents: segments.slice(0, -1),
    base: segments[segments.length - 1],
  };
}

function lstatOrNull(target, label, rel) {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if (isErrno(err, 'ENOENT')) return null;
    fail(`${label} : acces impossible : ${rel}`);
  }
  return null;
}

function extensionOf(base) {
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot).toLowerCase();
}

function opMkdir(rootReal, rootFd, segments) {
  const opened = [];
  const rel = relText(segments);
  const { parents, base } = splitFinal(segments);
  try {
    const parentFd = openDirSegments(rootFd, parents, opened, {
      create: true,
      label: 'mkdir',
    });
    const target = `/proc/self/fd/${parentFd}/${base}`;
    const existing = lstatOrNull(target, 'mkdir', rel);
    if (existing !== null) fail(`mkdir : la cible existe deja : ${rel}`);
    try {
      fs.mkdirSync(target);
    } catch (err) {
      if (isErrno(err, 'EEXIST')) fail(`mkdir : la cible existe deja : ${rel}`);
      fail(`mkdir : creation impossible : ${rel}`);
    }
    return path.join(rootReal, ...segments);
  } finally {
    closeAll(opened);
  }
}

// La destination est controlee par lstat puis renommee par renameSync :
// fenetre de course assumee sans RENAME_NOREPLACE ; le portail ecrit et
// supprime bien dans ce dossier (pieces jointes upload-*, suppressions), mais
// aucun ecrivain concurrent ne peut creer une destination valide, les noms
// upload-* etant refuses en destination.
function opMove(rootReal, rootFd, fromSegments, toSegments) {
  const opened = [];
  const fromRel = relText(fromSegments);
  const toRel = relText(toSegments);
  if (fromRel === toRel) {
    fail(`move : source et destination identiques : ${fromRel}`);
  }
  try {
    const from = splitFinal(fromSegments);
    const fromParent = openDirSegments(rootFd, from.parents, opened, {
      create: false,
      label: 'move',
    });
    const fromTarget = `/proc/self/fd/${fromParent}/${from.base}`;
    const fromStats = lstatOrNull(fromTarget, 'move', fromRel);
    if (fromStats === null) fail(`move : source introuvable : ${fromRel}`);
    if (fromStats.isSymbolicLink()) {
      fail(`move : source refusee (lien symbolique) : ${fromRel}`);
    }
    const isDir = fromStats.isDirectory();
    const isFile = fromStats.isFile();
    if (!isDir && !isFile) {
      fail(`move : source refusee (fichier ou dossier attendu) : ${fromRel}`);
    }
    if (isDir) {
      const insideSelf =
        toSegments.length >= fromSegments.length &&
        fromSegments.every((segment, index) => toSegments[index] === segment);
      if (insideSelf) {
        fail(`move : impossible de deplacer un dossier dans lui-meme : ${fromRel} -> ${toRel}`);
      }
    }
    if (isFile) {
      const fromExt = extensionOf(from.base);
      const toExt = extensionOf(toSegments[toSegments.length - 1]);
      if (fromExt !== toExt) {
        fail(
          `move : l'extension doit rester la meme (${fromExt || 'aucune'} -> ${toExt || 'aucune'}) : ${fromRel} -> ${toRel}`,
        );
      }
    }
    const to = splitFinal(toSegments);
    const toParent = openDirSegments(rootFd, to.parents, opened, {
      create: false,
      label: 'move',
    });
    const toTarget = `/proc/self/fd/${toParent}/${to.base}`;
    const destStats = lstatOrNull(toTarget, 'move', toRel);
    if (destStats !== null) fail(`move : la destination existe deja : ${toRel}`);
    try {
      fs.renameSync(fromTarget, toTarget);
    } catch {
      fail(`move : deplacement impossible : ${fromRel} -> ${toRel}`);
    }
    return path.join(rootReal, ...toSegments);
  } finally {
    closeAll(opened);
  }
}

function opDelete(rootReal, rootFd, segments) {
  const opened = [];
  const rel = relText(segments);
  const { parents, base } = splitFinal(segments);
  try {
    const parentFd = openDirSegments(rootFd, parents, opened, {
      create: false,
      label: 'delete',
    });
    const target = `/proc/self/fd/${parentFd}/${base}`;
    const stats = lstatOrNull(target, 'delete', rel);
    if (stats === null) fail(`delete : fichier introuvable : ${rel}`);
    if (stats.isSymbolicLink()) fail(`delete : refusee (lien symbolique) : ${rel}`);
    if (!stats.isFile()) {
      fail(`delete : refusee (fichier regulier attendu) : ${rel}`);
    }
    try {
      fs.unlinkSync(target);
    } catch {
      fail(`delete : suppression impossible : ${rel}`);
    }
    return path.join(rootReal, ...segments);
  } finally {
    closeAll(opened);
  }
}

function opRmdir(rootReal, rootFd, segments) {
  const opened = [];
  const rel = relText(segments);
  const { parents, base } = splitFinal(segments);
  try {
    const parentFd = openDirSegments(rootFd, parents, opened, {
      create: false,
      label: 'rmdir',
    });
    const target = `/proc/self/fd/${parentFd}/${base}`;
    const stats = lstatOrNull(target, 'rmdir', rel);
    if (stats === null) fail(`rmdir : dossier introuvable : ${rel}`);
    if (stats.isSymbolicLink()) fail(`rmdir : refuse (lien symbolique) : ${rel}`);
    if (!stats.isDirectory()) fail(`rmdir : refuse (dossier attendu) : ${rel}`);
    let targetFd = null;
    try {
      try {
        targetFd = fs.openSync(target, DIR_FLAGS);
      } catch {
        fail(`rmdir : dossier refuse (lien symbolique ou non-dossier) : ${rel}`);
      }
      if (!fs.fstatSync(targetFd).isDirectory()) {
        fail(`rmdir : dossier attendu : ${rel}`);
      }
      let entries;
      try {
        entries = fs.readdirSync(`/proc/self/fd/${targetFd}`);
      } catch {
        fail(`rmdir : lecture du dossier impossible : ${rel}`);
      }
      if (entries.length > 0) fail(`rmdir : dossier non vide : ${rel}`);
    } finally {
      closeQuiet(targetFd);
      targetFd = null;
    }
    try {
      fs.rmdirSync(target);
    } catch {
      fail(`rmdir : suppression impossible : ${rel}`);
    }
    return path.join(rootReal, ...segments);
  } finally {
    closeAll(opened);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--validate') {
    if (argv.length !== 2) fail('usage: atelier-files.mjs --validate <demande.json>');
    await loadRequest(argv[1], null, null);
    return;
  }
  if (argv.length !== 3) {
    fail('usage: atelier-files.mjs <demande.json> <type> <dossier-session>');
  }
  const [jsonPath, expectedType, rootArg] = argv;
  if (!TYPES.includes(expectedType)) fail(`type invalide: ${expectedType}`);
  const rootReal = await resolveRoot(rootArg);
  const req = await loadRequest(jsonPath, expectedType, rootReal);
  const rootFd = openRootFd(rootReal);
  try {
    let result;
    if (req.type === 'mkdir') result = opMkdir(rootReal, rootFd, req.path);
    else if (req.type === 'move') result = opMove(rootReal, rootFd, req.from, req.to);
    else if (req.type === 'delete') result = opDelete(rootReal, rootFd, req.path);
    else result = opRmdir(rootReal, rootFd, req.path);
    process.stdout.write(`${result}\n`);
  } finally {
    closeQuiet(rootFd);
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main().catch((err) => {
    const message =
      err instanceof AtelierFilesError ? err.message : (err && err.message) || String(err);
    console.error(`[atelier-files] erreur: ${message}`);
    process.exit(1);
  });
}
