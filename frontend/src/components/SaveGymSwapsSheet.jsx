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
  const [picked, setPicked] = useState(() => Object.fromEntries(candidates.map(c => [c.fromId, false])))
  const gymName = candidates[0]?.gymName || ''

  const setChoice = (c, yes) => {
    if (!yes) {
      setPicked(p => ({ ...p, [c.fromId]: false }))
      return
    }
    let equipProfiles = S.equipProfiles
    for (const other of candidates) {
      if (other.fromId !== c.fromId && picked[other.fromId]) {
        equipProfiles = withGymSwap({ equipProfiles }, other.gymId, other.fromId, other.toId)
      }
    }
    const blocked = swapCollisionReason({ ...S, equipProfiles }, c.gymId, c.fromId, c.toId)
    if (blocked) {
      toast(formatSwapCollision(S, blocked, c.toId))
      return
    }
    setPicked(p => ({ ...p, [c.fromId]: true }))
  }

  const done = () => {
    const accepted = candidates.filter(c => picked[c.fromId])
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
        const fromName = displayName(S, c.fromId)
        const toName = displayName(S, c.toId)
        return <div key={c.fromId} className="lrow" style={{ gap: 10 }}>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="tt">{fromName}</div>
            <div className="ss">→ {toName}</div>
            {c.previousToId && <div className="ss">{t('Replaces {0}', displayName(S, c.previousToId))}</div>}
          </div>
          <Segmented
            value={!!picked[c.fromId]}
            onChange={v => setChoice(c, v)}
            of={`${fromName} → ${toName}`}
            options={[{ value: false, label: t('No') }, { value: true, label: t('Yes') }]}
          />
        </div>
      })}
    </div>
    <Button variant="primary" onClick={done}>{t('Continue')}</Button>
  </>
}
