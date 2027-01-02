/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { framePackage } from "../src/fabrication/frame-package";
import { shearPlatePackage } from "../src/fabrication/shear-plate";
import { REQUEST, shearPlateFrame } from "./shear-plate-kit";
import { JOB, steelFrame } from "./steel-frame-kit";

const packages = path.resolve(__dirname, "../.."), fabrication = path.join(packages, "bim-pack-structural/src/fabrication"), copied = path.join(fabrication, "third-party");
const code = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.[jt]sx?$/.test(f) && !f.includes("node_modules")).map((f) => path.join(dir, f));
const importsOf = (file: string): string[] => [...readFileSync(file, "utf8").matchAll(/^\s*(?:import|export)\b[^;()=]*?["']([^"']+)["'];|\bimport\s*\(\s*["']([^"']+)["']/gm)].map((m) => m[1] ?? m[2] ?? "");

// Resolve relative paths from the importer. Other packages have their own copied code
// (for example, Survey's scan fitting) which is unrelated to fabrication.
function reachesFabricationCopy(file: string, specifier: string): boolean {
  if (!specifier.startsWith(".")) return /(?:^|\/)third-party(?:\/|$)/.test(specifier);
  const target = path.resolve(path.dirname(file), specifier);
  return target === copied || target.startsWith(copied + path.sep);
}

describe("the copied files", () => {
  it("checks paths from every package without mistaking an unrelated folder for fabrication", () => {
    const other = path.join(packages, "bim-kernel/src/survey/index.ts");
    expect(reachesFabricationCopy(other, "./third-party/scan-outline")).toBe(false);
    expect(reachesFabricationCopy(other, "../../../bim-pack-structural/src/fabrication/third-party/unit.js")).toBe(true);
    expect(reachesFabricationCopy(other, "@permitzip/bim-pack-structural/src/fabrication/third-party/unit.js")).toBe(true);
    expect(reachesFabricationCopy(path.join(fabrication, "core.js"), "./third-party/unit.js")).toBe(true);
  });

  it("are reached through core.js alone", () => {
    const sources = readdirSync(packages).flatMap((p) => { try { return code(path.join(packages, p, "src")); } catch { return []; } }).filter((f) => !f.startsWith(copied + path.sep));
    expect(sources.length).toBeGreaterThan(1000);
    expect(sources.filter((f) => importsOf(f).some((i) => reachesFabricationCopy(f, i))).map((f) => path.relative(packages, f))).toEqual([path.join("bim-pack-structural", "src", "fabrication", "core.js")]);
    expect(sources.filter((f) => f.startsWith(fabrication + path.sep) && importsOf(f).includes("./core.js")).map((f) => path.basename(f)).sort()).toEqual(["checks.ts", "frame-bill.ts", "frame-checks.ts", "frame-facts.ts", "frame-ifc-facts.ts", "frame-ifc.ts", "frame-link-state.ts", "frame-manifest.ts", "frame-package.ts", "frame-page.ts", "frame-profile.ts", "frame-reports.ts", "frame-sheets.ts", "frame-solids.ts", "frame-state.ts", "section-profile.ts", "shear-plate.ts"]);
  });

  it("import nothing from outside their folder", () => {
    const files = code(copied);
    expect(files).toHaveLength(64);
    for (const f of files) for (const i of importsOf(f)) expect({ f, i, inside: i.startsWith(".") && path.resolve(path.dirname(f), i).startsWith(copied + path.sep) }).toEqual({ f, i, inside: true });
  });

  it("hold no network, page, storage or code-loading call", () => {
    for (const f of code(copied).filter((q) => !q.endsWith("en.js"))) {
      const text = readFileSync(f, "utf8").replace(/\/\*[^]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
      expect({ f, found: text.match(/\b(fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|eval|require|importScripts|process)\s*[(.]|\bnew (Worker|Function|XMLHttpRequest|WebSocket)\b|\bimport\s*\(|import\.meta|\bdocument\./) }).toEqual({ f, found: null });
    }
  });

  it("run without a clock, random numbers or a network", () => {
    const model = shearPlateFrame(), frame = steelFrame(), stop = (what: string) => () => { throw new Error(`used ${what}`); };
    const RealDate = Date, saved = { fetch: globalThis.fetch, random: Math.random };
    const noClock = new Proxy(RealDate, {
      construct: (target, args) => (args.length ? Reflect.construct(target, args) : stop("the clock")()),
      get: (target, key) => (key === "now" ? stop("the clock") : Reflect.get(target, key)),
    });
    try {
      globalThis.Date = noClock;
      globalThis.fetch = stop("the network");
      Math.random = stop("random numbers");
      expect("files" in shearPlatePackage(model, REQUEST, { timeStamp: "2026-12-30T00:00:00Z" })).toBe(true);
      expect("files" in framePackage(frame, JOB, { timeStamp: "2026-12-30T00:00:00Z" })).toBe(true);
    } finally {
      globalThis.Date = RealDate;
      globalThis.fetch = saved.fetch;
      Math.random = saved.random;
    }
  });
});
