// Turns MSF ability descriptions (text from the official API) into actions
// the fight simulator can run.
//
// Ability text is written for players, not machines, so this reads the common
// patterns ("Attack primary target for 300% Piercing", "Apply 2 Bleed",
// "Heal all allies for 20% Max Health", "If an X ally...", "For each X ally...",
// "On Crit, ...") and reports every line it could not read, so coverage is
// visible and can be improved. Mode-only lines ("In War, ...") are skipped
// because the sim models a general arena-style fight.

export const POSITIVE = ['Offense Up', 'Defense Up', 'Speed Up', 'Regeneration', 'Deflect', 'Evade', 'Taunt', 'Counter',
  'Immunity', 'Stealth', 'Assist Now', 'Safeguard', 'Charged', 'Deathproof'];
export const NEGATIVE = ['Offense Down', 'Defense Down', 'Slow', 'Bleed', 'Stun', 'Ability Block', 'Heal Block', 'Blind',
  'Disrupted', 'Vulnerable', 'Exposed', 'Trauma', 'Silence', 'Defense Down'];
const EFFECTS = [...new Set([...POSITIVE, ...NEGATIVE])].sort((a, b) => b.length - a.length);
const FLIP = { 'Offense Up': 'Offense Down', 'Defense Up': 'Defense Down', 'Speed Up': 'Slow', Regeneration: 'Bleed',
  Deflect: 'Vulnerable', Evade: 'Blind', Immunity: 'Disrupted' };
export const isPositive = (e) => POSITIVE.includes(e);

const MODES = /^(?:in|during|while in)\s+(?:war|raids?|crucible|arena|battleworld|incursion|scourge|cosmic crucible|dark dimension|blitz|campaigns?|events?|legendary|alliance war|doom|challenges?)\b/i;
const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, all: 99 };
const n = (s) => (s == null ? 1 : NUM[String(s).toLowerCase()] ?? (parseInt(s, 10) || 1));

// Text → target code.
function target(t, fallback) {
  if (!t) return fallback;
  t = t.toLowerCase();
  if (/primary target and (?:all )?adjacent|primary and adjacent/.test(t)) return 'primaryAdj';
  if (/adjacent/.test(t)) return 'adjacent';
  if (/all enem/.test(t)) return 'enemies';
  if (/random enem/.test(t)) return 'randomEnemy';
  if (/most injured ally|lowest health ally/.test(t)) return 'injuredAlly';
  if (/all allies|allies/.test(t)) return /other/.test(t) ? 'otherAllies' : 'allies';
  if (/self|this character|themselves|himself|herself|itself/.test(t)) return 'self';
  if (/primary|target|them|enemy/.test(t)) return 'primary';
  return fallback;
}

// The longest known trait named in a phrase.
function findTrait(phrase, traits) {
  const p = ' ' + phrase.toLowerCase().replace(/[^a-z0-9.\- ]/g, ' ') + ' ';
  let best = null;
  for (const t of traits) {
    const k = ' ' + t.toLowerCase() + ' ', ks = ' ' + t.toLowerCase() + 's ';
    if ((p.includes(k) || p.includes(ks)) && (!best || t.length > best.length)) best = t;
  }
  return best;
}

// Leading condition of a sentence: returns { cond, rest } or null.
function condition(s, traits) {
  let m;
  if ((m = s.match(/^on crit(?:ical)?,?\s*(.*)$/i))) return { cond: { k: 'crit' }, rest: m[1] };
  if ((m = s.match(/^for each\s+(.+?)\s+(ally|allies|enemy|enemies)\b[^,]*,\s*(.*)$/i))) {
    const tr = findTrait(m[1], traits); if (!tr && !/other|living/.test(m[1])) return { cond: { k: 'unknown' }, rest: m[3] };
    return { cond: { k: 'forEach', who: /enem/.test(m[2]) ? 'enemy' : 'ally', trait: tr }, rest: m[3] };
  }
  if ((m = s.match(/^if\s+(.+?),\s*(.*)$/i))) {
    const c = m[1], rest = m[2];
    if (/\b(?:this character|self) is (?:a |an )?/i.test(c)) { const tr = findTrait(c, traits); return { cond: tr ? { k: 'self', trait: tr } : { k: 'unknown' }, rest }; }
    if (/target|enemy|enemies/i.test(c) && !/ally|allies/i.test(c)) {
      const tr = findTrait(c, traits);
      if (tr) return { cond: { k: 'target', trait: tr }, rest };
      const ef = EFFECTS.find(e => c.toLowerCase().includes(e.toLowerCase()));
      if (ef) return { cond: { k: 'targetHas', effect: ef }, rest };
      return { cond: { k: 'unknown' }, rest };
    }
    if (/all(?:y|ies)/i.test(c)) {
      const tr = findTrait(c, traits); const cnt = c.match(/(\d+)\+?\s|at least (\d+)/i);
      return { cond: tr ? { k: 'ally', trait: tr, min: cnt ? +(cnt[1] || cnt[2]) : 1 } : { k: 'unknown' }, rest };
    }
    return { cond: { k: 'unknown' }, rest };
  }
  if ((m = s.match(/^(?:when|whenever|after|before)\s+/i))) return { cond: { k: 'unknown' }, rest: '' };
  return null;
}

// One clause → list of ops (empty if not understood).
function clause(s, ctx) {
  const out = [];
  let m;
  s = s.trim().replace(/\.$/, '');
  if (!s) return out;
  // Attack ... for N% Damage/Piercing [+ N additional time(s)] [x N]
  if ((m = s.match(/^attack\s+(.+?)\s+for\s+(\d+)%\s*(damage|piercing)?(.*)$/i))) {
    const extra = m[4].match(/\+\s*(\d+|an?|one|two)\s+additional\s+times?/i) || m[4].match(/(\d+)\s+times/i);
    out.push({ op: 'attack', to: target(m[1], 'primary'), pct: +m[2], pierce: /piercing/i.test(m[3] || ''), hits: extra ? 1 + n(extra[1]) - (/times/.test(extra[0]) && !/additional/.test(extra[0]) ? 1 : 0) : 1 });
    ctx.lastTarget = out[0].to; return out;
  }
  // Apply [N] Effect [for N turns] [to X]
  if ((m = s.match(/^(apply|gain|grant)\s+(?:\+?(\d+|an?|one|two|three)\s+)?(.+?)(?:\s+for\s+\d+\s+turns?)?(?:\s+to\s+(.+))?$/i))) {
    const ef = EFFECTS.find(e => m[3].toLowerCase().startsWith(e.toLowerCase()));
    if (ef) {
      const def = /gain/i.test(m[1]) ? 'self' : isPositive(ef) ? 'self' : (ctx.lastTarget || 'primary');
      out.push({ op: 'apply', effect: ef, count: n(m[2]), to: target(m[4], def) });
      return out;
    }
  }
  // Heal X for N% [of this character's] Max Health
  if ((m = s.match(/^heal\s+(.+?)\s+for\s+(\d+)%\s+(?:of\s+)?(this character's|their|its|the target's)?\s*max(?:imum)? health/i)))
    return [{ op: 'heal', to: target(m[1], 'self'), pct: +m[2], src: /this character/i.test(m[3] || '') ? 'self' : 'target' }];
  // Barrier X for N% ...
  if ((m = s.match(/^barrier\s+(.+?)\s+for\s+(\d+)%\s+(?:of\s+)?(this character's|their|its)?\s*max(?:imum)? health/i)))
    return [{ op: 'barrier', to: target(m[1], 'self'), pct: +m[2], src: /this character/i.test(m[3] || '') ? 'self' : 'target' }];
  // Speed bar
  if ((m = s.match(/^(?:gain|fill)\s+(?:(.+?)'?s?\s+)?(?:\+?(\d+)%\s+speed bar|speed bar by\s+(\d+)%)/i)))
    return [{ op: 'tm', to: target(m[1], 'self'), pct: +(m[2] || m[3]) }];
  if ((m = s.match(/^(?:reduce|drain|remove)\s+(?:(.+?)'?s?\s+)?speed bar by\s+(\d+)%/i)) || (m = s.match(/^(?:reduce|drain)\s+(\d+)%\s+speed bar(?:\s+from\s+(.+))?/i))) {
    const pct = /^\d+$/.test(m[1] || '') ? +m[1] : +m[2]; const who = /^\d+$/.test(m[1] || '') ? m[2] : m[1];
    return [{ op: 'tm', to: target(who, 'primary'), pct: -pct }];
  }
  // Flip / clear effects
  if ((m = s.match(/^flip\s+(\d+|all|an?|one|two|three)\s+positive effects?(?:\s+(?:on|from)\s+(.+))?/i)))
    return [{ op: 'flip', n: n(m[1]), to: target(m[2], ctx.lastTarget || 'primary') }];
  if ((m = s.match(/^(?:clear|remove|dispel)\s+(\d+|all|an?|one|two|three)\s+(positive|negative) effects?(?:\s+from\s+(.+))?/i)))
    return [{ op: 'clear', n: n(m[1]), kind: m[2].toLowerCase() === 'positive' ? 'pos' : 'neg', to: target(m[3], m[2].toLowerCase() === 'positive' ? (ctx.lastTarget || 'primary') : 'self') }];
  // Assists
  if ((m = s.match(/^call\s+(?:(\d+|an?|one|two)\s+)?(?:random\s+)?(.*?)\s*all(?:y|ies)\s+to assist/i))) {
    const tr = m[2] ? findTrait(m[2], ctx.traits) : null;
    return [{ op: 'assist', n: n(m[1]), trait: tr }];
  }
  // Revive
  if ((m = s.match(/^revive\s+(.+?)\s+with\s+(\d+)%\s+health/i))) return [{ op: 'revive', pct: +m[2], to: target(m[1], 'injuredAlly') }];
  return out;
}

/**
 * Parse one ability's description.
 * Returns { steps: [{ when, cond, ops }], skipped: [mode-only lines], unread: [lines not understood] }.
 */
export function parseAbility(text, traits = [], kind = 'basic') {
  const steps = [], skipped = [], unread = [];
  if (!text) return { steps, skipped, unread };
  const ctx = { traits, lastTarget: null };
  let header = null; // "ON CRIT:" / "In War:" style header applies to the following lines
  const lines = String(text).replace(/<[^>]+>/g, '').replace(/\r/g, '').split(/\n+/).map(l => l.trim()).filter(Boolean);
  for (let line of lines) {
    if (/:$/.test(line)) { header = line.slice(0, -1); continue; }
    let base = null;
    if (header) {
      if (MODES.test(header)) { skipped.push(line); continue; }
      const hc = condition(header + ', x', traits); base = hc ? hc.cond : null;
    }
    // split into sentences, keep "x. y" apart but not "2.5"
    for (let sent of line.split(/(?<=[a-z%)])\.\s+/i)) {
      sent = sent.trim(); if (!sent) continue;
      if (MODES.test(sent)) { skipped.push(sent); continue; }
      let when = kind === 'passive' ? 'turnStart' : 'use';
      let m;
      if ((m = sent.match(/^(?:at the start of (?:the )?battle|on spawn|on (?:battle )?start),?\s*(.*)$/i))) { when = 'battleStart'; sent = m[1]; }
      else if ((m = sent.match(/^at the start of (?:this character's|each of this character's|their) turns?,?\s*(.*)$/i))) { when = 'turnStart'; sent = m[1]; }
      let cond = base; const c = condition(sent, traits);
      if (c) { cond = c.cond; sent = c.rest; }
      if (cond?.k === 'unknown') { unread.push(sent || line); continue; }
      // a sentence can chain clauses: "Attack X for 200% Piercing and apply Slow"
      const parts = sent.split(/,?\s+(?:and|then)\s+(?=(?:apply|gain|heal|barrier|flip|clear|remove|call|attack|reduce|fill)\b)/i);
      const ops = []; let bad = false;
      for (const p of parts) { const o = clause(p, ctx); if (!o.length) { bad = true; break; } ops.push(...o); }
      if (bad || !ops.length) { unread.push(sent); continue; }
      steps.push({ when, cond, ops });
    }
  }
  return { steps, skipped, unread };
}

/** Parse a whole kit { basic, special, ultimate, passive } of { name, text, start, cost }. */
export function parseKit(kit, traits = []) {
  if (!kit) return null;
  const out = {}; let read = 0, total = 0;
  for (const k of ['basic', 'special', 'ultimate', 'passive']) {
    const a = kit[k]; if (!a) continue;
    const p = parseAbility(a.text, traits, k);
    out[k] = { name: a.name, start: a.start ?? (k === 'basic' ? 0 : 2), cost: a.cost ?? (k === 'basic' ? 0 : k === 'special' ? 3 : 5), ...p };
    read += p.steps.length; total += p.steps.length + p.unread.length;
  }
  out.coverage = total ? read / total : 0;
  return out;
}
