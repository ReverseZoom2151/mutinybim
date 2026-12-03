/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { asElementId, asRevision, currentSchemaVersion, type DrawingItem } from "@permitzip/bim-kernel";
import { starterModel } from "@permitzip/bim-mcp/local";
import { inspectLocalInstall } from "../src/doctor";
import { modelFileText, parseModelFile } from "../src/model-file";

const bin = path.resolve(__dirname, "../bin/mutiny.mjs");
const invoke = (args: readonly string[], entry = bin) =>
  spawnSync(process.execPath, [entry, ...args], { encoding: "utf8", timeout: 60_000 });

describe("mutiny doctor", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mutiny-doctor-"));
  afterAll(() => {
    for (const file of ["sample.model.json", "bad.model.json", "mutiny.mjs", "doctor-report.mjs", "legacy.model.json", "future.model.json",
      "recovery.model.json", "recovery.model.json.bak", "omitted.model.json", "unknown.model.json"]) rmSync(path.join(dir, file), { force: true });
    rmdirSync(dir);
  });

  test("opens a synthetic model without changing its bytes", () => {
    const model = path.join(dir, "sample.model.json");
    const before = modelFileText(starterModel("sample"));
    writeFileSync(model, before);
    const result = invoke(["doctor", model, "--json"]);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: "ok",
      checks: [
        { id: "node", status: "ok" },
        { id: "cli", status: "ok" },
        { id: "model", status: "ok", message: expect.stringContaining("with 1 element."),
          receipt: { file: { state: "readable" }, backup: { state: "absent" }, autosave: "unavailable" } },
      ],
    });
    expect(readFileSync(model, "utf8")).toBe(before);
  }, 65_000);

  test("explicitly skips an unnamed model and fails a missing or foreign one", () => {
    const skipped = invoke(["doctor", "--json"]);
    expect(skipped.status).toBe(0);
    expect(JSON.parse(skipped.stdout)).toMatchObject({ checks: expect.arrayContaining([{ id: "model", status: "skipped", message: expect.any(String) }]) });
    const absent = invoke(["doctor", path.join(dir, "missing.model.json"), "--json"]);
    expect(absent.status).toBe(1);
    expect(JSON.parse(absent.stdout)).toMatchObject({ status: "failed", checks: expect.arrayContaining([{
      id: "model", status: "failed", message: expect.stringContaining("no model file"),
      receipt: { file: { state: "missing" }, backup: { state: "absent" }, autosave: "unavailable" },
    }]) });
    const file = path.join(dir, "bad.model.json");
    const malformed = "sensitive-model-content";
    writeFileSync(file, malformed);
    const bad = invoke(["doctor", file, "--json"]);
    expect(bad.status).toBe(1);
    expect(JSON.parse(bad.stdout)).toMatchObject({ status: "failed", checks: expect.arrayContaining([{
      id: "model", status: "failed", message: expect.stringContaining("single-model snapshot"),
      receipt: { file: { state: "unreadable" }, backup: { state: "absent" }, autosave: "unavailable" },
    }]) });
    expect(bad.stdout + bad.stderr).not.toContain(malformed);
  }, 185_000);

  test("reports a missing loader even when the CLI cannot start", () => {
    const coldBin = path.join(dir, "mutiny.mjs");
    copyFileSync(bin, coldBin);
    copyFileSync(path.join(path.dirname(bin), "doctor-report.mjs"), path.join(dir, "doctor-report.mjs"));
    const result = invoke(["doctor", "--json"], coldBin);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: "failed",
      checks: [{ id: "node", status: "ok" }, { id: "cli", status: "failed" }, { id: "model", status: "skipped" }],
    });
    expect(result.stderr).toBe("");
  });

  const read = async (file: string): Promise<Uint8Array | null> => {
    try { return readFileSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const inspect = async (file: string) => (await inspectLocalInstall(read, file))[1];

  function detail(schemaVersion?: number): DrawingItem {
    return {
      id: asElementId("draft-detail"), kind: "drawing_item", version: 1, authoredRev: {}, ownerId: asElementId("view"),
      shape: "rect", points: [{ x: 0, y: 0 }, { x: 1000, y: 400 }], ...(schemaVersion !== undefined ? { schemaVersion } : {}),
    };
  }

  test("reads verified legacy settings in memory and distinguishes a known newer record without modifying either file", async () => {
    const starter = starterModel("sample");
    const legacy = path.join(dir, "legacy.model.json");
    const future = path.join(dir, "future.model.json");
    const legacyText = JSON.stringify({ ...starter, settings: JSON.stringify(starter.settings), elements: { ...starter.elements, "draft-detail": detail() } });
    const supported = currentSchemaVersion("drawing_item");
    const futureText = modelFileText({ ...starter, elements: { ...starter.elements, "draft-detail": detail(supported + 1) } });
    writeFileSync(legacy, legacyText);
    writeFileSync(future, futureText);
    expect(await inspect(legacy)).toMatchObject({
      status: "ok",
      receipt: { file: { state: "legacy-readable", legacySettingsDecoded: true, olderRecords: 1 }, autosave: "unavailable" },
    });
    expect(parseModelFile(legacyText, legacy).settings).toEqual(starter.settings);
    expect(await inspect(future)).toMatchObject({
      status: "failed",
      receipt: { file: { state: "unsupported-newer", newerRecords: 1, newerExamples: [{ kind: "drawing_item", stored: supported + 1, supported }] } },
    });
    expect(readFileSync(legacy)).toEqual(Buffer.from(legacyText));
    expect(readFileSync(future)).toEqual(Buffer.from(futureText));
  });

  test("does not promote a backup with a mismatched model ID, a later revision, or an unreadable primary", async () => {
    const file = path.join(dir, "recovery.model.json");
    const backup = `${file}.bak`;
    const issue = starterModel("sample");
    const head = modelFileText({ ...issue, revision: asRevision(2) });
    writeFileSync(file, head);
    for (const [source, reason] of [
      [modelFileText(starterModel("other")), "different-model"],
      [modelFileText({ ...issue, revision: asRevision(4) }), "not-earlier"],
    ] as const) {
      writeFileSync(backup, source);
      expect(await inspect(file)).toMatchObject({ receipt: { backup: { state: "unverified", reason }, autosave: "unavailable" } });
      expect(readFileSync(file)).toEqual(Buffer.from(head));
      expect(readFileSync(backup)).toEqual(Buffer.from(source));
    }
    const unreadable = "not a JSON model";
    const earlier = modelFileText(issue);
    writeFileSync(file, unreadable);
    writeFileSync(backup, earlier);
    expect(await inspect(file)).toMatchObject({
      status: "failed",
      receipt: { file: { state: "unreadable" }, backup: { state: "unverified", reason: "missing-model-identity" }, autosave: "unavailable" },
    });
    expect(readFileSync(file)).toEqual(Buffer.from(unreadable));
    expect(readFileSync(backup)).toEqual(Buffer.from(earlier));
  });

  test("keeps omitted settings and unknown record versions distinct without logging stored data", async () => {
    const starter = starterModel("sample");
    const omitted = path.join(dir, "omitted.model.json");
    const unknown = path.join(dir, "unknown.model.json");
    const omittedText = JSON.stringify({
      ...starter, settings: { ...starter.settings, packs: "not a pack list", requirementsSources: "not a source list", hiddenFutureSetting: true },
    });
    const unknownText = JSON.stringify({ ...starter, elements: { ...starter.elements, "draft-detail": { ...detail(17), kind: "fixture.future-kind" } } });
    writeFileSync(omitted, omittedText);
    writeFileSync(unknown, unknownText);
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(await inspect(omitted)).toMatchObject({ status: "failed", receipt: { file: { state: "read-with-omissions", settingsOmitted: true } } });
    expect(await inspect(unknown)).toMatchObject({ status: "failed", receipt: { file: { state: "not-assessed", uncheckedRecords: 1, newerRecords: 0 } } });
    expect(logged).not.toHaveBeenCalled();
    expect(readFileSync(omitted)).toEqual(Buffer.from(omittedText));
    expect(readFileSync(unknown)).toEqual(Buffer.from(unknownText));
  });
});
