// Per-gym exercise substitution editor (`S.equipProfiles[i].swaps = { [fromId]: toId }`).
import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t, exerciseNameFor, exerciseNameClass } from '../lib/i18n.js'
import { allExercises, warmSearch } from '../lib/exercises.ts'
import { searchWithBrands } from '../lib/brand-search.js'
import { fmtNum, exCount } from '../lib/format.ts'
import { MUSCLE_NAME } from '../lib/muscles.ts'
import { useSheetKeyboard } from '../lib/use-sheet-keyboard.js'
import { useAutoMore } from '../lib/use-auto-more.js'
import { activeGym, gymLabel, gymsOf } from '../lib/gym-inventory.ts'
import { gymSwapsOf, swapCollisionReason, withGymSwap, withoutGymSwap } from '../lib/gym-swaps.js'
import { exercisePicker } from '../sheets.jsx'
import { displayName, formatSwapCollision } from './SaveGymSwapsSheet.jsx'
import { Thumb } from './Media.jsx'
import { Button } from './ui.jsx'
import Icon from './Icon.jsx'

const update = (...a) => useStore.getState().update(...a)

export { displayName, formatSwapCollision }

export function routineSwapSources(S, gym) {
  const swapped = gymSwapsOf(gym)
  const hasOwn = id => Object.prototype.hasOwnProperty.call(swapped, id)
  const customEx = Array.isArray(S?.customEx)
    ? S.customEx.filter(e => e && typeof e.id === 'string' && e.id)
    : []
  const all = allExercises(S && typeof S === 'object' ? { ...S, customEx } : { customEx: [] })
  const byId = new Map(all.map(e => [e.id, e]))
  const routineEx = []
  const seen = new Set()

  if (Array.isArray(S?.routines)) {
    for (const r of S.routines) {
      if (!r || typeof r !== 'object' || !Array.isArray(r.ex)) continue
      for (const slot of r.ex) {
        if (!slot || typeof slot !== 'object' || typeof slot.id !== 'string' || !slot.id) continue
        if (hasOwn(slot.id) || seen.has(slot.id)) continue
        const ex = byId.get(slot.id)
        if (!ex) continue
        seen.add(slot.id)
        routineEx.push(ex)
      }
    }
  }

  const otherEx = all.filter(e => !seen.has(e.id) && !hasOwn(e.id))
  return { routineEx, otherEx }
}

function SourceExercisePicker({ gymId, onPick }) {
  const S = useStore(s => s.S)
  const gym = gymsOf(S).find(p => p.id === (gymId ?? S.activeEquipId)) || activeGym(S)
  const { routineEx, otherEx } = useMemo(() => routineSwapSources(S, gym), [S, gym])
  const [q, setQ] = useState('')
  const [shown, setShown] = useState(50)
  const searchRef = useRef(null)
  const onSearchFocus = useSheetKeyboard(searchRef)
  const moreRef = useAutoMore(() => setShown(s => s + 50))

  useEffect(() => { warmSearch([...routineEx, ...otherEx]) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const trimmed = q.trim()
  const routineMatches = trimmed ? searchWithBrands(routineEx, S, trimmed) : routineEx
  const otherMatches = trimmed ? searchWithBrands(otherEx, S, trimmed) : []
  const total = routineMatches.length + otherMatches.length

  const pickRow = e => <div key={e.id} className="item tap-host">
    <Thumb ex={e} />
    <button type="button" className="grow item-open tap-main" onClick={() => onPick(e)}>
      <span className={`tt ${exerciseNameClass(e)}`}>{exerciseNameFor(e)}</span>
      <span className="ss capitalize">{t(MUSCLE_NAME[e.tg] || e.tg || e.bp)} · {t(e.eq)}</span>
    </button>
    <Icon name="chevronRight" className="chev" aria-hidden="true" />
  </div>

  return <>
    <h3>{t('Exercise to replace')}</h3>
    <div className="picker-search">
      <div className="search-row">
        <div className={'search' + (trimmed ? ' has-count' : '') + (q ? ' has-clear' : '')}>
          <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
          <input
            ref={searchRef}
            className="input"
            placeholder={t('Search {0} exercises…', routineEx.length + otherEx.length)}
            value={q}
            onFocus={onSearchFocus}
            onChange={e => { setQ(e.target.value); setShown(50) }}
          />
          {trimmed && <span className="search-count" role="status" aria-label={exCount(total)}>{fmtNum(total)}</span>}
          {q && <button type="button" className="clear" onClick={() => { setQ(''); setShown(50) }} aria-label={t('Clear')}><Icon name="xmark" /></button>}
        </div>
      </div>
    </div>
    {!trimmed ? (
      routineEx.length > 0 ? <>
        <h4 className="sec">{t('In your routines')}</h4>
        <div className="list">{routineEx.map(pickRow)}</div>
        <div className="muted small" style={{ marginTop: 10 }}>{t('Search above to pick any exercise.')}</div>
      </> : <div className="empty">{t('Search above to pick any exercise.')}</div>
    ) : <>
      {routineMatches.length > 0 && <>
        <h4 className="sec">{t('In your routines')}</h4>
        <div className="list">{routineMatches.map(pickRow)}</div>
      </>}
      {otherMatches.length > 0 && <>
        <h4 className="sec">{routineMatches.length ? t('All other exercises') : t('All exercises')}</h4>
        <div className="list">{otherMatches.slice(0, shown).map(pickRow)}</div>
        {otherMatches.length > shown && <><div style={{ height: 8 }} /><Button ref={moreRef} onClick={() => setShown(s => s + 50)}>{t('Show more')}</Button></>}
      </>}
      {total === 0 && <div className="empty">{t('No match')}</div>}
    </>}
  </>
}

export function GymSwapsSheet({ gymId, close }) {
  const S = useStore(s => s.S)
  const toast = useUI(s => s.toast)
  const gym = gymsOf(S).find(p => p.id === (gymId ?? S.activeEquipId)) || activeGym(S)

  if (!gym) {
    return <>
      <h3>{t('Gym swaps')}</h3>
      <div className="empty">{t('Pick a gym')}</div>
      <Button variant="primary" onClick={close}>{t('Done')}</Button>
    </>
  }

  const label = gymLabel(gym)
  const entries = Object.entries(gymSwapsOf(gym))

  const remove = fromId => {
    update(s => { s.equipProfiles = withoutGymSwap(s, gym.id, fromId) })
  }

  const pickTarget = (fromId, currentToId = null) => {
    const p2 = exercisePicker(toEx => {
      const cur = useStore.getState().S
      const blocked = swapCollisionReason(cur, gym.id, fromId, toEx.id)
      if (blocked) {
        toast(formatSwapCollision(cur, blocked, toEx.id))
        return
      }
      p2.close()
      if (toEx.id === currentToId) return
      update(s => { s.equipProfiles = withGymSwap(s, gym.id, fromId, toEx.id) })
    }, { title: t('Replace with'), like: fromId })
  }

  const addSwap = () => {
    const p1 = useUI.getState().openSheet(() => (
      <SourceExercisePicker
        gymId={gym.id}
        onPick={fromEx => {
          p1.close()
          pickTarget(fromEx.id)
        }}
      />
    ))
  }

  return <>
    <h3>{t('Gym swaps')} · {label}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>
      {t('When you start a workout at {0}, these exercises swap automatically without changing your routines.', label)}
    </div>
    {entries.length > 0 ? <div className="list" style={{ marginBottom: 12 }}>
      {entries.map(([fromId, toId]) => {
        const fromName = displayName(S, fromId)
        const toName = displayName(S, toId)
        return <div key={fromId} className="item tap-host" style={{ gap: 10 }}>
          <button type="button" className="grow item-open tap-main" onClick={() => pickTarget(fromId, toId)}>
            <span className="tt">{fromName}</span>
            <span className="ss">→ {toName}</span>
          </button>
          <Icon name="chevronRight" className="chev" aria-hidden="true" />
          <button
            type="button"
            className="iconbtn"
            aria-label={t('Remove {0}', fromName)}
            onClick={() => remove(fromId)}
          >
            <Icon name="trash" />
          </button>
        </div>
      })}
    </div> : <div className="empty" style={{ marginBottom: 12 }}>{t('No swaps for this gym yet.')}</div>}
    <Button icon="plus" onClick={addSwap} style={{ marginBottom: 8 }}>{t('Add swap')}</Button>
    <Button variant="primary" onClick={close}>{t('Done')}</Button>
  </>
}

export const openGymSwapsSheet = gymId =>
  useUI.getState().openSheet(close => <GymSwapsSheet gymId={gymId} close={close} />)
