// Compact FinishSummary row listing training block targets newly hit in this workout.
// Deliberately does NOT import `sheets.jsx` so `sheets.jsx` -> `BlockTargetsHitRow.jsx` stays acyclic.
import { workoutBlockHits } from '../lib/blocks.js'
import { fmtNum } from '../lib/format.ts'
import { t } from '../lib/i18n.js'
import { blockExerciseName } from './BlocksCard.jsx'
import Icon from './Icon.jsx'

function formatHit(hit, unit) {
  if (!hit) return ''
  if (hit.sided) {
    return `L ${fmtNum(hit.L.w)}×${hit.L.r} / R ${fmtNum(hit.R.w)}×${hit.R.r} ${unit}`
  }
  const rpe = hit.rpe != null ? ` @ RPE ${fmtNum(hit.rpe)}` : ''
  return `${fmtNum(hit.w)} ${unit} × ${hit.r}${rpe}`
}

export default function BlockTargetsHitRow({ st, w }) {
  const hits = workoutBlockHits(st, w)
  if (!hits.length) return null
  return (
    <div style={{ textAlign: 'start', marginBottom: 12 }} data-block-targets-hit>
      {hits.map(({ block, target, result }) => (
        <div
          key={`${block.id}:${target.id}`}
          className="small accent row"
          style={{ gap: 6, alignItems: 'flex-start' }}
          data-block-hit-target={target.id}
        >
          <Icon name="target" style={{ fontSize: 'var(--fs-footnote)', marginTop: 2, flex: 'none' }} />
          <span>{t('Block target hit:')} {blockExerciseName(st, target.exId)} · {formatHit(result.hit, result.unit)} ({block.name})</span>
        </div>
      ))}
    </div>
  )
}
