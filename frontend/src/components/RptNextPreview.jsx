import { useEffect, useId, useState } from 'react'
import { t } from '../lib/i18n.js'
import { fmtNum } from '../lib/format.js'
import Icon from './Icon.jsx'

export function formatRptPreviewTarget(preview) {
  if (!preview) return ''
  const { weight, reps, sets, unit, perSide, hasLoad } = preview
  const repText = perSide && reps > 0
    ? `${t('{0}/side', fmtNum(reps / 2))} (${reps})`
    : reps > 0 ? String(reps) : ''
  if (hasLoad) {
    const loadText = `${fmtNum(weight)}\u00a0${unit}`
    return repText ? `${loadText} × ${repText}` : loadText
  }
  if (sets > 0 && repText) return `${sets} × ${repText}`
  return repText
}

export default function RptNextPreview({ preview, entryIdx }) {
  const [open, setOpen] = useState(false)
  const reasonId = useId()
  const resetKey = preview ? `${entryIdx}:${preview.routineId}:${preview.slotIdx}:${preview.entryId}` : ''
  useEffect(() => { setOpen(false) }, [resetKey])
  if (!preview) return null

  const warn = preview.kind === 'deload'
  const targetText = formatRptPreviewTarget(preview)

  return (
    <div className={'rpt-next-preview' + (warn ? ' warn' : '')} data-testid="rpt-next-preview">
      <button
        type="button"
        className="rpt-next-btn"
        aria-expanded={open}
        aria-controls={open ? reasonId : undefined}
        onClick={() => setOpen(v => !v)}
      >
        <span className="rpt-next-main">
          <span className="rpt-next-lbl">{t('Next time (as things stand):')}</span>{' '}
          <strong className="rpt-next-val">{targetText}</strong>
        </span>
        <Icon name={open ? 'chevronUp' : 'chevronDown'} className="rpt-next-chev" />
      </button>
      {open && <div id={reasonId} className="rpt-next-why">{t(...preview.why)}</div>}
    </div>
  )
}
