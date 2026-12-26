'use strict';
const fs = require('fs');
const path = require('path');
const { RULES, ALIASES, GLOBBY_OK } = require('./rules');
const { satisfies, intersects } = require('./semver');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'vendor', '.next', '.nuxt', 'out']);
const CONFIG_RE = /^(\.stylelintrc(\.(json|ya?ml|js|cjs|mjs|ts|mts|cts))?|stylelint\.config\.(js|cjs|mjs|ts|mts|cts))$/;
const CODE_RE = /\.(js|cjs|mjs|ts|cts|mts)$/;
const CMD_FILE_RE = /^(package\.json|Makefile|justfile|Dockerfile|\.lintstagedrc(\..+)?|lint-staged\.config\.(js|cjs|mjs)|.*\.sh)$/;
const STYLELINT_TARGETS = ['18.0.0', '18.2.0'];
const NODE_RANGE = '^22.22.2 || ^24.15.0 || >=26';

function walk(root, out = [], depth = 0) {
  let st;
  try { st = fs.statSync(root); } catch { return out; }
  if (st.isFile()) { out.push(root); return out; }
  if (depth > 12) return out;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      if (e.name.startsWith('.') && e.name !== '.github' && e.name !== '.husky') continue;
      walk(path.join(root, e.name), out, depth + 1);
    } else if (e.isFile()) out.push(path.join(root, e.name));
  }
  return out;
}

function lineOf(text, idx) {
  let line = 1;
  let last = -1;
  for (let i = 0; i < idx; i++) if (text.charCodeAt(i) === 10) { line++; last = i; }
  return { line, col: idx - last };
}

function ignored(lines, ln) {
  const cur = lines[ln - 1] || '';
  const prev = lines[ln - 2] || '';
  return /stylelint18-check-ignore(?!-next-line)/.test(cur) || /stylelint18-check-ignore-next-line/.test(prev);
}

class Collector {
  constructor(rules) { this.findings = []; this.rules = rules; }
  enabled(rule) { return !this.rules || this.rules.has(rule); }
  add(rule, file, text, idx, detail) {
    if (!this.enabled(rule)) return;
    const lines = text.split('\n');
    const { line, col } = lineOf(text, idx);
    if (ignored(lines, line)) return;
    if (this.findings.some((f) => f.rule === rule && f.file === file && f.line === line && f.detail === detail)) return;
    this.findings.push({ rule, severity: RULES[rule].severity, file, line, col, detail: detail || '' });
  }
}

// ---------- config files ----------

// True if idx sits in a JS comment (// or /* */, string-aware) or after a YAML "#".
function inComment(text, idx, blanked) {
  const bl = blanked || blankComments(text);
  if (bl[idx] === ' ' && text[idx] !== ' ') return true;
  const lineStart = text.lastIndexOf('\n', idx - 1) + 1;
  return /(^|\s)#/.test(text.slice(lineStart, idx));
}

function hasExt(seg) { return /\.[A-Za-z0-9]+$/.test(seg); }

function classifyLocator(v) {
  if (/^(https?:|node:|data:)/.test(v)) return null;
  if (v === '.' || v === '..' || v.startsWith('./') || v.startsWith('../') || v.startsWith('/') || /^[A-Za-z]:[\\/]/.test(v)) {
    const last = v.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    if (v.endsWith('/') || v === '.' || v === '..' || !hasExt(last)) return 'locator-path';
    return null;
  }
  const parts = v.split('/');
  const pkgLen = v.startsWith('@') ? 2 : 1;
  if (parts.length > pkgLen && !hasExt(parts[parts.length - 1])) return 'locator-subpath';
  return null;
}

// Finds `extends` / `plugins` values (JSON, JS and YAML) and returns [value, index] pairs.
function locatorValues(text) {
  const out = [];
  const keyRe = /(^|[\s{,])["']?(extends|plugins)["']?[ \t]*[:=][ \t]*/g;
  let m;
  while ((m = keyRe.exec(text))) {
    let i = keyRe.lastIndex;
    if (text[i] === '\n' || text[i] === '\r') {
      const ahead = text.slice(i).match(/^\s*/)[0].length;
      if ('[\'"`'.includes(text[i + ahead])) i += ahead;
    }
    let region;
    if (text[i] === '[') {
      let depth = 0;
      let j = i;
      for (; j < text.length; j++) {
        if (text[j] === '[') depth++;
        else if (text[j] === ']') { depth--; if (depth === 0) break; }
      }
      region = [i, j];
    } else if (text[i] === '"' || text[i] === "'" || text[i] === '`') {
      const end = text.indexOf(text[i], i + 1);
      region = [i, end + 1];
    } else if (text[i] === '\n' || text[i] === '\r') {
      // YAML block list
      let j = i;
      const rest = text.slice(i);
      const lm = rest.match(/^(?:\r?\n[ \t]*-[ \t]*[^\n]*)+/);
      if (!lm) continue;
      if (lm) j = i + lm[0].length;
      region = [i, j];
    } else {
      // YAML scalar: extends: ./foo
      const end = text.indexOf('\n', i);
      const val = text.slice(i, end === -1 ? text.length : end).trim();
      if (/^[\w@.\/-]+$/.test(val) && !/^(true|false|null)$/.test(val)) out.push([val, i]);
      continue;
    }
    const body = text.slice(region[0], region[1]);
    const strRe = /["'`]([^"'`\n]+)["'`]|^[ \t]*-[ \t]*([^\s#"'][^\n#]*?)[ \t]*$/gm;
    let s;
    while ((s = strRe.exec(body))) {
      const v = (s[1] || s[2] || '').trim();
      if (v) out.push([v, region[0] + s.index]);
    }
  }
  return out;
}

function scanConfigText(c, file, text, { isConfigFile }) {
  let m;
  if (c.enabled('removed-rule')) {
    // Any namespaced rule ("@stylistic/…", "@stylistic/scss/…", "plugin/…") is fine:
    // only the bare core rule was removed.
    const rr = /(?<![\w@.-]\/)\bdeclaration-block-single-line-max-declarations\b/g;
    // Configs built with @stylistic's defineStylistic() write short names that get the
    // "@stylistic/" prefix at runtime (e.g. @stylistic/stylelint-config), so they are fine.
    const stylisticShort = /\bdefineStylistic(Override)?\s*\(/.test(text);
    let blanked = null;
    while (!stylisticShort && (m = rr.exec(text))) {
      blanked = blanked || blankComments(text);
      if (!inComment(text, m.index, blanked)) c.add('removed-rule', file, text, m.index);
    }
  }
  if (c.enabled('removed-syntax-options')) {
    const sy = /\b(propertiesSyntax|typesSyntax)\b/g;
    while ((m = sy.exec(text))) c.add('removed-syntax-options', file, text, m.index, m[1]);
  }
  if (c.enabled('removed-ignore-selectors')) {
    const ms = /selector-max-specificity/g;
    while ((m = ms.exec(text))) {
      const win = text.slice(m.index, m.index + 400).split('\n').slice(0, 8).join('\n');
      const k = win.indexOf('ignoreSelectors');
      if (k !== -1) c.add('removed-ignore-selectors', file, text, m.index + k);
    }
  }
  if (c.enabled('locator-path') || c.enabled('locator-subpath')) {
    for (const [v, idx] of locatorValues(text)) {
      const r = classifyLocator(v);
      if (r) c.add(r, file, text, idx, v);
    }
  }
  if (c.enabled('globby-options')) {
    const go = /\bglobbyOptions["']?\s*:\s*\{([^}]*)\}/g;
    while ((m = go.exec(text))) {
      for (const k of keysOf(m[1])) if (!GLOBBY_OK.includes(k)) c.add('globby-options', file, text, m.index, k);
    }
  }
  if (c.enabled('value-no-invalid') && isConfigFile && /declaration-property-value-no-unknown["']?\s*:\s*(true|\[\s*true)/.test(text) &&
      !/value-no-invalid/.test(text) && !/stylelint-config-standard/.test(text)) {
    c.add('value-no-invalid', file, text, text.indexOf('declaration-property-value-no-unknown'));
  }
}

function keysOf(objBody) {
  const ks = [];
  const re = /["']?([A-Za-z_$][\w$]*)["']?\s*:/g;
  let m;
  while ((m = re.exec(objBody))) ks.push(m[1]);
  return ks;
}

function scanTsConfig(c, file, text) {
  if (!c.enabled('ts-config')) return;
  let m;
  const imp = /import\s+(?!type\b)\{([^}]*)\}\s*from\s*["']stylelint["']/g;
  while ((m = imp.exec(text))) {
    const names = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    const bad = names.filter((n) => !/^type\s/.test(n) && /^[A-Z]/.test(n));
    if (bad.length) c.add('ts-config', file, text, m.index, `import { ${bad.join(', ')} } needs "import type"`);
  }
  const en = /^\s*(?:export\s+)?(?:const\s+)?(enum|namespace)\s+\w+/gm;
  while ((m = en.exec(text))) c.add('ts-config', file, text, m.index, m[1]);
}

// ---------- plugin code ----------

// Replaces comment bodies with spaces (newlines kept) so offsets stay valid.
function blankComments(text) {
  let out = '';
  let i = 0;
  let q = null;
  while (i < text.length) {
    const ch = text[i];
    if (q) {
      out += ch;
      if (ch === '\\') { out += text[i + 1] || ''; i += 2; continue; }
      if (ch === q || (ch === '\n' && q !== '`')) q = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; out += ch; i++; continue; }
    if (ch === '/' && text[i + 1] === '/') {
      const e = text.indexOf('\n', i);
      const end = e === -1 ? text.length : e;
      out += ' '.repeat(end - i);
      i = end;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      const end = e === -1 ? text.length : e + 2;
      out += text.slice(i, end).replace(/[^\n]/g, ' ');
      i = end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function looksLikeStylelintCode(text) {
  return /stylelint/.test(text) && /(createPlugin|ruleName|utils\.report|\breport\s*\(|getTestRule|testRule)/.test(text);
}

function scanPluginCode(c, file, raw) {
  const locators = c.enabled('locator-path') || c.enabled('locator-subpath');
  if (!(c.enabled('context-fix') || c.enabled('postcss-import') || locators) || !looksLikeStylelintCode(raw)) return;
  const text = blankComments(raw);
  let m;
  if (c.enabled('context-fix')) {
    // A rule that already passes a fix callback and keeps context.fix only as a
    // fallback for Stylelint < 16.8.2 keeps working on 18.
    const hasFixCallback = /fixable\s*:\s*true|\.fixable\s*=\s*true/.test(text) && /\bfix\s*[:,}]/.test(text);
    const cf = /\bcontext\s*(\?\.|\.)\s*fix\b|\{[^{}]*\bfix\b[^{}]*\}\s*=\s*context\b/g;
    while ((m = cf.exec(text))) if (!hasFixCallback) c.add('context-fix', file, raw, m.index);
  }
  if (c.enabled('postcss-import')) {
    const pc = /require\(\s*["']postcss["']\s*\)|\bfrom\s*["']postcss["']|import\(\s*["']postcss["']\s*\)/g;
    while ((m = pc.exec(text))) {
      // type-only imports are harmless
      const lineStart = text.lastIndexOf('\n', m.index) + 1;
      if (/^\s*import\s+type\b/.test(text.slice(lineStart, m.index))) continue;
      c.add('postcss-import', file, raw, m.index);
    }
  }
  if (locators) {
    const tr = /getTestRule\s*\(\s*\{[^}]*\}/g;
    while ((m = tr.exec(text))) {
      for (const [v, idx] of locatorValues(m[0])) {
        const r = classifyLocator(v);
        if (r) c.add(r, file, raw, m.index + idx, v);
      }
    }
  }
}

// ---------- commands (package.json scripts, workflows, lint-staged, shell) ----------

function scanCommands(c, file, text) {
  let m;
  const cliRules = ['cli-fix-space', 'cli-alias', 'cli-camelcase', 'cli-bool-value', 'cli-short-equals', 'globby-options'];
  const cmd = /(?<![\w@\/-])(?:npx\s+|pnpm\s+(?:exec\s+)?|yarn\s+|bunx\s+|node_modules\/\.bin\/)?stylelint(?![\w-])(?!\.config|rc|\/)([^\n]*)/g;
  const scanFlags = cliRules.some((id) => c.enabled(id));
  while (scanFlags && (m = cmd.exec(text))) {
    let args = m[1].split(/&&|\|\||;|(?<!\\)\|/)[0];
    const base = m.index + m[0].length - m[1].length;
    const at = (k) => base + k;
    let a;
    if (c.enabled('cli-fix-space')) {
      const fx = /--fix\s+(lax|strict)\b/g;
      while ((a = fx.exec(args))) c.add('cli-fix-space', file, text, at(a.index), a[0]);
    }
    if (c.enabled('cli-alias')) {
      const al = new RegExp(`(?<![\\w-])--(${Object.keys(ALIASES).join('|')})(?![\\w-])`, 'g');
      while ((a = al.exec(args))) c.add('cli-alias', file, text, at(a.index), `--${a[1]} → --${ALIASES[a[1]]}`);
    }
    if (c.enabled('cli-camelcase')) {
      const cc = /(?<![\w-])--([a-z]+[A-Z][A-Za-z]*)/g;
      while ((a = cc.exec(args))) {
        const kebab = a[1].replace(/[A-Z]/g, (x) => '-' + x.toLowerCase());
        c.add('cli-camelcase', file, text, at(a.index), `--${a[1]} → --${kebab}`);
      }
    }
    if (c.enabled('cli-bool-value')) {
      const bv = /(?<![\w-])--([a-z][a-z-]*)=(true|false)\b/g;
      while ((a = bv.exec(args))) {
        c.add('cli-bool-value', file, text, at(a.index), `--${a[1]}=${a[2]} → ${a[2] === 'false' ? '--no-' + a[1] : '--' + a[1]}`);
      }
    }
    if (c.enabled('cli-short-equals')) {
      const se = /(?<![\w-])-([a-zA-Z])=/g;
      while ((a = se.exec(args))) c.add('cli-short-equals', file, text, at(a.index), `-${a[1]}=`);
    }
    if (c.enabled('globby-options')) {
      const gl = /--(?:globby-options|go)[=\s]+\\?["']?(\{[^}]*\})/g;
      while ((a = gl.exec(args))) {
        for (const k of keysOf(a[1].replace(/\\"/g, '"'))) if (!GLOBBY_OK.includes(k)) c.add('globby-options', file, text, at(a.index), k);
      }
    }
  }
  if (c.enabled('global-resolution')) {
    const g = /\b(?:npm\s+(?:i|install|add)\s+(?:-g|--global)|yarn\s+global\s+add|pnpm\s+(?:add|i|install)\s+(?:-g|--global))\b[^\n]*\bstylelint\b/g;
    while ((m = g.exec(text))) c.add('global-resolution', file, text, m.index);
  }
}

// ---------- Node version ----------

function nodeVersionBad(spec) {
  const s = String(spec).trim().replace(/^v/, '').replace(/["']/g, '');
  if (!s || /^(lts|latest|current|node|\*)/i.test(s)) return false;
  const m = s.match(/^(\d+)(?:\.(\d+|x))?(?:\.(\d+|x))?/);
  if (!m) return false;
  const maj = Number(m[1]);
  const min = m[2] === undefined || m[2] === 'x' ? null : Number(m[2]);
  const pat = m[3] === undefined || m[3] === 'x' ? null : Number(m[3]);
  if (maj < 22 || maj === 23 || maj === 25) return true;
  if (min === null) return false;
  if (maj === 22) return min < 22 || (min === 22 && pat !== null && pat < 2);
  if (maj === 24) return min < 15;
  return false;
}

function scanNode(c, file, text, base) {
  if (!c.enabled('node-version')) return;
  let m;
  if (base === '.nvmrc' || base === '.node-version') {
    const v = text.trim();
    if (nodeVersionBad(v)) c.add('node-version', file, text, 0, v);
    return;
  }
  if (base === '.tool-versions') {
    const node = /^[ \t]*node(?:js)?[ \t]+([^#\r\n]+)/gm;
    while ((m = node.exec(text))) {
      for (const v of m[1].trim().split(/\s+/)) {
        if (nodeVersionBad(v)) c.add('node-version', file, text, m.index, v);
      }
    }
    return;
  }
  if (/\.ya?ml$/.test(base)) {
    const nv = /node-version\s*:\s*(\[[^\]\n]*\]|[^\n#]+)/g;
    while ((m = nv.exec(text))) {
      const vals = m[1].replace(/[\[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean);
      for (const v of vals) if (nodeVersionBad(v)) c.add('node-version', file, text, m.index, v.replace(/["']/g, ''));
    }
    const nl = /^\s*node\s*:\s*\[([^\]\n]*)\]/gm;
    while ((m = nl.exec(text))) {
      for (const v of m[1].split(',').map((s) => s.trim())) if (nodeVersionBad(v)) c.add('node-version', file, text, m.index, v.replace(/["']/g, ''));
    }
  }
  if (base === 'Dockerfile') {
    const fr = /^FROM\s+(?:[\w.\/-]*\/)?node:([\w.-]+)/gim;
    while ((m = fr.exec(text))) if (nodeVersionBad(m[1])) c.add('node-version', file, text, m.index, `node:${m[1]}`);
  }
}

// ---------- package.json ----------

function findKeyIndex(text, section, key) {
  const s = text.indexOf(`"${section}"`);
  if (s === -1) return 0;
  const k = text.indexOf(`"${key}"`, s);
  return k === -1 ? s : k;
}

function peerAdmits18(range) {
  return STYLELINT_TARGETS.some((v) => satisfies(range, v));
}

function scanPackageJson(c, file, text, root, opts) {
  let pj;
  try { pj = JSON.parse(text); } catch { return null; }
  const peer = pj.peerDependencies && pj.peerDependencies.stylelint;
  if (c.enabled('peer-range') && peer && !peerAdmits18(peer)) c.add('peer-range', file, text, findKeyIndex(text, 'peerDependencies', 'stylelint'), peer);
  if (pj.stylelint && typeof pj.stylelint === 'object') {
    const s = text.indexOf('"stylelint"', text.indexOf('{') + 1);
    // Scan only the "stylelint" config block so other tools' "plugins" keys are ignored.
    const open = text.indexOf('{', s);
    let depth = 0;
    let j = open;
    for (; j < text.length; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') { depth--; if (depth === 0) break; }
    }
    if (open !== -1) {
      const pad = text.slice(0, open).replace(/[^\n]/g, ' ');
      scanConfigText(c, file, pad + text.slice(open, j + 1), { isConfigFile: true });
    }
  }
  if (c.enabled('node-version')) {
    const pin = pj.volta?.node;
    const range = pj.engines?.node;
    if (typeof pin === 'string' && nodeVersionBad(pin)) {
      c.add('node-version', file, text, findKeyIndex(text, 'volta', 'node'), pin);
    }
    if (typeof range === 'string' && !intersects(range, NODE_RANGE)) {
      c.add('node-version', file, text, findKeyIndex(text, 'engines', 'node'), range);
    }
  }
  if (opts.deps !== false && (c.enabled('dep-peer') || c.enabled('dep-code'))) scanDeps(c, file, text, pj, root);
  return pj;
}

function scanDeps(c, file, text, pj, root) {
  const all = { ...(pj.dependencies || {}), ...(pj.devDependencies || {}) };
  for (const name of Object.keys(all)) {
    if (name === 'stylelint' || !/stylelint/.test(name)) continue;
    const dir = path.join(root, 'node_modules', ...name.split('/'));
    const res = checkPackageDir(dir, { scanCode: c.enabled('dep-code'), checkPeer: c.enabled('dep-peer') });
    if (!res) continue;
    const idx = findKeyIndex(text, pj.devDependencies && pj.devDependencies[name] ? 'devDependencies' : 'dependencies', name);
    if (c.enabled('dep-peer') && res.peer !== undefined && !res.peerOk) c.add('dep-peer', file, text, idx, `${name}@${res.version} (peer ${res.peer})`);
    const kinds = [...new Set(res.findings.map((f) => f.rule))];
    if (kinds.length) c.add('dep-code', file, text, idx, `${name}@${res.version}: ${kinds.join(', ')}`);
  }
}

// Scans an installed or unpacked package (used for node_modules and by the index).
function checkPackageDir(dir, { scanCode = true, checkPeer = true } = {}) {
  let pj;
  try { pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return null; }
  const c = new Collector();
  if (scanCode) {
    const files = walk(dir).filter((f) => CODE_RE.test(f) && !/\.d\.[cm]?ts$/.test(f) && !/(^|[\\/])(test|tests|__tests__|fixtures?)[\\/]|(^|[\\/])jest[.-]?setup|\.(test|spec)\.[cm]?[jt]s$/i.test(path.relative(dir, f))).slice(0, 400);
    for (const f of files) {
      let text;
      try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
      if (text.length > 2e6) continue;
      const rel = path.relative(dir, f);
      scanPluginCode(c, rel, text);
      if (/(extends|plugins)\s*:/.test(text) && /stylelint|rules\s*:/.test(text)) scanConfigText(c, rel, text, { isConfigFile: false });
    }
    for (const f of walk(dir).filter((f) => /\.(json|ya?ml)$/.test(f) && path.basename(f) !== 'package.json').slice(0, 50)) {
      const text = fs.readFileSync(f, 'utf8');
      if (/rules|extends|plugins/.test(text)) scanConfigText(c, path.relative(dir, f), text, { isConfigFile: false });
    }
  }
  const peer = pj.peerDependencies && pj.peerDependencies.stylelint;
  return {
    name: pj.name, version: pj.version, peer, peerOk: !checkPeer || peer === undefined ? null : peerAdmits18(peer),
    findings: c.findings,
  };
}

// ---------- entry ----------

function scan(target, opts = {}) {
  const root = fs.statSync(target).isDirectory() ? target : path.dirname(target);
  const c = new Collector(opts.rules);
  let usesStylelint = false;
  const files = walk(target);
  for (const f of files) {
    const base = path.basename(f);
    const rel = path.relative(root, f) || base;
    const inWorkflows = /[\\/]\.github[\\/]workflows[\\/][^\\/]+\.ya?ml$/.test(f);
    const isConfig = CONFIG_RE.test(base);
    const isCode = CODE_RE.test(base);
    const isCmd = CMD_FILE_RE.test(base) || inWorkflows;
    const isNode = base === '.nvmrc' || base === '.node-version' || base === '.tool-versions' || base === 'Dockerfile' || inWorkflows;
    if (!isConfig && !isCode && !isCmd && !isNode) continue;
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (text.length > 2e6) continue;
    if (/stylelint/.test(text)) usesStylelint = true;
    if (isConfig) {
      usesStylelint = true;
      scanConfigText(c, rel, text, { isConfigFile: true });
      if (/\.[cm]?ts$/.test(base)) scanTsConfig(c, rel, text);
    } else if (isCode) {
      scanPluginCode(c, rel, text);
      if (/^lint-staged\.config/.test(base)) scanCommands(c, rel, text);
    }
    if (base === 'package.json') {
      if (opts.package !== false) scanPackageJson(c, rel, text, path.dirname(f), opts);
      scanCommands(c, rel, text);
    } else if (isCmd && !isCode) {
      scanCommands(c, rel, text);
    }
    if (isNode) scanNode(c, rel, text, base);
  }
  // Node version findings only matter if the project uses Stylelint at all.
  let findings = c.findings;
  if (!usesStylelint) findings = findings.filter((f) => f.rule !== 'node-version');
  if (opts.silent === false) findings = findings.filter((f) => f.severity !== 'silent');
  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
  return { root, files: files.length, findings };
}

module.exports = {
  scan, blankComments, checkPackageDir, scanConfigText, scanPluginCode, scanCommands, scanTsConfig,
  classifyLocator, locatorValues, inComment, nodeVersionBad, peerAdmits18, Collector,
};
