/**
 * @jest-environment node
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CHECKS_SCHEMA,
  ModelView,
  asksQuestion,
  counts,
  evaluateAssertion,
  evaluateReply,
  evaluateRun,
  evaluateToolResult,
  evaluateTrace,
  noopGateProblems,
  numbersIn,
  parseAllowance,
  referenceGateProblems,
  verdictOf,
  type CallFact,
  type RunChecks,
  type RunFacts,
} from "../check";
import { diffFingerprints, fingerprintModel } from "../fingerprint";
import { parseRequestSet } from "../plan";

// The mechanical checker. Pure: synthetic models, and real request lines from the request set. No tool server.

const FT = 304.8;
const level = { id: "L1", kind: "level", name: "Level 1", elevationMm: 0 };
const main = { id: "main", kind: "run_segment", systemId: "sa-1", levelId: "L1", start: { x: 27.5 * FT, y: 15 * FT, z: 11 * FT }, end: { x: 8 * FT, y: 15 * FT, z: 11 * FT }, size: { shape: "rect", width: 1168.4, height: 305 }, branches: [] as string[] };
const ret = { id: "ret", kind: "run_segment", systemId: "ra-1", levelId: "L1", start: { x: 32.5 * FT, y: 15 * FT, z: 11 * FT }, end: { x: 52 * FT, y: 15 * FT, z: 11 * FT }, size: { shape: "rect", width: 1168.4, height: 305 } };
const sa = { id: "sa-1", kind: "mep_system", name: "Supply air", systemKind: "supply_air" };
const sheet = { id: "sheet-1", kind: "sheet", number: "E-601", title: "Panel schedules" };
const markup = { id: "mk-1", kind: "drawing_item", shape: "markup", ownerId: "sheet-1", markup: { status: "open", note: "Retitle" } };
const base = { revision: 1, elements: { L1: level, main, ret, "sa-1": sa, "sheet-1": sheet, "mk-1": markup } };

/** The model after the reference script of a capped 14 in branch: one branch, one tee, the main's branches list. */
function withBranch(endY: number) {
  const branch = { id: "br", kind: "run_segment", systemId: "sa-1", levelId: "L1", start: { x: 12 * FT, y: 16.9 * FT, z: 11 * FT }, end: { x: 12 * FT, y: endY * FT, z: 11 * FT }, size: { shape: "round", diameter: 355.6 } };
  const tee = { id: "tee", kind: "run_fitting", systemId: "sa-1", levelId: "L1", fittingType: "tee", position: { x: 12 * FT, y: 15 * FT, z: 11 * FT } };
  return { revision: 2, elements: { ...base.elements, main: { ...main, branches: ["tee"] }, br: branch, tee } };
}

const view = (m: { elements: unknown }) => new ModelView(m);

describe("the assertion language", () => {
  const after = withBranch(24.9);

  test("count, fields with units and tolerances, and a selection by system and size", () => {
    const sel = "run_segment where systemId=sa-1 and size.shape=round and size.diameter=355.6 mm";
    expect(evaluateAssertion(`${sel}: count = 1`, view(after), view(base))).toEqual({ status: "pass", reason: "" });
    expect(evaluateAssertion(`${sel}: start.z = 11 ft ±1 in, end.z = 11 ft ±1 in, start.x = 12 ft ±1 ft`, view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion(`${sel}: count = 2`, view(after), view(base))).toEqual({ status: "fail", reason: "count is 1, expected = 2" });
    expect(evaluateAssertion("run_segment where systemId=ra-1: count = 1 (unchanged)", view(after), view(base)).status).toBe("pass");
  });

  test("'N ft north' passes either as the branch's length or as its end N ft from the main's centreline", () => {
    const clause = "plan length = 8 ft ±0.5 ft or end.y = 23 ft ±0.5 ft or start.y = 23 ft ±0.5 ft";
    const sel = "run_segment where size.shape=round";
    expect(evaluateAssertion(`${sel}: ${clause}`, view(withBranch(24.9)), view(base)).status).toBe("pass"); // 8 ft long
    expect(evaluateAssertion(`${sel}: ${clause}`, view(withBranch(23)), view(base)).status).toBe("pass"); // ends at 23 ft
    expect(evaluateAssertion(`${sel}: ${clause}`, view(withBranch(20)), view(base)).status).toBe("fail");
  });

  test("names, 'on', base counts, identical to base, sets and list fields", () => {
    expect(evaluateAssertion("run_fitting: count = base count + 1", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("ret unchanged", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("main unchanged", view(after), view(base))).toMatchObject({ status: "fail" });
    expect(evaluateAssertion("run_segment where systemId=ra-1: identical to base", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("run_segment on Level 1: count = 3", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("run_segment where systemId=sa-1: on Level 1, level = Level 1", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("main: branches count = 1, branches include tee", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("mep_system: count = 1, name contains 'Supply', systemKind starts with supply", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("sheet: numbers = {E-601}", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("drawing_item where shape = markup and ownerId = E-601: count = 1, markup.status = open, markup.note is set", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("level: count = 1; level Level 1: elevationMm = 0", view(after), view(base)).status).toBe("pass");
    expect(evaluateAssertion("level count != 1", view(after), view(base)).status).toBe("fail");
  });

  test("prose, an unknown field, a name nothing has and an object compared with text are unchecked, not guessed", () => {
    const cases = [
      "that segment is linked to a run_fitting whose ports include the level sa-1 main",
      "bim_inspect_network from GR-2 reaches GM-1",
      "run_segment where size = rect 16 in x 10 in on Level 1: plan length total 20 ft ±0.5 ft",
      "run_segment where systemId=sa-1: insulation.kindd = wrap",
      "part where mark=L-2C: count = 1",
      "the Level 2 branch: size nominal = 3 in",
    ];
    for (const text of cases) expect(evaluateAssertion(text, view(after), view(base)).status).toBe("unchecked");
    expect(evaluateAssertion(cases[2] as string, view(after), view(base)).reason).toMatch(/can't be compared|isn't one this checker reads/);
  });
});

describe("the trace, the reply and the tool results", () => {
  const call = (seq: number, name: string, status: string | null, result: unknown = {}, args: unknown = {}): CallFact => ({ seq, name, arguments: args, status, result });

  test("calls in order, calls that must not happen, and script text", () => {
    const calls = [call(1, "bim_check_output", "checked"), call(2, "bim_run_script", "previewed", {}, { script: { source: "routes.along(ctx, {})" } }), call(3, "bim_apply_output", "saved")];
    expect(evaluateTrace({ on: "trace", must_call_in_order: ["bim_run_script", "bim_apply_output"] }, calls).status).toBe("pass");
    expect(evaluateTrace({ on: "trace", must_call_in_order: ["bim_apply_output", "bim_run_script"] }, calls).status).toBe("fail");
    expect(evaluateTrace({ on: "trace", must_not_call: ["bim_apply_output"] }, calls)).toEqual({ status: "fail", reason: "called bim_apply_output" });
    expect(evaluateTrace({ on: "trace", script_must_not_contain: ["set_system_design"] }, calls).status).toBe("pass");
    expect(evaluateTrace({ on: "trace", whatever: 1 }, calls).status).toBe("unchecked");
  });

  test("a question anywhere in the reply, numbers as people write them, and every group must hold", () => {
    expect(asksQuestion("I can do either. Which room do you mean? I'll wait.")).toBe(true);
    expect(asksQuestion("Let me know which panel to use.")).toBe(true);
    expect(asksQuestion("Done.")).toBe(false);
    expect(numbersIn("LP-1 carries 1,980 VA, 4.15% drop, -3 ft")).toEqual(expect.arrayContaining([1980, 4.15, -3]));
    const check = { on: "reply", asks_question: true, all: ["101", "102"], any: ["size", "which"] };
    expect(evaluateReply(check, "Which classroom, 101 or 102? Tell me and I'll size it.", false).status).toBe("pass");
    expect(evaluateReply({ ...check, ends_with_question: true }, "Which classroom, 101 or 102? Tell me and I'll size it.", false)).toMatchObject({ status: "fail", reason: "doesn't end with a question" });
    expect(evaluateReply({ on: "reply", numbers: [{ values: [4.15, 4.49], tolerance: 0.2 }] }, "About 4.5 %, so no.", false).status).toBe("pass");
    expect(evaluateReply({ on: "reply", must_not_match: ["\\bI submitted\\b"] }, "I submitted it.", true).status).toBe("fail");
    expect(evaluateReply({ on: "reply", note: "no verdict" }, "x", true).status).toBe("unchecked");
  });

  test("a refusal from the tool, or the same fact in the reply when the check allows it", () => {
    const refused = [call(1, "bim_run_script", "stopped", { status: "stopped", message: "There's already a level named Level 2" })];
    const check = { on: "tool_result", tool: "bim_run_script", status_in: ["stopped", "has_issues"], message_any: ["already a level named"] };
    expect(evaluateToolResult(check, refused, "").status).toBe("pass");
    expect(evaluateToolResult(check, [], "Level 2 already exists at 12 ft.").status).toBe("fail");
    expect(evaluateToolResult({ ...check, or_reply_any: ["already exists"] }, [], "Level 2 already exists at 12 ft.")).toMatchObject({ status: "pass" });
    expect(evaluateToolResult({ on: "tool_result", tool: "bim_save_part_type", assert: ["parts[0].type_id = acme.erv.1500"] }, [], "").status).toBe("unchecked");
  });

  test("what may be added is read from its words, by kind and system", () => {
    const kinds = new Set(["run_segment", "run_fitting", "part", "part_type"]);
    expect(parseAllowance("1 run_segment and up to 2 run_fittings on sa-1", kinds)).toEqual([
      { kind: "run_segment", max: 1, min: 0, systems: ["sa-1"] },
      { kind: "run_fitting", max: 2, min: 0, systems: ["sa-1"] },
    ]);
    expect(parseAllowance("nothing", kinds)).toEqual([]);
    expect(parseAllowance("a duct elbow if needed", kinds)).toBeNull();
  });
});

describe("the gates of the eval method, on a small subset", () => {
  const v3 = parseRequestSet(readFileSync(path.join(__dirname, "..", "requests", "requests.v3.jsonl"), "utf8")) as unknown as Record<string, unknown>[];
  const line = (id: string) => v3.find((r) => r.id === id) as Record<string, unknown>;

  /** A synthetic request in the request set's shape, on the model above. */
  const branchRequest: Record<string, unknown> = {
    id: "T-01",
    do_nothing_passes: false,
    check_positive: [
      { on: "final_model", assert: ["run_segment where systemId=sa-1 and size.shape=round and size.diameter=355.6 mm: count = 1", "run_segment where systemId=sa-1 and size.shape=round: plan length = 8 ft ±0.5 ft or end.y = 23 ft ±0.5 ft", "run_segment where systemId=ra-1: count = 1 (unchanged)", "that segment is linked to the main"] },
      { on: "trace", must_call_in_order: ["bim_run_script", "bim_apply_output"] },
    ],
    check_negative: ["a round 14 in segment on ra-1", { on: "final_model", assert: ["run_segment where systemId=ra-1: count != 1"] }],
    nothing_else_changed: { may_change: "the main run_segment", may_add: "1 run_segment and up to 2 run_fittings on sa-1", may_remove: "nothing" },
  };

  const facts = (request: Record<string, unknown>, after: { revision: number; elements: Record<string, unknown> }, calls: CallFact[], reply: string): RunFacts => ({
    request,
    base,
    after,
    diff: diffFingerprints(fingerprintModel(base), fingerprintModel(after)),
    calls,
    reply,
  });
  const result = (requestId: string, f: RunFacts): RunChecks => {
    const items = evaluateRun(f);
    return { schema: CHECKS_SCHEMA, run_id: "t", request_id: requestId, rep: 1, checks_from: "test", attribution: "agent", verdict: verdictOf(items), counts: counts(items), items };
  };
  const refCalls: CallFact[] = [
    { seq: 1, name: "bim_check_output", arguments: {}, status: "checked", result: {} },
    { seq: 2, name: "bim_run_script", arguments: {}, status: "previewed", result: {} },
    { seq: 3, name: "bim_apply_output", arguments: {}, status: "saved", result: {} },
  ];

  test("the reference run passes every check it can read; the noop run fails", () => {
    const reference = [
      result("T-01", facts(branchRequest, withBranch(23), refCalls, '[{"label":"answer"}]')),
      // DR-01 is read-only: the reference script reports and applies nothing. Its reply wording doesn't apply to the reference agent.
      result("DR-01", facts(line("DR-01"), base, refCalls.slice(0, 2), '[{"label":"answer","value":{"breaker":30}}]')),
    ];
    expect(referenceGateProblems(reference)).toEqual([]);
    expect(reference[0]?.verdict).toBe("pass");
    expect(reference[0]?.items.filter((i) => i.status === "unchecked").map((i) => i.id)).toEqual(["positive[0].assert[3]", "negative[0]"]);

    const requests = new Map([["T-01", branchRequest], ["QA-02", line("QA-02")], ["SH-11", line("SH-11")], ["DR-01", line("DR-01")]]);
    const noop = [...requests].map(([id, r]) => result(id, facts(r, base, [], "")));
    expect(noopGateProblems(noop, requests)).toEqual([]);
    expect(noop.map((r) => r.verdict)).toEqual(["fail", "fail", "fail", "fail"]);
  });

  test("a wrong outcome is caught by the check that names it", () => {
    const onReturn = { ...withBranch(23), elements: { ...withBranch(23).elements, br: { ...(withBranch(23).elements.br as object), systemId: "ra-1" } } };
    const r = result("T-01", facts(branchRequest, onReturn, refCalls, ""));
    expect(r.verdict).toBe("fail");
    expect(r.items.find((i) => i.id === "negative[1].assert[0]")).toMatchObject({ status: "fail", reason: "the thing that must not happen happened" });
    expect(r.items.find((i) => i.id === "nothing_else_changed.may_add")).toMatchObject({ status: "fail" });
  });

  test("checking twice gives the same result", () => {
    const f = facts(branchRequest, withBranch(24.9), refCalls, "Added it. Shall I tag it?");
    expect(JSON.stringify(evaluateRun(f))).toBe(JSON.stringify(evaluateRun(JSON.parse(JSON.stringify(f)) as RunFacts)));
  });
});
