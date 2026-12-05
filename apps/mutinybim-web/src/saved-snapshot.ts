import { elementCount, forkState, ForkHistoryError, type SavedVersion } from "@permitzip/bim-kernel";
import type { InMemoryBranchHost } from "@permitzip/bim-sync";
import { summarize, type ModelSummary } from "./models";
import { digest } from "./secrets";

/** This explicit page is a small historical summary, not a way to export or restore an entire model. */
const MAX_REWIND = 120;
const MAX_ELEMENTS = 10_000;
const MAX_CONNECTIONS = 20_000;
const MAX_CHANGED_ROWS = 20_000;

export class SnapshotUnavailable extends Error {}

export function snapshotRecipientPath(version: Pick<SavedVersion, "modelId" | "versionId" | "revision">, grantId: string): string {
  // This is a label for one accepted personal share, not authentication.
  // Opening the URL still requires the account named by that current share.
  const marker = digest(JSON.stringify(["saved-snapshot", version.modelId, version.versionId, version.revision, grantId]));
  return `/models/${version.modelId}/saved-snapshots/${version.versionId}/${version.revision}/${marker}`;
}

export async function savedSnapshotVersion(host: InMemoryBranchHost, modelId: string, versionId: string, revision: number): Promise<SavedVersion | null> {
  if (!Number.isSafeInteger(revision) || revision < 0) return null;
  return (await host.registry.versions(modelId)).find((v) => v.modelId === modelId && v.versionId === versionId && v.revision === revision) ?? null;
}

export async function readSavedSnapshot(host: InMemoryBranchHost, version: SavedVersion): Promise<ModelSummary> {
  const head = await host.main.store.head();
  if (head.modelId !== version.modelId || version.revision > head.revision) {
    throw new SnapshotUnavailable("The model server doesn't have that saved revision.");
  }
  if (head.revision - version.revision > MAX_REWIND) {
    throw new SnapshotUnavailable(`This saved version is more than ${MAX_REWIND} revisions behind the current model. This page can't read that far back.`);
  }
  const bounded = (model: typeof head) => elementCount(model.elements) <= MAX_ELEMENTS && model.connections.length <= MAX_CONNECTIONS;
  if (!bounded(head)) throw new SnapshotUnavailable("This model is too large for the saved snapshot summary.");
  const changes = version.revision === head.revision ? [] : await host.main.store.changesSince(version.revision);
  let rows = 0;
  for (const change of changes) {
    if (change.revision > head.revision) continue;
    rows += change.elements.length + (change.removedIds?.length ?? 0) + (change.addedConnections?.length ?? 0) + (change.removedConnections?.length ?? 0);
    if (rows > MAX_CHANGED_ROWS) throw new SnapshotUnavailable("Too many records changed to read this saved snapshot.");
  }
  try {
    // forkState rewinds elements and connections. Show only their saved facts,
    // never settings that are carried forward by the fork or any live content.
    const snapshot = forkState(head, version.revision, changes);
    if (snapshot.revision !== version.revision || !bounded(snapshot)) throw new SnapshotUnavailable("This saved snapshot is too large to read.");
    return summarize(snapshot);
  } catch (error) {
    if (error instanceof ForkHistoryError) throw new SnapshotUnavailable("The history needed for this saved snapshot is no longer available.");
    throw error;
  }
}
