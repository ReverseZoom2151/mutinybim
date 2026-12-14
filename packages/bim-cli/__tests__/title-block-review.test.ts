/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { asElementId, asRevision, DEFAULT_SETTINGS, buildSheetSceneFor, payloadDigest, reviewedDraftTitleFields, type ReviewedTitleProfile,
  type ModelState, type Sheet, type TitleBlockDefinition } from "@permitzip/bim-kernel";
import { PDFDocument } from "pdf-lib";

const profile: ReviewedTitleProfile = {
  status: "reviewed", source: { id: "synthetic-basis", digest: payloadDigest(new TextEncoder().encode("Reviewed synthetic metadata")) },
  projectName: "Synthetic title review",
  projectNumber: { kind: "project_number", value: "P-SYN-125" },
  contractNumber: { kind: "contract_number", value: "AG-SYN-462" },
  disciplines: [
    { discipline: "general", signatures: [{ field: "engineer_name", expectation: "not_applicable", reason: "Synthetic administrative cover only." }] },
    { discipline: "mechanical", signatures: [{ field: "engineer_name", expectation: "required" }, { field: "seal_statement", expectation: "required" }] },
  ],
};

it("binds two distinct typed numbers in native draft title blocks without authoring names or changing revised sheets", () => {
  const fonts = { family: "Test", weight: 400, file: "synthetic.ttf", capHeight: 0.7 };
  const definition: TitleBlockDefinition = {
    schema: 1, paperName: "Test paper", paperMm: { x: 900, y: 600 }, marginsMm: { left: 10, top: 10, right: 10, bottom: 10 },
    stripWidthMm: 110, colors: { ink: "#111111", label: "#444444", accent: "#226699" },
    fonts: { display: fonts, displayBold: fonts, body: fonts }, lines: { borderMm: 0.6, dividerMm: 0.4, ruleMm: 0.2 },
    slots: [{ kind: "sheet_data", heightMm: 30 }, { kind: "sheet_id", heightMm: 50, titleCapMm: 4, numberCapMm: 10 }],
  };
  const sheet: Sheet = { id: asElementId("cover"), version: 1, authoredRev: {}, kind: "sheet", number: "G-025",
    title: "Synthetic cover", viewIds: [], props: { titleBlock: "arch_d_mutinybim", discipline: "general", fields: { checked_by: "Pre-existing check" } } };
  const model: ModelState = { modelId: "mock", revision: asRevision(1), settings: DEFAULT_SETTINGS, connections: [], elements: { cover: sheet } };
  const patch = reviewedDraftTitleFields(sheet, profile);
  expect(patch).toEqual({ project_name: "Synthetic title review", project_number: "P-SYN-125", contract_number: "AG-SYN-462" });
  expect(sheet.props?.fields).toEqual({ checked_by: "Pre-existing check" });
  for (const useLibrary of [false, true]) {
    const row = useLibrary ? { titleBlockRow: { id: "test-row", revision: 1, name: "Synthetic", definition } } : {};
    const updated = { ...sheet, props: { ...sheet.props, ...row, fields: { ...sheet.props?.fields, ...patch } } };
    const scene = buildSheetSceneFor({ ...model, elements: { cover: updated } }, "cover", { projectName: "Fallback" });
    const text = scene.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
    expect(text).toEqual(expect.arrayContaining(["PROJECT NO.", "P-SYN-125", "CONTRACT NO.", "AG-SYN-462"]));
    expect(text).not.toContain("Digital signature");
  }
  expect(() => reviewedDraftTitleFields({ ...sheet, props: { ...sheet.props, discipline: "electrical" } }, profile)).toThrow(/reviewed discipline/);
  expect(() => reviewedDraftTitleFields({ ...sheet, props: { ...sheet.props, revisions: [{ number: "1", date: "2026-01-01", description: "Synthetic issue" }] } }, profile)).toThrow(/revision record/);
});

it("checks actual selected PDF cells for swapped IDs, a blank exception and unfilled required signatures without rewriting received/stamped PDFs", async () => {
  const root = await mkdtemp(join(tmpdir(), "mutiny-received-title-"));
  const at = (name: string) => join(root, name);
  const fields = ["project_name", "project_number", "contract_number", "engineer_name", "seal_statement"] as const;
  const regions = fields.map((field, i) => ({ field, region: { left: 0.58, top: 0.15 + i * 0.13, right: 0.99, bottom: 0.23 + i * 0.13 } }));
  async function plot(values: readonly string[]) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 300]);
    values.forEach((value, i) => {
      page.drawText(fields[i]!, { x: 200, y: 300 * (1 - 0.2 - i * 0.13), size: 9 });
      if (value) page.drawText(value, { x: 360, y: 300 * (1 - 0.2 - i * 0.13), size: 9 });
    });
    return doc.save();
  }
  async function check(id: string, original: Uint8Array, discipline: string, origin: string, selected = regions, expected = payloadDigest(original)) {
    const pdf = at(`${id}.pdf`), req = at(`${id}.json`);
    await writeFile(pdf, original);
    await writeFile(req, JSON.stringify({ profile, discipline, pdf: { id, origin, digest: expected, page: 1 }, regions: selected }));
    const result = spawnSync(process.execPath, [resolve("packages/bim-cli/bin/mutiny.mjs"),
      "title-block-review", pdf, "--expect", req, "--json"], { encoding: "utf8", timeout: 20_000 });
    expect(result.error).toBeUndefined();
    expect(new Uint8Array(await readFile(pdf))).toEqual(original);
    return { exit: result.status, report: result.stdout.trim() ? JSON.parse(result.stdout) : null, stderr: result.stderr };
  }
  const ordinary = await plot([profile.projectName, profile.projectNumber.value, profile.contractNumber.value, "", ""]);
  const administrative = await check("received", ordinary, "general", "received_pdf");
  expect(administrative).toMatchObject({ exit: 0, report: { status: "matches_reviewed_fields", original: { digest: payloadDigest(ordinary), origin: "received_pdf" },
    signatureEvidence: "text_only_not_verified", fields: [{ field: "project_name", status: "match" }, { field: "project_number", status: "match" },
      { field: "contract_number", status: "match" }, { field: "engineer_name", status: "exception_blank" }] } });
  const unobserved = await check("unobserved", ordinary, "general", "received_pdf", regions.slice(0, 3));
  expect(unobserved).toMatchObject({ exit: 1, report: { status: "needs_review", fields: expect.arrayContaining([{ field: "engineer_name", status: "unobserved" }]) } });
  const swapped = await plot([profile.projectName, profile.contractNumber.value, profile.projectNumber.value, "UNASSIGNED", ""]);
  const mismatch = await check("stamped", swapped, "mechanical", "stamped_pdf");
  expect(mismatch).toMatchObject({ exit: 1, report: { status: "needs_review", original: { origin: "stamped_pdf" }, fields: expect.arrayContaining([
    { field: "project_number", status: "mismatch" }, { field: "contract_number", status: "mismatch" },
    { field: "engineer_name", status: "required_blank" }, { field: "seal_statement", status: "required_blank" },
  ]) } });
  const printed = await plot([profile.projectName, profile.projectNumber.value, profile.contractNumber.value, "Synthetic initials", "Review text"]);
  expect(await check("read-only", printed, "mechanical", "stamped_pdf")).toMatchObject({ exit: 0, report: { signatureEvidence: "text_only_not_verified",
    fields: expect.arrayContaining([{ field: "engineer_name", status: "required_text_present" }]) } });
  const stale = await check("stale", printed, "mechanical", "stamped_pdf", regions, payloadDigest(ordinary));
  expect(stale).toMatchObject({ exit: 1, report: null, stderr: expect.stringMatching(/original PDF bytes no longer match/) });
  expect((await readdir(root)).length).toBe(10); // No command creates or replaces a PDF or a receipt file.
}, 90_000);

it("keeps a declared verifier omission on a French stamped sheet with exactly its revision, original PDF, metadata source and selected cells", async () => {
  const root = await mkdtemp(join(tmpdir(), "mutiny-title-scope-"));
  const at = (name: string) => join(root, name);
  const fields = ["project_name", "project_number", "contract_number", "checked_by", "sheet_revision"] as const;
  const regions = fields.map((field, i) => ({ field, region: { left: 0.58, top: 0.15 + i * 0.13, right: 0.99, bottom: 0.23 + i * 0.13 } }));
  const hash = (bytes: Uint8Array, alg: "sha384" | "sha512") => `${alg}:${createHash(alg).update(bytes).digest("hex")}`;
  const reviewed: ReviewedTitleProfile = {
    ...profile, projectName: "École des arts — bâtiment témoin", source: { id: "current-review-basis", digest: hash(new TextEncoder().encode("Révision C — dossier de contrôle"), "sha512") },
    disciplines: [{ discipline: "mechanical", signatures: [{ field: "checked_by", expectation: "required" }] }],
  };
  const expectedRevision = { sheetId: "M-205", text: "Rév. C", sourceDigest: reviewed.source.digest };
  async function plot(revision: string, swap = false) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 300]);
    const values = [reviewed.projectName, reviewed.projectNumber.value, reviewed.contractNumber.value, "", revision];
    const labels = ["Projet", "N° de projet", "N° du contrat", "Vérifié par", "Révision"];
    if (swap) [values[1], values[2]] = [values[2]!, values[1]!];
    page.drawText("EXEMPLAIRE TÉMOIN — VISA", { x: 15, y: 272, size: 12 });
    values.forEach((value, i) => {
      page.drawText(labels[i]!, { x: 200, y: 300 * (1 - 0.2 - i * 0.13), size: 9 });
      if (value) page.drawText(value, { x: 360, y: 300 * (1 - 0.2 - i * 0.13), size: 9 });
    });
    return doc.save();
  }
  const current = await plot("Rév. C"), old = await plot("Rév. B");
  async function check(name: string, original: Uint8Array, overrides: Record<string, unknown> = {}, alg: "sha384" | "sha512" = "sha384") {
    const pdf = at(`${name}.pdf`), req = at(`${name}.json`);
    await writeFile(pdf, original);
    await writeFile(req, JSON.stringify({ profile: reviewed, discipline: "mechanical", pdf: { id: "received-title", origin: "stamped_pdf", digest: hash(original, alg), page: 1 },
      regions, revision: expectedRevision, ...overrides }));
    const run = spawnSync(process.execPath, [resolve("packages/bim-cli/bin/mutiny.mjs"), "title-block-review", pdf, "--expect", req, "--json"], { encoding: "utf8", timeout: 20_000 });
    expect(run.error).toBeUndefined();
    expect(new Uint8Array(await readFile(pdf))).toEqual(original);
    if (!run.stdout.trim().startsWith("{")) throw new Error(run.stderr || run.stdout || "Missing title-block receipt.");
    return { exit: run.status, report: JSON.parse(run.stdout) };
  }
  const preview = await check("blank", current);
  expect(preview).toMatchObject({ exit: 1, report: { status: "needs_review", revision: { sheetId: "M-205", standing: "match" },
    fields: expect.arrayContaining([{ field: "checked_by", status: "required_blank" }]), signatureEvidence: "text_only_not_verified" } });
  expect(preview.report.scopeDigest).toMatch(/^sha512:[a-f0-9]{128}$/);
  expect(preview.report.digest).toMatch(/^sha512:[a-f0-9]{128}$/);
  const verifierOmission = { scopeDigest: preview.report.scopeDigest, decisionRef: "review-42", reason: "Vérificateur omis pour cette feuille uniquement." };
  const accepted = await check("omission", current, { verifierOmission });
  expect(accepted).toMatchObject({ exit: 0, report: { status: "matches_reviewed_fields", verifierOmission: { decisionRef: "review-42", standing: "applied" },
    fields: expect.arrayContaining([{ field: "checked_by", status: "exception_blank", reason: verifierOmission.reason }]), signatureEvidence: "text_only_not_verified" } });
  expect(await check("swapped", await plot("Rév. C", true), { verifierOmission })).toMatchObject({ exit: 1,
    report: { revision: { standing: "match" }, verifierOmission: { standing: "stale" }, fields: expect.arrayContaining([
      { field: "project_number", status: "mismatch" }, { field: "contract_number", status: "mismatch" },
    ]) } });
  const stale = await check("older-stamped", old, { verifierOmission }, "sha512");
  expect(stale).toMatchObject({ exit: 1, report: { revision: { standing: "mismatch" }, verifierOmission: { standing: "stale" } } });
  const unrelatedMetadata = { ...reviewed, source: { ...reviewed.source, digest: hash(new TextEncoder().encode("Replacement basis"), "sha512") } };
  expect(await check("replacement-basis", current, { verifierOmission, profile: unrelatedMetadata })).toMatchObject({ exit: 1, report: { revision: { standing: "source_changed" }, verifierOmission: { standing: "stale" } } });
  expect(await check("missing-cell", current, { verifierOmission, regions: regions.filter((value) => value.field !== "checked_by") })).toMatchObject({ exit: 1,
    report: { verifierOmission: { standing: "stale" }, fields: expect.arrayContaining([{ field: "checked_by", status: "unobserved" }]) } });
  const moved = regions.map((item) => item.field === "checked_by" ? { ...item, region: { ...item.region, left: 0.60 } } : item);
  expect(await check("moved-cell", current, { verifierOmission, regions: moved })).toMatchObject({ exit: 1,
    report: { verifierOmission: { standing: "stale" }, fields: expect.arrayContaining([{ field: "checked_by", status: "required_blank" }]) } });
}, 120_000);
