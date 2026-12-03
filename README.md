<div align="center">

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.png">
  <img src="assets/readme/hero-dark.png" alt="openGym — personal Top Set & Back-Offs fork" width="100%">
</picture>
</p>

<h1>openGym — Personal Fork</h1>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-a3e635?style=flat-square&labelColor=0c0e12&color=a3e635" alt="AGPL-3.0"></a>
</p>

<p>
  A personal, standalone fork of <a href="https://github.com/DuarteSantos8/openGym"><strong>DuarteSantos8/openGym</strong></a> built around an automatic <strong>Top Set &amp; Back-Offs</strong> training workflow.
</p>

</div>

---

## About & Upstream Credit

This app is a personal fork of [openGym](https://github.com/DuarteSantos8/openGym) by Duarte Santos. All of the core workout-tracking foundation comes from upstream openGym — including the 5,600+ exercise library with animations, multi-gym equipment profiles, plate calculator, rest timers, body metrics, watch integrations, and optional self-hosted sync — with the original [AGPL-3.0 license](LICENSE) preserved untouched.

On top of that foundation, this fork adds a tailored **Top Set & Back-Offs** auto-progression system designed for day-to-day training in real gyms. Custom additions in this fork are **English-only** (upstream translations remain untouched).

---

## What This Fork Adds

### Top Set & Back-Offs Auto-Progression
- **Set 1 drives your progression:** Pick a target rep range (for example, 6–10 reps). Push your first working set inside that range. When Set 1 hits the top of the range cleanly with your chosen effort reserve left in the tank, your next session automatically adds weight and starts you back at the bottom of the range.
- **Smart live adjustments on Sets 2+:** As soon as you check off Set 1 (and each set after), the app adjusts your remaining open sets automatically. On a typical 3-set lift, target effort steps up across sets (for example, RPE 8 → 9 → 10). Whenever that extra effort covers normal fatigue and keeps you comfortably inside your rep range, the app **keeps the same weight on the bar**. Only when staying heavy would drop you to the bottom of your range or lower does it step the load down onto your gym's actual plates, owned dumbbells, or custom machine stack.
- **No unfair penalties:** Lighter back-off sets never count against progression, and an off-day that still lands inside your rep range (such as 7 reps on a 6–10 lift) simply holds the weight without counting as a miss.
- **Automatic stall recovery & flat-run hints:** Only falling below the bottom of your rep range on Set 1 (or jumping ahead to an unprescribed heavier weight and missing the minimum reps) counts as a missed session. Three consecutive misses trigger an automatic ~10% deload to rebuild momentum, and four sessions stuck at the same weight without improving show a gentle micro-loading suggestion.
- **Independent tracking per routine:** Heavy Day and Volume Day routines track the same exercise separately, while a brand-new routine automatically borrows your latest strength baseline on Day 1.

### Weighted Pull-Ups & Dips (Bodyweight + Belt Physics)
- Across **53 built-in hanging pull-ups, chin-ups, and bar/ring dips** (plus matching custom pull-up, chin-up, and dip exercises — excluding push-ups, muscle-ups, bench dips, and assisted machines), the app calculates back-off drops, deloads, and weight jumps from the **total weight you actually move (your bodyweight plus any belt or vest load)**.
- Supports dropping a fatigued back-off set or deload all the way down to **0 kg (bodyweight only)** and seamlessly climbing right back onto added belt weight without losing progression tracking.
- If you have not logged a bodyweight weigh-in yet, it safely falls back to belt-only behavior instead of guessing.

### Automatic Coarse-Jump Bridge
- Automatically checks **every** upcoming weight jump — whether it is a steep dumbbell jump (like 10 → 12.5 kg), a wide machine stack pin, or a 5 kg jump on a tight 6–8 rep range.
- If the next available weight would be too heavy to reach the bottom of your rep range at your target reserve, the app holds your current weight and nudges **Set 1's rep goal up one rep at a time (up to +6 extra reps per side)** until you are strong enough to make the jump — while keeping your back-off sets inside your normal rep range.
- If you reach that +6-rep ceiling and the jump is still too large, the app holds steady and tells you the exact reps needed to unlock the next weight (suggesting a smaller weight step or a wider rep range).

### Live "Next Time" Preview
- Once Set 1 is checked off (both sides on single-arm or single-leg lifts) in **Cards**, **List** (full), or **Focus** view, a compact **"Next time (as things stand):"** bar appears right on the exercise card showing what your next session would open at.
- Starts **collapsed by default** (including on deloads, which use a gold accent) so phone screens stay clean; tap it anytime to expand or hide the full explanation. Updates live if you edit your set and hides when Set 1 is unticked, in Compact view, or on exercises excluded from progression.

### Workout History Start Time
- Both the **History** list and opened workout summaries display the 24-hour clock time each session started (for example, `Mon, 30 Nov at 17:04 · 1h 22m · 5,677.5 kg`).

---

## Quick-Start Guide for the Gym

### 1. Two-Minute Setup
1. Open the **Plan** tab and create or edit a routine.
2. Set the routine (or individual exercise) progression rule to **Top set & back-offs**.
3. Give each exercise a rep range — for example, **6–10** for main compounds or **8–12** / **10–15** for accessories.
4. *(Recommended)* Turn on **RPE** or **RIR** under **Settings → Workout** so the app can factor effort into live back-offs and weight jumps.

### 2. Walking Through a Normal 3-Set Exercise
Imagine **Lat Pulldown** set to **3 × 6–10** at **60 kg** with a default **RPE 8 → 9 → 10** ramp:

1. **Open the card:** Set 1 is already pre-filled with your current target (say **60 kg × 10**).
2. **Complete Set 1:** You hit **60 kg × 10 at RPE 8** and check it off. Two things happen right away:
   - The **"Next time (as things stand):"** bar appears showing your next session's target (for instance, **65 kg × 6** if the next pin is manageable, or **60 kg × 11** if the stack jump is steep).
   - Sets 2 and 3 stay at **60 kg** because stepping up to RPE 9 covers Set 1's fatigue. *(If instead you had ground out an all-out 60 kg × 6 at RPE 10, Set 2 would automatically drop to a lighter stack pin so you stay inside 6–10 reps.)*
3. **Complete Sets 2 & 3:** Log Set 2 (say **60 kg × 8 at RPE 9**). Set 3 adjusts again if needed for your final all-out RPE 10 set. Check off Set 3 and move on to the next exercise.

### 3. Practical Tips
- **Enter your gym's real gear once:** In **Settings → Equipment**, add your owned dumbbells, plates, bars, or custom machine stacks. Back-offs and weight jumps will always land on loads your gym actually has.
- **Rate Set 1 honestly:** Logging RPE/RIR (or marking **Taken to failure** from the set number menu) prevents premature weight jumps after an ugly grind and keeps Set 2's load accurate.
- **Log a weigh-in for weighted pull-ups & dips:** Recording your bodyweight lets the app use real total-body load when scaling back-offs, deloads, and jumps.
- **Override any open set freely:** If you type or step a different weight on Set 2 or Set 3 yourself, the app respects your manual weight and will not overwrite it.
- **Make permanent changes in the Plan tab:** Editing an exercise's settings *during* a live workout only changes today's card. Edit the routine in **Plan** whenever you want a new rep range, set count, or weight step to stick for future sessions.
- **Expand the preview only when curious:** **"Next time (as things stand):"** shows your next target in one line and keeps the detailed explanation tucked away until you tap it.

---

## Fork Scope & Roadmap

This fork is kept intentionally lean for personal daily use:

- **Progression math:** Pure Epley 1RM estimation with fixed acute inter-set fatigue tiers (`1.0 / 1.4 / 2.0` reps by effort).
- **Languages:** Custom fork strings (such as the live preview label and bridge explanations) are English-only; `frontend/src/locales/*.js` stays in sync with upstream without translating fork-only copy.
- **Dropped scope:** Earlier experimental ideas (**Bump Button** and **Swap Auto-Scaling**) were deliberately dropped to keep the UI and codebase minimal.
- **Deferred (optional Phase 3):** High-rep Brzycki/Epley blending and empirical per-pattern fatigue tuning are not built yet and remain deferred until enough real workout backups are replayed offline.

---

## Maintainer Notes: Android APK & Syncing Upstream

### 1. Rebuild & Sync the Mobile Web Bundle
Run from `frontend/` (verified in `frontend/package.json`):

```bash
cd frontend
npm install
npm run build:mobile
```

`npm run build:mobile` executes `VITE_MOBILE=1 vite build`, checks the seasonal clock, stages catalogue media, runs `cap sync`, and verifies the mobile bundle.

### 2. Build the Signed Android APK (`sideloadRelease`)
1. Open `frontend/android` in Android Studio and run **File → Sync Project with Gradle Files**.
2. In `frontend/android/app/build.gradle`, bump `versionCode` (e.g. `46 → 47`) and `versionName` (e.g. `"1.4.5.1" → "1.4.5.2"`).
3. Keep `applicationId "com.veselintodorov.opengym"` unchanged.
4. Build via **Build → Generate Signed App Bundle or APK → APK**, select the **`sideloadRelease`** build variant, and sign with the **exact same `.jks` keystore** every time so Android upgrades in place without wiping local workouts, routines, or media.
5. Ignore any in-app update banner pointing to official `DuarteSantos8/openGym` releases — the `sideload` flavor checks upstream GitHub releases, which use a different `applicationId` and signing key.

### 3. Pulling Future Upstream Releases (`1.4.6+`)
```bash
# One-time setup on a fresh clone:
git remote add upstream https://github.com/DuarteSantos8/openGym.git

# Fetch and merge upstream changes (or a specific release tag):
git fetch upstream --tags
git checkout main
git merge upstream/main

# If README.md conflicts, keep this fork's README:
git checkout --ours README.md
git add README.md

# Verify fork test suites and locale sync before pushing or rebuilding the APK:
cd frontend
npx vitest run src/lib/progression.rpt.test.js src/lib/rpt-bridge.test.js src/lib/rpt-preview.test.js src/lib/bw-load.test.js src/lib/ex-unit.test.js
node scripts/check-locales.mjs
```

### 4. Key Fork Modules

| File(s) | Purpose |
| :--- | :--- |
| `frontend/src/lib/progression.js` | Core `rpt` (`Top set & back-offs`) engine, Set-1 grading, effort gate (`topMinRir`), 3-strike Epley deloads, 4-session flat-run hints, and `0 kg` calisthenics continuity (`isZeroBeltLoad`). |
| `frontend/src/lib/backoff.js` | Per-set RIR target ramps (`rptTargetRirs`), live reactive load adjustment (`reactiveNextWeight`, `applyReactiveRpt`), and equipment-grid snapping (`snapBackoff`). |
| `frontend/src/lib/bw-load.js` | Curated 53-exercise hanging pull-up/chin-up/bar-dip allowlist (`RPT_CALISTHENICS_IDS`), custom-exercise matcher (`isRptCalisthenics`), and bodyweight resolver (`rptBodyLoadFor`). |
| `frontend/src/lib/rpt-bridge.js` | Automatic pure-Epley coarse-jump bridge (`projectBridgeLoad`, `evaluateRptBridge`, `+6` extra reps/limb cap, and unlock-rep explanations). |
| `frontend/src/lib/rpt-preview.js` | Side-effect-free next-session simulator (`previewNextRptSession`) reusing `buildCompletedWorkout` and `buildPlannedEntry`. |
| `frontend/src/components/RptNextPreview.jsx`, `frontend/src/index.css` | Accessible collapsed-by-default `"Next time (as things stand):"` disclosure component and styles for Cards, List, and Focus views. |
| `frontend/src/lib/plates.js`, `frontend/src/lib/ex-unit.js` | Plate-loader back-off grid (`backoffGrid`) and active-workout `bw` unit conversion (`exView`). |
| `frontend/src/views/Workout.jsx`, `frontend/src/views/FocusView.jsx`, `frontend/src/sheets.jsx`, `frontend/src/lib/format.js` | Live reactive set updates, manual-weight protection (`weightOrigin`), `rpt` config controls, preview mounts, and 24-hour session start time in History (`fmtDateTime`). |
