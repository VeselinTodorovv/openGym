import { describe, expect, it } from 'vitest'
import { leftoversOf, leftoversBefore, leadEntries, LEFTOVER_DAYS } from './leftovers.js'
import { buildCombinedEntries } from './session-merge.js'
import { buildCompletedWorkout } from './finish-workout.ts'

const TODAY = '2026-11-06'
const base = (over = {}) => ({
  unit: 'kg',
  routines: [
    { id: 'legs', name: 'Legs', ex: [{ id: '0043', sets: 3, reps: 5 }, { id: '0032', sets: 3, reps: 8 }, { id: '0585', sets: 2, reps: 12 }] },
    { id: 'core', name: 'Core', ex: [{ id: '0001', sets: 2, reps: 15 }] },
  ],
  workouts: [{ id: 'w1', d: '2026-11-05', start: 100, routineIds: ['legs', 'core'], entries: [{ id: '0043', rid: 'legs', sets: [{ done: true, w: 100, r: 5 }] }] }],
  ...over,
})

describe('leftovers', () => {
  it('lists what the last planned session did not get to, per routine, in order', () => {
    expect(leftoversOf(base(), TODAY)).toEqual({ key: 'w1', d: '2026-11-05', routines: [{ id: 'legs', name: 'Legs' }, { id: 'core', name: 'Core' }],
      ex: [{ rid: 'legs', id: '0032' }, { rid: 'legs', id: '0585' }, { rid: 'core', id: '0001' }] })
  })
  it('nothing when the session was complete, freestyle, answered, too old or its routine is gone', () => {
    const all = base(); all.workouts[0].entries = ['0043', '0032', '0585', '0001'].map(id => ({ id, sets: [] }))
    expect(leftoversOf(all, TODAY)).toBeNull()
    expect(leftoversOf(base({ workouts: [{ id: 'f', d: '2026-11-05', routineIds: [], entries: [] }] }), TODAY)).toBeNull()
    expect(leftoversOf(base({ leftoverSeen: 'w1' }), TODAY)).toBeNull()
    expect(leftoversOf(base(), '2026-11-' + String(5 + LEFTOVER_DAYS + 1).padStart(2, '0'))).toBeNull()
    expect(leftoversOf(base({ routines: [] }), TODAY)).toBeNull()
    const marked = base(); marked.workouts[0].entries = []
    expect(leftoversOf(marked, TODAY)).toBeNull()                 // ticked off as done, nothing logged
  })
  it('does not offer an exercise that was swapped for another one in its slot', () => {
    const S = base(); S.workouts[0].entries.push({ id: '0099', rid: 'legs', swapFrom: ['0032'], sets: [{ done: true, w: 40, r: 10 }] })
    expect(leftoversOf(S, TODAY).ex).toEqual([{ rid: 'legs', id: '0585' }, { rid: 'core', id: '0001' }])
  })
  it('counts every exercise in a chain of swaps as replaced', () => {
    const S = base(); S.workouts[0].entries.push({ id: '0099', rid: 'legs', swapFrom: ['0032', '0585'], sets: [{ done: true, w: 40, r: 10 }] })
    expect(leftoversOf(S, TODAY).ex).toEqual([{ rid: 'core', id: '0001' }])
  })
  it('still offers an exercise that was removed, and one whose replacement was dropped unlogged', () => {
    // Removed: nothing in the saved entries mentions it. A replacement with no logged set is not saved,
    // so its swapFrom goes with it. Either way the original is left over.
    expect(leftoversOf(base(), TODAY).ex).toContainEqual({ rid: 'legs', id: '0032' })
    const S = base(); S.workouts[0].entries.push({ id: '0099', rid: 'legs', sets: [{ done: true, w: 40, r: 10 }] })
    expect(leftoversOf(S, TODAY).ex).toContainEqual({ rid: 'legs', id: '0032' })
  })
  it('reads the newest workout only: a later session supersedes the early finish', () => {
    const S = base(); S.workouts.push({ id: 'w2', d: '2026-11-06', start: 5, routineIds: [], entries: [] })
    expect(leftoversOf(S, TODAY)).toBeNull()
    expect(leftoversOf(S, '2026-11-05').key).toBe('w1')          // a workout dated after "today" is not looked at
  })
  it('leaves out the routines the session about to start holds anyway', () => {
    expect(leftoversBefore(base(), TODAY, ['core']).ex).toEqual([{ rid: 'legs', id: '0032' }, { rid: 'legs', id: '0585' }])
    expect(leftoversBefore(base(), TODAY, ['core']).routines).toEqual([{ id: 'legs', name: 'Legs' }])
    expect(leftoversBefore(base(), TODAY, ['legs', 'core'])).toBeNull()
  })
  it('builds their session entries like Start does, stamped with their routine', () => {
    const S = base()
    const es = leadEntries(S, leftoversOf(S, TODAY))
    expect(es.map(e => [e.id, e.rid, e.sets.length])).toEqual([['0032', 'legs', 3], ['0585', 'legs', 2], ['0001', 'core', 2]])
    expect(leadEntries(S, null)).toEqual([])
  })

  it('gym-swapped workout: leaves no leftover when all slots are finished via buildCompletedWorkout', () => {
    // Routine has 3 exercises including '0743' (sled hack squat), swapped to '1873' at Gym B
    const routine = {
      id: 'legs', name: 'LEGS',
      ex: [
        { id: '0743', sets: 3, reps: 8, weight: 140 },
        { id: '0032', sets: 3, reps: 8, weight: 60 },
        { id: '0585', sets: 2, reps: 12, weight: 40 },
      ],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { '0743': '1873' } }
    const st = { unit: 'kg', routines: [routine], workouts: [], equipProfiles: [g1, g2], activeEquipId: 'g2' }

    const built = buildCombinedEntries(st, ['legs'])
    expect(built.entries.map(e => e.id)).toEqual(['1873', '0032', '0585'])
    expect(built.entries[0].gymSwapFrom).toBe('0743')

    // Complete all 3 exercises and persist via buildCompletedWorkout
    const activeEntries = built.entries.map(e => ({
      ...e,
      sets: e.sets.map(s => ({ ...s, w: s.w || 80, done: true })),
    }))
    const completed = buildCompletedWorkout({
      id: 'w-gym-b', d: '2026-11-05', start: 100, routineIds: ['legs'], name: 'LEGS',
      gym: { id: 'g2', name: 'Gym B' }, entries: activeEntries,
    }, { end: 200 })
    expect(completed.entries[0].gymSwapFrom).toBe('0743')

    const after = { ...st, workouts: [completed] }
    expect(leftoversOf(after, TODAY)).toBeNull()
    expect(leftoversBefore(after, TODAY, ['core'])).toBeNull()
  })

  it('gym-swapped workout: genuinely skipped exercise still shows up, and leadEntries resolves a skipped swapped slot for the active gym', () => {
    const routine = {
      id: 'legs', name: 'LEGS',
      ex: [
        { id: '0743', sets: 3, reps: 8, weight: 140 },
        { id: '0032', sets: 3, reps: 8, weight: 60 },
        { id: '0585', sets: 2, reps: 12, weight: 40 },
      ],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { '0743': '1873' } }

    // Case 1: Swapped '0743' (-> '1873') was done, but '0585' was genuinely skipped
    const stSkipOther = {
      unit: 'kg', routines: [routine], equipProfiles: [g1, g2], activeEquipId: 'g2',
      workouts: [{
        id: 'w-part', d: '2026-11-05', start: 100, routineIds: ['legs'], gym: { id: 'g2', name: 'Gym B' },
        entries: [
          { id: '1873', rid: 'legs', gymSwapFrom: '0743', sets: [{ done: true, w: 80, r: 8 }] },
          { id: '0032', rid: 'legs', sets: [{ done: true, w: 60, r: 8 }] },
        ],
      }],
    }
    const leftOther = leftoversOf(stSkipOther, TODAY)
    expect(leftOther).toEqual({
      key: 'w-part', d: '2026-11-05',
      routines: [{ id: 'legs', name: 'LEGS' }],
      ex: [{ rid: 'legs', id: '0585' }],
    })
    expect(leadEntries(stSkipOther, leftOther).map(e => [e.id, e.rid])).toEqual([['0585', 'legs']])

    // Case 2: Swapped slot '0743' itself was genuinely skipped; leadEntries loads '1873' at Gym B and '0743' at Main
    const stSkipSwapped = {
      ...stSkipOther,
      workouts: [{
        id: 'w-skip-swap', d: '2026-11-05', start: 100, routineIds: ['legs'], gym: { id: 'g2', name: 'Gym B' },
        entries: [
          { id: '0032', rid: 'legs', sets: [{ done: true, w: 60, r: 8 }] },
          { id: '0585', rid: 'legs', sets: [{ done: true, w: 40, r: 12 }] },
        ],
      }],
    }
    const leftSwapped = leftoversOf(stSkipSwapped, TODAY)
    expect(leftSwapped.ex).toEqual([{ rid: 'legs', id: '0743' }])

    // At Gym B: "Start with the 1 exercise you didn't get to" loads the Gym B substitute ('1873')
    const leadAtGymB = leadEntries(stSkipSwapped, leftSwapped)
    expect(leadAtGymB).toHaveLength(1)
    expect(leadAtGymB[0].id).toBe('1873')
    expect(leadAtGymB[0].gymSwapFrom).toBe('0743')
    expect(leadAtGymB[0].rid).toBe('legs')

    // Back at Main (no swap): loads original '0743'
    const leadAtMain = leadEntries({ ...stSkipSwapped, activeEquipId: 'g1' }, leftSwapped)
    expect(leadAtMain).toHaveLength(1)
    expect(leadAtMain[0].id).toBe('0743')
    expect(leadAtMain[0].gymSwapFrom).toBeUndefined()
    expect(leadAtMain[0].rid).toBe('legs')
  })
})
