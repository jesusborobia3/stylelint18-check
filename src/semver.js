'use strict';
// Minimal range check, enough for peerDependencies ranges seen in the wild.
// satisfies('^16 || ^17', '18.0.0') -> false

function parse(v) {
  const m = String(v).trim().replace(/^[=v]+/, '').match(/^(\d+|[xX*])?(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?/);
  if (!m || m[1] === undefined) return null;
  const n = (s) => (s === undefined || /^[xX*]$/.test(s) ? null : Number(s));
  return { major: n(m[1]), minor: n(m[2]), patch: n(m[3]), pre: m[4] || null };
}

function cmp(a, b) {
  for (const k of ['major', 'minor', 'patch']) {
    if ((a[k] || 0) !== (b[k] || 0)) return (a[k] || 0) < (b[k] || 0) ? -1 : 1;
  }
  return 0;
}

function lower(p) { return { major: p.major || 0, minor: p.minor || 0, patch: p.patch || 0 }; }

// Turns one comparator token into a list of [op, version] constraints.
function expand(tok) {
  if (tok === '' || tok === '*' || /^[xX]$/.test(tok) || tok === 'latest') return [];
  const m = tok.match(/^(\^|~>?|>=|<=|>|<|=)?\s*(.+)$/);
  const op = m[1] || '';
  const p = parse(m[2]);
  if (!p || p.major === null) return [];
  const lo = lower(p);
  if (op === '^') {
    let hi;
    if (p.major > 0 || p.minor === null) hi = { major: p.major + 1, minor: 0, patch: 0 };
    else if (p.minor > 0 || p.patch === null) hi = { major: 0, minor: p.minor + 1, patch: 0 };
    else hi = { major: 0, minor: 0, patch: p.patch + 1 };
    return [['>=', lo], ['<', hi]];
  }
  if (op === '~' || op === '~>') {
    const hi = p.minor === null ? { major: p.major + 1, minor: 0, patch: 0 } : { major: p.major, minor: p.minor + 1, patch: 0 };
    return [['>=', lo], ['<', hi]];
  }
  if (op === '' || op === '=') {
    if (p.minor === null) return [['>=', lo], ['<', { major: p.major + 1, minor: 0, patch: 0 }]];
    if (p.patch === null) return [['>=', lo], ['<', { major: p.major, minor: p.minor + 1, patch: 0 }]];
    return [['=', lo]];
  }
  if (op === '<=' && (p.minor === null || p.patch === null)) {
    const hi = p.minor === null ? { major: p.major + 1, minor: 0, patch: 0 } : { major: p.major, minor: p.minor + 1, patch: 0 };
    return [['<', hi]];
  }
  if (op === '>' && (p.minor === null || p.patch === null)) {
    const hi = p.minor === null ? { major: p.major + 1, minor: 0, patch: 0 } : { major: p.major, minor: p.minor + 1, patch: 0 };
    return [['>=', hi]];
  }
  return [[op, lo]];
}

function test(c, v) {
  const r = cmp(v, c[1]);
  switch (c[0]) {
    case '>=': return r >= 0;
    case '>': return r > 0;
    case '<=': return r <= 0;
    case '<': return r < 0;
    default: return r === 0;
  }
}

function constraints(alt) {
  alt = alt.trim();
  const hy = alt.match(/^(\S+)\s+-\s+(\S+)$/);
  if (hy) {
    const start = parse(hy[1]);
    return start ? [['>=', lower(start)], ...expand('<=' + hy[2])] : [];
  }
  return alt.replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, '$1').split(/\s+/).filter(Boolean).flatMap(expand);
}

function satisfies(range, version) {
  if (range === undefined || range === null) return true;
  const v = lower(parse(version));
  return String(range).split('||').some((alt) => constraints(alt).every((c) => test(c, v)));
}

// Two alternatives overlap if the lowest stable version allowed by their
// lower bounds also satisfies every upper bound and exact pin.
function intersects(left, right) {
  const targets = right.split('||').map(constraints);
  return left.split('||').some((alt) => {
    const source = constraints(alt);
    return targets.some((target) => {
      const all = source.concat(target);
      let min = { major: 0, minor: 0, patch: 0 };
      for (const [op, v] of all) {
        if (op === '<' || op === '<=') continue;
        const bound = op === '>' ? { ...v, patch: v.patch + 1 } : v;
        if (cmp(bound, min) > 0) min = bound;
      }
      return all.every((c) => test(c, min));
    });
  });
}

module.exports = { satisfies, intersects, parse, cmp };
