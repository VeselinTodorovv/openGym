import { describe, it, expect } from 'vitest'
import { BRIDGE_EXTRA_PER_LIMB, projectBridgeLoad, evaluateRptBridge } from './rpt-bridge.js'
import { nextPrescription } from './progression.js'
import { buildPlannedEntry } from './session-start.js'
import { withDumbbells, withStack } from './dumbbells.js'
import { withExUnit } from './ex-unit.js'
import { isWarmupRow } from './workout-model.js'

const LAT_RAISE = '0334'          // dumbbell lateral raise (normal external load)
const BENCH = '0025'              // barbell bench press (normal external load)
const CABLE_ROW = '0861'          // cable seated row (normal external load)
const PULLUP = '0652'             // pull-up (eligible rpt calisthenics, eq: 'body weight')
const WEIGHTED_PULLUP = '0841'    // weighted pull-up (eligible rpt calisthenics, eq: 'weighted')
const ASSISTED_PULL = '0015'      // assisted parallel close grip pull-up
const WEIGHTED_PUSHUP = '3910'    // weighted push up with vest (non-eligible eq: 'weighted')
const PLATE_PUSHUP = '8076'       // weighted plate push up (non-eligible eq: 'weighted')
const WEIGHTED_MUSCLEUP = '3286'  // weighted muscle up (non-eligible eq: 'weighted')
const BAR_MUSCLEUP = '3312'       // weighted muscle up (on bar) (non-eligible eq: 'weighted')
const WEIGHTED_FRONT_RAISE = '0834' // weighted front raise (non-eligible eq: 'weighted')
const BW_PUSHUP = '0662'          // push-up (non-eligible eq: 'body weight')
const ROPE_CLIMB = '0680'         // rope climb (non-eligible eq: 'rope')
const SUSP_ROW = '1080'           // suspension inverted row (non-eligible eq: 'suspension trainer')

const work = sets => sets.filter(s => !isWarmupRow(s))

function rig(cfg, { state = {}, routine: rOver = {} } = {}) {
  const routine = { id: 'r1', name: 'Test', ex: [cfg], ...rOver }
  let st = {
    unit: 'kg',
    effort: 'rpe',
    routines: [routine],
    workouts: [],
    exWeights: {},
    bodyweight: [],
    ...state,
  }
  let day = 1
  const open = (opts) => buildPlannedEntry(st, cfg, routine, opts)
  const train = (fn, { bw, d } = {}) => {
    const built = open()
    const sets = built.sets.map((s, idx) => {
      if (isWarmupRow(s)) return { ...s, done: true }
      const workIdx = built.sets.slice(0, idx).filter(x => !isWarmupRow(x)).length
      const patch = fn(s, workIdx)
      return { ...s, ...patch, done: true }
    })
    const iso = d || `2026-04-${String(day++).padStart(2, '0')}`
    st = {
      ...st,
      workouts: [...st.workouts, {
        id: `w${st.workouts.length + 1}`,
        d: iso,
        start: new Date(`${iso}T12:00:00`).getTime(),
        end: new Date(`${iso}T12:30:00`).getTime(),
        routineId: routine.id,
        routineIds: [routine.id],
        ...(bw != null ? { bw } : {}),
        entries: [{ id: cfg.id, rid: routine.id, target: built.target, planned: built.planned, sets }],
      }],
    }
  }
  return { get st() { return st }, routine, open, train }
}

describe('Phase 2 Commit 1: rpt coarse-jump bridge', () => {
  it('verifies pure Epley math and unlock-rep calculation across all 5 worked examples', () => {
    expect(BRIDGE_EXTRA_PER_LIMB).toBe(6)

    // Ex 1: 10 -> 12.5 (+25%) on 6-10, reserveRir = 1
    expect(projectBridgeLoad({ Wcur: 10, Wnext: 12.5, rEff: 10, minEff: 6, loggedRir: 1, reserveRir: 1 })).toMatchObject({
      feasible: false, unlockEff: 16,
    })
    expect(projectBridgeLoad({ Wcur: 10, Wnext: 12.5, rEff: 15, minEff: 6, loggedRir: 1, reserveRir: 1 })).toMatchObject({
      feasible: false, unlockEff: 16,
    })
    expect(projectBridgeLoad({ Wcur: 10, Wnext: 12.5, rEff: 15, minEff: 6, loggedRir: 2, reserveRir: 1 })).toMatchObject({
      feasible: true, unlockEff: 15,
    })
    expect(projectBridgeLoad({ Wcur: 10, Wnext: 12.5, rEff: 16, minEff: 6, loggedRir: 1, reserveRir: 1 })).toMatchObject({
      feasible: true, unlockEff: 16,
    })

    // Ex 2: 15 -> 20 (+33.3%) on 6-10 at cap = 16
    const ex2Rpe9 = projectBridgeLoad({ Wcur: 15, Wnext: 20, rEff: 16, minEff: 6, loggedRir: 1, reserveRir: 1 })
    expect(ex2Rpe9.e1rm).toBeCloseTo(23.5, 4)
    expect(ex2Rpe9.projEff).toBeCloseTo(4.25, 4)
    expect(ex2Rpe9.unlockEff).toBe(19)
    expect(ex2Rpe9.feasible).toBe(false)

    const ex2Rpe8 = projectBridgeLoad({ Wcur: 15, Wnext: 20, rEff: 16, minEff: 6, loggedRir: 2, reserveRir: 1 })
    expect(ex2Rpe8.projEff).toBeCloseTo(5.0, 4)
    expect(ex2Rpe8.unlockEff).toBe(18)

    // Ex 3: 50 kg BW 0 -> +10 kg vest on 6-8
    const vest13 = projectBridgeLoad({ Wcur: 50, Wnext: 60, rEff: 13, minEff: 6, loggedRir: 1, reserveRir: 1 })
    expect(vest13.projEff).toBeCloseTo(5.6667, 3)
    expect(vest13.feasible).toBe(false)
    expect(vest13.unlockEff).toBe(14)

    const vest14 = projectBridgeLoad({ Wcur: 50, Wnext: 60, rEff: 14, minEff: 6, loggedRir: 1, reserveRir: 1 })
    expect(vest14.projEff).toBeCloseTo(6.5, 4)
    expect(vest14.feasible).toBe(true)

    // Ex 4: 50 -> 55 (+10%) on 6-8 (no percentage gate)
    expect(projectBridgeLoad({ Wcur: 50, Wnext: 55, rEff: 8, minEff: 6, loggedRir: 1, reserveRir: 1 }).projEff).toBeCloseTo(4.4545, 3)
    expect(projectBridgeLoad({ Wcur: 50, Wnext: 55, rEff: 9, minEff: 6, loggedRir: 2, reserveRir: 1 }).feasible).toBe(true)
    expect(projectBridgeLoad({ Wcur: 50, Wnext: 55, rEff: 10, minEff: 6, loggedRir: 1, reserveRir: 1 }).feasible).toBe(true)

    // Ex 5: 15-25 range
    expect(projectBridgeLoad({ Wcur: 12.5, Wnext: 15, rEff: 25, minEff: 15, loggedRir: 1, reserveRir: 1 }).feasible).toBe(true)
    expect(projectBridgeLoad({ Wcur: 10, Wnext: 12.5, rEff: 25, minEff: 15, loggedRir: 1, reserveRir: 1 }).feasible).toBe(false)
    expect(projectBridgeLoad({ Wcur: 10, Wnext: 12.5, rEff: 27, minEff: 15, loggedRir: 1, reserveRir: 1 }).feasible).toBe(true)
    const ex5Cap = projectBridgeLoad({ Wcur: 5, Wnext: 7.5, rEff: 31, minEff: 15, loggedRir: 1, reserveRir: 1 })
    expect(ex5Cap.feasible).toBe(false)
    expect(ex5Cap.unlockEff).toBe(38)
  })

  it('bridges 10 -> 12.5 kg on 6-10 (blank RPE, RPE 9, RPE 8, effort off) and keeps live back-off range unchanged', () => {
    const cfg = { id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, warmupSets: 1, prog: 'rpt' }

    // Blank RPE (assumed 1 RIR): climbs 10 -> 11 -> ... -> 16, unlocks cleanly at 16
    const rBlank = rig(cfg)
    rBlank.train(() => ({ w: 10, r: 10 }))
    const open11 = rBlank.open()
    expect(open11.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 10, reps: 11, rptBackoffReps: 10 })
    expect(open11.plan.why[0]).toContain('projects ~{3} reps at {4}')
    // Live back-off range stays 6-10 and Sets 2+ / warm-ups stay capped at 10 while Set 1 opens at 11
    expect(open11.target.rpt).toEqual({ rirs: [2, 1, 0], repsMin: 6, reps: 10 })
    expect(work(open11.sets).map(s => s.r)).toEqual([11, 10, 10])
    expect(open11.sets.filter(isWarmupRow).map(s => s.r)).toEqual([10])

    rBlank.train(() => ({ w: 10, r: 15 }))
    expect(rBlank.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 10, reps: 16, rptBackoffReps: 10 })

    rBlank.train(() => ({ w: 10, r: 16 }))
    expect(rBlank.open().plan).toMatchObject({ policy: 'rpt', kind: 'up', weight: 12.5, reps: 6 })

    // RPE 8 (2 RIR) unlocks one rep earlier at 15 reps
    const rRpe8 = rig(cfg)
    rRpe8.train(() => ({ w: 10, r: 15, rpe: 8 }))
    expect(rRpe8.open().plan).toMatchObject({ policy: 'rpt', kind: 'up', weight: 12.5, reps: 6 })

    // Effort tracking globally off (`effort: 'none'`): assumes 1 RIR, omits effort label from copy
    const rOff = rig(cfg, { state: { effort: 'none' } })
    rOff.train(() => ({ w: 10, r: 10 }))
    const pOff = rOff.open().plan
    expect(pOff).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 10, reps: 11 })
    expect(pOff.why[0]).not.toContain('at {4}')
    rOff.train(() => ({ w: 10, r: 16 }))
    expect(rOff.open().plan).toMatchObject({ policy: 'rpt', kind: 'up', weight: 12.5, reps: 6 })
  })

  it('holds at the cap on 15 -> 20 and reports exact unlock reps at the assumed/logged effort', () => {
    const cfg = { id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 15, inc: 5, prog: 'rpt' }
    const r = rig(cfg, { state: { unit: 'lb' } })

    r.train(() => ({ w: 15, r: 16, rpe: 9 }))
    const capPlan9 = r.open().plan
    expect(capPlan9).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 15, reps: 16, rptBackoffReps: 10 })
    expect(capPlan9.why).toEqual([
      'At the {0}-rep bridge cap: {1} {2} still projects ~{3} reps at {4} (under {5}; needs {6} reps at {7}) — holding {8} {2}; try a smaller weight step or wider rep range.',
      16, 20, 'lb', 4.3, 'RPE 9', 6, 19, 'RPE 9', 15,
    ])

    r.train(() => ({ w: 15, r: 16, rpe: 8 }))
    const capPlan8 = r.open().plan
    expect(capPlan8).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 15, reps: 16, rptBackoffReps: 10 })
    expect(capPlan8.why).toEqual([
      'At the {0}-rep bridge cap: {1} {2} still projects ~{3} reps at {4} (under {5}; needs {6} reps at {7}) — holding {8} {2}; try a smaller weight step or wider rep range.',
      16, 20, 'lb', 5, 'RPE 9', 6, 18, 'RPE 8', 15,
    ])

    // Effort off at cap
    const rOff = rig(cfg, { state: { unit: 'lb', effort: 'none' } })
    rOff.train(() => ({ w: 15, r: 16 }))
    expect(rOff.open().plan.why).toEqual([
      'At the {0}-rep bridge cap: {1} {2} still projects ~{3} reps (under {4}; needs {5} reps) — holding {6} {2}; try a smaller weight step or wider rep range.',
      16, 20, 'lb', 4.3, 6, 19, 15,
    ])
  })

  it('handles per-side totals (side: true), 50 -> 55 on 6-8, and 15-25 range with cap never below repsMax', () => {
    // Per-side 10 -> 12.5 on 6-10/side (12-20 combined, stride = 2, cap = 32 combined)
    const sideCfg = { id: LAT_RAISE, sets: 3, reps: 20, repsMin: 12, weight: 10, inc: 2.5, side: true, prog: 'rpt' }
    const rSide = rig(sideCfg)
    rSide.train(s => ({
      ...s,
      w: 10, r: 20, rpe: 9,
      sides: { L: { w: 10, r: 10, rpe: 9, done: true }, R: { w: 10, r: 10, rpe: 9, done: true } },
    }))
    const openSide = rSide.open()
    expect(openSide.plan).toMatchObject({ kind: 'hold', weight: 10, reps: 22, rptBackoffReps: 20 })
    expect(work(openSide.sets).map(s => s.r)).toEqual([22, 20, 20])
    expect(openSide.target.rpt).toMatchObject({ repsMin: 12, reps: 20 })

    rSide.train(s => ({
      ...s,
      w: 10, r: 32, rpe: 9,
      sides: { L: { w: 10, r: 16, rpe: 9, done: true }, R: { w: 10, r: 16, rpe: 9, done: true } },
    }))
    expect(rSide.open().plan).toMatchObject({ kind: 'up', weight: 12.5, reps: 12 })

    // 6-8 jump of 10% (50 -> 55 kg) — no percentage gate!
    const r10pct = rig({ id: BENCH, sets: 3, reps: 8, repsMin: 6, weight: 50, inc: 5, prog: 'rpt' })
    r10pct.train(() => ({ w: 50, r: 8, rpe: 9 }))
    expect(r10pct.open().plan).toMatchObject({ kind: 'hold', weight: 50, reps: 9 })
    r10pct.train(() => ({ w: 50, r: 9, rpe: 8 }))
    expect(r10pct.open().plan).toMatchObject({ kind: 'up', weight: 55, reps: 6 })

    // 15-25 range (cap = 31)
    const rHigh = rig({ id: LAT_RAISE, sets: 3, reps: 25, repsMin: 15, weight: 10, inc: 2.5, prog: 'rpt' })
    rHigh.train(() => ({ w: 10, r: 25, rpe: 9 }))
    expect(rHigh.open().plan).toMatchObject({ kind: 'hold', weight: 10, reps: 26, rptBackoffReps: 25 })
    rHigh.train(() => ({ w: 10, r: 27, rpe: 9 }))
    expect(rHigh.open().plan).toMatchObject({ kind: 'up', weight: 12.5, reps: 15 })

    // 5 -> 7.5 on 15-25 caps at 31 (> 25) and states 38 reps needed
    const rHighCap = rig({ id: LAT_RAISE, sets: 3, reps: 25, repsMin: 15, weight: 5, inc: 2.5, prog: 'rpt' })
    rHighCap.train(() => ({ w: 5, r: 31, rpe: 9 }))
    expect(rHighCap.open().plan).toMatchObject({ kind: 'hold', weight: 5, reps: 31, rptBackoffReps: 25 })
    expect(rHighCap.open().plan.why[7]).toBe(38)

    // Unilateral 15-25/side (30-50 combined, stride = 2, cap = 62 combined)
    const rHighSide = rig({ id: LAT_RAISE, sets: 3, reps: 50, repsMin: 30, weight: 5, inc: 2.5, side: true, prog: 'rpt' })
    rHighSide.train(s => ({
      ...s, w: 5, r: 62, rpe: 9,
      sides: { L: { w: 5, r: 31, rpe: 9, done: true }, R: { w: 5, r: 31, rpe: 9, done: true } },
    }))
    const openHighSide = rHighSide.open()
    expect(openHighSide.plan).toMatchObject({ kind: 'hold', weight: 5, reps: 62, rptBackoffReps: 50 })
    expect(openHighSide.plan.why[7]).toBe(76)
    expect(work(openHighSide.sets).map(s => s.r)).toEqual([62, 50, 50])
  })

  it('uses Option A (reserveRir = 0) for topMinRir = 0 on a 2-set RPE 10 -> 10 lift and enforces topMinRir = 1 / 2 gates', () => {
    // Option A on 2-set RPE 10 -> 10 (`topMinRir: 0`, `rptRir: [0, 0]`)
    const hit80 = rig({ id: BENCH, sets: 2, reps: 8, repsMin: 6, weight: 80, inc: 2.5, topMinRir: 0, rptRir: [0, 0], prog: 'rpt' })
    hit80.train(() => ({ w: 80, r: 8, rpe: 10 }))
    expect(hit80.open().plan).toMatchObject({ kind: 'up', weight: 82.5, reps: 6 })

    // 50 -> 55 on 6-8 with topMinRir = 0: bridges at 8, unlocks at 10 (logged RPE 10 AND blank RPE match 0 RIR)
    const hit50 = rig({ id: BENCH, sets: 2, reps: 8, repsMin: 6, weight: 50, inc: 5, topMinRir: 0, rptRir: [0, 0], prog: 'rpt' })
    hit50.train(() => ({ w: 50, r: 8, rpe: 10 }))
    expect(hit50.open().plan).toMatchObject({ kind: 'hold', weight: 50, reps: 9 })
    hit50.train(() => ({ w: 50, r: 10 })) // blank RPE assumes 0 RIR under Option A -> proj = 6.36 >= 6
    expect(hit50.open().plan).toMatchObject({ kind: 'up', weight: 55, reps: 6 })

    const hit10 = rig({ id: LAT_RAISE, sets: 2, reps: 10, repsMin: 6, weight: 10, inc: 2.5, topMinRir: 0, rptRir: [0, 0], prog: 'rpt' })
    hit10.train(() => ({ w: 10, r: 15, rpe: 10 }))
    expect(hit10.open().plan).toMatchObject({ kind: 'up', weight: 12.5, reps: 6 })

    const hit15 = rig({ id: LAT_RAISE, sets: 2, reps: 10, repsMin: 6, weight: 15, inc: 5, topMinRir: 0, rptRir: [0, 0], prog: 'rpt' })
    hit15.train(() => ({ w: 15, r: 16, rpe: 10 }))
    expect(hit15.open().plan).toMatchObject({ kind: 'hold', weight: 15, reps: 16 })
    expect(hit15.open().plan.why[7]).toBe(18)
    expect(hit15.open().plan.why[8]).toBe('RPE 10')

    // Effort gate (topMinRir = 1) blocks bridge advance when Set 1 is RPE 10 while bridging
    const rGate = rig({ id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, topMinRir: 1, prog: 'rpt' })
    rGate.train(() => ({ w: 10, r: 13, rpe: 10 }))
    const blocked = rGate.open().plan
    expect(blocked).toMatchObject({ kind: 'hold', weight: 10, reps: 13, rptBackoffReps: 10 })
    expect(blocked.why[0]).toContain('above RPE')

    // topMinRir = 2 requires 2 RIR (RPE 8) reserve at Wnext
    const rGate2 = rig({ id: BENCH, sets: 3, reps: 8, repsMin: 6, weight: 50, inc: 5, topMinRir: 2, prog: 'rpt' })
    rGate2.train(() => ({ w: 50, r: 10, rpe: 8 })) // e1RM = 50*(42/30) = 70 -> proj@55(2RIR) = 30*(70/55-1)-2 = 6.18 >= 6
    expect(rGate2.open().plan).toMatchObject({ kind: 'up', weight: 55, reps: 6 })
    const rGate2Short = rig({ id: BENCH, sets: 3, reps: 8, repsMin: 6, weight: 50, inc: 5, topMinRir: 2, prog: 'rpt' })
    rGate2Short.train(() => ({ w: 50, r: 9, rpe: 8 })) // e1RM = 68.33 -> proj@55(2RIR) = 5.27 < 6
    expect(rGate2Short.open().plan).toMatchObject({ kind: 'hold', weight: 50, reps: 10 })
  })

  it('surfaces flat-run message during a stalled bridge, keeps cap message at cap, and handles owned weights, unit pins, and assisted lifts', () => {
    // 4 flat sessions at 10 x 12 @ RPE 9 while bridging -> flat-run message fires
    const rFlat = rig({ id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, prog: 'rpt' })
    for (let i = 0; i < 4; i++) rFlat.train(() => ({ w: 10, r: 12, rpe: 9 }))
    const flatPlan = rFlat.open().plan
    expect(flatPlan).toMatchObject({ kind: 'hold', weight: 10, reps: 13, rptBackoffReps: 10 })
    expect(flatPlan.why[0]).toContain('micro-load')

    // 4 flat sessions AT cap (15 -> 20, 15 x 16 @ RPE 9 x 4) -> cap message wins over flat-run message
    const rFlatCap = rig({ id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 15, inc: 5, prog: 'rpt' })
    for (let i = 0; i < 4; i++) rFlatCap.train(() => ({ w: 15, r: 16, rpe: 9 }))
    const flatCapPlan = rFlatCap.open().plan
    expect(flatCapPlan).toMatchObject({ kind: 'hold', weight: 15, reps: 16, rptBackoffReps: 10 })
    expect(flatCapPlan.why[0]).toContain('bridge cap')

    // Owned dumbbells (10 -> 15 kg jump) + toppedOut rack ceiling
    const dbCfg = { id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 10, prog: 'rpt' }
    const rDb = rig(dbCfg, { state: { dumbbells: withDumbbells(null, [10, 15]) } })
    rDb.train(() => ({ w: 10, r: 10, rpe: 9 }))
    expect(rDb.open().plan).toMatchObject({ kind: 'hold', weight: 10, reps: 11 })
    rDb.train(() => ({ w: 15, r: 10, rpe: 9 }))
    expect(rDb.open().plan.why[0]).toContain('heaviest dumbbell')

    // Custom machine stack (20 -> 30 kg jump) + toppedOut whole stack
    const stackCfg = { id: CABLE_ROW, sets: 3, reps: 10, repsMin: 6, weight: 20, prog: 'rpt' }
    const rStack = rig(stackCfg, { state: { stackWeights: withStack({}, CABLE_ROW, [10, 20, 30]) } })
    rStack.train(() => ({ w: 20, r: 10, rpe: 9 }))
    expect(rStack.open().plan).toMatchObject({ kind: 'hold', weight: 20, reps: 11 })
    rStack.train(() => ({ w: 30, r: 10, rpe: 9 }))
    expect(rStack.open().plan.why[0]).toContain('whole stack')

    // Unit pin (kg profile, exercise pinned to lb: 15 -> 20 lb caps at 16)
    const pinCfg = { id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 15 / 2.2046226218, inc: 5 / 2.2046226218, prog: 'rpt' }
    const rPin = rig(pinCfg, { state: { unit: 'kg', exUnit: withExUnit({}, LAT_RAISE, 'lb', 1) } })
    rPin.train(() => ({ w: 15 / 2.2046226218, r: 16, rpe: 9 }))
    const pinPlan = rPin.open().plan
    expect(pinPlan).toMatchObject({ kind: 'hold', reps: 16 })
    expect(pinPlan.why[2]).toBe(20)
    expect(pinPlan.why[3]).toBe('lb')

    // Reverse unit pin (lb profile, exercise pinned to kg: 15 -> 20 kg caps at 16)
    const pinKgCfg = { id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 15 * 2.2046226218, inc: 5 * 2.2046226218, prog: 'rpt' }
    const rPinKg = rig(pinKgCfg, { state: { unit: 'lb', exUnit: withExUnit({}, LAT_RAISE, 'kg', 1) } })
    rPinKg.train(() => ({ w: 15 * 2.2046226218, r: 16, rpe: 9 }))
    const pinKgPlan = rPinKg.open().plan
    expect(pinKgPlan).toMatchObject({ kind: 'hold', reps: 16 })
    expect(pinKgPlan.why[2]).toBe(20)
    expect(pinKgPlan.why[3]).toBe('kg')

    // Assisted exercise stays completely unchanged (20 -> 15 kg help jumps at 10 reps)
    const rAssist = rig({ id: ASSISTED_PULL, sets: 3, reps: 10, repsMin: 6, weight: 20, inc: 5, prog: 'rpt' })
    rAssist.train(() => ({ w: 20, r: 10, rpe: 9 }))
    expect(rAssist.open().plan).toMatchObject({ kind: 'up', weight: 15, reps: 6 })
  })

  it('uses system mass for eligible calisthenics with weigh-ins and bypasses bridge whenever bodyweight is missing (including w.bw with empty S.bodyweight)', () => {
    // 1. Eligible calisthenics WITH weigh-in: 80 kg BW, 0 -> +2.5 kg jumps immediately at 10 reps
    const pullZero = { id: PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 2.5, inc: 2.5, prog: 'rpt' }
    const rPull80 = rig(pullZero, { state: { bodyweight: [{ d: '2026-04-01', w: 80, t: 10 }] } })
    rPull80.train(() => ({ w: 0, r: 8, rpe: 9 }))  // establishes 0 kg prescription
    rPull80.train(() => ({ w: 0, r: 10, rpe: 9 })) // 0 kg prescribed, hits 10 @ RPE 9 -> jumps to +2.5 kg
    expect(rPull80.open().plan).toMatchObject({ kind: 'up', weight: 2.5, reps: 6 })

    // 2. Eligible calisthenics WITH weigh-in: 50 kg BW, 0 -> +10 kg vest on 6-8 bridges 13 -> 14 and unlocks at 14
    const vestCfg = { id: WEIGHTED_PULLUP, sets: 3, reps: 8, repsMin: 6, weight: 10, inc: 10, prog: 'rpt' }
    const rVest = rig(vestCfg, { state: { bodyweight: [{ d: '2026-04-01', w: 50, t: 10 }] } })
    rVest.train(() => ({ w: 0, r: 6, rpe: 9 })) // establishes 0 kg prescription
    rVest.train(() => ({ w: 0, r: 13, rpe: 9 }))
    expect(rVest.open().plan).toMatchObject({ kind: 'hold', weight: 0, reps: 14, rptBackoffReps: 8 })
    rVest.train(() => ({ w: 0, r: 14, rpe: 9 }))
    expect(rVest.open().plan).toMatchObject({ kind: 'up', weight: 10, reps: 6 })

    // 3. Eligible calisthenics WITHOUT weigh-ins: bypasses bridge at 0 -> +2.5, +2.5 -> +5, and +10 -> +12.5!
    for (const [startW, nextW] of [[0, 2.5], [2.5, 5], [10, 12.5]]) {
      const c = { id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: Math.max(2.5, startW), inc: 2.5, prog: 'rpt' }
      const rNoBw = rig(c, { state: { bodyweight: [] } })
      if (startW === 0) rNoBw.train(() => ({ w: 0, r: 8, rpe: 9 })) // establish 0 kg prescription
      rNoBw.train(() => ({ w: startW, r: 10, rpe: 9 }))
      expect(rNoBw.open().plan).toMatchObject({ kind: 'up', weight: nextW, reps: 6 })
    }

    // 4. Saved workout carries w.bw = 80, S.bodyweight is empty, and there is no active workout -> bwNow = 0 -> bypasses bridge!
    const rCheckinOnly = rig(vestCfg, { state: { bodyweight: [] } })
    rCheckinOnly.train(() => ({ w: 0, r: 6, rpe: 9 }), { bw: 80 })
    rCheckinOnly.train(() => ({ w: 0, r: 8, rpe: 9 }), { bw: 80 })
    expect(nextPrescription(rCheckinOnly.st, vestCfg, rCheckinOnly.routine, { today: '2026-04-05' })).toMatchObject({
      kind: 'up', weight: 10, reps: 6,
    })

    // 5. When S.active carries active.bw = 50 (with saved w.bw = 50), bwNow resolves from S.active -> bridge engages!
    const rActiveBw = rig(vestCfg, { state: { bodyweight: [] } })
    rActiveBw.train(() => ({ w: 0, r: 6, rpe: 9 }), { bw: 50 })
    rActiveBw.train(() => ({ w: 0, r: 8, rpe: 9 }), { bw: 50 })
    const withActive = { ...rActiveBw.st, active: { id: 'live', d: '2026-04-05', bw: 50, entries: [] } }
    expect(nextPrescription(withActive, vestCfg, rActiveBw.routine)).toMatchObject({
      kind: 'hold', weight: 0, reps: 9,
    })

    // 6. opts.today selects the nearest dated weigh-in for bwNow (e.g. bulk 50 -> 80 kg shifts Wnext to 90 kg -> bridges)
    const rDated = rig(vestCfg, {
      state: {
        bodyweight: [
          { d: '2026-04-01', w: 50, t: 10 },
          { d: '2026-04-18', w: 80, t: 20 },
        ],
      },
    })
    rDated.train(() => ({ w: 0, r: 6, rpe: 9 }), { d: '2026-04-01' })
    rDated.train(() => ({ w: 0, r: 14, rpe: 9 }), { d: '2026-04-02' })
    // On 2026-04-03 (bwNow = 50 kg): 50 x 14 @ 1 RIR -> proj@60 = 6.5 >= 6 -> jumps to +10 kg
    expect(nextPrescription(rDated.st, vestCfg, rDated.routine, { today: '2026-04-03' })).toMatchObject({
      kind: 'up', weight: 10, reps: 6,
    })
    // On 2026-04-20 (bwNow = 80 kg): Wcur = 50, Wnext = 90 -> proj < 6 -> holds at cap = 14
    expect(nextPrescription(rDated.st, vestCfg, rDated.routine, { today: '2026-04-20' })).toMatchObject({
      kind: 'hold', weight: 0, reps: 14, rptBackoffReps: 8,
    })
  })

  it('effort-gate regression: keeps repsMax (10) on 20 reps above effort limit unless bridge applies and next load is still infeasible', () => {
    // 1. Assisted (20 -> 15 kg help, 6-10, 20 reps @ RPE 10): restores reps: 10, no rptBackoffReps
    const rAssist = rig({ id: ASSISTED_PULL, sets: 3, reps: 10, repsMin: 6, weight: 20, inc: 5, warmupSets: 1, prog: 'rpt' })
    rAssist.train(() => ({ w: 20, r: 20, rpe: 10 }))
    const oAssist = rAssist.open()
    expect(oAssist.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 20, reps: 10 })
    expect(oAssist.plan.rptBackoffReps).toBeUndefined()
    expect(work(oAssist.sets).map(s => s.r)).toEqual([10, 10, 10])
    expect(oAssist.sets.filter(isWarmupRow).map(s => s.r)).toEqual([10])

    // 2. Bypassed weighted push-up (10 -> 12.5 kg, 6-10, 20 reps @ RPE 10): restores reps: 10, no rptBackoffReps
    const rPush = rig({ id: WEIGHTED_PUSHUP, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, warmupSets: 1, prog: 'rpt' }, {
      state: { bodyweight: [{ d: '2026-04-01', w: 80, t: 10 }] },
    })
    rPush.train(() => ({ w: 10, r: 20, rpe: 10 }))
    const oPush = rPush.open()
    expect(oPush.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 10, reps: 10 })
    expect(oPush.plan.rptBackoffReps).toBeUndefined()
    expect(work(oPush.sets).map(s => s.r)).toEqual([10, 10, 10])
    expect(oPush.sets.filter(isWarmupRow).map(s => s.r)).toEqual([10])

    // 3. Eligible calisthenics missing bodyweight (10 -> 12.5 kg, 6-10, 20 reps @ RPE 10): restores reps: 10, no rptBackoffReps
    const rNoBw = rig({ id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, warmupSets: 1, prog: 'rpt' })
    rNoBw.train(() => ({ w: 10, r: 20, rpe: 10 }))
    const oNoBw = rNoBw.open()
    expect(oNoBw.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 10, reps: 10 })
    expect(oNoBw.plan.rptBackoffReps).toBeUndefined()
    expect(work(oNoBw.sets).map(s => s.r)).toEqual([10, 10, 10])
    expect(oNoBw.sets.filter(isWarmupRow).map(s => s.r)).toEqual([10])

    // 4. Feasible external-load jump (80 -> 82.5 kg, 6-10, 20 reps @ RPE 10 -> proj@82.5 = 17.5 >= 6): restores reps: 10, no rptBackoffReps
    const rFeas = rig({ id: BENCH, sets: 3, reps: 10, repsMin: 6, weight: 80, inc: 2.5, warmupSets: 1, prog: 'rpt' })
    rFeas.train(() => ({ w: 80, r: 20, rpe: 10 }))
    const oFeas = rFeas.open()
    expect(oFeas.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 80, reps: 10 })
    expect(oFeas.plan.rptBackoffReps).toBeUndefined()
    expect(work(oFeas.sets).map(s => s.r)).toEqual([10, 10, 10])
    expect(oFeas.sets.filter(isWarmupRow).map(s => s.r)).toEqual([10])

    // 5. Infeasible external-load jump (10 -> 15 kg [+50%], 6-10, 20 reps @ RPE 10 -> proj@15 = 2.3 < 6):
    // keeps capped bridge goal (16) on Set 1 while back-offs and warm-ups stay at 10 and target.rpt stays 6-10
    const rInfeas = rig({ id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 5, warmupSets: 1, prog: 'rpt' })
    rInfeas.train(() => ({ w: 10, r: 20, rpe: 10 }))
    const oInfeas = rInfeas.open()
    expect(oInfeas.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 10, reps: 16, rptBackoffReps: 10 })
    expect(oInfeas.plan.why[0]).toContain('above RPE')
    expect(oInfeas.target.rpt).toEqual({ rirs: [2, 1, 0], repsMin: 6, reps: 10 })
    expect(work(oInfeas.sets).map(s => s.r)).toEqual([16, 10, 10])
    expect(oInfeas.sets.filter(isWarmupRow).map(s => s.r)).toEqual([10])
  })

  it('bypasses bridge for non-eligible bodyweight, weighted push-up/muscle-up, rope, and suspension trainer while bridging external loads and explicit bodyweight: false', () => {
    const bwState = { bodyweight: [{ d: '2026-04-01', w: 80, t: 10 }] }

    // Bypassed: weighted push-ups, weighted muscle-ups, non-eligible body-weight push-up, rope, suspension trainer
    for (const id of [WEIGHTED_PUSHUP, PLATE_PUSHUP, WEIGHTED_MUSCLEUP, BAR_MUSCLEUP, BW_PUSHUP, ROPE_CLIMB, SUSP_ROW]) {
      const c = { id, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, prog: 'rpt' }
      const r = rig(c, { state: bwState })
      r.train(() => ({ w: 10, r: 10, rpe: 9 }))
      expect(r.open().plan).toMatchObject({ policy: 'rpt', kind: 'up', weight: 12.5, reps: 6 })
    }

    // Normal external-load lift (dumbbell lateral raise, 10 -> 12.5) STILL uses the bridge
    const rExt = rig({ id: LAT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, prog: 'rpt' }, { state: bwState })
    rExt.train(() => ({ w: 10, r: 10, rpe: 9 }))
    expect(rExt.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 10, reps: 11 })

    // Explicit cfg.bodyweight === false on a non-allowlisted `weighted` exercise opts into the bridge
    const rExplicit = rig({
      id: WEIGHTED_FRONT_RAISE, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, bodyweight: false, prog: 'rpt',
    }, { state: bwState })
    rExplicit.train(() => ({ w: 10, r: 10, rpe: 9 }))
    expect(rExplicit.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 10, reps: 11 })

    // Direct evaluateRptBridge returns null for non-increasing load or missing set1
    expect(evaluateRptBridge({ S: {}, cfg: { id: LAT_RAISE }, w: 10, up: 10, bottom: 6, top: 10, set1: { r: 10 }, assisted: false })).toBeNull()
  })
})
