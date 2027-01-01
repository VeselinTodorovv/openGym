import { describe, expect, it } from 'vitest'
import {
  BLOCK_1_DEFAULTS,
  blocksOf,
  addBlock,
  updateBlock,
  closeBlock,
  reopenBlock,
  deleteBlock,
  upsertTarget,
  removeTarget,
  blockLifecycle,
  elapsedDaysOf,
  elapsedFraction,
  evalTarget,
  evalBlock,
  evalBlockBwPace,
  evalBlockRecap,
  buildRolloverDraft,
  activeOrUpcomingBlock,
  workoutBlockHits,
  workoutBlockUnratedExclusions,
  recentTopSetRpes,
  baselineOverrideE1rm,
  normBlock,
  normTarget,
  normBwRate,
  normBaselineOverride,
  MAX_BLOCK_WEIGHT,
  BW_PACE_MAX_ABS,
} from './blocks.js'
import { estimate1RM } from './onerm.ts'
import { storedWeight, shownWeight } from './ex-unit.js'
import { convertStateUnit } from './units.js'
import { exportBackupZip, readBackupFile } from './backup-media.js'

const BENCH = '0025'
const SQUAT = '0043'
const PULLUP = '0841' // weighted pull-up in RPT_CALISTHENICS_IDS
const DB_ROW = '0293'

const mkState = (extra = {}) => ({
  unit: 'kg',
  workouts: [],
  routines: [],
  bodyweight: [],
  customEx: [],
  exUnit: {},
  exGym: {},
  dbLoad: {},
  ...extra,
})

const mkBlock1 = (targets = [], extra = {}) => ({
  id: 'b1',
  ...BLOCK_1_DEFAULTS,
  targets,
  ...extra,
})

const mkTarget = (extra = {}) => ({
  id: 't1',
  exId: BENCH,
  targetW: 100,
  targetReps: 5,
  maxRpe: 9,
  ...extra,
})

const mkWorkout = (id, d, exId, sets, extra = {}) => ({
  id,
  d,
  start: Date.parse(`${d}T12:00:00Z`),
  end: Date.parse(`${d}T13:00:00Z`),
  entries: [{ id: exId, target: { mode: 'reps', ...(extra.target || {}) }, sets, ...(extra.entry || {}) }],
  ...(extra.workout || {}),
})

const memoryMedia = () => {
  const m = new Map()
  return { get: async h => m.get(h) || null, put: async (h, r) => { m.set(h, r) } }
}

describe('Block 1 dates, lifecycle, and elapsed fraction (2027-01-04 to 2027-03-28)', () => {
  const b = mkBlock1([mkTarget()])

  it('tracks upcoming, active, ended, and closed lifecycles accurately', () => {
    expect(blockLifecycle(b, '2027-01-03')).toBe('upcoming')
    expect(elapsedFraction(b, '2027-01-03')).toBe(0)
    expect(elapsedDaysOf(b, '2027-01-03')).toBe(0)

    expect(blockLifecycle(b, '2027-01-04')).toBe('active')
    expect(elapsedFraction(b, '2027-01-04')).toBeCloseTo(1 / 84, 6)

    // End of week 6: 42 inclusive days out of 84
    expect(elapsedFraction(b, '2027-02-14')).toBeCloseTo(42 / 84, 6)
    expect(elapsedFraction(b, '2027-03-28')).toBe(1)

    expect(blockLifecycle(b, '2027-03-29')).toBe('ended')
    expect(elapsedFraction(b, '2027-04-15')).toBe(1)

    const closed = { ...b, closedAt: '2027-02-20' }
    expect(blockLifecycle(closed, '2027-02-25')).toBe('closed')
  })

  it('freezes evaluation after endDate or early closedAt', () => {
    const S = mkState({
      workouts: [
        mkWorkout('w1', '2027-01-10', BENCH, [{ w: 90, r: 5, rpe: 8, done: true }]),
        mkWorkout('w2', '2027-02-21', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w3', '2027-03-29', BENCH, [{ w: 110, r: 5, rpe: 8, done: true }]),
      ],
    })
    const closed = mkBlock1([mkTarget()], { closedAt: '2027-02-20' })
    const rClosed = evalTarget(S, closed, closed.targets[0], '2027-03-30')
    expect(rClosed.hit).toBeNull()
    expect(rClosed.sessionsCount).toBe(1)

    const ended = mkBlock1([mkTarget()])
    const rEnded = evalTarget(S, ended, ended.targets[0], '2027-04-10')
    expect(rEnded.hit.workoutId).toBe('w2')
    expect(rEnded.sessionsCount).toBe(2) // w3 on 2027-03-29 excluded
  })

  it('picks active block (earliest startDate), else nearest upcoming, else null', () => {
    const S = mkState({
      forkBlocks: [
        mkBlock1([], { id: 'up2', startDate: '2027-04-10', endDate: '2027-06-01' }),
        mkBlock1([], { id: 'up1', startDate: '2027-01-10', endDate: '2027-03-01' }),
      ],
    })
    expect(activeOrUpcomingBlock(S, '2027-01-01')?.id).toBe('up1')
    expect(activeOrUpcomingBlock(S, '2027-01-15')?.id).toBe('up1')
    expect(activeOrUpcomingBlock(S, '2027-07-01')).toBeNull()
  })
})

describe('baseline resolution and override', () => {
  it('uses best Set 1 e1RM in [startDate-30d, startDate-1d] and ignores 31 days before', () => {
    const S = mkState({
      workouts: [
        // 31 days before 2027-01-04 = 2026-12-04 (must be ignored)
        mkWorkout('old', '2026-12-04', BENCH, [{ w: 120, r: 5, rpe: 9, done: true }]),
        // 30 days before = 2026-12-05 (included)
        mkWorkout('pre1', '2026-12-05', BENCH, [{ w: 90, r: 5, rpe: 8, done: true }]),
        mkWorkout('pre2', '2026-12-20', BENCH, [{ w: 95, r: 5, rpe: 8, done: true }]),
        mkWorkout('in1', '2027-01-06', BENCH, [{ w: 92.5, r: 5, rpe: 8, done: true }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([mkTarget()]), mkTarget(), '2027-01-10')
    expect(res.baseline.source).toBe('pre-block')
    expect(res.baseline.d).toBe('2026-12-20')
    expect(res.baseline.e1rm).toBe(estimate1RM(95, 5, 'weighted', 2))
  })

  it('falls back to first qualifying in-block session when pre-block window is empty', () => {
    const S = mkState({
      workouts: [
        mkWorkout('in1', '2027-01-06', BENCH, [{ w: 85, r: 5, rpe: 8, done: true }]),
        mkWorkout('in2', '2027-01-13', BENCH, [{ w: 90, r: 5, rpe: 8, done: true }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([mkTarget()]), mkTarget(), '2027-01-15')
    expect(res.baseline.source).toBe('first-session')
    expect(res.baseline.d).toBe('2027-01-06')
    expect(res.baseline.e1rm).toBe(estimate1RM(85, 5, 'weighted', 2))
  })

  it('computes baselineOverride e1RM from { w, r, rpe } using onerm.ts', () => {
    const S = mkState({
      workouts: [
        mkWorkout('pre1', '2026-12-20', BENCH, [{ w: 80, r: 5, rpe: 8, done: true }]),
        mkWorkout('in1', '2027-01-10', BENCH, [{ w: 95, r: 5, rpe: 9, done: true }]),
      ],
    })
    const ov = { w: 90, r: 5, rpe: 8 }
    const res = evalTarget(S, mkBlock1([mkTarget({ baselineOverride: ov })]), mkTarget({ baselineOverride: ov }), '2027-01-15')
    expect(res.baseline.source).toBe('override')
    expect(res.baseline.d).toBeNull()
    expect(res.baseline.e1rm).toBe(estimate1RM(90, 5, 'weighted', 2))
    expect(baselineOverrideE1rm(S, BENCH, ov)).toBe(estimate1RM(90, 5, 'weighted', 2))
  })
})

describe('Top-set selection, exclusions, and rest-pause reps', () => {
  it('picks the first work set at the session heaviest weight, ignoring ties and lighter back-offs', () => {
    const S = mkState({
      workouts: [
        mkWorkout('w1', '2027-01-06', BENCH, [
          { w: 60, r: 8, done: true, phase: 'warmup' },
          { w: 95, r: 5, rpe: 9, done: true },  // first work set at heaviest weight (95)
          { w: 95, r: 7, rpe: 8, done: true },  // second set at same weight (ignored)
          { w: 85, r: 12, rpe: 8, done: true }, // lighter back-off with higher e1RM (ignored)
        ]),
      ],
    })
    const res = evalTarget(S, mkBlock1([mkTarget()]), mkTarget(), '2027-01-10')
    expect(res.hit).toBeNull()
    expect(res.bestBlockE1rm).toBe(estimate1RM(95, 5, 'weighted', 1))
  })

  it('handles the 9494 pattern: unrated lighter ramp-up (40 x 8) before top set (80 x 6 @ RPE 9)', () => {
    const t = mkTarget({ exId: '9494', targetW: 90, targetReps: 6, maxRpe: 9 })
    const S = mkState({
      workouts: [
        mkWorkout('pre9494', '2026-12-18', '9494', [
          { w: 40, r: 8, done: true },          // unrated unmarked warm-up / ramp-up
          { w: 80, r: 6, rpe: 9, done: true },  // actual heaviest top set
        ]),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-04')
    expect(res.baseline.source).toBe('pre-block')
    expect(res.baseline.d).toBe('2026-12-18')
    expect(res.baseline.set.w).toBe(80)
    expect(res.baseline.set.r).toBe(6)
    expect(res.baseline.set.rir).toBe(1)
    expect(res.baseline.e1rm).toBe(estimate1RM(80, 6, 'weighted', 1))
  })

  it('does not fall back to a lighter rated back-off when the heaviest work set is unrated', () => {
    const t = mkTarget({ targetW: 100, targetReps: 5, maxRpe: 9 })
    const S = mkState({
      workouts: [
        mkWorkout('w1', '2027-01-06', BENCH, [
          { w: 100, r: 5, done: true },         // heaviest work set, unrated
          { w: 80, r: 8, rpe: 8, done: true },  // lighter rated back-off (must not substitute)
        ]),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-10')
    expect(res.sessionsCount).toBe(0)
    expect(res.status).toBe('no_data')
  })

  it('excludes deload / no-progression sessions via entry.noProg and w.excludeFromProgression', () => {
    const S = mkState({
      workouts: [
        mkWorkout('pre', '2026-12-20', BENCH, [{ w: 80, r: 5, rpe: 8, done: true }]),
        mkWorkout('deload1', '2027-01-10', BENCH, [{ w: 105, r: 5, rpe: 8, done: true }], { entry: { noProg: true } }),
        mkWorkout('deload2', '2027-01-17', BENCH, [{ w: 110, r: 5, rpe: 8, done: true }], { workout: { excludeFromProgression: true } }),
        mkWorkout('real', '2027-01-24', BENCH, [{ w: 85, r: 5, rpe: 8, done: true }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([mkTarget()]), mkTarget(), '2027-01-25')
    expect(res.sessionsCount).toBe(1)
    expect(res.hit).toBeNull()
    expect(res.bestBlockE1rm).toBe(estimate1RM(85, 5, 'weighted', 2))
  })

  it('uses oneRmRepsOf for rest-pause Set 1 so bursts do not inflate reps or trigger Hit', () => {
    const S = mkState({
      workouts: [
        mkWorkout('w1', '2027-01-10', BENCH, [
          {
            w: 100,
            r: 8, // 4 activation + 2 + 2 bursts
            type: 'restpause',
            act: true,
            clusters: [{ r: 2, restSec: 15 }, { r: 2, restSec: 15 }],
            rpe: 9,
            done: true,
          },
        ]),
      ],
    })
    const res = evalTarget(S, mkBlock1([mkTarget({ targetReps: 5 })]), mkTarget({ targetReps: 5 }), '2027-01-12')
    expect(res.hit).toBeNull()
    expect(res.bestBlockE1rm).toBe(estimate1RM(100, 4, 'weighted', 1))
  })
})

describe('tolerance, Hit, Ready, Behind pace gate, and status priority', () => {
  it('applies 0.05 weight tolerance on Hit', () => {
    const t = mkTarget({ targetW: 100, targetReps: 5, maxRpe: 9 })
    const sPass = mkState({ workouts: [mkWorkout('w1', '2027-01-10', BENCH, [{ w: 99.95, r: 5, rpe: 9, done: true }])] })
    const sFail = mkState({ workouts: [mkWorkout('w1', '2027-01-10', BENCH, [{ w: 99.94, r: 5, rpe: 9, done: true }])] })
    expect(evalTarget(sPass, mkBlock1([t]), t, '2027-01-12').status).toBe('hit')
    expect(evalTarget(sFail, mkBlock1([t]), t, '2027-01-12').hit).toBeNull()
  })

  it('reports Ready when bestBlockE1rm >= targetE1rm before a Hit', () => {
    const t = mkTarget({ targetW: 100, targetReps: 5, maxRpe: 9 }) // eff reps = 6
    const S = mkState({
      workouts: [
        mkWorkout('w1', '2027-01-10', BENCH, [{ w: 95, r: 8, rpe: 8, done: true }]), // higher e1RM, lower w
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-12')
    expect(res.hit).toBeNull()
    expect(res.bestBlockE1rm).toBeGreaterThanOrEqual(res.targetE1rm)
    expect(res.status).toBe('ready')
  })

  it('gates Behind to elapsedDays >= 28 and >= 3 qualifying in-block sessions', () => {
    const t = mkTarget({ targetW: 120, targetReps: 5, maxRpe: 9 })
    const S2 = mkState({
      workouts: [
        mkWorkout('pre', '2026-12-20', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w1', '2027-01-20', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w2', '2027-02-02', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
      ],
    })
    // 29 days elapsed, only 2 sessions -> On pace
    expect(evalTarget(S2, mkBlock1([t]), t, '2027-02-02').status).toBe('on_pace')

    const S3 = mkState({
      workouts: [
        mkWorkout('pre', '2026-12-20', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w1', '2027-01-10', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w2', '2027-01-20', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w3', '2027-01-31', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
      ],
    })
    // 27 days elapsed (< 28), 3 sessions -> On pace
    expect(evalTarget(S3, mkBlock1([t]), t, '2027-01-31').status).toBe('on_pace')

    // 28 days elapsed (2027-02-01), 3 sessions, progress=0, elapsed=29/84 (~0.345) > 0.10 -> Behind
    expect(evalTarget(S3, mkBlock1([t]), t, '2027-02-01').status).toBe('behind')
  })

  it('stays On pace when elapsed - progress <= 0.10 after 28+ days', () => {
    const t = mkTarget({ targetW: 110, targetReps: 5, maxRpe: 9 })
    const startE = estimate1RM(90, 5, 'weighted', 1)
    const targetE = estimate1RM(110, 5, 'weighted', 1)
    const S = mkState({
      workouts: [
        mkWorkout('pre', '2026-12-20', BENCH, [{ w: 90, r: 5, rpe: 9, done: true }]),
        mkWorkout('w1', '2027-01-15', BENCH, [{ w: 95, r: 5, rpe: 9, done: true }]),
        mkWorkout('w2', '2027-01-25', BENCH, [{ w: 97.5, r: 5, rpe: 9, done: true }]),
        mkWorkout('w3', '2027-02-01', BENCH, [{ w: 97.5, r: 5, rpe: 9, done: true }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-02-01')
    const progress = (estimate1RM(97.5, 5, 'weighted', 1) - startE) / (targetE - startE)
    expect(res.elapsed - progress).toBeLessThanOrEqual(0.10)
    expect(res.status).toBe('on_pace')
  })

  it('returns no_data when 0 qualifying in-block sessions exist', () => {
    const S = mkState({
      workouts: [mkWorkout('pre', '2026-12-20', BENCH, [{ w: 90, r: 5, rpe: 8, done: true }])],
    })
    expect(evalTarget(S, mkBlock1([mkTarget()]), mkTarget(), '2027-01-10').status).toBe('no_data')
  })
})

describe('unrated sets vs maxRpe', () => {
  it('excludes unrated Set 1 when maxRpe < 10 (no hit, no e1RM, no exposure)', () => {
    const t = mkTarget({ targetW: 100, targetReps: 5, maxRpe: 9 })
    const S = mkState({
      workouts: [
        mkWorkout('u1', '2027-01-10', BENCH, [{ w: 100, r: 5, done: true }]), // unrated
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-12')
    expect(res.sessionsCount).toBe(0)
    expect(res.hit).toBeNull()
    expect(res.bestBlockE1rm).toBeNull()
    expect(res.status).toBe('no_data')
  })

  it('treats failure: true without explicit rating as RIR 0 (RPE 10)', () => {
    const t = mkTarget({ targetW: 100, targetReps: 5, maxRpe: 9 })
    const S = mkState({
      workouts: [
        mkWorkout('f1', '2027-01-10', BENCH, [{ w: 100, r: 5, failure: true, done: true }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-12')
    expect(res.sessionsCount).toBe(1)
    expect(res.hit).toBeNull() // RPE 10 > maxRpe 9
    expect(res.bestBlockE1rm).toBe(estimate1RM(100, 5, 'weighted', 0))
  })

  it('allows unrated sets when maxRpe is 10 or null', () => {
    const S = mkState({
      workouts: [mkWorkout('u1', '2027-01-10', BENCH, [{ w: 100, r: 5, done: true }])],
    })
    expect(evalTarget(S, mkBlock1([mkTarget({ maxRpe: 10 })]), mkTarget({ maxRpe: 10 }), '2027-01-12').status).toBe('hit')
    expect(evalTarget(S, mkBlock1([mkTarget({ maxRpe: null })]), mkTarget({ maxRpe: null }), '2027-01-12').status).toBe('hit')
  })
})

describe('ex-unit lb-pinned lift on kg profile and convertStateUnit', () => {
  it('evaluates tolerance and e1RM in the lift pinned unit (224.9 lb fails 225 lb target)', () => {
    const S0 = mkState({
      unit: 'kg',
      exUnit: { [BENCH]: { unit: 'lb', _ts: 1 } },
    })
    const targetW = storedWeight(S0, BENCH, 225)
    const t = mkTarget({ targetW, targetReps: 5, maxRpe: 9 })
    const sMiss = mkState({
      ...S0,
      workouts: [mkWorkout('w1', '2027-01-10', BENCH, [{ w: storedWeight(S0, BENCH, 224.9), r: 5, rpe: 9, done: true }])],
    })
    const rMiss = evalTarget(sMiss, mkBlock1([t]), t, '2027-01-12')
    expect(rMiss.unit).toBe('lb')
    expect(rMiss.targetW).toBe(225)
    expect(rMiss.hit).toBeNull() // 0.1 lb shy fails even though 0.045 kg < 0.05

    const sHit = mkState({
      ...S0,
      workouts: [mkWorkout('w1', '2027-01-10', BENCH, [{ w: storedWeight(S0, BENCH, 225), r: 5, rpe: 9, done: true }])],
    })
    expect(evalTarget(sHit, mkBlock1([t]), t, '2027-01-12').status).toBe('hit')
  })

  it('converts targetW and baselineOverride.w in convertStateUnit (kg <-> lb)', () => {
    const S0 = mkState({
      unit: 'kg',
      exUnit: { [BENCH]: { unit: 'lb', _ts: 1 } },
      forkBlocks: [
        mkBlock1([
          mkTarget({
            id: 'tb',
            exId: BENCH,
            targetW: 0, // filled below
            baselineOverride: { w: 0, r: 5, rpe: 8 },
          }),
          mkTarget({
            id: 'ts',
            exId: SQUAT,
            targetW: 100,
            baselineOverride: { w: 80, r: 5, rpe: 8 },
          }),
        ]),
      ],
    })
    S0.forkBlocks[0].targets[0].targetW = storedWeight(S0, BENCH, 225)
    S0.forkBlocks[0].targets[0].baselineOverride.w = storedWeight(S0, BENCH, 200)

    const converted = convertStateUnit(S0, 'lb')
    expect(converted.unit).toBe('lb')
    expect(shownWeight(converted, BENCH, converted.forkBlocks[0].targets[0].targetW)).toBe(225)
    expect(shownWeight(converted, BENCH, converted.forkBlocks[0].targets[0].baselineOverride.w)).toBe(200)
    expect(converted.forkBlocks[0].targets[1].targetW).toBe(220.5)
    expect(converted.forkBlocks[0].targets[1].baselineOverride.w).toBe(176.5)
  })
})

describe('per-side plate-loaded lift (stored total)', () => {
  it('matches total stored weight on loadKind pairs barbell lift', () => {
    // 20 kg bar + 40 kg per side = 100 kg stored total
    const S = mkState({
      loadKind: { [SQUAT]: { kind: 'pairs', _ts: 1 } },
      barWeights: { [SQUAT]: 20 },
      workouts: [
        mkWorkout('w1', '2027-01-10', SQUAT, [{ w: 100, r: 5, rpe: 8, done: true }]),
      ],
    })
    const t = mkTarget({ exId: SQUAT, targetW: 100, targetReps: 5, maxRpe: 9 })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-12')
    expect(res.status).toBe('hit')
    expect(res.hit.w).toBe(100)
  })
})

describe('per-side (isSideSet) targets', () => {
  const t = mkTarget({ exId: DB_ROW, targetW: 30, targetReps: 10, maxRpe: 9 })

  it('strong left / weak right: uses weaker limb e1RM and requires both limbs to hit', () => {
    const S = mkState({
      workouts: [
        mkWorkout('w1', '2027-01-10', DB_ROW, [{
          w: 30, r: 18, done: true,
          sides: {
            L: { w: 30, r: 10, rpe: 8, done: true },
            R: { w: 27.5, r: 8, rpe: 9, done: true },
          },
        }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-12')
    expect(res.hit).toBeNull()
    expect(res.bestBlockE1rm).toBe(estimate1RM(27.5, 8, 'weighted', 1))

    // Both limbs now meet target
    const S2 = mkState({
      workouts: [
        ...S.workouts,
        mkWorkout('w2', '2027-01-17', DB_ROW, [{
          w: 30, r: 20, done: true,
          sides: {
            L: { w: 30, r: 10, rpe: 8, done: true },
            R: { w: 30, r: 10, rpe: 9, done: true },
          },
        }]),
      ],
    })
    const res2 = evalTarget(S2, mkBlock1([t]), t, '2027-01-18')
    expect(res2.status).toBe('hit')
    expect(res2.hit.workoutId).toBe('w2')
  })

  it('mid-block switch from bilateral to unilateral evaluates each entry by its logged shape', () => {
    const S = mkState({
      workouts: [
        mkWorkout('pre', '2026-12-20', DB_ROW, [{ w: 25, r: 10, rpe: 8, done: true }]), // bilateral
        mkWorkout('w1', '2027-01-10', DB_ROW, [{ w: 27.5, r: 10, rpe: 8, done: true }]), // bilateral
        mkWorkout('w2', '2027-01-17', DB_ROW, [{
          w: 30, r: 20, done: true,
          sides: {
            L: { w: 30, r: 10, rpe: 8, done: true },
            R: { w: 25, r: 10, rpe: 9, done: true },
          },
        }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-18')
    expect(res.baseline.source).toBe('pre-block')
    expect(res.baseline.e1rm).toBe(estimate1RM(25, 10, 'weighted', 2))
    expect(res.sessionsCount).toBe(2)
    expect(res.hit).toBeNull()
    expect(res.bestBlockE1rm).toBe(estimate1RM(27.5, 10, 'weighted', 2))
  })

  it('disqualifies unilateral set when one limb is unrated (maxRpe < 10) or unchecked', () => {
    const S = mkState({
      workouts: [
        mkWorkout('unrated', '2027-01-10', DB_ROW, [{
          w: 30, r: 20, done: true,
          sides: {
            L: { w: 30, r: 10, rpe: 8, done: true },
            R: { w: 30, r: 10, done: true }, // unrated limb
          },
        }]),
        mkWorkout('unchecked', '2027-01-17', DB_ROW, [{
          w: 30, r: 10, done: false,
          sides: {
            L: { w: 30, r: 10, rpe: 8, done: true },
            R: { w: 30, r: 10, rpe: 8, done: false }, // unchecked limb
          },
        }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-18')
    expect(res.sessionsCount).toBe(0)
    expect(res.status).toBe('no_data')
  })
})

describe('sawtooth immunity, true stall + data-only hint, and low exposure guard', () => {
  it('does not stall on sawtooth pattern when fresh routine keeps progressing', () => {
    const t = mkTarget({ targetW: 130, targetReps: 5, maxRpe: 9 })
    const S = mkState({
      workouts: [
        mkWorkout('pre', '2026-12-29', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('m1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('t1', '2027-01-07', BENCH, [{ w: 90, r: 5, rpe: 9, done: true }]),
        mkWorkout('m2', '2027-01-11', BENCH, [{ w: 101, r: 5, rpe: 9, done: true }]),
        mkWorkout('t2', '2027-01-14', BENCH, [{ w: 91, r: 5, rpe: 9, done: true }]),
        mkWorkout('m3', '2027-01-18', BENCH, [{ w: 102, r: 5, rpe: 9, done: true }]),
        mkWorkout('t3', '2027-01-21', BENCH, [{ w: 92, r: 5, rpe: 9, done: true }]),
        mkWorkout('m4', '2027-01-25', BENCH, [{ w: 103, r: 5, rpe: 9, done: true }]),
        mkWorkout('t4', '2027-01-28', BENCH, [{ w: 93, r: 5, rpe: 9, done: true }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-28')
    expect(res.bestBlockE1rm).toBe(estimate1RM(103, 5, 'weighted', 1))
    expect(res.status).not.toBe('stalled')
    expect(res.stallHint).toBeNull()
  })

  it('flags Stalled on a true flatline sawtooth and includes data-only stallHint', () => {
    const t = mkTarget({ targetW: 130, targetReps: 5, maxRpe: 9 })
    const S = mkState({
      bodyweight: [
        { d: '2027-01-04', w: 81.4, t: 1 },
        { d: '2027-01-28', w: 80.2, t: 2 },
      ],
      workouts: [
        mkWorkout('pre', '2026-12-29', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('m1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 8.5, done: true }]),
        mkWorkout('t1', '2027-01-07', BENCH, [{ w: 90, r: 5, rpe: 9, done: true }]),
        mkWorkout('m2', '2027-01-11', BENCH, [{ w: 100.5, r: 5, rpe: 9, done: true }]),
        mkWorkout('t2', '2027-01-14', BENCH, [{ w: 91, r: 5, rpe: 8.5, done: true }]),
        mkWorkout('m3', '2027-01-18', BENCH, [{ w: 101, r: 5, rpe: 9, done: true }]),
        mkWorkout('t3', '2027-01-21', BENCH, [{ w: 92, r: 5, rpe: 9, done: true }]),
        mkWorkout('m4', '2027-01-25', BENCH, [{ w: 101, r: 5, rpe: 8.5, done: true }]),
        mkWorkout('t4', '2027-01-28', BENCH, [{ w: 92, r: 5, rpe: 9, done: true }]),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-28')
    expect(res.status).toBe('stalled')
    expect(res.stallHint).toBeTruthy()
    expect(res.stallHint.avgRpe).toBeGreaterThan(8)
    expect(res.stallHint.bw).toEqual({ from: 81.4, to: 80.2, delta: -1.2, unit: 'kg' })
    expect(res.stallHint.refE1rm).toBe(estimate1RM(100, 5, 'weighted', 1.5))
    expect(res.stallHint.winBest).toBe(estimate1RM(101, 5, 'weighted', 1.5))
    expect(res.stallHint.e1rmDeltaPct).toBe(
      Math.round(((res.stallHint.winBest - res.stallHint.refE1rm) / res.stallHint.refE1rm) * 1000) / 10
    )
    expect(res.stallHint.e1rmDeltaPct).toBeGreaterThan(0)
    expect(res.stallHint.e1rmDeltaPct).toBeLessThan(2)
  })

  it('reports stallHint.e1rmDeltaPct for positive (<2%), flat (0 without -0), and negative stall windows', () => {
    const t = mkTarget({ targetW: 130, targetReps: 5, maxRpe: 9 })
    const run = (w4, wPrev = 100) => {
      const S = mkState({
        workouts: [
          mkWorkout('pre', '2026-12-29', BENCH, [{ w: wPrev, r: 5, rpe: 9, done: true }]),
          mkWorkout('m1', '2027-01-04', BENCH, [{ w: wPrev, r: 5, rpe: 9, done: true }]),
          mkWorkout('m2', '2027-01-11', BENCH, [{ w: wPrev, r: 5, rpe: 9, done: true }]),
          mkWorkout('m3', '2027-01-18', BENCH, [{ w: wPrev, r: 5, rpe: 9, done: true }]),
          mkWorkout('m4', '2027-01-25', BENCH, [{ w: w4, r: 5, rpe: 9, done: true }]),
        ],
      })
      return evalTarget(S, mkBlock1([t]), t, '2027-01-25')
    }

    const pos = run(101.1)
    expect(pos.status).toBe('stalled')
    expect(pos.stallHint.sessionCount).toBe(4)
    expect(pos.stallHint.e1rmDeltaPct).toBe(1.1)

    const flat = run(100)
    expect(flat.status).toBe('stalled')
    expect(Object.is(flat.stallHint.e1rmDeltaPct, 0)).toBe(true)

    const negState = mkState({
      workouts: [
        mkWorkout('m1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('m2', '2027-01-11', BENCH, [{ w: 98, r: 5, rpe: 9, done: true }]),
        mkWorkout('m3', '2027-01-18', BENCH, [{ w: 98, r: 5, rpe: 9, done: true }]),
        mkWorkout('m4', '2027-01-25', BENCH, [{ w: 98, r: 5, rpe: 9, done: true }]),
        mkWorkout('m5', '2027-02-01', BENCH, [{ w: 98, r: 5, rpe: 9, done: true }]),
      ],
    })
    const neg = evalTarget(negState, mkBlock1([t]), t, '2027-02-01')
    expect(neg.status).toBe('stalled')
    expect(neg.stallHint.sessionCount).toBe(4)
    expect(neg.stallHint.e1rmDeltaPct).toBe(-1.9)

    // +1.96% single-rep stall (250.0 -> 254.9 kg @ RPE 10, RIR 0): never rounds up to 2.0
    const t196 = mkTarget({ targetW: 280, targetReps: 1, maxRpe: 10 })
    const s196 = mkState({
      workouts: [
        mkWorkout('pre', '2026-12-29', BENCH, [{ w: 250, r: 1, rpe: 10, done: true }]),
        mkWorkout('m1', '2027-01-04', BENCH, [{ w: 250, r: 1, rpe: 10, done: true }]),
        mkWorkout('m2', '2027-01-11', BENCH, [{ w: 250, r: 1, rpe: 10, done: true }]),
        mkWorkout('m3', '2027-01-18', BENCH, [{ w: 250, r: 1, rpe: 10, done: true }]),
        mkWorkout('m4', '2027-01-25', BENCH, [{ w: 254.9, r: 1, rpe: 10, done: true }]),
      ],
    })
    const res196 = evalTarget(s196, mkBlock1([t196]), t196, '2027-01-25')
    expect(res196.status).toBe('stalled')
    expect(res196.stallHint.refE1rm).toBe(250)
    expect(res196.stallHint.winBest).toBe(254.9)
    expect(res196.stallHint.sessionCount).toBe(4)
    expect(res196.stallHint.e1rmDeltaPct).toBe(1.9)
  })

  it('suppresses Stalled when Low exposure applies (< 2 sessions in last 21 days)', () => {
    const t = mkTarget({ targetW: 130, targetReps: 5, maxRpe: 9 })
    const S = mkState({
      workouts: [
        mkWorkout('pre', '2026-12-29', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('m1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('m2', '2027-01-11', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('m3', '2027-01-18', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('m4', '2027-01-25', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
      ],
    })
    // As of 2027-02-15 (21 days after 2027-01-25): only m4 in last 21 days
    const res = evalTarget(S, mkBlock1([t]), t, '2027-02-15')
    expect(res.recent21Count).toBe(1)
    expect(res.status).toBe('low_exposure')
  })
})

describe('system-mass calisthenics and gymId filtering', () => {
  it('computes system-mass e1RM for weighted pull-up at 0 kg belt', () => {
    const S = mkState({
      bodyweight: [{ d: '2027-01-04', w: 80, t: 1 }],
      workouts: [
        mkWorkout('w1', '2027-01-10', PULLUP, [{ w: 0, r: 8, rpe: 8, done: true }]),
      ],
    })
    const t = mkTarget({ exId: PULLUP, targetW: 0, targetReps: 8, maxRpe: 9 })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-12')
    expect(res.status).toBe('hit')
    expect(res.bestBlockE1rm).toBe(estimate1RM(80, 8, 'weighted', 2))
  })

  it('strictly filters by gymId and brand without falling back to unlabelled workouts', () => {
    const t = mkTarget({ exId: BENCH, gymId: 'g1', targetW: 100, targetReps: 5, maxRpe: 9 })
    const S = mkState({
      exGym: { [BENCH]: { split: true, brands: { g1: 'Hammer', g3: 'Hammer' }, _ts: 1 } },
      workouts: [
        mkWorkout('other', '2027-01-06', BENCH, [{ w: 120, r: 5, rpe: 8, done: true }], { workout: { gym: { id: 'g2', name: 'Gym 2' } } }),
        mkWorkout('unlabelled', '2027-01-07', BENCH, [{ w: 120, r: 5, rpe: 8, done: true }]),
        mkWorkout('sameBrand', '2027-01-10', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }], { entry: { brand: 'Hammer' }, workout: { gym: { id: 'g3', name: 'Gym 3' } } }),
      ],
    })
    const res = evalTarget(S, mkBlock1([t]), t, '2027-01-12')
    expect(res.sessionsCount).toBe(1)
    expect(res.hit.workoutId).toBe('sameBrand')
  })
})

describe('malformed S.forkBlocks tolerance, CRUD, workoutBlockHits, and backup round-trip', () => {
  it('tolerates non-array, null, invalid dates, reversed dates, and bad targets', () => {
    expect(blocksOf(null)).toEqual([])
    expect(blocksOf({ forkBlocks: 'nope' })).toEqual([])
    expect(blocksOf({
      forkBlocks: [
        null,
        { id: '', startDate: '2027-01-04', endDate: '2027-03-28' },
        { id: 'bad-date', startDate: '2027-02-30', endDate: '2027-03-28' },
        { id: 'reversed', startDate: '2027-04-01', endDate: '2027-03-01' },
        {
          id: 'ok',
          name: 'Valid',
          startDate: '2027-01-04',
          endDate: '2027-03-28',
          targets: [null, { id: 'bad-w', exId: BENCH, targetW: -5, targetReps: 5 }, mkTarget()],
        },
      ],
    }).map(b => ({ id: b.id, n: b.targets.length }))).toEqual([{ id: 'ok', n: 1 }])
  })

  it('supports CRUD draft helpers cleanly', () => {
    const S = mkState()
    const b = addBlock(S, { ...BLOCK_1_DEFAULTS })
    expect(b).toBeTruthy()
    const t = upsertTarget(S, b.id, { exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 })
    expect(blocksOf(S)[0].targets).toHaveLength(1)
    updateBlock(S, b.id, { note: 'Peak phase' })
    expect(blocksOf(S)[0].note).toBe('Peak phase')
    closeBlock(S, b.id, '2027-02-15')
    expect(blockLifecycle(blocksOf(S)[0], '2027-02-20')).toBe('closed')
    reopenBlock(S, b.id)
    expect(blockLifecycle(blocksOf(S)[0], '2027-02-20')).toBe('active')
    expect(removeTarget(S, b.id, t.id)).toBe(true)
    expect(blocksOf(S)[0].targets).toHaveLength(0)
    expect(deleteBlock(S, b.id)).toBe(true)
    expect(S.forkBlocks).toBeUndefined()
  })

  it('workoutBlockHits fires only on the first workout that hits the target in the block', () => {
    const w1 = mkWorkout('w1', '2027-01-10', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }])
    const w2 = mkWorkout('w2', '2027-01-17', BENCH, [{ w: 102.5, r: 5, rpe: 8, done: true }])
    const S = mkState({
      workouts: [w1, w2],
      forkBlocks: [mkBlock1([mkTarget()])],
    })
    expect(workoutBlockHits(S, w1)).toHaveLength(1)
    expect(workoutBlockHits(S, w1)[0].result.hit.workoutId).toBe('w1')
    expect(workoutBlockHits(S, w2)).toEqual([])
  })

  it('recentTopSetRpes returns up to 3 most-recent rated top-set RPEs (newest first)', () => {
    const S = mkState({
      workouts: [
        mkWorkout('w1', '2026-12-01', BENCH, [{ w: 80, r: 6, rpe: 8, done: true }]),
        mkWorkout('w2', '2026-12-05', BENCH, [{ w: 82.5, r: 6, rpe: 8.5, done: true }]),
        mkWorkout('w3', '2026-12-10', BENCH, [{ w: 85, r: 6, done: true }]), // unrated skipped
        mkWorkout('w4', '2026-12-15', BENCH, [
          { w: 40, r: 8, done: true }, // lighter ramp-up skipped
          { w: 85, r: 6, rpe: 9, done: true },
        ]),
        mkWorkout('w5', '2026-12-20', BENCH, [{ w: 87.5, r: 6, rpe: 9.5, done: true }]),
      ],
    })
    expect(recentTopSetRpes(S, BENCH)).toEqual([
      { d: '2026-12-20', rpe: 9.5 },
      { d: '2026-12-15', rpe: 9 },
      { d: '2026-12-05', rpe: 8.5 },
    ])
  })

  it('counts excludedUnratedCount for in-block unrated top sets only when maxRpe < 10', () => {
    const t9 = mkTarget({ targetW: 100, targetReps: 5, maxRpe: 9 })
    const t10 = mkTarget({ targetW: 100, targetReps: 5, maxRpe: 10 })
    const tNull = mkTarget({ targetW: 100, targetReps: 5, maxRpe: null })
    const S = mkState({
      workouts: [
        // Pre-block unrated: NOT counted
        mkWorkout('pre-u', '2026-12-20', BENCH, [{ w: 90, r: 5, done: true }]),
        // In-block excluded via noProg: NOT counted
        mkWorkout('noprog-u', '2027-01-05', BENCH, [{ w: 90, r: 5, done: true }], { entry: { noProg: true } }),
        // In-block failure:true counts as RIR 0 (rated): NOT counted
        mkWorkout('fail-r', '2027-01-06', BENCH, [{ w: 90, r: 5, failure: true, done: true }]),
        // 9494 pattern: lighter unrated ramp-up before heavier rated top set -> NOT counted
        mkWorkout('ramp-r', '2027-01-07', BENCH, [
          { w: 40, r: 8, done: true },
          { w: 95, r: 5, rpe: 9, done: true },
        ]),
        // In-block unrated heaviest set before lighter rated back-off -> COUNTED (1)
        mkWorkout('u1', '2027-01-10', BENCH, [
          { w: 100, r: 5, done: true },
          { w: 80, r: 8, rpe: 8, done: true },
        ]),
        // In-block unrated side set (one limb unrated) -> COUNTED (2)
        mkWorkout('u2', '2027-01-17', BENCH, [{
          w: 100, r: 10, done: true,
          sides: {
            L: { w: 100, r: 5, rpe: 8, done: true },
            R: { w: 100, r: 5, done: true },
          },
        }]),
        // In-block incomplete limb -> NOT counted (not a completed top set)
        mkWorkout('inc-side', '2027-01-18', BENCH, [{
          w: 100, r: 5, done: false,
          sides: {
            L: { w: 100, r: 5, rpe: 8, done: true },
            R: { w: 100, r: 5, done: false },
          },
        }]),
      ],
    })
    expect(evalTarget(S, mkBlock1([t9]), t9, '2027-01-20').excludedUnratedCount).toBe(2)
    expect(evalTarget(S, mkBlock1([t10]), t10, '2027-01-20').excludedUnratedCount).toBe(0)
    expect(evalTarget(S, mkBlock1([tNull]), tNull, '2027-01-20').excludedUnratedCount).toBe(0)
  })

  it('exposes qualifying in-block e1rmSeries chronologically for 0, 1, and multiple sessions', () => {
    const t = mkTarget({ targetW: 110, targetReps: 5, maxRpe: 9 })
    const b = mkBlock1([t])

    const s0 = mkState({
      workouts: [
        mkWorkout('pre', '2026-12-20', BENCH, [{ w: 90, r: 5, rpe: 8, done: true }]),
        mkWorkout('unrated', '2027-01-06', BENCH, [{ w: 95, r: 5, done: true }]),
      ],
    })
    expect(evalTarget(s0, b, t, '2027-01-20').e1rmSeries).toEqual([])

    const s1 = mkState({
      workouts: [
        mkWorkout('w1', '2027-01-06', BENCH, [{ w: 95, r: 5, rpe: 8.5, done: true }]),
      ],
    })
    const res1 = evalTarget(s1, b, t, '2027-01-20')
    expect(res1.e1rmSeries).toEqual([
      {
        workoutId: 'w1',
        d: '2027-01-06',
        t: Date.parse('2027-01-06T12:00:00Z'),
        e1rm: estimate1RM(95, 5, 'weighted', 1.5),
        isHit: false,
      },
    ])

    const sMulti = mkState({
      workouts: [
        mkWorkout('w3', '2027-01-20', BENCH, [{ w: 110, r: 5, rpe: 9, done: true }]),
        mkWorkout('w1', '2027-01-06', BENCH, [{ w: 95, r: 5, rpe: 8.5, done: true }]),
        mkWorkout('w2', '2027-01-13', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
      ],
    })
    const resMulti = evalTarget(sMulti, b, t, '2027-01-25')
    expect(resMulti.e1rmSeries).toEqual([
      { workoutId: 'w1', d: '2027-01-06', t: Date.parse('2027-01-06T12:00:00Z'), e1rm: estimate1RM(95, 5, 'weighted', 1.5), isHit: false },
      { workoutId: 'w2', d: '2027-01-13', t: Date.parse('2027-01-13T12:00:00Z'), e1rm: estimate1RM(100, 5, 'weighted', 1), isHit: false },
      { workoutId: 'w3', d: '2027-01-20', t: Date.parse('2027-01-20T12:00:00Z'), e1rm: estimate1RM(110, 5, 'weighted', 1), isHit: true },
    ])
  })

  it('workoutBlockUnratedExclusions matches only in-block, non-excluded, matching-gym unrated top sets under maxRpe < 10', () => {
    const t9 = mkTarget({ id: 't9', exId: BENCH, maxRpe: 9 })
    const t10 = mkTarget({ id: 't10', exId: BENCH, maxRpe: 10 })
    const tGym = mkTarget({ id: 'tg', exId: BENCH, gymId: 'g1', maxRpe: 9 })
    const b = mkBlock1([t9, t10, tGym])
    const S = mkState({
      exGym: { [BENCH]: { split: true, brands: { g1: 'BrandA' }, _ts: 1 } },
      forkBlocks: [b],
    })
    const wUnrated = mkWorkout('w1', '2027-01-10', BENCH, [{ w: 100, r: 5, done: true }])
    expect(workoutBlockUnratedExclusions(S, wUnrated).map(x => x.target.id)).toEqual(['t9'])

    const wGymHit = mkWorkout('wg', '2027-01-10', BENCH, [{ w: 100, r: 5, done: true }], { workout: { gym: { id: 'g1', name: 'G1' } } })
    expect(workoutBlockUnratedExclusions(S, wGymHit).map(x => x.target.id)).toEqual(['t9', 'tg'])

    const wRated = mkWorkout('w2', '2027-01-10', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }])
    expect(workoutBlockUnratedExclusions(S, wRated)).toEqual([])

    const wOut = mkWorkout('w3', '2027-01-03', BENCH, [{ w: 100, r: 5, done: true }])
    expect(workoutBlockUnratedExclusions(S, wOut)).toEqual([])

    const wNoProg = mkWorkout('w4', '2027-01-10', BENCH, [{ w: 100, r: 5, done: true }], { entry: { noProg: true } })
    expect(workoutBlockUnratedExclusions(S, wNoProg)).toEqual([])
  })

  it('round-trips S.forkBlocks through JSON and zip backup without backup-sane.js changes', async () => {
    const S = mkState({
      forkBlocks: [mkBlock1([mkTarget({ baselineOverride: { w: 90, r: 5, rpe: 8 } })])],
    })
    const { blob } = await exportBackupZip(S, { media: memoryMedia(), now: new Date('2027-01-04T12:00:00Z') })
    const read = await readBackupFile(new File([blob], 'opengym-backup.zip'))
    expect(read.state.forkBlocks).toEqual(S.forkBlocks)
    const ev = evalBlock(read.state, read.state.forkBlocks[0], '2027-01-10')
    expect(ev.block.startDate).toBe('2027-01-04')
    expect(ev.block.endDate).toBe('2027-03-28')
  })

  it('bounds targetW and baselineOverride to MAX_BLOCK_WEIGHT and drops non-finite stallHint.bw', () => {
    expect(normTarget(mkTarget({ targetW: MAX_BLOCK_WEIGHT }))).toBeTruthy()
    expect(normTarget(mkTarget({ targetW: MAX_BLOCK_WEIGHT + 1 }))).toBeNull()
    expect(normTarget(mkTarget({ targetW: 1e308 }))).toBeNull()

    expect(normBaselineOverride(MAX_BLOCK_WEIGHT)).toBe(MAX_BLOCK_WEIGHT)
    expect(normBaselineOverride(MAX_BLOCK_WEIGHT + 1)).toBeNull()
    expect(normBaselineOverride(1e308)).toBeNull()
    expect(normBaselineOverride(Number.MAX_VALUE)).toBeNull()
    expect(normBaselineOverride({ w: MAX_BLOCK_WEIGHT + 1, r: 5 })).toBeNull()
    expect(normBaselineOverride({ w: 1e308, r: 5 })).toBeNull()

    const S = mkState()
    expect(baselineOverrideE1rm(S, BENCH, 1e308)).toBeNull()
    expect(baselineOverrideE1rm(S, BENCH, Number.MAX_VALUE)).toBeNull()
    expect(baselineOverrideE1rm(S, BENCH, { w: 1e308, r: 5 })).toBeNull()

    // Weigh-ins overflowing round1 drop stallHint.bw cleanly instead of leaking Infinity/NaN
    const stallTarget = mkTarget({ targetW: 130, targetReps: 5, maxRpe: 9 })
    const stallS = mkState({
      bodyweight: [
        { d: '2027-01-04', w: 1e308, t: Date.parse('2027-01-04T08:00:00Z') },
        { d: '2027-01-28', w: 1e308, t: Date.parse('2027-01-28T08:00:00Z') },
      ],
      workouts: [
        mkWorkout('w1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w2', '2027-01-11', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w3', '2027-01-18', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w4', '2027-01-28', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
      ],
    })
    const res = evalTarget(stallS, mkBlock1([stallTarget]), stallTarget, '2027-01-28')
    expect(res.status).toBe('stalled')
    expect(res.stallHint.bw).toBeNull()
  })
})

describe('per-target routineId anchor filtering', () => {
  it('normalizes routineId to trimmed string or null', () => {
    expect(normTarget(mkTarget()).routineId).toBeNull()
    expect(normTarget(mkTarget({ routineId: '   ' })).routineId).toBeNull()
    expect(normTarget(mkTarget({ routineId: ' r-push ' })).routineId).toBe('r-push')
  })

  it('filters evalTarget, recentTopSetRpes, workoutBlockHits, and workoutBlockUnratedExclusions by routineId and composes AND with gymId', () => {
    const tPush = mkTarget({ id: 't-push', exId: BENCH, routineId: 'r-push', gymId: 'g1', targetW: 100, targetReps: 5, maxRpe: 9 })
    const tAny = mkTarget({ id: 't-any', exId: BENCH, routineId: null, targetW: 100, targetReps: 5, maxRpe: 9 })
    const wWrongRoutine = mkWorkout('w1', '2027-01-06', BENCH, [{ w: 120, r: 5, rpe: 8, done: true }], {
      entry: { rid: 'r-upper' },
      workout: { routineIds: ['r-upper'], gym: { id: 'g1', name: 'Gym 1' } },
    })
    const wWrongGym = mkWorkout('w2', '2027-01-08', BENCH, [{ w: 120, r: 5, rpe: 8.5, done: true }], {
      entry: { rid: 'r-push' },
      workout: { routineIds: ['r-push'], gym: { id: 'g2', name: 'Gym 2' } },
    })
    // Freestyle sibling entry (no rid) in a workout where another entry has rid -> must NOT match r-push
    const wFreestyleSibling = {
      id: 'w3',
      d: '2027-01-09',
      start: Date.parse('2027-01-09T12:00:00Z'),
      end: Date.parse('2027-01-09T13:00:00Z'),
      routineIds: ['r-push'],
      gym: { id: 'g1', name: 'Gym 1' },
      entries: [
        { id: SQUAT, rid: 'r-push', target: { mode: 'reps' }, sets: [{ w: 100, r: 5, rpe: 8, done: true }] },
        { id: BENCH, target: { mode: 'reps' }, sets: [{ w: 120, r: 5, rpe: 8, done: true }] },
      ],
    }
    // Legacy workout without per-entry rid uses workout.routineId
    const wLegacy = mkWorkout('w4', '2027-01-10', BENCH, [{ w: 95, r: 5, rpe: 7.5, done: true }], {
      workout: { routineId: 'r-push', gym: { id: 'g1', name: 'Gym 1' } },
    })
    // Gym-swapped entry matching target.exId on e.id with e.rid === 'r-push'
    const wSwapHit = mkWorkout('w5', '2027-01-12', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }], {
      entry: { rid: 'r-push', gymSwapFrom: '0026' },
      workout: { routineIds: ['r-push'], gym: { id: 'g1', name: 'Gym 1' } },
    })
    // Unrated top set on matching vs wrong routine
    const wUnratedOther = mkWorkout('w6', '2027-01-14', BENCH, [{ w: 100, r: 5, done: true }], {
      entry: { rid: 'r-upper' },
      workout: { routineIds: ['r-upper'], gym: { id: 'g1', name: 'Gym 1' } },
    })
    const wUnratedMatch = mkWorkout('w7', '2027-01-15', BENCH, [{ w: 100, r: 5, done: true }], {
      entry: { rid: 'r-push' },
      workout: { routineIds: ['r-push'], gym: { id: 'g1', name: 'Gym 1' } },
    })

    const S = mkState({
      exGym: { [BENCH]: { split: true, brands: {}, _ts: 1 } },
      workouts: [wWrongRoutine, wWrongGym, wFreestyleSibling, wLegacy, wSwapHit, wUnratedOther, wUnratedMatch],
      forkBlocks: [mkBlock1([tPush, tAny])],
    })

    const resPush = evalTarget(S, S.forkBlocks[0], tPush, '2027-01-20')
    expect(resPush.sessionsCount).toBe(2)
    expect(resPush.hit.workoutId).toBe('w5')
    expect(resPush.excludedUnratedCount).toBe(1)

    const resAny = evalTarget(S, S.forkBlocks[0], tAny, '2027-01-20')
    expect(resAny.sessionsCount).toBe(5)
    expect(resAny.hit.workoutId).toBe('w1')
    expect(resAny.excludedUnratedCount).toBe(2)

    expect(recentTopSetRpes(S, BENCH, { gymId: 'g1', routineId: 'r-push' })).toEqual([
      { d: '2027-01-12', rpe: 9 },
      { d: '2027-01-10', rpe: 7.5 },
    ])

    expect(workoutBlockHits(S, wWrongRoutine).map(x => x.target.id)).toEqual(['t-any'])
    expect(workoutBlockHits(S, wSwapHit).map(x => x.target.id)).toEqual(['t-push'])

    expect(workoutBlockUnratedExclusions(S, wUnratedOther).map(x => x.target.id)).toEqual(['t-any'])
    expect(workoutBlockUnratedExclusions(S, wUnratedMatch).map(x => x.target.id)).toEqual(['t-push', 't-any'])
  })
})

describe('evalBlockBwPace and block bwRateMin/bwRateMax', () => {
  it('clamps normBwRate to [-5, 5], swaps inverted min/max in normBlock, and persists via CRUD', () => {
    expect(normBwRate(null)).toBeNull()
    expect(normBwRate('')).toBeNull()
    expect(normBwRate('abc')).toBeNull()
    expect(normBwRate(99)).toBe(BW_PACE_MAX_ABS)
    expect(normBwRate(-99)).toBe(-BW_PACE_MAX_ABS)
    expect(normBwRate(0.256)).toBe(0.26)
    expect(normBwRate(-0)).toBe(0)

    const inv = normBlock({ ...mkBlock1([]), bwRateMin: 0.6, bwRateMax: 0.2 })
    expect(inv.bwRateMin).toBe(0.2)
    expect(inv.bwRateMax).toBe(0.6)

    const S = mkState()
    const b = addBlock(S, { ...BLOCK_1_DEFAULTS, bwRateMin: 0.2, bwRateMax: 0.4 })
    expect(blocksOf(S)[0].bwRateMin).toBe(0.2)
    expect(blocksOf(S)[0].bwRateMax).toBe(0.4)
    updateBlock(S, b.id, { bwRateMin: -0.6, bwRateMax: -0.3 })
    expect(blocksOf(S)[0].bwRateMin).toBe(-0.6)
    expect(blocksOf(S)[0].bwRateMax).toBe(-0.3)
  })

  it('guards sparse weigh-ins (<3 points, <14 spanDays, <7 mean-center gap) and upcoming blocks without alarms', () => {
    const b = mkBlock1([], { bwRateMin: 0.2, bwRateMax: 0.4 })
    const upcoming = evalBlockBwPace(mkState({
      bodyweight: [
        { d: '2027-01-04', w: 80, t: 1 },
        { d: '2027-01-20', w: 81, t: 2 },
      ],
    }), b, '2027-01-01')
    expect(upcoming).toMatchObject({ enough: false, count: 0, spanDays: 0, delta: null, status: null })

    const twoPts = evalBlockBwPace(mkState({
      bodyweight: [
        { d: '2027-01-04', w: 80.0, t: 1 },
        { d: '2027-01-20', w: 80.6, t: 2 },
      ],
    }), b, '2027-01-25')
    expect(twoPts).toMatchObject({ enough: false, count: 2, spanDays: 16, delta: 0.6, ratePerWeek: null, status: null })

    const shortSpan = evalBlockBwPace(mkState({
      bodyweight: [
        { d: '2027-01-04', w: 80.0, t: 1 },
        { d: '2027-01-10', w: 80.2, t: 2 },
        { d: '2027-01-17', w: 80.4, t: 3 },
      ],
    }), b, '2027-01-25')
    expect(shortSpan).toMatchObject({ enough: false, count: 3, spanDays: 13, delta: 0.4, status: null })

    // Span is 14 days (Jan 4 to Jan 18), but start window includes day 0,6,6,6? Use distinct days:
    // day 0, 4, 5, 6 (mean = 3.75) and day 12, 13, 14 (mean = 13 -> gap = 9.25). Wait: with end window [8, 14],
    // pts at 0, 6, 8, 9, 10, 14 -> startPts: [0, 6] mean 3.0; endPts: [8, 9, 10, 14] mean 10.25 (gap 7.25).
    // pts at 0, 5, 6, 8, 9, 14 -> startPts: [0, 5, 6] mean 3.67; endPts: [8, 9, 14] mean 10.33 (gap 6.67 < 7!).
    const narrowCenter = evalBlockBwPace(mkState({
      bodyweight: [
        { d: '2027-01-04', w: 80.0, t: 1 }, // day 0
        { d: '2027-01-09', w: 80.1, t: 2 }, // day 5
        { d: '2027-01-10', w: 80.2, t: 3 }, // day 6
        { d: '2027-01-12', w: 80.3, t: 4 }, // day 8
        { d: '2027-01-13', w: 80.4, t: 5 }, // day 9
        { d: '2027-01-18', w: 80.5, t: 6 }, // day 14
      ],
    }), b, '2027-01-25')
    expect(narrowCenter.count).toBe(6)
    expect(narrowCenter.spanDays).toBe(14)
    expect(narrowCenter.enough).toBe(false)
    expect(narrowCenter.delta).toBe(0.5)
    expect(narrowCenter.status).toBeNull()
  })

  it('computes disjoint 7-day rolling averages and direction-safe below/above/on_pace statuses for bulk and cut', () => {
    const bw = [
      { d: '2027-01-04', w: 80.0, t: 1 }, // day 0 -> start avg = 80.2, tStart = 3
      { d: '2027-01-10', w: 80.4, t: 2 }, // day 6
      { d: '2027-01-18', w: 80.8, t: 3 }, // day 14 -> end avg = 81.0, tEnd = 17
      { d: '2027-01-24', w: 81.2, t: 4 }, // day 20
    ]
    // centerGap = 14 days = 2 weeks; endAvg - startAvg = 0.8 => rate = +0.40 kg/wk
    const bulkOk = evalBlockBwPace(mkState({ bodyweight: bw }), mkBlock1([], { bwRateMin: 0.2, bwRateMax: 0.4 }), '2027-01-25')
    expect(bulkOk).toMatchObject({ enough: true, count: 4, spanDays: 20, startAvg: 80.2, endAvg: 81, delta: 0.8, ratePerWeek: 0.4, status: 'on_pace', unit: 'kg' })

    const bulkBelow = evalBlockBwPace(mkState({ bodyweight: bw }), mkBlock1([], { bwRateMin: 0.5, bwRateMax: 0.8 }), '2027-01-25')
    expect(bulkBelow.status).toBe('below')

    const bulkAbove = evalBlockBwPace(mkState({ bodyweight: bw }), mkBlock1([], { bwRateMin: 0.1, bwRateMax: 0.3 }), '2027-01-25')
    expect(bulkAbove.status).toBe('above')

    const cutFast = evalBlockBwPace(mkState({
      bodyweight: [
        { d: '2027-01-04', w: 80.0, t: 1 },
        { d: '2027-01-11', w: 79.2, t: 3 },
        { d: '2027-01-18', w: 78.4, t: 2 },
      ],
    }), mkBlock1([], { bwRateMin: -0.6, bwRateMax: -0.3 }), '2027-01-25')
    expect(cutFast.enough).toBe(true)
    expect(cutFast.ratePerWeek).toBe(-0.8)
    expect(cutFast.status).toBe('below')

    // Closed block freezes bwPace at closedAt
    const closed = mkBlock1([], { closedAt: '2027-01-10', bwRateMin: 0.2, bwRateMax: 0.4 })
    const evClosed = evalBlock(mkState({ bodyweight: bw }), closed, '2027-02-01')
    expect(evClosed.bwPace.enough).toBe(false)
    expect(evClosed.bwPace.count).toBe(2)
  })
})

describe('evalBlockRecap and buildRolloverDraft', () => {
  it('computes hit/missed counts, distinct total vs qualifying workouts, e1RM % delta, and bwPace', () => {
    const tHit = mkTarget({ id: 't-hit', exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 })
    const tMiss = mkTarget({ id: 't-miss', exId: SQUAT, targetW: 140, targetReps: 5, maxRpe: 9 })
    const b = mkBlock1([tHit, tMiss], { closedAt: '2027-01-28', bwRateMin: 0.2, bwRateMax: 0.5 })
    const S = mkState({
      bodyweight: [
        { d: '2027-01-04', w: 80.0, t: 1 },
        { d: '2027-01-11', w: 80.3, t: 2 },
        { d: '2027-01-25', w: 80.9, t: 3 },
      ],
      workouts: [
        mkWorkout('w-pre-b', '2026-12-28', BENCH, [{ w: 90, r: 5, rpe: 9, done: true }]),
        mkWorkout('w1', '2027-01-06', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w2', '2027-01-10', SQUAT, [{ w: 120, r: 5, rpe: 9, done: true }]),
        mkWorkout('w3', '2027-01-14', '0293', [{ w: 30, r: 10, rpe: 8, done: true }]), // unrelated lift
        mkWorkout('w4', '2027-01-20', BENCH, [{ w: 95, r: 5, done: true }]), // unrated
      ],
    })
    const recap = evalBlockRecap(S, b, '2027-02-01')
    expect(recap.hitCount).toBe(1)
    expect(recap.missedCount).toBe(1)
    expect(recap.totalTargets).toBe(2)
    expect(recap.totalWorkouts).toBe(4)
    expect(recap.qualifyingWorkouts).toBe(2)
    expect(recap.bwPace.enough).toBe(true)
    const ePre = estimate1RM(90, 5, 'weighted', 1)
    const eHit = estimate1RM(100, 5, 'weighted', 1)
    const expectedPct = Math.round(((eHit - ePre) / ePre) * 1000) / 10
    expect(recap.lifts[0].e1rmDeltaPct).toBe(expectedPct)
    expect(recap.lifts[1].e1rmDeltaPct).toBe(0) // first-session baseline
  })

  it('builds rollover draft bumping hit targets by weightIncrement (including lb-pinned & custom inc) and holding missed targets', () => {
    const tHitBench = mkTarget({ id: 't1', exId: BENCH, routineId: 'r-push', gymId: 'g1', targetW: 100, targetReps: 5, maxRpe: 9, baselineOverride: { w: 90, r: 5, rpe: 8 } })
    const tHitLb = mkTarget({ id: 't2', exId: DB_ROW, targetW: storedWeight({ unit: 'kg', exUnit: { [DB_ROW]: { unit: 'lb', _ts: 1 } } }, DB_ROW, 50), targetReps: 8, maxRpe: 9 })
    const tMiss = mkTarget({ id: 't3', exId: SQUAT, targetW: 140, targetReps: 5, maxRpe: 8.5 })
    const b = mkBlock1([tHitBench, tHitLb, tMiss], { name: 'Block 1', bwRateMin: 0.2, bwRateMax: 0.4 })
    const S = mkState({
      exUnit: { [DB_ROW]: { unit: 'lb', _ts: 1 } },
      routines: [{ id: 'r-push', name: 'Push', ex: [{ id: BENCH, sets: 3, reps: 5, inc: 5 }] }],
      workouts: [
        mkWorkout('w1', '2027-01-10', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }], { entry: { rid: 'r-push' }, workout: { gym: { id: 'g1', name: 'G1' } } }),
        mkWorkout('w2', '2027-01-12', DB_ROW, [{ w: tHitLb.targetW, r: 8, rpe: 9, done: true }]),
        mkWorkout('w3', '2027-01-14', SQUAT, [{ w: 120, r: 5, rpe: 9, done: true }]),
      ],
    })

    // effectiveEnd (2027-03-28) >= today (2027-02-01) -> starts 2027-03-29
    const draftFuture = buildRolloverDraft(S, b, '2027-02-01')
    expect(draftFuture.name).toBe('Block 2')
    expect(draftFuture.startDate).toBe('2027-03-29')
    expect(draftFuture.endDate).toBe('2027-06-20') // 83-day span preserved
    expect(draftFuture.bwRateMin).toBe(0.2)
    expect(draftFuture.bwRateMax).toBe(0.4)
    expect(draftFuture.targets[0]).toMatchObject({
      exId: BENCH,
      gymId: 'g1',
      routineId: 'r-push',
      targetW: 105, // custom inc 5
      targetReps: 5,
      maxRpe: 9,
      baselineOverride: null,
    })
    expect(shownWeight(S, DB_ROW, draftFuture.targets[1].targetW)).toBe(55) // lb-pinned default inc 5 lb
    expect(draftFuture.targets[2]).toMatchObject({
      exId: SQUAT,
      targetW: 140, // missed -> unchanged
      maxRpe: 8.5,
      baselineOverride: null,
    })

    // effectiveEnd < today -> starts today, non-numbered name gets "(next)"
    const bPast = mkBlock1([tMiss], { name: 'Winter Strength', startDate: '2026-10-01', endDate: '2026-10-30' })
    const draftPast = buildRolloverDraft(S, bPast, '2027-01-05')
    expect(draftPast.name).toBe('Winter Strength (next)')
    expect(draftPast.startDate).toBe('2027-01-05')
    expect(draftPast.endDate).toBe('2027-02-03')
  })
})
