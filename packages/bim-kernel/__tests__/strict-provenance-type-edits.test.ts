/**
 * @jest-environment node
 *
 * #275: strict provenance counts an edit to a shared part type as an edit to
 * every placed part of that type, so a decision on one of those parts blocks
 * the type edit unless it is superseded in the same edit.
 */
import {
  DEFAULT_SETTINGS,
  GRAPH_DETERMINATIONS_FEATURE,
  STORYBOOK_CHANGE_NOTE_KEY,
  asElementId,
  commandSchema,
  decisionImpactsFor,
  executeCommand,
  storybookIndex,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ExecuteResult,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
} from "../src";

const FEATURES = new Set([GRAPH_DETERMINATIONS_FEATURE]);

function exec(model: ModelState, raw: Command): ExecuteResult {
  const parsed = commandSchema.parse(raw);
  return withUpgradePolicy((f) => FEATURES.has(f), () => executeCommand(model, parsed));
}

function run(model: ModelState, raw: Command): ModelState {
  const res = exec(model, raw);
  if (!res.ok) throw new Error(`${raw.type} failed: ${res.error.message}`);
  return res.model;
}

function unitType(typeName: string): PartTypeDefinition {
  return {
    familyName: "Unit",
    typeName,
    category: "mechanical_equipment",
    typeParams: [{ name: "rated_flow", label: "Rated flow", kind: "number", unit: "cfm", min: 0 }],
    typeValues: { rated_flow: 800 },
    instanceParams: [{ name: "room", label: "Room", kind: "text" }],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 450], size: [600, 600, 900] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test@1" },
  };
}

function part(id: string, typeId: string, x: number): BimElement {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "part",
    typeId: asElementId(typeId),
    levelId: asElementId("L1"),
    position: { x, y: 2000 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: id,
    values: {},
  } as unknown as BimElement;
}

/** Two parts share type:a (P-1 governed by a decision), P-3 alone has type:b; strict provenance on. */
function governedModel(): ModelState {
  const els: BimElement[] = [
    { id: asElementId("L1"), version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement,
    { id: asElementId("type:a"), version: 1, authoredRev: {}, kind: "part_type", definition: unitType("Unit A") } as unknown as BimElement,
    { id: asElementId("type:b"), version: 1, authoredRev: {}, kind: "part_type", definition: unitType("Unit B") } as unknown as BimElement,
    part("P-1", "type:a", 1000),
    part("P-2", "type:a", 3000),
    part("P-3", "type:b", 5000),
  ];
  let m: ModelState = {
    modelId: "strict-type-edits",
    revision: 1 as Revision,
    elements: Object.fromEntries(els.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  m = run(m, {
    type: "record_determination",
    determinationId: "det-p1-duty",
    subject: { kind: "element", id: "P-1" },
    key: "duty_basis",
    value: "800 cfm",
    reasoning: "Sized for the room's exhaust.",
    publicNote: "800 cfm duty basis.",
    decidedBy: "K. Engineer",
    confidence: "high",
  });
  return run(m, { type: "set_strict_provenance", enabled: true });
}

describe("strict provenance on shared part type edits (#275)", () => {
  it("refuses a type edit through the type when a placed part of that type is governed", () => {
    const res = exec(governedModel(), { type: "set_parameters", id: "type:a", scope: "type", values: { rated_flow: 600 } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("forbidden");
    expect(res.error.elementIds).toContain("det-p1-duty");
    expect(res.error.message).toContain("det-p1-duty");
  });

  it("refuses a type edit made through another, ungoverned part of the same type", () => {
    const res = exec(governedModel(), { type: "set_parameters", id: "P-2", scope: "type", values: { rated_flow: 600 } });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.elementIds).toContain("det-p1-duty");
  });

  it("refuses saving a changed definition over a governed type", () => {
    const changed = { ...unitType("Unit A"), typeValues: { rated_flow: 600 } };
    const res = exec(governedModel(), { type: "save_part_types", types: [{ typeId: "type:a", definition: changed }] });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.elementIds).toContain("det-p1-duty");
  });

  it("still saves a type edit when no part of that type is governed", () => {
    const res = exec(governedModel(), { type: "set_parameters", id: "type:b", scope: "type", values: { rated_flow: 600 } });
    expect(res.ok).toBe(true);
  });

  it("saves the type edit when the decision is superseded in the same batch", () => {
    const res = exec(governedModel(), {
      type: "batch_edits",
      label: "Re-rate unit A",
      commands: [
        {
          type: "supersede_determination",
          determinationId: "det-p1-duty",
          newDeterminationId: "det-p1-duty-2",
          value: "600 cfm",
          reasoning: "Room exhaust reduced.",
          decidedBy: "K. Engineer",
          confidence: "high",
        },
        { type: "set_parameters", id: "type:a", scope: "type", values: { rated_flow: 600 } },
      ],
    });
    expect(res.ok).toBe(true);
  });

  it("does not count placing another part of a governed type as a type edit", () => {
    const res = exec(governedModel(), { type: "place_part", partId: "P-4", typeId: "type:a", levelId: "L1", position: { x: 7000, y: 2000 }, mark: "P-4" });
    expect(res.ok).toBe(true);
  });

  it("does not let 50+ advisory change notes on an instance crowd out a governing lock on the shared type", () => {
    // Lock on `type:a` (which sorts AFTER `P-1` alphabetically) plus 55 advisory `script.change_note`
    // determinations on `P-1`: without removing the 50-result cap during enforcement, the 50 change notes
    // would fill the page and get filtered out, letting the locked type edit slip through.
    const els: BimElement[] = [
      { id: asElementId("L1"), version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement,
      { id: asElementId("type:a"), version: 1, authoredRev: {}, kind: "part_type", definition: unitType("Unit A") } as unknown as BimElement,
      part("P-1", "type:a", 1000),
    ];
    let m: ModelState = {
      modelId: "strict-cap-bypass",
      revision: 1 as Revision,
      elements: Object.fromEntries(els.map((e) => [e.id, e])),
      connections: [],
      settings: DEFAULT_SETTINGS,
    };
    m = run(m, {
      type: "record_determination",
      determinationId: "det-type-a-lock",
      subject: { kind: "element", id: "type:a" },
      key: "type_duty_lock",
      value: "800 cfm",
      reasoning: "Locked type rating.",
      publicNote: "Type A locked at 800 cfm.",
      privateNote: "INTERNAL-LOCK-NOTE",
      decidedBy: "K. Engineer",
      confidence: "high",
    });
    for (let i = 0; i < 55; i++) {
      m = run(m, {
        type: "record_determination",
        determinationId: `det-note-${String(i).padStart(3, "0")}`,
        subject: { kind: "element", id: "P-1" },
        key: STORYBOOK_CHANGE_NOTE_KEY,
        value: `Change note ${i}`,
        reasoning: `Advisory note ${i}`,
        publicNote: `Advisory note ${i}`,
        decidedBy: "Script",
        confidence: "medium",
      });
    }
    m = run(m, { type: "set_strict_provenance", enabled: true });

    const res = exec(m, { type: "set_parameters", id: "type:a", scope: "type", values: { rated_flow: 600 } });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("forbidden");
      expect(res.error.elementIds).toContain("det-type-a-lock");
    }

    // Also verify fail-closed default vs opt-in `includePrivateNotes` on kernel query surfaces.
    expect(decisionImpactsFor(m, ["type:a"])[0]?.privateNote).toBeUndefined();
    expect(decisionImpactsFor(m, ["type:a"], { includePrivateNotes: true })[0]?.privateNote).toBe("INTERNAL-LOCK-NOTE");
    expect(storybookIndex(m, { subjectId: "type:a" }).entries[0]?.privateNote).toBeUndefined();
    expect(storybookIndex(m, { subjectId: "type:a", includePrivateNotes: true }).entries[0]?.privateNote).toBe("INTERNAL-LOCK-NOTE");
  });

  it("handles thousands of instances of a shared type in linear time under strict provenance", () => {
    const els: BimElement[] = [
      { id: asElementId("L1"), version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement,
      { id: asElementId("type:a"), version: 1, authoredRev: {}, kind: "part_type", definition: unitType("Unit A") } as unknown as BimElement,
    ];
    for (let i = 0; i < 4000; i++) {
      els.push(part(`P-${i}`, "type:a", i * 100));
    }
    let m: ModelState = {
      modelId: "strict-large-type",
      revision: 1 as Revision,
      elements: Object.fromEntries(els.map((e) => [e.id, e])),
      connections: [],
      settings: DEFAULT_SETTINGS,
    };
    m = run(m, {
      type: "record_determination",
      determinationId: "det-p3999-duty",
      subject: { kind: "element", id: "P-3999" },
      key: "duty_basis",
      value: "800 cfm",
      reasoning: "Locked last instance.",
      publicNote: "800 cfm duty basis.",
      decidedBy: "K. Engineer",
      confidence: "high",
    });
    m = run(m, { type: "set_strict_provenance", enabled: true });

    const started = Date.now();
    const res = exec(m, { type: "set_parameters", id: "type:a", scope: "type", values: { rated_flow: 600 } });
    const elapsedMs = Date.now() - started;
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.elementIds).toContain("det-p3999-duty");
    // O(N) Set deduplication completes well under a second even under heavy CI load.
    expect(elapsedMs).toBeLessThan(5000);
  });
});
