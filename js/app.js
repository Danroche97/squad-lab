import { load, save, freshState, ensureChar, syncTeamTraits, importCSV, importRosterJSON, toCSV, demoRoster, CSV_HEADER } from './store.js';
import { rankTeams, bestLineup, recommendUpgrades, upgradeOptions, calibrate, fitSynergy, strength, estimatePower,
  evaluateTeam, allTeams, FEATURES, FEATURE_LABELS, DEFAULT_WEIGHTS, UPGRADE_LABELS, num } from './model.js';
import { DEFAULT_CAPS, DEFAULT_COSTS, BASE_TRAITS, slug } from './data.js';
import { namesFor } from './names.js';
import { startLogin, finishLogin, fetchRoster, redirectUri } from './api.js';
import { ROLES, fight, rng32, synergyTable, setKnownTraits, setExtras, fitStats } from './sim.js';
import { parseKit, parseAbility } from './kits.js';
import { scanScreenshot } from './ocr.js';
import { expandTraits, findTraitIssues, renameTrait, dropTrait } from './traits.js';

let state = load();
let tab = localStorage.getItem('msf-optimizer:tab') || 'sim';
if (tab === 'teams' || tab === 'lineup') tab = 'sim'; // those tabs were removed
let rosterQuery = '', rosterFilter = 'owned';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => { n = num(n); const a = Math.abs(n); return a >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (n / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'k' : n.toFixed(0); };
const owned = () => state.chars.filter(c => c.owned);
const APP_VERSION = 134; // bump with sw.js VERSION
const persist = () => save(state);

function toast(msg, undo) { // undo: optional function behind an "Undo" button
  const t = $('#toast'); t.textContent = msg;
  if (undo) { const b = document.createElement('button'); b.className = 'btn'; b.style.marginLeft = '10px'; b.textContent = 'Undo'; b.onclick = () => { t.hidden = true; undo(); }; t.appendChild(b); }
  t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), undo ? 6000 : 2600);
}

/* --------- keep the tab bar on the bottom of the screen (iOS) ---------
   iOS Safari, above all in a home-screen app, can leave its layout viewport out of line with what's on screen
   after the keyboard closes or the app comes back from the background; anything fixed to the bottom then hangs
   partway up the screen. Measure where the bar really is and move it back to the bottom of what's visible. */
function fixBottomBar() {
  const vv = window.visualViewport, nav = document.querySelector('.tabs'), root = document.documentElement; if (!vv || !nav) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && document.activeElement.type !== 'checkbox';
  document.body.classList.toggle('kb-open', typing && vv.height < root.clientHeight - 120);
  root.style.setProperty('--vv-fix', '0px');
  const off = Math.round(vv.offsetTop + vv.height - nav.getBoundingClientRect().bottom); // 0 when everything lines up
  if (Math.abs(off) > 1 && vv.scale <= 1.01) root.style.setProperty('--vv-fix', off + 'px');
}
let fixQueued = 0;
const queueFix = () => { cancelAnimationFrame(fixQueued); fixQueued = requestAnimationFrame(fixBottomBar); };
window.visualViewport?.addEventListener('resize', queueFix);
window.visualViewport?.addEventListener('scroll', queueFix);
for (const ev of ['scroll', 'orientationchange', 'pageshow', 'resize']) window.addEventListener(ev, queueFix, { passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { queueFix(); setTimeout(queueFix, 350); } });
document.addEventListener('focusin', () => setTimeout(queueFix, 300));
// after the keyboard closes, nudge the page so iOS lines the viewport back up, then re-check once it has settled
document.addEventListener('focusout', () => setTimeout(() => { if (!/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) window.scrollTo(window.scrollX, window.scrollY); queueFix(); setTimeout(queueFix, 400); }, 50));

/* ------------------------------ navigation ------------------------------ */
const TITLES = { teams: 'Team rankings', lineup: 'Set teams', sim: 'Draft', maxed: 'Maxed draft', upgrades: 'Upgrades', roster: 'Roster', more: 'More' };
function go(t) { tab = t; localStorage.setItem('msf-optimizer:tab', t); render(); window.scrollTo(0, 0); }
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => go(b.dataset.tab)));

function render() {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('#title').textContent = TITLES[tab];
  const o = owned();
  $('#subtitle').textContent = o.length ? `${o.length} characters` : '';
  const v = $('#view');
  try { v.innerHTML = ({ teams: viewTeams, lineup: viewLineup, sim: viewSim, maxed: viewMaxed, upgrades: viewUpgrades, roster: viewRoster, more: viewMore }[tab] || viewSim)(); }
  catch (e) { // never leave a tab blank: show what broke so it can be reported
    console.error(e); lastViewError = `${TITLES[tab]} tab (v${APP_VERSION}): ${e && e.message}\n${(e && e.stack || '').split('\n').slice(0, 6).join('\n')}`;
    v.innerHTML = `<div class="card"><h2>This tab hit an error</h2><p class="small muted">Copy the details and paste them to get it fixed.</p>
      <pre class="small" style="white-space:pre-wrap;overflow:auto;max-height:40vh">${esc(lastViewError)}</pre>
      <div class="btns"><button class="btn primary" data-act="copyViewError">Copy error details</button>${tab === 'sim' ? '<button class="btn" data-act="clearDraftData">Clear saved draft data</button>' : ''}</div></div>`;
  }
  bind(v);
}

// Event delegation via data-act attributes
const ACTIONS = {};
let lastViewError = '';
ACTIONS.goUpgrades = () => go('upgrades');
ACTIONS.copyViewError = () => navigator.clipboard?.writeText(lastViewError).then(() => toast('Copied'), () => toast('Copy failed'));
ACTIONS.clearDraftData = () => { if (!confirm('Clear all saved draft and simulation results? Your roster and draft filters are kept.')) return; try { simWorker?.terminate(); } catch { /* */ } simWorker = null; draftRunning = false; simRunning = false; simStore = {}; simSaveNow(); render(); };
function bind(root) {
  root.querySelectorAll('[data-act]').forEach(el => {
    const ev = el.dataset.on || (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' ? 'change' : 'click');
    el.addEventListener(ev, (e) => ACTIONS[el.dataset.act]?.(el, e));
  });
}

function emptyState() {
  return `<div class="card empty">
    <h2>No roster yet</h2>
    <p>Add your characters to see which teams are strongest and where to spend resources.</p>
    <div class="btns" style="justify-content:center">
      <button class="btn primary" data-act="goto" data-to="more">Import / connect</button>
      <button class="btn" data-act="goto" data-to="roster">Enter manually</button>
      <button class="btn" data-act="demo">Try a demo roster</button>
    </div></div>`;
}
ACTIONS.goto = (el) => go(el.dataset.to);
ACTIONS.demo = () => { demoRoster(state); persist(); simRosterChanged(); toast('Demo roster loaded. Reset it under More.'); render(); };

/* ------------------------------ Teams ------------------------------ */
function teamCard(r, i, top) {
  const pct = Math.max(3, (r.score / top) * 100);
  const chips = r.members.map(m => `<span class="chip ${m.core ? 'core' : 'alt'}">${esc(m.name)} · ${fmt(m.strength)}</span>`).join('') +
    r.missingCore.map(id => `<span class="chip miss">✕ ${esc(state.chars.find(c => c.id === id)?.name || id)}</span>`).join('');
  return `<div class="card team" data-act="team" data-id="${esc(r.team.id)}">
    <div class="row"><div class="rank ${i < 3 ? 'r' + (i + 1) : ''}">${i + 1}</div>
      <div class="grow"><div class="row between"><b class="ellip">${esc(r.team.name)}${r.team.auto ? '<span class="tag">trait</span>' : ''}</b>
        <span class="score">${fmt(r.score)}</span></div>
        <div class="small muted">${r.coreCount}/5 core · synergy ×${r.synMul.toFixed(2)}${r.learned !== 1 ? ` · battle-tested ×${r.learned.toFixed(2)}` : ''}${simTeamMult(r.team.id)}</div></div></div>
    <div class="bar"><i style="width:${pct}%"></i></div>
    <div class="chips">${chips}</div></div>`;
}

function viewTeams() {
  if (!owned().length) return emptyState();
  const ranked = rankTeams(state);
  if (!ranked.length) return `<div class="card empty">You need at least 3 owned members of a team. Add more characters in Roster.</div>`;
  const top = ranked[0].score;
  return `<p class="small muted" style="margin:0 2px 10px">Score = team strength (power, with a weakest-link penalty) × synergy bonus for how many core members you field. Tap a team for the breakdown.</p>` +
    ranked.map((r, i) => teamCard(r, i, top)).join('');
}

ACTIONS.team = (el) => openTeam(el.dataset.id);

function openTeam(id) {
  const t = allTeams(state).find(x => x.id === id);
  if (!t) return;
  const byId = new Map(state.chars.map(c => [c.id, c]));
  const r = evaluateTeam(t, byId, { weights: state.weights });
  const recs = recommendUpgrades(state, { topTeams: 40, limit: 400 }).filter(x => x.teams.includes(t.name)).slice(0, 6);
  const full = t.synergy ?? 0.3;
  sheet(`<h2>${esc(t.name)}</h2>
    <table class="w">
      <tr><td>Team strength (0.75·sum + 0.25·5·weakest)</td><td>${fmt(r.base)}</td></tr>
      <tr><td>Synergy ×${r.synMul.toFixed(2)} (${r.coreCount}/5 core of max ×${(1 + full).toFixed(2)})</td><td>+${fmt(r.base * (r.synMul - 1))}</td></tr>
      ${r.tier !== 1 ? `<tr><td>Tier multiplier</td><td>×${r.tier}</td></tr>` : ''}
      ${r.learned !== 1 ? `<tr><td>Battle-log multiplier</td><td>×${r.learned.toFixed(2)}</td></tr>` : ''}
      <tr><td><b>Score</b></td><td><b>${fmt(r.score)}</b></td></tr>
    </table>
    <h3>Lineup</h3>
    <div class="list">${r.members.map(m => `<div class="item" data-act="char" data-id="${m.id}">${avatar(state.chars.find(x => x.id === m.id) || m, 'sm')}<span class="grow">${esc(m.name)} ${m.core ? '' : '<span class="tag">alt</span>'}</span><span class="stat">${fmt(m.strength)}</span></div>`).join('')}</div>
    ${r.missingCore.length ? `<h3>Missing core</h3><div class="chips">${r.missingCore.map(i => `<span class="chip miss" data-act="char" data-id="${i}">${esc(byId.get(i)?.name)}</span>`).join('')}</div>` : ''}
    ${recs.length ? `<h3>Best upgrades for this team</h3><div class="list">${recs.map(recRow).join('')}</div>` : ''}
    ${t.auto ? '<p class="small muted">Auto-built from a shared trait. Add it as a proper team under More → Teams to set synergy.</p>' :
      `<div class="btns"><button class="btn block" data-act="editTeam" data-id="${esc(t.id)}">Edit team, synergy & tier</button></div>`}`);
}

/* ------------------------------ Lineup ------------------------------ */
function viewLineup() {
  if (!owned().length) return emptyState();
  const n = state.lineupSize || 8;
  const simSet = simStore.snap?.set || [];
  const draft = DS().snap?.locked || DS().saved?.locked?.map(L => ({ ...L, names: L.ids.map(id => state.chars.find(c => c.id === id)?.name || id) })) || [];
  const src = state.lineupSource || (draft.length ? 'draft' : simSet.length ? 'sim' : 'formula');
  const head = (total) => `<div class="card"><div class="row between"><div><b>Best set of teams, each character used once</b>
      <div class="small muted">For war, raids or filling several modes at once.${total ? ' ' + total : ''}</div></div>
      <select data-act="lineupSize" style="width:auto">${[3, 4, 5, 6, 8, 10, 12, 15].map(k => `<option ${k === n ? 'selected' : ''}>${k}</option>`).join('')}</select></div>
    <div class="chips">${[['draft', 'From draft'], ['sim', 'From simulation'], ['formula', 'From team list']].map(([k, l]) => `<span class="chip ${src === k ? 'on' : ''}" data-act="lineupSource" data-s="${k}">${l}</span>`).join('')}</div>
    <p class="small muted" style="margin-bottom:0">${src === 'draft' ? 'Your best team, then the best team from who is left, and so on (Sim tab → Draft). Each team\'s win % is against the best teams of its own tier (built from who was left), so every tier gets a real search.' : src === 'sim'
      ? 'Your proven best teams from the simulation (60+ fights each), taken best first and skipping any that reuse a character. So #2 is the best team left after #1 takes its five, and so on. A small shift at the top can change the rest, so expect some movement early and less over time. To see the single best teams on their own, open the Sim tab: Best teams found so far.'
      : 'Built from the team list (known teams plus trait groups) using the power formula.'}</p></div>`;
  if (src === 'draft') {
    if (!draft.length) return head() + `<div class="card empty">No drafted teams yet. Open the <b>Sim</b> tab and press <b>Start draft</b>.</div>`;
    return head() + draft.slice(0, n).map((L, i) => `<div class="card"><div class="row between"><div class="row" style="gap:8px"><div class="rank ${i < 3 ? 'r' + (i + 1) : ''}">${i + 1}</div><b>Team ${i + 1}</b></div><span class="score">${Math.round((L.win || 0) * 100)}% vs tier</span></div>
      ${L.topWin != null ? `<div class="small muted">${Math.round(L.topWin * 100)}% vs your top teams</div>` : ''}
      <div class="list">${L.ids.map(id => state.chars.find(c => c.id === id) || { id, name: id }).map(c => `<div class="item" data-act="char" data-id="${c.id}">${avatar(c, 'sm')}<span class="grow">${esc(c.name)}</span></div>`).join('')}</div></div>`).join('')
      + (draft.length < n && !DS().snap?.done ? `<div class="card empty small">${draft.length} drafted so far; the draft is still running or paused.</div>` : '');
  }
  if (src === 'sim') {
    if (!simSet.length) return head() + `<div class="card empty">No tested teams yet. Start the simulation in the <b>Sim</b> tab and come back after a few thousand fights.</div>`;
    return head(`${simStore.snap.fights.toLocaleString()} fights so far.`) + simSet.slice(0, n).map((L, i) => {
      const chars = L.ids.map(id => state.chars.find(c => c.id === id) || { id, name: id });
      return `<div class="card"><div class="row between"><div class="row" style="gap:8px"><div class="rank ${i < 3 ? 'r' + (i + 1) : ''}">${i + 1}</div><b class="ellip">${esc(L.label)}</b></div><span class="score">${L.score ?? Math.round(L.rating)}</span></div>
        <div class="small muted">${(L.winRate * 100).toFixed(0)}% wins · ${L.games} fights · ${fmt(L.power)} power · ×${L.mult.toFixed(2)}${L.topGens ? ` · top 10 for ${L.topGens} gens` : ''}</div>
        <div class="list">${chars.map(c => `<div class="item" data-act="char" data-id="${c.id}">${avatar(c, 'sm')}<span class="grow">${esc(c.name)}</span></div>`).join('')}</div></div>`;
    }).join('') + (simSet.length < n ? `<div class="card empty small">Only ${simSet.length} teams without overlap have been tested enough so far. More appear as the simulation runs.</div>` : '');
  }
  const L = bestLineup(state, n);
  const total = L.reduce((s, r) => s + r.score, 0);
  const top = L[0]?.score || 1;
  return head(`Total ${fmt(total)}`) + (L.length ? L.map((r, i) => teamCard(r, i, top)).join('') : '<div class="card empty">Not enough characters for a 4+ member team.</div>');
}
ACTIONS.lineupSource = (el) => { state.lineupSource = el.dataset.s; persist(); render(); };
ACTIONS.lineupSize = (el) => { state.lineupSize = +el.value; persist(); simWorker?.postMessage({ cmd: 'setSize', n: state.lineupSize }); render(); };

/* ------------------------------ Upgrades ------------------------------ */
const UP_GROUPS = { all: { label: 'All', keys: [] }, level: { label: 'Levels', keys: ['level5'] }, gear: { label: 'Gear', keys: ['gear'] },
  abilities: { label: 'Abilities', keys: ['basic', 'special', 'ultimate', 'passive'] }, stars: { label: 'Stars', keys: ['yellow', 'red'] }, iso: { label: 'ISO-8', keys: ['iso'] } };
ACTIONS.upFilter = (el) => { state.upFilter = el.dataset.k; persist(); render(); };
ACTIONS.upSort = (el) => { const cur = state.upSort || { by: 'value', dir: 1 }; state.upSort = cur.by === el.dataset.by ? { by: cur.by, dir: -cur.dir } : { by: el.dataset.by, dir: 1 }; persist(); render(); };
function recRow(r) {
  return `<div class="item" data-act="char" data-id="${r.id}">
    <div class="grow"><div class="ellip"><b>${esc(r.name)}</b> · ${esc(r.label)}</div>
      <div class="small muted ellip">${r.teams.length ? 'Helps ' + esc(r.teams.join(', ')) : ''}${r.powerGain ? ' · +' + fmt(r.powerGain) + ' power' : ''}</div></div>
    <span class="pill">${r.value.toFixed(1)}</span></div>`;
}
function viewUpgrades() {
  if (!owned().length) return emptyState();
  const recs = recommendUpgrades(state, { topTeams: 10, limit: 1000 });
  const unlocks = recs.filter(r => r.key === 'unlock').slice(0, 20);
  const f = state.upFilter || 'all', sort = state.upSort || { by: 'value', dir: 1 };
  const ups = recs.filter(r => r.key !== 'unlock' && (f === 'all' || UP_GROUPS[f].keys.includes(r.key)));
  const keyOf = { value: r => r.value, power: r => r.powerGain || 0 };
  ups.sort((a, b) => sort.by === 'name' ? a.name.localeCompare(b.name) * sort.dir || b.value - a.value : (keyOf[sort.by](b) - keyOf[sort.by](a)) * sort.dir || b.value - a.value);
  const arrow = (by) => sort.by !== by ? '' : by === 'name' ? (sort.dir === 1 ? ' A–Z' : ' Z–A') : (sort.dir === 1 ? ' ↓' : ' ↑');
  const count = (k) => recs.filter(r => r.key !== 'unlock' && (k === 'all' || UP_GROUPS[k].keys.includes(r.key))).length;
  const controls = `<div class="chips">${Object.entries(UP_GROUPS).map(([k, g]) => `<span class="chip ${f === k ? 'on' : ''}" data-act="upFilter" data-k="${k}">${g.label} <span style="opacity:.65">${count(k)}</span></span>`).join('')}</div>
    <div class="chips"><span class="small muted" style="align-self:center">Sort:</span>${[['value', 'Value'], ['power', 'Power gain'], ['name', 'Name']].map(([k, l]) => `<span class="chip ${sort.by === k ? 'on' : ''}" data-act="upSort" data-by="${k}">${l}${arrow(k)}</span>`).join('')}</div>`;
  return `<div class="card"><p class="small muted" style="margin:0">Every possible next upgrade on characters in your top 10 teams, scored by
    <b>team-score gained per unit of effort</b>. Characters who play on several good teams rise to the top. Costs are tunable under More → Settings.
    ${state.calibration?.ok ? '' : '<br><b>Tip:</b> enter in-game power for 10+ characters and run More → Calibrate so the upgrade values match the real formula.'}</p></div>
    <div class="card"><h2>Next upgrades</h2>${controls}<div class="list">${ups.slice(0, 60).map(recRow).join('') || `<p class="muted">${f === 'all' ? 'Nothing to suggest — everyone is maxed?' : 'No upgrades of this type on your top-team characters.'}</p>`}</div>
      ${ups.length > 60 ? `<p class="small muted">Showing the first 60 of ${ups.length}.</p>` : ''}</div>
    ${unlocks.length ? `<div class="card"><h2>Worth farming / unlocking</h2><div class="list">${unlocks.map(recRow).join('')}</div></div>` : ''}`;
}

/* ------------------------------ Roster ------------------------------ */
// Portrait from the official API (synced characters), else the first letter.
const avatar = (c, size = '') => c.portrait
  ? `<img class="av ${size}" src="${esc(c.portrait)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'av ${size}',textContent:'${esc((c.name || '?')[0])}'}))">`
  : `<span class="av ${size}">${esc((c.name || '?')[0])}</span>`;
function viewRoster() {
  const q = rosterQuery.toLowerCase();
  const list = state.chars.filter(c => (rosterFilter === 'all' || (rosterFilter === 'owned' ? c.owned : !c.owned)) &&
    (!q || c.name.toLowerCase().includes(q) || expandTraits(c.traits, state.traitRules).all.some(t => t.toLowerCase().includes(q))));
  const w = state.weights;
  // sort: name A→Z or power high→low by default; tapping the active option flips it
  const sort = state.rosterSort || { by: 'name', dir: 1 };
  const pw = new Map(list.map(c => [c.id, strength(c, w)]));
  list.sort((a, b) => sort.by === 'power'
    ? (pw.get(b.id) - pw.get(a.id)) * sort.dir || a.name.localeCompare(b.name)
    : a.name.localeCompare(b.name) * sort.dir);
  const arrow = (by) => (sort.by !== by ? '' : by === 'power' ? (sort.dir === 1 ? ' ↓' : ' ↑') : (sort.dir === 1 ? ' A–Z' : ' Z–A'));
  return `<div class="search"><input type="search" placeholder="Search name or trait" value="${esc(rosterQuery)}" data-act="rq" data-on="input">
    <div class="chips">${['owned', 'unowned', 'all'].map(f => `<span class="chip ${f === rosterFilter ? 'on' : ''}" data-act="rf" data-f="${f}">${f}</span>`).join('')}
    <span class="chip" data-act="addChar">＋ add character</span>
    <label class="chip">📷 scan screenshots<input type="file" accept="image/*" multiple hidden data-act="scanFiles"></label></div>
    <div class="chips"><span class="small muted" style="align-self:center">Sort</span>
      ${['name', 'power'].map(by => `<span class="chip ${sort.by === by ? 'on' : ''}" data-act="rsort" data-by="${by}">${by === 'name' ? 'Name' : 'Power'}${arrow(by)}</span>`).join('')}</div></div>
    <div class="card list">${list.map(c => `<div class="item" data-act="char" data-id="${c.id}">
      ${avatar(c)}<div class="grow"><div class="ellip"><b>${esc(c.name)}</b></div>
      <div class="small muted ellip">${c.owned ? `L${c.level} · G${c.gear} · ${c.yellow}★ ${c.red}☆ · ISO ${c.iso}` : 'not owned'}${c.traits?.length ? ' · ' + esc(c.traits.join(', ')) : ''}</div></div>
      ${c.owned ? `<span class="pill ${num(c.power) > 0 ? '' : 'dim'}" title="${num(c.power) > 0 ? 'in-game power' : 'estimated'}">${fmt(strength(c, w))}</span>` : ''}</div>`).join('') || '<p class="muted">No matches.</p>'}</div>`;
}
ACTIONS.rq = (el) => { rosterQuery = el.value; const pos = el.selectionStart; render(); const n = $('.search input'); n.focus(); n.setSelectionRange(pos, pos); };
ACTIONS.rf = (el) => { rosterFilter = el.dataset.f; render(); };
ACTIONS.rsort = (el) => {
  const cur = state.rosterSort || { by: 'name', dir: 1 };
  state.rosterSort = cur.by === el.dataset.by ? { by: cur.by, dir: -cur.dir } : { by: el.dataset.by, dir: 1 };
  persist(); render();
};
ACTIONS.char = (el, e) => { e?.stopPropagation(); openChar(el.dataset.id); };
ACTIONS.addChar = () => sheet(`<h2>Add character</h2>
  <label class="f">Name</label><input type="text" id="nc-name">
  <label class="f">Traits / teams (comma separated)</label><input type="text" id="nc-tr" placeholder="e.g. Cosmic, Guardian">
  <div class="btns"><button class="btn primary block" data-act="addCharSave">Add</button></div>`);
ACTIONS.addCharSave = () => {
  const name = $('#nc-name').value.trim(); if (!name) return;
  const c = ensureChar(state, name, $('#nc-tr').value.split(',').map(s => s.trim()).filter(Boolean));
  c.owned = true; persist(); openChar(c.id);
};

function stepper(id, label, val, min, max) {
  return `<div><label class="f">${label}</label><div class="stepper"><button type="button" data-act="step" data-for="${id}" data-d="-1">−</button>
    <input type="number" inputmode="numeric" id="${id}" value="${val}" min="${min}" max="${max}"><button type="button" data-act="step" data-for="${id}" data-d="1">+</button></div></div>`;
}
ACTIONS.step = (el) => { const i = $('#' + el.dataset.for); const v = num(i.value) + num(el.dataset.d); i.value = Math.max(num(i.min), Math.min(num(i.max), v)); };

function openChar(id) {
  const c = state.chars.find(x => x.id === id); if (!c) return;
  const caps = { ...DEFAULT_CAPS, ...state.caps };
  const est = estimatePower(c, state.weights);
  const memberOf = state.teams.filter(t => [...t.core, ...t.alts].some(n => slug(n) === c.id)).map(t => t.name);
  sheet(`<div class="row" style="gap:12px;align-items:center">${avatar(c, 'lg')}<h2>${esc(c.name)}</h2></div>
    <label class="btn block" style="margin:4px 0 6px">📷 Fill from screenshot<input type="file" accept="image/*" hidden data-act="scanOne" data-id="${c.id}"></label>
    <div class="switch"><span>I own this character</span><input type="checkbox" id="e-owned" ${c.owned ? 'checked' : ''}></div>
    <div class="grid2">
      ${stepper('e-level', 'Level', c.level, 1, caps.level)}${stepper('e-gear', 'Gear tier', c.gear, 1, caps.gear)}
      ${stepper('e-yellow', 'Yellow stars', c.yellow, 0, caps.yellow)}${stepper('e-red', 'Red stars', c.red, 0, caps.red)}
      ${stepper('e-basic', 'Basic', c.abilities.basic, 0, caps.ability)}${stepper('e-special', 'Special', c.abilities.special, 0, caps.ability)}
      ${stepper('e-ultimate', 'Ultimate', c.abilities.ultimate, 0, caps.ability)}${stepper('e-passive', 'Passive', c.abilities.passive, 0, caps.ability)}
      ${stepper('e-iso', 'ISO-8 steps', c.iso, 0, caps.iso)}
      <div><label class="f">In-game power</label><input type="number" inputmode="numeric" id="e-power" value="${num(c.power) || ''}" placeholder="est. ${fmt(est)}"></div>
    </div>
    <p class="small muted">Entering the power shown in-game is the single most useful thing you can do: it makes rankings exact and lets Calibrate learn the formula.</p>
    <label class="f">Role (used by the fight simulator)</label><select id="e-role">${ROLES.map(r => `<option ${r === (c.role || 'Brawler') ? 'selected' : ''}>${r}</option>`).join('')}</select>
    <label class="f">Traits</label>${traitPicker('edit', c.traits || [])}
    ${memberOf.length ? `<p class="small muted">Listed in teams: ${esc(memberOf.join(', '))}</p>` : ''}
    ${c.owned ? `<h3>Value of next upgrades</h3><div class="list">${(recommendUpgrades(state, { topTeams: 40, limit: 1000 }).filter(r => r.id === c.id).slice(0, 8).map(r =>
      `<div class="item" data-act="applyUp" data-id="${c.id}" data-k="${r.key}"><span class="grow">${esc(r.label)} <span class="small muted">· tap when done</span></span><span class="pill">${r.value.toFixed(1)}</span></div>`).join('')) || '<p class="small muted">Not in any of your top teams.</p>'}</div>` : ''}
    <div class="btns"><button class="btn primary grow" data-act="saveChar" data-id="${c.id}">Save</button>
      <button class="btn danger" data-act="delChar" data-id="${c.id}">Delete</button></div>
    ${movesHTML(c)}`);
}
ACTIONS.saveChar = (el) => {
  const c = state.chars.find(x => x.id === el.dataset.id);
  const v = (k) => num($('#e-' + k).value);
  Object.assign(c, { owned: $('#e-owned').checked, level: v('level'), gear: v('gear'), yellow: v('yellow'), red: v('red'), iso: v('iso'), power: v('power'),
    abilities: { basic: v('basic'), special: v('special'), ultimate: v('ultimate'), passive: v('passive') },
    role: $('#e-role').value, traits: pickedTraits('edit') });
  rememberTraits(c.traits);
  persist(); simRosterChanged(); closeSheet(); render(); toast('Saved');
};
ACTIONS.applyUp = (el) => {
  const c = state.chars.find(x => x.id === el.dataset.id);
  const opt = upgradeOptions(c, { ...DEFAULT_CAPS, ...state.caps }).find(o => o.key === el.dataset.k);
  if (!opt) return;
  const before = estimatePower(c, state.weights);
  opt.apply(c);
  if (num(c.power) > 0) c.power = Math.round(c.power + estimatePower(c, state.weights) - before);
  persist(); simRosterChanged(); toast(`${c.name}: ${UPGRADE_LABELS[opt.key]} recorded`); openChar(c.id); render();
};
ACTIONS.delChar = (el) => {
  if (!confirm('Delete this character from the app?')) return;
  state.chars = state.chars.filter(c => c.id !== el.dataset.id); persist(); closeSheet(); render();
};

/* ------------------------------ More ------------------------------ */
function realMovesCard() { const st = kitStats(); return `<div class="card"><h2>Real moves</h2>${st
    ? `<p class="small muted">${st.n} of ${st.of} characters fight with their real moves; the simulator understands <b>${Math.round(st.coverage * 100)}%</b> of their ability lines (the rest are skipped). Tap a character in Roster to see exactly what it does with each move.</p>
       ${st.need.length ? `<details class="move"><summary><b>Characters with lines it skips</b> <span class="muted small">(${st.need.length}, strongest first)</span></summary>
         <div class="list">${st.need.map(({ c, pw, miss }) => `<div class="item" data-act="char" data-id="${esc(c.id)}">${avatar(c, 'sm')}<span class="grow">${esc(c.name)}</span><span class="muted small">${fmt(pw)} · ${miss} line${miss > 1 ? 's' : ''}</span></div>`).join('')}</div>
         <p class="small muted">Tap one to see exactly which of its lines are skipped.</p></details>` : ''}
       ${st.modeOnly ? `<p class="small muted">${st.modeOnly.toLocaleString()} game-mode-only lines (raids, war, crucible…) are skipped on purpose.</p>` : ''}
       ${st.unread.length ? `<div class="btns"><button class="btn" data-act="copyUnread">Copy lines it didn't understand</button></div>` : ''}`
    : `<p class="small muted">No moves loaded yet: characters fight with generic role kits. Tap <b>Sync roster</b> (More → Connect account) to load everyone's real moves.</p>`}
    ${state.lastSync ? `<p class="small muted">Last sync ${new Date(state.lastSync.at).toLocaleString()}: ${state.lastSync.n} characters${state.lastSync.kitNote ? ' · ' + esc(state.lastSync.kitNote) : ''}</p>` : ''}
    ${state.extras?.length ? `<details><summary class="small">Summons &amp; forms (${state.extras.length})</summary><div class="list">${state.extras.map((x, i) => [x, i]).sort(([a], [b]) => a.name.localeCompare(b.name)).map(([x, i]) => `<div class="item"><span>${esc(x.name)} <span class="muted small">${esc(x.status)} · ${esc(x.id)}</span></span><button class="btn small" data-act="copyExtra" data-i="${i}">Copy moves</button></div>`).join('')}</div></details>` : ''}</div>`; }
function viewMore() {
  const cal = state.calibration;
  const fit = state.fit;
  const teams = allTeams(state);
  const tName = (id) => teams.find(t => t.id === id)?.name || id;
  return `
  <div class="card"><div class="row between"><div><h2 style="margin:0">Upgrades</h2><p class="small muted" style="margin:4px 0 0">Which upgrades raise your teams the most.</p></div><button class="btn" data-act="goUpgrades">Open</button></div></div>
  ${realMovesCard()}
  <div class="card"><h2>Import & export</h2>
    <p class="small muted">Paste an app backup (JSON), a roster JSON from the official API or a community tool, or CSV with header:<br><code>${CSV_HEADER}</code></p>
    <textarea id="imp" placeholder="Paste JSON or CSV here"></textarea>
    <div class="btns"><button class="btn primary" data-act="importText">Import pasted</button>
      <label class="btn">Import file<input type="file" accept=".json,.csv,.txt" hidden data-act="importFile"></label>
      <button class="btn" data-act="exportJSON">Backup (JSON)</button><button class="btn" data-act="exportCSV">Roster CSV</button></div></div>

  <div class="card"><h2>Connect account <span class="tag">experimental</span></h2>
    <p class="small muted">Uses the official MSF API. You need a developer API key and OAuth client id from Scopely's developer portal, with <code>${esc(redirectUri())}</code> registered as the redirect. Register it in lowercase, exactly as shown. See README.</p>
    ${['base:API base URL', 'authUrl:OAuth authorize URL', 'tokenUrl:OAuth token URL', 'clientId:Client id', 'apiKey:API key', 'scope:Scopes', 'token:Access token (or paste one)']
      .map(s => { const [k, l] = s.split(':'); return `<label class="f">${l}</label><input type="${k === 'apiKey' || k === 'token' ? 'password' : 'text'}" data-act="api" data-on="input" data-k="${k}" value="${esc(state.api[k] || '')}" autocomplete="off">`; }).join('')}
    <p class="small muted" id="api-saved">Saved on this device as you type.</p>
    <div class="btns"><button class="btn" data-act="login">Log in</button><button class="btn primary" data-act="sync" ${syncing ? 'disabled' : ''}>${syncing ? '<span class="spin"></span>Syncing…' : 'Sync roster'}</button>
      <button class="btn" data-act="copyConnect">Copy settings</button></div>
    <p class="small muted">The home-screen app and Safari keep separate storage on iPhone. To move these settings across, tap <b>Copy settings</b>, open the other one, paste into <b>Import &amp; export</b> above and tap <b>Import pasted</b>. The API key and login are not included.</p></div>

  <div class="card"><h2>Calibrate power formula</h2>
    <p class="small muted">Fits the power formula to the in-game power you entered (${owned().filter(c => num(c.power) > 0).length} characters have it; need ${FEATURES.length + 2}+, ideally 20+ with varied builds). The result tells you how much power each upgrade really adds and makes upgrade advice accurate.</p>
    ${cal?.ok ? `<p>Fit on ${cal.n} characters · R² <b>${cal.r2.toFixed(3)}</b> · typical error ${fmt(cal.rmse)}</p>` : cal ? `<p class="muted">Last attempt: ${cal.reason || `only ${cal.n} usable characters`}.</p>` : ''}
    <table class="w">${FEATURES.map(k => `<tr><td>${FEATURE_LABELS[k]}</td><td>${fmt(state.weights[k])}</td></tr>`).join('')}</table>
    <div class="btns"><button class="btn primary" data-act="calibrate">Calibrate now</button><button class="btn" data-act="resetWeights">Reset to defaults</button></div></div>

  <div class="card"><h2>Battle log: measure synergy</h2>
    <p class="small muted">Log real fights (arena, war, crucible). The app fits win chance vs power ratio and backs out how much each team over- or under-performs its power — the true value of its synergy, from your games. Needs a few fights per team; 10+ is better.</p>
    <label class="f">Team</label><select id="b-team">${teams.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select>
    <div class="grid2"><div><label class="f">My team power</label><input type="number" inputmode="numeric" id="b-my"></div>
      <div><label class="f">Opponent power</label><input type="number" inputmode="numeric" id="b-opp"></div></div>
    <div class="btns"><button class="btn primary" data-act="logBattle" data-w="1">Won</button><button class="btn" data-act="logBattle" data-w="0">Lost</button></div>
    <p class="small muted">${state.battles.length} fights logged.</p>
    ${fit?.ok ? `<h3>Fitted synergy (relative to your average team)</h3><table class="w">${fit.teams.sort((a, b) => b.mult - a.mult).map(t =>
      `<tr><td>${esc(tName(t.teamId))} <span class="muted">(${t.n} fights)</span></td><td>fights like ×${t.mult.toFixed(2)} power</td></tr>`).join('')}</table>
      <div class="switch"><span>Use these in team scores</span><input type="checkbox" data-act="useLearned" ${state.useLearned ? 'checked' : ''}></div>` : ''}
    <div class="btns"><button class="btn" data-act="fit">Fit synergy</button><button class="btn" data-act="showLog">View / edit log</button></div></div>

  ${viewTraitsCard()}

  <div class="card"><h2>Teams</h2><p class="small muted">Starting team list is editable — the game changes, and you know the current meta best.</p>
    <div class="list">${state.teams.map(t => `<div class="item" data-act="editTeam" data-id="${esc(t.id)}"><span class="grow">${esc(t.name)}</span><span class="stat">syn ${t.synergy ?? 0.3} · tier ${t.tier ?? 1}</span></div>`).join('')}</div>
    <div class="btns"><button class="btn" data-act="editTeam" data-id="">＋ New team</button></div></div>

  <div class="card"><h2>Settings</h2>
    <h3>Caps</h3><div class="grid2">${Object.keys(DEFAULT_CAPS).map(k => `<div><label class="f">${k}</label><input type="number" data-act="cap" data-k="${k}" value="${state.caps[k]}"></div>`).join('')}</div>
    <h3>Upgrade effort (base + per current step)</h3>
    <table class="w">${Object.keys(DEFAULT_COSTS).map(k => `<tr><td>${k}</td><td><input type="number" step="0.1" style="width:70px" data-act="cost" data-k="${k}" data-p="base" value="${state.costs[k].base}">
      <input type="number" step="0.05" style="width:70px" data-act="cost" data-k="${k}" data-p="perStep" value="${state.costs[k].perStep}"></td></tr>`).join('')}</table>
    <div class="btns"><button class="btn" data-act="demo">Load demo roster</button><button class="btn danger" data-act="reset">Reset everything</button></div></div>
  <p class="small muted" style="text-align:center">Unofficial fan tool. Not affiliated with Scopely or Marvel. Data stays on your device.<br>Version ${APP_VERSION} · <a href="#" data-act="checkUpdate" onclick="return false">check for updates</a></p>`;
}

ACTIONS.importText = () => doImport($('#imp').value);
ACTIONS.importFile = async (el) => { const f = el.files[0]; if (f) doImport(await f.text()); };
function doImport(text) {
  text = text.trim(); if (!text) return toast('Nothing to import');
  try {
    if (text[0] === '{' || text[0] === '[') {
      const r = importRosterJSON(state, JSON.parse(text));
      if (!r.n) return toast("Couldn't find characters in that JSON");
      toast(r.kind === 'connect' ? 'Connect settings restored' : r.kind === 'backup' ? 'Backup restored' : `Imported ${r.n} characters`);
    } else {
      const n = importCSV(state, text); toast(`Imported ${n} characters`);
    }
    persist(); simRosterChanged(); render();
  } catch (e) { toast('Import failed: ' + e.message); }
}
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
ACTIONS.exportJSON = () => { const s = structuredClone(state); s.api = { ...s.api, token: '', apiKey: '', refresh: '' }; download('squad-lab-backup.json', JSON.stringify(s, null, 1), 'application/json'); };
ACTIONS.exportCSV = () => download('roster.csv', toCSV(state), 'text/csv');

ACTIONS.api = (el) => { state.api[el.dataset.k] = el.value.trim(); persist(); const n = $('#api-saved'); if (n) n.textContent = 'Saved ✓'; };
ACTIONS.copyConnect = async () => {
  const { base, authUrl, tokenUrl, clientId, scope } = state.api;
  const text = JSON.stringify({ squadLabConnect: { base, authUrl, tokenUrl, clientId, scope } });
  try { await navigator.clipboard.writeText(text); toast('Copied. Paste it into Import in the other copy of the app.'); }
  catch { $('#imp').value = text; toast('Copy blocked: the settings are in the Import box above; copy them from there.'); }
};
ACTIONS.login = async () => { try { await startLogin(state.api); } catch (e) { toast(e.message); } };
let syncing = false;
// what a sync can change on a character, to count how many actually changed
const syncPrint = (c) => JSON.stringify([c.owned, c.level, c.gear, c.yellow, c.red, c.iso, c.power, c.abilities, c.stats || 0, c.isoClass || 0, c.traits, c.role, c.kit ? Object.values(c.kit).map(a => a.text) : 0]);
ACTIONS.sync = async () => {
  if (syncing) return;
  syncing = true; render();
  try {
    const before = new Map(state.chars.map(c => [c.id, syncPrint(c)]));
    const { roster, nameLookup, kitNote, extras } = await fetchRoster(state.api);
    if (extras?.length) state.extras = extras;
    const r = importRosterJSON(state, roster, nameLookup);
    state.lastSync = { at: Date.now(), n: r.n, kitNote: kitNote || '' };
    let added = 0, changed = 0;
    for (const c of state.chars) { const b = before.get(c.id); if (b === undefined) { if (c.owned) added++; } else if (b !== syncPrint(c)) changed++; }
    const hadDraft = !!DS().saved?.locked?.length, reset = simRosterChanged(); persist();
    syncing = false; render();
    const parts = [];
    if (changed) parts.push(`${changed} character${changed === 1 ? '' : 's'} changed`);
    if (added) parts.push(`${added} new`);
    toast(parts.length || reset
      ? `Synced: ${parts.join(', ') || 'changes found'}${reset && hadDraft ? ' · the drafts start over' : ''}`
      : 'Already up to date: no changes');
  } catch (e) { syncing = false; render(); toast('Sync failed: ' + e.message); }
};

ACTIONS.calibrate = () => {
  const r = calibrate(state.chars);
  state.calibration = r;
  if (r.ok) state.weights = r.weights;
  persist(); simRosterChanged(); render(); toast(r.ok ? `Calibrated (R² ${r.r2.toFixed(3)})` : `Need ${r.need || 9}+ characters with in-game power`);
};
ACTIONS.resetWeights = () => { state.weights = { ...DEFAULT_WEIGHTS }; state.calibration = null; persist(); render(); };

ACTIONS.logBattle = (el) => {
  const my = num($('#b-my').value), opp = num($('#b-opp').value);
  if (!my || !opp) return toast('Enter both powers');
  state.battles.push({ teamId: $('#b-team').value, my, opp, win: el.dataset.w === '1', at: Date.now() });
  persist(); toast('Logged'); $('#b-my').value = ''; $('#b-opp').value = '';
};
ACTIONS.fit = () => {
  const r = fitSynergy(state.battles);
  if (!r.ok) return toast(`Need at least 5 logged fights (have ${r.n})`);
  state.fit = r; applyLearned(); persist(); render();
};
function applyLearned() {
  state.learned = {};
  for (const t of state.teams) delete t.learned;
  if (!state.useLearned || !state.fit?.ok) return;
  for (const x of state.fit.teams) {
    state.learned[x.teamId] = x.mult;
    const t = state.teams.find(t => t.id === x.teamId); if (t) t.learned = x.mult;
  }
}
ACTIONS.useLearned = (el) => { state.useLearned = el.checked; applyLearned(); persist(); render(); };
ACTIONS.showLog = () => {
  const teams = allTeams(state);
  sheet(`<h2>Battle log</h2><div class="list">${state.battles.map((b, i) => `<div class="item"><span class="grow">${esc(teams.find(t => t.id === b.teamId)?.name || b.teamId)}
    <span class="small muted">${fmt(b.my)} vs ${fmt(b.opp)}</span></span><span class="pill ${b.win ? '' : 'dim'}">${b.win ? 'W' : 'L'}</span>
    <button class="btn" data-act="delBattle" data-i="${i}">✕</button></div>`).reverse().join('') || '<p class="muted">Empty.</p>'}</div>`);
};
ACTIONS.delBattle = (el) => { state.battles.splice(+el.dataset.i, 1); persist(); ACTIONS.showLog(); };

ACTIONS.editTeam = (el) => {
  const t = state.teams.find(x => x.id === el.dataset.id) || { id: '', name: '', core: [], alts: [], synergy: 0.3, tier: 1 };
  sheet(`<h2>${t.id ? 'Edit team' : 'New team'}</h2>
    <label class="f">Name</label><input type="text" id="t-name" value="${esc(t.name)}">
    <label class="f">Core members (comma separated, exact names)</label><textarea id="t-core" style="min-height:60px">${esc(t.core.join(', '))}</textarea>
    <label class="f">Alternates</label><textarea id="t-alts" style="min-height:44px">${esc(t.alts.join(', '))}</textarea>
    <label class="f">Synergy strength: <b id="t-synv">${t.synergy ?? 0.3}</b> <span class="muted">(full 5/5 team gets ×${(1 + (t.synergy ?? 0.3)).toFixed(2)})</span></label>
    <input type="range" min="0" max="1.5" step="0.05" id="t-syn" value="${t.synergy ?? 0.3}" style="width:100%" oninput="document.getElementById('t-synv').textContent=this.value">
    <label class="f">Tier / meta multiplier (1 = neutral; e.g. 1.2 for a team you know is top meta)</label><input type="number" step="0.05" id="t-tier" value="${t.tier ?? 1}">
    <div class="btns"><button class="btn primary grow" data-act="saveTeam" data-id="${esc(t.id)}">Save</button>
    ${t.id ? `<button class="btn danger" data-act="delTeam" data-id="${esc(t.id)}">Delete</button>` : ''}</div>`);
};
ACTIONS.saveTeam = (el) => {
  const split = (s) => s.split(',').map(x => x.trim()).filter(Boolean);
  const name = $('#t-name').value.trim(); if (!name) return toast('Name required');
  let t = state.teams.find(x => x.id === el.dataset.id);
  if (!t) { t = { id: slug(name) + '-' + Date.now().toString(36) }; state.teams.push(t); }
  Object.assign(t, { name, core: split($('#t-core').value), alts: split($('#t-alts').value), synergy: num($('#t-syn').value), tier: num($('#t-tier').value) || 1 });
  syncTeamTraits(state); persist(); simRosterChanged(); closeSheet(); render(); toast('Team saved');
};
ACTIONS.delTeam = (el) => { if (!confirm('Delete team?')) return; state.teams = state.teams.filter(t => t.id !== el.dataset.id); persist(); closeSheet(); render(); };
ACTIONS.cap = (el) => { state.caps[el.dataset.k] = num(el.value); persist(); };
ACTIONS.cost = (el) => { state.costs[el.dataset.k] = { ...state.costs[el.dataset.k], [el.dataset.p]: num(el.value) }; persist(); };
ACTIONS.reset = () => { if (!confirm('Erase roster, teams and settings on this device? (Connect account settings are kept.)')) return; const api = state.api; state = freshState(); state.api = api; persist(); render(); };

/* ------------------------------ Moves ------------------------------ */
const ABIL = { basic: 'Basic', special: 'Special', ultimate: 'Ultimate', passive: 'Passive' };
function kitTraits() { return [...new Set([...state.chars.flatMap(c => expandTraits(c.traits || [], state.traitRules).all), ...allTeams(state).map(t => t.name)])]; }
const TO = { primary: 'target', primaryAdj: 'target + adjacent', adjacent: 'adjacent enemies', enemies: 'all enemies', randomEnemy: 'random enemy',
  self: 'self', allies: 'allies', otherAllies: 'other allies', injuredAlly: 'most injured ally', topDmgAlly: 'ally with the highest Damage', randomAdjAlly: 'random adjacent ally', list: 'listed targets', selfAdj: 'self + adjacent allies', adjAllies: 'adjacent allies', chain: 'chain', source: 'attacker', subject: 'that character', others: 'other enemies', injuredEnemy: 'most injured enemy', lowTmAlly: 'ally with least speed bar', topDmgEnemy: 'enemy with highest damage', topTmEnemy: 'enemy with most speed bar' };
const PER = (p) => p ? ({ targetNeg: 'negative effect on target', targetPos: 'positive effect on target', selfPos: 'positive effect on self', targetFx: p.effect + ' on target', selfFx: p.effect + ' on self', enemiesFx: 'enemy with ' + p.effect, removed: 'negative effect removed', enemiesPos: 'enemy with a positive effect', allFxSelfTarget: 'effect on self and target',
  allyTraits: (p.summoned ? 'summoned ' : '') + (p.traits?.length ? p.traits.join('/') + ' ' : '') + 'ally', enemyTraits: (p.traits?.length ? p.traits.join('/') + ' ' : '') + 'enemy', allyNamed: (p.names || []).join('/') + ' ally' }[p.k] || p.k) : '';
const who = (o) => o.to === 'list' ? (o.parts || []).map(p => TO[p.to] || p.to).join(' + ') : o.to === 'lastTargets' ? `that ${o.names || o.traits?.length ? [...(o.names || []), ...(o.traits || [])].join('/') + ' ' : ''}character${o.fullHp ? ' (if at full health)' : ''}` : o.to === 'subject' ? 'that character' : o.summoned ? 'summoned allies' : o.names ? o.names.join('/') + ' allies' : o.to === 'randomAlly' ? `${o.pick > 1 ? 'up to ' + o.pick + ' ' : ''}random ${o.traits?.length ? o.traits.join('/') + ' ' : ''}ally${o.orSelf ? ' or self' : ''}` : (o.traits?.length ? o.traits.join('/') + ' ' : '') + (TO[o.to] || o.to || '');
const opText = (o) => (o.instead ? 'instead: ' : '') + (o.chance != null ? Math.round(o.chance * 100) + '%: ' : '') + ({
  attack: () => o.to === 'chain' ? `chain to ${o.nPer ? (o.nPer.mult > 1 ? o.nPer.mult + ' ' : '1 ') + 'per ' + PER(o.nPer) : o.n} more for ${o.pct}%${o.pierce ? ' piercing' : ''}${o.decay ? ' (-' + Math.round(o.decay * 100) + '% each)' : ''}` : `hit ${who(o)} ${o.pct ? o.pct + '%' : ''}${o.per ? ` ${o.pct ? '+' : ''}${o.per.pct}% per ${PER(o.per)}` : ''}${o.hp ? ` ${o.pct || o.per ? '+ ' : ''}${o.hp.pct}% of ${o.hp.of === 'self' ? 'own' : 'their'} max health` : ''}${o.pierce ? ' piercing' : ''}${o.hits > 1 ? ' ×' + o.hits : ''}${o.hitsPerT ? ' once per positive effect on each' : ''}${o.extraPer ? ' (repeats per ' + PER(o.extraPer) + (o.extraMax ? ', max ' + o.extraMax : '') + ')' : ''}${o.onlyHas ? ' (only targets with ' + o.onlyHas + ')' : ''}${o.skipHas ? ' (not targets with ' + o.skipHas + ')' : ''}${o.drain ? `, heals ${o.drain}% of damage` : ''}${o.critAdd ? `, +${Math.round(o.critAdd * 100)}% crit${o.critPer ? ' per ' + PER(o.critPer) : ''}` : ''}`,
  focusBoost: () => `+${o.pct}% Focus for this attack`,
  apply: () => `${o.count > 1 ? o.count + ' ' : ''}${o.effect}${o.per ? ' per ' + PER(o.per) : ''} → ${who(o)}`, heal: () => `heal ${who(o)} ${o.pct}%${o.per ? ` +${o.per.pct}% per ${PER(o.per)}` : ''}${o.perRemoved ? ' per negative effect removed' : ''}${o.perCleared ? ` +${o.perCleared}% per negative effect cleared` : ''}${o.perFlipped ? ' per negative effect flipped' : ''}`, barrier: () => `barrier ${who(o)} ${o.pct}%`,
  tm: () => `speed bar ${who(o)} ${o.pct > 0 ? '+' : ''}${o.pct}%${o.per ? ` ${o.per.pct > 0 ? '+' : ''}${o.per.pct}% per ${PER(o.per)}` : ''}`, flip: () => `flip ${o.n >= 99 ? 'all' : o.n} positive on ${who(o)}`,
  flipFx: () => `flip ${o.effect}${o.into ? ' to ' + o.into : ''} on ${who(o)}`, clearFx: () => o.keep != null ? `clear all but ${o.keep} ${o.effect} on ${who(o)}` : `clear ${o.n && o.n < 99 ? o.n + ' ' : ''}${o.effect}${o.per ? ' per ' + PER(o.per) : ''} on ${who(o)}`,
  mc: () => o.own ? `make the strongest ally attack that enemy${o.bonus?.length ? ' (' + o.bonus.map(b => (b.dmgAdd > 0 ? '+' : '') + Math.round(b.dmgAdd * 100) + '%').join(', ') + ')' : ''}` : `mind control ${o.from === 'subject' ? 'that enemy' : o.from === 'primary' ? 'the target' : o.from === 'topDmgEnemy' ? 'the strongest enemy' : o.n + ' random ' + (o.n > 1 ? 'enemies' : 'enemy')} to attack ${o.at === 'primary' ? 'the target' : o.at === 'injuredEnemy' ? 'the most injured enemy' : 'another enemy'}${o.bonus?.length ? ' (+' + o.bonus.map(b => Math.round(b.dmgAdd * 100) + '%' + (b.cond ? ' ' + condText(b.cond).replace(/: $/, '') : '')).join(', +') + ' damage)' : ''}`,
  summon: () => `summon ${o.n > 1 ? o.n + ' ' : ''}${o.clone ? 'a clone of ' + (o.clone === 'self' ? 'self' : 'the target') : o.names ? 'a missing ally (' + o.names.join(', ') + ')' : o.name}${o.fxList ? ' with ' + o.fxList.map(([e, c]) => (c > 1 ? c + ' ' : '') + e).join(', ') : ''}${o.per ? ' per ' + PER(o.per) : ''}${o.atk && o.atk !== 1 ? ' at ' + Math.round(o.atk * 100) + '% damage' : ''} (if a slot is free)`,
  oppPos: () => `apply the opposite of ${o.n} random positive effect on self → ${who(o)}`, reviveBonus: () => `revives with +${o.pct}% health per ${o.effect}`, noBlock: () => 'this character never blocks',
  clear: () => `clear ${o.n >= 99 ? 'all' : o.n} ${o.kind === 'pos' ? 'positive' : 'negative'} on ${who(o)}`,
  assist: () => `call ${o.name || (o.traits?.length ? o.traits.join('/') : 'an ally')} to assist`, revive: () => o.self ? `revive self at ${o.pct}%` : `revive ${o.traits?.length ? o.traits.join('/') + ' ' : ''}ally at ${o.pct}%`,
  energy: () => `${o.n > 0 ? '+' : ''}${o.n} ${o.which ? o.which + ' ' : ''}energy${o.per ? ' per ' + PER(o.per) : ''} → ${o.roles ? o.roles.join('/') + ' ' : ''}${who(o)}${o.hasAll ? ' with ' + o.hasAll.join(' and ') : ''}`, flag: () => [o.unavoidable && 'cannot be dodged', o.ignoreDefUp && 'ignores Defense Up', o.unblockable && 'cannot be blocked'].filter(Boolean).join(', ') || 'attack flag',
  abil: () => o.traits ? `+${Math.round(o.dmgAdd * 100)}% damage vs ${o.traits.join('/')}` : o.belowPct ? `+${Math.round(o.dmgAdd * 100)}% damage vs targets below ${o.belowPct}%` : o.drain ? `heals ${o.drain}% of damage dealt` : o.alwaysCrit ? 'always crits' : `+${Math.round((o.critAdd || o.dmgAdd) * 100)}% ${o.critAdd ? 'crit chance' : 'damage'}${o.per ? ' per ' + PER(o.per) : ''}`,
  vs: () => `+${Math.round((o.critAdd || o.dmgAdd) * 100)}% ${o.critAdd ? 'crit chance' : 'damage'} vs ${o.effects.join('/')}`,
  steal: () => `steal ${o.pct}% health from ${who(o)} → ${who(o.dest || {})}${o.mult && o.mult !== 1 ? ' ×' + o.mult : ''}`,
  move: () => `${o.copy ? 'copy' : 'move'} ${o.n >= 99 ? 'all' : o.n} ${o.effects ? o.effects.join('/') : o.kind === 'pos' ? 'positive' : 'negative'} from ${who(o.from || {})}${o.except ? ' (not ' + o.except.join('/') + ')' : ''} → ${who(o)}`,
  randFx: () => `${o.n > 1 ? o.n + ' ' : ''}random ${o.kind === 'pos' ? 'positive' : 'negative'} effect${o.n > 1 ? 's' : ''}${o.list ? ' (' + o.list.join(', ') + ')' : ''} → ${who(o)}`,
  clearBarrier: () => `remove barrier on ${who(o)}`,
  dur: () => `${o.delta > 0 ? 'prolong' : 'shorten'} ${o.n >= 99 ? 'all' : o.n} ${o.effects ? o.effects.join('/') : o.kind === 'pos' ? 'positive' : 'negative'} on ${who(o)} by ${Math.abs(o.delta)}`,
  vsTrait: () => `+${Math.round(o.dmgAdd * 100)}% damage vs ${o.traits.join('/')}`, reviveChance: () => `${o.pct}% chance to revive on death${o.to ? ' → ' + who(o) : ''}${o.at ? ' at ' + o.at + '% health' : ''}`,
  reviveAt: () => `revives at ${o.pct}%${o.per ? ` +${o.per.pct}% per ${PER(o.per)}` : ''}${o.to && o.to !== 'self' ? ' (' + who(o) + ')' : ''}`, note: () => '(noted, no effect in sim)',
  share: () => `give ${o.pct}% of own max health to ${who(o)}`, even: () => `split health evenly with ${who(o)}`,
  opposite: () => `gain the opposite of target's negative effects`,
  deny: () => o.notTraits ? `non-${o.notTraits.join('/')} enemies cannot gain ${o.effect}${o.ownerHas ? ' while self has ' + o.ownerHas : ''}` : o.untilTurn ? `self and allies cannot gain ${o.effect} until own first turn` : o.selfOnly ? `self cannot gain ${o.effect}${o.whenHas ? ' while it has ' + o.whenHas : ''}` : o.own ? `self and ${o.traits?.length ? o.traits.join('/') + ' ' : ''}allies cannot gain ${o.effect}` : `${o.traits?.length ? o.traits.join('/') + ' ' : ''}enemies${o.belowPct ? ' below ' + o.belowPct + '%' : ''}${o.whenHas ? ' with ' + o.whenHas : ''}${o.whenBarrier ? ' with Barrier' : ''} cannot gain ${o.effect}`,
  aura: () => o.blockSub ? `enemies -${Math.round(o.blockSub * 100)}% block chance while self has ${o.ownerHasAny.join(' or ')}` : o.noTmDown ? `self and allies immune to speed bar reduction${o.untilTurn ? ' until own first turn' : ''}` : o.noCounter ? `enemies cannot counterattack while self has ${o.ownerHasAny.join(' or ')}` : o.enemyMin ? `self and allies get ${o.stats.map(x => '+' + x.pct + '% ' + x.stat).join(', ')} while ${o.enemyMin} enemies have ${o.enemyHas}` : o.miss ? `enemies miss every attack while self has ${o.ownerHas}` : o.noTmUp ? 'enemies cannot have their speed bar filled' : o.takeMore ? `enemies with ${o.takeMore.effect} take +${o.takeMore.pct}% damage per stack (max 3)` : o.dmgSub ? `enemies with ${o.whenHas} deal −${Math.round(o.dmgSub * 100)}% damage` : o.perOwner ? `self and ${o.traits?.length ? o.traits.join('/') + ' ' : ''}allies get ${o.stats.map(x => '+' + x.pct + '% ' + x.stat).join(', ')} per ${o.perOwner.div} ${o.perOwner.effect}` : o.ignoreDefUp ? `attacks ignore Defense Up${o.effect ? ' while self has ' + o.effect : ''}` : o.hp ? `${o.stats.map(x => '+' + x.pct + '% ' + x.stat).join(', ')} while health ${o.hp.dir === 'above' ? 'above' : 'at or below'} ${o.hp.pct}%` : o.enemyHas ? `${o.selfOnly ? 'self gets' : 'allies get'} ${o.stats.map(x => '+' + x.pct + '% ' + x.stat).join(', ')} while any enemy has ${o.enemyHas}` : o.who === 'allies' && o.selfOnly ? `self gets ${o.stats.map(x => '+' + x.pct + '% ' + x.stat).join(', ')} while it has ${o.effect}` : o.who === 'allies' ? `self and ${o.traits?.length ? o.traits.join('/') + ' ' : ''}allies with ${o.effect} get ${o.stats.map(x => '+' + x.pct + '% ' + x.stat).join(', ')}` : `enemies −${Math.round(o.critSub * 100)}% crit chance${o.untilTurn ? ' until self takes a turn' : ''}${o.ownerHas ? ' while self has ' + o.ownerHas : ''}${o.ownerLacks ? ' while self lacks ' + o.ownerLacks : ''}`,
  perStat: () => `+${o.pct}% ${o.key} per ${PER(o.per)}`,
  caBonus: () => `counterattacks and assists${o.cond ? ' (' + condText(o.cond).replace(/^if /, 'if ').replace(/: $/, '') + ')' : ''}: ${[o.dmgAdd && '+' + Math.round(o.dmgAdd * 100) + '% damage', o.flip && 'flip ' + o.flip + ' more positive', o.repeat && 'hit twice'].filter(Boolean).join(', ')}`,
  field: () => `battlefield effect "${o.name}" on the ${o.side === 'enemy' ? 'enemy' : 'allied'} side, each of their turns: ${o.ops.map(opText).join(', ')}${o.sure ? ' (unavoidable)' : ''}`,
  clearFields: () => `clear battlefield effects on the ${o.side === 'enemy' ? 'enemy' : 'allied'} side`,
  useAbil: () => `use own ${o.which} on ${who(o)}`,
  eachAlly: () => `for each of self/${o.traits.join('/')} with ${o.has}${o.hpMin ? ' and ' + o.hpMin + '%+ health' : ''}: ${o.ops.map(opText).join(', ')}`,
  reviveIf: () => `on death, ${condText(o.cond).replace(/: $/, '')}: revive at ${o.pct}%${o.per ? ` +${o.per.pct}% per ${PER(o.per)}` : ''}${o.lose ? ', lose ' + o.lose.n + ' ' + o.lose.effect : ''}`,
  reviveAtAdd: () => `revives with +${o.pct}% more health`,
  assistChance: () => `${o.pct}% chance to assist ${o.traits.join('/')} allies`,
  onSummonFx: () => `${o.name} gains ${o.fxList.map(([e, c]) => (c > 1 ? c + ' ' : '') + e).join(', ')} when summoned`,
  stat: () => `${who(o)} ${o.pct < 0 ? '' : '+'}${o.pct}% ${o.stat}${o.per ? ' per ' + o.per.join('/') + ' ally' : ''}${o.key ? '' : ' (not modelled)'}`,
}[o.op] || (() => o.op))();
const WHEN = { battleStart: 'battle start: ', turnStart: 'each turn: ', static: 'always: ', use: '', preUse: 'before each action, on the target: ' };
const EV = (ev) => { const nt = [...(ev.names || []), ...(ev.traits || [])], t = nt.length ? nt.join('/') + ' ' : ''; return ({ attacked: 'when attacked: ', allyAttacked: `when ${ev.self ? 'self or ' : ''}${t}ally${ev.has ? ' with ' + ev.has : ''} attacked: `, below: `below ${(ev.pcts || [ev.pct]).join('/')}% health: `, hit: `on each hit by self${ev.ally ? ' or ' + t + 'ally' : ''}: `, cleansed: 'when negative effects are removed from self: ', allyTurnEnd: `end of each ${t}ally turn: `, barrierHit: 'when an enemy hits a barrier on self or an ally: ', selfDodge: 'on own dodge: ', revived: ev.ally ? `when a ${t}ally revives: ` : 'on revive: ', energized: ev.only ? 'when self gains energy: ' : `when ${ev.self ? 'self or ' : ''}${t}ally gains energy: `, enemyCrit: 'when an enemy crits: ', enemyAttacked: `when an enemy with ${ev.anyNeg ? 'a negative effect' : ev.effect} is attacked: `, allyGained: `when ${ev.self ? 'self or ' : ''}${t}ally gains ${ev.any ? 'a positive effect' : ev.effect}: `,
  kill: 'on kill: ', death: 'on death: ', allyDeath: `when ${ev.self ? 'self or ' : ''}${ev.nonSummoned ? 'non-summoned ' : ''}${t}ally dies: `, selfLost: `when self loses ${ev.all ? 'all ' : ''}${(ev.effects || []).join(' or ')}: `, enemySummon: 'when an enemy summons: ', allyArrive: `when a ${t}ally is summoned or revived: `, allyWhiff: ev.only ? 'when self misses: ' : `when self or ${t}ally misses: `, bleedHit: 'when an enemy takes Bleed damage: ', crit: `on ${ev.self ? 'own or ' : ''}${t}${t ? 'ally ' : ''}crit: `, allyTurn: `on ${ev.self ? 'own or ' : ''}${t}ally turn: `,
  enemyTurn: `on ${t}enemy turn: `, turnEnd: 'end of any turn: ', debuffed: `when ${t}ally debuffed: `,
  allyBelow: `when ${ev.self ? 'self or ' : ''}${t}ally below ${(ev.pcts || [ev.pct]).join('/')}%: `, enemyBelow: `when an enemy${ev.self ? ' or self' : ''} drops below ${ev.pct}%: `, enemyDeath: ev.nonSummoned ? 'when a non-summoned enemy dies: ' : 'when an enemy dies: ',
  ownTurnEnd: 'end of own turn: ', allyBasic: `when ${ev.self ? 'self or ' : ''}${t}ally uses Basic: `, enemyUlt: 'when an enemy uses an Ultimate: ', enemyDodge: ev.own ? 'when the target dodges: ' : 'when an enemy dodges: ', selfBlock: 'when this character blocks: ', allyBlock: `when ${ev.self ? 'self or ' : ''}${t}ally blocks: `, enemyBlock: ev.own ? 'when the target blocks: ' : 'when an enemy blocks: ', allyDodge: `when self or ${t}ally dodges: `, anyDeath: 'on any death: ', enemyTurnEnd: 'end of each enemy turn: ', anyTurn: 'on any turn: ', enemyDebuffed: `when ${ev.effect || 'a negative effect'} is applied to an enemy: `, enemyBuffed: `when an enemy gains ${ev.effect || 'a positive effect'}: `, counterAssist: 'on own counter/assist: ', bleedHit: 'when an enemy takes Bleed damage: ', enemyMiss: 'when an enemy misses: ', gained: ev.any ? 'on gaining positive effects: ' : ev.atMax ? `on maximum ${ev.effect}: ` : `on gaining ${ev.effect}: ` }[ev.type] || ''); };
const condText = (c) => !c ? '' : ({ crit: 'on crit: ', self: `if self is ${c.traits?.join('/')}: `, target: `if target is ${c.traits?.join('/')}: `, targetHas: `if target has ${c.effect}: `,
  selfHas: `if self has ${c.min > 1 ? c.min + '+ ' : ''}${c.effect}: `, ally: `if ${c.min > 1 ? c.min + '+ ' : ''}${c.summoned ? 'summoned ' : ''}${c.traits?.join('/')} ally: `, forEach: `per ${c.traits?.length ? c.traits.join('/') : 'other'} ${c.who}: `, allyName: `if ${(c.names || [c.name]).join(' or ')} is an ally: `, enemyName: `if ${(c.names || []).join(' or ')} is an enemy: `, targetHp: `if target ${c.dir} ${c.pct}% health: `, selfHp: `if self ${c.dir} ${c.pct}% health: `, selfLacks: `if self lacks ${c.effects?.join('/')}: `, selfHasAny: `if self has ${c.effects?.join(' or ')}: `, selfBarrier: c.pct ? `if self has ${c.pct}%+ barrier: ` : `if self ${c.not ? 'has no' : 'has'} barrier: `, allyNameHp: `if ${c.name} is ${c.dir === 'above' ? 'at or above' : 'below'} ${c.pct}%: `, subjectName: `if that ally is ${c.name}: `, targetBarrier: 'if target has barrier: ', subjectBarrier: 'if that enemy has barrier: ', noAllyHas: `if no other ally has ${c.effect}: `, noAllies: 'if no allies are left: ', any: c.conds ? 'if ' + c.conds.map(x => condText(x).replace(/^if /, '').replace(/: $/, '')).join(' or ') + ': ' : '', not: c.c ? 'otherwise (' + condText(c.c).replace(/: $/, '') + ' fails): ' : '',
  selfAnyFx: `if self has ${c.not ? 'no' : 'a'} ${c.kind === 'pos' ? 'positive' : 'negative'} effect: `, targetAnyFx: `if target has ${c.not ? 'no' : 'a'} ${c.kind === 'pos' ? 'positive' : 'negative'} effect: `, enemyTr: `if there is a ${c.traits?.join('/')} enemy: `, targetDead: 'if the target was killed: ',
  perCount: `per ${PER(c.per)}: `, once: 'once per match: ', subjectHp: `if that character is ${c.dir} ${c.pct}%: `, targetNegExcept: `if target has a negative effect other than ${(c.except || []).join('/')}: `, clearedAny: `if any ${c.effect} was cleared: `, stripped: 'if the attack stripped all positive effects: ', allyDeadName: `if ${(c.names || []).join('/')} is dead: `, onlySummonedLeft: 'if only summoned enemies are left: ', anyAllyHas: `if self or any ally has ${c.effect}: `, noEnemyHas: `if no enemy has ${c.effect}: `, notFullEnergy: 'if not at full energy: ', enemyHas: `if any enemy has ${c.effect}: `, enemyCount: `if ${c.min}+ enemies: `, allAllies: `if self and all allies have ${c.effect}: `, noDead: `if no ${c.traits?.join('/') || ''} ally is dead: `, selfAtMost: `if self has at most ${c.n} ${c.effect}: `, subjectTr: `if that character is ${c.traits?.join('/')}: `, subjectHas: `if that character has ${c.effect}: `, always: '',
  all: c.conds ? c.conds.map(x => condText(x).replace(/^if /, '').replace(/: $/, '')).join(' and ').replace(/^/, 'if ') + ': ' : '' }[c.k] || '');
// the game's kit text carries Unity rich-text colour tags (<color=#86e619>350%</color>): show them as colours
const kitText = (t) => esc(t || '').replace(/&lt;color=(#[0-9a-fA-F]{6})&gt;([\s\S]*?)&lt;\/color&gt;/g, '<span style="color:$1">$2</span>').replace(/&lt;\/?(?:b|i|color[^&]*)&gt;/g, '');
function movesHTML(c) {
  if (!c.kit) return `<h3>Moves</h3><p class="small muted">Not loaded. Moves come from <b>Sync roster</b> (More → Connect account). Until then this character fights with a generic ${esc(c.role || 'Brawler')} kit in the simulator.</p>`;
  const k = parseKit(c.kit, kitTraits());
  return `<h3>Moves <span class="tag">${Math.round(k.coverage * 100)}% understood</span></h3><div class="btns"><button class="btn" data-act="copyMoves" data-id="${esc(c.id)}">Copy moves (to paste to Claude)</button></div>` + ['basic', 'special', 'ultimate', 'passive'].filter(a => k[a]).map(a => {
    const A = k[a], raw = c.kit[a];
    return `<details class="move"><summary><b>${ABIL[a]}</b> · ${esc(raw.name)}${a !== 'basic' && a !== 'passive' && raw.cost != null ? ` <span class="muted small">(${raw.cost} energy)</span>` : ''}</summary>
      <p class="small" style="white-space:pre-line">${kitText(raw.text)}</p>
      ${A.steps.length ? `<p class="small"><b>Sim does:</b><br>${A.steps.map(st => `${st.ev ? EV(st.ev) : WHEN[st.when] || ''}${esc(condText(st.cond))}${st.ops.map(o => esc(opText(o) + (o.noResist ? ' (cannot be resisted)' : ''))).join(', ')}`).join('<br>')}</p>` : ''}
      ${A.unread.length ? `<p class="small muted"><b>Not understood (skipped):</b><br>${A.unread.map(esc).join('<br>')}</p>` : ''}
      ${A.skipped.length ? `<p class="small muted">Game-mode only (skipped): ${A.skipped.length} line${A.skipped.length > 1 ? 's' : ''}</p>` : ''}</details>`;
  }).join('');
}
// plain-text copy of a character's kit and what the sim makes of each ability, for checking it by hand
ACTIONS.copyExtra = (el) => { const x = state.extras?.[+el.dataset.i]; if (x) copyKitText(x, '(' + x.status + ', id ' + x.id + ')'); };
ACTIONS.copyMoves = (el) => { const c = state.chars.find(x => x.id === el.dataset.id); if (c?.kit) copyKitText(c); };
function copyKitText(c, tag = '') {
  const m = c.max, lv = m ? `abilities ${m.basic}/${m.special}/${m.ultimate}/${m.passive}` : '', same = (a, b) => JSON.stringify(Object.values(a || {}).map(x => x.text)) === JSON.stringify(Object.values(b || {}).map(x => x.text));
  const txt = kitPlain(c, tag, c.kit) + (c.empKit ? '\n\n' + kitPlain(c, '(Empowered)', c.empKit) : '') +
    (m?.kit && !same(m.kit, c.kit) ? '\n\n' + kitPlain(c, `(Maxed, ${lv})`, m.kit) : '') + (m?.empKit && !same(m.empKit, c.empKit) ? '\n\n' + kitPlain(c, `(Empowered, maxed, ${lv})`, m.empKit) : '');
  navigator.clipboard?.writeText(txt).then(() => toast('Copied'), () => toast('Copy failed'));
}
function kitPlain(c, tag, kit) {
  const k = parseKit(kit, kitTraits()), plain = (t) => String(t || '').replace(/<\/?[a-z]+[^>]*>/gi, '');
  const txt = [`${c.name}${tag ? ' ' + tag : ''} — moves (${Math.round(k.coverage * 100)}% understood)`].concat(['basic', 'special', 'ultimate', 'passive'].filter(a => k[a]).map(a => {
    const A = k[a], raw = kit[a];
    return `\n## ${ABIL[a]}: ${raw.name}${raw.cost != null && a !== 'basic' && a !== 'passive' ? ` (${raw.cost} energy)` : ''}\n${plain(raw.text)}\n-- Sim does:\n` +
      A.steps.map(st => `${st.ev ? EV(st.ev) : WHEN[st.when] || ''}${condText(st.cond)}${st.ops.map(o => opText(o) + (o.noResist ? ' (cannot be resisted)' : '')).join(', ')}`).join('\n') +
      (A.unread.length ? `\n-- Not understood:\n${A.unread.join('\n')}` : '') + (A.skipped.length ? `\n-- Game-mode only (skipped): ${A.skipped.length}` : '');
  })).join('\n');
  return txt;
}
function kitStats() {
  const withKit = owned().filter(c => c.kit); if (!withKit.length) return null;
  const T = kitTraits(), w = state.weights; let read = 0, total = 0, modeOnly = 0; const unread = [], need = [];
  // strongest characters first, so the list and the copied lines start with the ones that matter most
  const byPower = withKit.map(c => ({ c, pw: strength(c, w) })).sort((a, b) => b.pw - a.pw);
  for (const { c, pw } of byPower) {
    const k = parseKit(c.kit, T); let miss = 0;
    for (const a of ['basic', 'special', 'ultimate', 'passive']) if (k[a]) { read += k[a].steps.length; total += k[a].steps.length + k[a].unread.length; miss += k[a].unread.length; modeOnly += k[a].skipped?.length || 0; k[a].unread.forEach(l => unread.push(`${c.name} (${a}): ${l}`));
      // a line that only makes sense with the rest of its ability (a list item, "that character", "this Bonus Attack"…): add the whole ability once
      if (k[a].unread.some(l => l.length < 45 || /^[a-z]/.test(l) || !parseAbility(l, T, a).unread.length || /\b(?:that character|this bonus attack|the tricked|the controlled|again|instead|the above)\b/i.test(l))) unread.push(`${c.name} (${a}) FULL TEXT: ${String(c.kit[a]?.text || '').replace(/<[^>]+>/g, '').replace(/\s*\n+\s*/g, ' / ')}`); }
    if (miss) need.push({ c, pw, miss });
    // the same character at max ability levels: lines a future upgrade would bring in that the sim can't read yet (they don't count toward the % above)
    if (c.max?.kit) { const mk = parseKit(c.max.kit, T), seen = new Set(Object.values(k).flatMap(x => x?.unread || []));
      for (const a of ['basic', 'special', 'ultimate', 'passive']) for (const l of mk[a]?.unread || []) if (!seen.has(l)) { seen.add(l); unread.push(`${c.name} (${a}, maxed): ${l}`); } }
  }
  return { n: withKit.length, of: owned().length, coverage: total ? read / total : 0, unread, need, modeOnly };
}
ACTIONS.copyUnread = async () => {
  const st = kitStats(); if (!st) return;
  const text = st.unread.slice(0, 180).join('\n');
  try { await navigator.clipboard.writeText(text); toast(`Copied ${Math.min(180, st.unread.length)} lines`); }
  catch { sheet(`<h2>Lines not understood</h2><textarea style="height:50dvh">${esc(text)}</textarea>`); }
};

/* ------------------------------ Simulation ------------------------------ */
// The worker fights lineups built from your roster against each other for as
// long as the app is open. Nothing leaves the device; no server, no AI calls.
const SIM_KEY = 'msf-optimizer:sim';
let simWorker = null, simRunning = false, simRate = 0, simSaveTimer = null, draftRunning = false, workerDraft = null, draftSaveTimer = null;
let simStore = (() => { try { return JSON.parse(localStorage.getItem(SIM_KEY)) || {}; } catch { return {}; } })();
// several drafts, each with its own trait filter, teams and bracket; one runs at a time
if (simStore.draftSaved || simStore.draftSnap) { // older single-draft data becomes the "All characters" draft
  simStore.drafts = { all: { saved: simStore.draftSaved, snap: simStore.draftSnap, bracket: simStore.bracket, seed: simStore.draftSeed, bracketSeed: simStore.bracketSeed } };
  for (const k of ['draftSaved', 'draftSnap', 'bracket', 'draftSeed', 'bracketSeed']) delete simStore[k];
}
function draftDefs() { const L = state.drafts?.length ? state.drafts : (state.drafts = [{ id: 'all', name: 'All characters', traits: [], mode: 'all' }]);
  if (hasMaxed() && !L.some(d => d.id === 'maxed')) L.splice(1, 0, { id: 'maxed', name: 'Everyone maxed', traits: [], mode: 'all', maxed: true }); // best teams if every character were fully upgraded
  return L; }
// the Maxed tab always shows the maxed draft; the Draft tab shows the others
function activeDraft() { const L = draftDefs(); if (tab === 'maxed') return L.find(d => d.maxed) || L[0]; const R = L.filter(d => !d.maxed); const d = R.find(d => d.id === state.activeDraft) || R[0]; return d.run ? runView(d) : d; }
const isDraftTab = () => tab === 'sim' || tab === 'maxed';
const ownRun = () => draftRunning && workerDraft === activeDraft().id; // only one draft runs at a time
function DS(id = activeDraft().id) { const d = simStore.drafts || (simStore.drafts = {}); return d[id] || (d[id] = {}); }
// the characters a draft may use: those with all (or any) of its traits
const ISO_NAMES = ['Green', 'Blue', 'Purple'];
const isoName = (v) => `${ISO_NAMES[Math.floor((v - 1) / 5)]} ${((v - 1) % 5) + 1}`; // app scale 1–15 → "Green 5", "Blue 1"…
function draftChars(def, chars) {
  if (def.run) return []; /* a run with every filter dissolved */
  if (def.fid) { const run = runOf(def); if (!run) return []; const own = runPlan(run, chars).owner; chars = chars.filter(c => own.get(c.id) === def.fid); }
  if (def.minIso) chars = chars.filter(c => (c.iso || 0) >= def.minIso);
  if (def.minRed) chars = chars.filter(c => (c.red || 0) >= def.minRed);
  if (def.minGear) chars = chars.filter(c => (c.gear || 0) >= def.minGear);
  if (def.excludeIds?.length) { const out = new Set(def.excludeIds); chars = chars.filter(c => !out.has(c.id)); } // KO'd for this draft
  if (def.exclude?.length) { const no = def.exclude.map(t => t.toLowerCase()); chars = chars.filter(c => !(c.traits || []).some(t => no.includes(t.toLowerCase()))); } // "non-MYTHIC"
  if (!def.traits?.length) return chars;
  const want = def.traits.map(t => t.toLowerCase());
  return chars.filter(c => { const have = new Set((c.traits || []).map(t => t.toLowerCase())); return def.mode === 'any' ? want.some(t => have.has(t)) : want.every(t => have.has(t)); });
}
let labResult = null;

/* ---- runs: sequential battles, each with its own filter (Any, Hero, Mystic Villains, A-Force or X-Men…).
   A character fights for one filter only: the filter with the fewest eligible characters picks first, and so on down.
   KO'd characters are shared by every filter of the run. Dissolving a filter (its last battle is done) hands its
   characters to the next filter in priority that they qualify for. Each filter drafts like an ordinary draft. ---- */
const RUN_SEP = '~';
const runOf = (def) => (state.drafts || []).find(d => d.id === def.runId && d.run);
const runLive = (run) => (run.filters || []).filter(f => !f.dissolved);
function runPlan(run, chars) {
  const live = runLive(run), elig = new Map(live.map(f => [f.id, new Set(draftChars({ ...f, excludeIds: [] }, chars).map(c => c.id))]));
  const order = [...live].sort((a, b) => elig.get(a.id).size - elig.get(b.id).size || live.indexOf(a) - live.indexOf(b)); // fewest eligible first; ties keep the order you entered them
  const owner = new Map(); for (const c of chars) { const f = order.find(f => elig.get(f.id).has(c.id)); if (f) owner.set(c.id, f.id); }
  return { order, elig, owner };
}
const fLabel = (f) => (f.name && f.name !== 'All characters' ? f.name : draftLabel(f) === 'All characters' ? 'Any' : draftLabel(f));
function runFilterDef(run, f) { return { id: run.id + RUN_SEP + f.id, runId: run.id, fid: f.id, name: `${run.name}: ${fLabel(f)}`, traits: f.traits || [], exclude: f.exclude || [], mode: f.mode || 'all', minRed: f.minRed || 0, minGear: f.minGear || 0, minIso: f.minIso || 0, excludeIds: run.excludeIds || [], maxTeams: f.maxTeams || 0 }; }
function runView(run) { const live = runLive(run); if (!live.length) return run; let f = live.find(f => f.id === run.view); if (!f) { f = runPlan(run, simInput().chars).order[0]; run.view = f.id; } return runFilterDef(run, f); }
// any draft id, including a run's filter ("run~filter")
function defById(id) { const [rid, fid] = String(id).split(RUN_SEP); const d = draftDefs().find(x => x.id === rid); if (!fid || !d?.run) return d; const f = d.filters.find(x => x.id === fid); return f ? runFilterDef(d, f) : null; }
// after filters change (dissolved, restored, edited): drafts whose characters changed start over; the others keep their teams
function runReset(run, before) {
  const chars = simInput().chars, after = runPlan(run, chars).owner, changed = new Set();
  for (const c of chars) if (before.get(c.id) !== after.get(c.id)) { if (before.get(c.id)) changed.add(before.get(c.id)); if (after.get(c.id)) changed.add(after.get(c.id)); }
  for (const fid of changed) { const id = run.id + RUN_SEP + fid; if (simStore.drafts) delete simStore.drafts[id]; if (workerDraft === id) workerDraft = null; }
  return changed;
}
function runPanel(act) {
  const run = runOf(act) || (act.run ? act : null); if (!run) return '';
  const chars = simInput().chars, plan = runPlan(run, chars), gone = (run.filters || []).filter(f => f.dissolved);
  const cnt = (f) => chars.filter(c => plan.owner.get(c.id) === f.id && !(run.excludeIds || []).includes(c.id)).length;
  return `<p class="small muted" style="margin:6px 0 4px">Battles in this run, in pick order (fewest eligible characters picks first). Each character fights for one filter only. Tap one to see its teams.</p>
    <div class="chips">${plan.order.map((f, i) => `<span class="chip ${f.id === act.fid ? 'on' : ''}" data-act="runView" data-id="${esc(f.id)}">#${i + 1} ${esc(fLabel(f))} <span class="muted">${cnt(f)}</span></span>`).join('')}
    ${gone.map(f => `<span class="chip" style="text-decoration:line-through;opacity:.6" data-act="runRestore" data-id="${esc(f.id)}" title="tap to bring back">${esc(fLabel(f))}</span>`).join('')}</div>
    ${act.fid ? `<p class="small muted" style="margin:6px 0 8px"><b style="color:var(--text)">${esc(fLabel(act))}</b>: ${plan.elig.get(act.fid)?.size || 0} characters qualify, ${cnt({ id: act.fid })} are left for it after higher-priority filters pick. · <a href="#" data-act="runDissolve" onclick="return false">dissolve this filter</a> (its last battle is done: its characters go to the next filter they qualify for)</p>` : '<p class="small muted">Every filter is dissolved. Tap a crossed-out one to bring it back.</p>'}
    <p class="small muted" style="margin:0 0 8px">${gone.length ? 'Crossed out = dissolved (tap to bring back). ' : ''}<a href="#" data-act="runEdit" onclick="return false">edit run</a> · <a href="#" data-act="draftDelete" onclick="return false">delete this run</a></p>`;
}
ACTIONS.runView = (el) => { const run = runOf(activeDraft()) || draftDefs().find(d => d.id === state.activeDraft); if (!run || run.view === el.dataset.id && activeDraft().fid === el.dataset.id) return; const was = draftRunning; draftPause(); run.view = el.dataset.id; persist(); if (was) draftStart(); render(); };
function runChange(run, fn, msg) {
  const was = draftRunning || state.draftAuto; draftPause();
  const before = runPlan(run, simInput().chars).owner; fn(); const changed = runReset(run, before);
  persist(); simSaveNow(); if (msg) toast(msg(changed)); if (was && runLive(run).length) draftStart(); render();
}
ACTIONS.runDissolve = () => { const act = activeDraft(), run = runOf(act); if (!run) return; const f = run.filters.find(x => x.id === act.fid);
  runChange(run, () => { f.dissolved = true; run.view = runPlan(run, simInput().chars).order[0]?.id; }, (ch) => `${fLabel(f)} dissolved${ch.size > 1 ? `: its characters moved to ${[...ch].filter(id => id !== f.id).map(id => fLabel(run.filters.find(x => x.id === id))).join(', ')}` : ''}`); };
ACTIONS.runRestore = (el) => { const run = runOf(activeDraft()) || draftDefs().find(d => d.id === state.activeDraft); const f = run?.filters.find(x => x.id === el.dataset.id); if (!f || !confirm(`Bring back the ${fLabel(f)} filter? Its characters move back to it.`)) return;
  runChange(run, () => { f.dissolved = false; run.view = f.id; }, () => `${fLabel(f)} is back`); };
// creating / editing a run: a name and its filters (each set up with the same sheet as a draft filter)
let nr = null;
function runSheet() {
  const chars = simInput().chars, plan = runPlan({ filters: nr.filters }, chars);
  sheet(`<h2>${nr.id ? 'Edit run' : 'New run'}</h2>
    <p class="small muted">For game modes with several battles in a row where KO'd characters stay out. Add one filter per kind of battle (Any, Hero, Mystic Villains, A-Force or X-Men…). Each character is used by one filter only: the filter with the fewest eligible characters picks first.</p>
    <label class="f">Name</label><input data-act="nrName" value="${esc(nr.name || '')}" placeholder="e.g. Incursion run">
    <div class="list" style="margin-top:10px">${nr.filters.length ? nr.filters.map((f, i) => `<div class="row between" style="padding:8px 2px;border-bottom:1px solid var(--line)"><span>${f.dissolved ? '<s>' : ''}${esc(fLabel(f))}${f.dissolved ? '</s> <span class="muted small">dissolved</span>' : ''} <span class="muted small">${plan.elig.get(f.id)?.size ?? draftChars({ ...f, excludeIds: [] }, chars).length} qualify${f.dissolved ? '' : ` · pick #${plan.order.indexOf(f) + 1}`}</span></span>
      <span class="row" style="gap:6px"><button class="btn" data-act="nrEditF" data-i="${i}">Edit</button><button class="btn" data-act="nrDelF" data-i="${i}">✕</button></span></div>`).join('') : '<p class="small muted">No filters yet.</p>'}</div>
    <div class="btns"><button class="btn block" data-act="nrAddF">+ Add a filter</button></div>
    <div class="btns"><button class="btn primary block" data-act="nrSave" ${nr.filters.length ? '' : 'disabled'}>${nr.id ? 'Save run' : 'Create run'}</button></div>`);
}
ACTIONS.runNew = () => { nr = { name: '', filters: [] }; runSheet(); };
ACTIONS.runEdit = () => { const run = runOf(activeDraft()) || draftDefs().find(d => d.id === state.activeDraft); if (!run) return; nr = JSON.parse(JSON.stringify({ id: run.id, name: run.name, filters: run.filters })); runSheet(); };
ACTIONS.nrName = (el) => { nr.name = el.value.trim(); };
ACTIONS.nrAddF = () => { nd = { traits: [], exclude: [], mode: 'all', name: '', minIso: 0, minRed: 0, minGear: 0, forRun: true }; draftSheet(); };
ACTIONS.nrEditF = (el) => { const f = nr.filters[+el.dataset.i]; nd = { ...JSON.parse(JSON.stringify(f)), name: f.name === draftLabel(f) ? '' : f.name, forRun: true, idx: +el.dataset.i }; draftSheet(); };
ACTIONS.nrDelF = (el) => { nr.filters.splice(+el.dataset.i, 1); runSheet(); };
ACTIONS.nrSave = () => {
  if (!nr.filters.length) return;
  const was = draftRunning || state.draftAuto; draftPause();
  let run = nr.id && draftDefs().find(d => d.id === nr.id);
  if (run) { const before = runPlan(run, simInput().chars).owner; const keep = new Set(nr.filters.map(f => f.id));
    for (const f of run.filters) if (!keep.has(f.id) && simStore.drafts) delete simStore.drafts[run.id + RUN_SEP + f.id];
    for (const f of nr.filters) { const old = run.filters.find(x => x.id === f.id); if (old && JSON.stringify([old.traits, old.exclude, old.mode, old.minRed, old.minIso, old.minGear]) !== JSON.stringify([f.traits, f.exclude, f.mode, f.minRed, f.minIso, f.minGear]) && simStore.drafts) delete simStore.drafts[run.id + RUN_SEP + f.id]; }
    run.name = nr.name || run.name; run.filters = nr.filters; runReset(run, before); if (String(workerDraft).startsWith(run.id + RUN_SEP)) workerDraft = null; }
  else { run = { id: 'r' + Date.now().toString(36), run: true, name: nr.name || 'Run', filters: nr.filters, excludeIds: [] }; draftDefs().push(run); }
  state.activeDraft = run.id; nr = null; state.draftAuto = true; persist(); simSaveNow(); closeSheet(); draftStart(); render();
  if (!was) toast('Drafting started');
};

function simInput(maxed = false) {
  if (maxed) return maxedInput();
  const chars = owned().map(c => ({ id: c.id, name: c.name, strength: strength(c, state.weights), role: c.role || 'Brawler',
    traits: expandTraits(c.traits || [], state.traitRules).all, kit: c.kit || null, empKit: c.empKit || null, stats: c.stats || null, isoClass: c.isoClass || null, abil: c.abilities || null, iso: num(c.iso), gear: num(c.gear), red: Math.min(num(c.red), num(c.yellow)) })); // a red star only counts under a yellow one
  const teams = allTeams(state).map(t => ({ id: t.id, name: t.name, coreIds: t.coreIds, altIds: t.altIds, synergy: t.synergy ?? 0.3 }));
  // fingerprint of everything a fight depends on: any change (a sync with new stats, power, moves, traits or teams) restarts the sims
  const hash = JSON.stringify([chars.map(c => [c.id, Math.round(c.strength), c.stats || 0, c.isoClass || 0, c.role, c.traits, c.kit ? Object.values(c.kit).map(a => [a.text, a.start, a.cost]) : 0, c.empKit ? Object.values(c.empKit).map(a => a.text) : 0]), teams.map(t => [t.id, t.coreIds, t.altIds, t.synergy])]);
  let h = 0; for (let i = 0; i < hash.length; i++) h = (h * 31 + hash.charCodeAt(i)) | 0;
  const extras = state.extras || [];
  for (const x of extras) for (const a of Object.values(x.kit || {})) for (let i = 0; i < a.text.length; i++) h = (h * 31 + a.text.charCodeAt(i)) | 0;
  return { chars, teams, hash: h, extras };
}
// every owned character as the game says it would be fully upgraded (max level, gear and abilities, 7+7 stars, max ISO-8 of its class).
// Its fingerprint covers only who is owned and those maxed numbers, so a sync with new levels or gear leaves the maxed draft alone.
function maxedInput() {
  const base = simInput(false), byId = new Map(owned().map(c => [c.id, c]));
  const chars = base.chars.map(x => { const m = byId.get(x.id)?.max; return m ? { ...x, strength: num(m.power) || x.strength, kit: m.kit || x.kit, empKit: m.empKit || x.empKit, stats: m.stats, isoClass: m.isoClass || x.isoClass,
    abil: { basic: m.basic, special: m.special, ultimate: m.ultimate, passive: m.passive }, iso: num(m.iso8) || x.iso, red: 7 } : x; });
  const hash0 = JSON.stringify([chars.map(c => [c.id, Math.round(c.strength), c.stats || 0, c.isoClass || 0, c.role, c.traits, c.kit ? Object.values(c.kit).map(a => [a.text, a.start, a.cost]) : 0]), base.teams.map(t => [t.id, t.coreIds, t.altIds])]);
  let h = 0; for (let i = 0; i < hash0.length; i++) h = (h * 31 + hash0.charCodeAt(i)) | 0;
  return { chars, teams: base.teams, hash: h, extras: base.extras };
}
const hasMaxed = () => owned().some(c => c.max);
// roster changes reset the sims and drafts, but not the maxed draft: it keeps its own fingerprint
function simStoreReset() { const keep = simStore.drafts?.maxed; simStore = {}; if (keep) simStore.drafts = { maxed: keep }; }
function simSaveNow() { try { localStorage.setItem(SIM_KEY, JSON.stringify(simStore)); } catch { /* quota: skip */ } }
function simEnsure() {
  if (simWorker) return;
  const inp = simInput();
  const stale = simStore.hash !== undefined && simStore.hash !== inp.hash;
  if (stale) { simStoreReset(); toast('Roster changed: the draft starts over with the new data'); }
  simStore.hash = inp.hash;
  simWorker = new Worker(new URL(`./sim-worker.js?v=${APP_VERSION}`, import.meta.url), { type: 'module' }); workerDraft = null; draftRunning = false;
  simWorker.onerror = (e) => { if (draftRunning) draftFail(`Worker error: ${e.message || 'unknown'}${e.lineno ? ` (${(e.filename || '').split('/').pop()}:${e.lineno})` : ''}`); };
  simWorker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'hello') { if (m.v !== APP_VERSION) draftFail(`The app is only part-way through updating: the screen is v${APP_VERSION} but the draft engine is v${m.v}, so new draft settings won't work yet. Close Squad Lab completely (swipe it away), wait a minute, and reopen it.`); }
    else if (m.type === 'progress') { simStore.snap = m.snap; simRate = m.rate; if (tab === 'sim') updateSimLive(); }
    else if (m.type === 'saved') { simStore.saved = m.data; simSaveNow(); }
    else if (m.type === 'matchup') { labResult = m; if (tab === 'sim') render(); }
    else if (m.type === 'draftError') { draftFail(`Error: ${m.message}\nFight: ${m.fight}\nStep: ${m.status}\n${m.stack}`); }
    else if ((m.type === 'draft' || m.type === 'draftSaved') && staleDraft.has(m.id)) { /* from before a KO change: dropped until the worker restarts that draft */ }
    else if (m.type === 'draft') {
      draftLastMsg = Date.now(); if (draftProblem?.stuck) draftProblem = null; if (m.runaways) draftRunaways = m.runaways;
      const d = DS(m.id), shown = m.id === activeDraft().id; d.snap = m.snap;
      { const lim = defById(m.id)?.maxTeams || 0; if (lim && m.snap.locked.length > lim && workerDraft === m.id && Date.now() - (draftMaxSent[m.id] || 0) > 3000) { draftMaxSent[m.id] = Date.now(); simWorker.postMessage({ cmd: 'draftMax', id: m.id, n: lim }); } } // the engine missed the Max teams setting: send it again
      { const now = Date.now(); if (draftPace.id === m.id && draftPace.t && now > draftPace.t && m.snap.fights >= draftPace.f) { const r = (m.snap.fights - draftPace.f) / ((now - draftPace.t) / 1000); draftPace.rate = draftPace.rate ? draftPace.rate * 0.7 + r * 0.3 : r; } Object.assign(draftPace, { id: m.id, t: now, f: m.snap.fights }); }
      if (m.snap.done && !m.snap.drafting && m.snap.version && d.bracket?.version !== m.snap.version && !bracketPending) { bracketRun(true, m.snap.version, m.id); if (shown) refreshBracket(); }
      if (isDraftTab() && shown) updateDraftLive();
    }
    else if (m.type === 'draftInputs') { staleDraft.delete(m.id); if (draftInitMsg?.id === m.id) Object.assign(draftInitMsg, { field: m.field, starts: m.starts }); }
    else if (m.type === 'draftSaved') { DS(m.id).saved = m.data; simSaveNow(); }
    else if (m.type === 'bracket') { bracketPending = false; DS(m.id).bracket = { ...m.data, version: bracketVersion }; simSaveNow(); if (m.id === activeDraft().id) refreshBracket(); }
  };
  simWorker.postMessage({ cmd: 'speed', speed: state.simSpeed || 'normal' });
  simWorker.postMessage({ cmd: 'init', extras: inp.extras, chars: inp.chars, teams: inp.teams, saved: simStore.saved, seed: Date.now() % 1e9, setSize: state.lineupSize || 8 });
}
function simStart() {
  if (!owned().length) return toast('Add characters first');
  simEnsure(); simWorker.postMessage({ cmd: 'start' }); simRunning = true;
  clearInterval(simSaveTimer); simSaveTimer = setInterval(() => simWorker?.postMessage({ cmd: 'save' }), 5000);
}
function simPause() { simRunning = false; simWorker?.postMessage({ cmd: 'pause' }); simWorker?.postMessage({ cmd: 'save' }); clearInterval(simSaveTimer); }
function draftStart() {
  if (!owned().length) return toast('Add characters first');
  draftLastMsg = Date.now(); draftProblem = null;
  simEnsure();
  const def = activeDraft();
  if (workerDraft !== def.id) {
    const inp = simInput(!!def.maxed), chars = draftChars(def, inp.chars);
    if (def.maxed) { const d = DS(def.id); if (d.mhash !== undefined && d.mhash !== inp.hash) { for (const k of ['saved', 'snap', 'bracket']) delete d[k]; toast('New characters or new maxed numbers: the maxed draft starts over'); } d.mhash = inp.hash; }
    if (chars.length < 5) { draftRunning = false; return toast(`Only ${chars.length} characters match this draft's filter; it needs at least 5.`); }
    if (workerDraft) simWorker.postMessage({ cmd: 'draftPause' }); // saves the other draft first
    const init = { cmd: 'draftInit', extras: inp.extras, id: def.id, chars, teams: inp.teams, maxTeams: def.maxTeams || 0, saved: DS().saved || null, seed: DS().seed || (DS().seed = (Date.now() % 1e9) | 0) };
    draftInitMsg = init; simWorker.postMessage(init);
    workerDraft = def.id;
  }
  if (simRunning) { simPause(); state.simAuto = false; _persist(); toast('Evolution paused while drafting'); }
  simWorker.postMessage({ cmd: 'draftStart' }); draftRunning = true;
  clearInterval(draftSaveTimer); draftSaveTimer = setInterval(() => simWorker?.postMessage({ cmd: 'draftSave' }), 5000);
}
function draftPause() { draftRunning = false; draftPace.rate = 0; draftPace.t = 0; clearInterval(draftSaveTimer); simWorker?.postMessage({ cmd: 'draftPause' }); }
function simReset() { // the evolution search only: drafts are kept
  simPause(); const wasDraft = draftRunning; draftPause(); simWorker?.terminate(); simWorker = null;
  simStore = { hash: simStore.hash, drafts: simStore.drafts }; labResult = null; simSaveNow(); if (wasDraft) draftStart();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) simWorker?.postMessage({ cmd: 'save' }); });

// If roster/teams change while the sim exists, restart it on the new data.
const _persist = persist;
function simRosterChanged() {
  // nothing a fight depends on changed (e.g. a sync with identical data): keep the current draft and sims running
  if (simStore.hash === undefined || simInput().hash === simStore.hash) return false;
  const wasDraft = draftRunning || state.draftAuto, wasSim = simRunning;
  clearInterval(simSaveTimer); clearInterval(draftSaveTimer);
  simWorker?.terminate(); simWorker = null; simRunning = false; draftRunning = false; bracketPending = false;
  const had = !!(DS().saved?.locked?.length || simStore.snap);
  simStoreReset(); labResult = null; simSaveNow();
  if (had) toast('Roster changed: the draft starts over with the new data');
  if (wasDraft && owned().length) draftStart(); else if (wasSim) simStart();
  return had;
}

function simTeamMult(teamId) {
  const t = simStore.snap?.teams?.find(x => x.teamId === teamId);
  return t ? ` · sim ×${t.mult.toFixed(2)}` : '';
}

function lineupChips(names) { return `<div class="chips">${names.map(n => `<span class="chip">${esc(n)}</span>`).join('')}</div>`; }

function draftCards(title) {
  const speed = state.simSpeed || 'normal';
  return `  <div class="card"><h2>${title}</h2>
    ${draftPicker()}
    <details class="move"><summary class="small muted">How the draft works</summary><p class="small muted" style="margin-top:6px">Finds your single best 5, locks them, then the best 5 from who's left, and so on until everyone is placed. Each team is found by hill climbing: swap one member, or swap 2–3 for more of a trait the team already has (so 2 Gammas can become 5), keeping a change only if it wins more against that tier's other possible teams. Power shown is the in-game power of the five added up. Once every team is placed it keeps running: each team is challenged in turn with fresh luck, and only replaced if a better one wins twice. A replacement re-drafts the teams below it, since their pool changed. "Held N challenges" is how often a team has survived.</p></details>
    <div class="chips">${['eco', 'normal', 'max'].map(sp => `<span class="chip ${sp === speed ? 'on' : ''}" data-act="simSpeed" data-s="${sp}">${sp}</span>`).join('')}</div>
    <div class="row between" style="gap:10px"><div class="small muted" id="draft-count" style="flex:1;min-width:0">${draftCountText()}</div>
      <div class="row" style="gap:6px;flex-shrink:0;white-space:nowrap">${ownRun() ? '<button class="btn" data-act="draftPause">Pause</button>' : `<button class="btn primary" data-act="draftStart">${DS().saved?.locked?.length ? 'Resume' : 'Start draft'}</button>`}
      ${DS().saved?.locked?.length || DS().snap?.locked?.length ? '<button class="btn" data-act="draftRedo">Reset</button>' : ''}</div></div>
    <div id="draft-box">${draftBody()}</div></div>

  <div class="card" id="bracket-card">${bracketCard()}</div>
`;
}
// best teams if every character you own were fully upgraded; only changes when you unlock someone
function viewMaxed() {
  if (!owned().length) return emptyState();
  if (!hasMaxed()) return `<div class="card"><h2>Maxed draft</h2><p class="small muted">This drafts your best teams as if every character you own were fully upgraded, using the game's own maxed numbers. Sync your roster once (More → Connect → Sync roster) to load them.</p></div>`;
  return draftCards('Maxed: your best teams if everyone were fully upgraded');
}
function viewSim() {
  if (!owned().length) return emptyState();
  const snap = simStore.snap;
  const speed = state.simSpeed || 'normal';
  const lineups = snap?.lineups || [];
  const top = lineups.slice(0, 15);
  const labOpts = labOptions();
  return `${draftCards('Draft: your best team, then the next best without them')}
  <div class="card"><h2>Matchup lab</h2>
    <p class="small muted">Pick any characters for each side (tap a slot), or fill a side from a saved team, then pit them against each other 1,000 times and see how much power one would need to break even with the other.</p>
    ${['A', 'B'].map(sd => labSide(sd, labOpts)).join('')}
    <div class="btns"><button class="btn primary grow" data-act="labRun">Run 1,000 fights</button><button class="btn grow" data-act="labWatch">Watch one fight</button></div>
    ${labResult ? labText(labResult) : ''}</div>

  <details class="card move" data-act="evoToggle" data-on="toggle" ${state.evoOpen ? 'open' : ''}><summary><b>Evolution search</b> <span class="small muted">(the older, always-on search; optional)</span></summary>
<div>
    <div class="row between"><div><b id="sim-status">${simRunning ? 'Running' : snap ? 'Paused' : 'Not started'}</b>
      <div class="small muted" id="sim-count">${simCountText()}</div></div>
      ${simRunning ? '<button class="btn" data-act="simPause">Pause</button>' : `<button class="btn primary" data-act="simStart">${snap ? 'Resume' : 'Start'}</button>`}</div>
    <div class="chips">${['eco', 'normal', 'max'].map(sp => `<span class="chip ${sp === speed ? 'on' : ''}" data-act="simSpeed" data-s="${sp}">${sp}</span>`).join('')}
      <span class="chip" data-act="simReset">reset</span><span class="chip" data-act="simHelp">how it works</span></div>
    <p class="small muted">Your lineups fight each other nonstop while the app is open and on screen. Phones pause it when you switch away; progress is saved and resumes. "eco" is easiest on battery.</p></div>

  <div style="margin-top:12px"><h2>Best teams found so far</h2>
    <p class="small muted">The proven winners: only lineups with 60+ fights, ranked by a score that subtracts the luck margin, so a team can't get here on a hot streak. This list changes slowly. "Top 10 for N gens" counts how many generations it has held a top-10 spot.</p>
    <div id="sim-progress">${simProgress(snap)}</div>
    <div class="list" id="sim-best">${snap?.best?.length ? snap.best.map(simRow).join('') : '<p class="muted small">Appears once lineups have 60+ fights each (a few thousand fights in total).</p>'}</div></div>

  <div style="margin-top:12px"><h2>Everything being tested (live)</h2>
    <p class="small muted">The whole pool, including new mutations still being tried out, so this list moves around a lot. Scores are Elo minus the luck margin. <b>×N</b> = fights like a no-synergy team with N× its power (above 1 means synergy and composition are carrying it). Includes your best version of each team, pure "power stacks" (strongest 5, no synergy) as a control, and combinations the sim discovered by mutating winners.</p>
    <div class="list" id="sim-board">${top.length ? top.map(simRow).join('') : '<p class="muted">Press Start.</p>'}</div></div>

  <div style="margin-top:12px"><h2>What synergy is worth</h2>
    <p class="small muted">Backed out of the results with raw power factored away. ×N = lineups built around this team fight like a synergy-free team with N× their power (the "power stacks" are the ×1.00 baseline).</p>
    <table class="w" id="sim-teams">${simTeamsRows(snap)}</table></div></details>`;
}
/* ---- several drafts: each limited to characters with chosen traits (e.g. Cosmic, or Global + Hero) ---- */
const draftLabel = (def) => [def.traits?.length ? def.traits.join(def.mode === 'any' ? ' / ' : ' + ') : '', def.exclude?.length ? 'not ' + def.exclude.join(', not ') : '', def.minRed ? `${def.minRed}★ red+` : '', def.minGear ? `G${def.minGear}+` : '', def.minIso ? `ISO ${isoName(def.minIso)}+` : ''].filter(Boolean).join(' · ') || 'All characters';
// characters that can't fight in this draft (KO'd in a mode where KOs carry over): searchable, each removable
let koQuery = '';
function koMatches(def) {
  const q = koQuery.trim().toLowerCase(); if (!q) return '';
  const out = new Set(def.excludeIds || []);
  const run = runOf(def), all = simInput().chars;
  const pool = run ? all.filter(c => run.filters.some(f => draftChars({ ...f, excludeIds: [] }, all).some(x => x.id === c.id))) : draftChars({ ...def, excludeIds: [] }, all);
  const list = pool.filter(c => !out.has(c.id) && c.name.toLowerCase().includes(q)).slice(0, 8);
  return list.length ? list.map(c => `<div class="row" style="padding:6px 2px;border-bottom:1px solid var(--line);cursor:pointer" data-act="koAdd" data-id="${esc(c.id)}">${esc(c.name)} <span class="muted small" style="margin-left:auto">tap to mark KO'd</span></div>`).join('') : '<p class="small muted">No match in this draft.</p>';
}
function koPicker(def) {
  const ids = def.excludeIds || [], name = (id) => state.chars.find(c => c.id === id)?.name || id;
  return `<details ${ids.length || koQuery ? 'open' : ''} style="margin:6px 0 8px"><summary class="small">Unavailable characters (KO'd)${ids.length ? ` · ${ids.length}` : ''}</summary>
    <p class="small muted" style="margin:6px 0">For modes where a KO'd character stays out for later fights. They're left out of this ${runOf(def) ? 'whole run (every filter)' : 'draft only'}; teams drafted before the first one that used them are kept. Quicker: tap <b>KO'd</b> on a drafted team to mark all five, or double-tap one character in a team.</p>
    <input type="search" id="koFind" data-act="koFind" data-on="input" value="${esc(koQuery)}" placeholder="Search a character to mark KO'd">
    <div id="koList">${koMatches(def)}</div>
    ${ids.length ? `<div class="chips" style="margin-top:8px">${ids.map(id => `<span class="chip" style="border-color:var(--bad)" data-act="koRemove" data-id="${esc(id)}">${esc(name(id))} ✕</span>`).join('')}<span class="chip" data-act="koClear">Clear all</span></div>` : ''}</details>`;
}
ACTIONS.koFind = (el) => { koQuery = el.value; const box = document.getElementById('koList'); if (box) { box.innerHTML = koMatches(activeDraft()); bind(box); } };
const staleDraft = new Set(); // drafts whose worker updates predate a KO change
const koOwner = (def) => runOf(def) || def; // a run's KO list is shared by all its filters
// mark characters KO'd straight from a drafted team (the KO button, or a double tap on one character); Undo puts the teams back
function koMark(ids) {
  const def = activeDraft(); if (def.maxed) return;
  const o = koOwner(def), prev = [...(o.excludeIds || [])], add = ids.filter(id => !prev.includes(id));
  if (!add.length) return toast(ids.length > 1 ? 'Already marked KO\'d' : 'Already KO\'d');
  const keys = o.run ? o.filters.map(f => o.id + RUN_SEP + f.id) : [def.id], before = JSON.stringify(keys.map(k => [k, simStore.drafts?.[k] || null]));
  o.excludeIds = [...prev, ...add]; koChanged(def);
  const nm = (id) => state.chars.find(c => c.id === id)?.name || id;
  toast(`${add.length === 1 ? nm(add[0]) : add.length + ' characters'} marked KO'd`, () => {
    draftPause(); o.excludeIds = prev; const d = simStore.drafts || (simStore.drafts = {});
    for (const [k, v] of JSON.parse(before)) { if (v) d[k] = v; else delete d[k]; if (workerDraft === k) { workerDraft = null; staleDraft.add(k); } }
    koChanged(def); toast('KO undone');
  });
}
ACTIONS.koTeam = (el, e) => { e?.stopPropagation(); koMark(el.dataset.ids.split(',')); };
// one tap opens the character, two quick taps mark them KO'd
let charTap = null;
ACTIONS.draftChar = (el, e) => {
  e?.stopPropagation(); const id = el.dataset.id;
  if (charTap?.id === id) { clearTimeout(charTap.t); charTap = null; return koMark([id]); }
  if (charTap) clearTimeout(charTap.t);
  charTap = { id, t: setTimeout(() => { charTap = null; openChar(id); }, 300) };
};
function koChanged(def) {
  const auto = draftRunning || state.draftAuto; draftPause();
  const own = koOwner(def), out = new Set(own.excludeIds || []);
  for (const id of own.run ? own.filters.map(f => own.id + RUN_SEP + f.id) : [def.id]) {
    const d = DS(id);
    for (const k of ['saved', 'snap']) { const L = d[k]?.locked; if (L) { const i = L.findIndex(t => t.ids.some(x => out.has(x))); if (i >= 0) L.length = i; } }
    delete d.bracket; if (workerDraft === id) { workerDraft = null; staleDraft.add(id); } // re-sent with the new pool; its in-flight updates are old
  }
  persist(); simSaveNow(); if (auto) draftStart(); render();
}
ACTIONS.koAdd = (el) => { const def = activeDraft(), o = koOwner(def), id = el.dataset.id; o.excludeIds = [...new Set([...(o.excludeIds || []), id])]; koQuery = ''; toast(`${state.chars.find(c => c.id === id)?.name || id} marked KO'd`); koChanged(def); };
ACTIONS.koRemove = (el) => { const def = activeDraft(), o = koOwner(def); o.excludeIds = (o.excludeIds || []).filter(x => x !== el.dataset.id); koChanged(def); };
ACTIONS.koClear = () => { const def = activeDraft(), o = koOwner(def); o.excludeIds = []; koChanged(def); };
function draftPicker() {
  const inp = simInput(), act = activeDraft();
  const curId = act.runId || act.id;
  const chips = act.maxed ? '' : draftDefs().filter(d => !d.maxed).map(d => `<span class="chip ${d.id === curId ? 'on' : ''}" data-act="draftSwitch" data-id="${esc(d.id)}">${d.run ? '⟳ ' : ''}${esc(d.name || draftLabel(d))} <span class="muted">${d.run ? runLive(d).length + ' filters' : draftChars(d, inp.chars).length}</span></span>`).join('');
  return `${act.maxed ? '' : `<div class="chips">${chips}<span class="chip" data-act="draftNew">+ New draft</span><span class="chip" data-act="runNew">+ New run</span></div>`}
    ${act.runId || act.run ? runPanel(act) : ''}
    <div style="display:flex;align-items:center;gap:8px;margin:6px 0"><label class="small muted" for="draftMaxSel">Max teams</label><select id="draftMaxSel" data-act="draftMax" data-on="change" style="width:auto"><option value="0">All possible</option>${[1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20].map(n => `<option value="${n}" ${act.maxTeams === n ? 'selected' : ''}>Best ${n}</option>`).join('')}</select></div>
    ${!act.runId && !act.run && (act.traits?.length || act.exclude?.length || act.minIso || act.minRed || act.minGear) ? `<p class="small muted" style="margin:4px 0 8px">Only characters with ${[act.traits?.length ? `${act.mode === 'any' ? 'any' : 'all'} of: <b style="color:var(--text)">${esc(act.traits.join(', '))}</b>` : '', act.exclude?.length ? `none of: <b style="color:var(--text)">${esc(act.exclude.join(', '))}</b>` : '', act.minRed ? `<b style="color:var(--text)">${act.minRed}+ red stars</b> (each backed by a yellow star)` : '', act.minGear ? `gear tier <b style="color:var(--text)">${act.minGear}</b> or higher` : '', act.minIso ? `ISO-8 at <b style="color:var(--text)">${isoName(act.minIso)}</b> or higher` : ''].filter(Boolean).join(', and ')} · <a href="#" data-act="draftEdit" onclick="return false">edit filter</a> · <a href="#" data-act="draftDelete" onclick="return false">delete this draft</a></p>` : ''}
    ${act.maxed ? `<p class="small muted" style="margin:4px 0 8px">Every character you own as the game says it would be fully upgraded: max level, gear and abilities (with the moves at those levels), 7 yellow and 7 red stars, and max ISO-8 in the class it uses now. These teams only change when you unlock someone. Each team shows its maxed power and where it is today.</p>` : ''}
    ${act.maxed || act.run ? '' : koPicker(act)}`;
}
const draftMaxSent = {};
let nd = null; // the draft being created or edited
function draftTraitCounts() {
  const m = new Map(); for (const c of simInput().chars) for (const t of c.traits || []) m.set(t, (m.get(t) || 0) + 1);
  return [...m].filter(([, n]) => n >= 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
function draftSheet() {
  const n = draftChars(nd, simInput().chars).length, q = (nd.q || '').toLowerCase();
  const list = draftTraitCounts().filter(([t]) => !q || t.toLowerCase().includes(q) || nd.traits.includes(t) || nd.exclude?.includes(t));
  sheet(`<h2>${nd.forRun ? (nd.idx != null ? 'Edit filter' : 'Add a filter') : nd.id ? 'Edit draft filter' : 'New draft'}</h2>
    <p class="small muted">${nd.forRun ? 'Leave every trait off for an "Any" battle. For "A-Force or X-Men", pick both and choose \u201cany of them\u201d. ' : ''}Pick the traits, red stars, gear tier and/or ISO-8 level a character needs to be in this draft. Tap a trait once to require it, twice to exclude it (\u201cnon-Mythic\u201d), three times to clear it. Each draft keeps its own teams and bracket; only one runs at a time.</p>
    <label class="f">Name (optional)</label><input data-act="ndName" value="${esc(nd.name || '')}" placeholder="${esc(draftLabel(nd))}">
    <div class="chips" style="margin-top:10px"><span class="chip ${nd.mode !== 'any' ? 'on' : ''}" data-act="ndMode" data-m="all">must have all picked traits</span><span class="chip ${nd.mode === 'any' ? 'on' : ''}" data-act="ndMode" data-m="any">any of them</span></div>
    <label class="f">Minimum red stars <span class="muted">(a red star only counts if the yellow star is there too)</span></label><select data-act="ndRed" data-on="change"><option value="0">Any</option>${[1, 2, 3, 4, 5, 6, 7].map(n => `<option value="${n}" ${nd.minRed === n ? 'selected' : ''}>${n} red star${n > 1 ? 's' : ''}${n < 7 ? ' or more' : ''}</option>`).join('')}</select>
    <label class="f">Minimum gear tier</label><select data-act="ndGear" data-on="change"><option value="0">Any</option>${Array.from({ length: Math.max(19, num(state.caps?.gear)) - 1 }, (_, i) => i + 2).map(g => `<option value="${g}" ${nd.minGear === g ? 'selected' : ''}>Gear tier ${g} or higher (${simInput().chars.filter(c => (c.gear || 0) >= g).length})</option>`).join('')}</select>
    <label class="f">Minimum ISO-8 level</label><select data-act="ndIso" data-on="change"><option value="0">Any</option>${Array.from({ length: 15 }, (_, i) => `<option value="${i + 1}" ${nd.minIso === i + 1 ? 'selected' : ''}>${isoName(i + 1)} or higher</option>`).join('')}</select>
    <p><b>${n}</b> characters match${nd.traits.length || nd.exclude?.length ? ': ' + esc(draftLabel(nd)) : ''}${n < 5 ? ' <span style="color:var(--bad)">(needs 5+)</span>' : ''}</p>
    <input data-act="ndFind" data-on="input" value="${esc(nd.q || '')}" placeholder="Find a trait (Cosmic, Global, City, Hero, Villain…)">
    <div class="chips" style="margin-top:8px;max-height:40vh;overflow:auto">${list.map(([t, c]) => `<span class="chip ${nd.traits.includes(t) ? 'on' : ''}" ${nd.exclude?.includes(t) ? 'style="border-color:var(--bad);color:var(--bad);text-decoration:line-through"' : ''} data-act="ndTrait" data-t="${esc(t)}">${nd.exclude?.includes(t) ? 'not ' : ''}${esc(t)} <span class="muted">${c}</span></span>`).join('')}</div>
    ${nd.forRun ? `<div class="btns"><button class="btn primary block" data-act="ndSave" ${n < 1 ? 'disabled' : ''}>${nd.idx != null ? 'Save filter' : 'Add filter'}</button><button class="btn block" data-act="ndBack">Back</button></div>` : `<div class="btns"><button class="btn primary block" data-act="ndSave" ${n < 5 || (!nd.traits.length && !nd.exclude?.length && !nd.minIso && !nd.minRed && !nd.minGear) ? 'disabled' : ''}>${nd.id ? 'Save and restart this draft' : 'Create and start drafting'}</button></div>`}`);
  if (nd.focus) { const f = document.querySelector('#sheet input[data-act=ndFind]'); if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } }
}
ACTIONS.draftMax = (el) => {
  const def = activeDraft(), n = Number(el.value) || 0; if ((def.maxTeams || 0) === n) return;
  def.maxTeams = n; { const run = runOf(def), f = run?.filters.find(x => x.id === def.fid); if (f) f.maxTeams = n; } persist();
  if (workerDraft === def.id) simWorker?.postMessage({ cmd: 'draftMax', id: def.id, n });
  else { const d = DS(def.id); if (n && d.saved?.locked?.length > n) d.saved.locked.length = n; if (n && d.snap?.locked?.length > n) d.snap.locked.length = n; simSaveNow(); render(); }
  toast(n ? `Drafting only the best ${n} team${n > 1 ? 's' : ''}` : 'Drafting every possible team');
};
ACTIONS.ndBack = () => { nd = null; runSheet(); };
ACTIONS.draftNew = () => { nd = { traits: [], exclude: [], mode: 'all', name: '', minIso: 0, minRed: 0, minGear: 0 }; draftSheet(); };
ACTIONS.draftEdit = () => { const a = activeDraft(); nd = { id: a.id, traits: [...(a.traits || [])], exclude: [...(a.exclude || [])], minIso: a.minIso || 0, minRed: a.minRed || 0, minGear: a.minGear || 0, mode: a.mode || 'all', name: a.name === draftLabel(a) ? '' : a.name }; draftSheet(); };
ACTIONS.ndTrait = (el) => { const t = el.dataset.t, ex = nd.exclude || (nd.exclude = []); // off → required → excluded → off
  if (nd.traits.includes(t)) { nd.traits = nd.traits.filter(x => x !== t); nd.exclude = [...ex, t]; } else if (ex.includes(t)) nd.exclude = ex.filter(x => x !== t); else nd.traits = [...nd.traits, t];
  nd.focus = false; draftSheet(); };
ACTIONS.ndGear = (el) => { nd.minGear = Number(el.value) || 0; nd.focus = false; draftSheet(); };
ACTIONS.ndRed = (el) => { nd.minRed = Number(el.value) || 0; nd.focus = false; draftSheet(); };
ACTIONS.ndIso = (el) => { nd.minIso = Number(el.value) || 0; nd.focus = false; draftSheet(); };
ACTIONS.ndMode = (el) => { nd.mode = el.dataset.m; nd.focus = false; draftSheet(); };
ACTIONS.ndName = (el) => { nd.name = el.value.trim(); };
ACTIONS.ndFind = (el) => { nd.q = el.value; nd.focus = true; draftSheet(); };
ACTIONS.ndSave = () => {
  if (nd.forRun) { const f = { id: nd.id || 'f' + Date.now().toString(36), traits: nd.traits, exclude: nd.exclude || [], minIso: nd.minIso || 0, minRed: nd.minRed || 0, minGear: nd.minGear || 0, mode: nd.mode, name: nd.name || fLabel(nd), ...(nd.dissolved ? { dissolved: true } : {}), ...(nd.maxTeams ? { maxTeams: nd.maxTeams } : {}) };
    if (nd.idx != null) nr.filters[nd.idx] = f; else nr.filters.push(f); nd = null; runSheet(); return; }
  const wasRunning = draftRunning || state.draftAuto;
  draftPause();
  if (nd.id) { // edited filter: this draft starts over
    const d = draftDefs().find(x => x.id === nd.id); Object.assign(d, { traits: nd.traits, exclude: nd.exclude || [], minIso: nd.minIso || 0, minRed: nd.minRed || 0, minGear: nd.minGear || 0, mode: nd.mode, name: nd.name || draftLabel(nd) });
    if (simStore.drafts) delete simStore.drafts[d.id];
    if (workerDraft === d.id) workerDraft = null;
  } else {
    const id = 'd' + Date.now().toString(36);
    draftDefs().push({ id, traits: nd.traits, exclude: nd.exclude || [], minIso: nd.minIso || 0, minRed: nd.minRed || 0, minGear: nd.minGear || 0, mode: nd.mode, name: nd.name || draftLabel(nd) });
    state.activeDraft = id;
  }
  nd = null; state.draftAuto = true; persist(); simSaveNow(); closeSheet(); draftStart(); render();
  if (!wasRunning) toast('Drafting started');
};
ACTIONS.draftSwitch = (el) => {
  if (el.dataset.id === (activeDraft().runId || activeDraft().id)) return;
  const wasRunning = draftRunning;
  draftPause(); state.activeDraft = el.dataset.id; persist();
  if (wasRunning) draftStart();
  render();
};
ACTIONS.draftDelete = () => {
  const a0 = activeDraft(), a = runOf(a0) || a0; if (a.id === 'all' || !confirm(`Delete the "${a.name || draftLabel(a)}" ${a.run ? 'run' : 'draft'} and its teams?`)) return;
  const wasRunning = draftRunning; draftPause();
  state.drafts = draftDefs().filter(d => d.id !== a.id); if (simStore.drafts) for (const k of Object.keys(simStore.drafts)) if (k === a.id || k.startsWith(a.id + RUN_SEP)) delete simStore.drafts[k];
  if (workerDraft === a.id || String(workerDraft).startsWith(a.id + RUN_SEP)) workerDraft = null;
  state.activeDraft = 'all'; persist(); simSaveNow(); if (wasRunning) draftStart(); render();
};
const draftPace = { id: null, t: 0, f: 0, rate: 0 }; // fights per second, smoothed
function draftCountText() {
  const other = draftRunning && !ownRun() ? ` (paused while the ${workerDraft === 'maxed' ? 'maxed' : 'other'} draft runs; one runs at a time)` : '';
  const d = DS().snap; if (!d) return DS().saved?.locked?.length ? `${DS().saved.locked.length} teams drafted${other || ' (paused)'}` : `Not started${other}`;
  const p = ownRun() ? (draftPace.id === activeDraft().id && draftPace.rate ? ` · ${Math.round(draftPace.rate).toLocaleString()}/s` : '') : draftRunning ? ` (paused while the ${workerDraft === 'maxed' ? 'maxed' : 'other'} draft runs; one runs at a time)` : ' (paused)';
  if (!d.done || d.drafting) return `Drafting team #${d.locked.length + 1} · ${d.remaining} characters left · ${d.fights.toLocaleString()} fights${p}`;
  const ch = d.checks || 0, cg = d.changes || 0; // older saves don't have these
  return `${d.locked.length} team${d.locked.length === 1 ? '' : 's'} · ${ch.toLocaleString()} challenge${ch === 1 ? '' : 's'}, ${cg} change${cg === 1 ? '' : 's'} · ${d.fights.toLocaleString()} fights${p}`;
}
// advertised (in-game) power of a lineup, added up
const gamePower = (ids) => ids.reduce((s, id) => { const c = state.chars.find(x => x.id === id); return s + (c?.power || (c ? strength(c, state.weights) : 0)); }, 0);
// team names (A-Force, "Gamma + Kang", "Chrome Strike Force"…): see names.js
const teamNames = (list) => namesFor(list, (id) => state.chars.find(c => c.id === id), owned());
const teamName = (ids) => teamNames([ids])[0];
const maxPower = (ids) => ids.reduce((s, id) => { const c = state.chars.find(x => x.id === id); return s + num(c?.max?.power || c?.power); }, 0);
function draftTeamRow(L, i) {
  const chars = L.ids.map(id => state.chars.find(c => c.id === id) || { id, name: id });
  const held = L.defended ? `<span class="small muted"> · held ${L.defended} challenge${L.defended === 1 ? '' : 's'}</span>` : L.replaced ? '<span class="tag">new</span>' : '';
  return `<div class="item" style="align-items:flex-start"><div class="rank ${i < 3 ? 'r' + (i + 1) : ''}">${i + 1}</div><div class="grow"><div class="row between"><span><b>${esc(L.name || teamName(L.ids))}</b>${held}</span><span class="score">${L.maxed ? fmt(maxPower(L.ids)) : fmt(gamePower(L.ids))}</span></div>${L.maxed ? `<div class="small muted">today ${fmt(gamePower(L.ids))} · ${Math.round(100 * gamePower(L.ids) / (maxPower(L.ids) || 1))}% of maxed${(() => { const far = chars.filter(c => c.max?.power).map(c => [c, num(c.power) / num(c.max.power)]).sort((a, b) => a[1] - b[1])[0]; return far && far[1] < 0.9 ? ` · furthest behind: ${esc(far[0].name)} (${Math.round(far[1] * 100)}%)` : ''; })()}</div>` : ''}
    <div class="row" style="gap:4px;flex-wrap:wrap;margin-top:4px">${chars.map(c => `<span class="chip" data-act="${L.maxed ? 'char' : 'draftChar'}" data-id="${esc(c.id)}" style="display:inline-flex;align-items:center;gap:4px;touch-action:manipulation">${avatar(c, 'sm')}${esc(c.name)}</span>`).join('')}
    ${L.maxed ? '' : `<button class="btn" style="padding:4px 10px;font-size:12px" data-act="koTeam" data-ids="${esc(L.ids.join(','))}">KO'd</button>`}</div></div></div>`;
}
function draftBody() { return `<div id="draft-cur">${draftCur()}</div><div id="draft-list">${draftList()}</div>`; }
let draftRunaways = null;
function runawayNote() { const r = draftRunaways; return r ? `<div class="small" style="margin:8px 0 0;color:var(--bad)">${r.count} fight${r.count === 1 ? '' : 's'} stopped early because an ability kept looping (scored on remaining health). Latest: ${esc(r.list[0])} <button class="btn" data-act="copyRunaways">Copy details</button></div>` : ''; }
ACTIONS.copyRunaways = () => navigator.clipboard?.writeText(`Fights stopped because an ability looped (${draftRunaways?.count || 0} in all), Squad Lab v${APP_VERSION}:\n` + (draftRunaways?.list || []).join('\n')).then(() => toast('Copied'), () => toast('Copy failed'));
function draftList() { const locked = DS().snap?.locked || []; return runawayNote() + (locked.length ? `<div class="list" style="margin-top:8px">${(() => { const nm = teamNames(locked.map(L => L.ids)); const mx = !!activeDraft().maxed; return locked.map((L, i) => draftTeamRow({ ...L, name: nm[i], maxed: mx }, i)).join(''); })()}</div>` : ''); }
function draftCur() {
  if (draftProblem) return `<div class="card" style="margin:10px 0 0;border-color:var(--bad)"><b>${draftProblem.stuck ? 'The draft has stopped making progress' : 'The draft hit an error'}</b>
    <pre class="small" style="white-space:pre-wrap;margin:6px 0">${esc(draftProblem.text)}</pre>
    <div class="btns"><button class="btn primary" data-act="draftRestartWorker">Restart the draft worker</button><button class="btn" data-act="copyDraftProblem">Copy details</button></div></div>`;
  const d = DS().snap;
  const locked = d?.locked || [];
  if (d?.done && !d.drafting && d.slot != null && locked[d.slot]) return `<p class="small muted" style="margin:8px 0 0">Challenging team #${d.slot + 1}: looking for a better team from the same pool${d.cur && d.cur.ids.join() !== locked[d.slot].ids.join() ? ` (trying ${esc(d.cur.names.join(', '))})` : ''}…</p>`;
  return d && (!d.done || d.drafting) && d.cur ? `<p class="small" style="margin:8px 0 0">Now trying for #${locked.length + 1} (step ${d.step + 1}): ${esc(d.cur.names.join(', '))} <span class="muted">· ${fmt(gamePower(d.cur.ids))}</span></p>` : d && (!d.done || d.drafting) && d.phase === 'starts' ? `<p class="small muted" style="margin:8px 0 0">Picking starting points for #${locked.length + 1}…</p>` : '';
}
/* ---- bracket: drafted teams, top seeds get byes, 100 fights a match, a tie goes to one grudge match ---- */
let bracketPending = false, bracketVersion = 0;
function bracketRun(fresh, version, id = activeDraft().id) {
  const d = DS(id), L = d.snap?.locked || d.saved?.locked; if (!L || L.length < 2) return;
  bracketVersion = version ?? d.snap?.version;
  simEnsure(); const inp = simInput(!!defById(id)?.maxed);
  if (fresh || !d.bracketSeed) d.bracketSeed = (Date.now() % 1e9) | 0;
  bracketPending = true;
  simWorker.postMessage({ cmd: 'bracket', extras: inp.extras, id, chars: inp.chars, teams: inp.teams, lineups: L.map(x => x.ids), n: 100, seed: d.bracketSeed });
}
function refreshBracket() { const c = $('#bracket-card'); if (c && isDraftTab()) { c.innerHTML = bracketCard(); bind(c); } }
function bracketCard() {
  const d = DS().snap, B = DS().bracket;
  if (!d?.done) return `<h2>Bracket</h2><p class="small muted">When the draft is finished, its teams play a knockout bracket: seeded by draft order, top seeds get byes, each match is 100 fights, and a 50–50 tie goes to one grudge match.</p>`;
  if ((d.locked?.length || 0) < 2) return `<h2>Bracket</h2><p class="small muted">This draft has only one team, so there's no bracket to play.</p>`;
  if (!B || bracketPending) return `<h2>Bracket</h2><p class="small muted">${bracketPending ? 'Playing the bracket…' : ''}</p>${bracketPending ? '' : '<div class="btns"><button class="btn primary" data-act="bracketRun">Play the bracket</button></div>'}`;
  const pw = (seed) => fmt(gamePower(B.lineups[seed - 1]));
  const names = (seed) => B.lineups[seed - 1].map(id => state.chars.find(c => c.id === id)?.name || id).join(', ');
  const tnames = teamNames(B.lineups);
  const side = (seed, pct, win) => seed == null ? `<div class="bk-t muted">bye</div>`
    : `<div class="bk-t ${win ? 'win' : 'lose'}"><div class="row between"><b>#${seed} ${esc(tnames[seed - 1])}</b>${pct != null ? `<span class="bk-p">${pct}%</span>` : ''}</div><div class="bk-n">${esc(names(seed))}</div><div class="bk-n muted">${pw(seed)}</div></div>`;
  const names2 = ['Final', 'Semifinals', 'Quarterfinals'];
  const label = (i) => names2[B.rounds.length - 1 - i] || `Round ${i + 1}`;
  const cols = B.rounds.map((r, i) => {
    const ms = r.filter(m => !(i === 0 && m.bye));
    return `<div class="bk-col"><div class="bk-h">${label(i)}</div>${ms.map(m => m.bye
      ? `<div class="bk-m">${side(m.w, null, true)}<div class="bk-g muted">bye</div></div>`
      : `<div class="bk-m">${side(m.a, Math.round(m.wa / m.n * 100), m.w === m.a)}${side(m.b, Math.round(m.wb / m.n * 100), m.w === m.b)}${m.grudge ? `<div class="bk-g">50–50: #${m.w} won the grudge match</div>` : ''}</div>`).join('')}</div>`;
  }).join('');
  const champ = B.champion;
  return `<h2>Bracket</h2>
    <p class="small muted">${B.teams} teams, seeded by draft order. ${B.size - B.teams ? `The top ${B.size - B.teams} seed${B.size - B.teams > 1 ? 's get' : ' gets'} a first-round bye. ` : ''}Each match is 100 fights (sides alternate); % is fights won. Scroll sideways.</p>
    <div class="bk">${cols}<div class="bk-col"><div class="bk-h">Champion</div><div class="bk-m">${side(champ, null, true)}</div></div></div>
    ${DS().snap?.version && B.version && B.version !== DS().snap.version ? '<p class="small muted">The draft has changed since this bracket; it replays once the new lineup is drafted.</p>' : ''}
    <p class="small">${champ === 1 ? 'The #1 draft pick won the bracket, so the draft and the knockout agree.' : `Upset: #${champ} won, not the #1 draft pick. Worth a "Play again" to see if it holds.`}</p>
    <div class="btns"><button class="btn" data-act="bracketAgain">Play again (fresh luck)</button></div>`;
}
ACTIONS.bracketRun = () => { bracketRun(false); render(); };
ACTIONS.bracketAgain = () => { bracketRun(true); render(); };
// live updates rewrite a part of the screen only when its content actually changed (rewriting images makes them flicker)
function setHTML(el, html) { if (!el || el._h === html) return; el.innerHTML = html; el._h = html; bind(el); }
function setText(el, t) { if (el && el.textContent !== t) el.textContent = t; }
// draft health: errors from the worker, and a watchdog for no progress
let draftProblem = null, draftLastMsg = 0;
const draftWhat = () => { const st = DS().snap; const c = st?.cur; return `Draft "${activeDraft().name || 'All characters'}", ${st?.drafting || !st?.done ? `drafting team #${(st?.locked?.length || 0) + 1}` : `challenging team #${(st?.slot ?? 0) + 1}`}, ${(st?.fights || 0).toLocaleString()} fights${c?.names ? `\nTesting: ${c.names.join(', ')}` : ''}`; };
function draftFail(text, stuck = false) { draftProblem = { text: `${draftWhat()}\n${text}\n(Squad Lab v${APP_VERSION}, ${owned().length} characters)`, stuck }; if (!stuck) draftRunning = false; if (stuck) draftReplay(); if (isDraftTab()) updateDraftLive(); }
// a stuck draft: replay it in a second worker from the same save and seed, naming each fight before it runs; the last one named before it goes quiet is the fight that never ends
let draftInitMsg = null, replayWorker = null;
function draftReplay() {
  if (replayWorker || !draftInitMsg) return;
  const P = draftProblem, base = P.text, init = { ...draftInitMsg, saved: DS(draftInitMsg.id).saved || draftInitMsg.saved };
  let last = null, lastAt = Date.now(); const t0 = Date.now();
  const show = (s) => { if (draftProblem === P) { P.text = `${base}\n${s}`; if (isDraftTab()) updateDraftLive(); } };
  const stop = (s) => { clearInterval(timer); try { replayWorker.terminate(); } catch { /* */ } replayWorker = null; show(s); };
  show('Replaying the draft to find the fight that never ends (up to 3 minutes)…');
  replayWorker = new Worker(new URL(`./sim-worker.js?v=${APP_VERSION}`, import.meta.url), { type: 'module' });
  replayWorker.onmessage = (e) => { if (e.data.type === 'trace') { last = e.data; lastAt = Date.now(); } };
  replayWorker.postMessage(init); replayWorker.postMessage({ cmd: 'speed', speed: 'max' }); replayWorker.postMessage({ cmd: 'trace' }); replayWorker.postMessage({ cmd: 'draftStart' });
  const timer = setInterval(() => {
    if (document.hidden) { lastAt = Date.now(); return; }
    if (last && Date.now() - lastAt > 15000) stop(`Stuck fight (replay stalled on fight ${last.n.toLocaleString()}): ${last.A.join(', ')} vs ${last.B.join(', ')} · luck seed ${last.seed}`);
    else if (Date.now() - t0 > 180000) stop(`The replay ran ${last ? last.n.toLocaleString() + ' fights' : ''} without stalling${last ? ` (last: ${last.A.join(', ')} vs ${last.B.join(', ')})` : ''}.`);
  }, 2000);
}
setInterval(() => { if (draftRunning && !draftProblem && draftLastMsg && Date.now() - draftLastMsg > 20000 && !document.hidden) draftFail(`No progress for ${Math.round((Date.now() - draftLastMsg) / 1000)} seconds: the background worker looks stuck inside one fight.`, true); }, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) draftLastMsg = Date.now(); }); // a phone pauses background work while the app is hidden
ACTIONS.copyDraftProblem = () => navigator.clipboard?.writeText(draftProblem?.text || '').then(() => toast('Copied'), () => toast('Copy failed'));
ACTIONS.draftRestartWorker = () => { draftProblem = null; try { replayWorker?.terminate(); } catch { /* */ } replayWorker = null; draftPause(); try { simWorker?.terminate(); } catch { /* */ } simWorker = null; workerDraft = null; state.draftAuto = true; _persist(); draftStart(); render(); };
function updateDraftLive() {
  setText($('#draft-count'), draftCountText());
  setHTML($('#draft-cur'), draftCur());
  setHTML($('#draft-list'), draftList());
}
function simCountText() {
  const s = simStore.snap; if (!s) return 'No fights yet';
  return `${s.fights.toLocaleString()} fights · generation ${s.generation}${simRunning && simRate ? ` · ${simRate.toLocaleString()}/s` : ''}`;
}
function simCoverage(s) {
  if (!s?.possible) return '';
  const f = Math.min(1, s.tested / s.possible), C = 2 * Math.PI * 4, pct = f * 100;
  const shown = pct > 0 && pct < 1 ? '<1' : Math.round(pct);
  return `<span class="small muted" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap" title="${s.tested.toLocaleString()} of ${s.possible.toLocaleString()} possible 5-character teams tested">
    <svg viewBox="0 0 16 16" style="width:16px;height:16px" aria-hidden="true"><circle cx="8" cy="8" r="8" fill="var(--line)"/><circle cx="8" cy="8" r="4" fill="none" stroke="var(--accent)" stroke-width="8" stroke-dasharray="${(f * C).toFixed(3)} ${C.toFixed(3)}" transform="rotate(-90 8 8)"/></svg>${shown}% tested</span>`;
}
function simProgress(s) {
  const h = s?.history || []; if (h.length < 2) return s?.possible ? `<div>${simCoverage(s)}</div>` : '';
  const lo = Math.min(...h), hi = Math.max(...h), w = 300, ht = 40, x = (i) => (i / (h.length - 1)) * w, y = (v) => ht - 4 - ((v - lo) / (hi - lo || 1)) * (ht - 8);
  return `<div class="row between"><span class="small muted">Best score each generation: ${h[0]} → <b style="color:var(--text)">${h[h.length - 1]}</b>${h[h.length - 1] > h[0] ? ' (improving)' : ''}</span>${simCoverage(s)}</div>
    <svg viewBox="0 0 ${w} ${ht}" style="width:100%;height:40px" aria-label="Best score by generation"><polyline fill="none" stroke="var(--accent, #4f8cff)" stroke-width="2" points="${h.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ')}"/></svg>`;
}
function simRow(L, i) {
  const tag = L.kind === 'stack' ? 'no synergy' : L.kind === 'team' ? 'team' : 'found';
  return `<div class="item" data-act="simLineup" data-k="${esc(L.key)}"><div class="rank ${i < 3 ? 'r' + (i + 1) : ''}">${i + 1}</div>
    <div class="grow"><div class="row between"><b class="ellip">${esc(L.label)}<span class="tag">${tag}</span></b><span class="score">${L.score ?? Math.round(L.rating)}</span></div>
    <div class="small muted">${(L.winRate * 100).toFixed(0)}% wins · ${L.games} fights · ${fmt(L.power)} power · <b style="color:var(--text)">×${L.mult.toFixed(2)}</b>${L.topGens ? ` · top 10 for ${L.topGens} gen${L.topGens > 1 ? 's' : ''}` : ''}${L.born ? ` · found gen ${L.born}` : ''}</div>
    <div class="small muted ellip">${esc(L.names.join(', '))}</div></div></div>`;
}
function simTeamsRows(snap) {
  if (!snap?.teams?.length) return '<tr><td class="muted">Appears after a few thousand fights.</td><td></td></tr>';
  return snap.teams.map(t => `<tr><td>${esc(t.name)} <span class="muted">(${t.games.toLocaleString()})</span></td><td>×${t.mult.toFixed(2)}</td></tr>`).join('');
}
function updateSimLive() {
  // cheap in-place update so the screen doesn't flicker while running
  const s = simStore.snap;
  setText($('#sim-count'), simCountText());
  if (s) setHTML($('#sim-board'), s.lineups.slice(0, 15).map(simRow).join(''));
  if (s?.best?.length) setHTML($('#sim-best'), s.best.map(simRow).join(''));
  setHTML($('#sim-progress'), simProgress(s));
  setHTML($('#sim-teams'), simTeamsRows(s));
}
function labOptions() {
  const opts = [];
  { const DL = DS().snap?.locked || DS().saved?.locked || [], nm = teamNames(DL.map(L => L.ids)); DL.forEach((L, i) => opts.push({ label: `#${i + 1} ${nm[i]} (${fmt(gamePower(L.ids))})`, ids: L.ids })); }
  for (const L of (simStore.snap?.lineups || []).slice(0, 15)) opts.push({ label: `Sim: ${L.label} (${Math.round(L.rating)})`, ids: L.ids });
  for (const r of rankTeams(state)) opts.push({ label: `Team: ${r.team.name} (${r.members.length}/5)`, ids: r.members.map(m => m.id) });
  const sorted = owned().sort((a, b) => strength(b, state.weights) - strength(a, state.weights));
  if (sorted.length >= 5) opts.push({ label: 'Power stack: strongest 5', ids: sorted.slice(0, 5).map(c => c.id) });
  return opts;
}
function labText(r) {
  const pct = (r.wr * 100).toFixed(1);
  const be = r.be;
  const beText = be < 1
    ? `A could drop to <b>${(be * 100).toFixed(0)}%</b> of its power and still tie B, so A is worth about <b>${((1 / be - 1) * 100).toFixed(0)}% more</b> than its power says, relative to B.`
    : `A needs <b>×${be.toFixed(2)}</b> its current power to tie B (<b>+${((be - 1) * 100).toFixed(0)}%</b>).`;
  return `<p style="margin-top:12px"><b>A wins ${pct}%</b> of 1,000 fights.</p><p class="small">${beText}</p>`;
}

ACTIONS.evoToggle = (el) => { if (state.evoOpen !== el.open) { state.evoOpen = el.open; _persist(); } };
ACTIONS.draftStart = () => { state.draftAuto = true; _persist(); draftStart(); render(); };
ACTIONS.draftPause = () => { state.draftAuto = false; _persist(); draftPause(); render(); };
ACTIONS.draftRedo = () => { if (!confirm('Throw away the drafted teams and start the draft over?')) return; state.draftAuto = true; _persist(); draftPause(); const _d = DS(); delete _d.saved; delete _d.snap; delete _d.bracket; DS().seed = (Date.now() % 1e9) | 0; workerDraft = null; simSaveNow(); draftStart(); render(); };
ACTIONS.simStart = () => { state.simAuto = true; _persist(); simStart(); render(); };
ACTIONS.simPause = () => { state.simAuto = false; _persist(); simPause(); render(); };
ACTIONS.simReset = () => { if (!confirm('Throw away simulation results and start over?')) return; simReset(); render(); };
ACTIONS.simSpeed = (el) => { state.simSpeed = el.dataset.s; _persist(); simWorker?.postMessage({ cmd: 'speed', speed: el.dataset.s }); render(); };
ACTIONS.simLineup = (el) => {
  const sn = simStore.snap, k = el.dataset.k;
  const L = [...(sn.lineups || []), ...(sn.best || []), ...(sn.set || [])].find(x => x.key === k); if (!L) return;
  const li = sn.lineups.findIndex(x => x.key === k); el.dataset.i = li;
  sheet(`<h2>${esc(L.label)}</h2>
    <table class="w"><tr><td>Elo rating</td><td>${Math.round(L.rating)}</td></tr><tr><td>Simulated record</td><td>${Math.round(L.winRate * L.games)}–${L.games - Math.round(L.winRate * L.games)}</td></tr>
    <tr><td>Total power</td><td>${fmt(L.power)}</td></tr><tr><td>Fights like</td><td>×${L.mult.toFixed(2)} its power</td></tr><tr><td>Proven score</td><td>${L.score ?? '—'} <span class="muted small">(Elo minus luck margin)</span></td></tr>${L.topGens ? `<tr><td>Held a top-10 spot</td><td>${L.topGens} generations</td></tr>` : ''}</table>
    <h3>Members</h3>${lineupChips(L.names)}
    ${li < 0 || li >= 15 ? '' : `<div class="btns"><button class="btn grow" data-act="labSet" data-side="A" data-i="${el.dataset.i}">Use as lab team A</button><button class="btn grow" data-act="labSet" data-side="B" data-i="${el.dataset.i}">Use as team B</button></div>`}`);
};
/* ---- matchup lab teams: five slots per side, each picked by hand; presets fill all five ---- */
function labTeam(sd) {
  if (!state.labTeams) state.labTeams = {};
  if (!Array.isArray(state.labTeams[sd])) { const o = labOptions(), i = sd === 'A' ? (state.labA ?? 0) : (state.labB ?? Math.min(1, o.length - 1)); state.labTeams[sd] = [...(o[i]?.ids || [])].slice(0, 5); }
  const ids = state.labTeams[sd].slice(0, 5); while (ids.length < 5) ids.push(null);
  return ids.map(id => id && state.chars.some(c => c.id === id) ? id : null);
}
const labIds = (sd) => labTeam(sd).filter(Boolean);
function labSide(sd, opts) {
  const ids = labTeam(sd), on = ids.filter(Boolean);
  return `<div style="margin-top:12px"><div class="row between"><b>Team ${sd}</b><span class="small muted">${on.length ? `${esc(teamName(on))} · ${fmt(gamePower(on))}` : 'empty'}</span></div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px">${ids.map((id, k) => { const c = id && state.chars.find(x => x.id === id);
      return c ? `<span class="chip" data-act="labSlot" data-side="${sd}" data-k="${k}" style="display:inline-flex;align-items:center;gap:4px">${avatar(c, 'sm')}${esc(c.name)}</span>`
        : `<span class="chip" data-act="labSlot" data-side="${sd}" data-k="${k}" style="border-style:dashed;opacity:.7">+ pick</span>`; }).join('')}</div>
    <select data-act="labPick" data-side="${sd}" style="margin-top:6px"><option value="">Fill from a saved team…</option>${opts.map((o, i) => `<option value="${i}">${esc(o.label)}</option>`).join('')}</select></div>`;
}
let labPickQ = '';
function labSlotSheet(sd, k) {
  const ids = labTeam(sd), cur = ids[k], q = labPickQ.trim().toLowerCase();
  const list = owned().filter(c => !q || c.name.toLowerCase().includes(q) || (c.traits || []).some(t => t.toLowerCase().includes(q)))
    .sort((a, b) => (b.power || 0) - (a.power || 0)).slice(0, 80);
  sheet(`<h2>Team ${sd}, slot ${k + 1}</h2>
    <input data-act="labFind" data-on="input" data-side="${sd}" data-k="${k}" value="${esc(labPickQ)}" placeholder="Find a character or trait">
    ${cur ? `<div class="btns"><button class="btn" data-act="labClear" data-side="${sd}" data-k="${k}">Empty this slot</button></div>` : ''}
    <div class="list" style="margin-top:8px;max-height:55vh;overflow:auto">${list.map(c => { const where = ids.indexOf(c.id);
      return `<div class="item" data-act="labChoose" data-side="${sd}" data-k="${k}" data-id="${esc(c.id)}" style="cursor:pointer;align-items:center">${avatar(c, 'sm')}<div class="grow"><b>${esc(c.name)}</b><div class="small muted">${fmt(c.power || 0)}${where >= 0 ? ` · ${where === k ? 'in this slot' : 'already on this team (swaps)'}` : ''}</div></div></div>`; }).join('') || '<p class="small muted">No characters match.</p>'}</div>`);
  const f = document.querySelector('#sheet input[data-act=labFind]'); if (f && labPickQ) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
}
const labSave = (sd, ids) => { state.labTeams[sd] = ids; labResult = null; _persist(); };
ACTIONS.labSlot = (el) => { labPickQ = ''; labSlotSheet(el.dataset.side, +el.dataset.k); };
ACTIONS.labFind = (el) => { labPickQ = el.value; labSlotSheet(el.dataset.side, +el.dataset.k); };
ACTIONS.labChoose = (el) => { const sd = el.dataset.side, k = +el.dataset.k, ids = labTeam(sd), j = ids.indexOf(el.dataset.id);
  if (j >= 0 && j !== k) ids[j] = ids[k]; // already on the team: swap places
  ids[k] = el.dataset.id; labSave(sd, ids); closeSheet(); render(); };
ACTIONS.labClear = (el) => { const sd = el.dataset.side, ids = labTeam(sd); ids[+el.dataset.k] = null; labSave(sd, ids); closeSheet(); render(); };
ACTIONS.labSet = (el) => { const o = labOptions()[+el.dataset.i]; if (o) { labTeam(el.dataset.side); labSave(el.dataset.side, [...o.ids].slice(0, 5)); } closeSheet(); render(); };
ACTIONS.labPick = (el) => { if (el.value === '') return; const o = labOptions()[+el.value]; if (o) { labTeam(el.dataset.side); labSave(el.dataset.side, [...o.ids].slice(0, 5)); } render(); };
ACTIONS.labRun = () => {
  const A = { ids: labIds('A') }, B = { ids: labIds('B') };
  if (!A.ids.length || !B.ids.length) return toast('Pick at least one character for each team');
  const inp = simInput(); const byId = new Map(inp.chars.map(c => [c.id, c]));
  simEnsure();
  toast('Running…');
  simWorker.postMessage({ cmd: 'matchup', extras: inp.extras, A: A.ids.map(id => byId.get(id)).filter(Boolean), B: B.ids.map(id => byId.get(id)).filter(Boolean), teams: inp.teams, all: inp.chars, n: 1000 });
};
// one fight, play by play, to compare the sim's version of the moves with the game
let replay = null;
ACTIONS.labWatch = () => {
  const A = { ids: labIds('A') }, B = { ids: labIds('B') };
  if (!A.ids.length || !B.ids.length) return toast('Pick at least one character for each team');
  A.label = teamName(A.ids); B.label = teamName(B.ids);
  const inp = simInput(); const byId = new Map(inp.chars.map(c => [c.id, c]));
  const a = A.ids.map(id => byId.get(id)).filter(Boolean), b = B.ids.map(id => byId.get(id)).filter(Boolean);
  setKnownTraits([...a, ...b].flatMap(c => c.traits || []).concat(inp.teams.map(t => t.name))); setExtras(inp.extras);
  fitStats(inp.chars);
  const seed = (Date.now() % 1e9) | 0, log = [];
  const r = fight(a, b, rng32(seed), synergyTable(inp.teams), { log });
  replay = { A: A.label, B: B.label, seed, log, r };
  showReplay();
};
const RP_SIDE = ['#4aa3ff', '#ff8a5c'];
const rpNames = (t, html) => t.replace(/\u0001(\d)([^\u0002]*)\u0002/g, (_, sd, n) => html ? `<b style="color:${RP_SIDE[sd]}">${n}</b>` : n + (sd === '1' ? ' [B]' : ' [A]'));
const rpWhy = (e) => e.k === 'react' ? ` — ${e.ab || ''}${e.ev ? ': ' + (EV(e.ev) + condText(e.cond)).replace(/:\s*$/, '') : ''}` : '';
function rpLine(e, html) {
  if (e.k === 'start') return html ? '' : `${rpNames(e.t)}: ${e.hp} health, ${e.atk} damage, ${e.armor} armor, crit ${e.crit}, speed ${e.spd}, ${e.role}${e.realStats ? ', real stats' : ', estimated stats'}${e.real ? '' : ' (generic moves)'}${e.fx ? ', ' + e.fx : ''}`;
  if (e.k === 'turn') return `Turn ${e.n}: ${rpNames(html ? esc(e.t) : e.t, html)} · ${e.hp} health${e.bar ? ' + ' + e.bar + ' barrier' : ''}${e.en ? ' · energy ' + e.en : ''}${e.fx ? ' · ' + (html ? esc(e.fx) : e.fx) : ''}`;
  if (e.k === 'final') return `${rpNames(html ? esc(e.t) : e.t, html)}: ${e.hp}${e.fx ? ' · ' + (html ? esc(e.fx) : e.fx) : ''}`;
  const txt = html ? rpNames(esc(e.t), true) : rpNames(e.t);
  return txt + (html ? esc(rpWhy(e)) : rpWhy(e));
}
function showReplay() {
  const R = replay; if (!R) return;
  const starts = R.log.filter(e => e.k === 'start'), end = R.log.find(e => e.k === 'end');
  const ICON = { hit: '⚔', miss: '✕', fx: '·', react: '↳', act: '»', use: '▸', death: '☠', revive: '✚', summon: '✦', end: '🏁' };
  const body = R.log.filter(e => e.k !== 'start' && e.k !== 'final').map(e => e.k === 'turn'
    ? `<div style="margin-top:10px;padding:4px 8px;border-left:3px solid ${RP_SIDE[e.s]};background:var(--panel2);border-radius:6px" class="small">${rpLine(e, true)}</div>`
    : `<div class="small" style="padding:2px 0 2px ${8 + e.lv * 14}px;${e.k === 'fx' ? 'color:var(--muted)' : e.k === 'death' ? 'color:var(--bad)' : e.k === 'end' ? 'font-weight:bold;margin-top:10px' : ''}">${ICON[e.k] || ''} ${rpLine(e, true)}</div>`).join('');
  const team = (sd) => starts.filter(e => e.s === sd).map(e => `<div class="small">${rpNames(esc(e.t), true)} <span class="muted">${e.hp} hp · ${e.atk} dmg · ${e.armor} armor · crit ${e.crit} · spd ${e.spd} · ${e.role}${e.realStats ? '' : ' · estimated stats'}${e.real ? '' : ' · generic moves'}</span></div>`).join('');
  sheet(`<h2>Fight replay</h2>
    <p class="small"><b style="color:${RP_SIDE[0]}">A</b>: ${esc(R.A)}<br><b style="color:${RP_SIDE[1]}">B</b>: ${esc(R.B)}</p>
    <p><b>${esc(end?.t || '')}</b></p>
    <div class="btns"><button class="btn grow" data-act="labWatch">Another fight</button><button class="btn grow" data-act="replayCopy">Copy log</button></div>
    <details class="move"><summary><b>Starting stats</b></summary>${team(0)}<div style="height:6px"></div>${team(1)}
      <p class="small muted">Characters with real stats synced use their in-game Health, Damage, Armor, crit, speed, dodge and block. The rest are estimated from power and role, scaled to match. Re-sync if everyone shows as estimated. Damage per hit has ±30% random spread standing in for things the sim can't see. Speed bar: 1000 to act.</p></details>
    <p class="small muted">▸ move used · ⚔ damage · ✕ missed/dodged/skipped · ↳ reaction (with the line that triggered it) · » counter/assist · · effects. Indented lines happen inside the line above.</p>
    <div>${body}</div>
    <h3>End</h3>${R.log.filter(e => e.k === 'final').map(e => `<div class="small">${rpLine(e, true)}</div>`).join('')}`);
};
ACTIONS.replayCopy = () => {
  const R = replay; if (!R) return;
  const txt = [`Squad Lab fight replay (seed ${R.seed})`, `A: ${R.A}`, `B: ${R.B}`, '', ...R.log.map(e => (e.k === 'turn' ? '\n' : '  '.repeat(e.lv)) + rpLine(e, false))].join('\n');
  navigator.clipboard?.writeText(txt).then(() => toast('Copied'), () => toast('Copy failed'));
};
ACTIONS.simHelp = () => sheet(`<h2>How the simulation works</h2>
  <p>Each character becomes a fighter whose health and damage scale with its power (in-game power if you entered it, otherwise the calibrated estimate), shaped by its <b>role</b> (Roster → character → Role).</p>
  <p><b>Damage</b> follows the community-measured MSF formula: crit, block and Offense Up/Down scale the hit; armor is subtracted but "shredded" by the piercing part, and piercing ignores armor; Defense Up/Down apply last; an Up and a Down of the same kind cancel. With a roster sync, each character uses its real Health, Damage, Armor, crit, speed, dodge and block.</p>
  <p>Fights use a speed bar with basic, special and ultimate abilities on cooldowns, plus taunts, heals, buffs, turn-meter control, crits and dodges. Each character also gets a random "form" roll per fight, standing in for AI choices and counters the sim can't see.</p>
  <p><b>Synergy is a set of mechanics, not a bonus number.</b> Teammates who share a team boost each other's damage, join each other's attacks, and give each other turn meter, but only while they are alive. So a synergy team with one fragile member falls apart, and two weak characters with synergy can still lose to two strong ones without it. The fights decide.</p>
  <p>Lineups fight each other at random. Winners gain Elo. Every 1,500 fights is a <b>generation</b>: the weakest proven lineups are dropped and replaced by mutations of the best (swap 1–2 members) and some fresh random mixes, so the sim keeps searching your roster for better combinations.</p>
  <p><b>Why the live list jumps around:</b> each fight has luck in it, and new mutations are always arriving. So the sim ranks by a <b>proven score</b>, which is Elo minus a luck margin that shrinks the more a lineup has fought. <b>Best teams found so far</b> only shows lineups with 60+ fights. The line above it shows the best score each generation, so you can see the search improving, then levelling off once it has found your strongest teams.</p>
  <p><b>Draft</b> (separate from the evolution above) builds teams one at a time: the best 5, then the best 5 of who's left. Each is found by hill climbing with fair, same-luck comparisons against the best teams that can still be built from who's left (its own tier), including moves that add 2–3 more members of a trait the team already has.</p>
  <p><b>Set teams → From simulation</b> takes those proven teams best first and skips any that reuse a character, giving you several teams you can field at once (war, raids).</p>
  <p class="muted small"><b>Limits:</b> characters with real moves synced fight with them; anything the sim can't read yet is skipped (see Real moves). Your real fights in the Battle log remain the ground truth to compare against.</p>`);

/* ------------------------------ Trait cleanup + hidden traits ------------------------------ */
function traitIssues() {
  const usage = new Map();
  state.chars.forEach(c => (c.traits || []).forEach(t => usage.set(t, (usage.get(t) || 0) + 1)));
  const prot = new Set([...BASE_TRAITS, ...state.teams.map(t => t.name)].map(t => t.toLowerCase().replace(/\s+/g, ' ').trim()));
  return findTraitIssues(knownTraits(), usage, prot);
}
function viewTraitsCard() {
  const issues = traitIssues();
  const kt = knownTraits();
  const rules = state.traitRules || [];
  const opts = (sel) => kt.map(t => `<option ${t === sel ? 'selected' : ''}>${esc(t)}</option>`).join('');
  return `<div class="card"><h2>Traits</h2>
    <h3>Cut-off & duplicate traits</h3>
    ${issues.length ? `<p class="small muted">Screenshots clip the trait box, and the same trait can be spelled two ways. Merging renames it on every character.</p>
      <div class="list">${issues.map((i, n) => i.kind === 'junk'
        ? `<div class="item"><div class="grow small"><b>${esc(i.from)}</b><div class="muted">${esc(i.reason)}</div></div>
          <button class="btn danger" data-act="removeTrait" data-t="${esc(i.from)}">Remove</button></div>`
        : `<div class="item"><div class="grow small"><b>${esc(i.from)}</b> → <b>${esc(i.to)}</b><div class="muted">${esc(i.reason)}</div></div>
          <button class="btn" data-act="mergeTrait" data-n="${n}">Merge</button></div>`).join('')}</div>
      <div class="btns"><button class="btn" data-act="mergeAllTraits">Fix all ${issues.length}</button></div>`
      : '<p class="small muted">None found.</p>'}
    <details class="tp-manage" ${traitManageOpen ? 'open' : ''} data-act="toggleManage" data-on="toggle"><summary><b>All traits</b> <span class="small muted">· ${kt.length} · tap ✕ to delete one everywhere</span></summary>
      <input type="search" placeholder="Filter traits" data-act="manageFilter" data-on="input" value="${esc(manageFilter)}" style="margin:8px 0">
      <div class="list" id="manage-list">${manageRows()}</div></details>
    <h3>Hidden traits</h3>
    <p class="small muted">Some traits imply others that the game doesn't list on screen. A character with the first trait also counts as having the second (for teams, synergy and the simulator). Rules chain.</p>
    <div class="list">${rules.map((r, n) => `<div class="item"><span class="grow">${esc(r.if)} → <b>${esc(r.then)}</b></span><button class="btn" data-act="delRule" data-n="${n}" aria-label="Delete rule">✕</button></div>`).join('') || '<p class="small muted">No rules.</p>'}</div>
    <div class="grid2" style="margin-top:8px"><div><label class="f">If a character has</label><select id="rule-if">${opts()}</select></div>
      <div><label class="f">it also has</label><select id="rule-then">${opts()}</select></div></div>
    <div class="row" style="gap:8px;margin-top:8px"><input type="text" class="grow" id="rule-then-new" placeholder="…or type a trait not in the list"><button class="btn primary" data-act="addRule">Add rule</button></div></div>`;
}
function mergeTraits(list) {
  for (const { from, to } of list) {
    for (const c of state.chars) if (c.traits?.length) c.traits = renameTrait(c.traits, from, to);
    state.knownTraits = renameTrait(state.knownTraits || [], from, to);
    state.traitRules = (state.traitRules || []).map(r => ({ if: renameTrait([r.if], from, to)[0], then: renameTrait([r.then], from, to)[0] })).filter(r => r.if.toLowerCase() !== r.then.toLowerCase());
  }
  persist(); simRosterChanged(); render(); toast(list.length === 1 ? `Merged "${list[0].from}" into "${list[0].to}"` : `Merged ${list.length} traits`);
}
ACTIONS.mergeTrait = (el) => mergeTraits([traitIssues()[+el.dataset.n]]);
ACTIONS.mergeAllTraits = () => {
  // repeat until stable (merging can reveal the next link of a chain)
  let n = 0, issues, guard = 0;
  while ((issues = traitIssues()).length && guard++ < 10) {
    n += issues.length;
    issues.filter(i => i.kind === 'junk').forEach(i => deleteTraitEverywhere(i.from));
    const merges = issues.filter(i => i.kind !== 'junk');
    if (merges.length) mergeTraits(merges); else { persist(); simRosterChanged(); render(); }
  }
  toast(`Fixed ${n} traits`);
};

let traitManageOpen = false, manageFilter = '';
const protectedTraits = () => new Set([...BASE_TRAITS, ...state.teams.map(t => t.name)].map(t => t.toLowerCase()));
function manageRows() {
  const usage = new Map();
  state.chars.forEach(c => (c.traits || []).forEach(t => usage.set(t.toLowerCase(), (usage.get(t.toLowerCase()) || 0) + 1)));
  const prot = protectedTraits(), f = manageFilter.toLowerCase();
  return knownTraits().filter(t => !f || t.toLowerCase().includes(f)).map(t => {
    const n = usage.get(t.toLowerCase()) || 0;
    return `<div class="item"><span class="grow ellip">${esc(t)} <span class="small muted">· ${n} character${n === 1 ? '' : 's'}${prot.has(t.toLowerCase()) ? ' · built-in' : ''}</span></span>
      ${prot.has(t.toLowerCase()) ? '' : `<button class="btn" data-act="removeTrait" data-t="${esc(t)}" aria-label="Delete ${esc(t)}">✕</button>`}</div>`;
  }).join('') || '<p class="small muted">No matches.</p>';
}
function deleteTraitEverywhere(t) {
  for (const c of state.chars) if (c.traits?.length) c.traits = dropTrait(c.traits, t);
  state.knownTraits = dropTrait(state.knownTraits || [], t);
  state.traitRules = (state.traitRules || []).filter(r => r.if.toLowerCase() !== t.toLowerCase() && r.then.toLowerCase() !== t.toLowerCase());
}
ACTIONS.removeTrait = (el) => {
  const t = el.dataset.t;
  const n = state.chars.filter(c => (c.traits || []).some(x => x.toLowerCase() === t.toLowerCase())).length;
  if (!confirm(`Delete "${t}"${n ? ` from ${n} character${n === 1 ? '' : 's'}` : ''} and the trait list?`)) return;
  deleteTraitEverywhere(t); persist(); simRosterChanged(); render(); toast(`Deleted "${t}"`);
};
ACTIONS.toggleManage = (el) => { traitManageOpen = el.open; };
ACTIONS.manageFilter = (el) => { manageFilter = el.value; const l = $('#manage-list'); l.innerHTML = manageRows(); bind(l); };
ACTIONS.addRule = () => {
  const a = $('#rule-if').value, typed = $('#rule-then-new').value.trim(), b = typed || $('#rule-then').value;
  if (!a || !b || a.toLowerCase() === b.toLowerCase()) return toast('Pick two different traits');
  state.traitRules = [...(state.traitRules || []), { if: a, then: b }];
  rememberTraits([b]); persist(); simRosterChanged(); render(); toast(`${a} → ${b} added`);
};
ACTIONS.delRule = (el) => { state.traitRules.splice(+el.dataset.n, 1); persist(); simRosterChanged(); render(); };

/* ------------------------------ Trait picker ------------------------------ */
// Two-column alphabetical checkboxes; checked traits float to the top.
// The known list = base categories + team names + every trait on any
// character + anything ever added (kept in state.knownTraits).
function knownTraits() {
  const set = new Map();
  const add = (t) => { t = String(t || '').trim(); if (t && !set.has(t.toLowerCase())) set.set(t.toLowerCase(), t); };
  BASE_TRAITS.forEach(add); state.teams.forEach(t => add(t.name));
  state.chars.forEach(c => (c.traits || []).forEach(add)); (state.knownTraits || []).forEach(add);
  (state.traitRules || []).forEach(r => { add(r.if); add(r.then); });
  return [...set.values()].sort((a, b) => a.localeCompare(b));
}
function rememberTraits(list) {
  const have = new Set((state.knownTraits || []).map(t => t.toLowerCase()));
  state.knownTraits = [...(state.knownTraits || []), ...list.filter(t => !have.has(t.toLowerCase()))];
}

const pickers = {};
// mark: traits to tag (e.g. "from scan")
function traitPicker(id, selected, mark = []) {
  const all = knownTraits();
  const canon = (t) => all.find(x => x.toLowerCase() === t.toLowerCase()) || t;
  pickers[id] = { sel: new Set(selected.map(canon)), mark: new Set(mark.map(canon)), extra: selected.map(canon).filter(t => !all.includes(t)), filter: '' };
  return `<div class="tp" id="tp-${id}">
    <div class="row" style="gap:8px"><input type="search" class="grow" placeholder="Filter traits" data-act="tpFilter" data-on="input" data-id="${id}">
      <span class="small muted" id="tp-count-${id}"></span></div>
    <div class="tp-list" id="tp-list-${id}">${traitPickerList(id)}</div>
    <div class="row" style="gap:8px;margin-top:8px"><input type="text" class="grow" placeholder="Add a new trait" id="tp-new-${id}">
      <button type="button" class="btn" data-act="tpAdd" data-id="${id}">Add</button></div></div>`;
}
function traitPickerList(id) {
  const P = pickers[id];
  const all = [...new Set([...knownTraits(), ...P.extra])];
  const f = P.filter.toLowerCase();
  // hidden traits implied by what's ticked (e.g. Bionic Avenger → Avenger): shown ticked + locked
  const { implied } = expandTraits([...P.sel], state.traitRules);
  const impliedKeys = new Map([...implied].map(([t, src]) => [t.toLowerCase(), src]));
  const via = (t) => impliedKeys.get(t.toLowerCase());
  const cutMap = new Map(traitIssues().filter(i => i.kind === 'cut').map(i => [i.from, i.to]));
  const box = (t) => {
    const v = !P.sel.has(t) && via(t);
    return `<label class="tp-item${P.sel.has(t) || v ? ' on' : ''}${v ? ' implied' : ''}"><input type="checkbox" ${P.sel.has(t) || v ? 'checked' : ''} ${v ? 'disabled' : ''} data-act="tpToggle" data-id="${id}" data-t="${esc(t)}">
    <span class="ellip" title="${esc(t)}${v ? ' (via ' + esc(v) + ')' : ''}">${esc(t)}${v ? `<small class="muted"> via ${esc(v)}</small>` : ''}</span>${cutMap.has(t) ? `<b class="tp-warn" title="Looks cut off: probably ${esc(cutMap.get(t))}. Merge it under More → Traits.">⚠</b>` : ''}${P.mark.has(t) ? '<i class="tp-dot" title="read from screenshot"></i>' : ''}</label>`;
  };
  // implied traits not in the known list yet still need to show
  for (const t of implied.keys()) if (!all.some(a => a.toLowerCase() === t.toLowerCase())) all.push(t);
  const on = all.filter(t => P.sel.has(t) || via(t)).sort((a, b) => a.localeCompare(b));
  const off = all.filter(t => !P.sel.has(t) && !via(t) && (!f || t.toLowerCase().includes(f))).sort((a, b) => a.localeCompare(b));
  setTimeout(() => { const c = $('#tp-count-' + id); if (c) c.textContent = `${on.length} selected`; });
  return (on.length ? `<div class="tp-head">Selected</div><div class="tp-grid">${on.map(box).join('')}</div>` : '') +
    `<div class="tp-head">${f ? 'Matching' : 'All traits'}</div><div class="tp-grid">${off.map(box).join('') || '<span class="small muted">No matches. Add it below.</span>'}</div>`;
}
function redrawPicker(id) { const el = $('#tp-list-' + id); if (el) { el.innerHTML = traitPickerList(id); bind(el); } }
function pickedTraits(id) { return [...(pickers[id]?.sel || [])]; }

ACTIONS.tpToggle = (el) => { const P = pickers[el.dataset.id]; el.checked ? P.sel.add(el.dataset.t) : P.sel.delete(el.dataset.t); redrawPicker(el.dataset.id); };
ACTIONS.tpFilter = (el) => { pickers[el.dataset.id].filter = el.value; redrawPicker(el.dataset.id); };
ACTIONS.tpAdd = (el) => {
  const id = el.dataset.id, inp = $('#tp-new-' + id);
  const t = inp.value.trim(); if (!t) return;
  const P = pickers[id];
  const existing = [...knownTraits(), ...P.extra].find(x => x.toLowerCase() === t.toLowerCase());
  const name = existing || t;
  if (!existing) P.extra.push(name);
  P.sel.add(name); inp.value = ''; redrawPicker(id);
};

/* ------------------------------ Screenshot scan ------------------------------ */
// Reads MSF character screens on-device (js/ocr.js). Each result opens a review
// sheet so the user can confirm before anything is saved.
let scanQueue = [], scanTotal = 0, scanTarget = null;

ACTIONS.scanFiles = (el) => { startScan([...el.files], null); el.value = ''; };
ACTIONS.scanOne = (el) => { const f = el.files[0]; el.value = ''; if (f) startScan([f], el.dataset.id); };

function startScan(files, targetId) {
  if (!files.length) return;
  scanQueue = files; scanTotal = files.length; scanTarget = targetId;
  nextScan();
}
async function nextScan() {
  const file = scanQueue.shift();
  if (!file) { closeSheet(); render(); return; }
  const n = scanTotal - scanQueue.length;
  sheet(`<h2>Reading screenshot${scanTotal > 1 ? ` ${n} of ${scanTotal}` : ''}</h2>
    <p class="muted" id="scan-status">Starting…</p><p class="small muted">Runs on your phone; the image never leaves it.</p>`);
  try {
    const r = await scanScreenshot(file, state.chars.map(c => c.name), (s) => { const e = $('#scan-status'); if (e) e.textContent = s; }, knownTraits());
    reviewScan(r);
  } catch (e) {
    sheet(`<h2>Couldn't read that screenshot</h2><p class="muted">${esc(e.message)}</p>
      <div class="btns"><button class="btn primary block" data-act="scanNext">${scanQueue.length ? 'Next screenshot' : 'Close'}</button></div>`);
  }
}
ACTIONS.scanNext = () => nextScan();

function reviewScan(r) {
  const target = scanTarget && state.chars.find(c => c.id === scanTarget);
  const nameSel = target ? target.name : r.name;
  const names = state.chars.map(c => c.name).sort((a, b) => a.localeCompare(b));
  const newName = (r.rawName || '').replace(/\b\w+/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase());
  const reads = r.powerReads || [];
  const agree = reads.length ? reads.filter(x => x === r.power).length / reads.length : 1;
  const warn = { power: r.power !== undefined && agree < 0.6 };
  const field = (id, label, v) => `<div><label class="f">${label}${v === undefined ? ' <span class="muted">· not found</span>' : warn[id] ? ' <span style="color:var(--accent)">· check this</span>' : ''}</label>
    <input type="number" inputmode="numeric" id="s-${id}" value="${v ?? ''}" placeholder="keep current"></div>`;
  const ab = r.abilities || {};
  sheet(`<h2>Check what was read</h2>
    <div class="row" style="gap:12px;align-items:flex-start">
      <img src="${r.thumb}" alt="" style="width:42%;border-radius:8px;border:1px solid var(--line)">
      <div class="small muted grow">Found: ${r.found.length ? esc(r.found.join(', ')) : 'nothing'}.<br>Stars and ISO-8 aren't readable from this screen. They keep their current values.
      ${(r.traitNotes?.completed || []).map(x => `<br>✂︎ Completed cut-off trait "${esc(x.from)}" → <b>${esc(x.to)}</b>`).join('')}
      ${(r.traitNotes?.cut || []).length ? `<br>✂︎ Cut off, not added: ${r.traitNotes.cut.map(t => `"${esc(t)}"`).join(', ')}. Scroll the trait box in-game and scan again, or add it below.` : ''}</div></div>
    <label class="f">Character${r.name && !target ? ` <span class="muted">· matched "${esc(r.rawName)}" (${Math.round(r.nameScore * 100)}%)</span>` : ''}</label>
    <select id="s-name">
      ${!nameSel ? `<option value="" selected>— pick character —</option>` : ''}
      ${names.map(n => `<option ${n === nameSel ? 'selected' : ''}>${esc(n)}</option>`).join('')}
      <option value="__new">＋ New character…</option></select>
    <input type="text" id="s-newname" placeholder="New character name" value="${esc(newName)}" style="margin-top:6px;display:none">
    <div class="grid2">
      ${field('power', 'In-game power', r.power)}${field('level', 'Level', r.level)}
      ${field('gear', 'Gear tier', r.gear)}<div><label class="f">Role${r.role ? '' : ' <span class="muted">· not found</span>'}</label>
        <select id="s-role"><option value="">keep current</option>${ROLES.map(x => `<option ${x === r.role ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
      ${field('basic', 'Basic', ab.basic)}${field('special', 'Special', ab.special)}
      ${field('ultimate', 'Ultimate', ab.ultimate)}${field('passive', 'Passive', ab.passive)}
    </div>
    <label class="f">Traits${r.traits ? ' <span class="muted">· <i class="tp-dot"></i> = read from screenshot</span>' : ' <span class="muted">· none read</span>'}</label>
    <div id="s-traits-wrap">${traitPicker('scan', [...new Set([...(state.chars.find(c => c.name === nameSel)?.traits || []), ...(r.traits || [])])], r.traits || [])}</div>
    <div class="btns"><button class="btn primary grow" data-act="scanSave">${scanQueue.length ? 'Save & next' : 'Save'}</button>
      <button class="btn" data-act="scanNext">${scanQueue.length ? 'Skip' : 'Cancel'}</button></div>`);
  const sel = $('#s-name'), nn = $('#s-newname');
  sel.addEventListener('change', () => {
    nn.style.display = sel.value === '__new' ? '' : 'none';
    // re-check: chosen character's existing traits + what the scan read
    const ch = state.chars.find(c => c.name === sel.value);
    const w = $('#s-traits-wrap'); w.innerHTML = traitPicker('scan', [...new Set([...(ch?.traits || []), ...(r.traits || [])])], r.traits || []); bind(w);
  });
}

ACTIONS.scanSave = () => {
  const sel = $('#s-name').value;
  const name = sel === '__new' ? $('#s-newname').value.trim() : sel;
  if (!name) return toast('Pick which character this is');
  const traits = pickedTraits('scan');
  const c = ensureChar(state, name);
  c.traits = traits; rememberTraits(traits);
  const v = (k) => { const x = $('#s-' + k).value; return x === '' ? null : num(x); };
  c.owned = true;
  for (const k of ['power', 'level', 'gear']) if (v(k) !== null) c[k] = v(k);
  for (const k of ['basic', 'special', 'ultimate', 'passive']) if (v(k) !== null) c.abilities = { ...c.abilities, [k]: v(k) };
  const role = $('#s-role').value; if (role) c.role = role;
  // the game's caps move over time: never let a real value exceed our caps
  if (c.level > state.caps.level) state.caps.level = c.level;
  if (c.gear > state.caps.gear) state.caps.gear = c.gear;
  const maxAb = Math.max(...Object.values(c.abilities)); if (maxAb > state.caps.ability) state.caps.ability = maxAb;
  persist(); simRosterChanged();
  toast(`${c.name} saved`);
  nextScan();
};

/* ------------------------------ sheet ------------------------------ */
function sheet(html) {
  const s = $('#sheet'); const card = $('.sheet-card', s);
  card.innerHTML = '<button class="x" data-act="closeSheet" aria-label="Close">✕</button>' + html; s.hidden = false; card.scrollTop = 0; bind(card);
}
ACTIONS.closeSheet = () => closeSheet();
function closeSheet() { $('#sheet').hidden = true; }
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

/* ------------------------------ updates ------------------------------ */
// Ask GitHub (bypassing every cache) which version is live; offer a one-tap update if it's newer.
async function checkForUpdate(manual = false) {
  try {
    const t = await (await fetch('sw.js?check=' + Date.now(), { cache: 'no-store' })).text();
    const live = +(t.match(/squad-lab-v(\d+)/) || [])[1];
    if (manual && !(live > APP_VERSION)) toast(`You're on the latest version (${APP_VERSION}).`);
    if (live > APP_VERSION && !document.querySelector('.update-bar')) {
      const bar = document.createElement('div');
      bar.className = 'update-bar';
      bar.innerHTML = `<span>Version ${live} is available (you have ${APP_VERSION}).</span><button class="btn primary">Update now</button>`;
      bar.querySelector('button').onclick = forceUpdate;
      document.body.appendChild(bar);
    }
  } catch { if (manual) toast("Couldn't check: no connection."); }
}
ACTIONS.checkUpdate = () => checkForUpdate(true);
// also check whenever the app comes back to the screen (phones keep it open for days)
let lastUpdCheck = Date.now();
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastUpdCheck > 60000) { lastUpdCheck = Date.now(); checkForUpdate(); } });
async function forceUpdate() {
  try {
    for (const r of await navigator.serviceWorker?.getRegistrations?.() || []) await r.unregister();
    for (const k of await caches.keys()) await caches.delete(k);
  } catch { /* ignore */ }
  location.replace(location.pathname + '?v=' + Date.now());
}

/* ------------------------------ boot ------------------------------ */
(async () => {
  // ask the browser not to clear this site's saved data when space runs low
  try { navigator.storage?.persist?.(); } catch { /* not supported */ }
  try {
    const tok = await finishLogin(state.api);
    if (tok) { Object.assign(state.api, tok); persist(); toast('Connected. Tap Sync roster.'); tab = 'more'; }
  } catch (e) { toast(e.message); }
  render();
  if (state.draftAuto && owned().length) draftStart();
  else if (state.simAuto && owned().length) simStart();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  checkForUpdate();
})();
