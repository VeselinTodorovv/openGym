// Fork-owned collapsible wrapper for secondary settings inside ExConfig (`sheets.jsx`).
// Reuses existing `.fold` / `.fold-h` / `.fold-b` / `.tag` classes from `index.css` (0 CSS edits)
// and keeps children mounted with `hidden={!open}` so upstream ExConfig tests keep working and
// `focus-trap.js` skips collapsed controls automatically.
import { useState } from 'react'
import Icon from './Icon.jsx'
import { t } from '../lib/i18n.js'
import { EXIDX, isBodyweightEq } from '../lib/exercises.ts'
import { fmtNum } from '../lib/format.ts'
import { normalizeTempo } from '../lib/tempo.js'
import { cleanRepHold } from '../lib/rep-hold.ts'
import { exUnitPin } from '../lib/ex-unit.js'
import { isGymSplit } from '../lib/gym-split.js'
import { isBellEx, dbLoadFor, canHaveStack, stackOf } from '../lib/dumbbells.ts'
import { loadKindFor } from '../lib/plates.ts'
import { hasBarOverride, isNoBar } from '../lib/bar.ts'

export function formatSummaryPill(summary, max = 2) {
  const items = (Array.isArray(summary) ? summary : []).filter(Boolean)
  if (!items.length) return ''
  if (items.length <= max) return items.join(' · ')
  return `${items.slice(0, max).join(' · ')} +${items.length - max}`
}

export function setOptionsSummary({ ex, c, mode, cardio, bw, perSide, bandsOn, pyramid, failureChoice, backupsEditable, unit }) {
  const tokens = []
  if (c.nextRestOff === true || c.nextRestSec > 0) tokens.push(t('Next rest'))
  if (!cardio && (c.warmupRestOff === true || c.warmupRestSec > 0)) tokens.push(t('Warm-up rest'))
  if (!cardio && perSide && (c.sideRestOff === true || c.sideRestSec > 0)) tokens.push(t('Side rest'))
  if (!cardio && mode === 'time' && typeof c.autoHold === 'boolean') tokens.push(t('Auto-hold'))
  if (backupsEditable && (c.subs || []).filter(id => EXIDX[id]).length > 0) tokens.push(t('Backups'))
  if (!cardio && bw !== isBodyweightEq(ex.id)) tokens.push(t('Bodyweight'))
  if (bw && c.weight > 0) tokens.push(`+${fmtNum(c.weight)} ${unit}`)
  if (!cardio && mode !== 'distance' && perSide) tokens.push(t('Per side'))
  if (bandsOn) tokens.push(t('Bands'))
  if (!cardio && !pyramid && failureChoice && failureChoice !== 'none') tokens.push(t('Sets to failure'))
  if (pyramid) tokens.push(t('Pyramid sets'))
  const tempo = !cardio && mode === 'reps' ? normalizeTempo(c.tempo) : null
  if (tempo) tokens.push(`${t('Tempo')} ${tempo}`)
  const hold = !cardio && mode === 'reps' ? cleanRepHold(c.repHold) : 0
  if (hold > 0) tokens.push(`${t('Rep hold')} ${hold}s`)
  if (mode === 'reps' && bw && !(c.weight > 0) && c.repsMax > 0) tokens.push(t('Rep ceiling'))
  if (mode === 'reps' && !pyramid && c.intensifier?.type) {
    tokens.push(c.intensifier.type === 'dropset' ? t('Drop-set') : c.intensifier.type === 'cluster' ? t('Cluster') : t('Rest-pause'))
  }
  return tokens
}

export function equipmentSummary({ live, st, ex, c, mode, bw }) {
  const tokens = []
  if (isBellEx(ex) && !bw && mode !== 'cardio') {
    const dbl = dbLoadFor(st, { ...c, id: ex.id })
    if (dbl !== 'as') tokens.push(dbl === 'each' ? t('Each') : t('Both'))
  }
  const pin = exUnitPin(live, ex.id)
  if (pin) tokens.push(pin)
  if (isGymSplit(live, ex.id)) tokens.push(t('Per gym'))
  if (mode === 'reps') {
    const kindChanged = loadKindFor(st, { ...c, id: ex.id }) !== loadKindFor(null, { ...c, id: ex.id })
    if (kindChanged || hasBarOverride(st, ex.id) || isNoBar(st, ex.id)) {
      tokens.push(isNoBar(st, ex.id) ? t('No bar') : t('Plate loading'))
    }
    if (canHaveStack(ex) && !bw) {
      const stack = stackOf(st, ex.id)
      if (stack.length > 0) tokens.push(t('{0} stack', stack.length))
    }
  }
  return tokens
}

export default function SettingGroup({ title, summary = [], defaultOpen = false, testId, children }) {
  const [open, setOpen] = useState(defaultOpen)
  const pillText = formatSummaryPill(summary)
  return (
    <div className={'fold' + (open ? ' open' : '')} data-setting-group={testId}>
      <button type="button" className="fold-h" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
          <span style={{ flexShrink: 0 }}>{title}</span>
          {!open && pillText && (
            <span className="tag" data-setting-summary="true" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>
              {pillText}
            </span>
          )}
        </span>
        <Icon name={open ? 'chevronUp' : 'chevronDown'} />
      </button>
      <div className="fold-b" hidden={!open} style={{ paddingTop: 8 }}>
        {children}
      </div>
    </div>
  )
}
