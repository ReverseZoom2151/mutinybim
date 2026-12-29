/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
// SPDX-License-Identifier: Apache-2.0
//
// bim-computer-use is layer 6, beside bim-agent (#3449). It imports no MutinyBIM package in slice 1, adds no MCP
// tool, is private, and nothing below it (the kernel, bim-mcp, the kit, bim-agent) imports it.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { NO_INPUT_DOMAINS, NO_MCP_TOOL, packageSources, runRule } from "../testing/source-rules";

const ROOT = path.resolve(__dirname, "../../..");
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']|\b(?:import|require)\(\s*["']([^"']+)["']\s*\)/g;
const ALLOWED = new Set(["ws", "zod"]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

const importsOf = (file: string) => [...readFileSync(file, "utf8").matchAll(IMPORT_RE)].map((m) => m[1] ?? m[2] ?? "");
const own = () => sourceFiles(path.join(ROOT, "packages/bim-computer-use/src"));

describe("bim-computer-use layer guard", () => {
  it("imports only node built-ins, ws and zod", () => {
    expect(own().length).toBeGreaterThan(8);
    const offenders = own().flatMap((file) => importsOf(file)
      .filter((spec) => !spec.startsWith(".") && !spec.startsWith("node:") && !ALLOWED.has(spec))
      .map((spec) => `${path.relative(ROOT, file)} imports ${spec}`));
    expect(offenders).toEqual([]);
  });

  it("registers no MCP tool and never types, clicks or reads cookies (each rule self-tests first, #3514)", () => {
    const sources = packageSources();
    expect(runRule(NO_MCP_TOOL, sources)).toEqual({ problems: [], findings: [] });
    expect(runRule(NO_INPUT_DOMAINS, sources)).toEqual({ problems: [], findings: [] });
  });

  it("is imported by nothing below or beside it", () => {
    const lower = ["packages/bim-kernel/src", "packages/bim-mcp/src", "packages/bim-mcp-packs/src", "packages/bim-script/src", "packages/bim-agent/src", "packages/bim-ai/src", "packages/bim-sync/src", "services/bim-authority/src"]
      .map((dir) => path.join(ROOT, dir));
    const offenders = lower.flatMap((dir) => sourceFiles(dir)).flatMap((file) => importsOf(file)
      .filter((spec) => /^@permitzip\/bim-computer-use(\/|$)/.test(spec) || /(^|\/)bim-computer-use\/src(\/|$)/.test(spec))
      .map((spec) => `${path.relative(ROOT, file)} imports ${spec}`));
    expect(offenders).toEqual([]);
  });

  it("is private, Apache-2.0, with ws and zod as peers only", () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "packages/bim-computer-use/package.json"), "utf8")) as { private?: boolean; license?: string; dependencies?: object; peerDependencies?: Record<string, string> };
    expect(pkg.private).toBe(true);
    expect(pkg.license).toBe("Apache-2.0");
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(Object.keys(pkg.peerDependencies ?? {}).sort()).toEqual(["ws", "zod"]);
  });
});
