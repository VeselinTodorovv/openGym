import { describe, it, expect } from 'vitest'
import { gymSwapsOf, withGymSwap, withoutGymSwap, swapCollisionReason, resolveGymSlot, resolveRoutineSlots } from './gym-swaps.js'
import { buildSessionEntries } from './session-start.js'
import { cascadeWeight } from './history.js'
import { weightIncrement } from './progression.js'
import { backoffGrid } from './plates.js'
import { switchGym } from './gym-inventory.js'
import { stampChange, mergeStates } from './sync-merge.js'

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
