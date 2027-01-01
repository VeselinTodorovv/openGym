// Pure, immutable helper keeping same-day workout.bw snapshots in sync when an existing
// weigh-in is edited in BwSheet. Never mutates historical workouts on a new weigh-in or
// when moving a weigh-in to another day. Both S.bodyweight[i].w and w.bw use S.unit.
export function syncEditedWorkoutBw(S, { oldDay, oldWeight, newDay, newWeight } = {}) {
  if (!S || typeof S !== 'object') return S
  if (!oldDay || oldDay !== newDay) return S
  const prevW = Number(oldWeight)
  const nextW = Number(newWeight)
  if (!(prevW > 0) || !(nextW > 0) || !Number.isFinite(prevW) || !Number.isFinite(nextW)) return S
  if (Math.abs(prevW - nextW) < 1e-6) return S

  const matches = w => w && w.d === oldDay && Number(w.bw) > 0 && Math.abs(Number(w.bw) - prevW) < 0.05

  let workouts = S.workouts
  let workoutsChanged = false
  if (Array.isArray(S.workouts)) {
    const mapped = S.workouts.map(w => {
      if (!matches(w)) return w
      workoutsChanged = true
      return { ...w, bw: nextW }
    })
    if (workoutsChanged) workouts = mapped
  }

  let active = S.active
  let activeChanged = false
  if (matches(S.active)) {
    active = { ...S.active, bw: nextW }
    activeChanged = true
  }

  if (!workoutsChanged && !activeChanged) return S
  return { ...S, workouts, active }
}
