// Back-off sets: every work set one weight step lighter than the one before it — with a 2 kg
// step, a plan of 3 × 6 @ 26 kg trains as 26 → 24 → 22. The step is the exercise's own
// progression step (cfg.inc, "Step" in its settings), so dumbbells drop by the 2 kg the rack
// goes up in and a lever machine by its 5 kg, without a second number to keep in line.
//
// Only the first set's weight is planned and progressed; the others are derived from it every
// time a session is built, so a raise of the top set carries the whole sequence with it
// (26/24/22 → 28/26/24). Whether it is raised is the ordinary policy's call, which already
// reads every planned set: one back-off set short of its reps holds the whole sequence.
//
// Imports nothing from history.js or progression.js — both import this module.
import { isWarmupRow, isSideSet, isFailureSet, syncSideAggregate } from './workout-model.ts'
import { defaultIncrement, isAssisted } from './exercises.ts'
import { ownedDown } from './dumbbells.ts'
import { snapDown } from './warmup-snap.js'

const round1 = v => Math.round(v * 10) / 10
// To the gram, so a 1.25 step multiplied out leaves no float dust (progression.js roundToStep).
const tidy = v => Math.round(v * 1000) / 1000 + 0
const stepPlaces = step => {
  const s = String(Number(step) || 0)
  const i = s.indexOf('.')
  return i < 0 || /e/i.test(s) ? 1 : Math.min(3, Math.max(1, s.length - i - 1))
}
const roundToStep = (v, step) => { const p = 10 ** stepPlaces(step); return Math.round(v * p) / p + 0 }
const tidy3 = v => Math.round(v * 1000) / 1000

/** Whether a plan asks for back-off sets. Off unless switched on, so every plan saved before
 *  this field existed builds exactly as it did. A pyramid owns each set already, a rest-pause
 *  trains one work set, and `rpt` runs its own percentage back-offs, so none of them use this. */
export function isBackoff(cfg) {
  return !!cfg && cfg.backoff === true && (cfg.mode || 'reps') === 'reps'
    && cfg.prog !== 'rpt'
    && !(Array.isArray(cfg.pyramid) && cfg.pyramid.length)
    && cfg.intensifier?.type !== 'restpause'
}

/**
 * The weight of work set `k` (0 = the top set) below a top set of `top`. The same grid rule a
 * stepper tap uses: a top set on the step's grid lands every back-off set on it, one typed off
 * the grid steps down from where it is. Never below one step — an empty bar is not a set — and
 * never above the top set itself.
 */
export function backoffAt(top, k, step) {
  const t = Number(top) || 0
  const s = Number(step) || 0
  if (!(t > 0) || !(s > 0) || !(k > 0)) return t
  const raw = t - k * s
  const onGrid = Math.abs(t - Math.round(t / s) * s) <= 0.1
  const v = onGrid ? round1(Math.round(raw / s) * s) : round1(raw)
  return Math.max(Math.min(t, s), v)
}

/** The step back-off sets use: the exercise's own (cfg.inc), else its default — the same
 *  number progression.js's weightIncrement gives, and 0 where back-off sets do not apply. An
 *  assistance machine is left out: less load is harder there, so "lighter" is the wrong way. */
export function backoffStepOf(cfg, unit) {
  if (!isBackoff(cfg) || isAssisted(cfg)) return 0
  return cfg.inc > 0 ? cfg.inc : defaultIncrement(cfg.id, unit)
}

// Top set, then % back-off (giulioleuci's engine v2, #823 to #825): every back-off set at
// `backoffPct` % of the top set, "100 → 90 → 90 → 90", optionally at reps of their own
// (`backoffReps`). Both are optional slot fields: a plan without them steps down by the step as
// above, and an app from before them reads such a plan that way too.
export const BACKOFF_PCT_MIN = 30
export const BACKOFF_PCT_MAX = 99
/** A plan's back-off share in percent, or 0 for none (then the sets step down by the step). */
export function backoffPctOf(cfg) {
  if (!isBackoff(cfg) || isAssisted(cfg)) return 0
  const p = Number(cfg.backoffPct)
  return Number.isFinite(p) && p >= BACKOFF_PCT_MIN && p <= BACKOFF_PCT_MAX ? p : 0
}
/** A plan's back-off reps, or 0 when the back-off sets keep the top set's reps. */
export function backoffRepsOf(cfg) {
  if (!backoffPctOf(cfg)) return 0
  const r = Number(cfg.backoffReps)
  return Number.isInteger(r) && r >= 1 && r <= 100 ? r : 0
}
/**
 * A back-off set's weight at `pct` % of a top set of `top`, on something you can load (QA 1.4.7:
 * 90 % of 77.5 opened at 69.8 kg, "1.15 kg short"). `grid` is what warm-ups and drop sets snap to
 * (plates.js dropGrid): the gym's own plates or the dumbbells and stack it owns (a function or a
 * list), the nearest load they make; without one, the step. On the step, the
 * nearer of two loadable weights: a multiple of the step, or the top set less whole steps, which a
 * top set typed off the grid (a sled with its own weight) can always be stripped to. Never below
 * one step, never above the top set.
 */
export function backoffPctAt(top, pct, step, grid = null) {
  const t = Number(top) || 0
  const s = Number(step) || 0
  const p = Number(pct) || 0
  if (!(t > 0) || !(p > 0)) return t
  const raw = t * p / 100
  let v
  if (typeof grid === 'function' || (Array.isArray(grid) && grid.length)) {
    // The nearer of the load at or under the share and the next one up (one step further on).
    const down = snapDown(raw, grid)
    const up = s > 0 ? snapDown(raw + s, grid) : down
    v = up > raw && up - raw < raw - down ? up : down
  }
  else if (s > 0) {
    const onStep = tidy(Math.round(raw / s) * s)
    const fromTop = tidy(t - Math.round((t - raw) / s) * s)
    v = Math.abs(fromTop - raw) < Math.abs(onStep - raw) - 1e-9 ? fromTop : onStep
  } else v = round1(raw)
  return Math.min(t, Math.max(s > 0 ? Math.min(t, s) : 0, v))
}

/** The planned weights for `n` work sets: "26 → 24 → 22". */
export function backoffWeights(top, n, step) {
  return Array.from({ length: Math.max(0, n) }, (_, k) => backoffAt(top, k, step))
}

/**
 * Step the open work rows of a freshly built entry down from its first work row. Warm-ups are
 * left alone (they ramp toward the top set), a logged row is never rewritten, and a per-side
 * row steps both limbs. `grid` is the loadable grid a % back-off lands on (backoffPctAt).
 */
export function applyBackoff(rows, step, pct = 0, grid = null) {
  if (!(step > 0)) return rows
  const first = rows.find(r => !isWarmupRow(r))
  const top = first ? Number(first.w) || 0 : 0
  if (!(top > 0)) return rows
  let k = -1
  return rows.map(row => {
    if (isWarmupRow(row)) return row
    k++
    if (k === 0) return row
    const w = pct > 0 ? backoffPctAt(top, pct, step, grid) : backoffAt(top, k, step)
    if (isSideSet(row)) {
      const side = s => (s.done ? s : { ...s, w })
      return syncSideAggregate({ ...row, sides: { L: side(row.sides.L), R: side(row.sides.R) } })
    }
    return row.done ? row : { ...row, w }
  })
}

/**
 * Nearest loadable back-off weight at or under `prev` for a target `raw` (`top * (1 - pct/100)`),
 * over an owned list (dumbbells or machine stack), a custom plate-loader function (`plates.js`
 * backoffGrid), or a numeric step. Ties break to the heavier load; only when nearest rounding
 * lands right back on `prev` does it step down by one increment, while never crossing under
 * `floor` (the empty bar) or the lightest loadable step/bell/pin, and never above `prev`.
 */
export function snapBackoff(raw, prev, grid = 2.5, floor = 0, { allowZero = false } = {}) {
  const p = Number(prev) || 0
  if (!(p > 0)) return 0
  const fl = Math.max(0, Number(floor) || 0)
  const canZero = allowZero === true && !(fl > 0)
  const r = Math.min(p, Math.max(0, Number(raw) || 0))

  if (Array.isArray(grid) && grid.length) {
    const pos = grid.filter(x => x > 0 && x <= p + 1e-6 && (fl > 0 ? x >= fl - 1e-6 : true))
    const cands = canZero ? [0, ...pos] : pos
    if (!cands.length) return p
    let w = cands.reduce((best, x) => {
      const dx = Math.abs(x - r), db = Math.abs(best - r)
      return dx < db - 1e-6 || (Math.abs(dx - db) <= 1e-6 && x > best) ? x : best
    }, cands[0])
    if (w >= p - 1e-6) {
      const down = ownedDown(cands, p)
      if (down != null) w = down
    }
    return tidy3(Math.min(p, w))
  }

  if (typeof grid === 'function') {
    const minW = Math.min(p, fl)
    const w = Number(grid(r, p))
    if (!Number.isFinite(w) || (canZero ? w < 0 : !(w > 0))) return minW > 0 ? minW : p
    return tidy3(Math.max(minW, Math.min(p, w)))
  }

  const step = Number(grid) > 0 ? Number(grid) : 2.5
  const minW = Math.min(p, fl > 0 ? fl : (canZero ? 0 : step))
  const low = roundToStep(Math.floor(r / step) * step, step)
  const high = roundToStep(Math.ceil(r / step) * step, step)
  const cands = [...new Set([low, high])].filter(x => x <= p + 1e-6)
  let w = cands.length
    ? cands.reduce((best, x) => (Math.abs(x - r) < Math.abs(best - r) - 1e-6 || (Math.abs(Math.abs(x - r) - Math.abs(best - r)) <= 1e-6 && x > best) ? x : best), cands[0])
    : roundToStep(p - step, step)
  if (w >= p - 1e-6) {
    const onGrid = Math.abs(p - Math.round(p / step) * step) <= Math.min(0.1, step / 4) + 1e-9
    w = onGrid ? roundToStep(Math.round((p - step) / step) * step, step) : roundToStep(p - step, step)
  }
  return roundToStep(Math.max(minW, Math.min(p, w)), step)
}

export const RPT_RAMPS = ['8-9-10', '9-9-10', '9-9-9']
export const RPT_DEFAULT_RAMP = '8-9-10'
export const RPT_RIR_MIN = 0
export const RPT_RIR_MAX = 4

export const clampRptRir = v => {
  const n = Number(v)
  if (!Number.isFinite(n)) return 1
  return Math.max(RPT_RIR_MIN, Math.min(RPT_RIR_MAX, Math.round(n * 2) / 2))
}

export function defaultRptRirs(count) {
  const n = Math.max(0, Math.round(Number(count)) || 0)
  if (n === 0) return []
  if (n === 1) return [1]
  if (n === 2) return [1, 0]
  return [2, ...Array(n - 2).fill(1), 0]
}

export function rptRampOf(cfg) {
  return RPT_RAMPS.includes(cfg?.rptRamp) ? cfg.rptRamp : RPT_DEFAULT_RAMP
}

/**
 * Planned effort per work set in internal RIR (RPE 8 = 2, RPE 9 = 1, RPE 10 = 0), scaled to `count` sets.
 * Accepts a config/spec carrying custom `rptRir` (or `rirs`), a legacy `rptRamp` string, or defaults:
 *   - 1 set:  [1]           (RPE 9)
 *   - 2 sets: [1, 0]        (RPE 9 -> 10)
 *   - 3 sets: [2, 1, 0]     (RPE 8 -> 9 -> 10)
 *   - 4+ sets:[2, 1, .., 0] (RPE 8 -> 9 -> .. -> 10)
 */
export function rptTargetRirs(count, cfgOrRamp = RPT_DEFAULT_RAMP) {
  const n = Math.max(0, Math.round(Number(count)) || 0)
  if (n === 0) return []
  if (Array.isArray(cfgOrRamp) && cfgOrRamp.length) {
    const clean = cfgOrRamp.map(clampRptRir)
    if (clean.length >= n) return clean.slice(0, n)
    return [...clean, ...Array(n - clean.length).fill(clean[clean.length - 1])]
  }
  if (cfgOrRamp && typeof cfgOrRamp === 'object') {
    const arr = Array.isArray(cfgOrRamp.rptRir) ? cfgOrRamp.rptRir : Array.isArray(cfgOrRamp.rirs) ? cfgOrRamp.rirs : null
    if (arr && arr.length) {
      const clean = arr.map(clampRptRir)
      if (clean.length >= n) return clean.slice(0, n)
      return [...clean, ...Array(n - clean.length).fill(clean[clean.length - 1])]
    }
    if (typeof cfgOrRamp.rptRamp === 'string') return rptTargetRirs(n, cfgOrRamp.rptRamp)
    if (typeof cfgOrRamp.ramp === 'string') return rptTargetRirs(n, cfgOrRamp.ramp)
    return defaultRptRirs(n)
  }
  if (cfgOrRamp === '9-9-9') return Array(n).fill(1)
  if (cfgOrRamp === '9-9-10') return n === 1 ? [1] : [...Array(n - 1).fill(1), 0]
  return defaultRptRirs(n)
}

export function isDefaultRptRirs(rirs, count) {
  const n = Math.max(1, Math.round(Number(count)) || (Array.isArray(rirs) ? rirs.length : 1))
  const a = rptTargetRirs(n, rirs)
  const d = defaultRptRirs(n)
  return a.length === d.length && a.every((v, i) => Math.abs(v - d[i]) < 1e-6)
}

/**
 * Optional separate rep range for `rpt` back-off sets (Sets 2+), stored as flat slot keys
 * `rptBoRepsMin` / `rptBoRepsMax`. Returns `null` when neither bound is a positive finite number.
 * Explicitly allows `repsMin === reps` (an exact rep target).
 */
export function rptBackoffRangeOf(cfg, stride = 1) {
  if (!cfg || typeof cfg !== 'object') return null
  const step = Number.isInteger(stride) && stride > 0 ? stride : 1
  const rawMin = Number(cfg.rptBoRepsMin)
  const rawMax = Number(cfg.rptBoRepsMax)
  const hasMin = Number.isFinite(rawMin) && rawMin > 0
  const hasMax = Number.isFinite(rawMax) && rawMax > 0
  if (!hasMin && !hasMax) return null
  const maxAllowed = Math.floor(100 / step) * step
  const norm = v => Math.min(maxAllowed, Math.max(step, Math.ceil(Math.max(1, Math.round(v)) / step) * step))
  const repsMin = norm(hasMin ? rawMin : rawMax)
  const reps = Math.max(repsMin, norm(hasMax ? rawMax : rawMin))
  return { repsMin, reps }
}

const setRirOf = s =>
  !s ? null : s.rir != null ? Number(s.rir) : s.rpe != null ? 10 - Number(s.rpe) : isFailureSet(s) ? 0 : null

/**
 * Compute the working weight for the next set from a completed set's load, reps, and effort.
 *
 * Keeps `w` unchanged whenever predicted reps at `nextRir` (accounting for acute inter-set fatigue
 * and the effort headroom between `loggedRir` and `nextRir`) remain safely above `repsMin`. When
 * staying at `w` would land on or below `repsMin`, drops onto `grid` via `snapBackoff` to bring the
 * next set back into the middle of `[repsMin, repsMax]` at `nextRir`. Never raises above `w`.
 */
export function reactiveNextWeight(
  { w, r, rir } = {},
  { currentRir = 2, nextRir = 1, repsMin = 6, repsMax = 10, grid = 2.5, floor = 0, bw = 0 } = {}
) {
  const weight = Number(w) || 0
  const reps = Number(r) || 0
  if (!(weight > 0) || !(reps > 0)) return Math.max(0, weight)
  const minR = Math.max(1, Number(repsMin) || 6)
  const maxR = Math.max(minR, Number(repsMax) || minR)
  const loggedRir = rir != null && Number.isFinite(Number(rir))
    ? Math.max(0, Number(rir))
    : Math.max(0, Number(currentRir) || 0)
  const targetRir = Math.max(0, Number(nextRir) || 0)
  const fatigueReps = loggedRir <= 0.5 ? 2.0 : loggedRir <= 1 ? 1.4 : 1.0
  const predictedReps = reps + (loggedRir - targetRir) - fatigueReps
  const span = maxR - minR
  const cushion = span <= 0 ? 0 : Math.min(0.6, Math.max(0.25, span * 0.5))
  if (predictedReps >= minR + cushion - 1e-9) return weight

  const nextFailReps = Math.max(1, reps + loggedRir - fatigueReps)
  const aimReps = span > 0 ? Math.min(maxR, Math.max(minR + Math.min(1, span), (minR + maxR) / 2)) : minR
  const bodyW = Number(bw) > 0 ? Number(bw) : 0
  if (bodyW > 0) {
    const totalW = bodyW + weight
    const e1rmNext = totalW * (1 + nextFailReps / 30)
    const totalRaw = Math.max(totalW * 0.65, e1rmNext / (1 + (aimReps + targetRir) / 30))
    const raw = Math.max(0, totalRaw - bodyW)
    return snapBackoff(raw, weight, grid, floor, { allowZero: !(Number(floor) > 0) })
  }
  const e1rmNext = weight * (1 + nextFailReps / 30)
  const raw = Math.max(weight * 0.65, e1rmNext / (1 + (aimReps + targetRir) / 30))
  return snapBackoff(raw, weight, grid, floor)
}

/**
 * Adjust open, non-manual work sets after completed work row `fromIdx` using `reactiveNextWeight`.
 * Stops propagating if a later work row is already `done` (that completed row owns anything below it).
 */
export function applyReactiveRpt(rows, fromIdx, spec, side) {
  if (!Array.isArray(rows) || !spec) return rows
  const source = rows[fromIdx]
  if (!source || isWarmupRow(source)) return rows
  const workIndices = []
  for (let i = 0; i < rows.length; i++) {
    if (!isWarmupRow(rows[i])) workIndices.push(i)
  }
  const pos = workIndices.indexOf(fromIdx)
  if (pos < 0 || pos >= workIndices.length - 1) return rows
  const rirs = rptTargetRirs(workIndices.length, spec)
  const currentRir = rirs[pos]
  const nextRir = rirs[pos + 1]
  const next = rows.slice()

  if (isSideSet(source)) {
    const limbs = side ? [side] : ['L', 'R']
    const hasBo = Number(spec.boRepsMin) > 0 && Number(spec.boReps) > 0
    const minR = Math.max(1, (hasBo ? Number(spec.boRepsMin) : (Number(spec.repsMin) || 12)) / 2)
    const maxR = Math.max(minR, (hasBo ? Number(spec.boReps) : (Number(spec.reps) || minR * 2)) / 2)
    for (const key of limbs) {
      const srcSide = source.sides?.[key]
      if (!srcSide || !srcSide.done || !(Number(srcSide.w) > 0)) continue
      const nextW = reactiveNextWeight(
        { w: srcSide.w, r: srcSide.r, rir: setRirOf(srcSide) },
        { currentRir, nextRir, repsMin: minR, repsMax: maxR, grid: spec.grid, floor: spec.floor }
      )
      for (let p = pos + 1; p < workIndices.length; p++) {
        const idx = workIndices[p]
        const row = next[idx]
        if (!isSideSet(row)) continue
        const curSide = row.sides?.[key]
        if (!curSide || curSide.done) break
        if (curSide.weightOrigin === 'manual') continue
        next[idx] = syncSideAggregate({
          ...row,
          sides: { ...row.sides, [key]: { ...curSide, w: nextW } },
        })
      }
    }
    return next
  }

  const srcW = Number(source.w) || 0
  const allowZeroSource = (Number(spec.bw) > 0 || spec.canZeroManual === true) && Number(source.w) === 0 && Number(source.r) > 0
  if (!source.done || (!(srcW > 0) && !allowZeroSource)) return rows
  const hasBo = Number(spec.boRepsMin) > 0 && Number(spec.boReps) > 0
  const minR = Math.max(1, hasBo ? Number(spec.boRepsMin) : (Number(spec.repsMin) || 6))
  const maxR = Math.max(minR, hasBo ? Number(spec.boReps) : (Number(spec.reps) || minR))
  const nextW = reactiveNextWeight(
    { w: srcW, r: source.r, rir: setRirOf(source) },
    { currentRir, nextRir, repsMin: minR, repsMax: maxR, grid: spec.grid, floor: spec.floor, bw: spec.bw }
  )
  for (let p = pos + 1; p < workIndices.length; p++) {
    const idx = workIndices[p]
    const row = next[idx]
    if (isSideSet(row)) continue
    if (row.done) break
    if (row.weightOrigin === 'manual') continue
    next[idx] = { ...row, w: nextW }
  }
  return next
}

/** The open back-off rows (every work row after the first) at `reps`; a per-side row splits them. */
export function applyBackoffReps(rows, reps) {
  if (!(reps > 0)) return rows
  let k = -1
  return rows.map(row => {
    if (isWarmupRow(row)) return row
    k++
    if (k === 0) return row
    if (isSideSet(row)) {
      const side = s => (s.done ? s : { ...s, r: reps / 2 })
      return syncSideAggregate({ ...row, sides: { L: side(row.sides.L), R: side(row.sides.R) } })
    }
    return row.done ? row : { ...row, r: reps }
  })
}
