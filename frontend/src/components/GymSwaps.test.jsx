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
