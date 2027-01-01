// @vitest-environment happy-dom
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { EXIDX } from '../lib/exercises.ts'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { withExUnit } from '../lib/ex-unit.js'
import { withExGym } from '../lib/gym-split.js'
import { withLoadKind } from '../lib/plates.ts'
import { withStack } from '../lib/dumbbells.ts'
import { exConfigSheet } from '../sheets.jsx'
import { bindUI } from './ui.jsx'
import SettingGroup, { formatSummaryPill } from './SettingGroup.jsx'

const BENCH = '0025'      // barbell bench press
const FLY = '0596'        // lever seated fly (canHaveStack)
const BIKE = '2138'       // cardio

const mounted = []
function mount(node) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push([root, host])
  act(() => root.render(node))
  return host
}
function mountTopSheet() {
  const sheet = useUI.getState().sheets.at(-1)
  return mount(sheet.render(() => useUI.getState().closeSheet(sheet.id)))
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  bindUI(useUI)
  useUI.setState({ sheets: [], toastMsg: '' })
  useStore.setState({ S: structuredClone(DEF), user: null })
  document.body.innerHTML = ''
})
afterEach(() => {
  act(() => { mounted.splice(0).forEach(([root, host]) => { root.unmount(); host.remove() }) })
})

describe('SettingGroup', () => {
  it('defaults closed with hidden mounted body, toggles open/closed, and caps summary pills', () => {
    expect(formatSummaryPill([])).toBe('')
    expect(formatSummaryPill(['A', 'B'])).toBe('A · B')
    expect(formatSummaryPill(['A', 'B', 'C', 'D'])).toBe('A · B +2')

    const host = mount(
      <SettingGroup testId="demo" title="More options" summary={['One', 'Two', 'Three']}>
        <button type="button" data-inner="true">Inner</button>
      </SettingGroup>
    )
    const toggle = host.querySelector('button.fold-h')
    const body = host.querySelector('.fold-b')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(body.hidden).toBe(true)
    expect(host.querySelector('[data-inner="true"]')).toBeTruthy()
    expect(host.querySelector('[data-setting-summary="true"]').textContent).toBe('One · Two +1')

    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(body.hidden).toBe(false)
    expect(host.querySelector('[data-setting-summary="true"]')).toBeNull()

    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(body.hidden).toBe(true)
    expect(host.querySelector('[data-setting-summary="true"]').textContent).toBe('One · Two +1')
  })
})

describe('ExConfig progressive disclosure', () => {
  it('closes both drawers by default with no summary pills on a default slot while keeping controls mounted', () => {
    exConfigSheet(EXIDX[BENCH], { sets: 3, reps: 8, weight: 60, mode: 'reps' }, vi.fn())
    const host = mountTopSheet()
    const g1 = host.querySelector('[data-setting-group="set-options"]')
    const g2 = host.querySelector('[data-setting-group="equipment"]')
    expect(g1).toBeTruthy()
    expect(g2).toBeTruthy()
    expect(g1.querySelector('button.fold-h').getAttribute('aria-expanded')).toBe('false')
    expect(g2.querySelector('button.fold-h').getAttribute('aria-expanded')).toBe('false')
    expect(g1.querySelector('.fold-b').hidden).toBe(true)
    expect(g2.querySelector('.fold-b').hidden).toBe(true)
    expect(g1.querySelector('[data-setting-summary="true"]')).toBeNull()
    expect(g2.querySelector('[data-setting-summary="true"]')).toBeNull()
    // Controls remain mounted inside hidden fold-b for upstream test compatibility
    expect(g1.textContent).toContain('Rest before the next exercise')
    expect(g2.textContent).toContain('Weight unit')
    // Negative text leak guard: default summaries never mention "Weight means" or "Weight stack"
    expect(g2.querySelector('button.fold-h').textContent).not.toMatch(/Weight means|Weight stack/)
  })

  it('shows capped non-default summary pills for Drawer 1 (More set options)', () => {
    exConfigSheet(
      EXIDX[BENCH],
      {
        sets: 3,
        reps: 10,
        weight: 60,
        mode: 'reps',
        nextRestSec: 90,
        side: true,
        tempo: '3-1-1-0',
        repHold: 3,
        subs: ['0047'],
        intensifier: { type: 'dropset', count: 1, pct: 20 },
      },
      vi.fn(),
      null,
      null,
      null,
      null,
      undefined,
      { backups: true }
    )
    const host = mountTopSheet()
    const pill = host.querySelector('[data-setting-group="set-options"] [data-setting-summary="true"]').textContent
    expect(pill).toBe('Next rest · Backups +4')
  })

  it('shows non-default summary pills for Drawer 2 (Equipment & gym)', () => {
    useStore.setState(s => ({
      S: {
        ...s.S,
        equipProfiles: [{ id: 'g1', name: 'Main' }],
        exUnit: withExUnit({}, FLY, 'lb', 1),
        exGym: withExGym({}, FLY, { split: true }),
        loadKind: withLoadKind({}, FLY, 'single'),
        stackWeights: withStack({ unit: 'lb' }, FLY, [10, 20, 30]),
      },
    }))
    exConfigSheet(EXIDX[FLY], { sets: 3, reps: 10, weight: 40, mode: 'reps' }, vi.fn())
    const host = mountTopSheet()
    const g2 = host.querySelector('[data-setting-group="equipment"]')
    expect(g2.querySelector('[data-setting-summary="true"]').textContent).toBe('lb · Per gym +2')
  })

  it('hides Equipment & gym completely in cardio mode', () => {
    exConfigSheet(EXIDX[BIKE], { sets: 1, min: 20, speed: 8, mode: 'cardio' }, vi.fn())
    const host = mountTopSheet()
    expect(host.querySelector('[data-setting-group="set-options"]')).toBeTruthy()
    expect(host.querySelector('[data-setting-group="equipment"]')).toBeNull()
  })

  it('pins Save in .mk-foot as the last child below Replace exercise and Remove from routine', () => {
    exConfigSheet(EXIDX[BENCH], { sets: 3, reps: 8, weight: 60, mode: 'reps' }, vi.fn(), vi.fn(), null, null, vi.fn())
    const host = mountTopSheet()
    const foot = host.querySelector('.mk-foot')
    expect(foot).toBeTruthy()
    expect(foot.style.zIndex).toBe('3')
    expect(host.lastElementChild).toBe(foot)
    expect(foot.textContent.trim()).toBe('Save')
    const btns = [...host.querySelectorAll('button')].map(b => b.textContent.trim())
    const replaceIdx = btns.indexOf('Replace exercise')
    const removeIdx = btns.indexOf('Remove from routine')
    const saveIdx = btns.indexOf('Save')
    expect(replaceIdx).toBeGreaterThan(-1)
    expect(removeIdx).toBeGreaterThan(replaceIdx)
    expect(saveIdx).toBeGreaterThan(removeIdx)
  })

  it('unsticks .mk-foot while Note is focused and commits Save reliably without blur-click race', () => {
    const onSave = vi.fn()
    exConfigSheet(EXIDX[BENCH], { sets: 3, reps: 8, weight: 60, mode: 'reps', note: 'Old' }, onSave)
    const host = mountTopSheet()
    const note = host.querySelector('textarea')
    const foot = host.querySelector('.mk-foot')
    const saveBtn = foot.querySelector('button')
    expect(foot.style.position).toBe('')
    expect(foot.style.zIndex).toBe('3')

    act(() => {
      note.focus()
      note.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    })
    expect(foot.style.position).toBe('static')
    expect(foot.style.zIndex).toBe('3')
    expect(note.style.scrollMarginBottom).toBe('84px')

    // Type a new note and immediately press Save while Note still has focus
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    act(() => {
      setter.call(note, 'Updated cue')
      note.dispatchEvent(new Event('input', { bubbles: true }))
      note.dispatchEvent(new Event('change', { bubbles: true }))
      const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      saveBtn.dispatchEvent(md)
      expect(md.defaultPrevented).toBe(true)
      saveBtn.click()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0].note).toBe('Updated cue')
  })
})
