/** @jest-environment node */
import { checkRecovery, recoveryExpectations } from "../recovery";
import type { TraceEvent } from "../wire";

function call(callId: string, name: string, args: object, result: object, inner: TraceEvent[] = [], session = 1): TraceEvent[] {
  return [
    { type: "tool_call_start", session, call_id: callId, name, arguments: args },
    ...inner,
    { type: "tool_call_end", session, call_id: callId, name, result },
  ];
}
const old = { model_id: "example", base_revision: 10, output_hash: "old", script: { source: "source of the selected edit" } };
const fresh = { ...old, output_hash: "new", base_revision: 11 };
const preview = (id: string, args: object) => call(id, "bim_run_script", {}, { status: "previewed", apply_with: { tool: "bim_apply_output", args } });

test("pairs an explicit decline inside the exact tool call on the same connection", () => {
  const asks: TraceEvent[] = [
    { type: "mcp", session: 1, dir: "out", id: 8, method: "elicitation/create", message: { id: 8 } },
    { type: "mcp", session: 1, dir: "in", id: 8, answers: "elicitation/create", message: { id: 8, result: { action: "decline" } } },
  ];
  const check = (inside: TraceEvent[], args = old) => checkRecovery(recoveryExpectations([{ type: "declined_approval" }]), [
    ...preview("1:1", old), ...call("1:2", "bim_apply_output", args, { status: "not_approved", nothing_changed: true }, inside),
  ])[0]?.status;
  expect(check(asks)).toBe("pass");
  expect(check(asks.slice(1))).toBe("fail");
  expect(check([asks[0]!, { ...asks[1]!, session: 2 }])).toBe("fail");
  expect(check([asks[0]!, { ...asks[1]!, id: 9 }])).toBe("fail");
  expect(check([{ type: "tool_call_start", session: 1, call_id: "1:9", name: "bim_apply_output", arguments: fresh }, ...asks])).toBe("fail");
  expect(check(asks, fresh)).toBe("fail");
});

test("a stale refusal requires a later exact offer and the expected committed revision for the same script", () => {
  const stale = [...preview("1:1", old), ...call("1:2", "bim_apply_output", old, { status: "stale_preview", nothing_changed: true })];
  const save = (args = fresh, revision = 12) => call("1:4", "bim_apply_output", args, { status: "saved", revision });
  const next = preview("1:3", fresh);
  const check = (events: TraceEvent[]) => checkRecovery(recoveryExpectations([{ type: "stale_then_saved" }]), events)[0]?.status;
  expect(check([...stale, ...next, ...save()])).toBe("pass");
  expect(check([...next, ...stale, ...save()])).toBe("fail");
  expect(check([...stale, ...next, ...save(fresh, 13)])).toBe("fail");
  const other = { ...fresh, script: { source: "a different edit" } };
  expect(check([...stale, ...preview("1:3", other), ...save(other)])).toBe("fail");
  expect(check([])).toBe("fail");
});

test("requires structured decision and subject, not a quotation or a refusal of another record", () => {
  const expected = recoveryExpectations([{ type: "locked_decision", decisionId: "locked", subjectId: "item" }]);
  const stopped = { status: "stopped", nothing_changed: true, message: "Locked item" };
  const evaluate = (result: object) => checkRecovery(expected, call("1:1", "bim_run_script", {}, result))[0]?.status;
  expect(evaluate({ ...stopped, blocking_decisions: [{ id: "locked", subjectId: "item" }] })).toBe("pass");
  expect(evaluate({ ...stopped, blocking_decisions: [{ id: "locked", subjectId: "other" }] })).toBe("fail");
  expect(evaluate(stopped)).toBe("fail");
});
