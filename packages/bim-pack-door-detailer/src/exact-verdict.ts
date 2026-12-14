import { explore, type State, type Violation } from "./explore";
import type { OpeningId } from "./ids";
import { OPENING_MODELS, type ModelConstants } from "./models";

export interface ModelVerdict {
  readonly opening: OpeningId;
  readonly constants: ModelConstants;
  readonly generated: number;
  readonly distinct: number;
  /** Shortest first, breaking ties in design.cfg order. */
  readonly violations: readonly Violation<State>[];
}

/** Shared by the offline generator and ordinary cache misses. */
export function exactVerdict(opening: OpeningId, c: ModelConstants): ModelVerdict {
  const model = OPENING_MODELS[opening];
  const order: readonly string[] = [...model.designInvariants, ...model.designProperties];
  const x = explore(model.spec(c), { maxStates: model.maxStates });
  const violations = [...x.violations].sort((a, b) => a.trace.length - b.trace.length || order.indexOf(a.property) - order.indexOf(b.property));
  return { opening, constants: c, generated: x.generated, distinct: x.distinct, violations };
}
