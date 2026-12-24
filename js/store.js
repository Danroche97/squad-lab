import { SEED_TEAMS, seedCharacters, slug, DEFAULT_CAPS, DEFAULT_COSTS } from './data.js';
import { DEFAULT_WEIGHTS, num } from './model.js';
import { DEFAULT_TRAIT_RULES } from './traits.js';

const KEY = 'msf-optimizer:v1';

export function blankChar(name, traits = []) {
  return { id: slug(name), name, traits, owned: false, level: 1, gear: 1, yellow: 0, red: 0,
    abilities: { basic: 1, special: 1, ultimate: 0, passive: 0 }, iso: 0, power: 0 };
}

// From developer.marvelstrikeforce.com (OAuth AccessTokenSPA section).
export const API_DEFAULTS = {
  base: 'https://api.marvelstrikeforce.com',
  authUrl: 'https://hydra-public.prod.m3.scopelypv.com/oauth2/auth',
  tokenUrl: 'https://hydra-public.prod.m3.scopelypv.com/oauth2/token',
  scope: 'm3p.f.pr.pro m3p.f.pr.ros',
};

export function freshState() {
  return {
    version: 1,
    chars: seedCharacters().map(c => ({ ...blankChar(c.name, c.traits) })),
    teams: structuredClone(SEED_TEAMS).map(t => ({ ...t, synergy: 0.3, tier: 1 })),
    weights: { ...DEFAULT_WEIGHTS },
    calibration: null,
    caps: { ...DEFAULT_CAPS },
    costs: structuredClone(DEFAULT_COSTS),
    battles: [],
    knownTraits: [],
    traitRules: structuredClone(DEFAULT_TRAIT_RULES),
    learned: {},
    api: { ...API_DEFAULTS, clientId: '', apiKey: '', token: '', refresh: '', expires: 0 },
    lineupSize: 8,
  };
}

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) { const f = freshState(); mergeConnect(f.api); return f; }
    const s = JSON.parse(raw);
    const f = freshState();
    if (!Array.isArray(s.traitRules)) s.traitRules = f.traitRules; // older saves
    const api = mergeConnect({ ...f.api, ...(s.api || {}) });
    delete api.redirect; // the redirect is no longer a setting
    // older saves had blank sign-in addresses and a guessed scope list: use the documented ones
    for (const k of ['base', 'authUrl', 'tokenUrl']) if (!api[k]) api[k] = API_DEFAULTS[k];
    if (!api.scope || api.scope === 'm3p.f.pr.ros m3p.f.pr.pro openid offline') api.scope = API_DEFAULTS.scope;
    return { ...f, ...s, api, caps: { ...f.caps, ...(s.caps || {}) }, costs: { ...f.costs, ...(s.costs || {}) } };
  } catch { return freshState(); }
}

// Connect-account settings are also kept under their own key, so a backup restore,
// "Reset everything" or a failed save of the big state never loses them.
const CONNECT_KEY = 'squad-lab:connect';
export function saveConnect(api) { try { localStorage.setItem(CONNECT_KEY, JSON.stringify(api)); } catch { /* ignore */ } }
export function loadConnect() { try { return JSON.parse(localStorage.getItem(CONNECT_KEY)) || {}; } catch { return {}; } }
// Fill blanks in api from the separately saved copy.
export function mergeConnect(api) { const c = loadConnect(); for (const k in c) if (c[k] && !api[k]) api[k] = c[k]; return api; }

export function save(state) { saveConnect(state.api); localStorage.setItem(KEY, JSON.stringify(state)); }

export function ensureChar(state, name, traits = []) {
  const id = slug(name);
  let c = state.chars.find(x => x.id === id);
  if (!c) { c = blankChar(name, traits); state.chars.push(c); state.chars.sort((a, b) => a.name.localeCompare(b.name)); }
  for (const t of traits) if (!c.traits.includes(t)) c.traits.push(t);
  return c;
}

// Apply team membership as traits (keeps roster in sync when teams are edited)
export function syncTeamTraits(state) {
  for (const t of state.teams) for (const n of [...(t.core || []), ...(t.alts || [])]) ensureChar(state, n, [t.name]);
}

/* ---------------- CSV ----------------
 * name,level,gear,yellow,red,basic,special,ultimate,passive,iso,power[,traits]
 * traits separated by "|" e.g.  Hero|Cosmic|Guardian
 */
export const CSV_HEADER = 'name,level,gear,yellow,red,basic,special,ultimate,passive,iso,power,traits';

export function toCSV(state) {
  const rows = state.chars.filter(c => c.owned).map(c => [
    q(c.name), c.level, c.gear, c.yellow, c.red, c.abilities.basic, c.abilities.special,
    c.abilities.ultimate, c.abilities.passive, c.iso, Math.round(c.power || 0), q((c.traits || []).join('|')),
  ].join(','));
  return [CSV_HEADER, ...rows].join('\n');
}
const q = s => (/[",\n]/.test(s) ? '"' + String(s).replace(/"/g, '""') + '"' : s);

export function parseCSV(text) {
  const lines = []; let row = [], cur = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') inQ = false; else cur += ch; }
    else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); lines.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); lines.push(row); }
  const rows = lines.filter(r => r.some(v => v.trim()));
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export function importCSV(state, text) {
  const recs = parseCSV(text);
  let n = 0;
  for (const r of recs) {
    if (!r.name) continue;
    const traits = r.traits ? r.traits.split('|').map(s => s.trim()).filter(Boolean) : [];
    const c = ensureChar(state, r.name, traits);
    Object.assign(c, {
      owned: true, level: num(r.level) || 1, gear: num(r.gear) || 1, yellow: num(r.yellow), red: num(r.red),
      abilities: { basic: num(r.basic), special: num(r.special), ultimate: num(r.ultimate), passive: num(r.passive) },
      iso: num(r.iso), power: num(r.power),
    });
    n++;
  }
  return n;
}

/* ---------------- Official-API / third-party roster JSON ----------------
 * Field names differ between API versions and export tools, so this walks the
 * JSON, finds arrays of character-like objects and maps common aliases.
 */
const ALIASES = {
  name: ['name', 'characterName', 'displayName', 'title'],
  id: ['id', 'characterId', 'character_id', 'unitId'],
  level: ['level', 'lvl', 'characterLevel'],
  gear: ['gearTier', 'gear_tier', 'gear', 'tier', 'gearLevel'],
  yellow: ['activeYellow', 'yellow', 'stars', 'yellowStars', 'star'],
  red: ['activeRed', 'red', 'redStars', 'redStar'],
  power: ['power', 'tcp', 'characterPower'],
  basic: ['basic', 'basicLevel'], special: ['special', 'specialLevel'],
  ultimate: ['ultimate', 'ultimateLevel'], passive: ['passive', 'passiveLevel'],
  iso: ['iso8', 'iso', 'isoLevel'],
  traits: ['traits', 'traitList', 'tags'],
  role: ['role', 'roleId', 'class'],
};
// some APIs nest a number in an object, e.g. gear: { tier: 17, slots: [...] }
const unwrap = (v, ...keys) => { if (v && typeof v === 'object') for (const k of keys) if (v[k] !== undefined) return v[k]; return v; };
const pickKey = (o, k) => { for (const a of ALIASES[k]) if (o[a] !== undefined) return o[a]; };

function isoScore(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return v;
  // e.g. { active: 'fortifier', matrix: 'green', ..., level/tier/class steps }
  if (typeof v === 'object') {
    const tier = num(v.matrixTier ?? v.tier ?? v.level ?? v.classLevel ?? 0);
    const cls = num(v.class ?? v.classTier ?? 0);
    return tier + cls;
  }
  return num(v);
}

function looksLikeChar(o) {
  return o && typeof o === 'object' && !Array.isArray(o) &&
    (pickKey(o, 'name') !== undefined || pickKey(o, 'id') !== undefined) &&
    (pickKey(o, 'level') !== undefined || pickKey(o, 'power') !== undefined || pickKey(o, 'gear') !== undefined);
}

export function findCharArrays(json, depth = 0, out = []) {
  if (depth > 6 || !json || typeof json !== 'object') return out;
  if (Array.isArray(json)) {
    if (json.length && json.filter(looksLikeChar).length >= json.length * 0.6) out.push(json);
    else json.forEach(v => findCharArrays(v, depth + 1, out));
  } else Object.values(json).forEach(v => findCharArrays(v, depth + 1, out));
  return out;
}

export function prettyName(idOrName) {
  const s = String(idOrName);
  if (/\s/.test(s)) return s;
  return s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
}

export function importRosterJSON(state, json, nameLookup = {}) {
  if (json && json.version && Array.isArray(json.chars) && Array.isArray(json.teams)) {
    // full app backup
    const api = { ...state.api };
    Object.assign(state, { ...freshState(), ...json });
    for (const k in api) if (api[k] && !state.api[k]) state.api[k] = api[k];
    return { kind: 'backup', n: json.chars.length };
  }
  if (json && json.squadLabConnect && typeof json.squadLabConnect === 'object') {
    for (const [k, v] of Object.entries(json.squadLabConnect)) if (typeof v === 'string' && k in state.api) state.api[k] = v;
    return { kind: 'connect', n: 1 };
  }
  const arrays = findCharArrays(json);
  if (!arrays.length) return { kind: 'unknown', n: 0 };
  const arr = arrays.sort((a, b) => b.length - a.length)[0];
  // match against known characters by slug of id or name
  const known = new Map(state.chars.map(c => [c.id, c]));
  let n = 0;
  for (const o of arr) {
    const rawId = pickKey(o, 'id');
    let name = pickKey(o, 'name');
    if (name && typeof name === 'object') name = name.en || Object.values(name)[0];
    if (!name && rawId) name = nameLookup[rawId] || prettyName(rawId);
    if (!name) continue;
    const c = known.get(slug(name)) || known.get(slug(rawId || '')) || ensureChar(state, name);
    const ab = o.abilities || o.abilityLevels || o;
    const traits = pickKey(o, 'traits');
    if (Array.isArray(traits)) for (const t of traits) {
      const tn = typeof t === 'string' ? t : (t.name || t.id);
      if (tn && !c.traits.includes(tn)) c.traits.push(prettyName(tn));
    }
    if (typeof o.portrait === 'string' && /^https:\/\//.test(o.portrait)) c.portrait = o.portrait;
    if (o.kit && typeof o.kit === 'object') c.kit = o.kit;
    if (o.empKit && typeof o.empKit === 'object') c.empKit = o.empKit;
    if (o.max && typeof o.max === 'object' && o.max.stats) c.max = o.max; // the game's numbers for this character fully upgraded
    if (o.stats && typeof o.stats === 'object' && o.stats.health > 0 && o.stats.damage > 0) c.stats = { ...o.stats };
    if (o.isoClass && typeof o.isoClass === 'object' && o.isoClass.cls) c.isoClass = { cls: o.isoClass.cls, tier: o.isoClass.tier, lvl: o.isoClass.lvl };
    const role = pickKey(o, 'role');
    if (typeof role === 'string') { const R = ['Brawler', 'Blaster', 'Protector', 'Support', 'Controller'].find(x => x.toLowerCase() === role.toLowerCase()); if (R) c.role = R; }
    const lvl = num(pickKey(o, 'level'));
    Object.assign(c, {
      owned: lvl > 0 || num(pickKey(o, 'power')) > 0,
      level: lvl || c.level,
      gear: num(unwrap(pickKey(o, 'gear'), 'tier')) || c.gear,
      yellow: num(unwrap(pickKey(o, 'yellow'), 'yellow', 'active')) || c.yellow,
      red: num(unwrap(pickKey(o, 'red'), 'red', 'active')) || c.red,
      power: num(pickKey(o, 'power')) || c.power,
      abilities: {
        basic: num(pickKey(ab, 'basic')) || c.abilities.basic,
        special: num(pickKey(ab, 'special')) || c.abilities.special,
        ultimate: num(pickKey(ab, 'ultimate')) || c.abilities.ultimate,
        passive: num(pickKey(ab, 'passive')) || c.abilities.passive,
      },
      iso: isoScore(pickKey(o, 'iso')) || c.iso,
    });
    n++;
  }
  return { kind: 'roster', n };
}

// Deterministic fake roster so the app can be tried before entering data.
export function demoRoster(state) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const c of state.chars) {
    if (rnd() < 0.15) { c.owned = false; continue; }
    const tierBias = rnd();
    const gear = Math.max(5, Math.min(20, Math.round(8 + tierBias * 12 + (rnd() - 0.5) * 3)));
    const level = Math.min(100, Math.max(30, Math.round(gear * 4.6 + rnd() * 10)));
    const yellow = Math.min(7, Math.max(2, Math.round(2 + tierBias * 5)));
    const red = Math.min(yellow, Math.round(tierBias * 7 * rnd()));
    const abl = () => Math.min(8, Math.max(1, Math.round(2 + tierBias * 6 * (0.6 + rnd() * 0.4))));
    c.role = ['Brawler', 'Blaster', 'Protector', 'Support', 'Controller'][Math.floor(rnd() * 5)];
    Object.assign(c, { owned: true, level, gear, yellow, red, iso: Math.round(tierBias * 12 * rnd()),
      abilities: { basic: abl(), special: abl(), ultimate: Math.min(7, abl()), passive: Math.min(5, abl()) } });
    // pretend in-game power follows a formula we don't know + noise, for ~half the roster
    const truth = 1200 * level + 2200 * gear + 1100 * gear * gear + 5000 * yellow + 11000 * red +
      2800 * (c.abilities.basic + c.abilities.special + c.abilities.ultimate + c.abilities.passive) + 4500 * c.iso;
    c.power = rnd() < 0.6 ? Math.round(truth * (0.97 + rnd() * 0.06)) : 0;
  }
}
