import { describe, it, expect } from 'vitest'
import {
  gymSwapsOf,
  gymRoutineSwapsOf,
  effectiveSwapsOf,
  gymSwapCount,
  withGymSwap,
  withoutGymSwap,
  swapCollisionReason,
  resolveGymSlot,
  resolveRoutineSlots,
  resolvedRoutineForPreview,
  resolvedRoutinesForPreview,
  reResolveWorkoutForGym,
  manualSwapCandidates,
  applySavedGymSwaps,
} from './gym-swaps.js'
import { buildSessionEntries } from './session-start.js'
import { buildCombinedEntries } from './session-merge.js'
import { buildCompletedWorkout } from './finish-workout.ts'
import { finishCompare } from './finish-compare.js'
import { leftoversOf, leadEntries } from './leftovers.js'
import { previewNextRptSession } from './rpt-preview.js'
import { routineSlotIndex, routineChangesFromEntry } from './routines.ts'
import { withExGym, gymSplitView } from './gym-split.js'
import { dropBrokenRows } from './backup-sane.js'
import { convertStateUnit } from './units.js'
import { cascadeWeight } from './history.ts'
import { weightIncrement } from './progression.ts'
import { backoffGrid } from './plates.ts'
import { switchGym } from './gym-inventory.ts'
import { stampChange, mergeStates, inUnitOf } from './sync-merge.ts'
import { routineOffers } from './routine-update.ts'

// Verified catalogue IDs:
// '0743' = sled hack squat (upper legs, sled machine, default inc 5 kg)
// '1873' = lever leg extension (plate loaded) (upper legs, leverage machine, default inc 5 kg)
// '1571' = lever one leg extension (upper legs, leverage machine)
// '0031' = barbell curl (upper arms, barbell, default inc 2.5 kg)
// '0447' = ez barbell curl (upper arms, ez barbell, default inc 2.5 kg)
// '1161' = rowing (with rowing machine) (cardio)
// '1549' = double leg butt kick (cardio)
// '1001' = band single leg split squat (band)
const HACK = '0743'
const LEG_EXT = '1873'
const ONE_LEG_EXT = '1571'
const BB_CURL = '0031'
const EZ_CURL = '0447'
const ROW_CARDIO = '1161'
const KICK_CARDIO = '1549'
const BAND_SQ = '1001'

function baseState(over = {}) {
  return {
    unit: 'kg',
    workouts: [],
    routines: [],
    customEx: [],
    bodyweight: [],
    measurements: [],
    week: {},
    dayPlan: {},
    queue: null,
    restSec: 90,
    exNotes: {},
    favEx: [],
    gymCards: [],
    equipProfiles: [],
    activeEquipId: null,
    exWeights: {},
    barWeights: {},
    ...over,
  }
}

describe('gym-swaps: resolveGymSlot & resolveRoutineSlots', () => {
  it('inherits training-intent fields (including side) and drops machine/load-specific fields (including note and inc)', () => {
    const slot = {
      id: HACK,
      mode: 'reps',
      sets: 3,
      repsMin: 6,
      reps: 8,
      repsMax: 12,
      prog: 'rpt',
      rptRir: [2, 1, 0],
      topMinRir: 2,
      rptBoRepsMin: 8,
      rptBoRepsMax: 12,
      deloadFactor: 0.85,
      lastToFailure: true,
      restSec: 180,
      restOff: false,
      nextRestSec: 120,
      warmup: 'own',
      warmupSets: 2,
      warmupRows: [{ wp: 50, r: 8 }, { wp: 75, r: 4 }],
      warmupRestSec: 60,
      sg: 'A',
      sgName: 'Legs A',
      tempo: '3-1-1-0',
      side: true,
      // machine/load-specific fields that MUST be dropped:
      weight: 180,
      inc: 10,
      note: 'Seat pin 4, narrow stance',
      dbLoad: 'each',
      bodyweight: false,
      assisted: false,
      subs: [LEG_EXT],
      subCfg: { [LEG_EXT]: { weight: 60 } },
      pyramidWeight: [100, 120, 140],
      bands: ['b-red'],
    }
    const gym = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const st = baseState({ equipProfiles: [gym], activeEquipId: 'g2' })
    const routine = { id: 'r1', name: 'LEGS', ex: [slot] }

    const { cfg, swappedFrom } = resolveGymSlot(slot, gym, st, routine)
    expect(swappedFrom).toBe(HACK)
    expect(cfg.id).toBe(LEG_EXT)
    expect(cfg.weight).toBe(0)

    // Training intent inherited
    expect(cfg.mode).toBe('reps')
    expect(cfg.sets).toBe(3)
    expect(cfg.repsMin).toBe(6)
    expect(cfg.reps).toBe(8)
    expect(cfg.repsMax).toBe(12)
    expect(cfg.prog).toBe('rpt')
    expect(cfg.rptRir).toEqual([2, 1, 0])
    expect(cfg.topMinRir).toBe(2)
    expect(cfg.rptBoRepsMin).toBe(8)
    expect(cfg.rptBoRepsMax).toBe(12)
    expect(cfg.deloadFactor).toBe(0.85)
    expect(cfg.lastToFailure).toBe(true)
    expect(cfg.restSec).toBe(180)
    expect(cfg.restOff).toBe(false)
    expect(cfg.nextRestSec).toBe(120)
    expect(cfg.warmup).toBe('own')
    expect(cfg.warmupSets).toBe(2)
    expect(cfg.warmupRows).toEqual([{ wp: 50, r: 8 }, { wp: 75, r: 4 }])
    expect(cfg.warmupRestSec).toBe(60)
    expect(cfg.sg).toBe('A')
    expect(cfg.sgName).toBe('Legs A')
    expect(cfg.tempo).toBe('3-1-1-0')
    expect(cfg.side).toBe(true)

    // Machine/load-specific dropped
    expect('note' in cfg).toBe(false)
    expect('inc' in cfg).toBe(false)
    expect('dbLoad' in cfg).toBe(false)
    expect('bodyweight' in cfg).toBe(false)
    expect('assisted' in cfg).toBe(false)
    expect('subs' in cfg).toBe(false)
    expect('subCfg' in cfg).toBe(false)
    expect('pyramidWeight' in cfg).toBe(false)
    expect('bands' in cfg).toBe(false)
  })

  it('drops repsMax when swapping between loaded and bodyweight exercises, and keeps bands only when target uses bands', () => {
    const slot = { id: HACK, sets: 3, reps: 10, repsMax: 15, weight: 100, bands: ['b-red'] }
    const gym = { id: 'g2', name: 'Gym B', swaps: { [HACK]: BAND_SQ } }
    const st = baseState({ equipProfiles: [gym], activeEquipId: 'g2' })
    const { cfg } = resolveGymSlot(slot, gym, st, { id: 'r1', ex: [slot] })
    expect(cfg.id).toBe(BAND_SQ)
    expect('repsMax' in cfg).toBe(false)
    expect(cfg.bands).toEqual(['b-red'])
  })

  it('uses target exercise increment and stack/plate backoffGrid once slot inc is dropped', () => {
    const slot = { id: HACK, sets: 3, repsMin: 6, reps: 10, weight: 140, inc: 10, prog: 'rpt' }
    const gym = {
      id: 'g2',
      name: 'Gym B',
      swaps: { [HACK]: BB_CURL },
      stackWeights: { [BB_CURL]: { weights: [20, 22.5, 25, 27.5, 30], _ts: 1 } },
    }
    const st = baseState({
      equipProfiles: [gym],
      activeEquipId: 'g2',
      stackWeights: gym.stackWeights,
    })
    const { cfg } = resolveGymSlot(slot, gym, st, { id: 'r1', ex: [slot] })
    expect('inc' in cfg).toBe(false)
    // Barbell curl default increment is 2.5 kg (not Hack Squat's 10 kg slot inc or 5 kg leg default)
    expect(weightIncrement(cfg, 'kg')).toBe(2.5)
    // backoffGrid resolves the target exercise's own stack in the active gym
    expect(backoffGrid(st, cfg)).toEqual([20, 22.5, 25, 27.5, 30])
  })

  it('enforces one-hop only (never chains A -> B -> C)', () => {
    const slot = { id: HACK, sets: 3, reps: 8, weight: 100 }
    const gym = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } }
    const st = baseState({ equipProfiles: [gym], activeEquipId: 'g2' })
    const { cfg, swappedFrom } = resolveGymSlot(slot, gym, st, { id: 'r1', ex: [slot] })
    expect(cfg.id).toBe(LEG_EXT)
    expect(swappedFrom).toBe(HACK)
  })

  it('returns original slot reference untouched on missing gym, missing swap, missing exercise, cardio mismatch, or target already in routine', () => {
    const slot = { id: HACK, sets: 3, reps: 8, weight: 100 }
    const st = baseState()

    // Missing gym
    expect(resolveGymSlot(slot, null, st, { id: 'r1', ex: [slot] })).toEqual({ cfg: slot, swappedFrom: null })
    // Empty swaps
    expect(resolveGymSlot(slot, { id: 'g1' }, st, { id: 'r1', ex: [slot] })).toEqual({ cfg: slot, swappedFrom: null })
    // Self swap ignored
    expect(resolveGymSlot(slot, { id: 'g1', swaps: { [HACK]: HACK } }, st, { id: 'r1', ex: [slot] })).toEqual({ cfg: slot, swappedFrom: null })
    // Missing target exercise
    expect(resolveGymSlot(slot, { id: 'g1', swaps: { [HACK]: 'does-not-exist' } }, st, { id: 'r1', ex: [slot] })).toEqual({ cfg: slot, swappedFrom: null })
    // Cardio mismatch (reps -> cardio)
    expect(resolveGymSlot(slot, { id: 'g1', swaps: { [HACK]: ROW_CARDIO } }, st, { id: 'r1', ex: [slot] })).toEqual({ cfg: slot, swappedFrom: null })
    // Cardio mismatch (cardio -> reps)
    const cardioSlot = { id: ROW_CARDIO, mode: 'cardio', sets: 1, min: 20, speed: 8 }
    expect(resolveGymSlot(cardioSlot, { id: 'g1', swaps: { [ROW_CARDIO]: HACK } }, st, { id: 'r1', ex: [cardioSlot] })).toEqual({ cfg: cardioSlot, swappedFrom: null })
    // Cardio -> cardio allowed
    const cardioRes = resolveGymSlot(cardioSlot, { id: 'g1', swaps: { [ROW_CARDIO]: KICK_CARDIO } }, st, { id: 'r1', ex: [cardioSlot] })
    expect(cardioRes.swappedFrom).toBe(ROW_CARDIO)
    expect(cardioRes.cfg.id).toBe(KICK_CARDIO)
    // Target already in routine
    const routineWithTarget = { id: 'r1', ex: [slot, { id: LEG_EXT, sets: 3, reps: 10 }] }
    const blocked = resolveGymSlot(slot, { id: 'g1', swaps: { [HACK]: LEG_EXT } }, st, routineWithTarget)
    expect(blocked.cfg).toBe(slot)
    expect(blocked.swappedFrom).toBeNull()
  })

  it('prevents two slots in the same routine from colliding onto the same target', () => {
    const routine = {
      id: 'r1',
      name: 'LEGS',
      ex: [
        { id: HACK, sets: 3, reps: 8, weight: 120 },
        { id: ONE_LEG_EXT, sets: 3, reps: 12, weight: 40 },
      ],
    }
    const gym = {
      id: 'g2',
      name: 'Gym B',
      swaps: { [HACK]: LEG_EXT, [ONE_LEG_EXT]: LEG_EXT },
    }
    const st = baseState({ equipProfiles: [gym], activeEquipId: 'g2', routines: [routine] })
    const resolved = resolveRoutineSlots(st, routine)
    expect(resolved[0].cfg.id).toBe(LEG_EXT)
    expect(resolved[0].swappedFrom).toBe(HACK)
    // Second slot falls back to its original exercise rather than colliding on LEG_EXT
    expect(resolved[1].cfg.id).toBe(ONE_LEG_EXT)
    expect(resolved[1].swappedFrom).toBeNull()
  })
})

describe('gym-swaps: swapCollisionReason & map mutators', () => {
  it('rejects self-swap, missing exercise, mode mismatch, target already in routine, and swap-to-same-target in shared routine', () => {
    const rLegs = { id: 'r1', name: 'LEGS', ex: [{ id: HACK, sets: 3, reps: 8 }, { id: ONE_LEG_EXT, sets: 3, reps: 12 }] }
    const rArms = { id: 'r2', name: 'ARMS', ex: [{ id: BB_CURL, sets: 3, reps: 10 }] }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const st = baseState({ equipProfiles: [g2], activeEquipId: 'g2', routines: [rLegs, rArms] })

    expect(swapCollisionReason(st, 'g2', HACK, HACK)).toEqual({ kind: 'same' })
    expect(swapCollisionReason(st, 'g2', HACK, 'missing-id')).toEqual({ kind: 'missing' })
    expect(swapCollisionReason(st, 'g2', HACK, ROW_CARDIO)).toEqual({ kind: 'mode' })
    // Target ONE_LEG_EXT already in LEGS which contains HACK
    expect(swapCollisionReason(st, 'g2', HACK, ONE_LEG_EXT)).toEqual({ kind: 'in-routine', routineName: 'LEGS' })
    // Target LEG_EXT is already targeted by HACK -> LEG_EXT in LEGS, which also contains ONE_LEG_EXT
    expect(swapCollisionReason(st, 'g2', ONE_LEG_EXT, LEG_EXT)).toEqual({
      kind: 'swap-collision',
      routineName: 'LEGS',
      otherFromId: HACK,
    })
    // Updating existing swap for HACK is allowed
    expect(swapCollisionReason(st, 'g2', HACK, LEG_EXT)).toBeNull()
    // Swapping BB_CURL (only in ARMS) to LEG_EXT (no shared routine with HACK) is allowed
    expect(swapCollisionReason(st, 'g2', BB_CURL, LEG_EXT)).toBeNull()
    expect(swapCollisionReason(st, 'g2', BB_CURL, EZ_CURL)).toBeNull()
  })

  it('adds and removes swaps cleanly without mutating input state', () => {
    const st = baseState({ equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }] })
    const p1 = withGymSwap(st, 'g2', HACK, LEG_EXT)
    expect(gymSwapsOf(p1[1])).toEqual({ [HACK]: LEG_EXT })
    expect(st.equipProfiles[1].swaps).toBeUndefined()

    const p2 = withoutGymSwap({ ...st, equipProfiles: p1 }, 'g2', HACK)
    expect('swaps' in p2[1]).toBe(false)
  })
})

describe('gym-swaps: session-start integration, deletion cleanup, backup/restore & calibration cascade', () => {
  it('produces byte-for-byte identical session entries when no swaps exist', () => {
    const routine = {
      id: 'r1',
      name: 'LEGS',
      ex: [
        { id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 140, inc: 5, prog: 'rpt', rptRir: [2, 1, 0], note: 'Pin 4' },
        { id: BB_CURL, sets: 3, repsMin: 8, reps: 12, weight: 30, prog: 'double' },
      ],
    }
    const plain = baseState({ routines: [routine] })
    const withEmptyGym = baseState({
      routines: [routine],
      equipProfiles: [{ id: 'g1', name: 'Main', equipment: [] }],
      activeEquipId: 'g1',
    })
    const withUnrelatedSwap = baseState({
      routines: [routine],
      equipProfiles: [{ id: 'g1', name: 'Main', equipment: [], swaps: { [ONE_LEG_EXT]: LEG_EXT } }],
      activeEquipId: 'g1',
    })

    const baseline = JSON.stringify(buildSessionEntries(plain, routine))
    expect(JSON.stringify(buildSessionEntries(withEmptyGym, routine))).toBe(baseline)
    expect(JSON.stringify(buildSessionEntries(withUnrelatedSwap, routine))).toBe(baseline)
    expect(baseline).not.toContain('gymSwapFrom')
  })

  it('opens first session under rpt with no history at 0 kg x repsMin, keeps rpt config, drops note/inc, and cascades Set 1 calibration weight', () => {
    const routine = {
      id: 'r1',
      name: 'LEGS',
      ex: [{
        id: HACK,
        sets: 3,
        repsMin: 6,
        reps: 8,
        weight: 180,
        inc: 10,
        note: 'Seat pin 4',
        prog: 'rpt',
        rptRir: [2, 1, 0],
        topMinRir: 2,
        lastToFailure: true,
      }],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const st = baseState({
      routines: [routine],
      equipProfiles: [g1, g2],
      activeEquipId: 'g2',
    })

    const entries = buildSessionEntries(st, routine)
    expect(entries).toHaveLength(1)
    const e = entries[0]
    expect(e.id).toBe(LEG_EXT)
    expect(e.gymSwapFrom).toBe(HACK)
    expect(e.plan?.policy).toBe('rpt')
    expect(e.plan?.kind).toBe('first')
    expect(e.target?.rpt).toEqual({ rirs: [2, 1, 0], repsMin: 6, reps: 8 })
    expect(e.target?.topMinRir).toBe(2)
    expect(e.target?.lastToFailure).toBe(true)
    expect('note' in e.target).toBe(false)
    expect('inc' in e.target).toBe(false)
    expect(e.sets.map(s => ({ w: s.w, r: s.r }))).toEqual([
      { w: 0, r: 6 },
      { w: 0, r: 6 },
      { w: 0, r: 6 },
    ])

    // Typing Set 1's calibration weight (80 kg) on a 0 kg row cascades to Sets 2 and 3
    const rows = e.sets.map(s => ({ ...s }))
    const prev = rows[0].w
    rows[0].w = 80
    const cascaded = cascadeWeight(rows, 0, 80, undefined, 0, { prev })
    expect(cascaded.map(s => s.w)).toEqual([80, 80, 80])
  })

  it('cleans up swaps automatically when a gym is deleted', () => {
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const s = baseState({ equipProfiles: [g1, g2], activeEquipId: 'g2' })

    // Mirrors Settings.jsx EquipmentCard remove()
    const rest = s.equipProfiles.filter(x => x.id !== 'g2')
    if (s.activeEquipId === 'g2' && rest[0]) switchGym(s, rest[0].id)
    s.equipProfiles = s.equipProfiles.filter(x => x.id !== 'g2')

    expect(s.activeEquipId).toBe('g1')
    expect(s.equipProfiles).toHaveLength(1)
    expect(gymSwapsOf(s.equipProfiles[0])).toEqual({})
  })

  it('survives JSON backup/restore and sync-merge round-trips', () => {
    const g1 = { id: 'g1', name: 'Main', _ts: 100 }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT }, _ts: 100 }
    const before = baseState({ equipProfiles: [{ id: 'g1', name: 'Main', _ts: 100 }, { id: 'g2', name: 'Gym B', _ts: 100 }], activeEquipId: 'g2', _ts: 100 })
    const after = baseState({ equipProfiles: [g1, g2], activeEquipId: 'g2', _ts: 200 })

    // JSON backup/restore (mirrors useStore import)
    const restored = Object.assign(structuredClone(baseState()), JSON.parse(JSON.stringify(after)))
    expect(restored.equipProfiles.find(p => p.id === 'g2')?.swaps).toEqual({ [HACK]: LEG_EXT })

    // Sync round-trip: device A sets swaps at t=200, device B renames Gym B at t=250
    const localStamped = structuredClone(after)
    stampChange(before, localStamped, 200)
    const remoteEdited = baseState({
      equipProfiles: [
        { id: 'g1', name: 'Main', _ts: 100 },
        { id: 'g2', name: 'Travel Gym', _ts: 250, _f: { name: 250 } },
      ],
      activeEquipId: 'g2',
      _ts: 250,
    })
    const merged = mergeStates(localStamped, remoteEdited)
    const mergedG2 = merged.equipProfiles.find(p => p.id === 'g2')
    expect(mergedG2?.name).toBe('Travel Gym')
    expect(mergedG2?.swaps).toEqual({ [HACK]: LEG_EXT })
  })
})

describe('reResolveWorkoutForGym: mid-workout gym switching', () => {
  const VIDEO_REF = { kind: 'video', hash: 'a'.repeat(64), mime: 'video/mp4', bytes: 1234, sec: 8 }

  it('Main -> Gym B with nothing logged rebuilds swapped slot in place via {...e} semantics and preserves unswapped ref, order, sg, notes, noProg & custom metadata', () => {
    const rLegs = {
      id: 'r1',
      name: 'LEGS',
      prog: 'rpt',
      ex: [
        { id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 180, sg: 'A', rptRir: [2, 1, 0], topMinRir: 2 },
        { id: BB_CURL, sets: 3, repsMin: 8, reps: 12, weight: 30, sg: 'A', prog: 'double' },
      ],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const st = baseState({
      routines: [rLegs],
      equipProfiles: [g1, g2],
      activeEquipId: 'g1',
      workouts: [{
        id: 'w-leg-ext', d: '2026-12-01', start: 1000, end: 2000, routineIds: ['r1'], gym: { id: 'g2', name: 'Gym B' },
        entries: [{
          id: LEG_EXT, rid: 'r1', gymSwapFrom: HACK,
          target: { id: LEG_EXT, mode: 'reps', sets: 3, repsMin: 6, reps: 8, weight: 100, rpt: { rirs: [2, 1, 0], repsMin: 6, reps: 8 } },
          planned: { sets: 3, repsMin: 6, reps: 8, weight: 0 },
          sets: [{ w: 100, r: 8, rpe: 8, done: true }, { w: 95, r: 8, rpe: 9, done: true }, { w: 90, r: 8, rpe: 10, done: true }],
        }],
      }],
    })

    const built = buildCombinedEntries(st, ['r1'])
    const active0 = {
      id: 'w-live', d: '2026-12-13', start: 5000, cur: 0, routineIds: ['r1'], name: 'LEGS',
      gym: { id: 'g1', name: 'Main' }, note: 'Feel strong today',
      entries: built.entries.map((e, i) => (i === 0
        ? { ...e, note: 'Go deep', notePin: true, noProg: true, carried: true, customKeep: 'keep-me' }
        : e)),
    }

    const { active: switched, swaps } = reResolveWorkoutForGym(active0, st, g2)
    expect(swaps).toEqual([{ index: 0, fromId: HACK, toId: LEG_EXT }])
    expect(switched.gym).toEqual({ id: 'g2', name: 'Gym B' })
    expect(switched.note).toBe('Feel strong today')
    expect(switched.cur).toBe(0)
    // Entry 1 (unswapped BB_CURL) keeps exact object reference
    expect(switched.entries[1]).toBe(active0.entries[1])
    // Entry 0 rebuilt in place with {...e} semantics + Gym B 105 kg progression + stale `carried` cleared
    const e0 = switched.entries[0]
    expect(e0.id).toBe(LEG_EXT)
    expect(e0.gymSwapFrom).toBe(HACK)
    expect(e0.rid).toBe('r1')
    expect(e0.sg).toBe('A')
    expect(e0.note).toBe('Go deep')
    expect(e0.notePin).toBe(true)
    expect(e0.noProg).toBe(true)
    expect(e0.customKeep).toBe('keep-me')
    expect('carried' in e0).toBe(false)
    expect(e0.sets.map(s => [s.w, s.r])).toEqual([[105, 6], [105, 6], [105, 6]])
  })

  it('keeps entries with any done set (warm-ups or unilateral limb included), set video, active timer, missing rid, addedInSession, manualSwapFrom, or sessionTarget untouched', () => {
    const rLegs = {
      id: 'r1',
      name: 'LEGS',
      prog: 'rpt',
      ex: [
        { id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 140 },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
        { id: ONE_LEG_EXT, sets: 2, reps: 12, weight: 40, side: true },
      ],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL, [ONE_LEG_EXT]: EZ_CURL } }
    const st = baseState({ routines: [rLegs], equipProfiles: [g1, g2], activeEquipId: 'g1' })

    const baseEntries = buildCombinedEntries(st, ['r1']).entries
    // Entry 0 has ONLY a warm-up done -> must stay untouched; Entry 1 untouched -> swaps BB_CURL -> EZ_CURL; Entry 2 has L side done -> stays untouched
    const activeWarmupDone = {
      id: 'w1', d: '2026-12-13', start: 5000, routineIds: ['r1'], gym: { id: 'g1', name: 'Main' },
      entries: [
        { ...baseEntries[0], sets: [{ w: 60, r: 8, phase: 'warmup', warmup: true, done: true }, ...baseEntries[0].sets] },
        baseEntries[1],
        { ...baseEntries[2], sets: [{ w: 40, r: 12, done: false, sides: { L: { w: 40, r: 6, done: true }, R: { w: 40, r: 6, done: false } } }] },
        { id: HACK, sets: [{ w: 100, r: 8, done: false }] }, // freestyle (!rid)
        { ...baseEntries[0], addedInSession: true }, // added by hand
        { ...baseEntries[0], manualSwapFrom: ONE_LEG_EXT }, // swapped by hand
        { ...baseEntries[0], gymSwapFrom: ONE_LEG_EXT }, // gymSwapFrom whose curSwaps[ONE_LEG_EXT] !== HACK
        { ...baseEntries[0], sessionTarget: { id: 'st1' } }, // coach day target
        { ...baseEntries[0], sets: [{ w: 140, r: 8, done: false, media: [VIDEO_REF] }] }, // form video on undone set
        baseEntries[0], // index 9 locked via active timer in lockedIndices
      ],
    }

    const res = reResolveWorkoutForGym(activeWarmupDone, st, g2, { lockedIndices: new Set([9]) })
    expect(res.swaps).toEqual([{ index: 1, fromId: BB_CURL, toId: EZ_CURL }])
    for (const lockedIdx of [0, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(res.active.entries[lockedIdx]).toBe(activeWarmupDone.entries[lockedIdx])
    }
    expect(res.active.entries[1].id).toBe(EZ_CURL)
    expect(res.active.entries[1].gymSwapFrom).toBe(BB_CURL)
  })

  it('Gym B -> Main rebuilds swapped entry back to original slot and clears gymSwapFrom', () => {
    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'rpt',
      ex: [{ id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 140, sg: 'A' }],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const stAtB = baseState({ routines: [rLegs], equipProfiles: [g1, g2], activeEquipId: 'g2' })

    const activeAtB = {
      id: 'w-b', d: '2026-12-13', start: 5000, routineIds: ['r1'], gym: { id: 'g2', name: 'Gym B' },
      entries: buildCombinedEntries(stAtB, ['r1']).entries.map(e => ({ ...e, note: 'Keep note', noProg: true })),
    }
    expect(activeAtB.entries[0].id).toBe(LEG_EXT)
    expect(activeAtB.entries[0].gymSwapFrom).toBe(HACK)

    const { active: atMain, swaps } = reResolveWorkoutForGym(activeAtB, stAtB, g1)
    expect(swaps).toEqual([{ index: 0, fromId: LEG_EXT, toId: HACK }])
    expect(atMain.gym).toEqual({ id: 'g1', name: 'Main' })
    const e0 = atMain.entries[0]
    expect(e0.id).toBe(HACK)
    expect('gymSwapFrom' in e0).toBe(false)
    expect(e0.note).toBe('Keep note')
    expect(e0.noProg).toBe(true)
    expect(e0.sg).toBe('A')
  })

  it('enforces collision guard against locked entries and between two eligible slots', () => {
    const r = {
      id: 'r1', name: 'MIX',
      ex: [{ id: HACK, sets: 2, reps: 8, weight: 100 }, { id: BB_CURL, sets: 2, reps: 10, weight: 30 }],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: EZ_CURL, [BB_CURL]: EZ_CURL } }

    // Case 1: locked entry already holds EZ_CURL in same routine -> neither HACK nor BB_CURL may swap onto EZ_CURL
    const st1 = baseState({ routines: [r], equipProfiles: [g1, g2], activeEquipId: 'g1' })
    const start1 = buildCombinedEntries(st1, ['r1']).entries
    const activeWithLocked = {
      id: 'w-col', d: '2026-12-13', start: 5000, routineIds: ['r1'], gym: { id: 'g1', name: 'Main' },
      entries: [...start1, { id: EZ_CURL, rid: 'r1', addedInSession: true, sets: [{ w: 25, r: 10, done: false }] }],
    }
    const res1 = reResolveWorkoutForGym(activeWithLocked, st1, g2)
    expect(res1.swaps).toEqual([])
    expect(res1.active.entries[0]).toBe(activeWithLocked.entries[0])
    expect(res1.active.entries[1]).toBe(activeWithLocked.entries[1])

    // Case 2: two eligible slots target EZ_CURL -> first swaps, second stays untouched
    const res2 = reResolveWorkoutForGym({
      id: 'w-col2', d: '2026-12-13', start: 5000, routineIds: ['r1'], gym: { id: 'g1', name: 'Main' },
      entries: start1,
    }, st1, g2)
    expect(res2.swaps).toEqual([{ index: 0, fromId: HACK, toId: EZ_CURL }])
    expect(res2.active.entries[0].id).toBe(EZ_CURL)
    expect(res2.active.entries[1].id).toBe(BB_CURL)
  })

  it('finishing after a mid-workout gym switch stamps the new gym and isolates gym-split lookups', () => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'rpt',
      ex: [
        { id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 180, rptRir: [2, 1, 0], topMinRir: 2 },
        { id: BB_CURL, sets: 2, repsMin: 8, reps: 12, weight: 40, prog: 'double' },
      ],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const st = baseState({
      routines: [r],
      equipProfiles: [g1, g2],
      activeEquipId: 'g1',
      exGym: withExGym({}, BB_CURL, { split: true }),
      workouts: [{
        id: 'w-main-prev', d: '2026-12-01', start: 1000, end: 2000, routineIds: ['r1'], gym: g1,
        entries: [{ id: BB_CURL, rid: 'r1', target: { id: BB_CURL, sets: 2, repsMin: 8, reps: 12, weight: 40 }, sets: [{ w: 40, r: 12, done: true }, { w: 40, r: 12, done: true }] }],
      }],
    })

    // Start at Main, then switch mid-workout to Gym B
    const active = {
      id: 'w-switch-fin', d: '2026-12-13', start: 5000, routineIds: ['r1'], name: 'LEGS',
      gym: { id: 'g1', name: 'Main' }, entries: buildCombinedEntries(st, ['r1']).entries,
    }
    switchGym(st, 'g2')
    st.active = reResolveWorkoutForGym(active, st, g2).active
    expect(st.active.gym).toEqual({ id: 'g2', name: 'Gym B' })
    expect(st.active.entries[0].id).toBe(LEG_EXT)
    expect(st.active.entries[0].gymSwapFrom).toBe(HACK)

    // Log Gym B sets: 100 kg x 8 @ RPE 8 on LEG_EXT, 25 kg x 10 on split BB_CURL
    st.active.entries[0].sets = [{ w: 100, r: 8, rpe: 8, done: true }, { w: 95, r: 8, rpe: 9, done: true }, { w: 90, r: 8, rpe: 10, done: true }]
    st.active.entries[1].sets = [{ w: 25, r: 10, done: true }, { w: 25, r: 10, done: true }]

    const saved = buildCompletedWorkout(st.active, { end: 9000 })
    expect(saved.gym).toEqual({ id: 'g2', name: 'Gym B' })
    expect(saved.entries[0].gymSwapFrom).toBe(HACK)
    st.active = null
    st.workouts.push(saved)

    // Gym B lookups see 25 kg for BB_CURL and 105 kg next for LEG_EXT; Main lookup still sees 40 -> 42.5 kg!
    expect(buildSessionEntries(st, r)[1].target.weight).toBe(25)
    expect(buildSessionEntries(st, r)[0].target.weight).toBe(105)
    expect(gymSplitView({ ...st, activeEquipId: 'g1' }, BB_CURL).workouts).toHaveLength(1)
    expect(finishCompare(st, saved)[0].next).toMatchObject({ w: 105, r: 6, kind: 'up' })
  })

  it('preserves active workout gymSwapFrom across backup sanity check, JSON backup/restore, and unit conversion', () => {
    const r = { id: 'r1', name: 'LEGS', prog: 'rpt', ex: [{ id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 140 }] }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const st = baseState({
      routines: [r],
      equipProfiles: [g1, g2],
      activeEquipId: 'g2',
      active: {
        id: 'w-act', d: '2026-12-13', start: 5000, routineIds: ['r1'], name: 'LEGS',
        gym: { id: 'g2', name: 'Gym B' },
        entries: [],
      },
    })
    st.active.entries = buildCombinedEntries(st, ['r1']).entries
    expect(st.active.entries[0].gymSwapFrom).toBe(HACK)

    // Backup sanity check + JSON round-trip + unit conversion + back
    const { state: sane } = dropBrokenRows(st)
    const jsonRestored = Object.assign(structuredClone(baseState()), JSON.parse(JSON.stringify(sane)))
    const inLb = convertStateUnit(jsonRestored, 'lb')
    const backKg = { ...inLb, active: inUnitOf(inLb, 'kg').active, unit: 'kg', routines: st.routines }
    expect(backKg.active.gym).toEqual({ id: 'g2', name: 'Gym B' })
    expect(backKg.active.entries[0].gymSwapFrom).toBe(HACK)
    expect(backKg.active.entries[0].id).toBe(LEG_EXT)

    // Finish the restored workout -> leftoversOf returns null and finishCompare resolves next target
    backKg.active.entries[0].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
    const finished = buildCompletedWorkout(backKg.active, { end: 8000 })
    const after = { ...backKg, active: null, workouts: [finished] }
    expect(leftoversOf(after, '2026-12-14')).toBeNull()
    expect(finishCompare(after, finished)[0].next).toMatchObject({ w: 105, r: 6, kind: 'up' })
  })
})

describe('manualSwapCandidates & applySavedGymSwaps', () => {
  it('filters out unlogged, colliding, backfill, edit, swap-back, freestyle, and ambiguous swaps while surfacing valid ones with previousToId', () => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'rpt',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 140 },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const r2 = {
      id: 'r2', name: 'ALT', prog: 'rpt',
      ex: [
        { id: LEG_EXT, sets: 2, reps: 10, weight: 60 },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const st = baseState({
      routines: [r, r2],
      equipProfiles: [{ id: 'g1', name: 'Main' }, g2],
      activeEquipId: 'g2',
    })
    const activeBase = {
      id: 'w-cand', d: '2026-12-13', start: 5000, routineIds: ['r1', 'r2'], gym: { id: 'g2', name: 'Gym B' },
      entries: [
        // Valid: replaces HACK (previously swapped to LEG_EXT) -> ONE_LEG_EXT, with done set
        { id: ONE_LEG_EXT, rid: 'r1', manualSwapFrom: HACK, sets: [{ w: 50, r: 10, done: true }] },
        // Valid new swap: BB_CURL -> EZ_CURL
        { id: EZ_CURL, rid: 'r1', manualSwapFrom: BB_CURL, sets: [{ w: 25, r: 10, done: true }] },
        // Skipped: unlogged
        { id: EZ_CURL, rid: 'r1', manualSwapFrom: BB_CURL, sets: [{ w: 25, r: 10, done: false }] },
        // Skipped: swapped back to same ID
        { id: HACK, rid: 'r1', manualSwapFrom: HACK, sets: [{ w: 140, r: 8, done: true }] },
        // Skipped: no rid (freestyle)
        { id: EZ_CURL, manualSwapFrom: BB_CURL, sets: [{ w: 25, r: 10, done: true }] },
        // Skipped: collision (LEG_EXT -> BB_CURL where BB_CURL is already in r2)
        { id: BB_CURL, rid: 'r2', manualSwapFrom: LEG_EXT, sets: [{ w: 30, r: 10, done: true }] },
      ],
    }

    expect(manualSwapCandidates(activeBase, st)).toEqual([
      { fromId: HACK, toId: ONE_LEG_EXT, gymId: 'g2', gymName: 'Gym B', previousToId: LEG_EXT },
      { fromId: BB_CURL, toId: EZ_CURL, gymId: 'g2', gymName: 'Gym B', previousToId: null },
    ])

    // Backfill, editing, missing gym, and single-gym profiles return []
    expect(manualSwapCandidates({ ...activeBase, backfill: true }, st)).toEqual([])
    expect(manualSwapCandidates({ ...activeBase, editingWorkoutId: 'w0' }, st)).toEqual([])
    expect(manualSwapCandidates(activeBase, { ...st, equipProfiles: [], activeEquipId: null })).toEqual([])
    expect(manualSwapCandidates(activeBase, { ...st, equipProfiles: [g2], activeEquipId: 'g2' })).toEqual([])

    // Swapping back to an already-saved gym swap is a no-op and is skipped
    const alreadySaved = {
      ...activeBase,
      entries: [
        { id: LEG_EXT, rid: 'r1', manualSwapFrom: HACK, sets: [{ w: 60, r: 10, done: true }] },
      ],
    }
    expect(manualSwapCandidates(alreadySaved, st)).toEqual([])

    // Ambiguous same-source manual swaps to two different targets in one session are skipped
    const ambiguous = {
      ...activeBase,
      entries: [
        { id: ONE_LEG_EXT, rid: 'r1', manualSwapFrom: HACK, sets: [{ w: 50, r: 10, done: true }] },
        { id: EZ_CURL, rid: 'r1', manualSwapFrom: HACK, sets: [{ w: 25, r: 10, done: true }] },
      ],
    }
    expect(manualSwapCandidates(ambiguous, st)).toEqual([])
  })

  it('applySavedGymSwaps updates equipProfiles, stamps gymSwapFrom, enforces pairwise collision, and fixes leftovers + finishCompare', () => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'rpt',
      ex: [
        { id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 140, rptRir: [2, 1, 0], topMinRir: 2 },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30, prog: 'double' },
      ],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const saved = {
      id: 'w-fin', d: '2026-12-13', start: 5000, end: 8000, routineIds: ['r1'], name: 'LEGS',
      gym: { id: 'g2', name: 'Gym B' },
      entries: [
        { id: ONE_LEG_EXT, rid: 'r1', target: { id: ONE_LEG_EXT, mode: 'reps', sets: 3, repsMin: 6, reps: 8, weight: 100, rpt: { rirs: [2, 1, 0], repsMin: 6, reps: 8 } }, sets: [{ w: 100, r: 8, rpe: 8, done: true }] },
        { id: EZ_CURL, rid: 'r1', target: { id: EZ_CURL, mode: 'reps', sets: 2, reps: 10, weight: 25 }, sets: [{ w: 25, r: 10, done: true }] },
      ],
    }
    const st = baseState({
      routines: [r],
      equipProfiles: [g1, g2],
      activeEquipId: 'g2',
      workouts: [saved],
    })

    // Before saving swaps: HACK and BB_CURL appear as leftovers
    expect(leftoversOf(st, '2026-12-14')?.ex).toEqual([{ rid: 'r1', id: HACK }, { rid: 'r1', id: BB_CURL }])

    // Replace existing swap HACK->LEG_EXT with HACK->ONE_LEG_EXT, and verify pairwise collision skips second swap to ONE_LEG_EXT
    const applied = applySavedGymSwaps(st, 'w-fin', [
      { gymId: 'g2', fromId: HACK, toId: ONE_LEG_EXT },
      { gymId: 'g2', fromId: BB_CURL, toId: ONE_LEG_EXT }, // collides with HACK->ONE_LEG_EXT in r1
      { gymId: 'g2', fromId: BB_CURL, toId: EZ_CURL },
    ])
    expect(applied).toBe(2)
    expect(st.equipProfiles[1].swaps).toEqual({ [HACK]: ONE_LEG_EXT, [BB_CURL]: EZ_CURL })
    expect(saved.entries[0].gymSwapFrom).toBe(HACK)
    expect(saved.entries[1].gymSwapFrom).toBe(BB_CURL)

    // After saving: no leftovers and finishCompare predicts next session for replaced swap ONE_LEG_EXT
    expect(leftoversOf(st, '2026-12-14')).toBeNull()
    expect(finishCompare(st, saved)[0].next).toMatchObject({ w: 105, r: 6, kind: 'up' })
  })

  it('inherits all 9 new v1.4.7 INHERIT_KEYS and excludes tm, tmU, tmInc', () => {
    const slot = {
      id: HACK,
      sets: 3, reps: 8, repsMin: 6, weight: 100, inc: 5, prog: 'accumulation',
      failureSets: [1, 3],
      backoff: true, backoffPct: 85, backoffReps: 10,
      repHold: 3, sgGap: 30,
      accPct: 70, intSets: 4, intReps: 3, intPct: 85, intWins: 3,
      tm: 120, tmU: 'kg', tmInc: 5,
    }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const st = baseState({ equipProfiles: [{ id: 'g1', name: 'Main' }, g2], activeEquipId: 'g2' })
    const { cfg, swappedFrom } = resolveGymSlot(slot, g2, st, { id: 'r1', ex: [slot] })
    expect(swappedFrom).toBe(HACK)
    expect(cfg).toMatchObject({
      id: LEG_EXT,
      weight: 0,
      failureSets: [1, 3],
      backoff: true, backoffPct: 85, backoffReps: 10,
      repHold: 3, sgGap: 30,
      accPct: 70, intSets: 4, intReps: 3, intPct: 85, intWins: 3,
    })
    expect('tm' in cfg).toBe(false)
    expect('tmU' in cfg).toBe(false)
    expect('tmInc' in cfg).toBe(false)
    expect('inc' in cfg).toBe(false)
  })

  it('swaps a 5/3/1 slot to an exercise with no history without leaking tm, tmU, or tmInc', () => {
    const slot = { id: HACK, sets: 3, reps: 5, prog: 'wendler', tm: 100, tmU: 'kg', tmInc: 2.5 }
    const r = { id: 'r-tm', name: '531 Legs', ex: [slot] }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const st = baseState({ routines: [r], workouts: [], equipProfiles: [g1, g2], activeEquipId: 'g2' })

    const { cfg, swappedFrom } = resolveGymSlot(slot, g2, st, r)
    expect(swappedFrom).toBe(HACK)
    expect(cfg.prog).toBe('wendler')
    expect('tm' in cfg).toBe(false)
    expect('tmU' in cfg).toBe(false)
    expect('tmInc' in cfg).toBe(false)

    const [entry] = buildSessionEntries(st, r)
    expect(entry.id).toBe(LEG_EXT)
    expect(entry.gymSwapFrom).toBe(HACK)
    expect(entry.plan).toMatchObject({ policy: 'wendler', kind: 'first' })
    expect(entry.target.tm).toBeUndefined()
    expect(entry.target.tmU).toBeUndefined()
    expect(entry.target.tmInc).toBeUndefined()
  })

  it('suppresses #1705 routineOffers swap and number offers for pure gym-swapped entries', () => {
    const r = {
      id: 'r1', name: 'LEGS',
      ex: [
        { id: HACK, sets: 3, reps: 8, weight: 100, prog: 'off' },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30, prog: 'off' },
      ],
    }
    const active = {
      routineIds: ['r1'],
      routineId: 'r1',
      start: 1000,
      entries: [
        {
          id: LEG_EXT, rid: 'r1', gymSwapFrom: HACK,
          target: { id: LEG_EXT, sets: 3, reps: 8, weight: 0, prog: 'off' },
          plan: { policy: 'off', kind: 'off' },
          planned: { sets: 4, reps: 12, weight: 60 },
          sets: [
            { w: 60, r: 12, done: true, weightOrigin: 'manual' },
            { w: 60, r: 12, done: true },
            { w: 60, r: 12, done: true },
            { w: 60, r: 12, done: true },
          ],
        },
        {
          id: BB_CURL, rid: 'r1',
          target: { id: BB_CURL, sets: 2, reps: 10, weight: 30, prog: 'off' },
          plan: { policy: 'off', kind: 'off' },
          planned: { sets: 2, reps: 10, weight: 30 },
          sets: [
            { w: 30, r: 10, done: true },
            { w: 30, r: 10, done: true },
          ],
        },
      ],
    }
    expect(routineOffers(active, [r])).toEqual([])
  })

  it('uses explicit prevGymId when active.gym already points to the target gym after switchGym', () => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 100 },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const g1 = { id: 'g1', name: 'Athletic Studentski' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL } }
    const st = baseState({ routines: [r], equipProfiles: [g1, g2], activeEquipId: 'g1', invGym: 'g1' })
    const activeAfterSwitch = {
      id: 'w-prev', d: '2026-12-20', start: 1000, routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
      gym: { id: 'g1', name: 'Athletic Studentski' },
      entries: [
        {
          id: LEG_EXT, rid: 'r1', gymSwapFrom: HACK,
          target: { id: LEG_EXT, sets: 2, reps: 8, weight: 0, prog: 'off' },
          plan: { policy: 'off', kind: 'off' },
          sets: [{ w: 0, r: 8, done: false }, { w: 0, r: 8, done: false }],
        },
        {
          id: ONE_LEG_EXT, rid: 'r1', gymSwapFrom: BB_CURL, // does not match Gym B's EZ_CURL swap -> stays locked
          target: { id: ONE_LEG_EXT, sets: 2, reps: 10, weight: 0, prog: 'off' },
          plan: { policy: 'off', kind: 'off' },
          sets: [{ w: 0, r: 10, done: false }, { w: 0, r: 10, done: false }],
        },
      ],
    }

    // Without prevGymId, active.gym is already g1 (no swaps), so both entries stay falsely locked
    expect(reResolveWorkoutForGym(activeAfterSwitch, st, g1).swaps).toEqual([])

    // With prevGymId: 'g2', slot 0 matches Gym B's swap map and reverts; slot 1 still mismatches and stays locked
    const res = reResolveWorkoutForGym(activeAfterSwitch, st, g1, { prevGymId: 'g2' })
    expect(res.swaps).toEqual([{ index: 0, fromId: LEG_EXT, toId: HACK }])
    expect(res.active.entries[0].id).toBe(HACK)
    expect(res.active.entries[0].gymSwapFrom).toBeUndefined()
    expect(res.active.entries[1].id).toBe(ONE_LEG_EXT)
    expect(res.active.entries[1].gymSwapFrom).toBe(BB_CURL)
  })

  it('inherits restMin, sideRestSec, sideRestOff, and autoHold while dropping incline, level, pyramidDraft, and preType', () => {
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [ROW_CARDIO]: KICK_CARDIO } }
    const st = baseState({ equipProfiles: [{ id: 'g1', name: 'Main' }, g2], activeEquipId: 'g2' })

    const densitySlot = {
      id: HACK, mode: 'reps', sets: 3, reps: 10, weight: 100,
      prog: 'density', restSec: 90, restMin: 30,
      pyramidDraft: [12, 10, 8], preType: { sets: 3, sg: null },
    }
    const rDensity = { id: 'r-d', name: 'Density', ex: [densitySlot] }
    const resDensity = resolveGymSlot(densitySlot, g2, st, rDensity)
    expect(resDensity.swappedFrom).toBe(HACK)
    expect(resDensity.cfg.restMin).toBe(30)
    expect('pyramidDraft' in resDensity.cfg).toBe(false)
    expect('preType' in resDensity.cfg).toBe(false)

    const holdTrueSlot = {
      id: HACK, mode: 'time', sets: 2, sec: 45, side: true,
      sideRestSec: 15, autoHold: true,
    }
    const resHoldTrue = resolveGymSlot(holdTrueSlot, g2, st, { id: 'r-ht', name: 'Hold T', ex: [holdTrueSlot] })
    expect(resHoldTrue.cfg.sideRestSec).toBe(15)
    expect(resHoldTrue.cfg.autoHold).toBe(true)

    const holdFalseSlot = {
      id: HACK, mode: 'time', sets: 2, sec: 45, side: true,
      sideRestOff: true, autoHold: false,
    }
    const resHoldFalse = resolveGymSlot(holdFalseSlot, g2, st, { id: 'r-hf', name: 'Hold F', ex: [holdFalseSlot] })
    expect(resHoldFalse.cfg.sideRestOff).toBe(true)
    expect(resHoldFalse.cfg.autoHold).toBe(false)

    const cardioSlot = { id: ROW_CARDIO, mode: 'cardio', sets: 1, min: 20, speed: 8, incline: 6, level: 12 }
    const resCardio = resolveGymSlot(cardioSlot, g2, st, { id: 'r-c', name: 'Cardio', ex: [cardioSlot] })
    expect(resCardio.swappedFrom).toBe(ROW_CARDIO)
    expect('incline' in resCardio.cfg).toBe(false)
    expect('level' in resCardio.cfg).toBe(false)
  })
})

describe('routineSwaps: overrides, null suppression, prototype safety, sync & count', () => {
  it('merges global swaps with routine overrides and null suppressions cleanly', () => {
    const r1 = { id: 'r1', name: 'UPPER', ex: [{ id: HACK, sets: 3, reps: 8 }, { id: BB_CURL, sets: 3, reps: 10 }] }
    const r2 = { id: 'r2', name: 'LOWER', ex: [{ id: HACK, sets: 3, reps: 8 }, { id: BB_CURL, sets: 3, reps: 10 }] }
    const st0 = baseState({
      routines: [r1, r2],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL } },
      ],
      activeEquipId: 'g2',
    })

    // Override HACK -> ONE_LEG_EXT on r1, suppress BB_CURL on r1
    const p1 = withGymSwap(st0, 'g2', HACK, ONE_LEG_EXT, { routineId: 'r1' })
    const p2 = withGymSwap({ ...st0, equipProfiles: p1 }, 'g2', BB_CURL, null, { routineId: 'r1' })
    const g2 = p2[1]

    expect(gymRoutineSwapsOf(g2)).toEqual({ r1: { [HACK]: ONE_LEG_EXT, [BB_CURL]: null } })
    expect(effectiveSwapsOf(g2, 'r1')).toEqual({ [HACK]: ONE_LEG_EXT })
    expect(effectiveSwapsOf(g2, 'r2')).toEqual({ [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL })
    expect(effectiveSwapsOf(g2)).toEqual({ [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL })
    expect(st0.equipProfiles[1].routineSwaps).toBeUndefined()

    // Deleting global BB_CURL prunes dangling null suppression on r1 while keeping r1's HACK override
    const p3 = withoutGymSwap({ ...st0, equipProfiles: p2 }, 'g2', BB_CURL)
    expect(p3[1].swaps).toEqual({ [HACK]: LEG_EXT })
    expect(p3[1].routineSwaps).toEqual({ r1: { [HACK]: ONE_LEG_EXT } })

    // Deleting global HACK leaves r1's string override intact; deleting r1 override cleans up routineSwaps
    const p4 = withoutGymSwap({ ...st0, equipProfiles: p3 }, 'g2', HACK)
    expect('swaps' in p4[1]).toBe(false)
    expect(p4[1].routineSwaps).toEqual({ r1: { [HACK]: ONE_LEG_EXT } })
    const p5 = withoutGymSwap({ ...st0, equipProfiles: p4 }, 'g2', HACK, { routineId: 'r1' })
    expect('routineSwaps' in p5[1]).toBe(false)

    // Deleting the sole global swap with a dangling null removes routineSwaps entirely
    const p6 = withGymSwap({ ...st0, equipProfiles: [{ id: 'g2', name: 'Gym B', swaps: { [BB_CURL]: EZ_CURL } }] }, 'g2', BB_CURL, null, { routineId: 'r1' })
    const p7 = withoutGymSwap({ ...st0, equipProfiles: p6 }, 'g2', BB_CURL)
    expect('swaps' in p7[0]).toBe(false)
    expect('routineSwaps' in p7[0]).toBe(false)
  })

  it('guards against malformed objects, self-entries, prototype keys, and deleted routine IDs in count', () => {
    const malformed = {
      id: 'g2',
      name: 'Gym B',
      swaps: { [HACK]: LEG_EXT, [BB_CURL]: BB_CURL, '': LEG_EXT, toString: LEG_EXT, __proto__: { polluted: true } },
      routineSwaps: {
        bad: 'not-a-map',
        empty: { [HACK]: HACK, '': null },
        toString: { [HACK]: EZ_CURL },
        r1: { [HACK]: ONE_LEG_EXT, [BB_CURL]: null, constructor: EZ_CURL },
        deletedRid: { [HACK]: EZ_CURL },
      },
    }
    const cleanR = gymRoutineSwapsOf(malformed)
    expect(cleanR.bad).toBeUndefined()
    expect(cleanR.empty).toBeUndefined()
    expect(cleanR.r1).toEqual({ [HACK]: ONE_LEG_EXT, [BB_CURL]: null, constructor: EZ_CURL })
    expect(cleanR.deletedRid).toEqual({ [HACK]: EZ_CURL })
    expect(({}).polluted).toBeUndefined()

    // effectiveSwapsOf handles prototype routineId safely without crashing
    expect(effectiveSwapsOf(malformed, 'valueOf')).toEqual(gymSwapsOf(malformed))

    // gymSwapCount excludes deleted routines when routines list is provided
    const r1 = { id: 'r1', name: 'UPPER', ex: [] }
    expect(gymSwapCount(malformed, [r1])).toBe(Object.keys(gymSwapsOf(malformed)).length + 3)
    expect(gymSwapCount(malformed)).toBe(Object.keys(gymSwapsOf(malformed)).length + 5)
  })

  it('preserves routineSwaps including null suppressions across JSON backup/restore and sync-merge', () => {
    const g1 = { id: 'g1', name: 'Main', _ts: 100 }
    const g2Before = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL }, _ts: 100 }
    const g2After = {
      ...g2Before,
      routineSwaps: { r1: { [HACK]: ONE_LEG_EXT, [BB_CURL]: null } },
      _ts: 200,
    }
    const before = baseState({ equipProfiles: [g1, g2Before], activeEquipId: 'g2', _ts: 100 })
    const after = baseState({ equipProfiles: [g1, g2After], activeEquipId: 'g2', _ts: 200 })

    const restored = Object.assign(structuredClone(baseState()), JSON.parse(JSON.stringify(after)))
    expect(restored.equipProfiles.find(p => p.id === 'g2')?.routineSwaps).toEqual({
      r1: { [HACK]: ONE_LEG_EXT, [BB_CURL]: null },
    })

    const localStamped = structuredClone(after)
    stampChange(before, localStamped, 200)
    const remoteEdited = baseState({
      equipProfiles: [
        g1,
        { ...g2Before, name: 'Hotel Gym', _ts: 250, _f: { name: 250 } },
      ],
      activeEquipId: 'g2',
      _ts: 250,
    })
    const merged = mergeStates(localStamped, remoteEdited)
    const mergedG2 = merged.equipProfiles.find(p => p.id === 'g2')
    expect(mergedG2?.name).toBe('Hotel Gym')
    expect(mergedG2?.routineSwaps).toEqual({ r1: { [HACK]: ONE_LEG_EXT, [BB_CURL]: null } })
    expect(effectiveSwapsOf(mergedG2, 'r1')).toEqual({ [HACK]: ONE_LEG_EXT })
  })
})

describe('vacated-slot fixed-point solver & swapCollisionReason', () => {
  it('resolves vacated chain strictly one-hop (UPPER: A -> B, B -> C)', () => {
    const routine = {
      id: 'UPPER',
      name: 'UPPER',
      ex: [
        { id: BB_CURL, sets: 2, reps: 10, weight: 20 },
        { id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 140, prog: 'rpt', rptRir: [2, 1, 0] },
        { id: EZ_CURL, sets: 2, reps: 10, weight: 20 },
        { id: LEG_EXT, sets: 4, repsMin: 10, reps: 12, weight: 60, prog: 'double' },
      ],
    }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [LEG_EXT]: ONE_LEG_EXT } }
    const st = baseState({ routines: [routine], equipProfiles: [{ id: 'g1', name: 'Main' }, g2], activeEquipId: 'g2' })

    // B -> C is already active, so A -> B is allowed both globally and per-routine
    expect(swapCollisionReason(st, 'g2', HACK, LEG_EXT)).toBeNull()
    expect(swapCollisionReason(st, 'g2', HACK, LEG_EXT, { routineId: 'UPPER' })).toBeNull()

    const g2Full = { ...g2, swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } }
    const resolved = resolveRoutineSlots({ ...st, equipProfiles: [g2Full] }, routine, g2Full)
    expect(resolved.map(x => [x.cfg.id, x.swappedFrom])).toEqual([
      [BB_CURL, null],
      [LEG_EXT, HACK],
      [EZ_CURL, null],
      [ONE_LEG_EXT, LEG_EXT],
    ])
    // Strictly one-hop: Slot 1 inherits HACK's rpt intent, Slot 3 inherits LEG_EXT's double intent
    expect(resolved[1].cfg).toMatchObject({ id: LEG_EXT, sets: 3, repsMin: 6, reps: 8, prog: 'rpt', weight: 0 })
    expect(resolved[3].cfg).toMatchObject({ id: ONE_LEG_EXT, sets: 4, repsMin: 10, reps: 12, prog: 'double', weight: 0 })
    // Direct resolveGymSlot matches resolveRoutineSlots
    expect(resolveGymSlot(routine.ex[1], g2Full, st, routine)).toEqual(resolved[1])
  })

  it('resolves 2-cycles and 3-cycles cleanly with zero duplicate final IDs', () => {
    const r2 = {
      id: 'r2', name: 'CYCLE2',
      ex: [{ id: HACK, sets: 3, reps: 8, prog: 'rpt' }, { id: LEG_EXT, sets: 4, reps: 12, prog: 'double' }],
    }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: HACK } }
    const st2 = baseState({ routines: [r2], equipProfiles: [g2], activeEquipId: 'g2' })
    const res2 = resolveRoutineSlots(st2, r2, g2)
    expect(res2.map(x => [x.cfg.id, x.swappedFrom])).toEqual([
      [LEG_EXT, HACK],
      [HACK, LEG_EXT],
    ])

    const r3 = {
      id: 'r3', name: 'CYCLE3',
      ex: [{ id: HACK, sets: 2, reps: 8 }, { id: LEG_EXT, sets: 2, reps: 10 }, { id: ONE_LEG_EXT, sets: 2, reps: 12 }],
    }
    const g3 = { id: 'g3', name: 'Gym C', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT, [ONE_LEG_EXT]: HACK } }
    const st3 = baseState({ routines: [r3], equipProfiles: [g3], activeEquipId: 'g3' })
    const res3 = resolveRoutineSlots(st3, r3, g3)
    expect(res3.map(x => [x.cfg.id, x.swappedFrom])).toEqual([
      [LEG_EXT, HACK],
      [ONE_LEG_EXT, LEG_EXT],
      [HACK, ONE_LEG_EXT],
    ])
  })

  it('rolls back broken chains, missing/cardio blockers, target races, raw twins, and post-delete dangling swaps', () => {
    const st0 = baseState()

    // Broken chain: C is unswapped -> B reverts -> A reverts
    const rBroken = { id: 'r1', name: 'BROKEN', ex: [{ id: HACK, sets: 2, reps: 8 }, { id: LEG_EXT, sets: 2, reps: 10 }, { id: ONE_LEG_EXT, sets: 2, reps: 12 }] }
    const gBroken = { id: 'g2', name: 'B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } }
    expect(resolveRoutineSlots(st0, rBroken, gBroken).map(x => [x.cfg.id, x.swappedFrom])).toEqual([
      [HACK, null], [LEG_EXT, null], [ONE_LEG_EXT, null],
    ])
    expect(swapCollisionReason({ ...st0, routines: [rBroken], equipProfiles: [gBroken] }, 'g2', HACK, LEG_EXT))
      .toEqual({ kind: 'in-routine', routineName: 'BROKEN' })

    // Broken chain via cardio/missing target on B
    const gMissing = { id: 'g2', name: 'B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: 'missing-ex' } }
    expect(resolveRoutineSlots(st0, rBroken, gMissing).map(x => [x.cfg.id, x.swappedFrom])).toEqual([
      [HACK, null], [LEG_EXT, null], [ONE_LEG_EXT, null],
    ])
    const gCardio = { id: 'g2', name: 'B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ROW_CARDIO } }
    expect(resolveRoutineSlots(st0, rBroken, gCardio).map(x => [x.cfg.id, x.swappedFrom])).toEqual([
      [HACK, null], [LEG_EXT, null], [ONE_LEG_EXT, null],
    ])

    // Target-race rollback: [A, D, B] with A -> B, D -> C, B -> C (D wins C, B reverts, A reverts)
    const rRace = { id: 'r2', name: 'RACE', ex: [{ id: HACK, sets: 2, reps: 8 }, { id: BB_CURL, sets: 2, reps: 10 }, { id: LEG_EXT, sets: 2, reps: 12 }] }
    const gRace = { id: 'g2', name: 'B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL, [LEG_EXT]: EZ_CURL } }
    expect(resolveRoutineSlots(st0, rRace, gRace).map(x => [x.cfg.id, x.swappedFrom])).toEqual([
      [HACK, null], [EZ_CURL, BB_CURL], [LEG_EXT, null],
    ])
    expect(swapCollisionReason({ ...st0, routines: [rRace], equipProfiles: [{ id: 'g2', name: 'B', swaps: { [BB_CURL]: EZ_CURL, [LEG_EXT]: EZ_CURL } }] }, 'g2', HACK, LEG_EXT))
      .toEqual({ kind: 'in-routine', routineName: 'RACE' })

    // Twin-slot rollback: [B, B, A] with B -> C, A -> B (Slot 0 wins C, Slot 1 reverts to B, Slot 2 reverts to A)
    const rTwin = { id: 'r3', name: 'TWIN', ex: [{ id: LEG_EXT, sets: 2, reps: 8 }, { id: LEG_EXT, sets: 2, reps: 10 }, { id: HACK, sets: 2, reps: 12 }] }
    const gTwin = { id: 'g2', name: 'B', swaps: { [LEG_EXT]: ONE_LEG_EXT, [HACK]: LEG_EXT } }
    expect(resolveRoutineSlots(st0, rTwin, gTwin).map(x => [x.cfg.id, x.swappedFrom])).toEqual([
      [ONE_LEG_EXT, LEG_EXT], [LEG_EXT, null], [HACK, null],
    ])
    expect(swapCollisionReason({ ...st0, routines: [rTwin], equipProfiles: [{ id: 'g2', name: 'B', swaps: { [LEG_EXT]: ONE_LEG_EXT } }] }, 'g2', HACK, LEG_EXT))
      .toEqual({ kind: 'in-routine', routineName: 'TWIN' })

    // Post-delete safety: deleting B -> C while A -> B remains rolls A -> B cleanly back to A
    const rPair = { id: 'r4', name: 'UPPER', ex: [{ id: HACK, sets: 3, reps: 8 }, { id: LEG_EXT, sets: 4, reps: 12 }] }
    const gPair = { id: 'g2', name: 'B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } }
    const afterDelete = withoutGymSwap({ ...st0, routines: [rPair], equipProfiles: [gPair] }, 'g2', LEG_EXT)
    expect(resolveRoutineSlots(st0, rPair, afterDelete[0]).map(x => [x.cfg.id, x.swappedFrom])).toEqual([
      [HACK, null], [LEG_EXT, null],
    ])
  })

  it('rejects null suppression when another swap depends on that slot, and allows shadowed global swaps', () => {
    const rUpper = { id: 'UPPER', name: 'UPPER', ex: [{ id: HACK, sets: 3, reps: 8 }, { id: LEG_EXT, sets: 4, reps: 12 }] }
    const rLower = { id: 'LOWER', name: 'LOWER', ex: [{ id: HACK, sets: 3, reps: 8 }] }
    const g2 = {
      id: 'g2', name: 'Gym B',
      swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT },
    }
    const st = baseState({ routines: [rUpper, rLower], equipProfiles: [g2], activeEquipId: 'g2' })

    // Suppressing LEG_EXT on UPPER would un-vacate LEG_EXT while HACK -> LEG_EXT depends on it
    expect(swapCollisionReason(st, 'g2', LEG_EXT, null, { routineId: 'UPPER' })).toEqual({
      kind: 'swap-collision',
      routineName: 'UPPER',
      otherFromId: HACK,
    })
    // Suppressing HACK on UPPER is fine (nothing targets HACK)
    expect(swapCollisionReason(st, 'g2', HACK, null, { routineId: 'UPPER' })).toBeNull()

    // Global swap HACK -> LEG_EXT is allowed when the only routine containing both already suppresses/overrides HACK
    const gShadow = { id: 'g2', name: 'Gym B', routineSwaps: { UPPER: { [HACK]: null } } }
    const stShadow = baseState({ routines: [rUpper, rLower], equipProfiles: [gShadow], activeEquipId: 'g2' })
    expect(swapCollisionReason(stShadow, 'g2', HACK, LEG_EXT)).toBeNull()

    // Still blocked if another unshadowed routine contains both HACK and LEG_EXT unvacated
    const rBoth2 = { id: 'OTHER', name: 'OTHER', ex: [{ id: HACK, sets: 3, reps: 8 }, { id: LEG_EXT, sets: 3, reps: 10 }] }
    expect(swapCollisionReason({ ...stShadow, routines: [rUpper, rBoth2] }, 'g2', HACK, LEG_EXT)).toEqual({
      kind: 'in-routine',
      routineName: 'OTHER',
    })
  })
})

describe('gymSwapFrom-first consumer hardening (UPPER: A -> B, B -> C and 2-cycles)', () => {
  const mkUpperState = (swaps, over = {}) => {
    const routine = {
      id: 'UPPER',
      name: 'UPPER',
      ex: [
        { id: BB_CURL, sets: 2, reps: 10, weight: 20, prog: 'off' },
        { id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 140, prog: 'rpt', rptRir: [2, 1, 0], topMinRir: 2 },
        { id: EZ_CURL, sets: 2, reps: 10, weight: 20, prog: 'off' },
        { id: LEG_EXT, sets: 4, repsMin: 10, reps: 12, weight: 60, prog: 'double' },
      ],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', ...swaps }
    return {
      routine,
      g1,
      g2,
      st: baseState({ routines: [routine], equipProfiles: [g1, g2], activeEquipId: 'g2', ...over }),
    }
  }

  it('finishCompare matches Entry 2 by gymSwapFrom (Slot 2 rpt), not Slot 4 (double), and returns next: null if swap removed', () => {
    const { routine, g1, st } = mkUpperState({ swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } })
    const built = buildCombinedEntries(st, ['UPPER']).entries
    expect(built[1].id).toBe(LEG_EXT)
    expect(built[1].gymSwapFrom).toBe(HACK)
    expect(built[3].id).toBe(ONE_LEG_EXT)
    expect(built[3].gymSwapFrom).toBe(LEG_EXT)

    built[1].sets = [{ w: 100, r: 8, rpe: 8, done: true }, { w: 95, r: 8, rpe: 9, done: true }, { w: 90, r: 8, rpe: 10, done: true }]
    built[3].sets = [{ w: 50, r: 10, done: true }]
    const saved = buildCompletedWorkout({ id: 'w-u', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], name: 'UPPER', gym: { id: 'g2', name: 'Gym B' }, entries: built }, { end: 5000 })
    const after = { ...st, workouts: [saved], active: null }

    const rows = finishCompare(after, saved)
    const rowForB = rows.find(r => r.id === LEG_EXT)
    // Slot 2 is 3x6-8 rpt -> 100x8 @ RPE 8 climbs to 105x6 (NOT Slot 4's 4x10-12 double!)
    expect(rowForB?.next).toMatchObject({ w: 105, r: 6, sets: 3, kind: 'up' })

    // If the gym swap is later removed, finishCompare returns next: null rather than falling back to Slot 4
    const noSwapSt = { ...after, equipProfiles: [g1, { id: 'g2', name: 'Gym B' }] }
    expect(finishCompare(noSwapSt, saved).find(r => r.id === LEG_EXT)?.next).toBeNull()
    expect(routine).toBeTruthy()
  })

  it('rpt-preview previews Slot 2 for Entry 2 in both vacated chains and 2-cycles', () => {
    // Vacated chain A -> B, B -> C
    const { st: stChain } = mkUpperState({ swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } })
    const eChain = buildCombinedEntries(stChain, ['UPPER']).entries
    eChain[1].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
    const activeChain = { id: 'w-p1', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], name: 'UPPER', gym: { id: 'g2', name: 'Gym B' }, entries: eChain }
    const prevChain = previewNextRptSession({ ...stChain, active: activeChain }, 1)
    expect(prevChain).toMatchObject({ entryId: LEG_EXT, routineId: 'UPPER', slotIdx: 1, weight: 105, reps: 6, sets: 3, kind: 'up' })

    // 2-cycle A <-> B
    const rCycle = {
      id: 'UPPER', name: 'UPPER',
      ex: [
        { id: HACK, sets: 3, repsMin: 6, reps: 8, weight: 140, prog: 'rpt', rptRir: [2, 1, 0], topMinRir: 2 },
        { id: LEG_EXT, sets: 4, repsMin: 10, reps: 12, weight: 60, prog: 'double' },
      ],
    }
    const g2Cycle = { id: 'g2', name: 'Gym B', routineSwaps: { UPPER: { [HACK]: LEG_EXT, [LEG_EXT]: HACK } } }
    const stCycle = baseState({ routines: [rCycle], equipProfiles: [{ id: 'g1', name: 'Main' }, g2Cycle], activeEquipId: 'g2' })
    const eCycle = buildCombinedEntries(stCycle, ['UPPER']).entries
    eCycle[0].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
    const activeCycle = { id: 'w-p2', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], name: 'UPPER', gym: { id: 'g2', name: 'Gym B' }, entries: eCycle }
    const prevCycle = previewNextRptSession({ ...stCycle, active: activeCycle }, 0)
    expect(prevCycle).toMatchObject({ entryId: LEG_EXT, routineId: 'UPPER', slotIdx: 0, weight: 105, reps: 6, sets: 3, kind: 'up' })
  })

  it('leftoversOf and leadEntries key off gymSwapFrom rather than resolved id', () => {
    const { st } = mkUpperState({ swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } })
    const built = buildCombinedEntries(st, ['UPPER']).entries
    // Finish Slot 0 (BB_CURL), Slot 1 (id: LEG_EXT, gymSwapFrom: HACK), Slot 2 (EZ_CURL); SKIP Slot 3 (id: ONE_LEG_EXT, gymSwapFrom: LEG_EXT)
    const doneEntries = built.slice(0, 3).map(e => ({ ...e, sets: [{ w: 50, r: 8, done: true }] }))
    const w = buildCompletedWorkout({ id: 'w-left', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], name: 'UPPER', gym: { id: 'g2', name: 'Gym B' }, entries: doneEntries }, { end: 4000 })
    const after = { ...st, workouts: [w] }

    const left = leftoversOf(after, '2026-12-21')
    expect(left?.ex).toEqual([{ rid: 'UPPER', id: LEG_EXT }])
    // leadEntries must return ONLY Slot 3 (ONE_LEG_EXT with gymSwapFrom: LEG_EXT), NOT Slot 1 (LEG_EXT with gymSwapFrom: HACK)
    const lead = leadEntries(after, left)
    expect(lead.map(e => [e.id, e.gymSwapFrom])).toEqual([[ONE_LEG_EXT, LEG_EXT]])
  })

  it('routineOffers emits [] for vacated chain and 2-cycle, and routineSlotIndex returns -1 for gymSwapFrom entries', () => {
    const { routine, st } = mkUpperState({ swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } })
    const built = buildCombinedEntries(st, ['UPPER']).entries
    const logged = built.map(e => ({ ...e, sets: e.sets.map(s => ({ ...s, done: true })) }))
    const active = { id: 'w-o', start: 1000, routineIds: ['UPPER'], routineId: 'UPPER', entries: logged }
    expect(routineOffers(active, [routine])).toEqual([])

    // 2-cycle A <-> B also emits []
    const rCycle = {
      id: 'UPPER', name: 'UPPER', prog: 'off',
      ex: [{ id: HACK, sets: 2, reps: 8, weight: 100 }, { id: LEG_EXT, sets: 2, reps: 10, weight: 60 }],
    }
    const g2Cycle = { id: 'g2', name: 'Gym B', routineSwaps: { UPPER: { [HACK]: LEG_EXT, [LEG_EXT]: HACK } } }
    const stCycle = baseState({ routines: [rCycle], equipProfiles: [{ id: 'g1', name: 'Main' }, g2Cycle], activeEquipId: 'g2' })
    const builtCycle = buildCombinedEntries(stCycle, ['UPPER']).entries
    const activeCycle = { id: 'w-oc', start: 1000, routineIds: ['UPPER'], routineId: 'UPPER', entries: builtCycle.map(e => ({ ...e, sets: e.sets.map(s => ({ ...s, done: true })) })) }
    expect(routineOffers(activeCycle, [rCycle])).toEqual([])

    // Entry 1 (id: LEG_EXT, gymSwapFrom: HACK) must NOT match Slot 3 (id: LEG_EXT)
    expect(routineSlotIndex(routine, built, 1)).toBe(-1)
    expect(routineChangesFromEntry(routine, [{ ...built[1], note: 'Changed' }, ...built.slice(2)], 0)).toBeNull()
    // Direct unswapped twin check excludes earlier gymSwapFrom entry
    const twinEntries = [
      { id: LEG_EXT, rid: 'UPPER', gymSwapFrom: HACK, sets: [] },
      { id: LEG_EXT, rid: 'UPPER', sets: [] },
    ]
    expect(routineSlotIndex(routine, twinEntries, 1)).toBe(3)
  })
})

describe('reResolveWorkoutForGym: routineSwaps, vacated chains, cycles, and cascading locks', () => {
  it('unlocks and reverts routine-scoped swaps cleanly on Gym B -> Main', () => {
    const r = { id: 'UPPER', name: 'UPPER', prog: 'off', ex: [{ id: HACK, sets: 2, reps: 8, weight: 100 }] }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', routineSwaps: { UPPER: { [HACK]: LEG_EXT } } }
    const st = baseState({ routines: [r], equipProfiles: [g1, g2], activeEquipId: 'g2' })
    const built = buildCombinedEntries(st, ['UPPER']).entries
    expect(built[0].id).toBe(LEG_EXT)
    expect(built[0].gymSwapFrom).toBe(HACK)

    const active = { id: 'w-rs', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], gym: { id: 'g2', name: 'Gym B' }, entries: built }
    const back = reResolveWorkoutForGym(active, st, g1)
    expect(back.swaps).toEqual([{ index: 0, fromId: LEG_EXT, toId: HACK }])
    expect(back.active.entries[0].id).toBe(HACK)
    expect(back.active.entries[0].gymSwapFrom).toBeUndefined()
  })

  it('switches Main -> Gym B -> Main cleanly for vacated chain (A -> B, B -> C) and 2-cycle (A <-> B)', () => {
    const r = {
      id: 'UPPER', name: 'UPPER', prog: 'off',
      ex: [{ id: HACK, sets: 2, reps: 8, weight: 100 }, { id: LEG_EXT, sets: 2, reps: 10, weight: 60 }],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2Chain = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } }
    const stChain = baseState({ routines: [r], equipProfiles: [g1, g2Chain], activeEquipId: 'g1' })
    const active0 = { id: 'w-c', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], gym: { id: 'g1', name: 'Main' }, entries: buildCombinedEntries(stChain, ['UPPER']).entries }

    const toB = reResolveWorkoutForGym(active0, stChain, g2Chain)
    expect(toB.active.entries.map(e => [e.id, e.gymSwapFrom])).toEqual([[LEG_EXT, HACK], [ONE_LEG_EXT, LEG_EXT]])
    const toMain = reResolveWorkoutForGym(toB.active, { ...stChain, activeEquipId: 'g2' }, g1)
    expect(toMain.active.entries.map(e => [e.id, e.gymSwapFrom])).toEqual([[HACK, undefined], [LEG_EXT, undefined]])

    // 2-cycle A <-> B
    const g2Cycle = { id: 'g2', name: 'Gym B', routineSwaps: { UPPER: { [HACK]: LEG_EXT, [LEG_EXT]: HACK } } }
    const stCycle = baseState({ routines: [r], equipProfiles: [g1, g2Cycle], activeEquipId: 'g1' })
    const cycB = reResolveWorkoutForGym(active0, stCycle, g2Cycle)
    expect(cycB.active.entries.map(e => [e.id, e.gymSwapFrom])).toEqual([[LEG_EXT, HACK], [HACK, LEG_EXT]])
    const cycMain = reResolveWorkoutForGym(cycB.active, { ...stCycle, activeEquipId: 'g2' }, g1)
    expect(cycMain.active.entries.map(e => [e.id, e.gymSwapFrom])).toEqual([[HACK, undefined], [LEG_EXT, undefined]])
  })

  it('prevents duplicates on cascading locked-entry collisions during Main -> Gym B and Gym B -> Main', () => {
    const r = {
      id: 'UPPER', name: 'UPPER', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 100 },
        { id: LEG_EXT, sets: 2, reps: 10, weight: 60 },
        { id: ONE_LEG_EXT, sets: 2, reps: 12, weight: 40 },
      ],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT, [ONE_LEG_EXT]: BB_CURL } }
    const st = baseState({ routines: [r], equipProfiles: [g1, g2], activeEquipId: 'g1' })

    // Main -> Gym B with Slot 1 (LEG_EXT) locked: Slot 0 (HACK) stays HACK while Slot 2 swaps to BB_CURL
    const startMain = buildCombinedEntries(st, ['UPPER']).entries
    startMain[1] = { ...startMain[1], sets: [{ w: 60, r: 10, done: true }] }
    const resToB = reResolveWorkoutForGym({ id: 'w-l1', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], gym: { id: 'g1', name: 'Main' }, entries: startMain }, st, g2)
    expect(resToB.active.entries.map(e => e.id)).toEqual([HACK, LEG_EXT, BB_CURL])

    // Gym B -> Main with Entry 0 (id: LEG_EXT, gymSwapFrom: HACK) locked: Entry 1 stays ONE_LEG_EXT and cascades to Entry 2 staying BB_CURL
    const stAtB = { ...st, activeEquipId: 'g2' }
    const startB = buildCombinedEntries(stAtB, ['UPPER']).entries
    startB[0] = { ...startB[0], sets: [{ w: 60, r: 8, done: true }] }
    const resToMain = reResolveWorkoutForGym({ id: 'w-l2', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], gym: { id: 'g2', name: 'Gym B' }, entries: startB }, stAtB, g1)
    expect(resToMain.swaps).toEqual([])
    expect(resToMain.active.entries.map(e => e.id)).toEqual([LEG_EXT, ONE_LEG_EXT, BB_CURL])
  })
})

describe('manualSwapCandidates & applySavedGymSwaps: routine scoping, topological order, cycles', () => {
  it('surfaces routine-only collision-avoiding candidates and multi-routine global override defaults', () => {
    const rUpper = { id: 'UPPER', name: 'UPPER', prog: 'off', ex: [{ id: HACK, sets: 2, reps: 8 }, { id: BB_CURL, sets: 2, reps: 10 }] }
    const rLower = { id: 'LOWER', name: 'LOWER', prog: 'off', ex: [{ id: HACK, sets: 2, reps: 8 }, { id: LEG_EXT, sets: 2, reps: 10 }] }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [BB_CURL]: EZ_CURL }, routineSwaps: { UPPER: { [BB_CURL]: ONE_LEG_EXT } } }
    const st = baseState({ routines: [rUpper, rLower], equipProfiles: [g1, g2], activeEquipId: 'g2' })

    const active = {
      id: 'w-m1', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], gym: { id: 'g2', name: 'Gym B' },
      entries: [
        // Collides in LOWER (LEG_EXT already in LOWER) -> scopeOnly for UPPER
        { id: LEG_EXT, rid: 'UPPER', manualSwapFrom: HACK, sets: [{ w: 50, r: 8, done: true }] },
        // Replaces existing routine override ONE_LEG_EXT on UPPER -> scopeOnly for UPPER
        { id: EZ_CURL, rid: 'UPPER', manualSwapFrom: BB_CURL, sets: [{ w: 20, r: 10, done: true }] },
      ],
    }
    expect(manualSwapCandidates(active, st)).toEqual([
      { fromId: HACK, toId: LEG_EXT, gymId: 'g2', gymName: 'Gym B', previousToId: null, routineId: 'UPPER', routineName: 'UPPER', scopeOnly: true },
      { fromId: BB_CURL, toId: EZ_CURL, gymId: 'g2', gymName: 'Gym B', previousToId: ONE_LEG_EXT, routineId: 'UPPER', routineName: 'UPPER', scopeOnly: true },
    ])

    // Overriding a global swap used in 2 routines defaults to routine-scoped (not scopeOnly)
    const g2Global = { id: 'g2', name: 'Gym B', swaps: { [HACK]: EZ_CURL } }
    const stGlobal = baseState({ routines: [rUpper, rLower], equipProfiles: [g1, g2Global], activeEquipId: 'g2' })
    const activeGlobal = {
      id: 'w-m2', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], gym: { id: 'g2', name: 'Gym B' },
      entries: [{ id: ONE_LEG_EXT, rid: 'UPPER', manualSwapFrom: HACK, sets: [{ w: 50, r: 8, done: true }] }],
    }
    expect(manualSwapCandidates(activeGlobal, stGlobal)).toEqual([
      { fromId: HACK, toId: ONE_LEG_EXT, gymId: 'g2', gymName: 'Gym B', previousToId: EZ_CURL, routineId: 'UPPER', routineName: 'UPPER' },
    ])

    // Applying a routine-scoped swap writes routineSwaps[rid] and leaves swaps untouched
    const wSaved = { id: 'w-s1', entries: [{ id: LEG_EXT, rid: 'UPPER', sets: [{ w: 50, r: 8, done: true }] }, { id: LEG_EXT, rid: 'LOWER', sets: [{ w: 60, r: 10, done: true }] }] }
    const stApply = { ...st, workouts: [wSaved] }
    expect(applySavedGymSwaps(stApply, 'w-s1', [{ gymId: 'g2', fromId: HACK, toId: LEG_EXT, routineId: 'UPPER' }])).toBe(1)
    expect(stApply.equipProfiles[1].routineSwaps.UPPER[HACK]).toBe(LEG_EXT)
    expect(stApply.equipProfiles[1].swaps).toEqual({ [BB_CURL]: EZ_CURL })
    expect(wSaved.entries[0].gymSwapFrom).toBe(HACK)
    expect(wSaved.entries[1].gymSwapFrom).toBeUndefined()
  })

  it('topologically sorts simultaneous vacating chains and applies chains and 2-cycles regardless of order', () => {
    const r = { id: 'UPPER', name: 'UPPER', prog: 'off', ex: [{ id: HACK, sets: 2, reps: 8 }, { id: LEG_EXT, sets: 2, reps: 10 }] }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B' }
    const st = baseState({ routines: [r], equipProfiles: [g1, g2], activeEquipId: 'g2' })

    // Workout order has HACK -> LEG_EXT before LEG_EXT -> ONE_LEG_EXT
    const activeChain = {
      id: 'w-ch', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], gym: { id: 'g2', name: 'Gym B' },
      entries: [
        { id: LEG_EXT, rid: 'UPPER', manualSwapFrom: HACK, sets: [{ w: 50, r: 8, done: true }] },
        { id: ONE_LEG_EXT, rid: 'UPPER', manualSwapFrom: LEG_EXT, sets: [{ w: 40, r: 10, done: true }] },
      ],
    }
    const cands = manualSwapCandidates(activeChain, st)
    expect(cands.map(c => [c.fromId, c.toId])).toEqual([
      [LEG_EXT, ONE_LEG_EXT],
      [HACK, LEG_EXT],
    ])

    // applySavedGymSwaps succeeds even when passed in dependent-first order [HACK -> LEG_EXT, LEG_EXT -> ONE_LEG_EXT]
    const wChain = { id: 'w-ch', entries: activeChain.entries.map(({ manualSwapFrom: _, ...e }) => e) }
    const stChain = { ...st, workouts: [wChain] }
    expect(applySavedGymSwaps(stChain, 'w-ch', [
      { gymId: 'g2', fromId: HACK, toId: LEG_EXT },
      { gymId: 'g2', fromId: LEG_EXT, toId: ONE_LEG_EXT },
    ])).toBe(2)
    expect(stChain.equipProfiles[1].swaps).toEqual({ [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT })
    expect(wChain.entries.map(e => e.gymSwapFrom)).toEqual([HACK, LEG_EXT])

    // 2-cycle [HACK -> LEG_EXT, LEG_EXT -> HACK] both surface and apply together
    const activeCycle = {
      id: 'w-cy', d: '2026-12-20', start: 1000, routineIds: ['UPPER'], gym: { id: 'g2', name: 'Gym B' },
      entries: [
        { id: LEG_EXT, rid: 'UPPER', manualSwapFrom: HACK, sets: [{ w: 50, r: 8, done: true }] },
        { id: HACK, rid: 'UPPER', manualSwapFrom: LEG_EXT, sets: [{ w: 100, r: 10, done: true }] },
      ],
    }
    expect(manualSwapCandidates(activeCycle, st).map(c => [c.fromId, c.toId])).toEqual([
      [HACK, LEG_EXT],
      [LEG_EXT, HACK],
    ])
    const wCycle = { id: 'w-cy', entries: activeCycle.entries.map(({ manualSwapFrom: _, ...e }) => e) }
    const stCycle = { ...st, workouts: [wCycle] }
    expect(applySavedGymSwaps(stCycle, 'w-cy', [
      { gymId: 'g2', fromId: HACK, toId: LEG_EXT },
      { gymId: 'g2', fromId: LEG_EXT, toId: HACK },
    ])).toBe(2)
    expect(stCycle.equipProfiles[1].swaps).toEqual({ [HACK]: LEG_EXT, [LEG_EXT]: HACK })
    expect(wCycle.entries.map(e => e.gymSwapFrom)).toEqual([HACK, LEG_EXT])
  })
})

describe('gym-swaps: resolvedRoutineForPreview & resolvedRoutinesForPreview', () => {
  it('preserves exact object/array identity with 0/1 gyms or no matching swaps, and resolves with 2+ gyms', () => {
    const r1 = { id: 'r1', name: 'Legs', ex: [{ id: HACK, sets: 3, reps: 8, weight: 100 }] }
    const r2 = { id: 'r2', name: 'Arms', ex: [{ id: BB_CURL, sets: 3, reps: 10, weight: 30 }] }
    const arr = [r1, r2]

    // 0 gyms -> identity
    const s0 = baseState({ routines: arr, equipProfiles: [] })
    expect(resolvedRoutineForPreview(s0, r1)).toBe(r1)
    expect(resolvedRoutinesForPreview(s0, arr)).toBe(arr)

    // 1 gym even with swaps -> identity
    const s1 = baseState({ routines: arr, equipProfiles: [{ id: 'g1', name: 'Only', swaps: { [HACK]: LEG_EXT } }], activeEquipId: 'g1' })
    expect(resolvedRoutineForPreview(s1, r1)).toBe(r1)
    expect(resolvedRoutinesForPreview(s1, arr)).toBe(arr)

    // 2 gyms, active gym has no swaps -> identity
    const g1 = { id: 'g1', name: 'Home' }
    const g2 = { id: 'g2', name: 'Commercial', swaps: { [HACK]: LEG_EXT } }
    const s2Home = baseState({ routines: arr, equipProfiles: [g1, g2], activeEquipId: 'g1' })
    expect(resolvedRoutineForPreview(s2Home, r1)).toBe(r1)
    expect(resolvedRoutinesForPreview(s2Home, arr)).toBe(arr)

    // 2 gyms, active gym swaps HACK -> LEG_EXT (r1 changes, r2 preserves identity)
    const s2Comm = baseState({ routines: arr, equipProfiles: [g1, g2], activeEquipId: 'g2' })
    const resArr = resolvedRoutinesForPreview(s2Comm, arr)
    expect(resArr).not.toBe(arr)
    expect(resArr[0]).not.toBe(r1)
    expect(resArr[0].ex[0].id).toBe(LEG_EXT)
    expect(resArr[1]).toBe(r2)
    expect(r1.ex[0].id).toBe(HACK) // original routine untouched
  })
})
