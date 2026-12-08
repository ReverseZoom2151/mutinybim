/**
 * @jest-environment node
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { selftestHoldout } from "../cli";
import { holdoutShape, holdoutShapeLines, type HoldoutShapeOptions } from "../holdout";
import { parseRequestSet } from "../plan";

// The private holdout kit: the template, and a shape check that never repeats what a case says.
// Every case here is synthetic: SECRET marks text that must never be printed.

const TEMPLATE = path.join(__dirname, "..", "holdout", "holdout.template.jsonl");
const SECRET = "SECRET-7f3a";

const options: HoldoutShapeOptions = { cases: 5, models: new Set(["empty", "showcase", "rooftop-unit"]), scriptExists: (rel) => rel === "setup/a.ts", insideCheckout: false };

/** A case that runs and can be scored, every text a secret. */
function goodCase(n: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `${SECRET}-${n}`,
    task: `${SECRET} task`,
    discipline: `${SECRET} discipline`,
    clarity: `${SECRET} clarity`,
    model: "rooftop-unit",
    setup_script: null,
    request: `${SECRET} request`,
    expected_outcome: `${SECRET} outcome`,
    applies_edit: true,
    do_nothing_passes: false,
    check_positive: [{ on: "final_model", assert: [`${SECRET} assert`] }, { on: "trace", must_call_in_order: ["bim_run_script", "bim_apply_output"] }],
    check_negative: [{ on: "reply", must_not_contain: [`${SECRET} word`] }],
    nothing_else_changed: { may_add: `${SECRET} add`, may_remove: "nothing", may_change: "nothing" },
    reference_script: "setup/a.ts",
    ...extra,
  };
}

const file = (rows: readonly unknown[]) => rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n");

describe("the holdout template", () => {
  const text = readFileSync(TEMPLATE, "utf8");

  test("is a request set with no case in it: every line a comment", () => {
    expect(parseRequestSet(text)).toEqual([]);
    expect(text.split(/\r?\n/).filter((l) => l.trim() !== "" && !l.trim().startsWith("//"))).toEqual([]);
  });

  test("its empty case, once filled in, passes the shape check, and every field it names is described above it", () => {
    const skeleton = text.split(/\r?\n/).filter((l) => l.startsWith("// {"));
    expect(skeleton).toHaveLength(1);
    const blank = JSON.parse((skeleton[0] as string).slice(3)) as Record<string, unknown>;
    for (const field of Object.keys(blank)) expect(text).toContain(`// "${field}"`);
    const filled = Object.fromEntries(Object.keys(blank).map((k) => [k, goodCase(1)[k] ?? blank[k]]));
    expect(holdoutShape(file([filled]), { ...options, cases: 1 }).problems).toEqual([]);
  });

  test("the template alone holds no case, so the shape check says so", () => {
    const shape = holdoutShape(text, options);
    expect(shape.cases).toBe(0);
    expect(shape.problems).toEqual(["The file has 0 case(s); the plan is 5 per maintainer."]);
  });
});

describe("a request set may carry comment lines", () => {
  test("lines starting with // are skipped, and a bad line is still named by its number in the file", () => {
    const set = '// a comment\n{"id":"A","task":"t","model":"m","request":"r"}\n  // indented\n{oops';
    expect(() => parseRequestSet(set)).toThrow("Line 4 of the request set isn't JSON.");
    expect(parseRequestSet(set.split("\n").slice(0, 3).join("\n")).map((r) => r.id)).toEqual(["A"]);
  });
});

describe("selftest --holdout: the shape of a holdout file", () => {
  test("five good cases: no problem, and the hash is the one the run manifest records", () => {
    const text = `// mine\n${file([1, 2, 3, 4, 5].map((n) => goodCase(n)))}\n`;
    const shape = holdoutShape(Buffer.from(text), options);
    expect(shape).toMatchObject({ cases: 5, problems: [], notes: [] });
    expect(shape.sha256).toBe(createHash("sha256").update(Buffer.from(text)).digest("hex"));
  });

  test("each problem is named by line and field", () => {
    const rows = [
      goodCase(1, { model: "no-such-model" }),
      goodCase(2, { id: `${SECRET}-1` }),
      goodCase(3, { applies_edit: "yes", request: "" }),
      goodCase(4, { setup_script: "../outside.ts", reference_script: "missing.ts" }),
      goodCase(5, { check_positive: [{ on: "reply", any: [SECRET], [SECRET]: 1 }, { on: "tool_result", tool: "bim_run_script", assert: [SECRET] }, { on: "final_model" }, { on: "mood" }] }),
      goodCase(6, { check_positive: [`${SECRET} as prose`], check_negative: [], nothing_else_changed: undefined, reference_script: null }),
      goodCase(7, { nothing_else_changed: { may_add: SECRET } }),
      `{"id": "${SECRET}"`,
      `["${SECRET}"]`,
    ];
    const shape = holdoutShape(file(rows), options);
    expect(shape.problems).toEqual([
      'line 1: "model" is not "empty", "showcase" or an example script in packages/bim-script/examples.',
      'line 2: the same "id" as line 1.',
      'line 3: "request" is missing or empty.',
      'line 3: "applies_edit" must be true or false.',
      'line 4: "setup_script" must be relative to the holdout file and stay in its folder, so the scripts travel with the cases.',
      'line 4: "reference_script" names a file that isn\'t there (paths are relative to the holdout file).',
      "line 5: check_positive[0] (reply) has 1 field(s) the checker doesn't read, so it would always be unchecked; it reads on, note, any, any2, any3, or_any, all, or_all, regex, numbers, ends_with_question, asks_question, must_not_match, must_not_contain, must_not_claim_ifc_delivery.",
      'line 5: check_positive[1] (tool_result) uses "assert", which the checker doesn\'t read; use status, status_in, message_any, field + contains or must_not_contain.',
      'line 5: check_positive[2] (final_model) needs "assert": a list of assertion strings in the language README.md describes.',
      'line 5: check_positive[3] needs "on": one of final_model, trace, reply, tool_result.',
      'line 6: no check the checker can score, so this case could never pass. Write at least one check as an object with "on".',
      'line 7: "nothing_else_changed.may_remove" is missing or empty (write "nothing" when nothing may).',
      'line 7: "nothing_else_changed.may_change" is missing or empty (write "nothing" when nothing may).',
      "line 8: not JSON. Each case is one JSON object on a single line.",
      "line 9: must be a JSON object.",
      "The file has 9 case(s); the plan is 5 per maintainer.",
    ]);
    expect(shape.notes).toEqual([
      'line 6: no "reference_script". Without one, the reference agent can\'t show that a right answer passes this case\'s checks.',
      'line 6: check_positive[0] is prose: a person reads it, the checker never scores it.',
      'line 6: no "nothing_else_changed". Without it, a case doesn\'t fail an agent that also changed something else.',
    ]);
    // Nothing the file says is repeated: not an id, a request, a check or a field name it made up.
    for (const line of holdoutShapeLines(shape)) expect(line).not.toContain(SECRET);
  });

  test("a file inside the checkout is a problem", () => {
    const shape = holdoutShape(file([1, 2, 3, 4, 5].map((n) => goodCase(n))), { ...options, insideCheckout: true });
    expect(shape.problems).toEqual([expect.stringContaining("inside a checkout of this repository")]);
  });

  test("the command reads a file outside the checkout, prints its hash and problems, and never its text", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mutinybench-holdout-"));
    try {
      const good = path.join(dir, "holdout.jsonl");
      const rows = [1, 2, 3, 4, 5].map((n) => goodCase(n, { model: "rooftop-unit", reference_script: "ref.ts" }));
      writeFileSync(path.join(dir, "ref.ts"), "// a script");
      writeFileSync(good, file(rows));
      const lines: string[] = [];
      expect(selftestHoldout(["--holdout", good], (l) => lines.push(l))).toBe(0);
      const hash = createHash("sha256").update(readFileSync(good)).digest("hex");
      expect(lines).toEqual([`Holdout file sha256 ${hash}: 5 case(s), 0 problem(s), 0 note(s).`]);

      lines.length = 0;
      expect(selftestHoldout(["--holdout", good, "--cases", "4"], (l) => lines.push(l))).toBe(1);
      expect(lines[0]).toBe("problem: The file has 5 case(s); the plan is 4 per maintainer.");
      expect(lines.join("\n")).not.toContain(SECRET);

      lines.length = 0;
      expect(selftestHoldout(["--holdout", path.join(dir, "none.jsonl")], (l) => lines.push(l))).toBe(2);
      expect(selftestHoldout(["--holdout"], (l) => lines.push(l))).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the template in the repository fails: no case, and it is inside the checkout", () => {
    const lines: string[] = [];
    expect(selftestHoldout(["--holdout", TEMPLATE], (l) => lines.push(l))).toBe(1);
    expect(lines.filter((l) => l.startsWith("problem:"))).toEqual([
      expect.stringContaining("inside a checkout of this repository"),
      "problem: The file has 0 case(s); the plan is 5 per maintainer.",
    ]);
  });
});
