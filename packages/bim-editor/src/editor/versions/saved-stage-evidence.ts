import { constructionStageIdOf, isConstructionStage, type BimElement } from '@permitzip/bim-kernel'
import { ask, type BranchChannel } from '../branches/useBranches'

/** One screen of evidence, never a count of the whole stage or model. */
export const STAGE_PLAYBACK_LIMIT = 40

type SavedStage = { readonly id: string; readonly name: string; readonly order: number; readonly start?: string; readonly finish?: string }
type Membership =
  | { readonly state: 'absent' | 'unread'; readonly id: string }
  | { readonly state: 'unassigned'; readonly id: string; readonly elementKind: string }
  | { readonly state: 'assigned'; readonly id: string; readonly elementKind: string; readonly stageId: string; readonly stage: SavedStage | null }

export interface SavedStagePlayback {
  readonly rows: readonly Membership[]
  readonly omitted: number
  readonly stageProblem: string | null
}

type Records = Readonly<Record<string, BimElement | null>>

function member(records: Records, id: string) {
  if (!Object.hasOwn(records, id)) return { state: 'unread', id } as const
  const row = records[id]
  if (row === null) return { state: 'absent', id } as const
  if (!row || row.id !== id || typeof row.kind !== 'string') return { state: 'unread', id } as const
  const storedStage: unknown = 'constructionStageId' in row ? row.constructionStageId : undefined
  if (Object.hasOwn(row, 'constructionStageId') &&
      (typeof storedStage !== 'string' || storedStage.trim() === '' || storedStage.length > 200)) {
    return { state: 'unread', id } as const
  }
  return { state: 'present', id, elementKind: row.kind, stageId: constructionStageIdOf(row) } as const
}

const isDate = (value: string | undefined) => value === undefined || /^\d{4}-\d{2}-\d{2}(T[0-9:.+\-Z]{0,30})?$/.test(value)

function definition(records: Records, id: string): SavedStage | null {
  const row = Object.hasOwn(records, id) ? records[id] ?? undefined : undefined
  if (!isConstructionStage(row) || row.id !== id) return null
  const stage = row.stage
  if (!stage || typeof stage.name !== 'string' || !stage.name.trim() ||
      !Number.isSafeInteger(stage.order) || stage.order < 0 ||
      !isDate(stage.plannedStart) || !isDate(stage.plannedFinish) ||
      (stage.plannedStart && stage.plannedFinish && stage.plannedFinish.slice(0, 10) < stage.plannedStart.slice(0, 10))) return null
  return { id, name: stage.name, order: stage.order, start: stage.plannedStart, finish: stage.plannedFinish }
}

/** First read the selected historic records. Resolve only their stored stage ids at that same revision. */
export async function savedStageEvidence(channel: BranchChannel, revision: number, records: Records, ids: readonly string[], omitted: number): Promise<SavedStagePlayback> {
  const members = ids.map((id) => member(records, id))
  const stageIds = [...new Set(members.flatMap((m) => m.state === 'present' && m.stageId !== null ? [m.stageId] : []))]
  let savedStages: Records = {}
  let stageProblem: string | null = null
  if (stageIds.length > 0) {
    try {
      const got = await ask(channel, { type: 'state_at', revision, ids: stageIds }, 'state_at_result')
      if (got.revision === revision) savedStages = got.elements
      else stageProblem = "The model server didn't return the stage definitions at the requested revision."
    } catch (error) {
      stageProblem = error instanceof Error ? error.message : "Couldn't read the saved stage definitions."
    }
  }
  const stagesById = new Map(stageIds.map((id) => [id, definition(savedStages, id)]))
  return {
    omitted,
    stageProblem,
    rows: members.map((m): Membership => {
      if (m.state !== 'present') return m
      const { id, elementKind, stageId } = m
      if (stageId === null) return { state: 'unassigned', id, elementKind }
      return { state: 'assigned', id, elementKind, stageId, stage: stagesById.get(stageId) ?? null }
    }),
  }
}
