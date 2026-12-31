#!/usr/bin/env node
'use strict';
// Builds the static site from data/packages.json and data/events.json:
//   site/index.html    table of the most downloaded Stylelint plugins/configs, filters, search, #<name> anchors
//   site/feed.xml      RSS of verdict changes between weekly runs
//   site/packages.json, site/events.json  the raw data
// Usage: node index/site.js [dataDir] [outDir]
const fs = require('fs');
const path = require('path');
const { RULES, GUIDE, link } = require('../src/rules');
const { direction, ORDER } = require('./events');

const REPO = 'https://github.com/jesusborobia3/stylelint18-check';
const SITE = 'https://jesusborobia3.github.io/stylelint18-check/';

const LABEL = { breaks: 'Breaks', silent: 'Stops autofixing', peer: 'Peer range only', check: 'Check', ready: 'Ready', 'no-peer': 'No peer range' };
const HELP = {
  breaks: 'its code or bundled config uses something Stylelint 18 removed: expect an error when Stylelint loads it',
  silent: 'a rule still uses context.fix: it loads without error, but --fix no longer fixes what that rule reports',
  peer: 'nothing removed found, but its stylelint peer range excludes 18, so npm install fails with ERESOLVE',
  check: 'only things worth a look: a postcss import, or a package subpath without extension',
  ready: 'peer range includes 18 and nothing from the migration guide found',
  'no-peer': 'nothing found, but it declares no stylelint peer range, so nothing says it was tested with 18',
};
const SEV = { error: ['e', '✗'], silent: ['s', '~'], warning: ['w', '!'] };

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// "@wordpress/stylelint-config" -> "wordpress/stylelint-config". Keeps the slash, so a scoped
// name cannot collide with an unscoped one. The CLI links to the same id.
function anchor(name) {
  return String(name).replace(/^@/, '').replace(/[^A-Za-z0-9._/-]+/g, '-');
}

function fmt(n) {
  n = Number(n) || 0;
  return n >= 1e6 ? (n / 1e6).toFixed(1) + ' M' : n >= 1e3 ? Math.round(n / 1e3) + ' k' : String(n);
}

// Same rule in the same file: one line with the first line number and a count.
function grouped(findings) {
  const m = new Map();
  for (const f of findings || []) {
    const k = `${f.rule}\0${f.file}`;
    if (m.has(k)) m.get(k).count++;
    else m.set(k, { ...f, count: 1 });
  }
  const rank = { error: 0, silent: 1, warning: 2 };
  return [...m.values()].sort((a, b) => rank[a.severity] - rank[b.severity] || a.file.localeCompare(b.file));
}

function findingsCell(p) {
  const g = grouped(p.findings);
  if (!g.length) return '<span class="muted">none</span>';
  return g.map((f) => {
    const r = RULES[f.rule] || { title: f.rule, fix: '' };
    const [cls, mark] = SEV[f.severity] || ['w', '!'];
    return `<span class="${cls}">${mark} <code>${esc(f.file)}:${esc(f.line)}</code>${f.count > 1 ? ` <small>(+${f.count - 1})</small>` : ''} <a href="${esc(RULES[f.rule] ? link(f.rule) : GUIDE)}">${esc(r.title)}</a></span>${r.fix ? `<details class="fix"><summary>Fix</summary>${esc(r.fix)}</details>` : '<br>'}`;
  }).join('');
}

function row(p) {
  const id = anchor(p.name);
  const npm = `https://www.npmjs.com/package/${p.name}`;
  const flags = [];
  if (p.verdict === 'breaks' && p.peerOk !== false) flags.push('<span class="flag" title="its peer range lets npm install it next to Stylelint 18 without a warning">installs without warning</span>');
  if (p.preview) flags.push(`<span class="nx" title="prerelease newer than latest (${esc(p.preview.tag)}), also scanned">${esc(p.preview.tag)} ${esc(p.preview.version)}: ${esc(LABEL[p.preview.verdict] || p.preview.verdict)}</span>`);
  const peer = p.peer ? `<code>${esc(p.peer)}</code><br><small>${p.peerOk ? 'admits 18' : 'excludes 18'}</small>` : '<span class="muted">none</span>';
  return `<tr id="${esc(id)}" data-v="${esc(p.verdict)}" data-k="${esc(p.kind)}" data-name="${esc(p.name.toLowerCase())}">
<td><a href="#${esc(id)}">#</a> <a href="${esc(npm)}">${esc(p.name)}</a><br><small>${esc(p.version)} · ${esc(p.kind)}${p.repository ? ` · <a href="${esc(p.repository)}">repo</a>` : ''}</small></td>
<td class="n">${esc(fmt(p.weekly))}</td>
<td><span class="st ${esc(p.verdict)}" title="${esc(HELP[p.verdict] || '')}">${esc(LABEL[p.verdict] || p.verdict)}</span>${flags.length ? '<br>' + flags.join(' ') : ''}</td>
<td>${peer}</td>
<td>${findingsCell(p)}</td>
</tr>`;
}

function html(idx, events) {
  const pkgs = [...(idx.packages || [])].sort((a, b) => (b.weekly || 0) - (a.weekly || 0) || a.name.localeCompare(b.name));
  const by = (v) => (idx.summary && idx.summary.byVerdict && idx.summary.byVerdict[v]) || { count: pkgs.filter((p) => p.verdict === v).length, weekly: 0 };
  const n = (f) => pkgs.filter(f).length;
  const quiet = n((p) => p.verdict === 'breaks' && p.peerOk !== false);
  const official = pkgs.filter((p) => /^stylelint-config-(standard|recommended)(-scss)?$/.test(p.name) || /^(stylelint-scss|@stylistic\/stylelint-plugin|stylelint-order)$/.test(p.name));
  const vbtn = ['all', ...ORDER].map((v) => `<button data-f="${v}">${v === 'all' ? 'All' : esc(LABEL[v])} (${v === 'all' ? pkgs.length : n((p) => p.verdict === v)})</button>`).join(' ');
  const recent = (events || []).slice(0, 10).map((e) => `<li>${esc(e.date.slice(0, 10))} <a href="#${esc(anchor(e.name))}">${esc(e.name)}</a>: ${esc(e.from ? LABEL[e.from] || e.from : 'new in top ' + pkgs.length)} → ${esc(LABEL[e.to] || e.to)}</li>`).join('');
  const latest = (idx.stylelint && idx.stylelint.latest) || '18';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Stylelint 18 plugin check: which plugins and configs break on Stylelint 18</title>
<meta name="description" content="The ${pkgs.length} most downloaded Stylelint plugins and configs on npm, scanned for what Stylelint 18 removed: context.fix, extension-less paths, removed rules and options, and peer ranges that exclude 18.">
<link rel="alternate" type="application/rss+xml" title="Stylelint 18 plugin verdict changes" href="feed.xml">
<style>
body{font:15px/1.45 system-ui,sans-serif;max-width:1200px;margin:2em auto;padding:0 1em;color:#222}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:.4em;vertical-align:top;text-align:left}td.n{text-align:right;white-space:nowrap}
.st{padding:.1em .4em;border-radius:3px;white-space:nowrap}.ready{background:#d9f2d9}.no-peer{background:#e8efe8}.check{background:#eef3c8}.peer{background:#fff1c2}.silent{background:#fbd9b5}.breaks{background:#f7c6c6}
.flag{color:#b00;font-size:85%}.nx{color:#06c;font-size:85%}.muted{color:#777}.e{color:#900}.s{color:#a04800}.w{color:#7a5a00}
button{margin:.1em;cursor:pointer}button.on{font-weight:bold}tr:target{outline:2px solid #36c}input,select{padding:.3em}code{font-size:90%}
/* phones: one card per row instead of a table wider than the screen */
.fix{margin:0 0 .4em 1.2em;font-size:90%}.fix summary{cursor:pointer;padding:.15em 0;width:max-content}
@media (max-width:700px){thead{display:none}table,tbody,tr,td{display:block}tr[hidden]{display:none}tr{border-bottom:1px solid #8886;padding:.6em 0}td,td.n,td.num{border:0;padding:.1em 0;text-align:left;overflow-wrap:anywhere}td:empty{display:none}td:nth-child(5):not(:empty)::before{content:"Findings: ";font-size:85%;opacity:.7}td:nth-child(2):not(:empty)::before{content:"Weekly downloads: ";font-size:85%;opacity:.7}td:nth-child(4):not(:empty)::before{content:"Peer stylelint: ";font-size:85%;opacity:.7}}
</style></head><body>
<h1>Stylelint 18 plugin check</h1>
<p>Stylelint 18 removed <code>context.fix</code>, extension-less paths in <code>extends</code> and <code>plugins</code>, a rule and three options,
and it needs Node.js 22.22.2 or later (<a href="${GUIDE}">migration guide</a>). Some of this fails loudly. A plugin rule that still uses
<code>context.fix</code> doesn't: it just stops fixing. This page scans the latest npm release of the ${pkgs.length} most downloaded
Stylelint plugins and configs against ${esc(latest)}. Updated every Friday; last run ${esc((idx.generated || '').slice(0, 10))}.</p>
<p><b>${by('breaks').count}</b> packages (${esc(fmt(by('breaks').weekly))} downloads a week) use something Stylelint 18 removed,
and <b>${quiet}</b> of them install next to 18 without a warning. <b>${by('silent').count}</b> more (${esc(fmt(by('silent').weekly))}) still load but stop autofixing.
<b>${by('peer').count}</b> (${esc(fmt(by('peer').weekly))}) look fine but their peer range excludes 18, so <code>npm install</code> fails.
Most used (${official.map((p) => esc(p.name)).join(', ')}): ${official.filter((p) => p.verdict === 'ready').length} of ${official.length} ready.</p>
<p><small>It is a static text search of each package's files: "Breaks" means Stylelint will very likely throw when it loads the package, not that it was seen failing,
and "Ready" only covers what the guide lists. Check your own project: <code>npx github:jesusborobia3/stylelint18-check</code> or the
<a href="${REPO}#github-action">GitHub Action</a>. Wrong row? <a href="${REPO}/issues">Open an issue</a>.
· <a href="feed.xml">RSS of changes</a> · <a href="packages.json">JSON</a></small></p>
${recent ? `<h2>Recent changes</h2><ul>${recent}</ul>` : ''}
<p>${vbtn} <select id="kind" aria-label="Kind"><option value="all">plugins, configs and tools</option><option value="plugin">plugins</option><option value="config">configs</option><option value="tool">tools</option></select>
<input id="q" type="search" placeholder="Filter by name" aria-label="Filter by name"></p>
<table><thead><tr><th>Package</th><th>Weekly</th><th>Verdict</th><th>Peer stylelint</th><th>Findings (hover for the fix)</th></tr></thead>
<tbody>
${pkgs.map(row).join('\n')}
</tbody></table>
<script>
(function(){var f='all',q=document.getElementById('q'),k=document.getElementById('kind'),rows=[].slice.call(document.querySelectorAll('tbody tr')),bs=[].slice.call(document.querySelectorAll('button[data-f]'));
function apply(){var t=q.value.trim().toLowerCase(),kv=k.value;rows.forEach(function(r){r.hidden=!((f==='all'||r.dataset.v===f)&&(kv==='all'||r.dataset.k===kv)&&(!t||r.dataset.name.indexOf(t)>=0));});bs.forEach(function(b){b.className=b.dataset.f===f?'on':'';});}
bs.forEach(function(b){b.onclick=function(){f=b.dataset.f;apply();};});q.oninput=apply;k.onchange=apply;apply();})();
</script>
<script data-goatcounter="https://jesusbs14.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>
</body></html>
`;
}

function rss(events, idx) {
  const items = (events || []).slice(0, 50).map((e) => {
    const what = e.kind === 'added'
      ? `entered the top list (${LABEL[e.to] || e.to})`
      : `${LABEL[e.from] || e.from} → ${LABEL[e.to] || e.to}${e.kind === 'release' ? ` (${e.prevVersion} → ${e.version})` : ' (rules changed)'}`;
    return `<item><title>${esc(`${e.name}: ${what}`)}</title><link>${esc(`${SITE}#${anchor(e.name)}`)}</link><guid isPermaLink="false">${esc(`${e.name}@${e.version}:${e.to}:${e.date}`)}</guid><pubDate>${new Date(e.date).toUTCString()}</pubDate><category>${esc(direction(e.from, e.to))}</category></item>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
<title>Stylelint 18 plugin check: verdict changes</title>
<link>${SITE}</link>
<description>One of the most downloaded Stylelint plugins or configs changed verdict for Stylelint 18 (new release or rule change). Last run ${esc((idx.generated || '').slice(0, 10))}.</description>
${items}
</channel></rss>
`;
}

function build(dataDir, outDir) {
  const idx = JSON.parse(fs.readFileSync(path.join(dataDir, 'packages.json'), 'utf8'));
  let events = [];
  try { events = JSON.parse(fs.readFileSync(path.join(dataDir, 'events.json'), 'utf8')); } catch { /* none yet */ }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'index.html'), html(idx, events));
  fs.writeFileSync(path.join(outDir, 'feed.xml'), rss(events, idx));
  fs.writeFileSync(path.join(outDir, 'packages.json'), JSON.stringify(idx));
  fs.writeFileSync(path.join(outDir, 'events.json'), JSON.stringify(events));
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
  return { packages: (idx.packages || []).length, events: events.length };
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const [dataDir = path.join(root, 'data'), outDir = path.join(root, 'site')] = process.argv.slice(2);
  console.log(build(dataDir, outDir));
}

module.exports = { build, html, rss, anchor, esc, grouped, LABEL, SITE };
