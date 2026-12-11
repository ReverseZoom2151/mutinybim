/**
 * @jest-environment node
 *
 * A fitting choice for one turn, not the whole route (Mike's idea bank #265).
 * The short elbow a cone diffuser's drop needs went into the route's
 * `fittings`, so it replaced the drawn elbows at every other turn too.
 *
 * Now a route point can name its own elbow (`points[i].fitting`): that turn
 * takes it, and the route's other turns keep the system's elbow.
 *
 * Fails on the previous code: the point's `fitting` was dropped, so every
 * elbow was the system's radius elbow.
 */
import { DEFAULT_SETTINGS, applyChangeset, canonicalJson, planCommit, type Changeset, type Command, type CommandRequest, type ModelState, type RunFitting } from "../src";

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-12-10T00:00:00.000Z";
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
const DUCT = { shape: "rect" as const, width: 12 * IN, height: 8 * IN };

let counter = 0;
function submit(head: ModelState, command: Command, log: Changeset[]) {
  counter += 1;
  const req: CommandRequest = { idempotencyKey: `rpf-${counter}`, baseRevision: head.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command, clientSessionId: "tab" };
  return planCommit(head, [], req, NOW, log);
}

function build(commands: readonly Command[]): ModelState {
  let head: ModelState = { modelId: "route-point-fitting", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const log: Changeset[] = [];
  for (const command of [{ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 } as Command, ...commands]) {
    const d = submit(head, command, log);
    if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
    expect(canonicalJson(applyChangeset(head, d.changeset))).toBe(canonicalJson(d.model));
    head = d.model;
    log.push(d.changeset);
  }
  return head;
}

const elbows = (m: ModelState): RunFitting[] =>
  Object.values(m.elements)
    .filter((el): el is RunFitting => el.kind === "run_fitting" && el.fittingType === "elbow")
    .sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y);

/** East 20 ft, north 20 ft, east 20 ft: two turns, at (20, 0) and (20, 20). */
const route = (points: Extract<Command, { type: "route_run" }>["points"]): Command => ({ type: "route_run", idPrefix: "sa", levelId: "lvl-1", domain: "duct", size: DUCT, elevationMm: 10 * FT, system: SA, points });

describe("a route point can name its own elbow", () => {
  it("the named turn takes the mitred elbow; the other keeps the system's radius elbow", () => {
    const m = build([route([{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT, fitting: { family: "duct.elbow.mitred" } }, { x: 40 * FT, y: 20 * FT }])]);
    expect(elbows(m).map((e) => e.family)).toEqual(["duct.elbow.radius", "duct.elbow.mitred"]);
  });

  it("a point's own elbow wins over the route's fittings, which still set the other turns", () => {
    const m = build([route([{ x: 0, y: 0 }, { x: 20 * FT, y: 0, fitting: { family: "duct.elbow.mitred" } }, { x: 20 * FT, y: 20 * FT }, { x: 40 * FT, y: 20 * FT }])].map((c) => ({ ...c, fittings: { elbow_rect: { family: "duct.elbow.mitred_vanes" } } }) as Command));
    expect(elbows(m).map((e) => e.family)).toEqual(["duct.elbow.mitred", "duct.elbow.mitred_vanes"]);
  });

  it("refuses a point's elbow that isn't made for the duct, in the family's words", () => {
    const head = build([]);
    const d = submit(head, route([{ x: 0, y: 0 }, { x: 20 * FT, y: 0, fitting: { family: "duct.elbow.round_smooth" } }, { x: 20 * FT, y: 20 * FT }]), []);
    expect(d.ok).toBe(false);
  });
});
