// Compact active-gym switcher pill for Home and StartChooser (shown only when 2+ gyms exist),
// plus the shared active-workout gym switch confirmation helper.
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { activeGym, gymLabel, gymsOf, reRoundOpenSets, switchGym } from '../lib/gym-inventory.ts'
import { gymSwapCount, reResolveWorkoutForGym } from '../lib/gym-swaps.js'
import { activeSeason } from '../lib/seasonal.js'
import { confirmSheet, menuSheet } from '../sheets.jsx'
import { displayName, openGymSwapsSheet } from './GymSwapsSheet.jsx'
import Icon from './Icon.jsx'

function lockedHoldIndices() {
  const ui = useUI.getState()
  const locked = new Set()
  for (const idx of [ui.work?.owner?.idx, ui.countIn?.owner?.idx]) {
    if (Number.isInteger(idx)) locked.add(idx)
  }
  return locked
}

export function gymSwitchMessage(swaps, S) {
  const base = t('Sets you haven’t done yet move onto the plates, dumbbells and stacks there.')
  if (!swaps?.length) return base
  return <>
    <div>{base}</div>
    <div style={{ marginTop: 10 }}>
      <div style={{ fontWeight: 600 }}>{t('Will swap:')}</div>
      {swaps.map(x => (
        <div key={`${x.index}:${x.fromId}:${x.toId}`}>
          {displayName(S, x.fromId)} → {displayName(S, x.toId)}
        </div>
      ))}
    </div>
  </>
}

export function askSwitchActiveGym(g, currentGym = activeGym(useStore.getState().S)) {
  if (!g || g.id === currentGym?.id) return
  const st = useStore.getState().S
  const live = st?.active && !st.active.editingWorkoutId && !st.active.backfill
  const prevGymId = live ? (st.active.gym?.id ?? activeGym(st)?.id) : null
  const { swaps } = live ? reResolveWorkoutForGym(st.active, st, g, { lockedIndices: lockedHoldIndices(), prevGymId }) : { swaps: [] }
  confirmSheet({
    title: t('Switch to {0}?', gymLabel(g)),
    message: gymSwitchMessage(swaps, st),
    confirmText: t('Switch'),
    onConfirm: () => {
      const locked = lockedHoldIndices()
      useStore.getState().update(s => {
        const liveBefore = s.active && !s.active.editingWorkoutId && !s.active.backfill
        const fromGymId = liveBefore ? (s.active.gym?.id ?? activeGym(s)?.id) : null
        if (switchGym(s, g.id)) {
          const nextGym = activeGym(s) || gymsOf(s).find(p => p.id === g.id) || g
          if (s.active && !s.active.editingWorkoutId && !s.active.backfill) {
            s.active = reResolveWorkoutForGym(s.active, s, nextGym, { lockedIndices: locked, prevGymId: fromGymId }).active
          }
          reRoundOpenSets(s)
        }
      })
      useUI.getState().toast(t('Using {0} equipment', gymLabel(g)))
    },
  })
}

export default function GymPill() {
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const toast = useUI(s => s.toast)
  const gyms = gymsOf(S)
  if (gyms.length < 2) return null

  const gym = activeGym(S)
  const label = gym ? gymLabel(gym) : t('Pick a gym')
  const swapCount = gym ? gymSwapCount(gym, S.routines) : 0

  const selectGym = g => {
    if (!g || g.id === gym?.id) return
    if (S.active && !S.active.editingWorkoutId && !S.active.backfill) {
      askSwitchActiveGym(g, gym)
      return
    }
    update(s => {
      if (switchGym(s, g.id) && s.active && !s.active.editingWorkoutId && !s.active.backfill) {
        reRoundOpenSets(s)
      }
    })
    toast(t('Using {0} equipment', gymLabel(g)))
  }

  const openMenu = () => menuSheet({
    title: t('Gym'),
    sections: [
      {
        items: gyms.map(g => ({
          icon: 'house',
          label: gymLabel(g),
          on: g.id === gym?.id,
          onClick: () => selectGym(g),
        })),
      },
      gym && {
        items: [{
          icon: 'swap',
          chevron: true,
          label: t('Gym swaps'),
          sub: swapCount === 1
            ? t('1 swap at {0}', label)
            : swapCount > 1
              ? t('{0} swaps at {1}', swapCount, label)
              : t('Swap exercises automatically at {0}', label),
          onClick: () => openGymSwapsSheet(gym.id),
        }],
      },
    ].filter(Boolean),
  })

  return <div style={{ display: 'flex', marginBottom: activeSeason(S) === 'christmas' ? 28 : 10, position: 'relative', zIndex: 2 }}>
    <button
      type="button"
      className="chip ichip nocap"
      aria-label={t('Gym: {0}', label)}
      onClick={openMenu}
      style={{ maxWidth: '100%' }}
    >
      <Icon name="house" />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
      {swapCount > 0 && <span className="dim">({swapCount})</span>}
      <Icon name="chevronDown" />
    </button>
  </div>
}
