// Fight simulator + self-play tournament. Pure JS, no DOM: runs in a Web
// Worker in the app and in Node for tests.
//
// WHAT THIS IS: a generic MSF-style combat model (speed bar, basic / special /
// ultimate with cooldowns, roles, taunt, heals, buffs, turn-meter control)
// where synergy is a set of in-fight MECHANICS rather than a score bonus:
//   • damage amp for every living teammate you share a team with
//   • assists: synergy teammates may join your attacks
//   • turn-meter sharing when you use a special/ultimate
// Because those effects need teammates ALIVE, synergy is strong when a team is
// balanced and collapses when a fragile member dies — so "two weak
// characters with lots of synergy vs two strong ones with none" gets decided
// by the fights, not by a formula.
//
// WHAT THIS IS NOT: real character kits. Scopely doesn't publish them as
// data. The sim answers "given power, roles and synergy, what wins?" — and
// the battle log (real fights) remains the ground truth to check it against.

export function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ROLES = ['Brawler', 'Blaster', 'Protector', 'Support', 'Controller'];
const ROLE = {
  Brawler: { hp: 1.1, atk: 1.1, spd: 100 },
  Blaster: { hp: 0.85, atk: 1.3, spd: 104 },
  Protector: { hp: 1.35, atk: 0.8, spd: 95 },
  Support: { hp: 0.95, atk: 0.85, spd: 110 },
  Controller: { hp: 0.9, atk: 1.0, spd: 107 },
};

// Simulation knobs. Exposed so they can be tuned (and later fitted to the battle log).
export const SIM = {
  hpPerPower: 5,       // hp = power(k) × 5 × role  → ~5 equal-power basics to kill (MSF fights are short)
  ampPerAlly: 0.125,   // +12.5%·synergy damage per living synergy teammate
  assistChance: 0.5,   // chance = synergy × this, per teammate, per attack
  assistMult: 0.6,
  tmShare: 150,        // turn meter (of 1000) given to teammates × synergy on special/ult
  crit: 0.25, critMult: 1.75, dodge: 0.12, spread: 0.6, spdJitter: 0.2, startTM: 600, defUp: 0.3, offUp: 0.25,
  maxActions: 400,
  form: 0.3,           // per-fight random effectiveness (σ of log-normal): stands in for AI choices,
                       // counters and kit details the sim can't see. Bigger = more upsets.
};

// key "idA|idB" → strongest synergy value of any team containing both
export function synergyTable(teams) {
  const m = new Map();
  for (const t of teams) {
    const ids = [...new Set([...(t.coreIds || []), ...(t.altIds || [])])];
    const s = t.synergy ?? 0.3;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const k = pairKey(ids[i], ids[j]);
      if (s > (m.get(k) || 0)) m.set(k, s);
    }
  }
  return m;
}
const gauss = (rnd) => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);

function mkUnit(c, side, rnd, scale = 1) {
  const r = ROLE[c.role] || ROLE.Brawler;
  const p = (c.strength * scale) / 1000;
  const maxHp = Math.max(1, p * r.hp * SIM.hpPerPower);
  const form = Math.exp(SIM.form * gauss(rnd));
  return { id: c.id, name: c.name, side, role: ROLE[c.role] ? c.role : 'Brawler', maxHp, hp: maxHp, atk: p * r.atk * form,
    spd: r.spd * (1 - SIM.spdJitter / 2 + SIM.spdJitter * rnd()), tm: rnd() * SIM.startTM, cdS: 0, cdU: 2, defUp: 0, offUp: 0, taunt: 0, alive: true, syn: [] };
}

/**
 * One fight. A and B are arrays of { id, name, strength, role }.
 * Returns { winner: 0 (A) | 1 (B), actions }.
 */
export function fight(A, B, rnd, syn, opts = {}) {
  const units = [...A.map(c => mkUnit(c, 0, rnd, opts.scaleA || 1)), ...B.map(c => mkUnit(c, 1, rnd, opts.scaleB || 1))];
  for (const u of units) for (const v of units) {
    if (u !== v && u.side === v.side) { const s = syn.get(pairKey(u.id, v.id)); if (s) u.syn.push({ ally: v, s }); }
  }
  const alive = (side) => units.filter(u => u.alive && u.side === side);
  const amp = (u) => { let a = 1; for (const { ally, s } of u.syn) if (ally.alive) a += SIM.ampPerAlly * s; return a; };
  const hit = (u, t, mult) => {
    if (!t.alive || rnd() < SIM.dodge) return;
    let d = u.atk * mult * amp(u) * (u.offUp ? 1 + SIM.offUp : 1) * (t.defUp ? 1 - SIM.defUp : 1) * (1 - SIM.spread / 2 + SIM.spread * rnd());
    if (rnd() < SIM.crit) d *= SIM.critMult;
    t.hp -= d;
    if (t.hp <= 0) { t.hp = 0; t.alive = false; }
  };
  const pickTarget = (u, foes) => {
    const taunters = foes.filter(f => f.taunt > 0);
    if (taunters.length && rnd() < 0.8) return taunters[(rnd() * taunters.length) | 0];
    if ((u.role === 'Blaster' || u.role === 'Controller') && rnd() < 0.5) return foes.reduce((a, b) => (b.hp < a.hp ? b : a));
    return foes[(rnd() * foes.length) | 0];
  };
  const assists = (u, t) => {
    for (const { ally, s } of u.syn) if (ally.alive && t.alive && rnd() < s * SIM.assistChance) hit(ally, t, SIM.assistMult);
  };
  const shareTM = (u) => { for (const { ally, s } of u.syn) if (ally.alive) ally.tm += SIM.tmShare * s; };

  let actions = 0;
  while (actions < SIM.maxActions) {
    const a0 = alive(0), a1 = alive(1);
    if (!a0.length || !a1.length) break;
    // speed bar: advance to the next unit reaching 1000 turn meter
    let actor = null, dt = Infinity;
    for (const u of units) if (u.alive) { const t = Math.max(0, 1000 - u.tm) / u.spd; if (t < dt) { dt = t; actor = u; } }
    for (const u of units) if (u.alive) u.tm += u.spd * dt;
    actor.tm = 0;
    actions++;
    if (actor.cdS) actor.cdS--; if (actor.cdU) actor.cdU--;
    if (actor.defUp) actor.defUp--; if (actor.offUp) actor.offUp--; if (actor.taunt) actor.taunt--;
    const allies = actor.side ? a1 : a0, foes = actor.side ? a0 : a1;
    const t = pickTarget(actor, foes);
    const R = actor.role;
    if (actor.cdU === 0) {
      actor.cdU = 4;
      if (R === 'Blaster') foes.forEach(f => hit(actor, f, 1.3));
      else if (R === 'Brawler') { hit(actor, t, 2.4); foes.forEach(f => f !== t && hit(actor, f, 0.4)); }
      else if (R === 'Protector') { allies.forEach(a => (a.defUp = 2)); actor.taunt = 2; hit(actor, t, 1.0); }
      else if (R === 'Support') { allies.forEach(a => { a.hp = Math.min(a.maxHp, a.hp + a.maxHp * 0.25); a.offUp = 2; }); }
      else { foes.forEach(f => { hit(actor, f, 0.9); f.tm = Math.max(0, f.tm - 200); }); }
      shareTM(actor);
    } else if (actor.cdS === 0) {
      actor.cdS = 2;
      if (R === 'Blaster') hit(actor, t, 1.8);
      else if (R === 'Brawler') hit(actor, t, 1.6);
      else if (R === 'Protector') { actor.taunt = 2; actor.defUp = 2; hit(actor, t, 1.0); }
      else if (R === 'Support') { hit(actor, t, 0.8); allies.forEach(a => (a.hp = Math.min(a.maxHp, a.hp + a.maxHp * 0.1))); }
      else { hit(actor, t, 1.1); t.tm = Math.max(0, t.tm - 300); }
      assists(actor, t); shareTM(actor);
    } else {
      hit(actor, t, 1.0);
      assists(actor, t);
    }
  }
  const a0 = alive(0), a1 = alive(1);
  if (!a1.length && a0.length) return { winner: 0, actions };
  if (!a0.length && a1.length) return { winner: 1, actions };
  // timeout (or simultaneous wipe): most remaining health fraction wins
  const frac = (side) => units.filter(u => u.side === side).reduce((s, u) => s + u.hp / u.maxHp, 0);
  return { winner: frac(0) >= frac(1) ? 0 : 1, actions };
}

/** Win rate of A vs B over n fights (sides alternate seeds). */
export function matchup(A, B, syn, { n = 500, seed = 1, scaleA = 1, scaleB = 1 } = {}) {
  const rnd = rng32(seed);
  let w = 0;
  for (let i = 0; i < n; i++) if (fight(A, B, rnd, syn, { scaleA, scaleB }).winner === 0) w++;
  return w / n;
}

/**
 * How much power A needs (multiplier on A's power) to beat B 50/50.
 *  < 1 : A is better than its power says (e.g. synergy carrying it)
 *  > 1 : A needs more power than B to break even
 */
export function breakeven(A, B, syn, { n = 300, seed = 7, iters = 12 } = {}) {
  let lo = Math.log(0.2), hi = Math.log(5);
  for (let i = 0; i < iters; i++) {
    const mid = (lo + hi) / 2;
    const wr = matchup(A, B, syn, { n, seed: seed + i, scaleA: Math.exp(mid) });
    if (wr < 0.5) lo = mid; else hi = mid;
  }
  return Math.exp((lo + hi) / 2);
}

/* ---------------------------------------------------------------------- *
 * Self-play tournament
 *
 * A pool of lineups (your best version of every team, pure "power stacks"
 * with no synergy, and mutated mixes) fight each other endlessly.
 *   • Elo rating per lineup  → who actually wins
 *   • online logistic fit    → P(win) = σ(k·ln(powerA/powerB) + b_A − b_B)
 *     so exp(b/k) = "fights like ×N its power": the value of its synergy and
 *     composition, backed out of the results, with raw power factored away.
 *   • every few thousand fights, the worst non-anchor lineups are replaced by
 *     mutations of the best (swap 1–2 members), so it keeps searching for
 *     better combinations from YOUR roster.
 * ---------------------------------------------------------------------- */
export class Tournament {
  constructor({ chars, teams, seed = Date.now() % 1e9, poolSize = 64, setSize = 8 }) {
    this.setSize = setSize;
    this.chars = chars.filter(c => c.strength > 0);
    this.byId = new Map(this.chars.map(c => [c.id, c]));
    this.teams = teams;
    this.syn = synergyTable(teams);
    this.rnd = rng32(seed);
    this.poolSize = poolSize;
    this.fights = 0; this.k = 8; this.generation = 0;
    this.pool = []; this.keys = new Set();
    this.seedPool();
  }

  lineup(ids, kind, pinned = false, rating = 1500) {
    ids = [...new Set(ids)].filter(id => this.byId.has(id)).slice(0, 5);
    if (ids.length < 5) ids = this.fill(ids);
    if (ids.length < 5) return null;
    const key = [...ids].sort().join(',');
    if (this.keys.has(key)) return null;
    this.keys.add(key);
    const L = { key, ids, kind, pinned, rating, games: 0, wins: 0, b: 0,
      power: ids.reduce((s, id) => s + this.byId.get(id).strength, 0) };
    Object.assign(L, this.describe(ids));
    this.pool.push(L);
    return L;
  }

  fill(ids) {
    const have = new Set(ids);
    // prefer characters that share synergy with the ones already there
    const cand = this.chars.filter(c => !have.has(c.id))
      .map(c => ({ c, s: ids.reduce((a, id) => a + (this.syn.get(pairKey(id, c.id)) || 0), 0) }))
      .sort((a, b) => b.s - a.s || b.c.strength - a.c.strength);
    const out = [...ids];
    for (const { c } of cand) { if (out.length >= 5) break; out.push(c.id); }
    return out;
  }

  describe(ids) {
    // the groups covering the most members, e.g. "Sinister Six 3 + Gamma 2"
    const hits = this.teams.map(t => { const set = new Set([...t.coreIds, ...t.altIds]); return { t, n: ids.filter(id => set.has(id)).length }; })
      .filter(h => h.n >= 2).sort((a, b) => b.n - a.n);
    const best = hits[0];
    if (!best) return { teamId: null, label: 'Mixed' };
    const second = hits.find(h => h !== best && h.n >= 2 && ids.filter(id => !new Set([...best.t.coreIds, ...best.t.altIds]).has(id)).some(id => new Set([...h.t.coreIds, ...h.t.altIds]).has(id)));
    const label = best.n >= 5 || !second ? `${best.t.name} ${best.n}/5` : `${best.t.name} ${best.n} + ${second.t.name} ${Math.min(second.n, 5 - best.n)}`;
    return { teamId: best.n >= 3 ? best.t.id : null, label };
  }

  // members of a team/trait group that this roster owns
  groupIds(t) { return [...new Set([...t.coreIds, ...t.altIds])].filter(id => this.byId.has(id)); }

  // a random lineup: half the time a blend of two groups, else 5 random characters
  randomIds(avoid = new Set()) {
    const free = this.chars.filter(c => !avoid.has(c.id));
    if (free.length < 5) return null;
    const groups = this.teams.map(t => this.groupIds(t).filter(id => !avoid.has(id))).filter(g => g.length >= 2);
    const shuffle = (a) => a.map(x => [this.rnd(), x]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
    if (groups.length && this.rnd() < 0.5) {
      const g1 = groups[(this.rnd() * groups.length) | 0], g2 = groups[(this.rnd() * groups.length) | 0];
      const n1 = 2 + ((this.rnd() * 2) | 0);
      const ids = [...new Set([...shuffle(g1).slice(0, n1), ...shuffle(g2)])].slice(0, 5);
      for (const c of shuffle(free)) { if (ids.length >= 5) break; if (!ids.includes(c.id)) ids.push(c.id); }
      return ids;
    }
    return shuffle(free).slice(0, 5).map(c => c.id);
  }

  // Best set of lineups with no character used twice: greedy by rating among tested lineups.
  bestSet(maxTeams = 8, minGames = 25) {
    const used = new Set(), out = [];
    for (const L of [...this.pool].filter(L => L.games >= minGames && L.kind !== 'stack').sort((a, b) => b.rating - a.rating)) {
      if (L.ids.some(id => used.has(id))) continue;
      out.push(L); L.ids.forEach(id => used.add(id));
      if (out.length >= maxTeams) break;
    }
    return out;
  }

  seedPool() {
    // 1. your best version of each team (anchors)
    for (const t of this.teams) {
      const ids = [...t.coreIds, ...t.altIds].filter(id => this.byId.has(id))
        .sort((a, b) => (t.coreIds.includes(b) - t.coreIds.includes(a)) || this.byId.get(b).strength - this.byId.get(a).strength);
      if (ids.filter(id => t.coreIds.includes(id)).length >= 3) this.lineup(ids.slice(0, 5), 'team', false);
    }
    // 2. pure power stacks — no regard for synergy (control group)
    const sorted = [...this.chars].sort((a, b) => b.strength - a.strength);
    for (let i = 0; i < 3; i++) {
      const L = this.lineup(sorted.slice(i * 5, i * 5 + 5).map(c => c.id), 'stack', true);
      if (L) L.label = `Power stack #${i + 1}`;
    }
    // 3. random picks and two-group blends, so mixed teams get a fair shot
    let guard = 0;
    while (this.pool.length < this.poolSize * 0.75 && guard++ < 300) { const ids = this.randomIds(); if (ids) this.lineup(ids, 'random'); }
    // 4. mutants to fill the pool
    guard = 0;
    while (this.pool.length < this.poolSize && guard++ < 500) this.mutate(this.pool[(this.rnd() * this.pool.length) | 0] || null);
  }

  mutate(parent) {
    let ids;
    if (!parent) ids = this.chars.map(c => c.id).sort(() => this.rnd() - 0.5).slice(0, 5);
    else {
      ids = [...parent.ids];
      const swaps = this.rnd() < 0.7 ? 1 : 2;
      for (let s = 0; s < swaps; s++) {
        const out = (this.rnd() * 5) | 0;
        const rest = ids.filter((_, i) => i !== out);
        let pick;
        if (this.rnd() < 0.6) {
          // someone with synergy to the remaining four
          const cand = this.chars.filter(c => !ids.includes(c.id) && rest.some(id => this.syn.has(pairKey(id, c.id))));
          pick = cand[(this.rnd() * cand.length) | 0];
        }
        if (!pick) {
          const top = (this.rnd() < 0.7 ? [...this.chars].sort((a, b) => b.strength - a.strength).slice(0, 40) : this.chars).filter(c => !ids.includes(c.id));
          pick = top[(this.rnd() * top.length) | 0];
        }
        if (pick) ids[out] = pick.id;
      }
    }
    return this.lineup(ids, 'mutant', false, parent ? parent.rating : 1500);
  }

  pickPair() {
    const P = this.pool, r = this.rnd;
    // a: least-played of a small random sample (keeps coverage even)
    let a = P[(r() * P.length) | 0];
    for (let i = 0; i < 3; i++) { const x = P[(r() * P.length) | 0]; if (x.games < a.games) a = x; }
    let b;
    if (r() < 0.5) { // similar rating → informative fights
      let best = Infinity;
      for (let i = 0; i < 6; i++) { const x = P[(r() * P.length) | 0]; const d = Math.abs(x.rating - a.rating); if (x !== a && d < best) { best = d; b = x; } }
    }
    while (!b || b === a) b = P[(r() * P.length) | 0];
    return [a, b];
  }

  step(n = 100) {
    if (this.pool.length < 2) return;
    for (let i = 0; i < n; i++) {
      const [a, b] = this.pickPair();
      const res = fight(a.ids.map(id => this.byId.get(id)), b.ids.map(id => this.byId.get(id)), this.rnd, this.syn);
      const y = res.winner === 0 ? 1 : 0;
      // Elo
      const ea = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
      const K = (g) => Math.max(6, 32 / Math.sqrt(1 + g / 25));
      a.rating += K(a.games) * (y - ea); b.rating -= K(b.games) * (y - ea);
      a.games++; b.games++; a.wins += y; b.wins += 1 - y;
      // online logistic: power-adjusted strength
      const lr = 0.02, x = Math.log(a.power / b.power);
      const p = 1 / (1 + Math.exp(-(this.k * x + a.b - b.b)));
      const e = y - p;
      this.k = Math.min(30, Math.max(1, this.k + 0.05 * e * x));
      a.b += lr * e - lr * 0.001 * a.b; b.b -= lr * e + lr * 0.001 * b.b;
      this.fights++;
      if (this.fights % 1500 === 0) this.evolve();
    }
  }

  evolve() {
    this.generation++;
    const mature = this.pool.filter(L => !L.pinned && L.games >= 30).sort((a, b) => a.rating - b.rating);
    const drop = mature.slice(0, Math.ceil(mature.length * 0.25));
    for (const L of drop) { this.pool.splice(this.pool.indexOf(L), 1); this.keys.delete(L.key); }
    const elite = [...this.pool].sort((a, b) => b.rating - a.rating).slice(0, 8);
    let guard = 0;
    // fresh random/blended teams, some built only from characters the top teams don't use
    const set = this.bestSet(this.setSize || 8, 10);
    for (let i = 0; i < 6 && guard++ < 60; i++) {
      const k = (this.rnd() * (set.length + 1)) | 0;
      const avoid = new Set(set.slice(0, k).flatMap(L => L.ids));
      const ids = this.randomIds(avoid); if (ids) this.lineup(ids, 'random', false, 1450);
    }
    guard = 0;
    while (this.pool.length < this.poolSize && guard++ < 200) this.mutate(elite[(this.rnd() * elite.length) | 0]);
  }

  snapshot(top = 40) {
    // reference = the no-synergy power stacks, so ×N reads as
    // "fights like N× the power of a synergy-free team"
    const stacks = this.pool.filter(L => L.kind === 'stack' && L.games > 0);
    const bRef = stacks.length ? stacks.reduce((s, L) => s + L.b * L.games, 0) / stacks.reduce((s, L) => s + L.games, 0) : 0;
    const mult = (L) => Math.exp((L.b - bRef) / this.k);
    const ranked = [...this.pool].sort((a, b) => b.rating - a.rating);
    const view = (L) => ({ key: L.key, ids: L.ids, names: L.ids.map(id => this.byId.get(id)?.name || id), label: L.label, kind: L.kind, teamId: L.teamId,
      rating: L.rating, games: L.games, winRate: L.games ? L.wins / L.games : 0, power: L.power, mult: mult(L) });
    // synergy value per team: games-weighted mean multiplier of lineups built around it
    const agg = new Map();
    for (const L of this.pool) {
      if (!L.teamId || L.games < 20) continue;
      const a = agg.get(L.teamId) || { teamId: L.teamId, w: 0, m: 0, games: 0, best: 0 };
      a.w += L.games; a.m += Math.log(mult(L)) * L.games; a.games += L.games; a.best = Math.max(a.best, L.rating);
      agg.set(L.teamId, a);
    }
    const teams = [...agg.values()].map(a => ({ teamId: a.teamId, name: this.teams.find(t => t.id === a.teamId)?.name, mult: Math.exp(a.m / a.w), games: a.games, bestRating: a.best }))
      .sort((a, b) => b.mult - a.mult);
    return { fights: this.fights, generation: this.generation, k: this.k, lineups: ranked.slice(0, top).map(view), teams,
      set: this.bestSet(this.setSize).map(view) };
  }

  save() {
    return { fights: this.fights, k: this.k, generation: this.generation,
      pool: this.pool.map(({ key, ids, kind, pinned, rating, games, wins, b }) => ({ key, ids, kind, pinned, rating, games, wins, b })) };
  }

  restore(s) {
    if (!s?.pool?.length) return false;
    this.pool = []; this.keys = new Set();
    for (const p of s.pool) {
      if (!p.ids.every(id => this.byId.has(id))) continue;
      const L = this.lineup(p.ids, p.kind, p.kind === 'stack', p.rating);
      if (L) Object.assign(L, { games: p.games, wins: p.wins, b: p.b, label: p.kind === 'stack' ? (s.pool.find(q => q.key === p.key && q.label)?.label || L.label) : L.label });
    }
    this.fights = s.fights || 0; this.k = s.k || 8; this.generation = s.generation || 0;
    // re-label stacks
    let i = 0; for (const L of this.pool) if (L.kind === 'stack') L.label = `Power stack #${++i}`;
    while (this.pool.length < this.poolSize) if (!this.mutate(this.pool[(this.rnd() * this.pool.length) | 0])) break;
    return true;
  }
}
