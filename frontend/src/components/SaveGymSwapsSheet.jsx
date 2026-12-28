// Finish-time prompt offering to remember valid manual swaps on the active gym profile.
// Deliberately does NOT import `sheets.jsx` so `sheets.jsx` -> `SaveGymSwapsSheet.jsx` stays acyclic.
import { useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { EXIDX } from '../lib/exercises.ts'
import { exerciseNameText } from '../lib/format.ts'
import { applySavedGymSwaps, swapCollisionReason, withGymSwap } from '../lib/gym-swaps.js'
import { Button, Segmented } from './ui.jsx'

const keyOf = c => `${c.routineId || ''}|${c.fromId}`

export function displayName(S, id) {
  const ex = EXIDX[id] || (Array.isArray(S?.customEx) ? S.customEx.find(x => x && x.id === id) : null)
  return ex ? exerciseNameText(ex) : id
}

export function formatSwapCollision(S, blocked, toId) {
  if (!blocked) return ''
  switch (blocked.kind) {
    case 'same':
      return t('Pick a different exercise.')
    case 'mode':
      return t('Cardio and strength exercises cannot be swapped.')
    case 'in-routine':
      return t('{0} is already in {1}.', displayName(S, toId), blocked.routineName)
    case 'swap-collision':
      return t('{0} is already swapped into {1} from {2}.', displayName(S, toId), blocked.routineName, displayName(S, blocked.otherFromId))
    default:
      return t('Exercise not found.')
  }
}

export default function SaveGymSwapsSheet({ candidates = [], workoutId, onContinue, close }) {
  const S = useStore(s => s.S)
  const toast = useUI(s => s.toast)
  const [picked, setPicked] = useState(() => Object.fromEntries(candidates.map(c => [keyOf(c), false])))
  const [scopes, setScopes] = useState(() => Object.fromEntries(candidates.map(c => [keyOf(c), c.routineId || null])))
  const gymName = candidates[0]?.gymName || ''

  const buildDraftProfiles = (baseProfiles, nextPicked, nextScopes, excludeKey = null) => {
    let equipProfiles = baseProfiles
    for (const other of candidates) {
      const ok = keyOf(other)
      if (ok === excludeKey || !nextPicked[ok]) continue
      equipProfiles = withGymSwap({ equipProfiles }, other.gymId, other.fromId, other.toId, {
        routineId: nextScopes[ok] || null,
      })
    }
    return equipProfiles
  }

  const setChoice = (c, yes) => {
    const k = keyOf(c)
    if (yes) {
      const equipProfiles = buildDraftProfiles(S.equipProfiles, picked, scopes, k)
      const blocked = swapCollisionReason({ ...S, equipProfiles }, c.gymId, c.fromId, c.toId, {
        routineId: scopes[k] || null,
      })
      if (blocked) {
        toast(formatSwapCollision(S, blocked, c.toId))
        return
      }
      setPicked(p => ({ ...p, [k]: true }))
      return
    }

    const nextPicked = { ...picked, [k]: false }
    let firstBlocked = null
    let pruned = true
    while (pruned) {
      pruned = false
      for (const other of candidates) {
        const ok = keyOf(other)
        if (!nextPicked[ok]) continue
        const equipProfiles = buildDraftProfiles(S.equipProfiles, nextPicked, scopes, ok)
        const blocked = swapCollisionReason({ ...S, equipProfiles }, other.gymId, other.fromId, other.toId, {
          routineId: scopes[ok] || null,
        })
        if (blocked) {
          nextPicked[ok] = false
          if (!firstBlocked) firstBlocked = formatSwapCollision(S, blocked, other.toId)
          pruned = true
        }
      }
    }
    if (firstBlocked) toast(firstBlocked)
    setPicked(nextPicked)
  }

  const setScopeChoice = (c, nextVal) => {
    const k = keyOf(c)
    const nextScopes = { ...scopes, [k]: nextVal || null }
    if (picked[k]) {
      for (const other of candidates) {
        const ok = keyOf(other)
        if (!picked[ok]) continue
        const equipProfiles = buildDraftProfiles(S.equipProfiles, picked, nextScopes, ok)
        const blocked = swapCollisionReason({ ...S, equipProfiles }, other.gymId, other.fromId, other.toId, {
          routineId: nextScopes[ok] || null,
        })
        if (blocked) {
          toast(formatSwapCollision(S, blocked, other.toId))
          return
        }
      }
    }
    setScopes(nextScopes)
  }

  const done = () => {
    const accepted = candidates
      .filter(c => picked[keyOf(c)])
      .map(c => ({ ...c, routineId: scopes[keyOf(c)] || null }))
    if (accepted.length) {
      useStore.getState().update(s => { applySavedGymSwaps(s, workoutId, accepted) })
      useStore.getState().autoBackupNow()
    }
    close()
    if (typeof onContinue === 'function') onContinue(accepted)
  }

  return <>
    <h3>{t('Save swaps for {0}?', gymName)}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>
      {t('Next time you train at {0}, selected exercises will swap automatically. Your routines stay unchanged.', gymName)}
    </div>
    <div className="list" style={{ marginBottom: 16 }}>
      {candidates.map(c => {
        const k = keyOf(c)
        const fromName = displayName(S, c.fromId)
        const toName = displayName(S, c.toId)
        const showScopeToggle = !!(c.routineId && !c.scopeOnly && picked[k])
        return <div key={k}>
          <div className="lrow" style={{ gap: 10 }}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="tt">{fromName}</div>
              <div className="ss">→ {toName}</div>
              {c.scopeOnly && <div className="ss">{t('{0} only', c.routineName)}</div>}
              {c.previousToId && <div className="ss">{t('Replaces {0}', displayName(S, c.previousToId))}</div>}
            </div>
            <Segmented
              value={!!picked[k]}
              onChange={v => setChoice(c, v)}
              of={`${fromName} → ${toName}`}
              options={[{ value: false, label: t('No') }, { value: true, label: t('Yes') }]}
            />
          </div>
          {showScopeToggle && <div style={{ padding: '0 14px 10px' }}>
            <Segmented
              value={scopes[k] || ''}
              onChange={v => setScopeChoice(c, v)}
              of={`${fromName} → ${toName}`}
              options={[
                { value: c.routineId, label: t('{0} only', c.routineName) },
                { value: '', label: t('All routines') },
              ]}
            />
          </div>}
        </div>
      })}
    </div>
    <Button variant="primary" onClick={done}>{t('Continue')}</Button>
  </>
}
