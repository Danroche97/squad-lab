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
// REAL KITS: characters synced from the official API carry their ability
// text. kits.js translates it into actions (attacks, effects, heals, speed bar,
// assists, trait conditions) and those characters fight with their real moves,
// with energy costs from the API. Lines it can't read are skipped (and listed
// in the app). Characters without synced kits use a generic kit for their role.
// The battle log (real fights) remains the ground truth to check it against.
import { parseKit, isPositive, isClearablePos, SPECIAL_FX } from './kits.js';
// effects that last a number of turns (reapplying extends the duration; each of the owner's turns takes 1 off)
// what a counterattack or assist carries over from the Basic: effects only (no attacks, summons, assists or extra abilities)
const CA_OPS = new Set(['apply', 'clear', 'flip', 'flipFx', 'clearFx', 'tm', 'energy', 'heal', 'barrier', 'clearBarrier', 'steal', 'move', 'randFx']);
// effects that cancel each other when applied
const OPPOSITE_FX = { 'Offense Up': 'Offense Down', 'Offense Down': 'Offense Up', 'Defense Up': 'Defense Down', 'Defense Down': 'Defense Up', 'Minor Offense Up': 'Minor Offense Down', 'Minor Offense Down': 'Minor Offense Up', 'Minor Defense Up': 'Minor Defense Down', 'Minor Defense Down': 'Minor Defense Up', 'Speed Up': 'Slow', Slow: 'Speed Up' };
// Bleed per stack, as a share of the applier's Damage, by the level of the ability that applied it (community-measured)
// Loki's Mirror Images: "normal summon" health and damage multipliers by the level of the ability that summons them
// Ultron's minions (from community guides; the game picks one of the three types per summon)
const MINION_TYPES = ['Incinerator', 'Accelerator', 'Fabricator'], MINION_TEXT = {
  Incinerator: ['Attack primary target for 370% damage + clear 1 positive effect, excluding Taunt.', 'On Death, apply Counter to all Ultron allies.'],
  Accelerator: ['Attack primary target for 340% damage + reduce Speed Bar by 30%.', 'On Death, fill Speed Bar of all Ultron allies by 25%.'],
  Fabricator: ['Attack primary target for 340% damage.\nGenerate +1 Ability Energy for all Ultron allies.', 'On Death, apply Deathproof to all Ultron allies.'] };
const MINION_KIT = {}, minionKit = (t) => {
  if (MINION_KIT[t]) return MINION_KIT[t];
  const k = parseKit({ basic: { name: 'Attack', text: MINION_TEXT[t][0] }, passive: { name: 'Ultron ' + t, text: MINION_TEXT[t][1] } }, []);
  for (const a of ['basic', 'passive']) for (const st of k[a]?.steps || []) for (const o of st.ops) if (o.names?.length === 1 && o.names[0] === 'Ultron') { delete o.names; o.exact = 'ultron'; } /* Ultron himself, not the other minions */
  return (MINION_KIT[t] = k);
};
const MI_HP = [0, 1, 1.4, 1.8, 1.5, 1.5, 1.5, 1.5], MI_DMG = [0, 1, 1, 1, 2.2, 2.6, 3.0, 3.4];
const BLEED_LV = [0, 0.45, 0.65, 0.8, 1.0, 1.15, 1.35, 1.5];
const TIMED_FX = ['Offense Up', 'Defense Up', 'Speed Up', 'Offense Down', 'Defense Down', 'Slow', 'Taunt', 'Stealth', 'Ability Block', 'Heal Block', 'Disrupted', 'Immunity', 'Silence', 'Exposed', 'Trauma', 'Minor Defense Up', 'Minor Defense Down', 'Minor Offense Up', 'Minor Offense Down']; // Vulnerable is a stack count that never expires on its own

const RAND_POS = ['Offense Up', 'Defense Up', 'Speed Up', 'Regeneration', 'Deflect', 'Evade', 'Counter', 'Immunity'];
const RAND_NEG = ['Offense Down', 'Defense Down', 'Slow', 'Bleed', 'Blind', 'Heal Block', 'Ability Block', 'Vulnerable', 'Disrupted'];

export function rng32(seed) {
  let a = seed >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f.seed = seed >>> 0; return f; // the seed, so a stuck fight can be reported and replayed
}

export const ROLES = ['Brawler', 'Blaster', 'Protector', 'Support', 'Controller'];
const ROLE = {
  // arm: armor as a share of the Damage stat, used only when a character's real stats aren't synced
  Brawler: { hp: 1.1, atk: 1.1, spd: 100, arm: 0.55 },
  Blaster: { hp: 0.85, atk: 1.3, spd: 104, arm: 0.4 },
  Protector: { hp: 1.35, atk: 0.8, spd: 95, arm: 1.0 },
  Support: { hp: 0.95, atk: 0.85, spd: 110, arm: 0.6 },
  Controller: { hp: 0.9, atk: 1.0, spd: 107, arm: 0.55 },
};

// Simulation knobs. Exposed so they can be tuned (and later fitted to the battle log).
// the app checks this against its own version, to catch a half-finished update (new screen, old engine)
export const ENGINE_VERSION = 134;
export const SIM = {
  hpPerPower: 5,       // hp = power(k) × 5 × role  → ~5 equal-power basics to kill (MSF fights are short)
  ampPerAlly: 0.125,   // +12.5%·synergy damage per living synergy teammate
  assistChance: 0.5,   // chance = synergy × this, per teammate, per attack
  assistMult: 0.6,
  tmShare: 150,        // turn meter (of 1000) given to teammates × synergy on special/ult
  counterMult: 0.6, /* counters and assists: 60% of the Basic's damage */ crit: 0.25, critMult: 1.75, dodge: 0.12, blockAmt: 0.5, block: { Protector: 0.2, Brawler: 0.1 }, blockBase: 0.05, spread: 0, spdJitter: 0.2, startTM: 0, defUp: 0.3, offUp: 0.25, // startTM 0: everyone starts on an empty Speed Bar; unsynced (estimated) speeds still vary ±10%
  maxActions: 400,
  maxWork: 300000, // abilities, reactions and attacks in one fight; past this an ability is looping and the fight is stopped
  resistMin: 0.05, resistMax: 0.95, // Focus vs Resistance: chance to land = Focus ÷ Resistance, kept between these (exact curve unpublished)
  reviveHp: 0.3, /* Revive Once / revive chance with no % stated: 30% health */
  boardMax: 10, summonHp: 0.1, summonAtk: 0.7, // summons: 10% of the summoner's health and 70% of its damage (armor/focus/resistance follow), times the kit's "N% normal Health/Damage"
  // effects (MSF-like values) used by real kits
  fxOffUp: 0.5, fxDefUp: 0.5, fxOffDown: 0.5, fxDefDown: 0.5, fxSpeed: 0.5, fxBleed: 0.5, fxRegen: 0.1, fxDeflect: 0.5, fxVuln: 0.1, barrierCap: 0.3, /* Barrier tops out at 30% of the holder's Max Health */ // Speed Up/Slow ±50%; Bleed = 50% of the applier's Damage per stack (ignores armor; exact % unconfirmed); Regeneration = 10% of the applier's Max Health per stack; Vulnerable +10% damage taken
  kitPct: 300,         // a 300% attack hits as hard as a generic basic
  minDmg: 1,           // armor is subtracted per hit; a hit it swallows still does this much (flat damage)
  formReal: 0,         // no "form" roll for synced characters: MSF damage has no variance (spread 0 too)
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
// what each effect turns into when flipped (community flip tables); anything not listed can't be flipped.
// Safeguard stops buffs being cleared, flipped or stolen; Trauma does the same for debuffs.
const UNFLIP_FX = { 'Offense Down': 'Offense Up', 'Defense Down': 'Defense Up', 'Minor Defense Down': 'Minor Defense Up', Slow: 'Speed Up', Disrupted: 'Immunity', Bleed: 'Regeneration', 'Ability Block': 'Evade', Blind: 'Stealth', 'Heal Block': 'Deathproof', Stun: 'Counter' };
const FLIP_FX = { 'Offense Up': 'Offense Down', 'Defense Up': 'Defense Down', 'Minor Defense Up': 'Minor Defense Down', 'Speed Up': 'Slow', Immunity: 'Disrupted', Regeneration: 'Bleed', 'Minor Regeneration': 'Bleed', Counter: 'Bleed', Deathproof: 'Bleed', Deflect: 'Bleed', Evade: 'Bleed', Stealth: 'Bleed', Taunt: 'Bleed' };

let KNOWN = [];
/** Trait names the kit reader should recognise in conditions ("If an X ally..."). */
export function setKnownTraits(list) { KNOWN = [...new Set(list)].filter(Boolean); }
// summons and alternate forms downloaded by the sync: name → { name, traits, kit }
let EXTRA = new Map();
const nk = (s) => String(s || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]/g, '');
const nkFull = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
let EXTRA_BASE = new Map(); // "sentinelreinforcement" → [Gun, Sword]: the variants of one summon
export function setExtras(list) {
  EXTRA = new Map(); EXTRA_BASE = new Map();
  const rank = (x) => (x.status === 'summon' ? 0 : 1); // a summon beats its War / NPC namesake
  for (const x of [...(list || [])].sort((a, b) => rank(a) - rank(b))) if (x?.kit && Object.values(x.kit).some(a => String(a?.text || '').trim())) {
    if (!EXTRA.has(nkFull(x.name))) EXTRA.set(nkFull(x.name), x);
    EXTRA.set('id:' + x.id, x);
    if (x.status === 'summon') { const b = nk(x.name), v = EXTRA_BASE.get(b) || []; if (!v.some(y => nkFull(y.name) === nkFull(x.name))) v.push(x); EXTRA_BASE.set(b, v); }
  }
}
const extraPk = (x) => { if (!x) return null; if (x._pk === undefined) x._pk = parseKit(x.kit, KNOWN.length ? KNOWN : (x.traits || [])); return x._pk; };
// exact name ("Inner Demon (Dragon)"), else one of that summon's variants at random ("a random Sentinel Reinforcement")
const extraFor = (name, rnd) => { const x = EXTRA.get(nkFull(name)); if (x) return x; const v = EXTRA_BASE.get(nk(name)); return v?.length ? v[rnd ? (rnd() * v.length) | 0 : 0] : null; };
// "Thanos" → his Empowered form, if the sync has one
const formOf = (name, form, id) => { const b = nk(name); for (const x of EXTRA.values()) { const n = String(x.name || '').toLowerCase() + ' ' + String(x.id || '').toLowerCase(); if (n.includes(form) && nk(x.name).replace(form, '') === b) return x; } for (const x of EXTRA.values()) { const n = (String(x.name) + ' ' + String(x.id)).toLowerCase(); if (n.includes(form) && nk(x.name).includes(b) && !/endgame/.test(n)) return x; }
  return null; };
function empKitOf(c) {
  if (!c.empKit) return null;
  if (c._pek === undefined) c._pek = parseKit(c.empKit, KNOWN.length ? KNOWN : (c.traits || []));
  return c._pek;
}
function kitOf(c) {
  if (!c.kit) return null;
  if (c._pk === undefined) c._pk = parseKit(c.kit, KNOWN.length ? KNOWN : (c.traits || []));
  return c._pk && c._pk.basic && c._pk.basic.steps.length ? c._pk : null;
}

// Real stats from the roster sync (Health, Damage, Armor, ...) put everyone on the game's scale. Characters
// without them are estimated from power, scaled to match the synced ones (fitStats), else to the old scale.
let FIT = null;
const med = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
export const realStats = (c) => c?.stats && c.stats.health > 0 && c.stats.damage > 0 ? c.stats : null;
export function fitStats(chars) {
  const rs = chars.filter(c => realStats(c) && c.strength > 0);
  if (!rs.length) { FIT = null; return null; }
  const R = (c) => ROLE[c.role] || ROLE.Brawler, p = (c) => c.strength / 1000;
  const arm = {}; for (const k of Object.keys(ROLE)) arm[k] = med(rs.filter(c => c.role === k && c.stats.armor > 0).map(c => c.stats.armor / c.stats.damage));
  FIT = { kH: med(rs.map(c => c.stats.health / (p(c) * R(c).hp))), kD: med(rs.map(c => c.stats.damage / (p(c) * R(c).atk))),
    kS: med(rs.filter(c => c.stats.speed > 0).map(c => c.stats.speed / R(c).spd)) || 1, arm, n: rs.length };
  return FIT;
}
// a unit's "atk" is what a 300% (kitPct) attack does before armor: Damage stat × 3
function mkUnit(c, side, rnd, scale = 1) {
  const role = ROLE[c.role] ? c.role : 'Brawler', r = ROLE[role];
  const p = (c.strength * scale) / 1000, st = realStats(c);
  const form = Math.exp((st ? SIM.formReal : SIM.form) * gauss(rnd));
  let maxHp, dmg, armor, spd, crit = SIM.crit, critMult = SIM.critMult, dodge = SIM.dodge, block = SIM.block[role] ?? SIM.blockBase, blockAmt = SIM.blockAmt, acc = 0, dmgRed = 0;
  if (st) {
    maxHp = st.health * scale; dmg = st.damage * scale; armor = (st.armor || 0) * scale; spd = st.speed > 0 ? st.speed : r.spd; // synced speed is exact
    if (st.critChance != null) crit = st.critChance / 100;
    if (st.critDamageBonus > 0) { const v = st.critDamageBonus / 100; critMult = v >= 1 ? v : 1 + v; }
    if (st.dodgeChance != null) dodge = st.dodgeChance / 100;
    if (st.blockChance != null) block = st.blockChance / 100;
    if (st.blockAmount > 0) blockAmt = st.blockAmount / 100;
    acc = (st.accuracy || 0) / 100; dmgRed = Math.min(0.9, (st.damageReduction || 0) / 100);
  } else {
    maxHp = p * r.hp * (FIT ? FIT.kH : SIM.hpPerPower); dmg = p * r.atk * (FIT ? FIT.kD : 1 / 3);
    armor = dmg * (FIT?.arm[role] ?? r.arm); spd = r.spd * (FIT ? FIT.kS : 1) * (1 - SIM.spdJitter / 2 + SIM.spdJitter * rnd());
  }
  maxHp = Math.max(1, maxHp);
  return { id: c.id, name: c.name, side, role, maxHp, hp: maxHp, atk: dmg * SIM.kitPct / 100 * form, armor, real: !!st, acc, dmgRed,
    spd, tm: rnd() * SIM.startTM, cdS: 0, cdU: 2, defUp: 0, offUp: 0, taunt: 0, alive: true, syn: [],
    traits: new Set(c.traits || []), kit: kitOf(c), empKit: empKitOf(c), fx: new Map(), barrier: 0, crit, critMult, dodge, counterChance: 0,
    abil: c.abil || null, // ability levels (Bleed scales with the level of the ability that applied it)
    iso: c.isoClass?.cls ? { cls: c.isoClass.cls, s: Math.min(15, (c.isoClass.tier || 0) * 5 + (c.isoClass.lvl || 0)) } : null, // ISO-8 class: s = Green 1-5, Blue 6-10, Purple 11-15
    block, blockAmt, en: { special: 0, ultimate: 0 }, focus: st?.focus > 0 ? st.focus * scale : 0, resist: st?.resist > 0 ? st.resist * scale : 0 };
}
const has = (u, e) => (u.fx.get(e) || 0) > 0;
const take = (u, e) => { const v = u.fx.get(e) || 0; if (v <= 1) u.fx.delete(e); else u.fx.set(e, v - 1); };

// Reaction matchers, shared by every fight (built once, not per fight).
const anyTr = (x, trs) => !trs || !trs.length || trs.some(t => x.traits.has(t));
// every trait named ("LEGENDARY VILLAIN": both), whatever the spelling variant
const allTr = (x, trs) => { const g = new Map(); for (const t of trs || []) { const k = t.toLowerCase().replace(/[^a-z0-9]/g, ''); (g.get(k) || g.set(k, []).get(k)).push(t); } return [...g.values()].every(v => v.some(t => x.traits.has(t))); };
const trOk = (x, c) => c.allTraits ? allTr(x, c.traits) : anyTr(x, c.traits);
const MATCH = {
  attacked: (u, e) => e.subject === u,
  allyAttacked: (u, e, ev) => (e.subject !== u || ev.self) && e.subject.side === u.side && (!ev.has || (ev.has === 'barrier' ? e.subject.barrier > 0 : has(e.subject, ev.has))),
  below: (u, e, ev) => e.subject === u && (ev.pcts || [ev.pct]).some(p => e.from > p / 100 && e.to <= p / 100),
  hit: (u, e, ev) => e.subject === u || (ev.ally && e.subject.side === u.side && anyTr(e.subject, ev.traits)),
  cleansed: (u, e) => e.subject === u,
  enemyCrit: (u, e) => e.subject.side !== u.side,
  enemyAttacked: (u, e, ev) => e.subject.side !== u.side && (!ev.effect || has(e.subject, ev.effect)) && (!ev.anyNeg || [...e.subject.fx.keys()].some(x => !isPositive(x))),
  allyGained: (u, e, ev) => e.subject.side === u.side && (e.subject !== u || ev.self) && (ev.any ? isPositive(e.effect) : e.effect === ev.effect),
  allyBelow: (u, e, ev) => e.subject.side === u.side && (e.subject !== u || ev.self) && (ev.pcts || [ev.pct]).some(p => e.from > p / 100 && e.to <= p / 100),
  allyTurnEnd: (u, e) => e.subject.side === u.side,
  barrierHit: (u, e) => e.subject.side === u.side,
  selfDodge: (u, e) => e.subject === u,
  revived: (u, e, ev) => ev.ally ? e.subject.side === u.side && e.subject !== u && anyTr(e.subject, ev.traits) : e.subject === u,
  energized: (u, e, ev) => e.subject.side === u.side && (e.subject === u ? !!ev.self : !ev.only && anyTr(e.subject, ev.traits)),
  enemyBelow: (u, e, ev) => (e.subject.side !== u.side || (ev.self && e.subject === u)) && e.from > ev.pct / 100 && e.to <= ev.pct / 100,
  enemyDeath: (u, e, ev) => e.subject.side !== u.side && (!ev.nonSummoned || !e.subject.summoned),
  ownTurnEnd: (u, e) => e.subject === u,
  gained: (u, e, ev) => e.subject === u && (ev.any ? isPositive(e.effect) : e.effect === ev.effect) && (!ev.atMax || (u.fx.get(ev.effect) || 0) >= 5),
  bleedHit: (u, e) => e.subject.side !== u.side,
  enemyMiss: (u, e) => e.subject.side !== u.side,
  enemyDodge: (u, e, ev) => e.subject.side !== u.side && (!ev.own || e.source === u),
  allyDodge: (u, e, ev) => e.subject.side === u.side && (e.subject !== u || ev.self),
  selfBlock: (u, e) => e.subject === u,
  selfLost: (u, e, ev) => e.subject === u && ev.effects.includes(e.effect) && (!ev.all || e.all),
  enemySummon: (u, e) => e.subject.side !== u.side,
  allyArrive: (u, e, ev) => e.subject.side === u.side && (e.subject !== u || ev.self),
  allyWhiff: (u, e, ev) => e.subject.side === u.side && (e.subject !== u || ev.self) && (!ev.only || e.subject === u),
  allyBlock: (u, e, ev) => e.subject.side === u.side && (e.subject !== u || ev.self),
  enemyBlock: (u, e, ev) => e.subject.side !== u.side && (!ev.own || e.source === u),
  anyDeath: () => true,
  enemyTurnEnd: (u, e) => e.subject.side !== u.side,
  anyTurn: () => true,
  enemyDebuffed: (u, e, ev) => e.subject.side !== u.side && (!ev.effect || ev.effect === e.effect),
  enemyBuffed: (u, e, ev) => e.subject.side !== u.side && (ev.effect ? ev.effect === e.effect : isPositive(e.effect)) && (!ev.holderHas || has(e.subject, ev.holderHas)),
  allyBasic: (u, e, ev) => (e.subject !== u || ev.self) && e.subject.side === u.side,
  allyAbility: (u, e, ev) => (e.subject !== u || ev.self) && (!ev.only || e.subject === u) && e.subject.side === u.side && ev.abs.includes(e.ab),
  enemyRevived: (u, e) => e.subject.side !== u.side,
  enemyUlt: (u, e) => e.subject.side !== u.side,
  counterAssist: (u, e) => e.subject === u,
  kill: (u, e) => e.subject === u,
  death: (u, e) => e.subject === u,
  allyDeath: (u, e, ev) => (e.subject !== u || ev.self) && e.subject.side === u.side && (!ev.nonSummoned || !e.subject.summoned),
  crit: (u, e, ev) => e.subject === u ? (ev.self || !ev.traits?.length) : e.subject.side === u.side && !!ev.traits?.length,
  allyTurn: (u, e, ev) => (e.subject !== u || ev.self) && e.subject.side === u.side,
  enemyTurn: (u, e) => e.subject.side !== u.side,
  turnEnd: () => true,
  debuffed: (u, e) => e.subject.side === u.side,
};
const TRAIT_EV = new Set(['allyTurnEnd', 'allyGained', 'allyDodge', 'allyBlock', 'allyArrive', 'allyWhiff', 'allyAttacked', 'allyDeath', 'crit', 'allyTurn', 'enemyTurn', 'debuffed', 'allyBelow', 'allyBasic', 'allyAbility']);
// reaction types that listen to a more general event
const EVOF = { enemyRevived: 'revived', allyDeath: 'death', allyAttacked: 'attacked', allyTurnEnd: 'turnEnd', selfDodge: 'dodged', enemyCrit: 'crit', enemyAttacked: 'attacked', allyGained: 'gained', allyDodge: 'dodged', anyDeath: 'death', enemyTurnEnd: 'turnEnd', anyTurn: 'allyTurn', enemyDebuffed: 'debuffed', enemyBuffed: 'gained', enemyDodge: 'dodged', enemyUlt: 'ultUsed', allyBelow: 'below', enemyBelow: 'below', enemyDeath: 'death', ownTurnEnd: 'turnEnd', enemyMiss: 'missed', selfBlock: 'blocked', allyBlock: 'blocked', enemyBlock: 'blocked', selfLost: 'lost', enemySummon: 'summonedBy', allyArrive: 'arrived', allyWhiff: 'whiffed' };

/**
 * One fight. A and B are arrays of { id, name, strength, role }.
 * Returns { winner: 0 (A) | 1 (B), actions }.
 */
// the lineups of the fight in progress, so a crash can be reported with who was fighting
export const lastFight = { A: null, B: null };
/** Diagnostics: called with each fight's two teams and luck seed before it runs (the stuck-draft replay uses it). */
let fightHook = null;
export function setFightHook(f) { fightHook = f; }
/** Fights stopped because an ability looped: the latest few, and how many in all. */
export const runaways = [];
export function fight(A, B, rnd, syn, opts = {}) {
  if (fightHook) fightHook(A, B, rnd.seed);
  lastFight.A = A; lastFight.B = B; let turnWork = 0, work = 0, hot = null;
  // a looping ability: count the work, and near the limit note who is doing it, so the report can name the move
  const spend = (who, what) => { if (++work < SIM.maxWork * 0.95) return; hot = hot || new Map(); const k = `${who?.name || '?'}: ${what}`; hot.set(k, (hot.get(k) || 0) + 1); if (work > SIM.maxWork) throw { runaway: true }; };
  // optional play-by-play for one fight (opts.log = []); off in the background sim
  const L = opts.log || null; let lv = 0;
  const nm = (x) => x ? `\u0001${x.side}${x.name}\u0002` : '?';
  const pc = (x) => Math.max(0, Math.round(100 * x.hp / x.maxHp)) + '%';
  const big = (d) => Math.round(d).toLocaleString();
  const lg = (k, t, s, x) => { L.push({ k, lv, t, s, ...x }); };
  const fxStr = (x) => [...x.fx].map(([e, c]) => c > 1 ? `${e} ×${c}` : e).join(', ');
  const units = [...A.map(c => mkUnit(c, 0, rnd, opts.scaleA || 1)), ...B.map(c => mkUnit(c, 1, rnd, opts.scaleB || 1))];
  for (const u of units) for (const v of units) {
    if (u !== v && u.side === v.side) { const s = syn.get(pairKey(u.id, v.id)); if (s) u.syn.push({ ally: v, s }); }
  }
  // living units per side, rebuilt only after someone dies or revives (ver changes)
  let ver = 0; const aliveC = [null, null], aliveV = [-1, -1];
  const alive = (side) => { if (aliveV[side] !== ver) { aliveC[side] = units.filter(u => u.alive && u.side === side); aliveV[side] = ver; } return aliveC[side]; };
  const amp = (u) => { let a = 1; for (const { ally, s } of u.syn) if (ally.alive) a += SIM.ampPerAlly * s; return a; };
  // mod: { critAdd, dmgAdd, alwaysCrit, ignoreDefUp, vs:[{effects,critAdd,dmgAdd}], hp:{pct,of} } from the ability text
  let lastDmg = 0, lastLanded = false, lastCountered = false, fieldRun = 0, stepSt = null, useGave = null, fxSrc = null; const auras = [], fxStats = [], teamBlock = [], denies = [], missAuras = [], noCounter = [], blockSubs = [], fields = [[], []]; // fxSrc: whose ability is applying effects right now
  const auraHp = (a) => !a.hp || (a.hp.dir === 'above' ? a.owner.hp / a.owner.maxHp > a.hp.pct / 100 : a.owner.hp / a.owner.maxHp <= a.hp.pct / 100);
  // conditional Armor / Focus / Resistance bonuses ("While Charged, gain +400% Armor"): the share to add for character x
  const statAura = (x, key) => { let add = 0;
    for (const a of auras) {
      if (a.who !== 'allies' || !a.owner.alive || a.owner.side !== x.side || !a.stats?.some(st => st.key === key)) continue;
      if ((x !== a.owner && (a.selfOnly || !anyTr(x, a.traits))) || (a.effect && !has(x, a.effect)) || !auraHp(a)) continue;
      if (a.enemyHas && (a.enemyMin ? alive(1 - x.side).filter(f => has(f, a.enemyHas)).length < a.enemyMin : !alive(1 - x.side).some(f => has(f, a.enemyHas)))) continue;
      const k = a.perOwner ? Math.floor((a.owner.fx.get(a.perOwner.effect) || 0) / a.perOwner.div) : 1;
      for (const st of a.stats) if (st.key === key) add += st.pct / 100 * k;
    }
    return add; };
  // a character at 0 health: Deathproof (stays on 1), Revive Once, own revive, revive chance, or defeated. Used by hits and by Bleed
  // dying and coming back wipes every buff and debuff; counters like Charged stay (energy and Speed Bar are untouched)
  const wipeOnRevive = (t) => { for (const e of [...t.fx.keys()]) if (!SPECIAL_FX.has(e) || TIMED_FX.includes(e)) t.fx.delete(e); t.fx.delete('Revive Once'); };
  const fall = (t, u, noRevive = false) => {
      if (has(t, 'Deathproof')) { take(t, 'Deathproof'); t.hp = 1; L && lg('revive', `${nm(t)} survives on 1 health (Deathproof)`, t.side); }
      else if (!noRevive && has(t, 'Revive Once')) { take(t, 'Revive Once'); t.hp = t.maxHp * Math.min(1, (t.reviveAt || SIM.reviveHp) + (t.reviveBonus ? t.reviveBonus.pct / 100 * (t.fx.get(t.reviveBonus.effect) || 0) : 0)); wipeOnRevive(t); L && lg('revive', `${nm(t)} falls and comes back (Revive Once) at ${pc(t)}${t.fx.size ? ', keeping ' + fxStr(t) : ''}`, t.side); on.revived && emit('revived', { subject: t }); on.arrived && emit('arrived', { subject: t }); }
      else if (!noRevive && t.reviveIf && condOK(t.reviveIf.cond, t, null)) { L && lg('revive', `${nm(t)} falls and revives (own ability)`, t.side); t.hp = t.maxHp * Math.min(1, (t.reviveIf.pct + (t.reviveIf.per ? t.reviveIf.per.pct * perN(t.reviveIf.per, t, null) : 0)) / 100); if (t.reviveIf.lose) { const v = (t.fx.get(t.reviveIf.lose.effect) || 0) - t.reviveIf.lose.n; if (v > 0) t.fx.set(t.reviveIf.lose.effect, v); else t.fx.delete(t.reviveIf.lose.effect); } wipeOnRevive(t); on.revived && emit('revived', { subject: t }); on.arrived && emit('arrived', { subject: t }); }
      else if (!noRevive && t.reviveChance && rnd() < t.reviveChance) { L && lg('revive', `${nm(t)} falls and revives (revive chance)`, t.side); t.hp = t.maxHp * Math.min(1, (t.reviveAt || SIM.reviveHp) + (t.reviveBonus ? t.reviveBonus.pct / 100 * (t.fx.get(t.reviveBonus.effect) || 0) : 0)); wipeOnRevive(t); on.revived && emit('revived', { subject: t }); on.arrived && emit('arrived', { subject: t }); }
      else { t.hp = 0; t.alive = false; ver++; L && lg('death', `${nm(t)} is defeated`, t.side); on.death && emit('death', { subject: t, source: u || t }); u && on.kill && emit('kill', { subject: u, victim: t }); }
  };
  // "+N% X per Deflect" (Toad, Blob): counts that character's own stacks, off while it has the named effect
  const fxStatOf = (t, key) => { let v = 0; for (const a of fxStats) if (a.key === key && a.owner.alive && a.owner.side === t.side && (a.owner === t || (a.traits?.length && anyTr(t, a.traits))) && !(a.lacks && has(t, a.lacks))) v += Math.min(a.max ?? 1e9, a.pct * (t.fx.get(a.effect) || 0)) / 100; return v; };
  const hit = (u, t, mult, pierce = false, canCounter = true, sure = false, mod = null) => {
    lastDmg = 0; lastLanded = false; lastCountered = false;
    if (++turnWork > 5000) { hot = hot || new Map([[`${u.name}: attack`, 5000]]); throw { runaway: true }; } spend(u, 'attack');
    if (!t.alive || (!u.alive && !fieldRun)) return false;
    if (has(u, 'Blind')) { take(u, 'Blind'); L && lg('miss', `${nm(u)} is Blinded and misses ${nm(t)}`, u.side); if (depth === 0) on.whiffed && emit('whiffed', { subject: u, source: t }); return false; }
    if (!sure && has(t, 'Evade') && !has(t, 'Stun')) { take(t, 'Evade'); L && lg('miss', `${nm(t)} Evades ${nm(u)}'s attack`, u.side); if (depth === 0) on.whiffed && emit('whiffed', { subject: u, source: t }); return false; }
    if (!sure && missAuras.length) for (const a of missAuras) if (a.owner.alive && a.owner.side !== u.side && has(a.owner, a.ownerHas)) { L && lg('miss', `${nm(u)} misses ${nm(t)} (${nm(a.owner)}'s ${a.ownerHas})`, u.side); on.missed && emit('missed', { subject: u, source: a.owner }); if (depth === 0) on.whiffed && emit('whiffed', { subject: u, source: t }); return false; }
    let dodge = t.dodge - (u.acc || 0);
    for (const a of auras) if (a.owner === t && a.selfOnly && auraHp(a) && (!a.effect || has(t, a.effect))) for (const st of a.stats) if (st.key === 'dodge') dodge += st.pct / 100;
    dodge += fxStatOf(t, 'dodge');
    if (!sure && !has(t, 'Stun') && rnd() < dodge) { L && lg('miss', `${nm(t)} dodges ${nm(u)}`, u.side); if (depth === 0) { on.dodged && emit('dodged', { subject: t, source: u }); on.whiffed && emit('whiffed', { subject: u, source: t }); } return false; }
    lastLanded = true;
    // block: the hit lands but for less, and a blocked hit cannot crit
    let block = t.block;
    if (block && blockSubs.length) for (const a of blockSubs) if (a.owner.alive && a.owner.side !== t.side && a.ownerHasAny.some(e => has(a.owner, e))) block -= a.blockSub;
    if (block && t.blockAura) for (const a of auras) if (a.owner === t && a.selfOnly && auraHp(a) && (!a.effect || has(t, a.effect))) for (const st of a.stats) if (st.key === 'block') block += st.pct / 100;
    let blockAmt = t.blockAmt + fxStatOf(t, 'blockAmt'); // team-wide Block auras ("while this character has Charged, all allies gain +100% Block Chance")
    for (const a of teamBlock) if (a.owner.alive && a.owner.side === t.side && (a.owner === t || anyTr(t, a.traits)) && has(a.owner, a.ownerHas) && auraHp(a)) for (const st of a.stats || []) { if (st.key === 'block') block += st.pct / 100; else if (st.key === 'blockAmt') blockAmt += st.pct / 100; }
    const deflect = has(t, 'Deflect'); if (deflect) take(t, 'Deflect');
    const blocked = deflect || (!mod?.unblockable && !has(t, 'Stun') && block > 0 && rnd() < block);
    let critAdd = mod?.critAdd || 0, dmgAdd = mod?.dmgAdd || 0;
    if (mod?.vs) for (const v of mod.vs) if (v.effects.some(e => has(t, e))) { critAdd += v.critAdd || 0; dmgAdd += v.dmgAdd || 0; }
    if (mod?.low) for (const v of mod.low) if (t.hp / t.maxHp < v.pct / 100) dmgAdd += v.add;
    if (mod?.vsT) for (const v of mod.vsT) if (anyTr(t, v.traits)) dmgAdd += v.add;
    if (u.vsTr) for (const v of u.vsTr) if (v.traits.some(x => t.traits.has(x))) dmgAdd += v.add;
    let critDmg = 0, drainF = 0, ignDU = false;
    for (const a of auras) {
      if (!a.owner.alive) continue;
      if (a.takeMore) { if (a.owner.side === u.side && has(t, a.takeMore.effect)) dmgAdd += a.takeMore.pct / 100 * Math.min(3, t.fx.get(a.takeMore.effect)); continue; }
      if (a.who === 'allies') {
        if (a.owner.side !== u.side || (u !== a.owner && (a.selfOnly || !anyTr(u, a.traits))) || (a.effect && !has(u, a.effect))) continue;
        if (a.enemyHas && (a.enemyMin ? alive(1 - u.side).filter(f => has(f, a.enemyHas)).length < a.enemyMin : !alive(1 - u.side).some(f => has(f, a.enemyHas)))) continue;
        if (!auraHp(a)) continue;
        if (a.ignoreDefUp) ignDU = true;
        const k = a.perOwner ? Math.floor((a.owner.fx.get(a.perOwner.effect) || 0) / a.perOwner.div) : 1; if (!k) continue;
        for (const st of a.stats) { const p = st.pct / 100 * k; if (st.key === 'crit') critAdd += p; else if (st.key === 'critDmg') critDmg += p; else if (st.key === 'damage') dmgAdd += p; else if (st.stat === 'drain') drainF += p; }
      } else if (a.dmgSub) { if (a.owner.side !== u.side && (!a.whenHas || has(u, a.whenHas))) dmgAdd -= a.dmgSub; }
      else if (a.noCounter) continue;
      else if (a.critSub && a.owner.side !== u.side && (!a.etraits || anyTr(u, a.etraits)) && (!a.ownerHas || has(a.owner, a.ownerHas)) && (!a.ownerLacks || !has(a.owner, a.ownerLacks)) && !(a.untilTurn && a.owner.turns)) critAdd -= a.critSub;
    }
    if (u.perStats) for (const ps of u.perStats) { const k = perN(ps.per, u, t) * ps.pct / 100; if (ps.key === 'damage') dmgAdd += k; else if (ps.key === 'crit chance') critAdd += k; else drainF += k; }
    const flat = mod?.hp ? (mod.hp.of === 'self' ? u.maxHp : t.maxHp) * mod.hp.pct / 100 : 0;
    // MSF damage (community-measured): crit, block and Offense Up/Down scale both the damage and the piercing part;
    // armor is reduced ("shredded") by the piercing damage, piercing itself ignores armor; Defense Up/Down apply last.
    // Up and Down of the same kind cancel out (+50% and −50% are added, not multiplied).
    const crit = !blocked && (!!mod?.alwaysCrit || rnd() < u.crit + critAdd);
    const O = 1 + (has(u, 'Offense Up') ? SIM.fxOffUp : 0) - (has(u, 'Offense Down') ? SIM.fxOffDown : 0) + (has(u, 'Minor Offense Up') ? SIM.fxOffUp / 2 : 0) - (has(u, 'Minor Offense Down') ? SIM.fxOffDown / 2 : 0) + (u.offUp ? SIM.offUp : 0);
    const F = u.atk * (u.kit ? 1 : amp(u)) * Math.max(0.1, 1 + dmgAdd) * (1 - SIM.spread / 2 + SIM.spread * rnd()) * (crit ? u.critMult + critDmg : 1) * (blocked ? Math.max(0, 1 - Math.min(0.9, blockAmt)) : 1) * Math.max(0, O);
    const pM = pierce === true ? mult : typeof pierce === 'number' ? pierce : 0, dM = pierce === true ? 0 : mult;
    const N = F * dM, P = F * pM, arm = (t.armor || 0) * Math.max(0, 1 + statAura(t, 'armor'));
    let d = (N > 0 ? Math.max(N - Math.max(arm - P, 0), Math.min(N, SIM.minDmg)) : 0) + P + flat;
    const D = 1 + (has(t, 'Defense Down') ? SIM.fxDefDown : 0) - (has(t, 'Defense Up') && !mod?.ignoreDefUp && !ignDU ? SIM.fxDefUp : 0) + (has(t, 'Minor Defense Down') ? SIM.fxDefDown / 2 : 0) - (has(t, 'Minor Defense Up') ? SIM.fxDefUp / 2 : 0) - (t.defUp ? SIM.defUp : 0) + (has(t, 'Vulnerable') ? SIM.fxVuln : 0);
    d *= Math.max(0, D) * (1 - (t.dmgRed || 0));
    const bar0 = t.barrier;
    if (t.barrier > 0) { const a = Math.min(t.barrier, d); t.barrier -= a; d -= a; if (a > 0 && depth === 0) on.barrierHit && emit('barrierHit', { subject: t, source: u }); }
    const before = t.hp / t.maxHp;
    t.hp -= d; lastDmg = d;
    if (isoAct && isoAct.u === u && depth === 0) { isoAct.hit.add(t); if (crit) isoAct.crits.add(t); }
    L && lg('hit', `${nm(u)} hits ${nm(t)} for ${big(d)}${pM && dM ? ' (split piercing)' : pM ? ' (piercing)' : ''}${crit ? ' (crit)' : ''}${blocked ? (deflect ? ' (Deflect: blocked)' : ' (blocked)') : ''}${bar0 > t.barrier ? `, barrier soaks ${big(bar0 - t.barrier)}` : ''} → ${pc(t)}`, u.side);
    if (drainF > 0 && !has(u, 'Heal Block')) u.hp = Math.min(u.maxHp, u.hp + d * drainF);
    if (t.hp <= 0) {
      fall(t, u, !!mod?.noRevive);
    }
    if (t.alive) on.below && emit('below', { subject: t, source: u, from: before, to: t.hp / t.maxHp });
    if (depth === 0) { if (blocked) on.blocked && emit('blocked', { subject: t, source: u }); on.attacked && emit('attacked', { subject: t, source: u }); if (crit) on.crit && emit('crit', { subject: u }); on.hit && emit('hit', { subject: u, source: t }); }
    if (canCounter && t.alive && !(noCounter.length && noCounter.some(a => a.owner.alive && a.owner.side !== t.side && (!a.ownerHasAny || a.ownerHasAny.some(e => has(a.owner, e))) && (!a.etraits || anyTr(t, a.etraits)) && (!a.tHas || has(t, a.tHas))))) {
      if (has(t, 'Stun')) { /* stunned: no counterattack */ }
      else if (has(t, 'Counter')) { take(t, 'Counter'); lastCountered = true; basic(t, u, false, 'counterattacks (Counter)', SIM.counterMult); }
      else if (t.counterChance && rnd() < t.counterChance) { lastCountered = true; basic(t, u, false, 'counterattacks', SIM.counterMult); }
    }
    return crit;
  };
  // ISO-8 classes: their stat bonuses are already in the synced stats; these are the triggered parts
  let isoAct = null; // { u, primary, hit, crits, assisted } while u uses an active ability
  const isoS = (u) => u.iso?.s || 0;
  const isoAdd = (t, e, n) => { if (!t.alive) return; const f = fxSrc; fxSrc = null; addFx(t, e, n); fxSrc = f; }; // ISO-8 effects skip the Focus vs Resistance roll
  const isoBarrier = (t, amt) => { t.barrier = Math.min(Math.max(t.barrier, t.maxHp * SIM.barrierCap), t.barrier + amt); };
  // Skirmisher (its primary hit, assists, counters): a target already Vulnerable loses 1 positive effect (Green 3), 2 (Green 5), or has 2 flipped (Blue 3+); then +1 Vulnerable (2 from Blue 3)
  const isoSkirm = (u, t) => {
    const s = isoS(u); if (!t.alive) return;
    if (has(t, 'Vulnerable') && s >= 3 && !has(t, 'Safeguard')) {
      let k = s >= 5 ? 2 : 1; const flip = s >= 8;
      for (const e of [...t.fx.keys()]) { if (k <= 0) break; if (!isClearablePos(e) || (flip && !FLIP_FX[e])) continue; const c = t.fx.get(e); t.fx.delete(e); k--;
        L && lg('fx', `${nm(u)}'s ISO-8 ${flip ? 'flips' : 'clears'} ${nm(t)}'s ${e}`, u.side); if (flip) isoAdd(t, FLIP_FX[e], c); }
    }
    isoAdd(t, 'Vulnerable', s >= 8 ? 2 : 1);
  };
  // Striker: after its turn's attacks and assists, a Vulnerable primary target takes an ISO bonus attack (its counter/assist hit: 50% at Green 1 up to 100% at Green 5)
  // and loses 1 Vulnerable; with 2+ Vulnerable from Blue 3 it first takes 5/10/15/20% of the Striker's Max Health ignoring armor and barrier (Blue 5+: half of it heals the Striker)
  const isoStrike = (u, t) => {
    const s = isoS(u); if (!t?.alive || !has(t, 'Vulnerable') || !u.alive) return;
    if (t.fx.get('Vulnerable') >= 2 && s >= 8) {
      const p = s >= 13 ? 0.2 : s >= 10 ? 0.15 : s >= 9 ? 0.1 : 0.05, d = u.maxHp * p; t.hp -= d;
      L && lg('hit', `${nm(u)}'s ISO-8 hits ${nm(t)} for ${big(d)} (${Math.round(p * 100)}% of Max Health, ignores armor and barrier) → ${pc(t)}`, u.side);
      if (s >= 10 && !has(u, 'Heal Block')) u.hp = Math.min(u.maxHp, u.hp + d / 2);
      if (t.hp <= 0) { fall(t, u); if (!t.alive) return; }
    }
    take(t, 'Vulnerable');
    basic(u, t, true, 'makes an ISO-8 bonus attack on', SIM.counterMult * (s >= 5 ? 1 : 0.5 + 0.125 * (s - 1)));
  };
  // a character's basic attack (used for counters and assists)
  // counterattacks hit for about 60% of the basic attack (community-measured); assists hit in full
  const basic = (u, t, canCounter = true, why = null, scale = 1) => {
    if (L) { lg('act', `${nm(u)} ${why || 'attacks'} ${nm(t)}`, u.side); lv++; }
    const b = u.kit?.basic.steps.flatMap(st => st.cond ? [] : st.ops).find(o => o.op === 'attack');
    let mod = null, rep = 1, flipN = 0;
    if (u.caBonus) for (const c of u.caBonus) if (!c.cond || condOK(c.cond, u, t)) { if (c.dmgAdd) (mod || (mod = { critAdd: 0, dmgAdd: 0 })).dmgAdd += c.dmgAdd; flipN += c.flip || 0; if (c.repeat) rep = 2; }
    for (let i = 0; i < rep && t.alive; i++) hit(u, t, (b ? (b.pct / SIM.kitPct) * (b.hits || 1) : 1) * scale, b?.pp ? b.pp / SIM.kitPct * (b.hits || 1) * scale : b?.pierce, canCounter, false, mod);
    // counters and assists also carry the Basic's own effects (Bleed, Defense Down, buff clears...), not its extra attacks
    if (why && u.kit?.basic && t.alive) {
      const ab = u.caAb || (u.caAb = { ...u.kit.basic, steps: u.kit.basic.steps.filter(x => x.when === 'use').map(x => ({ ...x, ops: x.ops.filter(o => CA_OPS.has(o.op)) })).filter(x => x.ops.length) });
      if (ab.steps.length && depth < 3) { depth++; try { runSteps(u, ab, 'use', t); } finally { depth--; } }
    }
    if (why && u.iso?.cls === 'skirmisher' && !/ISO-8/.test(why)) isoSkirm(u, t);
    if (why && isoAct && /assists/.test(why)) isoAct.assisted = true;
    if (flipN && t.alive && !has(t, 'Safeguard')) { fxSrc = u; let k = flipN; for (const e of [...t.fx.keys()]) { if (k <= 0) break; if (!isClearablePos(e) || !FLIP_FX[e]) continue; const c = t.fx.get(e); t.fx.delete(e); const f = FLIP_FX[e]; if (f) addFx(t, f, c); k--; } }
    if (L) lv--;
    on.counterAssist && emit('counterAssist', { subject: u, source: t });
  };
  const pickTarget = (u, foes) => {
    if (!foes.length) return null;
    // game AI: must hit a Taunter if there is one; Stealth hides a character while a visible ally is left (Exposed cancels it); otherwise fully random
    const seen = foes.filter(f => !has(f, 'Stealth') || has(f, 'Taunt') || has(f, 'Exposed')); if (seen.length) foes = seen;
    const taunters = foes.filter(f => f.taunt > 0 || has(f, 'Taunt'));
    if (taunters.length) return taunters[(rnd() * taunters.length) | 0];
    return foes[(rnd() * foes.length) | 0];
  };
  const assists = (u, t) => {
    for (const { ally, s } of u.syn) if (ally.alive && t.alive && rnd() < s * SIM.assistChance) { L && lg('act', `${nm(ally)} assists against ${nm(t)}`, ally.side); hit(ally, t, SIM.assistMult); }
  };
  const shareTM = (u) => { for (const { ally, s } of u.syn) if (ally.alive) ally.tm += SIM.tmShare * s; };

  const sideOf = (u) => ({ allies: alive(u.side), foes: alive(1 - u.side) });
  // Reactions: kit steps with when 'react' fire on events from anyone's actions.
  let depth = 0, reactions = 0;
  const reactors = units.filter(u => u.kit).map(u => ({ u, steps: ['basic', 'special', 'ultimate', 'passive'].flatMap(a => (u.kit[a]?.steps || []).filter(s => s.when === 'react' && s.ev)) }))
    .filter(r => r.steps.length);
  const stAb = new Map(); if (L) for (const u of units) if (u.kit) for (const a of ['basic', 'special', 'ultimate', 'passive']) for (const x of u.kit[a]?.steps || []) stAb.set(x, u.kit[a].name || a);
  const on = {}; // event type → [{ u, st }] in the same order as before
  for (const { u, steps } of reactors) for (const st of steps) { const k = EVOF[st.ev.type] || st.ev.type; if (MATCH[st.ev.type]) (on[k] || (on[k] = [])).push({ u, st }); }
  // a unit that arrives mid-fight (summon, clone) reacts to events too
  const listen = (u) => { for (const a of ['basic', 'special', 'ultimate', 'passive']) for (const st of u.kit?.[a]?.steps || []) if (st.when === 'react' && st.ev && MATCH[st.ev.type]) { const k = EVOF[st.ev.type] || st.ev.type; (on[k] || (on[k] = [])).push({ u: u, st }); } };
  function emit(type, e) {
    const list = on[type];
    if (!list || depth > 1 || reactions > 300) return;
    for (const { u, st } of list) { spend(u, `reacts to ${type}`);
      {
        const et = st.ev.type;
        if (!u.alive && et !== 'death') continue;
        if (!MATCH[et](u, e, st.ev)) continue;
        if (st.ev.orNames) { if (e.subject !== u && !((st.ev.traits?.length && anyTr(e.subject, st.ev.traits)) || st.ev.names.some(nm => nameIs(e.subject, nm)))) continue; }
        else {
          if (TRAIT_EV.has(et) && st.ev.traits?.length && e.subject !== u && !anyTr(e.subject, st.ev.traits)) continue;
          if (st.ev.names && e.subject !== u && !st.ev.names.some(nm => nameIs(e.subject, nm))) continue;
        }
        const foes = alive(1 - u.side); if (!foes.length) return;
        const primary = (et === 'enemyRevived' || et === 'enemyTurn' || et === 'enemySummon' || et === 'enemyAttacked' || et === 'enemyBelow' || et === 'enemyDeath' || et === 'enemyDodge' || et === 'enemyBuffed' || et === 'enemyDebuffed') && e.subject.alive ? e.subject : e.source && e.source.side !== u.side && e.source.alive ? e.source : e.victim ? foes[(rnd() * foes.length) | 0] : pickTarget(u, foes);
        const times = condOK(st.cond, u, primary, e);
        if (!times) continue;
        if (st.ev.firstOnly) { const fo = u.firstOnly || (u.firstOnly = new Map()); const done = fo.get(st) || fo.set(st, new Set()).get(st); const who = e.subject || u; if (done.has(who)) continue; done.add(who); }
        depth++; reactions++;
        if (L) { lg('react', `${nm(u)} reacts`, u.side, { ev: st.ev, ab: stAb.get(st), cond: st.cond }); lv++; }
        try { for (let i = 0; i < times; i++) runOps(u, st.ops, primary, { crit: false, sure: false }, e); } finally { depth--; if (L) lv--; }
      }
    }
  }
  // "Loki Mirror Image" in an ability means the Mirror Images Loki summons
  const nameIs = (x, nm) => x.name.toLowerCase().includes(nm.replace(/\s*\(.*\)$/, '').replace(/^loki (mirror images?)$/i, '$1').replace(/images$/i, 'image').toLowerCase());
  const negN = (x) => x ? [...x.fx.keys()].filter(e => !isPositive(e)).length : 0;
  const posN = (x) => x ? [...x.fx.keys()].filter(e => isPositive(e)).length : 0; /* Barrier isn't a positive effect */
  const condOK = (c, u, primary, ev) => {
    if (!c) return 1;
    const { allies, foes } = sideOf(u);
    switch (c.k) {
      case 'self': return trOk(u, c) ? 1 : 0;
      case 'target': return primary && trOk(primary, c) ? 1 : 0;
      case 'targetHas': return primary && has(primary, c.effect) ? 1 : 0;
      case 'selfHas': return (u.fx.get(c.effect) || 0) >= (c.min || 1) ? 1 : 0;
      case 'selfHasAny': return c.effects.some(e => has(u, e)) ? 1 : 0;
      case 'selfAnyFx': return !!(c.kind === 'pos' ? posN(u) : negN(u)) !== !!c.not ? 1 : 0;
      case 'targetAnyFx': return !!(c.kind === 'pos' ? posN(primary) : negN(primary)) !== !!c.not ? 1 : 0;
      case 'enemyTr': return foes.some(f => anyTr(f, c.traits)) ? 1 : 0;
      case 'targetDead': return primary && !primary.alive ? 1 : 0;
      case 'subjectTr': return ev?.subject && anyTr(ev.subject, c.traits) ? 1 : 0;
      case 'subjectHas': return ev?.subject && has(ev.subject, c.effect) ? 1 : 0;
      case 'always': return 1;
      case 'perCount': return Math.min(5, perN(c.per, u, primary));
      case 'selfBarrier': return c.pct ? (u.barrier / u.maxHp >= c.pct / 100 ? 1 : 0) : (u.barrier > 0) !== !!c.not ? 1 : 0;
      case 'not': return condOK(c.c, u, primary, ev) ? 0 : 1;
      case 'any': return c.conds.some(x => condOK(x, u, primary, ev)) ? 1 : 0;
      case 'noAllies': return allies.length <= 1 ? 1 : 0;
      case 'allyNameHp': return allies.some(a => a !== u && nameIs(a, c.name) && (c.dir === 'above' ? a.hp / a.maxHp >= c.pct / 100 : a.hp / a.maxHp < c.pct / 100)) ? 1 : 0;
      case 'subjectName': return ev?.subject && (c.names || [c.name]).some(nm => nameIs(ev.subject, nm)) ? 1 : 0;
      case 'subjectHp': return ev?.subject && (c.dir === 'above' ? ev.subject.hp / ev.subject.maxHp > c.pct / 100 : ev.subject.hp / ev.subject.maxHp < c.pct / 100) ? 1 : 0;
      case 'targetNegExcept': return primary && [...primary.fx.keys()].some(e => !isPositive(e) && !c.except.includes(e)) ? 1 : 0;
      case 'clearedAny': return stepSt?.clearedFx?.[c.effect] ? 1 : 0;
      case 'stripped': return primary && stepSt?.pos0 > 0 && posN(primary) === 0 ? 1 : 0;
      case 'onlySummonedLeft': return foes.length && foes.every(f => f.summoned) ? 1 : 0;
      case 'allyDeadName': return units.some(x => x.side === u.side && !x.alive && c.names.some(nm => nameIs(x, nm))) ? 1 : 0;
      case 'enemyName': return foes.some(f => c.names.some(nm => nameIs(f, nm))) ? 1 : 0;
      case 'targetBarrier': return primary && primary.barrier > 0 ? 1 : 0;
      case 'subjectBarrier': return ev?.subject && ev.subject.barrier > 0 ? 1 : 0;
      case 'noAllyHas': return allies.some(a => a !== u && has(a, c.effect)) ? 0 : 1;
      case 'all': return c.conds.every(x => condOK(x, u, primary, ev)) ? 1 : 0;
      case 'anyAllyHas': return allies.some(a => has(a, c.effect)) ? 1 : 0;
      case 'noEnemyHas': return foes.some(f => has(f, c.effect)) ? 0 : 1;
      case 'notFullEnergy': return u.kit?.ultimate && u.en.ultimate >= u.kit.ultimate.cost ? 0 : 1;
      case 'once': { const s = u.once || (u.once = new Set()); if (s.has(c)) return 0; s.add(c); return 1; }
      case 'enemyHas': return foes.some(f => has(f, c.effect)) ? 1 : 0;
      case 'enemyCount': return foes.length >= c.min ? 1 : 0;
      case 'allAllies': return allies.every(a => has(a, c.effect)) ? 1 : 0;
      case 'noDead': return units.some(x => x.side === u.side && !x.alive && !x.summoned && anyTr(x, c.traits)) ? 0 : 1;
      case 'selfAtMost': return (u.fx.get(c.effect) || 0) <= c.n ? 1 : 0;
      case 'targetHp': return primary && (c.dir === 'above' ? primary.hp / primary.maxHp > c.pct / 100 : primary.hp / primary.maxHp < c.pct / 100) ? 1 : 0;
      case 'selfHp': return (c.dir === 'above' ? u.hp / u.maxHp > c.pct / 100 : u.hp / u.maxHp < c.pct / 100) ? 1 : 0;
      case 'selfLacks': return c.effects.some(e => has(u, e)) ? 0 : 1;
      case 'allyName': return allies.some(a => a !== u && (c.names || [c.name]).some(nm => a.name.toLowerCase().includes(nm.toLowerCase()))) ? 1 : 0;
      case 'ally': return allies.filter(a => a !== u && (!c.summoned || a.summoned) && trOk(a, c)).length >= (c.min || 1) ? 1 : 0;
      case 'forEach': {
        const pool = c.who === 'enemy' ? foes : allies.filter(a => a !== u);
        return Math.min(4, pool.filter(a => anyTr(a, c.traits)).length);
      }
      default: return 0;
    }
  };
  const resolve = (code, u, primary, trs, ev, o) => {
    if (code === 'randomAlly') {
      const pool = sideOf(u).allies.filter(a => a !== u && anyTr(a, trs) && (!o?.names || o.names.some(nm => nameIs(a, nm)))); if (o?.orSelf) pool.push(u);
      const out = []; for (let i = 0; i < (o?.pick || 1) && pool.length; i++) out.push(pool.splice((rnd() * pool.length) | 0, 1)[0]);
      return out;
    }
    if (code === 'source') { // "that enemy" / "the attacker": whichever enemy the event involved
      const foe = [ev?.source, ev?.subject].find(x => x && x.side !== u.side && x.alive);
      return foe ? [foe] : primary?.alive ? [primary] : [];
    }
    if (code === 'subject') return ev?.subject?.alive ? [ev.subject] : [];
    if (code === 'list') { const out = []; for (const p of o.parts) for (const x of resolve(p.to, u, primary, p.traits, ev, p)) if (!out.includes(x)) out.push(x); return out; }
    let list = resolve0(code, u, primary, o);
    if (o?.names) list = list.filter(x => o.names.some(nm => nameIs(x, nm)));
    if (o?.exact) list = list.filter(x => x.name.toLowerCase() === o.exact);
    if (o?.summoned) list = list.filter(x => x.summoned);
    return trs && trs.length ? list.filter(x => x === u || x === primary || (o?.allTraits ? allTr(x, trs) : anyTr(x, trs))) : list;
  };
  const resolve0 = (code, u, primary, o) => {
    const { allies, foes } = sideOf(u);
    const others = foes.filter(f => f !== primary);
    switch (code) {
      case 'selfAdj': return [u, ...allies.filter(a => a !== u).slice(0, 2)];
      case 'adjAllies': return allies.filter(a => a !== u).slice(0, 2);
      case 'randomAdjAlly': { const pool = allies.filter(a => a !== u).slice(0, 2).filter(a => !o?.traits?.length || anyTr(a, o.traits)), out = []; for (let i = 0; i < (o?.pick || 1) && pool.length; i++) out.push(pool.splice((rnd() * pool.length) | 0, 1)[0]); return out; }
      case 'self': return [u];
      case 'topDmgEnemy': return foes.length ? [foes.reduce((a, b) => (b.atk > a.atk ? b : a))] : [];
      case 'topTmEnemy': return foes.length ? [foes.reduce((a, b) => (b.tm > a.tm ? b : a))] : [];
      case 'allies': return allies;
      case 'otherAllies': return allies.filter(a => a !== u);
      case 'topDmgAlly': { const o2 = allies.filter(a => a !== u); return o2.length ? [o2.reduce((a, b) => (b.atk > a.atk ? b : a))] : []; }
      case 'injuredAlly': return allies.filter(a => !o?.nonSummoned || !a.summoned).sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp).slice(0, o?.pick || 1);
      case 'enemies': return foes;
      case 'randomEnemy': { const pool = [...foes], out = []; for (let i = 0; i < (o?.pick || 1) && pool.length; i++) out.push(pool.splice((rnd() * pool.length) | 0, 1)[0]); return out; }
      case 'adjacent': return others.slice(0, 2);
      case 'others': return others;
      case 'lowTmAlly': { const o2 = allies.filter(a => a !== u); return o2.length ? [o2.reduce((a, b) => (b.tm < a.tm ? b : a))] : []; }
      case 'injuredEnemy': return foes.length ? [foes.reduce((a, b) => (b.hp / b.maxHp < a.hp / a.maxHp ? b : a))] : [];
      case 'primaryAdj': return primary ? [primary, ...others.slice(0, 2)] : others.slice(0, 2);
      default: return primary && primary.alive ? [primary] : [];
    }
  };
  // Focus vs Resistance: does the source's debuff / strip / Speed Bar rewind get through? Each effect rolls on its own.
  let sureFx = false; // the running op "cannot be resisted"
  const lands = (src, t, what) => {
    if (sureFx) return true;
    if (!src || !t || src.side === t.side || !src.focus || !t.resist) return true; // no synced stats: always lands
    const F = src.focus * Math.max(0, 1 + statAura(src, 'focus') + (src.abFocus || 0)) * Math.max(0, 1 + (has(src, 'Offense Up') ? 0.5 : 0) - (has(src, 'Offense Down') ? 0.5 : 0) + (has(src, 'Minor Offense Up') ? 0.25 : 0) - (has(src, 'Minor Offense Down') ? 0.25 : 0));
    const R = t.resist * Math.max(0, 1 + statAura(t, 'resist')) * Math.max(0.01, 1 + (has(t, 'Defense Up') ? 0.5 : 0) - (has(t, 'Defense Down') ? 0.5 : 0) + (has(t, 'Minor Defense Up') ? 0.25 : 0) - (has(t, 'Minor Defense Down') ? 0.25 : 0));
    if (rnd() < Math.min(SIM.resistMax, Math.max(SIM.resistMin, F / R))) return true;
    L && lg('fx', `${nm(t)} resists ${what}`, t.side); return false;
  };
  // Empowered (Thanos): swap to the Empowered form's kit from the next action on, when the sync has it
  const empower = (t) => { if (t.formed) return; t.formed = true; const k2 = t.empKit || extraPk(formOf(t.name, 'empower', t.id)); if (!k2) return;
    t.kit = { basic: k2.basic || t.kit.basic, special: k2.special || t.kit.special, ultimate: k2.ultimate || t.kit.ultimate, passive: k2.passive || t.kit.passive };
    for (const k of ['special', 'ultimate']) if (t.kit[k]) t.en[k] = Math.min(t.en[k], t.kit[k].cost);
    for (const key of Object.keys(on)) on[key] = on[key].filter(r => r.u !== t); listen(t);
    for (const st of t.kit.passive?.steps || []) if (st.when === 'static' && (!st.cond || condOK(st.cond, t, null))) for (const o of st.ops) { /* the new passive's always-on stats apply from now */
      if (o.op === 'stat' && STAT[o.key]) for (const x of resolve(o.to, t, null, o.traits, null, o)) if (o.to === 'self' || o.to === 'allies' || x !== t) STAT[o.key](x, o.pct / 100);
      if (o.op === 'aura' && !o.miss && !o.noCounter && !o.teamBlock && !o.blockSub) auras.push({ ...o, owner: t }); }
    L && lg('summon', `${nm(t)} transforms: Empowered abilities from now on`, t.side); };
  const addFx = (t, e, k, max = 0) => {
    if (e === 'Empowered' && t.kit && !t.formed) empower(t);
    if (!t.alive) return;
    if (!isPositive(e) && fxSrc && !lands(fxSrc, t, e)) return;
    if (!isPositive(e) && has(t, 'Immunity')) { take(t, 'Immunity'); L && lg('fx', `${nm(t)}'s Immunity blocks ${e}`, t.side); return; }
    if (isPositive(e) && has(t, 'Disrupted')) { L && lg('fx', `${nm(t)} is Disrupted, so ${e} is blocked`, t.side); return; }
    for (const d of denies) if (d.effect === e && d.owner.alive && (!d.roles || d.roles.includes(t.role)) && (!d.notTraits || !d.notTraits.some(x => t.traits.has(x))) && (!d.ownerHas || has(d.owner, d.ownerHas)) && !(d.untilTurn && d.owner.turns) && (d.own ? d.owner.side === t.side && (t === d.owner || (!d.selfOnly && anyTr(t, d.traits))) : d.owner.side !== t.side && anyTr(t, d.traits)) && (!d.belowPct || t.hp / t.maxHp < d.belowPct / 100) && (!d.abovePct || t.hp / t.maxHp > d.abovePct / 100) && (!d.whenHas || has(t, d.whenHas)) && (!d.whenBarrier || t.barrier > 0)) { L && lg('fx', `${e} on ${nm(t)} is prevented by ${nm(d.owner)}`, t.side); return; }
    if (e === 'Stealth' && t.summoned && /^mirror image/i.test(t.name)) return; // Loki's Stealth goes to his non-Mirror Image allies; the images are the decoys
    // opposites (Offense Up and Offense Down...) both stay on; their +50% / -50% add up to neutral where they're used
    const had = t.fx.get(e) || 0;
    // no general cap (MSF has none): Stun is the one hard limit (2 turns); otherwise only a kit's "up to a maximum of N"; 99 just keeps numbers sane
    const cap = max || (e === 'Stun' ? 2 : e === 'Revive Once' ? 1 : e === 'Vulnerable' ? 3 : 99); /* Revive Once doesn't stack; Vulnerable: 3 stacks, +10% damage taken however many */
    t.fx.set(e, Math.max(had, Math.min(cap, had + k)));
    // Bleed and Regeneration scale with whoever applied them: keep a per-stack average over the stacks on the target
    if (e === 'Bleed' || e === 'Regeneration') { const src = fxSrc || t, v = e === 'Bleed' ? src.atk / (SIM.kitPct / 100) * BLEED_LV[abLv] * Math.max(0, 1 + (has(src, 'Offense Up') ? SIM.fxOffUp : 0) - (has(src, 'Offense Down') ? SIM.fxOffDown : 0)) : src.maxHp, /* atk is scaled ×3 for kit %; Bleed: the applier's real Damage × the ability level's %, Offense Up/Down locked in when applied */ key = e === 'Bleed' ? 'bleedBase' : 'regenBase', n = t.fx.get(e), add = n - had;
      t[key] = had && t[key] ? (t[key] * had + v * add) / n : v; }
    L && lg('fx', `${nm(t)} gains ${e}${k > 1 ? ' ×' + k : ''}`, t.side);
    if (!isPositive(e)) on.debuffed && emit('debuffed', { subject: t, effect: e });
    on.gained && emit('gained', { subject: t, effect: e });
  };
  const perN = (p, u, primary) => {
    const { allies, foes } = sideOf(u);
    const fxN = (x, pos) => x ? [...x.fx.keys()].filter(e => isPositive(e) === pos).length : 0;
    switch (p.k) {
      case 'targetNeg': return fxN(primary, false);
      case 'selfPos': return fxN(u, true);
      case 'targetPos': return fxN(primary, true);
      case 'selfAll': return fxN(u, true) + fxN(u, false);
      case 'targetAll': return fxN(primary, true) + fxN(primary, false);
      case 'enemiesFx': return foes.filter(f => has(f, p.effect)).length;
      case 'enemiesPos': return foes.filter(f => posN(f) > 0).length;
      case 'allFxSelfTarget': return posN(u) + negN(u) + posN(primary) + negN(primary);
      case 'targetFx': return primary?.fx.get(p.effect) || 0;
      case 'selfFx': return u.fx.get(p.effect) || 0;
      case 'allyNamed': return allies.filter(a => a !== u && p.names.some(nm => nameIs(a, nm))).length;
      case 'allyTraits': return allies.filter(a => a !== u && (!p.summoned || a.summoned) && (!p.traits.length || anyTr(a, p.traits))).length;
      case 'enemyTraits': return foes.filter(a => !p.traits.length || anyTr(a, p.traits)).length;
      default: return 0;
    }
  };
  // an effect was taken away (cleared, flipped, moved, run out): "When this character loses Charged", "If any Charged were cleared"
  const lost = (t, e, st) => { L && lg('fx', `${nm(t)} loses ${e}`, t.side); if (st) (st.clearedFx || (st.clearedFx = {}))[e] = 1; on.lost && emit('lost', { subject: t, effect: e, all: !t.fx.has(e) }); };
  const runOps = (u, ops, primary, st, ev) => {
    for (const o of ops) { spend(u, o.op + (o.effect ? ' ' + o.effect : ''));
      fxSrc = u;
      if (o.chance != null && rnd() >= o.chance) continue;
      const R = () => o.to === 'lastTargets'
        ? (st.lastT || []).filter(t => t.alive && ((!o.traits?.length && !o.names) || (o.traits?.length && anyTr(t, o.traits)) || (o.names && o.names.some(nm => nameIs(t, nm)))) && (!o.fullHp || t.hp >= t.maxHp))
        : (st.lastT = resolve(o.to, u, primary, o.traits, ev, o));
      const snap = L && DIFF.has(o.op) ? units.map(x => [x.hp, x.barrier, x.tm, x.en.special + x.en.ultimate]) : null;
      sureFx = !!o.noResist;
      switch (o.op) {
        case 'attack':
          if (o.to === 'chain') { // chain: hop to a random enemy in the next slot along (left or right) from the one just hit
            // never twice the same enemy (a Rebound Chain may go back), stops at an edge, a gap left by a dead enemy or a Stealthed enemy,
            // when the target counterattacks (unless the kit says it doesn't break), or a dodge if the kit says so
            const line = units.filter(x => x.side !== u.side), done = new Set([primary]);
            const cn = o.nPer ? Math.min(10, perN(o.nPer, u, primary) * (o.nPer.mult || 1)) : (o.n || 1);
            let at = primary;
            for (let i = 0; i < cn && at; i++) {
              const k = line.indexOf(at), next = [line[k - 1], line[k + 1]].filter(f => f && f.alive && (o.rebound ? f !== at : !done.has(f)) && (o.stealthOk || !has(f, 'Stealth') || has(f, 'Exposed')));
              if (!next.length) break;
              const t = next[(rnd() * next.length) | 0]; done.add(t);
              if (hit(u, t, o.pct * Math.pow(1 - (o.decay || 0), i) / SIM.kitPct, o.pp ? o.pp * Math.pow(1 - (o.decay || 0), i) / SIM.kitPct : o.pierce, !st.field, st.sure, st.mod)) st.crit = true;
              if ((lastCountered && !o.counterOk) || (!lastLanded && o.dodgeBreaks)) { L && lg('miss', `the chain breaks`, u.side); break; }
              at = t;
            }
          } else {
            const pct = Math.max(0, o.pct + (o.per ? o.per.pct * perN(o.per, u, primary) : 0));
            const mod = o.hp || o.critAdd ? { ...st.mod, ...(o.hp ? { hp: o.hp } : {}), critAdd: (st.mod?.critAdd || 0) + (o.critAdd || 0) * (o.critPer ? perN(o.critPer, u, primary) : 1) } : st.mod;
            const drain = o.drain || st.mod?.drain;
            const hits = Math.min(10, (o.hits || 1) + (o.hitsMaybe ? Math.floor(rnd() * (o.hitsMaybe + 1)) : 0) + (o.extraPer ? Math.min(o.extraMax ?? 10, perN(o.extraPer, u, primary)) : 0)); st.bonusHits = hits - 1; /* "lose 1 Charged per successful Bonus Attack" */
            for (const t of R()) if ((!o.skipHas || !has(t, o.skipHas)) && (!o.onlyHas || has(t, o.onlyHas))) for (let h = 0, hh = o.hitsPerT ? Math.min(10, perN(o.hitsPerT, u, t)) : hits; h < hh; h++) {
              if (hit(u, t, pct / SIM.kitPct, o.pp ? o.pp / SIM.kitPct : o.pierce, !st.field, st.sure, mod)) st.crit = true;
              if (drain && u.alive && !has(u, 'Heal Block')) u.hp = Math.min(u.maxHp, u.hp + lastDmg * drain / 100);
            }
          }
          break;
        case 'apply': { const k = Math.min(o.per && o.max ? o.max : Infinity, (o.count || 1) * (o.per ? perN(o.per, u, primary) : 1)); if (k > 0) for (const t of R()) { // "1 Bleed per Offense Up, up to a maximum of 3": at most 3 applied
          if (useGave && t.side === u.side && isPositive(o.effect)) { const key = t.id + '|' + o.effect; if (useGave.has(key)) continue; useGave.add(key); } // "to self" then "to all allies" in one ability: once each
          addFx(t, o.effect, k, o.per ? 0 : o.max || 0); } } break;
        case 'heal': for (const t of R()) if (t.alive && !has(t, 'Heal Block')) t.hp = Math.min(t.maxHp, t.hp + (o.src === 'self' ? u.maxHp : t.maxHp) * (o.pct + (o.per ? o.per.pct * perN(o.per, u, primary) : 0)) / 100 * (o.perRemoved ? ev?.n || 1 : 1) + (o.perCleared && t === u ? u.maxHp * o.perCleared / 100 * (st.cleared || 0) : 0)) * (o.perFlipped ? (st.cleared || 0) + (st.flipped || 0) : 1); break;
        case 'barrier': for (const t of R()) if (t.alive) t.barrier = Math.min(Math.max(t.barrier, t.maxHp * SIM.barrierCap), t.barrier + (o.src === 'self' ? u.maxHp : t.maxHp) * o.pct / 100); break;
        case 'tm': { const p = o.pct + (o.per ? o.per.pct * perN(o.per, u, primary) : 0); for (const t of R()) { if (p > 0 && auras.some(a => a.noTmUp && a.owner.alive && a.owner.side !== t.side)) continue; if (p < 0 && auras.some(a => a.noTmDown && a.owner.alive && a.owner.side === t.side && !(a.untilTurn && a.owner.turns) && (!a.selfOnly || a.owner === t) && (!a.traits?.length || a.owner === t || anyTr(t, a.traits)) && (!a.effect || has(a.owner, a.effect)))) continue; if (p < 0 && !lands(u, t, 'the Speed Bar reduction')) continue; t.tm = Math.max(0, Math.min(Math.max(1000, p * 10), t.tm + p * 10)); } } break; /* a fill above 100% banks extra turns (Doom's +200%: two turns right away) */
        case 'energy': { const k = o.n * (o.per ? perN(o.per, u, primary) : 1); for (const t of R()) if (t.kit && (!o.roles || o.roles.includes(t.role)) && (!o.hasAll || o.hasAll.every(e => has(t, e)))) { const cap = (w) => t.kit[w]?.cost ?? 0;
            if (o.which || k < 0) for (const w of o.which ? [o.which] : ['special', 'ultimate']) t.en[w] = Math.max(0, Math.min(cap(w), t.en[w] + k)); /* named ability (or energy loss) */
            else for (let i = 0; i < k; i++) { const open = ['special', 'ultimate'].filter(w => t.kit[w] && t.en[w] < cap(w)); if (!open.length) break; const w = open[(rnd() * open.length) | 0]; t.en[w]++; } /* +1 to a random ability that isn't full */ if (k > 0) on.energized && emit('energized', { subject: t }); } } break;
        case 'share': { const give = Math.min(u.hp - 1, u.maxHp * o.pct / 100); const to = R().filter(t => t !== u && t.alive && !has(t, 'Heal Block'));
          if (give > 0 && to.length) { u.hp -= give; for (const t of to) t.hp = Math.min(t.maxHp, t.hp + give / to.length); } } break;
        case 'even': { const g = [...new Set([u, ...R()])].filter(t => t.alive); const avg = g.reduce((a, t) => a + t.hp / t.maxHp, 0) / g.length; for (const t of g) t.hp = Math.max(1, t.maxHp * avg); } break;
        case 'opposite': if (primary) { const got = [...primary.fx.keys()].filter(e => !isPositive(e) && UNFLIP_FX[e]); for (const t of R()) for (const e of got) addFx(t, UNFLIP_FX[e], 1); } break;
        case 'flip': for (const t of R()) {
          if (o.kind === 'neg') { if (has(t, 'Trauma')) continue; let k = o.n; for (const e of [...t.fx.keys()]) { if (k <= 0) break; const f = UNFLIP_FX[e]; if (!f || isPositive(e)) continue; const c = t.fx.get(e); t.fx.delete(e); addFx(t, f, c); k--; } continue; } /* an ally's negative effects become their positive opposites */
          if (has(t, 'Safeguard')) continue;
          let k = o.n; for (const e of [...t.fx.keys()]) { if (k <= 0) break; if (!isClearablePos(e) || !FLIP_FX[e]) continue; if (!lands(u, t, `the flip of ${e}`)) { k--; continue; } const c = t.fx.get(e); t.fx.delete(e); lost(t, e, st); const f = FLIP_FX[e]; if (f) addFx(t, f, c); k--; }
        } break;
        case 'flipFx': for (const t of R()) if (has(t, o.effect) && !has(t, isPositive(o.effect) ? 'Safeguard' : 'Trauma') && (o.into || FLIP_FX[o.effect] || UNFLIP_FX[o.effect])) { const c = t.fx.get(o.effect); t.fx.delete(o.effect); const f = o.into || FLIP_FX[o.effect] || UNFLIP_FX[o.effect]; if (f) t.fx.set(f, c); if (!isPositive(o.effect)) st.flipped = (st.flipped || 0) + 1; } break;
        case 'clear': for (const t of R()) {
          if (has(t, o.kind === 'pos' ? 'Safeguard' : 'Trauma')) continue;
          let k = o.n; for (const e of [...t.fx.keys()]) { if (k <= 0) break; if (SPECIAL_FX.has(e)) continue; if (isPositive(e) === (o.kind === 'pos')) { if (o.kind === 'pos' && !lands(u, t, `the clear of ${e}`)) { k--; continue; } t.fx.delete(e); lost(t, e, st); k--; } }
          if (t === u && o.kind !== 'pos') st.cleared = (st.cleared || 0) + o.n - k;
          if (o.kind !== 'pos' && o.n - k > 0) on.cleansed && emit('cleansed', { subject: t, n: Math.min(o.n, 99) - Math.max(k, 0) });
        } break;
        case 'clearFx': for (const t of R()) {
          if (!t.fx.has(o.effect)) continue;
          if (o.effect !== 'Trauma' && (isPositive(o.effect) ? t.side !== u.side && has(t, 'Safeguard') : has(t, 'Trauma'))) continue; // Safeguard / Trauma
          (st.clearedFx || (st.clearedFx = {}))[o.effect] = 1;
          if (o.keep != null) { if (t.fx.get(o.effect) > o.keep) { if (o.keep > 0) t.fx.set(o.effect, o.keep); else t.fx.delete(o.effect); lost(t, o.effect, st); } continue; }
          const v = (t.fx.get(o.effect) || 0) - (o.n || 99) * (o.per ? perN(o.per, u, primary) : o.perBonus ? st.bonusHits || 0 : 1);
          if (v > 0) t.fx.set(o.effect, v); else { t.fx.delete(o.effect); if (!isPositive(o.effect)) on.cleansed && emit('cleansed', { subject: t, n: 1 }); }
          lost(t, o.effect, st);
        } break;
        case 'move': {
          const got = [];
          for (const f of resolve(o.from?.to || 'primary', u, primary, o.from?.traits, ev, o.from || {})) {
            if (f === u && (o.to === 'self' || !o.copy)) continue;
            let k = o.n;
            for (const e of [...f.fx.keys()]) {
              if (k <= 0) break; if (isPositive(e) !== (o.kind === 'pos')) continue; if (o.effects ? !o.effects.includes(e) : SPECIAL_FX.has(e)) continue; if (o.except && o.except.includes(e)) continue;
              if (!o.copy && has(f, o.kind === 'pos' ? 'Safeguard' : 'Trauma')) break; // can't be taken away; copying still works
              got.push([e, f.fx.get(e)]); if (!o.copy) { f.fx.delete(e); lost(f, e, st); } k--;
            }
          }
          if (got.length) for (const t of R()) for (const [e, c] of got) addFx(t, e, c);
        } break;
        case 'randFx': { const L = o.list || (o.kind === 'pos' ? RAND_POS : RAND_NEG); for (const t of R()) { const pool = [...L]; for (let i = 0; i < (o.n || 1) && pool.length; i++) addFx(t, pool.splice((rnd() * pool.length) | 0, 1)[0], 1); } } break;
        case 'steal': { // take a share of each target's Max Health and hand it to the receivers
          let got = 0;
          for (const t of R()) { hit(u, t, 0, true, false, true, { hp: { pct: o.pct, of: 'target' } }); got += lastDmg; }
          const to = resolve(o.dest?.to || 'self', u, primary, o.dest?.traits, ev, o.dest || {}).filter(x => x.alive && !has(x, 'Heal Block'));
          for (const x of to) x.hp = Math.min(x.maxHp, x.hp + got * (o.mult || 1) / to.length);
        } break;
        case 'dur': for (const t of R()) { // effect stacks stand in for turns left
          let k = o.n;
          for (const e of [...t.fx.keys()]) {
            if (k <= 0) break;
            if (o.effects ? !o.effects.includes(e) : isPositive(e) !== (o.kind === 'pos')) continue;
            const v = (t.fx.get(e) || 0) + o.delta; if (v > 0) t.fx.set(e, Math.min(e === 'Bleed' ? 10 : 5, v)); else t.fx.delete(e); k--;
          }
        } break;
        case 'reviveAt': for (const t of R()) t.reviveAt = (o.pct + (o.per ? o.per.pct * perN(o.per, u, primary) : 0)) / 100; break;
        case 'clearBarrier': for (const t of R()) t.barrier = 0; break;
        case 'oppPos': { const pos = [...u.fx.keys()].filter(e => isPositive(e) && FLIP_FX[e]); for (let i = 0; i < (o.n || 1) && pos.length; i++) { const e = pos.splice((rnd() * pos.length) | 0, 1)[0]; for (const t of R()) addFx(t, FLIP_FX[e], 1); } } break;
        case 'mc': { // mind control: enemies use their basic on the primary target (or on each other)
          const foes = alive(1 - u.side);
          let pool = o.own ? alive(u.side).filter(a => a !== u).sort((a, b) => b.atk - a.atk).slice(0, 1) : o.from === 'subject' ? (ev?.subject?.alive && ev.subject.side !== u.side ? [ev.subject] : []) : o.from === 'primary' ? (primary?.alive ? [primary] : []) : o.from === 'topDmgEnemy' ? foes.filter(f => f !== primary).sort((a, b) => b.atk - a.atk).slice(0, o.n || 1) : foes.filter(f => f !== primary);
          let add = o.dmgAdd || 0; for (const b of o.bonus || []) if (condOK(b.cond, u, primary, ev)) add += b.dmgAdd;
          for (let i = 0; i < (o.n || 1) && pool.length; i++) {
            const c = pool.splice((rnd() * pool.length) | 0, 1)[0];
            let t = primary;
            if (o.at === 'injuredEnemy') { const o2 = alive(1 - u.side).filter(f => f !== c); if (!o2.length) break; t = o2.reduce((a, b) => (b.hp / b.maxHp < a.hp / a.maxHp ? b : a)); }
            if (o.at === 'source') t = ev?.source;
            if (o.at === 'slowEnemy') { const o2 = alive(1 - u.side).filter(f => f !== c && !f.summoned); if (!o2.length) break; t = o2.reduce((a, b) => (b.spd < a.spd ? b : a)); }
            if (o.at === 'randomEnemy') { const o2 = alive(1 - u.side).filter(f => f !== c); if (!o2.length) break; t = o2[(rnd() * o2.length) | 0]; }
            if (!t?.alive || !c.alive) continue;
            const b = c.kit?.basic?.steps.flatMap(x => x.cond ? [] : x.ops).find(x => x.op === 'attack');
            L && lg('act', `${nm(c)} is ${c.side === u.side ? 'directed' : 'controlled'} by ${nm(u)} to attack ${nm(t)}`, u.side);
            hit(c, t, b ? (b.pct / SIM.kitPct) * (b.hits || 1) : 1, b?.pp ? b.pp / SIM.kitPct * (b.hits || 1) : b?.pierce, false, false, { critAdd: 0, dmgAdd: add });
          }
        } break;
        case 'summon': { // a side holds at most SIM.boardMax: the starting 5 plus 5 extra slots for summons, clones and Mirror Images
          let made = false;
          const k = Math.min(SIM.boardMax, Math.round((o.nMax ? o.n + Math.floor(rnd() * (o.nMax - o.n + 1)) : (o.n || 1)) * (o.per ? perN(o.per, u, primary) : 1)));
          for (let i = 0; i < k; i++) {
            if (alive(u.side).length >= SIM.boardMax) break;
            let name = o.name;
            if (o.names) { const miss = o.names.filter(nm => !alive(u.side).some(a => nameIs(a, nm))); if (!miss.length) break; name = miss[(rnd() * miss.length) | 0]; }
            const src = o.clone ? (o.clone === 'self' ? u : primary) : null; if (o.clone && !src) break;
            const m = mkUnit({ id: u.id + '~' + units.length, name: src ? src.name : name, strength: 1000, role: src ? src.role : 'Brawler', traits: src ? [...src.traits] : [...u.traits, 'Summon', 'Minion'] }, u.side, rnd);
            if (src) { // a clone copies the target's whole kit, but its stats come from the summoner (reduced summon baseline × the kit's %) and every ability is at the summoning ability's level
              m.kit = src.kit; m.clone = true; m.maxHp = m.hp = Math.max(1, u.maxHp * SIM.summonHp * (o.hp || 1)); m.atk = u.atk * SIM.summonAtk * (o.atk || 1); m.armor = u.armor * SIM.summonAtk; m.focus = u.focus * SIM.summonAtk; m.resist = u.resist * SIM.summonAtk;
              m.abil = { basic: abLv, special: abLv, ultimate: abLv, passive: abLv }; }
            else if (/^mirror image/i.test(name) && u.kit) { // Loki's Mirror Images: high damage, low health decoys that only use Loki's basic, with his traits
              const mk = extraPk(EXTRA.get('id:' + u.id + 'Minion')); /* the synced image kit (LokiMinion, MysterioMinion), else the summoner's basic */
              m.kit = mk ? { basic: mk.basic, passive: mk.passive } : { basic: u.kit.basic }; m.traits = new Set([...u.traits, 'Summon', 'Minion']); m.role = u.role;
              const loki = /^loki\b/i.test(u.name); /* the level table is Loki's; other Mirror Images (Mysterio) use the kit's % */
              m.maxHp = m.hp = Math.max(1, u.maxHp * SIM.summonHp * (o.hp || (loki ? MI_HP[abLv] : 1))); m.atk = u.atk * SIM.summonAtk * (o.atk || (loki ? MI_DMG[abLv] : 1)); m.armor = u.armor * SIM.summonAtk; m.focus = u.focus * SIM.summonAtk; m.resist = u.resist * SIM.summonAtk; }
            else { m.maxHp = m.hp = Math.max(1, u.maxHp * SIM.summonHp * (o.hp || 1)); m.atk = u.atk * SIM.summonAtk * (o.atk || 1); m.armor = u.armor * SIM.summonAtk; m.focus = u.focus * SIM.summonAtk; m.resist = u.resist * SIM.summonAtk; }
            if (!m.kit && /^ultron minions?$/i.test(name)) { const t = MINION_TYPES[(rnd() * MINION_TYPES.length) | 0]; m.name = 'Ultron ' + t; const x = extraFor(m.name, rnd); m.kit = extraPk(x) || minionKit(t); if (x?.traits?.length) for (const tr of x.traits) m.traits.add(tr); }
            else if (!m.kit) { const x = extraFor(name, rnd) || EXTRA.get('id:' + u.id + 'Minion'); if (x) { if (x.name !== name && /\(.*\)/.test(x.name)) m.name = x.name; m.kit = extraPk(x); for (const tr of x.traits || []) m.traits.add(tr); } } /* the summon's real kit, when the sync downloaded it */
            m.tm = 0; m.summoned = true; m.kit && listen(m);
            units.push(m); ver++;
            L && lg('summon', `${nm(u)} summons ${nm(m)}${m.clone ? ' (clone)' : ''}`, u.side);
            if (o.fx) addFx(m, o.fx[0], o.fx[1]);
            for (const [e, c] of o.fxList || []) addFx(m, e, c);
            for (const sf of u.onSummonFx || []) if (/^clone$/i.test(sf.name) ? m.clone : nameIs(m, sf.name.replace(/s$/, ''))) for (const [e, c] of sf.fxList) addFx(m, e, c);
            on.arrived && emit('arrived', { subject: m, source: u }); made = true;
          }
          if (made) on.summonedBy && emit('summonedBy', { subject: u });
        } break;
        case 'assist': {
          const { allies } = sideOf(u);
          const cand = allies.filter(a => a !== u && (o.name ? a.name.toLowerCase().includes(o.name.toLowerCase()) : anyTr(a, o.traits)));
          for (let i = 0; i < (o.n || 1) && cand.length && primary?.alive; i++) basic(cand.splice((rnd() * cand.length) | 0, 1)[0], primary, true, 'is called to assist against', SIM.counterMult);
        } break;
        case 'eachAlly': for (const a of alive(u.side)) if ((a === u || anyTr(a, o.traits)) && (!o.has || has(a, o.has)) && (!o.hpMin || a.hp / a.maxHp >= o.hpMin / 100)) runOps(u, o.ops, primary, st, { subject: a }); break;
        case 'field': if (o.side === 'enemy' && auras.some(x => x.noEnemyFields && x.owner.alive && x.owner.side === 1 - u.side && (!x.effect || has(x.owner, x.effect)))) { L && lg('fx', `${nm(u)}'s battlefield effect is blocked`, u.side); break; } fields[o.side === 'enemy' ? 1 - u.side : u.side] = [{ owner: u, ops: o.ops, sure: !!o.sure, name: o.name }]; L && lg('summon', `${nm(u)} sets a battlefield effect${o.name ? ': ' + o.name : ''} on the ${o.side === 'enemy' ? 'enemy' : 'own'} side`, u.side); break;
        case 'clearFields': fields[o.side === 'enemy' ? 1 - u.side : u.side] = []; L && lg('summon', `${nm(u)} clears the battlefield`, u.side); break;
        case 'useAbil': { const t = R()[0]; if (t && u.kit?.[o.which] && depth < 3) { L && lg('use', `${nm(u)} also uses ${u.kit[o.which].name || o.which} (${o.which}) on ${nm(t)}`, u.side); depth++; try { runSteps(u, o.fxOnly ? { ...u.kit[o.which], steps: (u.kit[o.which].steps || []).map(st => ({ ...st, ops: st.ops.filter(x => x.op !== 'attack' && !(x.op === 'clearFx' && x.to === 'self')) })) } : u.kit[o.which], 'use', t); } finally { depth--; } } } break;
        case 'revive': {
          if (o.self) { if (!u.alive) { u.alive = true; ver++; u.hp = u.maxHp * o.pct / 100; L && lg('revive', `${nm(u)} revives at ${pc(u)}`, u.side); for (const e of [...u.fx.keys()]) if (!isPositive(e)) u.fx.delete(e); } break; }
          const dead = o.to === 'subject' ? [ev?.subject].filter(x => x && !x.alive && x.side === u.side) : units.filter(x => x.side === u.side && !x.alive && anyTr(x, o.traits) && (!o.names || o.names.some(nm => nameIs(x, nm))));
          if (dead.length) { const d = dead[(rnd() * dead.length) | 0]; d.alive = true; ver++; d.hp = d.maxHp * o.pct / 100; d.fx.clear(); d.tm = 0; L && lg('revive', `${nm(u)} revives ${nm(d)} at ${pc(d)}`, u.side); on.revived && emit('revived', { subject: d }); on.arrived && emit('arrived', { subject: d }); }
        } break;
      }
      if (snap) diffLog(snap);
    }
  };
  const DIFF = new Set(['heal', 'barrier', 'tm', 'energy', 'share', 'even', 'steal', 'clearBarrier', 'drain']);
  const diffLog = (snap) => {
    snap.forEach(([hp, bar, tm, en], i) => {
      const x = units[i], out = [];
      if (Math.abs(x.hp - hp) >= 1) out.push(`${x.hp > hp ? 'heals' : 'loses'} ${big(Math.abs(x.hp - hp))} health → ${pc(x)}`);
      if (Math.abs(x.barrier - bar) >= 1) out.push(x.barrier > bar ? `gains ${big(x.barrier - bar)} barrier` : `loses ${big(bar - x.barrier)} barrier`);
      if (Math.abs(x.tm - tm) >= 5) out.push(`Speed Bar ${x.tm > tm ? '+' : '−'}${Math.round(Math.abs(x.tm - tm) / 10)}%`);
      const e2 = x.en.special + x.en.ultimate; if (e2 !== en) out.push(`ability energy ${e2 > en ? '+' : '−'}${Math.abs(e2 - en)}`);
      if (out.length) lg('fx', `${nm(x)} ${out.join(', ')}`, x.side);
    });
  };
  // the level of the ability being run (Bleed scales with it); unknown levels count as maxed
  let abLv = 7;
  const lvOf = (u, ab) => { if (!u.abil || !u.kit) return 7; const k = ab === u.caAb ? 'basic' : ['basic', 'special', 'ultimate', 'passive'].find(x => u.kit[x] === ab); return Math.max(1, Math.min(7, Number(u.abil[k]) || 7)); };
  const runSteps = (u, ab, when, primary) => { const p = abLv, sf = sureFx; abLv = lvOf(u, ab); try { return runSteps0(u, ab, when, primary); } finally { abLv = p; sureFx = sf; } };
  const runSteps0 = (u, ab, when, primary) => {
    const pl = L && when !== 'use' && ab.steps.some(x => x.when === when);
    if (pl) { lg('use', `${nm(u)}: ${ab.name || 'passive'} (${{ battleStart: 'battle start', turnStart: 'start of turn', preUse: 'before acting' }[when] || when})`, u.side); lv++; }
    const n0 = pl ? L.length : 0;
    const st = { crit: false, sure: !!ab.unavoidable, mod: null, pos0: primary ? posN(primary) : 0 };
    const prevSt = stepSt; stepSt = st;
    // attack modifiers ("This attack always crits", "+50% damage per X ally", "vs Bleed +25% crit") apply to the whole ability
    for (const step of ab.steps) {
      if (step.when !== when || step.cond?.k === 'crit') continue;
      if (step.ops.some(o => o.instead)) continue;
      const mods = step.ops.filter(o => o.op === 'abil' || o.op === 'vs' || o.op === 'flag');
      if (!mods.length) continue;
      const times = condOK(step.cond, u, primary); if (!times) continue;
      const m = st.mod || (st.mod = { critAdd: 0, dmgAdd: 0 });
      for (const o of mods) {
        if (o.op === 'flag') { if (o.unavoidable) st.sure = true; if (o.ignoreDefUp) m.ignoreDefUp = true; if (o.unblockable) m.unblockable = true; if (o.noRevive) m.noRevive = true; continue; }
        if (o.op === 'vs') { (m.vs || (m.vs = [])).push(o); continue; }
        if (o.alwaysCrit) m.alwaysCrit = true;
        if (o.drain) m.drain = (m.drain || 0) + o.drain;
        if (o.belowPct) { (m.low || (m.low = [])).push({ pct: o.belowPct, add: o.dmgAdd * times }); continue; }
        if (o.traits) { (m.vsT || (m.vsT = [])).push({ traits: o.traits, add: o.dmgAdd * times }); continue; }
        const k = times * (o.per ? perN(o.per, u, primary) : 1);
        m.critAdd += (o.critAdd || 0) * k; m.dmgAdd += (o.dmgAdd || 0) * k;
      }
    }
    // "instead" alternatives whose condition holds replace the normal ops of the same kind
    const over = new Set();
    for (const step of ab.steps) if (step.when === when && step.ops.some(o => o.instead) && condOK(step.cond, u, primary)) for (const o of step.ops) over.add(o.op);
    for (const step0 of ab.steps) {
      if (step0.when !== when) continue;
      const step = over.size ? { ...step0, ops: step0.ops.filter(o => o.instead ? true : !over.has(o.op)) } : step0;
      if (step.cond?.k === 'crit') { if (st.crit) runOps(u, step.ops, primary, st); continue; }
      const times = condOK(step.cond, u, primary);
      for (let i = 0; i < times; i++) runOps(u, step.ops, primary, st);
    }
    if (pl) { lv--; if (L.length === n0) L.pop(); }
    stepSt = prevSt;
  };
  const kitTurn = (u) => {
    const { foes } = sideOf(u);
    if (!foes.length) return;
    const K = u.kit;
    const held = u.fx.size ? TIMED.filter(e => has(u, e)) : [];
    u.turns = (u.turns || 0) + 1;
    // start of turn: every ability that isn't full gains 1 energy (no overfilling); a Stunned turn never gets here, so it gains none
    for (const k of ['special', 'ultimate']) if (K[k]) u.en[k] = Math.min(K[k].cost, u.en[k] + 1);
    if (u.iso) {
      const s = isoS(u);
      if (u.iso.cls === 'healer') { // heals the lowest-health ally each turn (1% per Green level, up to 5%), plus Regeneration from Blue 3
        const w = alive(u.side).reduce((a, b) => (!a || b.hp / b.maxHp < a.hp / a.maxHp ? b : a), null);
        if (w && !has(w, 'Heal Block')) w.hp = Math.min(w.maxHp, w.hp + w.maxHp * 0.01 * Math.min(5, s));
        if (w && s >= 8) isoAdd(w, 'Regeneration', 1);
        L && lg('fx', `${nm(u)}'s ISO-8 heals ${nm(w)} → ${pc(w)}`, u.side);
      } else if (u.iso.cls === 'fortifier') { // Barrier each turn (up to 7% of Max Health at Green 5), Minor Defense Up from Blue 3, sheds Vulnerable on Purple
        isoBarrier(u, u.maxHp * 0.07 * Math.min(1, s / 5));
        if (s >= 8) isoAdd(u, 'Minor Defense Up', 1);
        if (s >= 11 && has(u, 'Vulnerable')) u.fx.delete('Vulnerable');
      }
    }
    if (K.passive) runSteps(u, K.passive, 'turnStart', null);
    if (!u.alive || !alive(1 - u.side).length) return;
    const primary = pickTarget(u, alive(1 - u.side));
    if (K.passive) runSteps(u, K.passive, 'preUse', primary);
    let ab = 'basic';
    // AI: Ultimate, then Special, then Basic; an ability that would do nothing (summon with no free slot, revive with nobody down) is held
    const idle = (k) => { const ops = (K[k]?.steps || []).filter(x => x.when === 'use').flatMap(x => x.ops).filter(o => o.op !== 'note'); if (!ops.length) return false;
      if (ops.every(o => o.op === 'summon')) return alive(u.side).length >= SIM.boardMax;
      if (ops.every(o => o.op === 'revive')) return !units.some(x => x.side === u.side && !x.alive && !x.summoned);
      return false; };
    if (!has(u, 'Ability Block') && !has(u, 'Silence')) {
      if (K.ultimate && u.en.ultimate >= K.ultimate.cost && !idle('ultimate')) ab = 'ultimate';
      else if (K.special && u.en.special >= K.special.cost && !idle('special')) ab = 'special';
    }
    if (L) { lg('use', `${nm(u)} uses ${K[ab].name || ab} (${ab}) on ${nm(primary)}`, u.side, { ab }); lv++; }
    isoAct = u.iso ? { u, primary, hit: new Set(), crits: new Set(), assisted: false } : null;
    u.abFocus = K[ab].steps.reduce((s, x) => s + x.ops.reduce((t, o) => t + (o.op === 'focusBoost' ? o.pct / 100 : 0), 0), 0); // "Gain 500% Extra Focus for this attack"
    useGave = new Set(); runSteps(u, K[ab], 'use', primary); useGave = null; u.abFocus = 0;
    const ia = isoAct; isoAct = null;
    if (ia) {
      const s = isoS(u);
      if (u.iso.cls === 'raider') { // every enemy crit by an active ability gets Vulnerable; from Blue 3, 20% (30% from Purple 3) per enemy hit for a 30% piercing bonus strike
        for (const t of ia.crits) if (t.side !== u.side) isoAdd(t, 'Vulnerable', 1);
        if (s >= 8) for (const t of ia.hit) if (t.side !== u.side && t.alive && u.alive && rnd() < (s >= 13 ? 0.3 : 0.2)) { L && lg('act', `${nm(u)}'s ISO-8 bonus strike`, u.side); hit(u, t, 0.3, true, true); }
      } else if (u.iso.cls === 'skirmisher' && ia.hit.has(primary)) isoSkirm(u, primary);
      else if (u.iso.cls === 'healer') {
        if (s >= 8 && [...ia.hit].some(t => t.side !== u.side && has(t, 'Vulnerable'))) { const b = alive(u.side).filter(a => has(a, 'Bleed')).sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0]; if (b) { take(b, 'Bleed'); L && lg('fx', `${nm(u)}'s ISO-8 removes a Bleed from ${nm(b)}`, u.side); } }
        if (s >= 11 && ab === 'ultimate') for (const a of alive(u.side)) a.fx.delete('Vulnerable');
      }
    }
    if (L) lv--;
    if (ab === 'basic') on.allyBasic && emit('allyBasic', { subject: u });
    if (ab === 'ultimate') on.ultUsed && emit('ultUsed', { subject: u });
    if (ab !== 'basic') on.allyAbility && emit('allyAbility', { subject: u, ab });
    for (const a of alive(u.side)) if (a !== u && !has(a, 'Stun') && has(a, 'Assist Now') && primary?.alive) { take(a, 'Assist Now'); basic(a, primary, true, 'assists (Assist Now) against', SIM.counterMult); }
    for (const a of alive(u.side)) if (a !== u && !has(a, 'Stun') && a.assistCh && primary?.alive && anyTr(u, a.assistCh.traits) && !auras.some(x => x.noPassiveAssist && x.owner.alive && x.owner.side !== a.side && (!x.effect || has(x.owner, x.effect))) && rnd() < a.assistCh.pct / 100) basic(a, primary, true, 'assists against', SIM.counterMult);
    if (ia && u.iso.cls === 'striker' && (ia.hit.has(primary) || ia.assisted)) isoStrike(u, primary);
    if (ab !== 'basic') u.en[ab] = 0; // using an ability spends all its energy
    tickDown(u, held);
  };
  // effects that last N turns tick down at the end of the owner's turn
  const TIMED = TIMED_FX;
  // effects gained during this turn (e.g. 'gain Offense Up') last until the next one
  const tickDown = (u, held = TIMED) => { if (u.fx.size) for (const e of held) if (u.fx.has(e)) { take(u, e); if (!u.fx.has(e)) lost(u, e, null); } };
  // battle start: stat bonuses from kits (own and from allies), starting energy, "on spawn" passives
  const STAT = {
    damage: (t, p) => { t.atk *= 1 + p; }, armor: (t, p) => { t.armor *= 1 + p; }, hp: (t, p) => { t.maxHp *= 1 + p; t.hp = t.maxHp; }, speed: (t, p) => { t.spd *= 1 + p; },
    crit: (t, p) => { t.crit = Math.min(1, t.crit + p); }, critDmg: (t, p) => { t.critMult += p; }, dodge: (t, p) => { t.dodge = Math.min(0.75, t.dodge + p); },
    counter: (t, p) => { t.counterChance = Math.min(1, t.counterChance + p); },
    focus: (t, p) => { t.focus *= 1 + p; }, resist: (t, p) => { t.resist *= 1 + p; }, // only matters when real Focus/Resistance are synced
    block: (t, p) => { if (!t.noBlock) t.block = Math.min(0.9, t.block + p); }, blockAmt: (t, p) => { t.blockAmt = Math.min(0.9, t.blockAmt + p); },
  };
  for (const u of units) if (u.kit) for (const a of ['basic', 'special', 'ultimate', 'passive']) for (const st of u.kit[a]?.steps || []) {
    if (st.when !== 'static') continue;
    const times = st.cond ? condOK(st.cond, u, null) : 1;
    for (const o of st.ops) {
      if (o.op === 'reviveAt' && (!o.to || o.to === 'self')) { if (times) u.reviveAt = Math.min(1, (o.pct + (o.per ? o.per.pct * perN(o.per, u, null) : 0)) / 100); continue; }
      if (o.op === 'aura' && o.noCounter) { if (times) noCounter.push({ ...o, owner: u }); continue; }
      if (o.op === 'aura' && !o.miss) { if (times) { if (o.teamBlock) { teamBlock.push({ ...o, owner: u }); continue; } auras.push({ ...o, owner: u }); if (o.selfOnly && o.stats?.some(x => x.key === 'block')) u.blockAura = true; } continue; }
      if (o.op === 'deny') { if (times) denies.push({ ...o, owner: u }); continue; }
      if (o.op === 'fxStat') { if (times) fxStats.push({ ...o, owner: u }); continue; }
      if (o.op === 'perStat') { (u.perStats || (u.perStats = [])).push(o); continue; }
      if (o.op === 'vsTrait') { (u.vsTr || (u.vsTr = [])).push({ traits: o.traits, add: o.dmgAdd * times }); continue; }
      if (o.op === 'reviveBonus') { u.reviveBonus = o; continue; }
      if (o.op === 'noBlock') { u.noBlock = true; u.block = 0; continue; }
      if (o.op === 'onSummonFx') { (u.onSummonFx || (u.onSummonFx = [])).push(o); continue; }
      if (o.op === 'caBonus') { (u.caBonus || (u.caBonus = [])).push(o); continue; }
      if (o.op === 'reviveIf') { u.reviveIf = o; continue; }
      if (o.op === 'reviveAtAdd') { if (times) u.reviveAt = Math.min(1, (u.reviveAt || 0.5) + o.pct / 100 * times); continue; }
      if (o.op === 'assistChance') { u.assistCh = { pct: o.pct, traits: o.traits || [] }; continue; }
      if (o.op === 'aura' && o.blockSub) { if (times) blockSubs.push({ ...o, owner: u }); continue; }
      if (o.op === 'aura' && o.miss) { if (times) missAuras.push({ ...o, owner: u }); continue; }
      if (o.op === 'reviveChance') {
        for (const t of o.to ? resolve(o.to, u, null, o.traits, null, o) : [u]) { if (o.to && t === u) continue; t.reviveChance = Math.min(1, (t.reviveChance || 0) + o.pct / 100 * times); if (o.at && !t.reviveAt) t.reviveAt = o.at / 100; }
        continue;
      }
      if (o.op !== 'stat' || !STAT[o.key]) continue;
      const mult = o.per ? Math.min(4, alive(u.side).filter(x => x !== u && anyTr(x, o.per)).length) : 1;
      for (const t of resolve(o.to, u, null, o.traits, null, o)) if (o.to === 'self' || o.to === 'allies' || t !== u) STAT[o.key](t, (o.pct / 100) * mult * times);
    }
  }
  if (L) for (const u of units) lg('start', `${nm(u)}`, u.side, { hp: big(u.maxHp), atk: big(u.atk / (SIM.kitPct / 100)), armor: big(u.armor), crit: Math.round(u.crit * 100) + '% ×' + u.critMult.toFixed(2), realStats: u.real, spd: Math.round(u.spd), role: u.role, real: !!u.kit, fx: fxStr(u) });
  for (const u of units) if (u.kit) {
    u.en.special = u.kit.special?.start ?? 0; u.en.ultimate = u.kit.ultimate?.start ?? 0;
    if (u.kit.passive) runSteps(u, u.kit.passive, 'battleStart', null);
  }
  for (const u of units) if (u.iso?.cls === 'fortifier') isoBarrier(u, u.maxHp * Math.min(0.15, 0.03 * isoS(u))); // Fortifier: Barrier on spawn

  let actions = 0;
  let stopped = null;
  try { while (actions < SIM.maxActions) {
    turnWork = 0; reactions = 0; // counted per turn, not by the clock: a phone pausing the app mid-fight must not look like a stuck fight
    const a0 = alive(0), a1 = alive(1);
    if (!a0.length || !a1.length) break;
    // speed bar: advance to the next unit reaching 1000 turn meter
    let actor = null, dt = Infinity;
    const spd = (u) => u.spd * (1 + (has(u, 'Speed Up') ? SIM.fxSpeed : 0) - (has(u, 'Slow') ? SIM.fxSpeed : 0)); // Speed Up and Slow cancel out
    for (const u of units) if (u.alive && u.tm > 1000 + 1e-6 && (!actor || u.tm > actor.tm)) { actor = u; dt = 0; } // banked turns go first
    if (!actor) for (const u of units) if (u.alive) { const t = Math.max(0, 1000 - u.tm) / Math.max(1, spd(u) || 0); if (t < dt - 1e-9 || (Math.abs(t - dt) <= 1e-9 && rnd() < 0.5)) { dt = t; actor = u; } } // exact ties: coin flip
    if (!actor) break; // nobody can act: end the fight rather than crash
    for (const u of units) if (u.alive) u.tm += Math.max(1, spd(u) || 0) * dt;
    actor.tm = actor.tm > 1000 + 1e-6 ? actor.tm - 1000 : 0;
    actions++;
    L && lg('turn', `${nm(actor)}`, actor.side, { n: actions, hp: pc(actor), fx: fxStr(actor), bar: actor.barrier > 0 ? big(actor.barrier) : '', en: actor.kit ? `${actor.en.special}/${actor.kit.special?.cost ?? '-'} · ${actor.en.ultimate}/${actor.kit.ultimate?.cost ?? '-'}` : '' });
    on.allyTurn && emit('allyTurn', { subject: actor }); on.enemyTurn && emit('enemyTurn', { subject: actor });
    // battlefield effects act on every character of their side at the start of its turn
    if (fields[actor.side].length) { for (const f of fields[actor.side]) { L && lg('act', `Battlefield effect${f.name ? ' ' + f.name : ''} (${nm(f.owner)}) acts on ${nm(actor)}`, f.owner.side); fieldRun++; try { runOps(f.owner, f.ops, actor, { crit: false, sure: f.sure, field: true }, { subject: actor, source: f.owner }); } finally { fieldRun--; } } if (!actor.alive) continue; }
    if (!actor.alive) continue; // fell to something at the start of its own turn
    // start of turn: bleed and regeneration tick, stun skips the turn
    const bl = actor.fx.get('Bleed') || 0;
    if (bl) { // each stack ticks in turn, so each lethal stack uses up one Deathproof
      const per = actor.bleedBase || actor.atk / (SIM.kitPct / 100) * SIM.fxBleed; take(actor, 'Bleed');
      L && lg('hit', `${nm(actor)} takes ${big(per * bl)} Bleed damage (×${bl})`, actor.side); if (L) lv++;
      for (let i = 0; i < bl && actor.alive; i++) { actor.hp -= per; if (actor.hp <= 0) { const dp = has(actor, 'Deathproof'); fall(actor, null); if (!dp) break; } }
      if (L) { lv--; actor.alive && lg('fx', `${nm(actor)} → ${pc(actor)}`, actor.side); }
      on.bleedHit && emit('bleedHit', { subject: actor }); if (!actor.alive) continue; }
    if (has(actor, 'Regeneration') && !has(actor, 'Heal Block')) { actor.hp = Math.min(actor.maxHp, actor.hp + (actor.regenBase || actor.maxHp) * SIM.fxRegen * actor.fx.get('Regeneration')); take(actor, 'Regeneration'); L && lg('fx', `${nm(actor)} regenerates → ${pc(actor)}`, actor.side); }
    // Stun skips the turn, but it still counts as a turn: 1 turn of Stun is used up, and every other timed effect ticks down by 1
    if (has(actor, 'Stun')) { take(actor, 'Stun'); L && lg('miss', `${nm(actor)} is Stunned and loses the turn`, actor.side); if (!has(actor, 'Stun')) lost(actor, 'Stun', null); tickDown(actor); on.turnEnd && emit('turnEnd', { subject: actor }); continue; }
    if (actor.kit) { kitTurn(actor); on.turnEnd && emit('turnEnd', { subject: actor }); continue; }
    if (actor.cdS) actor.cdS--; if (actor.cdU) actor.cdU--;
    if (actor.defUp) actor.defUp--; if (actor.offUp) actor.offUp--; if (actor.taunt) actor.taunt--;
    const allies = actor.side ? a1 : a0, foes = actor.side ? a0 : a1;
    const t = pickTarget(actor, foes);
    const R = actor.role;
    if (actor.cdU === 0) {
      actor.cdU = 4;
      L && lg('use', `${nm(actor)} uses a generic ${R} ultimate (no moves synced)`, actor.side);
      if (R === 'Blaster') foes.forEach(f => hit(actor, f, 1.3));
      else if (R === 'Brawler') { hit(actor, t, 2.4); foes.forEach(f => f !== t && hit(actor, f, 0.4)); }
      else if (R === 'Protector') { allies.forEach(a => (a.defUp = 2)); actor.taunt = 2; hit(actor, t, 1.0); }
      else if (R === 'Support') { allies.forEach(a => { a.hp = Math.min(a.maxHp, a.hp + a.maxHp * 0.25); a.offUp = 2; }); }
      else { foes.forEach(f => { hit(actor, f, 0.9); f.tm = Math.max(0, f.tm - 200); }); }
      shareTM(actor);
    } else if (actor.cdS === 0) {
      actor.cdS = 2;
      L && lg('use', `${nm(actor)} uses a generic ${R} special on ${nm(t)} (no moves synced)`, actor.side);
      if (R === 'Blaster') hit(actor, t, 1.8);
      else if (R === 'Brawler') hit(actor, t, 1.6);
      else if (R === 'Protector') { actor.taunt = 2; actor.defUp = 2; hit(actor, t, 1.0); }
      else if (R === 'Support') { hit(actor, t, 0.8); allies.forEach(a => (a.hp = Math.min(a.maxHp, a.hp + a.maxHp * 0.1))); }
      else { hit(actor, t, 1.1); t.tm = Math.max(0, t.tm - 300); }
      assists(actor, t); shareTM(actor);
    } else {
      L && lg('use', `${nm(actor)} uses a generic basic on ${nm(t)} (no moves synced)`, actor.side);
      hit(actor, t, 1.0);
      assists(actor, t);
    }
    tickDown(actor);
    on.turnEnd && emit('turnEnd', { subject: actor });
  } } catch (e) { // a looping ability: end the fight here, score it on health, and remember who did it
    if (!e?.runaway) throw e;
    const top = [...(hot || new Map())].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ×${n}`).join('; ');
    stopped = `${A.map(c => c.name).join(', ')} vs ${B.map(c => c.name).join(', ')} — turn ${actions}: ${top}`;
    runaways.unshift(stopped); runaways.length = Math.min(runaways.length, 5); runaways.count = (runaways.count || 0) + 1;
  }
  const a0 = alive(0), a1 = alive(1);
  const hpFrac = (side) => { const us = units.filter(u => u.side === side && !u.summoned); return us.reduce((s, u) => s + (u.alive ? u.hp / u.maxHp : 0), 0) / (us.length || 1); };
  const end = (winner, why) => { if (L) { lg('end', why, winner, { winner }); for (const u of units) lg('final', `${nm(u)}`, u.side, { hp: u.alive ? pc(u) : 'KO', fx: u.alive ? fxStr(u) : '' }); } return { winner, actions, margin: hpFrac(0) - hpFrac(1) }; };
  if (!a1.length && a0.length) return end(0, `Team A wins after ${actions} turns`);
  if (!a0.length && a1.length) return end(1, `Team B wins after ${actions} turns`);
  // timeout (or simultaneous wipe): most remaining health fraction wins
  const frac = (side) => units.filter(u => u.side === side).reduce((s, u) => s + u.hp / u.maxHp, 0);
  const w = frac(0) >= frac(1) ? 0 : 1;
  return end(w, `${stopped ? 'An ability looped and the fight was stopped' : a0.length || a1.length ? 'Turn limit reached' : 'Both teams fell together'}: Team ${w ? 'B' : 'A'} wins on remaining health`);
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
// Rating minus its uncertainty: a lineup with few fights can't outrank a proven one by luck.
// 32-bit hash of a lineup key: remembers every lineup ever tested without storing the names
const hashKey = (k) => { let h = 2166136261; for (let i = 0; i < k.length; i++) h = Math.imul(h ^ k.charCodeAt(i), 16777619); return h >>> 0; };
const choose = (n, k) => { let r = 1; for (let i = 0; i < k; i++) r = r * (n - i) / (i + 1); return Math.round(r); };
export const proven = (L) => L.rating - 350 / Math.sqrt(L.games + 1);

export class Tournament {
  constructor({ chars, teams, seed = Date.now() % 1e9, poolSize = 64, setSize = 8 }) {
    this.setSize = setSize;
    this.chars = chars.filter(c => c.strength > 0);
    setKnownTraits([...chars.flatMap(c => c.traits || []), ...teams.map(t => t.name)]);
    fitStats(this.chars);
    this.byId = new Map(this.chars.map(c => [c.id, c]));
    this.teams = teams;
    this.syn = synergyTable(teams);
    this.rnd = rng32(seed);
    this.poolSize = poolSize;
    this.fights = 0; this.k = 8; this.generation = 0;
    this.pool = []; this.keys = new Set(); this.history = []; this.seen = new Set();
    this.seedPool();
  }

  lineup(ids, kind, pinned = false, rating = 1500) {
    ids = [...new Set(ids)].filter(id => this.byId.has(id)).slice(0, 5);
    if (ids.length < 5) ids = this.fill(ids);
    if (ids.length < 5) return null;
    const key = [...ids].sort().join(',');
    if (this.keys.has(key)) return null;
    this.keys.add(key);
    const L = { key, ids, kind, pinned, rating, games: 0, wins: 0, b: 0, born: this.generation, topGens: 0,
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
  bestSet(maxTeams = 8, minGames = 60) {
    const used = new Set(), out = [];
    for (const L of [...this.pool].filter(L => L.games >= minGames && L.kind !== 'stack').sort((a, b) => proven(b) - proven(a))) {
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
    return this.lineup(ids, 'mutant', false, parent ? Math.min(parent.rating, 1500 + (parent.rating - 1500) / 2) : 1500);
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
      const K = (g) => Math.max(3, 32 / Math.sqrt(1 + g / 10));
      a.rating += K(a.games) * (y - ea); b.rating -= K(b.games) * (y - ea);
      a.games++; b.games++; a.wins += y; b.wins += 1 - y;
      if (a.games === 1) this.seen.add(hashKey(a.key)); if (b.games === 1) this.seen.add(hashKey(b.key));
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
    // progress record: how good the best proven lineup is, and who stays on top
    const ranked = this.pool.filter(L => L.games >= 60 && L.kind !== 'stack').sort((a, b) => proven(b) - proven(a));
    ranked.slice(0, 10).forEach(L => { L.topGens = (L.topGens || 0) + 1; });
    if (ranked.length) { this.history.push(Math.round(proven(ranked[0]))); if (this.history.length > 200) this.history.splice(0, this.history.length - 200); }
    const mature = this.pool.filter(L => !L.pinned && L.games >= 30).sort((a, b) => proven(a) - proven(b));
    const drop = mature.slice(0, Math.ceil(mature.length * 0.25));
    for (const L of drop) { this.pool.splice(this.pool.indexOf(L), 1); this.keys.delete(L.key); }
    const elite = [...this.pool].sort((a, b) => proven(b) - proven(a)).slice(0, 8);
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
    const ranked = [...this.pool].sort((a, b) => proven(b) - proven(a));
    const view = (L) => ({ key: L.key, ids: L.ids, names: L.ids.map(id => this.byId.get(id)?.name || id), label: L.label, kind: L.kind, teamId: L.teamId,
      rating: L.rating, score: Math.round(proven(L)), born: L.born || 0, topGens: L.topGens || 0, games: L.games, winRate: L.games ? L.wins / L.games : 0, power: L.power, mult: mult(L) });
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
      set: this.bestSet(this.setSize).map(view), history: this.history.slice(), tested: this.seen.size, possible: choose(this.chars.length, 5),
      best: ranked.filter(L => L.games >= 60 && L.kind !== 'stack').slice(0, 10).map(view) };
  }

  save() {
    return { fights: this.fights, k: this.k, generation: this.generation,
      history: this.history, seen: [...this.seen], pool: this.pool.map(({ key, ids, kind, pinned, rating, games, wins, b, born, topGens }) => ({ key, ids, kind, pinned, rating, games, wins, b, born, topGens })) };
  }

  restore(s) {
    if (!s?.pool?.length) return false;
    this.pool = []; this.keys = new Set();
    for (const p of s.pool) {
      if (!p.ids.every(id => this.byId.has(id))) continue;
      const L = this.lineup(p.ids, p.kind, p.kind === 'stack', p.rating);
      if (L) Object.assign(L, { games: p.games, wins: p.wins, b: p.b, born: p.born || 0, topGens: p.topGens || 0, label: p.kind === 'stack' ? (s.pool.find(q => q.key === p.key && q.label)?.label || L.label) : L.label });
    }
    this.fights = s.fights || 0; this.k = s.k || 8; this.generation = s.generation || 0; this.history = s.history || [];
    this.seen = new Set(s.seen || []); for (const L of this.pool) if (L.games > 0) this.seen.add(hashKey(L.key));
    // re-label stacks
    let i = 0; for (const L of this.pool) if (L.kind === 'stack') L.label = `Power stack #${++i}`;
    while (this.pool.length < this.poolSize) if (!this.mutate(this.pool[(this.rnd() * this.pool.length) | 0])) break;
    return true;
  }
}

/**
 * Draft: the best 5, then the best 5 of who's left, and so on until fewer than 5 remain.
 * Each slot is a hill climb. Every candidate lineup fights the same field of strong opponents
 * with the same random seeds (common random numbers), so two lineups are compared fairly
 * on few fights. Moves: swap one member for someone related to the rest, or swap 2-3 members
 * for more of a group the team already has ("add more Gammas"). Racing: every move gets a quick
 * look, the best dozen get more fights, the best few a full evaluation.
 */
export class Draft {
  constructor({ chars, teams, field = [], starts = [], seed = 12345, saved = null, maxTeams = 0, stages = [[1, 12], [4, 4], [16, 1]], margin = 0.01, maxSteps = 15, confirmSets = 3, confirmMargin = 0.05 }) {
    this.chars = chars.filter(c => c.strength > 0);
    setKnownTraits([...chars.flatMap(c => c.traits || []), ...teams.map(t => t.name)]);
    fitStats(this.chars);
    this.byId = new Map(this.chars.map(c => [c.id, c]));
    this.syn = synergyTable(teams);
    this.groups = teams.map(t => ({ name: t.name, ids: [...new Set([...t.coreIds, ...t.altIds])].filter(id => this.byId.has(id)) })).filter(g => g.ids.length >= 3);
    this.seed = seed; this.stages = stages; this.margin = margin; this.maxSteps = maxSteps; this.confirmSets = confirmSets; this.confirmMargin = confirmMargin;
    this.locked = []; this.fights = 0; this.cache = new Map(); this.done = false;
    if (saved?.locked) for (const L of saved.locked) { if (!L.ids.every(id => this.byId.has(id))) break; this.locked.push(L); } // a team that lost a character (KO'd, filtered out): it and every team after it are drafted again
    if (saved?.fights) this.fights = saved.fights;
    this.maxTeams = maxTeams > 0 ? maxTeams : Infinity; if (this.locked.length > this.maxTeams) this.locked.length = this.maxTeams; // only the N best teams
    // continuous mode: after the first full draft, every slot is challenged in turn with fresh luck
    this.baseSeed = seed; this.challenges = saved?.challenges || 0; this.nextSlot = saved?.nextSlot || 0; this.passes = saved?.passes || 0;
    this.version = saved?.version || 0; this.changes = saved?.changes || 0; this.drafting = false;
    this.remaining = new Set(this.chars.map(c => c.id)); for (const L of this.locked) L.ids.forEach(id => this.remaining.delete(id));
    // two fields: the top teams of the whole roster (fixed, so tiers compare), and per slot the best teams that can
    // still be built from who's left ("peers"): each slot is searched and scored against its own tier
    const fieldIds = saved?.field || this.makeField(field);
    this.topField = fieldIds.filter(ids => ids.every(id => this.byId.has(id)));
    this.field = this.topField;
    this.extraStarts = starts;
    this.status = { phase: 'starting', step: 0, cur: null };
    this.gen = this.run();
  }

  makeField(extra) {
    const out = [], keys = new Set(), add = (ids) => { if (ids?.length !== 5) return; const k = [...ids].sort().join(); if (!keys.has(k) && ids.every(id => this.byId.has(id))) { keys.add(k); out.push(ids); } };
    for (const ids of extra.slice(0, 4)) add(ids);
    const str = (id) => this.byId.get(id).strength;
    const grp = this.groups.filter(g => g.ids.length >= 5).map(g => [...g.ids].sort((a, b) => str(b) - str(a)).slice(0, 5));
    grp.sort((a, b) => b.reduce((s, id) => s + str(id), 0) - a.reduce((s, id) => s + str(id), 0));
    for (const ids of grp) { if (out.length >= 7) break; add(ids); }
    add([...this.chars].sort((a, b) => b.strength - a.strength).slice(0, 5).map(c => c.id));
    return out;
  }

  // peers: strongest group teams and power stacks from the remaining characters, plus proven sim teams still possible
  makePeerField() {
    const rem = this.remaining, str = (id) => this.byId.get(id).strength, out = [], keys = new Set();
    const add = (ids) => { if (ids?.length !== 5 || new Set(ids).size !== 5) return; const k = [...ids].sort().join(); if (!keys.has(k)) { keys.add(k); out.push(ids); } };
    for (const ids of this.extraStarts) { if (out.length >= 2) break; if (ids.every(id => rem.has(id))) add(ids); }
    const byPow = [...rem].sort((a, b) => str(b) - str(a));
    add(byPow.slice(0, 5)); add(byPow.slice(5, 10));
    const grp = this.groups.map(g => g.ids.filter(id => rem.has(id)).sort((a, b) => str(b) - str(a)).slice(0, 5)).filter(ids => ids.length >= 3).map(ids => this.fill(ids))
      .sort((a, b) => b.reduce((s, id) => s + str(id), 0) - a.reduce((s, id) => s + str(id), 0));
    for (const ids of grp) { if (out.length >= 8) break; add(ids); }
    return out.length ? out : this.topField;
  }

  // a final, uncached check of a lineup against any field
  *evalVs(ids, field, rounds) {
    const A = ids.map(id => this.byId.get(id)); let w = 0, n = 0;
    for (let round = 0; round < rounds; round++) {
      for (let j = 0; j < field.length; j++) {
        const B = field[j].map(id => this.byId.get(id)), rnd = rng32((this.seed + 977 + round * 104729 + j * 7919) >>> 0), side = (round + j) % 2;
        const res = side ? fight(B, A, rnd, this.syn) : fight(A, B, rnd, this.syn);
        w += res.winner === side ? 1 : 0; n++; this.fights++;
      }
      yield 1;
    }
    return n ? w / n : 0;
  }

  // score = win rate against the field over the first `rounds` rounds; results cached per lineup
  *evalTo(L, rounds) {
    const F = this.field.length; if (!F) { L.score = 0.5; return; }
    let r = this.cache.get(L.key); if (!r) { r = []; this.cache.set(L.key, r); }
    const A = L.ids.map(id => this.byId.get(id));
    while (r.length < rounds * F) {
      const i = r.length, j = i % F, round = (i / F) | 0, B = this.field[j].map(id => this.byId.get(id));
      const rnd = rng32((this.seed + round * 104729 + j * 7919) >>> 0);
      const side = (round + j) % 2;
      const res = side ? fight(B, A, rnd, this.syn) : fight(A, B, rnd, this.syn);
      const m = side ? -res.margin : res.margin;
      r.push((res.winner === side ? 1 : 0) + 0.5 * m);
      this.fights++;
      if (i % F === F - 1) yield 1;
    }
    let s = 0, w = 0; for (let i = 0; i < rounds * F; i++) { s += r[i]; if (r[i] > 0.5) w++; }
    L.score = s / (rounds * F); L.win = w / (rounds * F); L.rounds = rounds;
  }

  mk(ids) { return ids && ids.length === 5 && new Set(ids).size === 5 ? { ids, key: [...ids].sort().join() } : null; }
  uniq(list, seen = new Set()) { const out = []; for (const L of list) if (L && !seen.has(L.key)) { seen.add(L.key); out.push(L); } return out; }

  *race(cands, stages = this.stages) {
    let pool = cands;
    for (const [rounds, keep] of stages) {
      for (const L of pool) yield* this.evalTo(L, rounds);
      pool = [...pool].sort((a, b) => b.score - a.score).slice(0, keep);
    }
    return pool;
  }

  fill(ids) {
    const have = new Set(ids), out = [...ids];
    const cand = [...this.remaining].filter(id => !have.has(id))
      .map(id => ({ id, s: out.reduce((a, x) => a + (this.syn.get(pairKey(x, id)) || 0), 0), p: this.byId.get(id).strength }))
      .sort((a, b) => b.s - a.s || b.p - a.p);
    for (const { id } of cand) { if (out.length >= 5) break; out.push(id); }
    return out;
  }

  starts() {
    const rem = this.remaining, str = (id) => this.byId.get(id).strength, out = [];
    for (const g of this.groups) { const ids = g.ids.filter(id => rem.has(id)).sort((a, b) => str(b) - str(a)); if (ids.length >= 3) out.push(this.mk(this.fill(ids.slice(0, 5)))); }
    out.push(this.mk([...rem].sort((a, b) => str(b) - str(a)).slice(0, 5)));
    for (const ids of this.extraStarts) if (ids.every(id => rem.has(id))) out.push(this.mk(ids));
    return this.uniq(out);
  }

  moves(cur) {
    const rem = this.remaining, ids = cur.ids, inT = new Set(ids), str = (id) => this.byId.get(id).strength, out = [];
    const free = [...rem].filter(id => !inT.has(id));
    const synTo = (id, others) => others.reduce((a, x) => a + (this.syn.get(pairKey(x, id)) || 0), 0);
    // single swaps: candidates related to the team, plus the strongest free characters
    const related = free.filter(id => ids.some(x => this.syn.has(pairKey(x, id)))).sort((a, b) => synTo(b, ids) - synTo(a, ids) || str(b) - str(a)).slice(0, 45);
    const strong = free.sort((a, b) => str(b) - str(a)).slice(0, 20);
    const cand = [...new Set([...related, ...strong])];
    for (let i = 0; i < 5; i++) for (const c of cand) { const n = [...ids]; n[i] = c; out.push(this.mk(n)); }
    // group moves: replace the weakest outsiders with 2-3 more members of a group the team already has
    for (const g of this.groups) {
      const gs = new Set(g.ids), have = ids.filter(id => gs.has(id)), avail = g.ids.filter(id => rem.has(id) && !inT.has(id)).sort((a, b) => str(b) - str(a));
      if (!have.length || !avail.length) continue;
      const outsiders = ids.filter(id => !gs.has(id)).sort((a, b) => str(a) - str(b));
      for (let k = 2; k <= Math.min(3, avail.length, outsiders.length); k++) {
        const drop = new Set(outsiders.slice(0, k)); out.push(this.mk([...ids.filter(id => !drop.has(id)), ...avail.slice(0, k)]));
        // and dropping the outsiders with the least synergy to the group instead of the weakest
        const drop2 = new Set([...outsiders].sort((a, b) => synTo(a, have) - synTo(b, have)).slice(0, k));
        out.push(this.mk([...ids.filter(id => !drop2.has(id)), ...avail.slice(0, k)]));
      }
      if (have.length + avail.length >= 5) out.push(this.mk([...have, ...avail].sort((a, b) => str(b) - str(a)).slice(0, 5)));
    }
    return out;
  }

  *climb(start, slot = null) {
    let cur = start; const full = this.stages[this.stages.length - 1][0];
    yield* this.evalTo(cur, full);
    const seen = new Set([cur.key]);
    for (let step = 0; step < this.maxSteps; step++) {
      this.status = { phase: slot == null ? 'climbing' : 'checking', slot, step, cur: this.view(cur) };
      const mv = this.uniq(this.moves(cur), seen);
      if (!mv.length) break;
      const [top] = yield* this.race(mv);
      if (!top || top.score <= cur.score + this.margin) break;
      cur = top;
    }
    return cur;
  }

  allIds() { return this.chars.map(c => c.id); }
  poolAfter(k) { const used = new Set(this.locked.slice(0, k).flatMap(L => L.ids)); return new Set(this.allIds().filter(id => !used.has(id))); }

  *run() {
    yield* this.draftFrom(this.locked.length);
    this.done = true; if (!this.version) this.version = 1;
    if (!this.locked.length) return;
    // defend: challenge each slot in turn, forever; a replaced team re-drafts everything below it
    for (;;) {
      const k = this.nextSlot % this.locked.length;
      const changed = yield* this.challenge(k);
      if (changed) { this.changes++; yield* this.draftFrom(k + 1); this.version++; }
      this.nextSlot = k + 1;
      if (this.nextSlot >= this.locked.length) { this.nextSlot = 0; this.passes++; }
    }
  }

  newSeed() { this.seed = (this.baseSeed + ++this.challenges * 1000003) >>> 0; this.cache.clear(); }

  *challenge(k) {
    this.remaining = this.poolAfter(k);
    this.newSeed(); this.field = this.makePeerField();
    const old = this.locked[k], inc = this.mk(old.ids), full = this.stages[this.stages.length - 1][0];
    this.status = { phase: 'checking', slot: k, step: 0, cur: this.view({ ...inc, score: old.score, win: old.win }) };
    // the incumbent climbs again on new luck, and so does the best fresh starting point
    let best = yield* this.climb(inc, k);
    const st = this.starts().filter(x => x.key !== inc.key);
    if (st.length) { const [alt] = yield* this.race(st, [[1, 6], [4, 1]]); if (alt) { const r = yield* this.climb(alt, k); if (r.score > best.score) best = r; } }
    yield* this.evalTo(inc, full);
    const held = () => { old.defended = (old.defended || 0) + 1; this.status = { phase: 'checked', slot: k, step: 0, cur: null }; return false; };
    if (best.key === inc.key || best.score <= inc.score + this.margin) return held();
    // confirm on several new rounds of luck: near-equal teams shouldn't swap back and forth
    const b2 = this.mk(best.ids), i2 = this.mk(inc.ids); let sb = 0, si = 0, wb = 0;
    for (let c = 0; c < this.confirmSets; c++) {
      this.newSeed(); this.status = { phase: 'confirming', slot: k, step: c, cur: this.view(b2) };
      yield* this.evalTo(b2, full); yield* this.evalTo(i2, full); sb += b2.score; si += i2.score; wb += b2.win;
    }
    if ((sb - si) / this.confirmSets <= this.confirmMargin) return held();
    b2.score = sb / this.confirmSets; b2.win = wb / this.confirmSets;
    const topWin = yield* this.evalVs(b2.ids, this.topField, 6);
    this.locked[k] = { ids: b2.ids, score: b2.score, win: b2.win, topWin, peers: this.field.length, defended: 0, since: this.passes, replaced: (old.replaced || 0) + 1, prev: old.ids };
    this.locked.length = k + 1;
    return true;
  }

  *draftFrom(k) {
    this.locked.length = Math.min(this.locked.length, k);
    this.remaining = this.poolAfter(this.locked.length);
    this.drafting = true;
    while (this.remaining.size >= 5 && this.locked.length < this.maxTeams) {
      this.field = this.makePeerField(); this.cache.clear();
      this.status = { phase: 'starts', step: 0, cur: null };
      const st = this.starts();
      const best2 = yield* this.race(st, this.stages.slice(0, -1).map(([r, k], i, a) => [r, i === a.length - 1 ? 3 : k]));
      let best = null;
      for (const s of best2) { const r = yield* this.climb(s); if (!best || r.score > best.score) best = r; }
      if (!best) break;
      const topWin = yield* this.evalVs(best.ids, this.topField, 6);
      this.locked.push({ ids: best.ids, score: best.score, win: best.win, topWin, peers: this.field.length, defended: 0, since: this.passes });
      best.ids.forEach(id => this.remaining.delete(id));
      // cached results only matter within a slot: drop them to keep memory small
      this.cache.clear();
    }
    this.drafting = false;
  }

  // change how many teams to draft without starting over: fewer drops the extra teams, more drafts on from the last one
  setMax(n) {
    this.maxTeams = n > 0 ? n : Infinity;
    if (this.locked.length > this.maxTeams) this.locked.length = this.maxTeams;
    if (this.nextSlot >= this.locked.length) this.nextSlot = 0;
    this.remaining = this.poolAfter(this.locked.length);
    this.status = { phase: 'starting', step: 0, cur: null }; this.ended = false; this.version++;
    this.gen = this.run();
  }

  step(n = 100) {
    const target = this.fights + n;
    while (this.fights < target) { if (this.gen.next().done) { this.ended = true; break; } }
  }

  view(L) { return { defended: L.defended || 0, since: L.since || 0, replaced: L.replaced || 0, ids: L.ids, names: L.ids.map(id => this.byId.get(id)?.name || id), score: L.score, win: L.win, topWin: L.topWin, power: L.ids.reduce((s, id) => s + this.byId.get(id).strength, 0) }; }

  snapshot() {
    const names = (f) => f.map(ids => ids.map(id => this.byId.get(id)?.name || id));
    return { fights: this.fights, done: this.done, remaining: this.remaining.size, fieldSize: this.field.length, field: names(this.field), topField: names(this.topField),
      phase: this.status.phase, step: this.status.step, cur: this.status.cur, slot: this.status.slot ?? null, drafting: this.drafting,
      version: this.version, passes: this.passes, changes: this.changes, checks: this.challenges,
      locked: this.locked.map(L => this.view(L)) };
  }
  save() { return { locked: this.locked, fights: this.fights, field: this.topField, v: 3, challenges: this.challenges, nextSlot: this.nextSlot, passes: this.passes, version: this.version, changes: this.changes }; }
}

/**
 * Single-elimination bracket for drafted teams (seed 1 = first drafted). Top seeds get byes up to the next
 * power of two. Each match is `n` fights (sides alternate); a tie goes to one grudge match.
 */
export function runBracket({ chars, teams, lineups, n = 100, seed = 7 }) {
  setKnownTraits([...chars.flatMap(c => c.traits || []), ...teams.map(t => t.name)]);
  fitStats(chars);
  const byId = new Map(chars.map(c => [c.id, c])), syn = synergyTable(teams);
  const N = lineups.length; if (N < 2) return { rounds: [], champion: N ? 1 : null };
  let P = 1; while (P < N) P *= 2;
  let order = [1]; while (order.length < P) { const m = order.length * 2; order = order.flatMap(s => [s, m + 1 - s]); }
  const team = (s) => lineups[s - 1].map(id => byId.get(id)).filter(Boolean);
  let alive = order.map(s => (s <= N ? s : null)), mi = 0;
  const rounds = [];
  while (alive.length > 1) {
    const round = [], next = [];
    for (let i = 0; i < alive.length; i += 2) {
      const a = alive[i], b = alive[i + 1];
      if (a == null || b == null) { round.push({ a, b, bye: true, w: a ?? b }); next.push(a ?? b); continue; }
      const rnd = rng32((seed + 7919 * ++mi) >>> 0), A = team(a), B = team(b);
      let wa = 0;
      for (let k = 0; k < n; k++) { const r = k % 2 ? fight(B, A, rnd, syn) : fight(A, B, rnd, syn); if (r.winner === k % 2) wa++; }
      let w = wa * 2 > n ? a : wa * 2 < n ? b : null, grudge = false;
      if (w == null) { grudge = true; const r = fight(A, B, rnd, syn); w = r.winner === 0 ? a : b; }
      round.push({ a, b, wa, wb: n - wa, n, grudge, w });
      next.push(w);
    }
    rounds.push(round); alive = next;
  }
  return { rounds, champion: alive[0], size: P, teams: N };
}
