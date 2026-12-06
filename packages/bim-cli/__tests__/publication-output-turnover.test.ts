/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { exportIfc, readStep } from "@permitzip/bim-ifc";
import {
  asRevision, DEFAULT_SETTINGS, payloadDigest, planCommit, projectModelForAudience, projectPublicationMetadataOf,
  PROJECT_PUBLICATION_FEATURE, withUpgradePolicy, type Command, type ModelState, type PublicationClaim,
} from "@permitzip/bim-kernel";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES, type AgentSession } from "@permitzip/bim-sync";
import { drawings } from "@permitzip/bim-mcp-packs";

const { checkDrawingSetIssue, issueDrawingSetFor, memoryDrawingSetFiles, printDrawingSet } = drawings;
type DrawingSetContext = drawings.DrawingSetContext;
type OpenSession = drawings.OpenSession;

const init: ModelState = { modelId: "synthetic-publication-round", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const features = [PROTOCOL_FEATURES.projectParameters, PROJECT_PUBLICATION_FEATURE, PROTOCOL_FEATURES.elementsCreate];
const now = "2026-12-05T12:00:00.000Z";
const firstCode = "D-VERIFIED-501";
const successorCode = "D-VERIFIED-502";
const hidden = ["RESTRICTED CORRESPONDENCE 451", "CONTRACT-HIDDEN-783", "MASKED-CONTACT-479", "LEGACY-CODE-413", "LEGACY-ADDRESS-219"];
const site = "PUBLIC SITE PARCEL SEVEN";
const source = { documentId: "synthetic-publication", revision: "r1", sha256: "1".repeat(64), locator: { kind: "page" as const, page: 1 } };

async function apply(model: ModelState, run: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["organization", "sheet", "wall"] }, parameters: {}, run });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:synthetic-g09" });
  if (result.kind !== "edits") throw new Error("No authored publication draft.");
  return result.batches.reduce((h: ModelState, command: Command) => {
    const next = withUpgradePolicy((feature) => features.includes(feature), () => planCommit(h, [], {
      baseRevision: h.revision, idempotencyKey: `G09-${h.revision}`, actor: { id: "operator-fixture", kind: "human", name: "Synthetic operator" }, command,
    }, () => now));
    if (!next.ok) throw new Error(next.error.message);
    return next.model;
  }, model);
}

function stage(model: ModelState, number: string, claims: readonly PublicationClaim[]) {
  return apply(model, (ctx) => {
    const request = { claims, draft: { number, name: "Publication code review" } };
    const plan = documents.previewPublicationMetadata(ctx, request);
    documents.stagePublicationMetadata(ctx, request, plan.digest);
  });
}

const session = (model: ModelState): OpenSession => <T>(run: (s: AgentSession) => Promise<T>) => run({
  model: () => model,
  edit: () => { throw new Error("No model writes in the publication witness."); },
} as unknown as AgentSession);

function pdfWords(path: string) {
  const reader = pathToFileURL(resolve("packages/bim-mcp-packs/src/support/cut-sheet/pdf-lines.ts")).href;
  const program = `const fs=await import("node:fs/promises"); const {pdfLines}=await import(${JSON.stringify(reader)}); const out=await pdfLines(new Uint8Array(await fs.readFile(process.argv[1]))); console.log(JSON.stringify(out));`;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", program, path], {
    encoding: "utf8", timeout: 45_000,
  });
  if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
  const pdf = JSON.parse(result.stdout) as { pages: number; lines: readonly { page: number; text: string }[] };
  expect(pdf.pages).toBe(1);
  return pdf.lines.map((l) => l.text).join(" ");
}

it("blocks an unresolved or stale publication code and retains audience-safe outputs across reviewed revisions", async () => {
  const prepared = await apply(init, (ctx) => {
    building.level(ctx, { id: "L1", name: "Fixture ground floor", elevation: units.mm(0) });
    ctx.edit({ type: "set_project_parameters", values: { address: hidden[4]!, project_number: hidden[3]! } });
    building.wall(ctx, { id: "native-wall", level: "L1", from: { x: units.mm(100), y: units.mm(200) },
      to: { x: units.mm(4100), y: units.mm(200) }, height: units.mm(3000), thickness: units.mm(150) });
    documents.sheet(ctx, { id: "ordinary-draft", number: "G-000", name: "Ordinary draft",
      fields: { project_number: "NOT CONFIRMED", issue_purpose: "DRAFT / NOT ISSUED" } });
  });
  const dir = await mkdtemp(join(tmpdir(), "mutiny-publication-turnover-"));
  const at = (name: string) => join(dir, name);
  const freeze = async (label: string, state: ModelState) => {
    const text = JSON.stringify(state, null, 2) + "\n";
    await writeFile(at(`${label}.model.json`), text);
    return JSON.parse(await readFile(at(`${label}.model.json`), "utf8")) as ModelState;
  };
  const files = memoryDrawingSetFiles();
  const ctx: DrawingSetContext = {
    extra: {}, who: { userId: "operator-fixture", runId: "g09-fixture" }, projectId: "synthetic-review", modelId: init.modelId,
    files, title: { projectName: "Synthetic reviewed project", projectNumber: hidden[3]!, firmName: "Synthetic practice" },
    backgrounds: async () => ({ backgrounds: {}, missing: [] }), images: { load: async () => { throw new Error("No images were supplied."); } },
    byName: "Synthetic operator", renderer: "Synthetic review", noteFontsDir: dir,
  };
  const choices = [
    { field: "client_address", state: "confirmed", use: "registry-only", source, value: hidden[0]!, reviewRef: "local-correspondence" },
    { field: "site_location", state: "confirmed", use: "draft-paper", source, value: site, reviewRef: "public-site" },
    { field: "official_contact", state: "masked", source, value: hidden[2]! },
    { field: "contract_id", state: "confirmed", use: "registry-only", source, value: hidden[1]!, reviewRef: "local-contract" },
    { field: "drawing_project_code", state: "unconfirmed", source, aliasOf: "contract_id", value: hidden[1]! },
  ] as const;
  const pending = await freeze("pending", await stage(prepared, "G-510", choices));
  const pendingState = projectPublicationMetadataOf(pending);
  expect(pendingState).toEqual(expect.arrayContaining([
    expect.objectContaining({ field: "client_address", value: hidden[0], use: "registry-only", reviewRef: "local-correspondence" }),
    expect.objectContaining({ field: "site_location", value: site, use: "draft-paper", reviewRef: "public-site" }),
    expect.objectContaining({ field: "drawing_project_code", state: "unconfirmed", aliasOf: "contract_id" }),
  ]));
  expect(JSON.stringify(pendingState)).not.toContain(hidden[2]);
  expect(pendingState.find((c) => c.field === "drawing_project_code")).not.toHaveProperty("value");

  const print = async (model: ModelState, number: string, file: string) => {
    const out = await printDrawingSet(ctx, session(projectModelForAudience(model)), { sheets: [number], title: "Synthetic public drawing review" });
    if (out.status !== "printed") throw new Error(JSON.stringify(out));
    const key = new URL(out.downloadUrl).pathname.slice(1);
    const bytes = await ctx.files.read(key);
    if (!bytes) throw new Error("No saved drawing set PDF.");
    await writeFile(at(file), bytes);
    return { key, digest: payloadDigest(bytes), text: pdfWords(at(file)) };
  };
  const a = await print(pending, "G-510", "pending.pdf");
  expect(a.text).toContain("NOT CONFIRMED");
  expect(a.text).toContain(site);
  expect(await checkDrawingSetIssue(ctx, session(pending), { sheets: ["G-510"] }))
    .toMatchObject({ status: "refused", message: expect.stringMatching(/confirm the drawing project code.*G-510/) });
  expect(await checkDrawingSetIssue(ctx, session(pending), { sheets: ["G-000"] })).toMatchObject({ status: "ready" });
  expect(await issueDrawingSetFor(ctx, session(pending), { name: "Refusal witness only", expectedRevision: pending.revision, sheets: ["G-510"], acceptChangesSincePrint: true }))
    .toMatchObject({ status: "refused", message: expect.stringMatching(/confirm the drawing project code.*G-510/) });

  const code = (value: string, revision: string): PublicationClaim => ({
    field: "drawing_project_code", state: "confirmed", use: "draft-paper", value, reviewRef: `approved-${revision}`,
    source: { ...source, revision, sha256: revision === "r2" ? "2".repeat(64) : "3".repeat(64) },
  });
  const current = await freeze("confirmed", await stage(pending, "G-511", [code(firstCode, "r2")]));
  const b = await print(current, "G-511", "confirmed.pdf");
  expect(b.text).toContain(firstCode);
  expect(b.text).toContain(site);
  expect(b.text).not.toContain("NOT CONFIRMED");
  expect(await checkDrawingSetIssue(ctx, session(current), { sheets: ["G-511"] }))
    .toMatchObject({ status: "ready", revision: current.revision, comparison: { status: "matches_print" } });
  expect(await checkDrawingSetIssue(ctx, session(current), { sheets: ["G-510"] })).toMatchObject({ status: "refused" });

  const successor = await freeze("successor", await stage(current, "G-512", [code(successorCode, "r3")]));
  const c = await print(successor, "G-512", "successor.pdf");
  expect(c.text).toContain(successorCode);
  expect(c.text).not.toContain(firstCode);
  expect(c.text).toContain(site);
  expect(await checkDrawingSetIssue(ctx, session(successor), { sheets: ["G-511"] })).toMatchObject({ status: "refused" });
  expect(await checkDrawingSetIssue(ctx, session(successor), { sheets: ["G-512"] }))
    .toMatchObject({ status: "ready", revision: successor.revision, comparison: { status: "matches_print" } });

  const cleanIfc = (model: ModelState) => exportIfc({ model: projectModelForAudience(model),
    project: { id: "g09-neutral-ifc", name: "Synthetic neutral model" }, fileName: "neutral-review.ifc", timeStamp: now }).text;
  const firstIfc = cleanIfc(current), nextIfc = cleanIfc(successor);
  expect([...readStep(firstIfc).entities.values()].some((e) => e.type === "IFCWALL")).toBe(true);
  // No change in design geometry: publication-only fields must not mutate
  // the actual neutral IFC bytes or insert source documents and identifiers.
  expect(nextIfc).toBe(firstIfc);
  expect(nextIfc).toContain("FILE_NAME('neutral-review.ifc'");
  await writeFile(at("confirmed-neutral.ifc"), firstIfc);
  await writeFile(at("successor-neutral.ifc"), nextIfc);
  for (const secret of hidden) {
    for (const pdf of [a, b, c]) expect(pdf.text).not.toContain(secret);
    expect(nextIfc).not.toContain(secret);
  }
  expect(nextIfc).not.toMatch(/D-VERIFIED-50[12]|PUBLIC SITE PARCEL SEVEN|synthetic-publication|approved-r[23]/);
  expect(payloadDigest((await ctx.files.read(a.key))!)).toBe(a.digest);
  expect(payloadDigest((await ctx.files.read(b.key))!)).toBe(b.digest);
  expect(new Set([a.digest, b.digest, c.digest]).size).toBe(3);
  expect(files.filed.size).toBe(0);
  expect([...files.files.keys()].every((key) => key.includes("/prints/"))).toBe(true);
}, 120_000);
