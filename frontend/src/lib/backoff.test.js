// Back-off sets (lib/backoff.js): the top set is planned and progressed, every set after it is
// one step lighter, and the sequence only moves up when every planned set reached its target.
import { describe, it, expect } from 'vitest'
import { isBackoff, backoffAt, backoffWeights, applyBackoff, backoffPctAt, backoffPctOf, backoffRepsOf, applyBackoffReps, rptBackoffRangeOf, applyReactiveRpt } from './backoff.js'
import { buildSessionEntries } from './session-start.js'
import { readSession, nextPrescription } from './progression.ts'
import { cascadeWeight } from './history.ts'
import { isWarmupRow, makeSideSet } from './workout-model.ts'

const LIFT = '0025'

describe('backoffAt / backoffWeights', () => {
  it('steps each set down by the step', () => {
    expect(backoffWeights(26, 3, 2)).toEqual([26, 24, 22])
    expect(backoffWeights(80, 4, 5)).toEqual([80, 75, 70, 65])
    expect(backoffWeights(60, 3, 2.5)).toEqual([60, 57.5, 55])
  })

  it('stays on the grid the top set is on, and steps from an off-grid top set as typed', () => {
    // one decimal, the way snapWeight and every stepper in the app show a 1.25 step
    expect(backoffWeights(62.5, 3, 1.25)).toEqual([62.5, 61.3, 60])
    expect(backoffWeights(27, 3, 2)).toEqual([27, 25, 23])        // a top set off the 2 kg grid
  })

  it('never goes below one step, and never above the top set', () => {
    expect(backoffWeights(6, 5, 2)).toEqual([6, 4, 2, 2, 2])
    expect(backoffAt(1, 3, 2)).toBe(1)
  })

  it('leaves a missing load alone', () => {
    expect(backoffAt(0, 2, 2)).toBe(0)
    expect(backoffAt(30, 2, 0)).toBe(30)
  })
})

describe('isBackoff', () => {
  it('is off unless switched on, so older plans build as before', () => {
    expect(isBackoff({ id: LIFT, sets: 3, reps: 6, weight: 26 })).toBe(false)
    expect(isBackoff({ id: LIFT, sets: 3, reps: 6, weight: 26, backoff: true })).toBe(true)
  })
  it('does not apply to a timed hold, a pyramid or a rest-pause', () => {
    expect(isBackoff({ mode: 'time', backoff: true })).toBe(false)
    expect(isBackoff({ backoff: true, pyramid: [12, 10, 8] })).toBe(false)
    expect(isBackoff({ backoff: true, intensifier: { type: 'restpause' } })).toBe(false)
    expect(isBackoff({ backoff: true, intensifier: { type: 'dropset', count: 1, pct: 20 } })).toBe(true)
  })
})

describe('applyBackoff', () => {
  it('steps the work rows from the first one and leaves warm-ups and logged rows alone', () => {
    const rows = [
      { w: 10, r: 6, phase: 'warmup', done: false },
      { w: 26, r: 6, done: false },
      { w: 26, r: 6, done: true },
      { w: 26, r: 6, done: false },
    ]
    expect(applyBackoff(rows, 2).map(r => r.w)).toEqual([10, 26, 26, 22])
  })
  it('steps both sides of a per-side row', () => {
    const rows = [makeSideSet({ w: 20, r: 12 }), makeSideSet({ w: 20, r: 12 })]
    const out = applyBackoff(rows, 2)
    expect(out[1].sides.L.w).toBe(18)
    expect(out[1].sides.R.w).toBe(18)
    expect(out[1].w).toBe(18)
  })
})

// The spec's main acceptance criterion, walked through the same builder the app uses: build a
// session, do it, save it, build the next one.
describe('a routine with back-off sets, session by session', () => {
  const cfg = { id: LIFT, sets: 3, reps: 6, weight: 26, inc: 2, backoff: true }
  const routine = { id: 'r', prog: 'linear', ex: [cfg] }
  const start = workouts => buildSessionEntries({ unit: 'kg', exWeights: {}, routines: [routine], workouts }, routine)[0]
  const work = entry => entry.sets.filter(s => !isWarmupRow(s))
  const weights = entry => work(entry).map(s => s.w)
  // Log the session: `reps` per planned set, at the weights on the screen unless `ws` overrides.
  const perform = (entry, reps, ws, extra = []) => ({
    ...entry,
    sets: [...work(entry).map((s, i) => ({ ...s, r: reps[i], w: ws ? ws[i] : s.w, done: true })), ...extra],
  })
  let day = 0
  const save = (workouts, entry) => [...workouts, { d: `2026-01-${String(++day).padStart(2, '0')}`, routineIds: ['r'], entries: [entry] }]

  it('opens at the plan with every set one step lighter', () => {
    const first = start([])
    expect(weights(first)).toEqual([26, 24, 22])
    expect(first.target.backoffStep).toBe(2)
    expect(work(first).every(s => s.r === 6)).toBe(true)
  })

  it('TEST 1: every planned set hit → the whole sequence goes up one step', () => {
    const hist = save([], perform(start([]), [6, 6, 6]))
    expect(weights(start(hist))).toEqual([28, 26, 24])
  })

  for (const [name, reps] of [['TEST 2: last back-off short', [6, 6, 5]], ['TEST 3: middle back-off short', [6, 5, 6]], ['TEST 4: top set short', [5, 6, 6]]]) {
    it(`${name} → the same sequence again`, () => {
      const hist = save([], perform(start([]), reps))
      const next = start(hist)
      expect(next.plan.kind).toBe('hold')
      expect(weights(next)).toEqual([26, 24, 22])
    })
  }

  it('TEST 5: an extra set on top does not count either way', () => {
    const hist = save([], perform(start([]), [6, 6, 6], null, [{ w: 18, r: 3, done: true }]))
    expect(weights(start(hist))).toEqual([28, 26, 24])
  })

  it('a back-off set taken lighter than planned is not the sequence done', () => {
    const lighter = perform(start([]), [6, 6, 6], [26, 24, 20])
    expect(readSession(lighter).ok).toBe(false)
    expect(weights(start(save([], lighter)))).toEqual([26, 24, 22])
    // heavier than planned is fine
    expect(readSession(perform(start([]), [6, 6, 6], [26, 25, 24])).ok).toBe(true)
  })

  it('TEST 7: a failed session retries, and the next clean one moves on', () => {
    let hist = save([], perform(start([]), [6, 6, 6]))             // 26/24/22 clean
    expect(weights(start(hist))).toEqual([28, 26, 24])
    hist = save(hist, perform(start(hist), [6, 6, 5]))             // 28/26/24, last one short
    expect(weights(start(hist))).toEqual([28, 26, 24])
    hist = save(hist, perform(start(hist), [6, 6, 6]))             // clean
    expect(weights(start(hist))).toEqual([30, 28, 26])
    hist = save(hist, perform(start(hist), [6, 6, 5]))             // 30 × 6, 28 × 6, 26 × 5
    expect(weights(start(hist))).toEqual([30, 28, 26])
  })

  it('repeated misses fall into the existing deload, and the back-off sets follow it down', () => {
    let hist = []
    for (let i = 0; i < 3; i++) hist = save(hist, perform(start(hist), [6, 6, 4]))
    const next = start(hist)
    expect(next.plan.kind).toBe('deload')
    const w = weights(next)
    expect(w[0]).toBeLessThan(26)
    expect(w).toEqual(backoffWeights(w[0], 3, 2))
  })

  it('uses the exercise step, whatever it is: a 5 kg lever machine', () => {
    const lever = { ...cfg, weight: 80, inc: 5 }
    const r = { ...routine, ex: [lever] }
    const first = buildSessionEntries({ unit: 'kg', exWeights: {}, routines: [r], workouts: [] }, r)[0]
    expect(weights(first)).toEqual([80, 75, 70])
  })

  it('warm-ups still ramp toward the top set', () => {
    const r = { ...routine, ex: [{ ...cfg, weight: 40, warmupSets: 2 }] }
    const entry = buildSessionEntries({ unit: 'kg', exWeights: {}, routines: [r], workouts: [] }, r)[0]
    const warm = entry.sets.filter(isWarmupRow).map(s => s.w)
    expect(warm.every(w => w < 40)).toBe(true)
    expect(weights(entry)).toEqual([40, 38, 36])
  })

  it('works under double progression too: the top set moves when every set reaches the top of the range', () => {
    const dbl = { ...cfg, prog: 'double', reps: 8, repsMin: 6 }
    const r = { ...routine, ex: [dbl] }
    const st = workouts => ({ unit: 'kg', exWeights: {}, routines: [r], workouts })
    const go = workouts => buildSessionEntries(st(workouts), r)[0]
    let hist = save([], perform(go([]), [7, 7, 6]))
    expect(weights(go(hist))).toEqual([26, 24, 22])
    hist = save(hist, perform(go(hist), [8, 8, 8]))
    const up = go(hist)
    expect(weights(up)).toEqual([28, 26, 24])
    expect(work(up).every(s => s.r === 6)).toBe(true)
  })
})

describe('TEST 8: nothing changes without the switch', () => {
  it('a plan without back-off opens every set at the same weight and stamps no step', () => {
    const cfg = { id: LIFT, sets: 3, reps: 6, weight: 26, inc: 2 }
    const r = { id: 'r', prog: 'linear', ex: [cfg] }
    const entry = buildSessionEntries({ unit: 'kg', exWeights: {}, routines: [r], workouts: [] }, r)[0]
    expect(entry.sets.map(s => s.w)).toEqual([26, 26, 26])
    expect(entry.target.backoffStep).toBeUndefined()
  })
  it('a session without a stamped step reads exactly as before, lighter sets and all', () => {
    const entry = { id: LIFT, target: { sets: 3, reps: 6, weight: 26 }, sets: [26, 24, 20].map(w => ({ w, r: 6, done: true })) }
    expect(readSession(entry).ok).toBe(true)
  })
  it('an assistance machine is left out, where lighter is harder', () => {
    const r = { id: 'r', prog: 'linear', ex: [{ id: LIFT, assisted: true, sets: 3, reps: 6, weight: 30, inc: 5, backoff: true }] }
    const entry = buildSessionEntries({ unit: 'kg', exWeights: {}, routines: [r], workouts: [] }, r)[0]
    expect(entry.sets.map(s => s.w)).toEqual([30, 30, 30])
  })
})

describe('editing a weight mid-session', () => {
  const rows = () => [{ w: 26, r: 6, done: false }, { w: 24, r: 6, done: false }, { w: 22, r: 6, done: false }]
  it('carries a top-set change down the sequence', () => {
    expect(cascadeWeight(rows(), 0, 28, undefined, 2).map(r => r.w)).toEqual([26, 26, 24])
  })
  it('from a back-off set, steps down from there', () => {
    expect(cascadeWeight(rows(), 1, 20, undefined, 2).map(r => r.w)).toEqual([26, 24, 18])
  })
  it('keeps the old flat cascade when the session has no back-off', () => {
    expect(cascadeWeight(rows(), 0, 28).map(r => r.w)).toEqual([26, 28, 28])
  })
  it('with the old weight given, back-off rows still step down from the edited one', () => {
    expect(cascadeWeight(rows(), 0, 28, undefined, 2, { prev: 26 }).map(r => r.w)).toEqual([26, 26, 24])
  })
  it('a logged set in between keeps its place in the sequence', () => {
    const r = rows(); r[1] = { ...r[1], done: true }
    expect(cascadeWeight(r, 0, 30, undefined, 2).map(x => x.w)).toEqual([26, 24, 26])
  })
})

describe('nextPrescription with back-off', () => {
  it('decides only the top set; the rows derive the rest', () => {
    const cfg = { id: LIFT, sets: 3, reps: 6, weight: 26, inc: 2, backoff: true, prog: 'linear' }
    const S = { unit: 'kg', workouts: [{ d: '2026-01-01', entries: [{ id: LIFT, target: { ...cfg, backoffStep: 2 }, sets: [26, 24, 22].map(w => ({ w, r: 6, done: true })) }] }] }
    const p = nextPrescription(S, cfg)
    expect(p.kind).toBe('up')
    expect(p.weight).toBe(28)
  })
})

// Top set, then % back-off (giulioleuci's engine v2, #823 to #825, golden top_set_backoff): the
// back-off sets at a share of the top set and reps of their own, the top set alone deciding.
describe('backoffPctAt / backoffPctOf', () => {
  it('takes the share of the top set on its grid', () => {
    expect(backoffPctAt(100, 90, 2.5)).toBe(90)
    expect(backoffPctAt(102.5, 90, 2.5)).toBe(92.5)
    expect(backoffPctAt(105, 90, 2.5)).toBe(95)
    expect(backoffPctAt(27, 80, 2)).toBe(22)          // a top set off the grid: still a loadable weight
    expect(backoffPctAt(3, 50, 2.5)).toBe(2.5)        // never below a step
    expect(backoffPctAt(0, 90, 2.5)).toBe(0)
  })
  // QA 1.4.7 (build 86): 90 % of a 77.5 kg top set opened at 69.8 kg, "1.15 kg short".
  it('lands on a weight you can load, never on a tenth', () => {
    expect(backoffPctAt(77.5, 90, 5)).toBe(70)
    expect(backoffPctAt(82.5, 90, 5)).toBe(75)
    expect(backoffPctAt(77.5, 90, 2.5)).toBe(70)
    // A sled logged with its own weight (397 lb, 10 lb plates): the top set less whole plates.
    expect(backoffPctAt(397, 90, 10)).toBe(357)
    // The gym's own plates (plates.js dropGrid): the nearest load they make.
    expect(backoffPctAt(77.5, 90, 5, w => Math.floor((w - 20) / 10) * 10 + 20)).toBe(70)
    expect(backoffPctAt(75, 90, 5, w => Math.floor((w - 20) / 10) * 10 + 20)).toBe(70)
    // The dumbbells you own.
    expect(backoffPctAt(24, 80, 2, [10, 12.5, 15, 17.5, 20, 22.5, 24])).toBe(20)
    expect(backoffPctAt(24, 75, 2, [10, 12.5, 15, 17.5, 20, 22.5, 24])).toBe(17.5)
  })
  it('a session at a share builds its back-off rows on the gym\'s plates', () => {
    const S = { unit: 'kg', exWeights: {}, plates: { kg: { 10: 2, 5: 2, 2.5: 2, _ts: 1 } }, workouts: [] }
    const c = { id: LIFT, sets: 3, reps: 5, weight: 77.5, inc: 5, backoff: true, backoffPct: 90 }
    const r = { id: 'r', prog: 'off', ex: [c] }
    const e = buildSessionEntries({ ...S, routines: [r] }, r)[0]
    const w = e.sets.filter(s => !isWarmupRow(s)).map(s => s.w)
    expect(w[0]).toBe(77.5)
    expect(w.slice(1)).toEqual([70, 70])
  })
  it('is only a share when back-off is on and the number makes sense', () => {
    expect(backoffPctOf({ id: LIFT, backoff: true, backoffPct: 90 })).toBe(90)
    expect(backoffPctOf({ id: LIFT, backoffPct: 90 })).toBe(0)
    expect(backoffPctOf({ id: LIFT, backoff: true, backoffPct: 120 })).toBe(0)
    expect(backoffPctOf({ id: LIFT, backoff: true })).toBe(0)
    expect(backoffRepsOf({ id: LIFT, backoff: true, backoffPct: 90, backoffReps: 8 })).toBe(8)
    expect(backoffRepsOf({ id: LIFT, backoff: true, backoffReps: 8 })).toBe(0)
  })
  it('applies to the open back-off rows, both sides of a per-side row', () => {
    const rows = [{ w: 20, r: 5, warmup: true, phase: 'warmup' }, { w: 100, r: 6 }, { w: 100, r: 6, done: true }, { w: 100, r: 6 }]
    expect(applyBackoff(rows, 2.5, 90).map(s => s.w)).toEqual([20, 100, 100, 90])
    expect(applyBackoffReps(rows, 8).map(s => s.r)).toEqual([5, 6, 6, 8])
    const side = applyBackoffReps([makeSideSet({ w: 10, r: 10 }), makeSideSet({ w: 10, r: 10 })], 16)
    expect(side[1].sides.L.r).toBe(8)
  })
})

describe('a routine with % back-off sets, session by session (golden top_set_backoff)', () => {
  const cfg = { id: LIFT, sets: 4, reps: 6, weight: 100, inc: 2.5, backoff: true, backoffPct: 90, backoffReps: 8 }
  const routine = { id: 'r', prog: 'linear', ex: [cfg] }
  const start = (workouts, c = cfg) => buildSessionEntries({ unit: 'kg', exWeights: {}, routines: [{ ...routine, ex: [c] }], workouts }, { ...routine, ex: [c] })[0]
  const work = entry => entry.sets.filter(s => !isWarmupRow(s))
  const rowsOf = entry => work(entry).map(s => `${s.r}@${s.w}`)
  let day = 0
  const run = (outcome, hist) => {
    const e = start(hist)
    const n = work(e).length
    const sets = work(e).map((s, k) => ({ ...s, done: true,
      w: outcome === 'light' ? s.w - 5 : s.w,
      r: outcome === 'bad' ? s.r - 2 : outcome === 'miss' && k === n - 1 ? s.r - 1 : s.r }))
    return [e, [...hist, { d: `2026-02-${String(++day).padStart(2, '0')}`, routineIds: ['r'], entries: [{ ...e, rid: 'r', sets }] }]]
  }

  it('opens with the top set and three back-off sets at 90 % and 8 reps, stamped', () => {
    const e = start([])
    expect(rowsOf(e)).toEqual(['6@100', '8@90', '8@90', '8@90'])
    expect(e.target).toMatchObject({ backoffPct: 90, rowWeights: [100, 90, 90, 90], rowReps: [6, 8, 8, 8] })
    expect(e.target.backoffStep).toBeUndefined()
  })

  it('only the top set decides; a back-off set short of its reps holds nothing back', () => {
    let hist = []
    const seen = []
    for (const o of ['hit', 'miss', 'light', 'bad', 'hit']) { const [e, h] = run(o, hist); seen.push(rowsOf(e)); hist = h }
    expect(seen).toEqual([
      ['6@100', '8@90', '8@90', '8@90'],
      ['6@102.5', '8@92.5', '8@92.5', '8@92.5'],
      ['6@105', '8@95', '8@95', '8@95'],
      // The engine holds 105 after a top set taken 5 kg light; openGym progresses from what was
      // lifted, so 100 × 6 clean earns 102.5 (a deliberate difference, see the port notes).
      ['6@102.5', '8@92.5', '8@92.5', '8@92.5'],
      ['6@102.5', '8@92.5', '8@92.5', '8@92.5'],
    ])
    expect(rowsOf(start(hist))).toEqual(['6@105', '8@95', '8@95', '8@95'])
  })

  it('a back-off set taken lighter than its share does not count as done', () => {
    const e = start([])
    const sets = work(e).map((s, k) => ({ ...s, done: true, w: k === 1 ? 80 : s.w }))
    const read = readSession({ ...e, sets })
    expect(read.reps).toEqual([6, 0, 8, 8])
    expect(read.ok).toBe(true)
    expect(read.low).toBe(6)
  })

  it('keeps the top set’s reps without back-off reps, and steps by the step without a share', () => {
    expect(rowsOf(start([], { ...cfg, backoffReps: undefined }))).toEqual(['6@100', '6@90', '6@90', '6@90'])
    const stepped = start([], { ...cfg, backoffPct: undefined, backoffReps: undefined })
    expect(rowsOf(stepped)).toEqual(['6@100', '6@97.5', '6@95', '6@92.5'])
    expect(stepped.target.backoffStep).toBe(2.5)
    expect(stepped.target.rowWeights).toBeUndefined()
  })

  it('reads as a plain session in an app that only knows the step', () => {
    // An older app reads the rows against target.reps / rowReps with no step-down to check.
    const e = start([])
    expect(e.target.backoffStep).toBeUndefined()
    expect(e.target.rowReps).toEqual([6, 8, 8, 8])
  })

  it('under double progression the top set climbs the range', () => {
    const c = { ...cfg, reps: 8, repsMin: 6 }
    const r2 = { ...routine, prog: 'double', ex: [c] }
    const e = buildSessionEntries({ unit: 'kg', exWeights: {}, routines: [r2], workouts: [] }, r2)[0]
    const sets = work(e).map(s => ({ ...s, done: true }))
    const hist = [{ d: '2026-03-01', routineIds: ['r'], entries: [{ ...e, rid: 'r', sets }] }]
    // The top of the range on the top set: the weight goes up, the top set back to the bottom.
    const next = buildSessionEntries({ unit: 'kg', exWeights: {}, routines: [r2], workouts: hist }, r2)[0]
    expect(rowsOf(next)).toEqual(['6@102.5', '8@92.5', '8@92.5', '8@92.5'])
    hist.push({ d: '2026-03-02', routineIds: ['r'], entries: [{ ...next, rid: 'r', sets: work(next).map(s => ({ ...s, done: true })) }] })
    const third = buildSessionEntries({ unit: 'kg', exWeights: {}, routines: [r2], workouts: hist }, r2)[0]
    expect(rowsOf(third)).toEqual(['7@102.5', '8@92.5', '8@92.5', '8@92.5'])
  })
})

describe('rptBackoffRangeOf', () => {
  it('returns null when unset, zero, or non-finite', () => {
    expect(rptBackoffRangeOf(null)).toBeNull()
    expect(rptBackoffRangeOf({})).toBeNull()
    expect(rptBackoffRangeOf({ rptBoRepsMin: 0, rptBoRepsMax: 0 })).toBeNull()
    expect(rptBackoffRangeOf({ rptBoRepsMin: NaN, rptBoRepsMax: -5 })).toBeNull()
  })

  it('normalizes normal, exact, inverted, single-bound, and lower-than-Set-1 ranges', () => {
    expect(rptBackoffRangeOf({ rptBoRepsMin: 8, rptBoRepsMax: 12 })).toEqual({ repsMin: 8, reps: 12 })
    expect(rptBackoffRangeOf({ rptBoRepsMin: 10, rptBoRepsMax: 10 })).toEqual({ repsMin: 10, reps: 10 })
    expect(rptBackoffRangeOf({ rptBoRepsMin: 12, rptBoRepsMax: 8 })).toEqual({ repsMin: 12, reps: 12 })
    expect(rptBackoffRangeOf({ rptBoRepsMin: 9 })).toEqual({ repsMin: 9, reps: 9 })
    expect(rptBackoffRangeOf({ rptBoRepsMax: 15 })).toEqual({ repsMin: 15, reps: 15 })
    expect(rptBackoffRangeOf({ repsMin: 8, reps: 10, rptBoRepsMin: 4, rptBoRepsMax: 6 })).toEqual({ repsMin: 4, reps: 6 })
  })

  it('aligns to stride 2 for per-side lifts and clamps to [stride, 100]', () => {
    expect(rptBackoffRangeOf({ rptBoRepsMin: 9, rptBoRepsMax: 13 }, 2)).toEqual({ repsMin: 10, reps: 14 })
    expect(rptBackoffRangeOf({ rptBoRepsMin: 1, rptBoRepsMax: 150 }, 1)).toEqual({ repsMin: 1, reps: 100 })
    expect(rptBackoffRangeOf({ rptBoRepsMin: 1, rptBoRepsMax: 101 }, 2)).toEqual({ repsMin: 2, reps: 100 })
  })
})

describe('applyReactiveRpt with separate back-off rep range', () => {
  it('solves Set 1 (6–8) -> Set 2 (8–12) load drop, and holds/drops Set 2 -> Set 3', () => {
    const spec = {
      rirs: [2, 1.5, 1],
      repsMin: 6,
      reps: 8,
      boRepsMin: 8,
      boReps: 12,
      grid: 2.5,
      floor: 20,
    }
    const rows1 = [
      { w: 100, r: 7, rpe: 8, done: true },
      { w: 100, r: 8, done: false },
      { w: 100, r: 8, done: false },
    ]
    const after1 = applyReactiveRpt(rows1, 0, spec)
    expect(after1[1].w).toBe(92.5)
    expect(after1[2].w).toBe(92.5)

    // Set 2 hits 92.5 × 11 @ RPE 8.5 -> predicted at RPE 9 is 10.5 >= 8.6 -> holds 92.5
    const rows2Hold = [
      after1[0],
      { ...after1[1], r: 11, rpe: 8.5, done: true },
      after1[2],
    ]
    expect(applyReactiveRpt(rows2Hold, 1, spec)[2].w).toBe(92.5)

    // Set 2 grinds 92.5 × 8 @ RPE 8.5 -> predicted at RPE 9 is 7.5 < 8.6 -> drops below 92.5
    const rows2Drop = [
      after1[0],
      { ...after1[1], r: 8, rpe: 8.5, done: true },
      after1[2],
    ]
    expect(applyReactiveRpt(rows2Drop, 1, spec)[2].w).toBeLessThan(92.5)
  })

  it('handles exact boMin === boMax target, boMax < repsMin without raising, calisthenics (bw > 0), and per-side isSideSet', () => {
    // Exact target 10–10
    const exactOut = applyReactiveRpt(
      [{ w: 100, r: 6, rpe: 8, done: true }, { w: 100, r: 10, done: false }],
      0,
      { rirs: [2, 1], repsMin: 5, reps: 8, boRepsMin: 10, boReps: 10, grid: 2.5, floor: 20 }
    )
    expect(exactOut[1].w).toBeLessThan(100)

    // Lower back-off range than Set 1 holds weight (never raises)
    const lowerOut = applyReactiveRpt(
      [{ w: 100, r: 10, rpe: 8, done: true }, { w: 100, r: 4, done: false }],
      0,
      { rirs: [2, 1], repsMin: 8, reps: 12, boRepsMin: 4, boReps: 6, grid: 2.5, floor: 20 }
    )
    expect(lowerOut[1].w).toBe(100)

    // Calisthenics system mass (bw > 0)
    const bwOut = applyReactiveRpt(
      [{ w: 20, r: 6, rpe: 8, done: true }, { w: 20, r: 8, done: false }],
      0,
      { rirs: [2, 1.5], repsMin: 5, reps: 8, boRepsMin: 8, boReps: 12, grid: 2.5, floor: 0, bw: 80 }
    )
    expect(bwOut[1].w).toBeLessThan(20)
    expect(bwOut[1].w).toBeGreaterThanOrEqual(0)

    // Per-side isSideSet divides boRepsMin/boReps by 2 per limb
    const side0 = { ...makeSideSet({ w: 24, r: 12 }), sides: { L: { w: 24, r: 6, rpe: 8, done: true }, R: { w: 24, r: 6, rpe: 8, done: true } }, done: true }
    const side1 = makeSideSet({ w: 24, r: 16 })
    const sideOut = applyReactiveRpt(
      [side0, side1],
      0,
      { rirs: [2, 1.5], repsMin: 12, reps: 16, boRepsMin: 16, boReps: 24, grid: 2, floor: 0 }
    )
    expect(sideOut[1].sides.L.w).toBeLessThan(24)
    expect(sideOut[1].sides.R.w).toBe(sideOut[1].sides.L.w)
  })

  it('produces bit-for-bit identical output when boRepsMin/boReps are absent', () => {
    const rows = [
      { w: 100, r: 6, rpe: 8, done: true },
      { w: 100, r: 6, done: false },
      { w: 100, r: 6, done: false },
    ]
    const baseSpec = { rirs: [2, 1, 0], repsMin: 6, reps: 10, grid: 2.5, floor: 20 }
    const withNulls = { ...baseSpec, boRepsMin: undefined, boReps: undefined }
    expect(applyReactiveRpt(rows, 0, withNulls)).toEqual(applyReactiveRpt(rows, 0, baseSpec))
  })
})
