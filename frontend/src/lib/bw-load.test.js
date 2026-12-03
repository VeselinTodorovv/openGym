// "Count body weight in bodyweight lifts" (#794): off, a pull-up session reads its belt and
// nothing else, as before; on, volume adds the nearest weigh-in times the lift's share, and an
// assistance machine takes its help off it. The saved `vol`, records and progression stay as
// logged, so the switch can be flipped back without touching history.
import { describe, expect, it, vi } from 'vitest'
import { bodyLoadOf, bodyweightFor, countsBodyweight, RPT_CALISTHENICS_IDS, isRptCalisthenics, rptBodyLoadFor } from './bw-load.js'
import { EXIDX, isAssisted } from './exercises.js'
import { addWeighIn, editWeighIn, removeWeighIn, restoreWeighIn } from './weigh-ins.js'
import { workoutVolume, sessionVolume, lifetimeVolume } from './history.js'
import { exerciseHistory } from './exercise-history.js'

const PULLUP = '0652', DIP = '0251', PUSHUP = '0662', KNEE_PUSHUP = '1182', INCLINE = '0493', DECLINE = '0279'
const ASSISTED_PULLUP = '0017', WEIGHTED_PULLUP = '0841', BENCH_DIP = '0129', BAND_PULLUP = '0970', BENCH = '0025'
const WEIGHTED_TRICEP_DIPS = '1755', WEIGHTED_MUSCLE_UP = '3286', INVERSE_LEG_CURL = '2400', SEATED_PULLUP = '4785'
const done = (w, r) => ({ w, r, done: true })
const session = (d, entries, extra = {}) => ({
  id: d, d, name: 'Pull', start: Date.parse(d + 'T10:00:00'), end: Date.parse(d + 'T11:00:00'), entries, vol: 0, prs: [], ...extra,
})
const profile = (on, workouts, bodyweight = [{ d: '2026-10-01', w: 80 }]) =>
  ({ unit: 'kg', volumeBodyweight: on, workouts, bodyweight, routines: [], exWeights: {} })

describe('bodyLoadOf: the share of body weight a rep moves', () => {
  it('hanging and dipping carry all of it, push-ups what Ebben et al. measured', () => {
    expect(bodyLoadOf(PULLUP)).toEqual({ share: 1, assisted: false })
    expect(bodyLoadOf(DIP)).toEqual({ share: 1, assisted: false })
    expect(bodyLoadOf(PUSHUP).share).toBe(0.64)
    expect(bodyLoadOf(KNEE_PUSHUP).share).toBe(0.49)
    expect(bodyLoadOf(INCLINE).share).toBe(0.41)
    expect(bodyLoadOf(DECLINE).share).toBe(0.74)
  })

  it('a belt or vest variant adds to it, an assistance machine takes off', () => {
    expect(bodyLoadOf(WEIGHTED_PULLUP)).toEqual({ share: 1, assisted: false })
    expect(bodyLoadOf(ASSISTED_PULLUP)).toEqual({ share: 1, assisted: true })
  })

  it('leaves out what nobody can put a number on, and every loaded lift', () => {
    expect(bodyLoadOf(BENCH_DIP)).toBeNull()
    expect(bodyLoadOf(WEIGHTED_TRICEP_DIPS)).toBeNull()
    expect(bodyLoadOf('10585')).toBeNull() // female-figure alias of 1755
    expect(bodyLoadOf(BAND_PULLUP)).toBeNull()
    expect(bodyLoadOf(BENCH)).toBeNull()
    expect(bodyLoadOf('nope')).toBeNull()
  })
})

describe('RPT_CALISTHENICS_IDS, isRptCalisthenics, and rptBodyLoadFor (Phase 1 allowlist)', () => {
  const S = {
    unit: 'kg',
    bodyweight: [{ d: '2026-04-01', w: 80, t: 100 }],
    customEx: [
      { id: 'c-pull', n: 'Weighted Neutral Pull-Up', custom: true, eq: '' },
      { id: 'c-dip', n: 'Parallel Bar Dip', custom: true, eq: 'weighted' },
      { id: 'c-push', n: 'Weighted Push-Up', custom: true, eq: 'weighted' },
      { id: 'c-mu', n: 'Bar Muscle-Up', custom: true, eq: 'body weight' },
      { id: 'c-bdip', n: 'Weighted Bench Dip', custom: true, eq: 'weighted' },
    ],
  }

  it('curates all 53 built-in hanging pull-ups, chin-ups, and bar/ring dips without regex on built-ins', () => {
    expect(RPT_CALISTHENICS_IDS.size).toBe(53)
    for (const verifiedKept of ['1088', '1072', '1103', '0678', '10662', '5236']) {
      expect(RPT_CALISTHENICS_IDS.has(verifiedKept), `expected ${verifiedKept} included`).toBe(true)
    }
    for (const id of RPT_CALISTHENICS_IDS) {
      expect(EXIDX[id], `missing catalogue id ${id}`).toBeTruthy()
      expect(isAssisted(id)).toBe(false)
      expect(isRptCalisthenics(id, S)).toBe(true)
      expect(rptBodyLoadFor(S, id, session('2026-10-15', []))).toBe(80)
    }
    // Deferred / excluded built-ins: push-ups, muscle-ups, bench/floor/angled dips & rows ('1755', '3287', '0639', '0139', '1127', '5008'), seated/machine name traps, assisted, barbells
    for (const excluded of [PUSHUP, KNEE_PUSHUP, INCLINE, DECLINE, WEIGHTED_MUSCLE_UP, '3312', BENCH_DIP, '0830', '1754', WEIGHTED_TRICEP_DIPS, '0813', '3287', '0639', '0139', '1127', '5008', INVERSE_LEG_CURL, SEATED_PULLUP, ASSISTED_PULLUP, BENCH]) {
      expect(isRptCalisthenics(excluded, S), `expected ${excluded} excluded`).toBe(false)
      expect(rptBodyLoadFor(S, excluded, session('2026-10-15', []))).toBe(0)
    }
    // Explicit per-slot bodyweight: false opt-out disables system mass even on an allowlisted ID
    expect(isRptCalisthenics({ id: WEIGHTED_PULLUP, bodyweight: false }, S)).toBe(false)
    expect(rptBodyLoadFor(S, { id: WEIGHTED_PULLUP, bodyweight: false }, session('2026-10-15', []))).toBe(0)
  })

  it('applies name regex strictly to custom exercises (ex.custom === true) and returns 0 without weigh-ins', () => {
    expect(isRptCalisthenics({ id: 'c-pull', bodyweight: true }, S)).toBe(true)
    expect(isRptCalisthenics({ id: 'c-pull' }, S)).toBe(false) // custom eq: '' without bodyweight: true stays off
    expect(isRptCalisthenics({ id: 'c-dip' }, S)).toBe(true)
    expect(isRptCalisthenics({ id: 'c-dip', bodyweight: false }, S)).toBe(false)
    expect(isRptCalisthenics({ id: 'c-push', bodyweight: true }, S)).toBe(false)
    expect(isRptCalisthenics({ id: 'c-mu', bodyweight: true }, S)).toBe(false)
    expect(isRptCalisthenics({ id: 'c-bdip', bodyweight: true }, S)).toBe(false)

    // Zero weigh-ins -> strictly 0 (no hardcoded 80 kg fallback)
    expect(rptBodyLoadFor({ unit: 'kg', bodyweight: [] }, WEIGHTED_PULLUP, session('2026-10-15', []))).toBe(0)
    // Months-old weigh-in (6.5 months prior) and post-dated weigh-in (only reading is after session)
    expect(rptBodyLoadFor(S, WEIGHTED_PULLUP, session('2026-10-15', []))).toBe(80)
    const postDated = { unit: 'kg', bodyweight: [{ d: '2026-11-10', w: 83, t: 200 }] }
    expect(rptBodyLoadFor(postDated, WEIGHTED_PULLUP, session('2026-10-01', []))).toBe(83)
  })
})

describe('bodyweightFor: the weigh-in a session was done at', () => {
  const S = { bodyweight: [{ d: '2026-10-10', w: 82 }, { d: '2026-10-01', w: 80 }, { d: '2026-10-20', w: 84 }] }
  it('takes the check-in of the session first', () => {
    expect(bodyweightFor(session('2026-10-02', [], { bw: 79 }), S)).toBe(79)
  })
  it('else read off the log between the weigh-ins around it, whatever the stored order', () => {
    // 10:00 on the 4th sits 70 of the 216 hours from noon on the 1st (80) to noon on the 10th (82)
    expect(bodyweightFor(session('2026-10-04', []), S)).toBeCloseTo(80 + 2 * 70 / 216, 6)
    expect(bodyweightFor(session('2026-10-07', []), S)).toBeCloseTo(80 + 2 * 142 / 216, 6)
    // no start time: noon of its day, nine tenths of the way from the 10th (82) to the 20th (84)
    expect(bodyweightFor({ d: '2026-10-19', entries: [] }, S)).toBeCloseTo(83.8, 6)
  })
  it('before the first weigh-in or after the latest: the nearest one, however far', () => {
    expect(bodyweightFor(session('2026-09-01', []), S)).toBe(80)
    expect(bodyweightFor(session('2026-12-01', []), S)).toBe(84)
    expect(bodyweightFor(session('2020-01-01', []), S)).toBe(80)
  })
  it('a weigh-in on the session’s own day at that moment is taken as it is', () => {
    const at = { bodyweight: [{ d: '2026-10-04', w: 81, t: Date.parse('2026-10-04T10:00:00') }, { d: '2026-10-01', w: 80 }] }
    expect(bodyweightFor(session('2026-10-04', []), at)).toBe(81)
  })
  it('0 with no weigh-ins at all', () => {
    expect(bodyweightFor(session('2026-10-04', []), { bodyweight: [] })).toBe(0)
    expect(bodyweightFor(session('2026-10-04', []), {})).toBe(0)
  })

  it('invalidates cached weigh-ins on in-place editWeighIn and multi-reading removeWeighIn', () => {
    const state = { unit: 'kg', bodyweight: [{ d: '2026-10-01', w: 80, t: 100 }] }
    expect(bodyweightFor(session('2026-10-01', []), state)).toBe(80)

    // In-place edit keeps state.bodyweight identity and length === 1
    const refBefore = state.bodyweight
    editWeighIn(state, '2026-10-01', '0', { w: 72 }, 200)
    expect(state.bodyweight).toBe(refBefore)
    expect(state.bodyweight).toHaveLength(1)
    expect(bodyweightFor(session('2026-10-01', []), state)).toBe(72)

    // Second reading on the same day under 'last' mode, then removed in place (length stays 1)
    state.bwDaily = 'last'
    const r2 = addWeighIn(state, { d: '2026-10-01', at: '20:00', w: 75, t: 300 })
    expect(state.bodyweight).toHaveLength(1)
    expect(bodyweightFor(session('2026-10-01', []), state)).toBe(75)

    const undo = removeWeighIn(state, '2026-10-01', r2.id, 400)
    expect(state.bodyweight).toHaveLength(1)
    expect(bodyweightFor(session('2026-10-01', []), state)).toBe(72)

    restoreWeighIn(state, undo, 500)
    expect(bodyweightFor(session('2026-10-01', []), state)).toBe(75)
  })

  it('reuses cached sorted weigh-ins across repeated reads when t is omitted and rebuilds only on mutation', () => {
    const state = {
      unit: 'kg',
      bodyweight: [{ d: '2026-10-10', w: 82 }, { d: '2026-10-01', w: 80 }],
    }
    const sortSpy = vi.spyOn(Array.prototype, 'sort')
    try {
      // 10:00 on the 4th sits 70/216 of the way from noon on the 1st (80) to noon on the 10th (82);
      // 10:00 on the 8th sits 166/216 of the way along the same line.
      expect(bodyweightFor(session('2026-10-04', []), state)).toBeCloseTo(80 + 2 * 70 / 216, 6)
      expect(sortSpy).toHaveBeenCalledTimes(1)

      // Repeated lookups on the unchanged list must hit the cache (no repeated rebuild/sort)
      expect(bodyweightFor(session('2026-10-08', []), state)).toBeCloseTo(80 + 2 * 166 / 216, 6)
      expect(bodyweightFor(session('2026-10-04', []), state)).toBeCloseTo(80 + 2 * 70 / 216, 6)
      expect(sortSpy).toHaveBeenCalledTimes(1)

      // In-place edit invalidates once, then the rebuilt cache is reused again
      editWeighIn(state, '2026-10-01', '0', { w: 79 }, 200)
      sortSpy.mockClear()
      expect(bodyweightFor(session('2026-10-04', []), state)).toBeCloseTo(79 + 3 * 70 / 216, 6)
      const rebuildSorts = sortSpy.mock.calls.length
      expect(rebuildSorts).toBeGreaterThan(0)
      expect(bodyweightFor(session('2026-10-04', []), state)).toBeCloseTo(79 + 3 * 70 / 216, 6)
      expect(sortSpy).toHaveBeenCalledTimes(rebuildSorts)
    } finally {
      sortSpy.mockRestore()
    }
  })
})

describe('volume with the switch', () => {
  const pullups = session('2026-10-01', [{ id: PULLUP, target: { sets: 2, reps: 8 }, sets: [done(0, 8), done(10, 5), { w: 0, r: 8, done: false }] }])

  it('is off unless chosen, and off changes nothing', () => {
    expect(countsBodyweight({})).toBe(false)
    expect(sessionVolume(pullups, profile(false, [pullups]))).toBe(50)
  })

  it('adds body weight to every done rep, on top of a belt', () => {
    // 8 × 80 + 5 × (80 + 10)
    expect(sessionVolume(pullups, profile(true, [pullups]))).toBe(1090)
  })

  it('a push-up moves its share, a loaded lift in the same session only its load', () => {
    const w = session('2026-10-01', [
      { id: PUSHUP, target: { sets: 1, reps: 10 }, sets: [done(0, 10)] },
      { id: BENCH, target: { sets: 1, reps: 5 }, sets: [done(60, 5)] },
    ])
    expect(sessionVolume(w, profile(true, [w]))).toBeCloseTo(10 * 80 * 0.64 + 300)
  })

  it('an assistance machine counts body weight less its help, never below 0', () => {
    const w = session('2026-10-01', [{ id: ASSISTED_PULLUP, target: { sets: 2, reps: 8 }, sets: [done(30, 8), done(100, 5)] }])
    expect(sessionVolume(w, profile(false, [w]))).toBe(740)
    expect(sessionVolume(w, profile(true, [w]))).toBe(8 * 50)
  })

  it('warm-ups still follow their own switch, and a hold gets nothing', () => {
    const w = session('2026-10-01', [{ id: DIP, target: { sets: 1, reps: 5 }, sets: [{ ...done(0, 5), phase: 'warmup', warmup: true }, done(0, 5), { w: 0, r: 0, sec: 30, mode: 'time', done: true }] }])
    expect(sessionVolume(w, profile(true, [w]))).toBe(400)
    expect(sessionVolume(w, { ...profile(true, [w]), volumeWarmups: true })).toBe(800)
  })

  it('a drop on a weighted set drops to the body weight plus what is left', () => {
    const w = session('2026-10-01', [{ id: WEIGHTED_PULLUP, target: { sets: 1, reps: 5 }, sets: [{ ...done(20, 5), type: 'dropset', drops: [{ w: 0, r: 4 }] }] }])
    expect(sessionVolume(w, profile(true, [w]))).toBe(5 * 100 + 4 * 80)
  })

  it('without a weigh-in there is nothing to add', () => {
    expect(sessionVolume(pullups, profile(true, [pullups], []))).toBe(50)
  })

  it('the lifetime total follows, the saved vol and the records do not', () => {
    const S = profile(true, [pullups])
    expect(lifetimeVolume(S)).toBe(1090)
    expect(workoutVolume(pullups)).toBe(50)
    expect(pullups.vol).toBe(0)
    expect(exerciseHistory(S, PULLUP).best).toBe(exerciseHistory(profile(false, [pullups]), PULLUP).best)
  })

  it('excludes 1755 ("weighted tricep dips", seated bench dip) from bodyweight volume under both settings', () => {
    const w1755 = session('2026-10-01', [{ id: WEIGHTED_TRICEP_DIPS, target: { sets: 1, reps: 10 }, sets: [done(10, 10)] }])
    expect(sessionVolume(w1755, profile(false, [w1755]))).toBe(100)
    expect(sessionVolume(w1755, profile(true, [w1755]))).toBe(100)
    expect(lifetimeVolume(profile(true, [w1755]))).toBe(100)
  })
})
