// Automatic E1RM coarse-jump bridge for "Top set & back-offs" (`rpt`) progression.
//
// Evaluates every candidate weight increase (`up > w`) using pure Epley (no percentage gate).
// When jumping to `up` would project fewer than `repsMin` reps at the stated reserve, Set 1
// temporarily bridges reps above `repsMax` (up to `repsMax + 6 * repStep`) while live back-off
// sets keep the routine's original `[repsMin, repsMax]` range.
import { exerciseOf } from './exercises.js'
import { isBw, isPerSide, repStep, effortOf } from './history.js'
import { todayISO } from './format.js'
import { isRptCalisthenics, rptBodyLoadFor } from './bw-load.js'

export const BRIDGE_EXTRA_PER_LIMB = 6

const AMBIGUOUS_BW_EQ = new Set(['weighted', 'rope', 'suspension trainer'])

const round1 = n => Math.round(n * 10) / 10

function resolveEx(cfg, S) {
  const id = cfg?.id
  if (id == null) return null
  return exerciseOf(id) || (Array.isArray(S?.customEx) ? S.customEx.find(x => x && x.id === id) : null)
}

function effortLabel(scale, rir) {
  const v = scale === 'rpe' ? round1(10 - rir) : round1(rir)
  return scale === 'rpe' ? `RPE ${v}` : `${v} RIR`
}

/**
 * Pure Epley 1RM and next-load projection (per-limb reps).
 * Kept pure so unit tests can verify exact arithmetic independently of state fixtures.
 */
export function projectBridgeLoad({ Wcur, Wnext, rEff, minEff, loggedRir, reserveRir }) {
  if (!(Wcur > 0) || !(Wnext > 0) || !(rEff > 0) || !(minEff > 0)) return null
  const e1rm = Wcur * (1 + (rEff + loggedRir) / 30)
  const projEff = 30 * (e1rm / Wnext - 1) - reserveRir
  const unlockEff = Math.ceil((30 + minEff + reserveRir) * (Wnext / Wcur) - 30 - loggedRir - 1e-9)
  return {
    e1rm,
    projEff,
    unlockEff: Math.max(1, unlockEff),
    feasible: projEff >= minEff - 1e-9,
  }
}

/**
 * Evaluate whether an `rpt` top-set graduation (`w -> up`) is feasible or should bridge reps.
 *
 * Returns `null` when the bridge does not apply (assisted, non-increasing load, non-eligible
 * bodyweight/ambiguous-equipment lift, or eligible calisthenics missing `bwThen` or `bwNow`) OR
 * when the jump is feasible (`projEff >= minEff`). Otherwise returns a full `kind: 'hold'`
 * prescription for `nextPrescription`.
 */
export function evaluateRptBridge({
  S, cfg, last, opts = {}, policy, unit,
  w, up, bottom, top, set1, assisted,
  minRir = 1, flat = false, runLen = 0,
}) {
  if (assisted || !(up > w + 1e-6) || !set1 || !(set1.r > 0)) return null

  const stride = repStep(cfg)
  const perSide = isPerSide(cfg)
  const calisthenics = isRptCalisthenics(cfg, S)

  let Wcur = w
  let Wnext = up
  if (calisthenics) {
    // Match Phase 1 `epleyDeload`: never project calisthenics from belt weight alone, and never
    // fall back to `workout.bw` when `S.bodyweight` is empty and no active workout is running.
    const nowRef = S?.active || { d: opts?.today || todayISO() }
    const bwThen = !perSide ? rptBodyLoadFor(S, cfg, last) : 0
    const bwNow = !perSide ? rptBodyLoadFor(S, cfg, nowRef) : 0
    if (!(bwThen > 0 && bwNow > 0)) return null
    Wcur = bwThen + w
    Wnext = bwNow + up
  } else {
    // Option 1A: bypass bridge for non-eligible bodyweight exercises and ambiguous equipment labels
    // (`weighted`, `rope`, `suspension trainer`) unless the config explicitly sets `bodyweight: false`.
    const ex = resolveEx(cfg, S)
    if (isBw(cfg) || (cfg?.bodyweight !== false && AMBIGUOUS_BW_EQ.has(ex?.eq))) return null
    if (!(w > 0)) return null
  }

  const scale = effortOf(S)
  // Option A: respect `topMinRir = 0` (`Effort gate: Off`) when effort tracking is enabled;
  // default to 1 RIR when effort tracking is globally disabled (`effortOf(S) === 'none'`).
  const reserveRir = scale === 'none' ? 1 : minRir
  const loggedRir = scale !== 'none' && set1.rir != null ? set1.rir : reserveRir

  const cap = top + BRIDGE_EXTRA_PER_LIMB * stride
  const rEff = set1.r / stride
  const minEff = bottom / stride
  const proj = projectBridgeLoad({ Wcur, Wnext, rEff, minEff, loggedRir, reserveRir })
  if (!proj || proj.feasible) return null

  const fmtProj = round1(Math.max(0, proj.projEff * stride))
  const unlockReps = proj.unlockEff * stride

  if (set1.r >= cap) {
    const why = scale !== 'none'
      ? [
          'At the {0}-rep bridge cap: {1} {2} still projects ~{3} reps at {4} (under {5}; needs {6} reps at {7}) — holding {8} {2}; try a smaller weight step or wider rep range.',
          cap, up, unit, fmtProj, effortLabel(scale, reserveRir), bottom, unlockReps, effortLabel(scale, loggedRir), w,
        ]
      : [
          'At the {0}-rep bridge cap: {1} {2} still projects ~{3} reps (under {4}; needs {5} reps) — holding {6} {2}; try a smaller weight step or wider rep range.',
          cap, up, unit, fmtProj, bottom, unlockReps, w,
        ]
    return { policy, kind: 'hold', weight: w, reps: cap, rptBackoffReps: top, why }
  }

  const nextAim = Math.min(cap, set1.r + stride)
  const why = flat
    ? ['Top set hit {0} reps ({1} sessions at {2} {3}). Aim for {4} reps, or micro-load if progress feels flat.', set1.r, runLen, w, unit, nextAim]
    : scale !== 'none'
      ? [
          'Top set hit {0} reps, but {1} {2} projects ~{3} reps at {4} (under {5}) — aim for {6} reps at {7} {2} first.',
          set1.r, up, unit, fmtProj, effortLabel(scale, reserveRir), bottom, nextAim, w,
        ]
      : [
          'Top set hit {0} reps, but {1} {2} projects ~{3} reps (under {4}) — aim for {5} reps at {6} {2} first.',
          set1.r, up, unit, fmtProj, bottom, nextAim, w,
        ]
  return { policy, kind: 'hold', weight: w, reps: nextAim, rptBackoffReps: top, why }
}
