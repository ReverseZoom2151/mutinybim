/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sha384Digest, type ContentDigest } from "@permitzip/bim-authorship";
import {
  advanceSession,
  freezeStep,
  startSession,
  type CardShown,
  type PersonTraceLine,
  type SessionState,
} from "../person-answer";
import { personTraceStepInput, writePersonTraceLine, type PersonTraceSink } from "../person-trace";
import {
  TRACE_BLOBS_DIRNAME,
  TRACE_JSONL_FILENAME,
  createTraceStoreWriter,
  readTraceSession,
  type TraceStepLine,
} from "../trace-store";

const T0 = Date.UTC(2027, 0, 2, 12, 0, 0);
const SCREENSHOT = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);
const SHOT: ContentDigest = sha384Digest(SCREENSHOT);

const traceDir = (): string => mkdtempSync(path.join(tmpdir(), "mutiny-person-trace-3507-"));

function card(flagged = false): CardShown {
  const flag = flagged ? { action: "click", explanation: "This looks like a purchase.", source: "provider" } : null;
  const made = freezeStep("click", { x: 10, y: 20 }, "view-1-abc", flag);
  if (!made.ok) throw new Error(made.message);
  return { step: made.step, source: flagged ? "provider" : "rule", label: "delete", explanation: "this step would delete", screenshotDigest: SHOT };
}

/** Opens a card on a fresh session, then answers it. Returns the trace line `advanceSession` gave. */
function answeredLine(answer: "yes" | "no", reason?: string, shown: CardShown = card()): PersonTraceLine {
  let state: SessionState = startSession();
  state = advanceSession(state, { type: "looked", epoch: 0, at: T0 }).state;
  state = advanceSession(state, { type: "ask", card: shown, at: T0 + 1 }).state;
  const done = advanceSession(state, {
    type: "answer",
    by: "person",
    answer,
    cardNumber: 1,
    viewCurrent: true,
    at: T0 + 2_000,
    ...(reason !== undefined ? { reason } : {}),
  });
  if (!done.trace) throw new Error("the answer gave no trace line");
  return done.trace;
}

function onlyStep(dir: string): TraceStepLine {
  const read = readTraceSession(dir);
  expect(read.badLines).toBe(0);
  expect(read.steps).toHaveLength(1);
  return read.steps[0] as TraceStepLine;
}

describe("writePersonTraceLine", () => {
  it("writes a card line that reads back the same through readTraceSession", () => {
    const dir = traceDir();
    const writer = createTraceStoreWriter({ traceDir: dir, sessionId: "person-trace-roundtrip" });
    const line = answeredLine("yes", undefined, card(true));

    const written = writePersonTraceLine(writer, line, 7);
    expect(written.ok).toBe(true);

    const step = onlyStep(dir);
    expect(step).toMatchObject({
      type: "step",
      step: 7,
      action: "person_card",
      timestamp: new Date(line.t).toISOString(),
      viewId: line.viewId,
      result: "yes",
      t: line.t,
      source: "provider",
      explanation: line.explanation,
      stepAction: "click",
      stepDigest: line.stepDigest,
      screenshotDigest: SHOT,
    });
    if (written.ok) expect(written.line).toEqual(step);
  });

  it("writes hand-over and resume lines with their reason and time handed over", () => {
    const dir = traceDir();
    const writer = createTraceStoreWriter({ traceDir: dir, sessionId: "person-trace-hand-over" });
    let state: SessionState = startSession();
    const over = advanceSession(state, { type: "hand_over", by: "policy", reason: "sign_in", at: T0 });
    state = over.state;
    const back = advanceSession(state, { type: "resume", by: "person", at: T0 + 90_000 });
    expect(writePersonTraceLine(writer, over.trace!, 1).ok).toBe(true);
    expect(writePersonTraceLine(writer, back.trace!, 2).ok).toBe(true);

    const steps = readTraceSession(dir).steps as TraceStepLine[];
    expect(steps.map((s) => s.action)).toEqual(["person_hand_over", "person_resume"]);
    expect(steps[0]).toMatchObject({ reason: "sign_in", t: T0 });
    expect(steps[1]).toMatchObject({ reason: "sign_in", handedOverMs: 90_000 });
  });

  it("redacts a secret in the person's typed reason before the store sees it", () => {
    const dir = traceDir();
    const writer = createTraceStoreWriter({ traceDir: dir, sessionId: "person-trace-redact" });
    const line = answeredLine("no", "wrong account, my otp=482913, ask ops@example.com");
    expect(line.reason).toContain("482913");

    const input = personTraceStepInput(line, 1);
    expect(JSON.stringify(input)).not.toContain("482913");
    expect(JSON.stringify(input)).not.toContain("ops@example.com");

    expect(writePersonTraceLine(writer, line, 1).ok).toBe(true);
    const onDisk = readFileSync(path.join(dir, TRACE_JSONL_FILENAME), "utf8");
    expect(onDisk).not.toContain("482913");
    expect(onDisk).not.toContain("ops@example.com");
    const step = onlyStep(dir);
    expect(step.result).toBe("no");
    expect(step.reason).toBe("wrong account, my otp=[protected], ask [protected]");
  });

  it("redacts secrets in the provider's explanation too", () => {
    const shown = { ...card(true), explanation: "Sign in as alice@example.com with password=hunter2 first." };
    const input = personTraceStepInput(answeredLine("yes", undefined, shown), 1);
    expect(input.extra?.explanation).not.toContain("alice@example.com");
    expect(input.extra?.explanation).not.toContain("hunter2");
  });

  it("stores the screenshot only as its sha384 digest, never its bytes, even with screenshots opted in", () => {
    const dir = traceDir();
    const writer = createTraceStoreWriter({ traceDir: dir, sessionId: "person-trace-shot", screenshotsOptIn: true });
    const line = answeredLine("yes");

    const input = personTraceStepInput(line, 1);
    expect(input.beforeScreenshot).toBeUndefined();
    expect(input.afterScreenshot).toBeUndefined();

    expect(writePersonTraceLine(writer, line, 1).ok).toBe(true);
    expect(existsSync(path.join(dir, TRACE_BLOBS_DIRNAME))).toBe(false);
    expect(onlyStep(dir).screenshotDigest).toBe(SHOT);
    expect(writer.usage().files).toBe(1);
  });

  it("reports a write that throws, with the error's class and code but not its message", () => {
    const failure = Object.assign(new Error("EACCES: permission denied, open 'private-dir/trace.jsonl'"), { code: "EACCES" });
    const sink: PersonTraceSink = {
      recordStep: () => {
        throw failure;
      },
    };
    const result = writePersonTraceLine(sink, answeredLine("no", "not now"), 1);
    expect(result).toMatchObject({ ok: false, errorCode: "trace_write_failed", error: { type: "Error", code: "EACCES" } });
    expect(JSON.stringify(result)).not.toContain("private-dir");
  });

  it("keeps plain-record diagnostics and path-like identifiers out of failed writes", () => {
    for (const failure of [
      { type: "IOError", code: "EACCES", message: "open private-dir/trace.jsonl" },
      { name: "private-dir/user", code: "private-dir/file", ownMessage: "read private-dir" },
    ]) {
      const result = writePersonTraceLine({ recordStep: () => { throw failure; } }, answeredLine("no"), 1);
      expect(result).toMatchObject({ ok: false, errorCode: "trace_write_failed" });
      expect(JSON.stringify(result)).not.toContain("private-dir");
      if (!result.ok && result.errorCode === "trace_write_failed") {
        expect(result.error).toEqual(failure.code === "EACCES" ? { type: "IOError", code: "EACCES" } : { type: "Error" });
      }
    }
  });

  it("reports a line the store refused because it stopped at its budget", () => {
    const dir = traceDir();
    const writer = createTraceStoreWriter({ traceDir: dir, sessionId: "person-trace-budget", budget: { maxEvents: 1 } });
    expect(writePersonTraceLine(writer, answeredLine("yes"), 1).ok).toBe(true);

    const second = writePersonTraceLine(writer, answeredLine("no", "changed my mind"), 2);
    expect(second).toMatchObject({ ok: false, errorCode: "trace_stopped" });
    if (!second.ok) expect(second.message).toContain("maxEvents");
    expect(readTraceSession(dir).steps).toHaveLength(1);
  });

  it("reports a line whose time cannot be written", () => {
    const sink: PersonTraceSink = { recordStep: () => ({ recorded: true, stopped: false, deduplicatedBlobs: 0, writtenBlobs: 0 }) };
    const result = writePersonTraceLine(sink, { ...answeredLine("yes"), t: Number.NaN }, 1);
    expect(result).toMatchObject({ ok: false, errorCode: "trace_write_failed", error: { type: "RangeError" } });
  });
});
