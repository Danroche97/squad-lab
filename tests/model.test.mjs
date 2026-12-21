import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrate, estimatePower, rankTeams, bestLineup, recommendUpgrades, fitSynergy, evaluateTeam, normalizeTeam } from '../js/model.js';
import { freshState, demoRoster, importCSV, importRosterJSON, toCSV } from '../js/store.js';

const demo = () => { const s = freshState(); demoRoster(s); return s; };

test('calibration recovers a hidden linear power formula', () => {
  const truth = { intercept: 5000, level: 1200, gear: 2200, gear2: 1100, yellow: 5000, red: 11000, abil: 2800, iso: 4500 };
  let seed = 3; const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const chars = Array.from({ length: 60 }, () => {
    const c = { owned: true, level: 20 + Math.round(r() * 80), gear: 1 + Math.round(r() * 19), yellow: Math.round(r() * 7), red: Math.round(r() * 7),
      abilities: { basic: Math.round(r() * 8), special: Math.round(r() * 8), ultimate: Math.round(r() * 7), passive: Math.round(r() * 5) }, iso: Math.round(r() * 15) };
    c.power = estimatePower(c, truth); return c;
  });
  const fit = calibrate(chars, 1e-9);
  assert.ok(fit.ok);
  assert.ok(fit.r2 > 0.9999, 'r2 ' + fit.r2);
  for (const k of ['level', 'gear2', 'red', 'abil', 'iso']) assert.ok(Math.abs(fit.weights[k] - truth[k]) / truth[k] < 0.02, k);
});

test('calibration refuses with too little data', () => {
  assert.equal(calibrate([{ owned: true, power: 1000, level: 10 }]).ok, false);
});

test('full core team beats same-power partial team (synergy)', () => {
  const s = freshState();
  const mk = (name, power) => { const c = s.chars.find(x => x.name === name); Object.assign(c, { owned: true, power }); };
  ['Ikaris', 'Sersi', 'Kingo', 'Gilgamesh', 'Ajak'].forEach(n => mk(n, 100000));
  const byId = new Map(s.chars.map(c => [c.id, c]));
  const team = normalizeTeam(s.teams.find(t => t.id === 'eternals'), s.chars);
  const full = evaluateTeam(team, byId);
  Object.assign(s.chars.find(x => x.name === 'Ajak'), { owned: false });
  Object.assign(s.chars.find(x => x.name === 'Thena'), { owned: true, power: 100000 });
  const partial = evaluateTeam(team, byId);
  assert.equal(full.coreCount, 5); assert.equal(partial.coreCount, 4);
  assert.ok(full.score > partial.score);
  assert.ok(Math.abs(full.synMul - 1.3) < 1e-9);
});

test('weakest link: balanced team beats lopsided team of equal total', () => {
  const s = freshState();
  const t = normalizeTeam(s.teams.find(t => t.id === 'eternals'), s.chars);
  const set = (ps) => { ['Ikaris', 'Sersi', 'Kingo', 'Gilgamesh', 'Ajak'].forEach((n, i) => Object.assign(s.chars.find(x => x.name === n), { owned: true, power: ps[i] })); return evaluateTeam(t, new Map(s.chars.map(c => [c.id, c]))).score; };
  assert.ok(set([100, 100, 100, 100, 100]) > set([180, 180, 80, 40, 20]));
});

test('rankings, lineup and upgrades on demo roster', () => {
  const s = demo();
  const ranked = rankTeams(s);
  assert.ok(ranked.length > 5);
  for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].score >= ranked[i].score);
  const L = bestLineup(s, 6);
  const seen = new Set();
  for (const r of L) for (const m of r.members) { assert.ok(!seen.has(m.id), 'character reused: ' + m.id); seen.add(m.id); }
  const recs = recommendUpgrades(s);
  assert.ok(recs.length > 0);
  for (let i = 1; i < recs.length; i++) assert.ok(recs[i - 1].value >= recs[i].value);
  assert.ok(recs.every(r => r.gain > 0 && r.cost > 0));
});

test('battle log backs out a team that over-performs its power', () => {
  let seed = 11; const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const log = [];
  for (let i = 0; i < 400; i++) {
    const teamId = i % 2 ? 'strong' : 'weak';
    const my = 1e6, opp = my * (0.7 + r() * 0.6);
    const eff = teamId === 'strong' ? my * 1.25 : my * 0.9;   // hidden synergy
    const p = 1 / (1 + Math.exp(-3 * Math.log(eff / opp)));
    log.push({ teamId, my, opp, win: r() < p });
  }
  const fit = fitSynergy(log);
  assert.ok(fit.ok);
  const strong = fit.teams.find(t => t.teamId === 'strong').mult, weak = fit.teams.find(t => t.teamId === 'weak').mult;
  assert.ok(strong > weak, `${strong} vs ${weak}`);
  assert.ok(strong / weak > 1.15 && strong / weak < 1.8, 'ratio ' + strong / weak);
});

test('CSV round trip', () => {
  const s = demo();
  const csv = toCSV(s);
  const s2 = freshState();
  const n = importCSV(s2, csv);
  assert.equal(n, s.chars.filter(c => c.owned).length);
  const a = s.chars.find(c => c.owned), b = s2.chars.find(c => c.id === a.id);
  assert.equal(b.gear, a.gear); assert.equal(b.abilities.ultimate, a.abilities.ultimate);
});

test('API-shaped roster JSON is mapped', () => {
  const s = freshState();
  const json = { data: [
    { id: 'Ikaris', level: 95, gearTier: 18, activeYellow: 7, activeRed: 5, power: 450000, basic: 7, special: 7, ultimate: 7, passive: 5, iso8: { matrixTier: 3, class: 5 } },
    { id: 'SpiderManNoir', level: 60, gearTier: 10, activeYellow: 4, power: 90000, traits: ['Hero', 'Spider'] },
  ] };
  const r = importRosterJSON(s, json, { SpiderManNoir: 'Spider-Man (Noir)' });
  assert.equal(r.n, 2);
  const ik = s.chars.find(c => c.name === 'Ikaris');
  assert.equal(ik.owned, true); assert.equal(ik.gear, 18); assert.equal(ik.red, 5); assert.equal(ik.iso, 8);
  const noir = s.chars.find(c => c.name === 'Spider-Man (Noir)');
  assert.ok(noir && noir.traits.includes('Spider'));
});

test('old saves pick up the documented sign-in addresses', async () => {
  const { load, API_DEFAULTS } = await import('../js/store.js');
  globalThis.localStorage = { getItem: () => JSON.stringify({ api: { authUrl: '', tokenUrl: '', scope: 'm3p.f.pr.ros m3p.f.pr.pro openid offline', clientId: 'x' } }), setItem() {} };
  const s = load();
  assert.equal(s.api.authUrl, API_DEFAULTS.authUrl);
  assert.equal(s.api.scope, 'm3p.f.pr.pro m3p.f.pr.ros');
  assert.equal(s.api.clientId, 'x');
});

test('roster import unwraps nested gear', async () => {
  const { freshState, importRosterJSON } = await import('../js/store.js');
  const st = freshState();
  importRosterJSON(st, { data: [{ id: 'Brawn', level: 90, gear: { tier: 17, slots: [] }, activeYellow: 7, activeRed: 5, power: 300000 }] });
  const c = st.chars.find(c => c.name === 'Brawn');
  assert.equal(c.gear, 17); assert.equal(c.red, 5);
});

test('connect settings survive reset, backup restore and paste between copies', async () => {
  const mem = {}; globalThis.localStorage = { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } };
  const { freshState, save, load, importRosterJSON } = await import('../js/store.js');
  const st = freshState(); st.api.clientId = 'abc'; st.api.apiKey = 'k'; save(st);
  delete mem['msf-optimizer:v1']; for (const k of Object.keys(mem)) if (!k.includes('connect')) delete mem[k];
  assert.equal(load().api.clientId, 'abc');            // main save gone, connect copy remains
  const s2 = load(); importRosterJSON(s2, { version: 1, chars: [], teams: [], api: { token: '', apiKey: '' } });
  assert.equal(s2.api.clientId, 'abc'); assert.equal(s2.api.apiKey, 'k'); // backup restore keeps them
  const s3 = freshState(); const r = importRosterJSON(s3, { squadLabConnect: { clientId: 'zzz', redirect: '' } });
  assert.equal(r.kind, 'connect'); assert.equal(s3.api.clientId, 'zzz');
});
