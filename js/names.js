// Team names for drafted lineups: the team trait all five share (A-Force, Wakandan…),
// or, for a mix, a fun name from what they have in common (origin, region, side, roles).
// broad traits (side, origin, region, role…) never name a team on their own
const BROAD = new Set(['hero', 'villain', 'global', 'cosmic', 'city', 'bio', 'mutant', 'mystic', 'skill', 'tech', 'blaster', 'brawler', 'controller', 'protector', 'support', 'legendary', 'mythic', 'minion', 'summon', 'summoned', 'clone', 'unlimited']);
// "UNCANNY X-MEN" → "Uncanny X-Men", "A-FORCE" → "A-Force", "WAVE I - AVENGER" → "Wave I - Avenger"; already mixed-case names stay as they are
const niceTrait = (t) => /[a-z]/.test(t) ? t : t.split(' ').map(w => /\./.test(w) || /^(?:I|II|III|IV|V)$/.test(w) ? w : w.split('-').map(p => p.length <= 1 ? p : p[0] + p.slice(1).toLowerCase()).join('-')).join(' ');
const shortName = (n) => n.replace(/\s*[([].*$/, '').replace(/ the .*$/i, '').trim();
const ORIGIN_ADJ = { mystic: ['Spellbound', 'Arcane', 'Hex'], tech: ['Chrome', 'Wired', 'Gearhead'], bio: ['Lab-Grown', 'Mutagenic', 'Super-Serum'], skill: ['Black-Ops', 'Street-Smart', 'Hand-to-Hand'], mutant: ['X-Gene', 'Homo Superior', 'Genetic'] };
const GROUP_NOUN = {
  'cosmic|hero': ['Star Guardians', 'Galactic Patrol', 'Cosmic Vanguard'], 'cosmic|villain': ['Galactic Menace', 'Void Syndicate', 'Star Tyrants'],
  'city|hero': ['Street Patrol', 'Rooftop Crew', 'Night Shift'], 'city|villain': ['Rogues Gallery', 'Back-Alley Syndicate', 'Crime Wave'],
  'global|hero': ['Strike Force', 'Response Team', 'World Watch'], 'global|villain': ['World Conquerors', 'Doomsday Cabal', 'Global Threat'],
  'mixed|hero': ['Justice League of Everywhere', 'Odd Squad', 'Patchwork Heroes'], 'mixed|villain': ['Legion of Trouble', 'Bad Company', 'Misfit Mob'],
  'cosmic|mixed': ['Space Odd Couple', 'Cosmic Frenemies', 'Uneasy Alliance'], 'city|mixed': ['Neighbourhood Watch (Sort Of)', 'Uneasy Truce', 'Block Party'],
  'global|mixed': ['Uneasy Alliance', 'Frenemies Inc.', 'Strange Bedfellows'], 'mixed|mixed': ['Ragtag Bunch', 'Grab Bag', 'Wildcards'],
};
const ROLE_NOUN = { brawler: 'Bruisers', blaster: 'Gunline', protector: 'Wall', support: 'Medics', controller: 'Puppeteers' };
function nameOne(ids, get, traitFreq) {
  const cs = ids.map(get).filter(Boolean); if (!cs.length) return 'Team';
  const sets = cs.map(c => new Set((c.traits || []).map(t => t.toLowerCase())));
  const show = new Map(); for (const c of cs) for (const t of c.traits || []) show.set(t.toLowerCase(), t);
  const count = new Map(); for (const S of sets) for (const t of S) count.set(t, (count.get(t) || 0) + 1);
  // the most specific (rarest in your roster) team trait that most of the five share
  const pick = (k) => [...count].filter(([t, n]) => n >= k && !BROAD.has(t)).sort((a, b) => b[1] - a[1] || (traitFreq.get(a[0]) || 0) - (traitFreq.get(b[0]) || 0))[0]?.[0];
  const outside = (t) => cs.filter((c, i) => !sets[i].has(t)).map(c => shortName(c.name));
  let h = 0; for (const ch of [...ids].sort().join()) h = (h * 31 + ch.charCodeAt(0)) | 0; h = Math.abs(h);
  const pickOf = (arr) => arr[h % arr.length];
  let t = pick(5); if (t) return niceTrait(show.get(t));
  if ((t = pick(4))) return `${niceTrait(show.get(t))} + ${outside(t)[0]}`;
  if ((t = pick(3))) return `${niceTrait(show.get(t))} Trio ft. ${outside(t).join(' & ')}`;
  // no shared team: describe the mix (origin, region, side, roles)
  const most = (opts) => { const c = opts.map(o => [o, cs.filter((x, i) => sets[i].has(o)).length]).sort((a, b) => b[1] - a[1]); return c[0][1] >= 3 ? c[0][0] : 'mixed'; };
  const origin = most(['mystic', 'tech', 'bio', 'skill', 'mutant']), region = most(['cosmic', 'city', 'global']);
  const sideN = cs.filter((x, i) => sets[i].has('hero')).length, sideT = sideN >= 4 ? 'hero' : sideN <= 1 ? 'villain' : 'mixed';
  const role = most(['brawler', 'blaster', 'protector', 'support', 'controller']);
  const noun = role !== 'mixed' && h % 3 === 0 ? ROLE_NOUN[role] : pickOf(GROUP_NOUN[`${region}|${sideT}`]);
  if (origin !== 'mixed') return `${pickOf(ORIGIN_ADJ[origin])} ${noun}`;
  const lead = cs.slice().sort((a, b) => (b.power || 0) - (a.power || 0))[0];
  return `${shortName(lead.name)}'s ${noun}`;
}
/** Names for a list of lineups (arrays of ids), made unique ("Gamma", "Gamma II"). get(id) → character; roster = all owned characters. */
export function namesFor(list, get, roster = []) {
  const traitFreq = new Map(); for (const c of roster) for (const t of new Set((c.traits || []).map(x => x.toLowerCase()))) traitFreq.set(t, (traitFreq.get(t) || 0) + 1);
  const seen = new Map();
  return list.map(ids => { const n = nameOne(ids, get, traitFreq), k = (seen.get(n) || 0) + 1; seen.set(n, k); return k === 1 ? n : `${n} ${['', '', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][k] || k}`; });
}
