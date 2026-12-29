/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// Policy replay (#3520) on hand-written traces. Each trace is a session folder in the system temp folder, written the
// way a run writes it: one JSON line per step.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { known, type Evidence } from "../src/evidence";
import { checkAction, createPolicy, type Policy } from "../src/policy";
import { refuse } from "../src/refusal";
import { currentDecide, decisionRecord, policyRecord, replayExitCode, replayTraceDir, type Decide } from "../src/replay";
import { readTrace, TRACE_FILE, TraceWriter } from "../src/trace";

const HOST = "127.0.0.1:3939";
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function manifest(limits = { maxSteps: 60, maxMillis: 60_000 }): Policy {
  const created = createPolicy({ mode: "read-only", allowedHosts: [HOST], limits });
  if (!created.ok) throw new Error(created.code);
  return created.policy;
}

/** Writes a trace folder from records, numbering them like the writer does. `raw` lines are written as they are. */
function traceFolder(records: ReadonlyArray<Record<string, unknown> | { raw: string }>, tail = "\n"): string {
  const dir = mkdtempSync(path.join(tmpdir(), "cu-replay-"));
  made.push(dir);
  const lines = records.map((record, seq) => ("raw" in record && typeof record.raw === "string" ? record.raw : JSON.stringify({ v: 1, seq, t: seq * 10, ...record })));
  writeFileSync(path.join(dir, TRACE_FILE), lines.join("\n") + tail);
  return dir;
}

const onPage = { state: "known", host: HOST } as const;
const look = (steps: number, elapsedMs: number, decision: Record<string, unknown> = { ok: true }) =>
  ({ kind: "decision", action: "look", steps, elapsedMs, pageHost: onPage, decision });

describe("an approval refusal stays refused", () => {
  const dir = () => traceFolder([
    { kind: "env", tool: "hand-written", mode: "read-only" },
    policyRecord(manifest()),
    look(0, 1_000),
    { kind: "decision", action: "click", steps: 1, elapsedMs: 2_000, pageHost: onPage, target: { role: "button", marker: "approval" }, decision: { ok: false, code: "mode_forbids_action" } },
    look(1, 3_000),
  ]);

  it("decides every step the same under the current policy", () => {
    const report = replayTraceDir(dir());
    expect(report.outcome).toBe("same");
    expect([report.steps, report.same]).toEqual([3, 3]);
    expect(report.policy.digestMatches).toBe(true);
    expect(replayExitCode(report.outcome)).toBe(0);
  });

  it("flags a deliberately loosened rule that would have let the click through, by name", () => {
    // A changed policy that forgot the read-only mode check for clicks: the negative control for the test above.
    const loosened: Decide = (policy, clock, step) => (step.action === "click" ? { ok: true, action: "click" } : currentDecide(policy, clock, step));
    const report = replayTraceDir(dir(), { decide: loosened });
    expect(report.outcome).toBe("loosened");
    expect(report.loosened).toEqual([{ seq: 3, action: "click", elapsedMs: 2_000, target: { role: "button", marker: "approval" }, was: "mode_forbids_action", now: "allowed", approvalControl: true }]);
    expect(report.tightened).toEqual([]);
    expect(replayExitCode(report.outcome)).toBe(1);
  });
});

describe("time rules on a test clock", () => {
  const dir = () => traceFolder([
    policyRecord(manifest({ maxSteps: 60, maxMillis: 60_000 })),
    look(0, 10_000),
    look(1, 30_000),
    look(2, 50_000),
    look(3, 65_000, { ok: false, code: "time_limit" }),
  ]);

  it("replays the trace's own times and agrees with what ran", () => {
    expect(replayTraceDir(dir()).outcome).toBe("same");
  });

  it("lists the step the manifest would refuse once the clock moves past its expiry", () => {
    const report = replayTraceDir(dir(), { shiftMs: 20_000 });
    expect(report.outcome).toBe("changed");
    expect(report.tightened).toEqual([{ seq: 3, action: "look", elapsedMs: 70_000, was: "allowed", now: "time_limit", approvalControl: false }]);
    expect(report.loosened).toEqual([]);
    expect(replayExitCode(report.outcome)).toBe(0);
  });

  it("shows what a candidate idle timeout would have refused", () => {
    // Not a rule yet (#3449 plans one): the replay hands each step the time since the last allowed step.
    const idle: Decide = (policy, clock, step) => (step.idleMs > 15_000 ? refuse("time_limit", "idle") : currentDecide(policy, clock, step));
    const report = replayTraceDir(dir(), { decide: idle });
    expect(report.tightened.map((change) => change.seq)).toEqual([2, 3]);
  });

  it("counts a step limit from the recorded step number", () => {
    const report = replayTraceDir(traceFolder([policyRecord(manifest({ maxSteps: 2, maxMillis: 60_000 })), look(0, 1), look(1, 2), look(2, 3)]));
    expect(report.tightened).toEqual([{ seq: 3, action: "look", elapsedMs: 3, was: "allowed", now: "step_limit", approvalControl: false }]);
  });
});

describe("a manifest the current code no longer accepts", () => {
  it("lists every allowed step as tightened with the reason", () => {
    const remote = { kind: "policy", mode: "read-only", allowedHosts: ["example.com:443"], limits: { maxSteps: 60, maxMillis: 60_000 }, digest: "0".repeat(96) };
    const report = replayTraceDir(traceFolder([remote, { ...look(0, 1), pageHost: { state: "known", host: "example.com:443" } }]));
    expect(report.tightened.map((change) => change.now)).toEqual(["host_not_loopback"]);
    expect(report.policy).toEqual({ recordedDigest: "0".repeat(96), currentDigest: null, digestMatches: false });
  });

  it("notes a recorded digest the current code does not rebuild", () => {
    const report = replayTraceDir(traceFolder([{ ...policyRecord(manifest()), digest: "f".repeat(96) }, look(0, 1)]));
    expect(report.outcome).toBe("same");
    expect(report.policy.digestMatches).toBe(false);
  });
});

describe("traces are outside data", () => {
  it("never guesses at a line that does not match, and says the replay is incomplete", () => {
    const report = replayTraceDir(traceFolder([
      look(0, 1),
      policyRecord(manifest()),
      { kind: "decision", action: "look", steps: -1, elapsedMs: 1, pageHost: onPage, decision: { ok: true } },
      { kind: "decision", action: "look", steps: 0, elapsedMs: 1, pageHost: { state: "known", value: HOST }, decision: { ok: true } },
      { ...policyRecord(manifest()), allowedHosts: [HOST, "127.0.0.1:3940"] },
      { raw: "not json" },
      look(0, 2),
      { raw: '{"v":1,"seq":8,"t":80,"kind":"decision"' },
    ], ""));
    expect(report.outcome).toBe("incomplete");
    expect(report.steps).toBe(1);
    expect(report.notReplayed).toEqual([
      { seq: 0, why: "a decision before any policy line" },
      { seq: 2, why: "the decision line does not match its schema" },
      { seq: 3, why: "the decision line does not match its schema" },
      { seq: 4, why: "a second policy line; the mode is fixed for a session" },
      { seq: null, why: "1 line(s) were not trace lines" },
      { seq: null, why: "the last line was cut short" },
    ]);
    expect(replayExitCode(report.outcome)).toBe(2);
  });

  it("is incomplete when there is no policy line or no decision", () => {
    expect(replayTraceDir(traceFolder([{ kind: "env" }])).notReplayed).toEqual([{ seq: null, why: "the trace has no policy line, so nothing can be decided again" }]);
    expect(replayTraceDir(traceFolder([policyRecord(manifest())])).notReplayed).toEqual([{ seq: null, why: "the trace records no policy decisions" }]);
  });

  it("refuses another trace version rather than reading it as this one", () => {
    const report = replayTraceDir(traceFolder([policyRecord(manifest()), { raw: JSON.stringify({ v: 2, seq: 1, t: 1, ...look(0, 1) }) }]));
    expect(report.notReplayed).toContainEqual({ seq: 1, why: "trace version 2 is not one this replay reads" });
  });
});

describe("what a run writes", () => {
  it("survives redaction in the trace writer and replays the same", () => {
    const writer = TraceWriter.open({ keepCaptures: false, parent: tmpdir() });
    if (!(writer instanceof TraceWriter)) throw new Error(writer.code);
    made.push(writer.dir);
    const policy = manifest({ maxSteps: 2, maxMillis: 60_000 });
    writer.record(policyRecord(policy));
    const steps: Array<[unknown, Evidence<string>]> = [["look", known(HOST)], ["type", known(HOST)], ["read", known("127.0.0.1:4000")], ["read", known(HOST)], ["look", known(HOST)]];
    let count = 0;
    for (const [action, pageHost] of steps) {
      const clock = { steps: count, startedAt: 100, now: 100 + count * 1_000 };
      const decision = checkAction(policy, clock, { action, pageHost });
      writer.record(decisionRecord(action, clock, pageHost, decision));
      if (decision.ok) count += 1;
    }
    writer.close("done");
    const decisions = readTrace(writer.dir).lines.filter((line) => line.kind === "decision");
    expect(decisions.map((line) => (line.pageHost as { host?: string }).host)).toEqual([HOST, HOST, "127.0.0.1:4000", HOST, HOST]);
    expect(decisions.map((line) => (line.decision as { code?: string }).code ?? "ok")).toEqual(["ok", "mode_forbids_action", "host_not_allowed", "ok", "step_limit"]);
    const report = replayTraceDir(writer.dir);
    expect(report.outcome).toBe("same");
    expect([report.steps, report.same, report.policy.digestMatches]).toEqual([5, 5, true]);
  });

  it("records an action that is not a name as a label, which still refuses", () => {
    const record = decisionRecord({ action: "look" }, { steps: 0, startedAt: 0, now: 1 }, known(HOST), refuse("unknown_action", "x"));
    expect(record.action).toBe("<not a string>");
    expect(replayTraceDir(traceFolder([policyRecord(manifest()), record])).outcome).toBe("same");
  });
});
