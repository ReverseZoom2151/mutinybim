/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { appendFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { redactError } from "../src/redact";
import { RefusedError, refuse } from "../src/refusal";
import { BLOB_DIR, canonicalJson, readTrace, sha384, TRACE_FILE, TraceWriter, type TraceWriterOptions } from "../src/trace";
import { checkTrace } from "../src/trace-check";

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

/** Everything the trace folder holds, as one string. */
function everythingOnDisk(dir: string): string {
  const blobs = readdirSync(path.join(dir, BLOB_DIR)).map((name) => readFileSync(path.join(dir, BLOB_DIR, name), "utf8"));
  return [readFileSync(path.join(dir, TRACE_FILE), "utf8"), ...blobs].join("\n");
}

const SECRETS = {
  typed: "correct-horse-battery",
  card: "4111 1111 1111 1111",
  cloudKey: "AKIAABCDEFGHIJKLMNOP",
  bearer: "Bearer qwertyuiop.asdfghjkl",
  github: "ghp_abcdefghijklmnopqrstuvwxyz0123",
  query: "tok3n-in-the-query",
  fragment: "fragment-s3cret",
};

describe("no sample secret reaches disk, whatever field it is in (#3503)", () => {
  it("redacts text keys, URL queries and secret shapes in every field, nested and in lists", () => {
    const trace = writer();
    const url = `http://127.0.0.1:3933/m/demo?token=${SECRETS.query}#${SECRETS.fragment}`;
    const step = {
      kind: "type", action: "type", typed: SECRETS.typed, value: SECRETS.typed, password: SECRETS.typed, apiKey: SECRETS.cloudKey,
      pageTitle: SECRETS.typed, ariaLabel: SECRETS.typed, url, href: url, detail: `saw ${SECRETS.card} and ${SECRETS.bearer}`,
      note: SECRETS.github, target: { ref: "e12", name: SECRETS.typed, url, items: [{ cookie: SECRETS.typed }, `${SECRETS.cloudKey}`] },
      list: [SECRETS.card, SECRETS.github],
    };
    expect(trace.record(step)).toBeNull();
    trace.record({ kind: "error", ...redactError(new TypeError(`page said ${SECRETS.typed}`)) });
    trace.close("done");
    const disk = everythingOnDisk(trace.dir);
    for (const [what, secret] of Object.entries(SECRETS)) expect([what, disk.includes(secret)]).toEqual([what, false]);
    expect(disk).not.toMatch(/4111|AKIA|ghp_|qwertyuiop/);
    const [, line] = readTrace(trace.dir).lines;
    expect(line).toMatchObject({ kind: "type", action: "type", typed: "<redacted 21 chars>", url: "http://127.0.0.1:3933/m/demo", target: { ref: "e12" } });
  });
});

describe("errors keep their type and our own words only", () => {
  it("never keeps a message that could hold text from the app or page", () => {
    expect(redactError(new TypeError("Cannot read 'hunter2'"))).toEqual({ errorType: "TypeError" });
    const odd = new Error("x");
    odd.name = "page text <b>here</b>";
    expect(redactError(odd)).toEqual({ errorType: "Error" });
    expect(redactError("thrown string with text")).toEqual({ errorType: "string" });
    expect(redactError(new RefusedError(refuse("capture_stale", "the page changed after the look")))).toEqual({ errorType: "RefusedError", code: "capture_stale", detail: "the page changed after the look" });
  });
});

describe("the session start line", () => {
  it("says redaction is on and that kept captures are never redacted", () => {
    const trace = writer({ keepCaptures: false });
    expect(readTrace(trace.dir).lines).toEqual([
      expect.objectContaining({ v: 1, seq: 0, kind: "start", redaction: "on", keepCaptures: false, capturesRedacted: false, budget: expect.objectContaining({ maxEvents: expect.any(Number) }) }),
    ]);
  });
});

describe("the test-only switch that leaves text readable", () => {
  it("works only in a test run against a loopback fixture page, and still drops queries and secret shapes", () => {
    const trace = writer({ fixtureText: { pageUrl: "http://127.0.0.1:3933/fixture.html" } });
    trace.record({ kind: "look", label: "Save", url: `http://127.0.0.1:3933/fixture.html?token=${SECRETS.query}`, detail: SECRETS.github, suppressed: false });
    trace.record({ kind: "type", typed: SECRETS.typed, suppressed: true });
    const [start, look, suppressed] = readTrace(trace.dir).lines;
    expect(start).toMatchObject({ kind: "start", redaction: "off_for_fixture" });
    expect(look).toMatchObject({ label: "Save", url: "http://127.0.0.1:3933/fixture.html", detail: "<secret>" });
    expect(suppressed).toEqual({ v: 1, seq: 2, t: expect.any(Number), kind: "suppressed" });
  });

  it("is refused for any page off loopback, any other scheme, and outside a test run", () => {
    for (const pageUrl of ["https://example.com/fixture.html", "file:///C:/fixture.html", "http://u:p@127.0.0.1:3933/", "not a url"]) {
      expect(TraceWriter.open({ keepCaptures: false, fixtureText: { pageUrl } })).toMatchObject({ ok: false });
    }
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(TraceWriter.open({ keepCaptures: false, fixtureText: { pageUrl: "http://127.0.0.1:3933/fixture.html" } })).toMatchObject({ ok: false, code: "bad_policy" });
    } finally {
      process.env.NODE_ENV = was;
    }
  });
});

describe("accessibility trees stored once by digest", () => {
  it("stores the same tree once even when its keys come in another order", () => {
    const trace = writer();
    const first = trace.putTree({ nodes: [{ role: "button", nodeId: "1" }], complete: true });
    const again = trace.putTree({ complete: true, nodes: [{ nodeId: "1", role: "button" }] });
    const changed = trace.putTree({ complete: true, nodes: [{ nodeId: "2", role: "button" }] });
    if ("ok" in first || "ok" in again || "ok" in changed) throw new Error("not stored");
    expect(again).toEqual(first);
    expect(changed.sha384).not.toBe(first.sha384);
    expect(first.sha384).toBe(sha384(canonicalJson({ complete: true, nodes: [{ nodeId: "1", role: "button" }] })));
    expect(readdirSync(path.join(trace.dir, BLOB_DIR))).toHaveLength(2);
  });
});

describe("reading a trace back through its digests", () => {
  function sampleTrace(): { trace: TraceWriter; tree: string; shot: string } {
    const trace = writer();
    const tree = trace.putTree({ nodes: [] });
    const shot = trace.putBlob(Buffer.from("png bytes"), "png");
    if ("ok" in tree || "ok" in shot) throw new Error("not stored");
    trace.record({ kind: "look", treeSha384: tree.sha384, sha384: [shot.sha384], policyDigest: sha384("policy") });
    trace.record({ kind: "look", treeSha384: tree.sha384, sha384: [shot.sha384] });
    trace.close("done");
    return { trace, tree: tree.sha384, shot: shot.sha384 };
  }

  it("checks every stored file a line names", () => {
    const { trace } = sampleTrace();
    expect(checkTrace(trace.dir)).toMatchObject({ ok: true, digests: 3, verified: 2, digestOnly: 1, badDigests: 0, strayFiles: 0, badLines: 0, tornLastLine: false });
  });

  it("refuses the whole trace when one stored file changed, and leaves it as it was", () => {
    const { trace, shot } = sampleTrace();
    const file = path.join(trace.dir, BLOB_DIR, `${shot}.png`);
    writeFileSync(file, "changed");
    expect(checkTrace(trace.dir)).toMatchObject({ ok: false, code: "digest_mismatch" });
    expect(readFileSync(file, "utf8")).toBe("changed");
  });

  it("counts values that are not digests and files no line names", () => {
    const { trace } = sampleTrace();
    appendFileSync(path.join(trace.dir, TRACE_FILE), `${JSON.stringify({ v: 1, seq: 9, t: 0, kind: "look", treeSha384: "../../etc/passwd", sha384: [12] })}\n`);
    writeFileSync(path.join(trace.dir, BLOB_DIR, `${sha384("loose")}.json`), "loose");
    writeFileSync(path.join(trace.dir, BLOB_DIR, "notes.txt"), "x");
    expect(checkTrace(trace.dir)).toMatchObject({ ok: true, badDigests: 2, strayFiles: 2 });
  });

  it("refuses a trace larger than a session may write before reading it, and a missing one", () => {
    const { trace } = sampleTrace();
    expect(checkTrace(trace.dir, { maxBytes: 100 })).toMatchObject({ ok: false, code: "budget_exceeded" });
    rmSync(path.join(trace.dir, TRACE_FILE));
    expect(checkTrace(trace.dir)).toMatchObject({ ok: false, code: "blob_missing" });
  });

  it("skips a torn last line and still checks the rest", () => {
    const { trace } = sampleTrace();
    appendFileSync(path.join(trace.dir, TRACE_FILE), "{\"v\":1,\"seq\":4,");
    expect(checkTrace(trace.dir)).toMatchObject({ ok: true, verified: 2, tornLastLine: true, badLines: 0 });
  });
});
