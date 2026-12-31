// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEF, useStore } from '../store/useStore.js'
import { syncGymInventory, switchGym } from '../lib/gym-inventory.ts'
import { withDumbbells } from '../lib/dumbbells.ts'
import { stampChange, highestStamp, mergeStates } from '../lib/sync-merge.ts'
import { useUI } from '../store/useUI.js'
import GymPill from './GymPill.jsx'
import { GymSwapsSheet, formatSwapCollision, routineSwapSources } from './GymSwapsSheet.jsx'
import { registerCustom } from '../lib/exercises.ts'
import Home from '../views/Home.jsx'
import Workout from '../views/Workout.jsx'
import { swapCollisionReason, resolveGymSlot, resolveRoutineSlots, reResolveWorkoutForGym } from '../lib/gym-swaps.js'
import { buildCombinedEntries } from '../lib/session-merge.js'
import { finishWorkoutNow, swapActiveWorkoutToBackup } from '../sheets.jsx'
import { leftoversOf } from '../lib/leftovers.js'
import { finishCompare } from '../lib/finish-compare.js'
import SaveGymSwapsSheet from './SaveGymSwapsSheet.jsx'
import { bindUI } from './ui.jsx'

bindUI(useUI)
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

describe('SaveGymSwapsSheet & finish-time manual swap persistence', () => {
  it('manuals swaps show no mid-workout prompt, default to No at finish, and Yes replaces swaps + updates finishCompare & leftovers', () => {
    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'rpt',
      ex: [
        { id: HACK, sets: 2, repsMin: 6, reps: 8, weight: 140, subs: [ONE_LEG_EXT] },
        { id: BB_CURL, sets: 2, repsMin: 8, reps: 12, weight: 30, prog: 'double', subs: [EZ_CURL] },
      ],
    }
    const mkState = () => {
      const base = {
        unit: 'kg', workouts: [], routines: [rLegs], customEx: [], bodyweight: [], measurements: [],
        week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
        equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }],
        activeEquipId: 'g2', exWeights: {}, barWeights: {},
      }
      const built = buildCombinedEntries(base, ['r1'])
      return {
        ...base,
        active: {
          id: 'w-manual', d: '2026-12-13', start: 5000, cur: 0, routineIds: ['r1'], name: 'LEGS',
          gym: { id: 'g2', name: 'Gym B' }, entries: built.entries,
        },
      }
    }

    // 1. Answer No -> Continue: leaves Gym B's existing swap (HACK->LEG_EXT) untouched, no gymSwapFrom stamped, next: null
    act(() => { seedState(mkState()) })
    mount(<SheetHost />)
    act(() => { swapActiveWorkoutToBackup(0, ONE_LEG_EXT) })
    // No mid-workout prompt opened for manual swap; entry cleared gymSwapFrom and stamped manualSwapFrom
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(useStore.getState().S.active.entries[0].id).toBe(ONE_LEG_EXT)
    expect(useStore.getState().S.active.entries[0].manualSwapFrom).toBe(HACK)
    expect('gymSwapFrom' in useStore.getState().S.active.entries[0]).toBe(false)
    // Mid-workout gym switch leaves manualSwapFrom entry untouched
    expect(reResolveWorkoutForGym(useStore.getState().S.active, useStore.getState().S, { id: 'g1', name: 'Main' }).swaps).toEqual([])

    // Complete sets and finish -> opens SaveGymSwapsSheet BEFORE FinishSummary, defaulting to No
    act(() => {
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
        s.active.entries[1].sets[0] = { w: 30, r: 10, done: true }
      })
      finishWorkoutNow({ end: 8000 })
    })
    expect(useUI.getState().sheets).toHaveLength(1)
    expect(host.textContent).toContain('Save swaps for Gym B?')
    expect(host.textContent).toMatch(/Replaces .*lever leg extension/i)
    const noBtn = [...host.querySelectorAll('.seg button')].find(b => b.textContent.trim() === 'No')
    expect(noBtn.getAttribute('aria-pressed')).toBe('true')

    const contNo = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Continue')
    click(contNo)
    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: LEG_EXT })
    const savedNo = useStore.getState().S.workouts.at(-1)
    expect('gymSwapFrom' in savedNo.entries[0]).toBe(false)
    expect(finishCompare(useStore.getState().S, savedNo)[0].next).toBeNull()
    expect(host.textContent).toContain('Workout complete!')

    // 2. Answer Yes -> Continue: replaces existing swap HACK->LEG_EXT with HACK->ONE_LEG_EXT, stamps gymSwapFrom, updates FinishSummary Next time & clears leftover
    act(() => {
      useUI.setState({ sheets: [], toastMsg: '' })
      seedState(mkState())
    })
    mount(<SheetHost />)
    act(() => {
      swapActiveWorkoutToBackup(0, ONE_LEG_EXT)
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 100, r: 8, rpe: 8, done: true }
        s.active.entries[1].sets[0] = { w: 30, r: 10, done: true }
      })
      finishWorkoutNow({ end: 8000 })
    })
    const yesBtn = [...host.querySelectorAll('.seg button')].find(b => b.textContent.trim() === 'Yes')
    expect(yesBtn).toBeTruthy()
    click(yesBtn)
    expect(yesBtn.getAttribute('aria-pressed')).toBe('true')
    click([...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Continue'))

    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: ONE_LEG_EXT })
    const savedYes = useStore.getState().S.workouts.at(-1)
    expect(savedYes.entries[0].gymSwapFrom).toBe(HACK)
    expect(leftoversOf(useStore.getState().S, '2026-12-14')).toBeNull()
    expect(finishCompare(useStore.getState().S, savedYes)[0].next).toMatchObject({ w: 105, r: 6, kind: 'up' })
    expect(host.textContent).toContain('Workout complete!')
    expect(host.textContent).toContain('Next time:')
    expect(host.textContent).toContain('105')
  })

  it('rejects toggling two colliding manual swaps to Yes in SaveGymSwapsSheet', () => {
    const r = {
      id: 'r1', name: 'MIX',
      ex: [{ id: HACK, sets: 2, reps: 8 }, { id: BB_CURL, sets: 2, reps: 10 }],
    }
    act(() => {
      seedState({
        routines: [r],
        equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }],
        activeEquipId: 'g2',
      })
    })
    const candidates = [
      { fromId: HACK, toId: EZ_CURL, gymId: 'g2', gymName: 'Gym B', previousToId: null },
      { fromId: BB_CURL, toId: EZ_CURL, gymId: 'g2', gymName: 'Gym B', previousToId: null },
    ]
    mount(<SaveGymSwapsSheet candidates={candidates} workoutId="w-x" onContinue={() => {}} close={() => {}} />)

    const yesButtons = [...host.querySelectorAll('.seg button')].filter(b => b.textContent.trim() === 'Yes')
    expect(yesButtons).toHaveLength(2)
    click(yesButtons[0])
    expect(yesButtons[0].getAttribute('aria-pressed')).toBe('true')

    // Second toggle targets same EZ_CURL in shared routine MIX -> toast collision & stays No
    click(yesButtons[1])
    expect(useUI.getState().toastMsg).toMatch(/is already swapped into MIX/i)
    expect(yesButtons[1].getAttribute('aria-pressed')).toBe('false')
  })

  it('shows no finish-time swap prompt when only a single gym profile exists', () => {
    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'rpt',
      ex: [{ id: HACK, sets: 2, repsMin: 6, reps: 8, weight: 140, subs: [ONE_LEG_EXT] }],
    }
    act(() => {
      seedState({
        routines: [rLegs],
        equipProfiles: [{ id: 'g1', name: 'Main' }],
        activeEquipId: 'g1',
      })
      const built = buildCombinedEntries(useStore.getState().S, ['r1'])
      useStore.getState().update(s => {
        s.active = {
          id: 'w-single-gym', d: '2026-12-13', start: 5000, cur: 0, routineIds: ['r1'], name: 'LEGS',
          gym: { id: 'g1', name: 'Main' }, entries: built.entries,
        }
      })
    })
    mount(<SheetHost />)
    act(() => {
      swapActiveWorkoutToBackup(0, ONE_LEG_EXT)
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 80, r: 8, rpe: 8, done: true }
      })
      finishWorkoutNow({ end: 8000 })
    })

    expect(useUI.getState().sheets).toHaveLength(1)
    expect(host.textContent).not.toContain('Save swaps for')
    expect(host.textContent).toContain('Workout complete!')
  })

  it('leaves no swap candidate when a manual swap is undone by swapping back', () => {
    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'rpt',
      ex: [{ id: HACK, sets: 2, repsMin: 6, reps: 8, weight: 140, subs: [ONE_LEG_EXT] }],
    }
    const startWithGyms = equipProfiles => {
      seedState({
        routines: [rLegs],
        equipProfiles,
        activeEquipId: 'g2',
      })
      const built = buildCombinedEntries(useStore.getState().S, ['r1'])
      useStore.getState().update(s => {
        s.active = {
          id: 'w-swap-undo', d: '2026-12-13', start: 5000, cur: 0, routineIds: ['r1'], name: 'LEGS',
          gym: { id: 'g2', name: 'Gym B' }, entries: built.entries,
        }
      })
    }

    // Case 1: unswapped slot swapped A -> B then swapped back B -> A
    act(() => { startWithGyms([{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }]) })
    mount(<SheetHost />)
    act(() => { swapActiveWorkoutToBackup(0, ONE_LEG_EXT) })
    expect(useStore.getState().S.active.entries[0].id).toBe(ONE_LEG_EXT)
    expect(useStore.getState().S.active.entries[0].manualSwapFrom).toBe(HACK)

    act(() => { swapActiveWorkoutToBackup(0, HACK) })
    const backEntry = useStore.getState().S.active.entries[0]
    expect(backEntry.id).toBe(HACK)
    expect('manualSwapFrom' in backEntry).toBe(false)

    act(() => {
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 140, r: 8, rpe: 8, done: true }
      })
      finishWorkoutNow({ end: 8000 })
    })
    expect(host.textContent).not.toContain('Save swaps for')
    expect(host.textContent).toContain('Workout complete!')

    // Case 2: gym-swapped slot HACK -> LEG_EXT manually swapped -> ONE_LEG_EXT then back -> LEG_EXT
    act(() => {
      useUI.setState({ sheets: [], toastMsg: '' })
      startWithGyms([{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }])
    })
    act(() => { swapActiveWorkoutToBackup(0, ONE_LEG_EXT) })
    const midEntry = useStore.getState().S.active.entries[0]
    expect(midEntry.id).toBe(ONE_LEG_EXT)
    expect(midEntry.manualSwapFrom).toBe(HACK)
    expect('gymSwapFrom' in midEntry).toBe(false)

    act(() => { swapActiveWorkoutToBackup(0, LEG_EXT) })
    const restoredEntry = useStore.getState().S.active.entries[0]
    expect(restoredEntry.id).toBe(LEG_EXT)
    expect(restoredEntry.gymSwapFrom).toBe(HACK)
    expect('manualSwapFrom' in restoredEntry).toBe(false)

    act(() => {
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 60, r: 8, rpe: 8, done: true }
      })
      finishWorkoutNow({ end: 8000 })
    })
    expect(host.textContent).not.toContain('Save swaps for')
    expect(host.textContent).toContain('Workout complete!')
    expect(host.textContent).toContain('Next time:')
    const savedRestored = useStore.getState().S.workouts.at(-1)
    expect(savedRestored.entries[0].gymSwapFrom).toBe(HACK)
    expect('manualSwapFrom' in savedRestored.entries[0]).toBe(false)
    expect(leftoversOf(useStore.getState().S, '2026-12-14')).toBeNull()
    // After v1.4.7 (QA 1.4.7): more reps at the same weight when the rule moved up reports kind: 'up'
    expect(finishCompare(useStore.getState().S, savedRestored)[0].next).toMatchObject({ w: 60, r: 9, sets: 2, kind: 'up' })
  })

  it('logged manual swap with Yes on SaveGymSwapsSheet (2+ gyms) shows no Add offer in Different from', () => {
    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 140, subs: [ONE_LEG_EXT] },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const base = {
      unit: 'kg', workouts: [], routines: [rLegs], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }],
      activeEquipId: 'g2', exWeights: {}, barWeights: {},
    }
    const built = buildCombinedEntries(base, ['r1'])
    built.entries[0].sets[0] = { w: 140, r: 8, done: true }
    act(() => {
      seedState({
        ...base,
        active: {
          id: 'w-logged-yes', d: '2026-12-25', start: Date.now() - 60000, cur: 0,
          routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
          gym: { id: 'g2', name: 'Gym B' }, entries: built.entries,
        },
      })
    })
    mount(<SheetHost />)
    act(() => { swapActiveWorkoutToBackup(0, ONE_LEG_EXT) })
    const confirmBtn = [...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue')
    expect(confirmBtn).toBeTruthy()
    click(confirmBtn)

    const entriesAfterSwap = useStore.getState().S.active.entries
    expect(entriesAfterSwap.map(e => e.id)).toEqual([HACK, ONE_LEG_EXT, BB_CURL])
    expect(entriesAfterSwap[1].manualSwapFrom).toBe(HACK)
    expect(entriesAfterSwap[1].swapFrom).toBeUndefined()

    act(() => {
      useStore.getState().update(s => {
        s.active.entries[1].sets[0] = { w: 60, r: 8, done: true }
        s.active.entries[2].sets[0] = { w: 30, r: 10, done: true }
        s.active.entries[2].sets[1] = { w: 30, r: 10, done: true }
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).toContain('Save swaps for Gym B?')
    click([...host.querySelectorAll('[data-sheets] .seg button')].find(b => b.textContent?.trim() === 'Yes'))
    click([...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue'))

    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: ONE_LEG_EXT })
    expect(host.textContent).toContain('Workout complete!')
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeNull()
  })

  it('logged manual swap with No on SaveGymSwapsSheet (2+ gyms) shows no Different from offer', () => {
    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 140, subs: [ONE_LEG_EXT] },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const base = {
      unit: 'kg', workouts: [], routines: [rLegs], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }],
      activeEquipId: 'g2', exWeights: {}, barWeights: {},
    }
    const built = buildCombinedEntries(base, ['r1'])
    built.entries[0].sets[0] = { w: 140, r: 8, done: true }
    act(() => {
      seedState({
        ...base,
        active: {
          id: 'w-logged-no', d: '2026-12-25', start: Date.now() - 60000, cur: 0,
          routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
          gym: { id: 'g2', name: 'Gym B' }, entries: built.entries,
        },
      })
    })
    mount(<SheetHost />)
    act(() => { swapActiveWorkoutToBackup(0, ONE_LEG_EXT) })
    click([...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue'))

    act(() => {
      useStore.getState().update(s => {
        s.active.entries[1].sets[0] = { w: 60, r: 8, done: true }
        s.active.entries[2].sets[0] = { w: 30, r: 10, done: true }
        s.active.entries[2].sets[1] = { w: 30, r: 10, done: true }
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).toContain('Save swaps for Gym B?')
    click([...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue'))

    expect(useStore.getState().S.equipProfiles[1].swaps).toBeUndefined()
    expect(host.textContent).toContain('Workout complete!')
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeNull()
  })

  it('unlogged manual swap with No on SaveGymSwapsSheet (2+ gyms) suppresses swap offer while keeping unrelated drift', () => {
    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 140, subs: [ONE_LEG_EXT] },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const mk = extraSet => {
      const base = {
        unit: 'kg', workouts: [], routines: [rLegs], customEx: [], bodyweight: [], measurements: [],
        week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
        equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }],
        activeEquipId: 'g2', exWeights: {}, barWeights: {},
      }
      const built = buildCombinedEntries(base, ['r1'])
      if (extraSet) built.entries[1].sets.push({ w: 30, r: 10, done: false })
      return {
        ...base,
        active: {
          id: extraSet ? 'w-unlogged-drift' : 'w-unlogged-clean',
          d: '2026-12-25', start: Date.now() - 60000, cur: 0,
          routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
          gym: { id: 'g2', name: 'Gym B' }, entries: built.entries,
        },
      }
    }

    // With unrelated extra set on BB_CURL: only sets:1 is offered, never swap:0
    act(() => { seedState(mk(true)) })
    mount(<SheetHost />)
    act(() => {
      swapActiveWorkoutToBackup(0, ONE_LEG_EXT)
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 60, r: 8, done: true }
        s.active.entries[1].sets.forEach(r => { r.w = 30; r.r = 10; r.done = true })
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).toContain('Save swaps for Gym B?')
    click([...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue'))
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeTruthy()
    expect(host.querySelector('[data-sheets] [data-change="sets:1"]')).toBeTruthy()
    expect(host.querySelector('[data-sheets] [data-change="swap:0"]')).toBeNull()

    // Without extra set: no Different from offer at all
    act(() => {
      useUI.setState({ sheets: [], toastMsg: '' })
      seedState(mk(false))
      swapActiveWorkoutToBackup(0, ONE_LEG_EXT)
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 60, r: 8, done: true }
        s.active.entries[1].sets.forEach(r => { r.w = 30; r.r = 10; r.done = true })
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).toContain('Save swaps for Gym B?')
    click([...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue'))
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeNull()
  })

  it('single gym preserves upstream #1705 swap and add offers on manual swaps', () => {
    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 140, subs: [ONE_LEG_EXT] },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const mk = () => {
      const base = {
        unit: 'kg', workouts: [], routines: [rLegs], customEx: [], bodyweight: [], measurements: [],
        week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
        equipProfiles: [{ id: 'g1', name: 'Main' }],
        activeEquipId: 'g1', exWeights: {}, barWeights: {},
      }
      const built = buildCombinedEntries(base, ['r1'])
      return {
        ...base,
        active: {
          id: 'w-single', d: '2026-12-25', start: Date.now() - 60000, cur: 0,
          routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
          gym: { id: 'g1', name: 'Main' }, entries: built.entries,
        },
      }
    }

    // Unlogged swap -> swap:0 offered
    act(() => { seedState(mk()) })
    mount(<SheetHost />)
    act(() => {
      swapActiveWorkoutToBackup(0, ONE_LEG_EXT)
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 60, r: 8, done: true }
        s.active.entries[1].sets.forEach(r => { r.w = 30; r.r = 10; r.done = true })
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).not.toContain('Save swaps for')
    expect(host.querySelector('[data-sheets] [data-change="swap:0"]')).toBeTruthy()

    // Logged swap -> add:1571 offered
    act(() => {
      useUI.setState({ sheets: [], toastMsg: '' })
      seedState(mk())
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 140, r: 8, done: true }
      })
      swapActiveWorkoutToBackup(0, ONE_LEG_EXT)
    })
    click([...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue'))
    act(() => {
      useStore.getState().update(s => {
        s.active.entries[1].sets[0] = { w: 60, r: 8, done: true }
        s.active.entries[2].sets.forEach(r => { r.w = 30; r.r = 10; r.done = true })
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).not.toContain('Save swaps for')
    expect(host.querySelector('[data-sheets] [data-change="add:1571"]')).toBeTruthy()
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

  it('edits an existing swap row in-place without deleting or touching other swaps, and keeps delete separate', () => {
    const rLegs = { id: 'r1', name: 'LEGS', ex: [{ id: HACK, sets: 3, reps: 8 }, { id: ONE_LEG_EXT, sets: 3, reps: 12 }] }
    seedState({
      routines: [rLegs],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL } },
      ],
      activeEquipId: 'g2',
    })

    mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)
    const sheetsHost = () => host.querySelector('[data-sheets]')
    const swapRowBtn = title => [...host.querySelectorAll('button.item-open')]
      .filter(el => !el.closest('[data-sheets]'))
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === title)
    const pickButtonByTitle = title => [...sheetsHost().querySelectorAll('button.item-open')]
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === title)

    // Tap existing swap row -> opens "Replace with" picker -> pick EZ_CURL -> updates in place
    const hackRow = swapRowBtn('sled hack squat')
    expect(hackRow).toBeTruthy()
    click(hackRow)
    expect(sheetsHost().textContent).toContain('Replace with')

    const search = sheetsHost().querySelector('input')
    expect(search).toBeTruthy()
    setInputValue(search, 'ez barbell curl')
    const ezBtn = pickButtonByTitle('ez barbell curl')
    expect(ezBtn).toBeTruthy()
    click(ezBtn)

    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: EZ_CURL, [BB_CURL]: EZ_CURL })
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(swapRowBtn('sled hack squat').querySelector('.ss')?.textContent?.toLowerCase()).toContain('ez barbell curl')

    // Delete button removes only that swap and does NOT open a sheet
    const removeBtn = host.querySelector('button[aria-label*="hack squat" i]')
    expect(removeBtn).toBeTruthy()
    click(removeBtn)
    expect(useUI.getState().sheets).toHaveLength(0)
    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [BB_CURL]: EZ_CURL })
  })

  it('closes cleanly on no-op edit when picking the same replacement', () => {
    const rLegs = { id: 'r1', name: 'LEGS', ex: [{ id: HACK, sets: 3, reps: 8 }] }
    seedState({
      routines: [rLegs],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } },
      ],
      activeEquipId: 'g2',
    })

    mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)
    const sheetsHost = () => host.querySelector('[data-sheets]')
    const hackRow = [...host.querySelectorAll('button.item-open')]
      .filter(el => !el.closest('[data-sheets]'))
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === 'sled hack squat')
    expect(hackRow).toBeTruthy()
    click(hackRow)

    const search = sheetsHost().querySelector('input')
    setInputValue(search, 'lever leg extension (plate loaded)')
    const sameTarget = [...sheetsHost().querySelectorAll('button.item-open')]
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === 'lever leg extension (plate loaded)')
    expect(sameTarget).toBeTruthy()
    click(sameTarget)

    expect(useUI.getState().sheets).toHaveLength(0)
    expect(useUI.getState().toastMsg).toBe('')
    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: LEG_EXT })
  })

  it('enforces collision guards (in-routine, swap-collision, mode, same) when editing an existing swap', () => {
    // BB_CURL is kept unvacated in LEGS because ONE_LEG_EXT -> EZ_CURL vacates ONE_LEG_EXT.
    const rLegs = {
      id: 'r1', name: 'LEGS',
      ex: [{ id: HACK, sets: 3, reps: 8 }, { id: ONE_LEG_EXT, sets: 3, reps: 12 }, { id: BB_CURL, sets: 3, reps: 10 }],
    }
    seedState({
      routines: [rLegs],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [ONE_LEG_EXT]: EZ_CURL } },
      ],
      activeEquipId: 'g2',
    })

    mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)
    const sheetsHost = () => host.querySelector('[data-sheets]')
    const hackRow = [...host.querySelectorAll('button.item-open')]
      .filter(el => !el.closest('[data-sheets]'))
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === 'sled hack squat')
    expect(hackRow).toBeTruthy()
    click(hackRow)

    const pickButtonByTitle = title => [...sheetsHost().querySelectorAll('button.item-open')]
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === title)
    const search = sheetsHost().querySelector('input')

    // same: source exercise excluded from "Replace with", guard still reports 'same'
    setInputValue(search, 'sled hack squat')
    expect(pickButtonByTitle('sled hack squat')).toBeUndefined()
    expect(swapCollisionReason(useStore.getState().S, 'g2', HACK, HACK)).toEqual({ kind: 'same' })

    // in-routine: BB_CURL is unvacated in LEGS
    setInputValue(search, 'barbell curl')
    click(pickButtonByTitle('barbell curl'))
    expect(useUI.getState().toastMsg).toMatch(/is already in LEGS\./)
    expect(useUI.getState().sheets).toHaveLength(1)
    expect(useStore.getState().S.equipProfiles[1].swaps[HACK]).toBe(LEG_EXT)

    // swap-collision: EZ_CURL is already targeted by ONE_LEG_EXT in LEGS
    setInputValue(search, 'ez barbell curl')
    click(pickButtonByTitle('ez barbell curl'))
    expect(useUI.getState().toastMsg).toMatch(/is already swapped into LEGS from/i)
    expect(useUI.getState().sheets).toHaveLength(1)
    expect(useStore.getState().S.equipProfiles[1].swaps[HACK]).toBe(LEG_EXT)

    // mode: cardio cannot replace strength
    setInputValue(search, 'rowing (with rowing machine)')
    click(pickButtonByTitle('rowing (with rowing machine)'))
    expect(useUI.getState().toastMsg).toBe('Cardio and strength exercises cannot be swapped.')
    expect(useUI.getState().sheets).toHaveLength(1)
    expect(useStore.getState().S.equipProfiles[1].swaps[HACK]).toBe(LEG_EXT)
  })

  it('keeps swap edits one-hop and never creates or mutates chained entries (Option A)', () => {
    const rLegs = { id: 'r1', name: 'LEGS', ex: [{ id: HACK, sets: 3, reps: 8 }] }
    seedState({
      routines: [rLegs],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } },
      ],
      activeEquipId: 'g2',
    })

    mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)
    const sheetsHost = () => host.querySelector('[data-sheets]')
    const swapRowBtn = title => [...host.querySelectorAll('button.item-open')]
      .filter(el => !el.closest('[data-sheets]'))
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === title)
    const pickButtonByTitle = title => [...sheetsHost().querySelectorAll('button.item-open')]
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === title)

    // Editing HACK -> LEG_EXT to EZ_CURL rewrites HACK only (never creates LEG_EXT -> EZ_CURL)
    click(swapRowBtn('sled hack squat'))
    setInputValue(sheetsHost().querySelector('input'), 'ez barbell curl')
    click(pickButtonByTitle('ez barbell curl'))
    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: EZ_CURL })
    expect(Object.keys(useStore.getState().S.equipProfiles[1].swaps)).toEqual([HACK])

    // When a pre-existing two-hop map { HACK: LEG_EXT, LEG_EXT: EZ_CURL } exists, resolution stays one-hop
    // and editing HACK -> LEG_EXT to BB_CURL leaves LEG_EXT -> EZ_CURL untouched
    act(() => {
      seedState({
        routines: [rLegs],
        equipProfiles: [
          { id: 'g1', name: 'Main' },
          { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: EZ_CURL } },
        ],
        activeEquipId: 'g2',
      })
    })
    const stBefore = useStore.getState().S
    expect(resolveGymSlot(rLegs.ex[0], stBefore.equipProfiles[1], stBefore, rLegs).cfg.id).toBe(LEG_EXT)
    expect(resolveRoutineSlots(stBefore, rLegs)[0].cfg.id).toBe(LEG_EXT)

    click(swapRowBtn('sled hack squat'))
    setInputValue(sheetsHost().querySelector('input'), 'barbell curl')
    click(pickButtonByTitle('barbell curl'))
    const stAfter = useStore.getState().S
    expect(stAfter.equipProfiles[1].swaps).toEqual({ [HACK]: BB_CURL, [LEG_EXT]: EZ_CURL })
    expect(resolveGymSlot(rLegs.ex[0], stAfter.equipProfiles[1], stAfter, rLegs).cfg.id).toBe(BB_CURL)
  })

  it('lists unswapped routine exercises first in Exercise to replace, independent of gym equipment, and shows rest on search', () => {
    const cust = { id: 'cust-1', n: 'Cable Face Pull Custom', bp: 'shoulders', tg: 'delts', eq: 'cable', custom: true, sm: [], st: [] }
    registerCustom([cust])
    try {
      const r1 = { id: 'r1', name: 'R1', ex: [{ id: HACK, sets: 3, reps: 8 }, { id: ONE_LEG_EXT, sets: 3, reps: 12 }, { id: cust.id, sets: 3, reps: 15 }] }
      const r2 = { id: 'r2', name: 'R2', ex: [{ id: ONE_LEG_EXT, sets: 3, reps: 12 }, { id: BB_CURL, sets: 3, reps: 10 }] }
      seedState({
        routines: [r1, r2],
        customEx: [cust],
        equipFilterOn: true,
        equipProfiles: [
          { id: 'g1', name: 'Main', swaps: { [BB_CURL]: EZ_CURL } },
          { id: 'g2', name: 'Gym B', equipment: ['body weight'], swaps: { [HACK]: LEG_EXT } },
        ],
        activeEquipId: 'g2',
      })

      mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)
      const addBtn = [...host.querySelectorAll('button')].find(b => b.textContent.includes('Add swap'))
      click(addBtn)

      const sheetsHost = () => host.querySelector('[data-sheets]')
      const headings = () => [...sheetsHost().querySelectorAll('h4.sec')].map(h => h.textContent.trim())
      const titles = () => [...sheetsHost().querySelectorAll('button.item-open .tt')].map(el => el.textContent.trim().toLowerCase())
      const pickButtonByTitle = title => [...sheetsHost().querySelectorAll('button.item-open')]
        .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === title)

      // Blank search: routine exercises only, first-seen order, deduplicated, g2-swapped excluded, g1-swapped included
      expect(headings()).toEqual(['In your routines'])
      expect(titles()).toEqual(['lever one leg extension', 'cable face pull custom', 'barbell curl'])
      expect(sheetsHost().textContent).toContain('Search above to pick any exercise.')

      // Search matching routine + non-routine: routine match first, non-routine below under "All other exercises"
      const search = sheetsHost().querySelector('input')
      setInputValue(search, 'curl')
      expect(headings()).toEqual(['In your routines', 'All other exercises'])
      const curlTitles = titles()
      expect(curlTitles.indexOf('barbell curl')).toBe(0)
      expect(curlTitles.indexOf('ez barbell curl')).toBeGreaterThan(0)

      // Search matching only non-routine: "All exercises", ignores gym equipment filter
      setInputValue(search, 'ez barbell curl')
      expect(headings()).toEqual(['All exercises'])
      expect(pickButtonByTitle('ez barbell curl')).toBeTruthy()

      // Already swapped at g2 stays excluded on search
      setInputValue(search, 'sled hack squat')
      expect(pickButtonByTitle('sled hack squat')).toBeUndefined()

      // Zero hits
      setInputValue(search, 'zzznomatchzzz')
      expect(sheetsHost().textContent).toContain('No match')

      // Selecting a search result opens "Replace with"
      setInputValue(search, 'ez barbell curl')
      click(pickButtonByTitle('ez barbell curl'))
      expect(sheetsHost().textContent).toContain('Replace with')
    } finally {
      registerCustom([])
    }
  })

  it('shows search hint when no unswapped routine exercises remain and still searches full catalogue', () => {
    const r1 = { id: 'r1', name: 'R1', ex: [{ id: HACK, sets: 3, reps: 8 }] }
    seedState({
      routines: [r1],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } },
      ],
      activeEquipId: 'g2',
    })

    mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)
    click([...host.querySelectorAll('button')].find(b => b.textContent.includes('Add swap')))
    const sheetsHost = () => host.querySelector('[data-sheets]')
    expect(sheetsHost().querySelectorAll('button.item-open')).toHaveLength(0)
    expect(sheetsHost().textContent).toContain('Search above to pick any exercise.')

    setInputValue(sheetsHost().querySelector('input'), 'ez barbell curl')
    expect([...sheetsHost().querySelectorAll('h4.sec')].map(h => h.textContent.trim())).toEqual(['All exercises'])
    expect([...sheetsHost().querySelectorAll('button.item-open .tt')].some(el => el.textContent.trim().toLowerCase() === 'ez barbell curl')).toBe(true)

    setInputValue(sheetsHost().querySelector('input'), 'zzznomatchzzz')
    expect(sheetsHost().textContent).toContain('No match')
  })

  it('handles malformed routines, customEx, prototype keys, and merged-away exercises safely', () => {
    const gym = { id: 'g2', name: 'Gym B', swaps: { [BB_CURL]: EZ_CURL } }
    for (const routines of [undefined, null, 'bad']) {
      expect(() => routineSwapSources({ routines, customEx: null }, gym)).not.toThrow()
      expect(routineSwapSources({ routines, customEx: null }, gym).routineEx).toEqual([])
    }

    const malformed = {
      routines: [
        null,
        42,
        {},
        { ex: null },
        { ex: 'bad' },
        {
          id: 'r1',
          ex: [null, {}, { id: '' }, { id: 123 }, { id: 'nonexistent-id' }, { id: 'toString' }, { id: HACK }, { id: ONE_LEG_EXT }, { id: BB_CURL }],
        },
      ],
      customEx: [null, {}, { id: '' }],
      exMerged: { [HACK]: { into: LEG_EXT } },
      equipProfiles: [{ id: 'g1', name: 'Main' }, gym],
      activeEquipId: 'g2',
    }
    const { routineEx, otherEx } = routineSwapSources(malformed, gym)
    expect(routineEx.map(e => e.id)).toEqual([ONE_LEG_EXT])
    expect(otherEx.some(e => e.id === HACK || e.id === ONE_LEG_EXT || e.id === BB_CURL)).toBe(false)

    seedState(malformed)
    mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)
    expect(() => click([...host.querySelectorAll('button')].find(b => b.textContent.includes('Add swap')))).not.toThrow()
    const sheetsHost = host.querySelector('[data-sheets]')
    expect([...sheetsHost.querySelectorAll('button.item-open .tt')].map(el => el.textContent.trim().toLowerCase())).toEqual(['lever one leg extension'])
  })

  it('suppresses #1705 Different from offer on FinishSummary after accepting a manual swap in SaveGymSwapsSheet', () => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 100 },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    seedState({
      routines: [r],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }],
      activeEquipId: 'g2',
      active: {
        id: 'w-acc', d: '2026-12-20', start: 1000, routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
        gym: { id: 'g2', name: 'Gym B' },
        entries: [
          {
            id: LEG_EXT, rid: 'r1', manualSwapFrom: HACK,
            target: { id: LEG_EXT, sets: 2, reps: 8, weight: 50 },
            plan: { policy: 'off', kind: 'off' },
            sets: [{ w: 50, r: 8, done: true }, { w: 50, r: 8, done: true }],
          },
          {
            id: BB_CURL, rid: 'r1',
            target: { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
            plan: { policy: 'off', kind: 'off' },
            sets: [{ w: 30, r: 10, done: true }, { w: 30, r: 10, done: true }],
          },
        ],
      },
    })
    mount(<SheetHost />)
    act(() => { finishWorkoutNow({ end: 8000 }) })
    const yesBtn = [...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Yes')
    expect(yesBtn).toBeTruthy()
    click(yesBtn)
    const continueBtn = [...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue')
    expect(continueBtn).toBeTruthy()
    click(continueBtn)

    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: LEG_EXT })
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeNull()
  })

  it('preserves original routine slot id in swapFrom when manually swapping an already gym-swapped entry (A -> B -> C)', () => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 100, subs: [ONE_LEG_EXT] },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    seedState({
      routines: [r],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }],
      activeEquipId: 'g2',
      active: {
        id: 'w-chain', d: '2026-12-20', start: 1000, routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
        gym: { id: 'g2', name: 'Gym B' },
        entries: [
          {
            id: LEG_EXT, rid: 'r1', gymSwapFrom: HACK,
            target: { id: LEG_EXT, sets: 2, reps: 8, weight: 0, subs: [ONE_LEG_EXT] },
            plan: { policy: 'off', kind: 'off' },
            sets: [{ w: 0, r: 8, done: false }, { w: 0, r: 8, done: false }],
          },
          {
            id: BB_CURL, rid: 'r1',
            target: { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
            plan: { policy: 'off', kind: 'off' },
            sets: [{ w: 30, r: 10, done: false }, { w: 30, r: 10, done: false }],
          },
        ],
      },
    })
    swapActiveWorkoutToBackup(0, ONE_LEG_EXT)
    const placed = useStore.getState().S.active.entries[0]
    expect(placed.id).toBe(ONE_LEG_EXT)
    expect(placed.manualSwapFrom).toBe(HACK)
    expect(placed.gymSwapFrom).toBeUndefined()
    expect(placed.swapFrom[0]).toBe(HACK)

    // After finishing, leftoversOf must NOT offer HACK as missed
    useStore.getState().update(s => {
      s.active.entries[0].sets[0].done = true
      s.active.entries[1].sets[0].done = true
    })
    finishWorkoutNow()
    expect(leftoversOf(useStore.getState().S, '2026-12-21')).toBeNull()
  })
})

describe('mid-workout gym switch confirm path (prevGymId)', () => {
  const mkSwapState = (profiles, startGymId) => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 100 },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const base = {
      unit: 'kg', workouts: [], routines: [r], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: profiles, activeEquipId: startGymId, invGym: startGymId, exWeights: {}, barWeights: {},
    }
    const built = buildCombinedEntries(base, ['r1'])
    const startGym = profiles.find(p => p.id === startGymId)
    return {
      ...base,
      active: {
        id: 'w-switch', d: '2026-12-20', start: 5000, cur: 0, routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
        gym: { id: startGym.id, name: startGym.name },
        entries: built.entries,
      },
    }
  }

  const clickButtonByText = (container, text) => {
    const btn = [...container.querySelectorAll('button, .menu-item')].find(b => b.textContent.trim().includes(text))
    expect(btn, `button or menu item containing "${text}"`).toBeTruthy()
    click(btn)
  }

  it('reverts Gym B swaps when switching to a gym with no swaps via Workout header confirm', () => {
    const profiles = [
      { id: 'g1', name: 'Athletic Studentski' },
      { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL } },
    ]
    act(() => { seedState(mkSwapState(profiles, 'g2')) })
    expect(useStore.getState().S.active.entries.map(e => e.id)).toEqual([LEG_EXT, EZ_CURL])

    mount(<MemoryRouter><Workout /><SheetHost /></MemoryRouter>)
    const hdrGym = host.querySelector('.whdr-gym')
    expect(hdrGym).toBeTruthy()
    click(hdrGym)
    clickButtonByText(host.querySelector('[data-sheets]'), 'Athletic Studentski')
    expect(host.querySelector('[data-sheets]').textContent).toContain('Will swap:')
    clickButtonByText(host.querySelector('[data-sheets]'), 'Switch')

    const active = useStore.getState().S.active
    expect(active.gym.id).toBe('g1')
    expect(active.entries.map(e => e.id)).toEqual([HACK, BB_CURL])
    expect(active.entries[0].gymSwapFrom).toBeUndefined()
    expect(active.entries[1].gymSwapFrom).toBeUndefined()
  })

  it('reverts Gym B swaps when switching to a gym with no swaps via GymPill confirm', () => {
    const profiles = [
      { id: 'g1', name: 'Athletic Studentski' },
      { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL } },
    ]
    act(() => { seedState(mkSwapState(profiles, 'g2')) })
    expect(useStore.getState().S.active.entries.map(e => e.id)).toEqual([LEG_EXT, EZ_CURL])

    mount(<><GymPill /><SheetHost /></>)
    const pill = host.querySelector('button[aria-label="Gym: Gym B"]')
    expect(pill).toBeTruthy()
    click(pill)
    clickButtonByText(host.querySelector('[data-sheets]'), 'Athletic Studentski')
    expect(host.querySelector('[data-sheets]').textContent).toContain('Will swap:')
    clickButtonByText(host.querySelector('[data-sheets]'), 'Switch')

    const active = useStore.getState().S.active
    expect(active.gym.id).toBe('g1')
    expect(active.entries.map(e => e.id)).toEqual([HACK, BB_CURL])
    expect(active.entries[0].gymSwapFrom).toBeUndefined()
    expect(active.entries[1].gymSwapFrom).toBeUndefined()
  })

  it('re-swaps to Gym C own swaps and reverts unmapped slot when switching Gym B -> Gym C', () => {
    const profiles = [
      { id: 'g1', name: 'Main' },
      { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL } },
      { id: 'g3', name: 'Gym C', swaps: { [HACK]: ONE_LEG_EXT } },
    ]
    act(() => { seedState(mkSwapState(profiles, 'g2')) })
    expect(useStore.getState().S.active.entries.map(e => e.id)).toEqual([LEG_EXT, EZ_CURL])

    mount(<><GymPill /><SheetHost /></>)
    click(host.querySelector('button[aria-label="Gym: Gym B"]'))
    clickButtonByText(host.querySelector('[data-sheets]'), 'Gym C')
    expect(host.querySelector('[data-sheets]').textContent).toContain('Will swap:')
    clickButtonByText(host.querySelector('[data-sheets]'), 'Switch')

    const active = useStore.getState().S.active
    expect(active.gym.id).toBe('g3')
    expect(active.entries.map(e => e.id)).toEqual([ONE_LEG_EXT, BB_CURL])
    expect(active.entries[0].gymSwapFrom).toBe(HACK)
    expect(active.entries[1].gymSwapFrom).toBeUndefined()
  })

  it('round-trips Main -> Gym B -> Main cleanly via GymPill confirm', () => {
    const profiles = [
      { id: 'g1', name: 'Main' },
      { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL } },
    ]
    act(() => { seedState(mkSwapState(profiles, 'g1')) })
    expect(useStore.getState().S.active.entries.map(e => e.id)).toEqual([HACK, BB_CURL])

    mount(<><GymPill /><SheetHost /></>)
    click(host.querySelector('button[aria-label="Gym: Main"]'))
    clickButtonByText(host.querySelector('[data-sheets]'), 'Gym B')
    expect(host.querySelector('[data-sheets]').textContent).toContain('Will swap:')
    clickButtonByText(host.querySelector('[data-sheets]'), 'Switch')

    let active = useStore.getState().S.active
    expect(active.gym.id).toBe('g2')
    expect(active.entries.map(e => e.id)).toEqual([LEG_EXT, EZ_CURL])
    expect(active.entries[0].gymSwapFrom).toBe(HACK)
    expect(active.entries[1].gymSwapFrom).toBe(BB_CURL)

    click(host.querySelector('button[aria-label="Gym: Gym B"]'))
    clickButtonByText(host.querySelector('[data-sheets]'), 'Main')
    expect(host.querySelector('[data-sheets]').textContent).toContain('Will swap:')
    clickButtonByText(host.querySelector('[data-sheets]'), 'Switch')

    active = useStore.getState().S.active
    expect(active.gym.id).toBe('g1')
    expect(active.entries.map(e => e.id)).toEqual([HACK, BB_CURL])
    expect(active.entries[0].gymSwapFrom).toBeUndefined()
    expect(active.entries[1].gymSwapFrom).toBeUndefined()
  })

  it('askSwitchActiveGym preserves #1723 _l and barsAt markers across slow-clock mergeStates', () => {
    const clone = v => JSON.parse(JSON.stringify(v))
    const bars = w => ({ kg: { barbell: w } })
    const gym = (S, id) => S.equipProfiles.find(p => p.id === id)
    const change = (prev, fn, wall) => {
      const S = clone(prev)
      const now = Math.max(wall, highestStamp(prev) + 1)
      fn(S)
      syncGymInventory(S, prev, now)
      S._ts = stampChange(prev, S, now)
      return S
    }

    const rLegs = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 100 },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    let shared = syncGymInventory({
      ...clone(DEF), unit: 'kg', _ts: 100,
      routines: [rLegs],
      dumbbells: { kg: { weights: [5, 10, 15, 20], _ts: 51 } },
      barDefaults: bars(20),
      equipProfiles: [
        { id: 'home', name: 'Home gym', equipment: ['dumbbell', 'barbell'], accV: 2, _ts: 10 },
        { id: 'big', name: 'Big gym', equipment: ['dumbbell', 'barbell'], accV: 2, swaps: { [HACK]: LEG_EXT }, _ts: 11 },
      ],
      activeEquipId: 'home',
    }, null, 1000)
    shared._ts = stampChange(null, shared, 1000)
    shared = change(shared, s => { switchGym(s, 'big', 2000) }, 2000)
    shared = change(shared, s => {
      s.dumbbells = withDumbbells(s, [10, 20, 30], 2001)
      s.barDefaults = bars(15)
    }, 2001)
    shared = change(shared, s => { switchGym(s, 'home', 2100) }, 2100)

    let there = change(shared, s => { switchGym(s, 'big', 3000) }, 3000)
    there = change(there, s => {
      s.dumbbells = withDumbbells(s, [10, 20, 30, 40], 3001)
      s.barDefaults = bars(10)
    }, 3001)

    const local = change(shared, s => { s.restSec = (s.restSec || 60) + 1 }, 4000)
    const built = buildCombinedEntries(local, ['r1'])
    local.active = {
      id: 'w-1723', d: '2026-12-25', start: 5000, cur: 0,
      routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
      gym: { id: 'home', name: 'Home gym' }, entries: built.entries,
    }

    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(1000)
      act(() => { useStore.setState({ S: clone(local), user: null, ready: true }) })
      mount(<><GymPill /><SheetHost /></>)
      click(host.querySelector('button[aria-label="Gym: Home gym"]'))
      clickButtonByText(host.querySelector('[data-sheets]'), 'Big gym')
      clickButtonByText(host.querySelector('[data-sheets]'), 'Switch')

      const A = useStore.getState().S
      expect(A.activeEquipId).toBe('big')
      expect(A.active.entries[0].id).toBe(LEG_EXT)
      expect(A.active.entries[0].gymSwapFrom).toBe(HACK)
      expect(A.dumbbells.kg._l).toEqual([A.dumbbells.kg._ts, 2001, 'big'])
      expect(A.barsAt).toEqual([A.edited.barDefaults, 2001, 'big'])

      for (const merged of [mergeStates(A, there), mergeStates(there, A)]) {
        useStore.setState({ S: Object.assign(clone(DEF), clone(merged)), user: null, ready: true })
        useStore.getState().update(s => { s.restSec = (s.restSec || 60) + 1 })
        const after = useStore.getState().S
        expect(after.dumbbells.kg.weights).toEqual([10, 20, 30, 40])
        expect(gym(after, 'big').dumbbells.kg.weights).toEqual([10, 20, 30, 40])
        expect(after.barDefaults).toEqual(bars(10))
        expect(gym(after, 'big').barDefaults).toEqual(bars(10))
        expect(gym(after, 'home').barDefaults).toEqual(bars(20))
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('seam checks: #1705, bridged rpt, and logged gym-swapped replacement', () => {
  it('pure gym swap through buildCombinedEntries + finishWorkoutNow shows no #1705 offer', () => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 100 },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const base = {
      unit: 'kg', workouts: [], routines: [r], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }],
      activeEquipId: 'g2', exWeights: {}, barWeights: {},
    }
    const built = buildCombinedEntries(base, ['r1'])
    expect(built.entries[0].id).toBe(LEG_EXT)
    expect(built.entries[0].gymSwapFrom).toBe(HACK)
    built.entries[0].sets.push({ w: 70, r: 10, done: false })

    act(() => {
      seedState({
        ...base,
        active: {
          id: 'w-pure-gym-swap', d: '2026-12-25', start: Date.now() - 60000, cur: 0,
          routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
          gym: { id: 'g2', name: 'Gym B' }, entries: built.entries,
        },
      })
    })
    mount(<SheetHost />)
    act(() => {
      useStore.getState().update(s => {
        s.active.entries[0].sets.forEach(row => { row.w = 70; row.r = 10; row.weightOrigin = 'manual'; row.done = true })
        s.active.entries[1].sets.forEach(row => { row.w = 30; row.r = 10; row.done = true })
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).not.toContain('Save swaps for')
    expect(host.textContent).toContain('Workout complete!')
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeNull()
  })

  it('bridged rpt Set 1 pushed above rep range shows no #1705 reps changed offer', () => {
    const r = {
      id: 'r1', name: 'ARMS',
      ex: [{ id: BB_CURL, sets: 3, repsMin: 8, reps: 10, weight: 20, prog: 'rpt', inc: 5 }],
    }
    const prior = {
      id: 'w-prev-rpt', d: '2026-12-20', start: Date.now() - 5 * 86400000, end: Date.now() - 5 * 86400000 + 1800000,
      routineIds: ['r1'], routineId: 'r1', name: 'ARMS',
      entries: [{
        id: BB_CURL, rid: 'r1',
        target: { sets: 3, reps: 10, repsMin: 8, weight: 20, prog: 'rpt', rpt: { rirs: [2, 1, 0], repsMin: 8, reps: 10 } },
        planned: { sets: 3, reps: 10, repsMin: 8, weight: 20 },
        sets: [
          { w: 20, r: 10, rpe: 9, done: true },
          { w: 20, r: 10, rpe: 9, done: true },
          { w: 20, r: 9, rpe: 10, done: true },
        ],
      }],
    }
    const base = {
      unit: 'kg', effort: 'rpe', workouts: [prior], routines: [r], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [], activeEquipId: null, exWeights: {}, barWeights: {},
    }
    const built = buildCombinedEntries(base, ['r1'])
    expect(built.entries[0].target.reps).toBe(11)
    expect(built.entries[0].planned.reps).toBe(10)
    expect(built.entries[0].planned.repsMin).toBe(8)
    expect(built.entries[0].sets[0].r).toBe(11)
    expect(built.entries[0].sets[1].r).toBe(10)

    act(() => {
      seedState({
        ...base,
        active: {
          id: 'w-bridged-rpt', d: '2026-12-25', start: Date.now() - 60000, cur: 0,
          routineIds: ['r1'], routineId: 'r1', name: 'ARMS',
          entries: built.entries,
        },
      })
    })
    mount(<SheetHost />)
    act(() => {
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 20, r: 11, rpe: 9, done: true }
        s.active.entries[0].sets[1] = { w: 20, r: 10, rpe: 9, done: true }
        s.active.entries[0].sets[2] = { w: 20, r: 9, rpe: 10, done: true }
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).toContain('Workout complete!')
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeNull()
  })

  it('logged gym-swapped slot replaced manually with Yes on SaveGymSwapsSheet updates swap and shows no Add offer', () => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 140, subs: [ONE_LEG_EXT] },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30 },
      ],
    }
    const base = {
      unit: 'kg', workouts: [], routines: [r], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } }],
      activeEquipId: 'g2', exWeights: {}, barWeights: {},
    }
    const built = buildCombinedEntries(base, ['r1'])
    expect(built.entries[0].id).toBe(LEG_EXT)
    expect(built.entries[0].gymSwapFrom).toBe(HACK)
    built.entries[0].sets[0] = { w: 80, r: 8, done: true }

    act(() => {
      seedState({
        ...base,
        active: {
          id: 'w-gymswap-logged-replace', d: '2026-12-25', start: Date.now() - 60000, cur: 0,
          routineIds: ['r1'], routineId: 'r1', name: 'LEGS',
          gym: { id: 'g2', name: 'Gym B' }, entries: built.entries,
        },
      })
    })
    mount(<SheetHost />)
    act(() => { swapActiveWorkoutToBackup(0, ONE_LEG_EXT) })
    click([...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue'))

    act(() => {
      useStore.getState().update(s => {
        s.active.entries[1].sets[0] = { w: 60, r: 8, done: true }
        s.active.entries[2].sets[0] = { w: 30, r: 10, done: true }
        s.active.entries[2].sets[1] = { w: 30, r: 10, done: true }
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).toContain('Save swaps for Gym B?')
    expect(host.textContent).toMatch(/Replaces .*lever leg extension/i)
    click([...host.querySelectorAll('[data-sheets] .seg button')].find(b => b.textContent?.trim() === 'Yes'))
    click([...host.querySelectorAll('[data-sheets] button')].find(b => b.textContent?.trim() === 'Continue'))

    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: ONE_LEG_EXT })
    expect(host.textContent).toContain('Workout complete!')
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeNull()
  })
})

describe('Workout card gymSwapFrom cue', () => {
  const renderCard = (entryOver, workoutView = 'list') => {
    const r = {
      id: 'r1', name: 'LEGS', prog: 'off',
      ex: [{ id: HACK, sets: 2, reps: 8, weight: 100 }],
    }
    seedState({
      weighIn: false,
      routines: [r],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT } },
      ],
      activeEquipId: 'g2',
      active: {
        id: 'w-cue', d: '2026-12-26', start: Date.now() - 60000, cur: 0,
        routineIds: ['r1'], routineId: 'r1', name: 'LEGS', workoutView,
        gym: { id: 'g2', name: 'Gym B' },
        entries: [{
          id: LEG_EXT, rid: 'r1',
          target: { id: LEG_EXT, sets: 2, reps: 8, weight: 50 },
          plan: { policy: 'off', kind: 'off' },
          sets: [{ w: 50, r: 8, done: false }],
          ...entryOver,
        }],
      },
    })
    mount(<MemoryRouter><Workout /></MemoryRouter>)
  }

  afterEach(() => {
    useUI.getState().stopRest()
  })

  it('shows "In place of {0}" in the non-dense tag row for gymSwapFrom entries', () => {
    renderCard({ gymSwapFrom: HACK }, 'list')
    const tags = [...host.querySelectorAll('.tag')].map(el => el.textContent.trim())
    expect(tags.some(txt => txt === 'In place of Sled Hack Squat')).toBe(true)
  })

  it('does not show the cue for manual swaps without gymSwapFrom', () => {
    renderCard({ manualSwapFrom: HACK }, 'list')
    expect(host.textContent).not.toContain('In place of')
  })

  it('does not show the cue when manualSwapFrom is also set alongside gymSwapFrom', () => {
    renderCard({ gymSwapFrom: HACK, manualSwapFrom: HACK }, 'list')
    expect(host.textContent).not.toContain('In place of')
  })

  it('does not show the cue in compact (dense) view', () => {
    renderCard({ gymSwapFrom: HACK }, 'compact')
    expect(host.textContent).not.toContain('In place of')
  })

  it('does not show the cue when gymSwapFrom points to an unknown exercise id', () => {
    renderCard({ gymSwapFrom: 'nonexistent-id' }, 'list')
    expect(host.textContent).not.toContain('In place of')
    expect(host.textContent).not.toContain('Unknown exercise')
  })
})

describe('routineSwaps UI: GymSwapsSheet, GymPill, SaveGymSwapsSheet & commitActiveSwap', () => {
  const sheetsHost = () => host.querySelector('[data-sheets]')
  const findBtn = (container, text) => [...container.querySelectorAll('button')].find(b => b.textContent.trim() === text)
  const findBtnInc = (container, text) => [...container.querySelectorAll('button')].find(b => b.textContent.includes(text))

  it('GymSwapsSheet displays All routines + routine overrides + orphaned Removed routine cleanup, scopes edits, adds vacated chain, suppresses globals, and allows unblocked delete', () => {
    const rUpper = {
      id: 'UPPER', name: 'UPPER',
      ex: [
        { id: HACK, sets: 3, reps: 8 },
        { id: LEG_EXT, sets: 3, reps: 10 },
        { id: BB_CURL, sets: 2, reps: 10 },
      ],
    }
    const rLower = {
      id: 'LOWER', name: 'LOWER',
      ex: [{ id: BB_CURL, sets: 2, reps: 10 }],
    }
    seedState({
      routines: [rUpper, rLower],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        {
          id: 'g2', name: 'Gym B',
          swaps: { [BB_CURL]: EZ_CURL },
          routineSwaps: {
            UPPER: { [LEG_EXT]: ONE_LEG_EXT },
            'gone-rid': { [HACK]: ONE_LEG_EXT },
          },
        },
      ],
      activeEquipId: 'g2',
    })

    mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)

    // Default All routines view shows global, routine-scoped, and orphaned sections
    const headings = () => [...host.querySelectorAll('h4.sec')].map(h => h.textContent.trim())
    expect(headings()).toEqual(['All routines', 'UPPER', 'Removed routine'])

    // Delete orphaned Removed routine entry
    const orphanTrash = host.querySelector('button[aria-label*="hack squat" i]')
    expect(orphanTrash).toBeTruthy()
    click(orphanTrash)
    expect(useStore.getState().S.equipProfiles[1].routineSwaps['gone-rid']).toBeUndefined()
    expect(headings()).toEqual(['All routines', 'UPPER'])

    // Switch Scope selector to UPPER
    const scopeRow = findBtnInc(host, 'Scope')
    expect(scopeRow).toBeTruthy()
    click(scopeRow)
    const upperOpt = findBtn(sheetsHost(), 'UPPER')
    expect(upperOpt).toBeTruthy()
    click(upperOpt)
    expect(headings()).toEqual(['UPPER', 'From All routines'])

    // Add vacated-slot swap HACK -> LEG_EXT in UPPER (allowed because LEG_EXT -> ONE_LEG_EXT is active)
    click(findBtnInc(host, 'Add swap'))
    const hackPick = [...sheetsHost().querySelectorAll('button.item-open')]
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === 'sled hack squat')
    expect(hackPick).toBeTruthy()
    click(hackPick)
    setInputValue(sheetsHost().querySelector('input'), 'lever leg extension (plate loaded)')
    const legExtTarget = [...sheetsHost().querySelectorAll('button.item-open')]
      .find(el => el.querySelector('.tt')?.textContent?.trim().toLowerCase() === 'lever leg extension (plate loaded)')
    expect(legExtTarget).toBeTruthy()
    click(legExtTarget)
    expect(useStore.getState().S.equipProfiles[1].routineSwaps.UPPER).toEqual({
      [LEG_EXT]: ONE_LEG_EXT,
      [HACK]: LEG_EXT,
    })

    // Inherited global swap BB_CURL -> EZ_CURL offers 1-tap Don't swap suppression
    const dontSwapBtn = findBtn(host, "Don't swap")
    expect(dontSwapBtn).toBeTruthy()
    click(dontSwapBtn)
    expect(useStore.getState().S.equipProfiles[1].routineSwaps.UPPER[BB_CURL]).toBeNull()
    expect(host.textContent).toMatch(/Don't swap \(overrides .*ez barbell curl/i)

    // Trying to suppress LEG_EXT via global swap scenario shows collision toast naming the exercise (never undefined)
    act(() => {
      seedState({
        routines: [rUpper, rLower],
        equipProfiles: [
          { id: 'g1', name: 'Main' },
          { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } },
        ],
        activeEquipId: 'g2',
      })
    })
    const inheritedDontSwaps = [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === "Don't swap")
    expect(inheritedDontSwaps.length).toBeGreaterThanOrEqual(2)
    click(inheritedDontSwaps[1]) // LEG_EXT is depended on by HACK -> LEG_EXT
    expect(useUI.getState().toastMsg).toMatch(/lever leg extension \(plate loaded\) is already swapped into UPPER from/i)
    expect(useUI.getState().toastMsg).not.toContain('undefined')

    // Deleting LEG_EXT -> ONE_LEG_EXT stays unblocked even while HACK -> LEG_EXT remains
    act(() => {
      seedState({
        routines: [rUpper, rLower],
        equipProfiles: [
          { id: 'g1', name: 'Main' },
          { id: 'g2', name: 'Gym B', routineSwaps: { UPPER: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } } },
        ],
        activeEquipId: 'g2',
      })
    })
    click(host.querySelector('button[aria-label*="lever leg extension" i]'))
    expect(useStore.getState().S.equipProfiles[1].routineSwaps.UPPER).toEqual({ [HACK]: LEG_EXT })
    // And resolution rolls HACK -> LEG_EXT safely back to HACK with zero duplicates
    const afterSt = useStore.getState().S
    expect(resolveRoutineSlots(afterSt, rUpper, afterSt.equipProfiles[1]).map(x => x.cfg.id)).toEqual([HACK, LEG_EXT, BB_CURL])
  })

  it('GymPill counts routine-scoped swaps and excludes orphaned deleted routine IDs', () => {
    seedState({
      routines: [{ id: 'UPPER', name: 'UPPER', ex: [] }],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        {
          id: 'g2', name: 'Gym B',
          swaps: { [HACK]: LEG_EXT },
          routineSwaps: {
            UPPER: { [BB_CURL]: EZ_CURL },
            'deleted-rid': { [ONE_LEG_EXT]: EZ_CURL },
          },
        },
      ],
      activeEquipId: 'g2',
    })
    mount(<><GymPill /><SheetHost /></>)

    const pill = host.querySelector('button[aria-label="Gym: Gym B"]')
    expect(pill.textContent).toContain('(2)')
    click(pill)
    expect(host.textContent).toContain('2 swaps at Gym B')
  })

  it('SaveGymSwapsSheet saves routine-only collision avoidance and suppresses #1705', () => {
    const rUpper = { id: 'UPPER', name: 'UPPER', prog: 'off', ex: [{ id: HACK, sets: 2, reps: 8, weight: 100, subs: [LEG_EXT] }] }
    const rLower = { id: 'LOWER', name: 'LOWER', prog: 'off', ex: [{ id: HACK, sets: 2, reps: 8 }, { id: LEG_EXT, sets: 2, reps: 10 }] }
    const base = {
      unit: 'kg', workouts: [], routines: [rUpper, rLower], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }],
      activeEquipId: 'g2', exWeights: {}, barWeights: {},
    }
    const built = buildCombinedEntries(base, ['UPPER'])
    act(() => {
      seedState({
        ...base,
        active: {
          id: 'w-scope-only', d: '2026-12-28', start: Date.now() - 60000, cur: 0,
          routineIds: ['UPPER'], routineId: 'UPPER', name: 'UPPER',
          gym: { id: 'g2', name: 'Gym B' }, entries: built.entries,
        },
      })
    })
    mount(<SheetHost />)
    act(() => {
      swapActiveWorkoutToBackup(0, LEG_EXT)
      useStore.getState().update(s => {
        s.active.entries[0].sets[0] = { w: 60, r: 8, done: true }
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).toContain('Save swaps for Gym B?')
    expect(host.textContent).toContain('UPPER only')
    click(findBtn(sheetsHost(), 'Yes'))
    click(findBtn(sheetsHost(), 'Continue'))

    expect(useStore.getState().S.equipProfiles[1].swaps).toBeUndefined()
    expect(useStore.getState().S.equipProfiles[1].routineSwaps).toEqual({ UPPER: { [HACK]: LEG_EXT } })
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeNull()
  })

  it('SaveGymSwapsSheet defaults multi-routine global override to routine-only with All routines toggle, handles chain pruning, and keys split routine candidates independently', () => {
    const rUpper = { id: 'UPPER', name: 'UPPER', ex: [{ id: HACK, sets: 2, reps: 8 }, { id: LEG_EXT, sets: 2, reps: 10 }] }
    const rLower = { id: 'LOWER', name: 'LOWER', ex: [{ id: HACK, sets: 2, reps: 8 }] }

    // 1. Multi-routine global override defaults to UPPER only, preserving global swap on LOWER
    act(() => {
      seedState({
        routines: [rUpper, rLower],
        equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', swaps: { [HACK]: EZ_CURL } }],
        activeEquipId: 'g2',
      })
    })
    let savedArgs = null
    mount(<SaveGymSwapsSheet
      candidates={[{ fromId: HACK, toId: ONE_LEG_EXT, gymId: 'g2', gymName: 'Gym B', previousToId: EZ_CURL, routineId: 'UPPER', routineName: 'UPPER' }]}
      workoutId="w-ovr"
      onContinue={a => { savedArgs = a }}
      close={() => {}}
    />)
    click(findBtn(host, 'Yes'))
    expect(host.textContent).toContain('UPPER only')
    expect(host.textContent).toContain('All routines')
    click(findBtn(host, 'Continue'))
    expect(savedArgs).toHaveLength(1)
    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: EZ_CURL })
    expect(useStore.getState().S.equipProfiles[1].routineSwaps).toEqual({ UPPER: { [HACK]: ONE_LEG_EXT } })

    // 1b. Toggling UPPER only -> All routines updates the global swap without writing routineSwaps
    act(() => {
      seedState({
        routines: [rUpper, rLower],
        equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', swaps: { [HACK]: EZ_CURL } }],
        activeEquipId: 'g2',
      })
    })
    let savedGlobal = null
    mount(<SaveGymSwapsSheet
      candidates={[{ fromId: HACK, toId: ONE_LEG_EXT, gymId: 'g2', gymName: 'Gym B', previousToId: EZ_CURL, routineId: 'UPPER', routineName: 'UPPER' }]}
      workoutId="w-ovr-all"
      onContinue={a => { savedGlobal = a }}
      close={() => {}}
    />)
    click(findBtn(host, 'Yes'))
    click(findBtn(host, 'All routines'))
    click(findBtn(host, 'Continue'))
    expect(savedGlobal).toHaveLength(1)
    expect(useStore.getState().S.equipProfiles[1].swaps).toEqual({ [HACK]: ONE_LEG_EXT })
    expect(useStore.getState().S.equipProfiles[1].routineSwaps).toBeUndefined()

    // 2. Simultaneous chain: B -> C then A -> B succeeds; toggling A -> B first rejects; un-picking B -> C auto-prunes A -> B
    act(() => {
      useUI.setState({ toastMsg: '' })
      seedState({
        routines: [rUpper],
        equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }],
        activeEquipId: 'g2',
      })
    })
    // Pass dependent-first deliberately to test collision toast + reverse ordering + prune
    const chainCands = [
      { fromId: HACK, toId: LEG_EXT, gymId: 'g2', gymName: 'Gym B', previousToId: null },
      { fromId: LEG_EXT, toId: ONE_LEG_EXT, gymId: 'g2', gymName: 'Gym B', previousToId: null },
    ]
    mount(<SaveGymSwapsSheet candidates={chainCands} workoutId="w-chain" onContinue={() => {}} close={() => {}} />)
    const yesBtns = () => [...host.querySelectorAll('.seg button')].filter(b => b.textContent.trim() === 'Yes')
    const noBtns = () => [...host.querySelectorAll('.seg button')].filter(b => b.textContent.trim() === 'No')

    // Dependent A -> B alone collides
    click(yesBtns()[0])
    expect(useUI.getState().toastMsg).toMatch(/is already in UPPER\./)
    expect(yesBtns()[0].getAttribute('aria-pressed')).toBe('false')

    // Pick B -> C then A -> B -> both Yes
    click(yesBtns()[1])
    click(yesBtns()[0])
    expect(yesBtns()[1].getAttribute('aria-pressed')).toBe('true')
    expect(yesBtns()[0].getAttribute('aria-pressed')).toBe('true')

    // Un-pick B -> C -> auto-prunes A -> B back to No
    useUI.setState({ toastMsg: '' })
    click(noBtns()[1])
    expect(yesBtns()[1].getAttribute('aria-pressed')).toBe('false')
    expect(yesBtns()[0].getAttribute('aria-pressed')).toBe('false')
    expect(useUI.getState().toastMsg).toMatch(/is already in UPPER\./)

    // 3. Same fromId across two routines in a combined workout toggles independently
    act(() => {
      useUI.setState({ toastMsg: '' })
      seedState({
        routines: [rUpper, rLower],
        equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }],
        activeEquipId: 'g2',
      })
    })
    mount(<SaveGymSwapsSheet
      candidates={[
        { fromId: HACK, toId: ONE_LEG_EXT, gymId: 'g2', gymName: 'Gym B', previousToId: null, routineId: 'UPPER', routineName: 'UPPER', scopeOnly: true },
        { fromId: HACK, toId: EZ_CURL, gymId: 'g2', gymName: 'Gym B', previousToId: null, routineId: 'LOWER', routineName: 'LOWER', scopeOnly: true },
      ]}
      workoutId="w-split"
      onContinue={() => {}}
      close={() => {}}
    />)
    click(yesBtns()[0])
    expect(yesBtns()[0].getAttribute('aria-pressed')).toBe('true')
    expect(yesBtns()[1].getAttribute('aria-pressed')).toBe('false')
  })

  it('commitActiveSwap restores gymSwapFrom for routine swaps, keeps null-suppressed slots manual, and #1705 suppression does not falsely drop manual swap of Slot 4', () => {
    const r = {
      id: 'UPPER', name: 'UPPER', prog: 'off',
      ex: [
        { id: HACK, sets: 2, reps: 8, weight: 100, subs: [LEG_EXT, ONE_LEG_EXT] },
        { id: LEG_EXT, sets: 2, reps: 10, weight: 60, subs: [EZ_CURL] },
        { id: BB_CURL, sets: 2, reps: 10, weight: 30, subs: [EZ_CURL] },
      ],
    }

    // 1. Routine-scoped swap HACK -> LEG_EXT swapped away -> ONE_LEG_EXT and back -> LEG_EXT restores gymSwapFrom
    const base1 = {
      unit: 'kg', workouts: [], routines: [{ ...r, ex: [r.ex[0]] }], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', routineSwaps: { UPPER: { [HACK]: LEG_EXT } } }],
      activeEquipId: 'g2', exWeights: {}, barWeights: {},
    }
    act(() => {
      seedState({
        ...base1,
        active: {
          id: 'w-cs1', d: '2026-12-28', start: Date.now() - 60000, cur: 0,
          routineIds: ['UPPER'], routineId: 'UPPER', name: 'UPPER',
          gym: { id: 'g2', name: 'Gym B' }, entries: buildCombinedEntries(base1, ['UPPER']).entries,
        },
      })
    })
    mount(<SheetHost />)
    act(() => { swapActiveWorkoutToBackup(0, ONE_LEG_EXT) })
    expect(useStore.getState().S.active.entries[0].manualSwapFrom).toBe(HACK)
    act(() => { swapActiveWorkoutToBackup(0, LEG_EXT) })
    expect(useStore.getState().S.active.entries[0].gymSwapFrom).toBe(HACK)
    expect(useStore.getState().S.active.entries[0].manualSwapFrom).toBeUndefined()

    // 2. Null-suppressed slot BB_CURL swapped to global target EZ_CURL stays manual (never stamped gymSwapFrom)
    const base2 = {
      unit: 'kg', workouts: [], routines: [{ ...r, ex: [r.ex[2]] }], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', swaps: { [BB_CURL]: EZ_CURL }, routineSwaps: { UPPER: { [BB_CURL]: null } } }],
      activeEquipId: 'g2', exWeights: {}, barWeights: {},
    }
    act(() => {
      seedState({
        ...base2,
        active: {
          id: 'w-cs2', d: '2026-12-28', start: Date.now() - 60000, cur: 0,
          routineIds: ['UPPER'], routineId: 'UPPER', name: 'UPPER',
          gym: { id: 'g2', name: 'Gym B' }, entries: buildCombinedEntries(base2, ['UPPER']).entries,
        },
      })
    })
    act(() => { swapActiveWorkoutToBackup(0, EZ_CURL) })
    expect(useStore.getState().S.active.entries[0].gymSwapFrom).toBeUndefined()
    expect(useStore.getState().S.active.entries[0].manualSwapFrom).toBe(BB_CURL)

    // 3. Entry 0 (id: LEG_EXT, gymSwapFrom: HACK) + manual swap on Entry 1 (manualSwapFrom: LEG_EXT, id: EZ_CURL) does not falsely offer Remove LEG_EXT
    const base3 = {
      unit: 'kg', workouts: [], routines: [{ ...r, ex: [r.ex[0], r.ex[1]] }], customEx: [], bodyweight: [], measurements: [],
      week: {}, dayPlan: {}, queue: null, restSec: 90, exNotes: {}, favEx: [], gymCards: [],
      equipProfiles: [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B', swaps: { [HACK]: LEG_EXT, [LEG_EXT]: ONE_LEG_EXT } }],
      activeEquipId: 'g2', exWeights: {}, barWeights: {},
    }
    act(() => {
      useUI.setState({ sheets: [], toastMsg: '' })
      seedState({
        ...base3,
        active: {
          id: 'w-cs3', d: '2026-12-28', start: Date.now() - 60000, cur: 0,
          routineIds: ['UPPER'], routineId: 'UPPER', name: 'UPPER',
          gym: { id: 'g2', name: 'Gym B' }, entries: buildCombinedEntries(base3, ['UPPER']).entries,
        },
      })
    })
    act(() => {
      swapActiveWorkoutToBackup(1, EZ_CURL)
      useStore.getState().update(s => {
        s.active.entries[0].sets = s.active.entries[0].sets.map(x => ({ ...x, done: true }))
        s.active.entries[1].sets = s.active.entries[1].sets.map(x => ({ ...x, done: true }))
      })
      finishWorkoutNow({ end: Date.now() })
    })
    expect(host.textContent).toContain('Save swaps for Gym B?')
    click(findBtn(sheetsHost(), 'Continue'))
    expect(host.querySelector('[data-sheets] [data-update-routine]')).toBeNull()
  })

  it('shows "Overrides All routines" only on editable routine-scoped replacement rows overriding a global swap', () => {
    const rUpper = {
      id: 'UPPER', name: 'UPPER',
      ex: [
        { id: HACK, sets: 3, reps: 8 },
        { id: LEG_EXT, sets: 3, reps: 10 },
        { id: BB_CURL, sets: 2, reps: 10 },
      ],
    }
    seedState({
      routines: [rUpper],
      equipProfiles: [
        { id: 'g1', name: 'Main' },
        {
          id: 'g2', name: 'Gym B',
          swaps: { [HACK]: LEG_EXT, [BB_CURL]: EZ_CURL },
          routineSwaps: {
            UPPER: { [HACK]: ONE_LEG_EXT, [LEG_EXT]: EZ_CURL, [BB_CURL]: null },
            'gone-rid': { [HACK]: ONE_LEG_EXT },
          },
        },
      ],
      activeEquipId: 'g2',
    })
    mount(<><GymSwapsSheet gymId="g2" close={() => {}} /><SheetHost /></>)

    // In default All routines view: only the editable UPPER row for HACK (which overrides global HACK->LEG_EXT) shows the indicator
    const badges = () => [...host.querySelectorAll('[data-overrides-global="true"]')]
    expect(badges()).toHaveLength(1)
    expect(badges()[0].textContent).toBe('Overrides All routines')
    expect(badges()[0].closest('button')?.textContent.toLowerCase()).toContain('sled hack squat')

    // Non-overriding UPPER row (LEG_EXT), suppression row (BB_CURL: null), global rows, and orphan row do not
    const rowWithText = txt => [...host.querySelectorAll('.item')].find(el => el.textContent.toLowerCase().includes(txt))
    expect(rowWithText('lever leg extension')?.querySelector('[data-overrides-global]')).toBeNull()
    expect(rowWithText("don't swap")?.querySelector('[data-overrides-global]')).toBeNull()

    // In routine-scoped view (UPPER), the indicator still appears on HACK only
    click(findBtnInc(host, 'Scope'))
    click(findBtn(sheetsHost(), 'UPPER'))
    expect(badges()).toHaveLength(1)
    expect(badges()[0].textContent).toBe('Overrides All routines')
    expect(badges()[0].closest('button')?.textContent.toLowerCase()).toContain('sled hack squat')
  })

  it('positions GymPill above seasonal card overlays with extra bottom clearance in Christmas', () => {
    const gyms = [{ id: 'g1', name: 'Main' }, { id: 'g2', name: 'Gym B' }]
    seedState({ equipProfiles: gyms, activeEquipId: 'g1', seasonal: { christmas: 'off', halloween: 'off' } })
    mount(<GymPill />)
    const wrapOff = host.firstElementChild
    expect(wrapOff.style.position).toBe('relative')
    expect(wrapOff.style.zIndex).toBe('2')
    expect(wrapOff.style.marginBottom).toBe('10px')

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 15, 12))
    try {
      act(() => seedState({ equipProfiles: gyms, activeEquipId: 'g1', seasonal: { christmas: 'on' } }))
      const wrapXmas = host.firstElementChild
      expect(wrapXmas.style.position).toBe('relative')
      expect(wrapXmas.style.zIndex).toBe('2')
      expect(wrapXmas.style.marginBottom).toBe('28px')
    } finally {
      vi.useRealTimers()
    }
  })
})
