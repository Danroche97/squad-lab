// Trait hygiene + implied ("hidden") traits. Pure functions, unit-tested.

// comparison key: case, spacing, punctuation and a trailing plural "s" don't matter
export function tkey(t) {
  return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/s$/, '');
}
const lower = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
// ends with a separator → certainly cut ("Chapter 4 -", "Hero &")
export const dangling = (t) => /[\s\-–—&:,/(]$/.test(String(t || '')) || /\s[-–—&]\s*$/.test(String(t || ''));
const stripDangling = (t) => String(t || '').replace(/[\s\-–—&:,/(]+$/, '').trim();

// edit distance where swapping two neighbouring letters counts as one edit
function lev(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[m][n];
}

/** Known traits that `t` could be a cut-off start of (excluding t itself). */
export function extensionsOf(t, known) {
  const s = lower(stripDangling(t));
  if (s.length < 2) return [];
  const ext = known.filter(k => { const K = lower(k); return K !== s && K.startsWith(s) && K.length > s.length && tkey(k) !== tkey(t); });
  // if the candidates are themselves cut-offs of each other ("Chapter 4 - Annihilation" / "... Wave"), keep only the longest
  return ext.filter(k => !ext.some(o => o !== k && lower(o).startsWith(lower(k))));
}

/**
 * Clean up traits read from one screenshot.
 *  - exact known traits are kept as-is (so real short traits like "Bio" stay)
 *  - a cut-off start of exactly one known trait is completed to it
 *  - a cut-off with several possible completions, or none, is NOT added (reported)
 *  - a trait that is the start of another trait from the same scan is dropped
 * lastMaybeCut: the list didn't end with a comma, so the last item may be cut by the box edge.
 */
export function completeScanned(traits, known, { lastMaybeCut = false } = {}) {
  const knownL = new Map(known.map(k => [lower(k), k]));
  const out = [], completed = [], cut = [];
  traits.forEach((t, i) => {
    const isLast = i === traits.length - 1;
    const exact = knownL.get(lower(t));
    const suspicious = dangling(t) || (isLast && lastMaybeCut);
    if (exact && !dangling(t)) { out.push(exact); return; } // exact known trait always wins ("Bio" stays "Bio")
    const ext = extensionsOf(t, known);
    const midWord = ext.length && /[a-z0-9]/i.test(lower(ext[0])[lower(stripDangling(t)).length] || '');
    if (ext.length === 1 && (suspicious || midWord || lower(stripDangling(t)).length >= 4)) { out.push(ext[0]); completed.push({ from: t, to: ext[0] }); return; }
    if (dangling(t) || ext.length > 1) { cut.push(t); return; }
    out.push(t); // new trait, looks whole
  });
  // drop any trait that is a strict prefix of another one from this scan
  const final = out.filter(t => !out.some(o => o !== t && lower(o).startsWith(lower(stripDangling(t))) && lower(o).length > lower(t).length && !knownL.has(lower(t))));
  return { traits: [...new Set(final)], completed, cut };
}

/**
 * Suggestions for the cleanup screen.
 * usage: Map trait → number of characters with it. protectedSet: lower-case names never treated as cut (base categories, team names).
 * Returns [{ kind: 'cut'|'dup', from, to, reason }]
 */
export function findTraitIssues(known, usage = new Map(), protectedSet = new Set()) {
  const issues = [], seen = new Set();
  const uses = (t) => usage.get(t) || 0;
  const pick = (a, b) => (uses(a) !== uses(b) ? (uses(a) > uses(b) ? a : b) : (a.length >= b.length ? a : b));
  for (const t of known) {
    if (protectedSet.has(lower(t))) continue;
    const ext = extensionsOf(t, known);
    if (ext.length === 1) {
      const nextCh = lower(ext[0])[lower(stripDangling(t)).length] || '';
      if (dangling(t) || /[a-z0-9]/.test(nextCh) || lower(stripDangling(t)).length >= 6) {
        issues.push({ kind: 'cut', from: t, to: ext[0], reason: dangling(t) ? 'ends mid-name' : 'looks cut off' });
        seen.add(t);
      }
    } else if (!ext.length && dangling(t)) {
      // "Wave 4 -": clearly clipped, and nothing known completes it → just remove
      issues.push({ kind: 'junk', from: t, reason: 'ends mid-name and no complete version is known' });
      seen.add(t);
    }
  }
  for (let i = 0; i < known.length; i++) for (let j = i + 1; j < known.length; j++) {
    const a = known[i], b = known[j];
    if (seen.has(a) || seen.has(b)) continue;
    const ka = tkey(a), kb = tkey(b);
    const same = ka === kb || (Math.min(ka.length, kb.length) >= 6 && lev(ka, kb) === 1);
    if (!same) continue;
    const to = pick(a, b), from = to === a ? b : a;
    if (protectedSet.has(lower(from)) && !protectedSet.has(lower(to))) continue; // don't rename a team/base trait away
    issues.push({ kind: 'dup', from, to, reason: ka === kb ? 'same trait, different spelling' : 'one letter apart' });
    seen.add(from);
  }
  return issues;
}

/** Remove a trait everywhere in a list (case-insensitive). */
export function dropTrait(list, t) { const L = lower(t); return (list || []).filter(x => lower(x) !== L); }

/** Rename `from` → `to` on a list of traits (dedupes). */
export function renameTrait(list, from, to) {
  const L = lower(from);
  return [...new Set((list || []).map(t => (lower(t) === L ? to : t)))];
}

/**
 * Implied ("hidden") traits. rules: [{ if: 'Bionic Avenger', then: 'Avenger' }]
 * Matching ignores case/punctuation/plural. Chains are followed (A→B→C).
 * Returns { all: [...traits incl. implied], implied: Map(impliedTrait → sourceTrait) }
 */
export function expandTraits(traits, rules = []) {
  const all = [...(traits || [])];
  const keys = new Set(all.map(tkey));
  const implied = new Map();
  let changed = true, guard = 0;
  while (changed && guard++ < 20) {
    changed = false;
    for (const r of rules) {
      if (!r || !r.if || !r.then) continue;
      if (keys.has(tkey(r.if)) && !keys.has(tkey(r.then))) {
        all.push(r.then); keys.add(tkey(r.then));
        const src = implied.get(all.find(t => tkey(t) === tkey(r.if))) || r.if;
        implied.set(r.then, implied.has(r.if) ? implied.get(r.if) : src);
        changed = true;
      }
    }
  }
  return { all, implied };
}

export const DEFAULT_TRAIT_RULES = [{ if: 'Bionic Avenger', then: 'Avenger' }];
