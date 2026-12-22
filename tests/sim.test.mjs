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
  for (let i = 1; i < snap.lineups.length; i++) assert.ok(snap.lineups[i - 1].score >= snap.lineups[i].score);
  assert.ok(snap.best.every(L => L.games >= 60), 'best list only has proven lineups');
  assert.ok(snap.history.length >= 1, 'best score is recorded each generation');
  assert.ok(snap.lineups.every(L => new Set(L.ids).size === 5));
  assert.ok(snap.teams.length > 0 && snap.teams.every(t => t.mult > 0));
  const T2 = new Tournament({ chars, teams, seed: 2 });
  T2.restore(JSON.parse(JSON.stringify(T.save())));
  assert.equal(T2.fights, 4000);
  assert.equal(T2.snapshot().lineups[0].key, snap.lineups[0].key);
});

test('sim explores mixed teams and its best set never reuses a character', async () => {
  const { Tournament } = await import('../js/sim.js');
  const mk = (p, n) => Array.from({ length: n }, (_, i) => ({ id: p + i, name: p + i, strength: 100 + i * 3, role: ['Brawler', 'Blaster', 'Protector', 'Support', 'Controller'][i % 5] }));
  const chars = [...mk('six', 7), ...mk('gam', 6), ...mk('x', 12)];
  const teams = [{ id: 'six', name: 'Sinister Six', coreIds: chars.slice(0, 5).map(c => c.id), altIds: ['six5', 'six6'], synergy: 0.3 },
    { id: 'gam', name: 'Gamma', coreIds: ['gam0', 'gam1', 'gam2', 'gam3', 'gam4'], altIds: ['gam5'], synergy: 0.3 }];
  const T = new Tournament({ chars, teams, seed: 3, setSize: 4 });
  T.step(6000);
  const snap = T.snapshot();
  assert.ok(T.pool.some(L => / \+ /.test(L.label)), 'some lineup is a blend of two groups');
  const ids = snap.set.flatMap(L => L.ids);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(snap.set.length >= 2);
});

test('fight log: one fight play by play, same result as without it', async () => {
  const { fight, rng32, synergyTable } = await import('../js/sim.js');
  const kit = { basic: { name: 'Smash', text: 'Attack primary target for 250% Piercing.\nApply 1 Bleed to primary target.' },
    passive: { name: 'Tough', text: 'On Spawn:\n> Gain Deathproof.\nWhen this character is attacked:\n> Gain Counter.' } };
  const mk = (i) => ({ id: 'h' + i, name: 'H' + i, strength: 300000, role: 'Brawler', traits: ['X'], kit: i % 2 ? kit : null });
  const A = [0, 1, 2].map(mk), B = [3, 4, 5].map(mk), syn = synergyTable([]);
  const log = [];
  const r1 = fight(A, B, rng32(9), syn, { log }), r2 = fight(A, B, rng32(9), syn);
  assert.deepEqual(r1, r2);
  const kinds = new Set(log.map(e => e.k));
  for (const k of ['start', 'turn', 'use', 'hit', 'fx', 'react', 'end', 'final']) assert.ok(kinds.has(k), k);
  assert.ok(log.some(e => e.k === 'react' && e.ab === 'Tough' && e.ev?.type === 'attacked'));
  assert.equal(log.filter(e => e.k === 'turn').length, r1.actions);
});

test('damage formula: armor, piercing shred, split piercing, Defense Up last, real stats', async () => {
  const { SIM, setKnownTraits, fitStats } = await import('../js/sim.js');
  const keep = { spread: SIM.spread, formReal: SIM.formReal };
  SIM.spread = 0; SIM.formReal = 0;
  try {
    setKnownTraits(['X']);
    const st = (o) => ({ health: 1e7, damage: 1000, armor: 500, critChance: 0, dodgeChance: 0, blockChance: 0, speed: 100, ...o });
    const one = (basic, defPassive = '', defStats = {}) => {
      const a = { id: 'a', name: 'A', strength: 300000, role: 'Brawler', traits: ['X'], stats: st({ speed: 1000 }), kit: { basic: { name: 'B', text: basic } } };
      const d = { id: 'd', name: 'D', strength: 300000, role: 'Brawler', traits: ['X'], stats: st(defStats), kit: { basic: { name: 'B', text: 'Gain Defense Up.' }, passive: { name: 'P', text: defPassive } } };
      fitStats([a, d]);
      const log = []; fight([a], [d], rng32(1), new Map(), { log });
      const h = log.find(e => e.k === 'hit' && e.s === 0); return +h.t.match(/for ([\d,]+)/)[1].replace(/,/g, '');
    };
    assert.equal(one('Attack primary target for 300% Damage.'), 2500);                 // 3000 − 500 armor
    assert.equal(one('Attack primary target for 300% Piercing.'), 3000);               // piercing ignores armor
    assert.equal(one('Attack primary target for 200% Damage + 100% Piercing.', '', { armor: 1500 }), 2500); // 2000 − (1500 − 1000) + 1000
    assert.equal(one('Attack primary target for 300% Piercing.', 'On Spawn:\n> Gain Defense Up.'), 1500); // Defense Up halves piercing too
  } finally { Object.assign(SIM, keep); fitStats([]); }
});

test('draft: finds a full trait team, then the next best without overlap', async () => {
  const { Draft } = await import('../js/sim.js');
  const g = Array.from({ length: 7 }, (_, i) => ({ id: 'g' + i, name: 'G' + i, strength: 240000, role: 'Brawler', traits: ['Gamma'],
    kit: { basic: { name: 'B', text: 'Attack primary target for 300% Damage + 120% Damage per GAMMA ally.' } } }));
  const o = Array.from({ length: 13 }, (_, i) => ({ id: 'o' + i, name: 'O' + i, strength: 300000 + i * 1000, role: 'Brawler', traits: ['Other' + (i % 4)],
    kit: { basic: { name: 'B', text: 'Attack primary target for 300% Damage.' } } }));
  const teams = [{ id: 'auto:Gamma', name: 'Gamma', coreIds: g.map(c => c.id), altIds: [], synergy: 0.15 }];
  const D = new Draft({ chars: [...g, ...o], teams, seed: 3 });
  for (let i = 0; i < 2000 && !D.done; i++) D.step(500);
  const s = D.snapshot();
  assert.ok(s.done);
  assert.equal(s.locked.length, 4);
  assert.deepEqual(s.locked[0].ids.filter(id => id.startsWith('g')).length, 5, s.locked[0].names.join());
  const all = s.locked.flatMap(L => L.ids); assert.equal(new Set(all).size, all.length);
  // every tier is searched against its own peers, so the last team still wins some fights there
  assert.ok(s.locked.at(-1).win > 0.2, 'last tier still has something to beat');
  assert.ok(s.locked[0].topWin >= s.locked.at(-1).topWin);
});

test('bracket: top seeds get byes, every match is 100 fights, one champion', async () => {
  const { runBracket } = await import('../js/sim.js');
  const chars = Array.from({ length: 30 }, (_, i) => ({ id: 'c' + i, name: 'C' + i, strength: 400000 - i * 9000, role: 'Brawler', traits: [] }));
  const lineups = Array.from({ length: 6 }, (_, k) => chars.slice(k * 5, k * 5 + 5).map(c => c.id));
  const B = runBracket({ chars, teams: [], lineups, seed: 2 });
  assert.equal(B.size, 8); assert.equal(B.rounds.length, 3);
  const byes = B.rounds[0].filter(m => m.bye).map(m => m.w).sort();
  assert.deepEqual(byes, [1, 2]);
  for (const r of B.rounds) for (const m of r) if (!m.bye) { assert.equal(m.wa + m.wb, 100); assert.ok([m.a, m.b].includes(m.w)); }
  assert.equal(B.rounds.at(-1).length, 1); assert.equal(B.champion, B.rounds.at(-1)[0].w);
});

test('draft keeps defending its teams after the first pass, and resumes from a save', async () => {
  const { Draft } = await import('../js/sim.js');
  const chars = Array.from({ length: 15 }, (_, i) => ({ id: 'c' + i, name: 'C' + i, strength: 400000 - i * 15000, role: 'Brawler', traits: [] }));
  const D = new Draft({ chars, teams: [], seed: 4 });
  for (let i = 0; i < 400 && !D.done; i++) D.step(500);
  assert.ok(D.done);
  for (let i = 0; i < 400 && D.snapshot().passes < 1; i++) D.step(500);
  const s = D.snapshot();
  assert.ok(s.passes >= 1 && s.checks >= 3);
  assert.equal(s.locked.length, 3);
  assert.ok(s.locked.some(L => L.defended > 0), 'clear favourites hold their slots');
  const R = new Draft({ chars, teams: [], seed: 4, saved: D.save() }); R.step(200);
  assert.equal(R.snapshot().passes, s.passes); assert.equal(R.snapshot().locked.length, 3);
});

test('Draft max teams: stops at N, keeps the teams when N is raised, drops extras when lowered', async () => {
  const { Draft } = await import('../js/sim.js');
  const chars = Array.from({ length: 25 }, (_, i) => ({ id: 'c' + i, name: 'C' + i, strength: 400000 - i * 12000, role: 'Brawler', traits: [] }));
  const D = new Draft({ chars, teams: [], seed: 4, maxTeams: 2 });
  for (let i = 0; i < 400 && !D.done; i++) D.step(500);
  assert.equal(D.locked.length, 2, 'a 2-team draft stops at 2');
  const first = D.locked.map(L => L.ids.join());
  D.setMax(3); for (let i = 0; i < 400 && D.locked.length < 3; i++) D.step(500);
  assert.equal(D.locked.length, 3, 'raising it drafts one more');
  assert.deepEqual(D.locked.slice(0, 2).map(L => L.ids.join()), first, 'without redoing the first two');
  D.setMax(1); assert.equal(D.locked.length, 1);
  const R = new Draft({ chars, teams: [], seed: 4, saved: D.save(), maxTeams: 1 }); assert.equal(R.locked.length, 1);
});

test('release versions agree: app, service worker cache and draft engine', async () => {
  const fs = await import('node:fs'); const { ENGINE_VERSION } = await import('../js/sim.js');
  const app = +fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8').match(/APP_VERSION = (\d+)/)[1];
  const sw = +fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8').match(/squad-lab-v(\d+)/)[1];
  assert.equal(ENGINE_VERSION, app, 'bump ENGINE_VERSION in sim.js with APP_VERSION'); assert.equal(sw, app);
});
