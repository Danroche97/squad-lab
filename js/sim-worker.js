// Background simulation worker. Runs only while the app is open; the app
// saves progress so it picks up where it left off next time.
import { Tournament, Draft, runBracket, matchup, breakeven, synergyTable, setKnownTraits, setExtras, fitStats, proven, lastFight, runaways, setFightHook, ENGINE_VERSION } from './sim.js';
postMessage({ type: 'hello', v: ENGINE_VERSION });

let D = null, Did = null, drun = false, dtimer = null, dlast = 0;
let T = null, running = false, delay = 15, batch = 150, timer = null, last = 0, lastFights = 0, rate = 0;

const SPEEDS = { eco: [60, 80], normal: [15, 150], max: [0, 400] };

function loop() {
  if (!running || !T) return;
  T.step(batch);
  const now = Date.now();
  if (now - last > 600) {
    rate = Math.round((T.fights - lastFights) / ((now - last) / 1000));
    last = now; lastFights = T.fights;
    postMessage({ type: 'progress', snap: T.snapshot(), rate });
  }
  timer = setTimeout(loop, delay);
}

function dloop() {
  if (!drun || !D) return;
  try { D.step(batch); }
  catch (e) { // report instead of dying silently: what broke, and who was fighting
    drun = false; const names = (L) => (L || []).map(c => c.name).join(', ');
    postMessage({ type: 'draftError', id: Did, message: String(e && e.message || e), stack: String(e && e.stack || '').split('\n').slice(0, 6).join('\n'), fight: `${names(lastFight.A)} vs ${names(lastFight.B)}`, status: JSON.stringify(D.status || {}).slice(0, 300) });
    return;
  }
  const now = Date.now();
  if (now - dlast > 600 || D.ended) { dlast = now; postMessage({ type: 'draft', id: Did, snap: D.snapshot(), runaways: runaways.length ? { list: [...runaways], count: runaways.count } : null }); }
  if (D.ended) { drun = false; postMessage({ type: 'draftSaved', id: Did, data: D.save() }); return; }
  dtimer = setTimeout(dloop, delay);
}

onmessage = (e) => {
  const m = e.data;
  if (m.extras) setExtras(m.extras);
  if (m.cmd === 'init') {
    T = new Tournament({ chars: m.chars, teams: m.teams, seed: m.seed, setSize: m.setSize });
    if (m.saved) T.restore(m.saved);
    postMessage({ type: 'progress', snap: T.snapshot(), rate: 0 });
  } else if (m.cmd === 'start') {
    if (!T || running) return;
    running = true; last = Date.now(); lastFights = T.fights; loop();
  } else if (m.cmd === 'pause') {
    running = false; clearTimeout(timer);
    if (T) postMessage({ type: 'progress', snap: T.snapshot(), rate: 0 });
  } else if (m.cmd === 'speed') {
    [delay, batch] = SPEEDS[m.speed] || SPEEDS.normal;
  } else if (m.cmd === 'setSize') {
    if (T) T.setSize = m.n;
  } else if (m.cmd === 'save') {
    if (T) postMessage({ type: 'saved', data: T.save() });
  } else if (m.cmd === 'draftInit') {
    // opponents and extra starting points from the evolution sim's proven teams, if it has any
    const top = T ? T.pool.filter(L => L.games >= 30 && L.kind !== 'stack').sort((a, b) => proven(b) - proven(a)).map(L => L.ids) : [];
    drun = false; clearTimeout(dtimer); Did = m.id;
    const field = m.field || top.slice(0, 4), starts = m.starts || top.slice(0, 20);
    D = new Draft({ chars: m.chars, teams: m.teams, saved: m.saved, maxTeams: m.maxTeams || 0, field, starts, seed: m.seed });
    postMessage({ type: 'draftInputs', id: Did, field, starts }); // so a stuck draft can be replayed exactly
    postMessage({ type: 'draft', id: Did, snap: D.snapshot() });
  } else if (m.cmd === 'draftMax') {
    if (!D || m.id !== Did) return;
    D.setMax(m.n); postMessage({ type: 'draft', id: Did, snap: D.snapshot() }); postMessage({ type: 'draftSaved', id: Did, data: D.save() });
  } else if (m.cmd === 'trace') { // replay mode: name every fight before it runs, so the one that never ends is known
    let n = 0; setFightHook((A, B, seed) => postMessage({ type: 'trace', n: ++n, A: A.map(c => c.name), B: B.map(c => c.name), seed }));
  } else if (m.cmd === 'draftStart') {
    if (!D || drun || D.ended) return; drun = true; dlast = 0; dloop();
  } else if (m.cmd === 'draftPause') {
    drun = false; clearTimeout(dtimer); if (D) { postMessage({ type: 'draft', id: Did, snap: D.snapshot() }); postMessage({ type: 'draftSaved', id: Did, data: D.save() }); }
  } else if (m.cmd === 'draftSave') {
    if (D) postMessage({ type: 'draftSaved', id: Did, data: D.save() });
  } else if (m.cmd === 'bracket') {
    postMessage({ type: 'bracket', id: m.id, data: { ...runBracket({ chars: m.chars, teams: m.teams, lineups: m.lineups, n: m.n || 100, seed: m.seed }), lineups: m.lineups, seed: m.seed } });
  } else if (m.cmd === 'matchup') {
    setKnownTraits([...m.A, ...m.B].flatMap(c => c.traits || []).concat(m.teams.map(t => t.name)));
    fitStats(m.all || [...m.A, ...m.B]);
    const syn = synergyTable(m.teams);
    const wr = matchup(m.A, m.B, syn, { n: m.n || 1000, seed: Date.now() % 1e9 });
    const be = breakeven(m.A, m.B, syn, { n: 300 });
    postMessage({ type: 'matchup', id: m.id, wr, be });
  }
};
