// Gym-level exercise substitution map (`S.equipProfiles[i].swaps = { [fromId]: toId }`).
//
// At a given gym, exercise A is replaced by exercise B when a workout starts — one hop,
// leaving every routine untouched. Swapped slots inherit training intent (rep range, effort
// targets, warm-ups, rest, supersets, `side`) and drop machine/load-specific fields (`weight`,
// `inc`, `note`, `dbLoad`, `bodyweight`, `assisted`, `subs`, `subCfg`, `pyramidWeight`, `bands`).
import { exerciseOf, isBodyweightEq, isCardio } from './exercises.js'
import { isBw, modeOf } from './history.js'
import { activeGym, gymsOf } from './gym-inventory.js'
import { currentGymId } from './gym-split.js'
import { usesBands } from './bands.js'

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)

// Training-intent fields carried from the routine slot onto the gym substitute.
// `note` is dropped (seat/pin notes belong to the original machine).
// `inc` is dropped so progression and RPT back-offs use the target's own stack/plates/default step.
// `side` is kept because `isPerSide(cfg)` reads only from the routine slot (not exercise metadata),
// and per-side slots store `reps`/`repsMin` as the combined both-sides total.
const INHERIT_KEYS = [
  'mode', 'sets', 'setsMax', 'reps', 'repsMin', 'repsMax',
  'sec', 'm', 'min', 'speed',
  'prog', 'rptRir', 'rptRamp', 'topMinRir', 'deloadFactor', 'lastToFailure',
  'backoff', 'backoffPct',
  'restSec', 'restOff', 'nextRestSec', 'nextRestOff',
  'warmup', 'warmupSets', 'warmupRows', 'warmupRestSec', 'warmupRestOff',
  'sg', 'sgName', 'sgRest', 'sgCircuit',
  'tempo', 'intensifier', 'pyramid', 'pyramidRest',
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
  const slots = Array.isArray(routine?.ex) ? routine.ex : []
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
