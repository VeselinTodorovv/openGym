// Home card for fork-owned stateless Training Blocks & Lift Targets (`S.forkBlocks`).
// Always renders: shows a compact "Start a training block" prompt when no block is active or
// upcoming, and lazily imports `BlocksSheet.jsx` on tap so Home stays decoupled from `sheets.jsx`.
import { useMemo, useState } from 'react'
import { activeOrUpcomingBlock, blockLifecycle, blocksOf, evalBlock } from '../lib/blocks.js'
import { EXIDX } from '../lib/exercises.ts'
import { exerciseNameText, fmtDate, fmtNum, todayISO } from '../lib/format.ts'
import { gymsOf, gymLabel } from '../lib/gym-inventory.ts'
import { resolveRoutineSlots } from '../lib/gym-swaps.js'
import { effectiveRoutines } from '../lib/history.ts'
import { t } from '../lib/i18n.js'
import CardHead from './CardHead.jsx'
import { Button } from './ui.jsx'

const COLLAPSE_LIMIT = 4

const openBlocks = opts => import('./BlocksSheet.jsx').then(m => m.openBlocksSheet(opts))

export function blockExerciseName(S, id) {
  if (S?.exShownName?.[id]) return S.exShownName[id]
  const ex = EXIDX[id] || (Array.isArray(S?.customEx) ? S.customEx.find(x => x && x.id === id) : null)
  return ex ? exerciseNameText(ex) : id
}

export function statusLabel(status) {
  switch (status) {
    case 'hit': return t('Hit')
    case 'ready': return t('Ready')
    case 'low_exposure': return t('Low exposure')
    case 'stalled': return t('Stalled')
    case 'behind': return t('Behind')
    case 'on_pace': return t('On pace')
    default: return t('No data')
  }
}

export function statusTint(status) {
  switch (status) {
    case 'hit': return 'var(--green-ink)'
    case 'ready': return 'var(--teal)'
    case 'low_exposure': return 'var(--orange-ink)'
    case 'stalled': return 'var(--red-ink)'
    case 'behind': return 'var(--orange-ink)'
    case 'on_pace': return 'var(--blue)'
    default: return 'var(--label-2)'
  }
}

export function bwPaceLabel(status) {
  switch (status) {
    case 'on_pace': return t('On pace')
    case 'below': return t('Below pace')
    case 'above': return t('Above pace')
    default: return ''
  }
}

export function bwPaceTint(status) {
  switch (status) {
    case 'on_pace': return 'var(--green-ink)'
    case 'below':
    case 'above': return 'var(--orange-ink)'
    default: return 'var(--label-2)'
  }
}

function signedBw(n) {
  return `${n >= 0 ? '+' : ''}${fmtNum(n)}`
}

export function baselineSourceLabel(source) {
  switch (source) {
    case 'pre-block': return t('pre-block')
    case 'first-session': return t('first session')
    case 'override': return t('override')
    default: return t('none')
  }
}

export function formatStallDelta(stallHint) {
  if (!stallHint || stallHint.e1rmDeltaPct == null || !(stallHint.sessionCount > 0)) return ''
  const val = Number(stallHint.e1rmDeltaPct)
  if (!Number.isFinite(val)) return ''
  const sign = val >= 0 ? '+' : ''
  return t('{0}% over {1} sessions', `${sign}${val.toFixed(1)}`, stallHint.sessionCount)
}

export function formatStallData(stallHint) {
  if (!stallHint) return ''
  const rpeHint = stallHint.avgRpe != null ? `${t('Avg top-set RPE')} ${fmtNum(stallHint.avgRpe)}` : ''
  const bwHint = stallHint.bw
    ? `BW ${fmtNum(stallHint.bw.from)}→${fmtNum(stallHint.bw.to)} ${stallHint.bw.unit} (${stallHint.bw.delta >= 0 ? '+' : ''}${fmtNum(stallHint.bw.delta)})`
    : ''
  return [rpeHint, bwHint].filter(Boolean).join(' · ')
}

export default function BlocksCard({ S, today = todayISO() }) {
  const [expanded, setExpanded] = useState(false)
  const active = useMemo(
    () => activeOrUpcomingBlock(S, today),
    [S?.forkBlocks, today] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const ev = useMemo(
    () => (active ? evalBlock(S, active, today) : null),
    [active, S?.workouts, S?.bodyweight, S?.unit, S?.exUnit, S?.dbLoad, S?.exGym, S?.customEx, today] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const otherActiveCount = useMemo(() => {
    if (!active || blockLifecycle(active, today) !== 'active') return 0
    const activeCount = blocksOf(S).filter(b => blockLifecycle(b, today) === 'active').length
    return Math.max(0, activeCount - 1)
  }, [active, S?.forkBlocks, today]) // eslint-disable-line react-hooks/exhaustive-deps
  const todaySchedule = useMemo(() => {
    const allExIds = new Set()
    const byRoutine = new Map()
    for (const r of effectiveRoutines(S, today)) {
      if (!r || !Array.isArray(r.ex)) continue
      const rIds = byRoutine.get(r.id) || new Set()
      for (const slot of resolveRoutineSlots(S, r)) {
        if (slot?.cfg?.id) {
          allExIds.add(slot.cfg.id)
          rIds.add(slot.cfg.id)
        }
      }
      if (r.id) byRoutine.set(r.id, rIds)
    }
    return { allExIds, byRoutine }
  }, [S?.routines, S?.week, S?.dayPlan, S?.queue, S?.rotation, S?.scheduleMode, S?.workouts, S?.equipProfiles, S?.activeEquipId, today]) // eslint-disable-line react-hooks/exhaustive-deps
  const orderedTargets = useMemo(() => {
    const list = ev?.targets || []
    if (!list.length || !todaySchedule.allExIds.size) return list
    const now = []
    const later = []
    for (const r of list) {
      const isToday = r.target.routineId == null
        ? todaySchedule.allExIds.has(r.target.exId)
        : Boolean(todaySchedule.byRoutine.get(r.target.routineId)?.has(r.target.exId))
      if (isToday) now.push(r)
      else later.push(r)
    }
    return [...now, ...later]
  }, [ev?.targets, todaySchedule])

  if (!active) {
    return (
      <div className="card blocks-home-card" data-blocks-card="empty">
        <CardHead
          icon="target"
          tint="var(--blue)"
          title={t('Training blocks')}
          sub={t('Track lift targets against a dated block')}
          action={<Button size="sm" icon="plus" onClick={() => openBlocks({ startNew: true })}>{t('Start a training block')}</Button>}
        />
      </div>
    )
  }

  const gyms = gymsOf(S)
  const gymNameFor = id => {
    const g = gyms.find(x => x.id === id)
    return g ? gymLabel(g) : id
  }
  const routines = Array.isArray(S?.routines) ? S.routines : []
  const routineNameFor = id => {
    const r = routines.find(x => x && x.id === id)
    return r ? (r.name || t('Routine')) : t('Removed routine')
  }
  const upcoming = ev.lifecycle === 'upcoming'
  const showBwPace = !upcoming && ev.bwPace && (ev.bwPace.min != null || ev.bwPace.max != null) && (ev.bwPace.enough || ev.bwPace.delta != null)
  const lifecycleText = upcoming ? t('Upcoming') : t('Active')
  const pctElapsed = Math.round(ev.elapsed * 100)
  const dateSpan = `${fmtDate(active.startDate, true)} – ${fmtDate(active.endDate, true)}`
  const headSub = ev.totalTargets > 0
    ? upcoming
      ? `${ev.totalTargets === 1 ? t('1 target') : t('{0} targets', ev.totalTargets)} · ${t('e1RM (RIR-adjusted)')}`
      : `${ev.hitCount}/${ev.totalTargets} ${t('hit')} · ${t('e1RM (RIR-adjusted)')}`
    : undefined
  const visibleTargets = !expanded && orderedTargets.length > COLLAPSE_LIMIT
    ? orderedTargets.slice(0, COLLAPSE_LIMIT)
    : orderedTargets

  return (
    <div className="card tap-host blocks-home-card" data-blocks-card={ev.lifecycle}>
      <CardHead
        icon="target"
        tint="var(--blue)"
        eyebrow={`${lifecycleText} · ${dateSpan}${ev.lifecycle === 'active' ? ` · ${pctElapsed}%` : ''}${otherActiveCount > 0 ? ` · ${t('+{0} active', otherActiveCount)}` : ''}`}
        title={active.name}
        sub={headSub}
        open={{ onClick: () => openBlocks({ blockId: active.id }) }}
        action={<Button size="sm" onClick={() => openBlocks({ blockId: active.id })}>{t('Manage')}</Button>}
      />

      {showBwPace && (
        <div className="small muted" data-card-bw-pace="true" style={{ marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
          {ev.bwPace.enough ? (
            <>
              BW {signedBw(ev.bwPace.ratePerWeek)} {ev.bwPace.unit}/wk
              {ev.bwPace.status && (
                <span style={{ color: bwPaceTint(ev.bwPace.status), fontWeight: 600 }}> · {bwPaceLabel(ev.bwPace.status)}</span>
              )}
            </>
          ) : (
            <span className="dim">BW {signedBw(ev.bwPace.delta)} {ev.bwPace.unit}</span>
          )}
        </div>
      )}

      {ev.targets.length === 0 ? (
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 6 }}>
          <span className="dim small">{t('No lift targets in this block yet.')}</span>
          <Button size="sm" icon="plus" onClick={() => openBlocks({ blockId: active.id, addTarget: true })}>{t('Add target')}</Button>
        </div>
      ) : (
        <>
          <div className="list" style={{ marginTop: 8 }}>
            {visibleTargets.map(r => {
              const name = blockExerciseName(S, r.target.exId)
              const tint = statusTint(r.status)
              const ratio = Math.min(1, Math.max(0, r.progress ?? 0))
              const pct = Math.round(ratio * 100)
              const rpeCap = r.target.maxRpe != null ? ` · RPE ≤ ${fmtNum(r.target.maxRpe)}` : ''
              const baseSrc = baselineSourceLabel(r.baseline.source)
              const baseDate = r.baseline.d ? ` · ${r.baseline.d}` : ''
              const stallDelta = r.status === 'stalled' ? formatStallDelta(r.stallHint) : ''
              const stallData = formatStallData(r.stallHint)
              const rightMetric = upcoming
                ? (r.baseline.e1rm != null && r.targetE1rm != null
                  ? `${fmtNum(r.baseline.e1rm)} → ${fmtNum(r.targetE1rm)} ${r.unit}`
                  : r.targetE1rm != null ? `→ ${fmtNum(r.targetE1rm)} ${r.unit}` : '')
                : (r.bestBlockE1rm != null && r.targetE1rm != null
                  ? `${fmtNum(r.bestBlockE1rm)} / ${fmtNum(r.targetE1rm)} ${r.unit}`
                  : r.baseline.e1rm != null && r.targetE1rm != null
                    ? `${fmtNum(r.baseline.e1rm)} → ${fmtNum(r.targetE1rm)} ${r.unit}`
                    : r.targetE1rm != null ? `→ ${fmtNum(r.targetE1rm)} ${r.unit}` : '')

              return (
                <div key={r.target.id} className="lrow" data-block-target={r.target.id} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 5, padding: '8px 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                      <span className="tt" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>{name}</span>
                      {r.target.gymId && (
                        <span className="tag" data-target-gym={r.target.gymId} style={{ flexShrink: 0, maxWidth: '30%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {gymNameFor(r.target.gymId)}
                        </span>
                      )}
                      {r.target.routineId && (
                        <span className="tag" data-target-routine={r.target.routineId} style={{ flexShrink: 0, maxWidth: '30%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {routineNameFor(r.target.routineId)}
                        </span>
                      )}
                    </div>
                    {upcoming ? (
                      rightMetric && <span className="small muted" style={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }} data-upcoming-range="true">{rightMetric}</span>
                    ) : (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', flexShrink: 0 }}>
                        <span className="small" style={{ color: tint, fontWeight: 600 }} data-status={r.status}>
                          {statusLabel(r.status)}
                        </span>
                        {stallDelta && <span className="small dim" data-stall-delta="true">{stallDelta}</span>}
                      </div>
                    )}
                  </div>

                  {!upcoming && (
                    <div className="pbar" style={{ height: 5 }} role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                      <i style={{ '--p': ratio, background: tint }} />
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                    <span className="small muted">
                      {fmtNum(r.targetW)} {r.unit} × {r.target.targetReps}{rpeCap}
                      {r.hit && <span style={{ color: 'var(--green-ink)' }}> · {t('Hit')} {r.hit.d}</span>}
                      {!upcoming && r.excludedUnratedCount > 0 && (
                        <span className="dim" data-card-unrated={r.excludedUnratedCount}> · {t('{0} unrated', r.excludedUnratedCount)}</span>
                      )}
                    </span>
                    {upcoming ? (
                      r.baseline.source !== 'none' && <span className="small dim" style={{ fontVariantNumeric: 'tabular-nums' }}>{baseSrc}{baseDate}</span>
                    ) : (
                      rightMetric && <span className="small dim" style={{ fontVariantNumeric: 'tabular-nums' }} data-target-metric="true">{rightMetric}</span>
                    )}
                  </div>

                  {r.status === 'stalled' && stallData && (
                    <div className="small dim" data-stall-hint="true">{stallData}</div>
                  )}
                </div>
              )
            })}
          </div>
          {orderedTargets.length > COLLAPSE_LIMIT && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 4 }}>
              <Button size="sm" variant="ghost" className="dim" data-blocks-toggle="true" style={{ width: '100%' }} onClick={() => setExpanded(v => !v)}>
                {expanded ? t('Show fewer') : t('Show all {0}', orderedTargets.length)}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
