import { describe, expect, it } from 'vitest'
import {
  blocksOf,
  normBlock,
  normTarget,
  blockLifecycle,
  elapsedDaysOf,
  elapsedFraction,
  evalTarget,
  evalBlock,
  activeOrUpcomingBlock,
  workoutBlockHits,
  workoutBlockUnratedExclusions,
  baselineOverrideE1rm,
  STALL_MIN_SESSIONS,
} from './blocks.js'
import { formatStallDelta } from '../components/BlocksCard.jsx'

const VALID_STATUSES = new Set([
  'hit',
  'ready',
  'low_exposure',
  'stalled',
  'behind',
  'on_pace',
  'no_data',
])

const EX_POOL = [
  '0025',       // barbell bench press
  '0043',       // barbell squat
  '0293',       // dumbbell row (side-capable)
  '0841',       // weighted pull-up (RPT calisthenics)
  '0652',       // hanging pull-up (RPT calisthenics)
  '0251',       // chest dip (RPT calisthenics)
  '0017',       // assisted machine (check isAssisted)
  'custom-1',   // user-created custom lift
  '99999',      // non-catalogue exercise id
]

const GYMS = [null, 'g1', 'g2', 'g3']
const BRANDS = ['', 'Hammer', 'Panatta', 'hammer', 'Life Fitness']

// Deterministic seeded PRNG (mulberry32) so every failure is reproducible.
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)]
const randInt = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1))
const randFloat = (rng, lo, hi) => lo + rng() * (hi - lo)

function addDaysISO(baseIso, delta) {
  const ms = Date.parse(`${baseIso}T12:00:00Z`) + delta * 86400000
  return new Date(ms).toISOString().slice(0, 10)
}

function findNonFinite(val, path = 'root', seen = new WeakSet()) {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return `${path}=${String(val)}`
    return null
  }
  if (!val || typeof val !== 'object') return null
  if (seen.has(val)) return null
  seen.add(val)
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      const bad = findNonFinite(val[i], `${path}[${i}]`, seen)
      if (bad) return bad
    }
    return null
  }
  for (const [k, v] of Object.entries(val)) {
    const bad = findNonFinite(v, `${path}.${k}`, seen)
    if (bad) return bad
  }
  return null
}

function collectEvalTargetIssues(res, label) {
  const issues = []
  if (res === null) return issues

  const nf = findNonFinite(res, 'res')
  if (nf) issues.push(`${label}: non-finite leak at ${nf}`)

  if (!VALID_STATUSES.has(res.status)) {
    issues.push(`${label}: invalid status=${String(res.status)}`)
  }
  if (
    res.progress !== null
    && !(typeof res.progress === 'number' && Number.isFinite(res.progress) && res.progress >= 0 && res.progress <= 1)
  ) {
    issues.push(`${label}: progress out of [0,1]|null: ${String(res.progress)}`)
  }
  if (!(typeof res.elapsed === 'number' && Number.isFinite(res.elapsed) && res.elapsed >= 0 && res.elapsed <= 1)) {
    issues.push(`${label}: elapsed out of [0,1]: ${String(res.elapsed)}`)
  }
  if (!Number.isInteger(res.elapsedDays) || res.elapsedDays < 0) {
    issues.push(`${label}: invalid elapsedDays: ${String(res.elapsedDays)}`)
  }
  if (!Number.isInteger(res.sessionsCount) || res.sessionsCount < 0) {
    issues.push(`${label}: invalid sessionsCount: ${String(res.sessionsCount)}`)
  }
  if (!Number.isInteger(res.recent21Count) || res.recent21Count < 0) {
    issues.push(`${label}: invalid recent21Count: ${String(res.recent21Count)}`)
  }
  if (!Number.isInteger(res.excludedUnratedCount) || res.excludedUnratedCount < 0) {
    issues.push(`${label}: invalid excludedUnratedCount: ${String(res.excludedUnratedCount)}`)
  }
  if (!(typeof res.targetW === 'number' && Number.isFinite(res.targetW) && res.targetW >= 0)) {
    issues.push(`${label}: invalid targetW: ${String(res.targetW)}`)
  }
  if (res.targetE1rm !== null && !(Number.isFinite(res.targetE1rm) && res.targetE1rm > 0)) {
    issues.push(`${label}: invalid targetE1rm: ${String(res.targetE1rm)}`)
  }
  if (res.bestBlockE1rm !== null && !(Number.isFinite(res.bestBlockE1rm) && res.bestBlockE1rm > 0)) {
    issues.push(`${label}: invalid bestBlockE1rm: ${String(res.bestBlockE1rm)}`)
  }
  if (res.baseline?.e1rm !== null && !(Number.isFinite(res.baseline?.e1rm) && res.baseline.e1rm > 0)) {
    issues.push(`${label}: invalid baseline.e1rm: ${String(res.baseline?.e1rm)}`)
  }
  if (!Array.isArray(res.e1rmSeries) || res.e1rmSeries.length > res.sessionsCount) {
    issues.push(`${label}: invalid e1rmSeries length=${res.e1rmSeries?.length} vs sessionsCount=${res.sessionsCount}`)
  } else {
    for (let i = 0; i < res.e1rmSeries.length; i++) {
      const p = res.e1rmSeries[i]
      if (!(Number.isFinite(p?.e1rm) && p.e1rm > 0)) {
        issues.push(`${label}: invalid e1rmSeries[${i}].e1rm=${String(p?.e1rm)}`)
      }
    }
  }

  if (res.status === 'stalled') {
    const h = res.stallHint
    if (!h) {
      issues.push(`${label}: stalled without stallHint`)
    } else {
      if (!Number.isInteger(h.sessionCount) || h.sessionCount < STALL_MIN_SESSIONS) {
        issues.push(`${label}: stalled sessionCount=${String(h.sessionCount)} < ${STALL_MIN_SESSIONS}`)
      }
      if (!Number.isInteger(h.ratedCount) || h.ratedCount < 0 || h.ratedCount > h.sessionCount) {
        issues.push(`${label}: stalled ratedCount=${String(h.ratedCount)} vs sessionCount=${String(h.sessionCount)}`)
      }
      if (!(h.refE1rm > 0 && h.winBest > 0)) {
        issues.push(`${label}: stalled invalid refE1rm=${h.refE1rm} winBest=${h.winBest}`)
      }
      if (!(typeof h.e1rmDeltaPct === 'number' && Number.isFinite(h.e1rmDeltaPct) && h.e1rmDeltaPct < 2)) {
        issues.push(`${label}: stalled e1rmDeltaPct invalid/ge2: ${String(h.e1rmDeltaPct)}`)
      }
      if (Object.is(h.e1rmDeltaPct, -0)) {
        issues.push(`${label}: stalled e1rmDeltaPct is -0`)
      }
      if (h.winBest >= h.refE1rm && h.e1rmDeltaPct < 0) {
        issues.push(`${label}: stalled sign mismatch winBest>=refE1rm (${h.winBest}>=${h.refE1rm}) but delta=${h.e1rmDeltaPct}`)
      }
      if (h.winBest < h.refE1rm && h.e1rmDeltaPct > 0) {
        issues.push(`${label}: stalled sign mismatch winBest<refE1rm (${h.winBest}<${h.refE1rm}) but delta=${h.e1rmDeltaPct}`)
      }
      const txt = formatStallDelta(h)
      if (!txt) {
        issues.push(`${label}: formatStallDelta returned empty string for stalled target`)
      } else {
        if (txt.startsWith('-0.0%')) issues.push(`${label}: formatStallDelta displayed -0.0%: ${txt}`)
        const m = /^([+-]?\d+(?:\.\d+)?)%/.exec(txt)
        if (!m || !Number.isFinite(Number(m[1])) || Number(m[1]) >= 2.0) {
          issues.push(`${label}: formatStallDelta displayed >=2.0 or unparseable: ${txt}`)
        }
      }
    }
  } else if (res.stallHint !== null) {
    issues.push(`${label}: non-stalled status=${res.status} has stallHint`)
  }
  return issues
}

function collectEvalBlockIssues(ev, label) {
  const issues = []
  if (ev === null) return issues
  const nf = findNonFinite(ev, 'ev')
  if (nf) issues.push(`${label}: evalBlock non-finite leak at ${nf}`)
  if (ev.totalTargets !== ev.targets.length) {
    issues.push(`${label}: totalTargets=${ev.totalTargets} !== targets.length=${ev.targets.length}`)
  }
  if (
    ev.hitCount < 0
    || ev.readyCount < 0
    || ev.stalledCount < 0
    || ev.hitCount + ev.readyCount + ev.stalledCount > ev.totalTargets
  ) {
    issues.push(`${label}: bad summary counts hit=${ev.hitCount} ready=${ev.readyCount} stalled=${ev.stalledCount} total=${ev.totalTargets}`)
  }
  for (let i = 0; i < ev.targets.length; i++) {
    issues.push(...collectEvalTargetIssues(ev.targets[i], `${label}.targets[${i}]`))
  }
  return issues
}

function collectHitsIssues(hits, w, label) {
  const issues = []
  if (!Array.isArray(hits)) {
    issues.push(`${label}: workoutBlockHits did not return array`)
    return issues
  }
  const nf = findNonFinite(hits, 'hits')
  if (nf) issues.push(`${label}: workoutBlockHits non-finite leak at ${nf}`)
  for (let i = 0; i < hits.length; i++) {
    const item = hits[i]
    if (item?.result?.status !== 'hit') {
      issues.push(`${label}.hits[${i}]: status=${String(item?.result?.status)} !== 'hit'`)
    }
    if (item?.result?.hit?.workoutId !== w?.id) {
      issues.push(`${label}.hits[${i}]: hit.workoutId=${String(item?.result?.hit?.workoutId)} !== w.id=${String(w?.id)}`)
    }
    issues.push(...collectEvalTargetIssues(item?.result, `${label}.hits[${i}].result`))
  }
  return issues
}

function assertNoIssues(issues) {
  if (issues.length) {
    const unique = []
    const seen = new Set()
    for (const msg of issues) {
      const key = msg.replace(/^[^:]+:\s*/, '')
      if (!seen.has(key)) {
        seen.add(key)
        unique.push(msg)
      }
      if (unique.length >= 25) break
    }
    throw new Error(`Found ${issues.length} invariant violation(s) (${unique.length} shown):\n` + unique.join('\n'))
  }
}

function makeRandomSet(rng) {
  const kind = rng()
  const done = rng() < 0.85
  const baseW = pick(rng, [0, 2.5, 20, 40, 60, 80, 100, 140, 225, Math.round(randFloat(rng, 0, 200) * 4) / 4])
  const r = randInt(rng, 0, 18)
  const effortMode = pick(rng, ['rpe', 'rir', 'failure', 'none'])
  const effort = effortMode === 'rpe'
    ? { rpe: pick(rng, [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10]) }
    : effortMode === 'rir'
      ? { rir: pick(rng, [0, 0.5, 1, 1.5, 2, 3, 4]) }
      : effortMode === 'failure'
        ? { failure: true }
        : {}

  if (kind < 0.2) {
    return {
      w: baseW,
      r: r * 2,
      done,
      sides: {
        L: { w: baseW, r, done, ...effort },
        R: {
          w: Math.max(0, baseW + pick(rng, [-5, -2.5, 0, 2.5])),
          r: Math.max(0, r + pick(rng, [-2, -1, 0, 1])),
          done: rng() < 0.9 ? done : !done,
          ...(rng() < 0.8 ? effort : {}),
        },
      },
    }
  }
  if (kind < 0.35) {
    const act = Math.max(1, r)
    const c1 = randInt(rng, 1, 3)
    const c2 = randInt(rng, 1, 2)
    return {
      w: baseW,
      r: act + c1 + c2,
      type: 'restpause',
      act: true,
      clusters: [{ r: c1, restSec: 15 }, { r: c2, restSec: 15 }],
      done,
      ...effort,
    }
  }
  if (kind < 0.45) {
    return { w: baseW, r, phase: 'warmup', done: true }
  }
  return { w: baseW, r, done, ...effort }
}

function makeRandomTarget(rng, idx, pool) {
  const exId = pick(rng, pool)
  const gymId = pick(rng, GYMS)
  const hasOverride = rng() < 0.25
  return {
    id: `t${idx}`,
    exId,
    ...(gymId ? { gymId } : {}),
    targetW: pick(rng, [0, 20, 60, 80, 100, 120, 200, Math.round(randFloat(rng, 0, 250) * 4) / 4]),
    targetReps: randInt(rng, 1, 15),
    maxRpe: pick(rng, [null, 6, 7, 7.5, 8, 8.5, 9, 9.5, 10]),
    ...(hasOverride
      ? {
          baselineOverride: rng() < 0.2
            ? Math.round(randFloat(rng, 10, 250) * 10) / 10
            : {
                w: Math.round(randFloat(rng, 0, 200) * 4) / 4,
                r: randInt(rng, 1, 12),
                ...(rng() < 0.7 ? { rpe: pick(rng, [6, 7, 8, 8.5, 9, 9.5, 10]) } : {}),
              },
        }
      : {}),
  }
}

function makeRandomState(rng) {
  const unit = pick(rng, ['kg', 'lb'])
  const exUnit = {}
  const exGym = {}
  const dbLoad = {}
  for (const exId of EX_POOL) {
    if (rng() < 0.25) exUnit[exId] = { unit: pick(rng, ['kg', 'lb']), _ts: 1 }
    if (rng() < 0.25) {
      exGym[exId] = {
        split: true,
        brands: { g1: pick(rng, BRANDS), g2: pick(rng, BRANDS) },
        _ts: 1,
      }
    }
    if (rng() < 0.2) dbLoad[exId] = { mode: pick(rng, ['each', 'total']), _ts: 1 }
  }

  const baseDate = '2027-01-04'
  const numBlocks = randInt(rng, 1, 3)
  const forkBlocks = []
  for (let b = 0; b < numBlocks; b++) {
    const startOffset = randInt(rng, -40, 40)
    const span = randInt(rng, 0, 120)
    const startDate = addDaysISO(baseDate, startOffset)
    const endDate = addDaysISO(startDate, span)
    const closedAt = rng() < 0.25 ? addDaysISO(startDate, randInt(rng, -10, span + 10)) : null
    const numTargets = randInt(rng, 1, 4)
    const targets = []
    for (let t = 0; t < numTargets; t++) {
      // Occasionally force duplicate (exId, gymId) inside one block
      if (t > 0 && rng() < 0.2) {
        targets.push({ ...targets[0], id: `t${b}_${t}` })
      } else {
        targets.push(makeRandomTarget(rng, `${b}_${t}`, EX_POOL))
      }
    }
    forkBlocks.push({ id: `b${b}`, name: `Block ${b + 1}`, startDate, endDate, closedAt, note: '', targets })
  }

  const numWorkouts = randInt(rng, 0, 15)
  const workouts = []
  for (let i = 0; i < numWorkouts; i++) {
    const d = addDaysISO(baseDate, randInt(rng, -50, 130))
    const gymId = pick(rng, GYMS)
    const numEntries = randInt(rng, 0, 3)
    const entries = []
    for (let j = 0; j < numEntries; j++) {
      const exId = pick(rng, EX_POOL)
      const brand = pick(rng, BRANDS)
      const numSets = randInt(rng, 0, 5)
      const sets = []
      for (let k = 0; k < numSets; k++) sets.push(makeRandomSet(rng))
      entries.push({
        id: exId,
        ...(brand ? { brand } : {}),
        ...(rng() < 0.1 ? { noProg: true } : {}),
        target: {
          mode: pick(rng, ['reps', 'reps', 'reps', 'time', 'cardio']),
          ...(rng() < 0.08 ? { assisted: true } : {}),
          ...(rng() < 0.1 ? { side: true } : {}),
        },
        sets,
      })
    }
    workouts.push({
      id: `w${i}`,
      d,
      start: Date.parse(`${d}T12:00:00Z`),
      end: Date.parse(`${d}T13:00:00Z`),
      ...(gymId ? { gym: { id: gymId, name: `Gym ${gymId}` } } : {}),
      ...(rng() < 0.08 ? { noProg: true } : {}),
      ...(rng() < 0.08 ? { excludeFromProgression: true } : {}),
      ...(rng() < 0.4 ? { bw: Math.round(randFloat(rng, 50, 120) * 10) / 10 } : {}),
      entries,
    })
  }

  const numBw = randInt(rng, 0, 6)
  const bodyweight = []
  for (let i = 0; i < numBw; i++) {
    const d = addDaysISO(baseDate, randInt(rng, -40, 120))
    bodyweight.push({ d, w: Math.round(randFloat(rng, 50, 120) * 10) / 10, t: Date.parse(`${d}T08:00:00Z`) })
  }

  const today = addDaysISO(baseDate, randInt(rng, -20, 140))
  const S = {
    unit,
    workouts,
    bodyweight,
    exUnit,
    exGym,
    dbLoad,
    customEx: [{ id: 'custom-1', n: 'Custom Weighted Pull-Up', eq: 'weighted', custom: true }],
    forkBlocks,
  }
  return { S, today }
}

describe('Exhaustive stress, property invariants, and adversarial fuzzing for blocks.js', () => {
  it('holds all evalTarget/evalBlock/workoutBlockHits invariants across 2,000 randomized blocks, targets, and workout histories', () => {
    const rng = mulberry32(0x1b10c401)
    const issues = []
    for (let i = 0; i < 2000; i++) {
      const { S, today } = makeRandomState(rng)
      try {
        const active = activeOrUpcomingBlock(S, today)
        if (active) {
          issues.push(...collectEvalBlockIssues(evalBlock(S, active, today), `case#${i}:active`))
        }
        for (const b of S.forkBlocks) {
          const ev = evalBlock(S, b, today)
          issues.push(...collectEvalBlockIssues(ev, `case#${i}:block=${b.id}`))
        }
        if (S.workouts.length > 0) {
          const sample = S.workouts[i % S.workouts.length]
          issues.push(...collectHitsIssues(workoutBlockHits(S, sample), sample, `case#${i}:hits`))
          const ex = workoutBlockUnratedExclusions(S, sample)
          const nfEx = findNonFinite(ex, 'excl')
          if (nfEx) issues.push(`case#${i}: unrated exclusions non-finite ${nfEx}`)
        }
      } catch (err) {
        issues.push(`case#${i}: THREW ${err?.stack || err}`)
      }
    }
    assertNoIssues(issues)
  }, 30000)

  it('never displays stall delta >= 2.0 or negative-where-invalid across 1,000 randomized stall-boundary scenarios', () => {
    const rng = mulberry32(0x57a11b0c)
    const issues = []
    for (let i = 0; i < 1000; i++) {
      const exId = pick(rng, ['0025', '0043', '0841', '0293'])
      const unit = pick(rng, ['kg', 'lb'])
      const baseW = pick(rng, [40, 80, 100, 150, 250, 315])
      const reps = pick(rng, [1, 3, 5, 6, 8, 10])
      const maxRpe = pick(rng, [8, 8.5, 9, 9.5, 10])
      const target = { id: 't1', exId, targetW: baseW * 1.5, targetReps: reps, maxRpe }
      const block = { id: 'b1', name: 'Stall', startDate: '2027-01-04', endDate: '2027-04-30', closedAt: null, note: '', targets: [target] }
      const nSessions = randInt(rng, 4, 10)
      const workouts = []

      if (rng() < 0.7) {
        workouts.push({
          id: 'pre',
          d: '2026-12-28',
          start: Date.parse('2026-12-28T12:00:00Z'),
          entries: [{ id: exId, target: { mode: 'reps' }, sets: [{ w: baseW, r: reps, rpe: maxRpe, done: true }] }],
        })
      }

      let dayOffset = 0
      for (let s = 0; s < nSessions; s++) {
        dayOffset += s === 0 ? 0 : randInt(rng, 4, 10)
        const d = addDaysISO('2027-01-04', dayOffset)
        const factor = pick(rng, [0.9, 0.98, 0.999, 1.0, 1.0005, 1.015, 1.019, 1.0196, 1.0199, 1.02, 1.021, 1.025])
        const w = Math.round(baseW * factor * 100) / 100
        const rpe = pick(rng, [maxRpe - 0.5, maxRpe])
        workouts.push({
          id: `w${s}`,
          d,
          start: Date.parse(`${d}T12:00:00Z`),
          entries: [{ id: exId, target: { mode: 'reps' }, sets: [{ w, r: reps, rpe, done: true }] }],
        })
      }
      const today = addDaysISO('2027-01-04', dayOffset)
      const bodyweight = rng() < 0.6
        ? [
            { d: '2027-01-04', w: round2(randFloat(rng, 70, 90)), t: Date.parse('2027-01-04T08:00:00Z') },
            { d: today, w: round2(randFloat(rng, 70, 90)), t: Date.parse(`${today}T08:00:00Z`) },
          ]
        : []
      const S = {
        unit,
        workouts,
        bodyweight,
        exUnit: rng() < 0.25 ? { [exId]: { unit: unit === 'kg' ? 'lb' : 'kg', _ts: 1 } } : {},
        forkBlocks: [block],
      }
      try {
        const res = evalTarget(S, block, target, today)
        issues.push(...collectEvalTargetIssues(res, `stall#${i}`))
      } catch (err) {
        issues.push(`stall#${i}: THREW ${err?.stack || err}`)
      }
    }
    assertNoIssues(issues)
  }, 30000)

  it('tolerates malformed and adversarial weights, reps, effort, bodyweight, and missing fields without throwing or leaking NaN/Infinity', () => {
    const rng = mulberry32(0xad7e5a11)
    const hostileNums = [
      -100, -0.01, -0, 0, 0.0001, 1e10, 1e20, 1e308, Number.MAX_VALUE,
      NaN, Infinity, -Infinity, '100', 'NaN', '', null, undefined, {}, [],
    ]
    const issues = []

    // Deterministic matrix of hostile target & set inputs
    const baseBlock = { id: 'b1', name: 'Bad', startDate: '2027-01-04', endDate: '2027-03-28', closedAt: null, note: '', targets: [] }
    for (let i = 0; i < hostileNums.length; i++) {
      const hv = hostileNums[i]
      const target = { id: 't1', exId: '0025', targetW: hv, targetReps: hv, maxRpe: hv, baselineOverride: hv }
      const S = {
        unit: 'kg',
        workouts: [
          {
            id: 'w1',
            d: '2027-01-10',
            start: hv,
            bw: hv,
            entries: [
              { id: '0025', target: { mode: 'reps' }, sets: [{ w: hv, r: hv, rpe: hv, rir: hv, done: true }] },
            ],
          },
        ],
        bodyweight: [{ d: '2027-01-10', w: hv, t: hv }],
        forkBlocks: [{ ...baseBlock, targets: [target] }],
      }
      try {
        const res = evalTarget(S, S.forkBlocks[0], target, '2027-01-20')
        issues.push(...collectEvalTargetIssues(res, `det#${i}(hv=${String(hv)})`))
        const ov = baselineOverrideE1rm(S, '0025', hv)
        if (ov !== null && !Number.isFinite(ov)) {
          issues.push(`det#${i}: baselineOverrideE1rm returned non-finite ${String(ov)}`)
        }
        const ovObj = baselineOverrideE1rm(S, '0025', { w: hv, r: hv, rpe: hv })
        if (ovObj !== null && !Number.isFinite(ovObj)) {
          issues.push(`det#${i}: baselineOverrideE1rm({w,r,rpe}) returned non-finite ${String(ovObj)}`)
        }
      } catch (err) {
        issues.push(`det#${i}(hv=${String(hv)}): THREW ${err?.message || err}`)
      }
    }

    // Explicit overflow repros with valid targetReps/maxRpe (previously leaked Infinity/NaN)
    for (const huge of [1e308, Number.MAX_VALUE]) {
      const ovTarget = { id: 't-ov', exId: '0025', targetW: 100, targetReps: 5, maxRpe: 9, baselineOverride: huge }
      const ovS = {
        unit: 'kg',
        workouts: [{ id: 'w1', d: '2027-01-10', start: Date.parse('2027-01-10T12:00:00Z'), entries: [{ id: '0025', target: { mode: 'reps' }, sets: [{ w: 90, r: 5, rpe: 9, done: true }] }] }],
        bodyweight: [],
        forkBlocks: [{ ...baseBlock, targets: [ovTarget] }],
      }
      issues.push(...collectEvalTargetIssues(evalTarget(ovS, ovS.forkBlocks[0], ovTarget, '2027-01-20'), `overflow-override(${huge})`))

      const pinTarget = { id: 't-pin', exId: '0025', targetW: huge, targetReps: 5, maxRpe: 9 }
      const pinS = { unit: 'kg', exUnit: { '0025': { unit: 'lb', _ts: 1 } }, workouts: [], bodyweight: [], forkBlocks: [{ ...baseBlock, targets: [pinTarget] }] }
      issues.push(...collectEvalTargetIssues(evalTarget(pinS, pinS.forkBlocks[0], pinTarget, '2027-01-20'), `overflow-lb-pin(${huge})`))

      const stallTarget = { id: 't-stall', exId: '0025', targetW: 130, targetReps: 5, maxRpe: 9 }
      const stallS = {
        unit: 'kg',
        bodyweight: [
          { d: '2027-01-04', w: huge, t: Date.parse('2027-01-04T08:00:00Z') },
          { d: '2027-01-28', w: huge, t: Date.parse('2027-01-28T08:00:00Z') },
        ],
        workouts: ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-28'].map((d, idx) => ({
          id: `ws${idx}`,
          d,
          start: Date.parse(`${d}T12:00:00Z`),
          entries: [{ id: '0025', target: { mode: 'reps' }, sets: [{ w: 100, r: 5, rpe: 9, done: true }] }],
        })),
        forkBlocks: [{ ...baseBlock, targets: [stallTarget] }],
      }
      issues.push(...collectEvalTargetIssues(evalTarget(stallS, stallS.forkBlocks[0], stallTarget, '2027-01-28'), `overflow-stall-bw(${huge})`))
    }

    // 500 randomized hostile states (missing fields, non-arrays, hostile effort/weights/sides)
    for (let i = 0; i < 500; i++) {
      const target = {
        id: pick(rng, ['t1', '', null, 123]),
        exId: pick(rng, ['0025', '0841', '0293', '', null, '99999']),
        targetW: pick(rng, hostileNums),
        targetReps: pick(rng, [1, 5, 10, ...hostileNums]),
        maxRpe: pick(rng, [null, 8, 9, 10, ...hostileNums]),
        baselineOverride: rng() < 0.5 ? pick(rng, hostileNums) : {
          w: pick(rng, hostileNums),
          r: pick(rng, hostileNums),
          rpe: pick(rng, hostileNums),
        },
      }
      const block = { ...baseBlock, targets: [target] }
      const workouts = rng() < 0.1
        ? pick(rng, [null, 'bad', {}, 42])
        : Array.from({ length: randInt(rng, 0, 5) }, (_, idx) => {
            if (rng() < 0.15) return null
            const d = addDaysISO('2027-01-04', randInt(rng, -20, 60))
            const entries = rng() < 0.15
              ? pick(rng, [null, 'bad', {}])
              : [{
                  id: pick(rng, ['0025', '0841', '0293', null]),
                  target: rng() < 0.2 ? null : { mode: 'reps' },
                  sets: rng() < 0.15
                    ? pick(rng, [null, 'bad'])
                    : [
                        rng() < 0.4
                          ? {
                              w: pick(rng, hostileNums),
                              r: pick(rng, hostileNums),
                              done: true,
                              sides: {
                                L: { w: pick(rng, hostileNums), r: pick(rng, hostileNums), rpe: pick(rng, hostileNums), rir: pick(rng, hostileNums), done: true },
                                R: { w: pick(rng, hostileNums), r: pick(rng, hostileNums), rpe: pick(rng, hostileNums), rir: pick(rng, hostileNums), done: true },
                              },
                            }
                          : {
                              w: pick(rng, hostileNums),
                              r: pick(rng, hostileNums),
                              rpe: pick(rng, hostileNums),
                              rir: pick(rng, hostileNums),
                              done: true,
                            },
                      ],
                }]
            return { id: `w${idx}`, d, start: pick(rng, [Date.parse(`${d}T12:00:00Z`), NaN, Infinity, null]), bw: pick(rng, hostileNums), entries }
          })
      const S = {
        unit: pick(rng, ['kg', 'lb', 'stone', null]),
        workouts,
        bodyweight: rng() < 0.15 ? pick(rng, [null, 'bad']) : [{ d: '2027-01-05', w: pick(rng, hostileNums), t: pick(rng, hostileNums) }],
        exUnit: rng() < 0.15 ? null : { '0025': { unit: pick(rng, ['kg', 'lb', 'bad']), _ts: 1 } },
        forkBlocks: rng() < 0.1 ? 'bad' : [block],
      }
      try {
        issues.push(...collectEvalTargetIssues(evalTarget(S, block, target, '2027-02-01'), `hostile#${i}:evalTarget`))
        issues.push(...collectEvalBlockIssues(evalBlock(S, block, '2027-02-01'), `hostile#${i}:evalBlock`))
        if (Array.isArray(workouts) && workouts[0]) {
          issues.push(...collectHitsIssues(workoutBlockHits(S, workouts[0]), workouts[0], `hostile#${i}:hits`))
        }
      } catch (err) {
        issues.push(`hostile#${i}: THREW ${err?.message || err}`)
      }
    }
    assertNoIssues(issues)
  }, 30000)

  it('handles Feb 29 (leap and non-leap), zero-day blocks, reversed dates, and malformed date/today inputs safely', () => {
    const dateCases = [
      { label: 'leap-day-start', start: '2028-02-29', end: '2028-05-23', closedAt: null, today: '2028-02-29', wd: '2028-02-29' },
      { label: 'leap-day-end', start: '2028-01-01', end: '2028-02-29', closedAt: null, today: '2028-03-01', wd: '2028-02-29' },
      { label: 'leap-day-closed', start: '2028-01-01', end: '2028-05-01', closedAt: '2028-02-29', today: '2028-04-01', wd: '2028-02-29' },
      { label: 'non-leap-feb29-start', start: '2027-02-29', end: '2027-05-01', closedAt: null, today: '2027-03-01', wd: '2027-03-01' },
      { label: 'non-leap-feb29-end', start: '2027-01-01', end: '2027-02-29', closedAt: null, today: '2027-03-01', wd: '2027-02-28' },
      { label: 'non-leap-feb29-closed', start: '2027-01-01', end: '2027-05-01', closedAt: '2027-02-29', today: '2027-03-01', wd: '2027-02-28' },
      { label: 'zero-day-block-on-day', start: '2027-01-04', end: '2027-01-04', closedAt: null, today: '2027-01-04', wd: '2027-01-04' },
      { label: 'zero-day-block-before', start: '2027-01-04', end: '2027-01-04', closedAt: null, today: '2027-01-03', wd: '2027-01-04' },
      { label: 'zero-day-block-after', start: '2027-01-04', end: '2027-01-04', closedAt: null, today: '2027-01-05', wd: '2027-01-04' },
      { label: 'reversed-dates', start: '2027-03-28', end: '2027-01-04', closedAt: null, today: '2027-02-01', wd: '2027-02-01' },
      { label: 'today-invalid-feb29', start: '2027-01-04', end: '2027-03-28', closedAt: null, today: '2027-02-29', wd: '2027-01-10' },
      { label: 'today-not-a-date', start: '2027-01-04', end: '2027-03-28', closedAt: null, today: 'not-a-date', wd: '2027-01-10' },
      { label: 'today-empty', start: '2027-01-04', end: '2027-03-28', closedAt: null, today: '', wd: '2027-01-10' },
      { label: 'today-null', start: '2027-01-04', end: '2027-03-28', closedAt: null, today: null, wd: '2027-01-10' },
      { label: 'workout-bad-date', start: '2027-01-04', end: '2027-03-28', closedAt: null, today: '2027-01-20', wd: 'bad' },
    ]
    const issues = []
    for (const c of dateCases) {
      const target = { id: 't1', exId: '0025', targetW: 100, targetReps: 5, maxRpe: 9 }
      const block = { id: 'b1', name: c.label, startDate: c.start, endDate: c.end, closedAt: c.closedAt, note: '', targets: [target] }
      const w = {
        id: 'w1',
        d: c.wd,
        start: Number.isNaN(Date.parse(`${c.wd}T12:00:00Z`)) ? NaN : Date.parse(`${c.wd}T12:00:00Z`),
        entries: [{ id: '0025', target: { mode: 'reps' }, sets: [{ w: 95, r: 5, rpe: 9, done: true }] }],
      }
      const S = { unit: 'kg', workouts: [w], bodyweight: [], forkBlocks: [block] }
      try {
        const norm = normBlock(block)
        if (norm) {
          const life = blockLifecycle(norm, c.today)
          if (typeof life !== 'string') issues.push(`${c.label}: invalid lifecycle ${String(life)}`)
          const ed = elapsedDaysOf(norm, c.today)
          if (!Number.isFinite(ed) || ed < 0) issues.push(`${c.label}: elapsedDaysOf=${String(ed)}`)
          const ef = elapsedFraction(norm, c.today)
          if (!Number.isFinite(ef) || ef < 0 || ef > 1) issues.push(`${c.label}: elapsedFraction=${String(ef)}`)
        }
        issues.push(...collectEvalTargetIssues(evalTarget(S, block, target, c.today), c.label))
        issues.push(...collectEvalBlockIssues(evalBlock(S, block, c.today), c.label))
        issues.push(...collectHitsIssues(workoutBlockHits(S, w), w, `${c.label}:hits`))
      } catch (err) {
        issues.push(`${c.label}: THREW ${err?.message || err}`)
      }
    }
    assertNoIssues(issues)
  })

  it('handles duplicate IDs, non-catalogue exercise IDs, prototype keys, and exMerged IDs without exceptions or non-finite leaks', () => {
    const protoKeys = ['__proto__', 'constructor', 'toString', 'valueOf']
    const nonCatIds = ['custom-missing', '99999', 'unknown_ex', ...protoKeys]
    const issues = []

    const mkMapWith = (k, v) => Object.fromEntries([[k, v]])

    for (const exId of nonCatIds) {
      const target = { id: 't1', exId, gymId: protoKeys.includes(exId) ? exId : null, targetW: 100, targetReps: 5, maxRpe: 9 }
      const block = { id: 'b1', name: 'Proto', startDate: '2027-01-04', endDate: '2027-03-28', closedAt: null, note: '', targets: [target] }
      const w = {
        id: 'w1',
        d: '2027-01-10',
        start: Date.parse('2027-01-10T12:00:00Z'),
        entries: [{ id: exId, target: { mode: 'reps' }, sets: [{ w: 100, r: 5, rpe: 9, done: true }] }],
      }
      const S = {
        unit: 'kg',
        workouts: [w],
        bodyweight: [],
        exUnit: mkMapWith(exId, { unit: 'lb', _ts: 1 }),
        exGym: mkMapWith(exId, { split: true, brands: mkMapWith('g1', 'Brand'), _ts: 1 }),
        forkBlocks: [block],
      }
      try {
        issues.push(...collectEvalTargetIssues(evalTarget(S, block, target, '2027-01-20'), `nonCat(${exId})`))
        issues.push(...collectEvalBlockIssues(evalBlock(S, block, '2027-01-20'), `nonCat(${exId})`))
        issues.push(...collectHitsIssues(workoutBlockHits(S, w), w, `nonCat(${exId}):hits`))
      } catch (err) {
        issues.push(`nonCat(${exId}): THREW ${err?.message || err}`)
      }
    }

    // Duplicate IDs (block.id, target.id, exId+gymId, workout.id) + exMerged variations
    const exMergedCases = [
      { label: 'target-merged-away', exMerged: { '0025': { into: '0043', _ts: 1 } } },
      { label: 'workout-merged-away', exMerged: { 'custom-old': { into: '0025', _ts: 1 } } },
      { label: 'three-hop-chain', exMerged: { a: { into: 'b', _ts: 1 }, b: { into: 'c', _ts: 2 }, c: { into: '0025', _ts: 3 } } },
      { label: 'cyclic-merge', exMerged: { x: { into: 'y', _ts: 1 }, y: { into: 'x', _ts: 2 } } },
      { label: 'undone-merge', exMerged: { '0025': { into: null, _ts: 2 } } },
      { label: 'malformed-merge', exMerged: { '0025': 'bad', __proto__: null } },
    ]
    for (const mc of exMergedCases) {
      const dupTarget1 = { id: 'dup-t', exId: '0025', targetW: 100, targetReps: 5, maxRpe: 9 }
      const dupTarget2 = { id: 'dup-t', exId: '0025', targetW: 105, targetReps: 5, maxRpe: 9 }
      const mergedTarget = { id: 'm-t', exId: 'custom-old', targetW: 100, targetReps: 5, maxRpe: 9 }
      const blockA = { id: 'dup-b', name: 'B1', startDate: '2027-01-04', endDate: '2027-03-28', closedAt: null, note: '', targets: [dupTarget1, dupTarget2, mergedTarget] }
      const blockB = { id: 'dup-b', name: 'B2', startDate: '2027-01-04', endDate: '2027-03-28', closedAt: null, note: '', targets: [dupTarget1] }
      const w1 = {
        id: 'dup-w',
        d: '2027-01-10',
        start: Date.parse('2027-01-10T12:00:00Z'),
        entries: [
          { id: '0025', target: { mode: 'reps' }, sets: [{ w: 105, r: 5, rpe: 9, done: true }] },
          { id: 'custom-old', target: { mode: 'reps' }, sets: [{ w: 100, r: 5, rpe: 9, done: true }] },
        ],
      }
      const w2 = { ...w1, d: '2027-01-17', start: Date.parse('2027-01-17T12:00:00Z') }
      const S = { unit: 'kg', workouts: [w1, w2], bodyweight: [], exMerged: mc.exMerged, forkBlocks: [blockA, blockB] }
      try {
        expect(Array.isArray(blocksOf(S))).toBe(true)
        issues.push(...collectEvalBlockIssues(evalBlock(S, blockA, '2027-01-20'), mc.label))
        issues.push(...collectEvalBlockIssues(evalBlock(S, blockB, '2027-01-20'), mc.label))
        issues.push(...collectHitsIssues(workoutBlockHits(S, w1), w1, `${mc.label}:w1`))
        issues.push(...collectHitsIssues(workoutBlockHits(S, w2), w2, `${mc.label}:w2`))
        expect(normTarget(dupTarget1)).toBeTruthy()
      } catch (err) {
        issues.push(`${mc.label}: THREW ${err?.message || err}`)
      }
    }
    assertNoIssues(issues)
  })

  it('maintains invariants across overlapping active/upcoming/closed blocks in activeOrUpcomingBlock and workoutBlockHits', () => {
    const rng = mulberry32(0x0b10c0de)
    const issues = []
    for (let i = 0; i < 500; i++) {
      const today = '2027-02-01'
      const forkBlocks = Array.from({ length: randInt(rng, 2, 5) }, (_, b) => {
        const startDate = addDaysISO(today, randInt(rng, -45, 30))
        const endDate = addDaysISO(startDate, randInt(rng, 0, 90))
        const closedAt = rng() < 0.3 ? addDaysISO(startDate, randInt(rng, 0, 45)) : null
        const targets = Array.from({ length: randInt(rng, 1, 3) }, (__, t) => ({
          id: `t${b}_${t}`,
          exId: pick(rng, ['0025', '0043', '0293']),
          ...(rng() < 0.4 ? { gymId: pick(rng, ['g1', 'g2']) } : {}),
          targetW: pick(rng, [80, 100, 120]),
          targetReps: pick(rng, [5, 8]),
          maxRpe: pick(rng, [null, 8.5, 9, 10]),
        }))
        return { id: `b${b}`, name: `Block ${b + 1}`, startDate, endDate, closedAt, note: '', targets }
      })
      const workouts = Array.from({ length: randInt(rng, 1, 8) }, (_, idx) => {
        const d = addDaysISO(today, randInt(rng, -45, 20))
        return {
          id: `w${idx}`,
          d,
          start: Date.parse(`${d}T12:00:00Z`),
          ...(rng() < 0.5 ? { gym: { id: pick(rng, ['g1', 'g2']), name: 'G' } } : {}),
          entries: [{
            id: pick(rng, ['0025', '0043', '0293']),
            target: { mode: 'reps' },
            sets: [{ w: pick(rng, [80, 100, 120]), r: pick(rng, [5, 8]), ...(rng() < 0.8 ? { rpe: pick(rng, [8, 9, 10]) } : {}), done: true }],
          }],
        }
      })
      const S = { unit: 'kg', workouts, bodyweight: [], forkBlocks }
      try {
        const picked = activeOrUpcomingBlock(S, today)
        if (picked) {
          const life = blockLifecycle(picked, today)
          if (life !== 'active' && life !== 'upcoming') {
            issues.push(`overlap#${i}: activeOrUpcomingBlock picked lifecycle=${life}`)
          }
          issues.push(...collectEvalBlockIssues(evalBlock(S, picked, today), `overlap#${i}:picked`))
        }
        for (const w of workouts) {
          issues.push(...collectHitsIssues(workoutBlockHits(S, w), w, `overlap#${i}:w=${w.id}`))
          const ex = workoutBlockUnratedExclusions(S, w)
          const nf = findNonFinite(ex, 'excl')
          if (nf) issues.push(`overlap#${i}: excl non-finite ${nf}`)
        }
      } catch (err) {
        issues.push(`overlap#${i}: THREW ${err?.message || err}`)
      }
    }
    assertNoIssues(issues)
  }, 30000)
})

function round2(n) {
  return Math.round(n * 100) / 100
}
