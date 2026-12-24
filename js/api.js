// Official MSF API connector (experimental).
//
// Scopely runs a public MSF API for third-party tools. To use it you register a
// developer app (see README → "Connecting your account"), which gives you an
// API key and OAuth client id, and you set this page's URL as the redirect URI.
// Every URL below is editable in Settings because the exact endpoints may
// change; if anything fails, export your roster another way and use Import.

const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// The login returns to callback.html (registered with Scopely as the redirect),
// which hands the code back to the app. A fixed file is used because the app
// itself can be opened as /squad-lab/ or /squad-lab/index.html, and OAuth needs
// an exact match.
const appBase = () => new URL('./', location.href).href;
// Always this app's own callback page (register it with Scopely in lowercase).
export function redirectUri() { return new URL('callback.html', appBase()).href; }

export async function startLogin(api) {
  if (!api.authUrl || !api.clientId) throw new Error('Set the OAuth authorize URL and client id in Settings first.');
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
  const st = b64url(crypto.getRandomValues(new Uint8Array(16)));
  localStorage.setItem('msf-pkce', JSON.stringify({ verifier, st, at: Date.now() }));
  const u = new URL(api.authUrl);
  u.search = new URLSearchParams({
    response_type: 'code', client_id: api.clientId, redirect_uri: redirectUri(api),
    scope: api.scope, state: st, code_challenge: challenge, code_challenge_method: 'S256',
  });
  location.assign(u.toString());
}

// Call on page load; returns a token if we just came back from the login page.
export async function finishLogin(api) {
  const p = new URLSearchParams(location.search);
  const code = p.get('code');
  if (!code && p.get('error')) {
    history.replaceState(null, '', appBase() + location.hash);
    throw new Error('Scopely refused the login: ' + (p.get('error_description') || p.get('error')));
  }
  if (!code) return null;
  const saved = JSON.parse(localStorage.getItem('msf-pkce') || '{}');
  localStorage.removeItem('msf-pkce'); // one-time use
  history.replaceState(null, '', appBase() + location.hash);
  if (!saved.verifier || saved.st !== p.get('state')) throw new Error('Login state mismatch, try again.');
  const res = await fetch(api.tokenUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(api), client_id: api.clientId, code_verifier: saved.verifier }),
  });
  if (!res.ok) throw new Error('Token exchange failed (' + res.status + '): ' + (await res.text()).slice(0, 200));
  return tokenFields(await res.json());
}

// { token, refresh, expires } from a token response.
const tokenFields = (j) => ({ token: j.access_token, refresh: j.refresh_token || '', expires: j.expires_in ? Date.now() + j.expires_in * 1000 : 0 });

// Swap a refresh token (only issued if the 'offline' scope is granted) for a new access token.
async function refresh(api) {
  const res = await fetch(api.tokenUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: api.refresh, client_id: api.clientId }),
  });
  if (!res.ok) return false;
  Object.assign(api, tokenFields(await res.json()));
  return true;
}

async function get(api, path, retried) {
  if (!retried && api.refresh && api.expires && Date.now() > api.expires - 60e3) await refresh(api);
  const res = await fetch(api.base.replace(/\/$/, '') + path, {
    headers: { Authorization: 'Bearer ' + api.token, 'x-api-key': api.apiKey, Accept: 'application/json' },
  });
  if (res.status === 401 && !retried && api.refresh && await refresh(api)) return get(api, path, true);
  if (res.status === 401) throw new Error('Login expired. Tap Log in again.');
  if (res.status === 403) throw new Error(path + ' was refused (403). Check the API key, and that the m3p.f.pr.ros scope was granted.');
  if (res.status === 472) throw Object.assign(new Error('response too large'), { tooLarge: true });
  if (!res.ok) throw new Error(path + ' → HTTP ' + res.status);
  return res.json();
}

// Fetch every page of a paged list. Starts at `per` results a page and halves the
// page size whenever Scopely answers 472 (RESPONSE_TOO_LARGE).
async function getAll(api, path, per = 100) {
  const sep = path.includes('?') ? '&' : '?';
  for (; per >= 1; per = per > 1 ? Math.floor(per / 2) : 0) {
    try {
      const out = []; let first = null;
      for (let page = 1; page <= 200; page++) {
        const j = await get(api, `${path}${sep}perPage=${per}&page=${page}`);
        first ??= j;
        const rows = Array.isArray(j) ? j : (j.data || []);
        out.push(...rows);
        const m = j.meta || {};
        const total = m.perTotal ?? null;
        if (rows.length < per || (total != null && out.length >= total)) break;
      }
      return { ...(Array.isArray(first) ? {} : first), data: out };
    } catch (e) { if (!e.tooLarge) throw e; }
  }
  throw new Error('Scopely says the roster is too large to send, even in small pages.');
}

// Matrix tier + active class level, on the app's 0–15 ISO scale.
const MATRIX = { green: 0, blue: 5, purple: 10 };
export function isoFromApi(v) {
  if (!v || typeof v !== 'object') return 0;
  const lvl = v.active ? Number(v[v.active]) || 0 : 0;
  return Math.min(15, (MATRIX[v.matrix] ?? 0) + Math.min(5, lvl));
}
// The active ISO-8 class and its level within the matrix tier: { cls: 'striker', tier: 0 green / 1 blue / 2 purple, lvl: 1-5 }
const CLASSES = ['striker', 'skirmisher', 'raider', 'healer', 'fortifier'];
export function isoClassFromApi(v) {
  if (!v || typeof v !== 'object' || !CLASSES.includes(String(v.active || '').toLowerCase())) return null;
  const cls = String(v.active).toLowerCase(), lvl = Math.min(5, Number(v[v.active]) || 0);
  return lvl > 0 ? { cls, tier: MATRIX[v.matrix] != null ? MATRIX[v.matrix] / 5 : 0, lvl } : null;
}
const ROLES = ['Brawler', 'Blaster', 'Protector', 'Support', 'Controller'];

// Turn /player/v1/roster?charInfo=full (schema CharacterInstance, see
// developer.marvelstrikeforce.com/beta/msf-api.json) into the app's plain fields.
// urls=part shortens links: the first character stands for a prefix in meta.urlBases.
export function expandUrl(u, bases = {}) {
  if (typeof u !== 'string' || !u) return '';
  const full = bases[u[0]] ? bases[u[0]] + u.slice(1) : u;
  return /^https:\/\//.test(full) ? full : '';
}

// Combat stats as the game uses them (after gear, stars, ISO-8 and Stark Tech; before passives and buffs).
// The API sends an object, or a CSV string in this order.
const STAT_KEYS = ['health', 'damage', 'armor', 'focus', 'resist', 'critDamageBonus', 'critChance', 'speed', 'dodgeChance', 'blockChance', 'blockAmount', 'accuracy', 'damageReduction', 'extraHeal'];
export function parseStats(v) {
  let o = null;
  if (typeof v === 'string') { const a = v.split(','); o = {}; STAT_KEYS.forEach((k, i) => { o[k] = Number(a[i]) || 0; }); }
  else if (v && typeof v === 'object') { o = {}; for (const k of STAT_KEYS) o[k] = Number(v[k]) || 0; }
  return o && o.health > 0 && o.damage > 0 ? o : null;
}

export function mapOfficialRoster(json, nameLookup = {}, traitLookup = {}, portraitLookup = {}) {
  const list = Array.isArray(json) ? json : (json?.data || []);
  const bases = json?.meta?.urlBases || {};
  return list.filter(o => o && o.id && !o.mission).map(o => {
    const info = o.info || {};
    const tname = t => typeof t === 'string' ? (traitLookup[t] || t) : (t?.name || t?.id);
    const traits = (info.traits || traitLookup[o.id] || []).map(tname).filter(Boolean);
    const out = {
      id: o.id, name: info.name || nameLookup[o.id] || o.id, traits,
      owned: o.level != null, level: o.level, gearTier: o.gearTier,
      activeYellow: o.activeYellow, activeRed: Math.min(7, o.activeRed ?? 0), // 8+ are diamonds
      basic: o.basic, special: o.special, ultimate: o.ultimate, passive: o.passive,
      power: o.power, iso8: isoFromApi(o.iso8), isoClass: isoClassFromApi(o.iso8), stats: parseStats(o.stats),
      portrait: expandUrl(info.portrait, bases) || portraitLookup[o.id] || '',
    };
    const role = traits.find(t => ROLES.includes(t)); if (role) out.role = role;
    return out;
  });
}

// One character's kit at its current ability levels: { basic: { name, text, start, cost }, ... }.
export function kitAt(kit, c) {
  if (!kit) return null;
  const out = {};
  for (const k of ['basic', 'special', 'ultimate', 'passive']) {
    const a = kit[k]; if (!a || !a.levels) continue;
    const lv = Object.keys(a.levels).map(Number).filter(x => x > 0).sort((x, y) => x - y);
    if (!lv.length) continue;
    const want = Math.max(1, Number(c[k]) || 1);
    const at = a.levels[lv.filter(x => x <= want).pop() ?? lv[0]];
    out[k] = { name: a.name || k, text: at.description || '', start: at.startEnergy, cost: at.costEnergy };
  }
  return Object.keys(out).length ? out : null;
}

// Returns { roster } ready for importRosterJSON.
export async function fetchRoster(api) {
  if (!api.token) throw new Error('Not connected. Tap Log in first (or paste an access token).');
  let raw;
  try { raw = await getAll(api, api.rosterPath || '/player/v1/roster?charInfo=full&lang=en&urls=part'); }
  catch (e) { // still too big with names and traits: get bare stats, names come from the catalogue below
    if (!/too large/.test(e.message)) throw e;
    raw = await getAll(api, '/player/v1/roster?charInfo=none&urls=none&statsFormat=csv');
  }
  let roster = mapOfficialRoster(raw);
  // If names/traits weren't included, fetch the character catalogue once.
  if (roster.length && roster.every(c => c.name === c.id && !c.traits.length)) {
    try {
      const cat = await getAll(api, '/game/v1/characters?charInfo=full&lang=en&status=playable&urls=part');
      const names = {}, traits = {}, pics = {}, cb = cat.meta?.urlBases || {};
      for (const ch of cat.data || []) { names[ch.id] = ch.name || ch.id; traits[ch.id] = (ch.traits || []).map(t => t.name || t.id || t); pics[ch.id] = expandUrl(ch.portrait, cb); }
      roster = mapOfficialRoster(raw, names, traits, pics);
    } catch { /* names will fall back to ids */ }
  }
  // locked characters have no level; only owned ones go into the roster
  const mine = roster.filter(c => c.owned);
  // ability kits (move text + energy) at each character's current ability levels
  let kitNote = '', byId = new Map();
  try {
    const cat = await getAll(api, '/game/v1/characters?abilityKits=full&traitFormat=id&itemFormat=id&lang=en&urls=none&status=playable', 25);
    byId = new Map((cat.data || []).map(ch => [ch.id, ch]));
    let n = 0;
    for (const c of mine) { const ch = byId.get(c.id); const k = kitAt(ch?.abilityKit, c); if (k) { c.kit = k; n++; } const ek = kitAt(ch?.empoweredAbilityKit, c); if (ek && Object.values(ek).some(a => a.text.trim())) c.empKit = ek; /* Empowered Thanos: his other kit, at his ability levels */ }
    kitNote = `${n} move sets`;
  } catch (e) { kitNote = 'moves not loaded (' + e.message + ')'; }
  // "everyone maxed": the game's own numbers for each owned character at max level, gear and abilities, 7 yellow + 7 red stars,
  // and max ISO-8 in the class it already uses (none set: no ISO-8). One pass over the catalogue per ISO class in use.
  try {
    const mineById = new Map(mine.map(c => [c.id, c])), byCls = new Map();
    for (const c of mine) { const k = c.isoClass?.cls || ''; if (!byCls.has(k)) byCls.set(k, new Set()); byCls.get(k).add(c.id); }
    let n = 0;
    for (const [cls, ids] of byCls) {
      const res = await getAll(api, `/game/v1/characterInstances?charYellow=7&charRed=7&statsFormat=csv&itemFormat=id&traitFormat=id&charStatus=playable&lang=en&urls=none${cls ? `&charIso8=${cls},max` : ''}`, 100);
      for (const o of res.data || []) {
        const c = mineById.get(o.id), st = parseStats(o.stats); if (!c || !ids.has(o.id) || o.mission || !st) continue;
        const lv = { basic: o.basic, special: o.special, ultimate: o.ultimate, passive: o.passive };
        c.max = { stats: st, power: o.power, level: o.level, gearTier: o.gearTier, activeYellow: o.activeYellow ?? 7, activeRed: Math.min(7, o.activeRed ?? 7), ...lv, iso8: isoFromApi(o.iso8), isoClass: isoClassFromApi(o.iso8) };
        const ch = byId.get(o.id), k = kitAt(ch?.abilityKit, lv), ek = kitAt(ch?.empoweredAbilityKit, lv);
        if (k) c.max.kit = k; if (ek && Object.values(ek).some(a => a.text.trim())) c.max.empKit = ek;
        n++;
      }
    }
    kitNote += n ? ` · ${n} maxed` : ' · maxed stats not loaded (no data)';
  } catch (e) { kitNote += ` · maxed stats not loaded (${e.message})`; }
  // summons (Doombots, Ultron's bots…) and other non-playable forms (Empowered Thanos…): names, traits and move sets at max level
  const extras = []; let extraErr = '';
  for (const status of ['summon', 'unplayable', 'other', 'war', 'operator', 'nue', 'model']) {
    try {
      const cat = await getAll(api, `/game/v1/characters?abilityKits=full&charInfo=full&itemFormat=id&lang=en&urls=none&status=${status}`, 25);
      for (const ch of cat.data || []) { const kit = kitAt(ch.abilityKit, { basic: 7, special: 7, ultimate: 7, passive: 7 }); if (kit && Object.values(kit).some(a => a.text.trim()) && !extras.some(x => x.id === ch.id)) extras.push({ id: ch.id, name: ch.name || ch.id, status, traits: (ch.traits || []).map(t => t.name || t.id || t).filter(x => typeof x === 'string'), kit }); }
    } catch (e) { extraErr = e.message; }
  }
  extras.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  if (extras.length) kitNote += ` · ${extras.length} summons/forms`; else if (extraErr) kitNote += ` · summons not loaded (${extraErr})`;
  return { roster: { data: mine }, nameLookup: {}, kitNote, extras };
}
