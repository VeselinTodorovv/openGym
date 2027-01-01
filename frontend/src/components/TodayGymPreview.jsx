// Compact WYSIWYG preview for StartChooser's Today card showing active-gym resolved
// exercises, projected gym-split weights, swap cues, and resolved MiniBodyMap before Start.
import { useMemo, useState } from 'react'
import { exOr } from '../lib/exercises.ts'
import { exerciseNameFor, t } from '../lib/i18n.js'
import { exUnitOf, viewTarget } from '../lib/ex-unit.js'
import { gymLabel, gymsOf } from '../lib/gym-inventory.ts'
import { gymFor, resolveRoutineSlots, resolvedRoutinesForPreview } from '../lib/gym-swaps.js'
import { exLine } from '../lib/history.ts'
import { projectedRoutineSlot } from '../lib/session-start.js'
import { speedUnitOf } from '../lib/speed.js'
import MiniBodyMap from './MiniBodyMap.jsx'
import { Button } from './ui.jsx'

const COLLAPSE_LIMIT = 5

export default function TodayGymPreview({ S, routines }) {
  const [expanded, setExpanded] = useState(false)
  const gym = gymFor(S)
  const multiGym = gymsOf(S).length >= 2

  const { rows, swapCount, resolvedRoutines } = useMemo(() => {
    if (!Array.isArray(routines) || !routines.length) {
      return { rows: [], swapCount: 0, resolvedRoutines: routines }
    }
    const speedUnit = speedUnitOf(S)
    const items = []
    let swaps = 0
    for (const r of routines) {
      if (!r || !Array.isArray(r.ex)) continue
      const resolved = resolveRoutineSlots(S, r, gym)
      resolved.forEach(({ cfg, swappedFrom }, i) => {
        if (!cfg?.id) return
        if (swappedFrom != null) swaps++
        const projected = projectedRoutineSlot(S, cfg, r)
        const line = exLine(viewTarget(S, cfg.id, projected), exUnitOf(S, cfg.id), speedUnit)
        const ex = exOr(cfg.id)
        const fromEx = swappedFrom != null ? exOr(swappedFrom) : null
        items.push({
          key: `${r.id || 'r'}:${i}:${cfg.id}`,
          id: cfg.id,
          name: exerciseNameFor(ex),
          line,
          swappedFrom,
          fromName: fromEx ? exerciseNameFor(fromEx) : swappedFrom,
        })
      })
    }
    return {
      rows: items,
      swapCount: swaps,
      resolvedRoutines: resolvedRoutinesForPreview(S, routines, gym),
    }
  }, [S, routines, gym])

  if (!Array.isArray(routines) || !routines.length || !rows.length) return null

  const visible = !expanded && rows.length > COLLAPSE_LIMIT ? rows.slice(0, COLLAPSE_LIMIT) : rows
  const gymName = gym ? gymLabel(gym) : ''

  return (
    <div data-today-gym-preview="true" style={{ marginBottom: 12 }}>
      <div className="row between" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }}>
        <div className="small muted" style={{ minWidth: 0 }}>
          {multiGym && swapCount > 0 && gymName ? (
            <span className="tag" data-preview-swap-badge="true">{t('Swapped at {0}', gymName)}</span>
          ) : null}
        </div>
        <MiniBodyMap routines={resolvedRoutines} body={S.body} />
      </div>
      <div className="list" style={{ gap: 0 }}>
        {visible.map(item => (
          <div
            key={item.key}
            className="lrow"
            data-preview-slot={item.id}
            data-swapped-from={item.swappedFrom || undefined}
            style={{ padding: '6px 0', gap: 8, alignItems: 'baseline' }}
          >
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="small" style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {item.name}
              </div>
              {item.swappedFrom != null && (
                <div className="small dim" data-preview-swap-from={item.swappedFrom}>
                  {t('In place of {0}', item.fromName)}
                </div>
              )}
            </div>
            {item.line && (
              <span className="small muted" style={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                {item.line}
              </span>
            )}
          </div>
        ))}
      </div>
      {rows.length > COLLAPSE_LIMIT && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 4 }}>
          <Button
            size="sm"
            variant="ghost"
            className="dim"
            data-preview-toggle="true"
            style={{ width: '100%' }}
            onClick={() => setExpanded(v => !v)}
          >
            {expanded ? t('Show fewer') : t('Show all {0}', rows.length)}
          </Button>
        </div>
      )}
    </div>
  )
}
