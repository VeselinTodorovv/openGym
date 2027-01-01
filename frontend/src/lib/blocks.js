// Stateless Training Blocks & Lift Targets engine (fork-owned, stored under S.forkBlocks).
//
// Design assumptions:
// - Top-set evaluation selects the first completed work reps set at the session's heaviest weight
//   (skipping warm-up rows and lighter ramp-up / unmarked warm-up sets, keeping the first set on
//   weight ties, and ignoring lighter back-off sets — matching this fork's `rpt` progression).
//   Warm-up rows and later sets at equal or lighter weight are never used for baseline, peak,
//   e1RM progress, hit detection, exposure, or stall checks.
// - No derived state (status, baseline, peak, progress, hit, stall hints) is persisted. Everything
//   is computed on read from S.workouts and S.bodyweight.
// - e1RM strictly reuses `estimate1RM(..., 'weighted', rir)` and `oneRmRepsOf` from lib/onerm.ts
//   so RIR = 10 - maxRpe is honored without introducing a new formula.
// - Plain top-level S.forkBlocks array: no sync-merge.ts, types/sync.ts, api/, or backup-sane.js
//   changes. Readers tolerate missing, non-array, null, or malformed block/target records.
import { todayISO, uid } from './format.ts'
import { estimate1RM, oneRmRepsOf, WEIGHTED_REP_CAP } from './onerm.ts'
import { rirOf } from './effort.ts'
import { isSideSet, phaseForSet, modeForSet } from './workout-model.ts'
import { entryExcluded, entryRoutineId, workoutAt, modeOf, isPerSide, sideReps } from './history.ts'
import { isAssisted } from './exercises.ts'
import { weightIncrement } from './progression.ts'
import { exView, exUnitOf, profileUnit, shownWeight, storedWeight } from './ex-unit.js'
import { currentDbLoad, entryAs } from './dumbbells.ts'
import { entryContext, matchesContext, brandAt } from './gym-split.js'
import { isRptCalisthenics, rptBodyLoadFor, bodyweightFor } from './bw-load.js'
import { bodyweightAt } from './bodyweight.js'

export const BLOCK_1_DEFAULTS = {
  name: 'Block 1',
  startDate: '2027-01-04',
  endDate: '2027-03-28',
  closedAt: null,
  note: '',
  targets: [],
}

export const BASELINE_LOOKBACK_DAYS = 30
export const LOW_EXPOSURE_DAYS = 21
export const LOW_EXPOSURE_MIN = 2
export const STALL_MIN_SESSIONS = 4
export const STALL_MIN_SPAN_DAYS = 21
export const STALL_FACTOR = 1.02
export const BEHIND_MIN_DAYS = 28
export const BEHIND_MIN_SESSIONS = 3
export const PACE_TOLERANCE = 0.10
export const HIT_WEIGHT_TOLERANCE = 0.05
export const BW_HINT_MAX_GAP_DAYS = 14
export const BW_PACE_MAX_ABS = 5
export const BW_PACE_MIN_WEIGHINS = 3
export const BW_PACE_MIN_SPAN_DAYS = 14
export const BW_PACE_MIN_CENTER_GAP_DAYS = 7
export const MAX_BLOCK_WEIGHT = 10000
export { WEIGHTED_REP_CAP, storedWeight }

const DAY_MS = 86400000
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/
const EPS = 1e-9

const noonMs = iso => Date.parse(iso + 'T12:00:00Z')
const round1 = n => {
  if (!Number.isFinite(n)) return null
  const r = Math.round(n * 10) / 10
  return Number.isFinite(r) ? r + 0 : null
}
const round2 = n => {
  if (!Number.isFinite(n)) return null
  const r = Math.round(n * 100) / 100
  return Number.isFinite(r) ? r + 0 : null
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const minISO = (a, b) => (a <= b ? a : b)

/** Sanitizes an optional weekly bodyweight pace bound (in profile unit/wk, clamped to [-5, 5]). */
export function normBwRate(v) {
  if (v == null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return round2(clamp(n, -BW_PACE_MAX_ABS, BW_PACE_MAX_ABS))
}

/** True when `v` is a valid calendar ISO date string (`YYYY-MM-DD`). */
export function isIsoDate(v) {
  if (typeof v !== 'string' || !ISO_RE.test(v)) return false
  const t = noonMs(v)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v
}

/** Whole calendar days from `isoA` to `isoB` (`isoB - isoA`), using UTC noon (DST-safe). */
export function dayDiff(isoA, isoB) {
  return Math.round((noonMs(isoB) - noonMs(isoA)) / DAY_MS)
}

/** `iso` shifted by `delta` calendar days, using UTC noon (DST-safe). */
export function shiftDays(iso, delta) {
  return new Date(noonMs(iso) + delta * DAY_MS).toISOString().slice(0, 10)
}

/** Accepts a valid ISO date string or finite epoch ms and returns an ISO date string, else null. */
export function normClosedDate(v) {
  if (isIsoDate(v)) return v
  if (typeof v === 'number' && Number.isFinite(v)) {
    const d = new Date(v)
    if (Number.isFinite(d.getTime())) return d.toISOString().slice(0, 10)
  }
  return null
}

/**
 * Sanitizes `target.baselineOverride`:
 * - `{ w, r, rpe? }`: weight (in S.unit, >= 0), reps (>= 1), optional RPE (1..10).
 * - finite number > 0: preserved defensively as a stored e1RM value in S.unit.
 * - anything else: null.
 */
export function normBaselineOverride(v) {
  if (v == null) return null
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 && v <= MAX_BLOCK_WEIGHT ? v : null
  if (typeof v !== 'object' || Array.isArray(v)) return null
  const w = Number(v.w)
  const r = Math.round(Number(v.r))
  if (!Number.isFinite(w) || w < 0 || w > MAX_BLOCK_WEIGHT || !Number.isFinite(r) || r < 1) return null
  let rpe = null
  if (v.rpe != null && v.rpe !== '') {
    const rv = Number(v.rpe)
    if (!Number.isFinite(rv) || rv < 1 || rv > 10) return null
    rpe = rv
  }
  return rpe != null ? { w, r, rpe } : { w, r }
}

/** Sanitizes one target record; returns null if malformed. */
export function normTarget(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const exId = typeof raw.exId === 'string' ? raw.exId.trim() : ''
  if (!id || !exId) return null
  const targetW = Number(raw.targetW)
  const targetReps = Math.round(Number(raw.targetReps))
  if (!Number.isFinite(targetW) || targetW < 0 || targetW > MAX_BLOCK_WEIGHT) return null
  if (!Number.isFinite(targetReps) || targetReps < 1) return null
  let maxRpe = null
  if (raw.maxRpe != null && raw.maxRpe !== '') {
    const rpe = Number(raw.maxRpe)
    if (!Number.isFinite(rpe) || rpe < 1 || rpe > 10) return null
    maxRpe = rpe
  }
  const gymId = typeof raw.gymId === 'string' && raw.gymId.trim() ? raw.gymId.trim() : null
  const routineId = typeof raw.routineId === 'string' && raw.routineId.trim() ? raw.routineId.trim() : null
  const baselineOverride = normBaselineOverride(raw.baselineOverride)
  return { id, exId, gymId, routineId, targetW, targetReps, maxRpe, baselineOverride }
}

/** Sanitizes one block record; returns null if malformed. */
export function normBlock(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id) return null
  if (!isIsoDate(raw.startDate) || !isIsoDate(raw.endDate)) return null
  if (raw.startDate > raw.endDate) return null
  const name = raw.name != null ? String(raw.name).trim() : ''
  const note = raw.note != null ? String(raw.note).trim() : ''
  const closedAt = normClosedDate(raw.closedAt)
  let bwRateMin = normBwRate(raw.bwRateMin)
  let bwRateMax = normBwRate(raw.bwRateMax)
  if (bwRateMin != null && bwRateMax != null && bwRateMin > bwRateMax) {
    [bwRateMin, bwRateMax] = [bwRateMax, bwRateMin]
  }
  const targets = Array.isArray(raw.targets) ? raw.targets.map(normTarget).filter(Boolean) : []
  return { id, name, startDate: raw.startDate, endDate: raw.endDate, closedAt, note, bwRateMin, bwRateMax, targets }
}

/** Returns all valid training blocks from `S.forkBlocks` (never throws on malformed input). */
export function blocksOf(S) {
  return (Array.isArray(S?.forkBlocks) ? S.forkBlocks : []).map(normBlock).filter(Boolean)
}

/**
 * Computes e1RM for a `baselineOverride` using `estimate1RM(..., 'weighted', rir)` from onerm.ts.
 * Weight in `{ w, r, rpe? }` is stored in S.unit unless `inDisplayUnit` is true.
 */
export function baselineOverrideE1rm(S, exId, override, { inDisplayUnit = false } = {}) {
  const norm = normBaselineOverride(override)
  if (norm == null) return null
  if (typeof norm === 'number') {
    const val = inDisplayUnit ? norm : shownWeight(S, exId, norm)
    return Number.isFinite(val) && val > 0 ? round1(val) : null
  }
  if (isAssisted(exId)) return null
  const V = exView(S, exId)
  const dispW = inDisplayUnit ? norm.w : shownWeight(S, exId, norm.w)
  const bwLoad = isRptCalisthenics(exId, V) ? bodyweightFor(null, V) : 0
  const rir = norm.rpe != null ? Math.max(0, 10 - norm.rpe) : 0
  return estimate1RM(dispW + bwLoad, norm.r, 'weighted', rir)
}

// ---- Pure state-draft CRUD helpers (for Zustand update(s => ...)) ----

function ensureBlocks(S) {
  if (!Array.isArray(S.forkBlocks)) S.forkBlocks = []
  return S.forkBlocks
}

export function addBlock(S, input = {}) {
  const draft = {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : uid(),
    name: input.name != null ? String(input.name).trim() : BLOCK_1_DEFAULTS.name,
    startDate: input.startDate ?? BLOCK_1_DEFAULTS.startDate,
    endDate: input.endDate ?? BLOCK_1_DEFAULTS.endDate,
    closedAt: input.closedAt ?? null,
    note: input.note != null ? String(input.note).trim() : '',
    bwRateMin: input.bwRateMin ?? null,
    bwRateMax: input.bwRateMax ?? null,
    targets: Array.isArray(input.targets) ? input.targets.map(normTarget).filter(Boolean) : [],
  }
  const clean = normBlock(draft)
  if (!clean) return null
  ensureBlocks(S).push(clean)
  return clean
}

export function updateBlock(S, blockId, patch = {}) {
  if (!Array.isArray(S?.forkBlocks)) return null
  const idx = S.forkBlocks.findIndex(b => b && b.id === blockId)
  if (idx < 0) return null
  const cur = S.forkBlocks[idx]
  const merged = {
    ...cur,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
    ...(patch.endDate !== undefined ? { endDate: patch.endDate } : {}),
    ...(patch.note !== undefined ? { note: patch.note } : {}),
    ...(patch.closedAt !== undefined ? { closedAt: patch.closedAt } : {}),
    ...(patch.bwRateMin !== undefined ? { bwRateMin: patch.bwRateMin } : {}),
    ...(patch.bwRateMax !== undefined ? { bwRateMax: patch.bwRateMax } : {}),
  }
  const clean = normBlock(merged)
  if (!clean) return null
  S.forkBlocks[idx] = clean
  return clean
}

export function closeBlock(S, blockId, date = todayISO()) {
  const d = normClosedDate(date)
  if (!d) return null
  return updateBlock(S, blockId, { closedAt: d })
}

export function reopenBlock(S, blockId) {
  return updateBlock(S, blockId, { closedAt: null })
}

export function deleteBlock(S, blockId) {
  if (!Array.isArray(S?.forkBlocks)) return false
  const before = S.forkBlocks.length
  S.forkBlocks = S.forkBlocks.filter(b => b && b.id !== blockId)
  if (!S.forkBlocks.length) delete S.forkBlocks
  return (S.forkBlocks?.length ?? 0) !== before
}

export function upsertTarget(S, blockId, target) {
  if (!Array.isArray(S?.forkBlocks)) return null
  const idx = S.forkBlocks.findIndex(b => b && b.id === blockId)
  if (idx < 0) return null
  const block = normBlock(S.forkBlocks[idx])
  if (!block) return null
  const raw = {
    ...target,
    id: typeof target?.id === 'string' && target.id.trim() ? target.id.trim() : uid(),
  }
  const clean = normTarget(raw)
  if (!clean) return null
  const targets = block.targets.slice()
  const ti = targets.findIndex(t => t.id === clean.id)
  if (ti >= 0) targets[ti] = clean
  else targets.push(clean)
  const next = { ...block, targets }
  S.forkBlocks[idx] = next
  return clean
}

export function removeTarget(S, blockId, targetId) {
  if (!Array.isArray(S?.forkBlocks)) return false
  const idx = S.forkBlocks.findIndex(b => b && b.id === blockId)
  if (idx < 0) return false
  const block = normBlock(S.forkBlocks[idx])
  if (!block) return false
  const targets = block.targets.filter(t => t.id !== targetId)
  if (targets.length === block.targets.length) return false
  S.forkBlocks[idx] = { ...block, targets }
  return true
}

// ---- Date & lifecycle helpers ----

/** Effective end date: early `closedAt` if before `endDate`, else `endDate`. */
export function effectiveEnd(block) {
  return block.closedAt && block.closedAt < block.endDate ? block.closedAt : block.endDate
}

/** `'closed' | 'upcoming' | 'ended' | 'active'` for a normalized block as of `today`. */
export function blockLifecycle(block, today = todayISO()) {
  if (block.closedAt != null) return 'closed'
  if (today < block.startDate) return 'upcoming'
  if (today > block.endDate) return 'ended'
  return 'active'
}

/** Evaluation cutoff date: freezes at `effectiveEnd` after close/end, `startDate` before start. */
export function evalAsOf(block, today = todayISO()) {
  if (today < block.startDate) return block.startDate
  return minISO(today, effectiveEnd(block))
}

/** Whole days elapsed from `startDate` to `evalAsOf(block, today)` (0 before start). */
export function elapsedDaysOf(block, today = todayISO()) {
  if (today < block.startDate) return 0
  return Math.max(0, dayDiff(block.startDate, evalAsOf(block, today)))
}

/** Inclusive fraction of block duration elapsed in `[0, 1]`. */
export function elapsedFraction(block, today = todayISO()) {
  if (today < block.startDate) return 0
  const totalDays = Math.max(1, dayDiff(block.startDate, block.endDate) + 1)
  return clamp((dayDiff(block.startDate, evalAsOf(block, today)) + 1) / totalDays, 0, 1)
}

// ---- Top-set evaluation ----

function betterObs(a, b) {
  if (!a) return b
  if (a.isHit !== b.isHit) return b.isHit ? b : a
  const ea = a.e1rm != null ? a.e1rm : -Infinity
  const eb = b.e1rm != null ? b.e1rm : -Infinity
  return eb > ea ? b : a
}

function workSetWeight(s, target) {
  if (isSideSet(s)) {
    const L = s.sides?.L
    const R = s.sides?.R
    if (L?.done !== true || R?.done !== true) return null
    if (!(oneRmRepsOf(L) >= 1) || !(oneRmRepsOf(R) >= 1)) return null
    return Math.min(Number(L.w) || 0, Number(R.w) || 0)
  }
  if (s.done !== true) return null
  const rawR = oneRmRepsOf(s)
  const r = isPerSide(target) ? sideReps(rawR) : rawR
  if (!(r >= 1)) return null
  return Number(s.w) || 0
}

function selectTopWorkSet(en) {
  const workSets = (Array.isArray(en.sets) ? en.sets : []).filter(
    s => s && phaseForSet(s) === 'work' && modeForSet(s, en.target) === 'reps'
  )
  let top = null
  let maxW = -Infinity
  for (const s of workSets) {
    const w = workSetWeight(s, en.target)
    if (w == null) continue
    // Strict `>` keeps the first completed work set at the session's heaviest weight.
    if (w > maxW + EPS) {
      maxW = w
      top = s
    }
  }
  return top
}

function isUnratedTopSet(top) {
  if (!top) return false
  if (isSideSet(top)) {
    return rirOf(top.sides?.L) == null || rirOf(top.sides?.R) == null
  }
  return rirOf(top) == null
}

function evalSet1Entry(w, en, target, { dispTargetW, bwLoad, rpeCapped, minRir }) {
  const set1 = selectTopWorkSet(en)
  if (!set1) return null

  const t = workoutAt(w)
  const workoutId = w.id ?? null

  if (isSideSet(set1)) {
    const L = set1.sides.L
    const R = set1.sides.R
    if (L?.done !== true || R?.done !== true) return null
    const rL = oneRmRepsOf(L)
    const rR = oneRmRepsOf(R)
    if (!(rL >= 1) || !(rR >= 1)) return null
    const wL = Number(L.w) || 0
    const wR = Number(R.w) || 0
    const rirL = rirOf(L)
    const rirR = rirOf(R)
    if (rpeCapped && (rirL == null || rirR == null)) return null
    const e1rmL = estimate1RM(wL + bwLoad, rL, 'weighted', rirL)
    const e1rmR = estimate1RM(wR + bwLoad, rR, 'weighted', rirR)
    const e1rm = e1rmL != null && e1rmR != null ? Math.min(e1rmL, e1rmR) : null
    const isHit = wL >= dispTargetW - HIT_WEIGHT_TOLERANCE
      && wR >= dispTargetW - HIT_WEIGHT_TOLERANCE
      && rL >= target.targetReps
      && rR >= target.targetReps
      && (!rpeCapped || (rirL >= minRir - EPS && rirR >= minRir - EPS))
    const rpe = rirL != null && rirR != null ? Math.max(10 - rirL, 10 - rirR) : null
    return {
      workoutId,
      d: w.d,
      t,
      sided: true,
      L: { w: wL, r: Math.round(rL), rir: rirL, e1rm: e1rmL },
      R: { w: wR, r: Math.round(rR), rir: rirR, e1rm: e1rmR },
      e1rm,
      rpe,
      isHit,
    }
  }

  if (set1.done !== true) return null
  const rawR = oneRmRepsOf(set1)
  const r = isPerSide(en.target) ? sideReps(rawR) : rawR
  if (!(r >= 1)) return null
  const wVal = Number(set1.w) || 0
  const rir = rirOf(set1)
  if (rpeCapped && rir == null) return null
  const e1rm = estimate1RM(wVal + bwLoad, r, 'weighted', rir)
  const isHit = wVal >= dispTargetW - HIT_WEIGHT_TOLERANCE
    && r >= target.targetReps
    && (!rpeCapped || rir >= minRir - EPS)
  const rpe = rir != null ? 10 - rir : null
  return {
    workoutId,
    d: w.d,
    t,
    sided: false,
    w: wVal,
    r: Math.round(r),
    rir,
    e1rm,
    rpe,
    isHit,
  }
}

/** Evaluates one target within a block strictly from S.workouts and S.bodyweight. */
export function evalTarget(S, rawBlock, rawTarget, today = todayISO()) {
  const block = normBlock(rawBlock)
  const target = normTarget(rawTarget)
  if (!block || !target) return null

  const asOf = evalAsOf(block, today)
  const effEnd = effectiveEnd(block)
  const preStart = shiftDays(block.startDate, -BASELINE_LOOKBACK_DAYS)

  const V = exView(S, target.exId)
  const unit = exUnitOf(S, target.exId)
  const dispTargetW = shownWeight(S, target.exId, target.targetW)
  const dbMode = currentDbLoad(V, target.exId)
  const calisthenics = isRptCalisthenics(target.exId, V)
  const rpeCapped = target.maxRpe != null && target.maxRpe < 10
  const minRir = target.maxRpe != null ? Math.max(0, 10 - target.maxRpe) : 0

  const workouts = (Array.isArray(V?.workouts) ? V.workouts : [])
    .map((w, i) => ({ w, i, t: workoutAt(w) }))
    .sort((a, b) => {
      const ta = Number.isFinite(a.t) ? a.t : 0
      const tb = Number.isFinite(b.t) ? b.t : 0
      return ta !== tb ? ta - tb : a.i - b.i
    })

  const obs = []
  let excludedUnratedCount = 0
  const targetCtx = target.gymId != null
    ? { gym: target.gymId, brand: brandAt(S, target.exId, target.gymId) }
    : null

  for (const { w } of workouts) {
    if (!w || !isIsoDate(w.d) || w.noProg === true) continue
    if (w.d < preStart || w.d > asOf) continue
    const entries = Array.isArray(w.entries) ? w.entries : []
    let best = null
    let hasUnratedTop = false
    for (const e of entries) {
      if (!e || e.id !== target.exId) continue
      if (entryExcluded(w, e)) continue
      if (isAssisted(e.id) || e.target?.assisted === true) continue
      if (targetCtx && !matchesContext(entryContext(w, e), targetCtx)) continue
      if (target.routineId != null && entryRoutineId(w, e) !== target.routineId) continue
      const en = entryAs(e, dbMode)
      if (modeOf(en.target || en) !== 'reps') continue
      const bwLoad = calisthenics ? rptBodyLoadFor(V, target.exId, w) : 0
      const got = evalSet1Entry(w, en, target, { dispTargetW, bwLoad, rpeCapped, minRir })
      if (got) best = betterObs(best, got)
      else if (rpeCapped && isUnratedTopSet(selectTopWorkSet(en))) hasUnratedTop = true
    }
    if (best) obs.push(best)
    else if (rpeCapped && hasUnratedTop && w.d >= block.startDate && w.d <= effEnd && w.d <= asOf) {
      excludedUnratedCount++
    }
  }

  const preBlock = obs.filter(o => o.d < block.startDate)
  const inBlock = obs.filter(o => o.d >= block.startDate && o.d <= effEnd && o.d <= asOf)

  const latestBw = calisthenics ? bodyweightFor(null, V) : 0
  const targetRir = target.maxRpe != null ? Math.max(0, 10 - target.maxRpe) : 0
  const targetE1rm = isAssisted(target.exId)
    ? null
    : estimate1RM(dispTargetW + latestBw, target.targetReps, 'weighted', targetRir)

  let baseline = { e1rm: null, source: 'none', d: null, set: null, override: null }
  const ovE1rm = target.baselineOverride != null
    ? baselineOverrideE1rm(S, target.exId, target.baselineOverride)
    : null
  if (ovE1rm != null) {
    baseline = { e1rm: ovE1rm, source: 'override', d: null, set: null, override: target.baselineOverride }
  } else {
    const preWithE = preBlock.filter(o => o.e1rm != null)
    if (preWithE.length) {
      let bestPre = preWithE[0]
      for (const o of preWithE) {
        if (o.e1rm > bestPre.e1rm || (o.e1rm === bestPre.e1rm && o.d >= bestPre.d)) bestPre = o
      }
      baseline = { e1rm: bestPre.e1rm, source: 'pre-block', d: bestPre.d, set: bestPre, override: null }
    } else {
      const firstIn = inBlock.find(o => o.e1rm != null)
      if (firstIn) {
        baseline = { e1rm: firstIn.e1rm, source: 'first-session', d: firstIn.d, set: firstIn, override: null }
      }
    }
  }

  let peak = null
  for (const o of inBlock) {
    if (o.e1rm == null) continue
    if (!peak || o.e1rm > peak.e1rm) peak = o
  }
  const bestBlockE1rm = peak?.e1rm ?? null
  const startE1rm = baseline.e1rm

  let progress = null
  if (bestBlockE1rm != null && startE1rm != null && targetE1rm != null) {
    if (targetE1rm <= startE1rm) progress = bestBlockE1rm >= targetE1rm ? 1 : 0
    else progress = clamp((bestBlockE1rm - startE1rm) / (targetE1rm - startE1rm), 0, 1)
  }

  const hit = inBlock.find(o => o.isHit === true) || null
  const isReady = hit == null && bestBlockE1rm != null && targetE1rm != null && bestBlockE1rm >= targetE1rm

  const lowStart = shiftDays(asOf, -LOW_EXPOSURE_DAYS)
  const recent21 = obs.filter(o => o.d >= lowStart && o.d <= asOf)
  const isLowExposure = recent21.length < LOW_EXPOSURE_MIN

  let isStalled = false
  let stallWin = null
  let stallRefE1rm = null
  let stallWinBest = null
  if (!isLowExposure) {
    const E = inBlock.filter(o => o.e1rm != null)
    let k = -1
    for (let i = E.length - STALL_MIN_SESSIONS; i >= 0; i--) {
      if (dayDiff(E[i].d, E[E.length - 1].d) >= STALL_MIN_SPAN_DAYS) {
        k = i
        break
      }
    }
    if (k >= 0) {
      const win = E.slice(k)
      const before = E.slice(0, k)
      const winBest = Math.max(...win.map(o => o.e1rm))
      const refE1rm = before.length ? Math.max(...before.map(o => o.e1rm)) : startE1rm
      if (refE1rm != null && refE1rm > 0 && winBest < STALL_FACTOR * refE1rm) {
        isStalled = true
        stallWin = win
        stallRefE1rm = refE1rm
        stallWinBest = winBest
      }
    }
  }

  const elapsed = elapsedFraction(block, today)
  const elapsedDays = elapsedDaysOf(block, today)
  const isBehind = elapsedDays >= BEHIND_MIN_DAYS
    && inBlock.length >= BEHIND_MIN_SESSIONS
    && progress != null
    && (elapsed - progress) > PACE_TOLERANCE

  let status
  if (inBlock.length === 0) status = 'no_data'
  else if (hit != null) status = 'hit'
  else if (isReady) status = 'ready'
  else if (isLowExposure) status = 'low_exposure'
  else if (isStalled) status = 'stalled'
  else if (isBehind) status = 'behind'
  else status = 'on_pace'

  let stallHint = null
  if (status === 'stalled' && stallWin) {
    const winStart = stallWin[0].d
    const winEnd = stallWin[stallWin.length - 1].d
    const rated = stallWin.filter(o => o.rpe != null)
    const avgRpe = rated.length
      ? round1(rated.reduce((sum, o) => sum + o.rpe, 0) / rated.length)
      : null
    const bwLo = shiftDays(winStart, -BW_HINT_MAX_GAP_DAYS)
    const bwHi = shiftDays(winEnd, BW_HINT_MAX_GAP_DAYS)
    const log = Array.isArray(S?.bodyweight) ? S.bodyweight : []
    const bwDays = new Set(
      log.filter(b => b && isIsoDate(b.d) && Number(b.w) > 0 && b.d >= bwLo && b.d <= bwHi).map(b => b.d)
    )
    let bw = null
    if (bwDays.size >= 2) {
      const from = bodyweightAt(log, noonMs(winStart), BW_HINT_MAX_GAP_DAYS)
      const to = bodyweightAt(log, noonMs(winEnd), BW_HINT_MAX_GAP_DAYS)
      if (Number.isFinite(from) && Number.isFinite(to)) {
        const rFrom = round1(from)
        const rTo = round1(to)
        const delta = rFrom != null && rTo != null ? round1(rTo - rFrom) : null
        if (rFrom != null && rTo != null && delta != null) {
          bw = { from: rFrom, to: rTo, delta, unit: profileUnit(S) }
        }
      }
    }
    const rawPct = stallRefE1rm > 0 && stallWinBest != null
      ? ((stallWinBest - stallRefE1rm) / stallRefE1rm) * 100
      : null
    const roundedPct = rawPct != null ? round1(rawPct) : null
    const cappedPct = roundedPct != null && rawPct < 2 ? Math.min(1.9, roundedPct) : roundedPct
    const e1rmDeltaPct = cappedPct === 0 ? 0 : cappedPct
    stallHint = { from: winStart, to: winEnd, sessionCount: stallWin.length, ratedCount: rated.length, refE1rm: stallRefE1rm, winBest: stallWinBest, e1rmDeltaPct, avgRpe, bw }
  }

  return {
    target,
    unit,
    targetW: dispTargetW,
    targetE1rm,
    baseline,
    peak,
    bestBlockE1rm,
    e1rmSeries: inBlock
      .filter(o => o.e1rm != null)
      .map(o => ({ workoutId: o.workoutId, d: o.d, t: o.t, e1rm: o.e1rm, isHit: o.isHit === true })),
    progress,
    hit,
    status,
    sessionsCount: inBlock.length,
    recent21Count: recent21.length,
    excludedUnratedCount,
    elapsed,
    elapsedDays,
    stallHint,
  }
}

/**
 * Stateless rolling 7-day average bodyweight pace across `[block.startDate, evalAsOf(block, today)]`.
 * Requires >= 3 weigh-ins spanning >= 14 days with >= 7 days between the start and end window
 * mean dates before computing `ratePerWeek` or firing `below` / `above` / `on_pace` statuses.
 */
export function evalBlockBwPace(S, rawBlock, today = todayISO()) {
  const block = normBlock(rawBlock)
  if (!block) return null
  const unit = profileUnit(S)
  const min = block.bwRateMin
  const max = block.bwRateMax
  if (blockLifecycle(block, today) === 'upcoming') {
    return { enough: false, count: 0, spanDays: 0, startAvg: null, endAvg: null, delta: null, ratePerWeek: null, status: null, unit, min, max }
  }
  const asOf = evalAsOf(block, today)
  const byDay = new Map()
  for (const b of Array.isArray(S?.bodyweight) ? S.bodyweight : []) {
    if (!b || !isIsoDate(b.d)) continue
    const w = Number(b.w)
    if (!Number.isFinite(w) || !(w > 0)) continue
    if (b.d < block.startDate || b.d > asOf) continue
    byDay.set(b.d, w)
  }
  const pts = [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([d, w]) => ({ d, w }))
  const count = pts.length
  const spanDays = count >= 2 ? dayDiff(pts[0].d, pts[count - 1].d) : 0
  const rawDelta = count >= 2 ? round1(pts[count - 1].w - pts[0].w) : null
  if (count < BW_PACE_MIN_WEIGHINS || spanDays < BW_PACE_MIN_SPAN_DAYS) {
    return { enough: false, count, spanDays, startAvg: null, endAvg: null, delta: rawDelta, ratePerWeek: null, status: null, unit, min, max }
  }
  const startWinEnd = shiftDays(pts[0].d, 6)
  const endWinStart = shiftDays(pts[count - 1].d, -6)
  const startPts = pts.filter(p => p.d <= startWinEnd)
  const endPts = pts.filter(p => p.d >= endWinStart)
  const tStart = startPts.reduce((sum, p) => sum + dayDiff(pts[0].d, p.d), 0) / startPts.length
  const tEnd = endPts.reduce((sum, p) => sum + dayDiff(pts[0].d, p.d), 0) / endPts.length
  const centerGap = tEnd - tStart
  if (!(centerGap >= BW_PACE_MIN_CENTER_GAP_DAYS - EPS)) {
    return { enough: false, count, spanDays, startAvg: null, endAvg: null, delta: rawDelta, ratePerWeek: null, status: null, unit, min, max }
  }
  const startAvgRaw = startPts.reduce((sum, p) => sum + p.w, 0) / startPts.length
  const endAvgRaw = endPts.reduce((sum, p) => sum + p.w, 0) / endPts.length
  const startAvg = round2(startAvgRaw)
  const endAvg = round2(endAvgRaw)
  const delta = round1(endAvgRaw - startAvgRaw)
  const ratePerWeek = round2(((endAvgRaw - startAvgRaw) / centerGap) * 7)
  if (startAvg == null || endAvg == null || delta == null || ratePerWeek == null) {
    return { enough: false, count, spanDays, startAvg: null, endAvg: null, delta: rawDelta, ratePerWeek: null, status: null, unit, min, max }
  }
  let status = null
  if (min != null || max != null) {
    if (min != null && ratePerWeek < min - EPS) status = 'below'
    else if (max != null && ratePerWeek > max + EPS) status = 'above'
    else status = 'on_pace'
  }
  return { enough: true, count, spanDays, startAvg, endAvg, delta, ratePerWeek, status, unit, min, max }
}

/** Evaluates a block and all its targets as of `today`. */
export function evalBlock(S, rawBlock, today = todayISO()) {
  const block = normBlock(rawBlock)
  if (!block) return null
  const lifecycle = blockLifecycle(block, today)
  const effEnd = effectiveEnd(block)
  const elapsed = elapsedFraction(block, today)
  const elapsedDays = elapsedDaysOf(block, today)
  const totalDays = Math.max(1, dayDiff(block.startDate, block.endDate) + 1)
  const targets = block.targets.map(t => evalTarget(S, block, t, today)).filter(Boolean)
  let hitCount = 0
  let readyCount = 0
  let stalledCount = 0
  for (const r of targets) {
    if (r.status === 'hit') hitCount++
    else if (r.status === 'ready') readyCount++
    else if (r.status === 'stalled') stalledCount++
  }
  const bwPace = evalBlockBwPace(S, block, today)
  return {
    block,
    lifecycle,
    effectiveEnd: effEnd,
    elapsed,
    elapsedDays,
    totalDays,
    targets,
    hitCount,
    readyCount,
    stalledCount,
    totalTargets: targets.length,
    bwPace,
  }
}

/** Computes a completion recap for a block (targets hit/missed, sessions, per-lift e1RM % delta, BW pace). */
export function evalBlockRecap(S, rawBlock, today = todayISO()) {
  const ev = evalBlock(S, rawBlock, today)
  if (!ev) return null
  const { block, lifecycle, effectiveEnd: effEnd, hitCount, totalTargets, targets, bwPace } = ev
  const asOf = evalAsOf(block, today)
  const allWorkouts = new Set()
  const list = Array.isArray(S?.workouts) ? S.workouts : []
  for (let i = 0; i < list.length; i++) {
    const w = list[i]
    if (!w || !isIsoDate(w.d)) continue
    if (w.d < block.startDate || w.d > effEnd || w.d > asOf) continue
    allWorkouts.add(w.id != null ? String(w.id) : `${w.d}#${i}`)
  }
  const qualWorkouts = new Set()
  const lifts = targets.map(r => {
    for (const p of r.e1rmSeries || []) {
      qualWorkouts.add(p.workoutId != null ? String(p.workoutId) : p.d)
    }
    const e1rmDeltaPct = r.baseline.e1rm > 0 && r.bestBlockE1rm != null
      ? round1(((r.bestBlockE1rm - r.baseline.e1rm) / r.baseline.e1rm) * 100)
      : null
    return {
      target: r.target,
      unit: r.unit,
      status: r.status,
      hit: r.hit,
      baselineE1rm: r.baseline.e1rm,
      bestBlockE1rm: r.bestBlockE1rm,
      targetE1rm: r.targetE1rm,
      e1rmDeltaPct,
      sessionsCount: r.sessionsCount,
    }
  })
  return {
    block,
    lifecycle,
    effectiveEnd: effEnd,
    hitCount,
    missedCount: totalTargets - hitCount,
    totalTargets,
    totalWorkouts: allWorkouts.size,
    qualifyingWorkouts: qualWorkouts.size,
    lifts,
    bwPace,
  }
}

/** Builds an editable next-block draft from an evaluated (or raw) block, bumping hit targets by weightIncrement. */
export function buildRolloverDraft(S, evaluated, today = todayISO()) {
  const ev = evaluated?.block && Array.isArray(evaluated?.targets)
    ? evaluated
    : evalBlock(S, evaluated, today)
  if (!ev) return null
  const trimmed = String(ev.block.name || '').trim()
  const m = /^(.*?)(\d+)$/.exec(trimmed)
  const name = m ? `${m[1]}${Number(m[2]) + 1}` : (trimmed ? `${trimmed} (next)` : 'Block 2')
  const dur = Math.max(0, dayDiff(ev.block.startDate, ev.block.endDate))
  const effEnd = ev.effectiveEnd || effectiveEnd(ev.block)
  const startDate = effEnd >= today ? shiftDays(effEnd, 1) : today
  const endDate = shiftDays(startDate, dur)
  const routines = Array.isArray(S?.routines) ? S.routines : []
  const targets = ev.targets.map(r => {
    const unit = exUnitOf(S, r.target.exId)
    const dispW = shownWeight(S, r.target.exId, r.target.targetW)
    const routineSlot = r.target.routineId
      ? routines.find(x => x && x.id === r.target.routineId)?.ex?.find(x => x && x.id === r.target.exId) || null
      : null
    const step = weightIncrement({ ...(routineSlot || {}), id: r.target.exId }, unit)
    const bumped = r.status === 'hit'
    const nextTargetW = bumped
      ? storedWeight(S, r.target.exId, Math.min(MAX_BLOCK_WEIGHT, round2(dispW + step)))
      : r.target.targetW
    return {
      id: uid(),
      exId: r.target.exId,
      gymId: r.target.gymId,
      routineId: r.target.routineId,
      targetW: nextTargetW,
      targetReps: r.target.targetReps,
      maxRpe: r.target.maxRpe,
      baselineOverride: null,
    }
  })
  return {
    name,
    startDate,
    endDate,
    note: '',
    bwRateMin: ev.block.bwRateMin,
    bwRateMax: ev.block.bwRateMax,
    targets,
  }
}

/** Picks the active block (earliest startDate), else nearest upcoming block, else null. */
export function activeOrUpcomingBlock(S, today = todayISO()) {
  const blocks = blocksOf(S)
  const active = blocks
    .filter(b => blockLifecycle(b, today) === 'active')
    .sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0))
  if (active.length) return active[0]
  const upcoming = blocks
    .filter(b => blockLifecycle(b, today) === 'upcoming')
    .sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0))
  return upcoming[0] || null
}

/** Returns up to `limit` most-recent rated top-set RPEs for `exId` (newest first). */
export function recentTopSetRpes(S, exId, { gymId = null, routineId = null, limit = 3 } = {}) {
  if (!exId || !(limit > 0)) return []
  const V = exView(S, exId)
  const dbMode = currentDbLoad(V, exId)
  const targetCtx = gymId != null ? { gym: gymId, brand: brandAt(S, exId, gymId) } : null
  const workouts = (Array.isArray(V?.workouts) ? V.workouts : [])
    .map((w, i) => ({ w, i, t: workoutAt(w) }))
    .sort((a, b) => {
      const ta = Number.isFinite(a.t) ? a.t : 0
      const tb = Number.isFinite(b.t) ? b.t : 0
      return tb !== ta ? tb - ta : b.i - a.i
    })
  const out = []
  for (const { w } of workouts) {
    if (out.length >= limit) break
    if (!w || !isIsoDate(w.d) || w.noProg === true) continue
    const entries = Array.isArray(w.entries) ? w.entries : []
    let picked = null
    for (const e of entries) {
      if (!e || e.id !== exId) continue
      if (entryExcluded(w, e)) continue
      if (isAssisted(e.id) || e.target?.assisted === true) continue
      if (targetCtx && !matchesContext(entryContext(w, e), targetCtx)) continue
      if (routineId != null && entryRoutineId(w, e) !== routineId) continue
      const en = entryAs(e, dbMode)
      if (modeOf(en.target || en) !== 'reps') continue
      const top = selectTopWorkSet(en)
      if (!top) continue
      let rpe = null
      if (isSideSet(top)) {
        const rirL = rirOf(top.sides?.L)
        const rirR = rirOf(top.sides?.R)
        if (rirL != null && rirR != null) rpe = Math.max(10 - rirL, 10 - rirR)
      } else {
        const rir = rirOf(top)
        if (rir != null) rpe = 10 - rir
      }
      if (rpe != null) {
        const roundedRpe = round1(rpe)
        if (roundedRpe != null) {
          picked = { d: w.d, rpe: roundedRpe }
          break
        }
      }
    }
    if (picked) out.push(picked)
  }
  return out
}

/** Returns targets newly hit for the first time in their block on workout `w`. */
export function workoutBlockHits(S, w) {
  if (!w || !isIsoDate(w.d) || w.id == null) return []
  const hits = []
  for (const block of blocksOf(S)) {
    const effEnd = effectiveEnd(block)
    if (w.d < block.startDate || w.d > effEnd) continue
    for (const target of block.targets) {
      const result = evalTarget(S, block, target, w.d)
      if (result?.hit?.workoutId === w.id) {
        hits.push({ block, target, result })
      }
    }
  }
  return hits
}

/** Returns active-block targets (with maxRpe < 10) for which workout `w` had an unrated top set and no rated top set. */
export function workoutBlockUnratedExclusions(S, w) {
  if (!w || !isIsoDate(w.d) || w.noProg === true) return []
  const entries = Array.isArray(w.entries) ? w.entries : []
  if (!entries.length) return []
  const out = []
  for (const block of blocksOf(S)) {
    const effEnd = effectiveEnd(block)
    if (w.d < block.startDate || w.d > effEnd) continue
    for (const target of block.targets) {
      if (!(target.maxRpe != null && target.maxRpe < 10)) continue
      const V = exView(S, target.exId)
      const dbMode = currentDbLoad(V, target.exId)
      const targetCtx = target.gymId != null
        ? { gym: target.gymId, brand: brandAt(S, target.exId, target.gymId) }
        : null
      let hasRated = false
      let hasUnrated = false
      for (const e of entries) {
        if (!e || e.id !== target.exId) continue
        if (entryExcluded(w, e)) continue
        if (isAssisted(e.id) || e.target?.assisted === true) continue
        if (targetCtx && !matchesContext(entryContext(w, e), targetCtx)) continue
        if (target.routineId != null && entryRoutineId(w, e) !== target.routineId) continue
        const en = entryAs(e, dbMode)
        if (modeOf(en.target || en) !== 'reps') continue
        const top = selectTopWorkSet(en)
        if (!top) continue
        if (isUnratedTopSet(top)) hasUnrated = true
        else hasRated = true
      }
      if (!hasRated && hasUnrated) out.push({ block, target })
    }
  }
  return out
}
