// Compact active-gym switcher pill for Home and StartChooser (shown only when 2+ gyms exist).
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { activeGym, gymLabel, gymsOf, reRoundOpenSets, switchGym } from '../lib/gym-inventory.js'
import { gymSwapsOf } from '../lib/gym-swaps.js'
import { menuSheet } from '../sheets.jsx'
import { openGymSwapsSheet } from './GymSwapsSheet.jsx'
import Icon from './Icon.jsx'

export default function GymPill() {
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const toast = useUI(s => s.toast)
  const gyms = gymsOf(S)
  if (gyms.length < 2) return null

  const gym = activeGym(S)
  const label = gym ? gymLabel(gym) : t('Pick a gym')
  const swapCount = gym ? Object.keys(gymSwapsOf(gym)).length : 0

  const selectGym = g => {
    if (!g || g.id === gym?.id) return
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

  return <div style={{ display: 'flex', marginBottom: 8 }}>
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
