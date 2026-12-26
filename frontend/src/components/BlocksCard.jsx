// Home card for fork-owned stateless Training Blocks & Lift Targets (`S.forkBlocks`).
// Always renders: shows a compact "Start a training block" prompt when no block is active or
// upcoming, and lazily imports `BlocksSheet.jsx` on tap so Home stays decoupled from `sheets.jsx`.
import { useMemo } from 'react'
import { activeOrUpcomingBlock, blockLifecycle, blocksOf, evalBlock } from '../lib/blocks.js'
import { EXIDX } from '../lib/exercises.ts'
import { exerciseNameText, fmtDate, fmtNum, todayISO } from '../lib/format.ts'
import { gymsOf, gymLabel } from '../lib/gym-inventory.ts'
import { t } from '../lib/i18n.js'
import CardHead from './CardHead.jsx'
import { Button } from './ui.jsx'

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
    case 'hit': return 'var(--green)'
    case 'ready': return 'var(--teal)'
    case 'low_exposure': return 'var(--orange, var(--amber, #d97706))'
    case 'stalled': return 'var(--red)'
    case 'behind': return 'var(--orange, var(--amber, #d97706))'
    case 'on_pace': return 'var(--blue)'
    default: return 'var(--dim)'
  }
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

function formatHitSet(hit, unit) {
  if (!hit) return ''
  if (hit.sided) {
    const l = `L ${fmtNum(hit.L.w)}×${hit.L.r}`
    const r = `R ${fmtNum(hit.R.w)}×${hit.R.r}`
    return `${l} / ${r} ${unit}`
  }
  const rpe = hit.rpe != null ? ` @ RPE ${fmtNum(hit.rpe)}` : ''
  return `${fmtNum(hit.w)} ${unit} × ${hit.r}${rpe}`
}

export default function BlocksCard({ S, today = todayISO() }) {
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
  const lifecycleText = ev.lifecycle === 'upcoming' ? t('Upcoming') : t('Active')
  const pctElapsed = Math.round(ev.elapsed * 100)
  const dateSpan = `${fmtDate(active.startDate, true)} – ${fmtDate(active.endDate, true)}`

  return (
    <div className="card blocks-home-card" data-blocks-card={ev.lifecycle}>
      <CardHead
        icon="target"
        tint="var(--blue)"
        eyebrow={`${lifecycleText} · ${dateSpan}${ev.lifecycle === 'active' ? ` · ${pctElapsed}%` : ''}${otherActiveCount > 0 ? ` · ${t('+{0} active', otherActiveCount)}` : ''}`}
        title={active.name}
        sub={ev.totalTargets > 0 ? `${ev.hitCount}/${ev.totalTargets} ${t('hit')}` : undefined}
        open={{ onClick: () => openBlocks({ blockId: active.id }) }}
        action={<Button size="sm" onClick={() => openBlocks({ blockId: active.id })}>{t('Manage')}</Button>}
      />

      {ev.targets.length === 0 ? (
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 6 }}>
          <span className="dim small">{t('No lift targets in this block yet.')}</span>
          <Button size="sm" icon="plus" onClick={() => openBlocks({ blockId: active.id, addTarget: true })}>{t('Add target')}</Button>
        </div>
      ) : (
        <div className="list" style={{ marginTop: 8 }}>
          {ev.targets.map(r => {
            const name = blockExerciseName(S, r.target.exId)
            const tint = statusTint(r.status)
            const pct = r.progress != null ? Math.round(r.progress * 100) : 0
            const rpeCap = r.target.maxRpe != null ? ` · RPE ≤ ${fmtNum(r.target.maxRpe)}` : ''
            const baseSrc = baselineSourceLabel(r.baseline.source)
            const baseDate = r.baseline.d ? ` · ${r.baseline.d}` : ''
            const stallDelta = r.status === 'stalled' ? formatStallDelta(r.stallHint) : ''
            const stallData = formatStallData(r.stallHint)

            return (
              <div key={r.target.id} className="lrow" data-block-target={r.target.id} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4, padding: '8px 0' }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                  <div className="tt" style={{ minWidth: 0 }}>
                    {name}
                    {r.target.gymId && <span className="dim small"> · {gymNameFor(r.target.gymId)}</span>}
                  </div>
                  <div className="row" style={{ gap: 6, alignItems: 'baseline', flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <span className="small" style={{ color: tint, fontWeight: 600 }} data-status={r.status}>
                      {statusLabel(r.status)}
                    </span>
                    {stallDelta && <span className="small dim" data-stall-delta="true">{stallDelta}</span>}
                  </div>
                </div>

                <div className="small muted">
                  {t('Target')}: {fmtNum(r.targetW)} {r.unit} × {r.target.targetReps}{rpeCap}
                  {r.targetE1rm != null && <> · {t('e1RM (RIR-adjusted)')}: {fmtNum(r.targetE1rm)} {r.unit}</>}
                </div>

                {r.hit && (
                  <div className="small" style={{ color: 'var(--green)' }}>
                    {t('Hit')}: {formatHitSet(r.hit, r.unit)} · {r.hit.d}
                  </div>
                )}

                <div style={{ height: 4, borderRadius: 2, background: 'var(--line)', overflow: 'hidden', margin: '2px 0' }}>
                  <div style={{ width: `${pct}%`, height: '100%', background: tint, transition: 'width .2s' }} />
                </div>

                <div className="small dim">
                  {t('Baseline')} ({t('e1RM (RIR-adjusted)')}): {r.baseline.e1rm != null ? `${fmtNum(r.baseline.e1rm)} ${r.unit}` : '–'} ({baseSrc}{baseDate})
                  {r.bestBlockE1rm != null && <> · {t('Peak')}: {fmtNum(r.bestBlockE1rm)} {r.unit}</>}
                </div>

                {r.status === 'stalled' && stallData && (
                  <div className="small dim" data-stall-hint="true">{stallData}</div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
