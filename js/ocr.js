// Read a character from an MSF character-screen screenshot, ON THE DEVICE.
// Uses Tesseract (open-source OCR) compiled to WebAssembly, vendored in
// /vendor/tesseract, so no image ever leaves the phone and nothing is called
// remotely. The first scan downloads ~7 MB once; the service worker caches it.
//
// Strategy: the game font is stylised and sits on busy art, so whole-screen
// OCR misses things. We crop each field (regions measured on the standard
// phone layout), upscale, auto-threshold (Otsu) and OCR each crop with a
// mode suited to it. A whole-screen pass runs too as a fallback for
// different aspect ratios (tablets). parseScan() turns text into fields and
// is pure, so it is unit-tested.

import { slug, BASE_TRAITS } from './data.js';
import { completeScanned, dangling } from './traits.js';

// fractions of image width / height, measured on a 2.17:1 phone screenshot
// `px` = target crop height in pixels after upscaling (small screenshots get enlarged more)
const REGIONS = {
  power: { r: [0.71, 0.14, 0.15, 0.09], mode: 'max', psm: '7', wl: '0123456789,.', px: 380 },
  traits: { r: [0.71, 0.225, 0.17, 0.11], mode: 'max', psm: '6', px: 450 },
  abil: { r: [0.08, 0.15, 0.21, 0.45], mode: 'lum', psm: '6', px: 1800 },
  level: { r: [0.08, 0.63, 0.21, 0.07], mode: 'lum', psm: '7', px: 280 },
  name: { r: [0.40, 0.75, 0.20, 0.07], mode: 'max', psm: '7', px: 300 },
  tier: { r: [0.44, 0.695, 0.12, 0.05], mode: 'max', psm: '7', px: 220 },
};
// where the "POWER" and "LEVEL" labels sit on the reference layout (left edge x, centre y).
// Finding them on the actual screenshot lets us shift/scale the regions above to fit
// letterboxed, cropped or differently shaped screens.
const ANCHORS = { POWER: [0.7207, 0.1307], LEVEL: [0.0819, 0.6648], ABILITIES: [0.0805, 0.1280] };

export function fitLayout(found) {
  const P = found.POWER, L = found.LEVEL, A = found.ABILITIES;
  let sx, sy;
  if (P && L) {
    sx = (P[0] - L[0]) / (ANCHORS.POWER[0] - ANCHORS.LEVEL[0]);
    sy = (P[1] - L[1]) / (ANCHORS.POWER[1] - ANCHORS.LEVEL[1]);
  } else if (P && A) { // same row: gives horizontal scale; assume uniform scaling
    sx = (P[0] - A[0]) / (ANCHORS.POWER[0] - ANCHORS.ABILITIES[0]);
    sy = sx * (found.aspectRef || 1);
  } else return null;
  if (!(sx > 0.4 && sx < 2.5 && sy > 0.4 && sy < 2.5)) return null;
  return { sx, sy, ox: P[0] - sx * ANCHORS.POWER[0], oy: P[1] - sy * ANCHORS.POWER[1] };
}
export function mapRegion([x, y, w, h], T) {
  if (!T) return [x, y, w, h];
  let nx = T.ox + T.sx * x, ny = T.oy + T.sy * y, nw = T.sx * w, nh = T.sy * h;
  nx = Math.max(0, nx); ny = Math.max(0, ny);
  return [nx, ny, Math.min(nw, 1 - nx), Math.min(nh, 1 - ny)];
}

/* ----------------------------- pure parsing ----------------------------- */

const ROLE_NAMES = ['Blaster', 'Brawler', 'Controller', 'Protector', 'Support'];
const COMMON_TRAITS = [...BASE_TRAITS, 'Champion', 'Fear', 'Gamma', 'Avenger', 'Spider-Verse', 'X-Men', 'Kree', 'Shield'];

// common OCR confusions when a digit is expected
const toDigits = (s) => s.replace(/[\[\]Il|!]/g, '1').replace(/[Oo]/g, '0').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2');

export function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

// best fuzzy match of a known name inside noisy OCR text
export function matchName(text, names) {
  const t = String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (t.length < 2) return null;
  let best = null;
  for (const name of names) {
    const n = name.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (n.length < 2) continue;
    let d = Infinity;
    // slide windows of len n-1..n+1 over the OCR text
    for (let L = Math.max(1, n.length - 1); L <= n.length + 1; L++) {
      for (let i = 0; i + L <= t.length; i++) d = Math.min(d, lev(t.slice(i, i + L), n));
      if (t.length < L) d = Math.min(d, lev(t, n));
    }
    const score = 1 - d / n.length - (t.length > n.length + 4 ? 0.05 : 0);
    if (!best || score > best.score || (score === best.score && n.length > best.len)) best = { name, score, len: n.length };
  }
  return best && best.score >= 0.6 ? best : null;
}

// snap an OCR'd trait to the known list: exact (any case) first, then 1 typo for 4+ letters
function fixTrait(w, known) {
  const W = w.trim().replace(/\s+/g, ' ');
  if (!W) return null;
  const U = W.toUpperCase();
  const exact = known.find(t => t.toUpperCase() === U);
  if (exact) return exact;
  if (W.length >= 4) {
    let best = null, bd = 2;
    for (const t of known) { const d = lev(U, t.toUpperCase()); if (d < bd) { bd = d; best = t; } }
    if (best) return best;
  }
  return W.toLowerCase().replace(/(^|[\s-])\S/g, (m) => m.toUpperCase());
}

/**
 * texts: { power, traits, abil, level, name, tier, full } raw OCR strings
 * names: known character names
 * returns { name, nameScore, rawName, power, level, gear, abilities, traits, role, found: [...] }
 */
export function parseScan(texts, names = [], traitList = []) {
  const known = [...new Set([...traitList, ...COMMON_TRAITS])];
  const full = (texts.full || '').split('\n').filter(l => !/activity|unlocked|has unl/i.test(l)).join('\n');
  const out = { found: [] };

  // power: biggest comma-grouped number (crop first, then whole screen near "POWER")
  const nums = (s) => (String(s || '').match(/\d[\d,.\s]{3,}\d/g) || []).map(x => +x.replace(/[^\d]/g, '')).filter(n => n >= 1000 && n < 1e8);
  let pw = nums(texts.power);
  if (!pw.length) { const m = full.match(/POWER[\s\S]{0,80}/i); pw = nums(m && m[0]); }
  if (pw.length) { out.power = Math.max(...pw); out.found.push('power'); }

  // character level: "LEVEL 104"
  const lvlSrc = [texts.level, full].filter(Boolean).join('\n');
  const lm = lvlSrc.match(/LEVEL\s*([0-9OIl|\]\[]{1,3})(?!\s*[\[(]?\s*max)/);
  if (lm) { const v = +toDigits(lm[1]); if (v >= 1 && v <= 200) { out.level = v; out.found.push('level'); } }

  // abilities: first four "Level N" / "N [Max]" lines, in game order
  let abl = [];
  for (const src of [texts.abil, full]) {
    abl = [];
    for (const line of String(src || '').split('\n')) {
      if (/LEVEL\s+\d{2,}/.test(line)) continue; // character level line
      const m = line.match(/[Ll]e?v?e?[l1]\s*([0-9Il|\]\[])\b/) || line.match(/([0-9])\s*[\[(]?\s*M[ao]x/i);
      if (m) { const v = +toDigits(m[1]); if (v >= 1 && v <= 9) abl.push(v); }
      if (abl.length === 4) break;
    }
    if (abl.length === 4) break;
  }
  if (abl.length === 4) { out.abilities = { basic: abl[0], special: abl[1], ultimate: abl[2], passive: abl[3] }; out.found.push('abilities'); }

  // gear tier: "Tier 19" (red on red, so allow digit confusions)
  const tm = [texts.tier, full].filter(Boolean).join('\n').match(/T[il1|]er\s*([0-9OIl|\]\[]{1,2})/i);
  if (tm && /\d/.test(tm[1])) { const v = +toDigits(tm[1]); if (v >= 1 && v <= 25) { out.gear = v; out.found.push('gear'); } }

  // traits: comma list under the power
  let tsrc = texts.traits;
  if (!tsrc) { const m = full.match(/POWER[\s\S]*?\n([\s\S]*?)(ISO|I5O|150)/i); tsrc = m && m[1]; }
  if (tsrc) {
    const joined = tsrc.replace(/\n/g, ' ').replace(/\s+/g, ' ');
    const raw = joined.split(',').map(s => s.replace(/[^A-Za-z0-9\- ]/g, ' ').replace(/\s+/g, ' ').replace(/^\s+/, '')).filter(s => /[A-Za-z]{2,}/.test(s));
    const fixed = raw.map(t => (dangling(t) ? t.replace(/\b\w+/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase()) : fixTrait(t, known))).filter(Boolean);
    // the list box clips text: complete cut-off traits from the known list, drop ones we can't
    const c = completeScanned(fixed, known, { lastMaybeCut: !/,\s*$/.test(joined.trim()) });
    if (c.traits.length) { out.traits = c.traits; out.found.push('traits'); }
    out.traitNotes = { completed: c.completed, cut: c.cut };
    const role = out.traits && ROLE_NAMES.find(r => out.traits.includes(r));
    if (role) { out.role = role; out.found.push('role'); }
  }

  // name: fuzzy match against known characters (name crop, then whole screen)
  out.rawName = String(texts.name || '').replace(/[^A-Za-z0-9 .\-']/g, '').trim();
  let m = matchName(texts.name, names);
  if (!m && full) { const w = matchName(full.replace(/\n/g, ' '), names); if (w && w.score >= 0.85) m = w; }
  if (m) { out.name = m.name; out.nameScore = m.score; out.found.push('name'); }
  return out;
}

/* ----------------------------- browser part ----------------------------- */

let worker = null, idleTimer = null;

function loadScript(src) {
  return new Promise((res, rej) => {
    if (window.Tesseract) return res();
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load the text reader'));
    document.head.appendChild(s);
  });
}

async function getWorker(onStatus) {
  clearTimeout(idleTimer);
  if (worker) return worker;
  const base = new URL('vendor/tesseract/', document.baseURI).href;
  onStatus?.('Loading text reader (first time ~7 MB)…');
  await loadScript(base + 'tesseract.min.js');
  worker = await window.Tesseract.createWorker('eng', 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base });
  return worker;
}
function releaseSoon() { clearTimeout(idleTimer); idleTimer = setTimeout(() => { worker?.terminate(); worker = null; }, 60000); }

function prep(img, [fx, fy, fw, fh], mode, targetPx, trimGap = false) {
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const sw = fw * W, sh = fh * H;
  const k = Math.min(Math.max(targetPx / Math.max(1, sh), 1), 8, 3000 / Math.max(1, sw)); // enlarge small text, cap size
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, fx * W, fy * H, sw, sh, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height), a = d.data, n = a.length / 4;
  const lum = new Float32Array(n); let mn = 255, mx = 0;
  for (let i = 0; i < n; i++) {
    const r = a[i * 4], gg = a[i * 4 + 1], b = a[i * 4 + 2];
    const v = mode === 'max' ? Math.max(r, gg, b) : 0.299 * r + 0.587 * gg + 0.114 * b;
    lum[i] = v; if (v < mn) mn = v; if (v > mx) mx = v;
  }
  // Otsu threshold → black text on white (game text is light on dark)
  const hist = new Array(256).fill(0), norm = (v) => Math.round(((v - mn) / (mx - mn || 1)) * 255);
  for (let i = 0; i < n; i++) hist[norm(lum[i])]++;
  let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sB = 0, wB = 0, best = -1, th = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += t * hist[t];
    const v = wB * wF * (sB / wB - (sum - sB) / wF) ** 2; if (v > best) { best = v; th = t; }
  }
  for (let i = 0; i < n; i++) { const v = norm(lum[i]) > th ? 0 : 255; a[i * 4] = a[i * 4 + 1] = a[i * 4 + 2] = v; a[i * 4 + 3] = 255; }
  g.putImageData(d, 0, 0);
  if (!trimGap) return c;
  // Keep only the first run of glyphs: cut at the first blank gap wider than
  // ~0.8× the crop height (separates the power number from the icon beside it).
  const cw = c.width, ch = c.height, ink = new Array(cw).fill(0);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (a[(y * cw + x) * 4] === 0) ink[x]++;
  const minInk = Math.max(1, ch * 0.02);
  let start = ink.findIndex(v => v >= minInk);
  if (start < 0) return c;
  let gap = 0, end = cw;
  for (let x = start; x < cw; x++) {
    if (ink[x] < minInk) { if (++gap > ch * 0.8) { end = x - gap + 1; break; } } else gap = 0;
  }
  const pad = Math.round(ch * 0.15);
  const x0 = Math.max(0, start - pad), x1 = Math.min(cw, end + pad);
  const o = document.createElement('canvas'); o.width = x1 - x0; o.height = ch;
  const og = o.getContext('2d'); og.fillStyle = '#fff'; og.fillRect(0, 0, o.width, ch);
  og.drawImage(c, x0, 0, x1 - x0, ch, 0, 0, x1 - x0, ch);
  return o;
}

export async function loadImage(file) {
  const url = URL.createObjectURL(file);
  const img = new Image(); img.src = url; await img.decode();
  return { img, url };
}

/** Scan one screenshot (File or Blob). Returns parseScan() result + raw texts. */
export async function scanScreenshot(file, names, onStatus, traitList = []) {
  const { img, url } = await loadImage(file);
  const w = await getWorker(onStatus);
  const texts = {};
  try {
    // 1. whole screen: fallback text + locate the POWER / LEVEL labels
    onStatus?.('Finding the layout…');
    await w.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' });
    // raw image (Tesseract binarises it itself; our threshold would erase the small labels)
    const W0 = img.naturalWidth || img.width, H0 = img.naturalHeight || img.height;
    const fullC = document.createElement('canvas');
    const kf = Math.min(1, 3000 / W0);
    fullC.width = Math.round(W0 * kf); fullC.height = Math.round(H0 * kf);
    fullC.getContext('2d').drawImage(img, 0, 0, fullC.width, fullC.height);
    const full = await w.recognize(fullC, {}, { blocks: true, text: true });
    texts.full = full.data.text;
    const found = {};
    for (const wd of full.data.words || []) {
      const t = wd.text.replace(/[^A-Z]/g, '');
      if ((t === 'POWER' || t === 'LEVEL' || t === 'ABILITIES') && !found[t]) found[t] = [wd.bbox.x0 / fullC.width, (wd.bbox.y0 + wd.bbox.y1) / 2 / fullC.height];
    }
    found.aspectRef = (W0 / H0) / (2868 / 1320); // reference screenshot aspect
    const T = fitLayout(found);
    // 2. each field, cropped and cleaned up
    for (const [k, R] of Object.entries(REGIONS)) {
      onStatus?.(`Reading ${k}…`);
      await w.setParameters({ tessedit_pageseg_mode: R.psm, tessedit_char_whitelist: R.wl || '' });
      texts[k] = (await w.recognize(prep(img, mapRegion(R.r, T), R.mode, R.px))).data.text;
    }
    // power is the field that matters most: read it 4 ways and vote per digit
    const reads = [];
    await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: REGIONS.power.wl });
    for (const mode of ['max', 'lum']) for (const px of [260, 340, 440]) {
      const t = (await w.recognize(prep(img, mapRegion(REGIONS.power.r, T), mode, px, true))).data.text;
      const p = parseScan({ power: t }, []).power;
      if (p) reads.push({ n: p, grouped: /^\s*\d{1,3}([,.]\d{3})+\s*$/.test(t) });
    }
    const res = parseScan(texts, names, traitList);
    const voted = voteNumber(reads);
    if (voted) { res.power = voted; if (!res.found.includes('power')) res.found.push('power'); }
    res.powerReads = reads.map(r => r.n);
    res.layout = T ? 'anchored' : 'default';
    res.texts = texts; res.thumb = url;
    return res;
  } finally { releaseSoon(); }
}

// digit-by-digit majority vote across several reads of the same number
// values: numbers, or { n, grouped } where grouped = the read showed 1,234,567 separators
export function voteNumber(values) {
  const v = values.map(x => (typeof x === 'object' ? x : { n: x, grouped: false }))
    .filter(x => Number.isFinite(x.n) && x.n > 0).map(x => ({ s: String(Math.round(x.n)), w: x.grouped ? 2 : 1 }));
  if (!v.length) return undefined;
  const lens = {}; v.forEach(x => (lens[x.s.length] = (lens[x.s.length] || 0) + x.w));
  // ties → shorter: a phantom extra digit is a more common misread than a dropped one
  const L = +Object.entries(lens).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const same = v.filter(x => x.s.length === L);
  let out = '';
  for (let i = 0; i < L; i++) {
    const c = {}; same.forEach(x => (c[x.s[i]] = (c[x.s[i]] || 0) + x.w));
    out += Object.entries(c).sort((a, b) => b[1] - a[1])[0][0];
  }
  return +out;
}

export function knownNames(chars) { return chars.map(c => c.name); }
export { slug };
