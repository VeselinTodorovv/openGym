// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { BLOCK_1_DEFAULTS, workoutBlockHits } from '../lib/blocks.js'
import { finishWorkoutNow } from '../sheets.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const BENCH = '0025'

function seedState(over = {}) {
  const base = {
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
    active: null,
    ...over,
  }
  useStore.setState({ S: base, ready: true })
}

function SheetHost() {
  const sheets = useUI(s => s.sheets)
  return (
    <div data-sheets>
      {sheets.map(s => (
        <div key={s.id} data-sheet-id={s.id}>
          {s.render(() => useUI.getState().closeSheet(s.id))}
        </div>
      ))}
    </div>
  )
}

let host, root

function mount(node) {
  act(() => root.render(node))
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    useUI.getState().closeAll()
    root.unmount()
  })
  host.remove()
})

const mkBlock = (targets = []) => ({
  id: 'b1',
  ...BLOCK_1_DEFAULTS,
  targets,
})

const mkTarget = (over = {}) => ({
  id: 't1',
  exId: BENCH,
  targetW: 100,
  targetReps: 5,
  maxRpe: 9,
  ...over,
})

const mkActive = (id, d, sets) => ({
  id,
  d,
  start: Date.parse(`${d}T12:00:00Z`),
  name: 'PUSH',
  entries: [
    {
      id: BENCH,
      target: { id: BENCH, mode: 'reps', sets: sets.length, reps: 5, weight: 100 },
      plan: { policy: 'off', kind: 'off' },
      sets,
    },
  ],
})

describe('BlockTargetsHitRow via real finishWorkoutNow flow', () => {
  it('shows the just-finished workout target hit row on FinishSummary', () => {
    seedState({
      forkBlocks: [mkBlock([mkTarget()])],
      active: mkActive('w-hit', '2027-01-10', [{ w: 100, r: 5, rpe: 9, done: true }]),
    })
    mount(<SheetHost />)

    act(() => {
      finishWorkoutNow({ end: Date.parse('2027-01-10T12:45:00Z') })
    })

    const state = useStore.getState().S
    expect(state.active).toBeNull()
    expect(state.workouts).toHaveLength(1)
    expect(state.workouts[0].d).toBe('2027-01-10')

    const hits = workoutBlockHits(state, state.workouts[0])
    expect(hits).toHaveLength(1)
    expect(hits[0].result.hit.workoutId).toBe(state.workouts[0].id)

    const hitBox = host.querySelector('[data-block-targets-hit]')
    expect(hitBox).toBeTruthy()
    const row = hitBox.querySelector('[data-block-hit-target="t1"]')
    expect(row).toBeTruthy()
    expect(row.textContent).toContain('Block target hit:')
    expect(row.textContent).toContain('100 kg × 5 @ RPE 9')
    expect(row.textContent).toContain('Block 1')
  })

  it('does not re-fire on a second workout after target was already hit earlier in the block', () => {
    const w1 = {
      id: 'w1',
      d: '2027-01-10',
      start: Date.parse('2027-01-10T12:00:00Z'),
      end: Date.parse('2027-01-10T12:45:00Z'),
      entries: [{ id: BENCH, target: { mode: 'reps' }, sets: [{ w: 100, r: 5, rpe: 9, done: true }] }],
    }
    seedState({
      forkBlocks: [mkBlock([mkTarget()])],
      workouts: [w1],
      active: mkActive('w2', '2027-01-17', [{ w: 102.5, r: 5, rpe: 8, done: true }]),
    })
    mount(<SheetHost />)

    act(() => {
      finishWorkoutNow({ end: Date.parse('2027-01-17T12:45:00Z') })
    })

    expect(useStore.getState().S.workouts).toHaveLength(2)
    expect(host.querySelector('[data-block-targets-hit]')).toBeNull()
  })

  it('does not fire hit when finishing an unrated top set under maxRpe < 10 and shows excluded notice', () => {
    seedState({
      exShownName: { [BENCH]: 'Barbell Bench Press' },
      forkBlocks: [mkBlock([mkTarget({ maxRpe: 9 })])],
      active: mkActive('w-unrated', '2027-01-10', [{ w: 100, r: 5, done: true }]),
    })
    mount(<SheetHost />)

    act(() => {
      finishWorkoutNow({ end: Date.parse('2027-01-10T12:45:00Z') })
    })

    expect(useStore.getState().S.workouts).toHaveLength(1)
    expect(host.querySelector('[data-block-targets-hit]')).toBeNull()
    const noticeBox = host.querySelector('[data-block-unrated-exclusions]')
    expect(noticeBox).toBeTruthy()
    const noticeRow = noticeBox.querySelector('[data-block-unrated-target="t1"]')
    expect(noticeRow).toBeTruthy()
    expect(noticeRow.textContent).toBe("Set 1 on Barbell Bench Press wasn't rated, so it won't count toward the block.")
  })

  it('shows no unrated notice when maxRpe is 10 and allows the hit row to fire', () => {
    seedState({
      exShownName: { [BENCH]: 'Barbell Bench Press' },
      forkBlocks: [mkBlock([mkTarget({ maxRpe: 10 })])],
      active: mkActive('w-unrated-10', '2027-01-10', [{ w: 100, r: 5, done: true }]),
    })
    mount(<SheetHost />)

    act(() => {
      finishWorkoutNow({ end: Date.parse('2027-01-10T12:45:00Z') })
    })

    expect(host.querySelector('[data-block-unrated-exclusions]')).toBeNull()
    expect(host.querySelector('[data-block-hit-target="t1"]')).toBeTruthy()
  })

  it('renders both hit row and unrated notice together for two targets in one workout', () => {
    const SQUAT = '0043'
    seedState({
      exShownName: { [BENCH]: 'Barbell Bench Press', [SQUAT]: 'Back Squat' },
      forkBlocks: [
        mkBlock([
          mkTarget({ id: 't-bench', exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 }),
          mkTarget({ id: 't-squat', exId: SQUAT, targetW: 140, targetReps: 5, maxRpe: 9 }),
        ]),
      ],
      active: {
        id: 'w-both',
        d: '2027-01-10',
        start: Date.parse('2027-01-10T12:00:00Z'),
        name: 'FULL',
        entries: [
          {
            id: BENCH,
            target: { id: BENCH, mode: 'reps', sets: 1, reps: 5, weight: 100 },
            plan: { policy: 'off', kind: 'off' },
            sets: [{ w: 100, r: 5, rpe: 9, done: true }],
          },
          {
            id: SQUAT,
            target: { id: SQUAT, mode: 'reps', sets: 1, reps: 5, weight: 140 },
            plan: { policy: 'off', kind: 'off' },
            sets: [{ w: 140, r: 5, done: true }],
          },
        ],
      },
    })
    mount(<SheetHost />)

    act(() => {
      finishWorkoutNow({ end: Date.parse('2027-01-10T12:45:00Z') })
    })

    expect(host.querySelector('[data-block-hit-target="t-bench"]')).toBeTruthy()
    expect(host.querySelector('[data-block-unrated-target="t-squat"]').textContent).toBe(
      "Set 1 on Back Squat wasn't rated, so it won't count toward the block."
    )
  })

  it('respects target.routineId for hits and unrated exclusions in real finishWorkoutNow flow', () => {
    seedState({
      exShownName: { [BENCH]: 'Barbell Bench Press' },
      forkBlocks: [mkBlock([mkTarget({ id: 't-push', routineId: 'r-push', maxRpe: 9 })])],
      active: {
        id: 'w-wrong-routine',
        d: '2027-01-10',
        start: Date.parse('2027-01-10T12:00:00Z'),
        routineIds: ['r-upper'],
        name: 'UPPER',
        entries: [
          {
            id: BENCH,
            rid: 'r-upper',
            target: { id: BENCH, mode: 'reps', sets: 1, reps: 5, weight: 100 },
            plan: { policy: 'off', kind: 'off' },
            sets: [{ w: 100, r: 5, rpe: 9, done: true }],
          },
        ],
      },
    })
    mount(<SheetHost />)

    act(() => {
      finishWorkoutNow({ end: Date.parse('2027-01-10T12:45:00Z') })
    })
    expect(host.querySelector('[data-block-targets-hit]')).toBeNull()
    expect(host.querySelector('[data-block-unrated-exclusions]')).toBeNull()

    // Now finish an unrated workout on the matching routine -> unrated notice fires
    act(() => {
      useStore.setState(s => ({
        S: {
          ...s.S,
          active: {
            id: 'w-right-unrated',
            d: '2027-01-12',
            start: Date.parse('2027-01-12T12:00:00Z'),
            routineIds: ['r-push'],
            name: 'PUSH',
            entries: [
              {
                id: BENCH,
                rid: 'r-push',
                target: { id: BENCH, mode: 'reps', sets: 1, reps: 5, weight: 100 },
                plan: { policy: 'off', kind: 'off' },
                sets: [{ w: 100, r: 5, done: true }],
              },
            ],
          },
        },
      }))
      finishWorkoutNow({ end: Date.parse('2027-01-12T12:45:00Z') })
    })
    expect(host.querySelector('[data-block-targets-hit]')).toBeNull()
    expect(host.querySelector('[data-block-unrated-target="t-push"]')).toBeTruthy()

    // Now finish a rated hit on the matching routine -> hit fires
    act(() => {
      useStore.setState(s => ({
        S: {
          ...s.S,
          active: {
            id: 'w-right-hit',
            d: '2027-01-14',
            start: Date.parse('2027-01-14T12:00:00Z'),
            routineIds: ['r-push'],
            name: 'PUSH',
            entries: [
              {
                id: BENCH,
                rid: 'r-push',
                target: { id: BENCH, mode: 'reps', sets: 1, reps: 5, weight: 100 },
                plan: { policy: 'off', kind: 'off' },
                sets: [{ w: 100, r: 5, rpe: 9, done: true }],
              },
            ],
          },
        },
      }))
      finishWorkoutNow({ end: Date.parse('2027-01-14T12:45:00Z') })
    })
    expect(host.querySelector('[data-block-hit-target="t-push"]')).toBeTruthy()
  })
})
