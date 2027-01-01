// Modal sheet for managing fork-owned Training Blocks & Lift Targets (`S.forkBlocks`).
import { useMemo, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import {
  BLOCK_1_DEFAULTS,
  BW_PACE_MAX_ABS,
  activeOrUpcomingBlock,
  addBlock,
  baselineOverrideE1rm,
  blockLifecycle,
  blocksOf,
  buildRolloverDraft,
  closeBlock,
  deleteBlock,
  evalBlock,
  evalBlockRecap,
  evalTarget,
  recentTopSetRpes,
  removeTarget,
  reopenBlock,
  updateBlock,
  upsertTarget,
} from '../lib/blocks.js'
import { exUnitOf, exView, profileUnit, shownWeight, storedWeight } from '../lib/ex-unit.js'
import { baseWeightFor, inventoryFor, loadKindFor, rowLoad } from '../lib/plates.ts'
import { plateText } from '../lib/plate-text.js'
import { usesBar } from '../lib/bar.ts'
import { isPerSide } from '../lib/history.ts'
import { gymsOf, gymLabel } from '../lib/gym-inventory.ts'
import { fmtNum, todayISO } from '../lib/format.ts'
import { t } from '../lib/i18n.js'
import { useStatsPick } from '../lib/stats-pick.ts'
import { closeThenNav } from '../lib/nav.js'
import { nameIn } from '../lib/a11y-name.js'
import { exercisePicker } from '../sheets.jsx'
import { baselineSourceLabel, blockExerciseName, bwPaceLabel, bwPaceTint, formatStallData, formatStallDelta, statusLabel, statusTint } from './BlocksCard.jsx'
import { Button } from './ui.jsx'
import Icon from './Icon.jsx'

const update = (...a) => useStore.getState().update(...a)
const round2 = x => Math.round(x * 100) / 100
const round1 = x => Math.round(x * 10) / 10

function lifecycleLabel(lifecycle) {
  switch (lifecycle) {
    case 'active': return t('Active')
    case 'upcoming': return t('Upcoming')
    case 'closed': return t('Closed')
    default: return t('Ended')
  }
}

function parseOptionalNum(raw) {
  const s = String(raw ?? '').trim().replace(',', '.')
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function excludedUnratedText(count) {
  return count === 1
    ? t('1 in-block session excluded (unrated top set)')
    : t('{0} in-block sessions excluded (unrated top sets)', count)
}

function signedNum(n) {
  return `${n >= 0 ? '+' : ''}${fmtNum(n)}`
}

function TargetSparkline({ series, tint, unit, baselineE1rm = null, targetE1rm = null }) {
  if (!Array.isArray(series) || series.length === 0) return null
  const W = 120
  const H = 28
  const PX = 4
  const PY = 4
  const vals = series.map(p => p.e1rm)
  const hasBase = baselineE1rm != null && Number.isFinite(baselineE1rm)
  const hasTarget = targetE1rm != null && Number.isFinite(targetE1rm)
  const domain = [...vals]
  if (hasBase) domain.push(baselineE1rm)
  if (hasTarget) domain.push(targetE1rm)
  const first = vals[0]
  const last = vals[vals.length - 1]
  const label = series.length === 1
    ? `${t('e1RM (RIR-adjusted)')}: ${fmtNum(first)} ${unit}`
    : `${t('e1RM (RIR-adjusted)')}: ${fmtNum(first)} → ${fmtNum(last)} ${unit} (${series.length})`

  const ymin = Math.min(...domain)
  const ymax = Math.max(...domain)
  const span = ymax - ymin
  const yOf = v => (span > 0 ? PY + (1 - (v - ymin) / span) * (H - PY * 2) : H / 2)

  const refLines = (
    <>
      {hasBase && (
        <line
          data-sparkline-baseline="true"
          x1={PX}
          x2={W - PX}
          y1={yOf(baselineE1rm).toFixed(1)}
          y2={yOf(baselineE1rm).toFixed(1)}
          stroke="var(--label-3)"
          strokeWidth="1"
          strokeDasharray="3 2"
        />
      )}
      {hasTarget && (
        <line
          data-sparkline-target="true"
          x1={PX}
          x2={W - PX}
          y1={yOf(targetE1rm).toFixed(1)}
          y2={yOf(targetE1rm).toFixed(1)}
          stroke="var(--green-ink)"
          strokeWidth="1"
          strokeDasharray="3 2"
        />
      )}
    </>
  )

  if (series.length === 1) {
    const cy = yOf(first).toFixed(1)
    const isHit = series[0].isHit === true
    return (
      <svg
        data-target-sparkline="true"
        data-points="1"
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={label}
        style={{ display: 'block', marginTop: 4 }}
      >
        {refLines}
        <circle
          cx={W / 2}
          cy={cy}
          r={isHit ? '3' : '2.5'}
          fill={isHit ? 'var(--green-ink)' : tint}
          {...(isHit ? { 'data-sparkline-hit': 'true' } : {})}
        />
      </svg>
    )
  }

  const coords = series.map((p, i) => ({
    x: PX + (i / (series.length - 1)) * (W - PX * 2),
    y: yOf(p.e1rm),
    isHit: p.isHit === true,
  }))
  const poly = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
  const end = coords[coords.length - 1]
  return (
    <svg
      data-target-sparkline="true"
      data-points={series.length}
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={label}
      style={{ display: 'block', marginTop: 4 }}
    >
      {refLines}
      <polyline fill="none" stroke={tint} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" points={poly} />
      {coords.map((c, idx) => c.isHit && (
        <circle
          key={idx}
          data-sparkline-hit="true"
          cx={c.x.toFixed(1)}
          cy={c.y.toFixed(1)}
          r="3"
          fill="var(--green-ink)"
        />
      ))}
      {!end.isHit && <circle cx={end.x.toFixed(1)} cy={end.y.toFixed(1)} r="2.5" fill={tint} />}
    </svg>
  )
}

function defaultBlockDraft(existingCount) {
  if (existingCount === 0) {
    return {
      name: BLOCK_1_DEFAULTS.name,
      startDate: BLOCK_1_DEFAULTS.startDate,
      endDate: BLOCK_1_DEFAULTS.endDate,
      note: '',
      bwRateMinStr: '',
      bwRateMaxStr: '',
      rolloverTargets: null,
    }
  }
  const today = todayISO()
  const end = new Date(`${today}T12:00:00Z`)
  end.setUTCDate(end.getUTCDate() + 83)
  return {
    name: `${t('Block')} ${existingCount + 1}`,
    startDate: today,
    endDate: end.toISOString().slice(0, 10),
    note: '',
    bwRateMinStr: '',
    bwRateMaxStr: '',
    rolloverTargets: null,
  }
}

export function TargetEditor({ S, block, initialTarget = null, today = todayISO(), onSave, onCancel }) {
  const toast = useUI(s => s.toast)
  const [exId, setExId] = useState(initialTarget?.exId || '')
  const [gymId, setGymId] = useState(initialTarget?.gymId || '')
  const [routineId, setRoutineId] = useState(initialTarget?.routineId || '')
  const [totalStr, setTotalStr] = useState(() => {
    if (!initialTarget?.exId) return ''
    return String(shownWeight(S, initialTarget.exId, initialTarget.targetW))
  })
  const [perSideDraft, setPerSideDraft] = useState(null)
  const [repsStr, setRepsStr] = useState(() => (initialTarget?.targetReps != null ? String(initialTarget.targetReps) : '6'))
  const [maxRpeStr, setMaxRpeStr] = useState(() => (initialTarget?.maxRpe != null ? String(initialTarget.maxRpe) : '9'))

  // Optional baseline override (weight × reps + optional RPE)
  const initOv = initialTarget?.baselineOverride && typeof initialTarget.baselineOverride === 'object'
    ? initialTarget.baselineOverride
    : null
  const [ovWStr, setOvWStr] = useState(() => (initOv && initialTarget?.exId ? String(shownWeight(S, initialTarget.exId, initOv.w)) : ''))
  const [ovRStr, setOvRStr] = useState(() => (initOv ? String(initOv.r) : ''))
  const [ovRpeStr, setOvRpeStr] = useState(() => (initOv?.rpe != null ? String(initOv.rpe) : ''))

  const V = useMemo(() => (exId ? exView(S, exId) : S), [S, exId])
  const unit = exId ? exUnitOf(S, exId) : profileUnit(S)
  const profUnit = profileUnit(S)
  const loadKind = exId ? loadKindFor(V, exId) : 'none'
  const baseW = exId ? baseWeightFor(V, exId) : 0
  const inv = useMemo(() => inventoryFor(V), [V])
  const bar = exId ? usesBar(exId) : false
  const unilateral = exId ? isPerSide({ id: exId }) : false

  const parsedTotal = parseOptionalNum(totalStr)
  const shownTotal = Math.max(0, parsedTotal ?? 0)
  // Clamped >= 0 so total-below-bar (e.g. 1194 with base 34 and total 25) never yields negatives.
  const perSideShown = loadKind === 'pairs'
    ? (parsedTotal == null ? '' : (shownTotal > baseW ? round2((shownTotal - baseW) / 2) : 0))
    : null
  const perSideValue = perSideDraft !== null ? perSideDraft : perSideShown
  const loadInfo = exId ? rowLoad(loadKind, shownTotal, baseW, inv) : null
  const plateLine = loadInfo ? plateText(loadInfo, { unit, base: baseW, first: true, bar }) : ''
  const storedTotalVal = exId ? storedWeight(S, exId, shownTotal) : shownTotal

  const repsNum = Math.round(parseOptionalNum(repsStr) ?? 0)
  const maxRpeNum = parseOptionalNum(maxRpeStr)

  const ovWNum = parseOptionalNum(ovWStr)
  const ovRNum = Math.round(parseOptionalNum(ovRStr) ?? 0)
  const ovRpeNum = parseOptionalNum(ovRpeStr)
  const draftOverride = useMemo(() => {
    if (!exId || ovWNum == null || ovWNum < 0 || ovRNum < 1) return null
    return {
      w: storedWeight(S, exId, ovWNum),
      r: ovRNum,
      ...(ovRpeNum != null && ovRpeNum >= 5 && ovRpeNum <= 10 ? { rpe: ovRpeNum } : {}),
    }
  }, [S, exId, ovWNum, ovRNum, ovRpeNum])

  const overrideE1rm = useMemo(
    () => (exId && draftOverride ? baselineOverrideE1rm(S, exId, draftOverride) : null),
    [S, exId, draftOverride]
  )

  // Live evaluation for "needs e1RM X · +Y% vs baseline" and baseline source/date preview.
  const preview = useMemo(() => {
    if (!exId || repsNum < 1) return null
    const draftTarget = {
      id: initialTarget?.id || '_preview',
      exId,
      ...(gymId ? { gymId } : {}),
      ...(routineId ? { routineId } : {}),
      targetW: storedTotalVal,
      targetReps: repsNum,
      maxRpe: maxRpeNum != null ? maxRpeNum : null,
      ...(draftOverride ? { baselineOverride: draftOverride } : {}),
    }
    return evalTarget(S, block, draftTarget, today)
  }, [S, block, initialTarget?.id, exId, gymId, routineId, storedTotalVal, repsNum, maxRpeNum, draftOverride, today])

  const last3Rpes = useMemo(
    () => (exId ? recentTopSetRpes(S, exId, { gymId: gymId || null, routineId: routineId || null, limit: 3 }) : []),
    [S, exId, gymId, routineId]
  )

  const pickExercise = () => {
    const p = exercisePicker(picked => {
      p.close()
      setExId(picked.id)
      setPerSideDraft(null)
      const seed = S?.exWeights?.[picked.id]?.w
      if (typeof seed === 'number' && seed > 0 && !totalStr) {
        setTotalStr(String(shownWeight(S, picked.id, seed)))
      }
    }, { title: t('Choose lift') })
  }

  const onPerSideChange = raw => {
    setPerSideDraft(raw)
    const ps = parseOptionalNum(raw)
    if (ps == null) {
      setTotalStr(baseW > 0 ? String(baseW) : '')
      return
    }
    const clamped = Math.max(0, ps)
    setTotalStr(String(round2(baseW + 2 * clamped)))
  }

  const submit = e => {
    e?.preventDefault?.()
    if (!exId) { toast(t('Pick a lift first.')); return }
    const parsedW = parseOptionalNum(totalStr)
    if (parsedW == null || parsedW < 0) { toast(t('Enter a valid target weight.')); return }
    if (!(repsNum >= 1)) { toast(t('Enter at least 1 rep.')); return }
    if (maxRpeNum != null && (maxRpeNum < 5 || maxRpeNum > 10)) {
      toast(t('Max RPE must be between 5 and 10.'))
      return
    }
    const normGym = gymId || null
    const normRoutine = routineId || null
    const existingTargets = Array.isArray(block?.targets) ? block.targets : []
    const isDuplicate = existingTargets.some(
      existing => existing
        && existing.id !== initialTarget?.id
        && existing.exId === exId
        && (existing.gymId || null) === normGym
        && (existing.routineId || null) === normRoutine
    )
    if (isDuplicate) {
      toast(t('A target for this lift already exists in this block.'))
      return
    }
    onSave({
      ...(initialTarget?.id ? { id: initialTarget.id } : {}),
      exId,
      ...(gymId ? { gymId } : {}),
      ...(routineId ? { routineId } : {}),
      targetW: storedWeight(S, exId, parsedW),
      targetReps: repsNum,
      maxRpe: maxRpeNum != null ? Math.round(maxRpeNum * 2) / 2 : null,
      ...(draftOverride ? { baselineOverride: draftOverride } : {}),
    })
  }

  const gyms = gymsOf(S)
  const routines = Array.isArray(S?.routines) ? S.routines.filter(r => r && typeof r.id === 'string' && r.id) : []
  const routineDeleted = Boolean(routineId && !routines.some(r => r.id === routineId))
  const deltaPct = preview?.targetE1rm != null && preview?.baseline?.e1rm > 0
    ? round1(((preview.targetE1rm - preview.baseline.e1rm) / preview.baseline.e1rm) * 100)
    : null

  return (
    <form onSubmit={submit} data-target-editor="true" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h4 style={{ margin: '4px 0' }}>{initialTarget ? t('Edit target') : t('Add target')}</h4>

      <div>
        <div className="small dim" style={{ marginBottom: 4 }}>{t('Lift')}</div>
        <Button type="button" onClick={pickExercise} data-pick-lift="true">
          {exId ? blockExerciseName(S, exId) : t('Choose lift')}
        </Button>
      </div>

      {gyms.length > 0 && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="small dim">{t('Gym filter (optional)')}</span>
          <select className="input" value={gymId} onChange={e => setGymId(e.target.value)} aria-label={t('Gym filter')}>
            <option value="">{t('All gyms')}</option>
            {gyms.map(g => <option key={g.id} value={g.id}>{gymLabel(g)}</option>)}
          </select>
        </label>
      )}

      {(routines.length > 0 || routineDeleted) && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="small dim">{t('Routine filter (optional)')}</span>
          <select className="input" value={routineId} onChange={e => setRoutineId(e.target.value)} aria-label={t('Routine filter')}>
            <option value="">{t('All routines')}</option>
            {routines.map(r => <option key={r.id} value={r.id}>{r.name || t('Routine')}</option>)}
            {routineDeleted && <option value={routineId}>{t('Removed routine')}</option>}
          </select>
        </label>
      )}

      {loadKind === 'pairs' && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="small dim">{t('Per side ({0})', unit)}</span>
          <input
            type="number"
            className="input"
            step="0.25"
            min="0"
            aria-label={t('Per side ({0})', unit)}
            value={perSideValue}
            onChange={e => onPerSideChange(e.target.value)}
            onBlur={() => setPerSideDraft(null)}
          />
        </label>
      )}

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span className="small dim">{t('Total weight ({0})', unit)}</span>
        <input
          type="number"
          className="input"
          step="0.25"
          min="0"
          aria-label={t('Total weight ({0})', unit)}
          value={totalStr}
          onChange={e => { setPerSideDraft(null); setTotalStr(e.target.value) }}
        />
      </label>

      {exId && (
        <div className="small muted" data-weight-meta="true" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {plateLine && (
            <div data-plate-line="true">
              {plateLine}
              {loadInfo?.missing > 0 && <> · {t('{0} short', `${fmtNum(loadInfo.missing)} ${unit}`)}</>}
            </div>
          )}
          <div data-stored-total="true">
            {t('Stored total')}: {fmtNum(storedTotalVal)} {profUnit}
            {unit !== profUnit && <> ({fmtNum(shownTotal)} {unit})</>}
          </div>
        </div>
      )}

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span className="small dim">{unilateral ? t('Target reps (per limb)') : t('Target reps')}</span>
        <input
          type="number"
          className="input"
          step="1"
          min="1"
          aria-label={t('Target reps')}
          value={repsStr}
          onChange={e => setRepsStr(e.target.value)}
        />
      </label>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <label htmlFor="block-target-max-rpe" className="small dim">{t('Max RPE')}</label>
          <span className="small muted" data-recent-rpes="true">
            {last3Rpes.length > 0
              ? `${t('Last 3 Set-1 RPEs')}: ${last3Rpes.map(x => fmtNum(x.rpe)).join(', ')}`
              : t('Last 3 Set-1 RPEs: none')}
          </span>
        </div>
        <input
          id="block-target-max-rpe"
          type="number"
          className="input"
          step="0.5"
          min="5"
          max="10"
          aria-label={t('Max RPE')}
          placeholder={t('None')}
          value={maxRpeStr}
          onChange={e => setMaxRpeStr(e.target.value)}
        />
        <div className="small dim" data-rpe-ceiling-help="true">{t('counts sets at RPE ≤ this')}</div>
      </div>

      {preview?.targetE1rm != null && (
        <div className="small" data-live-e1rm-need="true" style={{ fontWeight: 500 }}>
          {deltaPct != null
            ? `${t('needs e1RM (RIR-adjusted)')} ${fmtNum(preview.targetE1rm)} ${unit} · ${deltaPct >= 0 ? '+' : ''}${fmtNum(deltaPct)}% ${t('vs baseline')}`
            : `${t('needs e1RM (RIR-adjusted)')} ${fmtNum(preview.targetE1rm)} ${unit} · ${t('no baseline yet')}`}
        </div>
      )}

      {preview && (
        <div className="small dim" data-baseline-preview="true">
          {t('Baseline')} ({t('e1RM (RIR-adjusted)')}): {preview.baseline.e1rm != null ? `${fmtNum(preview.baseline.e1rm)} ${unit}` : '–'}
          {' '}({baselineSourceLabel(preview.baseline.source)}{preview.baseline.d ? ` · ${preview.baseline.d}` : ''})
        </div>
      )}

      {preview?.excludedUnratedCount > 0 && (
        <div className="small dim" data-excluded-unrated={preview.excludedUnratedCount}>
          {excludedUnratedText(preview.excludedUnratedCount)}
        </div>
      )}

      <div style={{ borderTop: '1px solid var(--sep)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="small dim">{t('Baseline override (optional, weight × reps)')}</div>
        <div className="row" style={{ gap: 6 }}>
          <input
            type="number"
            className="input"
            step="0.25"
            min="0"
            aria-label={t('Baseline weight ({0})', unit)}
            placeholder={t('Weight ({0})', unit)}
            value={ovWStr}
            onChange={e => setOvWStr(e.target.value)}
          />
          <input
            type="number"
            className="input"
            step="1"
            min="1"
            aria-label={t('Baseline reps')}
            placeholder={t('Reps')}
            value={ovRStr}
            onChange={e => setOvRStr(e.target.value)}
          />
          <input
            type="number"
            className="input"
            step="0.5"
            min="5"
            max="10"
            aria-label={t('Baseline RPE')}
            placeholder={t('RPE')}
            value={ovRpeStr}
            onChange={e => setOvRpeStr(e.target.value)}
          />
        </div>
        {overrideE1rm != null && (
          <div className="small muted" data-override-e1rm="true">
            {t('Override e1RM (RIR-adjusted)')}: {fmtNum(overrideE1rm)} {unit}
          </div>
        )}
      </div>

      <div className="row" style={{ gap: 8, marginTop: 4 }}>
        <Button type="button" variant="ghost" onClick={onCancel}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary" data-save-target="true">{t('Save target')}</Button>
      </div>
    </form>
  )
}

export function BlocksSheet({ blockId = null, startNew = false, addTarget = false, today = todayISO(), close }) {
  const S = useStore(s => s.S)
  const toast = useUI(s => s.toast)
  const blocks = useMemo(
    () => blocksOf(S),
    [S?.forkBlocks] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const [selectedId, setSelectedId] = useState(
    () => blockId || activeOrUpcomingBlock(S, today)?.id || blocks[0]?.id || null
  )
  const [creating, setCreating] = useState(() => Boolean(startNew || blocks.length === 0))
  const [editingMeta, setEditingMeta] = useState(false)
  const [targetForm, setTargetForm] = useState(() => (addTarget ? { mode: 'add', target: null } : null))

  const [draft, setDraft] = useState(() => defaultBlockDraft(blocks.length))

  const selected = useMemo(
    () => blocks.find(b => b.id === selectedId) || blocks[0] || null,
    [blocks, selectedId]
  )
  const evaluated = useMemo(
    () => (selected ? evalBlock(S, selected, today) : null),
    [selected, S?.workouts, S?.bodyweight, S?.unit, S?.exUnit, S?.dbLoad, S?.exGym, S?.customEx, today] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const lifecycle = selected ? blockLifecycle(selected, today) : null
  const recap = useMemo(
    () => (selected && (lifecycle === 'closed' || lifecycle === 'ended') ? evalBlockRecap(S, selected, today) : null),
    [selected, lifecycle, S?.workouts, S?.bodyweight, S?.unit, S?.exUnit, S?.dbLoad, S?.exGym, S?.customEx, today] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const overlappingBlocks = useMemo(() => {
    if (!(creating || editingMeta)) return []
    if (!draft.startDate || !draft.endDate || draft.endDate < draft.startDate) return []
    const excludeId = editingMeta ? selected?.id : null
    return blocks.filter(
      b => b.id !== excludeId
        && b.closedAt == null
        && b.startDate <= draft.endDate
        && draft.startDate <= b.endDate
    )
  }, [creating, editingMeta, draft.startDate, draft.endDate, blocks, selected?.id])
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
  const profUnit = profileUnit(S)

  const startCreate = () => {
    setDraft(defaultBlockDraft(blocks.length))
    setCreating(true)
    setEditingMeta(false)
    setTargetForm(null)
  }

  const startEditMeta = () => {
    if (!selected) return
    setDraft({
      name: selected.name,
      startDate: selected.startDate,
      endDate: selected.endDate,
      note: selected.note,
      bwRateMinStr: selected.bwRateMin != null ? String(selected.bwRateMin) : '',
      bwRateMaxStr: selected.bwRateMax != null ? String(selected.bwRateMax) : '',
      rolloverTargets: null,
    })
    setEditingMeta(true)
    setCreating(false)
    setTargetForm(null)
  }

  const startRollover = () => {
    if (!selected || !evaluated) return
    const next = buildRolloverDraft(S, evaluated, today)
    if (!next) return
    setDraft({
      name: next.name,
      startDate: next.startDate,
      endDate: next.endDate,
      note: '',
      bwRateMinStr: next.bwRateMin != null ? String(next.bwRateMin) : '',
      bwRateMaxStr: next.bwRateMax != null ? String(next.bwRateMax) : '',
      rolloverTargets: next.targets.map(tgt => ({
        ...tgt,
        weightStr: String(shownWeight(S, tgt.exId, tgt.targetW)),
      })),
    })
    setCreating(true)
    setEditingMeta(false)
    setTargetForm(null)
  }

  const saveBlockForm = e => {
    e?.preventDefault?.()
    if (!draft.startDate || !draft.endDate || draft.endDate < draft.startDate) {
      toast(t('End date must be on or after start date.'))
      return
    }
    const minStr = String(draft.bwRateMinStr ?? '').trim()
    const maxStr = String(draft.bwRateMaxStr ?? '').trim()
    const bwRateMin = parseOptionalNum(minStr)
    const bwRateMax = parseOptionalNum(maxStr)
    if ((minStr && (bwRateMin == null || Math.abs(bwRateMin) > BW_PACE_MAX_ABS))
      || (maxStr && (bwRateMax == null || Math.abs(bwRateMax) > BW_PACE_MAX_ABS))) {
      toast(t('Enter a valid BW pace between -{0} and {0}.', BW_PACE_MAX_ABS))
      return
    }
    if (bwRateMin != null && bwRateMax != null && bwRateMin > bwRateMax) {
      toast(t('Min BW pace must be less than or equal to max.'))
      return
    }
    const payload = {
      name: draft.name,
      startDate: draft.startDate,
      endDate: draft.endDate,
      note: draft.note,
      bwRateMin,
      bwRateMax,
    }
    if (creating) {
      const targets = Array.isArray(draft.rolloverTargets)
        ? draft.rolloverTargets
          .map(tgt => {
            const wNum = parseOptionalNum(tgt.weightStr)
            if (wNum == null || wNum < 0) return null
            return {
              id: tgt.id,
              exId: tgt.exId,
              gymId: tgt.gymId,
              routineId: tgt.routineId,
              targetW: storedWeight(S, tgt.exId, wNum),
              targetReps: tgt.targetReps,
              maxRpe: tgt.maxRpe,
              baselineOverride: null,
            }
          })
          .filter(Boolean)
        : []
      let created = null
      update(s => { created = addBlock(s, { ...payload, targets }) })
      if (created) {
        setSelectedId(created.id)
        setCreating(false)
      }
    } else if (selected) {
      update(s => { updateBlock(s, selected.id, payload) })
      setEditingMeta(false)
    }
  }

  const saveTarget = payload => {
    if (!selected) return
    update(s => { upsertTarget(s, selected.id, payload) })
    setTargetForm(null)
  }

  const delTarget = tid => {
    if (!selected) return
    update(s => { removeTarget(s, selected.id, tid) })
  }

  const toggleClose = () => {
    if (!selected) return
    if (selected.closedAt) update(s => { reopenBlock(s, selected.id) })
    else update(s => { closeBlock(s, selected.id, today) })
  }

  const delBlock = () => {
    if (!selected) return
    const next = blocks.find(b => b.id !== selected.id)?.id || null
    update(s => { deleteBlock(s, selected.id) })
    setSelectedId(next)
    if (!next) setCreating(true)
  }

  const openInStats = exId => {
    useStatsPick.getState().pick({ id: exId, metric: 'e1rm' })
    closeThenNav(close, '/stats?section=lifts')
  }

  const renderBwPaceLine = (pace, testAttr) => {
    if (!pace) return null
    const hasGoal = pace.min != null || pace.max != null
    if (!pace.enough && pace.delta == null && !hasGoal) return null
    return (
      <div className="small muted" {...testAttr} style={{ fontVariantNumeric: 'tabular-nums' }}>
        {pace.enough ? (
          <>
            BW {signedNum(pace.ratePerWeek)} {pace.unit}/wk
            {pace.status && (
              <span style={{ color: bwPaceTint(pace.status), fontWeight: 600 }}> · {bwPaceLabel(pace.status)}</span>
            )}
          </>
        ) : pace.delta != null ? (
          <>
            <span className="dim">BW {signedNum(pace.delta)} {pace.unit}</span>
            {hasGoal && <span className="dim"> · {t('Need 2+ weeks & 3+ weigh-ins')}</span>}
          </>
        ) : (
          <span className="dim">{t('Need 2+ weeks & 3+ weigh-ins')}</span>
        )}
      </div>
    )
  }

  return (
    <div data-blocks-sheet="true" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <h3 style={{ margin: 0 }}>{t('Training blocks')}</h3>
        {!creating && <Button size="sm" icon="plus" onClick={startCreate}>{t('New block')}</Button>}
      </div>

      {blocks.length > 0 && !creating && (
        <div className="chips" style={{ flexWrap: 'wrap', gap: 6 }}>
          {blocks.map(b => (
            <button
              key={b.id}
              type="button"
              className={'chip' + (selected?.id === b.id ? ' on' : '')}
              onClick={() => { setSelectedId(b.id); setEditingMeta(false); setTargetForm(null) }}
            >
              {b.name}
            </button>
          ))}
        </div>
      )}

      {(creating || editingMeta) ? (
        <form onSubmit={saveBlockForm} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h4 style={{ margin: 0 }}>{creating ? t('Start a training block') : t('Edit block')}</h4>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="small dim">{t('Name')}</span>
            <input className="input" aria-label={t('Block name')} value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} />
          </label>
          <div className="row" style={{ gap: 8 }}>
            <label className="grow" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="small dim">{t('Start date')}</span>
              <input type="date" className="input" aria-label={t('Start date')} value={draft.startDate} onChange={e => setDraft(d => ({ ...d, startDate: e.target.value }))} />
            </label>
            <label className="grow" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="small dim">{t('End date')}</span>
              <input type="date" className="input" aria-label={t('End date')} value={draft.endDate} onChange={e => setDraft(d => ({ ...d, endDate: e.target.value }))} />
            </label>
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="small dim">{t('Note (optional)')}</span>
            <input className="input" aria-label={t('Block note')} value={draft.note} onChange={e => setDraft(d => ({ ...d, note: e.target.value }))} />
          </label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="small dim">{t('BW pace target (optional, {0}/wk)', profUnit)}</span>
            <div className="row" style={{ gap: 8 }}>
              <input
                type="number"
                className="input grow"
                step="0.05"
                min={-BW_PACE_MAX_ABS}
                max={BW_PACE_MAX_ABS}
                aria-label={t('Min ({0}/wk)', profUnit)}
                placeholder={t('Min ({0}/wk)', profUnit)}
                value={draft.bwRateMinStr ?? ''}
                onChange={e => setDraft(d => ({ ...d, bwRateMinStr: e.target.value }))}
              />
              <input
                type="number"
                className="input grow"
                step="0.05"
                min={-BW_PACE_MAX_ABS}
                max={BW_PACE_MAX_ABS}
                aria-label={t('Max ({0}/wk)', profUnit)}
                placeholder={t('Max ({0}/wk)', profUnit)}
                value={draft.bwRateMaxStr ?? ''}
                onChange={e => setDraft(d => ({ ...d, bwRateMaxStr: e.target.value }))}
              />
            </div>
          </div>
          {creating && Array.isArray(draft.rolloverTargets) && draft.rolloverTargets.length > 0 && (
            <div data-rollover-targets="true" style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid var(--sep)', paddingTop: 8 }}>
              <div className="small dim">{t('Roll over targets')}</div>
              {draft.rolloverTargets.map((tgt, idx) => {
                const name = blockExerciseName(S, tgt.exId)
                const tgtUnit = exUnitOf(S, tgt.exId)
                return (
                  <div key={tgt.id} className="row" style={{ gap: 8, alignItems: 'center' }} data-rollover-target={tgt.exId}>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="small" style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {name}
                        {tgt.gymId && <span className="dim"> · {gymNameFor(tgt.gymId)}</span>}
                        {tgt.routineId && <span className="dim"> · {routineNameFor(tgt.routineId)}</span>}
                      </div>
                      <div className="small dim">
                        × {tgt.targetReps}{tgt.maxRpe != null ? ` · RPE ≤ ${fmtNum(tgt.maxRpe)}` : ''} ({tgtUnit})
                      </div>
                    </div>
                    <input
                      type="number"
                      className="input"
                      step="0.25"
                      min="0"
                      style={{ width: 84, flexShrink: 0 }}
                      aria-label={nameIn(name, t('Total weight ({0})', tgtUnit))}
                      value={tgt.weightStr}
                      onChange={e => setDraft(d => ({
                        ...d,
                        rolloverTargets: d.rolloverTargets.map((x, i) => (i === idx ? { ...x, weightStr: e.target.value } : x)),
                      }))}
                    />
                    <button
                      type="button"
                      className="iconbtn"
                      aria-label={t('Remove {0}', name)}
                      onClick={() => setDraft(d => ({
                        ...d,
                        rolloverTargets: d.rolloverTargets.filter((_, i) => i !== idx),
                      }))}
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          {overlappingBlocks.length > 0 && (
            <div className="small" data-block-overlap-notice="true" style={{ color: 'var(--orange-ink)' }}>
              {t('Overlaps with {0}', overlappingBlocks.map(b => `${b.name} (${b.startDate} – ${b.endDate})`).join(', '))}
            </div>
          )}
          <div className="row" style={{ gap: 8 }}>
            {blocks.length > 0 && (
              <Button type="button" variant="ghost" onClick={() => { setCreating(false); setEditingMeta(false) }}>{t('Cancel')}</Button>
            )}
            <Button type="submit" variant="primary">{creating ? t('Create block') : t('Save block')}</Button>
          </div>
        </form>
      ) : targetForm && selected ? (
        <TargetEditor
          S={S}
          block={selected}
          initialTarget={targetForm.target}
          today={today}
          onSave={saveTarget}
          onCancel={() => setTargetForm(null)}
        />
      ) : selected && evaluated ? (
        <>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <div className="tt">{selected.name}</div>
              <div className="small dim">
                {selected.startDate} – {selected.endDate} · {lifecycleLabel(lifecycle)}
              </div>
              {renderBwPaceLine(evaluated.bwPace, { 'data-block-bw-pace': 'true' })}
              {selected.note && <div className="small muted">{selected.note}</div>}
            </div>
            <div className="row" style={{ gap: 4 }}>
              <button type="button" className="iconbtn" aria-label={t('Edit block')} onClick={startEditMeta}>
                <Icon name="pencil" />
              </button>
              <button type="button" className="iconbtn" aria-label={t('Delete block')} onClick={delBlock}>
                <Icon name="trash" />
              </button>
            </div>
          </div>

          {recap && (
            <div className="card" data-block-recap="true" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                <span className="tt">{t('Block recap')}</span>
                <span className="small muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {t('{0}/{1} targets hit', recap.hitCount, recap.totalTargets)} · {t('{0} sessions', recap.totalWorkouts)}
                  {recap.missedCount > 0 && <> · {recap.missedCount} {t('Missed')}</>}
                </span>
              </div>
              {renderBwPaceLine(recap.bwPace, { 'data-recap-bw-pace': 'true' })}
              {recap.lifts.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {recap.lifts.map(item => (
                    <div key={item.target.id} className="row small" style={{ justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {blockExerciseName(S, item.target.exId)}
                        {item.target.gymId && <span className="dim"> · {gymNameFor(item.target.gymId)}</span>}
                        {item.target.routineId && <span className="dim"> · {routineNameFor(item.target.routineId)}</span>}
                      </span>
                      <span style={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums', display: 'flex', gap: 6 }}>
                        <span style={{ color: item.status === 'hit' ? 'var(--green-ink)' : 'var(--label-2)', fontWeight: 600 }}>
                          {item.status === 'hit' ? t('Hit') : t('Missed')}
                        </span>
                        <span className="dim">
                          {item.e1rmDeltaPct != null ? `${signedNum(item.e1rmDeltaPct)}%` : '–'}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <Button size="sm" variant="primary" data-rollover-block="true" onClick={startRollover}>
                {t('Start next block')}
              </Button>
            </div>
          )}

          {evaluated.targets.length > 0 ? (
            <div className="list">
              {evaluated.targets.map(r => {
                const name = blockExerciseName(S, r.target.exId)
                const baseSrc = baselineSourceLabel(r.baseline.source)
                const baseDate = r.baseline.d ? ` · ${r.baseline.d}` : ''
                const stallDelta = r.status === 'stalled' ? formatStallDelta(r.stallHint) : ''
                const stallData = formatStallData(r.stallHint)
                return (
                  <div key={r.target.id} className="lrow" style={{ gap: 8, alignItems: 'flex-start' }}>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="row" style={{ gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
                        <span className="tt">
                          {name}
                          {r.target.gymId && <span className="dim small" data-target-gym={r.target.gymId}> · {gymNameFor(r.target.gymId)}</span>}
                          {r.target.routineId && <span className="dim small" data-target-routine={r.target.routineId}> · {routineNameFor(r.target.routineId)}</span>}
                        </span>
                        <span className="small" style={{ color: statusTint(r.status), fontWeight: 600 }} data-status={r.status}>
                          {statusLabel(r.status)}
                        </span>
                        {stallDelta && <span className="small dim" data-stall-delta="true">{stallDelta}</span>}
                      </div>
                      <div className="small muted">
                        {fmtNum(r.targetW)} {r.unit} × {r.target.targetReps}
                        {r.target.maxRpe != null && <> · RPE ≤ {fmtNum(r.target.maxRpe)}</>}
                        {r.targetE1rm != null && <> · {t('e1RM (RIR-adjusted)')}: {fmtNum(r.targetE1rm)} {r.unit}</>}
                      </div>
                      <TargetSparkline
                        series={r.e1rmSeries}
                        tint={statusTint(r.status)}
                        unit={r.unit}
                        baselineE1rm={r.baseline.e1rm}
                        targetE1rm={r.targetE1rm}
                      />
                      <div className="small dim">
                        {t('Baseline')}: {r.baseline.e1rm != null ? `${fmtNum(r.baseline.e1rm)} ${r.unit}` : '–'} ({baseSrc}{baseDate})
                      </div>
                      {r.status === 'stalled' && stallData && (
                        <div className="small dim" data-stall-hint="true">{stallData}</div>
                      )}
                      {r.excludedUnratedCount > 0 && (
                        <div className="small dim" data-excluded-unrated={r.excludedUnratedCount}>
                          {excludedUnratedText(r.excludedUnratedCount)}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="iconbtn"
                      data-open-stats={r.target.exId}
                      aria-label={nameIn(name, t('Stats'))}
                      title={t('Stats')}
                      onClick={() => openInStats(r.target.exId)}
                    >
                      <Icon name="chartLine" />
                    </button>
                    <button type="button" className="iconbtn" aria-label={t('Edit {0}', name)} onClick={() => setTargetForm({ mode: 'edit', target: r.target })}>
                      <Icon name="pencil" />
                    </button>
                    <button type="button" className="iconbtn" aria-label={t('Remove {0}', name)} onClick={() => delTarget(r.target.id)}>
                      <Icon name="trash" />
                    </button>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="empty">{t('No lift targets yet.')}</div>
          )}

          {/* Always allow adding targets to upcoming or already-started active blocks. */}
          {lifecycle !== 'closed' && (
            <Button icon="plus" data-add-target="true" onClick={() => setTargetForm({ mode: 'add', target: null })}>
              {t('Add target')}
            </Button>
          )}

          <div className="row" style={{ gap: 8 }}>
            <Button variant="ghost" onClick={toggleClose}>
              {selected.closedAt ? t('Reopen block') : t('Close block')}
            </Button>
            <Button variant="primary" onClick={close}>{t('Done')}</Button>
          </div>
        </>
      ) : null}
    </div>
  )
}

export const openBlocksSheet = (opts = {}) =>
  useUI.getState().openSheet(close => <BlocksSheet {...opts} close={close} />)
