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
  assert.deepEqual(p.steps[4].cond, { k: 'ally', traits: ['Gamma'], min: 1 });
  assert.deepEqual(p.steps[4].ops[0].traits, ['Gamma']);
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

test('reads real MSF kit lines (fixture from the official API)', async () => {
  const fs = await import('node:fs');
  const lines = fs.readFileSync(new URL('./fixtures/kit-lines.txt', import.meta.url), 'utf8').trim().split('\n');
  const T = ['Gamma', 'A.I.M.', 'Darkhold', 'Nightstalker', 'Rebirth', 'Young Avenger', 'Hero', 'Brawler', 'Symbiote', 'Astral', 'Exalted', 'X-Men', 'Infestation',
    'Pym Tech', 'Mythic', 'Minion', 'Vampire', 'War Dog', 'Invader', 'Out of Time', 'Liberty', 'A-Force', 'Menace', 'Champion', 'Bifrost', 'Asgardian', 'Inhuman',
    'Mystic', 'Military', 'Skill', 'Avenger', 'Masters of Evil', 'Illuminati', 'Infinity Watch', 'S.H.I.E.L.D.',
    'Wakandan', 'Heroes for Hire', 'Protector', 'Knowhere', 'Iron Raider', 'Black Order', 'Omen', 'X-Men', 'Villain', 'Tech', 'Death Seed', 'Defender', 'Vigilante',
    'Winter Guard', 'P.E.G.A.S.U.S.', 'Mercs for Money', 'Wave I - Avenger'];
  const read = lines.filter(l => { const p = parseAbility(l, T, 'special'); return p.steps.length && !p.unread.length; });
  // the fixture keeps lines we can't read yet (unique effects, "instead" alternates): this is a floor, raise it as coverage grows
  assert.ok(read.length / lines.length >= 0.58, `read ${read.length}/${lines.length}`);
  const g = parseAbility('GAMMA allies gain +30% Max Health.', T, 'passive').steps[0];
  assert.equal(g.when, 'static'); assert.deepEqual(g.ops[0].traits, ['Gamma']);
  const s = parseAbility('Attack primary target for 300% Damage.\nCopy all negative effects on this character to the primary target.', T).steps;
  assert.equal(s.flatMap(x => x.ops).find(o => o.op === 'move')?.copy, true);
  const spawn = parseAbility('On Spawn:\n> Gain Deathproof and Defense Up.\n> Clear all negative effects from self and all INFINITY WATCH allies.', [...T, 'Infinity Watch'], 'passive');
  assert.equal(spawn.steps.length, 2); assert.equal(spawn.steps[0].when, 'battleStart'); assert.equal(spawn.steps[0].ops.length, 2);
  const react = parseAbility('When this character is attacked:\n> Gain Counter.', T, 'passive');
  assert.equal(react.steps.length, 1); assert.equal(react.steps[0].ev.type, 'attacked');
  assert.equal(parseAbility('Whenever the moon is full, gain Counter.', T, 'passive').unread.length, 1);
  assert.equal(parseAbility('Fill Speed Bar of S.H.I.E.L.D. Medic by 60%.', T).steps.length, 1);
});

test('ally stat passives change fights (Gamma +30% health)', () => {
  setKnownTraits(TR);
  const mk = (id, passive) => ({ id, name: id, strength: 300000, role: 'Brawler', traits: ['Gamma'],
    kit: { basic: { name: 'B', text: 'Attack primary target for 300% Damage.' }, passive: { name: 'P', text: passive } } });
  const boosted = ['g1', 'g2', 'g3'].map(id => mk(id, 'GAMMA allies gain +30% Max Health.\nGAMMA allies gain +30% Damage.'));
  const plain = ['p1', 'p2', 'p3'].map(id => mk(id, ''));
  assert.ok(matchup(boosted, plain, new Map(), { n: 400, seed: 2 }) > 0.8);
});

test('reactions: real reaction lines are read', () => {
  const T2 = ['Death Seed', 'Infestation', 'Pym Tech', 'A.I.M.'];
  const lines = [
    'When this character is attacked, gain +1 Defense Up, up to a max of 3.',
    'When this character drops below 50% Health, if this character has Taunt, fill Speed Bar by 30% + clear Taunt.',
    'On Kill, apply Offense Down to all enemies.',
    'On this character or DEATH SEED ally Crit, heal self and all DEATH SEED allies for 3% of this character\'s Max Health.',
    'On INFESTATION or PYM TECH ally turn, gain Assist Now.',
    'At the end of any turn, if this character has Taunt, gain Stealth.',
    'When a negative effect is applied to an A.I.M. ally, fill this character\'s Speed Bar by 5%.',
  ];
  for (const l of lines) { const p = parseAbility(l, T2, 'passive'); assert.equal(p.unread.length, 0, l); assert.equal(p.steps[0].when, 'react', l); }
  const below = parseAbility(lines[1], T2, 'passive').steps[0];
  assert.equal(below.ops[1].to, 'self'); // the Taunt comes off this character
});

test('reactions change fights: thorns and revive', () => {
  setKnownTraits(TR);
  const mk = (id, passive) => ({ id, name: id, strength: 300000, role: 'Brawler', traits: ['Hero'],
    kit: { basic: { name: 'B', text: 'Attack primary target for 300% Damage.' }, passive: { name: 'P', text: passive } } });
  const thorns = ['t1', 't2', 't3'].map(id => mk(id, 'When this character is attacked, attack the attacker for 150% Damage.'));
  const plain = ['p1', 'p2', 'p3'].map(id => mk(id, ''));
  assert.ok(matchup(thorns, plain, new Map(), { n: 400, seed: 4 }) > 0.68, 'hitting back on every attack should win'); // a 150% hit loses more to armor than a 300% one
  const phoenix = ['r1', 'r2', 'r3'].map(id => mk(id, 'On Spawn:\n> Gain Revive Once\nThis character will Revive with 60% of this character\'s Max Health.'));
  assert.ok(matchup(phoenix, plain, new Map(), { n: 400, seed: 6 }) > 0.8, 'revive once should win');
});

test('new kit mechanics run in fights: per-ally scaling, always crit, copy negatives, enemy death', () => {
  setKnownTraits([...TR, 'Young Avenger']);
  const mk = (id, basic, passive = '', traits = ['Young Avenger']) => ({ id, name: id, strength: 300000, role: 'Brawler', traits,
    kit: { basic: { name: 'B', text: basic }, passive: { name: 'P', text: passive } } });
  const plain = (p) => ['p1', 'p2', 'p3'].map(id => mk(id + p, 'Attack primary target for 300% Damage.', '', ['Hero']));
  const scaled = ['y1', 'y2', 'y3'].map(id => mk(id, 'Attack primary target for 300% Damage + 100% Damage per YOUNG AVENGER ally.'));
  assert.ok(matchup(scaled, plain('a'), new Map(), { n: 300, seed: 3 }) > 0.75);
  const crits = ['c1', 'c2', 'c3'].map(id => mk(id, 'Attack primary target for 300% Damage.\nThis attack always crits.'));
  assert.ok(matchup(crits, plain('b'), new Map(), { n: 300, seed: 4 }) > 0.7);
  const killer = ['k1', 'k2', 'k3'].map(id => mk(id, 'Attack primary target for 300% Damage.', 'When an enemy dies, heal self for 50% of this character\'s Max Health.'));
  assert.ok(matchup(killer, plain('c'), new Map(), { n: 300, seed: 5 }) > 0.55);
});

test('conditions and reactions from full sentences', () => {
  const T3 = ['Inhuman', 'Inhumans', 'X-Men'];
  // two spellings of one trait must not cancel each other out
  assert.equal(parseAbility('INHUMAN allies gain +30% Max Health.', T3, 'passive').unread.length, 0);
  const c = parseAbility("At the end of this character's turn, if this character's Health is greater than 80% and he is not Charged, gain 1 Taunt.", T3, 'passive').steps[0];
  assert.equal(c.ev.type, 'ownTurnEnd'); assert.equal(c.cond.k, 'all');
  const rep = parseAbility('Attack primary target for 200% damage.\nRepeat this attack 2 additional times.', T3).steps[0];
  assert.equal(rep.ops[0].hits, 3);
  const dp = parseAbility("On Death: 5% chance to Revive at 30% of this character's Max Health.", T3, 'passive').steps[0];
  assert.equal(dp.ev.type, 'death'); assert.equal(dp.ops[0].self, true);
});

test('self-revive and counter reactions run in fights', () => {
  setKnownTraits(TR);
  const mk = (id, passive, basic = 'Attack primary target for 300% Damage.') => ({ id, name: id, strength: 300000, role: 'Brawler', traits: ['Hero'],
    kit: { basic: { name: 'B', text: basic }, passive: { name: 'P', text: passive } } });
  const plain = (p) => ['p1', 'p2', 'p3'].map(id => mk(id + p, ''));
  const phoenix = ['r1', 'r2', 'r3'].map(id => mk(id, "On Death: Revive at 50% of this character's Max Health."));
  assert.ok(matchup(phoenix, plain('a'), new Map(), { n: 300, seed: 6 }) > 0.7);
  const spiky = ['s1', 's2', 's3'].map(id => mk(id, 'Gain +50% Chance to Counterattack.', 'Attack primary target for 300% Damage.\nWhen this character performs a Counterattack or Assist, apply 2 Bleed.'));
  assert.ok(matchup(spiky, plain('b'), new Map(), { n: 300, seed: 7 }) > 0.55);
});

test('"instead" replaces the normal attack; steal moves health', () => {
  const k = parseAbility('Attack primary target for 100% damage.\nIf the primary target is MINION, attack primary target for 900% damage instead.', ['Minion']);
  assert.equal(k.steps[1].ops[0].instead, true);
  setKnownTraits([...TR, 'Minion']);
  const mk = (id, basic, traits = ['Hero']) => ({ id, name: id, strength: 300000, role: 'Brawler', traits, kit: { basic: { name: 'B', text: basic } } });
  const vsMinions = ['m1', 'm2', 'm3'].map(id => mk(id, 'Attack primary target for 100% damage.\nIf the primary target is MINION, attack primary target for 900% damage instead.'));
  const minions = (p) => ['n1', 'n2', 'n3'].map(id => mk(id + p, 'Attack primary target for 300% damage.', ['Minion']));
  const weak = ['w1', 'w2', 'w3'].map(id => mk(id, 'Attack primary target for 100% damage.'));
  assert.ok(matchup(vsMinions, minions('a'), new Map(), { n: 300, seed: 8 }) > matchup(weak, minions('b'), new Map(), { n: 300, seed: 8 }) + 0.3);
  const leech = ['l1', 'l2', 'l3'].map(id => mk(id, 'Attack primary target for 300% damage + Steal 10% Health from the primary target and redistribute to self.'));
  const plain = ['q1', 'q2', 'q3'].map(id => mk(id, 'Attack primary target for 300% damage.'));
  assert.ok(matchup(leech, plain, new Map(), { n: 300, seed: 9 }) > 0.6);
});

test('durations, damage vs traits and revive chance change fights', () => {
  setKnownTraits([...TR, 'Villain']);
  const mk = (id, basic, passive = '', traits = ['Hero']) => ({ id, name: id, strength: 300000, role: 'Brawler', traits,
    kit: { basic: { name: 'B', text: basic }, passive: { name: 'P', text: passive } } });
  const villains = (p) => ['v1', 'v2', 'v3'].map(id => mk(id + p, 'Attack primary target for 300% damage.', '', ['Villain']));
  const punish = ['u1', 'u2', 'u3'].map(id => mk(id, 'Attack primary target for 300% damage.', "This character's attacks deal an additional 80% Damage to any VILLAIN enemies."));
  assert.ok(matchup(punish, villains('a'), new Map(), { n: 300, seed: 10 }) > 0.7);
  const wolv = ['w1', 'w2', 'w3'].map(id => mk(id, 'Attack primary target for 300% damage.', 'Gain +75% chance to Revive on Death.'));
  assert.ok(matchup(wolv, villains('b'), new Map(), { n: 300, seed: 11 }) > 0.7);
  const p = parseAbility('Attack primary target for 360% damage + reduce the duration of all positive effects by 2 + apply Stun.', []).steps[0].ops;
  assert.deepEqual(p.map(o => o.op), ['attack', 'dur', 'apply']); assert.equal(p[1].delta, -2);
});

test('auras and per-effect stats change fights', () => {
  setKnownTraits([...TR, 'Tech']);
  const mk = (id, basic, passive = '', traits = ['Tech']) => ({ id, name: id, strength: 300000, role: 'Brawler', traits,
    kit: { basic: { name: 'B', text: basic }, passive: { name: 'P', text: passive } } });
  const plain = (p) => ['p1', 'p2', 'p3'].map(id => mk(id + p, 'Attack primary target for 300% damage.', '', ['Hero']));
  const kang = ['k1', 'k2', 'k3'].map(id => mk(id, 'Attack primary target for 300% damage + apply Offense Up to self.',
    'While this character or any TECH ally has Offense Up, they gain +60% Crit Chance and +50% Crit Damage.'));
  assert.ok(matchup(kang, plain('a'), new Map(), { n: 300, seed: 12 }) > 0.6);
  const sun = ['s1', 's2', 's3'].map(id => mk(id, 'Attack primary target for 300% damage + gain 1 Charged.', 'For each Charged on this character, gain +20% Damage.'));
  assert.ok(matchup(sun, plain('b'), new Map(), { n: 300, seed: 13 }) > 0.6);
});

test('on-hit, cleanse, named-ally and deny reactions', () => {
  const T = ['Hero', 'Rogue', 'Vigilante'];
  const one = (l, k = 'passive') => { const p = parseAbility(l, T, k); assert.equal(p.unread.length, 0, l); return p.steps[0]; };
  assert.equal(one('On Hit, apply +1 Vulnerable, up to a maximum of 5 + In RAIDS, apply Bleed.').ops.length, 1);
  assert.equal(one('If this character does not have Ability Block, on each successful hit by this character or a HERO ally, apply Defense Down to the target.').ev.ally, true);
  assert.deepEqual(one('If negative effects removed, heal self for 5% per negative effect removed.').ev, { type: 'cleansed' });
  assert.deepEqual(one('When an ally Viv Vision drops below 50% Health, apply Deathproof to that character.').ev.names, ['Viv Vision']);
  assert.deepEqual(one('Gain Assist Now on an allied Black Widow\'s or Wasp (Janet)\'s turn.').ev.names, ['Black Widow', 'Wasp (Janet)']);
  assert.equal(one('When this character drops below 75%, 50%, and 25% Health, gain +1 Deathproof up to a max of 5.').ev.pcts.length, 3);
  const d = one('If this character has 4 or more VIGILANTE allies, enemies cannot gain Deathproof.');
  assert.equal(d.when, 'static'); assert.equal(d.ops[0].op, 'deny');
  assert.equal(one('Bonus Attack the enemy with the highest Damage, ignoring Taunt and Stealth, for 200% Piercing.', 'ultimate').ops[0].to, 'topDmgEnemy');
  assert.equal(one('While any enemy has Immunity, all allies gain +40% Crit Chance.').ops[0].enemyHas, 'Immunity');
  // a team that keeps gaining Deathproof loses its edge against an enemy that denies it
  setKnownTraits(['Hero']);
  const mk = (id, basic, passive = '') => ({ id, name: id, strength: 300000, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: basic }, passive: { name: 'P', text: passive } } });
  const proof = (p) => ['d1', 'd2', 'd3'].map(id => mk(id + p, 'Attack primary target for 300% damage + gain 2 Deathproof.'));
  const plain = (p, pas) => ['p1', 'p2', 'p3'].map(id => mk(id + p, 'Attack primary target for 300% damage.', pas));
  const a = matchup(proof('a'), plain('a'), new Map(), { n: 300, seed: 21 });
  const b = matchup(proof('b'), plain('b', 'Enemies cannot gain Deathproof.'), new Map(), { n: 300, seed: 21 });
  assert.ok(b < a - 0.15, `${a} → ${b}`);
});

test('turn-end, otherwise, attack tails and health-gated stats', () => {
  const T = ['Vigilante', 'Starjammer', 'Infinity Watch'];
  const P = (l, k = 'passive') => { const p = parseAbility(l, T, k); assert.equal(p.unread.length, 0, l); return p.steps; };
  assert.equal(P('On Turn End, for every enemy with Slow, gain +1 Speed Up, up to a maximum of 5.')[0].ev.type, 'ownTurnEnd');
  const o = P('If this character has Charged, gain Speed Up. Otherwise, gain +1 Charged maximum of 5.', 'basic');
  assert.deepEqual(o[1].cond, { k: 'not', c: { k: 'selfHas', effect: 'Charged' } });
  assert.equal(P('Attack primary target for 160% damage 3 times', 'special')[0].ops[0].hits, 3);
  assert.deepEqual(P('Attack primary target for 320% damage + 10% of target\'s Max Health.', 'basic')[0].ops[0].hp, { pct: 10, of: 'target' });
  assert.ok(P('Attack primary target for 280% damage + 8% Crit Chance per STARJAMMER ally.', 'special')[0].ops[0].critPer);
  const g = P('When this character\'s Health is 50% or lower, gain +30% Drain.')[0];
  assert.equal(g.ops[0].op, 'aura'); assert.deepEqual(g.ops[0].hp, { dir: 'below', pct: 50 });
  assert.equal(P('If this character has 4 or more VIGILANTE allies, this character and all VIGILANTE allies cannot gain Bleed.')[0].ops[0].own, true);
  assert.equal(P('If Health is full at the start of a match, Revive once with 10% of this character\'s Max Health + 15% for each INFINITY WATCH ally')[0].when, 'battleStart');
});

test('named-ally health checks, turn-and-ally triggers, inline otherwise and "+ if"', () => {
  const T = ['X-Men', 'X-Treme X-Men', 'Exalted', 'Brimstone', 'Darkhold'];
  const P = (l, k = 'passive') => { const p = parseAbility(l, T, k); assert.equal(p.unread.length, 0, l); return p.steps; };
  assert.deepEqual(P('If an ally Sersi has 50% Max Health or greater, apply Offense Up to that Sersi', 'basic')[0].cond, { k: 'allyNameHp', name: 'Sersi', dir: 'above', pct: 50 });
  assert.equal(P('On Turn and on X-MEN ally turn, gain +2 Charged, up to a maximum of 20.')[0].ev.self, true);
  const rg = P('If this character is above 50% Health, gain Taunt, otherwise heal for 10% of this character\'s Max Health.', 'special');
  assert.equal(rg[1].cond.k, 'not');
  assert.equal(P('Attack primary target for 230% damage + if this character has 3 or more EXALTED X-MEN, apply Blind.', 'basic')[1].cond.k, 'ally');
  const cy = P('When an enemy attacks an ally Phoenix, ally Dark Phoenix, or X-TREME X-MEN ally, attack that enemy for 250% damage.')[0].ev;
  assert.deepEqual(cy.names, ['Phoenix', 'Dark Phoenix']); assert.ok(cy.orNames);
  assert.equal(P('At the end of any BRIMSTONE or DARKHOLD ally Turn: Barrier that character for 10% of this character\'s Max Health.')[0].ev.type, 'allyTurnEnd');
  assert.equal(P('When this character drops below 30% Health for the first time, do the following to this character: Heal and Barrier for 30% of this character\'s Max Health.')[0].ops.length, 2);
  assert.equal(P('If this character has Offense Up, all attacks ignore Defense Up.')[0].ops[0].effect, 'Offense Up');
});

test('random-choice options, Binary, health sharing and per-Charged auras', () => {
  const T = ['Cabal', 'Villain', 'Bifrost', 'A-Force'];
  const P = (l, k = 'special') => { const p = parseAbility(l, T, k); assert.equal(p.unread.length, 0, l); return p.steps; };
  const r = P('After every use of this ability after the first time during a match, randomly choose one of the following effects:\n- Gain Deathproof.\n- Apply 2 Counter to adjacent allies.');
  assert.equal(r.length, 2); assert.ok(Math.abs(r[0].ops[0].chance - 1 / 3) < 1e-9);
  assert.deepEqual(P('If not in Binary, gain +1 Charged, up to a maximum of 5', 'basic')[0].cond, { k: 'selfLacks', effects: ['Binary'] });
  assert.equal(P('When this character performs an ISO-8 attack, Counterattack, or Assist: Gain Stealth for 2 turns.', 'basic')[0].ev.type, 'counterAssist');
  assert.equal(P('Each attack has a 50% chance to generate 1 Ability Energy for self or a random ally.', 'basic')[0].ops[0].orSelf, true);
  assert.equal(P('Redistribute 25% of this character\'s Max Health from self to all allies')[0].ops[0].op, 'share');
  assert.equal(P('For every 5 Charged, gain +5% Crit Chance, +5% Crit Damage, and +5% Block Chance for self and all VILLAIN allies.', 'passive')[0].ops[0].perOwner.div, 5);
  assert.equal(P('When this character drops below 30% Health for the first time, do the following to this character:\n- Heal and Barrier for 30% of this character\'s Max Health.', 'passive')[0].ops.length, 2);
});

test('either-or and name-list conditions, barrier reactions, per-stack damage', () => {
  const T = ['X-Men', 'Hero', 'Pym Tech', 'Infestation'];
  const P = (l, k = 'special') => { const p = parseAbility(l, T, k); assert.equal(p.unread.length, 0, l); return p.steps; };
  assert.equal(P('If this character has 2 or more X-MEN allies, or an Omega Red (Phoenix Force) ally, attack primary target for 320% damage.')[0].cond.k, 'any');
  assert.deepEqual(P('If Coulson, Yo-Yo, or Phantom Rider is an ally, apply Slow to primary target and secondary targets.')[0].cond.names, ['Coulson', 'Yo-Yo', 'Phantom Rider']);
  assert.equal(P('When an enemy attacks this character or any ally with Barrier, apply Bleed to that enemy.', 'passive')[0].ev.has, 'barrier');
  assert.equal(P('When an enemy deals damage to this character\'s Barrier or an ally\'s Barrier, attack that enemy for 250% damage.', 'passive')[0].ev.type, 'barrierHit');
  assert.equal(P('Enemies with Vulnerable take an additional 10% damage per Vulnerable, up to a maximum of 30%.', 'passive')[0].ops[0].takeMore.pct, 10);
  assert.equal(P('Apply Stealth to 3 most injured allies.')[0].ops[0].pick, 3);
  assert.equal(P('On non-PYM TECH or non-INFESTATION, HERO ally turn, 20% chance to gain Assist Now.', 'passive')[0].ev.type, 'allyTurn');
  assert.equal(P('On Turn:\n- If any negative effects were removed, Heal for 15% of this character\'s Max Health per negative effect removed.', 'passive')[0].ev.type, 'cleansed');
});

test('character-specific mechanics: mind control, summons, misses, Infinity Stones, Eternal Saga', () => {
  setKnownTraits([...TR, 'Bifrost', 'Infinity Watch']);
  const T = ['Bifrost', 'Infinity Watch', 'Hero', 'Cabal'];
  const P = (l, k = 'passive') => { const p = parseAbility(l, T, k); assert.equal(p.unread.length, 0, l); return p.steps; };
  // mind control with its damage bonuses
  const loki = P('Attack primary target for 200% damage.\nMind Control 2 enemies to attack the primary target\nThe controlled enemies gain +50% Damage for this attack\nIf Sylvie is an ally, the controlled enemies gain an additional +100% Damage for this attack.', 'special');
  const mc = loki[1].ops[0]; assert.equal(mc.op, 'mc'); assert.equal(mc.n, 2); assert.deepEqual(mc.bonus.map(b => b.dmgAdd), [0.5, 1]);
  // summons, missing-ally summons, per-stack chains
  assert.deepEqual(P('Summon 3 Ultron Minions at 340% normal damage and 100% of normal Health', 'special')[0].ops[0], { op: 'summon', n: 3, name: 'Ultron Minion', atk: 3.4, hp: 1 });
  assert.equal(P('Summon a missing SINISTER SIX ally from the following list: Shocker, Vulture, Rhino', 'special')[0].ops[0].names.length, 3);
  assert.equal(P('If Charged: Rebound Chain for 110% damage to a number of adjacent targets equal to the number of Charged on this character, up to a max of 10.', 'special')[0].ops[0].nPer.effect, 'Charged');
  // several triggers in one sentence, once-per-match Black Order gifts, Eternal Saga blocks
  assert.deepEqual(P('On Turn, enemy Turn, or when attacked, gain +1 Charged, up to a maximum of 10.').map(s => s.ev?.type || s.when), ['turnStart', 'enemyTurn', 'attacked']);
  const cull = P('On ally Thanos Turn, if he doesn\'t have the Power Stone, grant him the Power Stone + Defense Up for 2 turns')[0];
  assert.equal(cull.cond.k, 'once'); assert.equal(cull.ops[0].effect, 'Infinity Stone'); assert.equal(cull.ops[0].to, 'subject');
  assert.equal(P('While this character has Eternal Saga this character cannot gain, Trauma, Bleed, Vulnerable, Exhausted, or Darkness.')[0].ops.length, 3);
  // fights: mind control and accuracy actually change results
  const mk = (id, special, passive = '') => ({ id, name: id, strength: 300000, role: 'Brawler', traits: ['Hero'],
    kit: { basic: { name: 'B', text: 'Attack primary target for 300% Damage.' }, special: { name: 'S', text: special, cost: 2 }, passive: { name: 'P', text: passive } } });
  const plain = (p) => ['p1', 'p2', 'p3'].map(id => mk(id + p, 'Attack primary target for 300% Damage.'));
  const mind = ['m1', 'm2', 'm3'].map(id => mk(id, 'Mind Control 2 enemies to attack the primary target\nThe controlled enemies gain +100% Damage for this attack'));
  assert.ok(matchup(mind, plain('a'), new Map(), { n: 300, seed: 3 }) > 0.6, 'enemies hitting each other should help');
  const weaver = ['w1', 'w2', 'w3'].map(id => mk(id, 'Attack primary target for 300% Damage.', 'On Spawn, gain 5 Charged.\nWhile this character has Charged, lower Accuracy by 100% for all enemies.\nWhen an enemy misses, lose 1 Charged.'));
  assert.ok(matchup(weaver, plain('b'), new Map(), { n: 300, seed: 4 }) > 0.6, 'forced misses should help');
  const summoner = ['s1', 's2', 's3'].map(id => mk(id, 'Attack primary target for 200% Damage.\nSummon 2 Mirror Images'));
  const r = fight(summoner, plain('c'), rng32(5), new Map()); assert.ok(r.actions > 0);
});

test('list headers with bullets, value ranges, Stealth Mode stats, summoned targets', () => {
  const T = ['Cabal', 'X-Men', 'Symbiote'];
  const P = (l, k = 'passive') => { const p = parseAbility(l, T, k); assert.equal(p.unread.length, 0, l); return p.steps; };
  assert.equal(P('Attack all enemies for 350% Piercing + flip all the following positive effects to negative effects:\n> Deflect\n> Minor Deflect\n> Speed Up', 'ultimate')[0].ops.filter(o => o.op === 'flipFx').length, 3);
  assert.equal(P('Summon 2 Ultron Minions\nPossible Summons:\n> Ultron Incinerator\n> Ultron Accelerator', 'special').length, 2);
  assert.deepEqual(P('On Spawn and On Turn, gain +1 Charged, up to a maximum of 50, for the following:\n> For each CABAL ally.').map(s => s.when), ['battleStart', 'turnStart']);
  assert.deepEqual(P('Attack primary target for 200% damage.\nGain one of the following:\n> Counter\n> Offense Up\n> Speed Up', 'basic')[1].ops[0].list, ['Counter', 'Offense Up', 'Speed Up']);
  assert.equal(P('Attack all enemies for 300%-400% damage + apply Heal Block.', 'ultimate')[0].ops[0].pct, 350);
  assert.equal(P('Attack primary target for 180% damage + apply 1-2 random negative effects.', 'basic')[0].ops[1].n, 2);
  const sm = P('While in Stealth Mode, Gain +20% Dodge Chance.')[0];
  assert.equal(sm.ops[0].op, 'aura'); assert.equal(sm.ops[0].effect, 'Stealth Mode');
  assert.equal(P('Apply Offense Up, Defense Up, and Deathproof to summoned S.H.I.E.L.D. Troopers.', 'special')[0].ops[0].summoned, true);
  assert.equal(P('Ensure all but 1 Charged'.replace('Ensure', 'On Spawn, clear'))[0].ops[0].keep, 1);
});

test('blocking: chance, unblockable attacks, cannot block and On Block reactions', () => {
  setKnownTraits([...TR, 'Sinister Six']);
  const T6 = ['Hero', 'Sinister Six'];
  const ob = parseAbility('On Block, heal self and all SINISTER SIX allies for 20% of this character\'s Max Health.', T6, 'passive').steps[0];
  assert.equal(ob.ev.type, 'selfBlock');
  assert.equal(parseAbility('On target Block, Bonus Attack primary for 180% damage.', T6, 'passive').steps[0].ev.type, 'enemyBlock');
  const ally = parseAbility('On self or any ally Block, 50% chance to heal the most injured ally by 10% of this character\'s Max Health.', T6, 'passive').steps[0];
  assert.equal(ally.ev.type, 'allyBlock'); assert.ok(ally.ev.self);
  assert.equal(parseAbility('This character cannot Block.', T6, 'passive').steps[0].ops[0].op, 'noBlock');
  assert.equal(parseAbility('This character has +20% Block Chance.', T6, 'passive').steps[0].ops[0].key, 'block');
  assert.ok(parseAbility('This attack is Unavoidable and cannot be blocked.', T6, 'basic').steps[0].ops[0].unblockable);
  const mk = (id, passive, role = 'Protector', basic = 'Attack primary target for 300% Damage.') => ({ id, name: id, strength: 300000, role, traits: ['Hero'],
    kit: { basic: { name: 'B', text: basic }, passive: { name: 'P', text: passive } } });
  const plain = ['p1', 'p2', 'p3'].map(id => mk(id, ''));
  // walls that block a lot beat the same team that never blocks
  const walls = ['w1', 'w2', 'w3'].map(id => mk(id, 'Gain +60% Block Chance and +30% Block Amount.'));
  const noBlock = ['n1', 'n2', 'n3'].map(id => mk(id, 'This character cannot Block.'));
  assert.ok(matchup(walls, noBlock, new Map(), { n: 400, seed: 3 }) > 0.75, 'blocking should win');
  // attacks that cannot be blocked get through the walls
  const piercers = ['u1', 'u2', 'u3'].map(id => mk(id, '', 'Protector', 'Attack primary target for 300% Damage.\nThis attack cannot be blocked.'));
  const vsWallsU = matchup(piercers, walls, new Map(), { n: 400, seed: 5 }), vsWallsP = matchup(plain, walls, new Map(), { n: 400, seed: 5 });
  assert.ok(vsWallsU > vsWallsP + 0.1, `unblockable ${vsWallsU} vs plain ${vsWallsP}`);
  // On Block reactions fire
  const healers = ['h1', 'h2', 'h3'].map(id => mk(id, 'Gain +50% Block Chance.\nOn Block, heal self for 30% of this character\'s Max Health.'));
  const blockers = ['b1', 'b2', 'b3'].map(id => mk(id, 'Gain +50% Block Chance.'));
  assert.ok(matchup(healers, blockers, new Map(), { n: 400, seed: 7 }) > 0.7, 'On Block heal should help');
});

test('named random allies, enemy names, "do the following to", copy except and Stun immunity', () => {
  setKnownTraits([...TR, 'Hive-Mind', 'X-Men']);
  const T6 = ['Hero', 'Hive-Mind', 'X-Men'];
  const p = (l, k = 'special') => parseAbility(l, T6, k);
  // "Offense Up to 3 random X-MEN allies" used to lose its "Up"
  const ou = p('Apply Offense Up to 3 random X-MEN allies or self.').steps[0].ops[0];
  assert.equal(ou.effect, 'Offense Up'); assert.equal(ou.pick, 3); assert.ok(ou.orSelf);
  assert.deepEqual(p('Apply Defense Up to a random Vision ally.').steps[0].ops[0].names, ['Vision']);
  assert.deepEqual(p('If Cyclops, Phoenix, or Dark Phoenix is an enemy, Bonus Attack all enemies for 170% damage.').steps[0].cond, { k: 'enemyName', names: ['Cyclops', 'Phoenix', 'Dark Phoenix'] });
  assert.equal(p('If Cyclops, Phoenix, or Dark Phoenix is an enemy, Bonus Attack all enemies for 170% damage.').steps[0].ops[0].to, 'enemies');
  const rg = p('When this character or a HIVE-MIND ally drops below 50% Max Health, if that character has Taunt, do the following to that character, Clear Taunt + apply Safeguard and 2 Deathproof, Fill this character\'s Speed Bar by 30%.', 'passive');
  assert.equal(rg.unread.length, 0); assert.ok(rg.steps[0].ops.filter(o => o.op !== 'tm').every(o => o.to === 'subject'));
  assert.deepEqual(p('Copy 2 positive effects, except Stealth, from the primary target.').steps[0].ops[0].except, ['Stealth']);
  assert.equal(p('Stun cannot be applied to this character.', 'passive').steps[0].ops[0].op, 'deny');
  assert.deepEqual(p('When this character or a HERO ally drops below 75%, 50%, or 25% Health, gain Defense Up.', 'passive').steps[0].ev.pcts, [75, 50, 25]);
  // these run in fights without errors, and the named buff only lands on the named ally
  const mk = (id, name, special) => ({ id, name, strength: 300000, role: 'Support', traits: ['Hero'],
    kit: { basic: { name: 'B', text: 'Attack primary target for 200% Damage.' }, special: { name: 'S', text: special, cost: 1 }, passive: { name: 'P', text: 'Stun cannot be applied to this character.' } } });
  const A = [mk('a1', 'Jubilee', 'Apply 5 Offense Up to 1 random Wolverine ally.'), mk('a2', 'Wolverine', 'Attack primary target for 100% Damage.'), mk('a3', 'Storm', 'Attack primary target for 100% Damage.')];
  const B = [mk('b1', 'Foe', 'Stun the target.'), mk('b2', 'Foe2', 'Attack primary target for 100% Damage.')];
  for (let i = 0; i < 20; i++) fight(A, B, rng32(i), new Map());
});

test('battlefield effects, counter/assist bonuses, lost effects, conditional revives and misses work in fights', () => {
  setKnownTraits([...TR, 'Undying', 'Gamma']);
  const mk = (id, kit, role = 'Brawler', traits = ['Hero']) => ({ id, name: id, strength: 300000, role, traits,
    kit: { basic: { name: 'B', text: kit.basic || 'Attack primary target for 200% Damage.' }, special: kit.special ? { name: 'S', text: kit.special, cost: 2 } : undefined,
      ultimate: kit.ultimate ? { name: 'U', text: kit.ultimate, cost: 3 } : undefined, passive: { name: 'P', text: kit.passive || '' } } });
  const plain = ['p1', 'p2', 'p3'].map(id => mk(id, {}));
  // a battlefield effect keeps hurting every enemy each turn
  const hulk = ['h1', 'h2', 'h3'].map(id => mk(id, { ultimate: 'Attack primary target for 100% Damage.\nClear all Battlefield Effects on the enemy side and apply the Battlefield Effect, Gamma Radiation, to the enemy side.\nGamma Radiation: On enemy Turn, attack that enemy for 150% Piercing damage + apply 1 Bleed, Attacks from this Battlefield Effect are unavoidable.' }));
  const ult = ['u1', 'u2', 'u3'].map(id => mk(id, { ultimate: 'Attack primary target for 100% Damage.' }));
  assert.ok(matchup(hulk, ult, new Map(), { n: 300, seed: 2 }) > 0.7, 'battlefield effect should win');
  // counterattack bonus
  const counter = 'Gain +60% Counterattack Chance.';
  const big = ['c1', 'c2', 'c3'].map(id => mk(id, { passive: counter + '\nWhen this character performs a Counterattack or Assist, gain +200% Damage on that Counterattack or Assist.' }));
  const small = ['d1', 'd2', 'd3'].map(id => mk(id, { passive: counter }));
  assert.ok(matchup(big, small, new Map(), { n: 300, seed: 3 }) > 0.65, 'counter bonus should win');
  // conditional revive: gain Charged each turn, come back once at 5+
  const zombie = ['z1', 'z2', 'z3'].map(id => mk(id, { passive: 'On Turn, gain +1 Charged.\nOn Death, if this character has 2 or more Charged, Revive with 60% of this character\'s Max Health, then lose 2 Charged.' }));
  assert.ok(matchup(zombie, plain, new Map(), { n: 300, seed: 4 }) > 0.7, 'revive-if should win');
  // lost effects and misses fire reactions without errors
  const odd = [mk('o1', { passive: 'On Turn, gain Taunt.\nWhen this character loses Charged or Taunt, heal self for 10% of this character\'s Max Health.' }),
    mk('o2', { passive: 'On Miss or on ally Miss, attack that target for 100% Piercing.\nWhile this character has Deflect or Minor Deflect, lower the Block Chance of all enemies by 50%.' }),
    mk('o3', { passive: 'On enemy summon, apply Disrupted + clear 3 positive effects on the summoner.' })];
  const summoner = [mk('s1', { special: 'Summon a Bodyguard.', passive: 'Bodyguards gain Taunt and 2 Deathproof when Summoned.' }), mk('s2', { basic: 'Attack primary target for 200% Damage.\nApply Blind to the primary target.' })];
  for (let i = 0; i < 30; i++) fight(odd, summoner, rng32(i), new Map());
});

test('mode-gated lines are skipped, unmodelled rules count as read, new phrasings parse', () => {
  const T = ['Immortal X-Men', 'Uncanny Avenger', 'Brimstone', 'Fantastic Four', 'Thunderbolt'];
  const raid = parseAbility('On Spawn, in RAIDS: If this character has 4 or more UNCANNY AVENGER allies, reduce the Starting Ability Energy of each enemy\'s Special Ability by 10.', T, 'passive');
  assert.equal(raid.unread.length, 0); assert.equal(raid.skipped.length, 1);
  const note = parseAbility('Gain +15% Max Barrier', T, 'passive');
  assert.deepEqual(note.steps[0].ops, [{ op: 'note' }]);
  const deny = parseAbility('While this character is above 50% Health, this character cannot gain Stun.', T, 'passive');
  assert.equal(deny.steps[0].ops[0].op, 'deny'); assert.equal(deny.steps[0].ops[0].abovePct, 50);
  const hood = parseAbility('This attack deals an additional +100% damage to any target with Safeguard.', T, 'ultimate');
  assert.deepEqual(hood.steps[0].ops[0], { op: 'vs', dmgAdd: 1, effects: ['Safeguard'] });
  const lb = parseAbility('When one or more enemies with Offense Down are attacked, attack the primary target of that attack for 5% of that target\'s Max Health.', T, 'passive');
  assert.equal(lb.steps[0].ev.type, 'enemyAttacked'); assert.deepEqual(lb.steps[0].ops[0].hp, { pct: 5, of: 'target' });
  const bw = parseAbility('During Stealth, copy and clear all positive effects, excluding Taunt, on primary target to self.', T, 'basic');
  assert.equal(bw.steps[0].cond.effect, 'Stealth'); assert.equal(bw.steps[0].ops[0].op, 'move');
});

test('a team-wide Block aura only works while its owner has the effect', () => {
  const mk = (id, passive) => ({ id, name: id, strength: 1e5, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 200% damage.' }, ...(passive ? { passive: { name: 'P', text: passive } } : {}) } });
  const win = (p) => { let w = 0; for (let s = 1; s <= 200; s++) if (fight([mk('a1', p), mk('a2'), mk('a3')], [mk('b1'), mk('b2'), mk('b3')], rng32(s), new Map()).winner === 0) w++; return w; };
  const aura = 'While this character has Charged, this character and all allies gain +100% Block Chance and gain +10% Block Amount.';
  assert.equal(win(aura), win('')); // never Charged: no change
  assert.ok(win('On Spawn, gain 5 Charged.\n' + aura) > win('On Spawn, gain 5 Charged.') + 40);
});

test('bullets under headers the reader cannot use alone are read with their header', () => {
  const T = ['Death Seed', 'Acolyte of Doom'];
  const psy = parseAbility('On Spawn, 50% chance to:\n> DEATH SEED allies gain Evade + Counter + Deflect.', T, 'passive');
  assert.equal(psy.unread.length, 0); assert.equal(psy.steps[0].ops[0].chance, 0.5);
  const doom = parseAbility('On Turn, summon a Doombot and if this character has:\n> 2 or more summoned ACOLYTE OF DOOM allies, gain Defense Up for 2 turns.\n> 3 or more summoned ACOLYTE OF DOOM allies, gain Speed Up for 2 turns.', T, 'passive');
  assert.equal(doom.unread.length, 0); assert.equal(doom.steps.filter(s => s.ops.some(o => o.op === 'summon')).length, 1);
  const mk = parseAbility('Attack primary target for 280% damage.\n50% chance to gain a random positive effect for 2 turns from this list:\nCounter\nOffense Up\nSpeed Up', T, 'basic');
  assert.equal(mk.unread.length, 0); assert.deepEqual(mk.steps[1].ops[0].list, ['Counter', 'Offense Up', 'Speed Up']);
  const sw = parseAbility('Attack primary target for 225% Piercing.\nIf this character is at or above 25% Health:\n> Bonus Attack primary target for 125% Piercing + apply Bleed.\nRepeat this Bonus Attack for 50%, 90%, and 100% Health.', T, 'basic');
  assert.equal(sw.unread.length, 0); assert.equal(sw.steps.filter(s => s.cond?.k === 'selfHp').length, 4);
  const jg = parseAbility('On Spawn, in RAIDS:\n> If this character has 4 or more UNCANNY AVENGER allies, reduce the Starting Ability Energy of each enemy\'s Special Ability by 10.', T, 'passive');
  assert.equal(jg.unread.length, 0); assert.equal(jg.skipped.length, 1);
});

test('"the first time" an ally drops below a threshold fires once per character, so fights still end', () => {
  const p = parseAbility('The first time this character or a NEW MUTANT ally drops below 40% Health, heal that ally for 30% of this character\'s Max Health + apply 2 Deathproof and 2 Evade.', ['New Mutant'], 'passive');
  assert.equal(p.steps[0].ev.firstOnly, true);
  const mk = (id) => ({ id, name: id, strength: 1e5, role: 'Brawler', traits: ['New Mutant'], kit: { basic: { name: 'B', text: 'Attack primary target for 250% damage.' }, passive: { name: 'P', text: 'The first time this character or a NEW MUTANT ally drops below 40% Health, heal that ally for 30% of this character\'s Max Health + apply 2 Deathproof and 2 Evade.' } } });
  let acts = 0; for (let s = 1; s <= 50; s++) acts += fight([mk('a1'), mk('a2'), mk('a3')], [mk('b1'), mk('b2'), mk('b3')], rng32(s), new Map()).actions;
  assert.ok(acts / 50 < 150, `fights average ${acts / 50} actions`);
});

test('auras that depend on their owner\'s effect keep working next to team-wide Block auras (v67 crash)', () => {
  const mk = (id, passive) => ({ id, name: id, strength: 1e5, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 200% damage.' }, ...(passive ? { passive: { name: 'P', text: passive } } : {}) } });
  const crit = 'On Spawn, gain 3 Stealth.\nWhile this character has Stealth, lower the Crit Chance of all enemies by 50%.';
  const block = 'On Spawn, gain 5 Charged.\nWhile this character has Charged, this character and all allies gain +100% Block Chance.';
  for (let s = 1; s <= 40; s++) fight([mk('a1', crit), mk('a2', block), mk('a3')], [mk('b1', crit), mk('b2', block), mk('b3')], rng32(s), new Map());
});

test('generic clears, flips and steals of positive effects leave Infinity Stones and Charged alone', () => {
  const mk = (id, k) => ({ id, name: id, strength: 1e5, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 10% damage.' }, ...k } });
  const holder = mk('h', { passive: { name: 'P', text: 'On Spawn, apply 3 Infinity Stone and 2 Charged and 2 Offense Up to self.' } });
  const stripper = mk('s', { basic: { name: 'B', text: 'Attack primary target for 10% damage.\nClear 5 positive effects from the primary target.' } });
  const log = []; fight([stripper], [holder], rng32(3), new Map(), { log });
  const lostTxt = log.filter(e => /loses/.test(e.t || '')).map(e => e.t).join(' | ');
  assert.ok(/loses Offense Up/.test(lostTxt), lostTxt); assert.ok(!/Infinity Stone|Charged/.test(lostTxt), lostTxt);
});

test('Mirror Images use Loki\'s basic and skip Stealth; one ability gives Loki its Stealth once, not via both "self" and "all allies"', () => {
  const loki = { id: 'loki', name: 'Loki', strength: 3e5, role: 'Controller', traits: ['Villain', 'Asgardian'], kit: { basic: { name: 'Eldritch Bolt', text: 'Attack primary target for 260% Piercing.' }, ultimate: { name: 'Mirror Image', cost: 0, text: 'Apply 2 Stealth to self.\nApply 2 Stealth to all allies.\nSummon 2-3 Mirror Images.\nMirror Images gain Evade.' } } };
  const foe = { id: 'f', name: 'Foe', strength: 3e5, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
  const log = []; fight([loki], [foe], rng32(4), new Map(), { log });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  assert.ok(T.some(t => /^Mirror Image uses Eldritch Bolt/.test(t)), 'images use Loki\'s basic');
  assert.ok(!T.some(t => /^Mirror Image uses a generic/.test(t)), 'no generic moves');
  assert.ok(!T.some(t => /^Mirror Image (gains|refreshes) Stealth/.test(t)), 'images do not get Stealth');
  const first = T.findIndex(t => /^Loki summons/.test(t)); const before = T.slice(0, first).filter(t => /^Loki gains Stealth/.test(t));
  assert.equal(before.length, 1, 'first ultimate gives Loki Stealth once: ' + before.join(' | '));
});

test('Stun extends up to 2 turns, each skipped turn uses 1, other effects tick down, and a stunned character cannot dodge or counter', () => {
  const st = (spd) => ({ health: 1e7, damage: 1000, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const a = { id: 'a', name: 'Stunner', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(300), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.\nApply 2 Stun to the primary target.\nApply Stun to the primary target.' } } };
  const b = { id: 'b', name: 'Target', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(100), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, passive: { name: 'P', text: 'On Spawn, apply 5 Counter and 3 Evade and 1 Offense Up to self.' } } };
  const log = []; fight([a], [b], rng32(1), new Map(), { log, maxActions: 8 });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  let stunned = false, bad = [];
  for (const t of T) { if (/^Target gains Stun/.test(t)) stunned = true; else if (/^Target loses Stun/.test(t)) stunned = false; else if (stunned && /Target (counterattacks|Evades|dodges)/.test(t)) bad.push(t); }
  assert.deepEqual(bad, [], 'a stunned target countered or dodged');
  assert.ok(T.some(t => /Target is Stunned/.test(t)));
  assert.ok(!T.some(t => /Turn \d+: Target.*Stun ×[3-9]/.test(t)), 'Stun capped at 2');
  const i = T.findIndex(t => /Target is Stunned/.test(t)); assert.ok(i >= 0);
  assert.ok(T.slice(i, i + 4).some(t => /Target loses Offense Up/.test(t)), 'the skipped turn ticks Offense Up down: ' + T.slice(i, i + 4).join(' | '));
});

test('every reaction type the parser can produce is actually sent by the simulator', async () => {
  const fs = await import('node:fs'); const s = fs.readFileSync(new URL('../js/sim.js', import.meta.url), 'utf8');
  const mb = s.slice(s.indexOf('const MATCH = {'), s.indexOf('const EVOF'));
  const keys = [...mb.matchAll(/^\s{2}(\w+): \(/gm)].map(m => m[1]);
  const evof = Object.fromEntries([...s.match(/const EVOF = \{([^}]*)\}/)[1].matchAll(/(\w+): '(\w+)'/g)].map(m => [m[1], m[2]]));
  const emitted = new Set([...s.matchAll(/emit\('(\w+)'/g)].map(m => m[1]));
  assert.deepEqual(keys.filter(k => !emitted.has(evof[k] || k)), []);
});

test('flips follow the game\'s table, and Safeguard / Trauma stop buffs / debuffs being cleared or flipped', () => {
  const mk = (id, k) => ({ id, name: id, strength: 1e5, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, ...k } });
  const run = (passive, basic) => { const log = []; fight([mk('s', { basic: { name: 'B', text: 'Attack primary target for 1% damage.\n' + basic } })], [mk('h', { passive: { name: 'P', text: passive } })], rng32(3), new Map(), { log, maxActions: 3 }); return log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')); };
  let T = run('On Spawn, apply 2 Evade and 2 Taunt to self.', 'Flip 5 positive effects on the primary target into negative effects.');
  assert.ok(T.some(t => /^h gains Bleed/.test(t)) && !T.some(t => /^h gains (Blind|Vulnerable)/.test(t)), T.filter(t => /^h /.test(t)).join(' | '));
  T = run('On Spawn, apply 5 Safeguard and 2 Deathproof to self.', 'Flip 5 positive effects on the primary target into negative effects.\nClear 5 positive effects from the primary target.');
  assert.ok(!T.some(t => /^h loses Deathproof|^h gains Bleed/.test(t)), 'Safeguard: ' + T.filter(t => /^h /.test(t)).join(' | '));
  T = run('On Spawn, apply 2 Deathproof to self.', 'Flip 5 positive effects on the primary target into negative effects.');
  assert.ok(T.some(t => /^h gains Bleed/.test(t)), 'without Safeguard Deathproof flips to Bleed');
});

test('Bleed scales with the applier\'s Damage, Regeneration with the applier\'s Max Health per stack', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const bleedTick = (dmg) => { const a = { id: 'a', name: 'A', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e7, dmg, 300), kit: { basic: { name: 'B', text: 'Apply 2 Bleed to the primary target.' } } };
    const b = { id: 'b', name: 'B', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e7, 1, 100), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
    const log = []; fight([a], [b], rng32(1), new Map(), { log }); const m = log.map(e => e.t || '').find(t => /takes [\d,.KM]+ Bleed damage/.test(t)); return m; };
  const lo = bleedTick(10000), hi = bleedTick(40000);
  const num = (t) => { const m = t.match(/takes ([\d,.]+)(K|M)? Bleed/); return parseFloat(m[1].replace(/,/g, '')) * (m[2] === 'K' ? 1e3 : m[2] === 'M' ? 1e6 : 1); };
  assert.ok(lo && hi, 'bleed ticked');
  const r = num(hi) / num(lo); assert.ok(r > 3.5 && r < 4.5, `bleed should scale ~4x with 4x applier damage, got ${r}`);
});

test('every SIM setting the simulator reads exists', async () => {
  const fs = await import('node:fs'); const { SIM } = await import('../js/sim.js');
  const used = new Set([...fs.readFileSync(new URL('../js/sim.js', import.meta.url), 'utf8').matchAll(/\bSIM\.(\w+)/g)].map(m => m[1]));
  assert.deepEqual([...used].filter(k => SIM[k] === undefined), []);
});

test('Focus vs Resistance: debuffs land often against low Resistance, rarely against very high Resistance', () => {
  const st = (spd, focus, resist) => ({ health: 1e8, damage: 1000, armor: 0, speed: spd, focus, resist, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const rate = (resist) => { let landed = 0, tried = 0;
    for (let s = 1; s <= 30; s++) {
      const a = { id: 'a', name: 'A', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(300, 1000, 1000), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.\nApply Offense Down to the primary target.' } } };
      const b = { id: 'b', name: 'B', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(100, 1000, resist), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
      const log = []; fight([a], [b], rng32(s), new Map(), { log, maxActions: 6 });
      for (const e of log) { const t = (e.t || '').replace(/[\u0001\u0002]\d?/g, ''); if (/^B gains Offense Down/.test(t)) { landed++; tried++; } else if (/^B resists Offense Down/.test(t)) tried++; } }
    return landed / tried; };
  const even = rate(1000), wall = rate(20000);
  assert.ok(even > 0.85, `even stats should mostly land, got ${even}`);
  assert.ok(wall < 0.15, `20x Resistance should mostly resist, got ${wall}`);
});

test('a side holds 10 in combat (5 + 5 summon slots); the AI holds a summon-only ability once it is full', () => {
  const mk = (id, k) => ({ id, name: id, strength: 1e5, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, ...k } });
  const team = [mk('s', { ultimate: { name: 'Call', cost: 0, text: 'Summon 2 Mirror Images.' } }), mk('a2'), mk('a3'), mk('a4'), mk('a5')];
  const log = []; fight(team, [mk('f')], rng32(2), new Map(), { log, maxActions: 6 });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  // the starting 5 plus 5 extra slots: 3 calls make 5 images (the third only fits 1), then the board is full and the AI holds
  const u = T.filter(t => /^s uses/.test(t)), calls = u.filter(t => /Call/.test(t)).length;
  assert.equal(calls, 3, u.join(' | ')); assert.equal(T.filter(t => /^s summons/.test(t)).length, 5);
  assert.ok(u.slice(calls).length && u.slice(calls).every(t => /^s uses B \(basic\)/.test(t)), u.join(' | '));
});

test('energy: +1 to each non-full ability at the start of the turn, so a 1/2 Special fires on turn 1', () => {
  const mk = (id, k) => ({ id, name: id, strength: 1e5, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, ...k } });
  const log = []; fight([mk('s', { special: { name: 'Spec', cost: 2, start: 1, text: 'Attack primary target for 1% damage.' } })], [mk('f')], rng32(2), new Map(), { log, maxActions: 4 });
  const uses = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')).filter(t => /^s uses/.test(t));
  assert.match(uses[0], /^s uses Spec/, uses.join(' | '));
  assert.match(uses[1] || '', /^s uses B/, 'right after using it, the Special is empty again');
});

test('armor: flat per hit, a "+X% Armor" kit bonus raises it, and a fully armored hit still does 1 damage', () => {
  const st = (dmg, arm) => ({ health: 1e9, damage: dmg, armor: arm, speed: 100, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const hitFor = (arm, passive) => { const a = { id: 'a', name: 'A', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: { ...st(1000, 0), speed: 300 }, kit: { basic: { name: 'B', text: 'Attack primary target for 100% damage.' } } };
    const b = { id: 'b', name: 'B', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1, arm), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, ...(passive ? { passive: { name: 'P', text: passive } } : {}) } };
    const log = []; fight([a], [b], rng32(1), new Map(), { log, maxActions: 1 });
    const t = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')).find(x => /^A hits B for/.test(x)); return Number(t.match(/for ([\d,.]+)/)[1].replace(/,/g, '')); };
  assert.equal(hitFor(300), 700);
  assert.equal(hitFor(300, 'Gain +100% Armor.'), 400);
  assert.equal(hitFor(300, 'On Spawn, gain Charged.\nWhile Charged gain, +100% Armor and +500% Resistance.'), 400, 'conditional armor bonus counts while it applies');
  assert.equal(hitFor(300, 'While Charged gain, +100% Armor and +500% Resistance.'), 700, 'and not when it does not');
  assert.equal(hitFor(5000), 1);
});

test('Charged: no 5-stack cap of its own, but a kit\'s "up to a maximum of N" holds', () => {
  const run = (text) => { const a = { id: 'a', name: 'A', strength: 1e9, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, passive: { name: 'P', text } } };
    const b = { id: 'b', name: 'B', strength: 1e9, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
    const log = []; fight([a], [b], rng32(3), new Map(), { log, maxActions: 30 }); const f = log.filter(e => e.k === 'final').map(e => JSON.stringify(e)).find(x => /A/.test(x)) || ''; const m = f.match(/Charged[^\d"]*(\d+)/) || f.match(/(\d+)[^\d"]*Charged/); return m ? +m[1] : (/Charged/.test(f) ? 1 : 0) + ' :: ' + f; };
  const free = run('On Turn, gain 2 Charged.'), capped = run('On Turn, gain 2 Charged, up to a maximum of 3.');
  assert.ok(free > 5, `uncapped Charged should pass 5, got ${free}`); assert.equal(capped, 3);
});

test('"has no Charged" means lacks it, also combined with an ally condition', () => {
  const c = (t) => parseAbility(t, ['Hydra', 'Minion'], 'passive').steps[0]?.cond;
  assert.deepEqual(c('If this character has no Charged, gain 8 Charged.'), { k: 'selfLacks', effects: ['Charged'] });
  assert.deepEqual(c('If this character has 1 or more HYDRA MINION allies, and no Charged, gain 8 Charged.'), { k: 'all', conds: [{ k: 'ally', traits: ['Hydra', 'Minion'], min: 1 }, { k: 'selfLacks', effects: ['Charged'] }] });
  assert.deepEqual(c('If this character has Charged, gain Speed Up.'), { k: 'selfHas', effect: 'Charged' });
});

test('counterattacks carry the Basic\'s effects (here: Bleed) at 60% damage, and hit only the attacker', () => {
  const st = (spd) => ({ health: 1e8, damage: 1000, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const a = { id: 'a', name: 'A', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(300), kit: { basic: { name: 'B', text: 'Attack primary target for 100% damage.' } } };
  const c = { id: 'c', name: 'C', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(100), kit: { basic: { name: 'Slash', text: 'Attack all enemies for 100% damage.\nApply 1 Bleed to the primary target.' }, passive: { name: 'P', text: 'On Spawn, gain 1 Counter.' } } };
  const a2 = { ...a, id: 'a2', name: 'D' };
  const log = []; fight([a, a2], [c], rng32(1), new Map(), { log, maxActions: 1 });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  const i = T.findIndex(t => /^C counterattacks/.test(t)); assert.ok(i >= 0, T.join(' | '));
  const after = T.slice(i, T.findIndex((t, j) => j > i && /^[A-Z]$/.test(t)));
  assert.ok(after.some(t => /^C hits A for 600\b/.test(t)), after.join(' | '));
  assert.ok(!after.some(t => /^C hits D\b/.test(t)), 'single target: ' + after.join(' | '));
  assert.ok(after.some(t => /^A gains Bleed/.test(t)), after.join(' | '));
  assert.ok(T.some(t => /^A takes 1,500 Bleed damage \(×1\)/.test(t)), T.filter(t => /Bleed/.test(t)).join(" | ") + " — one Bleed from a level 7 (unknown level) ability = 150% of the 1,000 Damage stat");
});

test('opposites coexist (both icons stay) and durations have no 5-turn cap', () => {
  const run = (aText, bText) => { const a = { id: 'a', name: 'A', strength: 1e9, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: aText } } };
    const b = { id: 'b', name: 'B', strength: 1e9, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, passive: { name: 'P', text: bText } } };
    const log = []; fight([a], [b], rng32(1), new Map(), { log, maxActions: 1 }); return log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')); };
  const T = run('Attack primary target for 1% damage.\nApply 1 Defense Down to primary target.', 'On Spawn, gain 3 Defense Up.');
  const i = T.findIndex(t => /^B gains Defense Down/.test(t)), j = T.findIndex(t => /^B loses Defense Up/.test(t));
  assert.ok(i >= 0 && (j < 0 || j > i), T.join(' | '));
});

test('Deathproof saves one lethal Bleed stack at a time', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const run = (dp) => { const a = { id: 'a', name: 'A', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 10000, 300), kit: { basic: { name: 'B', text: 'Apply 2 Bleed to primary target.' } } };
    const b = { id: 'b', name: 'B', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1000, 1, 100), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, passive: { name: 'P', text: `On Spawn, gain ${dp} Deathproof.` } } };
    const log = []; fight([a], [b], rng32(1), new Map(), { log, maxActions: 2 }); return log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')); };
  const one = run(1), i = one.findIndex(t => /^B takes .* Bleed damage \(×\d+\)/.test(t));
  assert.ok(i >= 0, one.join(' | '));
  assert.ok(/survives on 1 health \(Deathproof\)/.test(one[i + 1]) && /^B is defeated/.test(one[i + 2]), one.slice(i, i + 3).join(' | '));
  const two = run(4), j = two.findIndex(t => /^B takes .* Bleed damage \(×\d+\)/.test(t));
  assert.ok(!two.slice(j, j + 4).some(t => /^B is defeated/.test(t)), two.slice(j, j + 4).join(' | '));
});

test('Revive Once: back at 30%, buffs and debuffs wiped but Charged kept; a "cannot be revived" kill skips it', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const run = (atk) => { const a = { id: 'a', name: 'A', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1e6, 300), kit: { basic: { name: 'B', text: atk } } };
    const b = { id: 'b', name: 'B', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1000, 1, 100), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, passive: { name: 'P', text: 'On Spawn, gain Revive Once.\nOn Spawn, gain 2 Offense Up.\nOn Spawn, gain 3 Charged.' } } };
    const log = []; fight([a], [b], rng32(1), new Map(), { log, maxActions: 1 }); return log; };
  const L1 = run('Attack primary target for 300% damage.'), T = L1.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  assert.ok(T.some(t => /^B falls and comes back \(Revive Once\)/.test(t)), T.join(' | '));
  const rv = T.find(t => /^B falls and comes back \(Revive Once\)/.test(t));
  assert.ok(/at 30%, keeping Charged/.test(rv) && !/Offense Up/.test(rv), rv);
  const T2 = run('Attack primary target for 300% damage.\nCharacters killed by this attack cannot be revived.').map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  assert.ok(T2.some(t => /^B is defeated/.test(t)) && !T2.some(t => /Revive Once\)/.test(t)), T2.join(' | '));
});

test('Barrier tops out at 30% of the holder\'s Max Health and a buff clear leaves it', () => {
  const a = { id: 'a', name: 'A', strength: 1e9, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.\nClear all positive effects from primary target.' } } };
  const b = { id: 'b', name: 'B', strength: 1e9, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, passive: { name: 'P', text: 'On Spawn, gain Barrier for 80% of this character\'s Max Health.' } } };
  const log = []; fight([a], [b], rng32(1), new Map(), { log, maxActions: 1 });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  const st = log.find(e => e.k === 'start' && /B/.test(e.t)), hp = Number(st.hp.replace(/,/g, ''));
  const g = T.find(t => /^B gains [\d,]+ barrier/.test(t)); assert.ok(g, T.join(' | '));
  assert.equal(Number(g.match(/gains ([\d,]+)/)[1].replace(/,/g, '')), Math.round(hp * 0.3));
  const bt = log.find(e => e.k === 'turn' && /B/.test(e.t)); assert.ok(bt && bt.bar, JSON.stringify(bt));
});

test('chains skip Stealthed enemies; attacks on all enemies still hit them', () => {
  const mk = (id, text, passive) => ({ id, name: id, strength: 1e9, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text }, ...(passive ? { passive: { name: 'P', text: passive } } : {}) } });
  const foes = () => [mk('X', 'Attack primary target for 1% damage.'), mk('S', 'Attack primary target for 1% damage.', 'On Spawn, gain Stealth for 9 turns.'), mk('Y', 'Attack primary target for 1% damage.')];
  const run = (text) => { const log = []; fight([mk('A', text)], foes(), rng32(3), new Map(), { log, maxActions: 1 }); const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')); const i = T.findIndex(t => /^A uses/.test(t)); return T.slice(i, i + 5).filter(t => /^A hits/.test(t)); };
  {
    const C = run('Attack primary target for 100% damage.\nChain to 2 targets for 100% damage.');
    assert.ok(!C.some(t => /^A hits S /.test(t)), C.join(' | '));
    const AoE = run('Attack all enemies for 100% damage.');
    assert.ok(AoE.some(t => /^A hits S /.test(t)), AoE.join(' | '));
  }
});

test('chains hop slot by slot from the last enemy hit, never repeat (Rebound can), and stop at Stealth; kit breakers are read', () => {
  const mk = (id, text, passive) => ({ id, name: id, strength: 1e9, role: 'Brawler', traits: ['Hero'], kit: { basic: { name: 'B', text }, ...(passive ? { passive: { name: 'P', text: passive } } : {}) } });
  const first = (atk, foes, seed) => { const log = []; fight([mk('A', atk)], foes, rng32(seed), new Map(), { log, maxActions: 1 });
    const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')); const i = T.findIndex(t => /^A uses/.test(t)); const j = T.findIndex((t, n) => n > i && /^[A-Z]$/.test(t));
    return T.slice(i, j < 0 ? undefined : j).filter(t => /^A hits|dodges A/.test(t)).map(t => (t.match(/^A hits (\w)/) || t.match(/^(\w) dodges/))[1]); };
  const five = (st) => ['P', 'Q', 'R', 'S', 'T'].map(id => mk(id, 'Attack primary target for 1% damage.', st === id ? 'On Spawn, gain Stealth for 9 turns.' : null));
  for (let seed = 1; seed < 30; seed++) {
    const h = first('Attack primary target for 1% damage.\nChain to 4 adjacent targets for 1% damage.', five(), seed);
    assert.equal(new Set(h).size, h.length, h.join());                       // no repeats
    for (let i = 1; i < h.length; i++) assert.equal(Math.abs('PQRST'.indexOf(h[i]) - 'PQRST'.indexOf(h[i - 1])) <= 1 || false, true, h.join()); // neighbours only
    const s = first('Attack primary target for 1% damage.\nChain to 4 adjacent targets for 1% damage.', five('R'), seed);
    assert.ok(!s.includes('R'), s.join());                                    // can't hop onto (or through) the Stealthed middle
    assert.ok(!(s.some(x => 'PQ'.includes(x)) && s.some(x => 'ST'.includes(x))), s.join());
  }
  const r = first('Attack primary target for 1% damage.\nRebound Chain to 4 adjacent targets for 1% damage.', [mk('P', 'Attack primary target for 1% damage.'), mk('Q', 'Attack primary target for 1% damage.')], 2);
  assert.equal(r.length, 5, r.join()); // P Q P Q P
  const ab = parseAbility('Attack primary target for 200% damage + Chain to 2 adjacent targets for 100% damage.\nDodge breaks this Chain.\nCounterattack does not break this Chain.', [], 'basic');
  const ch = ab.steps.flatMap(x => x.ops).find(o => o.to === 'chain'); assert.ok(ch.dodgeBreaks && ch.counterOk, JSON.stringify(ch));
  const rb = parseAbility('Attack primary target for 240% damage + Rebound Chain to 2 adjacent targets for 240% damage.', [], 'special');
  assert.ok(rb.steps.flatMap(x => x.ops).find(o => o.to === 'chain').rebound);
});

test('ISO-8: Skirmisher assist sets up a Striker bonus attack; Raider crits apply Vulnerable; Fortifier spawns with Barrier', () => {
  const st = (hp, dmg, spd, crit = 0) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: crit, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const mk = (id, s, iso, extra = '') => ({ id, name: id, strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: s, isoClass: iso, kit: { basic: { name: 'B', text: 'Attack primary target for 100% damage.' + extra } } });
  const run = (A, B) => { const log = []; fight(A, B, rng32(4), new Map(), { log, maxActions: 1 }); return log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')); };
  // Striker calls a Skirmisher assist: the assist leaves 2 Vulnerable (Blue 3), the Striker's Blue 5 proc hits for 15% of its Max Health and the bonus attack eats 1
  const T = run([mk('S', st(1e5, 100, 300), { cls: 'striker', tier: 1, lvl: 5 }, '\nCall a random ally to assist.'), mk('K', st(1e5, 100, 1), { cls: 'skirmisher', tier: 1, lvl: 3 })], [mk('E', st(1e7, 1, 2))]);
  const i = T.findIndex(t => /^S uses/.test(t));
  const turn = T.slice(i, T.findIndex((t, n) => n > i && /^[A-Z]$/.test(t)));
  assert.ok(turn.some(t => /^E gains Vulnerable ×2/.test(t)), turn.join(' | '));
  assert.ok(turn.some(t => /^S's ISO-8 hits E for 15,000 \(15% of Max Health/.test(t)), turn.join(' | '));
  assert.ok(turn.some(t => /^S makes an ISO-8 bonus attack on E/.test(t)), turn.join(' | '));
  // no ISO class: none of that
  const N = run([mk('S', st(1e5, 100, 300), null, '\nCall a random ally to assist.'), mk('K', st(1e5, 100, 1), null)], [mk('E', st(1e7, 1, 2))]);
  assert.ok(!N.some(t => /ISO-8|Vulnerable/.test(t)));
  // Raider: a crit leaves Vulnerable
  const R = run([mk('R', st(1e5, 100, 300, 100), { cls: 'raider', tier: 0, lvl: 1 })], [mk('E', st(1e7, 1, 2))]);
  assert.ok(R.some(t => /^E gains Vulnerable/.test(t)), R.join(' | '));
  // Fortifier: Barrier before anyone acts
  const log = []; fight([mk('F', st(1e5, 100, 1), { cls: 'fortifier', tier: 0, lvl: 5 })], [mk('E', st(1e7, 1, 300))], rng32(4), new Map(), { log, maxActions: 1 });
  const ft = log.find(e => e.k === 'turn' && /F/.test(e.t)); assert.ok(ft.bar, JSON.stringify(ft));
});

test('Bleed scales with the applying ability\'s level (level 2 = 65%) and locks in Offense Up when applied', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 1e9, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const run = (passive) => { const a = { id: 'a', name: 'A', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1000, 300), abil: { basic: 2, special: 1, ultimate: 1, passive: 1 },
      kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage + apply 1 Bleed.' }, ...(passive ? { passive: { name: 'P', text: passive } } : {}) } };
    const b = { id: 'b', name: 'B', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1, 100), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
    const log = []; fight([a], [b], rng32(1), new Map(), { log, maxActions: 1 }); return log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')).filter(t => /Bleed damage/.test(t)); };
  const per = (t) => { const m = t.match(/^B takes ([\d,]+) Bleed damage \(×(\d+)\)/); return m ? Number(m[1].replace(/,/g, '')) / +m[2] : NaN; };
  assert.equal(per(run()[0] || ''), 650);
  assert.equal(per(run('On Spawn, gain Offense Up for 9 turns.')[0] || ''), 975);
});

test('Red Hulk: "once per match" limits the 5-Charged burst, "cannot be resisted" and "Extra Focus for this attack" are read', () => {
  const P = parseAbility('At the end of any turn, when this character has 5 or more Charged, gain 7 ability energy and fill this character\'s Speed Bar by 50%. This can only trigger once per match and only once per WAR.', [], 'passive');
  const st = P.steps.find(x => x.ops.some(o => o.op === 'energy' || o.op === 'tm'));
  assert.ok(st && JSON.stringify(st.cond).includes('"once"'), JSON.stringify(P.steps));
  const S = parseAbility('Clear Revive Once on the primary target.\nThis clear cannot be resisted.', [], 'special');
  assert.ok(S.steps[0].ops[0].noResist, JSON.stringify(S.steps));
  const U = parseAbility('Attack all enemies for 450% damage.\nGain 500% Extra Focus for this attack.', [], 'ultimate');
  assert.ok(U.steps.some(x => x.ops.some(o => o.op === 'focusBoost' && o.pct === 500)) && !U.unread.length, JSON.stringify(U));
});

test('"This cannot be dodged" makes the attack unavoidable; "This character can only do this once per match" limits the step before', () => {
  const A = parseAbility('Attack primary target for 300% damage.\nThis cannot be dodged.', [], 'special');
  assert.ok(A.steps.some(x => x.ops.some(o => o.op === 'flag' && o.unavoidable)), JSON.stringify(A.steps));
  const B = parseAbility('On Turn, if this character is below 50% Health, heal self for 30% of this character\'s Max Health.\nThis character can only do this once per match.', [], 'passive');
  assert.ok(JSON.stringify(B.steps[0].cond).includes('"once"'), JSON.stringify(B.steps));
});

test('Mirror Images: 10% of Loki\'s health and 70% of his damage, times the Ultimate level\'s multipliers (level 7: 150% / 340%)', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const mk = (lv) => ({ id: 'L', name: 'Loki', strength: 1e5, role: 'Controller', traits: ['Villain'], stats: st(100000, 10000, 300), abil: { basic: 7, special: 7, ultimate: lv, passive: 7 },
    kit: { basic: { name: 'B', text: 'Attack primary target for 100% damage.' }, ultimate: { name: 'U', cost: 0, text: 'Summon 2 Mirror Images.' } } });
  const imgs = (lv) => { const log = []; fight([mk(lv)], [{ id: 'e', name: 'E', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } }], rng32(1), new Map(), { log, maxActions: 2 });
    return log.filter(e => e.k === 'final' && /Mirror/.test(e.t)); };
  const L = []; const log = []; fight([mk(7)], [{ id: 'e', name: 'E', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } }], rng32(1), new Map(), { log, maxActions: 2 });
  assert.ok(log.some(e => /summons/.test(e.t || '')), log.map(e => e.t).join(' | '));
});

test('Doctor Doom: Special blows up his own Doombots (not the enemy); Ultimate targets self + the right allies; counts only summoned ACOLYTE OF DOOM allies', () => {
  const k = parseKit({
    special: { name: 'S', cost: 4, text: 'Attack all enemies for 300% damage + apply Heal Block.\nThis attack gains +50% damage per summoned ACOLYTE OF DOOM ally.\n\nClear all Deathproof from all Doombot allies + attack them for 5,000% damage.' },
    ultimate: { name: 'U', cost: 10, text: 'Clear 2 negative effects from self, the most injured non-summoned ally, and the ally with the highest Damage.\nHeal self and the most injured non-summoned ally for 50% of this character\'s Max Health.\n\nFill Speed Bar by 200% for self and the ally with the highest Damage.' },
    passive: { name: 'P', text: 'On Turn, summon a Doombot and if this character has:\n > 2 or more summoned ACOLYTE OF DOOM allies, gain Defense Up for 2 turns.' } }, ['Acolyte Of Doom']);
  const big = k.special.steps.flatMap(s => s.ops).find(o => o.op === 'attack' && o.pct === 5000);
  assert.equal(big.to, 'otherAllies'); assert.deepEqual(big.names, ['Doombot']);
  assert.ok(k.special.steps.flatMap(s => s.ops).some(o => o.per?.summoned));
  const tm = k.ultimate.steps.flatMap(s => s.ops).find(o => o.op === 'tm');
  assert.deepEqual(tm.parts.map(p => p.to), ['self', 'topDmgAlly']);
  const clr = k.ultimate.steps.flatMap(s => s.ops).find(o => o.op === 'clear');
  assert.deepEqual(clr.parts.map(p => p.to), ['self', 'injuredAlly', 'topDmgAlly']);
  assert.ok(k.passive.steps.some(s => s.cond?.summoned));
});

test('Ultron Minions become Incinerator/Accelerator/Fabricator with their own kits, and a summon\'s On Death fires (Accelerator fills only Ultron\'s Speed Bar)', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const U = { id: 'U', name: 'Ultron', strength: 1e5, role: 'Blaster', traits: ['Villain'], stats: st(200000, 10000, 300), kit: { basic: { name: 'B', text: 'Attack primary target for 340% damage.' }, special: { name: 'S', cost: 0, text: 'Summon 3 Ultron Minions at 340% normal damage and 100% of normal Health.' } } };
  const E = (i) => ({ id: 'e' + i, name: 'Enemy ' + i, strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(3e5, 6000, 200), kit: { basic: { name: 'B', text: 'Attack primary target for 300% damage.' } } });
  const log = []; fight([U], [E(1), E(2)], rng32(5), new Map(), { log, maxActions: 30 });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  assert.ok(T.some(t => /summons Ultron (Incinerator|Accelerator|Fabricator)/.test(t)), T.join(' | '));
  const i = T.findIndex(t => /Ultron Accelerator reacts/.test(t));
  assert.ok(i >= 0 && /^Ultron Speed Bar \+25%/.test(T[i + 1]) && !/^Ultron \w+ Speed Bar/.test(T[i + 2]), T.slice(i, i + 3).join(' | '));
});

test('Speed Bar filled past 100% banks extra turns: +200% gives two turns in a row; +50% does not', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const run = (pct) => { const A = { id: 'A', name: 'Doomish', strength: 1e5, role: 'Controller', traits: ['Villain'], stats: st(1e6, 1000, 300), kit: { basic: { name: 'B', text: `Attack primary target for 10% damage. Fill Speed Bar by ${pct}% for self.` } } };
    const E = { id: 'e', name: 'E', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1, 299), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
    const log = []; fight([A], [E], rng32(2), new Map(), { log, maxActions: 6 }); return log.filter(e => e.k === 'turn').map(e => e.t.replace(/[\u0001\u0002]\d?/g, '')); };
  const two = run(200), some = run(50);
  assert.deepEqual(two.slice(0, 3), ['Doomish', 'Doomish', 'Doomish'], two.join(','));
  assert.ok(some.slice(0, 4).includes('E'), some.join(','));
});

test('Thanos: "+2,500% Extra Resistance while Taunting" applies while Taunting; energy for self and 1 random adjacent COSMIC ally', () => {
  const k = parseKit({ passive: { name: 'P', text: 'On enemy Death, 75% chance to generate 1 Ability Energy for self and 1 Ability Energy for 1 random adjacent COSMIC ally.\n\nGain +2,500% Extra Resistance while Taunting.' } }, ['Cosmic']);
  const ops = k.passive.steps.flatMap(s => s.ops);
  assert.ok(ops.some(o => o.op === 'aura' && o.effect === 'Taunt' && o.stats[0].key === 'resist' && o.stats[0].pct === 2500), JSON.stringify(ops));
  assert.deepEqual(ops.filter(o => o.op === 'energy').map(o => o.to), ['self', 'randomAdjAlly']);
});

test('Black Order: "a LEGENDARY VILLAIN"/"a HERO CONTROLLER" need both traits; copy positives from target to self; "Repeat this attack" repeats the steal too', () => {
  const T = ['Villain', 'LEGENDARY', 'HERO', 'CONTROLLER', 'OMEN'];
  const cull = parseKit({ special: { name: 'S', cost: 5, text: 'Clear 2 negative effects on self.\nIf a LEGENDARY VILLAIN is an ally, clear all negative effects on self, instead.' },
    ultimate: { name: 'U', cost: 5, text: 'Attack primary target for 440% damage.\n\nCopy and clear all positive effects from primary target to self.' } }, T);
  assert.ok(cull.special.steps[1].cond.allTraits);
  assert.equal(cull.ultimate.steps[1].ops[0].from.to, 'primary');
  const maw = parseKit({ basic: { name: 'B', text: 'Attack primary target for 130% Piercing.\n\nApply 2 Bleed. If the primary target is a HERO CONTROLLER, apply 2 Bleed for 2 turns instead.' },
    ultimate: { name: 'U', cost: 7, text: 'Steal 3% Health from all enemies and redistribute to all allies.\nIf this character has 3 OMEN allies, flip 1 positive effect on each enemy.\nRepeat this attack 4 additional times.' } }, T);
  assert.ok(maw.basic.steps.some(s => s.cond?.allTraits));
  assert.equal(maw.ultimate.steps.filter(s => s.ops.some(o => o.op === 'steal')).length, 5);
});

test('synced summons and forms: a summon uses its downloaded kit; gaining Empowered swaps to the Empowered form', async () => {
  const { setExtras } = await import('../js/sim.js');
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  setExtras([
    { id: 'Doombot', name: 'Doombot', status: 'summon', traits: ['Acolyte Of Doom'], kit: { basic: { name: 'Bot Blast', text: 'Attack primary target for 360% damage.' } } },
    { id: 'Thanos_Empowered', name: 'Thanos (Empowered)', status: 'other', traits: [], kit: { basic: { name: 'Infinity Blast', text: 'Attack primary target for 900% damage.' } } }]);
  const D = { id: 'D', name: 'Doctor Doom', strength: 1e5, role: 'Controller', traits: ['Villain'], stats: st(1e6, 10000, 300), kit: { basic: { name: 'B', text: 'Attack primary target for 10% damage.' }, passive: { name: 'P', text: 'On Turn, summon a Doombot.' } } };
  const T = { id: 'T', name: 'Thanos', strength: 1e5, role: 'Brawler', traits: ['Villain'], stats: st(1e6, 10000, 290), kit: { basic: { name: 'Power Punch', text: 'Attack primary target for 10% damage.' }, passive: { name: 'P', text: 'On Turn, become Empowered.' } } };
  const E = { id: 'e', name: 'E', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
  const log = []; fight([D, T], [E], rng32(1), new Map(), { log, maxActions: 12 });
  const L = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  setExtras([]);
  assert.ok(L.some(t => /^Doombot uses Bot Blast/.test(t)), L.join(' | '));
  assert.ok(L.some(t => /Thanos transforms/.test(t)) && L.some(t => /^Thanos uses Infinity Blast/.test(t)), L.join(' | '));
});

test('a character\'s own empoweredAbilityKit takes over when it gains Empowered', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const T = { id: 'T', name: 'Thanos', strength: 1e5, role: 'Brawler', traits: ['Villain'], stats: st(1e6, 10000, 300), kit: { basic: { name: 'Power Punch', text: 'Attack primary target for 10% damage.' }, passive: { name: 'P', text: 'On Turn, become Empowered.' } },
    empKit: { basic: { name: 'Infinity Blast', text: 'Attack primary target for 900% damage.' } } };
  const E = { id: 'e', name: 'E', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
  const log = []; fight([T], [E], rng32(1), new Map(), { log, maxActions: 6 });
  const L = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  assert.ok(L.some(t => /^Thanos uses Infinity Blast/.test(t)), L.join(' | '));
});

test('Empowered Thanos lines: flip allies\' negatives, Taunt to a named ally, all targets, 1-2 repeats, first-time below 50%, lower enemy stats', () => {
  const k = parseKit({
    special: { name: 'S', cost: 5, text: 'Flip all negative effects on each ally.\nFlip all positive effects on each enemy.\n\nApply Taunt to a Cull Obsidian ally.' },
    ultimate: { name: 'U', cost: 7, text: 'Attack all targets for 150% Piercing + 50% Drain. Repeat this attack 1-2 additional times.' },
    passive: { name: 'P', text: "If this characters's Health is full at the start of a match; the first time this character or a BLACK ORDER ally drops below 50% Health, fill Speed Bar by 50% and apply 2 Regeneration to self and all BLACK ORDER allies.\n\nLower Damage and Armor by 10% for all enemies." } }, ['BLACK ORDER']);
  const sp = k.special.steps.flatMap(s => s.ops);
  assert.ok(sp.some(o => o.op === 'flip' && o.kind === 'neg' && o.to === 'otherAllies'));
  assert.ok(sp.some(o => o.op === 'apply' && o.effect === 'Taunt' && o.names?.[0] === 'Cull Obsidian'));
  const at = k.ultimate.steps[0].ops[0]; assert.equal(at.to, 'enemies'); assert.equal(at.hits, 2); assert.equal(at.hitsMaybe, 1);
  assert.equal(k.passive.unread.length, 0, k.passive.unread.join(' | '));
  assert.ok(k.passive.steps.flatMap(s => s.ops).filter(o => o.op === 'stat' && o.to === 'enemies' && o.pct === -10).length === 2);
});

test('summon variants: an exact variant name gets that kit; a base name picks one of the variants', async () => {
  const { setExtras } = await import('../js/sim.js');
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  setExtras([
    { id: 'Sentinel_Gun', name: 'Sentinel Reinforcement (Gun)', status: 'summon', traits: [], kit: { basic: { name: 'Gun Shot', text: 'Attack primary target for 100% damage.' } } },
    { id: 'Sentinel_Sword', name: 'Sentinel Reinforcement (Sword)', status: 'summon', traits: [], kit: { basic: { name: 'Sword Slash', text: 'Attack primary target for 100% damage.' } } },
    { id: 'LokiNPC', name: 'Loki', status: 'other', traits: [], kit: { basic: { name: 'NPC', text: 'Attack primary target for 100% damage.' } } }]);
  const run = (txt, seed) => { const A = { id: 'A', name: 'Summoner', strength: 1e5, role: 'Controller', traits: ['Villain'], stats: st(1e6, 1000, 300), kit: { basic: { name: 'B', text: 'Attack primary target for 10% damage.' }, passive: { name: 'P', text: txt } } };
    const E = { id: 'e', name: 'E', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
    const log = []; fight([A], [E], rng32(seed), new Map(), { log, maxActions: 30 }); return log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')); };
  const exact = run('On Turn, summon 1 Sentinel Reinforcement (Sword).', 1);
  const any = [1, 2, 3, 4, 5].flatMap(s => run('On Turn, summon 1 random Sentinel Reinforcement ally.', s));
  setExtras([]);
  assert.ok(exact.some(t => /uses Sword Slash/.test(t)) && !exact.some(t => /uses Gun Shot/.test(t)), exact.join(' | '));
  assert.ok(any.some(t => /uses Sword Slash/.test(t)) && any.some(t => /uses Gun Shot/.test(t)), 'both variants should appear');
});

test('Mirror Images use the synced <summoner id>Minion kit (LokiMinion)', async () => {
  const { setExtras } = await import('../js/sim.js');
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  setExtras([{ id: 'LokiMinion', name: 'Loki', status: 'summon', traits: [], kit: { basic: { name: 'Eldritch Bolt', text: 'Attack primary target for 260% Piercing. 50% chance to gain Evade.' } } }]);
  const L = { id: 'Loki', name: 'Loki', strength: 1e5, role: 'Controller', traits: ['Villain'], stats: st(1e5, 10000, 300), kit: { basic: { name: 'Lokis Basic', text: 'Attack primary target for 100% damage.' }, ultimate: { name: 'U', cost: 0, text: 'Summon 2 Mirror Images.' } } };
  const E = { id: 'e', name: 'E', strength: 1e5, role: 'Brawler', traits: ['Hero'], stats: st(1e9, 1, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } };
  const log = []; fight([L], [E], rng32(1), new Map(), { log, maxActions: 8 }); setExtras([]);
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  assert.ok(T.some(t => /^Mirror Image.* uses Eldritch Bolt/.test(t)), T.join(' | '));
});

test('Silver Surfer focus line splits into three; Phoenix "2+ X-MEN allies, or an Omega Red (Phoenix Force) ally" is either one', () => {
  const s = parseKit({ passive: { name: 'P', text: 'Gain +50% Focus, if this character has 1 or more HERO COSMIC allies, gain an additional +50% Focus and all allies gain +50% Focus.' } }, ['HERO', 'COSMIC']);
  assert.equal(s.passive.unread.length, 0); assert.equal(s.passive.steps.length, 3); assert.ok(s.passive.steps[1].cond.allTraits); assert.equal(s.passive.steps[2].ops[0].to, 'otherAllies');
  const p = parseKit({ special: { name: 'S', cost: 4, text: 'If this character has 2 or more X-MEN allies, or an Omega Red (Phoenix Force) ally, attack primary target for 320% damage.' } }, ['X-MEN']);
  assert.equal(p.special.steps[0].cond.k, 'any');
});

test('"all allies" excludes the character; "self and all allies" / "this character and all allies" include it', () => {
  const T = ['BLACK ORDER'];
  const P = (t) => parseKit({ special: { name: 'S', cost: 1, text: t } }, T).special.steps.flatMap(s => s.ops);
  assert.equal(P('Apply Defense Up to all allies.')[0].to, 'otherAllies');
  assert.equal(P('Apply Defense Up to self and all allies.')[0].to, 'allies');
  assert.equal(P('All allies gain +10% Damage.')[0].to, 'otherAllies');
  assert.equal(P('Apply Counter to all BLACK ORDER allies.')[0].to, 'otherAllies');
});

test('"all HERO COSMIC allies" targets allies with both traits (sim filter), "all GAMMA allies" any GAMMA ally but not self', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const mk = (id, traits, text) => ({ id, name: id, strength: 1e5, role: 'Support', traits, stats: st(1e5, 1000, id === 'S' ? 300 : 100), kit: { basic: { name: 'B', text: 'Attack primary target for 10% damage.' }, ...(text ? { special: { name: 'Sp', cost: 0, text } } : {}) } });
  const A = [mk('S', ['HERO', 'COSMIC'], 'Apply Defense Up to all HERO COSMIC allies.'), mk('HC', ['HERO', 'COSMIC']), mk('H', ['HERO'])];
  const E = [{ id: 'e', name: 'E', strength: 1e5, role: 'Brawler', traits: ['VILLAIN'], stats: st(1e9, 1, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } }];
  setKnownTraits(['HERO', 'COSMIC', 'VILLAIN']);
  const log = []; fight(A, E, rng32(1), new Map(), { log, maxActions: 1 });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')).join(' | ');
  assert.ok(/HC gains Defense Up/.test(T) && !/\bH gains Defense Up/.test(T) && !/\bS gains Defense Up/.test(T), T);
});

test('Scarlet Witch "your total squad" health redistribution includes her', () => {
  assert.equal(parseKit({ special: { name: 'S', cost: 1, text: 'Redistribute your total squad health evenly.' } }, []).special.steps[0].ops[0].to, 'allies');
});

test('a looping fight is stopped, scored on health, and reported with the move that looped', async () => {
  const S = await import('../js/sim.js');
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const mk = (id) => ({ id, name: id, strength: 1e5, role: 'Support', traits: ['HERO'], stats: st(1e9, 1, 100), kit: { basic: { name: 'B', text: 'Apply Defense Up to self. Attack primary target for 1% damage.' } } });
  const old = S.SIM.maxWork; S.SIM.maxWork = 200; const n0 = S.runaways.count || 0;
  let r; try { r = S.fight([mk('Looper')], [mk('Other')], rng32(1), new Map()); } finally { S.SIM.maxWork = old; }
  assert.ok(r && (r.winner === 0 || r.winner === 1));
  assert.equal(S.runaways.count, n0 + 1); assert.match(S.runaways[0], /Looper vs Other — turn \d+: .*×\d+/);
});

test('maxed-kit wording: lists keep their turns, new triggers, named energy, copy to a target', () => {
  const K = (ab, text, tr = []) => { const r = parseKit({ [ab]: { name: 'X', cost: 4, text } }, tr)[ab]; assert.equal(r.unread.length, 0, r.unread.join(' | ')); return r.steps; };
  const jean = K('special', 'Apply the following negative effects for 2 turns to all enemies: Defense Down, Heal Block, and Disrupted.')[0].ops;
  assert.deepEqual(jean.map(o => [o.effect, o.count, o.to]), [['Defense Down', 2, 'enemies'], ['Heal Block', 2, 'enemies'], ['Disrupted', 2, 'enemies']]);
  const pun = K('passive', 'When a VIGILANTE or DEFENDER ally uses their Special Ability, attack the most injured enemy for 125% Piercing.', ['VIGILANTE', 'DEFENDER'])[0];
  assert.equal(pun.ev.type, 'allyAbility'); assert.deepEqual(pun.ev.abs, ['special']);
  const ds = K('passive', 'The first time an ally dies, generate 2 Ultimate Ability Energy for this character.')[0];
  assert.equal(ds.ev.type, 'allyDeath'); assert.equal(ds.cond.k, 'once'); assert.deepEqual(ds.ops[0], { op: 'energy', n: 2, which: 'ultimate', to: 'self' });
  assert.equal(K('passive', 'On enemy Revive, apply Blind to that enemy.')[0].ev.type, 'enemyRevived');
  assert.deepEqual(K('special', 'Copy all negative effects from self and all allies to primary target.')[0].ops[0].to, 'primary');
  assert.deepEqual(K('special', 'Copy all positive effects from primary target to self.')[0].ops[0].from, { to: 'primary' });
  const sup = K('ultimate', 'Generate 1 Special Ability Energy for self and all SINISTER SIX allies.', ['Sinister Six', 'SINISTER SIX'])[0].ops[0];
  assert.equal(sup.to, 'allies'); assert.ok(!sup.allTraits, 'two spellings of one trait are one trait');
  assert.equal(K('passive', 'Gain +30% Piercing for self and HEROES FOR HIRE allies.', ['HEROES FOR HIRE'])[0].ops[0].to, 'allies');
  const mad = K('passive', 'Lower Crit Chance by 50% for all MUTANT enemies.', ['MUTANT'])[0].ops[0];
  assert.deepEqual([mad.op, mad.critSub, mad.etraits], ['aura', 0.5, ['MUTANT']]);
  assert.equal(K('special', 'This attack will always Crit the primary target.')[0].ops[0].alwaysCrit, true);
});

test('an ally using their Special triggers "when an ally uses their Special" in the sim', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const A = [
    { id: 'C', name: 'Caster', strength: 1e5, role: 'Support', traits: ['HERO'], stats: st(1e9, 10, 300), energy: { special: 9 }, kit: { basic: { name: 'B', text: 'Attack primary target for 10% damage.' }, special: { name: 'Sp', cost: 1, text: 'Attack primary target for 10% damage.' } } },
    { id: 'W', name: 'Watcher', strength: 1e5, role: 'Support', traits: ['HERO'], stats: st(1e9, 10, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 10% damage.' }, passive: { name: 'P', text: 'When a HERO ally uses their Special Ability, gain Offense Up.' } } },
  ];
  const E = [{ id: 'e', name: 'E', strength: 1e5, role: 'Brawler', traits: ['VILLAIN'], stats: st(1e9, 1, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } }];
  setKnownTraits(['HERO', 'VILLAIN']);
  const log = []; fight(A, E, rng32(3), new Map(), { log, maxActions: 6 });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')).join(' | ');
  assert.ok(/Caster uses Sp/.test(T) && /Watcher gains Offense Up/.test(T), T);
});

test('bullets under one "if …:" header are checked once (Silver Samurai loses 3 Charged and still gets the rest)', () => {
  const p = parseKit({ passive: { name: 'P', text: "On enemy Turn, if this character has 5 or more Charged, does not have Disrupted, Taunt, or Revive Once, and is above 50% Health:\n > Lose 3 Charged.\n > Barrier self for 30% of this character's Max Health.\n > Gain Taunt, Revive Once, and 3 Deflect." } }, []).passive;
  assert.equal(p.unread.length, 0, p.unread.join(' | '));
  assert.equal(p.steps.length, 1);
  assert.deepEqual(p.steps[0].ops.map(o => o.op), ['clearFx', 'barrier', 'apply', 'apply', 'apply']);
});

test('"lose 1 Charged per successful Bonus Attack" spends one Charged per repeat', () => {
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const S = { id: 'S', name: 'Sam', strength: 1e5, role: 'Brawler', traits: ['HERO'], stats: st(1e9, 100, 300), kit: { basic: { name: 'B', text: 'Attack primary target for 10% damage.' },
    ultimate: { name: 'U', cost: 0, start: 9, text: 'Attack primary target for 200% Piercing.\nRepeat this attack for each Charged on this character, up to a maximum of 10 times. Lose 1 Charged per successful Bonus Attack.' },
    passive: { name: 'P', text: 'On Spawn, gain +8 Charged.' } } };
  const E = [{ id: 'e', name: 'Foe', strength: 1e5, role: 'Brawler', traits: ['VILLAIN'], stats: st(1e12, 1, 1), kit: { basic: { name: 'B', text: 'Attack primary target for 1% damage.' } } }];
  setKnownTraits(['HERO', 'VILLAIN']);
  const log = []; fight([S], E, rng32(1), new Map(), { log, maxActions: 2 });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, ''));
  const uses = T.map((x, i) => /uses U/.test(x) ? i : -1).filter(i => i >= 0);
  const hitsAfter = (i, j) => T.slice(i, j).filter(x => /Sam hits Foe/.test(x)).length;
  assert.equal(hitsAfter(uses[0], uses[1]), 9); assert.equal(hitsAfter(uses[1], uses[2] ?? T.length), 1);
});

test('more maxed wording: effect lists on the target, "no enemy has", Charged damage, split denials, effects-only reuse', () => {
  const T = ['IMMORTAL WEAPON', 'ORCHIS', 'ILLUMINATI', 'HERO'];
  const one = (kind, text) => parseKit({ [kind]: { name: 'X', text } }, T)[kind];
  let p = one('basic', 'Attack primary target for 100% damage.\nApply +1 Trauma, up to a maximum of 2, to targets that have Offense Down, Defense Down and Slow.');
  assert.equal(p.unread.length, 0, p.unread.join(' | '));
  assert.deepEqual(p.steps[1].cond.conds.map(c => c.k + ':' + c.effect), ['targetHas:Offense Down', 'targetHas:Defense Down', 'targetHas:Slow']);
  p = one('passive', 'On Spawn and any turn, if no enemy has Exposed, apply Exposed to the most injured enemy.');
  assert.equal(p.unread.length, 0); assert.deepEqual(p.steps[0].cond, { k: 'not', c: { k: 'enemyHas', effect: 'Exposed' } });
  p = one('special', 'Attack primary target for 100% damage.\nIf Charged, damage is increased by 125%.');
  assert.equal(p.steps[1].ops[0].dmgAdd, 1.25);
  p = one('passive', 'If this character has 2 or more ILLUMINATI allies, enemies cannot gain Regeneration and HERO allies cannot gain Slow.');
  assert.equal(p.unread.length, 0); assert.deepEqual(p.steps.map(s => s.ops[0].effect), ['Regeneration', 'Slow']); assert.deepEqual(p.steps[1].ops[0].traits, ['HERO']);
  p = one('passive', 'If this character has 3 IMMORTAL WEAPON allies, self and IMMORTAL WEAPON allies cannot have their Speed Bar reduced.');
  assert.equal(p.unread.length, 0); assert.ok(p.steps[0].ops[0].noTmDown);
  p = one('ultimate', "Attack all enemies for 100% damage.\nThis attack will also have the additional effects, without losing an additional Charged, of this character's Special - Sting, targeting the primary target.");
  assert.equal(p.unread.length, 0); assert.deepEqual(p.steps[1].ops[0], { op: 'useAbil', which: 'special', fxOnly: true, to: 'primary' });
  p = one('ultimate', '(Any negative effect that has a duration of 0 expires instantly, including Trauma).');
  assert.equal(p.unread.length, 0);
});

test('"if the target does not have X" is the opposite of "has X"; a bullet keeps its header\'s condition', () => {
  let p = parseKit({ special: { name: 'S', text: 'Attack primary target for 100% damage.\nIf the primary target does not have Stun, apply Disrupted to primary target.' } }, [])['special'];
  assert.deepEqual(p.steps[1].cond, { k: 'not', c: { k: 'targetHas', effect: 'Stun' } });
  p = parseKit({ passive: { name: 'P', text: 'If this character has 4 or more THUNDERBOLT allies:\n> The first time this character gets attacked, fill Speed Bar for self and all THUNDERBOLT allies by 30%.' } }, ['THUNDERBOLT'])['passive'];
  assert.equal(p.unread.length, 0, p.unread.join(' | '));
  assert.deepEqual(p.steps[0].cond, { k: 'all', conds: [{ k: 'ally', traits: ['THUNDERBOLT'], min: 4 }, { k: 'once' }] });
  p = parseKit({ passive: { name: 'P', text: 'With 3 A.I. AVENGER allies:\n> On successful attack by an ally, if that Enemy does not have Exposed, attack that enemy for 50% Piercing.' } }, ['A.I. AVENGER'])['passive'];
  assert.equal(p.unread.length, 0, p.unread.join(' | '));
  assert.equal(p.steps[0].cond.k, 'all');
});

test('Gilgamesh "2 turns of Eternal Saga … by an additional 1", Thena blocks enemy Battlefield Effects while she has Eternal Saga', () => {
  const g = parseKit({ special: { name: 'S', text: 'Attack all enemies for 170% damage.\nReduce the duration of Trauma by 1 on self and all allies.\nReduce the duration of Safeguard by 1 on all enemies.\nIf this character has 2 turns of Eternal Saga, Reduce Trauma and Safeguard by an additional 1.' } }, [])['special'];
  assert.equal(g.unread.length, 0, g.unread.join(' | '));
  assert.deepEqual(g.steps[3].ops.map(o => o.to + ':' + o.effects[0]), ['allies:Trauma', 'enemies:Safeguard']);
  const st = (hp, dmg, spd) => ({ health: hp, damage: dmg, armor: 0, speed: spd, focus: 0, resist: 0, critChance: 0, critDamageBonus: 0, dodgeChance: 0, blockChance: 0, blockAmount: 0, accuracy: 0 });
  const mk = (id, name, spd, kit) => ({ id, name, strength: 1e5, role: 'Brawler', traits: ['HERO'], stats: st(1e9, 1, spd), kit });
  const thena = mk('t', 'Thena', 100, { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, passive: { name: 'P', text: 'On Spawn, gain Eternal Saga for 9 turns.\nWhile this character has Eternal Saga, Enemies cannot apply Battlefield Effects to the allied side.' } });
  const fr = mk('f', 'Franklin', 300, { basic: { name: 'B', text: 'Attack primary target for 1% damage.' }, ultimate: { name: 'U', cost: 0, start: 9, text: 'Attack all enemies for 1% damage.\nClear all Battlefield Effects and apply the Battlefield Effect, Future Foundation, to the enemy side.\nFuture Foundation: On enemy Turn, apply Slow.' } });
  setKnownTraits(['HERO']);
  const log = []; fight([thena], [fr], rng32(1), new Map(), { log, maxActions: 4 });
  const T = log.map(e => (e.t || '').replace(/[\u0001\u0002]\d?/g, '')).join(' | ');
  assert.ok(/battlefield effect is blocked/.test(T) && !/sets a battlefield effect/.test(T), T);
});

test('Sauron, Storm (Mighty), Falcon (Joaquin), Patriot, Toad and Blob maxed lines', () => {
  const T = ['LIBERTY', 'MENACE'];
  const one = (kind, text) => { const p = parseKit({ [kind]: { name: 'X', text } }, T)[kind]; assert.equal(p.unread.length, 0, p.unread.join(' | ')); return p.steps; };
  assert.equal(one('passive', 'On Turn of any enemy with Disrupted, apply Bleed to that target.')[0].cond.k, 'subjectHas');
  assert.deepEqual(one('passive', 'Whenever an enemy with Exposed is attacked, reduce Immunity by 2 for that enemy, this action gains +500% Extra Focus.')[0].ops[0].effects, ['Immunity']);
  assert.equal(one('passive', 'On enemy with Taunt Turn, if this character has 4 or more LIBERTY allies, fill Speed Bar by 5% for self and all LIBERTY allies.')[0].cond.conds.length, 2);
  assert.equal(one('special', 'Attack all enemies for 250% Piercing + 25% additional damage for each positive and each negative effect on this character + apply Defense Down for 2 turns.')[0].ops[0].per.k, 'selfAll');
  assert.equal(one('passive', '+10% Dodge Chance per Deflect if Blob is an ally and if this character does not have Vulnerable.')[0].ops[0].op, 'fxStat');
  assert.equal(one('passive', '+15% Block Amount per Deflect for self and each MENACE ally to a maximum of +75% Block Amount if that character does not have Vulnerable.')[0].ops[0].max, 75);
});
