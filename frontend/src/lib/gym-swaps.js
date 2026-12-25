// Gym-level exercise substitution map (`S.equipProfiles[i].swaps = { [fromId]: toId }`).
//
// At a given gym, exercise A is replaced by exercise B when a workout starts — one hop,
// leaving every routine untouched. Swapped slots inherit training intent (rep range, effort
// targets, warm-ups, rest, supersets, `side`) and drop machine/load-specific fields (`weight`,
// `inc`, `note`, `dbLoad`, `bodyweight`, `assisted`, `subs`, `subCfg`, `pyramidWeight`, `bands`).
import { exerciseOf, isBodyweightEq, isCardio } from './exercises.ts'
import { isBw, modeOf } from './history.ts'
import { activeGym, gymLabel, gymView, gymsOf, INV_KEYS } from './gym-inventory.ts'
import { currentGymId } from './gym-split.js'
import { usesBands } from './bands.js'
import { hasCompletedWork } from './workout-model.ts'
import { setVideoOf } from './set-videos.js'
import { buildPlannedEntry, builtOutOfProgression } from './session-start.js'

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)

// Training-intent fields carried from the routine slot onto the gym substitute.
// `note` is dropped (seat/pin notes belong to the original machine).
// `inc` is dropped so progression and RPT back-offs use the target's own stack/plates/default step.
// `tm`, `tmU`, and `tmInc` are dropped because training maxes are exercise-specific loads like `weight`/`inc`.
// `side` is kept because `isPerSide(cfg)` reads only from the routine slot (not exercise metadata),
// and per-side slots store `reps`/`repsMin` as the combined both-sides total.
const INHERIT_KEYS = [
  'mode', 'sets', 'setsMax', 'reps', 'repsMin', 'repsMax',
  'sec', 'm', 'min', 'speed',
  'prog', 'rptRir', 'rptRamp', 'topMinRir', 'deloadFactor', 'lastToFailure', 'failureSets',
  'accPct', 'intSets', 'intReps', 'intPct', 'intWins',
  'backoff', 'backoffPct', 'backoffReps',
  'restSec', 'restOff', 'nextRestSec', 'nextRestOff', 'restMin', 'sideRestSec', 'sideRestOff',
  'warmup', 'warmupSets', 'warmupRows', 'warmupRestSec', 'warmupRestOff',
  'sg', 'sgName', 'sgRest', 'sgGap', 'sgCircuit',
  'tempo', 'repHold', 'autoHold', 'intensifier', 'pyramid', 'pyramidRest',
  'side',
]

function findExercise(st, id) {
  if (typeof id !== 'string' || !id) return null
  const known = exerciseOf(id)
  if (known) return known
  const custom = Array.isArray(st?.customEx) ? st.customEx.find(x => x && x.id === id) : null
  return custom || null
}

function isCardioEx(st, id) {
  const ex = findExercise(st, id)
  return ex ? ex.bp === 'cardio' : isCardio(id)
}

/** Clean `{ [fromId]: toId }` swap map for a gym profile (empty object when absent). */
export function gymSwapsOf(gym) {
  if (!isMap(gym?.swaps)) return {}
  const out = {}
  for (const [k, v] of Object.entries(gym.swaps)) {
    if (typeof k === 'string' && k && typeof v === 'string' && v && k !== v) out[k] = v
  }
  return out
}

/**
 * Returns a new `equipProfiles` array with `fromId -> toId` set on `gymId`.
 * Does not mutate `S`. Returns existing profiles array if inputs are invalid.
 */
export function withGymSwap(S, gymId, fromId, toId) {
  const list = Array.isArray(S?.equipProfiles) ? S.equipProfiles : []
  if (gymId == null || !fromId || !toId || fromId === toId) return list
  return list.map(p => {
    if (!p || p.id !== gymId) return p
    return { ...p, swaps: { ...gymSwapsOf(p), [fromId]: toId } }
  })
}

/**
 * Returns a new `equipProfiles` array with `fromId` removed from `gymId`'s swaps.
 * Deletes the `swaps` property when the map becomes empty.
 */
export function withoutGymSwap(S, gymId, fromId) {
  const list = Array.isArray(S?.equipProfiles) ? S.equipProfiles : []
  if (gymId == null || !fromId) return list
  return list.map(p => {
    if (!p || p.id !== gymId || !isMap(p.swaps)) return p
    const next = gymSwapsOf(p)
    if (!(fromId in next)) return p
    delete next[fromId]
    const copy = { ...p }
    if (Object.keys(next).length) copy.swaps = next
    else delete copy.swaps
    return copy
  })
}

/**
 * Checks whether adding `fromId -> toId` on `gymId` should be rejected in the swap picker.
 * Returns `null` when allowed, or `{ kind, routineName?, otherFromId? }` when blocked:
 *  - `'same'`: `fromId === toId`
 *  - `'missing'`: source or target exercise does not exist
 *  - `'mode'`: cardio vs non-cardio mismatch
 *  - `'in-routine'`: `toId` already appears in a routine that contains `fromId`
 *  - `'swap-collision'`: `toId` is already targeted by another swap on `gymId` sharing a routine with `fromId`
 */
export function swapCollisionReason(S, gymId, fromId, toId) {
  if (!fromId || !toId) return { kind: 'missing' }
  if (fromId === toId) return { kind: 'same' }
  const fromEx = findExercise(S, fromId)
  const toEx = findExercise(S, toId)
  if (!fromEx || !toEx) return { kind: 'missing' }

  const toCardio = isCardioEx(S, toId)
  const fromCardio = isCardioEx(S, fromId)
  const routines = Array.isArray(S?.routines) ? S.routines : []
  const withFrom = routines.filter(r => Array.isArray(r?.ex) && r.ex.some(c => c?.id === fromId))

  if (fromCardio !== toCardio) return { kind: 'mode' }
  for (const r of withFrom) {
    if (r.ex.some(c => c?.id === fromId && (modeOf(c) === 'cardio') !== toCardio)) {
      return { kind: 'mode', routineName: r.name || '' }
    }
  }

  for (const r of withFrom) {
    if (r.ex.some(c => c?.id === toId)) {
      return { kind: 'in-routine', routineName: r.name || '' }
    }
  }

  const gym = gymsOf(S).find(p => p.id === gymId) || null
  const swaps = gymSwapsOf(gym)
  for (const [otherFrom, otherTo] of Object.entries(swaps)) {
    if (otherFrom === fromId || otherTo !== toId) continue
    const shared = withFrom.find(r => r.ex.some(c => c?.id === otherFrom))
    if (shared) {
      return { kind: 'swap-collision', routineName: shared.name || '', otherFromId: otherFrom }
    }
  }

  return null
}

/**
 * Resolves a single routine slot for `gym` (one hop, never chained).
 * Returns `{ cfg, swappedFrom }`:
 *  - When no swap applies (or any guard blocks it), returns `{ cfg: slot, swappedFrom: null }`
 *    with the original `slot` reference untouched.
 *  - When swapped, returns `{ cfg: resolvedSlot, swappedFrom: slot.id }`.
 */
export function resolveGymSlot(slot, gym, st, routine, claimedIds) {
  if (!slot || !slot.id || !gym) return { cfg: slot, swappedFrom: null }
  const swaps = gymSwapsOf(gym)
  const toId = swaps[slot.id]
  if (!toId || toId === slot.id) return { cfg: slot, swappedFrom: null }

  const toEx = findExercise(st, toId)
  if (!toEx) return { cfg: slot, swappedFrom: null }

  const slotCardio = modeOf(slot) === 'cardio'
  const toCardio = isCardioEx(st, toId)
  if (slotCardio !== toCardio) return { cfg: slot, swappedFrom: null }

  if (routine && Array.isArray(routine.ex) && routine.ex.some(c => c && c !== slot && c.id === toId)) {
    return { cfg: slot, swappedFrom: null }
  }
  if (claimedIds instanceof Set && claimedIds.has(toId)) {
    return { cfg: slot, swappedFrom: null }
  }

  const out = { id: toId }
  for (const key of INHERIT_KEYS) {
    if (slot[key] !== undefined) out[key] = slot[key]
  }
  if (!slotCardio) {
    out.weight = 0
    if (isBw(slot) !== isBodyweightEq(toEx)) delete out.repsMax
    if (slot.bands !== undefined && usesBands(st, toId)) out.bands = slot.bands
  }
  return { cfg: out, swappedFrom: slot.id }
}

/** The gym profile matching `gymId`, else the session/active gym. */
export function gymFor(st, gymId = null) {
  const id = gymId != null ? gymId : currentGymId(st)
  if (id == null) return activeGym(st)
  return gymsOf(st).find(p => p.id === id) || null
}

/**
 * Resolves every slot in `routine` for `gym` (defaults to `gymFor(st)`), tracking claimed
 * target IDs so two slots in the same routine cannot collide onto the same substitute.
 * Returns `Array<{ cfg, swappedFrom }>` aligned with `routine.ex`.
 */
export function resolveRoutineSlots(st, routine, gym = gymFor(st)) {
  const slots = routine ? routine.ex : []
  const swaps = gymSwapsOf(gym)
  if (!gym || !Object.keys(swaps).length) {
    return slots.map(cfg => ({ cfg, swappedFrom: null }))
  }
  const claimed = new Set()
  return slots.map(slot => {
    const res = resolveGymSlot(slot, gym, st, routine, claimed)
    if (res.cfg?.id) claimed.add(res.cfg.id)
    return res
  })
}

function findRoutineSlot(entries, idx, baseId, routine) {
  if (!routine || !Array.isArray(routine.ex)) return null
  let twinsBefore = 0
  for (let j = 0; j < idx; j++) {
    const e = entries[j]
    if (e && e.rid === routine.id && (e.gymSwapFrom || e.id) === baseId) twinsBefore++
  }
  let seen = 0
  for (const slot of routine.ex) {
    if (slot?.id === baseId && seen++ === twinsBefore) return slot
  }
  return null
}

function gymViewForSwitch(st, newGym, active) {
  const viewed = gymView(st, newGym.id)
  const out = gymsOf(st).some(p => p.id === newGym.id)
    ? { ...viewed }
    : {
      ...viewed,
      ...Object.fromEntries(INV_KEYS.filter(k => k in newGym).map(k => [k, newGym[k]])),
    }
  return {
    ...out,
    activeEquipId: newGym.id,
    active: { ...active, gym: { id: newGym.id, name: gymLabel(newGym) } },
  }
}

/**
 * Purely re-resolves eligible unlogged entries when switching gyms mid-workout.
 * Entries with any completed set (warm-ups included), filmed set video, active hold timer,
 * missing `rid`, `addedInSession`, `manualSwapFrom`, `sessionTarget`, or manually swapped
 * entries stay untouched. Rebuilds only entries whose resolved ID changes, in place, preserving
 * entry metadata via `{ ...e, ... }` semantics while updating `gymSwapFrom` and `active.gym`.
 */
export function reResolveWorkoutForGym(active, st, newGym, { lockedIndices, prevGymId } = {}) {
  if (!active || !Array.isArray(active.entries) || !newGym || newGym.id == null) {
    return { active, swaps: [] }
  }

  const entries = active.entries
  const routines = Array.isArray(st?.routines) ? st.routines : []
  const curGym = gymFor(st, prevGymId != null ? prevGymId : active.gym?.id)
  const curSwaps = gymSwapsOf(curGym)
  const gymSt = gymViewForSwitch(st, newGym, active)

  const claimedByRid = new Map()
  const claim = (rid, id) => {
    if (!rid || !id) return
    let set = claimedByRid.get(rid)
    if (!set) { set = new Set(); claimedByRid.set(rid, set) }
    set.add(id)
  }

  const resolvedMeta = entries.map((e, i) => {
    const sets = Array.isArray(e?.sets) ? e.sets : []
    const baseId = e ? (e.gymSwapFrom || e.id) : null
    const routine = e?.rid ? routines.find(r => r && r.id === e.rid) || null : null
    const slot = baseId && routine ? findRoutineSlot(entries, i, baseId, routine) : null
    const manuallyChangedGymSwap = e?.gymSwapFrom != null && curSwaps[e.gymSwapFrom] !== e.id
    const locked = !e || !e.id || !e.rid
      || e.addedInSession === true
      || e.manualSwapFrom != null
      || manuallyChangedGymSwap
      || e.sessionTarget != null
      || (lockedIndices instanceof Set && lockedIndices.has(i))
      || sets.some(s => hasCompletedWork(s) || !!setVideoOf(s))
      || !slot

    if (locked) {
      if (e?.rid && e?.id) claim(e.rid, e.id)
      return { locked: true }
    }
    return { locked: false, routine, slot }
  })

  const swaps = []
  const nextEntries = entries.map((e, i) => {
    const meta = resolvedMeta[i]
    if (meta.locked) return e
    const { routine, slot } = meta
    let claimed = claimedByRid.get(e.rid)
    if (!claimed) { claimed = new Set(); claimedByRid.set(e.rid, claimed) }

    const res = resolveGymSlot(slot, newGym, gymSt, routine, claimed)
    if (!res.swappedFrom && res.cfg?.id !== e.id && claimed.has(res.cfg?.id)) {
      claim(e.rid, e.id)
      return e
    }
    claim(e.rid, res.cfg.id)
    if (res.cfg.id === e.id) return e

    const noProg = builtOutOfProgression(e, routine)
    const { deload, target, plan, planned, carried, sets } = buildPlannedEntry(gymSt, res.cfg, routine, { noProg })
    const next = {
      ...e,
      id: res.cfg.id,
      target,
      plan,
      planned,
      sets,
      ...(deload ? { noProg: true } : {}),
    }
    if (carried) next.carried = true
    else delete next.carried
    if (res.swappedFrom) next.gymSwapFrom = res.swappedFrom
    else delete next.gymSwapFrom

    swaps.push({ index: i, fromId: e.id, toId: res.cfg.id })
    return next
  })

  const nextActive = {
    ...active,
    gym: { id: newGym.id, name: gymLabel(newGym) },
    entries: nextEntries,
  }
  return { active: nextActive, swaps }
}

/**
 * Pure helper returning valid, non-colliding manual swaps from this session
 * (`entry.manualSwapFrom` with at least one completed set) that can be saved to the workout's gym.
 */
export function manualSwapCandidates(active, st) {
  if (!active || !Array.isArray(active.entries) || active.backfill || active.editingWorkoutId) return []
  if (gymsOf(st).length <= 1) return []
  const gym = gymFor(st, active.gym?.id)
  if (!gym || gym.id == null) return []

  const existing = gymSwapsOf(gym)
  const gName = gymLabel(gym)
  const targetsByFrom = new Map()
  const orderedFrom = []

  for (const e of active.entries) {
    if (!e || !e.rid || typeof e.manualSwapFrom !== 'string' || !e.manualSwapFrom) continue
    if (!e.id || e.id === e.manualSwapFrom) continue
    const sets = Array.isArray(e.sets) ? e.sets : []
    if (!sets.some(hasCompletedWork)) continue
    let targets = targetsByFrom.get(e.manualSwapFrom)
    if (!targets) {
      targets = new Set()
      targetsByFrom.set(e.manualSwapFrom, targets)
      orderedFrom.push(e.manualSwapFrom)
    }
    targets.add(e.id)
  }

  const out = []
  for (const fromId of orderedFrom) {
    const targets = targetsByFrom.get(fromId)
    if (targets.size !== 1) continue
    const [toId] = targets
    if (existing[fromId] === toId) continue
    if (swapCollisionReason(st, gym.id, fromId, toId) !== null) continue
    out.push({
      fromId,
      toId,
      gymId: gym.id,
      gymName: gName,
      previousToId: existing[fromId] || null,
    })
  }
  return out
}

/**
 * Applies accepted manual swaps onto `st.equipProfiles[gym].swaps` via `withGymSwap`
 * and stamps `gymSwapFrom` on matching entries of the saved workout `workoutId`.
 * Re-validates each swap against the live draft to prevent pairwise collisions.
 */
export function applySavedGymSwaps(st, workoutId, accepted) {
  if (!st || !Array.isArray(accepted) || !accepted.length) return 0
  const workouts = Array.isArray(st.workouts) ? st.workouts : []
  const w = workouts.find(x => x && x.id === workoutId) || null
  const routines = Array.isArray(st.routines) ? st.routines : []
  let applied = 0

  for (const item of accepted) {
    if (!item || item.gymId == null || !item.fromId || !item.toId) continue
    if (swapCollisionReason(st, item.gymId, item.fromId, item.toId) !== null) continue
    st.equipProfiles = withGymSwap(st, item.gymId, item.fromId, item.toId)
    if (w && Array.isArray(w.entries)) {
      for (const en of w.entries) {
        if (!en || en.id !== item.toId || !en.rid) continue
        const r = routines.find(x => x && x.id === en.rid)
        if (r && Array.isArray(r.ex) && r.ex.some(c => c?.id === item.fromId)) {
          en.gymSwapFrom = item.fromId
        }
      }
    }
    applied++
  }
  return applied
}
