/**
 * @jest-environment node
 *
 * #275: a script that edits a shared part type is told about the decisions
 * on the placed parts of that type, as an edit to the part itself is.
 */
import {
  DEFAULT_SETTINGS,
  GRAPH_DETERMINATIONS_FEATURE,
  asElementId,
  exampleRooftopUnit,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { analyzeScriptOutputImpacts, defineScript, dryRunScript, sliceModel } from "../src";

const FEATURES = [GRAPH_DETERMINATIONS_FEATURE];

function applyCmd(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy((f) => FEATURES.includes(f), () => executeCommand(model, command));
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

function fixtureModel(): ModelState {
  const els: BimElement[] = [
    { id: asElementId("L1"), version: 1, authoredRev: {}, kind: "level", name: "Roof", elevationMm: 4000 } as unknown as BimElement,
    { id: asElementId("type:rtu"), version: 1, authoredRev: {}, kind: "part_type", definition: exampleRooftopUnit() } as unknown as BimElement,
  ];
  let m: ModelState = { modelId: "type-edit-impacts", revision: 1 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
  m = applyCmd(m, { type: "place_part", partId: "RTU-1", typeId: "type:rtu", levelId: "L1", position: { x: 2000, y: 2000 }, mark: "RTU-1" });
  m = applyCmd(m, { type: "place_part", partId: "RTU-2", typeId: "type:rtu", levelId: "L1", position: { x: 6000, y: 2000 }, mark: "RTU-2" });
  return applyCmd(m, {
    type: "record_determination",
    determinationId: "DET-RTU-1",
    subject: { kind: "element", id: "RTU-1" },
    key: "airflow_basis",
    value: "4000 cfm",
    reasoning: "Sized for the roof zone's load.",
    publicNote: "4000 cfm basis.",
    decidedBy: "K. Engineer",
    confidence: "high",
  });
}

const READS = { levels: true, kinds: ["part", "part_type", "determination"] };

describe("a shared part type's edit reaches the decisions on its parts (#275)", () => {
  it("lists the decision on RTU-1 when the type is edited through RTU-2, unresolved until superseded", async () => {
    const model = fixtureModel();
    const retype = defineScript({
      kind: "layout",
      reads: READS,
      parameters: {},
      run(ctx) {
        ctx.edit({ type: "set_parameters", id: "RTU-2", scope: "type", values: { airflow: 3500 } });
        ctx.label("Re-rate the RTU type");
      },
    });
    const dry = await dryRunScript(retype, { slice: sliceModel(model, READS, [], FEATURES), values: {}, scriptHash: "type-edit-1" });
    expect(dry.decisionImpacts.map((d) => d.id)).toEqual(["DET-RTU-1"]);
    expect(dry.hasUnresolvedDecisions).toBe(true);
    expect(analyzeScriptOutputImpacts(model, dry.output, FEATURES).decisionImpacts.map((d) => d.id)).toEqual(["DET-RTU-1"]);

    const withSupersede = defineScript({
      kind: "layout",
      reads: READS,
      parameters: {},
      run(ctx) {
        ctx.decisions.supersede({ determinationId: "DET-RTU-1", newDeterminationId: "DET-RTU-1b", value: "3500 cfm", reasoning: "Zone load reduced.", decidedBy: "K. Engineer" });
        ctx.edit({ type: "set_parameters", id: "RTU-2", scope: "type", values: { airflow: 3500 } });
        ctx.label("Re-rate the RTU type");
      },
    });
    const dry2 = await dryRunScript(withSupersede, { slice: sliceModel(model, READS, [], FEATURES), values: {}, scriptHash: "type-edit-2" });
    expect(dry2.decisionImpacts).toEqual([expect.objectContaining({ id: "DET-RTU-1", superseded: true, supersededBy: "DET-RTU-1b" })]);
    expect(dry2.hasUnresolvedDecisions).toBe(false);
  });
});
