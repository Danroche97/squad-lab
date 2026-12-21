// Background simulation worker. Runs only while the app is open; the app
// saves progress so it picks up where it left off next time.
import { Tournament, matchup, breakeven, synergyTable, setKnownTraits, fitStats } from './sim.js';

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

onmessage = (e) => {
  const m = e.data;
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
  } else if (m.cmd === 'matchup') {
    setKnownTraits([...m.A, ...m.B].flatMap(c => c.traits || []).concat(m.teams.map(t => t.name)));
    fitStats(m.all || [...m.A, ...m.B]);
    const syn = synergyTable(m.teams);
    const wr = matchup(m.A, m.B, syn, { n: m.n || 1000, seed: Date.now() % 1e9 });
    const be = breakeven(m.A, m.B, syn, { n: 300 });
    postMessage({ type: 'matchup', id: m.id, wr, be });
  }
};
