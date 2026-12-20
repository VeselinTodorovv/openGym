import { buildCompletedWorkout } from './finish-workout.ts'
import { buildPlannedEntry } from './session-start.js'
import { routineSlotIndex } from './routines.ts'
import { markUsed, withSessionTarget } from './session-targets.js'
import { withoutAdvances } from './circuit.js'
import { bestWeightForEntry, isPerSide, lastAcrossRoutines, modeOf } from './history.ts'
import { beatsWeight } from './exercises.ts'
import { brandAt, isGymSplit } from './gym-split.js'
import { exView, viewTarget } from './ex-unit.js'
import { isSideSet, isWarmupRow } from './workout-model.ts'
import { todayISO } from './format.ts'
import { resolveRoutineSlots } from './gym-swaps.js'

const TARGET_HELPERS = { modeOf, isPerSide }

/**
 * Pure, side-effect-free next-session preview for an active `rpt` entry.
 * Mirrors the live post-finish state (`active: null`, updated `workouts`, `exWeights`,
 * and `sessionTargets`) and invokes the real `buildPlannedEntry` on the routine's slot.
 * Returns `null` whenever no reliable next `rpt` target exists.
 */
export function previewNextRptSession(liveState, entryIdx) {
  const A = liveState?.active
  if (!A || A.editingWorkoutId || A.backfill) return null
  const entries = Array.isArray(A.entries) ? A.entries : []
  const rawEntry = entries[entryIdx]
  if (!rawEntry || !rawEntry.id || rawEntry.noProg === true || !rawEntry.target?.rpt) return null
  if (modeOf({ ...(rawEntry.target || {}), id: rawEntry.id }) !== 'reps') return null
  if (!rawEntry.rid) return null

  const routine = (Array.isArray(liveState.routines) ? liveState.routines : []).find(r => r && r.id === rawEntry.rid)
  if (!routine || routine.excludeFromProgression === true || !Array.isArray(routine.ex)) return null

  const matchingRoutineEntries = entries.filter(e => e && e.id === rawEntry.id && e.rid === rawEntry.rid)
  if (matchingRoutineEntries.length !== 1) return null

  if (lastAcrossRoutines(liveState)) {
    const crossEntries = entries.filter(e => e && e.id === rawEntry.id && e.noProg !== true)
    if (crossEntries.length !== 1) return null
  }

  let slotIdx = -1
  let slotCfg = null
  if (rawEntry.gymSwapFrom) {
    if (routine.ex.filter(c => c?.id === rawEntry.gymSwapFrom).length !== 1) return null
    if (entries.filter(e => e && e.gymSwapFrom === rawEntry.gymSwapFrom && e.rid === rawEntry.rid).length !== 1) return null
    const resolved = resolveRoutineSlots(liveState, routine)
    const matches = resolved.map((x, i) => ({ ...x, i })).filter(x => x.swappedFrom === rawEntry.gymSwapFrom && x.cfg?.id === rawEntry.id)
    if (matches.length !== 1) return null
    slotIdx = matches[0].i
    slotCfg = matches[0].cfg
  } else {
    if (routine.ex.filter(c => c?.id === rawEntry.id).length !== 1) return null
    slotIdx = routineSlotIndex(routine, entries, entryIdx)
    if (slotIdx < 0) return null
    slotCfg = routine.ex[slotIdx]
  }

  const firstWork = (Array.isArray(rawEntry.sets) ? rawEntry.sets : []).find(s => s && !isWarmupRow(s))
  if (!firstWork || firstWork.done !== true) return null
  if (isSideSet(firstWork)) {
    const L = firstWork.sides?.L, R = firstWork.sides?.R
    if (L?.done !== true || R?.done !== true) return null
    if (!((Number(L.r) || 0) + (Number(R.r) || 0) > 0)) return null
  } else if (!(Number(firstWork.r) > 0)) {
    return null
  }

  const completed = buildCompletedWorkout(A, {
    end: Date.now(),
    prs: [],
    brandFor: id => (isGymSplit(liveState, id) ? brandAt(liveState, id, A.gym?.id) : ''),
  })
  if (Array.isArray(completed.circuits)) completed.circuits = withoutAdvances(completed.circuits)

  const exWeights = { ...(liveState.exWeights || {}) }
  completed.entries.forEach(e => {
    const mx = bestWeightForEntry(e)
    if (mx > 0 && beatsWeight(e.id, mx, (exWeights[e.id] || {}).w || 0)) {
      exWeights[e.id] = { w: mx, d: completed.d }
    }
  })

  const postFinish = {
    ...liveState,
    workouts: [...(Array.isArray(liveState.workouts) ? liveState.workouts : []), completed],
    exWeights,
    sessionTargets: markUsed(liveState.sessionTargets, A.entries, completed.id),
    active: null,
  }

  const built = buildPlannedEntry(postFinish, slotCfg, routine)
  if (!built || built.plan?.policy !== 'rpt' || built.plan?.kind === 'off') return null
  if (!Array.isArray(built.plan?.why) || !built.plan.why.length) return null

  if (postFinish.sessionTargets && typeof postFinish.sessionTargets === 'object') {
    const stub = routine.ex.map((c, i) => (i === slotIdx ? { id: slotCfg.id, ...built } : { id: c?.id, sets: [] }))
    if (withSessionTarget(postFinish, routine, stub, todayISO(), TARGET_HELPERS)[slotIdx]?.sessionTarget) {
      return null
    }
  }

  const shownTarget = viewTarget(postFinish, rawEntry.id, built.target)
  const unit = exView(postFinish, rawEntry.id).unit || 'kg'
  const weight = Number(shownTarget?.weight) || 0
  const reps = Number(shownTarget?.reps) || 0
  const sets = Number(shownTarget?.sets ?? slotCfg.sets) || 0
  const hasLoad = weight > 0 || !!built.target?.rpt

  return {
    entryId: rawEntry.id,
    routineId: routine.id,
    slotIdx,
    weight,
    reps,
    sets,
    hasLoad,
    perSide: isPerSide(slotCfg),
    unit,
    kind: built.plan.kind,
    why: built.plan.why,
    ...(Number(built.plan.rptBackoffReps) > 0 ? { rptBackoffReps: Number(built.plan.rptBackoffReps) } : {}),
  }
}
