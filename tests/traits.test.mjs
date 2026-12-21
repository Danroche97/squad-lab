import test from 'node:test';
import assert from 'node:assert/strict';
import { completeScanned, findTraitIssues, expandTraits, renameTrait, tkey } from '../js/traits.js';
import { parseScan } from '../js/ocr.js';

const known = ['Bio', 'Bionic Avenger', 'Chapter 4 - Annihilation Wave', 'Chapter 3 - Ascension', 'Hero', 'Gamma', 'Avenger', 'X-Men'];

test('cut-off scanned trait is completed when only one known trait fits', () => {
  const r = completeScanned(['Hero', 'Chapter 4 -'], known);
  assert.deepEqual(r.traits, ['Hero', 'Chapter 4 - Annihilation Wave']);
  assert.deepEqual(r.completed, [{ from: 'Chapter 4 -', to: 'Chapter 4 - Annihilation Wave' }]);
});

test('ambiguous cut-off is not added, but reported', () => {
  const r = completeScanned(['Hero', 'Chapter'], known, { lastMaybeCut: true });
  assert.deepEqual(r.traits, ['Hero']);
  assert.deepEqual(r.cut, ['Chapter']);
});

test('real short traits are never "completed" into longer ones (Bio stays Bio)', () => {
  const r = completeScanned(['Bio', 'Gamma'], known, { lastMaybeCut: true });
  assert.deepEqual(r.traits, ['Bio', 'Gamma']);
});

test('unknown cut-off with a dangling dash is dropped; a whole new trait is kept', () => {
  const r = completeScanned(['Chapter 9 -', 'Brand New Team'], known);
  assert.deepEqual(r.traits, ['Brand New Team']);
  assert.deepEqual(r.cut, ['Chapter 9 -']);
});

test('within one scan, a prefix of another scanned trait is dropped', () => {
  const r = completeScanned(['Chapter 7 - The', 'Chapter 7 - The End'], []);
  assert.deepEqual(r.traits, ['Chapter 7 - The End']);
});

test('scan text clipped at the box edge gets completed', () => {
  const r = parseScan({ traits: 'HERO, GLOBAL, BIO, SUPPORT,\nGAMMA, CHAMPION, CHAPTER\n4 -' }, [], known);
  assert.ok(r.traits.includes('Chapter 4 - Annihilation Wave'), r.traits.join('|'));
  assert.ok(!r.traits.some(t => /^Chapter 4 -$/i.test(t)));
  assert.ok(r.traits.includes('Bio'));
});

test('cleanup finds cut-offs and duplicates, protects team/base names', () => {
  const list = ['Chapter 4 -', 'Chapter 4 - Annihilation', 'Chapter 4 - Annihilation Wave', 'Avenger', 'avengers', 'Bio', 'Bionic Avenger', 'Mysitc', 'Mystic'];
  const usage = new Map([['Mystic', 5], ['Mysitc', 1], ['Avenger', 3], ['avengers', 1]]);
  const issues = findTraitIssues(list, usage, new Set(['bio']));
  const s = issues.map(i => `${i.kind}:${i.from}->${i.to}`);
  assert.ok(s.includes('cut:Chapter 4 - Annihilation->Chapter 4 - Annihilation Wave'), s.join(' | '));
  assert.ok(s.some(x => x.startsWith('cut:Chapter 4 -->')), s.join(' | '));
  assert.ok(s.includes('dup:avengers->Avenger'), s.join(' | '));
  assert.ok(s.includes('dup:Mysitc->Mystic'), s.join(' | '));
  assert.ok(!s.some(x => x.includes(':Bio->')), 'Bio must not be merged');
});

test('hidden traits: rules expand, chain, and ignore case/plural', () => {
  const rules = [{ if: 'Bionic Avenger', then: 'Avenger' }, { if: 'avengers', then: 'Hero' }];
  const r = expandTraits(['bionic avengers', 'Tech'], rules);
  assert.deepEqual(r.all, ['bionic avengers', 'Tech', 'Avenger', 'Hero']);
  assert.equal(r.implied.get('Avenger'), 'Bionic Avenger');
  assert.equal(r.implied.get('Hero'), 'Bionic Avenger');
  assert.deepEqual(expandTraits(['Tech'], rules).all, ['Tech']);
});

test('rename dedupes', () => {
  assert.deepEqual(renameTrait(['A', 'Chapter 4 -', 'Chapter 4 - Annihilation Wave'], 'chapter 4 -', 'Chapter 4 - Annihilation Wave'), ['A', 'Chapter 4 - Annihilation Wave']);
  assert.equal(tkey('X-Men'), tkey('x men'));
});

test('clipped trait with no known completion is flagged for removal', async () => {
  const { dropTrait } = await import('../js/traits.js');
  const issues = findTraitIssues(['Wave 4 -', 'Hero', 'Chapter 4 - Annihilation Wave'], new Map(), new Set());
  assert.deepEqual(issues.map(i => [i.kind, i.from]), [['junk', 'Wave 4 -']]);
  assert.deepEqual(dropTrait(['Hero', 'wave 4 -'], 'Wave 4 -'), ['Hero']);
});
