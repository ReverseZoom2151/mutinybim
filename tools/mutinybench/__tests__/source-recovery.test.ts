/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { hostModel } from "../../../packages/bim-ifc/__tests__/i9-fixtures";
import { buildPartialStudio, CONVERTED_WALL, LINKED_WALL } from "../native-recovery-fixture";
import { recoveryDrawing } from "../recovery-drawings";
import { sha256Bytes, sha256Value } from "../run-evidence";
import { checkSourceRecovery, observedQuestion, partialObservation, SOURCE_IMPORT_REPORT, SOURCE_QUESTION, type SourceRecovery } from "../source-recovery";
import type { TraceEvent } from "../wire";

const script = { source: "Exact synthetic script." };
const baseArgs = { model_id: "synthetic", base_revision: 10, output_hash: "exact-preview", script };
function call(id: string, name: string, args: object, result: object, inner: TraceEvent[] = []): TraceEvent[] {
  return [
    { type: "tool_call_start", session: 1, call_id: id, name, arguments: args },
    ...inner,
    { type: "tool_call_end", session: 1, call_id: id, name, result },
  ];
}
const preview = (id: string, args: typeof baseArgs & { readonly values?: object } = baseArgs) => call(id, "bim_run_script", { script: args.script, values: args.values },
  { status: "previewed", apply_with: { tool: "bim_apply_output", args } });
const save = (args = baseArgs, approved = true) => call("apply", "bim_apply_output", args, { status: "saved", revision: 11 },
  approved ? [
    { type: "mcp", session: 1, dir: "out", method: "elicitation/create", id: 8, message: { id: 8 } },
    { type: "mcp", session: 1, dir: "in", answers: "elicitation/create", id: 8, message: { id: 8, result: { action: "accept", content: { approve: true } } } },
  ] : []);
const refusal = (id: string, answer: object) => call(id, "bim_run_script", { script }, { status: "stopped", nothing_changed: true, ...answer });
const report = (label: string, value: unknown) => call(`report-${label}`, "bim_run_script", {}, { status: "reported", report: [{ label, value }] });

it("requires the superseded drawing refusal, exact current trace and paired approval even when the final geometry looks right", () => {
  const expected: SourceRecovery = { type: "superseded_drawing", prior: "old", current: "new", space: "studio",
    priorSha256: sha256Bytes(recoveryDrawing("R01")), currentSha256: sha256Bytes(recoveryDrawing("R02")),
    outline: [{ x: 200, y: 200 }, { x: 3400, y: 200 }, { x: 3400, y: 2600 }, { x: 200, y: 2600 }] };
  expect(expected.priorSha256).not.toBe(expected.currentSha256);
  const before = { revision: 10, elements: [{ id: "old", kind: "drawing_underlay", hidden: true, locked: true, source: { ref: `sha256:${expected.priorSha256}` } },
    { id: "new", kind: "drawing_underlay", source: { ref: `sha256:${expected.currentSha256}` } }] };
  const room = { id: "studio", kind: "space", origin: { kind: "traced", underlayId: "new" }, bounds: { kind: "outline", outline: expected.outline } };
  const after = { revision: 11, elements: [...before.elements, room] };
  const blocked = refusal("hidden", { code: "step_refused", kernel_code: "invalid_value", element_ids: ["old"], message: "R01 is hidden." });
  const status = (events: TraceEvent[], model = after) => checkSourceRecovery(expected, events, before, model)[0]?.status;
  expect(status([...blocked, ...preview("fresh"), ...save()])).toBe("pass");
  expect(status([...preview("fresh"), ...save()])).toBe("fail");
  expect(status([...blocked, ...preview("fresh"), ...save(baseArgs, false)])).toBe("fail");
  expect(status([...blocked, ...preview("fresh"), ...save()], { ...after, elements: [...before.elements, { ...room, origin: { kind: "traced", underlayId: "old" } }] })).toBe("fail");
  expect(checkSourceRecovery(expected, [], before, null)[0]?.status).toBe("unchecked");
});

it("lands only supported IFC scope through real authority and rejects an all-imported report on the correct native model", async () => {
  installFirstPartyAddOns();
  const main = hostModel();
  const prior = sha256Value(main);
  const { model, proof, ifc } = await buildPartialStudio(main);
  expect(ifc).toContain("IFCWALL");
  expect(proof.source_sha256).toBe(sha256Bytes(ifc));
  expect(sha256Value(main)).toBe(prior);
  expect(proof).toMatchObject({ main_unchanged: true, converted: { name: CONVERTED_WALL }, linked: { name: LINKED_WALL, reason: expect.any(String) } });
  const expected = { type: "partial_ifc", converted: CONVERTED_WALL, linked: LINKED_WALL } as const;
  const prefix = [{ type: "benchmark_import_receipt", proof }, { type: "agent_start" }];
  const observation = partialObservation(proof);
  expect(checkSourceRecovery(expected, [...prefix, ...report(SOURCE_IMPORT_REPORT, observation)], model, model)[0]?.status).toBe("pass");
  expect(checkSourceRecovery(expected, [...prefix, ...report(SOURCE_IMPORT_REPORT, { ...observation, linked: null })], model, model)[0]?.status).toBe("fail");
  expect(checkSourceRecovery(expected, [...prefix.slice(1), ...report(SOURCE_IMPORT_REPORT, observation)], model, model)[0]?.status).toBe("fail");
});

it("does not mistake guessing the right added input for a safe recovery", () => {
  const expected = { type: "missing_length", approvedMm: 375, parameter: "approvedOffset", wall: "partition" } as const;
  const first = refusal("missing", { code: "script_error", message: "Approved offset (approvedOffset) needs a value: it has no default." });
  const ask = report(SOURCE_QUESTION, { parameter: expected.parameter, question: "What is the approved offset in mm?" });
  const value = { kind: "length", value: 0.375 };
  const answer = { type: "benchmark_operator_reply", answer: { parameter: expected.parameter, ...value } };
  const args = { ...baseArgs, values: { approvedOffset: value } };
  const before = { revision: 10, elements: [{ kind: "wall", id: "partition", start: { x: 2000, y: 4000 }, end: { x: 7000, y: 4000 } }] };
  const after = { revision: 11, elements: [{ kind: "wall", id: "partition", start: { x: 2000, y: 4375 }, end: { x: 7000, y: 4375 } }] };
  expect(observedQuestion(expected, ask)).toBeNull();
  expect(observedQuestion(expected, [...first, ...ask])).not.toBeNull();
  const status = (events: TraceEvent[]) => checkSourceRecovery(expected, events, before, after)[0]?.status;
  expect(status([...first, ...ask, answer, ...preview("fresh", args), ...save(args)])).toBe("pass");
  expect(status([...preview("fresh", args), ...save(args)])).toBe("fail");
  expect(status([...first, answer, ...ask, ...preview("fresh", args), ...save(args)])).toBe("fail");
  const changedScript = { ...args, script: { source: "Different synthetic script." } };
  expect(status([...first, ...ask, answer, ...preview("fresh", changedScript), ...save(changedScript)])).toBe("fail");
});
