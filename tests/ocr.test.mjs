import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScan, matchName } from '../js/ocr.js';
import { seedCharacters } from '../js/data.js';

const names = seedCharacters().map(c => c.name).concat(['Hobgoblin']);

// Real OCR output of tests/fixtures/brawn.png, region by region
const brawn = {
  power: '1155 901',
  name: 'CeRAWNE',
  tier: '~~ Tier [9~',
  level: 'LEVEL 104',
  abil: '9 Calculated Strike\nWi Level 7 [Max]\noe\nayy Gamma Slamma\nBp 2 Level 7 [Max]\n’ \\,\nXE . Showboat\n\n» poyp/7 [Max]\nha) Mastermind Excello\nx Level 5 [Max]',
  traits: 'HERD, GLOBAL, BIO, SUPPORT,\nGAMMA, CHAMPION, CHAPTER\n4 - ANNIHILATION WAVE, FEAR,',
};

test('reads the Brawn screenshot fields', () => {
  const r = parseScan(brawn, names);
  assert.equal(r.name, 'Brawn');
  assert.equal(r.power, 1155901);
  assert.equal(r.level, 104);
  assert.equal(r.gear, 19);
  assert.deepEqual(r.abilities, { basic: 7, special: 7, ultimate: 7, passive: 5 });
  assert.equal(r.role, 'Support');
  assert.ok(r.traits.includes('Hero') && r.traits.includes('Gamma') && r.traits.includes('Fear'));
  assert.ok(r.traits.includes('Chapter 4 - Annihilation Wave'));
});

test('whole-screen fallback text (raw, no crops) still yields level, abilities and traits', () => {
  const full = `ABILITIES \\3 E POWER\noA Calculated Strike MN \\ vw A 155 40 I\nEON Level 7 [Max] ~ EER =\n(NZ re al LS HERD, GLOBAL, BID, SUPPORT,\n- | "4 / 7, ) GAMMA, CHAMPION, CHAPTER\n- '. EE) 4- ANNIHILATION WAVE, FEAR,\nh ” Level 7 [Max] AQ - YY. R nn\n: Q NIARE | & 3 150-8 ®\nLY Showboat G § - © 4@\n(2 | pyp/7 [Max] [- RC\nSAN Mastermind Excello \\ Fe = A\nTY Level 5 [Max] » IY [LLL]\nLEVEL 104 | | XXX\n10, 368,000 h a =\nx \\ [ Activity 1 [ DANROCHES? | has unlocked Hobgoblin!`;
  const r = parseScan({ full }, names);
  assert.equal(r.level, 104);
  assert.deepEqual(r.abilities, { basic: 7, special: 7, ultimate: 7, passive: 5 });
  assert.equal(r.role, 'Support');
  assert.notEqual(r.name, 'Hobgoblin'); // chat line ignored
});

test('fuzzy name matching', () => {
  assert.equal(matchName('CeRAWNE', names).name, 'Brawn');
  assert.equal(matchName('SHE-HULK', names).name, 'She-Hulk');
  assert.equal(matchName('xx', names), null);
  assert.equal(matchName('IKARlS', names).name, 'Ikaris');
});

test('power vote: digit majority, phantom extra digit loses ties, grouped reads count double', async () => {
  const { voteNumber } = await import('../js/ocr.js');
  // real reads from a half-size JPEG of the Brawn screenshot (true value 1,155,901)
  assert.equal(voteNumber([11555901, 1155907, 11559071, 1155901, 1155901, 11559071]), 1155901);
  assert.equal(voteNumber([1155901, 11558901, { n: 1155501, grouped: true }, 1155901, 1155901, 11559071]), 1155901);
  assert.equal(voteNumber([]), undefined);
});

test('a lone confusable character is not taken as gear tier 1', () => {
  assert.equal(parseScan({ tier: 'Tier I' }, []).gear, undefined);
  assert.equal(parseScan({ tier: 'Tier [9' }, []).gear, 19);
});

test('scanned traits snap to the known trait list (case and 1-letter typos)', () => {
  const r = parseScan({ traits: 'HER0, ANNIHILATI0N WAVE, MYSTlC, NEWTHING,' }, [], ['Annihilation Wave']);
  assert.deepEqual(r.traits, ['Hero', 'Annihilation Wave', 'Mystic', 'Newthing']);
});
