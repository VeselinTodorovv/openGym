// Per-gym exercise substitution editor (`S.equipProfiles[i].swaps = { [fromId]: toId }`).
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { EXIDX } from '../lib/exercises.js'
import { exerciseNameText } from '../lib/format.js'
import { activeGym, gymLabel, gymsOf } from '../lib/gym-inventory.js'
import { gymSwapsOf, swapCollisionReason, withGymSwap, withoutGymSwap } from '../lib/gym-swaps.js'
import { exercisePicker } from '../sheets.jsx'
import { Button } from './ui.jsx'
import Icon from './Icon.jsx'

const update = (...a) => useStore.getState().update(...a)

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

  const pickTarget = fromEx => {
    const p2 = exercisePicker(toEx => {
      const cur = useStore.getState().S
      const blocked = swapCollisionReason(cur, gym.id, fromEx.id, toEx.id)
      if (blocked) {
        toast(formatSwapCollision(cur, blocked, toEx.id))
        return
      }
      p2.close()
      update(s => { s.equipProfiles = withGymSwap(s, gym.id, fromEx.id, toEx.id) })
    }, { title: t('Replace with'), like: fromEx.id })
  }

  const addSwap = () => {
    const p1 = exercisePicker(fromEx => {
      p1.close()
      pickTarget(fromEx)
    }, { title: t('Exercise to replace') })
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
        return <div key={fromId} className="lrow" style={{ gap: 10 }}>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="tt">{fromName}</div>
            <div className="ss">→ {toName}</div>
          </div>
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
