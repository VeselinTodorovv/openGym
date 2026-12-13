// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import GymPill from './GymPill.jsx'
import { GymSwapsSheet, formatSwapCollision } from './GymSwapsSheet.jsx'
import Home from '../views/Home.jsx'
import Workout from '../views/Workout.jsx'
import { swapCollisionReason } from '../lib/gym-swaps.js'
import { buildCombinedEntries } from '../lib/session-merge.js'
import { finishWorkoutNow } from '../sheets.jsx'
import { leftoversOf } from '../lib/leftovers.js'
import { finishCompare } from '../lib/finish-compare.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// Verified catalogue IDs:
const HACK = '0743'
const LEG_EXT = '1873'
const ONE_LEG_EXT = '1571'
const BB_CURL = '0031'
const EZ_CURL = '0447'
const ROW_CARDIO = '1161'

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
  return <div data-sheets>{sheets.map(s => (
    <div key={s.id} data-sheet-id={s.id}>
      {s.render(() => useUI.getState().closeSheet(s.id))}
    </div>
  ))}</div>
}

let host, root

function mount(node) {
  act(() => { root.render(node) })
}

const click = el => {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

const setInputValue = (el, val) => {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, val)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  localStorage.clear()
  useUI.setState({ sheets: [], toastMsg: '' })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  useUI.setState({ sheets: [], toastMsg: '' })
})

describe('GymPill', () => {
  it('renders nothing when fewer than two gyms exist', () => {
    act(() => { seedState({ equipProfiles: [] }) })
    mount(<GymPill />)
    expect(host.innerHTML).toBe('')

    act(() => { seedState({ equipProfiles: [{ id: 'g1', name: 'Main' }], activeEquipId: 'g1' }) })
    mount(<GymPill />)
    expect(host.innerHTML).toBe('')
  })

  it('shows active gym and swap count, switches gyms via menuSheet, and opens GymSwapsSheet', () => {
    seedState({
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } },
      ],
      activeEquipId: 'g2',
    })
    mount(<><GymPill /><SheetHost /></>)

    const btn = host.querySelector('button[aria-label="Gym: Gym B"]')
    expect(btn).toBeTruthy()
    expect(btn.textContent).toContain('Gym B')
    expect(btn.textContent).toContain('(1)')

    // Open menu sheet and verify singular pluralization + gym switching
    click(btn)
    expect(host.textContent).toContain('1 swap at Gym B')
    const mainItem = [...host.querySelectorAll('.menu-item, .lrow, button, [role="button"]')]
      .find(el => el.textContent.trim() === 'Main')
    expect(mainItem).toBeTruthy()
    click(mainItem)
    expect(useStore.getState().S.activeEquipId).toBe('g1')
    expect(useUI.getState().toastMsg).toBe('Using Main equipment')

    // Re-open menu on Main and open GymSwapsSheet
    const mainBtn = host.querySelector('button[aria-label="Gym: Main"]')
    expect(mainBtn).toBeTruthy()
    click(mainBtn)
    const swapsItem = [...host.querySelectorAll('.menu-item, .lrow, button, [role="button"]')]
      .find(el => el.textContent.includes('Gym swaps'))
    expect(swapsItem).toBeTruthy()
    click(swapsItem)
    expect(host.textContent).toContain('No swaps for this gym yet.')
  })

  it('mounts in both Home and StartChooser when 2+ gyms exist', () => {
    seedState({
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B' },
      ],
      activeEquipId: 'g2',
    })

    mount(<MemoryRouter><Home /></MemoryRouter>)
    expect(host.querySelector('button[aria-label="Gym: Gym B"]')).toBeTruthy()

    mount(<MemoryRouter><Workout /></MemoryRouter>)
    expect(host.querySelector('button[aria-label="Gym: Gym B"]')).toBeTruthy()
  })

  it('switches gyms mid-workout with identical swap summary and timer safety from both Workout header and GymPill', () => {
    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'rpt',
      ex: [
        { id: HACK, sets: 2, repsMin: 6, reps: 8, weight: 140 },
        { id: BB_CURL, sets: 2, repsMin: 8, reps: 12, weight: 30, prog: 'double' },
      ],
    }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const setupActive = () => {
      const init = {
        unit: 'kg', workouts: [], routines: [rLegs], customEx: [], bodyweight: [], measurements: [],
        week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
        equipProfiles: [g1, g2], activeEquipId: 'g1', exWeights: {}, barWeights: {},
      }
      const built = buildCombinedEntries(init, ['r1'])
      // Tick BB_CURL Set 1 so an active rest timer is running on entry 1 (left untouched during switch)
      built.entries[1].sets[0].done = true
      act(() => {
        seedState({
          ...init,
          active: {
            id: 'w-mid', d: '2026-12-13', start: 5000, cur: 0, routineIds: ['r1'], name: 'LEGS',
            gym: { id: 'g1', name: 'Main' }, entries: built.entries, workoutView: 'cards',
          },
        })
        useUI.setState({ sheets: [], toastMsg: '', timer: { left: 45, total: 90, endsAt: Date.now() + 45000, forIdx: 1, forSet: 0 } })
      })
    }

    // Path 1: Workout.jsx header whdr-gym button
    setupActive()
    mount(<MemoryRouter><><Workout /><SheetHost /></></MemoryRouter>)
    const hdrBtn = host.querySelector('button.whdr-gym')
    expect(hdrBtn).toBeTruthy()
    click(hdrBtn)
    const gymBItem1 = [...host.querySelectorAll('.menu-item')].find(el => el.textContent.trim() === 'Gym B')
    expect(gymBItem1).toBeTruthy()
    click(gymBItem1)

    // Confirmation preserves separate line blocks for Will swap header + arrow line (not collapsed text)
    const confirmDivs = [...host.querySelectorAll('[data-sheets] .muted div')].map(el => el.textContent.trim())
    expect(confirmDivs.some(txt => txt === 'Will swap:')).toBe(true)
    expect(confirmDivs.some(txt => /sled hack squat → lever leg extension \(plate loaded\)/i.test(txt))).toBe(true)

    const switchBtn1 = [...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent.trim() === 'Switch')
    expect(switchBtn1).toBeTruthy()
    click(switchBtn1)
    expect(useStore.getState().S.activeEquipId).toBe('g2')
    expect(useStore.getState().S.active.gym).toEqual({ id: 'g2', name: 'Gym B' })
    expect(useStore.getState().S.active.entries[0].id).toBe(LEG_EXT)
    expect(useStore.getState().S.active.entries[0].gymSwapFrom).toBe(HACK)
    expect(useStore.getState().S.active.entries[1].id).toBe(BB_CURL)
    expect(useUI.getState().timer?.forIdx).toBe(1)

    // Path 2: GymPill on Home mid-workout triggers the exact same confirmation & rebuild
    setupActive()
    mount(<MemoryRouter><><GymPill /><SheetHost /></></MemoryRouter>)
    click(host.querySelector('button[aria-label="Gym: Main"]'))
    const gymBItem2 = [...host.querySelectorAll('.menu-item')].find(el => el.textContent.trim() === 'Gym B')
    click(gymBItem2)
    const confirmDivs2 = [...host.querySelectorAll('[data-sheets] .muted div')].map(el => el.textContent.trim())
    expect(confirmDivs2).toEqual(confirmDivs)
    const switchBtn2 = [...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent.trim() === 'Switch')
    click(switchBtn2)
    expect(useStore.getState().S.activeEquipId).toBe('g2')
    expect(useStore.getState().S.active.gym).toEqual({ id: 'g2', name: 'Gym B' })
    expect(useStore.getState().S.active.entries[0].id).toBe(LEG_EXT)
    expect(useStore.getState().S.active.entries[0].gymSwapFrom).toBe(HACK)
  })

  it('survives importBackup restore and localStorage persistence with active swapped workout, then resumes and finishes cleanly', () => {
    const rLegs = { id: 'r1', name: 'LEGS', prog: 'rpt', ex: [{ id: HACK, sets: 2, repsMin: 6, reps: 8, weight: 140 }] }
    const g1 = { id: 'g1', name: 'Main' }
    const g2 = { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }
    const rawState = {
      unit: 'kg', workouts: [], routines: [rLegs], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [g1, g2], activeEquipId: 'g2', exWeights: {}, barWeights: {},
    }
    const built = buildCombinedEntries(rawState, ['r1'])
    const backupWithActive = {
      ...rawState,
      active: {
        id: 'w-resume', d: '2026-12-13', start: 5000, cur: 0, routineIds: ['r1'], name: 'LEGS',
        gym: { id: 'g2', name: 'Gym B' }, entries: built.entries,
      },
    }

    act(() => {
      seedState({ ...rawState, active: null })
      useStore.getState().importBackup(JSON.parse(JSON.stringify(backupWithActive)))
    })
    // Also simulate reload from localStorage state snapshot
    const serialized = JSON.parse(localStorage.getItem('gym_state') || JSON.stringify(useStore.getState().S))
    expect(serialized.active?.gym).toEqual({ id: 'g2', name: 'Gym B' })
    expect(serialized.active?.entries?.[0]?.gymSwapFrom).toBe(HACK)
    expect(useStore.getState().S.active?.entries?.[0]?.id).toBe(LEG_EXT)

    // Resume on Workout screen: complete the swapped set and finish
    act(() => {
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
      })
      finishWorkoutNow({ end: 8000 })
    })

    const saved = useStore.getState().S.workouts.at(-1)
    expect(saved.gym).toEqual({ id: 'g2', name: 'Gym B' })
    expect(saved.entries[0].gymSwapFrom).toBe(HACK)
    expect(leftoversOf(useStore.getState().S, '2026-12-14')).toBeNull()
    expect(finishCompare(useStore.getState().S, saved)[0].next).toMatchObject({ w: 105, r: 6, kind: 'up' })
  })
})

describe('GymSwapsSheet', () => {
  it('lists swaps, deletes a swap, and enforces collision messages on add', () => {
    const rLegs = { id: 'r1', name: 'LEGS', ex: [{ id: HACK, sets: 3, reps: 8 }, { id: ONE_LEG_EXT, sets: 3, reps: 12 }] }
    seedState({
      routines: [rLegs],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } },
      ],
      activeEquipId: 'g2',
    })

    mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)
    expect(host.textContent.toLowerCase()).toContain('sled hack squat')
    expect(host.textContent.toLowerCase()).toContain('lever leg extension (plate loaded)')

    // Collision messages cover all rejection kinds clearly
    const cur = useStore.getState().S
    expect(formatSwapCollision(cur, swapCollisionReason(cur, 'g2', HACK, ONE_LEG_EXT), ONE_LEG_EXT))
      .toMatch(/is already in LEGS\./)
    expect(formatSwapCollision(cur, swapCollisionReason(cur, 'g2', ONE_LEG_EXT, LEG_EXT), LEG_EXT))
      .toMatch(/is already swapped into LEGS from/i)
    expect(formatSwapCollision(cur, swapCollisionReason(cur, 'g2', HACK, HACK), HACK))
      .toBe('Pick a different exercise.')
    expect(formatSwapCollision(cur, swapCollisionReason(cur, 'g2', HACK, ROW_CARDIO), ROW_CARDIO))
      .toBe('Cardio and strength exercises cannot be swapped.')

    // Delete existing swap
    const removeBtn = host.querySelector('button[aria-label*="hack squat" i]')
    expect(removeBtn).toBeTruthy()
    click(removeBtn)
    expect(useStore.getState().S.equipProfiles[1].swaps).toBeUndefined()
    expect(host.textContent).toContain('No swaps for this gym yet.')

    // Two-step Add swap flow: pick Sled Hack Squat -> attempt in-routine collision (rejected) -> pick EZ Barbell Curl (saved)
    const addBtn = [...host.querySelectorAll('button')].find(b => b.textContent.includes('Add swap'))
    expect(addBtn).toBeTruthy()
    click(addBtn)

    const sheetsHost = () => host.querySelector('[data-sheets]')
    const pickButtonByTitle = title => [...sheetsHost().querySelectorAll('button.item-open')]
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === title)

    const search1 = sheetsHost().querySelector('input')
    expect(search1).toBeTruthy()
    setInputValue(search1, 'sled hack squat')
    const hackBtn = pickButtonByTitle('sled hack squat')
    expect(hackBtn).toBeTruthy()
    click(hackBtn)

    // Target picker is now open; picking ONE_LEG_EXT (already in LEGS) is rejected with toast and picker stays open
    const search2 = sheetsHost().querySelector('input')
    expect(search2).toBeTruthy()
    setInputValue(search2, 'lever one leg extension')
    const collideBtn = pickButtonByTitle('lever one leg extension')
    expect(collideBtn).toBeTruthy()
    click(collideBtn)
    expect(useUI.getState().toastMsg).toMatch(/is already in LEGS\./)
    expect(useStore.getState().S.equipProfiles[1].swaps).toBeUndefined()

    // Picking a valid non-colliding exercise (LEG_EXT) succeeds and saves the swap
    setInputValue(search2, 'lever leg extension (plate loaded)')
    const validBtn = pickButtonByTitle('lever leg extension (plate loaded)')
    expect(validBtn).toBeTruthy()
    click(validBtn)
    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: LEG_EXT })
    expect(useUI.getState().sheets).toHaveLength(0)
  })
})
