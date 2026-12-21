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
// api.redirect: the redirect exactly as registered with Scopely (servers often compare it
// character for character, including capital letters), else the computed address.
export function redirectUri(api) { return (api && api.redirect && api.redirect.trim()) || new URL('callback.html', appBase()).href; }

export async function startLogin(api) {
  if (!api.authUrl || !api.clientId) throw new Error('Set the OAuth authorize URL and client id in Settings first.');
  const r = redirectUri(api);
  if (!r.toLowerCase().startsWith(appBase().toLowerCase()))
    throw new Error('Registered redirect must be this app\'s callback page, e.g. ' + new URL('callback.html', appBase()).href + '. It is set to ' + r + ', which would leave the app.');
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
  if (!res.ok) throw new Error(path + ' → HTTP ' + res.status);
  return res.json();
}

// Follow simple paging (?page=N) while the server reports more pages.
async function getAll(api, path) {
  const first = await get(api, path);
  if (Array.isArray(first) || !Array.isArray(first.data)) return first;
  const out = [...first.data], m = first.meta || {};
  const total = m.totalPages || m.pages || m.lastPage;
  for (let p = 2; total && p <= Math.min(total, 30); p++) {
    const j = await get(api, path + (path.includes('?') ? '&' : '?') + 'page=' + p);
    out.push(...(j.data || []));
  }
  return { ...first, data: out };
}

// Returns { roster, nameLookup } ready for importRosterJSON.
export async function fetchRoster(api) {
  if (!api.token) throw new Error('Not connected. Log in or paste an access token in Settings.');
  const roster = await getAll(api, api.rosterPath || '/player/v1/roster');
  // Optional: character catalogue for display names + traits. Ignore failures.
  let nameLookup = {};
  try {
    const cat = await getAll(api, api.charactersPath || '/game/v1/characters?traitFormat=object');
    const list = Array.isArray(cat) ? cat : (cat.data || []);
    const label = (v, id) => typeof v === 'string' ? v : v?.en || v?.name || (v && Object.values(v).find(x => typeof x === 'string')) || id;
    for (const ch of list) if (ch.id) nameLookup[ch.id] = label(ch.name, ch.id);
    // merge traits from the catalogue into roster entries (as display names when given)
    const traitsById = Object.fromEntries(list.filter(ch => ch.id).map(ch =>
      [ch.id, (ch.traits || []).map(t => typeof t === 'string' ? t : label(t.name, t.id))]));
    const arr = Array.isArray(roster) ? roster : (roster.data || []);
    for (const r of arr) if (r.id && traitsById[r.id] && !r.traits) r.traits = traitsById[r.id];
  } catch { /* catalogue is optional */ }
  return { roster, nameLookup };
}
