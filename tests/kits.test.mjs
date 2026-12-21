import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAbility, parseKit } from '../js/kits.js';
import { fight, rng32, setKnownTraits, matchup } from '../js/sim.js';

const TR = ['Gamma', 'Sinister Six', 'Hero', 'Villain', 'Mutant', 'Brawler'];

test('reads common attack and effect lines', () => {
  const p = parseAbility('Attack primary target for 300% Piercing.\nApply 2 Bleed to primary target.\nOn Crit, gain +1 Offense Up.', TR);
  assert.equal(p.unread.length, 0, p.unread.join(' | '));
  assert.deepEqual(p.steps[0].ops[0], { op: 'attack', to: 'primary', pct: 300, pierce: true, hits: 1 });
  assert.deepEqual(p.steps[1].ops[0], { op: 'apply', effect: 'Bleed', count: 2, to: 'primary' });
  assert.equal(p.steps[2].cond.k, 'crit'); assert.equal(p.steps[2].ops[0].to, 'self');
});

test('reads heals, speed bar, flips, assists and trait conditions', () => {
  const p = parseAbility([
    'Attack all enemies for 150% Damage and apply Defense Down.',
    'Heal all allies for 20% of this character\'s Max Health.',
    'Fill all allies\' Speed Bar by 10%.',
    'Flip 2 positive effects on primary target.',
    'If a Gamma ally is in the battle, call a random Gamma ally to assist.',
    'For each Sinister Six ally, gain 1 Defense Up.',
    'In War, gain 2 Offense Up.',
    'Whenever an ally is hit, do something strange.',
  ].join('\n'), TR);
  assert.equal(p.steps.length, 6);
  assert.equal(p.steps[0].ops[1].to, 'enemies');
  assert.equal(p.steps[1].ops[0].src, 'self');
  assert.equal(p.steps[2].ops[0].pct, 10);
  assert.equal(p.steps[3].ops[0].op, 'flip');
  assert.deepEqual(p.steps[4].cond, { k: 'ally', trait: 'Gamma', min: 1 });
  assert.equal(p.steps[4].ops[0].trait, 'Gamma');
  assert.equal(p.steps[5].cond.k, 'forEach');
  assert.equal(p.skipped.length, 1); assert.equal(p.unread.length, 1);
});

test('characters with real kits fight with them', () => {
  setKnownTraits(TR);
  const kit = (basic, special, ultimate, passive) => ({ basic: { name: 'B', text: basic }, special: { name: 'S', text: special, start: 0, cost: 2 },
    ultimate: { name: 'U', text: ultimate, start: 0, cost: 4 }, passive: { name: 'P', text: passive } });
  const plain = (id) => ({ id, name: id, strength: 300000, role: 'Brawler', traits: ['Hero'],
    kit: kit('Attack primary target for 300% Damage.', 'Attack primary target for 300% Damage.', 'Attack primary target for 300% Damage.', '') });
  const stunner = (id) => ({ ...plain(id), traits: ['Villain'],
    kit: kit('Attack primary target for 300% Damage.', 'Attack primary target for 300% Damage and apply Stun.', 'Attack all enemies for 300% Damage and apply 2 Defense Down.', 'At the start of this character\'s turn, heal self for 10% Max Health.') });
  const A = ['a1', 'a2', 'a3'].map(stunner), B = ['b1', 'b2', 'b3'].map(plain);
  const wr = matchup(A, B, new Map(), { n: 400, seed: 5 });
  assert.ok(wr > 0.75, 'stun + AoE + self-heal kit should beat a plain kit at equal power, got ' + wr);
  const r = fight(A, B, rng32(1), new Map());
  assert.ok(r.actions > 3);
});

test('kit coverage is reported', () => {
  const k = parseKit({ basic: { name: 'x', text: 'Attack primary target for 200% Damage.\nDo a backflip.' } }, TR);
  assert.equal(k.coverage, 0.5);
});
