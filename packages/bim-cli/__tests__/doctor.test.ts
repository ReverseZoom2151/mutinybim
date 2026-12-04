/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { starterModel } from "@permitzip/bim-mcp/local";
import { modelFileText } from "../src/model-file";

const bin = path.resolve(__dirname, "../bin/mutiny.mjs");
const invoke = (args: readonly string[], entry = bin) =>
  spawnSync(process.execPath, [entry, ...args], { encoding: "utf8", timeout: 60_000 });

describe("mutiny doctor", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mutiny-doctor-"));
  afterAll(() => {
    for (const file of ["sample.model.json", "bad.model.json", "mutiny.mjs", "doctor-report.mjs"]) rmSync(path.join(dir, file), { force: true });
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
        { id: "model", status: "ok", message: expect.stringContaining("with 1 element.") },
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
    expect(JSON.parse(absent.stdout)).toMatchObject({ status: "failed", checks: expect.arrayContaining([{ id: "model", status: "failed", message: expect.stringContaining("no model file") }]) });
    const file = path.join(dir, "bad.model.json");
    const malformed = "sensitive-model-content";
    writeFileSync(file, malformed);
    const bad = invoke(["doctor", file, "--json"]);
    expect(bad.status).toBe(1);
    expect(JSON.parse(bad.stdout)).toMatchObject({ status: "failed", checks: expect.arrayContaining([{ id: "model", status: "failed", message: expect.stringContaining("single-model snapshot") }]) });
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
});
