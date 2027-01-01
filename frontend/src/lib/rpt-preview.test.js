// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { beginWorkout, finishWorkoutNow, swapActiveWorkoutExercise, swapActiveWorkoutToBackup } from '../sheets.jsx'
import { removeActiveExercise } from '../views/Workout.jsx'
import { buildSessionEntries } from './session-start.js'
import { buildCombinedEntries } from './session-merge.js'
import { exView, storedRow, viewTarget, withExUnit } from './ex-unit.js'
import { isPerSide } from './history.ts'
import { withExGym } from './gym-split.js'
import { goLighter } from './daily-form.js'
import { todayISO } from './format.ts'
import { previewNextRptSession, formatRptReadback } from './rpt-preview.js'

vi.mock('./sound.js', () => ({ beep: vi.fn(), chime: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn() }))
vi.mock('./api.js', () => ({ api: vi.fn(() => Promise.resolve({})), beacon: vi.fn(), appBase: () => '/', webauthnOK: () => false }))

const clone = v => JSON.parse(JSON.stringify(v))
const S = () => useStore.getState().S

const BENCH = '0025'
const DB_BENCH = '0289'
const PULLUP = '0652'
const WEIGHTED_PULLUP = '0841'
const DB_CURL = '0294'

function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) return obj
  Object.freeze(obj)
  for (const k of Object.keys(obj)) deepFreeze(obj[k])
  return obj
}

/**
 * Runs `previewNextRptSession` first (verifying zero mutation of store state, input state,
 * or localStorage), then executes the real `finishWorkoutNow()` followed by the real
 * `buildSessionEntries` / `buildCombinedEntries` and returns the corresponding next entry.
 */
function expectRealFinishParity(entryIdx = 0, { combinedIds = null } = {}) {
  const beforeStore = clone(S())
  const beforeStorage = JSON.stringify({ ...localStorage })
  const frozenSnapshot = deepFreeze(clone(S()))
  const previewFromFrozen = previewNextRptSession(frozenSnapshot, entryIdx)
  const preview = previewNextRptSession(S(), entryIdx)

  expect(preview).toEqual(previewFromFrozen)
  expect(S()).toEqual(beforeStore)
  expect(JSON.stringify({ ...localStorage })).toBe(beforeStorage)
  expect(preview).not.toBeNull()

  const rawEntry = S().active.entries[entryIdx]
  const rid = rawEntry.rid

  finishWorkoutNow()
  expect(S().active).toBeNull()

  let nextEntry
  let routine
  if (combinedIds) {
    const combined = buildCombinedEntries(S(), combinedIds)
    routine = S().routines.find(r => r.id === rid)
    nextEntry = combined.entries.find(e => e.id === rawEntry.id && e.rid === rid)
  } else {
    routine = S().routines.find(r => r.id === rid)
    const entries = buildSessionEntries(S(), routine)
    nextEntry = entries[preview.slotIdx]
  }

  expect(nextEntry).toBeTruthy()
  const shown = viewTarget(S(), rawEntry.id, nextEntry.target)
  const unit = exView(S(), rawEntry.id).unit || 'kg'
  const slotCfg = routine.ex[preview.slotIdx]
  const expectedWeight = Number(shown?.weight) || 0
  const expectedReps = Number(shown?.reps) || 0
  const expectedSets = Number(shown?.sets ?? slotCfg.sets) || 0
  const expectedHasLoad = expectedWeight > 0 || !!nextEntry.target?.rpt

  expect(preview).toMatchObject({
    entryId: rawEntry.id,
    routineId: routine.id,
    weight: expectedWeight,
    reps: expectedReps,
    sets: expectedSets,
    hasLoad: expectedHasLoad,
    perSide: isPerSide(slotCfg),
    unit,
    kind: nextEntry.plan.kind,
    why: nextEntry.plan.why,
  })
  return preview
}

function installState(patch = {}) {
  const st = clone(DEF)
  Object.assign(st, {
    unit: 'kg',
    effort: 'rpe',
    weighIn: false,
    routines: [],
    workouts: [],
    exWeights: {},
    bodyweight: [],
    active: null,
    ...patch,
  })
  useStore.setState({ S: st, user: null })
  return st
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
})

afterEach(() => {
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
})

describe('previewNextRptSession — parity with real finishWorkoutNow + buildSessionEntries', () => {
  it('matches normal weight increase, bridge climb, bridge cap hold, and effort-gate hold', () => {
    const today = todayISO()
    const routine = {
      id: 'r-push',
      name: 'Push',
      prog: 'rpt',
      ex: [
        { id: BENCH, sets: 3, repsMin: 6, reps: 10, weight: 80, inc: 2.5 },
        { id: DB_CURL, sets: 3, repsMin: 6, reps: 10, weight: 10, inc: 2.5 },
      ],
    }

    // 1. Normal jump: 80 kg x 10 @ RPE 8 -> 82.5 kg x 6
    installState({ routines: [clone(routine)] })
    beginWorkout(['r-push'], null)
    expect(previewNextRptSession(S(), 0)).toBeNull() // hidden before Set 1 is ticked
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 80, r: 10, rpe: 8, done: true }
    })
    const jump = expectRealFinishParity(0)
    expect(jump).toMatchObject({ weight: 82.5, reps: 6, kind: 'up', unit: 'kg' })

    // 2. Bridge climb: 10 -> 12.5 kg (+25%), 10 x 10 @ RPE 9 projects ~1.8 < 6 -> holds 10 x 11
    installState({ routines: [clone(routine)] })
    beginWorkout(['r-push'], null)
    useStore.getState().update(s => {
      s.active.entries[1].sets[0] = { w: 10, r: 10, rpe: 9, done: true }
    })
    const climb = expectRealFinishParity(1)
    expect(climb).toMatchObject({ weight: 10, reps: 11, rptBackoffReps: 10, kind: 'hold', unit: 'kg' })

    // 3. Bridge cap hold: 15 -> 20 lb (+33.3%) at 16 reps @ RPE 9 -> holds 15 lb x 16 with cap why
    const lbRoutine = {
      id: 'r-lb',
      name: 'Arms',
      prog: 'rpt',
      ex: [{ id: DB_CURL, sets: 3, repsMin: 6, reps: 10, weight: 15, inc: 5 }],
    }
    installState({ unit: 'lb', routines: [lbRoutine] })
    beginWorkout(['r-lb'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 15, r: 16, rpe: 9, done: true }
    })
    const capped = expectRealFinishParity(0)
    expect(capped).toMatchObject({ weight: 15, reps: 16, rptBackoffReps: 10, kind: 'hold', unit: 'lb' })
    expect(capped.why[0]).toContain('bridge cap')

    // 4. Effort gate hold: 80 kg x 10 @ RPE 10 (0 RIR < topMinRir 1) -> holds 80 kg x 10
    installState({ routines: [clone(routine)], workouts: [{
      id: 'w0', d: today, start: 1000, end: 2000, routineIds: ['r-push'], routineId: 'r-push', name: 'Push',
      entries: [{
        id: BENCH, rid: 'r-push',
        target: { id: BENCH, mode: 'reps', sets: 3, repsMin: 6, reps: 10, weight: 80, rpt: { rirs: [1, 1, 0], repsMin: 6, reps: 10 } },
        planned: { sets: 3, repsMin: 6, reps: 10, weight: 80 },
        sets: [{ w: 80, r: 8, rpe: 9, done: true }],
      }],
    }] })
    beginWorkout(['r-push'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 80, r: 10, rpe: 10, done: true }
    })
    const gated = expectRealFinishParity(0)
    expect(gated).toMatchObject({ weight: 80, reps: 10, kind: 'hold' })
  })

  it('matches 3-strike Epley deload, 0 kg calisthenics belt hold, and unilateral per-side progression', () => {
    const routine = {
      id: 'r-pull',
      name: 'Pull',
      prog: 'rpt',
      ex: [
        { id: BENCH, sets: 3, repsMin: 6, reps: 10, weight: 80, inc: 2.5 },
        { id: PULLUP, sets: 3, repsMin: 6, reps: 10, weight: 0, inc: 2.5 },
        { id: DB_CURL, sets: 3, repsMin: 12, reps: 20, weight: 10, inc: 2.5, side: true },
      ],
    }
    const missedBench = (id, start) => ({
      id, d: '2026-11-20', start, end: start + 1000, routineIds: ['r-pull'], routineId: 'r-pull', name: 'Pull',
      entries: [{
        id: BENCH, rid: 'r-pull',
        target: { id: BENCH, mode: 'reps', sets: 3, repsMin: 6, reps: 6, weight: 80, rpt: { rirs: [1, 1, 0], repsMin: 6, reps: 10 } },
        planned: { sets: 3, repsMin: 6, reps: 10, weight: 80 },
        sets: [{ w: 80, r: 4, rpe: 10, done: true }],
      }],
    })
    installState({
      routines: [clone(routine)],
      workouts: [missedBench('w1', 1000), missedBench('w2', 2000)],
    })
    beginWorkout(['r-pull'], null)
    // 3rd consecutive missed top set -> Epley deload to 72.5 kg x 6
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 80, r: 4, rpe: 10, done: true }
    })
    const deload = expectRealFinishParity(0)
    expect(deload).toMatchObject({ weight: 72.5, reps: 6, kind: 'deload', unit: 'kg' })

    // Unilateral Set 1: hidden when only L is ticked; matches real finish+start once both L & R are ticked
    installState({ routines: [clone(routine)] })
    beginWorkout(['r-pull'], null)
    useStore.getState().update(s => {
      const row = s.active.entries[2].sets[0]
      row.sides.L = { w: 10, r: 10, rpe: 9, done: true }
      row.sides.R = { w: 10, r: 10, rpe: 9, done: false }
      row.done = false
    })
    expect(previewNextRptSession(S(), 2)).toBeNull()

    useStore.getState().update(s => {
      const row = s.active.entries[2].sets[0]
      row.sides.R = { w: 10, r: 10, rpe: 9, done: true }
      row.w = 10
      row.r = 20
      row.done = true
    })
    const uni = expectRealFinishParity(2)
    expect(uni).toMatchObject({ weight: 10, reps: 22, perSide: true, kind: 'hold' })

    // 0 kg deloaded pull-up continuity: failed +2.5 x 4 attempt holds 0 kg x 6
    installState({
      routines: [clone(routine)],
      bodyweight: [{ d: todayISO(), w: 80 }],
      workouts: [{
        id: 'w-belt', d: '2026-11-25', start: 1000, end: 2000, routineIds: ['r-pull'], routineId: 'r-pull', name: 'Pull', bw: 80,
        entries: [{
          id: PULLUP, rid: 'r-pull',
          target: { id: PULLUP, mode: 'reps', sets: 3, repsMin: 6, reps: 10, weight: 0, rpt: { rirs: [1, 1, 0], repsMin: 6, reps: 10 } },
          planned: { sets: 3, repsMin: 6, reps: 10, weight: 0 },
          sets: [{ w: 2.5, r: 4, rpe: 10, done: true }],
        }],
      }],
    })
    beginWorkout(['r-pull'], null)
    useStore.getState().update(s => {
      s.active.entries[1].sets[0] = { w: 2.5, r: 4, rpe: 10, done: true }
    })
    const zeroHold = expectRealFinishParity(1)
    expect(zeroHold).toMatchObject({ weight: 0, reps: 6, hasLoad: true, kind: 'hold' })
  })

  it('matches early finish (Sets 2+ unticked) and updates when Set 2 raises best1RM in a running programme', () => {
    const today = todayISO()
    const routine = {
      id: 'r1',
      name: 'Push',
      prog: 'rpt',
      ex: [{ id: BENCH, sets: 3, repsMin: 6, reps: 10, weight: 80, inc: 2.5 }],
    }
    installState({
      routines: [routine],
      programme: { id: 'p1', startedOn: today, cycle: 1, bump: 0, saved: {} },
      programmes: {
        p1: {
          id: 'p1', name: 'Strength', days: { 1: ['r1'] },
          weeks: [{ pct: 80, rpe: 8, t: { [BENCH]: { pct: 80, rpe: 8 } } }],
        },
      },
    })
    beginWorkout(['r1'], null)
    // Set 1 ticked alone (Sets 2 & 3 open -> finishing early)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 100, r: 5, rpe: 9, done: true }
      s.active.entries[0].sets[1] = { w: 100, r: 8, rpe: 10, done: false }
    })
    const beforeSet2 = previewNextRptSession(S(), 0)
    expect(beforeSet2).toMatchObject({ weight: 92.5, reps: 10, kind: 'programme' })

    // Ticking Set 2 raises best1RM -> preview updates to 102.5 kg and matches real finish+start
    useStore.getState().update(s => {
      s.active.entries[0].sets[1].done = true
    })
    const afterSet2 = expectRealFinishParity(0)
    expect(afterSet2).toMatchObject({ weight: 102.5, reps: 10, kind: 'programme' })
  })

  it('predicts borrowed-routine transition onto its own track and hides freestyle & non-slot swaps', () => {
    const rA = { id: 'rA', name: 'Heavy', prog: 'rpt', ex: [{ id: BENCH, sets: 3, repsMin: 5, reps: 8, weight: 80 }] }
    const rB = { id: 'rB', name: 'Volume', prog: 'rpt', ex: [{ id: BENCH, sets: 3, repsMin: 8, reps: 12, weight: 60 }] }

    // Borrowed routine: rB opens from rA's 100 kg history, then after Set 1 progresses on rB's 8-12 range
    installState({
      routines: [rA, rB],
      workouts: [{
        id: 'wA', d: '2026-11-25', start: 1000, end: 2000, routineIds: ['rA'], routineId: 'rA', name: 'Heavy',
        entries: [{
          id: BENCH, rid: 'rA',
          target: { id: BENCH, mode: 'reps', sets: 3, repsMin: 5, reps: 8, weight: 100, rpt: { rirs: [1, 1, 0], repsMin: 5, reps: 8 } },
          planned: { sets: 3, repsMin: 5, reps: 8, weight: 100 },
          sets: [{ w: 100, r: 7, rpe: 9, done: true }],
        }],
      }],
    })
    beginWorkout(['rB'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 100, r: 12, rpe: 8, done: true }
    })
    const borrowedNext = expectRealFinishParity(0)
    expect(borrowedNext).toMatchObject({ routineId: 'rB', weight: 102.5, reps: 8, kind: 'up' })

    // Freestyle workout (no rid): hidden, never invents a routine slot
    installState({ routines: [rA] })
    useStore.getState().update(s => {
      s.active = {
        id: 'free', d: todayISO(), start: Date.now(), routineIds: [], name: 'Freestyle', bw: null, cur: 0,
        entries: [{
          id: BENCH,
          target: { id: BENCH, mode: 'reps', sets: 3, repsMin: 6, reps: 10, weight: 80, prog: 'rpt', rpt: { rirs: [1, 1, 0], repsMin: 6, reps: 10 } },
          sets: [{ w: 80, r: 10, rpe: 8, done: true }],
        }],
      }
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()

    // Unlogged 1-tap backup swap to an exercise NOT in routine.ex: hidden
    const rWithSub = {
      id: 'r-sub', name: 'Push', prog: 'rpt',
      ex: [{ id: BENCH, sets: 3, repsMin: 6, reps: 10, weight: 80, subs: [DB_BENCH] }],
    }
    installState({ routines: [rWithSub] })
    beginWorkout(['r-sub'], null)
    swapActiveWorkoutToBackup(0, DB_BENCH)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0].done = true
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()

    // Logged swap (inserted: true): original entry keeps preview; inserted substitute hides
    installState({ routines: [rWithSub] })
    beginWorkout(['r-sub'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 80, r: 10, rpe: 8, done: true }
    })
    swapActiveWorkoutToBackup(0, DB_BENCH)
    // Confirm the swap sheet so replacement is inserted at index 1
    const confirm = useUI.getState().sheets.at(-1)
    expect(confirm).toBeTruthy()
    // Render/invoke confirm sheet's Continue via swapActiveWorkoutToBackup's confirmSheet
    // Let's check active.entries after confirming:
    const host = document.createElement('div')
    const r = createRoot(host)
    act(() => r.render(confirm.render(() => useUI.getState().closeSheet(confirm.id))))
    const contBtn = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Continue')
    act(() => contBtn.click())
    act(() => r.unmount())

    expect(S().active.entries.map(e => e.id)).toEqual([BENCH, DB_BENCH])
    useStore.getState().update(s => {
      s.active.entries[1].sets[0].done = true
    })
    expect(previewNextRptSession(S(), 1)).toBeNull()
    const keptOriginal = expectRealFinishParity(0)
    expect(keptOriginal).toMatchObject({ entryId: BENCH, weight: 82.5, reps: 6, kind: 'up' })
  })

  it('handles swap into another exercise in the same routine: hidden while duplicate card exists, shown & matches real finish+start once original card is deleted', () => {
    // Path A: non-backup swap via real ExercisePicker quick-pick (DB_BENCH not in subs, default config differs from slot 1)
    const routinePlain = {
      id: 'r-plain',
      name: 'Upper',
      prog: 'rpt',
      ex: [
        { id: BENCH, sets: 3, repsMin: 6, reps: 8, weight: 80, inc: 2.5 },
        { id: DB_BENCH, sets: 3, repsMin: 8, reps: 12, weight: 30, inc: 2.5 },
      ],
    }
    installState({ routines: [routinePlain] })
    beginWorkout(['r-plain'], null)
    swapActiveWorkoutExercise(0)
    const picker = useUI.getState().sheets.at(-1)
    const host = document.createElement('div')
    const r = createRoot(host)
    act(() => r.render(picker.render(() => useUI.getState().closeSheet(picker.id))))
    const dbRow = [...host.querySelectorAll('.item')].find(el => el.textContent.toLowerCase().includes('dumbbell bench press'))
    expect(dbRow).toBeTruthy()
    const quickBtn = dbRow.querySelector('button.chev')
    act(() => quickBtn.click())
    act(() => r.unmount())

    expect(S().active.entries.map(e => e.id)).toEqual([DB_BENCH, DB_BENCH])
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 30, r: 12, rpe: 8, done: true }
    })
    expect(previewNextRptSession(S(), 0)).toBeNull() // still 2 workout entries for r-plain

    removeActiveExercise(1)
    expect(S().active.entries.map(e => e.id)).toEqual([DB_BENCH])
    const plainPreview = expectRealFinishParity(0)
    expect(plainPreview.entryId).toBe(DB_BENCH)

    // Path B: 1-tap backup swap into DB_BENCH (matching 8-12 slot range) followed by deleting original DB_BENCH card
    const routineWithSub = {
      id: 'r-both',
      name: 'Upper',
      prog: 'rpt',
      ex: [
        { id: BENCH, sets: 3, repsMin: 8, reps: 12, weight: 80, inc: 2.5, subs: [DB_BENCH] },
        { id: DB_BENCH, sets: 3, repsMin: 8, reps: 12, weight: 20, inc: 2.5 },
      ],
    }
    installState({ routines: [routineWithSub], dumbbells: {} })
    beginWorkout(['r-both'], null)
    swapActiveWorkoutToBackup(0, DB_BENCH)
    expect(S().active.entries.map(e => e.id)).toEqual([DB_BENCH, DB_BENCH])

    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 20, r: 12, rpe: 8, done: true }
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()

    removeActiveExercise(1)
    expect(S().active.entries.map(e => e.id)).toEqual([DB_BENCH])

    const preview = expectRealFinishParity(0)
    // Parity with the real finish + next-session builder is asserted above. The swapped entry
    // carries the backup config's planned weight (80), so the real builder sees a lighter top set and holds.
    expect(preview).toMatchObject({ entryId: DB_BENCH, weight: 20, reps: 12, kind: 'hold' })
    expect(preview.why[0]).toMatch(/lighter than planned/)
  })

  it('hides same-routine twins and handles combined routines across lastFrom settings', () => {
    // Same exercise twice in ONE routine -> hidden on both cards
    const rTwin = {
      id: 'r-twin',
      name: 'Bench x2',
      prog: 'rpt',
      ex: [
        { id: BENCH, sets: 2, repsMin: 5, reps: 8, weight: 100 },
        { id: BENCH, sets: 3, repsMin: 8, reps: 12, weight: 80 },
      ],
    }
    installState({ routines: [rTwin] })
    beginWorkout(['r-twin'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
      s.active.entries[1].sets[0] = { w: 80, r: 12, rpe: 8, done: true }
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()
    expect(previewNextRptSession(S(), 1)).toBeNull()

    // Combined workout (rA + rB), same exercise in each routine:
    // - Default per-routine scope (lastFrom !== 'any'): both show independent previews matching buildCombinedEntries
    const rA = { id: 'rA', name: 'Heavy', prog: 'rpt', ex: [{ id: BENCH, sets: 2, repsMin: 5, reps: 8, weight: 100 }] }
    const rB = { id: 'rB', name: 'Light', prog: 'rpt', ex: [{ id: BENCH, sets: 3, repsMin: 10, reps: 12, weight: 75 }] }
    installState({ routines: [rA, rB] })
    beginWorkout(['rA', 'rB'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
      s.active.entries[1].sets[0] = { w: 75, r: 11, rpe: 9, done: true }
    })
    expect(previewNextRptSession(S(), 0)).toMatchObject({ routineId: 'rA', weight: 102.5, reps: 5, kind: 'up' })
    const secondPreview = expectRealFinishParity(1, { combinedIds: ['rA', 'rB'] })
    expect(secondPreview).toMatchObject({ routineId: 'rB', weight: 75, reps: 12, kind: 'hold' })

    // - Across-all-workouts scope (lastFrom: 'any'): hidden when >1 counting entry of BENCH is in the workout
    installState({ routines: [rA, rB], lastFrom: 'any' })
    beginWorkout(['rA', 'rB'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
      s.active.entries[1].sets[0] = { w: 75, r: 12, rpe: 8, done: true }
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()
    expect(previewNextRptSession(S(), 1)).toBeNull()
  })

  it('hides preview on every backfilled workout (including replacements) and all excluded states', () => {
    const routine = {
      id: 'r1',
      name: 'Push',
      prog: 'rpt',
      ex: [{ id: BENCH, sets: 3, repsMin: 6, reps: 10, weight: 80 }],
    }

    // Backfill (newest date) -> hidden (B2)
    installState({ routines: [routine] })
    beginWorkout(['r1'], null)
    useStore.getState().update(s => {
      s.active.backfill = { durationMin: 45 }
      s.active.entries[0].sets[0] = { w: 80, r: 10, rpe: 8, done: true }
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()

    // Backfill replacement (replaceId) -> hidden (B2)
    useStore.getState().update(s => {
      s.active.backfill = { durationMin: 45, replaceId: 'old-w' }
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()

    // Per-entry noProg, Lighter day, editingWorkoutId, and excluded routine -> all null
    installState({ routines: [routine] })
    beginWorkout(['r1'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 80, r: 10, rpe: 8, done: true }
      s.active.entries[0].noProg = true
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()

    installState({ routines: [routine] })
    beginWorkout(['r1'], null)
    useStore.getState().update(s => {
      goLighter(s, 'load')
      s.active.entries[0].sets[0].done = true
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()

    installState({ routines: [routine] })
    beginWorkout(['r1'], null)
    useStore.getState().update(s => {
      s.active.editingWorkoutId = 'saved-1'
      s.active.entries[0].sets[0] = { w: 80, r: 10, rpe: 8, done: true }
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()

    installState({ routines: [{ ...routine, excludeFromProgression: true }] })
    beginWorkout(['r1'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 80, r: 10, rpe: 8, done: true }
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()
  })

  it('matches real finish+start across both mixed-unit directions (kg profile + lb pin, lb profile + kg pin) and gym-split brands', () => {
    const today = todayISO()

    // Direction 1: kg profile + lb-pinned weighted pull-up (with 80 kg bodyweight, default 5 lb step)
    const rKgProf = {
      id: 'r-kg',
      name: 'Pull',
      prog: 'rpt',
      ex: [{ id: WEIGHTED_PULLUP, sets: 3, repsMin: 6, reps: 10, weight: 20.4117 }],
    }
    installState({
      unit: 'kg',
      exUnit: withExUnit({}, WEIGHTED_PULLUP, 'lb'),
      bodyweight: [{ d: today, w: 80 }],
      routines: [rKgProf],
    })
    beginWorkout(['r-kg'], 80)
    useStore.getState().update(s => {
      // Log 45 lb x 10 @ RPE 8 (stored in kg via storedRow)
      s.active.entries[0].sets[0] = storedRow(s, WEIGHTED_PULLUP, { w: 45, r: 10, rpe: 8, done: true })
    })
    const kgToLb = expectRealFinishParity(0)
    expect(kgToLb).toMatchObject({ unit: 'lb', weight: 55, reps: 6, kind: 'up' })

    // Direction 2: lb profile + kg-pinned weighted pull-up (with 176 lb bodyweight)
    const rLbProf = {
      id: 'r-lb',
      name: 'Pull',
      prog: 'rpt',
      ex: [{ id: WEIGHTED_PULLUP, sets: 3, repsMin: 6, reps: 10, weight: 44.0925 }],
    }
    installState({
      unit: 'lb',
      exUnit: withExUnit({}, WEIGHTED_PULLUP, 'kg'),
      bodyweight: [{ d: today, w: 176 }],
      routines: [rLbProf],
    })
    beginWorkout(['r-lb'], 176)
    useStore.getState().update(s => {
      // Log 20 kg x 10 @ RPE 8 (stored in lb via storedRow)
      s.active.entries[0].sets[0] = storedRow(s, WEIGHTED_PULLUP, { w: 20, r: 10, rpe: 8, done: true })
    })
    const lbToKg = expectRealFinishParity(0)
    expect(lbToKg).toMatchObject({ unit: 'kg', weight: 25, reps: 6, kind: 'up' })

    // Gym-split with brand stamping
    const rGym = {
      id: 'r-gym',
      name: 'Push',
      prog: 'rpt',
      ex: [{ id: BENCH, sets: 3, repsMin: 6, reps: 10, weight: 60, inc: 2.5 }],
    }
    installState({
      equipProfiles: [
        { id: 'g1', name: 'Gym A', equipment: [] },
        { id: 'g2', name: 'Gym B', equipment: [] },
      ],
      activeEquipId: 'g1',
      exGym: withExGym({}, BENCH, { split: true, brand: 'Hammer', gymId: 'g1' }),
      routines: [rGym],
      workouts: [{
        id: 'w-other-gym', d: '2026-11-20', start: 1000, end: 2000, routineIds: ['r-gym'], routineId: 'r-gym', name: 'Push',
        gym: { id: 'g2', name: 'Gym B' },
        entries: [{
          id: BENCH, rid: 'r-gym', brand: 'Cybex',
          target: { id: BENCH, mode: 'reps', sets: 3, repsMin: 6, reps: 10, weight: 100, rpt: { rirs: [1, 1, 0], repsMin: 6, reps: 10 } },
          planned: { sets: 3, repsMin: 6, reps: 10, weight: 60 },
          sets: [{ w: 100, r: 8, rpe: 9, done: true }],
        }],
      }],
    })
    beginWorkout(['r-gym'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 60, r: 10, rpe: 8, done: true }
    })
    const splitRes = expectRealFinishParity(0)
    expect(splitRes).toMatchObject({ weight: 62.5, reps: 6, kind: 'up' })
  })

  it('matches real finish+start when workout has active.bw/saved workout.bw while S.bodyweight is empty (never leaking active.bw into bwNow)', () => {
    const routine = {
      id: 'r-pull',
      name: 'Pull',
      prog: 'rpt',
      ex: [{ id: PULLUP, sets: 3, repsMin: 6, reps: 10, weight: 20, inc: 2.5 }],
    }
    const missed = (id, start) => ({
      id, d: '2026-11-20', start, end: start + 1000, routineIds: ['r-pull'], routineId: 'r-pull', name: 'Pull', bw: 80,
      entries: [{
        id: PULLUP, rid: 'r-pull',
        target: { id: PULLUP, mode: 'reps', sets: 3, repsMin: 6, reps: 6, weight: 20, rpt: { rirs: [1, 1, 0], repsMin: 6, reps: 10 } },
        planned: { sets: 3, repsMin: 6, reps: 10, weight: 20 },
        sets: [{ w: 20, r: 4, rpe: 10, done: true }],
      }],
    })

    // 3rd stall with active.bw = 80 and S.bodyweight = []: bwThen = 80, bwNow = 0 -> belt-only deload (18 kg / 15 kg), NOT system-mass 10 kg
    installState({
      routines: [routine],
      bodyweight: [],
      workouts: [missed('w1', 1000), missed('w2', 2000)],
    })
    beginWorkout(['r-pull'], 80)
    expect(S().active.bw).toBe(80)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 20, r: 4, rpe: 10, done: true }
    })
    const deload = expectRealFinishParity(0)
    expect(deload.kind).toBe('deload')
    expect(deload.weight).toBeGreaterThan(12.5) // belt-only deload (~15-17.5 kg, never 10 kg system-mass deload)

    // Top-of-range hit at +10 kg with active.bw = 80 and S.bodyweight = []: bridge bypassed -> jumps straight to 12.5 kg x 6
    const rJump = {
      id: 'r-jump',
      name: 'Pull',
      prog: 'rpt',
      ex: [{ id: PULLUP, sets: 3, repsMin: 6, reps: 10, weight: 10, inc: 2.5 }],
    }
    installState({ routines: [rJump], bodyweight: [] })
    beginWorkout(['r-jump'], 80)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 10, r: 10, rpe: 9, done: true }
    })
    const bypassed = expectRealFinishParity(0)
    expect(bypassed).toMatchObject({ weight: 12.5, reps: 6, kind: 'up' })
  })

  it('matches real finish+start on a gym-swapped rpt entry and hides if the swap is removed', () => {
    const rLegs = {
      id: 'r-legs',
      name: 'LEGS',
      prog: 'rpt',
      ex: [{ id: '0743', sets: 3, repsMin: 6, reps: 8, weight: 180, inc: 10, rptRir: [2, 1, 0], topMinRir: 2 }],
    }
    installState({
      equipProfiles: [
        { id: 'g1', name: 'Main', equipment: [] },
        { id: 'g2', name: 'Gym B', equipment: [], swaps: { '0743': '1873' } },
      ],
      activeEquipId: 'g2',
      routines: [rLegs],
    })
    beginWorkout(['r-legs'], null)
    expect(S().active.entries[0].id).toBe('1873')
    expect(S().active.entries[0].gymSwapFrom).toBe('0743')

    // Complete Set 1 at 100 kg x 8 @ RPE 8 (hits top of 6-8 range -> 105 kg x 6 using target 1873's 5 kg default step)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
    })
    const preview = expectRealFinishParity(0)
    expect(preview).toMatchObject({ entryId: '1873', weight: 105, reps: 6, kind: 'up' })

    // If the swap is removed from the gym profile mid-session, preview cleanly hides
    beginWorkout(['r-legs'], null)
    useStore.getState().update(s => {
      s.active.entries[0].sets[0] = { w: 105, r: 8, rpe: 8, done: true }
      delete s.equipProfiles[1].swaps
    })
    expect(previewNextRptSession(S(), 0)).toBeNull()
  })
})

describe('formatRptReadback', () => {
  it('formats live RPE, RIR, gate-off, per-side, back-off range, and calisthenics readbacks', () => {
    expect(formatRptReadback({ weight: 80, unit: 'kg', inc: 2.5, reps: 8, topMinRir: 1, effScale: 'rpe' }))
      .toBe('Hit 8 reps at 80 kg (RPE ≤ 9) on Set 1 → next session moves to 82.5 kg.')
    expect(formatRptReadback({ weight: 80, unit: 'kg', inc: 2.5, reps: 8, topMinRir: 2, effScale: 'rir' }))
      .toBe('Hit 8 reps at 80 kg (2+ RIR) on Set 1 → next session moves to 82.5 kg.')
    expect(formatRptReadback({ weight: 100, unit: 'lb', inc: 5, reps: 6, topMinRir: 0, effScale: 'rpe' }))
      .toBe('Hit 6 reps at 100 lb on Set 1 → next session moves to 105 lb.')
    expect(formatRptReadback({
      weight: 40, unit: 'kg', inc: 2, reps: 16, topMinRir: 1, effScale: 'rpe', perSide: true,
      boRange: { repsMin: 16, reps: 24 },
    })).toBe('Hit 8/side reps at 40 kg (RPE ≤ 9) on Set 1 → next session moves to 42 kg. Back-offs aim for 8–12/side reps.')
    expect(formatRptReadback({ weight: 0, unit: 'kg', inc: 2.5, reps: 8, topMinRir: 1, effScale: 'rpe', calisthenics: true }))
      .toBe('Hit 8 reps at BW (RPE ≤ 9) on Set 1 → next session moves to +2.5 kg.')
    expect(formatRptReadback({ weight: 80, unit: 'kg', inc: 2.5, reps: 8, assisted: true })).toBe('')
    expect(formatRptReadback({ weight: 0, unit: 'kg', inc: 2.5, reps: 8, calisthenics: false })).toBe('')
    expect(formatRptReadback({ weight: 80, unit: 'kg', inc: 0, reps: 8 })).toBe('')
  })
})
