// Gym-level and per-routine exercise substitution maps:
//   S.equipProfiles[i].swaps = { [fromId]: toId }
//   S.equipProfiles[i].routineSwaps = { [routineId]: { [fromId]: toId | null } }
//
// At a given gym, exercise A is replaced by exercise B when a workout starts — strictly one hop,
// leaving every routine untouched. Per-routine entries override gym-wide swaps (`null` suppresses
// a gym-wide swap on that routine). A target already present in the raw routine is allowed iff
// its own slot is vacated by another swap in that routine, with fixed-point rollback preventing
// duplicate final IDs. Swapped slots inherit training intent (rep range, effort targets, warm-ups,
// rest, supersets, `side`) and drop machine/load-specific fields (`weight`, `inc`, `note`, `dbLoad`,
// `bodyweight`, `assisted`, `subs`, `subCfg`, `pyramidWeight`, `bands`, `tm`, `tmU`, `tmInc`).
import { exerciseOf, isBodyweightEq, isCardio } from './exercises.ts'
import { isBw, modeOf } from './history.ts'
import { activeGym, gymLabel, gymView, gymsOf, INV_KEYS } from './gym-inventory.ts'
import { currentGymId } from './gym-split.js'
import { usesBands } from './bands.js'
import { hasCompletedWork } from './workout-model.ts'
import { setVideoOf } from './set-videos.js'
import { buildPlannedEntry, builtOutOfProgression } from './session-start.js'

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)
const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key)
const isKey = v => typeof v === 'string' && !!v && v !== '__proto__'

// Training-intent fields carried from the routine slot onto the gym substitute.
// `note` is dropped (seat/pin notes belong to the original machine).
// `inc` is dropped so progression and RPT back-offs use the target's own stack/plates/default step.
// `tm`, `tmU`, and `tmInc` are dropped because training maxes are exercise-specific loads like `weight`/`inc`.
// `side` is kept because `isPerSide(cfg)` reads only from the routine slot (not exercise metadata),
// and per-side slots store `reps`/`repsMin` as the combined both-sides total.
const INHERIT_KEYS = [
  'mode', 'sets', 'setsMax', 'reps', 'repsMin', 'repsMax',
  'sec', 'm', 'min', 'speed',
  'prog', 'rptRir', 'rptRamp', 'topMinRir', 'rptBoRepsMin', 'rptBoRepsMax', 'deloadFactor', 'lastToFailure', 'failureSets',
  'accPct', 'intSets', 'intReps', 'intPct', 'intWins',
  'backoff', 'backoffPct', 'backoffReps',
  'restSec', 'restOff', 'nextRestSec', 'nextRestOff', 'restMin', 'sideRestSec', 'sideRestOff',
  'warmup', 'warmupSets', 'warmupRows', 'warmupRestSec', 'warmupRestOff',
  'sg', 'sgName', 'sgRest', 'sgGap', 'sgCircuit',
  'tempo', 'repHold', 'autoHold', 'intensifier', 'pyramid', 'pyramidRest',
  'side',
]

function findExercise(st, id) {
  if (!isKey(id)) return null
  const known = exerciseOf(id)
  if (known) return known
  const custom = Array.isArray(st?.customEx) ? st.customEx.find(x => x && x.id === id) : null
  return custom || null
}

function isCardioEx(st, id) {
  const ex = findExercise(st, id)
  return ex ? ex.bp === 'cardio' : isCardio(id)
}

/** Clean `{ [fromId]: toId }` global swap map for a gym profile (empty object when absent). */
export function gymSwapsOf(gym) {
  if (!isMap(gym?.swaps)) return {}
  const out = {}
  for (const [k, v] of Object.entries(gym.swaps)) {
    if (isKey(k) && isKey(v) && k !== v) out[k] = v
  }
  return out
}

/**
 * Clean `{ [routineId]: { [fromId]: toId | null } }` override map for a gym profile.
 * `null` explicitly suppresses a gym-wide swap on that routine.
 */
export function gymRoutineSwapsOf(gym) {
  if (!isMap(gym?.routineSwaps)) return {}
  const out = {}
  for (const [rid, map] of Object.entries(gym.routineSwaps)) {
    if (!isKey(rid) || !isMap(map)) continue
    const sub = {}
    for (const [k, v] of Object.entries(map)) {
      if (!isKey(k)) continue
      if (v === null || (isKey(v) && k !== v)) sub[k] = v
    }
    if (Object.keys(sub).length) out[rid] = sub
  }
  return out
}

/**
 * Effective `{ [fromId]: toId }` map for a gym (and optional `routineId`).
 * Routine overrides replace gym-wide swaps; `null` suppresses a gym-wide swap on that routine.
 */
export function effectiveSwapsOf(gym, routineId = null) {
  const eff = gymSwapsOf(gym)
  if (isKey(routineId)) {
    const rSwaps = gymRoutineSwapsOf(gym)
    if (hasOwn(rSwaps, routineId)) {
      for (const [k, v] of Object.entries(rSwaps[routineId])) {
        if (v === null) delete eff[k]
        else eff[k] = v
      }
    }
  }
  return eff
}

/**
 * Counts global swaps plus routine-scoped override entries on `gym`.
 * When `routines` is supplied, excludes orphaned entries whose routine no longer exists.
 */
export function gymSwapCount(gym, routines = null) {
  let n = Object.keys(gymSwapsOf(gym)).length
  const rSwaps = gymRoutineSwapsOf(gym)
  const validRids = Array.isArray(routines)
    ? new Set(routines.filter(r => r && isKey(r.id)).map(r => r.id))
    : null
  for (const [rid, map] of Object.entries(rSwaps)) {
    if (validRids && !validRids.has(rid)) continue
    n += Object.keys(map).length
  }
  return n
}

/**
 * Returns a new `equipProfiles` array with `fromId -> toId` set on `gymId`
 * (globally, or under `routineSwaps[routineId]` where `toId === null` suppresses a global swap).
 * Does not mutate `S`. Returns existing profiles array if inputs are invalid.
 */
export function withGymSwap(S, gymId, fromId, toId, { routineId = null } = {}) {
  const list = Array.isArray(S?.equipProfiles) ? S.equipProfiles : []
  if (gymId == null || !isKey(fromId)) return list
  if (routineId != null) {
    if (!isKey(routineId)) return list
    if (toId !== null && (!isKey(toId) || fromId === toId)) return list
    return list.map(p => {
      if (!p || p.id !== gymId) return p
      const allR = gymRoutineSwapsOf(p)
      const curR = hasOwn(allR, routineId) ? allR[routineId] : {}
      return {
        ...p,
        routineSwaps: { ...allR, [routineId]: { ...curR, [fromId]: toId } },
      }
    })
  }
  if (!isKey(toId) || fromId === toId) return list
  return list.map(p => {
    if (!p || p.id !== gymId) return p
    return { ...p, swaps: { ...gymSwapsOf(p), [fromId]: toId } }
  })
}

/**
 * Returns a new `equipProfiles` array with `fromId` removed from `gymId`'s swaps
 * (or from `routineSwaps[routineId]` when `routineId` is provided).
 * Global deletion also prunes dangling `null` suppressions for `fromId` across `routineSwaps`.
 * Deletes `swaps` / routine submaps / `routineSwaps` when they become empty.
 */
export function withoutGymSwap(S, gymId, fromId, { routineId = null } = {}) {
  const list = Array.isArray(S?.equipProfiles) ? S.equipProfiles : []
  if (gymId == null || !isKey(fromId)) return list
  if (routineId != null) {
    if (!isKey(routineId)) return list
    return list.map(p => {
      if (!p || p.id !== gymId || !isMap(p.routineSwaps)) return p
      const allR = gymRoutineSwapsOf(p)
      if (!hasOwn(allR, routineId) || !hasOwn(allR[routineId], fromId)) return p
      const sub = { ...allR[routineId] }
      delete sub[fromId]
      const nextAll = { ...allR }
      if (Object.keys(sub).length) nextAll[routineId] = sub
      else delete nextAll[routineId]
      const copy = { ...p }
      if (Object.keys(nextAll).length) copy.routineSwaps = nextAll
      else delete copy.routineSwaps
      return copy
    })
  }
  return list.map(p => {
    if (!p || p.id !== gymId || (!isMap(p.swaps) && !isMap(p.routineSwaps))) return p
    const next = gymSwapsOf(p)
    const allR = gymRoutineSwapsOf(p)
    let changed = false
    if (hasOwn(next, fromId)) {
      delete next[fromId]
      changed = true
    }
    const nextAll = { ...allR }
    let rChanged = false
    for (const [rid, map] of Object.entries(allR)) {
      if (hasOwn(map, fromId) && map[fromId] === null) {
        const sub = { ...map }
        delete sub[fromId]
        if (Object.keys(sub).length) nextAll[rid] = sub
        else delete nextAll[rid]
        rChanged = true
        changed = true
      }
    }
    if (!changed) return p
    const copy = { ...p }
    if (Object.keys(next).length) copy.swaps = next
    else delete copy.swaps
    if (rChanged) {
      if (Object.keys(nextAll).length) copy.routineSwaps = nextAll
      else delete copy.routineSwaps
    }
    return copy
  })
}

function canSwapSlotTo(slot, toId, st) {
  if (!slot?.id || !isKey(toId) || toId === slot.id) return false
  if (!findExercise(st, toId)) return false
  return (modeOf(slot) === 'cardio') === isCardioEx(st, toId)
}

function buildInheritedSlot(slot, toId, st) {
  const toEx = findExercise(st, toId)
  const slotCardio = modeOf(slot) === 'cardio'
  const out = { id: toId }
  for (const key of INHERIT_KEYS) {
    if (slot[key] !== undefined) out[key] = slot[key]
  }
  if (!slotCardio) {
    out.weight = 0
    if (isBw(slot) !== isBodyweightEq(toEx)) delete out.repsMax
    if (slot.bands !== undefined && usesBands(st, toId)) out.bands = slot.bands
  }
  return out
}

/**
 * Strictly one-hop fixed-point vacated-slot solver.
 * Exhausts Pass A (unvacated / locked collisions) before Pass B (first-slot-wins duplicate
 * targets) on every iteration so blocked slots never steal targets from unblocked slots.
 */
function resolveSlotsFixedPoint(slots, eff, st, lockedIds = null) {
  const arr = Array.isArray(slots) ? slots : []
  const active = new Array(arr.length)
  const target = new Array(arr.length)

  for (let i = 0; i < arr.length; i++) {
    const slot = arr[i]
    const rawTo = slot?.id && hasOwn(eff, slot.id) ? eff[slot.id] : null
    if (canSwapSlotTo(slot, rawTo, st)) {
      active[i] = true
      target[i] = rawTo
    } else {
      active[i] = false
      target[i] = slot?.id || null
    }
  }

  let changed = true
  while (changed) {
    changed = false
    const fixed = new Set(lockedIds instanceof Set ? lockedIds : [])
    for (let i = 0; i < arr.length; i++) {
      if (!active[i] && arr[i]?.id) fixed.add(arr[i].id)
    }

    // Pass A: revert every active slot targeting an unvacated or locked ID before Pass B.
    for (let i = 0; i < arr.length; i++) {
      if (active[i] && fixed.has(target[i])) {
        active[i] = false
        target[i] = arr[i]?.id || null
        if (arr[i]?.id) fixed.add(arr[i].id)
        changed = true
      }
    }
    if (changed) continue

    // Pass B: resolve duplicate targets among remaining active slots (first slot wins).
    const seen = new Set()
    for (let i = 0; i < arr.length; i++) {
      if (!active[i]) continue
      if (seen.has(target[i])) {
        active[i] = false
        target[i] = arr[i]?.id || null
        changed = true
      } else {
        seen.add(target[i])
      }
    }
  }

  return arr.map((slot, i) => (
    active[i]
      ? { cfg: buildInheritedSlot(slot, target[i], st), swappedFrom: slot.id }
      : { cfg: slot, swappedFrom: null }
  ))
}

/**
 * Checks whether adding `fromId -> toId` on `gymId` (optionally scoped to `routineId`)
 * should be rejected. `toId === null` checks suppressing a gym-wide swap on `routineId`.
 * Returns `null` when allowed, or `{ kind, routineName?, otherFromId? }` when blocked:
 *  - `'same'`: `fromId === toId`
 *  - `'missing'`: source or target exercise does not exist (or invalid `routineId` for `null`)
 *  - `'mode'`: cardio vs non-cardio mismatch
 *  - `'in-routine'`: `toId` remains unvacated in a routine containing `fromId` (or `fromId` cannot swap to `toId`)
 *  - `'swap-collision'`: another swap in the same routine effectively targets `toId` (or `fromId` when suppressing)
 */
export function swapCollisionReason(S, gymId, fromId, toId, { routineId = null } = {}) {
  const routines = Array.isArray(S?.routines) ? S.routines : []
  const gym = gymsOf(S).find(p => p.id === gymId) || null

  if (toId === null) {
    if (!isKey(routineId) || !isKey(fromId) || !findExercise(S, fromId)) return { kind: 'missing' }
    const r = routines.find(x => x && x.id === routineId)
    if (r && Array.isArray(r.ex) && r.ex.some(c => c?.id === fromId)) {
      const nextProfiles = withGymSwap(S, gymId, fromId, null, { routineId })
      const nextGym = gymsOf({ equipProfiles: nextProfiles }).find(p => p.id === gymId) || null
      const nextEff = effectiveSwapsOf(nextGym, routineId)
      for (const c of r.ex) {
        if (c?.id && c.id !== fromId && hasOwn(nextEff, c.id) && nextEff[c.id] === fromId) {
          return { kind: 'swap-collision', routineName: r.name || '', otherFromId: c.id }
        }
      }
    }
    return null
  }

  if (!isKey(fromId) || !isKey(toId)) return { kind: 'missing' }
  if (fromId === toId) return { kind: 'same' }
  const fromEx = findExercise(S, fromId)
  const toEx = findExercise(S, toId)
  if (!fromEx || !toEx) return { kind: 'missing' }

  const toCardio = isCardioEx(S, toId)
  const fromCardio = isCardioEx(S, fromId)
  if (fromCardio !== toCardio) return { kind: 'mode' }

  const nextGym = gym
    ? withGymSwap({ equipProfiles: [gym] }, gymId, fromId, toId, { routineId })[0]
    : {
      id: gymId,
      ...(isKey(routineId) ? { routineSwaps: { [routineId]: { [fromId]: toId } } } : { swaps: { [fromId]: toId } }),
    }

  const scoped = isKey(routineId)
  const affected = scoped
    ? routines.filter(r => r && r.id === routineId && Array.isArray(r.ex) && r.ex.some(c => c?.id === fromId))
    : routines.filter(r => Array.isArray(r?.ex) && r.ex.some(c => c?.id === fromId))

  for (const r of affected) {
    const nextEff = effectiveSwapsOf(nextGym, r.id)
    if (!scoped && nextEff[fromId] !== toId) continue

    if (r.ex.some(c => c?.id === fromId && (modeOf(c) === 'cardio') !== toCardio)) {
      return { kind: 'mode', routineName: r.name || '' }
    }

    if (r.ex.some(c => c?.id === toId)) {
      const resolved = resolveSlotsFixedPoint(r.ex, nextEff, S)
      const allToVacated = r.ex.every((c, i) => (
        c?.id !== toId || (resolved[i].swappedFrom === toId && resolved[i].cfg?.id !== toId)
      ))
      const fromSucceeded = r.ex.some((c, i) => (
        c?.id === fromId && resolved[i].swappedFrom === fromId && resolved[i].cfg?.id === toId
      ))
      if (!allToVacated || !fromSucceeded) {
        return { kind: 'in-routine', routineName: r.name || '' }
      }
    }

    for (const c of r.ex) {
      if (c?.id && c.id !== fromId && hasOwn(nextEff, c.id) && nextEff[c.id] === toId) {
        return { kind: 'swap-collision', routineName: r.name || '', otherFromId: c.id }
      }
    }
  }

  return null
}

/**
 * Resolves a single routine slot for `gym` (one hop, never chained).
 * Uses `resolveSlotsFixedPoint` whenever `slot` belongs to `routine.ex` so vacated-slot
 * rules match `resolveRoutineSlots` identically.
 */
export function resolveGymSlot(slot, gym, st, routine, claimedIds) {
  if (!slot || !slot.id || !gym) return { cfg: slot, swappedFrom: null }
  const eff = effectiveSwapsOf(gym, routine?.id)
  if (routine && Array.isArray(routine.ex)) {
    const idx = routine.ex.indexOf(slot)
    if (idx >= 0) return resolveSlotsFixedPoint(routine.ex, eff, st, claimedIds)[idx]
  }

  const toId = hasOwn(eff, slot.id) ? eff[slot.id] : null
  if (!canSwapSlotTo(slot, toId, st)) return { cfg: slot, swappedFrom: null }
  if (claimedIds instanceof Set && claimedIds.has(toId)) return { cfg: slot, swappedFrom: null }

  if (routine && Array.isArray(routine.ex) && routine.ex.some(c => c && c !== slot && c.id === toId)) {
    const resolved = resolveSlotsFixedPoint(routine.ex, eff, st, claimedIds)
    const allVacated = routine.ex.every((c, i) => (
      !c || c === slot || c.id !== toId || (resolved[i].swappedFrom === toId && resolved[i].cfg?.id !== toId)
    ))
    if (!allVacated) return { cfg: slot, swappedFrom: null }
  }

  return { cfg: buildInheritedSlot(slot, toId, st), swappedFrom: slot.id }
}

/** The gym profile matching `gymId`, else the session/active gym. */
export function gymFor(st, gymId = null) {
  const id = gymId != null ? gymId : currentGymId(st)
  if (id == null) return activeGym(st)
  return gymsOf(st).find(p => p.id === id) || null
}

/**
 * Resolves every slot in `routine` for `gym` (defaults to `gymFor(st)`), strictly one hop
 * with fixed-point vacated-slot rollback so duplicate final IDs can never appear.
 * Returns `Array<{ cfg, swappedFrom }>` aligned with `routine.ex`.
 */
export function resolveRoutineSlots(st, routine, gym = gymFor(st)) {
  const slots = routine ? routine.ex : []
  const eff = effectiveSwapsOf(gym, routine?.id)
  if (!gym || !Object.keys(eff).length) {
    return slots.map(cfg => ({ cfg, swappedFrom: null }))
  }
  return resolveSlotsFixedPoint(slots, eff, st)
}

/**
 * Pure read-only preview helper returning `routine` with active-gym swaps applied.
 * Preserves exact object identity when fewer than 2 gyms exist or no slot swaps.
 */
export function resolvedRoutineForPreview(st, routine, gym = gymFor(st)) {
  if (!routine || !Array.isArray(routine.ex) || gymsOf(st).length < 2) return routine
  const resolved = resolveRoutineSlots(st, routine, gym)
  if (!resolved.some(x => x.swappedFrom != null)) return routine
  return { ...routine, ex: resolved.map(x => x.cfg) }
}

/**
 * Pure read-only preview helper returning `routines` with active-gym swaps applied.
 * Preserves exact array identity when fewer than 2 gyms exist or no slot swaps.
 */
export function resolvedRoutinesForPreview(st, routines, gym = gymFor(st)) {
  if (!Array.isArray(routines) || !routines.length || gymsOf(st).length < 2) return routines
  let changed = false
  const out = routines.map(r => {
    const next = resolvedRoutineForPreview(st, r, gym)
    if (next !== r) changed = true
    return next
  })
  return changed ? out : routines
}

function findRoutineSlot(entries, idx, baseId, routine) {
  if (!routine || !Array.isArray(routine.ex)) return null
  let twinsBefore = 0
  for (let j = 0; j < idx; j++) {
    const e = entries[j]
    if (e && !e.addedInSession && e.rid === routine.id && (e.gymSwapFrom || e.id) === baseId) twinsBefore++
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
 * entries stay untouched. Uses a 3-state fixed-point rollback (`'swap' -> 'base' -> 'keep'`)
 * per routine so vacated chains, cycles, and cascading locked-entry collisions stay valid.
 */
export function reResolveWorkoutForGym(active, st, newGym, { lockedIndices, prevGymId } = {}) {
  if (!active || !Array.isArray(active.entries) || !newGym || newGym.id == null) {
    return { active, swaps: [] }
  }

  const entries = active.entries
  const routines = Array.isArray(st?.routines) ? st.routines : []
  const curGym = gymFor(st, prevGymId != null ? prevGymId : active.gym?.id)
  const gymSt = gymViewForSwitch(st, newGym, active)

  const lockedByRid = new Map()
  const unlockedByRid = new Map()
  const addLocked = (rid, id) => {
    if (!rid || !id) return
    let set = lockedByRid.get(rid)
    if (!set) { set = new Set(); lockedByRid.set(rid, set) }
    set.add(id)
  }

  entries.forEach((e, i) => {
    const sets = Array.isArray(e?.sets) ? e.sets : []
    const baseId = e ? (e.gymSwapFrom || e.id) : null
    const routine = e?.rid ? routines.find(r => r && r.id === e.rid) || null : null
    const slot = baseId && routine ? findRoutineSlot(entries, i, baseId, routine) : null
    const curEff = effectiveSwapsOf(curGym, e?.rid)
    const manuallyChangedGymSwap = e?.gymSwapFrom != null && curEff[e.gymSwapFrom] !== e.id
    const locked = !e || !e.id || !e.rid
      || e.addedInSession === true
      || e.manualSwapFrom != null
      || manuallyChangedGymSwap
      || e.sessionTarget != null
      || (lockedIndices instanceof Set && lockedIndices.has(i))
      || sets.some(s => hasCompletedWork(s) || !!setVideoOf(s))
      || !slot

    if (locked) {
      if (e?.rid && e?.id) addLocked(e.rid, e.id)
      return
    }

    const newEff = effectiveSwapsOf(newGym, e.rid)
    const rawTo = slot?.id && hasOwn(newEff, slot.id) ? newEff[slot.id] : null
    const canSwap = canSwapSlotTo(slot, rawTo, gymSt)
    const item = {
      index: i,
      entry: e,
      routine,
      slot,
      wantSwapTo: canSwap ? rawTo : null,
      state: canSwap ? 'swap' : 'base',
    }
    let list = unlockedByRid.get(e.rid)
    if (!list) { list = []; unlockedByRid.set(e.rid, list) }
    list.push(item)
  })

  const idOf = u => (u.state === 'swap' ? u.wantSwapTo : u.state === 'base' ? u.slot.id : u.entry.id)
  const canFallback = u => (u.state === 'swap' ? true : u.state === 'base' ? u.entry.id !== u.slot.id : false)
  const fallback = u => { u.state = u.state === 'swap' ? 'base' : 'keep' }

  const decidedByIndex = new Map()
  for (const [rid, items] of unlockedByRid.entries()) {
    const lockedIds = lockedByRid.get(rid) || new Set()
    let changed = true
    while (changed) {
      changed = false
      const fixed = new Set(lockedIds)
      for (const u of items) {
        if (!canFallback(u)) fixed.add(idOf(u))
      }

      // Pass A: exhaust collisions with fixed/locked IDs before Pass B.
      for (const u of items) {
        if (canFallback(u) && fixed.has(idOf(u))) {
          fallback(u)
          if (!canFallback(u)) fixed.add(idOf(u))
          changed = true
        }
      }
      if (changed) continue

      // Pass B: resolve duplicate IDs among remaining movable items (first item wins).
      const seen = new Set()
      for (const u of items) {
        const id = idOf(u)
        if (seen.has(id) && canFallback(u)) {
          fallback(u)
          changed = true
        } else {
          seen.add(id)
        }
      }
    }
    for (const u of items) decidedByIndex.set(u.index, u)
  }

  const swaps = []
  const nextEntries = entries.map((e, i) => {
    const u = decidedByIndex.get(i)
    if (!u || u.state === 'keep') return e
    const targetId = idOf(u)
    if (targetId === e.id) return e

    const cfg = u.state === 'swap' ? buildInheritedSlot(u.slot, u.wantSwapTo, gymSt) : u.slot
    const swappedFrom = u.state === 'swap' ? u.slot.id : null
    const noProg = builtOutOfProgression(e, u.routine)
    const { deload, target, plan, planned, carried, sets } = buildPlannedEntry(gymSt, cfg, u.routine, { noProg })
    const next = {
      ...e,
      id: cfg.id,
      target,
      plan,
      planned,
      sets,
      ...(deload ? { noProg: true } : {}),
    }
    if (carried) next.carried = true
    else delete next.carried
    if (swappedFrom) next.gymSwapFrom = swappedFrom
    else delete next.gymSwapFrom

    swaps.push({ index: i, fromId: e.id, toId: cfg.id })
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
 * Handles vacated-slot chains/cycles, routine-only collision fallbacks, multi-routine global
 * override defaults, and topologically orders vacating swaps before dependent swaps.
 */
export function manualSwapCandidates(active, st) {
  if (!active || !Array.isArray(active.entries) || active.backfill || active.editingWorkoutId) return []
  if (gymsOf(st).length <= 1) return []
  const gym = gymFor(st, active.gym?.id)
  if (!gym || gym.id == null) return []

  const routines = Array.isArray(st?.routines) ? st.routines : []
  const gName = gymLabel(gym)
  const globalSwaps = gymSwapsOf(gym)
  const routineSwapsAll = gymRoutineSwapsOf(gym)

  // Group by (rid, fromId) first so intra-routine ambiguity is rejected without hiding per-routine splits.
  const byRidFrom = new Map()
  const orderedPairs = []
  for (const e of active.entries) {
    if (!e || !isKey(e.rid) || !isKey(e.manualSwapFrom)) continue
    if (!isKey(e.id) || e.id === e.manualSwapFrom) continue
    const sets = Array.isArray(e.sets) ? e.sets : []
    if (!sets.some(hasCompletedWork)) continue
    const pk = `${e.rid}\u0000${e.manualSwapFrom}`
    let rec = byRidFrom.get(pk)
    if (!rec) {
      rec = { rid: e.rid, fromId: e.manualSwapFrom, targets: new Set() }
      byRidFrom.set(pk, rec)
      orderedPairs.push(rec)
    }
    rec.targets.add(e.id)
  }

  const survivingByFrom = new Map()
  const orderedFrom = []
  for (const rec of orderedPairs) {
    if (rec.targets.size !== 1) continue
    const [toId] = rec.targets
    let list = survivingByFrom.get(rec.fromId)
    if (!list) {
      list = []
      survivingByFrom.set(rec.fromId, list)
      orderedFrom.push(rec.fromId)
    }
    list.push({ rid: rec.rid, toId })
  }

  const groups = []
  for (const fromId of orderedFrom) {
    const entries = survivingByFrom.get(fromId)
    const distinctTargets = new Set(entries.map(x => x.toId))
    if (distinctTargets.size === 1) {
      const toId = entries[0].toId
      const rids = [...new Set(entries.map(x => x.rid))]
      if (rids.every(rid => effectiveSwapsOf(gym, rid)[fromId] === toId)) continue
      groups.push({ fromId, toId, rids, singleRid: rids.length === 1 ? rids[0] : null, forceScopeOnly: false })
    } else {
      for (const { rid, toId } of entries) {
        if (effectiveSwapsOf(gym, rid)[fromId] === toId) continue
        groups.push({ fromId, toId, rids: [rid], singleRid: rid, forceScopeOnly: true })
      }
    }
  }

  const withTrialGroups = (subset, routineId = null) => {
    let equipProfiles = st.equipProfiles
    for (const o of subset) {
      equipProfiles = withGymSwap({ equipProfiles }, gym.id, o.fromId, o.toId, { routineId })
    }
    return { ...st, equipProfiles }
  }

  // Pass 1: solo global checks.
  for (const g of groups) {
    g.soloGlobal = g.forceScopeOnly ? { kind: 'forced' } : swapCollisionReason(st, gym.id, g.fromId, g.toId)
    g.canGlobal = g.soloGlobal === null
    g.validRoutineOnly = false
  }

  // Pass 1b: promote `in-routine`-blocked global candidates that form valid same-session chains/cycles.
  let globalPool = groups.filter(g => !g.forceScopeOnly && (g.canGlobal || g.soloGlobal?.kind === 'in-routine'))
  let changed = true
  while (changed) {
    changed = false
    const next = []
    for (const g of globalPool) {
      if (g.canGlobal) { next.push(g); continue }
      const trialPeers = globalPool.filter(o => (
        o === g || (o.fromId !== g.fromId && o.toId !== g.toId && o.rids.some(rid => g.rids.includes(rid)))
      ))
      const trialSt = withTrialGroups(trialPeers)
      if (swapCollisionReason(trialSt, gym.id, g.fromId, g.toId) === null) next.push(g)
      else changed = true
    }
    globalPool = next
  }
  for (const g of globalPool) g.canGlobal = true

  // Pass 2: routine-only fallback (solo + batch chains/cycles within that routine).
  const byRoutineFallback = new Map()
  for (const g of groups) {
    if (g.canGlobal || !g.singleRid) continue
    g.soloRoutine = swapCollisionReason(st, gym.id, g.fromId, g.toId, { routineId: g.singleRid })
    g.validRoutineOnly = g.soloRoutine === null
    if (g.validRoutineOnly || g.soloRoutine?.kind === 'in-routine') {
      let list = byRoutineFallback.get(g.singleRid)
      if (!list) { list = []; byRoutineFallback.set(g.singleRid, list) }
      list.push(g)
    }
  }
  for (const [rid, list] of byRoutineFallback.entries()) {
    let pool = list.slice()
    let rChanged = true
    while (rChanged) {
      rChanged = false
      const next = []
      for (const g of pool) {
        if (g.validRoutineOnly) { next.push(g); continue }
        const peers = pool.filter(o => o === g || (o.fromId !== g.fromId && o.toId !== g.toId))
        const allInRid = groups.filter(o => o.canGlobal && o.rids.includes(rid) && o.fromId !== g.fromId && o.toId !== g.toId)
        const trialPeers = [...peers]
        for (const o of allInRid) {
          if (!trialPeers.some(x => x.fromId === o.fromId || x.toId === o.toId)) trialPeers.push(o)
        }
        const trialSt = withTrialGroups(trialPeers, rid)
        if (swapCollisionReason(trialSt, gym.id, g.fromId, g.toId, { routineId: rid }) === null) next.push(g)
        else rChanged = true
      }
      pool = next
    }
    for (const g of pool) g.validRoutineOnly = true
  }

  const out = []
  for (const g of groups) {
    if (!g.canGlobal && !g.validRoutineOnly) continue
    const rid = g.singleRid
    const rObj = rid ? routines.find(r => r && r.id === rid) : null
    const rMap = rid && hasOwn(routineSwapsAll, rid) ? routineSwapsAll[rid] : {}
    const hasRoutineOverride = rid ? hasOwn(rMap, g.fromId) : false
    const hasGlobalSwap = hasOwn(globalSwaps, g.fromId)
    const previousToId = (rid ? effectiveSwapsOf(gym, rid)[g.fromId] : globalSwaps[g.fromId]) || null
    const previousScope = hasRoutineOverride ? 'routine' : hasGlobalSwap ? 'global' : null
    const fromRoutineCount = routines.filter(r => Array.isArray(r?.ex) && r.ex.some(c => c?.id === g.fromId)).length
    const scopeOnly = !g.canGlobal || previousScope === 'routine'
    const needsRoutineScope = Boolean(rid && (scopeOnly || (previousScope === 'global' && fromRoutineCount > 1)))
    out.push({
      fromId: g.fromId,
      toId: g.toId,
      gymId: gym.id,
      gymName: gName,
      previousToId,
      ...(needsRoutineScope ? { routineId: rid, routineName: rObj?.name || '' } : {}),
      ...(needsRoutineScope && scopeOnly ? { scopeOnly: true } : {}),
    })
  }

  // Stable topological sort (min-index Kahn's): place vacating B -> C ahead of dependent A -> B
  // while preserving original workout order whenever there is no dependency.
  if (out.length <= 1) return out
  const shareRoutine = (a, b) => {
    if (a.routineId && b.routineId) return a.routineId === b.routineId
    if (a.routineId) {
      const r = routines.find(x => x && x.id === a.routineId)
      return !!(r && Array.isArray(r.ex) && r.ex.some(c => c?.id === a.fromId) && r.ex.some(c => c?.id === b.fromId))
    }
    if (b.routineId) {
      const r = routines.find(x => x && x.id === b.routineId)
      return !!(r && Array.isArray(r.ex) && r.ex.some(c => c?.id === a.fromId) && r.ex.some(c => c?.id === b.fromId))
    }
    return routines.some(r => Array.isArray(r?.ex) && r.ex.some(c => c?.id === a.fromId) && r.ex.some(c => c?.id === b.fromId))
  }

  const n = out.length
  const deps = Array.from({ length: n }, () => [])
  const inDeg = new Array(n).fill(0)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (j === i) continue
      if (out[j].fromId === out[i].toId && shareRoutine(out[i], out[j])) {
        deps[j].push(i)
        inDeg[i]++
      }
    }
  }
  const emitted = new Array(n).fill(false)
  const sorted = []
  while (sorted.length < n) {
    let pick = -1
    for (let i = 0; i < n; i++) {
      if (!emitted[i] && inDeg[i] === 0) { pick = i; break }
    }
    if (pick < 0) {
      // Cycle remainder: emit in original index order.
      for (let i = 0; i < n; i++) {
        if (!emitted[i]) { emitted[i] = true; sorted.push(out[i]) }
      }
      break
    }
    emitted[pick] = true
    sorted.push(out[pick])
    for (const nextIdx of deps[pick]) inDeg[nextIdx]--
  }
  return sorted
}

/**
 * Applies accepted manual swaps onto `st.equipProfiles[gym].swaps` or `routineSwaps[routineId]`
 * and stamps `gymSwapFrom` on matching entries of the saved workout `workoutId`.
 * Applies iteratively so vacating chains work regardless of order, then runs a trial-state
 * commit for valid cycles (e.g. `A <-> B`), while preserving first-wins collision rejection.
 */
export function applySavedGymSwaps(st, workoutId, accepted) {
  if (!st || !Array.isArray(accepted) || !accepted.length) return 0
  const workouts = Array.isArray(st.workouts) ? st.workouts : []
  const w = workouts.find(x => x && x.id === workoutId) || null
  const routines = Array.isArray(st.routines) ? st.routines : []
  const stampEntry = item => {
    if (!w || !Array.isArray(w.entries)) return
    for (const en of w.entries) {
      if (!en || en.id !== item.toId || en.gymSwapFrom || !en.rid) continue
      if (item.routineId && en.rid !== item.routineId) continue
      const r = routines.find(x => x && x.id === en.rid)
      if (r && Array.isArray(r.ex) && r.ex.some(c => c?.id === item.fromId)) {
        en.gymSwapFrom = item.fromId
      }
    }
  }

  let pending = accepted
    .filter(item => item && item.gymId != null && isKey(item.fromId) && isKey(item.toId))
    .map(item => ({
      gymId: item.gymId,
      fromId: item.fromId,
      toId: item.toId,
      routineId: isKey(item.routineId) ? item.routineId : null,
    }))
  let applied = 0

  // Pass 1: iterative fixed-point apply (handles A -> B, B -> C in any order).
  let progress = true
  while (progress && pending.length) {
    progress = false
    const deferred = []
    for (const item of pending) {
      if (swapCollisionReason(st, item.gymId, item.fromId, item.toId, { routineId: item.routineId }) === null) {
        st.equipProfiles = withGymSwap(st, item.gymId, item.fromId, item.toId, { routineId: item.routineId })
        stampEntry(item)
        applied++
        progress = true
      } else {
        deferred.push(item)
      }
    }
    pending = deferred
  }

  // Pass 2: trial-state commit for valid cycles (e.g. A <-> B) blocked solo only by 'in-routine'.
  if (pending.length) {
    const cycleCandidates = []
    const seenFrom = new Set()
    const seenTo = new Set()
    for (const item of pending) {
      const reason = swapCollisionReason(st, item.gymId, item.fromId, item.toId, { routineId: item.routineId })
      if (reason?.kind !== 'in-routine') continue
      const fk = `${item.gymId}\u0000${item.routineId || ''}\u0000${item.fromId}`
      const tk = `${item.gymId}\u0000${item.routineId || ''}\u0000${item.toId}`
      if (seenFrom.has(fk) || seenTo.has(tk)) continue
      seenFrom.add(fk)
      seenTo.add(tk)
      cycleCandidates.push(item)
    }
    let trial = cycleCandidates
    let pruned = true
    while (pruned && trial.length) {
      pruned = false
      let profiles = st.equipProfiles
      for (const item of trial) {
        profiles = withGymSwap({ equipProfiles: profiles }, item.gymId, item.fromId, item.toId, { routineId: item.routineId })
      }
      const trialSt = { ...st, equipProfiles: profiles }
      const next = []
      for (const item of trial) {
        if (swapCollisionReason(trialSt, item.gymId, item.fromId, item.toId, { routineId: item.routineId }) === null) {
          next.push(item)
        } else {
          pruned = true
        }
      }
      trial = next
    }
    for (const item of trial) {
      st.equipProfiles = withGymSwap(st, item.gymId, item.fromId, item.toId, { routineId: item.routineId })
      stampEntry(item)
      applied++
    }
  }

  return applied
}
