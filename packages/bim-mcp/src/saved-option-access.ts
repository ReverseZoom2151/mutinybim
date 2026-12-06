import { branchModelId, canonicalJson, type ModelState } from "@permitzip/bim-kernel";
import { readNativePassageEvidence, type PassageRouteSpec } from "@permitzip/bim-script";
import type { CatalogOptionPairPin, CatalogOptionPairSpec, SavedDesignOptionCatalog } from "@permitzip/bim-sync";

type Route = Omit<PassageRouteSpec, "expected">;
type Length = PassageRouteSpec["start"]["x"];
type Pair = Extract<Awaited<ReturnType<SavedDesignOptionCatalog<unknown>["comparePair"]>>, { state: "compared" }>;
type AccessOutcome = { readonly status: "not_checked"; readonly reason: string } |
  { readonly status: "sampled"; readonly width: Length; readonly projectTarget: "met" | "below_target" | "not_set" };

export interface SavedOptionAccessSpec {
  readonly selection: CatalogOptionPairSpec;
  readonly left: Route;
  readonly right: Route;
  /** A reviewer-supplied project target, never an adopted code or installed clear span. */
  readonly target?: Length;
}

/** A trusted host dependency. It must refuse filtered slices and principals without full saved read access. */
export type OpenCompleteSavedOption<Principal> = (
  principal: Principal, exactModelId: string, pin: CatalogOptionPairPin,
) => Promise<{ readonly complete: true; readonly model: ModelState; readonly stillReadable: () => Promise<boolean> } | null>;

const inaccessible = () => ({ state: "not_available" as const });
const validLength = (v: Length | undefined): v is Length => v?.kind === "length" && Number.isFinite(v.value);

function samePoint(a: Route["start"], b: Route["start"]): boolean {
  return validLength(a?.x) && validLength(a?.y) && validLength(b?.x) && validLength(b?.y) &&
    a.x.value === b.x.value && a.y.value === b.y.value;
}

/** Read-only adjunct to the existing catalog comparison. It does not record, accept, or merge either alternative. */
export async function compareSavedOptionAccess<Principal>(
  catalog: Pick<SavedDesignOptionCatalog<Principal>, "comparePair">,
  openSaved: OpenCompleteSavedOption<Principal>,
  principal: Principal,
  baseModelId: string,
  input: SavedOptionAccessSpec,
): Promise<ReturnType<typeof inaccessible> | {
  readonly state: "reviewed";
  readonly comparison: Pair;
  readonly scope: "modeled_samples_only";
  readonly left: AccessOutcome;
  readonly right: AccessOutcome;
  readonly rightMinusLeft: Length | null;
}> {
  try {
    const spec = structuredClone(input);
    const initial = await catalog.comparePair(principal, baseModelId, spec.selection);
    if (initial.state !== "compared") return inaccessible();
    const [a, b] = [spec.left, spec.right];
    if (a.levelId !== initial.evidence.levelId || b.levelId !== a.levelId || !Array.isArray(a.roomIds) || !Array.isArray(b.roomIds) ||
      !a.roomIds[0] || a.roomIds[0] !== b.roomIds[0] || a.roomIds.at(-1) !== b.roomIds.at(-1) ||
      !samePoint(a.start, b.start) || !samePoint(a.end, b.end) ||
      (spec.target !== undefined && (!validLength(spec.target) || spec.target.value <= 0))) return inaccessible();

    const inspect = async (route: Route, pin: CatalogOptionPairPin): Promise<{ readonly outcome: AccessOutcome; readonly stillReadable: () => Promise<boolean> } | null> => {
      const expected = { modelId: branchModelId(baseModelId, pin.branchId), revision: pin.revision };
      const saved = await openSaved(principal, expected.modelId, pin);
      if (saved?.complete !== true || saved.model.modelId !== expected.modelId || saved.model.revision !== expected.revision) return null;
      const measured = readNativePassageEvidence(saved.model, { ...route, expected });
      if (measured.status === "not_checked") return { outcome: { status: "not_checked", reason: measured.message }, stillReadable: saved.stillReadable };
      const width = measured.limitingSampledWidth;
      const projectTarget = spec.target === undefined ? "not_set" : width.value >= spec.target.value ? "met" : "below_target";
      return { outcome: { status: "sampled", width, projectTarget }, stillReadable: saved.stillReadable };
    };
    const [leftRead, rightRead] = await Promise.all([inspect(a, initial.selection.left), inspect(b, initial.selection.right)]);
    if (!leftRead || !rightRead) return inaccessible();

    // Reopen the catalog in the same scope before returning any result, including withheld findings.
    const current = await catalog.comparePair(principal, baseModelId, initial.selection);
    if (current.state !== "compared" || canonicalJson(current) !== canonicalJson(initial)) return inaccessible();
    if (!(await Promise.all([leftRead.stillReadable(), rightRead.stillReadable()])).every(Boolean)) return inaccessible();
    const [left, right] = [leftRead.outcome, rightRead.outcome];
    return { state: "reviewed", scope: "modeled_samples_only", comparison: current, left, right,
      rightMinusLeft: left.status === "sampled" && right.status === "sampled" ? { kind: "length", value: right.width.value - left.width.value } : null };
  } catch {
    return inaccessible();
  }
}
