import { describe, it, expect } from 'vitest'
import {
  POLICIES, POLICIES_FOR, POLICY_NAME, POLICY_DESC, DELOAD_AFTER,
  clampRptRir, defaultRptRirs, isDefaultRptRirs, rptRampOf, rptTargetRirs, rptTopMinRirOf,
  nextPrescription, readSession, stallCount, sessionsFor, selectDeloadCandidate, isZeroBeltLoad, planChanged,
} from './progression.ts'
import { isBackoff, snapBackoff, reactiveNextWeight, applyReactiveRpt } from './backoff.js'
import { backoffGrid, withPlatePairs } from './plates.ts'
import { withDumbbells, withStack } from './dumbbells.ts'
import { buildSessionEntries, buildPlannedEntry, plannedConfigOf, projectedRoutineSlot } from './session-start.js'
import { buildSets, rerampWarmups, liveReramp } from './history.ts'
import { editWeighIn, removeWeighIn } from './weigh-ins.js'
import { buildWidgetSnapshot } from './widgets.js'
import { finishCompare } from './finish-compare.js'
import { buildCompletedWorkout } from './finish-workout.ts'
import { buildPlanBundle, parsePlan, mergePlan } from './plan-share.js'
import { convertStateUnit } from './units.js'
import { withExUnit, viewTarget, exUnitOf } from './ex-unit.js'
import { routineFromSession } from './session-routines.js'
import { startProgramme } from './programmes.js'
import { isWarmupRow, isSideSet, makeSideSet, setSideField, toggleSide, WEIGHT_ORIGIN_MANUAL } from './workout-model.ts'
import { EXDB, isAssisted } from './exercises.ts'

const BENCH = '0025' // barbell bench press — 20 kg bar, 2.5 kg step
const DB_BENCH = EXDB.find(e => e.eq === 'dumbbell' && !['upper legs', 'lower legs', 'back', 'hips', 'glutes'].includes(e.bp) && !isAssisted(e.id)).id
const CABLE_ROW = EXDB.find(e => e.eq === 'cable' && !isAssisted(e.id)).id
const ASSISTED_DIP = EXDB.find(e => isAssisted(e.id)).id
const PUSHUP = '0662' // bodyweight push-up

const work = rows => rows.filter(s => !isWarmupRow(s))

function rig(cfg, extra = {}) {
  const routine = { id: 'r-rpt', name: 'Upper A', ...(extra.routine || {}), ex: [cfg] }
  const { routine: _r, ...rest } = extra
  let day = 0
  let st = { unit: 'kg', effort: 'rpe', workouts: [], exWeights: {}, routines: [routine], ...rest }
  return {
    get st() { return st },
    set st(next) { st = next },
    routine,
    open() {
      return buildSessionEntries(st, routine)[0]
    },
    train(edit = () => ({}), workoutExtra = {}) {
      const [entry] = buildSessionEntries(st, routine)
      let k = -1
      const sets = entry.sets.map(s => {
        if (isWarmupRow(s)) return { ...s, done: true }
        k++
        const patch = typeof edit === 'function' ? (edit(s, k) || {}) : (edit || {})
        return { ...s, done: true, ...patch }
      })
      day++
      const { excludeFromProgression, ...restExtra } = workoutExtra
      const active = {
        id: 'w' + day,
        d: `2026-04-${String(day).padStart(2, '0')}`,
        start: day * 60000,
        routineId: routine.id,
        routineIds: [routine.id],
        name: routine.name,
        entries: [{ ...entry, rid: routine.id, ...(excludeFromProgression ? { noProg: true } : {}), sets }],
        ...restExtra,
      }
      const saved = buildCompletedWorkout(active, { end: active.start + 1800000 })
      st = { ...st, workouts: [...st.workouts, saved] }
      return saved
    },
  }
}

describe('Top set & back-offs (`rpt`) policy metadata & config helpers', () => {
  it('registers `rpt` for rep work with plain-English copy and a 3-session deload threshold', () => {
    expect(POLICIES).toContain('rpt')
    expect(POLICIES_FOR.reps).toContain('rpt')
    expect(POLICIES_FOR.time).not.toContain('rpt')
    expect(POLICIES_FOR.cardio).not.toContain('rpt')
    expect(POLICY_NAME.rpt).toBe('Top set & back-offs')
    expect(POLICY_DESC.rpt).toBeTruthy()
    expect(POLICY_DESC.rpt).not.toMatch(/—/)
    expect(DELOAD_AFTER.rpt).toBe(3)
  })

  it('normalizes default & custom per-set rptRir across 1–4+ sets (2 sets -> 9->10, 3 sets -> 8->9->10) and topMinRir', () => {
    expect(rptTargetRirs(1, {})).toEqual([1])
    expect(rptTargetRirs(2, {})).toEqual([1, 0])
    expect(rptTargetRirs(3, {})).toEqual([2, 1, 0])
    expect(rptTargetRirs(4, {})).toEqual([2, 1, 1, 0])

    // Custom Hack Squat 8->9->9 ([2, 1, 1]) and Isolation 10->10 ([0, 0])
    expect(rptTargetRirs(3, { rptRir: [2, 1, 1] })).toEqual([2, 1, 1])
    expect(rptTargetRirs(2, { rptRir: [0, 0] })).toEqual([0, 0])
    // Adding a 4th set mid-workout pads from the last configured RIR
    expect(rptTargetRirs(4, { rptRir: [2, 1, 1] })).toEqual([2, 1, 1, 1])
    // Legacy rptRamp strings still resolve cleanly
    expect(rptTargetRirs(3, { rptRamp: '9-9-9' })).toEqual([1, 1, 1])
    expect(rptTargetRirs(3, { rptRamp: '9-9-10' })).toEqual([1, 1, 0])

    expect(rptTopMinRirOf({})).toBe(1)
    expect(rptTopMinRirOf({ topMinRir: 0 })).toBe(0)
    expect(rptTopMinRirOf({ topMinRir: '0' })).toBe(0)
    expect(rptTopMinRirOf({ topMinRir: 'off' })).toBe(0)
    expect(rptTopMinRirOf({ topMinRir: false })).toBe(0)
    expect(rptTopMinRirOf({ topMinRir: 2 })).toBe(2)
    expect(rptTopMinRirOf({ topMinRir: 99 })).toBe(1)
  })

  it('suppresses the flat-step cfg.backoff switch whenever prog is `rpt`', () => {
    expect(isBackoff({ mode: 'reps', backoff: true, prog: 'double' })).toBe(true)
    expect(isBackoff({ mode: 'reps', backoff: true, prog: 'rpt' })).toBe(false)
    const r = rig({ id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 80, backoff: true, prog: 'rpt' })
    const entry = r.open()
    expect(entry.target.backoffStep).toBeUndefined()
    expect(work(entry.sets).map(s => s.w)).toEqual([80, 80, 80])
  })
})

describe('Equipment grid snapping (`snapBackoff`, `backoffGrid`) & live reactive set adjustments', () => {
  it('snaps dropped loads onto custom plates, owned dumbbells, machine stacks, and barFloor', () => {
    const bells = [10, 12.5, 15, 17.5, 20, 24, 28, 32]
    expect(snapBackoff(28.8, 32, bells, 0)).toBe(28)
    expect(snapBackoff(19.6, 20, bells, 0)).toBe(17.5)
    expect(snapBackoff(8, 10, bells, 0)).toBe(10)
    expect(snapBackoff(18, 22.5, 2.5, 20)).toBe(20)

    let st = { unit: 'kg', plates: { kg: { 5: 6, _ts: 1 } } }
    expect(snapBackoff(72, 80, backoffGrid(st, { id: BENCH }), 20)).toBe(70)
    st = { unit: 'kg', plates: withPlatePairs(st, 1.25, 2, 2) }
    expect(snapBackoff(72, 80, backoffGrid(st, { id: BENCH }), 20)).toBe(72.5)

    // Topped-out custom cable stack holds at heaviest pin
    const stackSt = { unit: 'kg', effort: 'rpe', workouts: [], exWeights: {} }
    stackSt.stackWeights = withStack(stackSt, CABLE_ROW, [5, 11.3, 18.1, 24.9, 31.8])
    const cfg = { id: CABLE_ROW, sets: 3, reps: 10, repsMin: 7, weight: 31.8, prog: 'rpt' }
    const r = rig(cfg, { stackWeights: stackSt.stackWeights })
    r.train((s, k) => (k === 0 ? { r: 10, rpe: 8 } : { r: 8 }))
    const next = nextPrescription(r.st, cfg, r.routine)
    expect(next).toMatchObject({ kind: 'hold', weight: 31.8, reps: 10 })
    expect(next.why[0]).toMatch(/whole stack/)
  })

  it('matches Lat Pulldown reactive 8-9-10 flow: stays at 60 kg after 60x8 @ RPE 8, then drops to 55 kg if Set 2 hits 60x6 @ RPE 9', () => {
    const spec = { ramp: '8-9-10', repsMin: 6, reps: 10, grid: 5, floor: 5 }
    let rows = [
      { w: 60, r: 8, rpe: 8, done: true },
      { w: 60, r: 8, done: false },
      { w: 60, r: 8, done: false },
    ]
    // Set 1: 60 x 8 @ RPE 8 -> plenty of rep & RPE headroom -> Set 2 stays at 60 kg
    rows = applyReactiveRpt(rows, 0, spec)
    expect(rows.map(s => s.w)).toEqual([60, 60, 60])

    // Subcase A: Set 2 hits 60 x 7 @ RPE 9 -> Set 3 stays at 60 kg (for RPE 10)
    const rowsStay = applyReactiveRpt(
      [rows[0], { w: 60, r: 7, rpe: 9, done: true }, rows[2]],
      1,
      spec
    )
    expect(rowsStay.map(s => s.w)).toEqual([60, 60, 60])

    // Subcase B: Set 2 lands on the floor (60 x 6 @ RPE 9) -> Set 3 drops to 55 kg on the 5 kg stack!
    const rowsDrop = applyReactiveRpt(
      [rows[0], { w: 60, r: 6, rpe: 9, done: true }, rows[2]],
      1,
      spec
    )
    expect(rowsDrop.map(s => s.w)).toEqual([60, 60, 55])
  })

  it('matches real-world T-Bar Row sessions (16 Nov, 19 Nov, 23 Nov, 27 Nov) and keeps Pull vs Upper tracks isolated', () => {
    const rowSpec = { ramp: '8-9-10', repsMin: 6, reps: 10, grid: 2.5, floor: 5 }

    // 16 Nov Pull: Set 1 25x8 @ RPE 9 -> stays 25 kg on Set 2; Set 2 25x7 @ RPE 9.5 -> drops Set 3
    let nov16 = applyReactiveRpt(
      [{ w: 25, r: 8, rpe: 9, done: true }, { w: 25, r: 8, done: false }, { w: 25, r: 8, done: false }],
      0,
      rowSpec
    )
    expect(nov16[1].w).toBe(25)
    nov16 = applyReactiveRpt([nov16[0], { w: 25, r: 7, rpe: 9.5, done: true }, nov16[2]], 1, rowSpec)
    expect(nov16[2].w).toBeLessThan(25)

    // 19 Nov Upper: Set 1 25x6 @ RPE 8 (on the floor of 6-10) -> Set 2 drops immediately despite RPE 8
    const nov19 = applyReactiveRpt(
      [{ w: 25, r: 6, rpe: 8, done: true }, { w: 25, r: 8, done: false }, { w: 25, r: 8, done: false }],
      0,
      rowSpec
    )
    expect(nov19[1].w).toBeLessThan(25)

    // 23 Nov Pull: Set 1 25x7 @ RPE 9 -> drops to 22.5 kg; Set 2 22.5x8 @ RPE 9 -> Set 3 stays at 22.5 kg!
    let nov23 = applyReactiveRpt(
      [{ w: 25, r: 7, rpe: 9, done: true }, { w: 25, r: 8, done: false }, { w: 25, r: 8, done: false }],
      0,
      rowSpec
    )
    expect(nov23[1].w).toBe(22.5)
    nov23 = applyReactiveRpt([nov23[0], { w: 22.5, r: 8, rpe: 9, done: true }, nov23[2]], 1, rowSpec)
    expect(nov23[2].w).toBe(22.5)

    // 27 Nov Upper: Set 1 25x7 @ RPE 9.5 drops at least as much or deeper on fine 1.25 kg microplates
    const w90 = reactiveNextWeight({ w: 25, r: 7, rir: 1 }, { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 1.25, floor: 5 })
    const w95 = reactiveNextWeight({ w: 25, r: 7, rir: 0.5 }, { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 1.25, floor: 5 })
    expect(w95).toBeLessThanOrEqual(w90)
    expect(w95).toBe(22.5)
    expect(w90).toBe(23.75)

    // Pull vs Upper routine isolation: non-linear dip on Pull (8 -> 7) never collides with Upper (6 -> 7)
    const tbarCfg = { id: CABLE_ROW, sets: 3, reps: 8, repsMin: 6, weight: 25, inc: 1.25, prog: 'rpt' }
    const pullR = { id: 'r-pull', name: 'Pull', ex: [tbarCfg] }
    const upperR = { id: 'r-upper', name: 'Upper', ex: [tbarCfg] }
    const S = {
      unit: 'kg', effort: 'rpe', exWeights: {}, routines: [pullR, upperR],
      workouts: [
        { id: 'w1', d: '2026-11-16', routineId: 'r-pull', routineIds: ['r-pull'], entries: [{ id: CABLE_ROW, rid: 'r-pull', planned: { sets: 3, reps: 8, repsMin: 6, weight: 25 }, target: { ...tbarCfg }, sets: [{ w: 25, r: 8, rpe: 9.5, done: true }, { w: 25, r: 7, rpe: 9.5, done: true }, { w: 20, r: 8, rpe: 10, done: true }] }] },
        { id: 'w2', d: '2026-11-19', routineId: 'r-upper', routineIds: ['r-upper'], entries: [{ id: CABLE_ROW, rid: 'r-upper', planned: { sets: 3, reps: 8, repsMin: 6, weight: 25 }, target: { ...tbarCfg }, sets: [{ w: 25, r: 6, rpe: 8, done: true }, { w: 21.25, r: 7, rpe: 9, done: true }, { w: 20, r: 8, rpe: 10, done: true }] }] },
        { id: 'w3', d: '2026-11-23', routineId: 'r-pull', routineIds: ['r-pull'], entries: [{ id: CABLE_ROW, rid: 'r-pull', planned: { sets: 3, reps: 8, repsMin: 6, weight: 25 }, target: { ...tbarCfg }, sets: [{ w: 25, r: 7, rpe: 9, done: true }, { w: 22.5, r: 8, rpe: 9, done: true }, { w: 22.5, r: 7, rpe: 10, done: true }] }] },
        { id: 'w4', d: '2026-11-27', routineId: 'r-upper', routineIds: ['r-upper'], entries: [{ id: CABLE_ROW, rid: 'r-upper', planned: { sets: 3, reps: 8, repsMin: 6, weight: 25 }, target: { ...tbarCfg }, sets: [{ w: 25, r: 6, rpe: 9.5, done: true }, { w: 21.25, r: 8, rpe: 9, done: true }, { w: 20, r: 7, rpe: 10, done: true }] }] },
      ],
    }
    expect(nextPrescription(S, tbarCfg, pullR)).toMatchObject({ kind: 'hold', weight: 25, reps: 8 })
    expect(nextPrescription(S, tbarCfg, upperR)).toMatchObject({ kind: 'hold', weight: 25, reps: 7 })
    expect(stallCount(sessionsFor(S, CABLE_ROW, tbarCfg, 'r-pull'), 'rpt', tbarCfg)).toBe(0)
    expect(stallCount(sessionsFor(S, CABLE_ROW, tbarCfg, 'r-upper'), 'rpt', tbarCfg)).toBe(0)
  })

  it('preserves manual weight overrides, stops at already-completed rows below, and adjusts unilateral limbs independently', () => {
    const spec = { ramp: '8-9-10', repsMin: 6, reps: 10, grid: 2.5, floor: 20 }
    // Editing Set 1 after Set 2 is already done must not overwrite Set 2 OR Set 3 (which belongs to Set 2)
    const withDoneSet2 = [
      { w: 80, r: 9, rpe: 8, done: true },
      { w: 80, r: 6, rpe: 9.5, done: true },
      { w: 72.5, r: 8, done: false },
    ]
    expect(applyReactiveRpt(withDoneSet2, 0, spec).map(s => s.w)).toEqual([80, 80, 72.5])

    // Manual override on Set 2 stays put while Set 3 still adjusts from Set 1 until Set 2 is completed
    const withManualSet2 = [
      { w: 80, r: 6, rpe: 9.5, done: true },
      { w: 77.5, r: 8, done: false, weightOrigin: WEIGHT_ORIGIN_MANUAL },
      { w: 80, r: 8, done: false },
    ]
    const outManual = applyReactiveRpt(withManualSet2, 0, spec)
    expect(outManual[1].w).toBe(77.5)
    expect(outManual[2].w).toBeLessThan(80)

    // Unilateral per-side: Left hits 20x6 @ RPE 9.5 (drops to 18), Right hits 20x8 @ RPE 8 (stays 20)
    const sideSpec = { ramp: '8-9-10', repsMin: 12, reps: 20, grid: [14, 16, 18, 20, 22], floor: 0 }
    let s1 = makeSideSet({ w: 20, r: 16 })
    s1 = toggleSide(setSideField(setSideField(s1, 'L', 'r', 6), 'L', 'rpe', 9.5), 'L')
    s1 = toggleSide(setSideField(setSideField(s1, 'R', 'r', 8), 'R', 'rpe', 8), 'R')
    const s2 = makeSideSet({ w: 20, r: 16 })
    const sideOut = applyReactiveRpt([s1, s2], 0, sideSpec)
    expect(sideOut[1].sides.L.w).toBeLessThan(20)
    expect(sideOut[1].sides.R.w).toBe(20)
    // Side-by-side Hack Squat (3 sets, custom 8->9->9) vs 2-set Isolation (10->10)
    const hackSpec = { rirs: [2, 1, 1], repsMin: 6, reps: 8, grid: 5, floor: 20 }
    let hackRows = applyReactiveRpt(
      [{ w: 120, r: 7, rpe: 8, done: true }, { w: 120, r: 7, done: false }, { w: 120, r: 7, done: false }],
      0,
      hackSpec
    )
    expect(hackRows[1].w).toBe(120) // Set 2 allows RPE 9 (+1 RPE headroom) -> stays 120 kg
    hackRows = applyReactiveRpt([hackRows[0], { w: 120, r: 7, rpe: 9, done: true }, hackRows[2]], 1, hackSpec)
    expect(hackRows[2].w).toBeLessThan(120) // Set 3 capped at RPE 9 (no failure buffer!) -> drops load!

    const isoSpec = { rirs: [0, 0], repsMin: 8, reps: 12, grid: 2.5, floor: 2.5 }
    expect(applyReactiveRpt([{ w: 15, r: 11, rpe: 10, done: true }, { w: 15, r: 10, done: false }], 0, isoSpec)[1].w).toBe(15)
    expect(applyReactiveRpt([{ w: 15, r: 8, rpe: 10, done: true }, { w: 15, r: 10, done: false }], 0, isoSpec)[1].w).toBe(12.5)
  })

  it('opens all working sets at the top weight with `target.rpt` metadata and ramps warm-ups to Set 1', () => {
    const r = rig({ id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 80, warmupSets: 2, prog: 'rpt' })
    const entry = r.open()
    expect(entry.plan).toMatchObject({ policy: 'rpt', kind: 'first', weight: 80, reps: 7 })
    expect(entry.target).toMatchObject({ weight: 80, reps: 7, rpt: { rirs: [2, 1, 0], repsMin: 7, reps: 10 } })
    expect(entry.sets.filter(isWarmupRow).map(s => [s.w, s.r])).toEqual([[40, 7], [60, 7]])
    expect(work(entry.sets).map(s => [s.w, s.r])).toEqual([[80, 7], [80, 7], [80, 7]])
  })

  it('prefers confirmed working weight over cfg.weight on session 1, and leaves 0 kg open when unset', () => {
    const rConf = rig(
      { id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 60, prog: 'rpt' },
      { exWeights: { [BENCH]: { w: 100, d: '2026-04-01' } } }
    )
    expect(work(rConf.open().sets).map(s => s.w)).toEqual([100, 100, 100])

    const rZero = rig({ id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 0, prog: 'rpt' })
    const zeroEntry = rZero.open()
    expect(work(zeroEntry.sets).map(s => [s.w, s.r])).toEqual([[0, 7], [0, 7], [0, 7]])
  })
})

describe('Between-session progression & plateau awareness driven strictly by Set 1', () => {
  const cfg = { id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 80, inc: 2.5, warmupSets: 1, mode: 'reps', prog: 'rpt' }

  it('levels up when Set 1 hits top of range within effort cap, even when later sets drop load or miss reps', () => {
    const r = rig(cfg)
    r.train((s, k) => (k === 0 ? { r: 10, rpe: 8.5 } : k === 1 ? { w: 72.5, r: 5 } : { done: false }))
    const e2 = r.open()
    expect(e2.plan).toMatchObject({ policy: 'rpt', kind: 'up', weight: 82.5, reps: 7 })
    expect(work(e2.sets).map(s => [s.w, s.r])).toEqual([[82.5, 7], [82.5, 7], [82.5, 7]])
  })

  it('falls back to rep-only progression when effort tracking is off, topMinRir is 0, or Set 1 is unrated', () => {
    const rUnrated = rig(cfg)
    rUnrated.train((s, k) => (k === 0 ? { r: 10 } : { r: 8 }))
    expect(rUnrated.open().plan).toMatchObject({ kind: 'up', weight: 82.5, reps: 7 })

    const rNone = rig(cfg, { effort: 'none' })
    rNone.train((s, k) => (k === 0 ? { r: 10, rpe: 10 } : { r: 8 }))
    expect(rNone.open().plan).toMatchObject({ kind: 'up', weight: 82.5, reps: 7 })

    const rOff = rig({ ...cfg, topMinRir: 0 })
    rOff.train((s, k) => (k === 0 ? { r: 10, rpe: 10, failure: true } : { r: 8 }))
    expect(rOff.open().plan).toMatchObject({ kind: 'up', weight: 82.5, reps: 7 })
  })

  it('holds weight when Set 1 exceeds effort cap (RPE & RIR scales) and NEVER counts it as a stall', () => {
    const rRpe = rig(cfg, { effort: 'rpe' })
    for (let i = 0; i < 4; i++) {
      rRpe.train((s, k) => (k === 0 ? { r: 10, rpe: 9.5 } : { r: 8 }))
    }
    const pRpe = rRpe.open().plan
    expect(pRpe).toMatchObject({ kind: 'hold', weight: 80, reps: 10 })
    expect(pRpe.why[0]).toContain('RPE')
    expect(stallCount(sessionsFor(rRpe.st, BENCH, cfg, rRpe.routine.id), 'rpt', cfg)).toBe(0)

    const rRir = rig({ ...cfg, topMinRir: 2 }, { effort: 'rir' })
    rRir.train((s, k) => (k === 0 ? { r: 10, rir: 1 } : { r: 8 }))
    const pRir = rRir.open().plan
    expect(pRir).toMatchObject({ kind: 'hold', weight: 80, reps: 10 })
    expect(pRir.why).toEqual(['Top set hit {0} reps with {1} RIR (need {2}+ RIR). Hold {3} {4} until you have more in reserve.', 10, 1, 2, 80, 'kg'])
  })

  it('surfaces plateau guidance after 4+ stagnant in-range sessions at the same weight, unless effort got easier', () => {
    const r = rig(cfg)
    r.train((s, k) => (k === 0 ? { r: 8, rpe: 9 } : { r: 8 }))
    r.train((s, k) => (k === 0 ? { r: 7, rpe: 9 } : { r: 8 }))
    r.train((s, k) => (k === 0 ? { r: 8, rpe: 9 } : { r: 8 }))
    // After 3 sessions, still standard encouragement
    expect(r.open().plan.why[0]).toBe('Top set hit {0} reps. Same weight, aim for {1} reps next.')

    // 4th stagnant session at 80 kg (7 reps @ RPE 9.5 <= prior best) surfaces plateau guidance without deloading
    r.train((s, k) => (k === 0 ? { r: 7, rpe: 9.5 } : { r: 8 }))
    const flatPlan = r.open().plan
    expect(flatPlan).toMatchObject({ kind: 'hold', weight: 80, reps: 8 })
    expect(flatPlan.why[0]).toContain('micro-load if progress feels flat')

    // Hitting 8 reps @ RPE 8 (cleaner RIR than prior 8 @ RPE 9!) counts as real progress and clears the flat note
    r.train((s, k) => (k === 0 ? { r: 8, rpe: 8 } : { r: 8 }))
    expect(r.open().plan.why[0]).toBe('Top set hit {0} reps. Same weight, aim for {1} reps next.')
  })

  it('triggers an Epley deload after 3 Set 1 misses below repsMin (ignoring excluded sessions)', () => {
    const r = rig(cfg)
    r.train((s, k) => (k === 0 ? { r: 6 } : { r: 10 }))
    r.train((s, k) => (k === 0 ? { r: 5 } : { r: 10 }))
    r.train(() => ({ r: 3 }), { excludeFromProgression: true })
    expect(r.open().plan.kind).toBe('hold')
    r.train((s, k) => (k === 0 ? { r: 5 } : { r: 10 }))
    const deloaded = r.open()
    expect(deloaded.plan.kind).toBe('deload')
    expect(deloaded.plan.weight).toBeLessThan(80)
    expect(work(deloaded.sets).map(s => s.w)).toEqual([deloaded.plan.weight, deloaded.plan.weight, deloaded.plan.weight])
  })

  it('supports unilateral per-side sets (`side: true`) with even rep steps', () => {
    const uCfg = { id: DB_BENCH, sets: 3, reps: 20, repsMin: 14, weight: 30, inc: 2, side: true, prog: 'rpt' }
    const r = rig(uCfg)
    const e1 = r.open()
    const w1 = work(e1.sets)
    expect(w1.every(isSideSet)).toBe(true)
    expect(w1.map(s => [s.sides.L.w, s.sides.R.w, s.r])).toEqual([[30, 30, 14], [30, 30, 14], [30, 30, 14]])

    const [built] = buildSessionEntries(r.st, r.routine)
    const sets = built.sets.map((s, idx) => {
      if (idx === 0) {
        let row = setSideField(s, 'L', 'r', 10)
        row = setSideField(row, 'R', 'r', 10)
        row = setSideField(row, 'L', 'rpe', 8)
        row = setSideField(row, 'R', 'rpe', 8.5)
        return toggleSide(toggleSide(row, 'L'), 'R')
      }
      return toggleSide(toggleSide(s, 'L'), 'R')
    })
    const saved = buildCompletedWorkout({
      id: 'wu1', d: '2026-04-01', start: 1000, routineId: r.routine.id, routineIds: [r.routine.id], name: 'U',
      entries: [{ ...built, rid: r.routine.id, sets }],
    }, { end: 2000 })
    r.st = { ...r.st, workouts: [saved] }
    expect(r.open().plan).toMatchObject({ kind: 'up', weight: 32, reps: 14 })
  })
})

describe('Bodyweight (`0 kg`) inheritance guard, assisted lifts, and downstream contracts', () => {
  it('degrades cleanly to ordinary bodyweight rep climbing when inherited by a 0 kg bodyweight exercise', () => {
    const bwCfg = { id: PUSHUP, sets: 3, reps: 10, repsMax: 12, weight: 0, bodyweight: true }
    const r = rig(bwCfg, { routine: { prog: 'rpt' } })
    const e1 = r.open()
    expect(e1.target.rpt).toBeUndefined()
    r.train((s, k) => ({ r: k === 2 ? 8 : 10 }))
    expect(r.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 10 })
    r.train(() => ({ r: 10 }))
    expect(r.open().plan).toMatchObject({ policy: 'rpt', kind: 'up', weight: 0, reps: 11 })
  })

  it('handles weighted bodyweight and assisted machines cleanly', () => {
    const weightedPull = { id: PUSHUP, sets: 3, reps: 8, repsMin: 5, weight: 20, inc: 2.5, bodyweight: true, prog: 'rpt' }
    const r = rig(weightedPull)
    expect(work(r.open().sets).map(s => [s.w, s.r])).toEqual([[20, 5], [20, 5], [20, 5]])
    r.train((s, k) => (k === 0 ? { r: 8, rpe: 8 } : { r: 6 }))
    expect(work(r.open().sets).map(s => [s.w, s.r])).toEqual([[22.5, 5], [22.5, 5], [22.5, 5]])

    const aCfg = { id: ASSISTED_DIP, sets: 3, reps: 10, repsMin: 8, weight: 40, inc: 5 }
    const ra = rig(aCfg, { routine: { prog: 'rpt' } })
    ra.train((s, k) => (k === 0 ? { r: 10, rpe: 8 } : { r: 7 }))
    expect(ra.open().plan).toMatchObject({ kind: 'up', weight: 35, reps: 8 })
  })

  it('finishCompare, plan-share (`rptRir` + `topMinRir`), units, and session-routines round-trip cleanly', () => {
    const cfg = { id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 80, inc: 2.5, prog: 'rpt', rptRir: [2, 1, 1], topMinRir: 0 }
    const r = rig(cfg)
    const saved = r.train((s, k) => (k === 0 ? { r: 10, rpe: 10 } : { r: 8 }))
    expect(finishCompare(r.st, saved)[0].next).toEqual({ w: 82.5, r: 7, sets: 3, kind: 'up' })

    const defaultEx = { id: BENCH, sets: 2, reps: 10, repsMin: 7, weight: 80, prog: 'rpt', rptRir: [1, 0], topMinRir: 1 }
    const bundle = buildPlanBundle({ unit: 'kg', week: { 1: ['r1'] }, routines: [{ id: 'r1', name: 'Push', ex: [cfg, defaultEx] }] }, 'RPT Plan')
    expect(bundle.routines[0].ex[0]).toMatchObject({ prog: 'rpt', rptRir: [2, 1, 1], topMinRir: 0 })
    expect(bundle.routines[0].ex[1].rptRir).toBeUndefined()
    expect(bundle.routines[0].ex[1].topMinRir).toBeUndefined()

    const raw = JSON.parse(JSON.stringify(bundle))
    raw.routines[0].ex[1].rptRir = [1, 0] // default for 2 sets -> omitted
    raw.routines[0].ex[1].topMinRir = 'evil'
    const parsed = parsePlan(JSON.stringify(raw), 'kg')
    expect(parsed.routines[0].ex[0]).toMatchObject({ prog: 'rpt', rptRir: [2, 1, 1], topMinRir: 0 })
    expect(parsed.routines[0].ex[1].rptRir).toBeUndefined()
    expect(parsed.routines[0].ex[1].topMinRir).toBeUndefined()

    const dest = { unit: 'kg', routines: [], week: {}, customEx: [] }
    mergePlan(dest, parsed, { schedule: true })
    expect(dest.routines[0].ex[0]).toMatchObject({ prog: 'rpt', rptRir: [2, 1, 1], topMinRir: 0 })

    // Legacy rowWeights on old saved entries still convert across profile unit switches
    const legacyState = {
      unit: 'kg',
      workouts: [{ id: 'lw1', d: '2026-04-01', entries: [{ id: BENCH, target: { weight: 80, rowWeights: [80, 72.5, 72.5] }, sets: [{ w: 80, r: 8, done: true }] }] }],
    }
    expect(convertStateUnit(legacyState, 'lb').workouts[0].entries[0].target.rowWeights).toEqual([176.5, 160, 160])

    // plannedConfigOf & routineFromSession strip session-only `rpt` metadata
    expect(plannedConfigOf(r.open()).rpt).toBeUndefined()
    const copied = routineFromSession(saved, 'Copied RPT', r.st.routines)
    expect(copied.ex[0].rpt).toBeUndefined()
    expect(copied.ex[0].weight).toBe(80)
  })
})

describe('Review follow-up regressions (Items 1–4 & preserved invariants)', () => {
  it('Item 1: counts misses and deloads to bottom of range when repsMin is omitted on config', () => {
    const cfg = { id: BENCH, sets: 3, reps: 10, weight: 80, prog: 'rpt' }
    const r = rig(cfg)
    r.train((s, k) => ({ r: k === 0 ? 6 : 8 }))
    expect(r.open().plan.why.slice(1)).toEqual([8, 2, 3])
    r.train((s, k) => ({ r: k === 0 ? 7 : 8 }))
    expect(r.open().plan.why.slice(1)).toEqual([8, 1, 3])
    r.train((s, k) => ({ r: k === 0 ? 6 : 8 }))
    const after3 = r.open()
    expect(after3.plan.kind).toBe('deload')
    expect(after3.plan.reps).toBe(8)
  })

  it('Item 2: never lets Set 2 stand in for an unticked Set 1 (bar limit, unprescribed weight, heavier Set 2, 3x skip, half-ticked side)', () => {
    const barRig = rig({ id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 20, prog: 'rpt' })
    barRig.train((s, k) => (k === 0 ? { done: false } : { r: 10, rpe: 7 }))
    const barNext = barRig.open()
    expect(barNext.plan).toMatchObject({ kind: 'hold', weight: 20, reps: 7 })
    expect(barNext.plan.why[0]).not.toContain('missed')

    const skipRig = rig({ id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 80, prog: 'rpt' })
    skipRig.train((s, k) => (k === 0 ? { done: false } : { w: 85, r: 10, rpe: 7 }))
    skipRig.train((s, k) => (k === 0 ? { done: false } : { r: 10, rpe: 7 }))
    skipRig.train((s, k) => (k === 0 ? { done: false } : { r: 10, rpe: 7 }))
    expect(skipRig.open().plan.kind).toBe('deload')

    const sideRig = rig({ id: DB_BENCH, sets: 2, reps: 20, repsMin: 14, weight: 30, inc: 2, side: true, prog: 'rpt' })
    const [built] = buildSessionEntries(sideRig.st, sideRig.routine)
    const partialSets = [
      toggleSide(setSideField(built.sets[0], 'L', 'r', 10), 'L'),
      toggleSide(toggleSide(setSideField(setSideField(built.sets[1], 'L', 'r', 10), 'R', 'r', 10), 'L'), 'R'),
    ]
    const saved = buildCompletedWorkout({
      id: 'w-half', d: '2026-04-01', start: 1000, routineId: sideRig.routine.id, routineIds: [sideRig.routine.id], name: 'U',
      entries: [{ ...built, rid: sideRig.routine.id, sets: partialSets }],
    }, { end: 2000 })
    sideRig.st = { ...sideRig.st, workouts: [saved] }
    expect(sideRig.open().plan).toMatchObject({ kind: 'hold', weight: 30, reps: 14 })
  })

  it('Item 3: failed heavier attempt holds prescribed weight and continues stall streak; successful heavier attempts adopt lifted weight', () => {
    const cfg = { id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 80, prog: 'rpt' }
    const r = rig(cfg)
    r.train((s, k) => (k === 0 ? { w: 80, r: 5 } : { r: 8 }))
    r.train((s, k) => (k === 0 ? { w: 90, r: 4 } : { r: 8 }))
    expect(r.open().plan).toMatchObject({ kind: 'hold', weight: 80, reps: 7 })
    expect(stallCount(sessionsFor(r.st, BENCH, cfg, r.routine.id), 'rpt', cfg)).toBe(2)
    r.train((s, k) => (k === 0 ? { w: 80, r: 6 } : { r: 8 }))
    expect(r.open().plan.kind).toBe('deload')

    const rUp = rig(cfg)
    rUp.train((s, k) => (k === 0 ? { w: 90, r: 10, rpe: 8 } : { r: 8 }))
    expect(rUp.open().plan).toMatchObject({ kind: 'up', weight: 92.5, reps: 7 })
  })

  it('Item 4: running programmes keep `target.rpt` reactive metadata across %1RM, RPE-only, deload weeks, and pinned units', () => {
    const cfg = { id: BENCH, sets: 3, reps: 10, repsMin: 7, weight: 80, prog: 'rpt', rptRir: [2, 1, 1] }
    const r = rig(cfg)
    r.train((s, k) => (k === 0 ? { w: 100, r: 5, rpe: 8 } : { w: 80, r: 8 }))
    r.st = {
      ...r.st,
      programmes: {
        p1: {
          id: 'p1', name: 'Block', at: 1, days: { 1: [r.routine.id] },
          weeks: [{ t: { [BENCH]: { pct: 75, rpe: 8 } } }, { rpe: 8.5 }, { deload: true }],
        },
      },
    }
    startProgramme(r.st, 'p1', '2026-05-04', 1000)

    r.st.active = { id: 'pw1', d: '2026-05-04' }
    const w1 = buildSessionEntries(r.st, r.routine)[0]
    expect(w1.plan.kind).toBe('programme')
    expect(w1.target.rpt).toEqual({ rirs: [2, 1, 1], repsMin: 7, reps: 10 })
    expect(work(w1.sets).map(s => s.w)).toEqual([87.5, 87.5, 87.5])

    r.st.active = { id: 'pw3', d: '2026-05-18' }
    const w3 = buildSessionEntries(r.st, r.routine)[0]
    expect(w3.noProg).toBe(true)
    expect(w3.target.rpt).toEqual({ rirs: [2, 1, 1], repsMin: 7, reps: 10 })
  })
})

describe('Exhaustive stress, property invariants, multi-week simulation, and projection matrix', () => {
  it('holds boundedness, monotonicity, and malformed-input safety across 1,000+ reactive combinations', () => {
    // Malformed / hostile rptRir & count values never throw and clamp cleanly to 0.5 steps in [0, 4]
    expect(defaultRptRirs(0)).toEqual([])
    expect(defaultRptRirs(-4)).toEqual([])
    expect(defaultRptRirs(NaN)).toEqual([])
    expect(defaultRptRirs(1)).toEqual([1])
    expect(defaultRptRirs(2)).toEqual([1, 0])
    expect(defaultRptRirs(5)).toEqual([2, 1, 1, 1, 0])
    expect(clampRptRir(NaN)).toBe(1)
    expect(clampRptRir(Infinity)).toBe(1)
    expect(clampRptRir(-9)).toBe(0)
    expect(clampRptRir(99)).toBe(4)
    expect(clampRptRir(1.26)).toBe(1.5)
    expect(rptTargetRirs(4, { rptRir: ['1.5', null, -3, 99, 2.2] })).toEqual([1.5, 0, 0, 4])
    expect(rptTargetRirs(4, { rptRir: [0.5] })).toEqual([0.5, 0.5, 0.5, 0.5])
    expect(isDefaultRptRirs([1, 0], 2)).toBe(true)
    expect(isDefaultRptRirs([0, 0], 2)).toBe(false)
    expect(isDefaultRptRirs([2, 1, 1, 0], 4)).toBe(true)
    expect(isDefaultRptRirs([2, 1, 1, 1], 4)).toBe(false)

    // Zero / negative / missing weight or reps on source set are safe no-ops
    expect(reactiveNextWeight({ w: 0, r: 8, rir: 0 }, { grid: 2.5 })).toBe(0)
    expect(reactiveNextWeight({ w: 60, r: 0, rir: 0 }, { grid: 2.5 })).toBe(60)
    expect(reactiveNextWeight({}, {})).toBe(0)

    const ranges = [[4, 6], [6, 8], [6, 10], [8, 12], [12, 20], [5, 5]]
    const grids = [
      { grid: 1.25, floor: 0 },
      { grid: 2.5, floor: 20 },
      { grid: 5, floor: 0 },
      { grid: [6.8, 11.3, 15.9, 20.4, 25, 29.5, 34, 41, 50], floor: 0 },
      { grid: [8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 30], floor: 0 },
    ]
    const weights = [12, 25, 29.5, 60, 102.5]
    const loggedRirs = [0, 0.5, 1, 1.5, 2, 3]
    const nextRirs = [0, 0.5, 1, 2]

    for (const [repsMin, repsMax] of ranges) {
      for (const { grid, floor } of grids) {
        for (const w of weights) {
          for (const currentRir of [2, 1, 0]) {
            for (const nextRir of nextRirs) {
              let prevByReps = 0
              for (let r = 1; r <= repsMax + 3; r++) {
                let prevByRir = 0
                for (const rir of loggedRirs) {
                  const out = reactiveNextWeight(
                    { w, r, rir },
                    { currentRir, nextRir, repsMin, repsMax, grid, floor }
                  )
                  expect(Number.isFinite(out)).toBe(true)
                  expect(out).toBeGreaterThan(0)
                  expect(out).toBeLessThanOrEqual(w + 1e-9)
                  if (floor > 0 && w >= floor) expect(out).toBeGreaterThanOrEqual(floor - 1e-9)
                  if (Array.isArray(grid) && w >= grid[0]) {
                    // Either stayed at `w` or snapped onto an actual pin/dumbbell in `grid`
                    expect(out === w || grid.some(pin => Math.abs(pin - out) < 1e-6)).toBe(true)
                  }
                  // Monotonicity in logged RIR: having MORE reps in reserve never drops you lighter
                  expect(out).toBeGreaterThanOrEqual(prevByRir - 1e-9)
                  prevByRir = out
                }
                // Monotonicity in logged reps (at fixed RIR = 1): getting MORE reps never drops you lighter
                const atRir1 = reactiveNextWeight(
                  { w, r, rir: 1 },
                  { currentRir, nextRir, repsMin, repsMax, grid, floor }
                )
                expect(atRir1).toBeGreaterThanOrEqual(prevByReps - 1e-9)
                prevByReps = atRir1
              }
            }
          }
        }
      }
    }
  }, 20000)

  it('snaps reactive drops onto non-linear machine stacks, owned dumbbells, custom plate pairs, and asymmetric per-side sets', () => {
    // Non-linear cable stack: 29.5 kg x 6 @ RPE 9.5 -> drops strictly onto a real stack pin (25 or 20.4), never 27.5
    let stStack = { unit: 'kg', effort: 'rpe', workouts: [], routines: [] }
    stStack = withStack(stStack, CABLE_ROW, [6.8, 11.3, 15.9, 20.4, 25, 29.5, 34, 40.8])
    const stackCfg = { id: CABLE_ROW, sets: 3, reps: 10, repsMin: 6, weight: 29.5, prog: 'rpt', rptRir: [1, 1, 0] }
    const stackGrid = backoffGrid(stStack, stackCfg)
    const stackRows = [
      { w: 29.5, r: 6, rpe: 9.5, done: true },
      { w: 29.5, r: 6, done: false },
      { w: 29.5, r: 6, done: false },
    ]
    const afterStack = applyReactiveRpt(stackRows, 0, { rirs: [1, 1, 0], repsMin: 6, reps: 10, grid: stackGrid, floor: 0 })
    expect([20.4, 25]).toContain(afterStack[1].w)
    expect(afterStack[2].w).toBe(afterStack[1].w)

    // Custom barbell plate inventory (only 20 kg bar + 5 kg pairs = 10 kg jumps: 20, 30, 40, 50, 60, 70, 80)
    let stPlates = { unit: 'kg', effort: 'rpe', workouts: [], routines: [] }
    stPlates = withPlatePairs(stPlates, [[5, 6]])
    const benchCfg = { id: BENCH, sets: 3, reps: 10, repsMin: 6, weight: 80, prog: 'rpt', rptRir: [2, 1, 1] }
    const plateGrid = backoffGrid(stPlates, benchCfg)
    const plateRows = [
      { w: 80, r: 6, rpe: 10, done: true },
      { w: 80, r: 6, done: false },
      { w: 80, r: 6, done: false },
    ]
    const afterPlate = applyReactiveRpt(plateRows, 0, { rirs: [2, 1, 1], repsMin: 6, reps: 10, grid: plateGrid, floor: 20 })
    expect(afterPlate[1].w % 10).toBe(0)
    expect(afterPlate[1].w).toBeLessThan(80)
    expect(afterPlate[1].w).toBeGreaterThanOrEqual(20)

    // Unilateral per-side asymmetry: L cruises at 24x9 @ RPE 8 (stays 24), R grinds 24x6 @ RPE 10 (drops to 20/22)
    // and Set 3 L has a manual weight lock (22 kg) that is respected!
    const s1 = toggleSide(
      toggleSide(
        setSideField(setSideField(setSideField(setSideField(makeSideSet({ w: 24, r: 16 }), 'L', 'r', 9), 'L', 'rpe', 8), 'R', 'r', 6), 'R', 'rpe', 10),
        'L'
      ),
      'R'
    )
    const s2 = makeSideSet({ w: 24, r: 16 })
    const s3Base = makeSideSet({ w: 24, r: 16 })
    const s3 = {
      ...s3Base,
      sides: { ...s3Base.sides, L: { ...s3Base.sides.L, w: 22, weightOrigin: WEIGHT_ORIGIN_MANUAL } },
    }
    const afterSide = applyReactiveRpt([s1, s2, s3], 0, { rirs: [2, 1, 0], repsMin: 12, reps: 20, grid: 2, floor: 0 })
    expect(afterSide[1].sides.L.w).toBe(24)
    expect(afterSide[1].sides.R.w).toBeLessThan(24)
    expect(afterSide[2].sides.L.w).toBe(22) // manual lock untouched
    expect(afterSide[2].sides.R.w).toBe(afterSide[1].sides.R.w)
  })

  it('simulates multi-week non-linear Pull vs Upper T-Bar Row training without cross-routine collision or historical range drift', () => {
    const pullCfg = { id: CABLE_ROW, sets: 3, reps: 10, repsMin: 6, weight: 25, inc: 1.25, prog: 'rpt', rptRir: [1, 1, 0], topMinRir: 1 }
    const upperCfg = { id: CABLE_ROW, sets: 3, reps: 10, repsMin: 6, weight: 25, inc: 1.25, prog: 'rpt', rptRir: [2, 1, 0], topMinRir: 1 }
    const pull = { id: 'r-pull', name: 'Pull', ex: [pullCfg] }
    const upper = { id: 'r-upper', name: 'Upper', ex: [upperCfg] }
    let S = { unit: 'kg', effort: 'rpe', workouts: [], exWeights: {}, routines: [pull, upper], week: { 1: ['r-pull'], 4: ['r-upper'] } }

    const logSession = (routine, d, setSpecs) => {
      const [built] = buildSessionEntries(S, routine)
      const sets = setSpecs.map(([w, r, rpe]) => ({ w, r, rpe, done: true }))
      const wk = buildCompletedWorkout({
        id: `w-${d}-${routine.id}`, d, start: 1000, routineId: routine.id, routineIds: [routine.id], name: routine.name,
        entries: [{ ...built, rid: routine.id, sets }],
      }, { end: 2000 })
      S = { ...S, workouts: [...S.workouts, wk] }
      return built
    }

    // 16 Nov Pull: 25x8 @9, 25x7 @9.5, 20x8 @10 -> Pull next aims for 25 x 9
    logSession(pull, '2026-11-16', [[25, 8, 9], [25, 7, 9.5], [20, 8, 10]])
    expect(nextPrescription(S, pullCfg, pull)).toMatchObject({ kind: 'hold', weight: 25, reps: 9 })

    // 19 Nov Upper: 25x6 @8, 21.25x7 @9, 20x8 @10 -> Upper next aims for 25 x 7 (Pull stays at 25 x 9!)
    logSession(upper, '2026-11-19', [[25, 6, 8], [21.25, 7, 9], [20, 8, 10]])
    expect(nextPrescription(S, upperCfg, upper)).toMatchObject({ kind: 'hold', weight: 25, reps: 7 })
    expect(nextPrescription(S, pullCfg, pull)).toMatchObject({ kind: 'hold', weight: 25, reps: 9 })

    // 23 Nov Pull (dip day: 25x7 @9 instead of 9, still >= 6 so NOT a stall!): aims for 25 x 8 next
    logSession(pull, '2026-11-23', [[25, 7, 9], [22.5, 8, 9], [22.5, 7, 10]])
    expect(stallCount(sessionsFor(S, CABLE_ROW, pullCfg, 'r-pull'), 'rpt', pullCfg)).toBe(0)
    expect(nextPrescription(S, pullCfg, pull)).toMatchObject({ kind: 'hold', weight: 25, reps: 8 })

    // 27 Nov Upper: 25x10 @10 (hit 10 reps, but RPE 10 > gate RPE 9!) -> holds 25 kg @ 10 reps
    logSession(upper, '2026-11-27', [[25, 10, 10], [21.25, 8, 9.5], [20, 7, 10]])
    expect(nextPrescription(S, upperCfg, upper)).toMatchObject({ kind: 'hold', weight: 25, reps: 10 })

    // 30 Nov Upper: 25x10 @9 (clean!) -> Upper moves up to 26.25 kg x 6, while Pull is STILL at 25 kg!
    logSession(upper, '2026-11-30', [[25, 10, 9], [22.5, 8, 9], [21.25, 8, 10]])
    expect(projectedRoutineSlot(S, upperCfg, upper).weight).toBe(26.25)
    expect(projectedRoutineSlot(S, pullCfg, pull).weight).toBe(25)

    // Shrinking Pull's rep range from 6-10 down to 6-8 later: planChanged triggers cleanly at 25 kg
    const pull6to8 = { ...pullCfg, reps: 8, repsMin: 6 }
    const pullTight = { ...pull, ex: [pull6to8] }
    expect(nextPrescription(S, pull6to8, pullTight)).toMatchObject({ kind: 'hold', weight: 25, reps: 8 })
  })

  it('projects routine weights accurately across RoutineEdit, widgets, deload routines, assisted 0-help, bodyweight, and pinned lb', () => {
    const benchLb = { id: BENCH, sets: 2, reps: 10, repsMin: 6, weight: Math.round(185 * 0.45359237 * 1e4) / 1e4, prog: 'rpt', rptRir: [0, 0] }
    const assistCfg = { id: ASSISTED_DIP, sets: 3, reps: 8, weight: 5, inc: 5, prog: 'linear' }
    const bwUnweighted = { id: PUSHUP, sets: 3, reps: 12, repsMax: 20, weight: 0, bodyweight: true }
    const bwWeighted = { id: PUSHUP, sets: 3, reps: 8, weight: 10, inc: 2.5, bodyweight: true, prog: 'linear' }
    const cardioCfg = { id: '2138', mode: 'cardio', sets: 1, min: 20, speed: 10 }
    const routine = { id: 'r-mix', name: 'Full', ex: [benchLb, assistCfg, bwUnweighted, bwWeighted, cardioCfg] }
    const deloadRoutine = { id: 'r-deload', name: 'Deload', excludeFromProgression: true, ex: [bwWeighted] }

    let S = {
      unit: 'kg',
      effort: 'rpe',
      exUnit: withExUnit({}, BENCH, 'lb', 1),
      routines: [routine, deloadRoutine],
      week: { 5: ['r-mix'] }, // Friday = 2026-11-27
      workouts: [{
        id: 'w1', d: '2026-11-20', routineId: 'r-mix', routineIds: ['r-mix'], name: 'Full',
        entries: [
          {
            id: BENCH, rid: 'r-mix',
            planned: { sets: 2, reps: 10, repsMin: 6, weight: benchLb.weight },
            target: { ...benchLb },
            sets: [{ w: benchLb.weight, r: 10, rpe: 8.5, done: true }, { w: benchLb.weight, r: 7, rpe: 10, done: true }],
          },
          {
            id: ASSISTED_DIP, rid: 'r-mix',
            planned: { sets: 3, reps: 8, weight: 5 },
            target: { ...assistCfg, weight: 5 },
            sets: [{ w: 5, r: 8, done: true }, { w: 5, r: 8, done: true }, { w: 5, r: 8, done: true }],
          },
          {
            id: PUSHUP, rid: 'r-mix',
            planned: { sets: 3, reps: 8, weight: 10 },
            target: { ...bwWeighted, weight: 10 },
            sets: [{ w: 10, r: 8, done: true }, { w: 10, r: 8, done: true }, { w: 10, r: 8, done: true }],
          },
        ],
      }],
    }

    // Pinned lb bench progressed 185 lb -> 190 lb
    const projBench = viewTarget(S, BENCH, projectedRoutineSlot(S, benchLb, routine))
    expect(exUnitOf(S, BENCH)).toBe('lb')
    expect(projBench.weight).toBe(190)

    // Assisted dip progressed from 5 kg help -> 0 kg help!
    expect(projectedRoutineSlot(S, assistCfg, routine).weight).toBe(0)

    // Unweighted bodyweight keeps weight: 0 and repsMax: 20 untouched; weighted bodyweight projects 12.5 kg
    expect(projectedRoutineSlot(S, bwUnweighted, routine)).toBe(bwUnweighted)
    expect(projectedRoutineSlot(S, bwWeighted, routine).weight).toBe(12.5)

    // Deload routine & cardio stay untouched
    expect(projectedRoutineSlot(S, bwWeighted, deloadRoutine)).toBe(bwWeighted)
    expect(projectedRoutineSlot(S, cardioCfg, routine)).toBe(cardioCfg)

    // Home Screen / Lock Screen widget snapshot for Friday 2026-11-27 shows live progressed weights
    const snap = buildWidgetSnapshot(S, { today: '2026-11-27' })
    const todayWidgetLines = snap.days[0].exercises.map(x => x.line)
    expect(todayWidgetLines[0]).toContain('190 lb')
    expect(todayWidgetLines[3]).toContain('+12.5 kg')
  })
})

describe('Phase 1: Weighted calisthenics system-mass RPT & 0 kg belt continuity', () => {
  const PULLUP = '0652'          // eq: 'body weight'
  const WEIGHTED_PULLUP = '0841' // eq: 'weighted'
  const CHEST_DIP = '0251'       // eq: 'body weight'
  const WEIGHTED_DIP = '3313'    // eq: 'weighted'

  it('computes system-mass reactive drops when weigh-ins exist and preserves exact belt-only behavior at bw = 0', () => {
    // 80 kg BW + 20 kg x 8 @ RPE 8 (loggedRir = 2, nextRir = 1, 6-10) -> stays at 20 kg
    expect(reactiveNextWeight(
      { w: 20, r: 8, rir: 2 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 80 }
    )).toBe(20)

    // 80 kg BW + 20 kg x 6 @ RPE 9 (loggedRir = 1, nextRir = 1, 6-10) -> 12.5 kg (vs 17.5 kg at bw = 0)
    expect(reactiveNextWeight(
      { w: 20, r: 6, rir: 1 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 80 }
    )).toBe(12.5)
    expect(reactiveNextWeight(
      { w: 20, r: 6, rir: 1 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 0 }
    )).toBe(17.5)

    // 80 kg BW + 5 kg x 6 @ RPE 9.5 -> drops all the way to 0 kg (vs 2.5 kg at bw = 0)
    expect(reactiveNextWeight(
      { w: 5, r: 6, rir: 0.5 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 80 }
    )).toBe(0)
    expect(reactiveNextWeight(
      { w: 5, r: 6, rir: 0.5 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 0 }
    )).toBe(2.5)

    // 80 kg BW + 2.5 kg x 6 @ RPE 9 -> drops cleanly to 0 kg (vs stuck at 2.5 kg when bw = 0)
    expect(reactiveNextWeight(
      { w: 2.5, r: 6, rir: 1 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 80 }
    )).toBe(0)
    expect(reactiveNextWeight(
      { w: 2.5, r: 6, rir: 1 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 0 }
    )).toBe(2.5)

    // 180 lb BW + 45 lb dip x 6 @ RPE 9 (5 lb step) -> 25 lb (vs 40 lb at bw = 0)
    expect(reactiveNextWeight(
      { w: 45, r: 6, rir: 1 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 5, floor: 0, bw: 180 }
    )).toBe(25)
    expect(reactiveNextWeight(
      { w: 45, r: 6, rir: 1 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 5, floor: 0, bw: 0 }
    )).toBe(40)

    // Already at 0 kg added load -> stays 0 kg (never negative)
    expect(reactiveNextWeight(
      { w: 0, r: 6, rir: 0 },
      { currentRir: 1, nextRir: 0, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 80 }
    )).toBe(0)
  })

  it('aligns allowZero across numeric steps, owned bells, and custom plate inventories with and without weigh-ins', () => {
    // Owned bells [8, 12, 16]: drops 8 -> 0 with bw = 80, holds 8 with bw = 0
    expect(reactiveNextWeight(
      { w: 8, r: 6, rir: 0.5 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: [8, 12, 16], floor: 0, bw: 80 }
    )).toBe(0)
    expect(reactiveNextWeight(
      { w: 8, r: 6, rir: 0.5 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: [8, 12, 16], floor: 0, bw: 0 }
    )).toBe(8)

    // Custom plate inventory (only 2.5 kg and 5 kg plates, no 1.25 kg microplates) on Weighted Pull-Up ('single' stack, base = 0)
    const stPlates = { unit: 'kg', effort: 'rpe', plates: { kg: { 2.5: 2, 5: 2, _ts: 1 } }, workouts: [], routines: [] }
    const pullCfg = { id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 5, prog: 'rpt' }

    // With weigh-in (bw = 80 -> allowZero = true): both 5 kg and 2.5 kg can drop all the way to 0 kg
    const gridWithBw = backoffGrid(stPlates, pullCfg, { allowZero: true })
    expect(reactiveNextWeight(
      { w: 2.5, r: 6, rir: 1 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: gridWithBw, floor: 0, bw: 80 }
    )).toBe(0)
    expect(reactiveNextWeight(
      { w: 5, r: 6, rir: 0.5 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: gridWithBw, floor: 0, bw: 80 }
    )).toBe(0)

    // With NO weigh-in (bw = 0 -> allowZero = false): 5 kg drops to 2.5 kg and 2.5 kg holds 2.5 kg (never 0 kg)
    const gridNoBw = backoffGrid(stPlates, pullCfg, { allowZero: false })
    expect(reactiveNextWeight(
      { w: 5, r: 6, rir: 0.5 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: gridNoBw, floor: 0, bw: 0 }
    )).toBe(2.5)
    expect(reactiveNextWeight(
      { w: 2.5, r: 6, rir: 0 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: gridNoBw, floor: 0, bw: 0 }
    )).toBe(2.5)
  })

  it('handles 1-for-10 failure typos via live correction while preserving manual and completed rows', () => {
    // 80 kg BW + 20 kg x 1 @ RPE 10 -> 0 kg at 1 RIR, and 2.5 kg (~1.58 kg raw) at 0 RIR
    expect(reactiveNextWeight(
      { w: 20, r: 1, rir: 0 },
      { currentRir: 2, nextRir: 1, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 80 }
    )).toBe(0)
    expect(reactiveNextWeight(
      { w: 20, r: 1, rir: 0 },
      { currentRir: 1, nextRir: 0, repsMin: 6, repsMax: 10, grid: 2.5, floor: 0, bw: 80 }
    )).toBe(2.5)

    // Live correction on 4-set RPT: Set 2 open, Set 3 manual (17.5 kg), Set 4 open
    const spec = { rirs: [2, 1, 1, 0], repsMin: 6, reps: 10, grid: 2.5, floor: 0, bw: 80 }
    const afterTypo = applyReactiveRpt([
      { w: 20, r: 1, rpe: 10, done: true },
      { w: 20, r: 6, done: false },
      { w: 17.5, r: 6, done: false, weightOrigin: WEIGHT_ORIGIN_MANUAL },
      { w: 20, r: 6, done: false },
    ], 0, spec)
    expect(afterTypo.map(s => s.w)).toEqual([20, 0, 17.5, 0])

    // Fixing Set 1 r: 1 -> 10 restores open Sets 2 & 4 to 20 kg while keeping manual Set 3 at 17.5 kg
    const fixed = applyReactiveRpt([
      { ...afterTypo[0], r: 10 },
      afterTypo[1],
      afterTypo[2],
      afterTypo[3],
    ], 0, spec)
    expect(fixed.map(s => s.w)).toEqual([20, 20, 17.5, 20])

    // If Set 2 was already completed (done: true at 12.5 kg), editing Set 1 never rewrites Set 2 or rows owned by Set 2
    const withCompletedSet2 = applyReactiveRpt([
      { w: 20, r: 10, rpe: 8, done: true },
      { w: 12.5, r: 8, rpe: 9, done: true },
      { w: 17.5, r: 6, done: false, weightOrigin: WEIGHT_ORIGIN_MANUAL },
      { w: 12.5, r: 6, done: false },
    ], 0, spec)
    expect(withCompletedSet2.map(s => s.w)).toEqual([20, 12.5, 17.5, 12.5])
  })

  it('deloads 6-rep +30 kg stalls to +20 x 6 with system mass (rpt only), tracks 90->80 kg cuts & weigh-in edits, and leaves linear/double/steady untouched', () => {
    // 6-rep stall on +30 kg at 80 kg BW -> +20 kg x 6 (both '0841' and belted '0652')
    for (const id of [WEIGHTED_PULLUP, PULLUP]) {
      const cfg = { id, sets: 3, reps: 10, repsMin: 6, weight: 30, inc: 2.5, prog: 'rpt' }
      const rBw = rig(cfg, { bodyweight: [{ d: '2026-03-01', w: 80, t: 10 }] })
      const rNoBw = rig(cfg, { bodyweight: [] })
      for (let i = 0; i < 3; i++) {
        rBw.train((s, k) => ({ r: k === 0 ? 4 : 8 }))
        rNoBw.train((s, k) => ({ r: k === 0 ? 4 : 8 }))
      }
      expect(rBw.open().plan).toMatchObject({ policy: 'rpt', kind: 'deload', weight: 20, reps: 6 })
      expect(rNoBw.open().plan).toMatchObject({ policy: 'rpt', kind: 'deload', weight: 27.5, reps: 6 })
    }

    // Direct selectDeloadCandidate check for 6-rep stall
    expect(selectDeloadCandidate({
      currentWeight: 30, targetWeight: 30, targetReps: 6, step: 2.5, factor: 0.9,
      reps: 10, repsMin: 6, bwThen: 80, bwNow: 80, allowZero: true,
    })).toMatchObject({ weight: 20, reps: 6 })

    // 90 -> 80 kg bodyweight cut between stalled sessions and new prescription:
    // Stalled at 90 + 20 = 110 kg x 6 (target1RM = 118.8, idealTotal = 99.0):
    //   - Staying at 90 kg BW -> w_ideal = 9.0 -> 10 kg x 6
    //   - Cutting to 80 kg BW -> w_ideal = 19.0 (< 20 strict) -> 17.5 kg x 6
    const cutCfg = { id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 20, inc: 2.5, prog: 'rpt' }
    const rCut = rig(cutCfg, { bodyweight: [{ d: '2026-04-01', w: 90, t: 100 }] })
    rCut.train((s, k) => ({ r: k === 0 ? 4 : 8 }))
    rCut.train((s, k) => ({ r: k === 0 ? 5 : 8 }))
    rCut.train((s, k) => ({ r: k === 0 ? 4 : 8 }))
    expect(nextPrescription(rCut.st, cutCfg, rCut.routine, { today: '2026-04-20' })).toMatchObject({
      kind: 'deload', weight: 10, reps: 6,
    })
    rCut.st = { ...rCut.st, bodyweight: [...rCut.st.bodyweight, { d: '2026-04-18', w: 80, t: 200 }] }
    expect(nextPrescription(rCut.st, cutCfg, rCut.routine, { today: '2026-04-20' })).toMatchObject({
      kind: 'deload', weight: 17.5, reps: 6,
    })

    // In-place editWeighIn and removeWeighIn on historical weigh-ins immediately update nextPrescription
    const editState = {
      unit: 'kg', effort: 'rpe', routines: [rCut.routine], exWeights: {},
      bodyweight: [{ d: '2026-04-01', w: 90, t: 100 }],
      workouts: rCut.st.workouts,
    }
    expect(nextPrescription(editState, cutCfg, rCut.routine, { today: '2026-04-20' }).weight).toBe(10)
    editWeighIn(editState, '2026-04-01', '0', { w: 50 }, 300) // 50 + 20 = 70 * 1.2 * 0.9 = 75.6 -> idealTotal = 63 -> 13 -> 12.5 kg
    expect(nextPrescription(editState, cutCfg, rCut.routine, { today: '2026-04-20' }).weight).toBe(12.5)
    removeWeighIn(editState, '2026-04-01', '0', 400) // zero weigh-ins left -> belt-only 20 -> 17.5 kg
    expect(editState.bodyweight).toEqual([])
    expect(nextPrescription(editState, cutCfg, rCut.routine, { today: '2026-04-20' }).weight).toBe(17.5)

    // Months-old (6 months prior) and post-dated weigh-in (logged after stalled sessions) both resolve cleanly
    const oldBwState = { ...editState, bodyweight: [{ d: '2025-10-01', w: 90, t: 10 }] }
    expect(nextPrescription(oldBwState, cutCfg, rCut.routine, { today: '2026-04-20' }).weight).toBe(10)
    const futureBwState = { ...editState, bodyweight: [{ d: '2026-05-01', w: 90, t: 10 }] }
    expect(nextPrescription(futureBwState, cutCfg, rCut.routine, { today: '2026-04-20' }).weight).toBe(10)

    // linear, double, and steady stay 100 % unchanged even when 80 kg weigh-ins exist
    for (const prog of ['linear', 'double', 'steady']) {
      for (const id of [WEIGHTED_PULLUP, PULLUP]) {
        const pCfg = { id, sets: 3, reps: 10, repsMin: 6, weight: 30, inc: 2.5, prog }
        const withBw = rig(pCfg, { bodyweight: [{ d: '2026-03-01', w: 80, t: 10 }] })
        const withoutBw = rig(pCfg, { bodyweight: [] })
        for (let i = 0; i < 3; i++) {
          withBw.train(() => ({ r: 4 }))
          withoutBw.train(() => ({ r: 4 }))
        }
        expect(nextPrescription(withBw.st, pCfg, withBw.routine)).toEqual(
          nextPrescription(withoutBw.st, pCfg, withoutBw.routine)
        )
      }
    }
  })

  it('preserves routine-inherited belted pull-ups at 0 kg, exits isZeroBeltLoad on policy switch to double/linear, and handles 3 misses at 0 kg without claiming a deload', () => {
    // Routine-inherited rpt (`routine.prog = 'rpt'`, `cfg.prog` unset, `cfg.weight = 0`) where lifter belted +2.5 kg in Session 1
    const slotCfg = { id: PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 0, inc: 2.5, warmupSets: 2 }
    const r = rig(slotCfg, {
      routine: { prog: 'rpt' },
      bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }],
    })
    // Session 1: lifter adds +2.5 kg belt x 6 @ RPE 8 -> next session holds +2.5 kg aiming for 7
    r.train(() => ({ w: 2.5, r: 6, rpe: 8 }))
    expect(r.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 2.5, reps: 7 })

    // Stall 3 sessions in a row at +2.5 kg -> deloads cleanly to 0 kg x 6, keeps target.rpt, and zeroes warm-ups!
    r.train((s, k) => ({ w: 2.5, r: k === 0 ? 4 : 6 }))
    r.train((s, k) => ({ w: 2.5, r: k === 0 ? 5 : 6 }))
    r.train((s, k) => ({ w: 2.5, r: k === 0 ? 4 : 6 }))
    const atZero = r.open()
    expect(atZero.plan).toMatchObject({ policy: 'rpt', kind: 'deload', weight: 0, reps: 6 })
    expect(atZero.target.rpt).toEqual({ rirs: [2, 1, 0], repsMin: 6, reps: 10 })
    expect(atZero.sets.filter(isWarmupRow).map(s => s.w)).toEqual([0, 0])
    expect(work(atZero.sets).map(s => [s.w, s.r])).toEqual([[0, 6], [0, 6], [0, 6]])

    // Switching policy from `rpt` to `double` or `linear` right after logging a 0 kg RPT session:
    // `last.target.rpt` grades that historical session (`8 >= 6 -> ok: true`), while current policy
    // exits `isZeroBeltLoad` and hands control to `climbsReps` (`10 -> 11` unweighted reps, not RPT `aim: 9`)!
    r.train((s, k) => ({ w: 0, r: k === 0 ? 8 : 7, rpe: 8 }))
    const doubleCfg = { ...slotCfg, prog: 'double' }
    const linearCfg = { ...slotCfg, prog: 'linear' }
    expect(isZeroBeltLoad(doubleCfg, sessionsFor(r.st, PULLUP, doubleCfg, r.routine.id), 'double', r.st)).toBe(false)
    const afterSwitchDouble = nextPrescription(r.st, doubleCfg, { ...r.routine, prog: 'double', ex: [doubleCfg] })
    const afterSwitchLinear = nextPrescription(r.st, linearCfg, { ...r.routine, prog: 'linear', ex: [linearCfg] })
    expect(afterSwitchDouble).toMatchObject({ policy: 'double', kind: 'up', weight: 0, reps: 11 })
    expect(afterSwitchDouble.why[0]).toMatch(/Bodyweight/)
    expect(afterSwitchLinear).toMatchObject({ policy: 'linear', kind: 'up', weight: 0, reps: 11 })
    expect(afterSwitchLinear.why[0]).toMatch(/Bodyweight/)
    // And on '0841' (Weighted Pull-Up, eq: 'weighted'), switching to double/linear at 0 kg uses standard w <= 0 guard
    const wpSlot = { id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, prog: 'rpt' }
    const rWp = rig(wpSlot, { bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }] })
    rWp.train(() => ({ w: 0, r: 8, rpe: 8 }))
    expect(nextPrescription(rWp.st, { ...wpSlot, prog: 'double' }, rWp.routine).why[0]).toMatch(/No weight logged/)
    expect(nextPrescription(rWp.st, { ...wpSlot, prog: 'linear' }, rWp.routine).why[0]).toMatch(/No weight logged/)

    // Continuing under `rpt` at 0 kg: 8 reps -> aims for 9; 10 reps @ RPE 8 -> graduates back to +2.5 kg x 6!
    expect(r.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 9 })
    r.train((s, k) => ({ w: 0, r: k === 0 ? 10 : 8, rpe: 8 }))
    expect(r.open().plan).toMatchObject({ policy: 'rpt', kind: 'up', weight: 2.5, reps: 6 })

    // Three misses in a row AT 0 kg: holds 0 kg at repsMin (6), kind: 'hold', explains why, never claims deload, never < repsMin!
    const rFloor = rig({ id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 5, inc: 2.5, prog: 'rpt' }, {
      bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }],
    })
    rFloor.train(() => ({ w: 0, r: 4, rpe: 10 }))
    rFloor.train(() => ({ w: 0, r: 5, rpe: 10 }))
    rFloor.train(() => ({ w: 0, r: 3, rpe: 10 }))
    const floorPlan = rFloor.open().plan
    expect(floorPlan).toEqual({
      policy: 'rpt',
      kind: 'hold',
      weight: 0,
      reps: 6,
      why: ['Stuck for {0} sessions. Hold {1} {2} and use {3} reps.', 3, 0, 'kg', 6],
    })
    expect(floorPlan.kind).not.toBe('deload')
    expect(floorPlan.why[0]).not.toMatch(/deload/i)
    expect(floorPlan.reps).toBeGreaterThanOrEqual(6)
  })

  it('stays at 0 kg when 0 kg was prescribed and Set 1 tries +2.5 kg and misses repsMin', () => {
    // 1. Deloaded/held at 0 kg on routine-inherited belted '0652' (cfg.weight = 0, prior belt history)
    const pullSlot = { id: PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 0, inc: 2.5 }
    const rPull = rig(pullSlot, { routine: { prog: 'rpt' }, bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }] })
    rPull.train(() => ({ w: 2.5, r: 4, rpe: 10 }))
    rPull.train(() => ({ w: 2.5, r: 5, rpe: 10 }))
    rPull.train(() => ({ w: 2.5, r: 4, rpe: 10 }))
    expect(rPull.open().plan).toMatchObject({ policy: 'rpt', kind: 'deload', weight: 0, reps: 6 })

    // Session prescribes 0 kg; lifter tries +2.5 kg on Set 1 and misses repsMin (4 < 6) -> next prescription stays at 0 kg!
    rPull.train((s, k) => ({ w: k === 0 ? 2.5 : 0, r: k === 0 ? 4 : 6, rpe: 10 }))
    const afterFailedBump = rPull.open()
    expect(afterFailedBump.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 6 })
    expect(afterFailedBump.target.weight).toBe(0)
    expect(work(afterFailedBump.sets).map(s => s.w)).toEqual([0, 0, 0])

    // If Set 1 DOES hit repsMin at +2.5 kg (7 >= 6), it adopts +2.5 kg and aims for 8
    rPull.train((s, k) => ({ w: k === 0 ? 2.5 : 0, r: k === 0 ? 7 : 6, rpe: 8 }))
    expect(rPull.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 2.5, reps: 8 })

    // 2. Also holds 0 kg on '0841' (cfg.weight = 10) when holding 0 kg and Set 1 tries +2.5 kg and misses repsMin
    const rWp = rig({ id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, prog: 'rpt' })
    rWp.train(() => ({ w: 0, r: 8, rpe: 8 }))
    expect(rWp.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 9 })
    rWp.train((s, k) => ({ w: k === 0 ? 2.5 : 0, r: k === 0 ? 5 : 7, rpe: 10 }))
    expect(rWp.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 6 })
    expect(projectedRoutineSlot(rWp.st, { id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, prog: 'rpt' }, rWp.routine).weight).toBe(0)
  })

  it('covers stale exWeights at 0 kg, Set 1 logged at 0 kg vs prescribed belt, planChanged, borrowed & deleted history, and history.js non-regression', () => {
    // 1. First-session 0 kg unweighted Pull-Up ('0652') with stale nonzero exWeights stays unweighted at 0 kg
    const unwtPull = { id: PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 0, prog: 'rpt' }
    const rUnwt = rig(unwtPull, { exWeights: { [PULLUP]: { w: 20, d: '2025-01-01' } } })
    const openUnwt = rUnwt.open()
    expect(openUnwt.target.rpt).toBeUndefined()
    expect(work(openUnwt.sets).map(s => s.w)).toEqual([0, 0, 0])
    rUnwt.train(() => ({ w: 0, r: 10 }))
    expect(rUnwt.open().plan).toMatchObject({ kind: 'up', weight: 0, reps: 11 })

    // Non-regression: barbells, dumbbells, cables, push-ups, and non-rpt policies keep existing exWeights behavior
    for (const [id, prog, expectedW] of [
      [BENCH, 'rpt', 80],
      [DB_BENCH, 'rpt', 24],
      [CABLE_ROW, 'rpt', 45],
      [PULLUP, 'double', 20],
      [PULLUP, 'linear', 20],
      [PUSHUP, 'double', 15],
    ]) {
      const c = { id, sets: 2, reps: 10, repsMin: 6, weight: 0, prog }
      const rc = rig(c, { exWeights: { [id]: { w: expectedW, d: '2026-01-01' } } })
      expect(work(rc.open().sets)[0].w).toBe(expectedW)
    }

    // 2. Set 1 logged at 0 kg when +15 kg belt was prescribed (with exWeights: 20 kg still in state):
    // must hold 0 kg (never snap back to 15 kg or 20 kg) and project 0 kg in projectedRoutineSlot!
    const beltCfg = { id: CHEST_DIP, sets: 3, reps: 10, repsMin: 6, weight: 15, inc: 2.5, warmupSets: 2, prog: 'rpt' }
    const rBelt = rig(beltCfg, { exWeights: { [CHEST_DIP]: { w: 20, d: '2026-01-01' } } })
    rBelt.train((s, k) => ({ w: 0, r: k === 0 ? 8 : 7, rpe: 8 }))
    const afterZeroTop = rBelt.open()
    expect(afterZeroTop.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 9 })
    expect(afterZeroTop.target.weight).toBe(0)
    expect(afterZeroTop.sets.filter(isWarmupRow).map(s => s.w)).toEqual([0, 0])
    expect(work(afterZeroTop.sets).map(s => s.w)).toEqual([0, 0, 0])
    expect(projectedRoutineSlot(rBelt.st, beltCfg, rBelt.routine).weight).toBe(0)

    // 3. planChanged while at 0 kg (editing sets 3 -> 4) keeps weight: 0 instead of falling back to cfg.weight (15 kg)
    const editedCfg = { ...beltCfg, sets: 4 }
    const editedRoutine = { ...rBelt.routine, ex: [editedCfg] }
    const afterEdit = buildPlannedEntry(rBelt.st, editedCfg, editedRoutine)
    expect(afterEdit.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 9 })
    expect(work(afterEdit.sets).map(s => s.w)).toEqual([0, 0, 0, 0])

    // 4. Borrowed history into a second routine at 0 kg keeps weight: 0
    const routineB = { id: 'r-other', name: 'Push B', ex: [{ ...beltCfg, sets: 2 }] }
    const borrowedEntry = buildPlannedEntry({ ...rBelt.st, routines: [rBelt.routine, routineB] }, routineB.ex[0], routineB)
    expect(borrowedEntry.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0 })
    expect(work(borrowedEntry.sets).map(s => s.w)).toEqual([0, 0])

    // 5a. Deleting only the weighted workout while the surviving 0 kg workout still carries a positive target.weight
    // preserves 0 kg continuity under isZeroBeltLoad
    const dynCfg = { id: PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 0, prog: 'rpt' }
    const rDyn = rig(dynCfg)
    rDyn.train(() => ({ w: 10, r: 8, rpe: 8 })) // workout w1 (weighted +10 kg)
    rDyn.train(() => ({ w: 0, r: 8, rpe: 8 }))  // workout w2 (0 kg, target.weight = 10)
    expect(rDyn.open().target.rpt).toBeDefined()
    rDyn.st = { ...rDyn.st, workouts: [rDyn.st.workouts[1]] }
    const afterDeletingWeighted = rDyn.open()
    expect(afterDeletingWeighted.target.rpt).toBeDefined()
    expect(afterDeletingWeighted.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 9 })

    // 5b. History with no belt evidence (no positive weight, target.weight, or planned.weight) and cfg.weight === 0
    // reverts cleanly to unweighted bodyweight rep climbing
    const rPureBw = rig(dynCfg)
    rPureBw.train(() => ({ w: 0, r: 8, rpe: 8 }))
    const pureBwOpen = rPureBw.open()
    expect(pureBwOpen.target.rpt).toBeUndefined()
    expect(pureBwOpen.plan.why[0]).toMatch(/Bodyweight/)
    rDyn.st = { ...rDyn.st, workouts: rPureBw.st.workouts }
    expect(rDyn.open().target.rpt).toBeUndefined()
    expect(rDyn.open().plan.why[0]).toMatch(/Bodyweight/)
  })

  it('scopes deload-week weight via gymSplitView for gym-split lifts on other progressions while holding 0 kg on eligible rpt calisthenics', () => {
    // Non-calisthenics gym-split lift on `double` progression: Gym B logged 30 kg earlier, Gym A logged 50 kg most recently.
    // While active at Gym B during a deload week, both regular nextPrescription and deload-week `cycle` use Gym B (30 kg).
    const rowCfg = { id: CABLE_ROW, sets: 4, reps: 12, repsMin: 8, weight: 40, inc: 2.5, prog: 'double' }
    const rowRoutine = { id: 'r-split', name: 'Pull Split', ex: [rowCfg] }
    const gymA = { id: 'gym-a', name: 'Gym A' }
    const gymB = { id: 'gym-b', name: 'Gym B' }
    const splitState = {
      unit: 'kg',
      routines: [rowRoutine],
      exWeights: {},
      exGym: { [CABLE_ROW]: { split: true, _ts: 1 } },
      activeEquipId: 'gym-b',
      deloadCycle: { extra: ['2026-04-13'] },
      active: { d: '2026-04-15', gym: gymB },
      workouts: [
        {
          id: 'w-gym-b', d: '2026-04-05', gym: gymB, routineIds: [rowRoutine.id],
          entries: [{
            id: CABLE_ROW, rid: rowRoutine.id,
            target: { sets: 4, reps: 10, repsMin: 8, weight: 30, prog: 'double' },
            planned: { sets: 4, reps: 12, repsMin: 8, weight: 40 },
            sets: Array.from({ length: 4 }, () => ({ w: 30, r: 10, done: true })),
          }],
        },
        {
          id: 'w-gym-a', d: '2026-04-10', gym: gymA, routineIds: [rowRoutine.id],
          entries: [{
            id: CABLE_ROW, rid: rowRoutine.id,
            target: { sets: 4, reps: 10, repsMin: 8, weight: 50, prog: 'double' },
            planned: { sets: 4, reps: 12, repsMin: 8, weight: 40 },
            sets: Array.from({ length: 4 }, () => ({ w: 50, r: 10, done: true })),
          }],
        },
      ],
    }
    expect(nextPrescription(splitState, rowCfg, rowRoutine)).toMatchObject({ policy: 'double', weight: 30 })
    const deloadEntry = buildPlannedEntry(splitState, rowCfg, rowRoutine)
    expect(deloadEntry.plan).toMatchObject({ policy: 'double', kind: 'deloadweek', weight: 30, sets: 2 })
    expect(work(deloadEntry.sets).map(s => s.w)).toEqual([30, 30])

    // Eligible calisthenics `rpt` lift at 0 kg keeps 0 kg during a deload week
    const pullCfg = { id: WEIGHTED_PULLUP, sets: 4, reps: 10, repsMin: 6, weight: 10, inc: 2.5, prog: 'rpt' }
    const pullRoutine = { id: 'r-pull-deload', name: 'Pull', ex: [pullCfg] }
    const pullDeloadState = {
      unit: 'kg',
      effort: 'rpe',
      routines: [pullRoutine],
      exWeights: {},
      deloadCycle: { extra: ['2026-04-13'] },
      active: { d: '2026-04-15' },
      workouts: [{
        id: 'w-zero', d: '2026-04-10', routineIds: [pullRoutine.id],
        entries: [{
          id: WEIGHTED_PULLUP, rid: pullRoutine.id,
          target: { sets: 4, reps: 8, repsMin: 6, weight: 0, prog: 'rpt', rpt: { rirs: [2, 1, 1, 0], repsMin: 6, reps: 10 } },
          planned: { sets: 4, reps: 10, repsMin: 6, weight: 10 },
          sets: Array.from({ length: 4 }, () => ({ w: 0, r: 8, rpe: 8, done: true })),
        }],
      }],
    }
    const pullDeload = buildPlannedEntry(pullDeloadState, pullCfg, pullRoutine)
    expect(pullDeload.plan).toMatchObject({ policy: 'rpt', kind: 'deloadweek', weight: 0, sets: 2 })
    expect(work(pullDeload.sets).map(s => s.w)).toEqual([0, 0])
  })

  it('handles automatic, saved, and carried-over warm-ups with a 0 kg work set on rpt calisthenics', () => {
    const baseCfg = { id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, prog: 'rpt' }

    // 1. Automatic warm-ups (`warmup: 'auto'` and `S.warmupAuto: 'compounds'`):
    // Opening at 0 kg produces no warm-up rows; opening at 10 kg produces [0, 5] and liveReramp 10 -> 0 -> 10 recovers cleanly
    const autoCfg = { ...baseCfg, warmup: 'auto' }
    const rAuto = rig(autoCfg, { warmupAuto: 'compounds' })
    const autoAt10 = rAuto.open()
    expect(autoAt10.sets.filter(isWarmupRow).map(s => [s.w, s.r, s.wp])).toEqual([[0, 5, 0], [5, 3, 60]])
    const autoStepToZero = liveReramp(
      autoAt10.sets.map((s, idx) => (idx === 2 ? { ...s, w: 0 } : s)),
      2.5, 0, false, { allowZeroTarget: true }
    )
    expect(autoStepToZero.filter(isWarmupRow).map(s => [s.w, s.wp])).toEqual([[0, 0], [0, 60]])
    const autoBackTo10 = liveReramp(
      autoStepToZero.map((s, idx) => (idx === 2 ? { ...s, w: 10 } : s)),
      2.5, 0, false, { allowZeroTarget: true }
    )
    expect(autoBackTo10.filter(isWarmupRow).map(s => [s.w, s.wp])).toEqual([[0, 0], [5, 60]])

    rAuto.train(() => ({ w: 0, r: 8, rpe: 8 }))
    const autoAtZero = rAuto.open()
    expect(autoAtZero.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 9 })
    expect(autoAtZero.sets.filter(isWarmupRow)).toEqual([])
    expect(work(autoAtZero.sets).map(s => s.w)).toEqual([0, 0, 0])

    // 2. Saved warm-ups (`warmup: 'own'`, `warmupRows: [{ wp: 0, r: 5 }, { wp: 50, r: 3 }]`):
    // Opening at 0 kg yields an empty warm-up block; opening at 10 kg yields [0, 5] and liveReramp 10 -> 0 -> 10 recovers cleanly
    const ownCfg = { ...baseCfg, warmup: 'own', warmupRows: [{ wp: 0, r: 5 }, { wp: 50, r: 3 }] }
    const rOwn = rig(ownCfg)
    const ownAt10 = rOwn.open()
    expect(ownAt10.sets.filter(isWarmupRow).map(s => [s.w, s.r, s.wp])).toEqual([[0, 5, 0], [5, 3, 50]])
    const ownToZero = liveReramp(
      ownAt10.sets.map((s, idx) => (idx === 2 ? { ...s, w: 0 } : s)),
      2.5, 0, false, { allowZeroTarget: true }
    )
    expect(ownToZero.filter(isWarmupRow).map(s => s.w)).toEqual([0, 0])
    const ownBackTo10 = liveReramp(
      ownToZero.map((s, idx) => (idx === 2 ? { ...s, w: 10 } : s)),
      2.5, 0, false, { allowZeroTarget: true }
    )
    expect(ownBackTo10.filter(isWarmupRow).map(s => s.w)).toEqual([0, 5])

    rOwn.train(() => ({ w: 0, r: 8, rpe: 8 }))
    const ownAtZero = rOwn.open()
    expect(ownAtZero.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 9 })
    expect(ownAtZero.sets.filter(isWarmupRow)).toEqual([])
    expect(work(ownAtZero.sets).map(s => s.w)).toEqual([0, 0, 0])

    // 3. Carried-over warm-ups (`startFrom: 'last'`, no explicit `cfg.warmup`):
    // Edited warm-ups carry over with their hand-set load, while automatic neighbors rebuild at 0 kg;
    // an all-automatic prior warm-up block does not carry stale weights and zeroes to [0, 0].
    const carryCfg = { ...baseCfg, warmupSets: 2 }
    const carryRoutine = { id: 'r-carry-0', name: 'Pull Carry', ex: [carryCfg] }
    const carryStateEdited = {
      unit: 'kg', effort: 'rpe', startFrom: 'last', routines: [carryRoutine], exWeights: {},
      workouts: [{
        id: 'w-carry-1', d: '2026-04-10', routineIds: [carryRoutine.id],
        entries: [{
          id: WEIGHTED_PULLUP, rid: carryRoutine.id,
          target: { sets: 3, reps: 8, repsMin: 6, weight: 10, prog: 'rpt', rpt: { rirs: [2, 1, 0], repsMin: 6, reps: 10 } },
          planned: { sets: 3, reps: 10, repsMin: 6, weight: 10 },
          sets: [
            { w: 5, r: 6, done: true, phase: 'warmup', warmup: true, edited: true },
            { w: 7.5, r: 6, done: true, phase: 'warmup', warmup: true },
            { w: 0, r: 8, rpe: 8, done: true },
            { w: 0, r: 7, rpe: 9, done: true },
            { w: 0, r: 6, rpe: 10, done: true },
          ],
        }],
      }],
    }
    const carriedMixed = buildPlannedEntry(carryStateEdited, carryCfg, carryRoutine)
    expect(carriedMixed.plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 9 })
    expect(carriedMixed.sets.filter(isWarmupRow).map(s => [s.w, s.r, s.edited])).toEqual([
      [5, 6, true],
      [0, 9, undefined],
    ])
    expect(work(carriedMixed.sets).map(s => s.w)).toEqual([0, 0, 0])

    const carryStateAutoOnly = {
      ...carryStateEdited,
      workouts: [{
        ...carryStateEdited.workouts[0],
        entries: [{
          ...carryStateEdited.workouts[0].entries[0],
          sets: carryStateEdited.workouts[0].entries[0].sets.map((s, idx) => (idx === 0 ? { w: 5, r: 6, done: true, phase: 'warmup', warmup: true } : s)),
        }],
      }],
    }
    const carriedAutoOnly = buildPlannedEntry(carryStateAutoOnly, carryCfg, carryRoutine)
    expect(carriedAutoOnly.sets.filter(isWarmupRow).map(s => [s.w, s.edited])).toEqual([
      [0, undefined],
      [0, undefined],
    ])
    expect(work(carriedAutoOnly.sets).map(s => s.w)).toEqual([0, 0, 0])
  })

  it('ramps warm-ups 10 -> 0 -> 10 kg on rpt calisthenics while preserving edited and completed warm-ups and leaving other lifts untouched', () => {
    const initial = [
      { w: 5, r: 6, done: true, phase: 'warmup', warmup: true },              // completed warm-up -> stays 5
      { w: 6, r: 6, done: false, phase: 'warmup', warmup: true, edited: true }, // manual warm-up -> stays 6
      { w: 8, r: 6, done: false, phase: 'warmup', warmup: true },             // open unedited warm-up -> 8 -> 0 -> 7.5
      { w: 10, r: 6, done: false },                                           // Set 1
    ]
    const atTen = liveReramp(initial, 2.5, 0, false, { allowZeroTarget: true })
    expect(atTen.map(s => s.w)).toEqual([5, 6, 7.5, 10])

    // 10 -> 0 kg: open unedited warm-up drops to 0; completed (5) and edited (6) stay unchanged!
    const toZero = liveReramp([atTen[0], atTen[1], atTen[2], { ...atTen[3], w: 0 }], 2.5, 0, false, { allowZeroTarget: true })
    expect(toZero.map(s => s.w)).toEqual([5, 6, 0, 0])
    expect(toZero[2].edited).toBeUndefined()

    // 0 -> 10 kg: open unedited warm-up recovers cleanly back to 7.5 kg; completed (5) and edited (6) stay unchanged!
    const backToTen = liveReramp([toZero[0], toZero[1], toZero[2], { ...toZero[3], w: 10 }], 2.5, 0, false, { allowZeroTarget: true })
    expect(backToTen.map(s => s.w)).toEqual([5, 6, 7.5, 10])

    // Default rerampWarmups / liveReramp (barbells, dumbbells, cables, push-ups, non-rpt) stays untouched when target === 0
    const nonRptZero = liveReramp([
      { w: 5, r: 6, done: false, phase: 'warmup', warmup: true },
      { w: 0, r: 6, done: false },
    ], 2.5, 0, false)
    expect(nonRptZero.map(s => s.w)).toEqual([5, 0])
    expect(rerampWarmups([
      { w: 30, r: 6, done: false, phase: 'warmup', warmup: true },
      { w: 0, r: 6, done: false },
    ], 2.5, 20, false)).toEqual([
      { w: 30, r: 6, done: false, phase: 'warmup', warmup: true },
      { w: 0, r: 6, done: false },
    ])
  })

  it('converts weigh-ins accurately across kg/lb profiles and per-exercise exUnit pins', () => {
    // kg profile (80 kg weigh-in = 176.37 lb) with Weighted Dip ('3313') pinned to lb (45 lb belt, 5 lb step)
    const dipLbInKg = {
      id: WEIGHTED_DIP, sets: 3, reps: 10, repsMin: 6,
      weight: Math.round(45 * 0.45359237 * 1e4) / 1e4,
      inc: Math.round(5 * 0.45359237 * 1e4) / 1e4,
      prog: 'rpt',
    }
    const rPinLb = rig(dipLbInKg, {
      unit: 'kg',
      exUnit: withExUnit({}, WEIGHTED_DIP, 'lb', 1),
      bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }],
    })
    for (let i = 0; i < 3; i++) rPinLb.train((s, k) => ({ r: k === 0 ? 4 : 8 }))
    // 176.37 + 45 = 221.37 lb x 6 -> e1RM = 265.6 lb -> target1RM = 239.0 lb -> idealTotal = 199.17 -> idealBelt = 22.8 lb -> snaps to 25 lb!
    const projLb = viewTarget(rPinLb.st, WEIGHTED_DIP, projectedRoutineSlot(rPinLb.st, dipLbInKg, rPinLb.routine))
    expect(projLb.weight).toBe(25)

    // lb profile (176.4 lb weigh-in = 80.014 kg) with Weighted Pull-Up ('0841') pinned to kg (30 kg belt, 2.5 kg step)
    const pullKgInLb = {
      id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6,
      weight: Math.round((30 / 0.45359237) * 1e4) / 1e4,
      inc: Math.round((2.5 / 0.45359237) * 1e4) / 1e4,
      prog: 'rpt',
    }
    const rPinKg = rig(pullKgInLb, {
      unit: 'lb',
      exUnit: withExUnit({}, WEIGHTED_PULLUP, 'kg', 1),
      bodyweight: [{ d: '2026-04-01', w: 176.4, t: 100 }],
    })
    for (let i = 0; i < 3; i++) rPinKg.train((s, k) => ({ r: k === 0 ? 4 : 8 }))
    const projKg = viewTarget(rPinKg.st, WEIGHTED_PULLUP, projectedRoutineSlot(rPinKg.st, pullKgInLb, rPinKg.routine))
    expect(projKg.weight).toBe(20)
  })

  it('holds boundedness, 0-floor grid membership, and RIR/rep monotonicity across bodyweight system-mass combinations', () => {
    const bws = [0, 50, 80, 110]
    const ranges = [[6, 8], [6, 10], [8, 12]]
    const grids = [
      { grid: 2.5, floor: 0 },
      { grid: [8, 12, 16, 20, 24], floor: 0 },
    ]
    const weights = [2.5, 5, 12, 20, 40]
    const loggedRirs = [0, 0.5, 1, 2, 3]

    for (const bw of bws) {
      for (const [repsMin, repsMax] of ranges) {
        for (const { grid, floor } of grids) {
          for (const w of weights) {
            for (const nextRir of [0, 1]) {
              let prevByReps = -1
              for (let r = 1; r <= repsMax + 2; r++) {
                let prevByRir = -1
                for (const rir of loggedRirs) {
                  const out = reactiveNextWeight(
                    { w, r, rir },
                    { currentRir: 2, nextRir, repsMin, repsMax, grid, floor, bw }
                  )
                  expect(Number.isFinite(out)).toBe(true)
                  expect(out).toBeGreaterThanOrEqual(bw > 0 ? 0 : 1e-9)
                  expect(out).toBeLessThanOrEqual(w + 1e-9)
                  if (Array.isArray(grid) && w >= grid[0]) {
                    const onPin = out === w || (bw > 0 && out === 0) || grid.some(pin => Math.abs(pin - out) < 1e-6)
                    expect(onPin).toBe(true)
                  }
                  expect(out).toBeGreaterThanOrEqual(prevByRir - 1e-9)
                  prevByRir = out
                }
                const atRir1 = reactiveNextWeight(
                  { w, r, rir: 1 },
                  { currentRir: 2, nextRir, repsMin, repsMax, grid, floor, bw }
                )
                expect(atRir1).toBeGreaterThanOrEqual(prevByReps - 1e-9)
                prevByReps = atRir1
              }
            }
          }
        }
      }
    }
  })

  it('keeps 0 kg after failed +2.5 kg attempt across borrowed routines and deleted belted history while preserving first-attempt weight entry', () => {
    // 1. Borrowed routine ('0652' and '0841', routine-inherited rpt, cfg.weight = 0):
    // Routine A deloads belted work to 0 kg; Routine B borrows that 0 kg state, Set 1 fails +2.5 x 4 -> Routine B stays at 0 kg x 6.
    for (const id of [PULLUP, WEIGHTED_PULLUP]) {
      const slotA = { id, sets: 3, reps: 10, repsMin: 6, weight: 0, inc: 2.5 }
      const rA = rig(slotA, { routine: { id: 'r-pull-a', prog: 'rpt' }, bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }] })
      rA.train(() => ({ w: 2.5, r: 4, rpe: 10 }))
      rA.train(() => ({ w: 2.5, r: 5, rpe: 10 }))
      rA.train(() => ({ w: 2.5, r: 4, rpe: 10 }))
      expect(rA.open().plan).toMatchObject({ policy: 'rpt', kind: 'deload', weight: 0, reps: 6 })

      const slotB = { id, sets: 3, reps: 10, repsMin: 6, weight: 0, inc: 2.5 }
      const routineB = { id: 'r-pull-b', name: 'Pull B', prog: 'rpt', ex: [slotB] }
      const stWithB = { ...rA.st, routines: [rA.routine, routineB] }
      const openedB = buildPlannedEntry(stWithB, slotB, routineB)
      expect(openedB.plan).toMatchObject({ policy: 'rpt', kind: 'deload', weight: 0, reps: 6 })
      expect(openedB.target.weight).toBe(0)
      expect(openedB.target.rpt).toBeDefined()

      const wB = {
        id: 'w-b1', d: '2026-04-12', start: 1700900000000, end: 1700901000000,
        routineId: routineB.id, routineIds: [routineB.id],
        entries: [{
          id, rid: routineB.id, target: openedB.target, planned: openedB.planned,
          sets: openedB.sets.map((s, k) => ({ ...s, w: k === 0 ? 2.5 : 0, r: k === 0 ? 4 : 6, rpe: 10, done: true })),
        }],
      }
      const stAfterB = { ...stWithB, workouts: [...stWithB.workouts, wB] }
      expect(nextPrescription(stAfterB, slotB, routineB)).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 6 })
      expect(projectedRoutineSlot(stAfterB, slotB, routineB).weight).toBe(0)
    }

    // 2. Deleted older belted workouts on '0652' (cfg.weight = 0):
    // Only w4 survives (target.weight = 0, target.rpt stamped), where Set 1 tried +2.5 x 4 (fail) -> stays at 0 kg x 6.
    const pullSlot = { id: PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 0, inc: 2.5 }
    const rDel = rig(pullSlot, { routine: { prog: 'rpt' }, bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }] })
    rDel.train(() => ({ w: 2.5, r: 4, rpe: 10 }))
    rDel.train(() => ({ w: 2.5, r: 5, rpe: 10 }))
    rDel.train(() => ({ w: 2.5, r: 4, rpe: 10 }))
    rDel.train((s, k) => ({ w: k === 0 ? 2.5 : 0, r: k === 0 ? 4 : 6, rpe: 10 })) // w4: prescribed 0, failed +2.5 x 4
    const onlyW4 = { ...rDel.st, workouts: [rDel.st.workouts[3]] }
    expect(nextPrescription(onlyW4, pullSlot, rDel.routine)).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 6 })

    // If the surviving 0 kg workout has NO belt load anywhere (0 x 8 only), it still reverts to unweighted bodyweight.
    const rNoBelt = rig(pullSlot, { routine: { prog: 'rpt' }, bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }] })
    rNoBelt.train(() => ({ w: 2.5, r: 4, rpe: 10 }))
    rNoBelt.train(() => ({ w: 2.5, r: 5, rpe: 10 }))
    rNoBelt.train(() => ({ w: 2.5, r: 4, rpe: 10 }))
    rNoBelt.train(() => ({ w: 0, r: 8, rpe: 8 })) // w4: 0 kg only
    const onlyZeroW4 = { ...rNoBelt.st, workouts: [rNoBelt.st.workouts[3]] }
    expect(isZeroBeltLoad(pullSlot, sessionsFor(onlyZeroW4, PULLUP, { ...pullSlot, prog: 'rpt' }, rNoBelt.routine.id), 'rpt', onlyZeroW4)).toBe(false)
    expect(nextPrescription(onlyZeroW4, pullSlot, rNoBelt.routine).why[0]).toMatch(/Bodyweight/)

    // 3. Preserved current behavior:
    // (a) First-ever belt attempt (+2.5 x 4) on an unweighted '0652' slot (no target.rpt) keeps 2.5 kg.
    const rFirstPull = rig(pullSlot, { routine: { prog: 'rpt' }, bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }] })
    rFirstPull.train((s, k) => ({ w: k === 0 ? 2.5 : 0, r: k === 0 ? 4 : 6, rpe: 10 }))
    expect(rFirstPull.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 2.5, reps: 6 })

    // (b) First-ever Session 1 (+2.5 x 4) on an unconfigured '0841' slot (weight: 0, target.rpt stamped on Session 1) keeps 2.5 kg.
    const wpZeroSlot = { id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 0, inc: 2.5 }
    const rFirstWp = rig(wpZeroSlot, { routine: { prog: 'rpt' }, bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }] })
    expect(rFirstWp.open().target.rpt).toBeDefined()
    rFirstWp.train((s, k) => ({ w: k === 0 ? 2.5 : 0, r: k === 0 ? 4 : 6, rpe: 10 }))
    expect(rFirstWp.open().plan).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 2.5, reps: 6 })
  })

  it('treats rpt as SETS_FREE for planChanged and stallCount, while rep-range edits still reset both', () => {
    const base = { id: '0025', sets: 3, reps: 10, repsMin: 6, weight: 80, inc: 2.5, prog: 'rpt' }
    // Changing set count alone is not a plan change under rpt, while rep-range edits are.
    expect(planChanged({ sets: 3, reps: 10, repsMin: 6 }, { ...base, sets: 4 }, 'rpt')).toBe(false)
    expect(planChanged({ sets: 3, reps: 10, repsMin: 6 }, { ...base, reps: 12 }, 'rpt')).toBe(true)
    expect(planChanged({ sets: 3, reps: 10, repsMin: 6 }, { ...base, repsMin: 8 }, 'rpt')).toBe(true)

    // Set-count edit preserves nextPrescription progression (does not reset to "Plan changed").
    const rSets = rig(base)
    rSets.train(() => ({ w: 80, r: 8, rpe: 8 }))
    const fourSets = { ...base, sets: 4 }
    const afterSetEdit = nextPrescription(rSets.st, fourSets, { ...rSets.routine, ex: [fourSets] })
    expect(afterSetEdit).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 80, reps: 9 })
    expect(afterSetEdit.why[0]).not.toMatch(/Plan changed/)

    // Rep-range edit triggers "Plan changed".
    const newRange = { ...base, repsMin: 8, reps: 12 }
    const afterRangeEdit = nextPrescription(rSets.st, newRange, { ...rSets.routine, ex: [newRange] })
    expect(afterRangeEdit.why[0]).toMatch(/Plan changed/)

    // stallCount carries misses across a set-count change (3 sets -> 4 sets -> 4 sets = 3 stalls -> deload),
    // while a rep-range change between misses breaks the stall streak.
    const rStall = rig(base)
    rStall.train(() => ({ w: 80, r: 5, rpe: 10 })) // miss 1 at 3 sets
    rStall.routine.ex[0] = { ...base, sets: 4 }
    rStall.train(() => ({ w: 80, r: 5, rpe: 10 })) // miss 2 at 4 sets
    const sessionsAcrossSetEdit = sessionsFor(rStall.st, base.id, rStall.routine.ex[0], rStall.routine.id)
    expect(stallCount(sessionsAcrossSetEdit, 'rpt', rStall.routine.ex[0])).toBe(2)
    rStall.train(() => ({ w: 80, r: 5, rpe: 10 })) // miss 3 at 4 sets -> triggers deload
    expect(nextPrescription(rStall.st, rStall.routine.ex[0], rStall.routine).kind).toBe('deload')

    const rRangeBreak = rig(base)
    rRangeBreak.train(() => ({ w: 80, r: 5, rpe: 10 })) // miss 1 at 6-10
    rRangeBreak.routine.ex[0] = { ...base, repsMin: 8, reps: 12 }
    rRangeBreak.train(() => ({ w: 80, r: 6, rpe: 10 })) // miss 2 at 8-12 (different rep range)
    const sessionsAcrossRangeEdit = sessionsFor(rRangeBreak.st, base.id, rRangeBreak.routine.ex[0], rRangeBreak.routine.id)
    expect(stallCount(sessionsAcrossRangeEdit, 'rpt', rRangeBreak.routine.ex[0])).toBe(1)

    // zeroBelt 0 kg weighted calisthenics under rpt also stays SETS_FREE (does not reset on set-count edit).
    const wpSlot = { id: WEIGHTED_PULLUP, sets: 3, reps: 10, repsMin: 6, weight: 10, inc: 2.5, prog: 'rpt' }
    const rZero = rig(wpSlot, { bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }] })
    rZero.train(() => ({ w: 0, r: 8, rpe: 8 }))
    const wpFour = { ...wpSlot, sets: 4 }
    const nextZero = nextPrescription(rZero.st, wpFour, { ...rZero.routine, ex: [wpFour] })
    expect(nextZero).toMatchObject({ policy: 'rpt', kind: 'hold', weight: 0, reps: 9 })
    expect(nextZero.why[0]).not.toMatch(/Plan changed/)
  })

  it('does not hijack upstream TM or % back-off rowWeights sessions into rpt in readSession', () => {
    // Upstream 5/3/1 (tm + rowWeights): all rows must be checked, not Set 1 only
    const tmEntry = {
      id: BENCH,
      target: { sets: 3, reps: 5, prog: 'wendler', tm: 100, tmU: 'kg', wk: 0, rowWeights: [65, 75, 85] },
      sets: [
        { w: 65, r: 5, done: true },
        { w: 75, r: 5, done: true },
        { w: 85, r: 3, done: true }, // missed set 3 -> ok must be false!
      ],
    }
    const tmRead = readSession(tmEntry, tmEntry.target)
    expect(tmRead.ok).toBe(false)

    // Upstream accumulation (tm + rowWeights): set 2 lighter than planned -> ok must be false
    const accEntry = {
      id: BENCH,
      target: { sets: 3, reps: 8, prog: 'accumulation', tm: 100, tmU: 'kg', ph: 'acc', rowWeights: [65, 65, 65] },
      sets: [
        { w: 65, r: 8, done: true },
        { w: 50, r: 8, done: true },
        { w: 65, r: 8, done: true },
      ],
    }
    expect(readSession(accEntry, accEntry.target).ok).toBe(false)

    // Upstream % back-off (backoffPct + rowWeights): grades with pct rule, not rpt
    const pctEntry = {
      id: BENCH,
      target: { sets: 3, reps: 5, backoff: true, backoffPct: 85, rowWeights: [100, 85, 85], rowReps: [5, 8, 8] },
      sets: [
        { w: 100, r: 5, done: true },
        { w: 85, r: 8, done: true },
        { w: 85, r: 8, done: true },
      ],
    }
    const pctRead = readSession(pctEntry, pctEntry.target)
    expect(pctRead.ok).toBe(true)
    expect(pctRead.goal).toBe(5)

    // Legacy rowWeights-only rpt (no tm, no backoffPct, no non-rpt prog) STILL grades as rpt
    const legacyRpt = {
      id: BENCH,
      target: { sets: 3, reps: 10, repsMin: 6, weight: 80, rowWeights: [80, 72.5, 72.5] },
      sets: [
        { w: 80, r: 7, done: true }, // Set 1 hits repsMin (6) -> ok: true
        { w: 70, r: 4, done: true },
        { w: 65, r: 3, done: true },
      ],
    }
    expect(readSession(legacyRpt, legacyRpt.target).ok).toBe(true)

    // target.rpt always takes priority even if rowWeights were present
    const stampedRpt = {
      id: BENCH,
      target: { sets: 3, reps: 10, repsMin: 6, weight: 80, rpt: { rirs: [2, 1, 0], repsMin: 6, reps: 10 } },
      sets: [
        { w: 80, r: 6, done: true },
        { w: 70, r: 3, done: true },
        { w: 65, r: 2, done: true },
      ],
    }
    expect(readSession(stampedRpt, stampedRpt.target).ok).toBe(true)
  })
})
