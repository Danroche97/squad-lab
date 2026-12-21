import test from 'node:test';
import assert from 'node:assert/strict';
import { fight, matchup, breakeven, synergyTable, rng32, Tournament } from '../js/sim.js';
import { freshState, demoRoster } from '../js/store.js';
import { allTeams, strength } from '../js/model.js';

const ROLES = ['Brawler', 'Blaster', 'Protector', 'Support', 'Controller'];
const mk = (pre, n, p) => Array.from({ length: n }, (_, i) => ({ id: pre + i, name: pre + i, strength: p, role: ROLES[i % 5] }));
const none = new Map();

test('fights are deterministic for a seed and always produce a winner', () => {
  const A = mk('a', 5, 3e5), B = mk('b', 5, 3e5);
  const r1 = fight(A, B, rng32(42), none), r2 = fight(A, B, rng32(42), none);
  assert.deepEqual(r1, r2);
  assert.ok(r1.winner === 0 || r1.winner === 1);
});

test('mirror match is roughly 50/50', () => {
  const wr = matchup(mk('a', 5, 3e5), mk('b', 5, 3e5), none, { n: 3000, seed: 3 });
  assert.ok(wr > 0.45 && wr < 0.55, String(wr));
});

test('more power wins more, but upsets still happen', () => {
  const wr = matchup(mk('a', 5, 3.3e5), mk('b', 5, 3e5), none, { n: 3000, seed: 5 });
  assert.ok(wr > 0.58 && wr < 0.85, String(wr));
});

test('synergy wins at equal power and is worth a measurable amount of power', () => {
  const A = mk('a', 5, 3e5), B = mk('b', 5, 3e5);
  const syn = synergyTable([{ coreIds: A.map(c => c.id), altIds: [], synergy: 0.3 }]);
  assert.ok(matchup(A, B, syn, { n: 2000, seed: 9 }) > 0.7);
  const be = breakeven(A, B, syn);
  assert.ok(be > 0.6 && be < 0.95, String(be)); // synergy team ties at 60–95% of B's power
});

test("synergy can't beat a big enough power gap (2 weak + synergy vs 2 strong)", () => {
  const A = mk('a', 2, 2e5), B = mk('b', 2, 3e5);
  const syn = synergyTable([{ coreIds: A.map(c => c.id), altIds: [], synergy: 1 }]);
  assert.ok(matchup(A, B, syn, { n: 2000, seed: 2 }) < 0.4);
});

test('tournament runs, evolves, ranks, and saves/restores', () => {
  const s = freshState(); demoRoster(s);
  const chars = s.chars.filter(c => c.owned).map(c => ({ id: c.id, name: c.name, strength: strength(c, s.weights), role: c.role }));
  const teams = allTeams(s);
  const T = new Tournament({ chars, teams, seed: 1 });
  assert.ok(T.pool.length >= 20);
  T.step(4000);
  const snap = T.snapshot();
  assert.equal(snap.fights, 4000);
  assert.ok(snap.generation >= 2);
  for (let i = 1; i < snap.lineups.length; i++) assert.ok(snap.lineups[i - 1].rating >= snap.lineups[i].rating);
  assert.ok(snap.lineups.every(L => new Set(L.ids).size === 5));
  assert.ok(snap.teams.length > 0 && snap.teams.every(t => t.mult > 0));
  const T2 = new Tournament({ chars, teams, seed: 2 });
  T2.restore(JSON.parse(JSON.stringify(T.save())));
  assert.equal(T2.fights, 4000);
  assert.equal(T2.snapshot().lineups[0].key, snap.lineups[0].key);
});
