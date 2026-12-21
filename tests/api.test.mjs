import test from 'node:test';
import assert from 'node:assert/strict';
import { mapOfficialRoster, isoFromApi } from '../js/api.js';
import { freshState, importRosterJSON } from '../js/store.js';

// Shaped like the documented CharacterInstance with charInfo=full.
const sample = { data: [
  { id: 'Brawn', level: 95, activeYellow: 7, activeRed: 9, gearTier: 18, gearSlots: [true, true, false, false, false, false],
    basic: 7, special: 6, ultimate: 7, passive: 5, power: 412345,
    iso8: { matrix: 'blue', active: 'fortifier', fortifier: 3, health: 5 },
    info: { name: 'Brawn', traits: [{ id: 'Gamma', name: 'Gamma' }, { id: 'Brawler', name: 'Brawler' }, { id: 'Hero', name: 'Hero' }] } },
  { id: 'Locked_Guy', info: { name: 'Locked Guy', traits: [] } },
], meta: { version: 1 } };

test('official roster maps to app fields', () => {
  const r = mapOfficialRoster(sample);
  const b = r[0];
  assert.equal(b.gearTier, 18); assert.equal(b.activeRed, 7); assert.equal(b.role, 'Brawler');
  assert.equal(b.iso8, 8); assert.deepEqual(b.traits, ['Gamma', 'Brawler', 'Hero']);
  assert.equal(r[1].owned, false);
  assert.equal(isoFromApi({ matrix: 'purple', active: 'striker', striker: 5 }), 15);
});

test('mapped roster imports cleanly', () => {
  const st = freshState();
  const res = importRosterJSON(st, { data: mapOfficialRoster(sample).filter(c => c.owned) });
  assert.equal(res.n, 1);
  const c = st.chars.find(c => c.name === 'Brawn');
  assert.equal(c.owned, true); assert.equal(c.gear, 18); assert.equal(c.level, 95); assert.equal(c.power, 412345);
  assert.equal(c.abilities.passive, 5); assert.equal(c.iso, 8); assert.equal(c.role, 'Brawler');
  assert.ok(c.traits.includes('Gamma'));
});

test('portrait links are expanded from urls=part', async () => {
  const { expandUrl } = await import('../js/api.js');
  const j = { data: [{ id: 'Brawn', level: 90, gearTier: 17, activeYellow: 7, power: 1, info: { name: 'Brawn', portrait: 'XPortrait_Brawn.png', traits: [] } }],
    meta: { urlBases: { X: 'https://cdn.example/portraits/' } } };
  assert.equal(mapOfficialRoster(j)[0].portrait, 'https://cdn.example/portraits/Portrait_Brawn.png');
  assert.equal(expandUrl('javascript:alert(1)'), '');
  const st = freshState(); importRosterJSON(st, { data: mapOfficialRoster(j) });
  assert.equal(st.chars.find(c => c.name === 'Brawn').portrait, 'https://cdn.example/portraits/Portrait_Brawn.png');
});

test('roster sync keeps real combat stats (object or CSV)', async () => {
  const { mapOfficialRoster, parseStats } = await import('../js/api.js');
  const obj = { health: 250000, damage: 15000, armor: 7000, critChance: 20, speed: 140 };
  const [a] = mapOfficialRoster({ data: [{ id: 'X', level: 90, stats: obj, info: { name: 'X' } }] });
  assert.equal(a.stats.armor, 7000); assert.equal(a.stats.focus, 0);
  const c = parseStats('250000,15000,7000,3000,2000,150,20,140,10,10,50,0,0,0');
  assert.equal(c.speed, 140); assert.equal(c.blockAmount, 50);
  assert.equal(parseStats(''), null);
});
