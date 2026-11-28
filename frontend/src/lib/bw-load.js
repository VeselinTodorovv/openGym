// Body weight in the volume of bodyweight lifts (#794), Settings → Units → "Count body weight
// in bodyweight lifts", off by default. A pull-up session otherwise reads 0 kg however many
// were done. Only volume follows the switch (lib/history.js sessionVolume): records, e1RM and
// progression keep reading the logged load, so a weigh-in never turns into a fake record and
// an old pull-up stays comparable with today's.
import { exerciseOf, isAssisted, isCustomEx } from './exercises.js'
import { weighInAt } from './bodyweight.js'

export const countsBodyweight = S => S?.volumeBodyweight === true

// How much of your body weight a rep moves, by movement pattern. The catalogue has no field for
// it, so this is a short table matched on the name, and anything it does not know counts
// nothing extra rather than a guess.
//  - Hanging and dipping (pull-up, chin-up, muscle-up, bar and ring dips): your whole body hangs
//    from or sits on your hands, so 100 %, the convention Hevy and Strong use too.
//  - Push-ups: the share on the hands measured by Ebben et al. 2011, "Kinetic analysis of several
//    variations of push-ups" (J Strength Cond Res 25(10)): 64 % standard, 49 % on the knees,
//    41 % hands raised (incline), 74 % feet raised (decline).
// Left out on purpose: bench, floor and reverse dips (feet carry an unknown share), wall,
// handstand and pike push-ups, scapular pulls, stretches, form checks, holds, and every band or partner "assisted" variant,
// where nobody knows how much the band took.
const SKIP = /stretch|form check|scapular|\bhold\b|\bassist(ed)?\b|\bbench\b|\bfloor\b|\bwall\b|reverse (push|dip)|handstand|\bpike\b/i
const PATTERNS = [
  [/\b(pull[- ]?ups?|chin[- ]?ups?|muscle[- ]?ups?)\b/i, 1],
  [/\bdips?\b/i, 1],
  [/push[- ]?ups?.*\bknees?\b|\bknees?\b.*push[- ]?ups?/i, 0.49],
  [/\bincline\b.*push[- ]?ups?/i, 0.41],
  [/\bdecline\b.*push[- ]?ups?/i, 0.74],
  [/push[- ]?ups?/i, 0.64],
]
// Equipment where the logged weight is on top of you (a belt, a vest) or there is none: your body
// is the load. A dumbbell, ball or band variant has a load (or a wobble) of its own.
const BODY_EQ = new Set(['body weight', 'weighted', 'suspension trainer', 'rope'])
// Bench dips whose catalogue name omits "bench" ("weighted tricep dips", 1755, is performed seated
// off a bench with feet on the floor, matching lib/structuralBalance.js).
const BENCH_DIP_IDS = new Set(['1755'])

// Phase 1 `rpt` system-mass allowlist: built-in hanging pull-ups, chin-ups, and bar/ring dips
// (all 100 % body-mass movements; push-ups, muscle-ups, bench/chair/floor dips, and assisted
// machines are excluded). Custom exercises (`ex.custom === true`) use name matching below.
export const RPT_CALISTHENICS_IDS = new Set([
  // Weighted belt/vest pull-ups, chin-ups, and bar dips (eq: 'weighted')
  '0841', '2986', '3290', '4102', '2987', '4181', '3313', '1767',
  // Hanging pull-ups (eq: 'body weight' | 'suspension trainer' | 'rope')
  '0652', '0651', '1429', '1866', '5479', '1865', '1763', '5473', '5474',
  '0674', '0670', '1367', '0140', '4726', '3418', '3293', '6961',
  '0678', '5522', '7228', '7512', '7517', '10662', '1088', '11714',
  // Hanging chin-ups (eq: 'body weight')
  '1326', '1327', '0253', '8189', '0627', '4207', '5236', '0638',
  // Bar and ring dips (eq: 'body weight' | 'suspension trainer')
  '0251', '1430', '2462', '2363', '0814', '8143', '0677', '3288',
  '3289', '7415', '1072', '1103',
])

const CUSTOM_RPT_SKIP = /stretch|form check|scapula|\bhold\b|\bassist(ed)?\b|\bbench(es)?\b|\bfloor\b|\bwall\b|\bchair|\bseated\b|jumping|negative|eccentric|reverse (push|dip)|leg curl/i
const CUSTOM_RPT_MOVEMENT = /\b(pull[- ]?ups?|chin[- ]?ups?|dips?)\b/i

function resolveEx(cfgOrId, S) {
  if (typeof cfgOrId === 'string') {
    return exerciseOf(cfgOrId) || (Array.isArray(S?.customEx) ? S.customEx.find(x => x && x.id === cfgOrId) : null)
  }
  if (!cfgOrId || typeof cfgOrId !== 'object') return null
  if (cfgOrId.n) return exerciseOf(cfgOrId)
  const id = cfgOrId.id
  return id != null
    ? (exerciseOf(id) || (Array.isArray(S?.customEx) ? S.customEx.find(x => x && x.id === id) : null))
    : null
}

/**
 * Whether `cfgOrId` is an eligible pull-up, chin-up, or bar/ring dip for `rpt` system-mass
 * back-offs and deloads: built-in IDs come from RPT_CALISTHENICS_IDS; regex applies strictly to
 * user-created custom exercises (`ex.custom === true`). Respects `cfg.bodyweight === false`.
 */
export function isRptCalisthenics(cfgOrId, S = null) {
  const cfg = typeof cfgOrId === 'string' ? null : cfgOrId
  if (cfg && cfg.bodyweight === false) return false
  const ex = resolveEx(cfgOrId, S)
  if (!ex || ex.bp === 'cardio' || BENCH_DIP_IDS.has(ex.id) || isAssisted(ex)) return false
  if (isCustomEx(ex) || (ex.custom === true && !RPT_CALISTHENICS_IDS.has(ex.id))) {
    if (!BODY_EQ.has(ex.eq) && cfg?.bodyweight !== true) return false
    const name = String(ex.n || '')
    return CUSTOM_RPT_MOVEMENT.test(name) && !CUSTOM_RPT_SKIP.test(name)
  }
  return RPT_CALISTHENICS_IDS.has(ex.id)
}

/**
 * Effective body mass moved by `cfgOrId` in `session` under `S` (in `S`'s unit) for `rpt`.
 * Returns `0` when the lift is outside RPT_CALISTHENICS or when no real weigh-in exists (`<= 0`).
 */
export function rptBodyLoadFor(S, cfgOrId, session = null) {
  if (!isRptCalisthenics(cfgOrId, S)) return 0
  const bw = bodyweightFor(session, S)
  return bw > 0 ? bw : 0
}

/**
 * The share of body weight one rep of this exercise moves, and how the logged weight combines
 * with it: `assisted` (an assistance machine, #232) takes the logged weight off, every other
 * exercise adds it (a dip belt). `null` for exercises that get nothing added.
 */
export function bodyLoadOf(idOrEx) {
  const ex = exerciseOf(idOrEx)
  if (!ex || ex.bp === 'cardio' || BENCH_DIP_IDS.has(ex.id)) return null
  const name = String(ex.n || '')
  const assisted = isAssisted(ex)
  if (!assisted && (!BODY_EQ.has(ex.eq) || SKIP.test(name))) return null
  // An assistance machine's name says "assisted"; only its pattern is read.
  const plain = assisted ? name.replace(/\bassist(ed)?\b/gi, '') : name
  if (assisted && SKIP.test(plain)) return null
  const hit = PATTERNS.find(([re]) => re.test(plain))
  return hit ? { share: hit[1], assisted } : null
}

// The weigh-ins sorted on their time axis, cached per list so a lifetime total over years of
// sessions does one sort, not one per session. Validates per-day stamps so in-place edits
// (lib/weigh-ins.js editWeighIn / removeWeighIn / settleAll) never serve stale weights.
const sortedCache = new WeakMap()
function stampsMatch(list, stamps) {
  if (!stamps || stamps.length !== list.length) return false
  for (let i = 0; i < list.length; i++) {
    const b = list[i], s = stamps[i]
    if (!b) {
      if (s !== null) return false
      continue
    }
    const insLen = Array.isArray(b.ins) ? b.ins.length : -1
    if (!s || b.d !== s.d || !Object.is(Number(b.w), s.w) || !Object.is(Number(b.t), s.t) || insLen !== s.insLen) return false
  }
  return true
}
function sortedWeighIns(list) {
  const hit = sortedCache.get(list)
  if (hit && stampsMatch(list, hit.stamps)) return hit.pts
  const stamps = list.map(b => (b ? { d: b.d, w: Number(b.w), t: Number(b.t), insLen: Array.isArray(b.ins) ? b.ins.length : -1 } : null))
  const pts = list.filter(b => Number(b?.w) > 0 && b?.d).map(b => ({ t: weighInAt(b), w: Number(b.w) })).sort((a, b) => a.t - b.t)
  sortedCache.set(list, { stamps, pts })
  return pts
}

/**
 * The body weight a session was done at: the one checked in for it (`w.bw`), else the weigh-in
 * nearest its start, before or after (a weigh-in synced late still lands on it). 0 with none.
 */
export function bodyweightFor(w, S) {
  const own = Number(w?.bw)
  if (own > 0) return own
  const pts = Array.isArray(S?.bodyweight) ? sortedWeighIns(S.bodyweight) : []
  if (!pts.length) return 0
  // When it started; a session with no start time sits at noon of its day, as workoutAt has it
  // (lib/history.js, which imports this file).
  const at = Number.isFinite(w?.start) ? w.start : new Date(w?.d + 'T12:00:00').getTime()
  if (!Number.isFinite(at)) return pts[pts.length - 1].w
  let lo = 0, hi = pts.length - 1
  while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid].t < at) lo = mid + 1; else hi = mid }
  const prev = pts[lo - 1]
  return prev && at - prev.t <= pts[lo].t - at ? prev.w : pts[lo].w
}
