// Pure scoring/optimization logic. No DOM here, so it is unit-testable in Node.
import { DEFAULT_CAPS, DEFAULT_COSTS } from './data.js';
import { expandTraits } from './traits.js';

/* ------------------------------------------------------------------ *
 * 1. Character power model
 *
 * Scopely does not publish the power formula. We model in-game power as a
 * weighted sum of upgrade features. Default weights are a rough guess; the
 * "Calibrate" step fits them to the real power numbers on your roster
 * (ridge-regularised least squares), which is how you back out what each
 * upgrade is actually worth in power.
 * ------------------------------------------------------------------ */

export const FEATURES = ['level', 'gear', 'gear2', 'yellow', 'red', 'abil', 'iso'];
export const FEATURE_LABELS = {
  level: 'per level', gear: 'per gear tier (linear part)', gear2: 'per gear tier² (curve)',
  yellow: 'per yellow star', red: 'per red star', abil: 'per ability level', iso: 'per ISO-8 step',
};
export const DEFAULT_WEIGHTS = { intercept: 0, level: 900, gear: 3000, gear2: 900, yellow: 6000, red: 9000, abil: 2500, iso: 4000 };

export function features(c) {
  const g = num(c.gear);
  const ab = c.abilities || {};
  return {
    level: num(c.level), gear: g, gear2: g * g, yellow: num(c.yellow), red: num(c.red),
    abil: num(ab.basic) + num(ab.special) + num(ab.ultimate) + num(ab.passive),
    iso: num(c.iso),
  };
}

export function estimatePower(c, w = DEFAULT_WEIGHTS) {
  const f = features(c);
  let p = w.intercept || 0;
  for (const k of FEATURES) p += (w[k] || 0) * f[k];
  return Math.max(0, p);
}

// What the optimizer uses as "how strong is this character". The in-game power
// number wins when you have entered it; the model fills gaps.
export function strength(c, w) {
  if (!c || !c.owned) return 0;
  return num(c.power) > 0 ? num(c.power) : estimatePower(c, w);
}

// Ridge regression: power ≈ intercept + Σ w_k·feature_k
export function calibrate(chars, lambda = 1e-3) {
  const rows = chars.filter(c => c.owned && num(c.power) > 0);
  if (rows.length < FEATURES.length + 2) {
    return { ok: false, n: rows.length, need: FEATURES.length + 2 };
  }
  const X = rows.map(c => { const f = features(c); return FEATURES.map(k => f[k]); });
  const y = rows.map(c => num(c.power));
  // standardise columns for numerical stability
  const m = FEATURES.length;
  const mean = Array(m).fill(0), sd = Array(m).fill(0);
  for (const r of X) r.forEach((v, j) => (mean[j] += v / X.length));
  for (const r of X) r.forEach((v, j) => (sd[j] += (v - mean[j]) ** 2 / X.length));
  for (let j = 0; j < m; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const Z = X.map(r => [1, ...r.map((v, j) => (v - mean[j]) / sd[j])]);
  const p = m + 1;
  const A = Array.from({ length: p }, () => Array(p).fill(0));
  const b = Array(p).fill(0);
  for (let i = 0; i < Z.length; i++) {
    for (let a = 0; a < p; a++) {
      b[a] += Z[i][a] * y[i];
      for (let c = 0; c < p; c++) A[a][c] += Z[i][a] * Z[i][c];
    }
  }
  for (let a = 1; a < p; a++) A[a][a] += lambda * Z.length;
  const beta = solve(A, b);
  if (!beta) return { ok: false, n: rows.length, reason: 'singular' };
  const w = { intercept: beta[0] };
  FEATURES.forEach((k, j) => { w[k] = beta[j + 1] / sd[j]; w.intercept -= w[k] * mean[j]; });
  // goodness of fit
  const ybar = y.reduce((s, v) => s + v, 0) / y.length;
  let ssr = 0, sst = 0;
  rows.forEach((c, i) => { ssr += (y[i] - estimatePower(c, w)) ** 2; sst += (y[i] - ybar) ** 2; });
  return { ok: true, n: rows.length, weights: w, r2: sst ? 1 - ssr / sst : 1, rmse: Math.sqrt(ssr / rows.length) };
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/* ------------------------------------------------------------------ *
 * 2. Team scoring
 *
 *   base   = 0.75·Σ strength + 0.25·5·min(strength)     (weakest-link term:
 *            a team with one under-built member folds faster than its total
 *            power suggests)
 *   synMul = 1 + synergy · ((coreCount − 1)/4)^1.5      (synergy ramps up
 *            sharply: 5/5 core gets the full bonus, 3/5 gets ~35% of it)
 *   score  = base · synMul · tier · learned
 *
 * `learned` is the per-team multiplier backed out of your battle log (§5).
 * ------------------------------------------------------------------ */

export const TEAM_SIZE = 5;

export function evaluateTeam(team, charsById, opts = {}) {
  const w = opts.weights || DEFAULT_WEIGHTS;
  const exclude = opts.exclude || new Set();
  const pick = (ids) => ids.map(id => charsById.get(id))
    .filter(c => c && c.owned && !exclude.has(c.id))
    .map(c => ({ c, s: strength(c, w) }))
    .sort((a, b) => b.s - a.s);
  const core = pick(team.coreIds);
  const coreSet = new Set(team.coreIds);
  const alts = pick(team.altIds.filter(id => !coreSet.has(id)));
  const lineup = core.slice(0, TEAM_SIZE);
  for (const a of alts) { if (lineup.length >= TEAM_SIZE) break; lineup.push(a); }
  const coreCount = lineup.filter(x => coreSet.has(x.c.id)).length;
  const strengths = lineup.map(x => x.s);
  while (strengths.length < TEAM_SIZE) strengths.push(0);
  const sum = strengths.reduce((s, v) => s + v, 0);
  const min = Math.min(...strengths);
  const base = 0.75 * sum + 0.25 * TEAM_SIZE * min;
  const synergy = team.synergy ?? 0.3;
  const synFrac = Math.pow(Math.max(0, coreCount - 1) / (TEAM_SIZE - 1), 1.5);
  const synMul = 1 + synergy * synFrac;
  const tier = team.tier ?? 1;
  const learned = opts.useLearned === false ? 1 : (team.learned ?? 1);
  const score = base * synMul * tier * learned;
  const missingCore = team.coreIds.filter(id => !lineup.some(x => x.c.id === id) && !(charsById.get(id)?.owned));
  return {
    team, score, base, sum, min, synMul, tier, learned, coreCount,
    filled: lineup.length,
    members: lineup.map(x => ({ id: x.c.id, name: x.c.name, strength: x.s, core: coreSet.has(x.c.id) })),
    missingCore,
  };
}

// Defined teams + "auto" teams built from traits shared by ≥5 owned characters
// that no defined team already covers (useful once traits come from the API).
export function allTeams(state) {
  const defined = state.teams.map(t => normalizeTeam(t, state.chars));
  const covered = new Set(state.teams.map(t => t.name.toLowerCase()));
  const byTrait = new Map();
  for (const c of state.chars) {
    if (!c.owned) continue;
    for (const tr of expandTraits(c.traits, state.traitRules).all) { // includes hidden/implied traits
      if (covered.has(tr.toLowerCase())) continue;
      if (!byTrait.has(tr)) byTrait.set(tr, []);
      byTrait.get(tr).push(c.id);
    }
  }
  const auto = [];
  for (const [tr, ids] of byTrait) {
    if (ids.length < TEAM_SIZE || ids.length > 15) continue; // too small or too generic (e.g. "Hero")
    auto.push({ id: 'auto:' + tr, name: tr, coreIds: ids, altIds: [], synergy: 0.15, tier: 1, auto: true,
      learned: state.learned?.['auto:' + tr] });
  }
  return [...defined, ...auto];
}

export function normalizeTeam(t, chars) {
  const byName = new Map(chars.map(c => [c.name.toLowerCase(), c.id]));
  const ids = (list) => (list || []).map(n => byName.get(String(n).toLowerCase())).filter(Boolean);
  return { ...t, coreIds: ids(t.core), altIds: ids(t.alts) };
}

export function rankTeams(state, opts = {}) {
  const charsById = new Map(state.chars.map(c => [c.id, c]));
  const w = state.weights || DEFAULT_WEIGHTS;
  return allTeams(state)
    .map(t => evaluateTeam(t, charsById, { weights: w, ...opts }))
    .filter(r => r.filled >= 3)
    .sort((a, b) => b.score - a.score);
}

/* ------------------------------------------------------------------ *
 * 3. Set teams: best combination of teams with NO shared characters
 *    (what you need for war / raids / multiple game modes at once).
 *    Greedy: take the best team, remove its members, re-score the rest.
 * ------------------------------------------------------------------ */
export function bestLineup(state, maxTeams = 8) {
  const charsById = new Map(state.chars.map(c => [c.id, c]));
  const w = state.weights || DEFAULT_WEIGHTS;
  const teams = allTeams(state);
  const used = new Set();
  const out = [];
  const remaining = new Set(teams.map(t => t.id));
  while (out.length < maxTeams) {
    let best = null;
    for (const t of teams) {
      if (!remaining.has(t.id)) continue;
      const r = evaluateTeam(t, charsById, { weights: w, exclude: used });
      if (r.filled < 4) continue;
      if (!best || r.score > best.score) best = r;
    }
    if (!best) break;
    out.push(best);
    remaining.delete(best.team.id);
    best.members.forEach(m => used.add(m.id));
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 4. Where to spend resources
 *
 * For every owned character that plays in one of your top teams, try each
 * single next upgrade, re-score every top team it appears in, and divide the
 * weighted score gain by that upgrade's cost. Characters in several good
 * teams naturally rise to the top. Missing core members of good teams are
 * suggested as "unlock/farm" targets.
 * ------------------------------------------------------------------ */
export const UPGRADE_LABELS = {
  level5: '+5 levels', gear: '+1 gear tier', basic: '+1 basic', special: '+1 special',
  ultimate: '+1 ultimate', passive: '+1 passive', yellow: '+1 yellow star', red: '+1 red star', iso: '+1 ISO-8',
};

export function upgradeOptions(c, caps = DEFAULT_CAPS, costs = DEFAULT_COSTS) {
  const opts = [];
  const cost = (k, cur) => (costs[k]?.base ?? 1) + (costs[k]?.perStep ?? 0) * cur;
  const ab = c.abilities || {};
  if (num(c.level) < caps.level) opts.push({ key: 'level5', cost: cost('level5', num(c.level)), apply: x => (x.level = Math.min(caps.level, num(x.level) + 5)) });
  if (num(c.gear) < caps.gear) opts.push({ key: 'gear', cost: cost('gear', num(c.gear)), apply: x => (x.gear = num(x.gear) + 1) });
  for (const a of ['basic', 'special', 'ultimate', 'passive']) {
    if (num(ab[a]) < caps.ability) opts.push({ key: a, cost: cost('ability', num(ab[a])), apply: x => (x.abilities = { ...x.abilities, [a]: num(ab[a]) + 1 }) });
  }
  if (num(c.yellow) < caps.yellow) opts.push({ key: 'yellow', cost: cost('yellow', num(c.yellow)), apply: x => (x.yellow = num(x.yellow) + 1) });
  if (num(c.red) < Math.min(caps.red, Math.max(num(c.yellow), 1))) opts.push({ key: 'red', cost: cost('red', num(c.red)), apply: x => (x.red = num(x.red) + 1) });
  if (num(c.iso) < caps.iso) opts.push({ key: 'iso', cost: cost('iso', num(c.iso)), apply: x => (x.iso = num(x.iso) + 1) });
  return opts;
}

export function recommendUpgrades(state, { topTeams = 10, limit = 40 } = {}) {
  const w = state.weights || DEFAULT_WEIGHTS;
  const caps = { ...DEFAULT_CAPS, ...(state.caps || {}) };
  const costs = { ...DEFAULT_COSTS, ...(state.costs || {}) };
  const ranked = rankTeams(state).slice(0, topTeams);
  if (!ranked.length) return [];
  const top = ranked[0].score || 1;
  const rankW = ranked.map((r, i) => 1 / (1 + 0.25 * i));
  const charsById = new Map(state.chars.map(c => [c.id, c]));
  const candidates = new Set();
  ranked.forEach(r => { r.team.coreIds.forEach(id => candidates.add(id)); r.team.altIds.forEach(id => candidates.add(id)); });

  const recs = [];
  for (const id of candidates) {
    const c = charsById.get(id);
    if (!c) continue;
    if (!c.owned) {
      // value of unlocking at a modest build (≈ 60% of the team's average member)
      let gain = 0; const teams = [];
      ranked.forEach((r, i) => {
        if (!r.team.coreIds.includes(id)) return;
        const avg = r.sum / Math.max(1, r.filled);
        const hypo = { ...c, owned: true, power: avg * 0.6 };
        const m2 = new Map(charsById); m2.set(id, hypo);
        const d = evaluateTeam(r.team, m2, { weights: w }).score - r.score;
        if (d > 0) { gain += d * rankW[i]; teams.push(r.team.name); }
      });
      if (gain > 0) {
        const cost = costs.unlock.base;
        recs.push({ id, name: c.name, key: 'unlock', label: 'Unlock / farm', gain, cost, value: gain / cost / top * 1000, teams });
      }
      continue;
    }
    const base = strength(c, w);
    for (const opt of upgradeOptions(c, caps, costs)) {
      const up = structuredClone(c);
      opt.apply(up);
      // keep entered in-game power, shifted by what the model says the upgrade adds
      if (num(c.power) > 0) up.power = num(c.power) + (estimatePower(up, w) - estimatePower(c, w));
      const m2 = new Map(charsById); m2.set(id, up);
      let gain = 0; const teams = [];
      ranked.forEach((r, i) => {
        if (!r.members.some(m => m.id === id) && !r.team.coreIds.includes(id)) return;
        const d = evaluateTeam(r.team, m2, { weights: w }).score - r.score;
        if (d > 0) { gain += d * rankW[i]; teams.push(r.team.name); }
      });
      if (gain <= 0) continue;
      recs.push({ id, name: c.name, key: opt.key, label: UPGRADE_LABELS[opt.key], gain, cost: opt.cost,
        value: gain / opt.cost / top * 1000, teams, powerGain: strength(up, w) - base });
    }
  }
  recs.sort((a, b) => b.value - a.value);
  return recs.slice(0, limit);
}

/* ------------------------------------------------------------------ *
 * 5. Backing out synergy from real fights
 *
 * Log fights: which team, your team power, opponent power, win/loss.
 * Fit   P(win) = σ( a + k·ln(myPower/oppPower) + b_team )
 * The per-team offset b_team is converted to an "effective power multiplier"
 *   mult_team = exp(b_team / k)
 * i.e. "this team wins like a team with mult× its listed power". That is
 * exactly the value of its synergy, measured from your own results.
 * ------------------------------------------------------------------ */
export function fitSynergy(log, { iters = 4000, lr = 0.05, l2 = 0.5 } = {}) {
  const data = log.filter(e => e.teamId && num(e.my) > 0 && num(e.opp) > 0 && (e.win === true || e.win === false));
  if (data.length < 5) return { ok: false, n: data.length };
  const teamIds = [...new Set(data.map(e => e.teamId))];
  const idx = new Map(teamIds.map((t, i) => [t, i]));
  let a = 0, k = 3; const b = Array(teamIds.length).fill(0);
  const X = data.map(e => ({ r: Math.log(num(e.my) / num(e.opp)), t: idx.get(e.teamId), y: e.win ? 1 : 0 }));
  for (let it = 0; it < iters; it++) {
    let ga = 0, gk = 0; const gb = Array(b.length).fill(0);
    for (const x of X) {
      const p = 1 / (1 + Math.exp(-(a + k * x.r + b[x.t])));
      const e = p - x.y;
      ga += e; gk += e * x.r; gb[x.t] += e;
    }
    const n = X.length;
    a -= lr * ga / n;
    k -= lr * (gk / n + 0.01 * (k - 3) / n); // weak prior: k≈3 keeps it sane with little data
    k = Math.max(0.5, k);
    for (let j = 0; j < b.length; j++) b[j] -= lr * (gb[j] + l2 * b[j]) / n;
  }
  const counts = new Map();
  data.forEach(e => counts.set(e.teamId, (counts.get(e.teamId) || 0) + 1));
  const teams = teamIds.map((t, j) => ({ teamId: t, n: counts.get(t), offset: b[j], mult: Math.exp(b[j] / k) }));
  return { ok: true, n: data.length, a, k, teams };
}

export function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
