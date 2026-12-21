// Seed game data. This is a STARTING POINT, not an authority:
// MSF adds characters and reworks teams constantly. Everything here can be
// edited in the app (Roster → character → traits, Teams → edit) or replaced by
// importing data from the official API, which carries real trait lists.
//
// synergy: how much this team's kit depends on all members being present
//          (0 = none, 1 = huge). Neutral default is 0.3.
// tier:    a meta multiplier you can tune to your game mode / opinion.
//          Shipped at 1.0 for every team on purpose: the app ranks teams on
//          YOUR roster, not on a meta list that would be stale by next month.

export const SEED_TEAMS = [
  { id: 'eternals', name: 'Eternals', core: ['Ikaris', 'Sersi', 'Kingo', 'Gilgamesh', 'Ajak'], alts: ['Thena', 'Makkari', 'Phastos', 'Sprite'] },
  { id: 'gamma', name: 'Gamma', core: ['Hulk', 'She-Hulk', 'Abomination', 'Red Hulk', 'Brawn'], alts: [] },
  { id: 'guardians', name: 'Guardians', core: ['Star-Lord', 'Gamora', 'Drax', 'Rocket Raccoon', 'Groot'], alts: ['Mantis', 'Nebula', 'Yondu'] },
  { id: 'kree', name: 'Kree', core: ['Ronan the Accuser', 'Korath', 'Minn-Erva', 'Kree Royal Guard', 'Kree Cyborg'], alts: ['Kree Oracle', 'Kree Noble'] },
  { id: 'wakanda', name: 'Wakandan', core: ['Black Panther', 'Shuri', 'Okoye', "M'Baku", 'Nakia'], alts: ['Ironheart'] },
  { id: 'asgard', name: 'Asgardians', core: ['Thor', 'Loki', 'Hela', 'Sif', 'Heimdall'], alts: ['Valkyrie'] },
  { id: 'brotherhood', name: 'Brotherhood', core: ['Magneto', 'Mystique', 'Pyro', 'Toad', 'Blob'], alts: ['Sabretooth'] },
  { id: 'sinister', name: 'Sinister Six', core: ['Doctor Octopus', 'Green Goblin', 'Mysterio', 'Vulture', 'Rhino'], alts: ['Electro', 'Kraven', 'Scorpion'] },
  { id: 'ff', name: 'Fantastic Four', core: ['Mister Fantastic', 'Invisible Woman', 'Human Torch', 'The Thing', 'Silver Surfer'], alts: [] },
  { id: 'darkhold', name: 'Darkhold', core: ['Scarlet Witch', 'Agatha Harkness', 'Morgan Le Fay', 'Doctor Voodoo', 'Blade'], alts: [] },
  { id: 'xforce', name: 'X-Force', core: ['Deadpool', 'Domino', 'Cable', 'X-23', 'Colossus'], alts: [] },
  { id: 'xmen', name: 'X-Men', core: ['Cyclops', 'Wolverine', 'Storm', 'Jean Grey', 'Phoenix'], alts: ['Colossus', 'Psylocke', 'Gambit', 'Rogue'] },
  { id: 'inhumans', name: 'Inhumans', core: ['Black Bolt', 'Medusa', 'Crystal', 'Karnak', 'Ms. Marvel'], alts: ['Yo-Yo', 'Quake'] },
  { id: 'defenders', name: 'Defenders', core: ['Daredevil', 'Luke Cage', 'Iron Fist', 'Jessica Jones', 'Elektra'], alts: ['Moon Knight'] },
  { id: 'young', name: 'Young Avengers', core: ['Kate Bishop', 'Wiccan', 'Hulkling', 'Stature', 'Patriot'], alts: ['Ms. Marvel'] },
  { id: 'shield', name: 'S.H.I.E.L.D.', core: ['Nick Fury', 'Maria Hill', 'Agent Coulson', 'Sharon Carter', 'Black Widow'], alts: ['Captain America'] },
  { id: 'avengers', name: 'Avengers', core: ['Captain America', 'Iron Man', 'Thor', 'Black Widow', 'Hawkeye'], alts: ['Captain Marvel', 'Vision', 'Falcon'] },
];

// Starting traits per character = names of the seeded teams they appear in.
export function seedCharacters(teams = SEED_TEAMS) {
  const map = new Map();
  for (const t of teams) {
    for (const name of [...t.core, ...t.alts]) {
      if (!map.has(name)) map.set(name, { id: slug(name), name, traits: [] });
      const c = map.get(name);
      if (!c.traits.includes(t.name)) c.traits.push(t.name);
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Game-wide trait categories always offered in the trait picker. Team names and
// every trait seen on any character (scans, imports, manual) are added to these.
export const BASE_TRAITS = ['Hero', 'Villain', 'Global', 'Cosmic', 'City', 'Bio', 'Mutant', 'Mystic', 'Skill', 'Tech',
  'Blaster', 'Brawler', 'Controller', 'Protector', 'Support', 'Legendary', 'Minion'];

export function slug(s) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');
}

// Game caps used for "next upgrade" suggestions. Editable in Settings.
export const DEFAULT_CAPS = { level: 110, gear: 20, yellow: 7, red: 7, ability: 8, iso: 15 };

// Relative effort ("cost") of each upgrade step. Units are arbitrary; only the
// ratios matter. Tune them in Settings to match what YOU are short on.
export const DEFAULT_COSTS = {
  level5: { base: 1, perStep: 0.02 },   // +5 levels; cost grows with current level
  gear: { base: 2, perStep: 0.6 },       // +1 gear tier; grows with tier
  ability: { base: 1.5, perStep: 0.6 },  // +1 ability level
  yellow: { base: 3, perStep: 2 },       // +1 yellow star (shards)
  red: { base: 4, perStep: 2.5 },        // +1 red star
  iso: { base: 2, perStep: 0.3 },        // +1 ISO-8 class step
  unlock: { base: 25, perStep: 0 },      // farm/unlock a missing character
};
