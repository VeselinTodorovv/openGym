// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { bwSheet } from '../sheets.jsx'
import { syncEditedWorkoutBw } from './bw-sync.js'

describe('syncEditedWorkoutBw', () => {
  it('updates matching same-day workout.bw and active.bw immutably without touching other weights/days', () => {
    const wMatch = { id: 'w1', d: '2026-12-20', bw: 80.2, entries: [] }
    const wDiff = { id: 'w2', d: '2026-12-20', bw: 82.0, entries: [] }
    const wOtherDay = { id: 'w3', d: '2026-12-21', bw: 80.2, entries: [] }
    const active = { id: 'a1', d: '2026-12-20', bw: 80.2, entries: [] }
    const S = { workouts: [wMatch, wDiff, wOtherDay], active }

    const out = syncEditedWorkoutBw(S, { oldDay: '2026-12-20', oldWeight: 80.2, newDay: '2026-12-20', newWeight: 79.4 })
    expect(out).not.toBe(S)
    expect(out.workouts[0].bw).toBe(79.4)
    expect(out.workouts[1]).toBe(wDiff)
    expect(out.workouts[2]).toBe(wOtherDay)
    expect(out.active.bw).toBe(79.4)
    // Original state untouched
    expect(S.workouts[0].bw).toBe(80.2)
    expect(S.active.bw).toBe(80.2)
  })

  it('returns the exact same reference when moving days, unchanged weight, invalid input, or no matches', () => {
    const S = {
      workouts: [{ id: 'w1', d: '2026-12-20', bw: 80.0, entries: [] }],
      active: null,
    }
    expect(syncEditedWorkoutBw(S, { oldDay: '2026-12-20', oldWeight: 80, newDay: '2026-12-19', newWeight: 79 })).toBe(S)
    expect(syncEditedWorkoutBw(S, { oldDay: '2026-12-20', oldWeight: 80, newDay: '2026-12-20', newWeight: 80 })).toBe(S)
    expect(syncEditedWorkoutBw(S, { oldDay: '2026-12-20', oldWeight: 0, newDay: '2026-12-20', newWeight: 79 })).toBe(S)
    expect(syncEditedWorkoutBw(S, { oldDay: '2026-12-20', oldWeight: 85, newDay: '2026-12-20', newWeight: 79 })).toBe(S)
  })
})

describe('BwSheet edit integration', () => {
  let host, root
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    useUI.setState({ sheets: [], toastMsg: '' })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => { useUI.getState().closeAll(); root.unmount() })
    host.remove()
  })

  it('syncs same-day workout.bw when editing an existing weigh-in, and never on logging a new weigh-in', () => {
    useStore.setState({
      S: {
        ...structuredClone(DEF),
        unit: 'kg',
        bodyweight: [{ d: '2026-12-20', w: 80.0, t: 1000, ins: [{ id: 'r1', at: '08:00', w: 80.0, t: 1000 }] }],
        workouts: [
          { id: 'w-old', d: '2026-10-01', bw: 80.0, entries: [] },
          { id: 'w-same', d: '2026-12-20', bw: 80.0, entries: [] },
        ],
        active: null,
      },
      user: null,
    })

    // 1. Editing r1 from 80.0 -> 78.5 updates w-same only, leaves w-old at 80.0
    bwSheet({ edit: { d: '2026-12-20', id: 'r1' } })
    const sh = useUI.getState().sheets.at(-1)
    act(() => root.render(React.createElement(React.Fragment, { key: sh.id }, sh.render(() => useUI.getState().closeSheet(sh.id)))))
    const input = host.querySelector('input[type="number"], input[inputmode="decimal"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    act(() => {
      setter.call(input, '78.5')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const saveBtn = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save')
    act(() => saveBtn.click())

    const afterEdit = useStore.getState().S
    expect(afterEdit.workouts.find(w => w.id === 'w-same').bw).toBe(78.5)
    expect(afterEdit.workouts.find(w => w.id === 'w-old').bw).toBe(80.0)

    // 2. Logging a brand-new weigh-in never alters historical workout.bw
    bwSheet()
    const sh2 = useUI.getState().sheets.at(-1)
    act(() => root.render(React.createElement(React.Fragment, { key: sh2.id }, sh2.render(() => useUI.getState().closeSheet(sh2.id)))))
    const input2 = host.querySelector('input[type="number"], input[inputmode="decimal"]')
    act(() => {
      setter.call(input2, '76.0')
      input2.dispatchEvent(new Event('input', { bubbles: true }))
      input2.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const saveBtn2 = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save')
    act(() => saveBtn2.click())

    const afterAdd = useStore.getState().S
    expect(afterAdd.workouts.find(w => w.id === 'w-same').bw).toBe(78.5)
    expect(afterAdd.workouts.find(w => w.id === 'w-old').bw).toBe(80.0)
  })
})
