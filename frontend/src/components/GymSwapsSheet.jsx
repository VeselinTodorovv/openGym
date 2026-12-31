// Per-gym and per-routine exercise substitution editor:
//   S.equipProfiles[i].swaps = { [fromId]: toId }
//   S.equipProfiles[i].routineSwaps = { [routineId]: { [fromId]: toId | null } }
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
import { gymRoutineSwapsOf, gymSwapsOf, swapCollisionReason, withGymSwap, withoutGymSwap } from '../lib/gym-swaps.js'
import { exercisePicker } from '../sheets.jsx'
import { displayName, formatSwapCollision } from './SaveGymSwapsSheet.jsx'
import { Thumb } from './Media.jsx'
import { Button, SelectRow } from './ui.jsx'
import Icon from './Icon.jsx'

const update = (...a) => useStore.getState().update(...a)
const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key)

export { displayName, formatSwapCollision }

export function routineSwapSources(S, gym, routineId = null) {
  const scoped = typeof routineId === 'string' && !!routineId
  const allRSwaps = scoped ? gymRoutineSwapsOf(gym) : {}
  const excluded = scoped
    ? (hasOwn(allRSwaps, routineId) ? allRSwaps[routineId] : {})
    : gymSwapsOf(gym)
  const isExcluded = id => hasOwn(excluded, id)
  const customEx = Array.isArray(S?.customEx)
    ? S.customEx.filter(e => e && typeof e.id === 'string' && e.id)
    : []
  const all = allExercises(S && typeof S === 'object' ? { ...S, customEx } : { customEx: [] })
  const byId = new Map(all.map(e => [e.id, e]))
  const routineEx = []
  const seen = new Set()

  if (Array.isArray(S?.routines)) {
    const list = scoped ? S.routines.filter(r => r && r.id === routineId) : S.routines
    for (const r of list) {
      if (!r || typeof r !== 'object' || !Array.isArray(r.ex)) continue
      for (const slot of r.ex) {
        if (!slot || typeof slot !== 'object' || typeof slot.id !== 'string' || !slot.id) continue
        if (isExcluded(slot.id) || seen.has(slot.id)) continue
        const ex = byId.get(slot.id)
        if (!ex) continue
        seen.add(slot.id)
        routineEx.push(ex)
      }
    }
  }

  const otherEx = all.filter(e => !seen.has(e.id) && !isExcluded(e.id))
  return { routineEx, otherEx }
}

function SourceExercisePicker({ gymId, routineId = null, onPick, onSuppress = null }) {
  const S = useStore(s => s.S)
  const gym = gymsOf(S).find(p => p.id === (gymId ?? S.activeEquipId)) || activeGym(S)
  const { routineEx, otherEx } = useMemo(() => routineSwapSources(S, gym, routineId), [S, gym, routineId])
  const globalSwaps = useMemo(() => gymSwapsOf(gym), [gym])
  const routine = useMemo(() => (
    routineId && Array.isArray(S?.routines) ? S.routines.find(r => r && r.id === routineId) || null : null
  ), [S, routineId])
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
  const routineHeading = routineId ? t('In {0}', routine?.name || t('Routine')) : t('In your routines')

  const pickRow = e => {
    const hasGlobal = !!(routineId && hasOwn(globalSwaps, e.id))
    return <div key={e.id} className="item tap-host">
      <Thumb ex={e} />
      <button type="button" className="grow item-open tap-main" onClick={() => onPick(e)}>
        <span className={`tt ${exerciseNameClass(e)}`}>{exerciseNameFor(e)}</span>
        <span className="ss capitalize">{t(MUSCLE_NAME[e.tg] || e.tg || e.bp)} · {t(e.eq)}</span>
        {hasGlobal && <span className="ss">{t('Currently → {0}', displayName(S, globalSwaps[e.id]))}</span>}
      </button>
      {hasGlobal && onSuppress ? (
        <Button size="sm" onClick={() => onSuppress(e)}>{t("Don't swap")}</Button>
      ) : (
        <Icon name="chevronRight" className="chev" aria-hidden="true" />
      )}
    </div>
  }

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
        <h4 className="sec">{routineHeading}</h4>
        <div className="list">{routineEx.map(pickRow)}</div>
        <div className="muted small" style={{ marginTop: 10 }}>{t('Search above to pick any exercise.')}</div>
      </> : <div className="empty">{t('Search above to pick any exercise.')}</div>
    ) : <>
      {routineMatches.length > 0 && <>
        <h4 className="sec">{routineHeading}</h4>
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
  const [scope, setScope] = useState('')
  const gym = gymsOf(S).find(p => p.id === (gymId ?? S.activeEquipId)) || activeGym(S)

  if (!gym) {
    return <>
      <h3>{t('Gym swaps')}</h3>
      <div className="empty">{t('Pick a gym')}</div>
      <Button variant="primary" onClick={close}>{t('Done')}</Button>
    </>
  }

  const label = gymLabel(gym)
  const routines = Array.isArray(S?.routines) ? S.routines.filter(r => r && typeof r.id === 'string' && r.id) : []
  const activeScope = scope && routines.some(r => r.id === scope) ? scope : ''
  const activeRoutine = activeScope ? routines.find(r => r.id === activeScope) : null
  const globalSwaps = gymSwapsOf(gym)
  const allRoutineSwaps = gymRoutineSwapsOf(gym)
  const globalEntries = Object.entries(globalSwaps)
  const knownRids = new Set(routines.map(r => r.id))

  const routineSections = routines
    .filter(r => hasOwn(allRoutineSwaps, r.id))
    .map(r => ({ routine: r, entries: Object.entries(allRoutineSwaps[r.id]) }))
  const orphanEntries = Object.entries(allRoutineSwaps)
    .filter(([rid]) => !knownRids.has(rid))
    .flatMap(([rid, map]) => Object.entries(map).map(([fromId, toId]) => ({ rid, fromId, toId })))

  const remove = (fromId, routineId = null) => {
    update(s => { s.equipProfiles = withoutGymSwap(s, gym.id, fromId, { routineId }) })
  }

  const suppress = (fromId, routineId) => {
    const cur = useStore.getState().S
    const blocked = swapCollisionReason(cur, gym.id, fromId, null, { routineId })
    if (blocked) {
      toast(formatSwapCollision(cur, blocked, fromId))
      return false
    }
    update(s => { s.equipProfiles = withGymSwap(s, gym.id, fromId, null, { routineId }) })
    return true
  }

  const pickTarget = (fromId, currentToId = null, routineId = null) => {
    const p2 = exercisePicker(toEx => {
      const cur = useStore.getState().S
      const blocked = swapCollisionReason(cur, gym.id, fromId, toEx.id, { routineId })
      if (blocked) {
        toast(formatSwapCollision(cur, blocked, toEx.id))
        return
      }
      p2.close()
      if (toEx.id === currentToId) return
      update(s => { s.equipProfiles = withGymSwap(s, gym.id, fromId, toEx.id, { routineId }) })
    }, { title: t('Replace with'), like: fromId })
  }

  const addSwap = () => {
    const rid = activeScope || null
    const p1 = useUI.getState().openSheet(() => (
      <SourceExercisePicker
        gymId={gym.id}
        routineId={rid}
        onPick={fromEx => {
          p1.close()
          pickTarget(fromEx.id, null, rid)
        }}
        onSuppress={rid ? fromEx => {
          if (suppress(fromEx.id, rid)) p1.close()
        } : null}
      />
    ))
  }

  const swapRow = (fromId, toId, { routineId = null, editable = true } = {}) => {
    const fromName = displayName(S, fromId)
    const sub = toId === null
      ? (hasOwn(globalSwaps, fromId)
        ? t("Don't swap (overrides {0})", displayName(S, globalSwaps[fromId]))
        : t("Don't swap"))
      : `→ ${displayName(S, toId)}`
    const overridesGlobal = !!(editable && routineId && toId !== null && hasOwn(globalSwaps, fromId))
    return <div key={`${routineId || ''}:${fromId}`} className="item tap-host" style={{ gap: 10 }}>
      {editable ? <>
        <button type="button" className="grow item-open tap-main" onClick={() => pickTarget(fromId, toId, routineId)}>
          <span className="tt">{fromName}</span>
          <span className="ss">{sub}</span>
          {overridesGlobal && <span className="ss dim" data-overrides-global="true">{t('Overrides All routines')}</span>}
        </button>
        <Icon name="chevronRight" className="chev" aria-hidden="true" />
      </> : (
        <div className="grow item-open">
          <span className="tt">{fromName}</span>
          <span className="ss">{sub}</span>
        </div>
      )}
      <button
        type="button"
        className="iconbtn"
        aria-label={t('Remove {0}', fromName)}
        onClick={() => remove(fromId, routineId)}
      >
        <Icon name="trash" />
      </button>
    </div>
  }

  const scopedEntries = activeScope && hasOwn(allRoutineSwaps, activeScope)
    ? Object.entries(allRoutineSwaps[activeScope])
    : []
  const scopedOverridden = activeScope && hasOwn(allRoutineSwaps, activeScope)
    ? allRoutineSwaps[activeScope]
    : {}
  const inheritedEntries = []
  if (activeRoutine && Array.isArray(activeRoutine.ex)) {
    const seen = new Set()
    for (const slot of activeRoutine.ex) {
      const id = slot?.id
      if (typeof id !== 'string' || !id || seen.has(id)) continue
      seen.add(id)
      if (hasOwn(globalSwaps, id) && !hasOwn(scopedOverridden, id)) {
        inheritedEntries.push([id, globalSwaps[id]])
      }
    }
  }

  const hasAnyGlobalView = globalEntries.length > 0 || routineSections.length > 0 || orphanEntries.length > 0
  const showGlobalHeading = routineSections.length > 0 || orphanEntries.length > 0

  return <>
    <h3>{t('Gym swaps')} · {label}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>
      {t('When you start a workout at {0}, these exercises swap automatically without changing your routines.', label)}
    </div>
    {routines.length > 0 && <div className="sect-b" style={{ marginBottom: 12 }}>
      <SelectRow
        title={t('Scope')}
        sheetTitle={t('Swap scope')}
        value={activeScope}
        onChange={setScope}
        options={[
          { value: '', label: t('All routines') },
          ...routines.map(r => ({ value: r.id, label: r.name || t('Routine') })),
        ]}
      />
    </div>}
    {!activeScope ? (
      hasAnyGlobalView ? <>
        {globalEntries.length > 0 && <>
          {showGlobalHeading && <h4 className="sec">{t('All routines')}</h4>}
          <div className="list" style={{ marginBottom: 12 }}>
            {globalEntries.map(([fromId, toId]) => swapRow(fromId, toId))}
          </div>
        </>}
        {routineSections.map(({ routine, entries }) => <div key={routine.id}>
          <h4 className="sec">{routine.name || t('Routine')}</h4>
          <div className="list" style={{ marginBottom: 12 }}>
            {entries.map(([fromId, toId]) => swapRow(fromId, toId, { routineId: routine.id }))}
          </div>
        </div>)}
        {orphanEntries.length > 0 && <>
          <h4 className="sec">{t('Removed routine')}</h4>
          <div className="list" style={{ marginBottom: 12 }}>
            {orphanEntries.map(({ rid, fromId, toId }) => swapRow(fromId, toId, { routineId: rid, editable: false }))}
          </div>
        </>}
      </> : <div className="empty" style={{ marginBottom: 12 }}>{t('No swaps for this gym yet.')}</div>
    ) : <>
      <h4 className="sec">{activeRoutine?.name || t('Routine')}</h4>
      {scopedEntries.length > 0 ? (
        <div className="list" style={{ marginBottom: 12 }}>
          {scopedEntries.map(([fromId, toId]) => swapRow(fromId, toId, { routineId: activeScope }))}
        </div>
      ) : (
        <div className="empty" style={{ marginBottom: 12 }}>{t('No swaps for {0} yet.', activeRoutine?.name || t('Routine'))}</div>
      )}
      {inheritedEntries.length > 0 && <>
        <h4 className="sec">{t('From All routines')}</h4>
        <div className="list" style={{ marginBottom: 12 }}>
          {inheritedEntries.map(([fromId, toId]) => {
            const fromName = displayName(S, fromId)
            return <div key={fromId} className="item tap-host" style={{ gap: 10 }}>
              <button type="button" className="grow item-open tap-main" onClick={() => pickTarget(fromId, null, activeScope)}>
                <span className="tt">{fromName}</span>
                <span className="ss">→ {displayName(S, toId)}</span>
              </button>
              <Button size="sm" onClick={() => suppress(fromId, activeScope)}>{t("Don't swap")}</Button>
            </div>
          })}
        </div>
      </>}
    </>}
    <Button icon="plus" onClick={addSwap} style={{ marginBottom: 8 }}>{t('Add swap')}</Button>
    <Button variant="primary" onClick={close}>{t('Done')}</Button>
  </>
}

export const openGymSwapsSheet = gymId =>
  useUI.getState().openSheet(close => <GymSwapsSheet gymId={gymId} close={close} />)
