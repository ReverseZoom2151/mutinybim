/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saidYes } from "../src/evidence";
import { sddlIsPrivate } from "../src/private-folder";
import { isTextKey, redactTraceRecord, redactUrl, scrubSecrets } from "../src/redact";
import { BLOB_DIR, readBlob, readTrace, sha384, TRACE_FILE, TraceWriter, type TraceWriterOptions } from "../src/trace";

const opened: string[] = [];
function writer(options: Partial<TraceWriterOptions> = {}): TraceWriter {
  const made = TraceWriter.open({ keepCaptures: true, ...options });
  if (!(made instanceof TraceWriter)) throw new Error(`could not open a trace: ${made.code} ${made.detail}`);
  opened.push(made.dir);
  return made;
}
afterAll(() => {
  for (const dir of opened) rmSync(dir, { recursive: true, force: true });
});

describe("redaction before anything reaches disk (#3503)", () => {
  it("matches text keys as whole words after splitting", () => {
    for (const key of ["text", "value", "name", "label", "title", "description", "query", "password", "token", "cookie", "secret", "credential", "apiKey", "api_key", "accessToken", "typedText", "pageTitle", "ariaLabel"]) {
      expect([key, isTextKey(key)]).toEqual([key, true]);
    }
    for (const key of ["hotkey", "kind", "seq", "action", "code", "capture", "screenshotSha384", "status", "width", "scheme", "stopReason", "detail"]) {
      expect([key, isTextKey(key)]).toEqual([key, false]);
    }
  });

  it("stores typed text as a length, drops URL queries and keeps ids and digests readable", () => {
    const digest = sha384("x");
    const out = redactTraceRecord({
      kind: "look", action: "type", typed: "hunter2", label: "Password", url: "http://127.0.0.1:3197/m/a?token=abc#frag",
      capture: "cap_0011223344556677_00000001", screenshotSha384: digest, nested: { apiKey: "k", hotkey: "Ctrl+S", items: [{ value: "v" }] },
    });
    expect(out).toEqual({
      kind: "look", action: "type", typed: "<redacted 7 chars>", label: "<redacted 8 chars>", url: "http://127.0.0.1:3197/m/a",
      capture: "cap_0011223344556677_00000001", screenshotSha384: digest, nested: { apiKey: "<redacted 1 chars>", hotkey: "Ctrl+S", items: [{ value: "<redacted 1 chars>" }] },
    });
  });

  it("scrubs secret shapes from any string that still gets through", () => {
    const samples = ["4111 1111 1111 1111", "AKIAABCDEFGHIJKLMNOP", "Bearer abc.def-ghi", "ghp_abcdefghijklmnopqrstuvwxyz0123", "sk-abcdefghijklmnopqrstu", "xoxb-1234567890-abcdef", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk"];
    for (const sample of samples) expect(scrubSecrets(`before ${sample} after`)).toBe("before <secret> after");
    const record = redactTraceRecord({ kind: "note", detail: `saw ${samples.join(" and ")}` });
    expect(JSON.stringify(record)).not.toMatch(/4111|AKIA|ghp_|sk-abc|xoxb|eyJhbGci|abc\.def/);
  });

  it("keeps only that a suppressed step happened", () => {
    expect(redactTraceRecord({ v: 1, seq: 4, t: 9, kind: "type", suppressed: true, action: "type", detail: "x" })).toEqual({ v: 1, seq: 4, t: 9, kind: "suppressed" });
  });

  it("redacts URLs to scheme, host and path", () => {
    expect(redactUrl("http://u:p@127.0.0.1:3197/a/b?q=1#h")).toBe("http://127.0.0.1:3197/a/b");
    expect(redactUrl("javascript:alert(1)")).toBe("javascript:<redacted>");
    expect(redactUrl("about:blank")).toBe("about:blank");
  });
});

describe("private folder (#3503)", () => {
  const me = "S-1-5-21-1-2-3-1001";
  it("is private only when every allowed entry is the person, SYSTEM or Administrators", () => {
    expect(sddlIsPrivate(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${me})`, me)).toEqual({ state: "known", value: true });
    expect(sddlIsPrivate(`D:AI(A;OICI;FA;;;${me})(A;OICIID;0x1301bf;;;AU)`, me)).toEqual({ state: "known", value: false });
    expect(sddlIsPrivate(`D:AI(A;OICI;FA;;;${me})(A;OICIID;0x1200a9;;;BU)`, me)).toEqual({ state: "known", value: false });
    expect(sddlIsPrivate(`D:(A;;FA;;;WD)`, me)).toEqual({ state: "known", value: false });
  });

  it("is unknown, never private, when the access list cannot be read", () => {
    expect(saidYes(sddlIsPrivate("garbage", me))).toBe(false);
    expect(sddlIsPrivate("garbage", me).state).toBe("unknown");
    expect(sddlIsPrivate("D:", me).state).toBe("unknown");
  });

  it("opens a session folder only after showing it is private", () => {
    const trace = writer();
    expect(path.basename(trace.dir)).toMatch(/^mutiny-cu-/);
    expect(readdirSync(trace.dir).sort()).toEqual([BLOB_DIR, TRACE_FILE]);
  });
});

describe("storage by sha384 digest", () => {
  it("stores the same tree once and names files by their sha384", () => {
    const trace = writer();
    const tree = Buffer.from(JSON.stringify([{ nodeId: "1", role: { value: "button" } }]));
    const first = trace.putBlob(tree, "json");
    const second = trace.putBlob(Buffer.from(tree), "json");
    const expected = createHash("sha384").update(tree).digest("hex");
    expect(first).toEqual({ sha384: expected, bytes: tree.byteLength, file: `${BLOB_DIR}/${expected}.json` });
    expect(second).toEqual(first);
    expect(readdirSync(path.join(trace.dir, BLOB_DIR))).toEqual([`${expected}.json`]);
    expect(trace.usage.files).toBe(1);
  });

  it("keeps digests only without the capture opt-in", () => {
    const trace = writer({ keepCaptures: false });
    const stored = trace.putBlob(Buffer.from("png bytes"), "png");
    expect(stored).toEqual({ sha384: sha384("png bytes"), bytes: 9 });
    expect(readdirSync(path.join(trace.dir, BLOB_DIR))).toEqual([]);
  });

  it("refuses a stored file that no longer matches its digest", () => {
    const trace = writer();
    const stored = trace.putBlob(Buffer.from("tree"), "json");
    if ("ok" in stored) throw new Error("not stored");
    expect(readBlob(trace.dir, stored.sha384, "json")).toEqual({ ok: true, bytes: Buffer.from("tree") });
    writeFileSync(path.join(trace.dir, stored.file ?? ""), "changed");
    expect(readBlob(trace.dir, stored.sha384, "json")).toMatchObject({ ok: false, code: "digest_mismatch" });
    expect(readBlob(trace.dir, "f".repeat(96), "json")).toMatchObject({ ok: false, code: "blob_missing" });
    expect(readBlob(trace.dir, "../../x", "json")).toMatchObject({ ok: false, code: "digest_mismatch" });
  });
});

describe("size budget and reading back", () => {
  it("keeps a 50-step session under budget, every line under the cap", () => {
    const trace = writer();
    for (let step = 0; step < 50; step += 1) {
      expect(trace.record({ kind: "look", action: "look", capture: `cap_0011223344556677_${step.toString(16).padStart(8, "0")}`, screenshotSha384: sha384(String(step)), treeSha384: sha384(`t${step}`), complete: true, stopReason: "complete" })).toBeNull();
    }
    trace.close("done");
    const text = readFileSync(path.join(trace.dir, TRACE_FILE), "utf8");
    expect(Buffer.byteLength(text)).toBeLessThan(32 * 1024);
    for (const line of text.trimEnd().split("\n")) expect(Buffer.byteLength(line)).toBeLessThan(1024);
    const back = readTrace(trace.dir);
    expect(back).toMatchObject({ badLines: 0, tornLastLine: false });
    expect(back.lines.map((line) => line.seq)).toEqual([...Array(52).keys()]);
    expect(back.lines[0]).toMatchObject({ kind: "start", redaction: "on", keepCaptures: true, capturesRedacted: false });
    expect(back.lines.at(-1)).toMatchObject({ kind: "end", reason: "done" });
  });

  it("stops recording at the event limit and says so", () => {
    const trace = writer({ budget: { maxEvents: 5 } });
    expect(trace.record({ kind: "a" })).toBeNull();
    expect(trace.record({ kind: "b" })).toBeNull();
    expect(trace.record({ kind: "c" })).toBeNull();
    expect(trace.record({ kind: "d" })).toMatchObject({ ok: false, code: "budget_exceeded" });
    expect(trace.record({ kind: "e" })).toMatchObject({ code: "budget_exceeded" });
    expect(trace.putBlob(Buffer.from("late"), "json")).toMatchObject({ code: "budget_exceeded" });
    expect(readTrace(trace.dir).lines.map((line) => line.kind)).toEqual(["start", "a", "b", "c", "stopped"]);
  });

  it("stops at the byte budget, and shortens an over-long line instead of writing it", () => {
    const trace = writer({ budget: { maxLineBytes: 300, maxBytes: 4_000 } });
    trace.record({ kind: "big", detail: "x".repeat(1_000) });
    expect(readTrace(trace.dir).lines[1]).toMatchObject({ kind: "line_too_long", of: "big" });
    expect(trace.putBlob(Buffer.alloc(10_000), "json")).toMatchObject({ code: "budget_exceeded" });
  });

  it("skips a torn last line, counts bad lines and never rewrites the file", () => {
    const trace = writer();
    trace.record({ kind: "a" });
    trace.record({ kind: "b" });
    const file = path.join(trace.dir, TRACE_FILE);
    appendFileSync(file, "not json\n{\"v\":1,\"seq\":\"x\",\"t\":0,\"kind\":\"bad\"}\n{\"v\":1,\"seq\":4,");
    const before = readFileSync(file, "utf8");
    const back = readTrace(trace.dir);
    expect(back.lines.map((line) => line.kind)).toEqual(["start", "a", "b"]);
    expect(back).toMatchObject({ badLines: 2, tornLastLine: true });
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});
