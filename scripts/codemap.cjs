#!/usr/bin/env node
'use strict';
// Writes CODEMAP.md: a sectioned map of this repo (folders, files, functions, routes, pages, tables, who-uses-what) for fast navigation.
// Usage: node scripts/codemap.cjs [--check] [--quiet] [--staged]   No dependencies. Same file is copied into each project.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const OUT = 'CODEMAP.md';
const SKIP_DIRS = new Set(['.git', 'node_modules', 'public', 'dist', '.astro', '.netlify', '.wrangler', 'graphify-out', '.superpowers']);
const ASSET_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'ico', 'svg', 'woff', 'woff2', 'ttf', 'otf', 'mp4', 'webm', 'mov', 'mp3', 'pdf', 'zip']);
const NAME_ONLY = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']);
const CODE_EXT = new Set(['js', 'cjs', 'mjs', 'ts', 'tsx', 'jsx', 'astro']);
const MAX_LINES = 1500; // bigger files are treated as vendored: name + size only
const MAX_SYMBOLS = 10;
const MAX_HEADINGS = 5;
const MANUAL = {
  overview: '_Write here: what this project is, where to start, gotchas. Kept when the map regenerates._',
  projects: '_List the other projects and what lives in each. Kept when the map regenerates._',
};

const extOf = (rel) => (path.basename(rel).includes('.') ? rel.split('.').pop().toLowerCase() : '');
const clip = (s, n = 60) => { s = s.replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const byPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function findPurpose(rel, text) {
  const ext = extOf(rel);
  const head = text.slice(0, 4000);
  if (ext === 'md') { const h = head.match(/^#\s+(.+)$/m); if (h) return clip(h[1]); }
  if (ext === 'html') { const t = head.match(/<title>([^<]+)<\/title>/i); if (t) return clip(t[1]); }
  // Comment styles per file type; each must start a line so text inside strings never counts.
  const block = /^\s*\/\*+\s*\n?\s*\*?\s*([^\n*][^\n]*)/m; // /** first line */ or /* ... */
  const line = /^\s*\/\/\s*(.+)$/m;
  const html = /^\s*<!--\s*([^\n]+?)\s*(?:-->|$)/m;
  const STYLES = {
    js: [block, line], cjs: [block, line], mjs: [block, line], ts: [block, line], tsx: [block, line], jsx: [block, line],
    astro: [block, line, html], css: [block], scss: [block, line], html: [html], svg: [html],
    sql: [/^\s*--\s*(.+)$/m],
  };
  const hash = [/^\s*#(?!!)\s*(.+)$/m]; // toml, yaml, shell, extension-less scripts
  const patterns = STYLES[ext] || (['md', 'json'].includes(ext) ? [] : hash);
  let best = null;
  for (const re of patterns) {
    const m = head.match(re);
    if (m && (best === null || m.index < best.index)) best = { index: m.index, text: m[1] };
  }
  if (best) return clip(best.text.replace(/\*\/\s*$/, ''));
  const h = head.match(/^#\s+(.+)$/m);
  return h ? clip(h[1]) : '';
}

function scanFile(rel, text) {
  const ext = extOf(rel);
  const lines = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  const r = { purpose: findPurpose(rel, text), lines, symbols: [], routes: [], pages: [], tables: [], headings: [], imports: [] };
  const vendored = lines > MAX_LINES || text.length > 200000 || (lines > 0 && text.length / lines > 300); // big or minified
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineAt = (_t, index) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid - 1; } return lo + 1; };
  const isTest = /(^|\/)(tests?|__tests__)\/|\.test\./.test(rel); // test helpers add little for navigation
  const each = (re, fn) => { re.lastIndex = 0; let m; while ((m = re.exec(text))) fn(m); };

  if (CODE_EXT.has(ext) && !vendored && !isTest) {
    const seen = new Set();
    const add = (name, index) => { if (!seen.has(name)) { seen.add(name); r.symbols.push({ name, line: lineAt(text, index) }); } };
    each(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm, (m) => add(m[1], m.index));
    each(/^(?:export\s+(?:default\s+)?)?class\s+([A-Za-z_$][\w$]*)/gm, (m) => add(m[1], m.index));
    each(/^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm, (m) => add(m[1], m.index));
    each(/^export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)/gm, (m) => add(m[1], m.index));
    if (ext === 'astro') each(/^(?:export\s+)?(?:interface|type)\s+(Props)\b/gm, (m) => add(m[1], m.index));
    r.symbols.sort((a, b) => a.line - b.line);
  }
  if (CODE_EXT.has(ext) && !vendored) {
    each(/\broute\(\s*['"](GET|POST|PUT|PATCH|DELETE)['"]\s*,\s*['"]([^'"]+)['"]/g, (m) => r.routes.push({ method: m[1], path: m[2], line: lineAt(text, m.index) }));
    each(/\brouter\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g, (m) => r.routes.push({ method: m[1].toUpperCase(), path: m[2], line: lineAt(text, m.index) }));
    const imp = new Set();
    each(/\brequire\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g, (m) => imp.add(m[1]));
    each(/\bimport\s+(?:[^'";]+?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/g, (m) => imp.add(m[1]));
    each(/\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g, (m) => imp.add(m[1]));
    r.imports = [...imp];
  }
  const pageM = rel.match(/(?:^|\/)src\/pages\/(.+)\.(astro|md|mdx|html|js|ts)$/);
  if (pageM) {
    const url = `/${pageM[1].replace(/(^|\/)index$/, '')}`.replace(/\/+$/, '') || '/';
    r.pages.push({ url, line: 1 });
  } else if (ext === 'html') {
    r.pages.push({ url: `/${rel.replace(/(^|\/)index\.html$/, '$1')}`, line: 1 });
  }
  if (ext === 'sql' && !vendored) each(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?public"?\.)?"?([A-Za-z_][\w]*)"?/gi, (m) => r.tables.push({ name: m[1], line: lineAt(text, m.index) }));
  if (ext === 'md' && !vendored) each(/^##\s+(.+)$/gm, (m) => r.headings.push({ text: clip(m[1], 28), line: lineAt(text, m.index) }));
  if (ext === 'html' && !vendored) {
    each(/<(style|script)\b[^>]*>/gi, (m) => r.headings.push({ text: `<${m[1].toLowerCase()}>`, line: lineAt(text, m.index) }));
    each(/<section[^>]*\bid="([^"]+)"/gi, (m) => r.headings.push({ text: `#${m[1]}`, line: lineAt(text, m.index) }));
    r.headings.sort((a, b) => a.line - b.line);
  }
  if (ext === 'json' && !vendored && lines < 300) {
    try { for (const k of Object.keys(JSON.parse(text))) { const i = text.indexOf(`"${k}"`); r.symbols.push({ name: k, line: i < 0 ? 1 : lineAt(text, i) }); } } catch { /* not plain JSON */ }
  }
  r.headings = r.headings.slice(0, ext === 'html' ? 14 : MAX_HEADINGS); // one-page sites need every section
  return r;
}

function listFiles(root, staged = false) {
  if (staged) {
    const files = execFileSync('git', ['-C', root, 'ls-files', '--cached', '-z'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
    return [...new Set(files)].filter((f) => f !== OUT && !f.split('/').some((p) => SKIP_DIRS.has(p))).sort(byPath);
  }
  let files;
  try {
    files = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
  } catch {
    files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        if (SKIP_DIRS.has(e.name)) continue;
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) walk(rel); else if (e.isFile() || e.isSymbolicLink()) files.push(rel); // links are listed, never followed
      }
    };
    walk('');
  }
  return [...new Set(files)]
    .filter((f) => f !== OUT && !f.split('/').some((p) => SKIP_DIRS.has(p)) && fs.existsSync(path.join(root, f)))
    .sort(byPath);
}

// Staged (index) content of each file, read in one `git cat-file --batch` call. Missing entries are left out.
function readStaged(root, files) {
  const out = new Map();
  if (!files.length) return out;
  const buf = execFileSync('git', ['-C', root, 'cat-file', '--batch'], { input: files.map((f) => `:${f}`).join('\n') + '\n', stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1 << 30 });
  let pos = 0;
  for (const f of files) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const header = buf.toString('utf8', pos, nl).split(' ');
    pos = nl + 1;
    if (header[1] === 'missing' || header.length < 3) continue;
    const size = Number(header[2]);
    out.set(f, buf.subarray(pos, pos + size));
    pos += size + 1;
  }
  return out;
}

function resolveImport(fromRel, spec, fileSet) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  for (const suffix of ['', '.js', '.mjs', '.cjs', '.ts', '.astro', '/index.js', '/index.ts']) if (fileSet.has(base + suffix)) return base + suffix;
  return null;
}

function readManual(previous, name) {
  if (!previous) return MANUAL[name];
  const open = `<!-- codemap:manual:${name} -->`;
  const start = previous.indexOf(open);
  if (start < 0) { process.stderr.write(`codemap: "${open}" marker not found; the ${name} section was reset to its placeholder\n`); return MANUAL[name]; }
  const rest = previous.slice(start + open.length);
  const close = rest.indexOf(`<!-- /codemap:manual:${name} -->`);
  // Without a close marker, stop at the next marker or the next generated section, never at the user's own ## headings.
  const stop = rest.search(/<!-- \/?codemap:manual:|\n## (?:Folders|Files by folder|Routes and pages|Database|Who uses what|Other projects)\s*\n/);
  let body = close >= 0 ? rest.slice(0, close) : stop >= 0 ? rest.slice(0, stop) : rest;
  body = body.trim();
  return body || MANUAL[name];
}

function buildMap(root, previous = '', { staged = false } = {}) {
  previous = previous.replace(/\r\n/g, '\n'); // CRLF checkouts must not look stale
  const files = listFiles(root, staged);
  const stagedText = staged ? readStaged(root, files) : null;
  const fileSet = new Set(files);
  const folders = new Map(); // dir -> { code: [{rel, info}], assets: Map(ext -> n) }
  const usedBy = new Map();
  const allRoutes = [];
  const allPages = [];
  const allTables = [];
  const folder = (dir) => { if (!folders.has(dir)) folders.set(dir, { code: [], assets: new Map(), lines: 0 }); return folders.get(dir); };

  for (const rel of files) {
    const dir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
    const f = folder(dir);
    const ext = extOf(rel);
    if (ASSET_EXT.has(ext)) { f.assets.set(ext, (f.assets.get(ext) || 0) + 1); continue; }
    if (NAME_ONLY.has(path.basename(rel))) { f.code.push({ rel, info: null }); continue; }
    let text;
    try { text = staged ? stagedText.get(rel).toString('utf8') : fs.readFileSync(path.join(root, rel), 'utf8'); }
    catch { f.code.push({ rel, info: null }); continue; } // unreadable (or a link to a folder): list by name
    if (text.includes('\0')) { f.assets.set(ext || 'bin', (f.assets.get(ext || 'bin') || 0) + 1); continue; }
    let info;
    try { info = scanFile(rel, text); } catch { f.code.push({ rel, info: null }); continue; } // one odd file never stops the map

    f.code.push({ rel, info });
    f.lines += info.lines;
    for (const r of info.routes) allRoutes.push({ ...r, rel });
    for (const p of info.pages) allPages.push({ ...p, rel });
    for (const t of info.tables) allTables.push({ ...t, rel });
    for (const spec of info.imports) {
      const target = resolveImport(rel, spec, fileSet);
      if (target && target !== rel) { if (!usedBy.has(target)) usedBy.set(target, new Set()); usedBy.get(target).add(rel); }
    }
  }

  const repo = path.basename(path.resolve(root));
  const dirs = [...folders.keys()].sort(byPath);
  const out = [];
  out.push(`# Code map: ${repo}`, '');
  out.push('> Generated by `node scripts/codemap.cjs`; it updates itself on every edit and commit. Read this before searching or opening files, then open only the `file:line` you need. Edit only inside the `codemap:manual` blocks.', '');
  out.push('## Overview', '<!-- codemap:manual:overview -->', readManual(previous, 'overview'), '<!-- /codemap:manual:overview -->', '');

  out.push('## Folders');
  for (const d of dirs) {
    const f = folders.get(d);
    const assets = [...f.assets.values()].reduce((a, b) => a + b, 0);
    const bits = [];
    if (f.code.length) bits.push(`${f.code.length} file${f.code.length === 1 ? '' : 's'}, ${f.lines} lines`);
    if (assets) bits.push(`${assets} asset${assets === 1 ? '' : 's'}`);
    out.push(`- \`${d || '.'}/\` ${bits.join(' · ')}`);
  }
  out.push('');

  out.push('## Files by folder');
  for (const d of dirs) {
    const f = folders.get(d);
    out.push(`### ${d || '.'}/`);
    for (const { rel, info } of f.code) {
      const name = path.posix.basename(rel);
      if (!info) { out.push(`- \`${name}\``); continue; }
      let line = `- \`${name}\` (${info.lines})`;
      if (info.purpose) line += ` ${info.purpose}`;
      if (info.lines > MAX_LINES) line += ' _(vendored/large: not indexed)_';
      const syms = info.symbols.slice(0, MAX_SYMBOLS).map((s) => `${s.name}:${s.line}`);
      if (info.symbols.length > MAX_SYMBOLS) syms.push(`+${info.symbols.length - MAX_SYMBOLS} more`);
      if (syms.length) line += ` · ${syms.join(' ')}`;
      if (info.headings.length) line += ` · ${info.headings.map((h) => `${h.text}:${h.line}`).join(' | ')}`;
      out.push(line);
    }
    if (f.assets.size) out.push(`- _assets:_ ${[...f.assets.entries()].sort((a, b) => byPath(a[0], b[0])).map(([e, n]) => `${n} ${e}`).join(', ')}`);
  }
  out.push('');

  if (allRoutes.length || allPages.length) {
    out.push('## Routes and pages');
    const byFile = new Map(); // rel -> Map(path -> ["GET:12", ...]) in registration order
    for (const r of allRoutes) {
      if (!byFile.has(r.rel)) byFile.set(r.rel, new Map());
      const paths = byFile.get(r.rel);
      if (!paths.has(r.path)) paths.set(r.path, []);
      paths.get(r.path).push(`${r.method}:${r.line}`);
    }
    for (const [rel, paths] of byFile) {
      out.push(`### API (${rel}): path, then METHOD:line, in registration order`);
      for (const [p, methods] of paths) out.push(`- \`${p}\` ${methods.join(' ')}`);
    }
    if (allPages.length) {
      out.push('### Pages');
      for (const p of [...allPages].sort((a, b) => byPath(a.url, b.url))) out.push(`- \`${p.url}\` → ${p.rel}`);
    }
    out.push('');
  }

  if (allTables.length) {
    out.push('## Database');
    const seen = new Map();
    for (const t of allTables) if (!seen.has(t.name)) seen.set(t.name, `${t.rel}:${t.line}`);
    for (const [name, where] of [...seen.entries()].sort((a, b) => byPath(a[0], b[0]))) out.push(`- \`${name}\` ${where}`);
    out.push('');
  }

  if (usedBy.size) {
    out.push('## Who uses what', '_Importers without extension; same-folder importers by name only._');
    const short = (target, rel) => {
      const noExt = rel.replace(/\.[^./]+$/, '');
      return path.posix.dirname(rel) === path.posix.dirname(target) ? path.posix.basename(noExt) : noExt;
    };
    for (const target of [...usedBy.keys()].sort(byPath)) out.push(`- \`${target}\` ← ${[...usedBy.get(target)].map((r) => short(target, r)).sort(byPath).join(', ')}`);
    out.push('');
  }

  out.push('## Other projects', '<!-- codemap:manual:projects -->', readManual(previous, 'projects'), '<!-- /codemap:manual:projects -->', '');
  return out.join('\n');
}

function repoRoot() {
  try { return execFileSync('git', ['-C', __dirname, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return path.resolve(__dirname, '..'); }
}

if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  const root = repoRoot();
  const file = path.join(root, OUT);
  const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
  const next = buildMap(root, previous, { staged: args.has('--staged') }); // --staged: map the commit being made, not the working tree
  if (args.has('--check')) {
    if (next !== previous) { if (!args.has('--quiet')) console.error(`${OUT} is stale: run node scripts/codemap.cjs`); process.exit(1); }
    if (!args.has('--quiet')) console.log(`${OUT} is up to date`);
  } else if (next !== previous) {
    fs.writeFileSync(file, next);
    if (!args.has('--quiet')) console.log(`${OUT} updated (${next.length} chars)`);
  } else if (!args.has('--quiet')) console.log(`${OUT} unchanged`);
}

module.exports = { scanFile, buildMap };
