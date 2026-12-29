import { z } from 'zod'

export const ReviewMarker = z.object({ versionId: z.string().min(1).max(160), revision: z.number().int().nonnegative() })

/** Persistent namespaces: Main's in a browser or account adapter, and a copy's in an account adapter that keeps copies. */
export const REVIEW_PROGRESS_PREFIX = 'building_model.review_progress/v1:'

/** One personal marker for one exact model scope. A tab marker stays in the fallback store. */
export function reviewProgressNamespace(providerId: string, userId: string, projectId: string, modelId: string, tabOnly = false): string {
  return `${tabOnly ? 'tab:' : ''}${REVIEW_PROGRESS_PREFIX}${JSON.stringify([providerId, userId, projectId, modelId])}`
}

const ReviewProgressParts = z.tuple([z.string(), z.string(), z.string(), z.string()])

/** The exact scope of a persistent namespace, or null for a tab marker or any other key. */
export function reviewProgressScope(namespace: string): { readonly providerId: string; readonly userId: string; readonly projectId: string; readonly modelId: string } | null {
  if (!namespace.startsWith(REVIEW_PROGRESS_PREFIX)) return null
  let parts: unknown
  try {
    parts = JSON.parse(namespace.slice(REVIEW_PROGRESS_PREFIX.length))
  } catch {
    return null
  }
  const read = ReviewProgressParts.safeParse(parts)
  if (!read.success) return null
  const [providerId, userId, projectId, modelId] = read.data
  return { providerId, userId, projectId, modelId }
}
