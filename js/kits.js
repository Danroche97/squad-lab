// Turns MSF ability descriptions (text from the official API) into actions
// the fight simulator can run.
//
// Ability text is written for players, not machines. This reads the common
// patterns seen in real kits:
//   "Attack primary target for 300% Piercing + apply 2 Bleed"
//   "Bonus Attack 2 times for 150% Piercing", "Chain to 1 adjacent target for 200% damage"
//   "On Turn, heal self for 20% of this character's Max Health"
//   "GAMMA allies gain +30% Max Health", "Gain +30% Focus for each GAMMA ally"
//   "50% chance to gain Counter", "If a GAMMA ally..., ", "On Crit, apply Bleed"
//   "On Spawn:" / "On Turn:" headers followed by "> bullet" lines
// Every line it can't read is reported, so coverage is visible and can grow.
// Mode-only lines ("In WAR, ...") are skipped: the sim is an arena-style fight.

export const POSITIVE = ['Offense Up', 'Defense Up', 'Speed Up', 'Regeneration', 'Deflect', 'Evade', 'Taunt', 'Counter',
  'Immunity', 'Stealth', 'Assist Now', 'Safeguard', 'Charged', 'Deathproof', 'Revive Once', 'Vitality', 'Blessed', 'Exploit', 'Minor Deflect', 'Minor Offense Up', 'Minor Defense Up', 'Minor Regeneration', 'Binary', 'Empowered', 'Infinity Stone', 'Eternal Saga', 'Repair', 'Anti-Sound Mode', 'Stealth Mode'];
export const NEGATIVE = ['Offense Down', 'Defense Down', 'Slow', 'Bleed', 'Stun', 'Ability Block', 'Heal Block', 'Blind',
  'Disrupted', 'Vulnerable', 'Exposed', 'Trauma', 'Silence', 'Daze', 'Minor Defense Down', 'Minor Offense Down', 'Unstable Singularity'];
const EFFECTS = [...new Set([...POSITIVE, ...NEGATIVE])].sort((a, b) => b.length - a.length);
export const isPositive = (e) => POSITIVE.includes(e);
// special effects: listed as positive so they count as buffs, but generic "clear / flip / steal / copy positive effects"
// can't touch them (Infinity Stones, Charged…); only abilities that name them can
export const SPECIAL_FX = new Set(['Infinity Stone', 'Charged', 'Binary', 'Eternal Saga', 'Anti-Sound Mode', 'Stealth Mode', 'Revive Once', 'Vulnerable', 'Exposed']);
export const isClearablePos = (e) => POSITIVE.includes(e) && !SPECIAL_FX.has(e);
const effectAt = (s) => EFFECTS.find(e => s.toLowerCase().startsWith(e.toLowerCase()));

// Stats the sim models; others (Drain, Accuracy...) are recognised but have no effect.
export const STATS = { damage: 'damage', 'max health': 'hp', health: 'hp', speed: 'speed', 'crit chance': 'crit', 'crit damage': 'critDmg',
  focus: 'focus', resistance: 'resist', armor: 'armor', drain: null, 'block chance': 'block', 'block amount': 'blockAmt', 'dodge chance': 'dodge',
  'chance to counterattack': 'counter', accuracy: null, piercing: null, 'assist chance': null, 'dodge': 'dodge', 'extra focus': null, resist: 'resist', 'counterattack chance': 'counter', 'crit damage resistance': null };

const MODE_WORDS = 'defense(?!\\s+(?:up|down))|offense(?!\\s+(?:up|down))|war|war defense|war offense|raids?|crucible|crucible offense|crucible defense|arena|battleworld|incursion|scourge|cosmic crucible|dark dimension|blitz|campaigns?|events?|legendary|alliance war|doom|challenges?|domination';
const MODES = new RegExp(`^(?:>\\s*)?(?:in|on|during|while in)\\s+(?:${MODE_WORDS})\\b`, 'i');
const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, all: 99 };
const n = (s) => (s == null ? 1 : NUM[String(s).toLowerCase()] ?? (parseInt(String(s).replace(/,/g, ''), 10) || 1));
const VERBS = 'apply|gain|grant|clear|flip|heal|barrier|attack|bonus attack|call|reduce|fill|deal|chain|rebound chain|copy|transfer|prolong|generate|revive|steal|remove|lose|spread|drain|cleanse|mind control|summon|become';

// "+50% damage per YOUNG AVENGER ally" / "per negative effect on the target" / "per Charged" → scaling spec
function perSpec(t, T) {
  t = t.trim().replace(/\.$/, '');
  let m;
  if (/^(?:negative effects?|debuffs?)(?: on (?:the )?(?:primary )?target)?$/i.test(t)) return { k: 'targetNeg' };
  if (/^(?:each )?positive (?:and|or) (?:each )?negative effects? on (?:self|this character)$/i.test(t)) return { k: 'selfAll' };
  if (/^positive effects? on (?:self|this character)/i.test(t)) return { k: 'selfPos' };
  if (/^negative effects? removed$/i.test(t)) return { k: 'removed' };
  if (/^(?:effects?|positive (?:and|or) negative effects?) on (?:the )?(?:primary )?target$/i.test(t)) return { k: 'targetAll' };
  if (/^positive or negative effects? on self and (?:the )?(?:primary )?target$/i.test(t)) return { k: 'allFxSelfTarget' };
  if (/^enem(?:y|ies) (?:that ha(?:s|ve)|with) (?:any )?positive effects?$/i.test(t)) return { k: 'enemiesPos' };
  if (/^positive effects? on (?:an? |the )?(?:primary )?(?:target|enemy)$/i.test(t)) return { k: 'targetPos' };
  if (/^positive effects? on (?:the )?(?:primary )?target$/i.test(t)) return { k: 'targetPos' };
  if ((m = t.match(/^enem(?:y|ies) (?:with|that ha(?:s|ve)) (.+)$/i)) && effectAt(m[1])) return { k: 'enemiesFx', effect: effectAt(m[1]) };
  if ((m = t.match(/^(.+?) on (?:the )?(?:primary )?target$/i)) && effectAt(m[1])) return { k: 'targetFx', effect: effectAt(m[1]) };
  if ((m = t.match(/^(.+?)(?: on (?:self|this character))?$/i)) && effectAt(m[1]) && effectAt(m[1]).length >= m[1].length - 1) return { k: 'selfFx', effect: effectAt(m[1]) };
  if ((m = t.match(/^([A-Z][\w.'\-]*(?: [A-Z][\w.'\-]*)*(?:,? (?:or|and) [A-Z][\w.'\-]*(?: [A-Z][\w.'\-]*)*)*) all(?:y|ies)$/)) && !findTraits(m[1], T).length && /[a-z]/.test(m[1])) return { k: 'allyNamed', names: m[1].split(/,?\s+(?:or|and)\s+|,\s*/) };
  if ((m = t.match(/^(.+?)\s+(ally|allies|enemy|enemies)$/i))) { const tr = findTraits(m[1], T); if (tr.length || /^(?:other|living|non-summoned)$/i.test(m[1])) return { k: /enem/i.test(m[2]) ? 'enemyTraits' : 'allyTraits', traits: tr, ...(/^summoned\b/i.test(m[1]) ? { summoned: true } : {}) }; }
  return null;
}

// All known traits named in a phrase ("YOUNG AVENGER and HERO BRAWLER allies" → both).
export function findTraits(phrase, traits) {
  const p = ' ' + String(phrase).toLowerCase().replace(/[^a-z0-9.\- ]/g, ' ').replace(/\s+/g, ' ') + ' ';
  const hits = [];
  for (const t of traits) {
    const k = t.toLowerCase(), sing = k.replace(/s$/, '');
    for (const f of [k, k + 's', sing]) if (f.length > 1 && p.includes(' ' + f + ' ')) { hits.push(t); break; }
  }
  // drop traits contained in a longer hit ("Avenger" inside "Young Avenger")
  // spellings of the same trait ("Inhuman"/"Inhumans", "Gamma"/"GAMMA") are all kept so either one matches a character
  const key = (x) => x.toLowerCase().replace(/s$/, '');
  return hits.filter(h => !hits.some(o => key(o) !== key(h) && key(o).includes(key(h))));
}

// Text → { to, traits } target.
function target(t, fallback, traits) {
  if (!t) return { to: fallback };
  const s = t.toLowerCase();
  const tr = /all(?:y|ies)|enem/.test(s) && !/\bnon-/.test(s) ? findTraits(t, traits) : [];
  let to = fallback;
  if (/attacker|attacking (?:enemy|character)|killer|that enemy/.test(s)) return { to: 'source' };
  if (/\bsummoner\b/.test(s)) return { to: 'subject' };
  // "self, the most injured non-summoned ally, and the ally with the highest Damage": each listed target
  if (/^self(?:,| and) /.test(s) && !/allies|adjacent/.test(s)) { const sub = t.replace(/^self(?:,\s*|\s+and\s+)/i, '').split(/,\s*(?:and\s+)?|\s+and\s+/).filter(Boolean).map(x => target(x, traits, fallback)); if (sub.length && sub.every(x => x.to !== fallback && x.to !== 'self' && x.to !== 'primary')) return { to: 'list', parts: [{ to: 'self' }, ...sub] }; }
  if (/\bally with the (?:highest|most) damage/.test(s)) return { to: 'topDmgAlly' };
  { const nm = t.match(/^an? ([A-Z][\w.'\-]*(?: [A-Z][\w.'\-]*)*) ally$/); if (nm && /[a-z]/.test(nm[1]) && !findTraits(nm[1], traits).length) return { to: 'otherAllies', names: [nm[1]] }; } /* "a Cull Obsidian ally" */
  { const k = s.match(/^(?:(\d+|a|one) )?random adjacent (.*?)\s*all(?:y|ies)$/); if (k) { const tr2 = findTraits(k[2], traits); return { to: 'randomAdjAlly', pick: /^\d+$/.test(k[1] || '') ? +k[1] : 1, ...(tr2.length ? { traits: tr2 } : {}) }; } }
  if (/^(?:the )?primary target and (?:self|this character)$/.test(s)) return { to: 'list', parts: [{ to: 'primary' }, { to: 'self' }] };
  if (/^[A-Z][\w.'\-]*(?: [A-Z][\w.'\-]*)*$/.test(t) && !/^(?:Self|This|That|The|All|Each|Primary)\b/.test(t) && /[a-z]/.test(t)) return { to: 'otherAllies', names: [t] };
  if (/^(?:to |on )?(?:each|all|that) targets?$/.test(s)) return { to: fallback };
  { const k = s.match(/^(?:the )?(\d+) most injured (.*?)\s*allies$/); if (k) { const tr2 = findTraits(k[2], traits); return { to: 'injuredAlly', pick: +k[1], ...(tr2.length ? { traits: tr2 } : {}) }; } }
  if (/\bsummoned\b/.test(s) && !/non-summoned/.test(s) && !/enem/.test(s)) return { to: 'otherAllies', summoned: true };
  { const nm = t.match(/^all ([A-Z][\w.' -]+?) allies$/); if (nm && !findTraits(nm[1], traits).length) return { to: 'otherAllies', names: [nm[1]] }; }
  if (/most injured,? (?:non-summoned )?target/.test(s)) return { to: 'injuredEnemy' };
  { const nm = t.match(/^(?:to )?that ([A-Z][\w ]+)$/); if (nm && !findTraits(nm[1], traits).length) return { to: 'allies', names: [nm[1]] }; }
  if (/that (?:character|ally)|the (?:attacked|dead|killed) ally|this ally/.test(s)) return { to: 'subject' };
  if (/(?:enemy|character) with the (?:highest|most) damage/.test(s)) return { to: 'topDmgEnemy' };
  { const nm = t.match(/^(?:to )?all ([A-Z][^,]*?(?:, [A-Z][^,]*?)*,? and [A-Z][^,]*?) allies$/); if (nm && !tr.length) return { to: 'allies', names: nm[1].split(/,\s*(?:and\s+)?|\s+and\s+/).filter(Boolean) }; }
  if (/enemy with the (?:most|highest) speed bar/.test(s)) return { to: 'topTmEnemy' };
  if (/primary (?:target )?and (?:all )?(?:adjacent|secondary)|primary and adjacent|primary and secondary/.test(s)) to = 'primaryAdj';
  else if (/self and (?:all )?adjacent/.test(s)) to = 'selfAdj';
  else if (/adjacent .*all(?:y|ies)|adjacent all/.test(s)) to = 'adjAllies';
  else if (/adjacent|secondary/.test(s)) to = 'adjacent';
  else if (/all enem|each enem|enemies/.test(s)) to = 'enemies';
  else if (/(\d+) random (?:targets|enemies)/.test(s)) return { to: 'randomEnemy', pick: +s.match(/(\d+) random/)[1] };
  else if (/random enem/.test(s)) to = 'randomEnemy';
  else if (/(?:most injured|lowest health)(?: non-summoned)? enem/.test(s)) to = 'injuredEnemy';
  else if (/ally with the (?:least|lowest) speed bar/.test(s)) to = 'lowTmAlly';
  else if (/random (?:[\w.\- ]+ )?all(?:y|ies)/.test(s)) {
    { const nm = t.match(/random ([A-Z][\w.'\-]*(?: [A-Z(][\w.'()\-]*)*) all(?:y|ies)$/); if (nm && !tr.length && !/^[A-Z.\- ]+$/.test(nm[1])) { const k = s.match(/(\d+)(?:-(\d+))?\s+random/); return { to: 'randomAlly', pick: k ? +(k[2] || k[1]) : 1, orSelf: false, names: [nm[1]] }; } } const k = s.match(/(\d+)(?:-(\d+))?\s+random/); const out = { to: 'randomAlly', pick: k ? +(k[2] || k[1]) : 1, orSelf: /or self|self or/.test(s) }; return tr.length ? { ...out, traits: tr } : out; }
  else if (/most injured|lowest health/.test(s)) to = 'injuredAlly';
  else if (/self and (?:all )?.*all(?:y|ies)/.test(s)) to = 'allies';
  else if (/all(?:y|ies)/.test(s)) to = /other|non-self/.test(s) || !/\b(?:self|this character|themselves|himself|herself|itself)\b/.test(s) ? 'otherAllies' : 'allies'; /* "all allies" never includes the character; "self and all allies" does */
  else if (/self|this character|themselves|himself|herself|itself/.test(s)) to = 'self';
  else if (/primary|target|them|enemy|that character/.test(s)) to = 'primary';
  const out = tr.length ? { to, traits: tr } : { to }; if (to === 'injuredAlly' && /non-summoned/.test(s)) out.nonSummoned = true;
  if (new Set(tr.map(x => x.toUpperCase())).size > 1 && compound(t)) out.allTraits = true; /* "all HERO COSMIC allies": both traits */
  return out;
}

// "+N% Damage and +5% Max Health" → [{ stat, pct, key }]
function statList(s) {
  const out = [];
  for (const m of s.matchAll(/\+?(\d+)%\s+([a-z][a-z ]*?)(?=\s*(?:,|\band\b|\+|$|\bfor each\b|\bper\b|\bagainst\b|\bwhile\b|\bwhen\b|\.))/gi)) {
    let name = m[2].toLowerCase().trim().replace(/^(?:additional|extra)\s+/, '');
    const names = name.split(/\s+and\s+/);
    for (const nm of names) { if (nm in STATS) out.push({ stat: nm, key: STATS[nm], pct: +m[1] }); else return null; }
  }
  // "+20% Armor and Resistance"
  return out.length ? out : null;
}

// One condition phrase ("this character's Health is greater than 80% and he is not Charged") → cond or null.
const HP_DIR = (w) => (/above|greater|over|more/i.test(w) ? 'above' : 'below');
const effList = (t) => { const p = t.split(/\s*(?:,|\bor\b|\band\b)\s*/).filter(Boolean).map(x => x.replace(/^(?:in|an?)\s+/i, '').replace(/^ability blocked$/i, 'Ability Block').replace(/^stunned$/i, 'Stun').replace(/^blinded$/i, 'Blind').replace(/^silenced$/i, 'Silence').replace(/^taunting$/i, 'Taunt')); const e = p.map(effectAt); return e.length && e.every((x, i) => x && x.length >= p[i].length - 1) ? e : null; };
function subCond(c, traits) {
  c = c.trim().replace(/[,:]$/, '');
  let m;
  if (/exhausted/i.test(c) && /\bnot\b/i.test(c)) return { k: 'always' }; // game-mode fatigue never applies in the sim
  // "has no Charged" / "no Charged": lacks it (must come before the "has X" rules, which would read it the other way round)
  if ((m = c.match(/^(?:(?:this character|self|he|she|they)\s+)?(?:has\s+|have\s+)?no ([A-Z][\w ]+)$/i)) && effList(m[1])) return { k: 'selfLacks', effects: effList(m[1]) };
  // "no enemy has Exposed": nobody on the other side has it
  if ((m = c.match(/^no enem(?:y|ies) ha(?:s|ve) ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'not', c: { k: 'enemyHas', effect: effectAt(m[1]) } };
  // "primary target has Offense Down, Defense Down, and Slow": every effect on the target (each one, not the last on self)
  if ((m = c.match(/^(?:the )?(?:primary )?target(?:s)? (?:has|have|that have) ((?:[A-Z][\w ]+?, )+(?:and |or )?[A-Z][\w ]+)$/)) && effList(m[1])?.length > 1) { const L = effList(m[1]); return /\bor\b/.test(m[1]) ? { k: 'any', conds: L.map(e => ({ k: 'targetHas', effect: e })) } : { k: 'all', conds: L.map(e => ({ k: 'targetHas', effect: e })) }; }
  if (/\sand\s/i.test(c) && !/\bor more\b.*\band\b/i.test(c)) {
    const parts = c.split(/\s+and\s+/i).map(x => subCond(x, traits));
    if (parts.every(Boolean)) return { k: 'all', conds: parts };
  }
  c = c.replace(/^this character's health is greater than/i, 'this character is above').replace(/^this character's health is less than/i, 'this character is below');
  c = c.replace(/^(?:this character's )?health is (\d+)% or (lower|less|higher|more)$/i, (x, p, w) => `this character is ${/low|less/i.test(w) ? 'below' : 'above'} ${p}%`).replace(/^this character's health is (above|below)/i, 'this character is $1')
    .replace(/^already at max(?:imum)? health$/i, 'this character is above 99%');
  if ((m = c.match(/^this character has (\d+)% or more barrier$/i))) return { k: 'selfBarrier', pct: +m[1] };
  c = c.replace(/\b(?:at or above|greater (?:than )?or equal to)\b/i, 'above').replace(/\b(?:at or below|less (?:than )?or equal to)\b/i, 'below');
  if ((m = c.match(/^(?:(?:this character|self|he|she|they)(?:'s health)?\s+(?:is\s+|are\s+)?)?(above|below|greater than|less than|over|under)\s+(\d+)%(?:\s+(?:max(?:imum)?\s+)?health)?$/i))) return { k: 'selfHp', dir: HP_DIR(m[1]), pct: +m[2] };
  if ((m = c.match(/^(?:the )?(?:primary )?target(?:'s health)? is (above|below|greater than|less than) (\d+)%/i))) return { k: 'targetHp', dir: HP_DIR(m[1]), pct: +m[2] };
  if ((m = c.match(/^(?:(?:this character|self|he|she|they)\s+)?(?:is not|does not have|doesn't have|not)\s+(?:in\s+)?(.+)$/i)) && effList(m[1])) return { k: 'selfLacks', effects: effList(m[1]) };
  if ((m = c.match(/^(?:this character|self) (has|does not have) barrier$/i))) return { k: 'selfBarrier', not: /not/i.test(m[1]) };
  if ((m = c.match(/^this character has at least (\d+|one|two|three) all(?:y|ies)$/i))) return { k: 'ally', traits: [], min: n(m[1]) };
  if ((m = c.match(/^(?:this character's )?health is full(?: at the start of (?:a|the) match)?$/i))) return { k: 'always', when: 'battleStart' };
  if ((m = c.match(/^(?:this character|self) has (?:an?|any) (negative|positive) effects?$/i))) return { k: 'selfAnyFx', kind: /pos/i.test(m[1]) ? 'pos' : 'neg' };
  if ((m = c.match(/^(?:this character |self )?has (\d+) or more (.+)$/i)) && effList(m[2])) return { k: 'selfHas', effect: effList(m[2])[0], min: +m[1] };
  if ((m = c.match(/^(?:(?:this character|self|he|she)\s+(?:already\s+)?(?:has|had|is)\s+|in\s+)?(.+)$/i)) && effList(m[1])) { const e = effList(m[1]); return e.length > 1 ? { k: 'selfHasAny', effects: e } : { k: 'selfHas', effect: e[0] }; }
  if ((m = c.match(/^(?:the )?(?:primary )?target has no (negative|positive) effects?(?: at the end of this turn)?$/i))) return { k: 'targetAnyFx', kind: /pos/i.test(m[1]) ? 'pos' : 'neg', not: true };
  if ((m = c.match(/^(?:this character|self) (?:does not have|has no) (?:any )?(negative|positive) effects?$/i))) return { k: 'selfAnyFx', kind: /pos/i.test(m[1]) ? 'pos' : 'neg', not: true };
  if ((m = c.match(/^an ally ([A-Z][\w ]+?) (?:has|is) (?:at )?(below |above )?(\d+)% (?:[Mm]ax(?:imum)? )?[Hh]ealth(?: or (greater|higher|more|lower|less))?$/))) return { k: 'allyNameHp', name: m[1], dir: /below|lower|less/i.test((m[2] || '') + (m[4] || '')) ? 'below' : 'above', pct: +m[3] };
  if ((m = c.match(/^(?:that ally|the ally that dropped below \d+% [Hh]ealth) was ([A-Z][\w ]+)$/))) return { k: 'subjectName', name: m[1] };
  if ((m = c.match(/^(?:the )?(?:primary )?target has barrier$/i))) return { k: 'targetBarrier' };
  if ((m = c.match(/^that enemy has barrier$/i))) return { k: 'subjectBarrier' };
  if (/,? or /.test(c) && /,\s*or /.test(c) && !/^[A-Z][\w.'\- ]+, /.test(c)) { const parts = c.split(/,\s*or\s+/).map(x => subCond(x, traits)); if (parts.length > 1 && parts.every(Boolean)) return { k: 'any', conds: parts }; }
  if ((m = c.match(/^an? ([A-Z][\w.'()\- ]+?) ally$/)) && !findTraits(m[1], traits).length) return { k: 'allyName', name: m[1].replace(/\s*\(.*\)$/, '') };
  if ((m = c.match(/^that (?:character|ally) is (above|below) (\d+)% health$/i))) return { k: 'subjectHp', dir: m[1].toLowerCase(), pct: +m[2] };
  if ((m = c.match(/^((?:[A-Z][\w.'\-]*(?: [A-Z][\w.'\-]*)*,? )*(?:or |and )?[A-Z][\w.'\- ]+?) is an? enemy$/))) return { k: 'enemyName', names: m[1].split(/,\s*(?:or\s+|and\s+)?|\s+or\s+/).filter(Boolean) };
  if (/^there are no (?:non-summoned |living )?allies$/i.test(c)) return { k: 'noAllies' };
  if ((m = c.match(/^([A-Z][\w.'\-]*(?: [A-Z][\w.'()\-]*)*) or ([A-Z][\w.'()\- ]+?) is an? (?:active )?ally$/))) return { k: 'allyName', names: [m[1], m[2]] };
  if ((m = c.match(/^((?:[A-Z][\w.'\-]*(?: [A-Z][\w.'\-]*)*, )+(?:or |and )?[A-Z][\w.'\- ]+?) is an? (?:active )?ally$/))) return { k: 'allyName', names: m[1].split(/,\s*(?:or\s+|and\s+)?/).filter(Boolean) };
  if (/^this character has no allies$/i.test(c)) return { k: 'noAllies' };
  if ((m = c.match(/^this character or any ally has ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'anyAllyHas', effect: effectAt(m[1]) };
  if ((m = c.match(/^no (?:targets|enemies) have ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'noEnemyHas', effect: effectAt(m[1]) };
  if ((m = c.match(/^the character that died was an? (.+?)(?: character)?$/i)) && findTraits(m[1], traits).length) return { k: 'subjectTr', traits: findTraits(m[1], traits) };
  if (/^this character is not at full energy$/i.test(c)) return { k: 'notFullEnergy' };
  if (/^they have a positive effect$/i.test(c)) return { k: 'always' };
  if ((m = c.match(/^this character has (\d+) (.+?) allies$/i)) && findTraits(m[2], traits).length) return { k: 'ally', traits: findTraits(m[2], traits), min: +m[1] };
  if ((m = c.match(/^with (\d+) or more (.+?) allies$/i)) && findTraits(m[2], traits).length) return { k: 'ally', traits: findTraits(m[2], traits), min: +m[1], ...(/^summoned\b/i.test(m[2]) ? { summoned: true } : {}) };
  if ((m = c.match(/^any enem(?:y|ies) ha(?:s|ve) ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'enemyHas', effect: effectAt(m[1]) };
  if ((m = c.match(/^there (?:is|are) more than (\d+) (?:non-summoned )?enem(?:y|ies)$/i))) return { k: 'enemyCount', min: +m[1] + 1 };
  if ((m = c.match(/^this character and all allies have ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'allAllies', effect: effectAt(m[1]) };
  if ((m = c.match(/^there are no (.+?) allies to revive$/i))) return { k: 'noDead', traits: findTraits(m[1], traits) };
  if ((m = c.match(/^(?:this character )?does not have an? (?:summoned )?([A-Z][\w.' -]+?) ally$/))) return { k: 'not', c: { k: 'allyName', name: m[1] } };
  if ((m = c.match(/^the first time this character has no ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'all', conds: [{ k: 'selfLacks', effects: [effectAt(m[1])] }, { k: 'once' }] };
  if ((m = c.match(/^(?:this character )?has at least (\d+) ([A-Z][\w ]+?)s?$/i)) && effectAt(m[2])) return { k: 'selfHas', effect: effectAt(m[2]), min: +m[1] };
  if ((m = c.match(/^the attacked (?:character|ally) (?:had|has) ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'subjectHas', effect: effectAt(m[1]) };
  if ((m = c.match(/^they do not currently have ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'selfAtMost', effect: effectAt(m[1]), n: 1 };
  if (/^(?:any )?negative effects were flipped$/i.test(c)) return { k: 'always' };
  if ((m = c.match(/^at max(?:imum)? ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'selfHas', effect: effectAt(m[1]), min: 5 };
  if ((m = c.match(/^no other ally has ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return { k: 'noAllyHas', effect: effectAt(m[1]) };
  if ((m = c.match(/^this character has (\d+) or more (.+?)$/i)) && findTraits(m[2], traits).length && !effList(m[2])) return { k: 'ally', traits: findTraits(m[2], traits), min: +m[1], ...(/^summoned\b/i.test(m[2]) ? { summoned: true } : {}) };
  if (/^this character's health is not full$/i.test(c)) return { k: 'selfHp', dir: 'below', pct: 100 };
  if ((m = c.match(/^there(?:'s| is) an? (.+?) enemy$/i)) && findTraits(m[1], traits).length) return { k: 'enemyTr', traits: findTraits(m[1], traits) };
  if (/^(?:the )?primary target is killed$/i.test(c)) return { k: 'targetDead' };
  if ((m = c.match(/^(?:the )?(?:primary )?target has (?:an?|any) (negative|positive) effects?$/i))) return { k: 'targetAnyFx', kind: /pos/i.test(m[1]) ? 'pos' : 'neg' };
  if ((m = c.match(/^(?:the |any )?(?:primary )?(?:target|enemy) (?:is|has) (?:an? )?(.+)$/i))) { const e = effList(m[1]); if (e) return { k: 'targetHas', effect: e[0] }; const tr = findTraits(m[1], traits); if (tr.length) return { k: 'target', traits: tr }; }
  if ((m = c.match(/^that (?:ally|enemy|character) (is|has) (?:an? )?(.+)$/i))) {
    const e = effList(m[2]); if (e) return { k: 'subjectHas', effect: e[0] };
    const tr = findTraits(m[2], traits); if (tr.length && /is/i.test(m[1])) return { k: 'subjectTr', traits: tr };
  }
  if ((m = c.match(/^(?:this character has )?(\d+) or more (.+?) all(?:y|ies)$/i))) { const tr = findTraits(m[2], traits); if (tr.length) return { k: 'ally', traits: tr, min: +m[1], ...(/^summoned\b/i.test(m[2]) ? { summoned: true } : {}) }; }
  if ((m = c.match(/^at least (\w+) all(?:y|ies) (?:is|are) (?:an? )?(.+)$/i))) { const tr = findTraits(m[2], traits); if (tr.length) return { k: 'ally', traits: tr, min: n(m[1]) }; }
  if ((m = c.match(/^([A-Z][\w.'\- ]+?) is an? (?:active )?ally$/)) && !findTraits(m[1], traits).length) return { k: 'allyName', name: m[1].trim() };
  return null;
}

// Leading condition of a sentence: { cond, rest } or null.
// two or more traits written together with no "and"/"or"/comma ("HERO COSMIC allies"): a character must have all of them
const compound = (t) => { const m = String(t).match(/\b((?:[A-Z][A-Z.\-]+ )+[A-Z][A-Z.\-]+) (?:all(?:y|ies)|enem(?:y|ies)|characters?)\b/); return !!m && !/\b(?:OR|AND)\b|,/.test(m[1]); };
function condition(s, traits) {
  // "if this character has 2 or more X-MEN allies, or an Omega Red (Phoenix Force) ally, ...": either one
  { const m = s.match(/^if this character has (\d+) or more (.+?) allies, or an? ([A-Z][^,]+?) ally,\s*(.*)$/i), tr = m && findTraits(m[2], traits); if (tr?.length) return { cond: { k: 'any', conds: [{ k: 'ally', traits: tr, min: +m[1] }, { k: 'allyName', names: [m[3]] }] }, rest: m[4] }; }
  const r = condition0(s, traits), c = r?.cond, ph = s.match(/\b(?:is|are) an? ((?:[A-Z][A-Z.\-]+ )+[A-Z][A-Z.\-]+)\b/) || s.match(/\ban? ((?:[A-Z][A-Z.\-]+ )+[A-Z][A-Z.\-]+) (?:is|are) an? ally\b/) || s.match(/\b\d+ or more ((?:[A-Z][A-Z.\-]+ )+[A-Z][A-Z.\-]+) allies\b/);
  if (c && /^(?:ally|target|self)$/.test(c.k) && new Set((c.traits || []).map(x => x.toUpperCase())).size > 1 && ph && !/\b(?:OR|AND)\b/.test(ph[1])) c.allTraits = true;
  return r;
}
function condition0(s, traits) {
  let m;
  // "if primary target has A, B, and C, …" → each effect checked on the target (an "or" list: either)
  s = s.replace(/^if (?:the )?(?:primary )?target(?:s)? (?:has|have) ((?:[A-Z][\w ]+?, )+(?:and |or )?[A-Z][\w ]+?|[A-Z][\w ]+? (?:and|or) [A-Z][\w ]+?),\s*/i, (x, list) => { const L = effList(list); if (!L || L.length < 2) return x; const or = /\bor\b/.test(list); return 'if ' + L.map(e => 'the primary target has ' + e).join(or ? ', or ' : ' and ') + ', '; });
  if ((m = s.match(/^[Ii]f ((?:[A-Z][\w.'\-]*(?: [A-Z][\w.'()\-]*)*, )*(?:[A-Z][\w.'\-]*(?: [A-Z][\w.'()\-]*)*,? )(?:or |and )[A-Z][\w.'()\- ]+? is an? (?:active )?(?:enemy|ally)),\s*(.*)$/))) { const c = subCond(m[1], traits); if (c) return { cond: c, rest: m[2] }; }
  if ((m = s.match(/^[Ii]f this character has (\d+) (?:or more )?((?:[A-Z][A-Z.\- ]+,\s*)+(?:or\s+)?[A-Z][A-Z.\- ]+) allies,\s*(.*)$/)) && findTraits(m[2], traits).length) return { cond: { k: 'ally', traits: findTraits(m[2], traits), min: +m[1] }, rest: m[3] };
  if ((m = s.match(/^(?:the first turn|once),\s*(.*)$/i))) return { cond: { k: 'once' }, rest: m[1] };
  if ((m = s.match(/^[Ii]f any ([A-Z][\w ]+?) (?:were|was|is|are) cleared,?\s*(.*)$/)) && effectAt(m[1])) return { cond: { k: 'clearedAny', effect: effectAt(m[1]) }, rest: m[2] };
  if ((m = s.match(/^if the primary target had any positive effects before the initial attack and no longer has any after,\s*(.*)$/i))) return { cond: { k: 'stripped' }, rest: m[1] };
  // "If this character has 1 or more HYDRA MINION allies, and no Charged, ..." (both conditions)
  if ((m = s.match(/^if this character has (\d+) or more (.+?) allies,? and (?:this character )?(?:has no|no|does not have) ([A-Z][\w ]+?),\s*(.*)$/i)) && effectAt(m[3])) return { cond: { k: 'all', conds: [{ k: 'ally', traits: findTraits(m[2], traits), min: +m[1] }, { k: 'selfLacks', effects: [effectAt(m[3])] }] }, rest: m[4] };
  if ((m = s.match(/^if health is full, this character has (\d+) or more (.+?) allies, and no ([A-Z][\w ]+?),\s*(.*)$/i)) && effectAt(m[3])) return { cond: { k: 'all', conds: [{ k: 'ally', traits: findTraits(m[2], traits), min: +m[1] }, { k: 'selfLacks', effects: [effectAt(m[3])] }] }, rest: m[4] };
  if ((m = s.match(/^[Ii]f ([A-Z][\w.' ]+?) is an ally and dead,\s*(.*)$/))) return { cond: { k: 'allyDeadName', names: [m[1]] }, rest: m[2] };
  if ((m = s.match(/^if this character kills the last non-summoned enemy,\s*(.*)$/i))) return { cond: { k: 'onlySummonedLeft' }, rest: m[1] };
  if ((m = s.match(/^if (.+?) is an ally, when (above|below) (\d+)% health,\s*(.*)$/i))) { const a = subCond(m[1] + ' is an ally', traits); if (a && a.k !== 'unknown') return { cond: { k: 'all', conds: [a, { k: 'selfHp', dir: m[2].toLowerCase(), pct: +m[3] }] }, rest: m[4] }; }
  if ((m = s.match(/^if (.+?), or (.+?),\s*(.*)$/i))) { const a = subCond(m[1], traits), b = subCond(m[2], traits); if (a && b) return { cond: { k: 'any', conds: [a, b] }, rest: m[3] }; }
  if ((m = s.match(/^if this character has (\d+) or more ([A-Z][\w ]+?), does not have (.+?), and is (above|below) (\d+)% health[,:]\s*(.*)$/i)) && effectAt(m[2]) && effList(m[3]))
    return { cond: { k: 'all', conds: [{ k: 'selfHas', effect: effectAt(m[2]), min: +m[1] }, { k: 'selfLacks', effects: effList(m[3]) }, { k: 'selfHp', dir: m[4].toLowerCase(), pct: +m[5] }] }, rest: m[6] };
  if ((m = s.match(/^if (?:he|she|they) (?:doesn't|does not|don't|do not) have the (?:[A-Z]\w+ Stones?(?:,\s*(?:or\s+)?|\s+or\s+)?)+,?\s*(.*)$/))) return { cond: { k: 'once' }, rest: m[1] };
  if ((m = s.match(/^if (.+?) and (does not have an? (?:summoned )?[A-Z][\w.' -]+? ally)[,:]\s*(.*)$/i))) { const a = subCond(m[1], traits), b = subCond(m[2], traits); if (a && b) return { cond: { k: 'all', conds: [a, b] }, rest: m[3] }; }
  if ((m = s.match(/^the first time this character has no ([A-Z][\w ]+?),\s*(.*)$/i)) && effectAt(m[1])) return { cond: { k: 'all', conds: [{ k: 'selfLacks', effects: [effectAt(m[1])] }, { k: 'once' }] }, rest: m[2] };
  if ((m = s.match(/^if (.+?), and (.+?)[,:]\s*(.*)$/i))) { const a = subCond(m[1], traits), b = subCond(m[2], traits); if (a && b) return { cond: { k: 'all', conds: [a, b] }, rest: m[3] }; }
  if ((m = s.match(/^(?:on (?:any )?crit(?:ical)?|if (?:any|this) attack crits),?\s*(.*)$/i))) return { cond: { k: 'crit' }, rest: m[1] };
  if ((m = s.match(/^for each\s+([^,]+?)\s+(ally|allies|enemy|enemies)\b[^,]*,\s*(.*)$/i)) && !/effect/i.test(m[1])) {
    const tr = findTraits(m[1], traits); if (!tr.length && !/other|living/.test(m[1])) return { cond: { k: 'unknown' }, rest: m[3] };
    return { cond: { k: 'forEach', who: /enem/.test(m[2]) ? 'enemy' : 'ally', traits: tr }, rest: m[3] };
  }
  if ((m = s.match(/^if (?:this character|self) (?:does not have|is not) ((?:(?:[\w ]+? )?exhausted,?\s*(?:or\s+)?)+)[,:]?\s*(.*)$/i))) return { cond: null, rest: m[2] };
  if ((m = s.match(/^with (\d+)(?: or more)? (.+?)(?: allies)?,\s*(.*)$/i))) { const tr = findTraits(m[2], traits); if (tr.length) return { cond: { k: 'ally', traits: tr, min: +m[1], ...(/(?<!non-)\bsummoned\b/i.test(m[0].slice(0, m[0].length - m[3].length)) ? { summoned: true } : {}) }, rest: m[3] }; }
  if ((m = s.match(/^[Ii]f this character has an? ([A-Z][^:]+?) ally[,:]\s*(.*)$/)) && !findTraits(m[1], traits).length) return { cond: { k: 'allyName', names: m[1].split(/\s*(?:,|\bor\b)\s*/).filter(Boolean) }, rest: m[2] };
  if ((m = s.match(/^if (?:this character has )?(\d+) or more (.+?) allies[,:]\s*(.*)$/i))) { const tr = findTraits(m[2], traits); if (tr.length) return { cond: { k: 'ally', traits: tr, min: +m[1], ...(/(?<!non-)\bsummoned\b/i.test(m[0].slice(0, m[0].length - m[3].length)) ? { summoned: true } : {}) }, rest: m[3] }; }
  if ((m = s.match(/^if (health is full|this character's health is full)(?: at the start of (?:a|the) match)?(?:,\s*(?=the first time))?(?: and if this character is not a clone)?,\s*(.*)$/i))) return { cond: null, rest: m[2], when: 'battleStart' };
  if ((m = s.match(/^[Ii]f ((?:[A-Z][\w.'\-]*(?: [A-Z][\w.'\-]*)*, )+(?:or |and )?[A-Z][\w.'\- ]+?) is an? (?:active )?ally,\s*(.*)$/))) return { cond: { k: 'allyName', names: m[1].split(/,\s*(?:or\s+|and\s+)?/).filter(Boolean) }, rest: m[2] };
  if ((m = s.match(/^(if|while|during|when)\s+(.+?)[,:]\s*(.*)$/i))) { const c = subCond(m[2], traits); if (c) return { cond: c.k === 'always' ? null : c, rest: m[3], ...(c.when ? { when: c.when } : {}) }; }
  if ((m = s.match(/^for (?:each|every) (.+?)(?: on this character)?,\s*(.*)$/i)) && !/\b(?:ally|allies)\b/i.test(m[1]) && !/^gain \+\d+% (?:damage|drain|crit chance)/i.test(m[2]) && perSpec(m[1], traits)) return { cond: { k: 'perCount', per: perSpec(m[1], traits) }, rest: m[2] };
  if ((m = s.match(/^for each (enemy|ally)(?: remaining| alive)?,\s*(.*)$/i))) return { cond: { k: 'forEach', who: /enem/i.test(m[1]) ? 'enemy' : 'ally', traits: [] }, rest: m[2] };
  if ((m = s.match(/^(?:[Ww]hile|[Ii]f) this character has ([A-Z][\w ]+?),\s*(.*)$/)) && effectAt(m[1]) && effectAt(m[1]).length >= m[1].length - 1) return { cond: { k: 'selfHas', effect: effectAt(m[1]) }, rest: m[2] };
  if ((m = s.match(/^(?:while|during|if)\s+(?:this character (?:has|is)\s+)?(charged|stealth(?:ed)?|taunt)(?:\s+and does not have [^,:]+)?,\s*(.*)$/i)))
    return { cond: { k: 'selfHas', effect: /charged/i.test(m[1]) ? 'Charged' : /stealth/i.test(m[1]) ? 'Stealth' : 'Taunt' }, rest: m[2] };
  if ((m = s.match(/^[Ii]f\s+(?:this character has an?\s+)?([A-Z][\w.'\-() ]+?)\s+(?:is an? (?:active )?ally|ally)\s*,\s*(.*)$/)) && !findTraits(m[1], traits).length)
    return { cond: { k: 'allyName', names: m[1].trim().split(/\s+or\s+|,\s*/).filter(Boolean) }, rest: m[2] };
  if ((m = s.match(/^if\s+(.+?),\s*(.*)$/i))) {
    const c = m[1].replace(/\s+and does not have [^,:]+/i, ''), rest = m[2];
    let q;
    if ((q = c.match(/(?:primary )?target is (above|below) (\d+)% (?:max(?:imum)? )?health/i))) return { cond: { k: 'targetHp', dir: q[1].toLowerCase(), pct: +q[2] }, rest };
    if ((q = c.match(/^(?:this character|self) (?:is )?(above|below) (\d+)% (?:max(?:imum)? )?health$/i))) return { cond: { k: 'selfHp', dir: q[1].toLowerCase(), pct: +q[2] }, rest };
    if ((q = m[1].match(/^(?:this character|self) does not have (.+)$/i))) {
      const parts = q[1].split(/\s*(?:,|\bor\b|\band\b)\s*/).filter(Boolean);
      if (parts.every(x => /exhausted$/i.test(x))) return { cond: null, rest }; // game-mode fatigue: always true in the sim
      const effs = parts.map(effectAt); if (effs.every(Boolean)) return { cond: { k: 'selfLacks', effects: effs }, rest };
    }
    if (/\b(?:this character|self) is (?:a |an )?/i.test(c)) { const tr = findTraits(c, traits); return { cond: tr.length ? { k: 'self', traits: tr } : { k: 'unknown' }, rest }; }
    if (/target|enemy|enemies/i.test(c) && !/ally|allies/i.test(c)) {
      const ef = EFFECTS.find(e => c.toLowerCase().includes(e.toLowerCase()));
      if (ef) { const tc = { k: 'targetHas', effect: ef }; return { cond: /\b(?:does not|doesn't|do not|don't) have\b|\bha(?:s|ve) no\b|\bis not\b/i.test(c) ? { k: 'not', c: tc } : tc, rest }; } // "if that enemy does not have Exposed": the opposite
      const tr = findTraits(c, traits);
      if (tr.length) return { cond: { k: 'target', traits: tr }, rest };
      return { cond: { k: 'unknown' }, rest };
    }
    if (/all(?:y|ies)/i.test(c) && !/(?:health|speed|dead|killed|attacked|effect)/i.test(c)) {
      const tr = findTraits(c, traits); const cnt = c.match(/(\d+)\s*(?:\+|or more)|at least (\d+)|\bhas (\d+)\b/i);
      return { cond: tr.length ? { k: 'ally', traits: tr, min: cnt ? +(cnt[1] || cnt[2] || cnt[3]) : 1, ...(/(?<!non-)\bsummoned\b/i.test(c) ? { summoned: true } : {}) } : { k: 'unknown' }, rest };
    }
    if (/(?:this character|self) has ([a-z ]+)/i.test(c)) {
      const ef = EFFECTS.find(e => c.toLowerCase().includes(e.toLowerCase()));
      if (ef) return { cond: { k: 'selfHas', effect: ef }, rest };
    }
    return { cond: { k: 'unknown' }, rest };
  }
  return null;
}

// A trigger word at the start of a sentence or header.
// Reactions (things that happen on someone else's action) come back as
// { when: 'react', ev: { type, traits, pct, self } }; ev is null if the trigger isn't supported.
function trigger(s, traits = []) {
  let m;
  if ((m = s.match(/^(?:on spawn|at the start of (?:the )?battle|on battle start|at battle start)\b[:,]?\s*(.*)$/i))) return { when: 'battleStart', rest: m[1] };
  if ((m = s.match(/^(?:on turn(?!\s+end|\s+and\b)|on this character's turn(?!\s+and\b)|at the start of (?:each of )?(?:this character's|their|its) turns?)\b[:,]?\s*(.*)$/i))) return { when: 'turnStart', rest: m[1] };
  const R = (type, rest, extra = {}) => ({ when: 'react', ev: { type, ...extra }, rest: (rest || '').replace(/^[,:]\s*/, '') });
  const tr = (x) => findTraits(x || '', traits);
  const names = (x) => x.split(/'s\s+or\s+|\s+or\s+|,\s*/).map(v => v.replace(/'s$/, '').trim()).filter(Boolean);
  const first = /^the first time\b|\bfor the first time\b/i.test(s); // "the first time X drops below 40%": once per character, not on every drop
  s = s.replace(/^the first time (this character or )/i, 'When $1');
  const out = triggerInner(s, traits, R, tr, names);
  if (first && out?.ev && /below$|^allyBelow$|^enemyBelow$/i.test(out.ev.type)) out.ev.firstOnly = true;
  return out;
}
function triggerInner(s, traits, R, tr, names) {
  let m;
  if ((m = s.match(/^on death of any character\b[,:]?\s*(.*)$/i))) return R('anyDeath', m[1]);
  if ((m = s.match(/^on any character's turn\b[,:]?\s*(.*)$/i))) return R('anyTurn', m[1]);
  if ((m = s.match(/^on (?:successful )?dodge by an? (.+?) ally\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('allyDodge', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^[Ww]hen an enemy becomes ([A-Z][\w ]+?)[,:]\s*(.*)$/)) && effectAt(m[1])) return R('enemyBuffed', m[2], { effect: effectAt(m[1]) });
  if ((m = s.match(/^[Ww]hen an enemy with ([A-Z][\w ]+?) gains a positive effect[,:]\s*(.*)$/)) && effectAt(m[1])) return R('enemyBuffed', m[2], { holderHas: effectAt(m[1]) });
  if ((m = s.match(/^[Ww]hen(?:ever)? an enemy attacks an? ([A-Z][\w.' -]+?) or an? ([A-Z][\w.' -]+?) ally[,:]\s*(.*)$/)) && !tr(m[1] + ' ' + m[2]).length) return R('allyAttacked', m[3], { traits: [], names: [m[1], m[2]] });
  if ((m = s.match(/^on (.+?) ally turn end\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('allyTurnEnd', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^[Oo]n ally ([A-Z][\w.' -]+?),\s*(.*)$/))) { const e = EFFECTS.find(x => m[1].endsWith(' ' + x)); if (e) return R('allyGained', m[2], { effect: e, traits: [], names: [m[1].slice(0, -e.length - 1)] }); }
  if ((m = s.match(/^on max(?:imum)? charged\b[,:]?\s*(.*)$/i))) return R('gained', m[1], { effect: 'Charged', atMax: true });
  if ((m = s.match(/^[Oo]n [Dd]eath of an ally ([A-Z][\w.()' -]+?)[,:]\s*(.*)$/))) return R('allyDeath', m[2], { traits: [], names: names(m[1]) });
  if ((m = s.match(/^[Oo]n (?:an? )?([A-Z][\w.' -]+?)(?:'s)? [Dd]eath\b[,:]?\s*(.*)$/)) && !/^(?:Death|Enemy|Ally|Any)$/i.test(m[1]) && !tr(m[1]).length) return R('allyDeath', m[2], { traits: [], names: [m[1]] });
  if ((m = s.match(/^[Oo]n ally ([A-Z][\w.()' -]+?) [Tt]urn\b[,:]?\s*(.*)$/)) && !tr(m[1]).length) return R('allyTurn', m[2], { traits: [], names: names(m[1]) });
  if ((m = s.match(/^after all characters have spawned in at the start of the match\b[,:]?\s*(.*)$/i))) return { when: 'battleStart', rest: m[1] };
  if ((m = s.match(/^when this character or an? (.+?) attacks an enemy\b[,:]?\s*(.*)$/i))) return R('hit', m[2], { traits: tr(m[1]), ally: true });
  if ((m = s.match(/^(?:on (?:a )?(?:successful )?attack by an ally|when an ally (?:successfully )?attacks an enemy)\b[,:]?\s*(.*)$/i))) return R('hit', m[1], { traits: [], ally: true });
  if ((m = s.match(/^on crit by self or an? (.+?) ally\b[,:]?\s*(.*)$/i))) return R('crit', m[2], { traits: tr(m[1]), self: true });
  if ((m = s.match(/^on (?:an? )?(.+?) ally dodge\b[,:]?\s*(.*)$/i)) && tr(m[1]).length && !/^self or/i.test(m[1])) return R('allyDodge', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^if this character, an? (.+?) ally, or an? (.+?) ally receives generated ability energy\b[,:]?\s*(.*)$/i))) return R('energized', m[3], { traits: tr(m[1] + ' ' + m[2]), self: true });
  if ((m = s.match(/^when an enemy takes damage from bleed\b[,:]?\s*(.*)$/i))) return R('bleedHit', m[1]);
  if ((m = s.match(/^when an enemy misses\b[,:]?\s*(.*)$/i))) return R('enemyMiss', m[1]);
  if ((m = s.match(/^[Ii]f ([A-Z][\w.' -]+?) drops below (\d+)% [Hh]ealth\b[,:]?\s*(.*)$/))) return R('below', m[3], { pct: +m[2] });
  if ((m = s.match(/^[Ww]hen(?:ever)? this character gains ([A-Z][\w ]+?)[,:]\s*(.*)$/)) && effectAt(m[1]) && effectAt(m[1]).length >= m[1].length - 1) return R('gained', m[2], { effect: effectAt(m[1]) });
  if ((m = s.match(/^[Oo]n ([A-Z][\w ]+?),?\s+(?=(?:fill|gain|apply|heal|clear|attack)\b)(.*)$/)) && effectAt(m[1]) && effectAt(m[1]).length >= m[1].length - 1) return R('gained', m[2], { effect: effectAt(m[1]) });
  if ((m = s.match(/^(?:if|when|whenever) (?:any )?negative effects (?:are |were )?removed(?: from this character)?\b[,:]?\s*(.*)$/i))) return R('cleansed', m[1]);
  if ((m = s.match(/^on (?:each )?(?:successful )?(?:hit|attack)(?: by this character( or (?:an?|any) (.+?) ally)?)?\b[,:]?\s*(.*)$/i))) return R('hit', m[3], { traits: tr(m[2]), ally: !!m[1] });
  if ((m = s.match(/^[Ww]hen(?:ever)? (this character or )?an? ally ([A-Z][\w.()' -]+?) (?:drops|falls) below (\d+)% (?:[Mm]ax(?:imum)? )?[Hh]ealth(?: for the first time)?\b[,:]?\s*(.*)$/))) return R('allyBelow', m[4], { pct: +m[3], traits: [], self: !!m[1], names: names(m[2]) });
  if ((m = s.match(/^(?:when|whenever) this character (?:drops|falls) below ((?:\d+%,?\s*(?:and\s+|or\s+)?)+)(?:max(?:imum)? )?health\b[,:]?\s*(.*)$/i)) && /\d+%.*\d+%/.test(m[1])) return R('below', m[2], { pct: +m[1].match(/\d+/)[0], pcts: m[1].match(/\d+/g).map(Number) });
  if ((m = s.match(/^on enemy crit(?:ical)?s?\b[,:]?\s*(.*)$/i))) return R('enemyCrit', m[1]);
  if ((m = s.match(/^(?:when|whenever) an enemy attacks this character or (?:any|an) ally with ([A-Z][\w ]+?)[,:]\s*(.*)$/i))) return R('allyAttacked', m[2], { self: true, traits: [], has: /barrier/i.test(m[1]) ? 'barrier' : effectAt(m[1]) });
  if ((m = s.match(/^(?:when|whenever) an enemy deals damage to this character's barrier or an ally's barrier[,:]?\s*(.*)$/i))) return R('barrierHit', m[1]);
  if ((m = s.match(/^on enemy ([A-Z][\w ]+?)[,:]\s*(.*)$/i)) && effectAt(m[1]) && effectAt(m[1]).length >= m[1].length - 1) return R(isPositive(effectAt(m[1])) ? 'enemyBuffed' : 'enemyDebuffed', m[2], { effect: effectAt(m[1]) });
  if ((m = s.match(/^on end of any turn\b[,:]?\s*(.*)$/i))) return R('turnEnd', m[1]);
  if ((m = s.match(/^at the end of (?:any|each) (.+?) ally(?:'s)? turn\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('allyTurnEnd', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^[Ww]hen(?:ever)? an enemy attacks (?:an? )?(.+ ally),\s*(.*)$/)) && /\bally [A-Z]/.test(m[1])) {
    const parts = m[1].replace(/ ally$/, '').split(/,\s*(?:or\s+)?|\s+or\s+/);
    return R('allyAttacked', m[2], { traits: tr(parts.filter(x => !/^ally /.test(x)).join(' ')), names: parts.filter(x => /^ally /.test(x)).map(x => x.slice(5)), orNames: true });
  }
  if ((m = s.match(/^on dodge\b[,:]?\s*(.*)$/i))) return R('selfDodge', m[1]);
  if ((m = s.match(/^[Ww]hen this character loses ([A-Z][\w ]+?)(?: or ([A-Z][\w ]+?))?[,:]\s*(.*)$/)) && effectAt(m[1])) return R('selfLost', m[3], { effects: [effectAt(m[1]), ...(m[2] && effectAt(m[2]) ? [effectAt(m[2])] : [])] });
  if ((m = s.match(/^on losing all ([A-Z][\w ]+?)[,:]\s*(.*)$/i)) && effectAt(m[1])) return R('selfLost', m[2], { effects: [effectAt(m[1])], all: true });
  if ((m = s.match(/^[Oo]n an? (?:non-[Cc]loned )?([A-Z][\w.' ]+?)'s or ([A-Z][\w.' ]+?)'s turn[,:]\s*(.*)$/))) return R('allyTurn', m[3], { traits: [], names: [m[1], m[2]], orNames: true });
  if ((m = s.match(/^whenever this character takes an action, perform the following before the attack on the target[,:]\s*(.*)$/i))) return { when: 'preUse', rest: m[1] };
  if ((m = s.match(/^on enemy summon\b[,:]?\s*(.*)$/i))) return R('enemySummon', m[1]);
  if ((m = s.match(/^when (?:any|an?) (.*?)\s*ally is summoned or revived\b[,:]?\s*(.*)$/i)) && (!m[1] || tr(m[1]).length)) return R('allyArrive', m[2], { traits: m[1] ? tr(m[1]) : [] });
  if ((m = s.match(/^[Oo]n (?:an? )?([A-Z][\w.' -]+?)'s [Dd]eath\b[,:]?\s*(.*)$/)) && !/^(?:ally|enemy|this)\b/i.test(m[1])) return R('allyDeath', m[2], { traits: [], names: [m[1]] });
  if ((m = s.match(/^on miss or on ally miss\b[,:]?\s*(.*)$/i))) return R('allyWhiff', m[1], { traits: [], self: true });
  if ((m = s.match(/^on miss\b[,:]?\s*(.*)$/i))) return R('allyWhiff', m[1], { traits: [], self: true, only: true });
  if ((m = s.match(/^when an enemy takes damage from bleed\b[,:]?\s*(.*)$/i))) return R('bleedHit', m[1]);
  if ((m = s.match(/^when an enemy attacks this character or any (.+?) ally below (\d+)% health\b[,:]?\s*(.*)$/i))) return R('allyAttacked', `if that character is below ${m[2]}% Health, ${m[3]}`, { traits: tr(m[1]), self: true });
  if ((m = s.match(/^when this character or an? (.+?) ally dies\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('allyDeath', m[2], { traits: tr(m[1]), self: true });
  if ((m = s.match(/^on non-summoned (.+?) ally death\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('allyDeath', m[2], { traits: tr(m[1]), nonSummoned: true });
  if ((m = s.match(/^when an enemy attacks an adjacent ally\b[,:]?\s*(.*)$/i))) return R('allyAttacked', m[1], { traits: [] });
  if ((m = s.match(/^(?:the first time|when) this character drops below (\d+)% health(?: for the first time)?\b[,:]?\s*(.*)$/i)) && /first time/i.test(s)) return R('below', 'once, ' + m[2], { pct: +m[1] });
  if ((m = s.match(/^on (?:the )?end of (?:any |an? )?(.+?) ally(?:'s)? turn\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('allyTurnEnd', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^on this character's,? (?:any |an? )?(.+?) ally's turn end\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('allyTurnEnd', m[2], { traits: tr(m[1]), self: true });
  if ((m = s.match(/^(?:when|whenever) this character or an ally gains (?:ability )?energy\b[,:]?\s*(.*)$/i))) return R('energized', m[1], { traits: [], self: true });
  if ((m = s.match(/^(?:when|whenever) (this character or )?(?:any |an? )?(.*?)\s*ally (?:drops|falls) below ((?:\d+%,?\s*)+(?:or\s+\d+%)?) (?:max(?:imum)? )?health\b[,:]?\s*(.*)$/i)) && /,|\bor\b/.test(m[3]) && (!m[2] || tr(m[2]).length)) return R('allyBelow', m[4], { pcts: m[3].match(/\d+/g).map(Number), traits: m[2] ? tr(m[2]) : [], self: !!m[1] });
  if ((m = s.match(/^[Ww]hen ([A-Z][\w.'\-]*(?: [A-Z(][\w.'()\-]*)*) is attacked[,:]?\s*(.*)$/)) && !/^(?:This|An|Any|The|A)\b/.test(m[1]) && !tr(m[1]).length) return R('attacked', m[2]);
  if ((m = s.match(/^[Ww]hen(?:ever)? an enemy attacks ([A-Z][\w.'\-]*(?: [A-Z(][\w.'()\-]*)*)[,:]\s*(.*)$/)) && !/^(?:This|An|Any|The|A)\b/.test(m[1]) && !tr(m[1]).length) return R('attacked', m[2]);
  if ((m = s.match(/^on non-summoned enemy death\b[,:]?\s*(.*)$/i))) return R('enemyDeath', m[1], { nonSummoned: true });
  if ((m = s.match(/^on (?:this character's )?first turn\b[,:]?\s*(.*)$/i))) return { when: 'turnStart', rest: 'the first turn, ' + m[1] };
  if ((m = s.match(/^on enemy turn end\b[,:]?\s*(.*)$/i))) return R('enemyTurnEnd', m[1]);
  if ((m = s.match(/^(?:when|whenever) an enemy with any negative effects? is attacked\b[,:]?\s*(.*)$/i))) return R('enemyAttacked', m[1], { anyNeg: true });
  if ((m = s.match(/^on block,? by this character or an? (.+?) ally\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('allyBlock', m[2], { traits: tr(m[1]), self: true });
  if ((m = s.match(/^on (?:self or (?:any|an?) )?(.*?)\s*ally block\b[,:]?\s*(.*)$/i)) && (!m[1] || tr(m[1]).length)) return R('allyBlock', m[2], { traits: m[1] ? tr(m[1]) : [], self: /^on self/i.test(s) });
  if ((m = s.match(/^on block\b[,:]?\s*(.*)$/i))) return R('selfBlock', m[1]);
  if ((m = s.match(/^on target block\b[,:]?\s*(.*)$/i))) return R('enemyBlock', m[1], { own: true });
  if ((m = s.match(/^on enemy block\b[,:]?\s*(.*)$/i))) return R('enemyBlock', m[1]);
  if ((m = s.match(/^on (?:turn|this character's turn) and on (?:an? )?(?:ally )?(.+?)(?: ally)? turn\b[,:]?\s*(.*)$/i)) && tr(m[1].replace(/non-\w+\s*/gi, '')).length) return R('allyTurn', m[2], { traits: tr(m[1].replace(/non-\w+\s*/gi, '')), self: true });
  if ((m = s.match(/^on revive\b[,:]?\s*(.*)$/i))) return R('revived', m[1]);
  if ((m = s.match(/^(?:when|whenever) (?:an?|any) (.*?)\s*ally gains a negative effect\b[,:]?\s*(.*)$/i)) && (!m[1] || tr(m[1]).length)) return R('debuffed', m[2], { traits: m[1] ? tr(m[1]) : [] });
  if ((m = s.match(/^(?:on enemy revive|(?:when|whenever) an enemy (?:revives|is revived))\b[,:]?\s*(.*)$/i))) return R('enemyRevived', m[1]);
  if ((m = s.match(/^(?:when|whenever) (this character or )?(?:an?|any) (.*?)\s*ally uses (?:their|an?) (special|ultimate)(?: (?:ability|or (special|ultimate)))?(?: ability)?\b[,:]?\s*(.*)$/i)) && (!m[2] || tr(m[2]).length))
    return R('allyAbility', m[5], { traits: m[2] ? tr(m[2]) : [], self: !!m[1], abs: [m[3], m[4]].filter(Boolean).map(x => x.toLowerCase()) });
  if ((m = s.match(/^the first time this character uses (?:their|its|a) (special|ultimate)(?: or (special|ultimate))?(?: ability)?\b[,:]?\s*(.*)$/i)))
    return R('allyAbility', 'once, ' + m[3], { traits: [], self: true, only: true, abs: [m[1], m[2]].filter(Boolean).map(x => x.toLowerCase()) });
  if ((m = s.match(/^the first time an? (?:non-summoned )?(.*?)\s*ally dies\b[,:]?\s*(.*)$/i)) && (!m[1] || tr(m[1]).length)) return R('allyDeath', 'once, ' + m[2], { traits: m[1] ? tr(m[1]) : [] });
  if ((m = s.match(/^on (.+?) ally revive\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('revived', m[2], { ally: true, traits: tr(m[1]) });
  if ((m = s.match(/^on target dodge\b[,:]?\s*(.*)$/i))) return R('enemyDodge', m[1], { own: true });
  if ((m = s.match(/^on this character or allied (.+?) (dodge|crit)\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R(/dodge/i.test(m[2]) ? 'allyDodge' : 'crit', m[3], { traits: tr(m[1]), self: true });
  if ((m = s.match(/^(?:when|whenever) an enemy or this character (?:drops|falls) below (\d+)% (?:max(?:imum)? )?health\b[,:]?\s*(.*)$/i))) return R('enemyBelow', m[2], { pct: +m[1], self: true });
  if ((m = s.match(/^(?:when|whenever) (this character or )?(?:an?|any) (.+?) ally gains (?:ability )?energy\b[,:]?\s*(.*)$/i))) return R('energized', m[3], { traits: tr(m[2]), self: !!m[1] });
  if ((m = s.match(/^(?:enemies with [\w ]+: )?(?:during (?:an? )?ally(?:'s)? turn, )?(?:once per turn, )?(?:if|when|whenever) (?:an|any) enemy with ([A-Z][\w ]+?) is attacked\b[,:]?\s*(.*)$/i)) && effectAt(m[1])) return R('enemyAttacked', m[2], { effect: effectAt(m[1]) });
  if ((m = s.match(/^[Oo]n (?:any )?ally ([A-Z][\w.()' -]+?'s(?:\s+or\s+[A-Z][\w.()' -]+?'s)*) turn\b[,:]?\s*(.*)$/))) return R('allyTurn', m[2], { traits: [], names: names(m[1]) });
  if ((m = s.match(/^[Ww]hen(?:ever)? (this character or )?(?:an?|any) ([\w.\- ]*?)\s*ally gains ([A-Z][\w ]+?)[,:]\s*(.*)$/)) && effectAt(m[3])) return R('allyGained', m[4], { effect: effectAt(m[3]), traits: tr(m[2]), self: !!m[1] });
  if ((m = s.match(/^[Oo]n self or (?:an? )?(.*?)\s*ally ([A-Z][\w ]+?)[,:]\s*(.*)$/)) && effectAt(m[2]) && effectAt(m[2]).length >= m[2].length - 1) return R('allyGained', m[3], { effect: effectAt(m[2]), traits: tr(m[1]), self: true });
  if ((m = s.match(/^when a positive effect is applied to this character, (?:any )?(.+?) ally(?:, or [^,]+? ally)?[,:]\s*(.*)$/i))) return R('allyGained', m[2], { any: true, traits: tr(m[1]), self: true });
  if ((m = s.match(/^(?:when|whenever|after) this character is (?:attacked|damaged|hit)(?: by an enemy)?\b[,:]?\s*(.*)$/i)) || (m = s.match(/^(?:on (?:being )?|when )attacked\b[,:]?\s*(.*)$/i))) return R('attacked', m[1]);
  if ((m = s.match(/^(?:when|whenever) an enemy attacks this character or (?:any|an?) (.*?)\s*ally\b[,:]?\s*(.*)$/i))) return R('allyAttacked', m[2], { traits: tr(m[1]), self: true });
  if ((m = s.match(/^(?:when|whenever) (this character or )?(?:any |an? )?(.*?)\s*(ally|enemy) (?:drops|falls) below (\d+)% (?:max(?:imum)? )?health(?: or is killed)?(?: for the first time)?(?:, do the following)?\b[,:]?\s*(.*)$/i)) && !/this character$/i.test(m[2])) {
    const isEnemy = /enemy/i.test(m[3]);
    return R(isEnemy ? 'enemyBelow' : 'allyBelow', m[5], { pct: +m[4], traits: isEnemy ? [] : tr(m[2]), self: !!m[1] });
  }
  if ((m = s.match(/^(?:on enemy death|(?:when|whenever) an enemy (?:dies|is killed|is defeated))\b[,:]?\s*(.*)$/i))) return R('enemyDeath', m[1]);
  if ((m = s.match(/^(?:at the end of this character's turn|on end of turn|on turn end|at the end of (?:this character's|their|its) turn)\b[,:]?\s*(.*)$/i))) return R('ownTurnEnd', m[1]);
  if ((m = s.match(/^(?:when|whenever|after) (this character or )?(?:an?|any) (?:non-summoned )?(.*?)\s*ally uses (?:their|a) basic(?: ability)?\b[,:]?\s*(.*)$/i))) return R('allyBasic', m[3], { traits: tr(m[2]), self: !!m[1] });
  if ((m = s.match(/^at the end of (?:any|each|every) enemy(?:'s)? turn\b[,:]?\s*(.*)$/i))) return R('enemyTurnEnd', m[1]);
  if ((m = s.match(/^on any turn\b[,:]?\s*(.*)$/i)) && !/^on any turn end/i.test(s)) return R('anyTurn', m[1]);
  if ((m = s.match(/^[Ww]hen(?:ever)? (?:a negative effect|([A-Z][a-z]+(?: [A-Z][a-z]+)?)) is applied to an enemy\b[,:]?\s*(.*)$/)) && (!m[1] || effectAt(m[1]))) return R('enemyDebuffed', m[2], m[1] ? { effect: effectAt(m[1]) } : {});
  if ((m = s.match(/^(?:when|whenever) an enemy attacks this character\b[,:]?\s*(.*)$/i)) && !/^\s*(?:or|an?|any)\b/i.test(m[1])) return R('attacked', m[1]);
  if ((m = s.match(/^(?:when|whenever) this character's health (?:drops|falls) below (\d+)%[,:]?\s*(.*)$/i))) return R('below', m[2], { pct: +m[1] });
  if ((m = s.match(/^(?:when|whenever) this character gains (?:1 or more|one or more|an?|any) positive effects?\b[,:]?\s*(.*)$/i))) return R('gained', m[1], { any: true });
  if ((m = s.match(/^(?:when|whenever) this character or (?:any|an?) (.*?)\s*(?:ally )?is (?:attacked|damaged|hit)\b[,:]?\s*(.*)$/i))) return R('allyAttacked', m[2], { traits: tr(m[1]), self: true });
  if ((m = s.match(/^(?:when|whenever) an enemy attacks this character, (.+ ally),\s*(.*)$/i))) return R('allyAttacked', m[2], { traits: tr(m[1]), self: true });
  if ((m = s.match(/^(?:when|whenever) (?:any|an) enemy gains (a positive effect|a negative effect|[A-Z][\w ]+?)[,:]\s*(.*)$/i))) {
    const e = /positive effect/i.test(m[1]) ? null : /negative effect/i.test(m[1]) ? null : effectAt(m[1]);
    if (/negative/i.test(m[1]) || (e && !isPositive(e))) return R('enemyDebuffed', m[2], e ? { effect: e } : {});
    if (/positive/i.test(m[1]) || e) return R('enemyBuffed', m[2], e ? { effect: e } : {});
  }
  if ((m = s.match(/^on self or (.*?)\s*ally dodge\b[,:]?\s*(.*)$/i))) return R('allyDodge', m[2], { traits: tr(m[1]), self: true });
  if ((m = s.match(/^on any death\b[,:]?\s*(.*)$/i))) return R('anyDeath', m[1]);
  if ((m = s.match(/^the first time this character drops below (\d+)% (?:max(?:imum)? )?health\b[,:]?\s*(.*)$/i))) return R('below', m[2], { pct: +m[1] });
  if ((m = s.match(/^on enemy dodge\b[,:]?\s*(.*)$/i))) return R('enemyDodge', m[1]);
  if ((m = s.match(/^(?:when|whenever) a positive effect is applied to an enemy\b[,:]?\s*(.*)$/i))) return R('enemyBuffed', m[1]);
  if ((m = s.match(/^(?:when|whenever|after) an enemy uses (?:an|their) ultimate(?: ability)?\b[,:]?\s*(.*)$/i))) return R('enemyUlt', m[1]);
  if ((m = s.match(/^(?:when|whenever) this character performs an ISO-8 attack, counterattack,? or (?:an )?assist\b[,:]?\s*(.*)$/i))) return R('counterAssist', m[1]);
  if ((m = s.match(/^(?:when|whenever) this character gains (?:ability )?energy\b[,:]?\s*(.*)$/i))) return R('energized', m[1], { self: true, only: true });
  if ((m = s.match(/^(?:when|whenever) this character performs an? (?:counterattack|assist)(?: or (?:an )?(?:counterattack|assist))?\b[,:]?\s*(.*)$/i))) return R('counterAssist', m[1]);
  if ((m = s.match(/^(?:when|whenever) an enemy attacks (?:an?|any) (.*?)\s*ally\b[,:]?\s*(.*)$/i)) && tr(m[1]).length) return R('allyAttacked', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^on (?:self )?([a-z][a-z ]+?)\s*[,:]\s*(.*)$/i)) && effectAt(m[1]) && effectAt(m[1]).length >= m[1].length - 1 && !/^(?:turn|spawn|kill|death|crit)/i.test(m[1]))
    return R('gained', m[2], { effect: effectAt(m[1]) });
  if ((m = s.match(/^(?:when|whenever|after) (?:an?|any|another) (.*?)\s*ally is (?:attacked|damaged|hit)\b[,:]?\s*(.*)$/i))) return R('allyAttacked', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^(?:when|whenever|after|once) this character (?:drops|falls) below (\d+)% (?:max(?:imum)? )?health(?: for the first time)?\b[,:]?\s*(.*)$/i))) return R('below', m[2], { pct: +m[1] });
  if ((m = s.match(/^on kill\b[,:]?\s*(.*)$/i)) || (m = s.match(/^(?:when|whenever|after) this character kills an enemy\b[,:]?\s*(.*)$/i))) return R('kill', m[1]);
  if ((m = s.match(/^on death of (?:an?|any) (?:non-summoned )?(.*?)\s*ally\b[,:]?\s*(.*)$/i))) return R('allyDeath', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^(?:on death|(?:when|whenever|after) this character (?:dies|is killed|is defeated))\b[,:]?\s*(.*)$/i))) return R('death', m[1]);
  if ((m = s.match(/^(?:when|whenever|after|on) (?:an?\s|any\s|another\s)?(?:non-summoned )?(.*?)\s*ally (?:dies|is killed|is defeated|death)\b[,:]?\s*(.*)$/i))) return R('allyDeath', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^on (this character or (?:an? )?)?(.*?)\s*ally crit(?:ical)?s?\b[,:]?\s*(.*)$/i))) return R('crit', m[3], { traits: tr(m[2]), self: !!m[1] });
  if ((m = s.match(/^on (.*?)\s*ally(?:'s)? turn\b[,:]?\s*(.*)$/i)) && !/non-/i.test(m[1])) return R('allyTurn', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^on (.*?)\s*enemy turn\b[,:]?\s*(.*)$/i)) && !/non-/i.test(m[1])) return R('enemyTurn', m[2], { traits: tr(m[1]) });
  if ((m = s.match(/^(?:at the end of (?:any|each|every)(?: character's)? turn|on any turn end)\b[,:]?\s*(.*)$/i))) return R('turnEnd', m[1]);
  if ((m = s.match(/^(?:when|whenever) a negative effect is applied to (?:an? |any )?(.*?)\s*ally\b[,:]?\s*(.*)$/i))) return R('debuffed', m[2], { traits: tr(m[1]) });
  if (/^when forced to attack|^when this character is ai controlled/i.test(s) || /^when this character's health is\b/i.test(s)) return null;
  if (/^(?:when|whenever|after|before|at the end of|on (?:kill|death|attacked|ally|enemy|any|non-|[a-z.\- ]+ (?:ally|enemy) turn|[a-z]+ turn)|upon|once per)/i.test(s) && !/^on (?:any )?crit/i.test(s))
    return { when: 'react', ev: null, rest: '' };
  return null;
}

// One clause → list of ops (empty if not understood).
function clause(s, ctx) {
  let m; const T = ctx.traits;
  s = s.trim().replace(/^[>\-•]\s*/, '').replace(/\.$/, '').replace(/^(?:then|and),?\s+/i, '').trim();
  if (!s) return [];
  // "Characters killed by this attack cannot be revived": Revive Once and revive passives don't save them
  if (/killed by (?:this attack|this ability) cannot be revived/i.test(s)) return [{ op: 'flag', noRevive: true }];
  // "Gain 1 Charged, up to a maximum of 10": the stack limit goes on the apply
  if ((m = s.match(/^(.+?),?\s+up to a max(?:imum)? of (\d+)(?:\s+[A-Z][\w ]*)?$/i)) && /^(?:gain|apply)\b/i.test(m[1])) { const r = clause(m[1], ctx); if (r.length && r.every(o => o.op === 'apply')) return r.map(o => ({ ...o, max: +m[2] })); }
  // "This character gains/has +20% Block Chance" and a bare "+20% Block Chance" read like "Gain +20% Block Chance"
  if ((m = s.match(/^(?:this character (?:gains|has) |)(\+\d+% (?:block|dodge|crit|critical|counter|damage)\b.*)$/i)) && !/\b(?:per|for each|while|if|when|on)\b/i.test(s)) { const r = clause('Gain ' + m[1], ctx); if (r.length) return r; }
  let chance = 1;
  if ((m = s.match(/^(\d+)% chance to (.*)$/i))) { chance = +m[1] / 100; s = m[2]; }
  const done = (ops) => ops.map(o => { if (o.op === 'attack' && o.to === 'chain') { if (/^rebound/i.test(s)) o.rebound = true; ctx.lastChain = o; } if (chance < 1) o.chance = chance; return o; });
  s = s.replace(/(\+\d+ [A-Z][\w ]+?)(?<! up) to a max(?:imum)? of \d+$/, '$1').replace(/\btargets that had ([A-Z][\w ]+?) before the initial attack\b/i, 'targets with $1').replace(/^gain\+/i, 'gain +').replace(/ allies gain\+/i, ' allies gain +').replace(/(\+\s*\d+% (?:piercing|damage)) for each\b/i, '$1 per').replace(/\b(\d+)-(\d+) times\b/i, (x, a, b) => Math.round((+a + +b) / 2) + ' times').replace(/^(apply|gain) all of the following (?:positive |negative )?effects?( to [^:]+)?:\s*(.+)$/i, '$1 $3$2').replace(/^gain barrier for\b/i, 'Barrier self for').replace(/\bfor the next (\d+) turn\(s\)/i, 'for $1 turns').replace(/\+\s*drain for (\d+)% of (?:base )?damage$/i, '+ $1% Drain')
    .replace(/^deal (\d+)% of this character's max(?:imum)? health,? as damage,? to (.+)$/i, "attack $2 for $1% of this character's Max Health")
    .replace(/(\+ \d+% (?:additional )?damage per ([A-Z][\w ]+?)) (\+ \d+% drain)$/i, '$3 $1 on the target').replace(/^repeat this attack (once|twice)$/i, (x, w) => `repeat this attack ${w === 'once' ? 1 : 2} additional time`)
    .replace(/^prolong (\d+ random (?:negative|positive) effects? on .+)$/i, 'prolong $1 by 1').replace(/,\s+to a max(?:imum)? of \d+$/i, '').replace(/^((?:prolong|increase|extend|reduce) .+?) for ((?:self and )?all [\w.\- ]*?(?:enemies|allies)|each target) (by \+?\d+)$/i, '$1 on $2 $3')
    .replace(/^(apply .+?) to (\d+) allies$/i, '$1 to $2 random allies');
  if ((m = s.match(/^(.+?) \+ (this attack gains .+)$/i))) { const a = clause(m[1], ctx), b = a.length && clause(m[2], ctx); if (a.length && b.length) return [...a, ...b]; }
  if ((m = s.replace(/,?\s+up to (?:a )?max(?:imum)? of \d+,?/gi, '').match(/^gain (.+?),? for self and (.+)$/i))) { const a = clause('gain ' + m[1], ctx), b = a.length && clause(`apply ${m[1]} to ${m[2]}`, ctx); if (a.length && b.length) return [...a, ...b]; }
  if ((m = s.match(/^attack for (\d+)% (damage|piercing) to any target with ([A-Z][\w ]+?)(?: instead)?$/i)) && effectAt(m[3]) && ctx.lastAttack) { const e = effectAt(m[3]); ctx.lastAttack.skipHas = e; return done([{ ...ctx.lastAttack, skipHas: undefined, onlyHas: e, pct: +m[1], pierce: /piercing/i.test(m[2]) }]); }
  if ((m = s.match(/^repeat this attack against (.+)$/i)) && ctx.lastAttack) return done([{ ...ctx.lastAttack, ...target(m[1].replace(/\bsummoned\b/i, '').replace(/\btargets\b/i, 'enemy'), 'primary', T) }]);
  if ((m = s.match(/^attack (the enemy with the highest damage|the most injured enemy|a random enemy)$/i)) && ctx.lastAttack) return done([{ ...ctx.lastAttack, ...target(m[1], 'primary', T) }]);
  if ((m = s.match(/^assist (.+?) allies$/i)) && chance < 1 && findTraits(m[1], T).length) return [{ op: 'assistChance', pct: Math.round(chance * 100), traits: findTraits(m[1], T) }];
  if ((m = s.match(/^copy and clear (all|\d+) positive effects?(?:,? (?:excluding|except) (.+?))?(?: from (.+?))?(?: to (?:self|this character))?$/i))) { const ex = m[2] ? effList(m[2]) : null; if (m[2] && !ex) return []; return done([{ op: 'move', n: /all/i.test(m[1]) ? 99 : +m[1], kind: 'pos', from: m[3] ? target(m[3], 'primary', T) : { to: ctx.last || 'primary' }, to: 'self', ...(ex ? { except: ex } : {}) }]); }
  if ((m = s.match(/^copy and clear ([A-Z][\w ]+?)(?: from (.+))?$/)) && effectAt(m[1])) return done([{ op: 'move', n: 99, kind: isPositive(effectAt(m[1])) ? 'pos' : 'neg', effects: [effectAt(m[1])], from: m[2] ? target(m[2], 'primary', T) : { to: ctx.last || 'primary' }, to: 'self' }]);
  if ((m = s.match(/^end ([A-Z][\w ]+)$/)) && effectAt(m[1])) return done([{ op: 'clearFx', effect: effectAt(m[1]), n: 99, to: 'self' }]);
  if ((m = s.match(/^clear all battlefield effects on the (enemy|allied) side$/i))) return done([{ op: 'clearFields', side: /enemy/i.test(m[1]) ? 'enemy' : 'ally' }]);
  // Toad: "Enemy SUPPORT and CONTROLLER with Immunity and Safeguard have 2 Special ability Energy removed"
  if ((m = s.match(/^enemy ([A-Z][A-Z ,]+?) with (?:\d+ turns of )?(.+?) have (\d+) (special|ultimate) ability energy removed$/i)) && effList(m[2])) {
    const roles = m[1].split(/\s*(?:,|\band\b|\bor\b)\s*/).filter(Boolean).map(r => r[0] + r.slice(1).toLowerCase());
    return done([{ op: 'energy', n: -m[3], which: m[4].toLowerCase(), to: 'enemies', roles, hasAll: effList(m[2]) }]);
  }
  if ((m = s.match(/^generate (\d+) ability energy \+ (\d+) additional ability energy per (.+?) for (?:this character|self)$/i)) && perSpec(m[3], T)) return done([{ op: 'energy', n: +m[1], to: 'self' }, { op: 'energy', n: +m[2], per: perSpec(m[3], T), to: 'self' }]);
  if ((m = s.match(/^steal up to (\d+) ability energy from (.+)$/i))) return done([{ op: 'energy', n: -m[1], ...target(m[2], 'primary', T) }, { op: 'energy', n: +m[1], to: 'self' }]);
  if ((m = s.match(/^damage for each additional chain attack is reduced by (\d+)%$/i))) { const c = ctx.lastChain || (ctx.lastAttack?.to === 'chain' ? ctx.lastAttack : null); if (c) c.decay = +m[1] / 100; return [{ op: 'note' }]; }
  // chain breakers: by default a counterattack breaks a chain and a dodge doesn't; the kit can say otherwise
  if ((m = s.match(/^(dodge|counterattack) (does not break|breaks) this chain$/i))) { if (ctx.lastChain) ctx.lastChain[/^dodge/i.test(m[1]) ? 'dodgeBreaks' : 'counterOk'] = /^dodge/i.test(m[1]) ? /^breaks/i.test(m[2]) : /not/i.test(m[2]); return [{ op: 'note' }]; }
  // "(While this character has Charged,) this character cannot have their Speed Bar reduced" / "self and X allies cannot have their Speed Bar reduced"
  if ((m = s.match(/^(?:while (?:this character has |this character is )?([A-Z][\w ]+?),\s*)?(this character|self and (?:all )?(.+?) allies) cannot have (?:their|its) speed bar reduced$/i)) && (!m[1] || effectAt(m[1]))) return done([{ op: 'aura', noTmDown: true, ...(m[3] ? { traits: findTraits(m[3], T) } : { selfOnly: true }), ...(m[1] ? { effect: effectAt(m[1]) } : {}) }]);
  // "this attack will also have the additional effects of this character's Special - Name, targeting the primary target": the Special's effects, not its damage
  if ((m = s.match(/^this attack will also have the additional effects of this character's (basic|special|ultimate)\b.*$/i))) return done([{ op: 'useAbil', which: m[1].toLowerCase(), fxOnly: true, to: 'primary' }]);
  if ((m = s.match(/^attack (.+?),? with this character's (basic|special|ultimate)\b.*$/i))) return done([{ op: 'useAbil', which: m[2].toLowerCase(), ...target(m[1], 'primary', T) }]);
  if ((m = s.match(/^mind control that character to attack the most injured enemy$/i))) { const o = { op: 'mc', n: 1, from: 'subject', at: 'injuredEnemy', dmgAdd: 0, bonus: [] }; ctx.lastMc = o; return done([o]); }
  if ((m = s.match(/^mind control the ally with the highest damage to attack that enemy$/i))) { const o = { op: 'mc', n: 1, own: true, at: 'source', dmgAdd: 0, bonus: [] }; ctx.lastMc = o; return done([o]); }
  if ((m = s.match(/^trick (\d+|an?) random enem(?:y|ies) to attack the primary target$/i))) { const o = { op: 'mc', n: n(m[1]), from: 'randomEnemy', at: 'primary', dmgAdd: 0, bonus: [] }; ctx.lastMc = o; return done([o]); }
  if ((m = s.match(/^the (?:tricked|mind controlled|controlled) (?:enemy|character) (?:gains|attacks for) ([+-]\d+)% damage(?: for (?:this|each) attack)?$/i))) return [{ op: 'mcAdd', dmgAdd: +m[1] / 100 }];
  if ((m = s.match(/^revive (?:him|her|them) with (\d+)% (?:of max(?:imum)? )?health$/i)) && ctx.reviveNames) return done([{ op: 'revive', pct: +m[1], traits: [], names: ctx.reviveNames }]);
  if ((m = s.match(/^revive that ally at (\d+)% of max(?:imum)? health$/i))) { ctx.last = 'subject'; return done([{ op: 'revive', pct: +m[1], to: 'subject', traits: [] }]); }
  if ((m = s.match(/^[Ss]pread all ([A-Z][\w ]+?) from (.+?) to (.+)$/)) && effectAt(m[1])) return done([{ op: 'move', n: 99, kind: isPositive(effectAt(m[1])) ? 'pos' : 'neg', effects: [effectAt(m[1])], copy: true, from: target(m[2], 'primary', T), ...target(m[3], 'adjacent', T) }]);
  if ((m = s.match(/^gain a random positive effect from this list,?\s*(.+)$/i))) { const L = m[1].split(/\s*,\s*(?:and\s+)?/).map(x => effectAt(x.replace(/^\d+\s+|\s+for \d+ turns?$/gi, ''))).filter(Boolean); if (L.length) return done([{ op: 'randFx', n: 1, kind: 'pos', list: L, to: 'self' }]); }
  if ((m = s.match(/^(?:the )?(clone|[A-Z][\w ]+?)s? gains? (.+?) when summoned$/i)) || (m = s.match(/^(clone) gains (.+)$/i))) {
    const fxList = m[2].replace(/\s+for \d+ turns?/gi, '').split(/\s*(?:,|\band\b|\+)\s*/).filter(Boolean).map(x => { const q = x.match(/^(\d+)\s+(.+)$/); const e = effectAt(q ? q[2] : x); return e ? [e, q ? +q[1] : 1] : null; });
    if (fxList.length && fxList.every(Boolean)) return [{ op: 'onSummonFx', name: m[1], fxList }];
  }
  if ((m = s.match(/^(?:create an? |summon an? )?clone (?:of )?(?:the )?(primary target|self|this character)\b.*$/i))) return done([{ op: 'summon', n: 1, clone: /primary/i.test(m[1]) ? 'primary' : 'self', name: 'Clone' }]);
  if ((m = s.match(/^(attack .+?) \+ on crit,? reduce (?:the target's |that enemy's )?speed bar by (\d+)%$/i))) { const a = clause(m[1], ctx); if (a.length) return done([...a, { op: 'tm', to: ctx.last || 'primary', pct: -m[2], chance: 0.25 }]); }
  if ((m = s.match(/^(?:gain )?\+?(\d+)% chance to assist (.+?) allies on non-attack abilities$/i))) return [{ op: 'note' }];
  if ((m = s.match(/^(\d+)% chance to assist (.+?) allies$/i)) && findTraits(m[2], T).length) return [{ op: 'assistChance', pct: +m[1], traits: findTraits(m[2], T) }];
  if ((m = s.match(/^gain assist at \d+% damage from (\d+)(?:-(\d+))? (.+?) allies$/i)) && findTraits(m[3], T).length) return done([{ op: 'assist', n: Math.round((+m[1] + +(m[2] || m[1])) / 2), traits: findTraits(m[3], T) }]);
  if (/^this ability does not remove stealth|^lower the accuracy of enemies with blind|^the speed of this character and each .+ can only be reduced by slow|^clones of this character have reduced/i.test(s)) return [{ op: 'note' }];
  // "Copy 2 positive effects, except Stealth, from the primary target"
  if ((m = s.match(/^copy (\d+|an?|all) (?:random )?(positive|negative) effects?(?:,? (?:except|excluding) (.+?),?)?(?: from ((?:(?! to ).)+?))?(?:,? and apply (?:it|them) to self)?$/i)) && (m[3] || m[4]) && (!m[3] || effList(m[3].replace(/\band\s+/i, '')))) {
    const n0 = /^all$/i.test(m[1]) ? 99 : /^an?$/i.test(m[1]) ? 1 : +m[1];
    return done([{ op: 'move', n: n0, kind: /pos/i.test(m[2]) ? 'pos' : 'neg', copy: true, from: m[4] ? target(m[4], 'primary', T) : { to: ctx.last || 'primary' }, to: 'self', ...(m[3] ? { except: effList(m[3].replace(/\band\s+/i, '')) } : {}) }]);
  }
  // "Clear 2 Bleed and 2 random negative effects from self and all allies"
  if ((m = s.match(/^[Cc]lear (\d+) ([A-Z][\w ]+?) and (\d+) (?:random )?(negative|positive) effects? (?:from|on) (.+)$/)) && effectAt(m[2])) {
    const to = target(m[5], /pos/i.test(m[4]) ? 'primary' : 'self', T);
    return done([{ op: 'clearFx', effect: effectAt(m[2]), n: +m[1], ...to }, { op: 'clear', n: +m[3], kind: /pos/i.test(m[4]) ? 'pos' : 'neg', ...to }]);
  }
  // "Stun cannot be applied to this character"
  if ((m = s.match(/^([A-Z][\w ]+?) cannot be applied to this character$/)) && effectAt(m[1])) return [{ op: 'deny', own: true, selfOnly: true, effect: effectAt(m[1]), traits: [] }];
  // "Attack all enemies for 50% damage + 75% damage against any target with Safeguard"
  if ((m = s.match(/^(attack .+? for (\d+)% (?:damage|piercing)) \+ (\d+)% (?:damage|piercing) (?:against|vs\.?|to) (?:any )?(?:targets?|enem(?:y|ies)) with ([A-Z][\w ]+)$/i)) && effectAt(m[4])) {
    const a = clause(m[1], ctx); if (a.length) return done([...a, { op: 'vs', effects: [effectAt(m[4])], dmgAdd: +m[3] / +m[2] }]);
  }
  // "fill this character's and all Summoned UNDERWORLD allies' Speed Bars by 20%"
  if ((m = s.match(/^fill this character's and all (summoned )?(.+?) allies' speed bars? by (\d+)%$/i))) {
    const tr = findTraits(m[2], T); if (tr.length) return done([{ op: 'tm', to: 'self', pct: +m[3] }, { op: 'tm', to: 'otherAllies', traits: tr, pct: +m[3], ...(m[1] ? { summoned: true } : {}) }]);
  }
  if ((m = s.match(/^gain (?:an? )?assist from (?:an? )?random (.+?) all(?:y|ies)$/i)) && findTraits(m[1], T).length) return done([{ op: 'assist', n: 1, traits: findTraits(m[1], T) }]);
  // "All HAND and UNDERWORLD allies gain 5% chance to Revive with 10% of Max Health"
  if ((m = s.match(/^all (other |(.+?) )?allies gain \+?(\d+)% chance to revive(?: with (\d+)% (?:of )?(?:their )?max(?:imum)? health)?$/i))) {
    const tr = m[2] ? findTraits(m[2], T) : []; if (!m[2] || tr.length) return [{ op: 'reviveChance', pct: +m[3], to: 'otherAllies', traits: tr, ...(m[4] ? { at: +m[4] } : {}) }];
  }
  if ((m = s.match(/^drain for (\d+)% of (?:base )?damage$/i)) && ctx.lastAttack) { ctx.lastAttack.drain = +m[1]; return [{ op: 'note' }]; }
  if ((m = s.match(/^each target has ([A-Z][\w ]+?) prolonged by (?:a duration of )?(\d+)$/)) && effectAt(m[1])) return done([{ op: 'dur', delta: +m[2], n: 99, effects: [effectAt(m[1])], to: ctx.last || 'primary' }]);
  if ((m = s.match(/^heal (?:self )?(?:for )?(\d+)% of (?:this character's )?max(?:imum)? health per negative effect removed$/i))) return done([{ op: 'heal', to: 'self', pct: +m[1], src: 'self', perRemoved: true }]);
  s = s.replace(/\b(?:an? )?additional\s+(?=\+?\d)/gi, '').replace(/,\s*(?:excluding|except)\s+.+?,\s*(?=(?:on|from|to|for|by)\b)/i, ' ').replace(/\s+for\s+turns?\b/gi, '').replace(/\b((?:Down|Up|Slow|Bleed|Stun|Blind)) (\d+) turns\b/g, '$1 for $2 turns').replace(/,?\s+excluding\s+[^,]+$/i, '')
    .replace(/,\s*ignoring [^,]+?(?=,|$),?/i, ' ').replace(/\s+,/g, ',').replace(/^choose (\d+) random (.*?)all(y|ies) to (apply .+)$/i, '$4 to $1 random $2ally');
  s = s.replace(/,?\s+(?:up|down) to (?:a )?(?:max(?:imum)?|min(?:imum)?)(?: of)? [+\d][^,]*/gi, '').replace(/ that has an? negative effect\b/i, '').replace(/\b(?:an? )?additional\s+(?=[A-Z])/g, '');
  s = s.replace(/^(call \d+ .+? ally) that has the highest damage, that does not have [\w ]+?, (to attack.*)$/i, '$1 $2').replace(/^(call \d+ .+? allies) that have the highest damage, that do not have [\w ]+?, (to attack.*)$/i, '$1 $2')
  s = s.replace(/\s+within \d+ spaces\b/i, '').replace(/,?\s+to a max(?:imum)? of \d+$/i, '');
  s = s.replace(/^they\s+/i, '').replace(/^(gain .+?) for self$/i, '$1').replace(/^pull all enemies up to \d+ spaces toward the primary target, then attack primary and targets within \d+ spaces/i, 'Attack all enemies')
    .replace(/,?\s+(?:a )?maximum of \d+$/i, '').replace(/\bon all targets$/i, 'on all enemies');
  s = s.replace(/^before other characters' on spawn effects,\s*/i, '').replace(/^(?:always|also)\s+/i, '').replace(/\bto (\d+) additional allies\b/i, 'to $1 random allies');
  s = s.replace(/^(?:she|he|they) (?:applies|apply)\b/i, 'apply').replace(/\badditional\s+(?=random)/i, '').replace(/(?:^[Uu]p|\bup) to (?=\d+ random)/, '').replace(/^summon (an? )?second /i, 'summon $1');
  if (/^maximum of \d+ bonus attacks|^this ability cannot target summoned|^this clone scales|^longshot|^damage is increased by an amount equal to|^called ally attacks for|^pull all enemies up to|^clear all battlefield effects|^choose \d+ random enemy$|^clear the positive effect from the enemy|^reduce enemy assist chance|^lower the chance to assist|^apply -\d+% (?:resistance|armor|focus|accuracy)|^lower the (?:armor|resistance|focus)|^heal .+ for [\d,]+$|^the attack does no additional effects|^(?:when this character performs an iso-8 attack, counterattack, or an assist, )?the attack does no|^energy is granted to/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^lower (?:the )?crit chance (?:for|of) all enemies by (\d+)%$/i))) return [{ op: 'aura', who: 'enemies', critSub: +m[1] / 100 }];
  // enemy crit / counter auras with a trait or effect filter: "Lower Crit Chance by 50% for all MUTANT enemies", "Lower the Counterattack Chance for all BIO enemies with Immunity by 100%"
  if ((m = s.match(/^(?:lower|reduce) (?:the )?crit chance (?:of all enemies )?by (\d+)% for all ([A-Z][\w.\- ]+?) enemies$/i)) && findTraits(m[2], T).length) return [{ op: 'aura', who: 'enemies', critSub: +m[1] / 100, etraits: findTraits(m[2], T) }];
  if ((m = s.match(/^(?:lower|reduce) (?:the )?crit chance of all enemies by (\d+)%$/i))) return [{ op: 'aura', who: 'enemies', critSub: +m[1] / 100 }];
  if ((m = s.match(/^while this character has ([A-Z][\w ]+?), (?:lower|reduce) enemy crit chance by (\d+)%$/i)) && effectAt(m[1])) return [{ op: 'aura', who: 'enemies', ownerHas: effectAt(m[1]), critSub: +m[2] / 100 }];
  if ((m = s.match(/^(?:lower|reduce) the counterattack chance (?:for|of) all (?:([A-Z][\w.\- ]+?) )?enemies(?: with ([A-Z][\w ]+?))? by 100%$/i)) && (!m[1] || findTraits(m[1], T).length) && (!m[2] || effectAt(m[2]))) return [{ op: 'aura', who: 'enemies', noCounter: true, ...(m[1] ? { etraits: findTraits(m[1], T) } : {}), ...(m[2] ? { tHas: effectAt(m[2]) } : {}) }];
  // not modelled (the sim has no barrier cap or assist-chance stat): read so the copy list stays short
  if (/^(?:lower|reduce) max barrier of all enemies by \d+%$|^while this character does not have [A-Z][\w ]+?, reduce the assist chance for enemies by \d+%$/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^while this character has ([A-Z][\w ]+?) or ([A-Z][\w ]+?), lower the counterattack chance of all enemies by 100%$/i)) && effectAt(m[1]) && effectAt(m[2])) return [{ op: 'aura', who: 'enemies', noCounter: true, ownerHasAny: [effectAt(m[1]), effectAt(m[2])] }];
  if ((m = s.match(/^while (\d+) enemies have ([A-Z][\w ]+?), self and all allies gain (.+)$/i)) && effectAt(m[2]) && statList(m[3])) return [{ op: 'aura', who: 'allies', traits: [], enemyHas: effectAt(m[2]), enemyMin: +m[1], stats: statList(m[3]) }];
  if ((m = s.match(/^enemies with barrier cannot gain ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return [{ op: 'deny', effect: effectAt(m[1]), traits: [], whenBarrier: true }];
  if ((m = s.match(/^gain \+(\d+)% (?:extra )?crit chance (?:on|against) any target(?: that has a negative effect)?$/i))) return [{ op: 'vs', critAdd: +m[1] / 100, effects: NEGATIVE }];
  if ((m = s.match(/^(?:each attack|attacks|this attack) deals? (?:an? )?\+?(\d+)% (?:additional |extra |more )?damage(?: per (.+))?$/i))) { const per = m[2] ? perSpec(m[2], T) : null; if (m[2] && !per) return []; return [{ op: 'abil', dmgAdd: +m[1] / 100, ...(per ? { per } : {}) }]; }
  if ((m = s.match(/^this attack (?:does|deals) (\d+)% more damage$/i))) return [{ op: 'abil', dmgAdd: +m[1] / 100 }];
  if (/^this attack deals double damage(?: to all enemies)?$/i.test(s)) return [{ op: 'abil', dmgAdd: 1 }];
  if (/^this attack deals double damage to summoned characters$/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^this attack does (\d+)% (damage|piercing)$/i)) && ctx.lastAttack) return done([{ ...ctx.lastAttack, pct: +m[1], pierce: /pierc/i.test(m[2]) }]);
  if ((m = s.match(/^(stun|blind|slow) (?:the )?(?:primary )?target$/i))) return done([{ op: 'apply', effect: effectAt(m[1]), count: 1, to: ctx.last || 'primary' }]);
  if ((m = s.match(/^gain an? (?:random )?positive effect(?: for \d+ turns?)?$/i))) return done([{ op: 'randFx', kind: 'pos', n: 1, to: 'self' }]);
  if ((m = s.match(/^(gain|apply) (one|an?|\d+) of the following[:,]\s*(.+?)(?:\s+to\s+(.+))?$/i))) { const list = m[3].split(/\s*(?:,|\bor\b|\band\b)\s*/).filter(Boolean).map(effectAt); if (list.length && list.every(Boolean)) return done([{ op: 'randFx', n: n(m[2]), kind: isPositive(list[0]) ? 'pos' : 'neg', list, ...target(m[4], /gain/i.test(m[1]) ? 'self' : (ctx.last || 'primary'), T) }]); }
  if ((m = s.match(/^clear all but (\d+) ([A-Z][\w ]+?)(?: on (?:self|this character))?$/)) && effectAt(m[2])) return done([{ op: 'clearFx', effect: effectAt(m[2]), keep: +m[1], to: 'self' }]);
  if ((m = s.match(/^reduce all ([A-Z][\w ]+)$/)) && effectAt(m[1])) return done([{ op: 'clearFx', effect: effectAt(m[1]), n: 99, to: ctx.last || 'primary' }]);
  if ((m = s.match(/^chain to all enemies for (\d+)% (damage|piercing)$/i))) return done([{ op: 'attack', to: 'enemies', pct: +m[1], pierce: /pierc/i.test(m[2]), hits: 1 }]);
  if ((m = s.match(/^repeat this attack against a different adjacent target$/i)) && ctx.lastAttack) return done([{ op: 'attack', to: 'chain', n: 1, pct: ctx.lastAttack.pct, pierce: ctx.lastAttack.pierce, hits: 1 }]);
  if ((m = s.match(/^copy the positive effect to self$/i))) return done([{ op: 'move', n: 1, kind: 'pos', from: { to: 'randomEnemy' }, to: 'self' }]);
  if ((m = s.match(/^gain (?:an? )?assist from all (.+?) allies$/i))) return done([{ op: 'assist', n: 5, name: m[1].replace(/s$/, '').split(/\s+/).pop() }]);
  if ((m = s.match(/^redistribute (\d+)% health from (?:this character|self) to (.+)$/i))) return done([{ op: 'share', pct: +m[1], ...target(m[2], 'allies', T) }]);
  if ((m = s.match(/^redistribute (?:health between self and (.+?) evenly|your total squad health evenly)$/i))) return done([{ op: 'even', ...target(m[1] ? 'self and ' + m[1] : 'self and all allies', 'allies', T) }]);
  if ((m = s.match(/^heal (?:self )?(?:for )?(\d+)% of (?:this character's )?max health \+ (\d+)% of (?:this character's )?max health per (.+)$/i)) && perSpec(m[3].replace(/\s+or\s+[A-Z][\w ]+? ally$/, ' ally'), T)) return done([{ op: 'heal', to: 'self', pct: +m[1], src: 'self', per: { ...perSpec(m[3].replace(/\s+or\s+[A-Z][\w ]+? ally$/, ' ally'), T), pct: +m[2] } }]);
  if ((m = s.match(/^mind control the primary target to attack the most injured enemy$/i))) { const o = { op: 'mc', n: 1, from: 'primary', at: 'injuredEnemy', dmgAdd: 0, bonus: [] }; ctx.lastMc = o; return done([o]); }
  if ((m = s.match(/^apply ([A-Z][\w ]+?) \+ (\d+) random (positive|negative) effects? to (.+)$/)) && effectAt(m[1])) { const to = target(m[4], 'self', T); return done([{ op: 'apply', effect: effectAt(m[1]), count: 1, ...to }, { op: 'randFx', n: +m[2], kind: /pos/i.test(m[3]) ? 'pos' : 'neg', ...to }]); }
  if ((m = s.match(/^lose (\d+) ([A-Z][\w ]+?) per successful bonus attack$/i)) && effectAt(m[2]) && ctx.lastAttack?.extraPer) return done([{ op: 'clearFx', effect: effectAt(m[2]), n: +m[1], perBonus: true, to: 'self' }]);
  s = s.replace(/\s+as well$/i, '').replace(/\s+per successful bonus attack$/i, '').replace(/(by \+?\d+),\s+on\b/i, '$1 on').replace(/\s+with unlimited range\b/i, '');
  // mind control: enemies attack the primary target (or each other)
  if ((m = s.match(/^mind control (\d+|an?|one|two|three) (?:random )?(?:non-summoned )?(?:adjacent )?enem(?:y|ies) to attack (a different random enemy|the primary target)$/i))) { const o = { op: 'mc', n: n(m[1]), from: 'randomEnemy', at: /random/i.test(m[2]) ? 'randomEnemy' : 'primary', dmgAdd: 0, bonus: [] }; ctx.lastMc = o; return done([o]); }
  if ((m = s.match(/^mind control the (\d+) enemy or ally characters with the most damage to attack the primary target$/i))) { const o = { op: 'mc', n: +m[1], from: 'topDmgEnemy', at: 'primary', dmgAdd: 0, bonus: [] }; ctx.lastMc = o; return done([o]); }
  if ((m = s.match(/^mind control the primary target to attack the lowest speed,? (?:non-summoned )?enemy (\d+) times$/i))) { const o = { op: 'mc', n: 1, from: 'primary', at: 'slowEnemy', dmgAdd: 0, bonus: [] }; ctx.lastMc = o; return done(Array.from({ length: Math.min(3, +m[1]) }, () => o)); }
  if ((m = s.match(/^mind control that enemy to attack the primary target$/i))) { const o = { op: 'mc', n: 1, from: ctx.last || 'topDmgEnemy', at: 'primary', dmgAdd: 0, bonus: [] }; ctx.lastMc = o; return done([o]); }
  if ((m = s.match(/^mind control the enemy(?: or ally)? character with the most damage to attack the primary target(?: \+ (\d+)% chance to control a second character)?$/i))) {
    const o = { op: 'mc', n: 1, from: 'topDmgEnemy', at: 'primary', dmgAdd: 0, bonus: [] }; ctx.lastMc = o;
    return done(m[1] ? [o, { op: 'mc', n: 1, from: 'randomEnemy', at: 'primary', dmgAdd: 0, bonus: o.bonus, chance: +m[1] / 100 }] : [o]);
  }
  if ((m = s.match(/^(?:the )?controlled (?:enemy|enemies|character|characters) gains? \+(\d+)% damage(?: for (?:this|each) attack)?$/i))) return [{ op: 'mcAdd', dmgAdd: +m[1] / 100 }];
  // summons fill empty slots only
  if (/^possible summons\b|^one of the mirror images has|^this secondary attack can target|^energy is granted to random|^this may be triggered by passives|^each attack deals piercing|^this will not stack with|^the focus of this character|^this attack gains (?:additional )?piercing equal to|^apply \+\d+% crit chance to additional allies|chance to bonus attack increases to|^enemies with [\w ]+ are attacked with piercing|^when an enemy misses, lose/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^summon ([A-Z][\w.' ()-]+?) with (.+)$/)) && !/normal damage/i.test(m[2])) {
    const fxList = m[2].split(/\s*(?:,|\band\b)\s*/).filter(Boolean).map(x => { const q = x.match(/^(\d+)\s+(.+)$/); const e = effectAt(q ? q[2] : x); return e ? [e, q ? +q[1] : 1] : null; });
    if (fxList.length && fxList.every(Boolean)) return done([{ op: 'summon', n: 1, name: m[1], fxList }]);
  }
  if ((m = s.match(/^summon an? missing (.+?) ally from the following list:\s*(.+)$/i))) return done([{ op: 'summon', n: 1, names: m[2].split(/\s*,\s*(?:or\s+|and\s+)?/).filter(Boolean), missing: true }]);
  if ((m = s.match(/^[Ss]ummon (?:an? |(\d+)(?:-(\d+))? )?([A-Z][\w.' ()-]+?)(?: at (\d+)% normal damage and (\d+)% of normal [Hh]ealth)?(?: with (\d+) ([A-Z][\w ]+?))?(?: for each ([A-Z][\w ]+?) on this character)?$/))) {
    const k = m[1] ? Math.round((+m[1] + +(m[2] || m[1])) / 2) : 1;
    const name = m[3].replace(/\s+(?:allies|ally)$/i, '').replace(/([^s])s$/, '$1');
    return done([{ op: 'summon', n: k, ...(m[2] ? { n: +m[1], nMax: +m[2] } : {}), name, atk: m[4] ? +m[4] / 100 : undefined, hp: m[5] ? +m[5] / 100 : undefined, ...(m[6] && effectAt(m[7]) ? { fx: [effectAt(m[7]), +m[6]] } : {}), ...(m[8] && effectAt(m[8]) ? { per: { k: 'selfFx', effect: effectAt(m[8]) } } : {}) }]);
  }
  if ((m = s.match(/^mirror images gain ([A-Z][\w ]+)$/i)) && effectAt(m[1])) return done([{ op: 'apply', effect: effectAt(m[1]), count: 1, to: 'otherAllies', names: ['Mirror Image'] }]);
  if ((m = s.match(/^become ([A-Z][\w ]+)$/)) && effectAt(m[1])) return done([{ op: 'apply', effect: effectAt(m[1]), count: 1, to: 'self' }]);
  if ((m = s.match(/^repeat attack using a new primary target randomly chosen from the previous secondary targets$/i)) && ctx.lastAttack) return done([{ ...ctx.lastAttack, to: 'randomEnemy' }]);
  if ((m = s.match(/^(?:rebound )?chain for (\d+)% (damage|piercing) to a number of adjacent targets equal to the number of ([A-Z][\w ]+?) on this character$/i)) && effectAt(m[3])) return done([{ op: 'attack', to: 'chain', n: 0, nPer: { k: 'selfFx', effect: effectAt(m[3]) }, pct: +m[1], pierce: /pierc/i.test(m[2]), hits: 1 }]);
  if ((m = s.match(/^(?:rebound )?chain to \+?(\d+) adjacent targets? per ([A-Z][\w ]+?) on this character$/i)) && effectAt(m[2]) && ctx.lastAttack) return done([{ op: 'attack', to: 'chain', n: 0, nPer: { k: 'selfFx', effect: effectAt(m[2]), mult: +m[1] }, pct: ctx.lastAttack.pct, pierce: ctx.lastAttack.pierce, hits: 1 }]);
  if ((m = s.match(/^chain to (\d+) adjacent targets?$/i)) && ctx.lastAttack) return done([{ op: 'attack', to: 'chain', n: +m[1], pct: ctx.lastAttack.pct, pierce: ctx.lastAttack.pierce, hits: 1 }]);
  if ((m = s.match(/^chain to target adjacent to primary and attack that target and all adjacent targets for (\d+)% (damage|piercing)$/i))) return done([{ op: 'attack', to: 'adjacent', pct: +m[1], pierce: /pierc/i.test(m[2]), hits: 1 }]);
  if ((m = s.match(/^bonus attack (?:that|each) enemy for (\d+)% (damage|piercing) for each positive effect on (?:it|them|that enemy)$/i))) return done([{ op: 'attack', to: 'enemies', pct: +m[1], pierce: /pierc/i.test(m[2]), hits: 0, hitsPerT: { k: 'targetPos' } }]);
  if ((m = s.match(/^apply ([A-Z][\w ]+?) and the opposite of (\d+|an?) random positive effects? on (?:this character|self) to (.+)$/)) && effectAt(m[1])) { const to = target(m[3], 'primary', T); return done([{ op: 'apply', effect: effectAt(m[1]), count: 1, ...to }, { op: 'oppPos', n: n(m[2]), ...to }]); }
  if ((m = s.match(/^apply ([A-Z][\w ]+?) to (that character|that ally|self|this character) and ([A-Z][\w ]+?) to (that character|that ally|self|this character)$/)) && effectAt(m[1]) && effectAt(m[3])) return done([{ op: 'apply', effect: effectAt(m[1]), count: 1, ...target(m[2], 'self', T) }, { op: 'apply', effect: effectAt(m[3]), count: 1, ...target(m[4], 'self', T) }]);
  if ((m = s.match(/^drain (\d+)%$/i))) return [{ op: 'abil', drain: +m[1] }];
  if ((m = s.match(/^each target has (\d+) (?:random )?(negative|positive) effects? prolonged by (?:a )?duration of (\d+)$/i))) return done([{ op: 'dur', delta: +m[3], n: +m[1], kind: /pos/i.test(m[2]) ? 'pos' : 'neg', to: ctx.last || 'primary' }]);
  if ((m = s.match(/^heal (?:self|this character) for (\d+)% per negative effect flipped$/i))) return done([{ op: 'heal', to: 'self', pct: +m[1], src: 'self', perFlipped: true }]);
  if ((m = s.match(/^flip (\d+) ([A-Z][\w ]+?)(?: on (.+))?$/)) && effectAt(m[2]) && effectAt(m[2]).length >= m[2].length - 1) return done([{ op: 'flipFx', effect: effectAt(m[2]), ...target(m[3], ctx.last || 'primary', T) }]);
  if ((m = s.match(/^flip ([A-Z][\w ]+?) (?:to|into) ([A-Z][\w ]+?)(?: on (.+))?$/)) && effectAt(m[1]) && effectAt(m[2])) return done([{ op: 'flipFx', effect: effectAt(m[1]), into: effectAt(m[2]), ...target(m[3], ctx.last || 'primary', T) }]);
  if ((m = s.match(/^copy (\d+|an?) random (positive|negative) effects? on (.+?) to (.+)$/i))) return done([{ op: 'move', n: n(m[1]), kind: /pos/i.test(m[2]) ? 'pos' : 'neg', copy: true, from: target(m[3], 'primary', T), ...target(m[4], 'self', T) }]);
  if ((m = s.match(/^lose (\d+) ([A-Z][\w ]+?) for each (.+)$/)) && effectAt(m[2]) && perSpec(m[3], T)) return done([{ op: 'clearFx', effect: effectAt(m[2]), n: +m[1], per: perSpec(m[3], T), to: 'self' }]);
  if ((m = s.match(/^revive with \+(\d+)% of this character's max(?:imum)? health per ([A-Z][\w ]+?)(?: on this character)?$/i)) && effectAt(m[2])) return [{ op: 'reviveBonus', pct: +m[1], effect: effectAt(m[2]) }];
  if ((m = s.match(/^while this character has ([A-Z][\w ]+?),? lower accuracy by 100% for all enemies$/i)) && effectAt(m[1])) return [{ op: 'aura', who: 'enemies', ownerHas: effectAt(m[1]), miss: true }];
  if ((m = s.match(/^until this character takes (?:their|its|his|her) first turn, lower (?:the )?crit chance of all enemies by (\d+)%$/i))) return [{ op: 'aura', who: 'enemies', critSub: +m[1] / 100, untilTurn: true }];
  if (/^(?:non-[\w-]+ )?enemies cannot have their speed (?:bar )?increased(?: except by positive effects)?$/i.test(s)) return [{ op: 'aura', who: 'enemies', noTmUp: true }];
  if ((m = s.match(/^while this character has ([A-Z][\w ]+?),? this character cannot gain,? (.+)$/i)) && effectAt(m[1])) {
    const effs = m[2].split(/\s*(?:,|\bor\b|\band\b)\s*/).filter(Boolean).map(x => effectAt(x)).filter(Boolean);
    if (effs.length) return effs.map(e => ({ op: 'deny', own: true, selfOnly: true, effect: e, traits: [], whenHas: effectAt(m[1]) }));
  }
  // "Repeat this attack 2 additional times" adds hits to the last attack; a bare "repeat this attack" (after a condition) runs it again
  if ((m = s.match(/^repeat this attack for each (.+?)(?:,.*)?$/i)) && ctx.lastAttack && perSpec(m[1].replace(/ on this character$/i, ' on self'), T)) { ctx.lastAttack.extraPer = perSpec(m[1].replace(/ on this character$/i, ' on self'), T); return [{ op: 'note' }]; }
  if ((m = s.match(/^repeat this attack targeting (.+)$/i)) && ctx.lastAttack) return done([{ ...ctx.lastAttack, ...target(m[1], 'primary', T) }]);
  if ((m = s.match(/^repeat this attack(?:\s+(\d+|one|two|three|an?)\s+(?:(?:additional|more)\s+)?times?)?$/i))) {
    if (!ctx.lastAttack) return [];
    if (m[1]) { ctx.lastAttack.hits = (ctx.lastAttack.hits || 1) + n(m[1]); return [{ op: 'note' }]; }
    return done([{ ...ctx.lastAttack }]);
  }
  if ((m = s.match(/^damage is increased by (\d+)% per (.+)$/i))) { const per = perSpec(m[2], T); if (per) return [{ op: 'abil', dmgAdd: +m[1] / 100, per }]; }
  if ((m = s.match(/^additionally[:,]?\s*\+(\d+)%\s*(piercing|damage) to (.+)$/i))) return done([{ op: 'attack', ...target(m[3], 'primary', T), pct: +m[1], pierce: /pierc/i.test(m[2]), hits: 1 }]);
  if ((m = s.match(/^revive (?:at|with) (\d+)% of this character's max(?:imum)? health$/i))) return done([{ op: 'revive', self: true, pct: +m[1] }]);
  // "..., instead": an alternative that replaces the normal attack/effect when its condition holds
  if ((m = s.match(/^steal (\d+)% of (?:each|the) target's max(?:imum)? health and redistribute to (.+)$/i))) return done([{ op: 'steal', pct: +m[1], to: ctx.last || 'primary', mult: 1, dest: target(m[2], 'self', T) }]);
  if ((m = s.match(/^(?:always\s+)?steal (\d+)% health from (.+?) and redistribute (?:(\d+)% (?:of )?(?:the )?health stolen )?to (.+?)$/i)))
    return done([{ op: 'steal', pct: +m[1], ...target(m[2], 'primary', T), mult: m[3] ? +m[3] / 100 : 1, dest: target(m[4], 'self', T) }]);
  if ((m = s.match(/^(?:transfer|steal|copy and clear)\s+(\d+|all|an?)?\s*(.+?)\s+from\s+(.+?)(?:\s+to\s+(.+))?$/i)) && effList(m[2]))
    return done([{ op: 'move', n: m[1] ? n(m[1]) : 99, kind: isPositive(effList(m[2])[0]) ? 'pos' : 'neg', effects: effList(m[2]), from: target(m[3], 'primary', T), ...target(m[4], 'self', T) }]);
  if ((m = s.match(/^gain \+(\d+)% (?:extra )?(crit chance|damage) for (?:this|each) (?:attack|action)$/i))) return [{ op: 'abil', [/crit/i.test(m[2]) ? 'critAdd' : 'dmgAdd']: +m[1] / 100 }];
  if ((m = s.match(/^apply -(\d+)% (speed|crit damage|crit chance|damage) to all enemies$/i))) return [{ op: 'stat', stat: m[2].toLowerCase(), key: STATS[m[2].toLowerCase()], pct: -m[1], to: 'enemies' }];
  if (/^this character cannot be revived|^\+\d+% increase to |^each attack redistributes a maximum/i.test(s)) return [{ op: 'note' }];
  // stats the sim does not model: understood, no effect
  if (/^(?:(?:this attack|this ability|this character|this|[\w.\- ]+ allies)\s+)?(?:gains?\s+|has\s+)?\+?[\d,]+%?\s+(?:extra\s+|additional\s+)?(?:damage reduction|accuracy)\b/i.test(s)) return [{ op: 'note' }];
  if (/^(?:this will not spread|repeat attacks ignore|this bypasses|this attack ignores (?!defense up))/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^(?:clear|remove) (?:all )?barrier(?:\s+(?:on|from)\s+(.+))?$/i))) return done([{ op: 'clearBarrier', ...target(m[1], ctx.last || 'primary', T) }]);
  if ((m = s.match(/^(apply|gain)\s+(\d+|an?|one|two|three)\s+random (positive|negative) effects? from (?:this|the) list(?:[:,]\s*(.+?))?(?:\s+to\s+(.+))?$/i))) {
    const list = m[4] ? m[4].split(/\s*(?:,|\bor\b|\band\b)\s*/).filter(Boolean).map(effectAt) : ctx.list;
    if (list && list.length && list.every(Boolean)) { ctx.list = list; return done([{ op: 'randFx', kind: /pos/i.test(m[3]) ? 'pos' : 'neg', n: n(m[2]), list, ...target(m[5], /gain/i.test(m[1]) || /pos/i.test(m[3]) ? 'self' : (ctx.last || 'primary'), T) }]); }
  }

  // modifiers of the current attack
  if (/^this character cannot block\b/i.test(s)) return [{ op: 'noBlock' }];
  if (/^(?:this attack|these attacks|this cannot be (?:blocked|dodged))\b/i.test(s) && /unavoidable|cannot (?:be )?(?:miss|missed|dodged|blocked)|ignores? defense up/i.test(s))
    return [{ op: 'flag', unavoidable: /unavoidable|miss|dodged/i.test(s), ignoreDefUp: /ignores? defense up/i.test(s), unblockable: /blocked/i.test(s) }];
  if (/^this attack always crits/i.test(s)) return [{ op: 'abil', alwaysCrit: true }];
  if ((m = s.match(/^this attack gains \+?(\d+)% (?:extra |additional )?(crit chance|damage) (?:against|vs\.?) (?:any )?(?:enem(?:y|ies)|targets?) with (.+)$/i)) && effList(m[3])) return [{ op: 'vs', [/crit/i.test(m[2]) ? 'critAdd' : 'dmgAdd']: +m[1] / 100, effects: effList(m[3]) }];
  if ((m = s.match(/^this (?:attack )?(?:gains|has) \+?(\d+)% (?:additional |extra )?(crit chance|damage|piercing)(?: and \+?\d+% crit damage)?(?: on each attack)?(?:\s+(?:per|for each)\s+(.+))?$/i))) {
    const per = m[3] ? perSpec(m[3], T) : null; if (m[3] && !per) return [];
    return [{ op: 'abil', [/crit/i.test(m[2]) ? 'critAdd' : 'dmgAdd']: +m[1] / 100, ...(per ? { per } : {}) }];
  }
  if ((m = s.match(/^this attack gains \+?(\d+)% crit damage(?: for this attack)?$/i))) return [{ op: 'abil', dmgAdd: +m[1] / 100 * 0.4 }];
  if ((m = s.match(/^this attack deals \+?(\d+)% (?:extra )?damage(?: against targets with (.+)| to targets below (\d+)% max(?:imum)? health)?$/i))) {
    if (m[2]) { const effs = effList(m[2]); if (effs) return [{ op: 'vs', dmgAdd: +m[1] / 100, effects: effs }]; return []; }
    return [{ op: 'abil', dmgAdd: +m[1] / 100, ...(m[3] ? { belowPct: +m[3] } : {}) }];
  }
  if ((m = s.match(/^this character's attacks deal \+?(\d+)% (?:damage|piercing) to any (.+?) enem(?:y|ies)$/i))) { const tr = findTraits(m[2], T); if (tr.length) return [{ op: 'vsTrait', dmgAdd: +m[1] / 100, traits: tr }]; }
  if ((m = s.match(/^gain \+(\d+)% (?:extra )?damage per (.+)$/i)) && perSpec(m[2], T)) return [{ op: 'abil', dmgAdd: +m[1] / 100, per: perSpec(m[2], T) }];
  if ((m = s.match(/^gain \+?(\d+)% chance to revive on death$/i))) return [{ op: 'reviveChance', pct: +m[1] }];
  if ((m = s.match(/^(?:(.+?)\s+)?gains? revive once with (\d+)% of (?:this|their) character's max(?:imum)? health$/i))) { const to = target(m[1] || 'self', 'self', T); return done([{ op: 'apply', effect: 'Revive Once', count: 1, ...to }, { op: 'reviveAt', pct: +m[2], ...to }]); }
  // auras: "While this character or any TECH VILLAIN ally has Offense Up, they gain +20% Crit Chance and +15% Crit Damage"
  if ((m = s.match(/^while (?:this character or )?(?:any )?(.*?)\s*all(?:y|ies) (?:has|have) ([A-Z][\w ]+?),\s*(?:they|that ally) gains? (.+)$/i)) && effectAt(m[2])) {
    const L = statList(m[3]); if (L) return [{ op: 'aura', who: 'allies', traits: findTraits(m[1], T), effect: effectAt(m[2]), stats: L }];
  }
  if ((m = s.match(/^while this character has ([A-Z][\w ]+?)(?: or [A-Z][\w ]+?)?,\s*lower the (crit chance(?: and crit damage)?) of all enemies by (\d+)%$/i)) && effectAt(m[1]))
    return [{ op: 'aura', who: 'enemies', ownerHas: effectAt(m[1]), critSub: +m[3] / 100 }];
  if ((m = s.match(/^lower enemy crit chance by (\d+)%(?: while this character does not have ([A-Z][\w ]+))?$/i)))
    return [{ op: 'aura', who: 'enemies', ownerLacks: m[2] ? effectAt(m[2]) : null, critSub: +m[1] / 100 }];
  if ((m = s.match(/^for each (.+?)(?: on this character)?, gain \+(\d+)% (damage|drain|crit chance)(?: and .*)?$/i)) && perSpec(m[1], T))
    return [{ op: 'perStat', per: perSpec(m[1], T), key: m[3].toLowerCase(), pct: +m[2] }];
  if ((m = s.match(/^flip all the following positive effects (?:to|into) negative effects:\s*(.+)$/i))) { const effs = m[1].split(/\s*(?:,|\band\b)\s*/).filter(Boolean).map(effectAt).filter(Boolean); if (effs.length) return done(effs.map(e => ({ op: 'flipFx', effect: e, to: ctx.last || 'primary' }))); }
  if ((m = s.match(/^repeat this attack (\d+)-(\d+) (?:additional |more )?times$/i)) && ctx.lastAttack) { ctx.lastAttack.hits = (ctx.lastAttack.hits || 1) + +m[1]; ctx.lastAttack.hitsMaybe = +m[2] - +m[1]; return [{ op: 'note' }]; }
  if ((m = s.match(/^repeat the above (\d+|one|two|three) (?:additional )?times?$/i)) && ctx.lastAttack) { ctx.lastAttack.hits = (ctx.lastAttack.hits || 1) + n(m[1]); return [{ op: 'note' }]; }
  if (/^this can only trigger once per|^that ally gains \+\d+% damage for this attack|^when forced to attack/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^(?:call an assist|gain an assist) from (?:the |an? )?(.+?) ally(?: with the highest damage)?$/i)) && findTraits(m[1], T).length) return done([{ op: 'assist', n: 1, traits: findTraits(m[1], T) }]);
  if ((m = s.match(/^lower the damage(?: and [a-z ]+?)? of all enemies with ([A-Z][\w ]+?) by (\d+)%$/i)) && effectAt(m[1])) return [{ op: 'aura', who: 'enemies', dmgSub: +m[2] / 100, whenHas: effectAt(m[1]) }];
  if ((m = s.match(/^for every (\d+) ([A-Z][\w ]+?), gain (.+?) for self and all (.+?) allies$/i)) && effectAt(m[2])) {
    const L = (statList(m[3].replace(/,?\s*(?:and\s+)?\+\d+% block chance/i, '')) || []).filter(x => x.key); if (L.length) return [{ op: 'aura', who: 'allies', traits: findTraits(m[4], T), perOwner: { effect: effectAt(m[2]), div: +m[1] }, stats: L }];
  }
  if ((m = s.match(/^redistribute (\d+)% of this character's max(?:imum)? health from self to (.+)$/i))) return done([{ op: 'share', pct: +m[1], ...target(m[2], 'allies', T) }]);
  if ((m = s.match(/^redistribute total health evenly between self and (.+)$/i))) return done([{ op: 'even', ...target('self and ' + m[1], 'allies', T) }]);
  if ((m = s.match(/^repeat this attack on (.+)$/i)) && ctx.lastAttack) return done([{ ...ctx.lastAttack, ...target(m[1].replace(/\badditional\s+/i, ''), 'primary', T) }]);
  if ((m = s.match(/^call (\d+) random allies to each attack/i))) return done([{ op: 'assist', n: +m[1], traits: [] }]);
  if (/^\(|^this cannot be dodged$|^lower the assist chance/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^all attacks ignore defense up$/i))) return [{ op: 'aura', who: 'allies', selfOnly: true, traits: [], ignoreDefUp: true, stats: [] }];
  if ((m = s.match(/^this attack gains \+(\d+)% (damage|crit chance) against targets with (.+)$/i)) && effList(m[3])) return [{ op: 'vs', [/crit/i.test(m[2]) ? 'critAdd' : 'dmgAdd']: +m[1] / 100, effects: effList(m[3]) }];
  if ((m = s.match(/^\+(\d+)% (piercing|damage) to (.+)$/i))) return done([{ op: 'attack', ...target(m[3], 'primary', T), pct: +m[1], pierce: /pierc/i.test(m[2]), hits: 1 }]);
  if ((m = s.match(/^this attack does \+?(\d+)% (piercing|damage) to each target$/i))) return done([{ op: 'attack', to: ctx.lastAttack?.to || 'primary', pct: +m[1], pierce: /pierc/i.test(m[2]), hits: 1 }]);
  if ((m = s.match(/^this ability deals double damage against the primary target if they have (.+)$/i)) && effList(m[1])) return [{ op: 'vs', dmgAdd: 1, effects: effList(m[1]) }];
  if ((m = s.match(/^gain the opposite of all negative effects(?:,? excluding [^,]+,?)? on (?:the )?(?:primary )?target$/i))) return done([{ op: 'opposite', to: 'self' }]);
  if (/^(?:gain \+\d+% chance to assist on non-attack abilities|attacks always crit if the target is summoned|this action gains \+\d+%)/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^(?:gain )?revive once with (\d+)% of this character's max(?:imum)? health(?: \+ (\d+)% for each (.+?))?$/i))) {
    const per = m[3] ? perSpec(m[3], T) : null; if (m[3] && !per) return [];
    return done([{ op: 'apply', effect: 'Revive Once', count: 1, to: 'self' }, { op: 'reviveAt', pct: +m[1], to: 'self', ...(per ? { per: { ...per, pct: +m[2] } } : {}) }]);
  }
  if ((m = s.match(/^this character cannot gain (.+)$/i)) && effList(m[1])) return effList(m[1]).map(e => ({ op: 'deny', own: true, selfOnly: true, effect: e, traits: [] }));
  // "this character and all VIGILANTE allies cannot gain Bleed"
  if ((m = s.match(/^this character and all (.+?) allies cannot gain ([A-Z][\w ]+)$/i)) && effectAt(m[2])) return [{ op: 'deny', own: true, effect: effectAt(m[2]), traits: findTraits(m[1], T) }];
  if ((m = s.match(/^this character and all allies cannot gain (.+)$/i)) && effList(m[1])) return effList(m[1]).map(e => ({ op: 'deny', own: true, effect: e, traits: [] }));
  if ((m = s.match(/^heal (?:self )?(?:for )?(\d+)% of this character's max(?:imum)? health \+ (\d+)% per negative effect cleared$/i))) return done([{ op: 'heal', to: 'self', pct: +m[1], src: 'self', perCleared: +m[2] }]);
  if ((m = s.match(/^[Ff]lip (?:a|another|1) random positive effect (?:to|into) (?:an? )?[A-Z][\w ]+?(?: on (.+))?$/))) return done([{ op: 'flip', n: 1, ...(m[1] ? target(m[1], 'primary', T) : { to: ctx.last || 'primary' }) }]);
  if ((m = s.match(/^flip all other positive effects (?:to|into) negative effects(?: on (.+))?$/i))) return done([{ op: 'flip', n: 99, ...(m[1] ? target(m[1], 'primary', T) : { to: ctx.last || 'primary' }) }]);
  // "While any enemy has Immunity, all allies gain +40% Crit Chance", "Whenever any enemy has Taunt, gain +50% Crit Damage"
  if ((m = s.match(/^(?:while|whenever) any enemy has ([A-Z][\w ]+?),\s*(all allies |this character )?gains? (.+)$/i)) && effectAt(m[1])) {
    const L = statList(m[3]); if (L) return [{ op: 'aura', who: 'allies', traits: [], enemyHas: effectAt(m[1]), selfOnly: !/all allies/i.test(m[2] || ''), stats: L }];
  }
  // "Enemies below 50% Health cannot gain Stealth", "enemies cannot gain Immunity"
  if ((m = s.match(/^(?:(.+?)\s+)?enemies(?: below (\d+)% health)? cannot (?:gain|spawn with) ([A-Z][\w ]+)$/i)) && effectAt(m[3]) && effectAt(m[3]).length >= m[3].length - 1)
    return [{ op: 'deny', effect: effectAt(m[3]), ...(m[2] ? { belowPct: +m[2] } : {}), traits: m[1] ? findTraits(m[1], T) : [] }];
  if (/^enemies cannot summon/i.test(s) || /^(?:enemies|characters) killed by .* cannot (?:be )?revived?$/i.test(s) || /^(?:(?:[\w.\- ]+ allies\s+)?gains?\s+)?\+\d+% resist$/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^heal (?:self )?for (\d+)% of this character's max(?:imum)? health per negative effect removed$/i))) return done([{ op: 'heal', to: 'self', pct: +m[1], src: 'self', perRemoved: true }]);
  if (/^(?:all allies receive \+?\d+ health|if this character dies, their passive|[\w ]+ cannot be revived|this cannot be dodged|if [\w ]+ is an ally, (?:she|he) also gains)|forced to attack/i.test(s)) return [{ op: 'note' }];
  if ((m = s.match(/^gain \+(\d+)% (?:extra )?crit chance against the primary target$/i))) return [{ op: 'abil', critAdd: +m[1] / 100 }];
  if ((m = s.match(/^flip (\d+) ([A-Z][\w ]+?) (?:to|into) ([A-Z][\w ]+?)(?: on (.+))?$/)) && effectAt(m[2])) return done([{ op: 'flipFx', effect: effectAt(m[2]), ...target(m[4], ctx.last || 'primary', T) }]);
  if ((m = s.match(/^enemies with ([A-Z][\w ]+?) cannot gain ([A-Z][\w ]+)$/i)) && effectAt(m[1]) && effectAt(m[2])) return [{ op: 'deny', effect: effectAt(m[2]), traits: [], whenHas: effectAt(m[1]) }];
  if ((m = s.match(/^enemies with ([A-Z][\w ]+?) take (\d+)% damage per \1$/i)) && effectAt(m[1])) return [{ op: 'aura', who: 'enemies', takeMore: { effect: effectAt(m[1]), pct: +m[2] } }];
  if ((m = s.match(/^heal (?:self|this character) for (\d+)% per negative effect removed$/i))) return done([{ op: 'heal', to: 'self', pct: +m[1], perRemoved: true }]);
  if ((m = s.match(/^all attacks have (?:\+\d+% piercing and )?\+(\d+)% (?:extra )?crit chance$/i))) return [{ op: 'abil', critAdd: +m[1] / 100 }];
  if ((m = s.match(/^this attack gains \+(\d+)% (?:extra )?damage(?: and [^,]+?)? against (.+?) targets$/i)) && findTraits(m[2], T).length) return [{ op: 'abil', dmgAdd: +m[1] / 100, traits: findTraits(m[2], T) }];
  if ((m = s.match(/^[Gg]ain (?:an? )?assist (?:at \+\d+% [Dd]amage )?from (?:\d+ )?(?:random )?([A-Z][\w ]+?) ally$/))) return done([{ op: 'assist', n: 1, name: m[1] }]);
  if ((m = s.match(/^clear (?:all )?([A-Z][\w ]+?) and (\d+|all) (?:random )?negative effects? (?:from|on) (.+)$/i)) && effectAt(m[1])) {
    const to = target(m[3], 'self', T); return done([{ op: 'clearFx', effect: effectAt(m[1]), ...to }, { op: 'clear', n: n(m[2]), kind: 'neg', ...to }]);
  }
  // "+ 10% Speed Bar per HERO enemy", "1 Bleed per Offense Up on this character", "1 Ability Energy per positive effect on self"
  if ((m = s.match(/^fill (?:the )?speed bar of self by 0% \+ (\d+)% per (.+)$/i)) && perSpec(m[2], T)) return [{ op: 'tm', to: 'self', pct: 0, per: { ...perSpec(m[2], T), pct: +m[1] } }];
  if ((m = s.match(/^(.*?speed bar.*?by \+?\d+%)\s*\+\s*(\d+)%(?: speed bar)? (?:per|for each) (.+)$/i)) && perSpec(m[3], T)) {
    const o = clause(m[1], ctx); if (o.length === 1 && o[0].op === 'tm') return [{ ...o[0], per: { ...perSpec(m[3], T), pct: +m[2] * (Math.sign(o[0].pct) || 1) } }];
  }
  if ((m = s.match(/^(apply|gain|generate) \+?(\d+) (.+?) per (.+)$/i)) && perSpec(m[4], T)) {
    const o = clause(`${m[1]} ${m[2]} ${m[3]}`, ctx); if (o.length === 1 && (o[0].op === 'apply' || o[0].op === 'energy')) return [{ ...o[0], per: perSpec(m[4], T) }];
  }
  // durations: "Prolong the duration of all negative effects on the primary target by 1", "Reduce the duration of all positive effects by 2"
  { const d = s.replace(/\bby a duration of\b/i, 'by').replace(/\bthe duration of\s+/i, '').replace(/\bduration of\s+/i, '');
    if ((m = d.match(/^(reduce|prolong|extend|increase)\s+(?:(all|\d+)\s+(?:random\s+)?)?(.+?)(?:\s+(?:on|of)\s+(.+?))?\s+by\s+(?:a duration of\s+)?\+?(\d+)(?:\s+on\s+(.+))?$/i))) {
      const kind = /^positive effects?$/i.test(m[3]) ? 'pos' : /^negative effects?$/i.test(m[3]) ? 'neg' : null;
      const effs = kind ? null : effList(m[3].replace(/\ball\s+/gi, ''));
      if (kind || effs) {
        const sign = /reduce/i.test(m[1]) ? -1 : 1, pos = kind ? kind === 'pos' : isPositive(effs[0]);
        const def = (pos && sign > 0) || (!pos && sign < 0) ? 'self' : (ctx.last || 'primary');
        return done([{ op: 'dur', delta: sign * +m[5], n: m[2] && m[2] !== 'all' ? +m[2] : 99, ...(kind ? { kind } : { effects: effs }), ...target(m[4] || m[6], def, T) }]);
      }
    }
    if ((m = d.match(/^reduce\s+(.+?)\s+(?:from|on)\s+(.+?)\s+by\s+(\d+)$/i)) && effList(m[1])) return done([{ op: 'clearFx', effect: effList(m[1])[0], n: +m[3], ...target(m[2], 'primary', T) }]);
    if ((m = d.match(/^reduce\s+(.+?)\s+by\s+(\d+)(?:\s+on\s+(.+))?$/i)) && effList(m[1])) return done([{ op: 'clearFx', effect: effList(m[1])[0], n: +m[2], ...target(m[3], 'primary', T) }]);
  }
  // "Gain +50% Max Health and +50% Resistance for self and all SPIDER-SOCIETY allies"
  if ((m = s.match(/^gain (\+?\d+%.+?) for (self and all .+? allies)$/i)) && statList(m[1])) {
    const to = target(m[2], 'allies', T); return statList(m[1]).map(x => ({ op: 'stat', ...x, ...to }));
  }
  if ((m = s.match(/^gain \+(\d+)% (damage|crit chance)\s+against targets with (.+)$/i))) {
    const effs = m[3].split(/\s*(?:,|\bor\b|\band\b)\s*/).filter(Boolean).map(effectAt);
    if (effs.every(Boolean)) return [{ op: 'vs', [/crit/i.test(m[2]) ? 'critAdd' : 'dmgAdd']: +m[1] / 100, effects: effs }];
  }
  if (/killed by (?:this attack|this character|[a-z ]+) cannot be revived|^characters killed by/i.test(s) || /^this is applied after/i.test(s)) return [{ op: 'note' }];
  // things we understand but that change nothing in the sim
  if (/^this attack (?:cannot|can) /i.test(s) || /^(?:counterattack|dodge) (?:breaks|does not break) this chain/i.test(s) || /^\(this triggers/i.test(s) || /^lower (?:resistance|focus|armor|the passive assist)/i.test(s) || /^when forced to attack/i.test(s) || /does not count towards/i.test(s) ||
      /^(?:this|the) (?:clear|flip|effect) cannot be (?:resisted|blocked|prevented)/i.test(s)) return [{ op: 'note' }];

  if ((m = s.match(/^this character will revive with (\d+)% of (?:this character's )?max(?:imum)? health/i))) return [{ op: 'reviveAt', pct: +m[1] }];
  if ((m = s.match(/^gain \+(\d+)% (?:extra )?(crit chance|damage)$/i)) && ctx.kind && ctx.kind !== 'passive') return [{ op: 'abil', [/crit/i.test(m[2]) ? 'critAdd' : 'dmgAdd']: +m[1] / 100 }];
  // stats: "Gain +30% Max Health", "GAMMA allies gain +30% Drain", "... for each GAMMA ally"
  if ((m = s.match(/^(?:(.+?)\s+(?:allies|ally)\s+)?gains?\s+(\+?\d+%.*)$/i)) && !/speed bar/i.test(m[2])) {
    const tail = m[2]; const per = tail.match(/(?:for each|per)\s+(.+?)\s+(?:ally|allies)\b/i);
    if (!/(?:against|while|when|per (?:negative|positive|defense|offense|effect|stack))/i.test(tail.replace(per?.[0] || '', ''))) {
      const list = statList(tail.replace(per?.[0] || '', ''));
      if (list) {
        let who = m[1] ? { to: /^(?:self|this character) and\b/i.test(m[1]) ? 'allies' : 'otherAllies', traits: findTraits(m[1], T), ...(compound(m[1] + ' allies') && new Set(findTraits(m[1], T).map(x => x.toUpperCase())).size > 1 ? { allTraits: true } : {}) } : { to: 'self' };
        if (m[1] && !who.traits.length) { if (/^(?:self|this character) and all$/i.test(m[1])) who = { to: 'allies' }; else if (/^all$/i.test(m[1])) who = { to: 'otherAllies' }; else if (/^(?:all )?other$/i.test(m[1])) who = { to: 'otherAllies' }; else if (/^(?:self|this character) and\b/i.test(m[1])) who = { to: 'allies' }; else if (/^[A-Z][\w.' -]+$/.test(m[1])) who = { to: 'otherAllies', names: [m[1]] }; else return []; }
        const perTr = per ? findTraits(per[1], T) : null;
        if (per && !perTr.length) return [];
        return done(list.map(x => ({ op: 'stat', ...x, ...who, ...(perTr ? { per: perTr } : {}) })));
      }
    }
  }
  // "deal 5% of the target's Max Health" / "attack that enemy for 30% of this character's Max Health"
  if ((m = s.match(/^(?:deal|attack(?:\s+(.+?))?\s+for)\s+(\d+)% of (the target's|each target's|this character's) max(?:imum)? health(?: as damage)?$/i))) {
    const to = target(m[1], 'primary', T); ctx.last = to.to;
    return done([{ op: 'attack', ...to, pct: 0, hp: { pct: +m[2], of: /this character/i.test(m[3]) ? 'self' : 'target' }, pierce: true, hits: 1 }]);
  }
  // attacks
  if ((m = s.match(/^(bonus attack|attack)\b\s*(.*?)\s*(?:for\s+)?(\d+)%\s*(damage|piercing)?(.*)$/i))) {
    const mid = m[2]; let tail = (m[5] || '').trim().replace(/^damage\b\s*/i, '');
    if (/instead/i.test(tail) || /\bper\b|instead/i.test(mid)) return [];
    const times = mid.match(/(\d+|an?|one|two|three)\s+(additional\s+)?times?/i);
    const extra = tail.match(/^\+?\s*(\d+|an?|one|two)\s+additional\s+times?/i);
    if (extra) tail = tail.slice(extra[0].length).trim();
    const bonus = /^bonus/i.test(m[1]);
    const to = bonus && !/\bwith the\b|\ball enem|\beach enem|\badjacent\b/i.test(mid) ? { to: 'primary' } : target(mid.replace(/(\d+|an?|one|two|three)\s+(additional\s+)?times?/i, ''), 'primary', T);
    let hits = times ? n(times[1]) : 1; if (extra) hits += n(extra[1]);
    const op = { op: 'attack', ...to, pct: +m[3], pierce: /piercing/i.test(m[4] || ''), hits };
    const ops = [op];
    let t2;
    // "for 75% per negative effect on the target"
    if ((t2 = tail.match(/^per\s+(.+)$/i))) { const per = perSpec(t2[1], T); if (!per) return []; op.per = { ...per, pct: op.pct }; op.pct = 0; tail = ''; }
    if ((t2 = tail.match(/^(\d+|two|three|four) times$/i))) { op.hits = n(t2[1]); tail = ''; }
    if ((t2 = tail.match(/^and (\d+)% piercing\s*/i))) { if (op.pierce) op.pct += +t2[1]; else op.pp = (op.pp || 0) + +t2[1]; tail = tail.slice(t2[0].length).trim(); }
    if ((t2 = tail.match(/^and (\d+)% drain\s*/i))) { op.drain = +t2[1]; tail = tail.slice(t2[0].length).trim(); }
    if ((t2 = tail.match(/^\+\s*(\d+)% crit chance(?: per (.+?))?$/i))) { const per = t2[2] && perSpec(t2[2], T); if (t2[2] && !per) return []; op.critAdd = +t2[1] / 100; if (per) op.critPer = per; tail = ''; }
    if ((t2 = tail.match(/^with \+(\d+)% crit chance\s*/i))) { op.critAdd = +t2[1] / 100; tail = tail.slice(t2[0].length).trim(); }
    // "+ 30% Piercing", "+ 5% Drain" (heals for that share of damage dealt)
    for (let g = 0; g < 3 && (t2 = tail.match(/^\+\s*(\d+)%\s*(piercing|drain)\b(?!\s+per\b)\s*/i)); g++) { if (/drain/i.test(t2[2])) op.drain = +t2[1]; else if (op.pierce) op.pct += +t2[1]; else op.pp = (op.pp || 0) + +t2[1]; tail = tail.slice(t2[0].length).trim(); }
    // "+ 50% damage per YOUNG AVENGER ally"
    if ((t2 = tail.match(/^\+\s*(\d+)%\s*(?:additional\s+)?(?:damage|piercing)?\s+per\s+(.+)$/i))) { const per = perSpec(t2[2], T); if (!per) return []; op.per = { ...per, pct: +t2[1] }; tail = ''; }
    // "+ 5% of each target's Max Health" / "+ 10% of this character's Max Health as damage"
    if ((t2 = tail.match(/^\+\s*(\d+)% of (the target's|each target's|the primary target's|target's|this character's) max(?:imum)? health(?: as damage)?$/i))) { op.hp = { pct: +t2[1], of: /this character/i.test(t2[2]) ? 'self' : 'target' }; tail = ''; }
    // "and adjacent targets for 160% damage"
    if ((t2 = tail.match(/^-\s*(\d+)%\s*(?:damage|piercing)?\s+per\s+(.+)$/i))) { const per = perSpec(t2[2], T); if (!per) return []; op.per = { ...per, pct: -t2[1] }; tail = ''; }
    if ((t2 = tail.match(/^(?:and|\+)\s*(?:all )?(adjacent targets|all other enemies|other enemies) for (\d+)%\s*(damage|piercing)?$/i))) { ops.push({ op: 'attack', to: /adjacent/i.test(t2[1]) ? 'adjacent' : 'others', pct: +t2[2], pierce: /piercing/i.test(t2[3] || ''), hits: 1 }); tail = ''; }
    if ((t2 = tail.match(/^\+\s*([A-Z][\w ]+)$/)) && effectAt(t2[1]) && effectAt(t2[1]).length >= t2[1].length - 1) { ops.push({ op: 'apply', effect: effectAt(t2[1]), count: 1, ...to }); tail = ''; }
    if (tail && !/^[,.]?$/.test(tail)) return [];
    ctx.last = to.to; ctx.lastAttack = op;
    return done(ops);
  }
  if ((m = s.match(/^chain to all adjacent targets for (\d+)%\s*(damage|piercing)?$/i))) return done([{ op: 'attack', to: 'adjacent', pct: +m[1], pierce: /piercing/i.test(m[2] || ''), hits: 1 }]);
  if ((m = s.match(/^(?:rebound\s+)?chain\s+(?:to\s+)?(?:up to\s+)?(\d+|an?)(?:-(\d+))?\s+.*?for\s+(\d+)%\s*(damage|piercing)?/i)))
    return done([{ op: 'attack', to: 'chain', n: Math.round((n(m[1]) + +(m[2] || n(m[1]))) / 2), pct: +m[3], pierce: /piercing/i.test(m[4] || ''), hits: 1 }]);
  // speed bar
  if ((m = s.match(/^(gain|fill|reduce|drain|remove)\s+(?:the\s+)?(?:(.+?)'s?\s+)?(?:\+?(\d+)%\s+)?speed bar(?:\s+(?:of|for|from)\s+(.+?))?(?:\s+by\s+\+?(\d+)%)?(?:\s+for\s+(.+))?$/i))) {
    const pct = +(m[3] || m[5] || 0); if (!pct) return [];
    const sign = /reduce|drain|remove/i.test(m[1]) ? -1 : 1;
    const to = target(m[2] || m[4] || m[6], sign < 0 ? 'primary' : 'self', T);
    return done([{ op: 'tm', ...to, pct: sign * pct }]);
  }
  // heal / barrier: "Heal X for [2,000 Health +] N% of [this character's] Max Health"
  if ((m = s.match(/^(heal|barrier)(?:\s+(.+?))?\s+(?:for|by)\s+(?:[\d,]+\s+health\s*\+\s*)?(\d+)%\s+(?:of\s+)?(this character'?s'?|their|its|the target's)?\s*(?:max(?:imum)?|base)?\s*health/i))) {
    const to = target(m[2], 'self', T);
    return done([{ op: m[1].toLowerCase(), ...to, pct: +m[3], src: /this character/i.test(m[4] || '') ? 'self' : 'target' }]);
  }
  // "Lower Damage and Armor by 10% for all enemies" (for the whole fight)
  if ((m = s.match(/^(?:lower|reduce) ((?:damage|armor|focus|resistance|speed|health)(?:(?:,\s*|,? and )(?:damage|armor|focus|resistance|speed|health))*) by (\d+)% for all enemies$/i)) || (m = s.match(/^(?:lower|reduce) the ((?:damage|armor|focus|resistance|speed|health)(?:(?:,\s*|,? and )(?:damage|armor|focus|resistance|speed|health))*) of all enemies by (\d+)%$/i))) {
    const KEY = { damage: 'damage', armor: 'armor', focus: 'focus', resistance: 'resist', speed: 'speed', health: 'hp' };
    return done(m[1].toLowerCase().split(/,\s*(?:and\s+)?|\s+and\s+/).map(x => ({ op: 'stat', stat: x, key: KEY[x], pct: -m[2], to: 'enemies' })));
  }
  // energy
  if ((m = s.match(/^(?:gain|generate|grant)\s+(\d+|an?|one) ability energy (?:for|to) (.+?) and (\d+|an?|one) ability energy (?:for|to) (.+)$/i)))
    return done([{ op: 'energy', n: n(m[1]), ...target(m[2], 'self', T) }, { op: 'energy', n: n(m[3]), ...target(m[4], 'self', T) }]);
  if ((m = s.match(/^(?:gain|generate|grant)\s+(?:an additional\s+)?\+?(\d+|an?|one|two|three) (special|ultimate) ability energy(?:\s+(?:for|to)\s+(.+))?$/i)))
    return done([{ op: 'energy', n: n(m[1]), which: m[2].toLowerCase(), ...target((m[3] || 'self').replace(/^this character$/i, 'self'), 'self', T) }]);
  if ((m = s.match(/^(?:gain|generate|grant)\s+(?:\+?(\d+|an?|one|two|three)(?:-(\d+))?\s+)?ability energy(?:\s+(?:for|to)\s+(.+))?$/i)))
    return done([{ op: 'energy', n: m[2] ? (n(m[1]) + +m[2]) / 2 : n(m[1]), ...target(m[3], 'self', T) }]);
  // flip
  if ((m = s.match(/^flip\s+(\d+|all|an?|one|two|three)\s+(?:random\s+)?(positive|negative) effects?(?:,? excluding [^,]+?,?)?(?:\s+(?:into|to) (?:an? )?(?:negative|positive|bleed)(?: effects?)?)?(?:\s+(?:on|from|for)\s+(.+))?$/i))) {
    if (m[2].toLowerCase() === 'negative') return done([{ op: 'flip', kind: 'neg', n: n(m[1]), ...target(m[3], 'self', T) }]); /* negative → its positive opposite */
    return done([{ op: 'flip', n: n(m[1]), ...target(m[3], ctx.last || 'primary', T) }]);
  }
  if ((m = s.match(/^flip\s+(?:all\s+)?(.+?)(?:\s+(?:on|from)\s+(.+))?$/i))) {
    const effs = m[1].split(/\s*(?:,|\band\b)\s*/).filter(Boolean).map(effectAt);
    if (effs.length && effs.every(Boolean)) return done(effs.map(e => ({ op: 'flipFx', effect: e, ...target(m[2], isPositive(e) ? (ctx.last || 'primary') : 'self', T) })));
  }
  // "Lose Vitality", "Lose 1 Charged", "Lose all Charged", "remove Charged"
  s = s.replace(/^(lose \d+ \w+) for the first attack and each subsequent attack$/i, '$1');
  if ((m = s.match(/^(?:lose|remove)\s+(?:(\d+|all)\s+)?(.+)$/i)) && effectAt(m[2]) && effectAt(m[2]).length >= m[2].length - 1)
    return done([{ op: 'clearFx', effect: effectAt(m[2]), n: m[1] && m[1] !== 'all' ? +m[1] : 99, to: 'self' }]);
  // move effects: copy and clear / transfer / steal / spread
  if ((m = s.match(/^(?:copy and clear|transfer|steal)\s+(\d+|all|an?|one|two|three)\s+(?:random\s+)?(positive|negative) effects?(?:,? excluding [^,]+?(?:,|(?=\s+(?:on|from)\b)))?\s+(?:on|from)\s+(.+?)\s+to\s+(.+)$/i)))
    return done([{ op: 'move', n: n(m[1]), kind: /pos/i.test(m[2]) ? 'pos' : 'neg', from: target(m[3], 'primary', T), ...target(m[4], 'self', T) }]);
  if ((m = s.match(/^copy and clear\s+(\d+|all|an?|one|two|three)\s+(?:random\s+)?(positive|negative) effects?(?:\s+(?:from|on)\s+(.+?))?$/i))) {
    const from = !m[3] || /each target|all targets/i.test(m[3]) ? { to: ctx.last || 'primary' } : target(m[3], 'primary', T);
    return done([{ op: 'move', n: n(m[1]), kind: /pos/i.test(m[2]) ? 'pos' : 'neg', from, to: 'self' }]);
  }
  if ((m = s.match(/^copy\s+(all|\d+)\s+(positive|negative) effects? from (.+?) to (.+)$/i)))
    return done([{ op: 'move', n: n(m[1]), kind: /pos/i.test(m[2]) ? 'pos' : 'neg', copy: true, from: target(m[3], 'allies', T), ...target(m[4], 'self', T) }]);
  if ((m = s.match(/^spread\s+(\d+|all|an?)\s+(?:random\s+)?(positive|negative) effects?\s+(?:on|from)\s+(.+?)\s+to\s+(.+)$/i)))
    return done([{ op: 'move', n: n(m[1]), kind: /pos/i.test(m[2]) ? 'pos' : 'neg', copy: true, from: target(m[3], 'self', T), ...target(m[4], /pos/i.test(m[2]) ? 'allies' : 'adjacent', T) }]);
  if ((m = s.match(/^copy\s+(all|\d+)\s+(positive|negative) effects? on (?:this character|self) to (.+)$/i)))
    return done([{ op: 'move', n: n(m[1]), kind: /pos/i.test(m[2]) ? 'pos' : 'neg', copy: true, from: { to: 'self' }, ...target(m[3], 'primary', T) }]);
  if ((m = s.match(/^spread\s+(\d+|all|an?)\s+(?:random\s+)?positive effects?(?:,? excluding [^,]+?,?)?\s+on (?:self|this character) to (.+)$/i)))
    return done([{ op: 'move', n: n(m[1]), kind: 'pos', copy: true, from: { to: 'self' }, ...target(m[2], 'allies', T) }]);
  if ((m = s.match(/^(?:apply|gain)\s+(\d+|an?|one|two|three)\s+random (positive|negative) effects?(?:\s+for\s+\d+\s+turns?)?(?:\s+to\s+(.+))?$/i))) { const k = n(m[1]); m = [m[0], m[2], m[3]];
    return done([{ op: 'randFx', n: k, kind: /pos/i.test(m[1]) ? 'pos' : 'neg', ...target(m[2], /gain/i.test(s) || /pos/i.test(m[1]) ? 'self' : (ctx.last || 'primary'), T) }]); }
  // clear
  if ((m = s.match(/^(?:clear|remove|dispel|cleanse)\s+(\d+|all|an?|one|two|three)\s+(?:random\s+)?(positive|negative) effects?(?:,? excluding [^.]+?)?(?:\s+(?:from|on)\s+(.+))?$/i)))
    return done([{ op: 'clear', n: n(m[1]), kind: m[2].toLowerCase() === 'positive' ? 'pos' : 'neg', ...target(m[3], m[2].toLowerCase() === 'positive' ? (ctx.last || 'primary') : 'self', T) }]);
  if ((m = s.match(/^(?:clear|remove)\s+(?:all\s+)?(.+?\band\b.+?)(?:\s+(?:from|on)\s+(.+))?$/i)) && effList(m[1].replace(/\ball\s+/gi, ''))) {
    const effs = effList(m[1].replace(/\ball\s+/gi, ''));
    return done(effs.map(e => ({ op: 'clearFx', effect: e, n: 99, ...target(m[2], isPositive(e) ? (ctx.any || ctx.last || 'primary') : 'self', T) })));
  }
  if ((m = s.match(/^copy\s+(\d+|an?)\s+random\s+(positive|negative) effects? from (.+)$/i)))
    return done([{ op: 'move', n: n(m[1]), kind: /pos/i.test(m[2]) ? 'pos' : 'neg', copy: true, from: target(m[3], 'allies', T), to: 'self' }]);
  if ((m = s.match(/^copy\s+(\d+|all|an?)\s+(positive|negative) effects?$/i)))
    return done([{ op: 'move', n: n(m[1]), kind: /pos/i.test(m[2]) ? 'pos' : 'neg', copy: true, from: { to: ctx.last || 'primary' }, to: 'self' }]);
  if ((m = s.match(/^this attack gains \+?(\d+)% drain$/i))) return [{ op: 'abil', drain: +m[1] }];
  if ((m = s.match(/^(?:clear|remove)\s+(?:(\d+)\s+|all\s+)?(.+?)(?:\s+(?:from|on)\s+(.+))?$/i)) && effectAt(m[2]) && effectAt(m[2]).length >= m[2].replace(/ effects?$/i, '').length - 1)
    return done([{ op: 'clearFx', effect: effectAt(m[2]), n: m[1] ? +m[1] : 99, ...target(m[3], isPositive(effectAt(m[2])) ? (ctx.any || ctx.last || 'primary') : 'self', T) }]);
  // apply / gain effects (one or several: "Apply Safeguard + Immunity to self and all INFINITY WATCH allies",
  // "Gain Taunt, Defense Up for 2 turns, Immunity, and +5 Charged, up to a maximum of 5")
  s = s.replace(/,?\s+up to (?:a )?max(?:imum)? of \d+,?/gi, '');
  if ((m = s.match(/^(apply|gain|grant)\s+(.+?)(?:\s+(?:to|on)\s+((?:self|all|the|primary|an?|each|most|adjacent|this|that|lowest|\d+(?:-\d+)? random|\d+ most injured|random|summoned|[A-Z][A-Za-z.,\- ]*\s(?:ally|allies|enemy|enemies)|[A-Z][\w.'\-]+(?: [A-Z][\w.'\-]+)*(?=$|\s+for\s)).*?))?(?:\s+for\s+(\d+)(?:-\d+)?\s+turns?)?$/i))) {
    const body = m[2].replace(/,?\s+up to (?:a )?max(?:imum)? of \d+,?/gi, '');
    const parts = body.split(/\s*(?:,|\band\b|\+(?!\d))\s*/).filter(Boolean);
    const items = parts.map(p => {
      const q = p.match(/^\+?(?:(\d+|an?|one|two|three)(?:-\d+)?\b\s*)?(.+?)(?:\s+for\s+(\d+)(?:-\d+)?\s+turns?)?$/i);
      const e = q && effectAt(q[2]); if (!e || e.length < q[2].length - 1) return null;
      return { e, count: q[1] ? n(q[1]) : +(q[3] || m[4] || 1) };
    });
    if (items.length && items.every(Boolean)) {
      const anyPos = items.some(x => isPositive(x.e));
      const to = target(m[3], /gain/i.test(m[1]) || anyPos ? 'self' : (ctx.last || 'primary'), T);
      return done(items.map(x => ({ op: 'apply', effect: x.e, count: x.count, ...to })));
    }
  }
  // assists
  if ((m = s.match(/^call\s+(?:(\d+|an?|one|two)\s+)?(?:random\s+)?(?:adjacent\s+)?(.*?)\s*all(?:y|ies)\s+(?:with [^,]+? )?to (?:assist|attack)/i))) {
    const tr = m[2] ? findTraits(m[2], T) : [];
    return done([{ op: 'assist', n: n(m[1]), traits: tr }]);
  }
  if ((m = s.match(/^gain an assist from (?:an? )?(?:ally )?(.+)$/i))) return done([{ op: 'assist', n: 1, name: m[1].replace(/^ally\s+/i, '').trim() }]);
  // revive
  if ((m = s.match(/^revive\s+(?:a |an |1 )?(?:dead\s+)?(.*?)\s*(?:ally|allies)?\s+with\s+(\d+)%\s+(?:base\s+|max\s+)?health/i)))
    return done([{ op: 'revive', pct: +m[2], traits: findTraits(m[1] || '', T) }]);
  // Focus / Resistance / Armor lines the stat rules above couldn't read: understood, no effect
  if (/^(?:(?:this attack|this ability|this character|this|[\w.\- ]+ allies)\s+)?(?:gains?\s+|has\s+)?\+?[\d,]+%?\s+(?:extra\s+|additional\s+)?(?:focus|resistance|armor)\b/i.test(s)) return [{ op: 'note' }];
  return [];
}

// "On Turn, enemy Turn, or when attacked, gain +1 Charged" → one sentence per trigger.
function expandTriggers(s, traits) {
  if (!/^(?:on|when)\b/i.test(s)) return [s];
  const parts = s.split(/,\s*(?:or\s+|and\s+)?|\s+(?:or|and)\s+(?=on\b|when\b)/i);
  const whole = trigger(s, traits); if (whole && s.length - (whole.rest || '').length > parts[0].length + 2) return [s]; // one combined trigger
  const heads = [];
  for (const p of parts) {
    const h = /^(?:on|when)\b/i.test(p) ? p : 'On ' + p;
    const t = trigger(h + ', x', traits);
    if (t && t.rest === 'x' && (t.ev || t.when !== 'react')) heads.push(h); else break;
  }
  if (heads.length < 2 || heads.length >= parts.length) return [s];
  const rest = s.slice(s.indexOf(parts[heads.length], heads.join('').length));
  return heads.map(h => h + ', ' + rest);
}

// Split text into sentences without breaking "A.I.M." or "S.H.I.E.L.D. Medic".
// "do the following to that character, Clear Taunt + apply Safeguard, Fill Speed Bar by 30%" → each action aimed at that character
function doFollowing(sent) {
  const m = sent.match(/^(.*?)\b(?:do|perform) the following(?: actions)? (?:to|on) (this character|that character|all enemies|each target|the primary and adjacent targets|primary and adjacent targets|self and all [\w.\- ]+? allies)[:,]\s*(.+?)\.?$/i);
  if (!m) return sent;
  const X = m[2], self = /^this character$/i.test(X);
  let pre = m[1]; const ch = pre.match(/,?\s*(\d+% chance to),?\s*$/i); if (ch) pre = pre.slice(0, ch.index);
  const parts = m[3].split(new RegExp(`\\s*(?:,|;|\\+)\\s*(?:and\\s+)?(?=(?:${VERBS})\\b)`, 'i')).filter(Boolean);
  const aim = (p) => {
    p = p.trim().replace(/,$/, '').replace(/,?\s+up to (?:a )?max(?:imum)? of \d+/i, '');
    if (self) return /^heal and barrier\b/i.test(p) ? (r => `Heal self ${r} + Barrier self ${r}`)(p.replace(/^heal and barrier\s*/i, '')) : p;
    if (/^(?:clear|remove|flip|prolong|reduce)\b/i.test(p) && !/\b(?:on|from|of)\s+(?:self|this|that|all|each|the)\b/i.test(p)) return `${p} on ${X}`;
    if (/^(?:apply|gain)\b/i.test(p) && !/\bto\s+(?:self|this|that|all|each|the)\b/i.test(p)) return `${p.replace(/^gain\b/i, 'apply')} to ${X}`;
    if (/^generate\b/i.test(p) && !/\bto\s/i.test(p)) return `${p} to ${X}`;
    if (/^heal and barrier\b/i.test(p)) { const r = p.replace(/^heal and barrier\s*/i, ''); return `Heal ${X} ${r} + Barrier ${X} ${r}`; }
    if (/^(?:heal|barrier)\s+for\b/i.test(p)) return p.replace(/^(heal|barrier)\s+for\b/i, `$1 ${X} for`);
    if (/^fill speed bar\b/i.test(p) && /^that character$/i.test(X)) return p.replace(/^fill speed bar\b/i, "fill that character's Speed Bar");
    return p;
  };
  return (pre ? pre.replace(/[,\s]+(?:and\s*)?$/i, '').replace(/[,\s]+$/, '') + ', ' : '') + parts.map(aim).map(x => ch ? `${ch[1]} ${x[0].toLowerCase()}${x.slice(1)}` : x).join(', ');
}

// Whole sentences that don't fit trigger → condition → actions: counterattack/assist bonuses, battlefield effects,
// "that ally" follow-ups and character-specific revives. Returns steps, or null to fall through.
function specialSentence(sent, T, ctx, kind) {
  let m; const s = sent.trim().replace(/\.$/, '');
  const C = (x) => { const o = []; for (const p of splitClauses(x)) { const r = clause(p, ctx); if (!r.length) return null; o.push(...r); } return o; };
  const names = (x) => { const parts = x.split(/,\s*(?:or\s+|and\s+)?|\s+or\s+|\s+and\s+/).map(y => y.replace(/^an?\s+/i, '').trim()).filter(Boolean); const tr = findTraits(parts.join(' '), T); return { traits: tr, names: parts.filter(y => !findTraits(y, T).length) }; };
  // counterattack / assist bonuses
  if ((m = s.match(/^when this character performs a counterattack or (?:an )?assist(?: and has (?:(\d+) or more )?([A-Z][\w ]+?))?, (?:that counterattack or assist gains|gain) \+(\d+)% damage(?: on that counterattack or assist)?(?: and flips (\d+) additional positive effects? to (?:a )?negative effects?)?$/i))) {
    const cond = m[2] && effectAt(m[2]) ? { k: 'selfHas', effect: effectAt(m[2]), ...(m[1] ? { min: +m[1] } : {}) } : null; if (m[2] && !cond) return null;
    return [{ when: 'static', cond: null, ops: [{ op: 'caBonus', dmgAdd: +m[3] / 100, ...(m[4] ? { flip: +m[4] } : {}), ...(cond ? { cond } : {}) }] }];
  }
  if ((m = s.match(/^when this character performs a counterattack or (?:an )?assist, if the target has any negative effects other than ([A-Z][\w ]+?), repeat the counterattack o[rf] assist$/i)) && effectAt(m[1]))
    return [{ when: 'static', cond: null, ops: [{ op: 'caBonus', repeat: true, cond: { k: 'targetNegExcept', except: [effectAt(m[1])] } }] }];
  // battlefield effects
  if ((m = s.match(/^clear all battlefield effects on the (enemy|allied) side and apply the battlefield effect,? ([A-Z][\w ]+?),? to the (enemy|allied) side$/i))) {
    const f = { op: 'field', name: m[2], side: /enemy/i.test(m[3]) ? 'enemy' : 'ally', ops: [], sure: false };
    (ctx.fields || (ctx.fields = {}))[m[2].toLowerCase()] = f;
    return [{ when: kind === 'passive' ? 'turnStart' : 'use', cond: null, ops: [f] }];
  }
  if ((m = s.match(/^([A-Z][\w ]+?):\s*(.+)$/)) && ctx.fields?.[m[1].toLowerCase()]) {
    const f = ctx.fields[m[1].toLowerCase()];
    for (let part of m[2].split(/,\s*(?=[A-Z])/)) {
      part = part.replace(/^on (?:enemy |ally |any )?turn,\s*/i, '');
      if (/^attacks from this battlefield effect are unavoidable/i.test(part)) { f.sure = true; continue; }
      if (/^this battlefield effect lasts/i.test(part)) continue;
      const saved = ctx.last; ctx.last = 'source'; const o = C(part); ctx.last = saved; if (!o) return null; f.ops.push(...o);
    }
    return [{ when: 'static', cond: null, ops: [{ op: 'note' }] }];
  }
  // "If that ally is a DEFENDER or a HEROES FOR HIRE they also gain Offense Up", "If the ally granted Assist Now is ..., also apply Offense Up"
  if ((m = s.match(/^if (?:that|the) ally (?:granted [A-Z][\w ]+? )?is (.+?),? (?:they )?(?:also )?(gain|apply|remove|clear) (.+)$/i)) && !/instead$/i.test(s)) {
    const who = names(m[1]); const filt = { to: 'lastTargets', ...(who.traits.length ? { traits: who.traits } : {}), ...(who.names.length ? { names: who.names } : {}) };
    const verb = /gain/i.test(m[2]) ? 'apply' : m[2].toLowerCase(); const o = C(`${verb} ${m[3]}`.replace(/\ban additional\b/i, '1'));
    if (!o) return null; return [{ when: kind === 'passive' ? 'turnStart' : 'use', cond: null, ops: o.map(x => ({ ...x, ...filt })), follow: true }];
  }
  if ((m = s.match(/^if that ally is (.+?), (gain .+?),? instead$/i))) { // Magik: a named subject gets a bigger reward
    const who = names(m[1]); const o = C(m[2].replace(/,?\s+up to (?:a )?max(?:imum)? of \d+/i, '')); if (!o) return null;
    return [{ when: 'react', ev: null, cond: { k: 'subjectName', names: who.names }, ops: o, follow: true }];
  }
  if ((m = s.match(/^[Ii]f ([A-Z][\w ]+?) is applied, (clear|remove) ([A-Z][\w ]+?) (?:on|from) that ally$/)) && effectAt(m[3])) return [{ when: kind === 'passive' ? 'turnStart' : 'use', cond: null, ops: [{ op: 'clearFx', effect: effectAt(m[3]), n: 99, to: 'lastTargets' }], follow: true }];
  if (/^if they have a positive effect, flip the positive effect to a negative effect$/i.test(s)) return [{ when: kind === 'passive' ? 'turnStart' : 'use', cond: null, ops: [{ op: 'flip', n: 1, to: 'lastTargets' }], follow: true }];
  if ((m = s.match(/^if that ally's health is full,? instead,? barrier that ally for (\d+)% of this character's max(?:imum)? health$/i))) return [{ when: kind === 'passive' ? 'turnStart' : 'use', cond: null, ops: [{ op: 'barrier', to: 'lastTargets', fullHp: true, pct: +m[1], src: 'self' }], follow: true }];
  if ((m = s.match(/^if ([A-Z][\w ]+?) is not applied, (apply .+?),? instead$/i)) && effectAt(m[1])) { const o = C(m[2]); if (!o) return null; return [{ when: kind === 'passive' ? 'turnStart' : 'use', cond: { k: 'not', c: { k: 'targetHas', effect: effectAt(m[1]) } }, ops: o }]; }
  // revives
  if ((m = s.match(/^[Ii]f ([A-Z][\w.' ]+?) is an ally and dead, revive (?:him|her|them) with (\d+)% (?:of max(?:imum)? )?health$/))) return [{ when: 'use', cond: { k: 'allyDeadName', names: [m[1]] }, ops: [{ op: 'revive', pct: +m[2], traits: [], names: [m[1]] }] }];
  if ((m = s.match(/^(?:if (.+?), )?(\d+)% chance to revive with (\d+)% of this character's max(?:imum)? health(?: \+ (\d+)% for each (.+?))?$/i))) {
    const cond = m[1] ? subCond(m[1], T) : null; if (m[1] && (!cond || cond.k === 'unknown')) return null;
    const per = m[5] ? perSpec(m[5], T) : null; if (m[5] && !per) return null;
    return [{ when: 'static', cond, ops: [{ op: 'reviveChance', pct: +m[2] }, { op: 'reviveAt', pct: +m[3], to: 'self', ...(per ? { per: { ...per, pct: +m[4] } } : {}) }] }];
  }
  if ((m = s.match(/^on death, if this character has (\d+) or more ([A-Z][\w ]+?), revive with (\d+)% of this character's max(?:imum)? health(?: \+ (\d+)% max(?:imum)? health for each (.+?))?, then lose (\d+) ([A-Z][\w ]+)$/i)) && effectAt(m[2])) {
    const per = m[5] ? perSpec(m[5], T) : null;
    return [{ when: 'static', cond: null, ops: [{ op: 'reviveIf', cond: { k: 'selfHas', effect: effectAt(m[2]), min: +m[1] }, pct: +m[3], ...(per ? { per: { ...per, pct: +m[4] } } : {}), lose: { effect: effectAt(m[7]) || effectAt(m[2]), n: +m[6] } }] }];
  }
  if ((m = s.match(/^revive with an additional \+(\d+)% of this character's max(?:imum)? health per (.+? all(?:y|ies))\.?$/i))) { const per = perSpec(m[2], T); if (per) return [{ when: 'static', cond: { k: 'perCount', per }, ops: [{ op: 'reviveAtAdd', pct: +m[1] }] }]; }
  if ((m = s.match(/^for each (.+?) ally, gain \+(\d+)% revive chance and revive with an additional \+(\d+)% of this character's max(?:imum)? health$/i))) {
    const per = perSpec(m[1] + ' ally', T); if (!per) return null;
    return [{ when: 'static', cond: { k: 'perCount', per }, ops: [{ op: 'reviveChance', pct: +m[2] }, { op: 'reviveAtAdd', pct: +m[3] }] }];
  }
  // Union Jack: extra hits per Charged, paid for with Charged
  if ((m = s.match(/^if charged, repeat this attack once per charged on this character, up to a maximum of (\d+) bonus attacks$/i)) && ctx.lastAttack) { ctx.lastAttack.extraPer = { k: 'selfFx', effect: 'Charged' }; ctx.lastAttack.extraMax = +m[1]; return [{ when: 'use', cond: null, ops: [{ op: 'note' }] }]; }
  if ((m = s.match(/^lose (\d+) ([A-Z][\w ]+?) for each additional attack$/i)) && effectAt(m[2])) return [{ when: 'use', cond: null, ops: [{ op: 'clearFx', effect: effectAt(m[2]), n: +m[1] * (ctx.lastAttack?.extraMax || 1), to: 'self' }] }];
  // Quicksilver: repeat when the target has positive effects, otherwise a different bonus attack
  if ((m = s.match(/^repeat this attack an additional time if the primary target has any positive effects, if it has none, instead (bonus attack .+)$/i)) && ctx.lastAttack) {
    const again = { ...ctx.lastAttack }; const o = C(m[1]); if (!o) return null;
    return [{ when: 'use', cond: { k: 'targetAnyFx', kind: 'pos' }, ops: [again] }, { when: 'use', cond: { k: 'not', c: { k: 'targetAnyFx', kind: 'pos' } }, ops: o }];
  }
  if ((m = s.match(/^(attack for \d+% (?:damage|piercing) to any target with [A-Z][\w ]+?) instead$/i)) && ctx.lastAttack) { const o = C(m[1]); if (!o) return null; return [{ when: kind === 'passive' ? 'turnStart' : 'use', cond: null, ops: o }]; }
  if (/^bonus attacks cannot be blocked or dodged$/i.test(s)) return [{ when: 'use', cond: null, ops: [{ op: 'flag', unavoidable: true, ignoreDefUp: false, unblockable: true }] }];
  // Thor: enemies block less while he has Deflect
  if ((m = s.match(/^while this character has (.+?), lower the block chance of all enemies by (\d+)%$/i)) && effList(m[1])) return [{ when: 'static', cond: null, ops: [{ op: 'aura', blockSub: +m[2] / 100, ownerHasAny: effList(m[1]) }] }];
  // Ares: "While Charged, Non-MYTHIC enemies cannot gain Charged or Immunity"
  if ((m = s.match(/^while (?:this character is |this character has )?charged[,:]?\s*non-([\w.\- ]+?) enemies cannot gain (.+)$/i)) && effList(m[2])) return [{ when: 'static', cond: null, ops: effList(m[2]).map(e => ({ op: 'deny', effect: e, traits: [], notTraits: findTraits(m[1], T), ownerHas: 'Charged' })) }];
  // "until this character completes a turn, enemies cannot gain X" / "this character and (all) T allies cannot gain A, B, or C"
  if ((m = s.match(/^until this character (?:completes|takes) a turn, (enemies|this character and (?:all )?(.*?)\s*allies) cannot gain (.+)$/i)) && effList(m[3]) && !/speed bar/i.test(s))
    return [{ when: 'static', cond: null, ops: effList(m[3]).map(e => /^enemies$/i.test(m[1]) ? { op: 'deny', effect: e, traits: [], untilTurn: true } : { op: 'deny', own: true, effect: e, traits: m[2] ? findTraits(m[2], T) : [], untilTurn: true }) }];
  // "while this character has Charged, this character and all T allies cannot gain A and B"
  if ((m = s.match(/^while this character has ([A-Z][\w ]+?), this character and (?:all |any )?(.*?)\s*allies cannot gain (.+)$/i)) && effectAt(m[1]) && effList(m[3]))
    return [{ when: 'static', cond: null, ops: effList(m[3]).map(e => ({ op: 'deny', own: true, effect: e, traits: m[2] ? findTraits(m[2], T) : [], ownerHas: effectAt(m[1]) })) }];
  // Thena: "While this character has Eternal Saga, Enemy BLASTERS cannot gain Charged" / "Reduce Passive Assist Chance of all enemies by 100%" / "Enemies cannot apply Battlefield Effects to the allied side"
  if ((m = s.match(/^while this character has ([A-Z][\w ]+?), enemy (BLASTER|BRAWLER|CONTROLLER|PROTECTOR|SUPPORT)S? cannot gain (.+)$/i)) && effectAt(m[1]) && effList(m[3]))
    return [{ when: 'static', cond: null, ops: effList(m[3]).map(e => ({ op: 'deny', effect: e, traits: [], roles: [m[2][0] + m[2].slice(1).toLowerCase()], ownerHas: effectAt(m[1]) })) }];
  if ((m = s.match(/^while this character has ([A-Z][\w ]+?), reduce passive assist chance of all enemies by 100%$/i)) && effectAt(m[1])) return [{ when: 'static', cond: null, ops: [{ op: 'aura', noPassiveAssist: true, effect: effectAt(m[1]) }] }];
  if ((m = s.match(/^while this character has ([A-Z][\w ]+?), enemies cannot apply battlefield effects to the allied side$/i)) && effectAt(m[1])) return [{ when: 'static', cond: null, ops: [{ op: 'aura', noEnemyFields: true, effect: effectAt(m[1]) }] }];
  // Toad: "+10% Dodge Chance per Deflect if Blob is an ally and if this character does not have Vulnerable"
  if ((m = s.match(/^\+(\d+)% dodge chance per ([A-Z][\w ]+?) if ([A-Z][\w ()'.\-]+?) is an ally and if this character does not have ([A-Z][\w ]+?)$/i)) && effectAt(m[2]) && effectAt(m[4]))
    return [{ when: 'static', cond: { k: 'allyName', names: [m[3]] }, ops: [{ op: 'fxStat', key: 'dodge', pct: +m[1], effect: effectAt(m[2]), lacks: effectAt(m[4]) }] }];
  // Blob: "+15% Block Amount per Deflect for self and each MENACE ally to a maximum of +75% Block Amount if that character does not have Vulnerable"
  if ((m = s.match(/^\+(\d+)% block amount per ([A-Z][\w ]+?) for self and each (.+?) ally to a maximum of \+(\d+)% block amount if that character does not have ([A-Z][\w ]+?)$/i)) && effectAt(m[2]) && effectAt(m[5]))
    return [{ when: 'static', cond: null, ops: [{ op: 'fxStat', key: 'blockAmt', pct: +m[1], max: +m[4], effect: effectAt(m[2]), lacks: effectAt(m[5]), traits: findTraits(m[3], T) }] }];
  // Silver Surfer: protection until his first turn
  if ((m = s.match(/^until this character completes a turn, this character and all allies cannot gain ([A-Z][\w ]+?)(?: and are immune to speed bar reduction)?$/i)) && effectAt(m[1]))
    return [{ when: 'static', cond: null, ops: [{ op: 'deny', own: true, effect: effectAt(m[1]), traits: [], untilTurn: true }, ...(/speed bar/i.test(s) ? [{ op: 'aura', noTmDown: true, untilTurn: true }] : [])] }];
  // Nightcrawler: each extra crit keeps Regeneration going
  if ((m = s.match(/^for each other crit from this ability, prolong the duration of that ([A-Z][\w ]+?) by (\d+)$/i)) && effectAt(m[1])) return [{ when: 'use', cond: { k: 'crit' }, ops: [{ op: 'dur', delta: +m[2], n: 99, effects: [effectAt(m[1])], to: 'self' }] }];
  // Bucky: "if this character successfully gained Charged, apply ..." (reads as: on gaining Charged)
  if ((m = s.match(/^at the end of any character's turn, if this character does not have ([A-Z][\w ]+?)[:,] if this character successfully gained \1, (.+)$/i)) && effectAt(m[1])) { const o = C(m[2]); if (!o) return null; return [{ when: 'react', ev: { type: 'gained', effect: effectAt(m[1]) }, cond: null, ops: o }]; }
  // Doctor Doom bullets: "On Turn, summon a Doombot and if this character has: 2 or more summoned X allies, gain Y"
  if ((m = s.match(/^on turn, (summon an? [A-Z][\w ]+?) and if this character has[:,]\s*(\d+) or more summoned (.+?) allies, (.+)$/i)) && findTraits(m[3], T).length) {
    const o = C(m[4]); if (!o) return null; const out = [];
    if (!ctx.doomSummon) { ctx.doomSummon = true; const sm = C(m[1]); if (sm) out.push({ when: 'turnStart', cond: null, ops: sm }); }
    out.push({ when: 'turnStart', cond: { k: 'ally', traits: findTraits(m[3], T), min: +m[2], summoned: true }, ops: o });
    return out;
  }
  // Mockingbird: stealthed, healthy allies cash in Stealth for Speed Bar
  if ((m = s.match(/^on end of any turn, if this character, an? (.+?), or an? (.+?) ally has ([A-Z][\w ]+?) and health greater (?:than )?or equal to (\d+)%, clear \3 on that character and fill that character's speed bar by (\d+)% \+ (\d+)% for each non-summoned ally$/i)) && effectAt(m[3]))
    return [{ when: 'react', ev: { type: 'turnEnd' }, cond: null, ops: [{ op: 'eachAlly', traits: findTraits(m[1] + ' ' + m[2], T), has: effectAt(m[3]), hpMin: +m[4], ops: [{ op: 'clearFx', effect: effectAt(m[3]), n: 99, to: 'subject' }, { op: 'tm', to: 'subject', pct: +m[5], per: { k: 'allyTraits', traits: [], pct: +m[6] } }] }] }];
  return null;
}

function sentences(line) {
  const out = []; let start = 0;
  for (const m of line.matchAll(/\.\s+/g)) {
    const before = line.slice(start, m.index + 1);
    if (/(?:^|[\s(\-])(?:[A-Za-z]\.){2,}$/.test(before)) continue; // abbreviation
    out.push(line.slice(start, m.index)); start = m.index + m[0].length;
  }
  out.push(line.slice(start));
  return out.map(s => s.trim()).filter(Boolean);
}

const splitClauses = (s) => s.split(new RegExp(`;\\s*|,\\s+(?=(?:\\d+% chance to )?(?!heal block|revive once|apply (?:it|them) to)(?:${VERBS})\\b)|\\s+\\+\\s+(?=(?:\\d+% chance to )?(?!heal block|revive once|apply (?:it|them) to)(?:${VERBS})\\b)|(?<!\\bcopy),?\\s+(?:and|then)\\s+(?=(?:\\d+% chance to )?(?!heal block|revive once|apply (?:it|them) to)(?:${VERBS})\\b)`, 'i'));

/**
 * Parse one ability's description.
 * Returns { steps: [{ when, cond, ops }], skipped: [mode-only lines], unread: [lines not understood] }.
 * when: 'use' (when the ability is used), 'turnStart', 'battleStart', 'static' (stat bonuses).
 */
// A condition gated on a game mode ("If ..., on CRUCIBLE OFFENSE, ...: ...", "On Spawn, in RAIDS: ...", "...: In RAIDS, while ...")
const GATE_MODES = 'raids?|crucible(?: offense| defense)?|cosmic crucible|war(?: offense| defense)?|alliance war|arena|battleworld|incursion|scourge|dark dimension|blitz|domination';
const MODE_GATED = new RegExp(`^[^:]*\\b(?:on|in) (?:${GATE_MODES})\\b[^:]*:|:\\s*(?:on|in) (?:${GATE_MODES})\\b|^on spawn, (?:on|in) (?:${GATE_MODES})\\b|^(?:while|if|when)\\b[^,]*, (?:on|in) (?:${GATE_MODES})\\b,`, 'i');
// Lines understood but with no effect in this sim (stats or rules it doesn't model). They count as read.
const NO_EFFECT = new RegExp([
  "cannot have their (?!speed\\b)[\\w ]+? (?:reduced|increased)", "can only (?:be reduced|have their [\\w ]+? (?:reduced|increased))", "(?:focus|damage|resistance)(?: and [\\w ]+?)? of this character can only be reduced",
  "cannot spawn with [A-Z][\\w ]+? or [A-Z]", "cannot gain (?:assist now|speed bar)", "\\+\\d+% max barrier",
  "^this attack redistributes a maximum of", "^this attack bypasses heal block", "the damage of that attack is piercing",
  "^if that character drops below \\d+% health again\\b",
  // flavor or out-of-scope wording at higher ability levels (maxed kits): no effect in a sim fight
  "^summons: ", "^if this character has darkness, gain", "allies with darkness gain", "^at the start of any match, enemy characters cannot spawn with", "^enemies with taunt: lower dodge chance by \\d+%, take an additional", "flip darkness to", "^\\d+% chance to assist non-[\\w\\- ]+? allies\\.?$", "^assist hydra allies on non-attack abilities", "^if those allies are [A-Z]+, remove an additional negative effect", "^lower damage reduction for all enemies with barrier", "^while this character does not have blind, reduce the assist chance", "enemy focus can only be increased by positive effects", "^clear the copied positive effects from the enemy", "^if an enemy has blind, copy and clear all of their positive effects instead", "^this can repeat up to a maximum", "^these actions will not spread", "^it lasts until \\d+ characters", "forced to attack an? [\\w.\\- ]+? ally,? (?:this character )?(?:deals|does) less damage",
  "^clones of this character", "^(?:this|it) ignores heal block\\.?$", "^(?:those|these|that) (?:[\\w ]+? )?(?:allies|ally) gains? \\+\\d+% damage for this attack", "have their revive chance lowered", "bomb-burst", "flip all darkness", "^enemies with taunt take an additional", "^the first time any character takes a turn, if any enemy is (?:legendary|mythic)(?! or)",
].join('|'), 'i');
// whole-line rewrites (the trigger is read before sentences are tidied), mostly wording seen at higher ability levels
function lineFix(l) {
  return l
    .replace(/^When an enemy drops below (\d+)% or \d+% Health, apply ([A-Z][\w ]+?) to that target, this cannot be dodged or blocked\.?$/i, 'When an enemy drops below $1% Health, apply $2 to that enemy.')
    .replace(/^If the primary target has any Barrier, (Barrier self for .+?), instead\.?$/i, 'If the primary target has Barrier, $1.')
    .replace(/ \+ gain \+(\d+)% Crit Chance for this attack( \+ [^.]+?)\.?$/i, '$2. This attack gains +$1% Crit Chance.')
    .replace(/^On ally Summon, /i, 'When any ally is summoned or revived, ')
    // notes on how game timing works, which the sim already does
    .replace(/^(?:The first time this character drops below \d+% Health:\s*)?\(Any (?:positive |negative )?effect that has a duration of 0 expires instantly[^)]*\)\.?$/i, '')
    .replace(/\s*\(Any (?:positive |negative )?effect that has a duration of 0 expires instantly[^)]*\)/i, '')
    .replace(/^On Spawn, On OFFENSE, /i, 'On Spawn, ')
    // "If Charged, damage is increased by N%" (this ability's damage)
    .replace(/^If Charged, damage is increased by (\d+)%\.?$/i, 'If this character has Charged, this attack deals +$1% damage.')
    .replace(/\bof this character Max Health\b/g, "of this character's Max Health")
    // "On Spawn and any turn, if …" → each turn (the first one comes right after spawn)
    .replace(/^On Spawn and any turn, /i, 'On any turn, ')
    .replace(/^(If (?:the )?primary target has [A-Z][\w ]+?) (apply .+?) instead\.?$/i, '$1, $2 instead.')
    .replace(/^If (?:the )?primary target has ([A-Z][\w ]+?), repeat the attack\.?$/i, 'If the primary target has $1, repeat this attack.')
    .replace(/^When one or more enemies with ([A-Z][\w ]+?) (?:is|are) attacked, Reduce the speed bar by (\d+)% of that attack's primary target\.?$/i, 'When an enemy with $1 is attacked, reduce Speed Bar of primary target by $2%.')
    .replace(/^Apply \+1 ([A-Z][\w ]+?), up to a maximum of \d+, to targets that have (.+?)\.?$/i, 'If primary target has $2, apply $1 to primary target.')
    // "Bonus Attack … for N% Piercing: If primary target has X, Bonus Attack an additional time, With 3 T allies, Bonus Attack an additional time."
    .replace(/^(Bonus Attack (?:primary|the primary)[\w ]*? for \d+% (?:damage|Piercing)): If (?:the )?primary target has ([A-Z][\w ]+?), Bonus Attack an additional time, With (\d+) ([A-Z][\w.\- ]+?) allies, Bonus Attack an additional time\.?$/i,
      '$1.\nIf the primary target has $2, $1.\nIf this character has $3 or more $4 allies, $1.')
    // "enemies cannot gain A or B" / "… and HERO allies cannot gain C": one denial per sentence, condition kept on each
    .replace(/^(If this character has \d+ (?:or more )?[A-Z][\w.\- ]+? allies, )enemies cannot gain ([A-Z][\w ]+?) and ([A-Z][\w ]+?) allies cannot gain ([A-Z][\w ]+?)\.?$/, '$1enemies cannot gain $2.\n$1this character and all $3 allies cannot gain $4.')
    .replace(/^While Charged, (If this character has \d+ (?:or more )?[A-Z][\w.\- ]+? allies, enemies cannot gain)/i, '$1')
    .replace(/^((?:While Charged, )?If this character has \d+ (?:or more )?[A-Z][\w.\- ]+? allies, )enemies cannot gain ([A-Z][\w ]+?) (?:or|and) ([A-Z][\w ]+?)\.?$/i, '$1enemies cannot gain $2.\n$1enemies cannot gain $3.')
    // Star-Lord: "This attack gains additional effects based on the number of X allies…: If this character has 1 X ally, apply A to primary target, If … 2 …"
    .replace(/^This attack gains additional effects based on the number of [A-Z][\w.\- ]+? allies this character has:\s*(.+?)\.?$/i, (x, r) => r.split(/,\s*(?=If this character has)/i).map(p => p.replace(/^If this character has (\d+) ([A-Z][\w.\- ]+?) all(?:y|ies),/, 'If this character has $1 or more $2 allies,') + '.').join('\n'))
    .replace(/^(If this character has \d+ or more [A-Z][\w.\- ]+? allies): On the last Bonus Attack, apply ([A-Z][\w ]+?) to that target\.?$/i, '$1, apply $2 to primary target.')
    .replace(/^(While this character has [A-Z][\w ]+?), Gain (.+?),? and \+\d+% Damage Reduction, up to a maximum of \d+% Damage Reduction\.?$/, (x, w, list) => `${w}, gain ${list.replace(/,\s*$/, '').replace(/, ([^,]+)$/, ', and $1')}.`)
    .replace(/^(While this character has [A-Z][\w ]+?), This character cannot/, '$1, this character cannot')
    .replace(/^Repeat this attack 1 additional time \+ 1 additional time for each ([A-Z][\w.\- ]+?) ally\.?$/i, 'Repeat this attack.\nRepeat this attack for each $1 ally.')
    .replace(/^Flip all ([A-Z][\w ]+?) to ([A-Z][\w ]+?) for (self and all [A-Z][\w.\- ]+? allies)\.?$/, 'Flip all $1 to $2 on $3.')
    .replace(/^Spread ([A-Z][\w ]+?) and (\d+) other negative effects from (.+?)\.?$/i, (x, e, n, r) => `Spread ${+n + 1} negative effects from ${r}.`)
    .replace(/^The first time any character takes a turn while this character has ([A-Z][\w ]+?) and is at or below (\d+)% Health, Heal this character for (\d+)% of Max Health\.?$/i, "When this character drops below $2% Health, if this character has $1, heal self for $3% of this character's Max Health.")
    .replace(/^On first Turn, lower the duration of all negative effects on this character by (\d+) and (Heal .+?)\.?$/i, 'On first Turn, reduce the duration of all negative effects on self by $1.\nOn first Turn, $2.')
    .replace(/^(If this character has \d+ or more [A-Z][\w.\- ]+? allies), when this character successfully attacks an enemy, prolong the duration of all negative effects, excluding [^,]+(?:, [^,]+)*?, by (\d+), up to a maximum of \d+\.?$/i, 'On successful attack, $1, prolong the duration of all negative effects on the primary target by $2.')
    // Darkstar: "On one or more enemies' Death: A, B, C, D." → one line per action, each on enemy death
    .replace(/^On one or more enemies' Death: (Attack all enemies for \d+% damage(?: \+ \d+% Drain)?), (Reduce all negative effects on self and all ([A-Z][\w.\- ]+?) allies by (\d+)), (Apply [\w ]+? to all [A-Z][\w.\- ]+? allies), Generate 1 Ability Energy for 1 [A-Z][\w.\- ]+? ally or self who was not at full energy on start of this turn\.?$/i,
      (x, at, red, tr, n, ap) => `On enemy death, ${at.replace(/^A/, 'a')}.\nOn enemy death, reduce the duration of all negative effects on self and all ${tr} allies by ${n}.\nOn enemy death, ${ap.replace(/^A/, 'a')}.`)
    // Green Goblin (Classic): "Attack … + do the following actions to the primary target: A, B, C, Apply X + Y, In CRUCIBLE, …"
    .replace(/^(Attack primary target for \d+% (?:damage|Piercing)) \+ do the following actions to the primary target: Reduce Speed Bar by (\d+)%, Flip 1 random positive effect to ([A-Z][\w ]+?), Flip all other positive effects to negative effects, Apply ([A-Z][\w ]+? for \d+ turns?) \+ ([A-Z][\w ]+? for \d+ turns?)(?:, In [A-Z]+,.*)?\.?$/,
      '$1.\nReduce Speed Bar of primary target by $2%.\nFlip 1 random positive effect to $3 on primary target.\nFlip all positive effects on primary target to negative effects.\nApply $4 and $5 to primary target.')
    // Lizard: "Flip a random positive effect to A on the primary and adjacent targets, Flip another … to B …, Flip all other positive effects to negative effects, If any target is …"
    .replace(/^Flip a random positive effect to ([A-Z][\w ]+?) on the primary and adjacent targets, Flip another random positive effect to ([A-Z][\w ]+?) on the primary and adjacent targets, Flip all other positive effects to negative effects, If any target is .*$/,
      'Flip 1 random positive effect to $1 on primary and adjacent targets.\nFlip 1 random positive effect to $2 on primary and adjacent targets.\nFlip all positive effects to negative effects on primary and adjacent targets.')
    // Franklin Richards: "Clear all Battlefield Effects and apply the Battlefield Effect, X, to the enemy side"
    .replace(/^Clear all Battlefield Effects and apply the Battlefield Effect,? ([A-Z][\w ]+?),? to the (enemy|allied) side\.?$/i, 'Clear all Battlefield Effects on the allied side.\nClear all Battlefield Effects on the enemy side and apply the Battlefield Effect, $1, to the $2 side.')
    // Thena: "Whenever an enemy gains Taunt and this character does not have Eternal Saga and Taunt, this character gains Taunt"
    .replace(/^Whenever an enemy gains ([A-Z][\w ]+?) and this character does not have ([A-Z][\w ]+?) and \1, this character gains \1\.?$/i, 'When an enemy gains $1, if this character does not have $2 or $1, gain $1.')
    .replace(/^On Turn of any enemy with ([A-Z][\w ]+?), apply (.+?) to that target\.?$/i, 'On enemy Turn, if that enemy has $1, apply $2 to that enemy.')
    .replace(/^Whenever an enemy with ([A-Z][\w ]+?) is attacked, reduce ([A-Z][\w ]+?) by (\d+) for that enemy(?:, this action gains \+[\d,]+% Extra Focus)?\.?$/i, 'When an enemy with $1 is attacked, reduce the duration of $2 by $3 on that enemy.')
    .replace(/^On enemy with ([A-Z][\w ]+?) Turn, if (this character has \d+ or more [A-Z][\w.\- ]+? allies), fill Speed Bar by (\d+)% for (self and all [A-Z][\w.\- ]+? allies)\.?$/i, 'On enemy Turn, if that enemy has $1, if $2, fill Speed Bar of $4 by $3%.')
    .replace(/^When one or more enemies die, /i, 'When an enemy dies, ').replace(/^On one or more enemies' Death:$/i, 'On enemy Death:')
    .replace(/^With (\d+) ([A-Z][\w.\- ]+?) allies:$/, 'If this character has $1 or more $2 allies:')
    .replace(/^Until this character completes a turn:\s*Gain (\+\d+% Speed)\.?$/i, 'Gain $1.')
    .replace(/^If ([A-Z][\w ()'.\-]+?) is an ally or (this character has \d+ or more [A-Z][\w.\- ]+? allies), while this character's Health is \d+% or more, (this character and all allies cannot gain) ([A-Z][\w ]+?) or ([A-Z][\w ]+?)\.?$/i, 'If $2, or a $1 ally, $3 $4.\nIf $2, or a $1 ally, $3 $5.')
    .replace(/^(While this character has [A-Z][\w ]+?), ([A-Z][\w ]+?) and ([A-Z][\w ]+?) cannot be applied to self or any ([A-Z][\w.\- ]+?) allies\.?$/, '$1, this character and all $4 allies cannot gain $2 and $3.')
    .replace(/^Until this character completes a turn, enemies cannot gain ([A-Z][\w ]+?) and (this character and [A-Z][\w.\- ]*?allies cannot gain .+?)\.?$/, 'Until this character completes a turn, enemies cannot gain $1.\nUntil this character completes a turn, $2.')
    .replace(/^(?!.*:$)(When this character or an? [A-Z][\w.\- ]+? ally dies), (\d+% chance to .+?, \d+% chance to .+?)\.?$/i, (x, w, r) => r.split(/,\s*(?=\d+% chance to )/).map(p => `${w}, ${p.replace(/^(\d+% chance to )apply the following positive effects for (\d+) turns: (.+?) to (self and all .+)$/i, (y, c, n, l, t) => `${c}apply ${fxList(l, n)} to ${t}`).replace(/ \+ \d+% per Charged on this character$/i, '')}.`).join('\n'))
    .replace(/^These following effects are negated if this character has Ability Block: (While this character or any [A-Z][\w.\- ]+? ally has [A-Z][\w ]+?, they gain \+\d+% [A-Za-z ]+?), In RAIDS.*$/i, '$1.')
    .replace(/^This attack will also have the additional effects, without losing an additional Charged, of /i, 'This attack will also have the additional effects of ');
}
// "the following for 2 turns: A, B, and C\" → "A for 2 turns, B for 2 turns, and C for 2 turns" (an effect's count is its turns)
function fxList(list, turns) {
  const xs = list.replace(/\.$/, '').split(/,\s*(?:and\s+)?|\s+and\s+/).filter(Boolean).map(x => (turns && !/\bfor \d+ turns?$/i.test(x) ? `${x} for ${turns} turns` : x));
  return xs.length > 1 ? xs.slice(0, -1).join(', ') + ', and ' + xs[xs.length - 1] : xs.join('');
}
function tidy(s) {
  return s
    .replace(/\+ (\d+)% additional damage for each positive and each negative effect on this character\b/i, '+ $1% damage for each positive and negative effect on this character')
    .replace(/\breduce that enemies Speed Bar by (\d+)%/i, 'reduce Speed Bar of that enemy by $1%')
    .replace(/\bhas (\d+) turns of ([A-Z][\w ]+?)(?=,)/, 'has $1 or more $2').replace(/\bFlip all positive effects into negative effects on each enemy\b/i, 'Flip all positive effects to negative effects on all enemies')
    .replace(/\bclear (\d+) additional negative effects from self\b/i, 'clear $1 negative effects from self')
    .replace(/(\d+% chance to )apply the following positive effects for (\d+) turns: (.+?) to (self and all .+?)\.?$/i, (x, c, n, l, t) => `${c}apply ${fxList(l, n)} to ${t}.`)
    .replace(/( for \d+% of this character's Max Health) \+ \d+% per Charged on this character\b/i, '$1')
    .replace(/^Damage is increased by (\d+)%\.?$/i, 'This attack deals +$1% damage.')
    .replace(/\bof target's Max Health\b/g, "of the target's Max Health").replace(/\bAttack a random target with [A-Z][\w ]+? for /, 'Attack a random enemy for ')
    .replace(/(?<=^|, )Deal an additional (\d+)% (Piercing|damage)\b/i, 'Attack primary target for $1% $2')
    .replace(/\bapply ([A-Z][\w ]+?) to (\d+) enemies with the highest speed\b/i, 'apply $1 to the $2 fastest enemies')
    .replace(/\bfill Speed Bar by (\d+)% per ([A-Z][\w.\- ]+? enemy), up to a max(?:imum)? of \d+%/i, 'fill Speed Bar of self by 0% + $1% per $2')
    .replace(/(?<=^|, )([A-Z][A-Z.\- ]+?) allies gain ([A-Z][\w ]+?(?: \+ [A-Z][\w ]+?)+)\.?$/, (x, t, l) => effList(l.replace(/ \+ /g, ', ')) ? `Apply ${l.split(' + ').join(', ')} to all ${t} allies.` : x)
    .replace(/(?<=^|, )Reduce the duration of ([A-Z][\w ]+?) by (\d+) for (primary and adjacent targets|.+? targets?)\.?$/i, 'Reduce the duration of $1 by $2 on $3.')
    .replace(/(?<=^|, )The first time this character (?:gets|is) attacked, fill Speed Bar for (self and all [A-Z][\w.\- ]+? allies) by (\d+)%\.?$/i, 'When this character is attacked, once, fill Speed Bar of $1 by $2%.')
    .replace(/(?<=^|, )Apply ([A-Z][\w ]+?) \+ flip ([A-Z][\w ]+?) \+ flip (\d+) additional positive effects to negative effects for those targets\.?$/i, (x, a, b, n) => `Apply ${a} to that enemy + flip ${+n + 1} positive effects to negative effects on that enemy.`)
    .replace(/, and this action gains \+[\d,]+% Extra Focus instead\.?$/i, ' instead.').replace(/(apply [A-Z][\w ]+? for \d+ turns?), ([A-Z][\w ]+? for \d+ turns?), ([A-Z][\w ]+? for \d+ turns?)\.$/, '$1, $2, and $3.')
    .replace(/\bspread ([A-Z][\w ]+?) and all other negative effects from (?:the )?primary target to all adjacent targets\b/i, 'spread all negative effects from primary target to adjacent targets')
    .replace(/^Otherwise (?=[a-z])/, 'Otherwise, ').replace(/^On the last Bonus Attack, apply ([A-Z][\w ]+?) to that target\.?$/i, 'Apply $1 to primary target.')
    .replace(/^(If .+? is an ally), spread all negative effects from the primary target instead\.?$/i, '$1, spread all negative effects from the primary target to all enemies.')
    .replace(/\ba random enemy ([A-Z]{4,}) for\b/, 'a random enemy for')
    // wording seen at higher ability levels, rewritten into forms the rules below already read
    .replace(/\s*\(Any (?:positive |negative )?effect that has a duration of 0 expires instantly[^)]*\)/i, '')
    .replace(/^Attack the primary target for /i, 'Attack primary target for ').replace(/\bfrom from\b/gi, 'from').replace(/\bpostive\b/gi, 'positive')
    .replace(/ \+ (\d+) (Bleed|Defense Down|Offense Down|Slow|Blind)\b/g, ' + apply $1 $2').replace(/(damage|Piercing) \+ (Bleed|Defense Down|Offense Down|Slow|Blind|Disrupted|Heal Block) for (\d+ turns?)\s*(?=\.|$)/g, '$1 + apply $2 for $3')
    .replace(/\b(reduce|lower) Speed Bar on (the primary target|primary target|that target|each target) by\b/gi, '$1 Speed Bar of $2 by')
    .replace(/^Apply the following (?:negative|positive) effects(?: for (\d+) turns?)? to (.+?): (.+?)\.?$/i, (x, n, who, list) => `Apply ${fxList(list, n)} to ${who}.`)
    .replace(/^Apply the following (?:negative|positive) effects(?: for (\d+) turns?)?: (.+?) to (self and all .+? allies|all .+?|self)\.?$/i, (x, n, list, who) => `Apply ${fxList(list, n)} to ${who}.`)
    .replace(/^Gain all of the following positive effects(?: for (\d+) turns?)?: (.+?)\.?$/i, (x, n, list) => `Gain ${fxList(list, n)}.`)
    .replace(/ and the following for (\d+) turns?: (.+?)\.?$/i, (x, n, list) => `, ${fxList(list, n)}.`).replace(/ \+ apply the following for (\d+) turns?: (.+?)\.?$/i, (x, n, list) => ` + apply ${fxList(list, n)}.`)
    .replace(/\b(Offense Up|Defense Up|Speed Up|Immunity) for (\d+)(?= ?,| and)/g, '$1 for $2 turns')
    .replace(/^Repeat this attack once\.?$/i, 'Repeat this attack 1 additional time.').replace(/^Repeat (?:this )?attack a (?:second|third) time\b.*$/i, 'Repeat this attack 1 additional time.')
    .replace(/^Repeat this attack (\d+) (?:additional )?times? using a new primary target\b.*$/i, 'Repeat this attack $1 additional times.').replace(/^Repeat this attack 1 additional time \+ 1 additional time for each [A-Z][\w.\- ]+? ally\.?$/i, 'Repeat this attack 1-3 additional times.')
    .replace(/^This attack (?:will )?always Crits?(?: the primary target)?\.?$/i, 'This attack always Crits.')
    .replace(/^This attack (?:has|gains) \+?(\d+)% Extra Crit Chance and Crit Damage\.?$/i, 'This attack gains +$1% Crit Chance and +$1% Crit Damage.').replace(/^This attack gains \+(\d+)% Extra Crit Damage\.?$/i, 'This attack gains +$1% Crit Damage.')
    .replace(/^This attack gains \+(\d+)% Crit Damage against targets (?:that have|with) ([A-Z][\w ]+?)\.?$/i, (x, n, fx) => `This attack deals +${Math.round(n * 0.4)}% damage against targets with ${fx}.`)
    .replace(/^Clear all ([A-Z][\w ]+?), all positive effects, and apply (.+?) to the primary target\.?$/i, 'Clear all $1 from primary target + clear all positive effects from primary target + apply $2 to primary target.')
    .replace(/^Clear all positive effects and all ([A-Z][\w ]+?) on (?:the )?primary target\.?$/i, 'Clear all positive effects from primary target + clear all $1 from primary target.')
    .replace(/^Heal all allies (?:for )?[\d,]+ Health \+ (\d+)% of this character's Max Health\.?$/i, "Heal all allies for $1% of this character's Max Health.")
    .replace(/\bredistribute \d+% of (?:the )?stolen Health to\b/gi, 'redistribute to').replace(/\bsteal (\d+)% Max Health and redistribute to self\b/gi, 'steal $1% Health from primary target and redistribute to self')
    .replace(/^(?:Each target has all negative effects prolonged by duration of 1|Prolong all negative effects on each target|Increase the duration of all their negative effects by 1)(?=\.?$| \+)/i, 'Prolong all negative effects on each target by 1')
    .replace(/^If (?:the primary target|a target|an enemy) does not have any positive effects, apply ([A-Z][\w ]+?)(?: for \d+ turns?)?(?: to (?:that target|that character))?\.?$/i, 'If primary target has no positive effects, apply $1 to primary target.')
    .replace(/^Gain (\d+)% damage per positive effect on the primary target\.?$/i, 'This attack gains +$1% damage per positive effect on the primary target.')
    .replace(/ \+ (\d+)% additional damage for each positive and (?:each )?negative effect on the primary target/i, ' + $1% additional damage per positive and negative effect on the primary target')
    .replace(/^On Spawn, On OFFENSE, /i, 'On Spawn, ').replace(/^Gain (\+\d+% [A-Za-z ]+?) for self and ((?:all )?[A-Z][\w.\- ]+?) allies\.?$/, 'Self and $2 allies gain $1.')
    .replace(/^(If this character has \d+(?: or more)? [A-Z][\w.\- ]+? allies): (Lower|Reduce)/, '$1, $2').replace(/^On dropping below (\d+)% (?:Max )?Health, /i, 'When this character drops below $1% Health, ')
    .replace(/^(If this character is below \d+% Health): /i, '$1, ').replace(/^If this character has 2 or fewer Charged, (gain \+\d+ Charged)/i, '$1')
    .replace(/^Chain to (\d+) targets within infinite spaces of the previous target for /i, 'Chain to $1 targets for ')
    .replace(/^Clear (\d+|all) ([A-Z][\w ]+?) and (\d+|all) ([A-Z][\w ]+?) from (.+?)\.?$/, 'Clear $1 $2 from $5 + clear $3 $4 from $5.')
    .replace(/\bflip 1 positive effect to (?=[A-Z])/g, 'flip 1 random positive effect to ').replace(/, this cannot be dodged or blocked\.?$/i, '.').replace(/^(If the primary target has any Barrier, Barrier self for .+?), instead\.?$/i, '$1.')
    .replace(/^Clear all Barrier and Revive Once on primary target and another enemy with the highest Speed\.?$/i, 'Clear all Barrier on primary target + clear all Revive Once on primary target.')
    .replace(/^Apply ([A-Z][\w ]+?) to primary target, an additional random enemy, and \d+% chance to apply to a third random enemy\.?$/, 'Apply $1 to primary target + apply $1 to a random enemy.')
    .replace(/^(\d+% chance to apply) up to (\d+) additional negative effects for \d+ turns to each enemy from this list\b.*$/i, '$1 $2 random negative effects to all enemies.')
    .replace(/^(On Turn), copy (\d+) positive effects, excluding Taunt, to self from each enemy\.?$/i, '$1, transfer $2 positive effects from all enemies to self.')
    .replace(/^When an enemy drops below (\d+)% health, increase the duration of their negative effects by \+?(\d+)\b.*$/i, 'When an enemy drops below $1% health, prolong all negative effects on that enemy by $2.')
    .replace(/^On any target Block, fill Speed Bar for this character by \+?(\d+)%\.?$/i, 'On target block, fill Speed Bar by $1%.')
    .replace(/^Copy all negative effects on this character and each ally to primary target\.?$/i, 'Copy all negative effects from self and all allies to primary target.')
    .replace(/^On first Turn, lower duration of all negative effects on self by (\d+) and (Heal .+)$/i, 'On first Turn, reduce the duration of all negative effects on self by $1 + $2')
    .replace(/^Clear Immunity from all enemies, if an enemy does not have Immunity, clear 1 other positive effect instead\.?$/i, 'Clear Immunity from all enemies.')
    .replace(/^Attack all enemies for (\d+)% (Piercing|damage), apply ([A-Z][\w ]+?), and steal (\d+)% Health from all enemies and redistribute the Health stolen to self\b.*$/i, 'Attack all enemies for $1% $2 + apply $3 + steal $4% Health from all enemies and redistribute to self.')
    .replace(/ \+ apply ([A-Z][\w ]+?) for (\d+ turns?) for (self and all allies)\.?$/i, ' + apply $1 for $2 to $3.')
    .replace(/^For (this character and all [\w.\- ]+? allies|all enemies)(?: and all non-[^:]+)?: (.+?)\.?$/i, (x, who, list) => list.split(/,\s*(?=[A-Z])/).filter(p => !/^In [A-Z]{3,}/.test(p)).map((p, i) => {
      const w = who.replace(/^this character and all /i, 'self and all ').replace(/A\.I\.M\. and /, '');
      const q = p.replace(/, up to a maximum of \d+$/i, '');
      const d = q.match(/^Increase the duration of all (positive|negative) effects by \+?(\d+)$/i);
      return (i ? (d ? 'increase' : q[0].toLowerCase()) : '') + (d ? (i ? '' : 'Increase') + ` the duration of all ${d[1]} effects on ${w} by ${d[2]}` : (i ? q.slice(1) : q) + ` to ${w}`);
    }).join(' + ') + '.')
    .replace(/ \+ clear all Darkness from [^+.]+/i, '').replace(/\b(steal \d+% Health from (?:the )?primary target)(?=\.?$| \+)/gi, '$1 and redistribute to self')
    .replace(/^If target is ([A-Z][\w ]+?), Steal (\d+)% Health from the primary target\.?$/, 'If primary target is $1, steal $2% Health from primary target.')
    .replace(/ gain Counterattack and /, ' gain Counter and ')
    .replace(/^If this characters?'s Health is full at the start of a match; (the first time)/i, '$1') /* health is always full when a sim fight starts */
    .replace(/^Attack all targets for /i, 'Attack all enemies for ')
    .replace(/\bif this character has, (\d+ or more)/gi, 'if this character has $1')
    .replace(/^(?:gain|this character gains) (\+[\d,]+% (?:extra )?(?:resistance|focus|armor|damage|crit chance|crit damage|speed|dodge chance|block chance)) while ([A-Z][\w ]+?)\.?$/i, 'While $2, gain $1.')
    .replace(/^((?:On Spawn[:,] )?Gain .+? for \d+ turns), if this character does not gain Taunt, instead, .*$/i, '$1')
    .replace(/, Slow, and this action gains \+[\d,]+% Extra Focus instead\.?$/i, ', and Slow, instead')
    .replace(/^(?:At the end of any character's Turn, if this character does not have Charged, )?If this character successfully gained Charged, /i, 'When this character gains Charged, ')
    .replace(/(\battack that enemy for \d+% \w+) \+ Steal \d+% Health\.?$/i, '$1')
    .replace(/random positive effect for \d+ turns from this list/i, 'random positive effect from this list')
    .replace(/^During ([A-Z][\w ]+?), /, 'If this character has $1, ')
    .replace(/(\d+% chance to), ([A-Z])/, (x, a, b) => `${a} ${b.toLowerCase()}`)
    .replace(/\bapply up to (\d+) additional negative effects to each enemy from this list,.*$/i, 'apply $1 random negative effects to all enemies')
    .replace(/\.{2,}$/, '.')
    .replace(/^The (?:controlled|tricked) (?:character|enemy) gains \+(\d+)% (?:extra )?Damage/i, 'The controlled enemy gains +$1% Damage')
    .replace(/^Mind Control the enemy with the highest \w+ to attack the primary target\.?$/i, 'Mind Control 1 adjacent enemy to attack the primary target')
    .replace(/^Mind Control all enemies adjacent to the primary target to attack the primary target\.?$/i, 'Mind Control 2 adjacent enemies to attack the primary target')
    .replace(/^Mind Control the primary target to attack the lowest speed, non-summoned enemy(?: 1 time)?\.?$/i, 'Mind Control the primary target to attack the most injured enemy')
    .replace(/\bdeals (?:an additional \+(\d+)%|(double)) damage (?:to|against) (?:any target|enemies|targets) (?:with|that have) ([A-Z][\w ]+?)\.?$/, (x, p, d, e) => `deals +${d ? 100 : p}% damage against targets with ${e}`)
    .replace(/^This damage is increased by (\d+)% per /i, 'This attack deals +$1% damage per ')
    .replace(/^On any Turn and Turn End,/i, 'On any Turn,')
    .replace(/\b(\d+) Counterattacks?\b/g, '$1 Counter')
    .replace(/\bpostive\b/g, 'positive')
    .replace(/\b([Ss])ummon (?:1 |a )?random ([A-Z][\w ]+?) ally\.?$/, '$1ummon 1 $2')
    .replace(/^On Turn, summon 1 ([A-Z][\w ]+?) in the following order\b.*$/, 'On Turn, summon 1 $1')
    .replace(/^on (Revive|Spawn|Turn)\b/, 'On $1')
    .replace(/^The first time (?:an enemy|an ally|any character) takes a turn, /i, 'On Spawn, ')
    .replace(/\s*\+\s*distribute Drain gained from (?:this|the first) attack to .+$/i, '')
    .replace(/,? (?:excluding|except) [A-Z][\w ]+? and [A-Z][\w ]+?(?:,(?=\s)|(?=\.?$))/g, '').replace(/, (?:excluding|except) ([A-Z][\w ]+?), on\b/, ' on').replace(/, Safeguard can be copied by this ability\.?$/i, '')
    .replace(/^(Copy \d+ positive effects? from .+?)\.?$/i, (x, a) => / to (?:self|this character)$/i.test(a) ? a : a + ' to self')
    .replace(/\b(copy \d+) random (positive effects?)\.?$/i, '$1 $2')
    .replace(/(copy \d+ random (?:positive|negative) effects? from .+?) to self\.?$/i, '$1')
    .replace(/^When one or more enemies with ([A-Z][\w ]+?) are attacked, /i, 'When an enemy with $1 is attacked, ')
    .replace(/^When an enemy that has a negative effect is attacked[:,]\s*/i, 'When an enemy with any negative effect is attacked, ')
    .replace(/\band gain (\+\d+% [A-Z])/g, 'and $1')
    .replace(/^If ([A-Z][\w ()-]+?) is an ally or if this character has (\d+) or more ([A-Z][A-Z\- ]+?) allies, /, 'If this character has $2 or more $3 allies, ')
    .replace(/\+ (\d+)% additional damage per positive and negative effect on/i, '+ $1% damage per effect on')
    .replace(/ except by positive effects and Rage\b/i, ' except by positive effects')
    .replace(/, this character and all allies gain (\+\d+% [A-Z][\w ]+?(?: and \+\d+% [A-Z][\w ]+?)?)\.?$/, ', self and all allies gain $1')
    .replace(/attack the primary target of that attack for (\d+)% of that target's Max Health/i, "attack that enemy for $1% of the target's Max Health")
    .replace(/reduce the duration of ([A-Z][\w ]+?) by (\d+) for (.+?)\.?$/, 'reduce the duration of $1 by $2 on $3')
    .replace(/the summoned ([A-Z][\w ]+?) ally gains ([A-Z][\w ]+?)\.?$/, 'the $1 gains $2 when summoned')
    // "When a FANTASTIC FOUR ally uses their Special or Ultimate abilities, ..." ≈ on such an ally's turn, about 40% of the time
    .replace(/^When an? ([A-Z][A-Z()\- ]+?(?: or [A-Z][A-Z()\- ]+?)?) ally uses their Special or Ultimate abilit(?:y|ies), (\w)/, (x, t, v) => `On ${t.replace(/\s*\([^)]*\)/g, '').split(/ or /)[0]} ally Turn, 40% chance to ${v.toLowerCase()}`)
    .replace(/(\d+% chance to .+?\d+% Piercing) and gain \+1 Stealth, up to a maximum of \d+\.?$/i, (x, a) => `${a} + ${a.match(/\d+% chance to/)[0]} gain Stealth`)
    .replace(/^(On Spawn), (on|in) (?:crucible offense|raids?)[:,]/i, 'In RAIDS,');
}
export function parseAbility(text, traits = [], kind = 'basic') {
  const steps = [], skipped = [], unread = [], group = new Map();
  if (!text) return { steps, skipped, unread };
  const ctx = { traits, last: null, kind };
  const raw = String(text).replace(/<[^>]+>/g, '').replace(/\r/g, '').split(/\n+/).map(l => l.trim()).filter(Boolean).flatMap(l => lineFix(l).split('\n')).map(l => l.trim()).filter(Boolean);
  // "Possible Summons:" / "...to negative effects:" / "for the following:" headers + bullet lists → one line
  const lines = [];
  for (let i = 0; i < raw.length; i++) {
    const l = raw[i], bul = (x) => /^[>\-•]/.test(x || '');
    // "Gain +50% Focus, if X, gain an additional +50% Focus and all allies gain +50% Focus" → three plain sentences
    { const sm = l.match(/^(Gain \+[\d,]+% [A-Za-z ]+?), (if [^,]+?), gain an additional (\+[\d,]+% [A-Za-z ]+?) and (all allies gain \+[\d,]+% [A-Za-z ]+?)\.?$/i);
      if (sm) { const c = sm[2][0].toUpperCase() + sm[2].slice(1); lines.push(`${sm[1]}.`, `${c}, gain ${sm[3]}.`, `${c}, ${sm[4].replace(/^all allies/i, 'all other allies')}.`); /* "all allies" here doesn't include him */ continue; } }
    // "On Turn, summon a Doombot and if this character has:" + "> 2 or more X allies, gain Y" → the summon once, then one condition per bullet
    { const dm = l.match(/^(.+?), (.+?) and if this character has:$/); if (dm && bul(raw[i + 1])) { lines.push(`${dm[1]}, ${dm[2]}.`); while (bul(raw[i + 1])) lines.push(`${dm[1]}, if this character has ${raw[++i].replace(/^[>\-•]\s*/, '')}`); continue; } }
    if (/(?:from this list|the following):$/i.test(l) && raw[i + 1] && !bul(raw[i + 1]) && effList(raw[i + 1])) { const b = []; while (raw[i + 1] && !bul(raw[i + 1]) && effList(raw[i + 1])) b.push(raw[++i]); lines.push(l.slice(0, -1) + ', ' + b.join(', ') + '.'); continue; }
    if (/:$/.test(l) && !bul(l) && bul(raw[i + 1])) {
      const h = l.slice(0, -1);
      let j = i + 1; const bare = []; while (bul(raw[j])) bare.push(raw[j++].replace(/^[>\-•]\s*/, '').replace(/\.$/, ''));
      const effOnly = bare.length > 0 && bare.every(x => effList(x));
      const listy = (effOnly || /\bthe following\b|possible summons|\bone of\b|from this list|\binvention\b/i.test(h)) && !/randomly choose one of the following effects$|^do the following to /i.test(h);
      const plain = !MODES.test(h) && !trigger(h, traits) && !condition(h + ', x', traits);
      if (listy && /\binvention\b/i.test(h)) { while (bul(raw[i + 1])) lines.push(raw[++i].replace(/^[>\-•]\s*/, '').replace(/^[A-Z][\w ]+?:\s+/, '')); continue; }
      if (listy || plain) { const b = []; while (bul(raw[i + 1])) b.push(raw[++i].replace(/^[>\-•]\s*/, '').replace(/\.$/, '')); lines.push(h + ': ' + b.join(', ') + '.'); continue; }
    }
    if (/^(?:and|or)\s/.test(l) && lines.length) { lines[lines.length - 1] = lines[lines.length - 1].replace(/\.$/, '') + ' ' + l; continue; }
    lines.push(l);
  }
  // a header merged with its bullets reads like one line now: give the line rewrites a second look (bullet marks kept)
  for (let i = lines.length - 1; i >= 0; i--) { const mk = (lines[i].match(/^[>\-•]\s*/) || [''])[0], f = lineFix(lines[i].slice(mk.length)); if (f !== lines[i].slice(mk.length)) lines.splice(i, 1, ...f.split('\n').filter(Boolean).map(x => mk + x)); }
  let head = null; // context from a header line ("On Spawn:", "If a GAMMA ally is present:")
  for (let line of lines) {
    const bullet = /^[>\-•]/.test(line);
    if (!bullet) head = null;
    line = line.replace(/^[>\-•]\s*/, '');
    if (/:$/.test(line)) {
      const h = tidy(line.slice(0, -1));
      if (MODES.test(h) || MODE_GATED.test(h + ':')) head = { skip: true };
      else if (/\bchance to$|^while\b|^at the end of any character's turn, if this character does not have charged$/i.test(h) || (!trigger(h, traits)?.ev && trigger(h + ', x', traits)?.ev)) head = { react: true, text: h }; // read each bullet together with this header
      else if (/randomly choose one of the following effects$/i.test(h)) head = { text: h, chance: 1 / 3 }; // usually three options, one picked each use
      else if (/^do the following to /i.test(h)) { head = { text: h, to: target(h.replace(/^do the following to /i, ''), 'primary', traits).to }; }
      else {
        const tg = trigger(h, traits);
        if (tg?.rest && /^do the following to this character$/i.test(tg.rest)) tg.rest = '';
        const cd = tg ? (tg.rest ? condition(tg.rest + ', x', traits) : null) : condition(h + ', x', traits);
        head = { when: tg?.when, ev: tg?.ev, cond: cd?.cond, react: (tg?.when === 'react' && !tg.ev) || cd?.cond?.k === 'unknown', text: h };
      }
      continue;
    }
    if (head?.skip) { skipped.push(line); continue; }
    // inline header: "On enemy Death: Attack the most injured enemy..."
    { const im = line.match(/^([^:]{6,160}):\s+(.+)$/); if (im && !head) { const tg = trigger(im[1], traits) || (/^(?:if|while|during)\b/i.test(im[1]) ? { when: null } : null); if (tg) line = im[1] + ', ' + im[2]; } }
    let hd = head; if (hd?.react) { line = hd.text + ', ' + line; hd = null; } const n0 = steps.length;
    for (let sent of sentences(line).map(doFollowing).flatMap(x => x.split(/\s+\+\s+(?=if\s)|,\s+(?=otherwise\s)/i).map((y, i) => (i ? y.replace(/^if/i, 'If').replace(/^otherwise\s+/i, 'Otherwise, ') : y))).flatMap(x => expandTriggers(x, traits))) {
      if (MODE_GATED.test(sent)) { skipped.push(sent); continue; }
      if (NO_EFFECT.test(sent)) { steps.push({ when: 'static', cond: null, ops: [{ op: 'note' }] }); continue; }
      if (MODES.test(sent) || /^at the start of any war\b|^(?:this action occurs|these actions occur) only once per war/i.test(sent)) { skipped.push(sent); continue; }
      const orig = (hd?.text ? hd.text + ': ' : '') + sent;
      let when = hd?.when || (kind === 'passive' ? 'turnStart' : 'use');
      let ev = hd?.ev || null;
      let cond = hd?.cond || null;
      sent = sent.replace(new RegExp(`,\\s*(?:in|on) (?:${MODE_WORDS})\\b.*$`, 'i'), '').replace(/^if this character's health is full at the start of (?:a|the) match, (?=the first time)/i, '').replace(/ \+ on crit, reduce /i, ' + on Crit reduce ').replace(/^pull all enemies up to \d+ spaces toward the primary target, then attack primary and targets within \d+ spaces/i, 'Attack all enemies')
        .replace(/ that's not from an on spawn passive ability/i, '').replace(/^On ((?:non-[A-Z.\- ]+?(?:,| or)\s*)+)/, 'On ').replace(/(\d),(\d{3})\b/g, '$1$2')
        .replace(/^each attack has an? (\d+% chance to )/i, '$1').replace(/^[Oo]n each target with ([A-Z][\w ]+?),? (reduce|apply|clear)\b/, 'If the target has $1, $2')
        .replace(/^before this character takes a turn, /i, '').replace(/\bpositives effects?\b/gi, 'positive effects')
        .replace(/^clear all ([A-Z]\w+), (\d+) positive effects, and (apply .+?) to the primary target\.?$/i, 'Clear all $1 on the primary target + clear $2 positive effects on the primary target + $3 to the primary target').replace(/\b(\d+), or more\b/g, '$1 or more')
        .replace(/^(.+?) on an allied (.+?'s) turn\.?$/i, "On ally $2 turn, $1").replace(/^(gain \d+ [A-Z][\w ]+?) per crit\.?$/i, 'On Crit, $1')
        .replace(/^(gain .+?) if (there(?:'s| is) an? .+?)\.?$/i, 'If $2, $1')
        .replace(/^(if (?:the )?primary target has (?:any|an?) (?:positive|negative) effects?) (apply|gain)\b/i, '$1, $2').replace(new RegExp(`\\s*\\+\\s*in (?:${MODE_WORDS})\\b.*$`, 'i'), '')
        .replace(/^apply ([A-Z][\w ]+?) for \d+ turns?, another \1 for \d+ turns?, and another \1 for \d+ turns? (to .+)$/i, 'Apply 3 $1 $2')
        .replace(/grant (?:him|her) (?:them|the [\w ]+? Stone)(?:\s*\+\s*(?:apply\s+)?(.+?))?\.?$/i, (x, more) => `apply Infinity Stone${more ? ', ' + more : ''} to that ally`)
        .replace(/([,:]\s*)On OFFENSE,\s*/, '$1').replace(/^While Charged gain, /i, 'While Charged, gain ').replace(/\s+instead of [A-Z][\w ]+?\.?$/, '')
        .replace(/\bEnemies with ([A-Z][\w ]+?) are attacked for \d+% damage instead\.?$/, 'This attack deals +100% damage against targets with $1')
        .replace(/^For each positive effect on an enemy, Bonus Attack that enemy for (\d+)% (\w+)\.?$/i, 'Bonus Attack each enemy for $1% $2 for each positive effect on them')
        .replace(/\s+with unlimited range\b/i, '').replace(/^Chain to target adjacent to primary and attack that target and all adjacent targets for (\d+)% (\w+)/i, 'Attack adjacent targets for $1% $2')
        .replace(/,?\s*(?:up to a maximum of \d+,\s*)?for the following[:,]\s*for each (.+?)\.?$/i, ' per $1').replace(/\bally with a different class \([^)]*\)/i, 'living ally')
        .replace(/\b(\d+)%\s*-\s*(\d+)%/g, (x, a, b) => Math.round((+a + +b) / 2) + '%').replace(/\b(\d+)-(\d+)(?=\s+(?:random|positive|negative))/g, (x, a, b) => String(Math.round((+a + +b) / 2)))
        .replace(/^On Turn, craft a random Invention this character doesn't have[:,]\s*[A-Z][\w ]+?[:,]\s*/i, '').replace(/^(?:Rifle Upgrade|Shoulder Cannon|Targeting Reticle)[:,]\s*/, '')
        .replace(/^If (Charged|Stealth) (this|attack|then)\b/, 'If $1, $2').replace(/^(If [^,]+, )then in addition, /i, '$1').replace(/\bper negative on\b/i, 'per negative effect on').replace(/\bper positive effect from the primary target\b/i, 'per positive effect on the primary target')
        .replace(/^(gain .+?) if (the (?:primary )?target .+?)\.?$/i, 'If $2, $1').replace(/^(gain .+?) if this character has any (.+?) enem(?:y|ies)\.?$/i, 'If there is a $2 enemy, $1')
        .replace(/^(.*?) instead (for \d+% \w+)\.?$/i, '$1 $2, instead').replace(/^If an enemy has ([A-Z][\w ]+?), they take \d+% damage instead\.?$/, 'This attack deals +100% damage against targets with $1')
        .replace(/has ([A-Z][\w ]+?) or ([A-Z][\w ]+?), flip them (?:to|into) ([A-Z][\w ]+?)( \+|\.?$)/, 'has $1 or $2, flip $1 to $3 on self + flip $2 to $3 on self$4')
        .replace(/attack all non-([A-Z]+) enemies for (\d+)% (\w+) and all \1 enemies for \d+% \w+/i, 'attack all enemies for $2% $3').replace(/(\d+% chance to)[:,]\s*(.+?) allies gain (.+?)\.?$/, '$1 apply $3 to all $2 allies')
        .replace(/^Generate (\d+) ability energy on each crit\.?$/i, 'On Crit, generate $1 ability energy to adjacent allies')
        .replace(/generate (\d+) Ability Energy per target hit/i, 'generate $1 Ability Energy to random allies per living enemy');
      { const f = lineFix(sent); if (f && !f.includes('\n')) sent = f; } // the line rewrites also apply to a bullet read with its header
      sent = tidy(sent);
      { const am = sent.match(/^(?:if (.+?), )?reduce ([A-Z][\w ]+?) and ([A-Z][\w ]+?) by an additional (\d+)\.?$/i); if (am) { const cc = am[1] ? condition('if ' + am[1] + ', x', traits)?.cond : null; const effs = [effectAt(am[2]), effectAt(am[3])];
        const prev = steps.flatMap(st => st.ops).filter(o => o.op === 'dur' && o.effects?.some(e => effs.includes(e)));
        if (prev.length && (!am[1] || (cc && cc.k !== 'unknown'))) { steps.push({ when: hd?.when || (kind === 'passive' ? 'turnStart' : 'use'), cond: cc || hd?.cond || null, ops: prev.map(o => ({ ...o, effects: o.effects.filter(e => effs.includes(e)), delta: -am[4] })) }); continue; } } }
      // whole-sentence auras ("While X has Y, lower...", "For each Charged on this character, gain +5% Damage") before conditions split them
      if (!hd?.ev && /^(?:while|for each|for every \d+|lower enemy|whenever any enemy has)\b/i.test(sent)) { const o = clause(sent, ctx); if (o.length && o.some(x => x.op === 'aura' || x.op === 'perStat' || x.op === 'deny')) { steps.push({ when: 'static', cond: null, ops: o }); continue; } }
      { const sp = specialSentence(sent, traits, ctx, kind); if (sp) { for (const st of sp) { if (st.when === 'react' && !st.ev) { if (ev) { st.ev = ev; } else { st.when = when; } } if (hd?.chance) for (const o of st.ops) o.chance = (o.chance ?? 1) * head.chance; steps.push(st); } continue; } }
      // sentences that change the step before them
      if (/^(?:this can only trigger|this character can only do this|this can only (?:happen|occur|be triggered)) once per match/i.test(sent)) { const prev = steps[steps.length - 1]; if (prev && JSON.stringify(prev.cond || {}).includes('"once"')) { steps.push({ when: prev.when, cond: null, ops: [{ op: 'note' }] }); continue; } if (prev && prev.ops.some(o => o.op !== 'note')) { prev.cond = prev.cond ? { k: 'all', conds: [prev.cond, { k: 'once' }] } : { k: 'once' }; steps.push({ when: prev.when, cond: null, ops: [{ op: 'note' }] }); continue; } }
      if (/^this(?: attack| ability)? cannot be dodged\.?$/i.test(sent)) { const prev = [...steps].reverse().find(x => x.ops.some(o => o.op === 'attack')); if (prev) { steps.push({ when: prev.when, cond: prev.cond, ops: [{ op: 'flag', unavoidable: true }] }); continue; } }
      if (/^this(?: clear| effect| attack| ability| debuff)? cannot be resisted\.?$/i.test(sent)) { const prev = steps[steps.length - 1]; if (prev) { for (const o of prev.ops) o.noResist = true; steps.push({ when: prev.when, cond: null, ops: [{ op: 'note' }] }); continue; } }
      { const fb = sent.match(/^gain \+?(\d+)% extra focus for this (?:attack|ability)\.?$/i); if (fb) { steps.push({ when: 'use', cond: null, ops: [{ op: 'focusBoost', pct: +fb[1] }] }); continue; } }
      const tg = trigger(sent, traits);
      if (tg) {
        if (tg.when === 'react' && !tg.ev) { unread.push(orig); continue; }
        when = tg.when; ev = tg.ev || null; sent = tg.rest;
        if (!ev) { const t2 = trigger(sent, traits); if (t2?.ev) { when = t2.when; ev = t2.ev; sent = t2.rest; } }
        if (!sent) { unread.push(orig); continue; }
      }
      sent = sent.replace(/(?<=[\w%])\s*\((?:this|the|that|safeguard|it)\b[^)]*\)/gi, '').replace(/^before other characters' on spawn effects,\s*/i, '').replace(/^((?:gain|apply) \+?\d+ [A-Z][\w ]+?) for each (.+? all(?:y|ies))(?:,.*)?\.?$/i, 'For each $2, $1');
      sent = sent.replace(/^(?:do the following to this character[:,]\s*)?heal and barrier (.+)$/i, 'Heal self $1 + Barrier self $1');
      if (/^when forced to attack|^when this character is ai controlled|^this character can only do this once per match|^if this character dies, their passive|^if [\w ]+ is an ally, (?:she|he) also gains/i.test(sent)) { steps.push({ when, cond: null, ops: [{ op: 'note' }] }); continue; }
      let otherwise = null;
      if (/^otherwise,\s*/i.test(sent)) { const prev = steps[steps.length - 1]; if (!prev?.cond) { unread.push(orig); continue; } otherwise = { k: 'not', c: prev.cond }; when = prev.when; sent = sent.replace(/^otherwise,\s*/i, ''); }
      const c = condition(sent, traits);
      if (c && c.cond?.k !== 'unknown' && /^if\b/i.test(c.rest)) { const c2 = condition(c.rest, traits); if (c2 && c2.cond?.k !== 'unknown') { c.cond = c.cond && c2.cond ? { k: 'all', conds: [c.cond, c2.cond] } : (c.cond || c2.cond); c.rest = c2.rest; } }
      if (c) { cond = hd?.cond && c.cond && hd.cond !== c.cond ? { k: 'all', conds: [hd.cond, c.cond] } : (c.cond || cond); sent = c.rest; /* a bullet's own condition adds to its header's */ if (c.when) when = c.when; if (!tg) { const t2 = trigger(sent, traits); if (t2 && t2.ev) { when = t2.when; ev = t2.ev; sent = t2.rest; } else if (t2 && !t2.ev && t2.when !== 'react') { when = t2.when; sent = t2.rest; }
        if (t2 && /^(?:if\b|once,)/i.test(sent)) { const c3 = condition(sent, traits); if (c3 && c3.cond?.k !== 'unknown') { cond = cond && c3.cond ? { k: 'all', conds: [cond, c3.cond] } : (cond || c3.cond); sent = c3.rest; } } } }
      if (otherwise) cond = cond ? { k: 'all', conds: [otherwise, cond] } : otherwise;
      if (cond?.k === 'unknown') { unread.push(orig); continue; }
      // "..., instead": an alternative that replaces the normal action of the same kind when its condition holds
      let instead = false;
      if (/,?\s+instead\.?$|^instead,?\s+/i.test(sent)) { instead = true; sent = sent.replace(/,?\s+instead\.?$/i, '').replace(/^instead,?\s+/i, ''); }
      const ops = []; let bad = false, q;
      ctx.any = null; if (hd?.to) ctx.last = head.to;
      for (const p of splitClauses(sent)) { const o = clause(p, ctx); if (!o.length) { bad = true; break; } ops.push(...o); ctx.any = o[o.length - 1].to || ctx.any; }
      if ((bad || !ops.length) && (q = sent.match(/^repeat this bonus attack for ((?:\d+%,?\s*(?:and\s+)?)+) health\.?$/i))) {
        const prev = [...steps].reverse().find(st => st.ops.some(o => o.op === 'attack')); if (!prev) { unread.push(orig); continue; }
        for (const pc of q[1].match(/\d+/g)) steps.push({ ...prev, cond: { k: 'selfHp', dir: 'above', pct: Math.min(99.9, +pc - 0.1) }, ops: prev.ops.filter(o => o.op === 'attack') });
        continue;
      }
      if ((bad || !ops.length) && (q = sent.match(/^(?:then,?\s+)?repeat (?:the above|this attack) (\d+) (?:additional |more )?times?\.?$/i)) && steps.length) { let j = steps.length - 1; while (j > 0 && !steps[j].ops.some(o => /^(?:attack|steal|drain)$/.test(o.op)) && steps[j - 1].when === steps[j].when) j--; if (!steps[j].ops.some(o => /^(?:attack|steal|drain)$/.test(o.op))) j = steps.length - 1; /* "repeat this attack": the attack and what follows it */
        const block = steps.slice(j).filter(x => x.ops.some(o => o.op !== 'note')); for (let k = 0; k < Math.min(5, +q[1]); k++) for (const b of block) steps.push({ ...b }); continue; }
      if (bad || !ops.length) { unread.push(orig); continue; }
      // "Clear all Deathproof from all Doombot allies + attack them": "them" are those allies, not the enemy
      if (/\+ attack them\b/i.test(sent)) { const k = ops.findIndex(o => o.op === 'attack' && o.to === 'primary'), prev = ops.slice(0, Math.max(0, k)).reverse().find(o => /allies/i.test(o.to || '')); if (k > 0 && prev) Object.assign(ops[k], { to: prev.to }, prev.names ? { names: prev.names } : {}, prev.traits ? { traits: prev.traits } : {}); }
      // "the controlled enemy gains +75% Damage" boosts the last mind control (when its condition holds)
      if (ops.every(o => o.op === 'mcAdd')) { if (!ctx.lastMc) { unread.push(orig); continue; } for (const o of ops) ctx.lastMc.bonus.push({ dmgAdd: o.dmgAdd, cond }); steps.push({ when, cond: null, ops: [{ op: 'note' }] }); continue; }
      if (instead) for (const o of ops) o.instead = true;
      if (hd?.chance) for (const o of ops) o.chance = (o.chance ?? 1) * head.chance;
      // stat bonuses always apply from the start of the fight
      if (ops.every(o => ['stat', 'reviveAt', 'vsTrait', 'reviveChance', 'aura', 'perStat', 'deny', 'reviveBonus', 'noBlock', 'caBonus', 'reviveIf', 'reviveAtAdd', 'assistChance', 'onSummonFx'].includes(o.op)) && when !== 'react') when = 'static';
      if (when === 'static' && cond?.k === 'selfHp' && ops.every(o => o.op === 'deny')) { steps.push({ when, cond: null, ops: ops.map(o => ({ ...o, [cond.dir === 'below' ? 'belowPct' : 'abovePct']: cond.pct })) }); continue; }
      if (when === 'static' && cond?.k === 'selfHas' && ops.length === 1 && ops[0].op === 'aura' && ops[0].selfOnly && !ops[0].effect) { steps.push({ when, cond: null, ops: [{ ...ops[0], effect: cond.effect }] }); continue; }
      if (when === 'static' && cond?.k === 'selfHas' && ops.every(o => o.op === 'stat' && o.to === 'allies' && !o.per)) { steps.push({ when, cond: null, ops: [{ op: 'aura', who: 'allies', traits: [], ownerHas: cond.effect, teamBlock: true, stats: ops.map(({ stat, key, pct }) => ({ stat, key, pct })) }] }); continue; }
      if (when === 'static' && cond?.k === 'selfHas' && ops.every(o => o.op === 'stat' && o.to === 'self' && !o.per)) { steps.push({ when, cond: null, ops: [{ op: 'aura', who: 'allies', selfOnly: true, traits: [], effect: cond.effect, stats: ops.map(({ stat, key, pct }) => ({ stat, key, pct })) }] }); continue; }
      if (when === 'static' && cond?.k === 'selfHp' && ops.every(o => o.op === 'stat' && o.to === 'self')) { steps.push({ when, cond: null, ops: [{ op: 'aura', who: 'allies', selfOnly: true, traits: [], hp: { dir: cond.dir, pct: cond.pct }, stats: ops.map(({ stat, key, pct }) => ({ stat, key, pct })) }] }); continue; }
      steps.push(ev ? { when, ev, cond, ops } : { when, cond, ops });
    }
    if (hd?.cond) for (let i = n0; i < steps.length; i++) group.set(steps[i], hd); /* bullets under one "if …:" header */
  }
  // bullets under one "if …:" header run together: the condition is checked once, before any of them
  // (Silver Samurai: "if 5 or more Charged: > Lose 3 Charged > Barrier self … > Gain Revive Once" must not re-check Charged after losing 3)
  const merged = [];
  for (const st of steps) {
    const prev = merged[merged.length - 1];
    if (prev && group.get(st) && group.get(st) === group.get(prev) && st.when === prev.when && !st.follow && !prev.follow && JSON.stringify(st.ev || null) === JSON.stringify(prev.ev || null) && JSON.stringify(st.cond) === JSON.stringify(prev.cond)) { prev.ops = [...prev.ops, ...st.ops]; continue; }
    merged.push(st);
  }
  return { steps: merged, skipped, unread };
}

/** Parse a whole kit { basic, special, ultimate, passive } of { name, text, start, cost }. */
export function parseKit(kit, traits = []) {
  if (!kit) return null;
  const out = {}; let read = 0, total = 0;
  for (const k of ['basic', 'special', 'ultimate', 'passive']) {
    const a = kit[k]; if (!a) continue;
    const p = parseAbility(a.text, traits, k);
    out[k] = { name: a.name, start: a.start ?? (k === 'basic' ? 0 : 2), cost: a.cost ?? (k === 'basic' ? 0 : k === 'special' ? 3 : 5),
      unavoidable: p.steps.some(s => s.ops.some(o => o.op === 'flag' && o.unavoidable)), ...p };
    read += p.steps.length; total += p.steps.length + p.unread.length;
  }
  out.coverage = total ? read / total : 0;
  return out;
}
