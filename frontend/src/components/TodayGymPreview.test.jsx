// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { bindUI } from './ui.jsx'
import { todayISO } from '../lib/format.ts'
import { loadOfRoutine } from '../lib/muscles.ts'
import TodayGymPreview from './TodayGymPreview.jsx'
import Plan from '../views/Plan.jsx'

const lastMiniLoads = vi.hoisted(() => [])
vi.mock('./MiniBodyMap.jsx', () => ({
  default: ({ routines }) => {
    const exIds = (routines || []).flatMap(r => (r?.ex || []).map(x => x.id))
    const load = loadOfRoutine({ ex: (routines || []).flatMap(r => r?.ex || []) })
    lastMiniLoads.push({ exIds, load })
    return <span data-mock-minimap={exIds.join(',')} />
  },
}))

vi.mock('../sheets.jsx', () => ({
  starterPlanSheet: vi.fn(), dayAssignSheet: vi.fn(), menuSheet: vi.fn(), confirmSheet: vi.fn(),
  planHasRoutines: () => true, exportPlanFile: vi.fn(), printWholePlan: vi.fn(), importPlanFile: vi.fn(),
  bwSheet: vi.fn(), goalSheet: vi.fn(), dayOverrideSheet: vi.fn(), calendarSheet: vi.fn(),
  startFlow: vi.fn(), bwDeltaColor: () => '', weighInsSheet: vi.fn(), workoutDetailSheet: vi.fn(),
}))

const BENCH = '0025'      // chest
const LEG_EXT = '1873'    // quads
const HACK = '0743'       // quads
const BB_CURL = '0031'    // biceps
const EZ_CURL = '0447'    // biceps
const ROW = '0027'        // back
const SQUAT = '0043'      // legs
const OHP = '0091'        // shoulders

let host, root
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  lastMiniLoads.length = 0
  localStorage.removeItem('gym_plan_view')
  bindUI(useUI)
  useUI.setState({ sheets: [], toastMsg: '' })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mkGymState = (activeEquipId = 'g1') => {
  const wd = new Date(`${todayISO()}T12:00:00`).getDay()
  return {
    ...structuredClone(DEF),
    unit: 'kg',
    activeEquipId,
    equipProfiles: [
      { id: 'g1', name: 'Home Gym' },
      { id: 'g2', name: 'Commercial Gym', swaps: { [HACK]: LEG_EXT, [BENCH]: ROW } },
    ],
    exGym: {
      [BB_CURL]: { split: true, brands: {}, _ts: 1 },
    },
    workouts: [
      {
        id: 'w-g1', d: '2026-12-20', start: 1, end: 2, gym: { id: 'g1', name: 'Home Gym' },
        entries: [{ id: BB_CURL, target: { mode: 'reps', sets: 3, reps: 10 }, sets: [{ w: 30, r: 10, done: true }] }],
      },
      {
        id: 'w-g2', d: '2026-12-21', start: 3, end: 4, gym: { id: 'g2', name: 'Commercial Gym' },
        entries: [{ id: BB_CURL, target: { mode: 'reps', sets: 3, reps: 10 }, sets: [{ w: 42.5, r: 10, done: true }] }],
      },
    ],
    routines: [
      {
        id: 'r1',
        name: 'Upper',
        emoji: 'dumbbell',
        ex: [
          { id: BENCH, sets: 3, reps: 8, weight: 80, mode: 'reps' },
          { id: BB_CURL, sets: 3, reps: 10, weight: 20, mode: 'reps' },
        ],
      },
    ],
    week: { [wd]: ['r1'] },
    dayPlan: {},
  }
}

describe('TodayGymPreview', () => {
  it('shows active-gym swapped exercises, swap cue, gym-split weights, and resolved MiniBodyMap', () => {
    const sHome = mkGymState('g1')
    act(() => root.render(<TodayGymPreview S={sHome} routines={sHome.routines} />))
    expect(host.querySelector('[data-preview-swap-badge]')).toBeNull()
    expect(host.querySelector(`[data-preview-slot="${BENCH}"]`)).toBeTruthy()
    expect(host.querySelector(`[data-preview-slot="${BB_CURL}"]`).textContent).toContain('30 kg')
    expect(host.querySelector('[data-mock-minimap]').getAttribute('data-mock-minimap')).toBe(`${BENCH},${BB_CURL}`)

    const sComm = mkGymState('g2')
    act(() => root.render(<TodayGymPreview S={sComm} routines={sComm.routines} />))
    expect(host.querySelector('[data-preview-swap-badge="true"]').textContent).toContain('Swapped at Commercial Gym')
    expect(host.querySelector(`[data-preview-slot="${ROW}"][data-swapped-from="${BENCH}"]`)).toBeTruthy()
    expect(host.querySelector(`[data-preview-swap-from="${BENCH}"]`).textContent).toContain('In place of')
    expect(host.querySelector(`[data-preview-slot="${BB_CURL}"]`).textContent).toContain('42.5 kg')
    expect(host.querySelector('[data-mock-minimap]').getAttribute('data-mock-minimap')).toBe(`${ROW},${BB_CURL}`)
  })

  it('collapses preview rows past 5 and expands on toggle', () => {
    const S = mkGymState('g1')
    S.routines = [{
      id: 'r6',
      name: 'Big',
      ex: [
        { id: BENCH, sets: 3, reps: 8 },
        { id: ROW, sets: 3, reps: 8 },
        { id: SQUAT, sets: 3, reps: 8 },
        { id: OHP, sets: 3, reps: 8 },
        { id: BB_CURL, sets: 3, reps: 10 },
        { id: EZ_CURL, sets: 3, reps: 10 },
      ],
    }]
    act(() => root.render(<TodayGymPreview S={S} routines={S.routines} />))
    expect(host.querySelectorAll('[data-preview-slot]')).toHaveLength(5)
    const toggle = host.querySelector('[data-preview-toggle="true"]')
    expect(toggle.textContent).toBe('Show all 6')
    act(() => toggle.click())
    expect(host.querySelectorAll('[data-preview-slot]')).toHaveLength(6)
    expect(host.querySelector('[data-preview-toggle="true"]').textContent).toBe('Show fewer')
  })
})

describe('Plan read-only WYSIWYG vs Edit mode canonical', () => {
  it('renders GymPill and resolves MiniBodyMap in read-only views, hiding GymPill in Edit mode', () => {
    localStorage.setItem('gym_plan_view', 'routines')
    const S = mkGymState('g2')
    useStore.setState({ S, user: null })

    act(() => root.render(
      <MemoryRouter>
        <Plan />
      </MemoryRouter>
    ))
    // Read-only Routines view shows GymPill and resolved MiniBodyMap (BENCH swapped to ROW)
    expect(host.querySelector('button[aria-label="Gym: Commercial Gym"]')).toBeTruthy()
    expect(host.querySelector('[data-mock-minimap]').getAttribute('data-mock-minimap')).toBe(`${ROW},${BB_CURL}`)

    // Edit mode hides GymPill
    const editBtn = [...host.querySelectorAll('button.plan-textbtn')].find(b => b.textContent === 'Edit')
    act(() => editBtn.click())
    expect(host.querySelector('button[aria-label="Gym: Commercial Gym"]')).toBeNull()
  })
})
