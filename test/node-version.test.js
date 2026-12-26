'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scan } = require('../src/scan');

function project(t, pkg, tools = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-version-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
  fs.writeFileSync(path.join(dir, '.tool-versions'), tools);
  return dir;
}

const findings = (dir) => scan(dir).findings.filter((f) => f.rule === 'node-version');

test('volta and engines report their own node key on the correct line', (t) => {
  const dir = project(t, { stylelint: {}, volta: { node: '20.1.0' }, engines: { node: '^18 || ^20' } });
  assert.deepEqual(findings(dir).map((f) => [f.file, f.line, f.detail]), [
    ['package.json', 4, '20.1.0'], ['package.json', 7, '^18 || ^20'],
  ]);
  assert.deepEqual(scan(dir, { rules: new Set(['peer-range']) }).findings, []);
});

test('engines.node only breaks when the range excludes all supported versions', (t) => {
  for (const node of ['<22.22.2', '>=23 <24', '24.14.x', '25', '20 - 21', '>24.15.0 <24.15.1']) {
    assert.equal(findings(project(t, { stylelint: {}, engines: { node } })).length, 1, node);
  }
  for (const node of ['>=18', '22.x', '^20 || ^24.16.0', '>=26.1', '22.22.3', '>24.15.0 <=24.15.1', '*']) {
    assert.deepEqual(findings(project(t, { stylelint: {}, engines: { node } })), [], node);
  }
});

test('asdf and mise pins respect comments, other tools and the Stylelint check', (t) => {
  const tools = 'ruby 3.3\n  nodejs 20.10.0 22.22.2 # 18\nnode\tv23.0.0\n# node 18\n';
  const dir = project(t, { stylelint: {}, volta: { node: '24.15.0' } }, tools);
  assert.deepEqual(findings(dir).map((f) => [f.file, f.line, f.detail]), [
    ['.tool-versions', 2, '20.10.0'], ['.tool-versions', 3, 'v23.0.0'],
  ]);
  assert.deepEqual(findings(project(t, { volta: { node: '20' }, engines: { node: '18' } }, tools)), []);
});
