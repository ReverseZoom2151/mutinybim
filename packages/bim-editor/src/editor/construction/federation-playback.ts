import {
  federationAt, FederationError, federationMemberSelected, readFederationSnapshot,
  type FederationFrame, type FederationFrameMode, type FederationMilestone,
} from '@permitzip/bim-kernel'

/** Snapshot parsing is deliberately limited to the native file, not a local server store or URL. */
export const readPlaybackSnapshot = readFederationSnapshot

export function federationPlaybackDates(milestone: FederationMilestone): readonly string[] {
  return [...new Set([milestone.plan.reviewedOn,
    ...milestone.plan.activities.flatMap((activity) => [activity.start, activity.finish]),
    ...milestone.plan.observations.map((observation) => observation.date),
  ])].sort()
}

/** Playback rerenders the pinned mesh, never recalculates geometry or changes observations. */
export function selectPlaybackFrame(base: FederationFrame, milestone: FederationMilestone, asOf: string, mode: FederationFrameMode, disciplineFilter?: readonly string[]) {
  if (base.milestoneSha256 !== milestone.sha256 || base.mode !== 'coordination') throw new FederationError('Use the exact base coordination frame for this milestone.')
  const geometryByMember = new Map(base.rows.map((row) => [row.member.id, row]))
  const disciplines = new Map(base.sources.map((row) => [row.id, row.discipline]))
  const selectedDisciplines = disciplineFilter && new Set(disciplineFilter)
  const nodeIds = new Set<string>()
  const rows = federationAt(milestone, asOf).map((row) => {
    const geometry = geometryByMember.get(row.member.id)!
    const selected = federationMemberSelected(row, mode) && (!selectedDisciplines || selectedDisciplines.has(disciplines.get(row.member.sourceId)!))
    if (selected) for (const id of geometry.nodeIds) nodeIds.add(id)
    return { ...row, geometry: selected ? geometry.geometry : 'outside-date-filter' as const }
  })
  return { rows, nodeIds }
}
