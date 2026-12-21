# Squad Lab: a team optimizer for Marvel Strike Force

An installable phone web app that looks at **your** roster and tells you:

1. **Which teams are strongest**, ranked. Each score combines your characters' power, a weakest-link penalty, and a synergy bonus for fielding the full core team.
2. **Which set of teams to lock in.** This is the best group of teams that share no characters, which is what you need for war, raids or several game modes at once.
3. **Where to spend resources.** Every possible next upgrade (gear, level, abilities, stars, ISO-8) is ranked by *team score gained per unit of effort*, and missing characters worth farming are listed too.
4. **What the power formula and synergy are really worth**, measured from your own data (see below).
5. **A fight simulator that runs in the background** while the app is open. Lineups from your roster fight each other thousands of times a second, and the winners are bred into new combinations, so the best teams come out of the results rather than out of a formula.

Everything runs in the browser. Your data stays on your device in local storage, and there is no server and no account.

> Unofficial fan tool. Not affiliated with or endorsed by Scopely or Marvel.

---

## Put it on your phone

1. Push this repo to GitHub. The included workflow (`.github/workflows/pages.yml`) runs the tests and deploys to **GitHub Pages** on every push to `main`. If the first run fails at the Pages step, open **Settings → Pages**, set *Source* to **GitHub Actions**, then re-run the workflow.
2. Open `https://<your-user>.github.io/<repo>/` on your phone.
3. Add it to your home screen:
   - **iPhone (Safari):** Share → *Add to Home Screen*.
   - **Android (Chrome):** ⋮ → *Install app* / *Add to Home screen*.

It then opens full-screen like a native app and works offline.

To run it locally: `npm start` (or any static file server), then open http://localhost:8080.

## Getting your roster in

| Method | How |
|---|---|
| **Try it first** | Rank tab → *Try a demo roster* (fake data). |
| **Manual** | Roster tab → tap a character → set level, gear, stars, abilities, ISO-8 and **in-game power**. Steppers make this quick on a phone. |
| **Screenshots** | Roster → *📷 scan screenshots* (select several at once), or *Fill from screenshot* inside a character. See below. |
| **CSV** | More → Import. Header: `name,level,gear,yellow,red,basic,special,ultimate,passive,iso,power,traits` (traits separated by `\|`). Easy to fill in a spreadsheet. |
| **JSON** | More → Import. Accepts this app's backup, or roster JSON from the official API or community tools. The importer finds the character list and maps common field names (`gearTier`, `activeYellow`, `activeRed`, `iso8`, …). |
| **Official API** *(experimental)* | More → Connect account. See below. |

### Scanning character screenshots

Take a screenshot of a character's screen in the game (the one with ABILITIES, POWER, LEVEL and the gear tier), then pick it in Squad Lab. It reads:

- **name**, matched against your known characters
- **power**, read 6 ways with a per-digit vote; flagged *check this* when the reads disagree
- **level**, **gear tier**, all **four ability levels**
- **traits**, including the **role**, which the simulator uses

Every scan opens a review screen before anything is saved. Stars and ISO-8 aren't shown as text on that screen, so they keep their current values.

Text recognition runs **on your phone** using [Tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0), vendored in `vendor/tesseract/`. The image never leaves the device, and there are no server or AI calls. The first scan loads about 7 MB of recognition files, which are cached after that, so later scans work offline. Fields are cropped from where they sit on the standard phone layout, and the POWER / LEVEL / ABILITIES labels are located first so the crops adjust to other screen shapes. Best results come from full-resolution screenshots: a half-size JPEG still reads fully, while very small images can get a power digit wrong (that's what the review step is for).

### Connecting your account (official MSF API)

Scopely runs a public MSF API for third-party tools. To use it:

1. Register a developer app through the MSF developer hub ([hub.marvelstrikeforce.com](https://hub.marvelstrikeforce.com); questions go to the `#api-faq` channel on the official Discord). You'll get an **API key** and an **OAuth client id**.
2. Add your GitHub Pages URL (for example `https://you.github.io/squad-lab/`) as the app's **redirect URI**.
3. In Squad Lab, open More → Connect account and fill in the API key, client id, and the OAuth *authorize* and *token* URLs shown in the developer docs. Tap **Log in**, then **Sync roster**.

All endpoints are editable because they may change. If the browser login is blocked (some token endpoints don't allow browser requests), paste an access token directly, or download your roster JSON another way and use Import.

## The model (and how it backs out the numbers)

### 1. Character strength and the power formula

Scopely doesn't publish the power formula. Squad Lab models it as

```
power ≈ c + w₁·level + w₂·gear + w₃·gear² + w₄·yellow★ + w₅·red★ + w₆·(sum of ability levels) + w₇·ISO
```

**More → Calibrate** fits those weights to the in-game power you've entered (ridge-regularised least squares) and reports the fit (R²). Afterwards the table shows how much power each upgrade really adds on your account. Once you have about 20 characters with power entered and a range of builds, the fit is usually tight. When a character has in-game power entered, that exact number is used, and the model only fills gaps and predicts upgrades.

### 2. Team score

```
base   = 0.75 · Σ strength + 0.25 · 5 · weakest member      (weakest-link penalty)
synMul = 1 + synergy · ((core members fielded − 1) / 4)^1.5  (full 5/5 core gets the full bonus)
score  = base · synMul · tier · battle-log multiplier
```

- **synergy** (default 0.3, so a full team counts as ×1.30) is set per team under More → Teams.
- **tier** is a meta multiplier you can set if you know a team is top-meta right now. It ships at 1.0 for every team on purpose: rankings come from *your* roster, not from a list that will be out of date next month.
- Alternates fill empty slots but don't count toward synergy.
- **Trait teams:** if your characters have traits (for example from an API import), any trait shared by 5 to 15 of your characters becomes an auto-built team at low synergy, so new teams show up without manual setup.

### 3. Measuring synergy from your fights (the battle log)

Power alone can't tell you how much a team's kit is worth. Fights can. Log fights under More → Battle log (team, your power, opponent power, won or lost). Squad Lab fits

```
P(win) = σ( a + k · ln(myPower / oppPower) + b_team )
```

and turns each team's offset into an **effective power multiplier** `exp(b_team / k)`. For example, "Eternals fight like ×1.25 their power" means the team is 25% better than your average team at the same power. Switch on *Use these in team scores* to feed the measured value back into the rankings. More fights give a more reliable number; with fewer than about 10 per team, treat it as a hint.

### 4. Upgrade advice

For each character on your top 10 teams, the app tries every single next upgrade, re-scores every top team that character plays on (top teams weighted higher), and divides the gain by that upgrade's **effort cost**. Costs are relative units you can tune under More → Settings, so you can push the advice toward whatever you're short on (gold, training modules, shards, and so on). Characters who play on several good teams rise to the top. Tap an upgrade and then **tap when done** to record it.

### 5. Simulation (Sim tab)

A self-play tournament runs in a Web Worker **on your phone**. There is no server and no AI calls, and it stops when the app is closed. Progress is saved every few seconds and picks up where it left off.

**The fight model.** Each character's health and damage scale with its power, shaped by its **role** (Brawler, Blaster, Protector, Support, Controller; set per character in Roster). Fights use a speed bar; basic, special and ultimate abilities on cooldowns; taunts, heals, buffs and turn-meter control; and crits, dodges and a per-fight "form" roll. Upsets happen: about 10% more power wins roughly 68% of the time.

**Synergy is mechanics, not a bonus number.** Teammates who share a team boost each other's damage, join each other's attacks, and give each other turn meter, but **only while they're alive**. Whether "2 weak characters with synergy" beat "2 strong ones without" is decided by the fights. With the default settings it's about 20% for 200k + synergy vs 300k, because a single teammate isn't enough synergy to close a 50% power gap.

**The tournament.** The pool holds your best version of every team, three "power stacks" (your strongest characters, with no regard for synergy) as a control group, and mutants. Lineups fight at random and gain or lose Elo. Every 1,500 fights the weakest discovered lineups are replaced by 1–2 member swaps of the best ones, so it keeps searching your roster for better combinations.

**Backing out the math.** Alongside Elo, the sim fits `P(win) = σ(k·ln(powerA/powerB) + b_A − b_B)` to every fight. `exp((b − b_stack)/k)` is shown as **×N**: *this lineup fights like a synergy-free team with N× its power.* That's the value of its synergy and composition with raw power factored away, and it's averaged per team under "What synergy is worth".

**Matchup lab.** Pick any two lineups and run 1,000 fights. It also searches for the **break-even power**: how much power A would need to tie B. That answers questions like "how much power is this synergy worth against that power stack?"

**Limits.** The sim doesn't know real character kits (Scopely doesn't publish them as data), so it measures how *power, roles and synergy* interact rather than specific counters. Raise a team's synergy slider if its kit is known to be strong. The battle log of your real fights is the ground truth to compare against. The combat knobs are in `SIM` at the top of `js/sim.js`.

## Starting team data

`js/data.js` ships a starter list of well-known teams. **Check it against the current game**, because MSF reworks and adds teams all the time. You can edit teams in the app (More → Teams) or in that file. An API import with traits keeps the trait-based teams current on its own.

## Project layout

```
index.html              app shell
css/app.css             styles (mobile-first, dark)
js/app.js               UI
js/model.js             scoring, calibration, lineup, upgrades, synergy fit (pure, tested)
js/store.js             storage, CSV/JSON import, demo roster
js/api.js               official API connector (OAuth PKCE)
js/sim.js               fight simulator + self-play tournament (pure, tested)
js/sim-worker.js        runs the tournament in the background
js/ocr.js               on-device screenshot reader (parsing is pure + tested)
vendor/tesseract/       Tesseract.js 5.1.1 OCR engine + English model (Apache-2.0)
js/data.js              starter teams, caps, upgrade costs
sw.js, manifest.webmanifest, icons/   PWA (installable, offline)
tests/*.test.mjs        `npm test`, no dependencies (Node 20+)
```
