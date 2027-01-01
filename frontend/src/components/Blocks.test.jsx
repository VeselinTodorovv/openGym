// @vitest-environment happy-dom
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { MemoryRouter } from 'react-router-dom'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { BLOCK_1_DEFAULTS, blocksOf, evalBlock } from '../lib/blocks.js'
import { estimate1RM } from '../lib/onerm.ts'
import { storedWeight } from '../lib/ex-unit.js'
import { useStatsPick } from '../lib/stats-pick.ts'
import { setNav } from '../lib/nav.js'
import { EXIDX } from '../lib/exercises.ts'
import { exerciseNameText } from '../lib/format.ts'
import Stats from '../views/Stats.jsx'
import BlocksCard from './BlocksCard.jsx'
import { BlocksSheet, TargetEditor } from './BlocksSheet.jsx'

vi.mock('../lib/blocks.js', async importOriginal => {
  const actual = await importOriginal()
  return { ...actual, evalBlock: vi.fn(actual.evalBlock) }
})

let pickerHandler = null
vi.mock('../sheets.jsx', () => ({
  exercisePicker: vi.fn(cb => {
    pickerHandler = cb
    return { close: vi.fn() }
  }),
  bwSheet: vi.fn(),
  goalSheet: vi.fn(),
  calendarSheet: vi.fn(),
  dayOverrideSheet: vi.fn(),
  workoutDetailSheet: vi.fn(),
  exerciseHistorySheet: vi.fn(),
  WorkoutRow: () => null,
  bwDeltaColor: () => 'inherit',
  weighInsSheet: vi.fn(),
}))
vi.mock('./LineChart.jsx', () => ({ default: () => null }))
vi.mock('./Heatmap.jsx', () => ({ default: () => null }))
vi.mock('./BodyMap.jsx', () => ({ default: () => null, BodyMapLegend: () => null }))

const clone = v => JSON.parse(JSON.stringify(v))
const BENCH = '0025'       // barbell (usesBar = true, default 20 kg / 45 lb)
const SUPER_BENCH = '1041' // leverage machine, pairs, base 0
const TBAR = '1194'        // leverage machine, pairs, barWeights['1194'] = 34

const mkWorkout = (id, d, exId, sets, extra = {}) => ({
  id,
  d,
  start: Date.parse(`${d}T12:00:00Z`),
  end: Date.parse(`${d}T13:00:00Z`),
  entries: [{ id: exId, target: { mode: 'reps' }, sets, ...(extra.entry || {}) }],
  ...(extra.workout || {}),
})

const setInputValue = (el, value) => {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  act(() => {
    setter.call(el, String(value))
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

let host, root
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  pickerHandler = null
  evalBlock.mockClear()
  useStatsPick.getState().reset()
  setNav(() => {})
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useStore.setState({ S: { ...clone(DEF), workouts: [], bodyweight: [], forkBlocks: [] } })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useStatsPick.getState().reset()
  setNav(() => {})
})

describe('BlocksCard (Home)', () => {
  it('always renders a compact "Start a training block" prompt when no block is active or upcoming', () => {
    const S = { ...clone(DEF), workouts: [], bodyweight: [] }
    act(() => root.render(<BlocksCard S={S} today="2027-01-10" />))
    const card = host.querySelector('[data-blocks-card="empty"]')
    expect(card).toBeTruthy()
    expect(card.textContent).toContain('Training blocks')
    expect(card.textContent).toContain('Start a training block')
  })

  it('renders active block targets with "e1RM (RIR-adjusted)", baseline source + date, and data-only stall hint', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 130, targetReps: 5, maxRpe: 9 }],
    }
    const S = {
      ...clone(DEF),
      bodyweight: [
        { d: '2027-01-04', w: 81.4, t: 1 },
        { d: '2027-01-28', w: 80.2, t: 2 },
      ],
      workouts: [
        mkWorkout('pre', '2026-12-20', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('w2', '2027-01-11', BENCH, [{ w: 100.5, r: 5, rpe: 9, done: true }]),
        mkWorkout('w3', '2027-01-18', BENCH, [{ w: 101, r: 5, rpe: 9, done: true }]),
        mkWorkout('w4', '2027-01-28', BENCH, [{ w: 101, r: 5, rpe: 9, done: true }]),
      ],
      forkBlocks: [block],
    }
    act(() => root.render(<BlocksCard S={S} today="2027-01-28" />))
    const card = host.querySelector('[data-blocks-card="active"]')
    expect(card).toBeTruthy()
    expect(card.textContent).toContain('Block 1')
    expect(card.textContent.match(/e1RM \(RIR-adjusted\)/g)).toHaveLength(1)
    expect(card.querySelector('.pbar')).toBeTruthy()
    expect(card.querySelector('[data-target-metric="true"]').textContent).toMatch(/[\d.]+ \/ [\d.]+ kg/)
    expect(card.querySelector('[data-status="stalled"]').textContent).toBe('Stalled')
    expect(card.querySelector('[data-stall-delta="true"]').textContent).toBe('+1.0% over 4 sessions')
    const hint = card.querySelector('[data-stall-hint="true"]')
    expect(hint.textContent).toContain('Avg top-set RPE')
    expect(hint.textContent).toContain('81.4→80.2 kg')
  })

  it('shows negative stall delta next to Stalled and omits delta for non-stalled targets', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 130, targetReps: 5, maxRpe: 9 }],
    }
    const negS = {
      ...clone(DEF),
      workouts: [
        mkWorkout('m1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        mkWorkout('m2', '2027-01-11', BENCH, [{ w: 98, r: 5, rpe: 9, done: true }]),
        mkWorkout('m3', '2027-01-18', BENCH, [{ w: 98, r: 5, rpe: 9, done: true }]),
        mkWorkout('m4', '2027-01-25', BENCH, [{ w: 98, r: 5, rpe: 9, done: true }]),
        mkWorkout('m5', '2027-02-01', BENCH, [{ w: 98, r: 5, rpe: 9, done: true }]),
      ],
      forkBlocks: [block],
    }
    act(() => root.render(<BlocksCard S={negS} today="2027-02-01" />))
    expect(host.querySelector('[data-status="stalled"]').textContent).toBe('Stalled')
    expect(host.querySelector('[data-stall-delta="true"]').textContent).toBe('-1.9% over 4 sessions')

    const nonStalledS = {
      ...clone(DEF),
      workouts: [mkWorkout('w1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }])],
      forkBlocks: [block],
    }
    act(() => root.render(<BlocksCard S={nonStalledS} today="2027-01-28" />))
    expect(host.querySelector('[data-stall-delta]')).toBeNull()
  })

  it('renders one decimal and never rounds +1.96% up to +2% in BlocksCard and BlocksSheet', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 280, targetReps: 1, maxRpe: 10 }],
    }
    const S196 = {
      ...clone(DEF),
      workouts: [
        mkWorkout('pre', '2026-12-29', BENCH, [{ w: 250, r: 1, rpe: 10, done: true }]),
        mkWorkout('w1', '2027-01-04', BENCH, [{ w: 250, r: 1, rpe: 10, done: true }]),
        mkWorkout('w2', '2027-01-11', BENCH, [{ w: 250, r: 1, rpe: 10, done: true }]),
        mkWorkout('w3', '2027-01-18', BENCH, [{ w: 250, r: 1, rpe: 10, done: true }]),
        mkWorkout('w4', '2027-01-25', BENCH, [{ w: 254.9, r: 1, rpe: 10, done: true }]),
      ],
      forkBlocks: [block],
    }

    act(() => root.render(<BlocksCard S={S196} today="2027-01-25" />))
    expect(host.querySelector('[data-status="stalled"]').textContent).toBe('Stalled')
    expect(host.querySelector('[data-stall-delta="true"]').textContent).toBe('+1.9% over 4 sessions')

    useStore.setState({ S: S196 })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-25" close={vi.fn()} />))
    expect(host.querySelector('[data-status="stalled"]').textContent).toBe('Stalled')
    expect(host.querySelector('[data-stall-delta="true"]').textContent).toBe('+1.9% over 4 sessions')

    // Flat 0% also renders with one decimal
    const S0 = {
      ...S196,
      workouts: S196.workouts.map(w => w.id === 'w4' ? mkWorkout('w4', '2027-01-25', BENCH, [{ w: 250, r: 1, rpe: 10, done: true }]) : w),
    }
    act(() => root.render(<BlocksCard S={S0} today="2027-01-25" />))
    expect(host.querySelector('[data-stall-delta="true"]').textContent).toBe('+0.0% over 4 sessions')
  })

  it('memoizes evalBlock on unrelated state updates and recomputes on workout add and exUnit pin change', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 120, targetReps: 5, maxRpe: 9 }],
    }
    const S1 = {
      ...clone(DEF),
      workouts: [mkWorkout('w1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }])],
      forkBlocks: [block],
    }

    act(() => root.render(<BlocksCard S={S1} today="2027-01-28" />))
    expect(evalBlock).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('120 kg')
    expect(host.querySelector('[data-status]').getAttribute('data-status')).toBe('low_exposure')

    const S2 = { ...S1, restSec: 120 }
    act(() => root.render(<BlocksCard S={S2} today="2027-01-28" />))
    expect(evalBlock).toHaveBeenCalledTimes(1)

    const S3 = {
      ...S2,
      workouts: [...S2.workouts, mkWorkout('w2', '2027-01-11', BENCH, [{ w: 120, r: 5, rpe: 9, done: true }])],
    }
    act(() => root.render(<BlocksCard S={S3} today="2027-01-28" />))
    expect(evalBlock).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-status="hit"]')).toBeTruthy()
    expect(host.textContent).toContain('120 kg × 5 · RPE ≤ 9 · Hit 2027-01-11')

    const S4 = { ...S3, exUnit: { [BENCH]: { unit: 'lb', _ts: 1 } } }
    act(() => root.render(<BlocksCard S={S4} today="2027-01-28" />))
    expect(evalBlock).toHaveBeenCalledTimes(3)
    expect(host.textContent).toContain('lb × 5')
    expect(host.textContent.match(/e1RM \(RIR-adjusted\)/g)).toHaveLength(1)
    expect(host.querySelector('[data-target-metric="true"]').textContent).toMatch(/[\d.]+ \/ [\d.]+ lb/)
  })

  it('suppresses "No data" and .pbar on upcoming blocks and shows target count + baseline -> target', () => {
    const block = {
      id: 'b-up',
      name: 'Spring Block',
      startDate: '2027-02-01',
      endDate: '2027-04-25',
      closedAt: null,
      note: '',
      targets: [
        { id: 't1', exId: BENCH, targetW: 120, targetReps: 5, maxRpe: 9 },
        { id: 't2', exId: SUPER_BENCH, targetW: 100, targetReps: 6, maxRpe: 9 },
      ],
    }
    const S = {
      ...clone(DEF),
      workouts: [mkWorkout('pre', '2027-01-15', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }])],
      forkBlocks: [block],
    }
    act(() => root.render(<BlocksCard S={S} today="2027-01-20" />))
    const card = host.querySelector('[data-blocks-card="upcoming"]')
    expect(card).toBeTruthy()
    expect(card.textContent).toContain('2 targets · e1RM (RIR-adjusted)')
    expect(card.textContent).not.toContain('0/2 hit')
    expect(card.textContent).not.toContain('No data')
    expect(card.querySelector('[data-status]')).toBeNull()
    expect(card.querySelector('.pbar')).toBeNull()
    const row1 = card.querySelector('[data-block-target="t1"]')
    const row2 = card.querySelector('[data-block-target="t2"]')
    expect(row1.querySelector('[data-upcoming-range="true"]').textContent).toMatch(/[\d.]+ → [\d.]+ kg/)
    expect(row1.textContent).toContain('pre-block · 2027-01-15')
    expect(row2.querySelector('[data-upcoming-range="true"]').textContent).toMatch(/^→ [\d.]+ kg$/)
  })

  it('falls back to baseline -> target (or -> target) when active block peak is null', () => {
    const block = {
      id: 'b-act',
      ...BLOCK_1_DEFAULTS,
      targets: [
        { id: 't-base', exId: BENCH, targetW: 120, targetReps: 5, maxRpe: 9 },
        { id: 't-none', exId: SUPER_BENCH, targetW: 100, targetReps: 6, maxRpe: 9 },
      ],
    }
    const S = {
      ...clone(DEF),
      workouts: [mkWorkout('pre', '2026-12-20', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }])],
      forkBlocks: [block],
    }
    act(() => root.render(<BlocksCard S={S} today="2027-01-10" />))
    const baseMetric = host.querySelector('[data-block-target="t-base"] [data-target-metric="true"]').textContent
    const noneMetric = host.querySelector('[data-block-target="t-none"] [data-target-metric="true"]').textContent
    expect(baseMetric).toMatch(/^[\d.]+ → [\d.]+ kg$/)
    expect(noneMetric).toMatch(/^→ [\d.]+ kg$/)
  })

  it('renders compact .tag gym badge on gym-specific targets only', () => {
    const block = {
      id: 'b-gym',
      ...BLOCK_1_DEFAULTS,
      targets: [
        { id: 't-all', exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 },
        { id: 't-g1', exId: SUPER_BENCH, gymId: 'g1', targetW: 90, targetReps: 6, maxRpe: 9 },
      ],
    }
    const S = {
      ...clone(DEF),
      equipProfiles: [{ id: 'g1', name: 'Big Gym' }],
      workouts: [],
      forkBlocks: [block],
    }
    act(() => root.render(<BlocksCard S={S} today="2027-01-10" />))
    const badges = host.querySelectorAll('.tag[data-target-gym]')
    expect(badges).toHaveLength(1)
    expect(badges[0].getAttribute('data-target-gym')).toBe('g1')
    expect(badges[0].textContent).toBe('Big Gym')
  })

  it('collapses >4 targets to 4, toggles Show all N / Show fewer, and prioritizes today resolved via active-gym swaps', () => {
    const HACK = '0743'
    const LEG_EXT = '1873'
    const BB_CURL = '0031'
    const block = {
      id: 'b-many',
      ...BLOCK_1_DEFAULTS,
      targets: [
        { id: 't1', exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 },
        { id: 't2', exId: SUPER_BENCH, targetW: 90, targetReps: 6, maxRpe: 9 },
        { id: 't3', exId: TBAR, targetW: 80, targetReps: 8, maxRpe: 9 },
        { id: 't4', exId: BB_CURL, targetW: 40, targetReps: 10, maxRpe: 9 },
        { id: 't5', exId: HACK, targetW: 140, targetReps: 8, maxRpe: 9 },
        { id: 't6', exId: LEG_EXT, targetW: 80, targetReps: 10, maxRpe: 9 },
      ],
    }
    // Routine schedules HACK today, but active gym g2 swaps HACK -> LEG_EXT:
    // LEG_EXT (t6) must be promoted into top 4; swapped-out HACK (t5) must NOT be prioritized.
    const S = {
      ...clone(DEF),
      routines: [{ id: 'r-legs', name: 'LEGS', ex: [{ id: HACK, sets: 3, reps: 8 }] }],
      dayPlan: { '2027-01-10': 'r-legs' },
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } },
      ],
      activeEquipId: 'g2',
      workouts: [],
      forkBlocks: [block],
    }
    act(() => root.render(<BlocksCard S={S} today="2027-01-10" />))
    const initialIds = () => [...host.querySelectorAll('[data-block-target]')].map(el => el.getAttribute('data-block-target'))
    expect(initialIds()).toEqual(['t6', 't1', 't2', 't3'])
    const toggleBtn = host.querySelector('[data-blocks-toggle="true"]')
    expect(toggleBtn.textContent).toBe('Show all 6')

    act(() => toggleBtn.click())
    expect(initialIds()).toEqual(['t6', 't1', 't2', 't3', 't4', 't5'])
    expect(host.querySelector('[data-blocks-toggle="true"]').textContent).toBe('Show fewer')

    act(() => host.querySelector('[data-blocks-toggle="true"]').click())
    expect(initialIds()).toEqual(['t6', 't1', 't2', 't3'])

    // evalBlock remains memoized across unrelated state updates
    expect(evalBlock).toHaveBeenCalledTimes(1)
    act(() => root.render(<BlocksCard S={{ ...S, restSec: 180 }} today="2027-01-10" />))
    expect(evalBlock).toHaveBeenCalledTimes(1)
  })

  it('scopes CardHead .tap-main overlay with tap-host on active and upcoming cards and keeps toggle button above it', () => {
    const targets = [
      { id: 't1', exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 },
      { id: 't2', exId: SUPER_BENCH, targetW: 90, targetReps: 6, maxRpe: 9 },
      { id: 't3', exId: TBAR, targetW: 80, targetReps: 8, maxRpe: 9 },
      { id: 't4', exId: '0031', targetW: 40, targetReps: 10, maxRpe: 9 },
      { id: 't5', exId: '0743', targetW: 140, targetReps: 8, maxRpe: 9 },
    ]
    const activeBlock = { id: 'b-act', ...BLOCK_1_DEFAULTS, targets }
    const upcomingBlock = { id: 'b-up', name: 'Next Block', startDate: '2027-02-01', endDate: '2027-04-25', closedAt: null, note: '', targets }

    for (const [block, today, expected] of [
      [activeBlock, '2027-01-10', 'active'],
      [upcomingBlock, '2027-01-10', 'upcoming'],
    ]) {
      const S = { ...clone(DEF), workouts: [], forkBlocks: [block] }
      act(() => root.render(<BlocksCard S={S} today={today} />))
      const card = host.querySelector(`[data-blocks-card="${expected}"]`)
      expect(card).toBeTruthy()
      expect(card.classList.contains('tap-host')).toBe(true)
      const main = card.querySelector('.tap-main')
      expect(main).toBeTruthy()
      expect(main.closest('.tap-host')).toBe(card)
      const toggle = card.querySelector('button[data-blocks-toggle="true"]')
      expect(toggle).toBeTruthy()
      expect(toggle.classList.contains('tap-main')).toBe(false)
      expect(toggle.closest('.tap-host')).toBe(card)
      expect(toggle.style.width).toBe('100%')
      expect(card.querySelectorAll('[data-block-target]')).toHaveLength(4)
      act(() => toggle.click())
      expect(card.querySelectorAll('[data-block-target]')).toHaveLength(5)
      act(() => toggle.click())
      expect(card.querySelectorAll('[data-block-target]')).toHaveLength(4)
    }
  })
})

describe('BlocksSheet & TargetEditor', () => {
  const activeBlock = { id: 'b1', ...BLOCK_1_DEFAULTS, targets: [] }

  it('allows adding a target to a block that has already started', () => {
    useStore.setState({
      S: {
        ...clone(DEF),
        workouts: [mkWorkout('pre', '2026-12-20', BENCH, [{ w: 90, r: 5, rpe: 8.5, done: true }])],
        forkBlocks: [clone(activeBlock)],
      },
    })
    // Today 2027-01-20 is well past startDate 2027-01-04 (block already started).
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-20" close={vi.fn()} />))
    const addBtn = host.querySelector('[data-add-target="true"]')
    expect(addBtn).toBeTruthy()
    act(() => addBtn.click())

    // Pick lift, enter weight x reps @ 9.5 maxRpe, save
    act(() => host.querySelector('[data-pick-lift="true"]').click())
    expect(pickerHandler).toBeTypeOf('function')
    act(() => pickerHandler({ id: BENCH }))

    const totalInput = host.querySelector('input[aria-label="Total weight (kg)"]')
    const repsInput = host.querySelector('input[aria-label="Target reps"]')
    const rpeInput = host.querySelector('input[aria-label="Max RPE"]')
    expect(rpeInput.getAttribute('step')).toBe('0.5')
    expect(host.querySelector('[data-rpe-ceiling-help="true"]').textContent).toContain('counts sets at RPE ≤ this')

    setInputValue(totalInput, '105')
    setInputValue(repsInput, '5')
    setInputValue(rpeInput, '9.5')

    act(() => host.querySelector('[data-save-target="true"]').click())
    const saved = blocksOf(useStore.getState().S)[0].targets
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ exId: BENCH, targetW: 105, targetReps: 5, maxRpe: 9.5 })
  })

  it('shows last 3 Set-1 RPEs next to maxRpe and live "needs e1RM X · +Y% vs baseline"', () => {
    const S = {
      ...clone(DEF),
      exShownName: { [SUPER_BENCH]: 'Panatta Super Bench Press' },
      loadKind: { [SUPER_BENCH]: { kind: 'pairs', _ts: 1 } },
      workouts: [
        mkWorkout('w1', '2026-12-11', SUPER_BENCH, [{ w: 82.5, r: 7, rpe: 9, done: true }]),
        mkWorkout('w2', '2026-12-15', SUPER_BENCH, [{ w: 85, r: 7, rpe: 8.5, done: true }]),
        mkWorkout('w3', '2026-12-19', SUPER_BENCH, [{ w: 85, r: 6, rpe: 9.5, done: true }]),
      ],
    }
    const onSave = vi.fn()
    act(() => root.render(
      <TargetEditor
        S={S}
        block={activeBlock}
        initialTarget={{ id: 't1', exId: SUPER_BENCH, targetW: 90, targetReps: 7, maxRpe: 9 }}
        today="2027-01-04"
        onSave={onSave}
        onCancel={vi.fn()}
      />
    ))

    // Last 3 Set-1 RPEs (newest first)
    expect(host.querySelector('[data-recent-rpes="true"]').textContent).toContain('9.5, 8.5, 9')
    // Baseline source & date shown
    expect(host.querySelector('[data-baseline-preview="true"]').textContent).toContain('pre-block · 2026-12-15')

    // Live "needs e1RM ... · +Y% vs baseline" updates when per-side plate load is edited
    const perSideInput = host.querySelector('input[aria-label="Per side (kg)"]')
    expect(perSideInput.value).toBe('45') // 90 total / 2 per side (base 0)
    expect(host.querySelector('[data-plate-line="true"]').textContent).toContain('25 + 20 per side')
    expect(host.querySelector('[data-stored-total="true"]').textContent).toContain('Stored total: 90 kg')

    const baseE1rm = estimate1RM(85, 7, 'weighted', 1.5)
    const need90 = estimate1RM(90, 7, 'weighted', 1)
    const liveBefore = host.querySelector('[data-live-e1rm-need="true"]').textContent
    expect(liveBefore).toContain(`needs e1RM (RIR-adjusted) ${need90} kg`)
    expect(liveBefore).toContain('vs baseline')

    // Change per-side from 45 -> 50 => stored total becomes 100 kg
    setInputValue(perSideInput, '50')
    expect(host.querySelector('input[aria-label="Total weight (kg)"]').value).toBe('100')
    expect(host.querySelector('[data-stored-total="true"]').textContent).toContain('Stored total: 100 kg')
    const need100 = estimate1RM(100, 7, 'weighted', 1)
    const pct100 = Math.round(((need100 - baseE1rm) / baseE1rm) * 1000) / 10
    expect(host.querySelector('[data-live-e1rm-need="true"]').textContent).toContain(
      `needs e1RM (RIR-adjusted) ${need100} kg · +${pct100}% vs baseline`
    )
  })

  it('mirrors workout screen for 1194 (pairs, bar 34, total 25 < base) without negative values', () => {
    const S = {
      ...clone(DEF),
      exShownName: { [TBAR]: 'Panatta T Bar Row' },
      loadKind: { [TBAR]: { kind: 'pairs', _ts: 1 } },
      barWeights: { [TBAR]: 34 },
      workouts: [mkWorkout('w1', '2026-12-19', TBAR, [{ w: 25, r: 8, rpe: 8, done: true }])],
    }
    const onSave = vi.fn()
    act(() => root.render(
      <TargetEditor
        S={S}
        block={activeBlock}
        initialTarget={{ id: 't1', exId: TBAR, targetW: 25, targetReps: 8, maxRpe: 9 }}
        today="2027-01-04"
        onSave={onSave}
        onCancel={vi.fn()}
      />
    ))

    expect(host.querySelector('input[aria-label="Total weight (kg)"]').value).toBe('25')
    // Clamped to 0 — never negative
    expect(host.querySelector('input[aria-label="Per side (kg)"]').value).toBe('0')
    // Mirrors Workout.jsx plateText(rowLoad('pairs', 25, 34, inv), { bar: false }) => "Bar only"
    expect(host.querySelector('[data-plate-line="true"]').textContent).toContain('Bar only')
    expect(host.querySelector('[data-stored-total="true"]').textContent).toContain('Stored total: 25 kg')

    // Editing total to 27.5 keeps per-side at 0 and saves 27.5 cleanly
    setInputValue(host.querySelector('input[aria-label="Total weight (kg)"]'), '27.5')
    expect(host.querySelector('input[aria-label="Per side (kg)"]').value).toBe('0')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ exId: TBAR, targetW: 27.5, targetReps: 8 }))
  })

  it('keeps Per side input empty when cleared (no auto-inserted 0) and syncs cleanly on type, total edit, and blur', () => {
    const S = {
      ...clone(DEF),
      exShownName: { [TBAR]: 'Panatta T Bar Row' },
      loadKind: { [TBAR]: { kind: 'pairs', _ts: 1 } },
      barWeights: { [TBAR]: 34 },
      workouts: [mkWorkout('w1', '2026-12-19', TBAR, [{ w: 84, r: 8, rpe: 8, done: true }])],
    }
    act(() => root.render(
      <TargetEditor
        S={S}
        block={activeBlock}
        initialTarget={{ id: 't1', exId: TBAR, targetW: 84, targetReps: 8, maxRpe: 9 }}
        today="2027-01-04"
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />
    ))

    const perSideInput = host.querySelector('input[aria-label="Per side (kg)"]')
    const totalInput = host.querySelector('input[aria-label="Total weight (kg)"]')
    expect(perSideInput.value).toBe('25')
    expect(totalInput.value).toBe('84')

    // Clearing Per side keeps it visually empty while Total weight drops to base 34 ("Bar only")
    setInputValue(perSideInput, '')
    expect(perSideInput.value).toBe('')
    expect(totalInput.value).toBe('34')
    expect(host.querySelector('[data-plate-line="true"]').textContent).toContain('Bar only')

    // Typing 35 shows "35" (never "035") and updates Total weight to 104
    setInputValue(perSideInput, '35')
    expect(perSideInput.value).toBe('35')
    expect(totalInput.value).toBe('104')

    // Editing Total weight directly clears the draft and updates Per side
    setInputValue(totalInput, '94')
    expect(perSideInput.value).toBe('30')

    // Clearing Per side then blurring syncs it back to "0" (matching base 34)
    setInputValue(perSideInput, '')
    expect(perSideInput.value).toBe('')
    act(() => { perSideInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    expect(perSideInput.value).toBe('0')
  })

  it('shows plates (not "Bar only") for migrated 1194 total load (set.w 84, bar 34 -> 25 per side)', () => {
    const S = {
      ...clone(DEF),
      exShownName: { [TBAR]: 'Panatta T Bar Row' },
      loadKind: { [TBAR]: { kind: 'pairs', _ts: 1 } },
      barWeights: { [TBAR]: 34 },
      workouts: [mkWorkout('w1', '2026-12-19', TBAR, [{ w: 84, r: 8, rpe: 8, done: true }])],
    }
    const onSave = vi.fn()
    act(() => root.render(
      <TargetEditor
        S={S}
        block={activeBlock}
        initialTarget={{ id: 't1', exId: TBAR, targetW: 84, targetReps: 8, maxRpe: 9 }}
        today="2027-01-04"
        onSave={onSave}
        onCancel={vi.fn()}
      />
    ))

    expect(host.querySelector('input[aria-label="Total weight (kg)"]').value).toBe('84')
    expect(host.querySelector('input[aria-label="Per side (kg)"]').value).toBe('25')
    const plateLine = host.querySelector('[data-plate-line="true"]').textContent
    expect(plateLine).toContain('25 per side')
    expect(plateLine).not.toContain('Bar only')
    expect(host.querySelector('[data-stored-total="true"]').textContent).toContain('Stored total: 84 kg')

    // Adding 1.25 per side (25 -> 26.25) raises total load by 2.5 (84 -> 86.5)
    setInputValue(host.querySelector('input[aria-label="Per side (kg)"]'), '26.25')
    expect(host.querySelector('input[aria-label="Total weight (kg)"]').value).toBe('86.5')
    expect(host.querySelector('[data-plate-line="true"]').textContent).toContain('25 + 1.25 per side')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ exId: TBAR, targetW: 86.5, targetReps: 8 }))
  })

  it('handles lb-pinned lift on a kg profile and weight x reps baseline override', () => {
    const S = {
      ...clone(DEF),
      unit: 'kg',
      exUnit: { [BENCH]: { unit: 'lb', _ts: 1 } },
      workouts: [],
    }
    const onSave = vi.fn()
    act(() => root.render(
      <TargetEditor
        S={S}
        block={activeBlock}
        initialTarget={{ id: 't1', exId: BENCH, targetW: storedWeight(S, BENCH, 225), targetReps: 5, maxRpe: 9 }}
        today="2027-01-04"
        onSave={onSave}
        onCancel={vi.fn()}
      />
    ))

    // Displays in pinned lb unit with 45 lb barbell -> 90 lb per side (45 + 45)
    expect(host.querySelector('input[aria-label="Total weight (lb)"]').value).toBe('225')
    expect(host.querySelector('input[aria-label="Per side (lb)"]').value).toBe('90')
    expect(host.querySelector('[data-plate-line="true"]').textContent).toContain('45 + 45 per side on a 45 lb bar')
    expect(host.querySelector('[data-stored-total="true"]').textContent).toContain('kg (225 lb)')

    // Enter weight x reps baseline override in lb (205 lb x 5 @ RPE 8.5)
    setInputValue(host.querySelector('input[aria-label="Baseline weight (lb)"]'), '205')
    setInputValue(host.querySelector('input[aria-label="Baseline reps"]'), '5')
    setInputValue(host.querySelector('input[aria-label="Baseline RPE"]'), '8.5')

    const expectedOvE1rm = estimate1RM(205, 5, 'weighted', 1.5)
    expect(host.querySelector('[data-override-e1rm="true"]').textContent).toContain(`${expectedOvE1rm} lb`)
    expect(host.querySelector('[data-baseline-preview="true"]').textContent).toContain('override')

    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      exId: BENCH,
      targetW: storedWeight(S, BENCH, 225),
      targetReps: 5,
      maxRpe: 9,
      baselineOverride: { w: storedWeight(S, BENCH, 205), r: 5, rpe: 8.5 },
    }))
  })

  it('shows per-target excluded unrated session count in BlocksSheet and live in TargetEditor', () => {
    const blockPlural = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 }],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        workouts: [
          mkWorkout('pre-u', '2026-12-20', BENCH, [{ w: 90, r: 5, done: true }]), // pre-block, ignored
          mkWorkout('r1', '2027-01-06', BENCH, [{ w: 95, r: 5, rpe: 8.5, done: true }]), // rated
          mkWorkout('u1', '2027-01-10', BENCH, [{ w: 95, r: 5, done: true }]), // unrated #1
          mkWorkout('u2', '2027-01-17', BENCH, [{ w: 97.5, r: 5, done: true }]), // unrated #2
        ],
        forkBlocks: [blockPlural],
      },
    })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-20" close={vi.fn()} />))
    const rowBadge = host.querySelector('[data-excluded-unrated="2"]')
    expect(rowBadge).toBeTruthy()
    expect(rowBadge.textContent).toBe('2 in-block sessions excluded (unrated top sets)')

    // Open target editor and confirm changing maxRpe 9 -> 10 clears the notice live
    const editBtn = [...host.querySelectorAll('button[aria-label^="Edit "]')].find(b => b.getAttribute('aria-label') !== 'Edit block')
    expect(editBtn).toBeTruthy()
    act(() => editBtn.click())
    expect(host.querySelector('[data-excluded-unrated="2"]').textContent).toBe('2 in-block sessions excluded (unrated top sets)')

    setInputValue(host.querySelector('input[aria-label="Max RPE"]'), '10')
    expect(host.querySelector('[data-excluded-unrated]')).toBeNull()

    // Singular phrasing with 1 excluded session (close target editor back to target list)
    act(() => {
      const cancelBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Cancel')
      cancelBtn.click()
      useStore.setState({
        S: {
          ...clone(DEF),
          workouts: [mkWorkout('u1', '2027-01-10', BENCH, [{ w: 95, r: 5, done: true }])],
          forkBlocks: [blockPlural],
        },
      })
    })
    const singleBadge = host.querySelector('[data-excluded-unrated="1"]')
    expect(singleBadge).toBeTruthy()
    expect(singleBadge.textContent).toBe('1 in-block session excluded (unrated top set)')
  })

  it('shows stall delta next to Stalled and data-only stall hint in BlocksSheet', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 130, targetReps: 5, maxRpe: 9 }],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        bodyweight: [
          { d: '2027-01-04', w: 81.4, t: 1 },
          { d: '2027-01-28', w: 80.2, t: 2 },
        ],
        workouts: [
          mkWorkout('pre', '2026-12-20', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
          mkWorkout('w1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
          mkWorkout('w2', '2027-01-11', BENCH, [{ w: 100.5, r: 5, rpe: 9, done: true }]),
          mkWorkout('w3', '2027-01-18', BENCH, [{ w: 101.1, r: 5, rpe: 9, done: true }]),
          mkWorkout('w4', '2027-01-28', BENCH, [{ w: 101.1, r: 5, rpe: 9, done: true }]),
        ],
        forkBlocks: [block],
      },
    })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-28" close={vi.fn()} />))
    expect(host.querySelector('[data-status="stalled"]').textContent).toBe('Stalled')
    expect(host.querySelector('[data-stall-delta="true"]').textContent).toBe('+1.1% over 4 sessions')
    const hint = host.querySelector('[data-stall-hint="true"]')
    expect(hint.textContent).toContain('Avg top-set RPE')
    expect(hint.textContent).toContain('81.4→80.2 kg')
  })

  it('memoizes evalBlock across UI draft edits', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 120, targetReps: 5, maxRpe: 9 }],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        workouts: [mkWorkout('w1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }])],
        forkBlocks: [block],
      },
    })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-28" close={vi.fn()} />))
    expect(evalBlock).toHaveBeenCalledTimes(1)

    const editBlockBtn = host.querySelector('button[aria-label="Edit block"]')
    expect(editBlockBtn).toBeTruthy()
    act(() => editBlockBtn.click())
    const nameInput = host.querySelector('input[aria-label="Block name"]')
    expect(nameInput).toBeTruthy()
    setInputValue(nameInput, 'Block 1 revised')
    expect(evalBlock).toHaveBeenCalledTimes(1)
  })

  it('renders no sparkline for 0 qualifying sessions (even with pre-block history) and does not crash', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 120, targetReps: 5, maxRpe: 9 }],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        workouts: [
          mkWorkout('pre', '2026-12-20', BENCH, [{ w: 100, r: 5, rpe: 8, done: true }]),
          mkWorkout('unrated', '2027-01-08', BENCH, [{ w: 105, r: 5, done: true }]),
        ],
        forkBlocks: [block],
      },
    })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-20" close={vi.fn()} />))
    expect(host.querySelector('[data-target-sparkline]')).toBeNull()
  })

  it('renders a single-dot sparkline for 1 qualifying session with finite coordinates', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 120, targetReps: 5, maxRpe: 9 }],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        workouts: [mkWorkout('w1', '2027-01-06', BENCH, [{ w: 100, r: 5, rpe: 8.5, done: true }])],
        forkBlocks: [block],
      },
    })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-20" close={vi.fn()} />))
    const svg = host.querySelector('[data-target-sparkline="true"][data-points="1"]')
    expect(svg).toBeTruthy()
    expect(svg.querySelector('polyline')).toBeNull()
    const dot = svg.querySelector('circle')
    expect(dot).toBeTruthy()
    expect(Number.isFinite(Number(dot.getAttribute('cx')))).toBe(true)
    expect(Number.isFinite(Number(dot.getAttribute('cy')))).toBe(true)
    expect(svg.innerHTML).not.toContain('NaN')
  })

  it('renders a polyline sparkline for multi-session upward and flat trends without NaN', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 120, targetReps: 5, maxRpe: 9 }],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        workouts: [
          mkWorkout('w1', '2027-01-04', BENCH, [{ w: 95, r: 5, rpe: 8.5, done: true }]),
          mkWorkout('w2', '2027-01-11', BENCH, [{ w: 97.5, r: 5, rpe: 9, done: true }]),
          mkWorkout('w3', '2027-01-18', BENCH, [{ w: 100, r: 5, rpe: 8.5, done: true }]),
          mkWorkout('w4', '2027-01-25', BENCH, [{ w: 102.5, r: 5, rpe: 9, done: true }]),
        ],
        forkBlocks: [block],
      },
    })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-28" close={vi.fn()} />))
    const svg = host.querySelector('[data-target-sparkline="true"][data-points="4"]')
    expect(svg).toBeTruthy()
    const line = svg.querySelector('polyline')
    expect(line).toBeTruthy()
    const pairs = line.getAttribute('points').trim().split(/\s+/)
    expect(pairs).toHaveLength(4)
    for (const pair of pairs) {
      const [x, y] = pair.split(',').map(Number)
      expect(Number.isFinite(x)).toBe(true)
      expect(Number.isFinite(y)).toBe(true)
    }
    expect(svg.querySelector('circle')).toBeTruthy()
    expect(svg.innerHTML).not.toContain('NaN')

    // Flat trend (all equal e1RM) centers cleanly with finite coordinates
    act(() => {
      useStore.setState({
        S: {
          ...clone(DEF),
          workouts: [
            mkWorkout('f1', '2027-01-04', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
            mkWorkout('f2', '2027-01-11', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
            mkWorkout('f3', '2027-01-18', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
          ],
          forkBlocks: [block],
        },
      })
    })
    const flatSvg = host.querySelector('[data-target-sparkline="true"][data-points="3"]')
    expect(flatSvg).toBeTruthy()
    expect(flatSvg.innerHTML).not.toContain('NaN')
    const flatYs = flatSvg.querySelector('polyline').getAttribute('points').trim().split(/\s+/).map(p => Number(p.split(',')[1]))
    expect(flatYs.every(y => y === flatYs[0] && Number.isFinite(y))).toBe(true)
  })

  it('jumps from a target row to Stats Exercise Progress for that exact exercise', () => {
    const close = vi.fn()
    const navSpy = vi.fn()
    setNav(navSpy)
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: SUPER_BENCH, targetW: 90, targetReps: 6, maxRpe: 9 }],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        workouts: [
          // Heavier lift that Stats opens on by default
          mkWorkout('wb', '2027-01-05', BENCH, [{ w: 140, r: 5, rpe: 9, done: true }]),
          // Lighter lift targeted in the block
          mkWorkout('ws', '2027-01-06', SUPER_BENCH, [{ w: 85, r: 6, rpe: 8.5, done: true }]),
        ],
        forkBlocks: [block],
      },
    })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-20" close={close} />))
    const btn = host.querySelector(`button[data-open-stats="${SUPER_BENCH}"]`)
    expect(btn).toBeTruthy()
    act(() => btn.click())

    expect(close).toHaveBeenCalledTimes(1)
    expect(navSpy).toHaveBeenCalledWith('/stats?section=lifts')
    expect(useStatsPick.getState().id).toBe(SUPER_BENCH)
    expect(useStatsPick.getState().metric).toBe('e1rm')

    act(() => root.render(
      <MemoryRouter initialEntries={['/stats?section=lifts']}>
        <Stats />
      </MemoryRouter>
    ))
    const exCard = [...host.querySelectorAll('.card')].find(c => c.querySelector('h2')?.textContent === 'Exercise progress')
    expect(exCard).toBeTruthy()
    const pickedText = [...exCard.querySelectorAll('button')]
      .find(b => b.querySelector('.lrow-t')?.textContent === 'Exercise')
      ?.querySelector('.lrow-v')?.textContent
    expect(pickedText).toContain(exerciseNameText(EXIDX[SUPER_BENCH]))
    expect(pickedText).not.toContain(exerciseNameText(EXIDX[BENCH]))
  })

  it('refuses duplicate (exId, gymId) targets in the same block while allowing distinct gyms and self-edits', () => {
    const gyms = [
      { id: 'g1', name: 'Big Gym' },
      { id: 'g2', name: 'Home Gym' },
    ]
    const S = { ...clone(DEF), equipProfiles: gyms, workouts: [] }
    const existingAll = { id: 't-all', exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 }
    const existingG1 = { id: 't-g1', exId: BENCH, gymId: 'g1', targetW: 105, targetReps: 5, maxRpe: 9 }

    // 1. Adding a second all-gyms target for the same exId is refused
    const onSave1 = vi.fn()
    useUI.getState().dismissToast()
    act(() => root.render(
      <TargetEditor
        key="add-1"
        S={S}
        block={{ ...activeBlock, targets: [existingAll] }}
        today="2027-01-04"
        onSave={onSave1}
        onCancel={vi.fn()}
      />
    ))
    act(() => host.querySelector('[data-pick-lift="true"]').click())
    act(() => pickerHandler({ id: BENCH }))
    setInputValue(host.querySelector('input[aria-label="Total weight (kg)"]'), '110')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSave1).not.toHaveBeenCalled()
    expect(useUI.getState().toastMsg).toBe('A target for this lift already exists in this block.')

    // 2. Switching to gym 'g1' when only all-gyms exists IS allowed
    setInputValue(host.querySelector('select[aria-label="Gym filter"]'), 'g1')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSave1).toHaveBeenCalledWith(expect.objectContaining({ exId: BENCH, gymId: 'g1', targetW: 110 }))

    // 3. Adding a second target with the same (exId, gymId: 'g1') is refused; 'g2' is allowed
    const onSave2 = vi.fn()
    useUI.getState().dismissToast()
    act(() => root.render(
      <TargetEditor
        key="add-2"
        S={S}
        block={{ ...activeBlock, targets: [existingAll, existingG1] }}
        today="2027-01-04"
        onSave={onSave2}
        onCancel={vi.fn()}
      />
    ))
    act(() => host.querySelector('[data-pick-lift="true"]').click())
    act(() => pickerHandler({ id: BENCH }))
    setInputValue(host.querySelector('input[aria-label="Total weight (kg)"]'), '115')
    setInputValue(host.querySelector('select[aria-label="Gym filter"]'), 'g1')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSave2).not.toHaveBeenCalled()
    expect(useUI.getState().toastMsg).toBe('A target for this lift already exists in this block.')

    setInputValue(host.querySelector('select[aria-label="Gym filter"]'), 'g2')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSave2).toHaveBeenCalledWith(expect.objectContaining({ exId: BENCH, gymId: 'g2', targetW: 115 }))

    // 4. Editing an existing target does NOT collide with itself, but colliding with another target IS refused
    const onSaveEdit = vi.fn()
    useUI.getState().dismissToast()
    act(() => root.render(
      <TargetEditor
        key="edit-g1"
        S={S}
        block={{ ...activeBlock, targets: [existingAll, existingG1] }}
        initialTarget={existingG1}
        today="2027-01-04"
        onSave={onSaveEdit}
        onCancel={vi.fn()}
      />
    ))
    setInputValue(host.querySelector('input[aria-label="Total weight (kg)"]'), '112.5')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSaveEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 't-g1', exId: BENCH, gymId: 'g1', targetW: 112.5 }))

    onSaveEdit.mockClear()
    useUI.getState().dismissToast()
    setInputValue(host.querySelector('select[aria-label="Gym filter"]'), '')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSaveEdit).not.toHaveBeenCalled()
    expect(useUI.getState().toastMsg).toBe('A target for this lift already exists in this block.')
  })

  it('shows · +N active on BlocksCard only when multiple blocks are active', () => {
    const b1 = { id: 'b1', name: 'Block 1', startDate: '2027-01-04', endDate: '2027-03-28', closedAt: null, note: '', targets: [] }
    const b2 = { id: 'b2', name: 'Block 2', startDate: '2027-02-01', endDate: '2027-04-30', closedAt: null, note: '', targets: [] }
    const b3 = { id: 'b3', name: 'Block 3', startDate: '2027-02-10', endDate: '2027-05-01', closedAt: null, note: '', targets: [] }
    const bClosed = { id: 'bc', name: 'Closed', startDate: '2027-01-04', endDate: '2027-03-28', closedAt: '2027-02-01', note: '', targets: [] }
    const bUp1 = { id: 'u1', name: 'Up 1', startDate: '2027-06-01', endDate: '2027-08-01', closedAt: null, note: '', targets: [] }
    const bUp2 = { id: 'u2', name: 'Up 2', startDate: '2027-06-15', endDate: '2027-08-15', closedAt: null, note: '', targets: [] }

    // 2 active -> · +1 active
    act(() => root.render(<BlocksCard S={{ ...clone(DEF), workouts: [], forkBlocks: [b1, b2, bClosed, bUp1] }} today="2027-02-15" />))
    expect(host.textContent).toContain('· +1 active')

    // 3 active -> · +2 active
    act(() => root.render(<BlocksCard S={{ ...clone(DEF), workouts: [], forkBlocks: [b1, b2, b3] }} today="2027-02-15" />))
    expect(host.textContent).toContain('· +2 active')

    // 1 active alongside closed + upcoming -> no +N active
    act(() => root.render(<BlocksCard S={{ ...clone(DEF), workouts: [], forkBlocks: [b1, bClosed, bUp1] }} today="2027-02-15" />))
    expect(host.textContent).not.toMatch(/\+\d+ active/)

    // 2 upcoming (0 active) -> no +N active
    act(() => root.render(<BlocksCard S={{ ...clone(DEF), workouts: [], forkBlocks: [bUp1, bUp2] }} today="2027-02-15" />))
    expect(host.textContent).not.toMatch(/\+\d+ active/)
  })

  it('shows a non-blocking overlap notice in block create/edit and ignores closed blocks', () => {
    const bOpen = { id: 'b-open', name: 'Spring Block', startDate: '2027-01-04', endDate: '2027-03-28', closedAt: null, note: '', targets: [] }
    const bClosed = { id: 'b-closed', name: 'Old Closed', startDate: '2027-01-04', endDate: '2027-03-28', closedAt: '2027-01-20', note: '', targets: [] }
    useStore.setState({ S: { ...clone(DEF), workouts: [], forkBlocks: [bOpen, bClosed] } })

    // Create mode overlapping bOpen (and ignoring bClosed)
    act(() => root.render(<BlocksSheet startNew today="2027-01-15" close={vi.fn()} />))
    setInputValue(host.querySelector('input[aria-label="Block name"]'), 'Overlap Draft')
    setInputValue(host.querySelector('input[aria-label="Start date"]'), '2027-02-01')
    setInputValue(host.querySelector('input[aria-label="End date"]'), '2027-04-15')
    const notice = host.querySelector('[data-block-overlap-notice="true"]')
    expect(notice).toBeTruthy()
    expect(notice.textContent).toContain('Spring Block')
    expect(notice.textContent).not.toContain('Old Closed')

    // Non-blocking: submitting still creates the block
    const submitBtn = [...host.querySelectorAll('button[type="submit"]')].find(b => b.textContent.includes('Create block'))
    act(() => submitBtn.click())
    expect(blocksOf(useStore.getState().S)).toHaveLength(3)

    // Edit mode: editing bOpen with non-overlapping dates does not warn about itself
    act(() => root.render(<BlocksSheet key="edit-self" blockId="b-open" today="2027-01-15" close={vi.fn()} />))
    act(() => host.querySelector('button[aria-label="Edit block"]').click())
    setInputValue(host.querySelector('input[aria-label="End date"]'), '2027-01-25')
    expect(host.querySelector('[data-block-overlap-notice]')).toBeNull()

    // Editing bOpen to overlap "Overlap Draft" warns and still saves
    setInputValue(host.querySelector('input[aria-label="End date"]'), '2027-03-01')
    const editNotice = host.querySelector('[data-block-overlap-notice="true"]')
    expect(editNotice).toBeTruthy()
    expect(editNotice.textContent).toContain('Overlap Draft')
    const saveBtn = [...host.querySelectorAll('button[type="submit"]')].find(b => b.textContent.includes('Save block'))
    act(() => saveBtn.click())
    expect(blocksOf(useStore.getState().S).find(b => b.id === 'b-open').endDate).toBe('2027-03-01')
  })

  it('displays gym name on BlocksSheet target rows for gym-specific targets only', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [
        { id: 't-all', exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 },
        { id: 't-g1', exId: BENCH, gymId: 'g1', targetW: 105, targetReps: 5, maxRpe: 9 },
      ],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        equipProfiles: [{ id: 'g1', name: 'Big Gym' }],
        workouts: [],
        forkBlocks: [block],
      },
    })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-15" close={vi.fn()} />))
    const gymBadges = host.querySelectorAll('[data-target-gym]')
    expect(gymBadges).toHaveLength(1)
    expect(gymBadges[0].getAttribute('data-target-gym')).toBe('g1')
    expect(gymBadges[0].textContent).toBe(' · Big Gym')
  })

  it('defaults BlocksSheet selection to activeOrUpcomingBlock, honoring explicit blockId and falling back to blocks[0]', () => {
    const ended = { id: 'b-ended', name: 'Ended Block', startDate: '2026-09-01', endDate: '2026-11-30', closedAt: null, note: '', targets: [] }
    const active = { id: 'b-active', name: 'Active Block', startDate: '2027-01-04', endDate: '2027-03-28', closedAt: null, note: '', targets: [] }
    useStore.setState({ S: { ...clone(DEF), workouts: [], forkBlocks: [ended, active] } })

    // No blockId -> selects active block
    act(() => root.render(<BlocksSheet key="def-active" today="2027-01-15" close={vi.fn()} />))
    expect(host.querySelector('.chip.on').textContent).toBe('Active Block')

    // Explicit blockId -> honors it
    act(() => root.render(<BlocksSheet key="def-explicit" blockId="b-ended" today="2027-01-15" close={vi.fn()} />))
    expect(host.querySelector('.chip.on').textContent).toBe('Ended Block')

    // No active or upcoming -> falls back to blocks[0]
    act(() => {
      useStore.setState({ S: { ...clone(DEF), workouts: [], forkBlocks: [ended] } })
      root.render(<BlocksSheet key="def-fallback" today="2027-01-15" close={vi.fn()} />)
    })
    expect(host.querySelector('.chip.on').textContent).toBe('Ended Block')
  })
})

describe('Blocks v1.2 UI: routineId, BW pace, sparkline refs, recap/rollover, unrated cue, CSS tokens', () => {
  it('supports routineId dropdown, (exId, gymId, routineId) uniqueness, and preserves deleted routine ID', () => {
    const routines = [
      { id: 'r-push', name: 'Push A', ex: [{ id: BENCH, sets: 3, reps: 5 }] },
      { id: 'r-upper', name: 'Upper B', ex: [{ id: BENCH, sets: 3, reps: 5 }] },
    ]
    const gyms = [{ id: 'g1', name: 'Big Gym' }]
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [
        { id: 't1', exId: BENCH, gymId: 'g1', routineId: 'r-push', targetW: 100, targetReps: 5, maxRpe: 9 },
      ],
    }
    const S = { ...clone(DEF), routines, equipProfiles: gyms, workouts: [] }

    // Same exId + gymId + different routineId IS allowed
    const onSave = vi.fn()
    useUI.getState().dismissToast()
    act(() => root.render(
      <TargetEditor key="r-add" S={S} block={block} today="2027-01-10" onSave={onSave} onCancel={vi.fn()} />
    ))
    act(() => host.querySelector('[data-pick-lift="true"]').click())
    act(() => pickerHandler({ id: BENCH }))
    setInputValue(host.querySelector('select[aria-label="Gym filter"]'), 'g1')
    setInputValue(host.querySelector('select[aria-label="Routine filter"]'), 'r-push')
    setInputValue(host.querySelector('input[aria-label="Total weight (kg)"]'), '105')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSave).not.toHaveBeenCalled()
    expect(useUI.getState().toastMsg).toBe('A target for this lift already exists in this block.')

    setInputValue(host.querySelector('select[aria-label="Routine filter"]'), 'r-upper')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      exId: BENCH,
      gymId: 'g1',
      routineId: 'r-upper',
      targetW: 105,
    }))

    // Editing a target whose routine was deleted preserves the deleted routineId option
    const onSaveDel = vi.fn()
    const deletedTarget = { id: 't-del', exId: BENCH, routineId: 'r-gone', targetW: 95, targetReps: 5, maxRpe: 9 }
    act(() => root.render(
      <TargetEditor key="r-del" S={S} block={{ ...block, targets: [deletedTarget] }} initialTarget={deletedTarget} today="2027-01-10" onSave={onSaveDel} onCancel={vi.fn()} />
    ))
    const rSelect = host.querySelector('select[aria-label="Routine filter"]')
    expect(rSelect.value).toBe('r-gone')
    expect([...rSelect.options].find(o => o.value === 'r-gone').textContent).toBe('Removed routine')
    act(() => host.querySelector('[data-save-target="true"]').click())
    expect(onSaveDel).toHaveBeenCalledWith(expect.objectContaining({ id: 't-del', routineId: 'r-gone' }))
  })

  it('renders routine tag, routine-aware today prioritization, quiet BW pace pill, and unrated cue on BlocksCard', () => {
    const today = '2027-01-25'
    const wd = new Date(`${today}T12:00:00`).getDay()
    const routines = [
      { id: 'r-today', name: 'Push Today', ex: [{ id: BENCH, sets: 3, reps: 5 }] },
      { id: 'r-other', name: 'Upper Other', ex: [{ id: BENCH, sets: 3, reps: 5 }] },
    ]
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      bwRateMin: 0.2,
      bwRateMax: 0.4,
      targets: [
        { id: 't-other', exId: BENCH, routineId: 'r-other', targetW: 100, targetReps: 5, maxRpe: 9 },
        { id: 't-today', exId: BENCH, routineId: 'r-today', targetW: 105, targetReps: 5, maxRpe: 9 },
      ],
    }
    const S = {
      ...clone(DEF),
      routines,
      week: { [wd]: ['r-today'] },
      dayPlan: {},
      bodyweight: [
        { d: '2027-01-04', w: 80.0, t: 1 },
        { d: '2027-01-10', w: 80.4, t: 2 },
        { d: '2027-01-18', w: 80.8, t: 3 },
        { d: '2027-01-24', w: 81.2, t: 4 },
      ],
      workouts: [
        mkWorkout('w-u', '2027-01-12', BENCH, [{ w: 100, r: 5, done: true }], { entry: { rid: 'r-today' } }),
      ],
      forkBlocks: [block],
    }
    act(() => root.render(<BlocksCard S={S} today={today} />))

    // t-today comes before t-other even though t-other is first in block.targets
    const rows = [...host.querySelectorAll('[data-block-target]')].map(el => el.getAttribute('data-block-target'))
    expect(rows).toEqual(['t-today', 't-other'])

    // Routine tags rendered
    expect(host.querySelector('[data-target-routine="r-today"]').textContent).toBe('Push Today')
    expect(host.querySelector('[data-target-routine="r-other"]').textContent).toBe('Upper Other')

    // BW pace pill shown (+0.4 kg/wk On pace)
    const pace = host.querySelector('[data-card-bw-pace="true"]')
    expect(pace).toBeTruthy()
    expect(pace.textContent).toContain('+0.4 kg/wk')
    expect(pace.textContent).toContain('On pace')

    // Quiet unrated cue on t-today only
    expect(host.querySelector('[data-block-target="t-today"] [data-card-unrated="1"]').textContent).toContain('1 unrated')
    expect(host.querySelector('[data-block-target="t-other"] [data-card-unrated]')).toBeNull()

    // Sparse weigh-ins (<3): shows raw delta with no status alarm
    act(() => root.render(
      <BlocksCard
        S={{ ...S, bodyweight: [{ d: '2027-01-04', w: 80.0, t: 1 }, { d: '2027-01-20', w: 80.5, t: 2 }] }}
        today={today}
      />
    ))
    const sparse = host.querySelector('[data-card-bw-pace="true"]')
    expect(sparse.textContent).toContain('+0.5 kg')
    expect(sparse.textContent).not.toContain('Below pace')
    expect(sparse.textContent).not.toContain('Above pace')
  })

  it('renders baseline/target dashed lines and hit highlight dot on TargetSparkline', () => {
    const block = {
      id: 'b1',
      ...BLOCK_1_DEFAULTS,
      targets: [{ id: 't1', exId: BENCH, targetW: 100, targetReps: 5, maxRpe: 9 }],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        workouts: [
          mkWorkout('pre', '2026-12-20', BENCH, [{ w: 90, r: 5, rpe: 9, done: true }]),
          mkWorkout('w1', '2027-01-06', BENCH, [{ w: 95, r: 5, rpe: 9, done: true }]),
          mkWorkout('w2', '2027-01-13', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }]),
        ],
        forkBlocks: [block],
      },
    })
    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-20" close={vi.fn()} />))
    const svg = host.querySelector('[data-target-sparkline="true"][data-points="2"]')
    expect(svg).toBeTruthy()
    expect(svg.querySelector('[data-sparkline-baseline="true"]')).toBeTruthy()
    expect(svg.querySelector('[data-sparkline-target="true"]')).toBeTruthy()
    expect(svg.querySelector('[data-sparkline-hit="true"]')).toBeTruthy()
  })

  it('validates BW pace min <= max in block form and supports recap + Start next block rollover', () => {
    const routines = [{ id: 'r-push', name: 'Push', ex: [{ id: BENCH, sets: 3, reps: 5, inc: 2.5 }] }]
    const gyms = [{ id: 'g1', name: 'Big Gym' }]
    const ended = {
      id: 'b1',
      name: 'Block 1',
      startDate: '2026-10-01',
      endDate: '2026-12-23',
      closedAt: '2026-12-23',
      note: '',
      bwRateMin: 0.2,
      bwRateMax: 0.4,
      targets: [
        { id: 't1', exId: BENCH, gymId: 'g1', routineId: 'r-push', targetW: 100, targetReps: 5, maxRpe: 9, baselineOverride: { w: 90, r: 5, rpe: 9 } },
      ],
    }
    useStore.setState({
      S: {
        ...clone(DEF),
        routines,
        equipProfiles: gyms,
        bodyweight: [
          { d: '2026-10-01', w: 80.0, t: 1 },
          { d: '2026-10-15', w: 80.6, t: 2 },
          { d: '2026-10-29', w: 81.2, t: 3 },
        ],
        workouts: [
          mkWorkout('w1', '2026-10-10', BENCH, [{ w: 100, r: 5, rpe: 9, done: true }], {
            entry: { rid: 'r-push' },
            workout: { gym: { id: 'g1', name: 'Big Gym' } },
          }),
        ],
        forkBlocks: [ended],
      },
    })

    act(() => root.render(<BlocksSheet blockId="b1" today="2027-01-05" close={vi.fn()} />))
    const recap = host.querySelector('[data-block-recap="true"]')
    expect(recap).toBeTruthy()
    expect(recap.textContent).toContain('Block recap')
    expect(recap.textContent).toContain('1/1 targets hit')
    expect(recap.textContent).toContain('1 sessions')
    expect(host.querySelector('[data-target-routine="r-push"]').textContent).toContain('Push')

    // Click Start next block -> opens editable rollover form with bumped weight 102.5
    act(() => host.querySelector('[data-rollover-block="true"]').click())
    expect(host.querySelector('input[aria-label="Block name"]').value).toBe('Block 2')
    const wInput = host.querySelector('[data-rollover-target="0025"] input[type="number"]')
    expect(wInput.value).toBe('102.5')

    // Inverted BW pace is rejected
    useUI.getState().dismissToast()
    setInputValue(host.querySelector('input[aria-label="Min (kg/wk)"]'), '0.8')
    setInputValue(host.querySelector('input[aria-label="Max (kg/wk)"]'), '0.2')
    act(() => host.querySelector('button[type="submit"]').click())
    expect(blocksOf(useStore.getState().S)).toHaveLength(1)
    expect(useUI.getState().toastMsg).toBe('Min BW pace must be less than or equal to max.')

    // Fix BW pace and customize rolled-over target weight to 105
    setInputValue(host.querySelector('input[aria-label="Min (kg/wk)"]'), '0.2')
    setInputValue(host.querySelector('input[aria-label="Max (kg/wk)"]'), '0.4')
    setInputValue(wInput, '105')
    act(() => host.querySelector('button[type="submit"]').click())

    const all = blocksOf(useStore.getState().S)
    expect(all).toHaveLength(2)
    const next = all[1]
    expect(next).toMatchObject({ name: 'Block 2', startDate: '2027-01-05', bwRateMin: 0.2, bwRateMax: 0.4 })
    expect(next.targets[0]).toMatchObject({
      exId: BENCH,
      gymId: 'g1',
      routineId: 'r-push',
      targetW: 105,
      targetReps: 5,
      maxRpe: 9,
      baselineOverride: null,
    })
  })

  it('uses only defined CSS variables in BlocksSheet.jsx and BlocksCard.jsx (no --line, --amber, --dim)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
    const defs = new Set([...css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map(m => m[1]))
    for (const rel of ['src/components/BlocksSheet.jsx', 'src/components/BlocksCard.jsx']) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8')
      const used = [...new Set([...src.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)].map(m => m[1]))]
      for (const bad of ['--line', '--amber', '--dim']) expect(used, `${rel} uses ${bad}`).not.toContain(bad)
      expect(used.filter(v => !defs.has(v)), `${rel} undefined vars`).toEqual([])
    }
  })
})
