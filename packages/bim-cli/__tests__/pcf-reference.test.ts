/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { runMutiny, type MutinyIo } from "../src/cli";

test("pins, reopens and exports exact reference bytes without following declared paths or writing a model", async () => {
  const original = Buffer.from("ISOGEN-FILES ../../unread.fls\r\nUNITS-CO-ORDS MM\r\nUNITS-BORE MM\r\nPIPELINE-REFERENCE R1\r\nPIPE\r\n    END-POINT -12 30 55 27\r\n    END-POINT 225 30 55 27\r\n");
  const files = new Map<string, Uint8Array>([["input.pcf", original]]);
  const reads: string[] = [], out: string[] = [], err: string[] = [];
  const io: MutinyIo = {
    repoRoot: ".",
    async readFile(path) { reads.push(path); if (!files.has(path)) throw new Error("Missing file " + path); return files.get(path)!; },
    async readFileIfExists(path) { return files.get(path) ?? null; },
    async writeFile() { throw new Error("Unexpected model/file write"); },
    async writeNewFile(path, bytes) { if (files.has(path)) throw new Error("The file already exists."); files.set(path, bytes); },
    stdout: (data) => out.push(data), stderr: (data) => err.push(data),
  };
  const run = (action: string, ...args: string[]) => runMutiny(["source", "pcf", action, ...args], io);
  const basis = ["input.pcf", "--key", "Test", "--revision", "A"];
  expect(await run("inspect", ...basis)).toBe(0);
  const reviewed = JSON.parse(out.at(-1)!);
  expect(files.size).toBe(1);
  expect(await run("pin", ...basis, "--accept", "wrong", "--out", "pin.json")).toBe(1);
  expect(err.at(-1)).toContain("changed");
  expect(await run("pin", ...basis, "--accept", reviewed.id, "--out", "pin.json")).toBe(0);
  expect(await run("lines", "pin.json", "--out", "input.pcf")).toBe(1);
  expect(err.at(-1)).toContain("exists");
  expect(await run("lines", "pin.json", "--out", "reference.obj")).toBe(0);
  expect(new TextDecoder().decode(files.get("reference.obj"))).toContain("v -12 30 55\nv 225 30 55\nl 1 2");
  expect(JSON.parse(out.at(-1)!)).toMatchObject({ status: "reference-only", lines: 1, frame: "unregistered-source" });
  const pin = JSON.parse(new TextDecoder().decode(files.get("pin.json")));
  expect(Buffer.from(pin.original, "base64")).toEqual(original);
  files.set("changed.json", Buffer.from(JSON.stringify({ ...pin, receipt: { ...pin.receipt, frame: "promoted" } })));
  expect(await run("lines", "changed.json", "--out", "stale.obj")).toBe(1);
  expect(files.has("stale.obj")).toBe(false);
  expect(files.get("input.pcf")).toEqual(original);
  expect(new Set(reads)).toEqual(new Set(["input.pcf", "pin.json", "changed.json"]));
});
