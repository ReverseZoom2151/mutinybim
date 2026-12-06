import { createHash } from "node:crypto";
import {
  buildSheetSceneFor, canonicalJson, CONTENT_DIGEST_RE, elementsOfKind, modelSetupOf, parseDigest, resolveModelSetup, scheduleV2Paper, sheetViewportOverhangs,
  sheetViewports, takeoffWithContributors, type ModelState, type SheetScene,
} from "@permitzip/bim-kernel";
import { installedFirstPartyPacks, withPackSet } from "@permitzip/bim-kernel/packs";
import { modelPrintOptions, renderSheetPdf, renderSheetPdfWith } from "@permitzip/bim-sheets";
import { artifactZip, staticWorkbook } from "./workbook";

export class QuantityPackageError extends Error {}

const digest = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const asJson = (data: unknown) => new TextEncoder().encode(canonicalJson(data) + "\n");

/**
 * An estimating handoff, not issuance. The normal sheet and schedule paths
 * read one saved model. The printed rows define workbook scope; the native
 * takeoff engine supplies exact values before display rounding.
 */
export interface QuantityPackageOptions {
  readonly sheet: string;
  readonly viewId: string;
  readonly revision: number;
  readonly snapshotSha256?: string;
}

function prepareQuantityScope(model: ModelState, options: QuantityPackageOptions) {
  if (model.revision !== options.revision) {
    throw new QuantityPackageError(`The saved model is revision ${model.revision}, not requested revision ${options.revision}.`);
  }
  const snapshotSha256 = digest(canonicalJson(model));
  if (options.snapshotSha256 !== undefined && snapshotSha256 !== options.snapshotSha256) {
    throw new QuantityPackageError("The saved model contents do not match the requested snapshot hash.");
  }
  const sheets = elementsOfKind(model.elements, "sheet").filter((sheet) => !sheet.deleted);
  const match = sheets.find((sheet) => sheet.id === options.sheet);
  const numbered = match ? [match] : sheets.filter((sheet) => sheet.number === options.sheet);
  const sheet = numbered[0];
  if (!sheet || numbered.length !== 1) throw new QuantityPackageError("Name exactly one saved sheet by id or unique number.");
  const placed = sheetViewports(model, sheet).filter(({ view }) => view.id === options.viewId);
  const selected = placed[0];
  if (!selected || placed.length !== 1 || selected.view.viewType !== "schedule") {
    throw new QuantityPackageError("Name a schedule view placed exactly once on the selected sheet.");
  }
  const { view, viewport } = selected;
  const def = view.props?.scheduleV2;
  if (view.props?.schedule || view.props?.formSchedule || def?.presentation.kind !== "list" ||
      def.source.kind !== "classes" || def.source.scope?.links ||
      !def.columns.some((column) => column.kind === "field" && column.path.startsWith("qto.") && column.total)) {
    throw new QuantityPackageError("The selected view must be a native class list takeoff with a totalled quantity column and no linked models.");
  }
  const paper = scheduleV2Paper(model, def);
  if (paper.kind !== "list") throw new QuantityPackageError("The selected schedule is not a printable list.");
  const table = paper.table.evaluated;
  const members = new Set(table.elementIds.flatMap((ids, i) => (table.rowStyles?.[i] ?? "item") === "item" ? ids : []));
  const printedKeys = new Set(table.columnKeys?.filter((key): key is string => key !== null && key.startsWith("qto.")));
  if (members.size === 0) throw new QuantityPackageError("No measured rows are printable in that schedule.");
  if (sheetViewportOverhangs(model, sheet.id).some((item) => item.viewportId === viewport.id)) {
    throw new QuantityPackageError("The takeoff schedule runs off the drawing area. Fit it on the sheet before exporting.");
  }
  const counted = new Set<string>();
  const excluded = new Set<string>();
  const omittedMeasures = new Set<string>();
  const lines = takeoffWithContributors(model.elements).flatMap((line) => {
    const contributors = line.contributors.filter(({ elementId }) => {
      if (members.has(elementId)) return true;
      excluded.add(elementId);
      return false;
    });
    if (contributors.length === 0) return [];
    if (!printedKeys.has(line.measure.key)) {
      omittedMeasures.add(line.measure.key);
      return [];
    }
    contributors.forEach(({ elementId }) => counted.add(elementId));
    const value = contributors.reduce((sum, item) => sum + item.value, 0);
    return [{
      label: line.group.label, group: line.group.key, size: line.sizeGroup ?? "", stageId: line.stageId ?? "", typeId: line.typeId ?? "",
      measure: line.measure.key, kind: line.measure.kind, unit: line.measure.unit, basis: line.measure.from, value, contributors,
    }];
  });
  if (counted.size === 0) throw new QuantityPackageError("The selected schedule rows are not backed by native takeoff measurements.");
  const identity = { modelId: model.modelId, revision: model.revision, snapshotSha256 };
  const scope = {
    sheetId: sheet.id, sheetNumber: sheet.number, viewId: view.id, viewportId: viewport.id,
    measuredElementIds: [...counted].sort(), scheduledButUnmeasuredIds: [...members].filter((id) => !counted.has(id)).sort(),
    measuredElementsOutsideSchedule: excluded.size,
    measuresNotPrinted: [...omittedMeasures].sort(),
    referenceMeasurementsExcluded: elementsOfKind(model.elements, "drawing_underlay")
      .reduce((n, item) => n + (item.referenceMeasurements?.length ?? 0), 0),
    excludes: ["Non-model reference measurements", "Procurement-only entries and pricing", "Native measurements outside the selected schedule"],
    drawingScope: "Whole selected sheet, including any other placed views. Workbook scope is not a drawing visibility filter.",
  };
  return { identity, scope, lines, table, sheet, view };
}

function withQuantitySetup<T>(model: ModelState, use: () => T): T {
  const resolved = resolveModelSetup(modelSetupOf(model), installedFirstPartyPacks());
  if (resolved.missing.length || resolved.firmProblems.length) {
    throw new QuantityPackageError("The saved model needs add-ons or setup this CLI cannot load. Export from a host that can open the same setup.");
  }
  return withPackSet(resolved.set, use);
}

export async function makeQuantityPackage(model: ModelState, options: QuantityPackageOptions) {
  const { identity, scope, lines, table, scene, sheet, view, print } = withQuantitySetup(model, () => {
    const native = prepareQuantityScope(model, options);
    const scene = buildSheetSceneFor(model, native.sheet.id, { projectName: model.modelId, projectNumber: "", firmName: "" });
    if (scene.images?.length) throw new QuantityPackageError("The sheet needs host-supplied image bytes. Print on that host instead of exporting an incomplete drawing.");
    return { ...native, scene, print: modelPrintOptions(model) };
  });
  const { bytes: pdf } = await renderSheetPdf(scene, {
    title: `${sheet.number} ${sheet.title}`, modelRevision: model.revision, snapshotSha256: identity.snapshotSha256, renderer: "mutiny quantity package",
  }, undefined, null, print);
  const workbook = staticWorkbook([
    { name: "Snapshot", cells: [
      ["Model", identity.modelId], ["Revision", identity.revision], ["Snapshot SHA-256", identity.snapshotSha256],
      ["Sheet", scope.sheetNumber], ["Schedule view", scope.viewId], ["Measured elements", scope.measuredElementIds.length],
      ["Measured elements outside schedule", scope.measuredElementsOutsideSchedule],
      ["Reference measurements excluded", scope.referenceMeasurementsExcluded],
      ["Drawing scope", scope.drawingScope], ...scope.excludes.map((note) => ["Excluded", note]),
    ] },
    { name: "As printed", cells: [table.headings, ...table.rows] },
    { name: "Native quantities", cells: [
      ["Line", "Group", "Group key", "Size", "Stage", "Type", "Measure", "Kind", "Unit", "Value", "Measured from"],
      ...lines.map((line, i) => [i + 1, line.label, line.group, line.size, line.stageId, line.typeId, line.measure, line.kind, line.unit, line.value, line.basis]),
    ] },
    { name: "Contributors", cells: [
      ["Line", "Model element ID", "Unit", "Value"],
      ...lines.flatMap((line, i) => line.contributors.map(({ elementId, value }) => [i + 1, elementId, line.unit, value])),
    ] },
  ]);
  const report = asJson({
    schema: "mutiny.quantity-package-report/1", identity, scope, lines,
    printedSchedule: { heading: table.title, cells: [table.headings, ...table.rows] },
  });
  const outputs = { "quantities.xlsx": workbook, "drawing.pdf": pdf, "report.json": report };
  const receipt = {
    schema: "mutiny.quantity-package-receipt/1", identity,
    scope: { sheet: sheet.number, view: view.id, measuredElements: scope.measuredElementIds.length },
    outputs: Object.entries(outputs).map(([name, bytes]) => ({ name, length: bytes.byteLength, sha256: digest(bytes) })),
  };
  return { bytes: artifactZip({ ...outputs, "receipt.json": asJson(receipt) }), receipt };
}

const QUANTITIES: ReadonlyMap<string, readonly [label: string, unit: string]> = new Map([
  ["qto.length", ["Length", "m"]], ["qto.area", ["Plan area", "m2"]], ["qto.area_gross", ["Gross face area", "m2"]],
  ["qto.area_net", ["Net face area", "m2"]], ["qto.area_surface", ["Surface area", "m2"]], ["qto.volume", ["Volume", "m3"]],
  ["qto.count", ["Count", "ea"]], ["qto.mass", ["Mass", "kg"]],
]);
const strong = (value: string | Uint8Array) => `sha512:${createHash("sha512").update(value).digest("hex")}`;

/** Prepare only native, allowlisted measurements. No authored drawing or table strings are serialized. */
export async function makeEstimatorQuantityHandoff(model: ModelState, options: QuantityPackageOptions) {
  const { identity, scope, lines } = withQuantitySetup(model, () => prepareQuantityScope(model, options));
  if (lines.length > 32 || lines.reduce((n, row) => n + row.contributors.length, 0) > 5000) {
    throw new QuantityPackageError("Choose a smaller scope for one estimator handoff (32 lines and 5,000 contributors at most).");
  }
  const projection = {
    schema: "mutiny.estimator-quantity-report/1", revision: identity.revision, snapshotSha256: identity.snapshotSha256,
    exclusions: { referenceMeasurements: scope.referenceMeasurementsExcluded, measuredOutsideSchedule: scope.measuredElementsOutsideSchedule,
      scheduledButUnmeasured: scope.scheduledButUnmeasuredIds.length },
    lines: lines.map((row, i) => {
      const measure = QUANTITIES.get(row.measure);
      if (!measure || measure[1] !== row.unit || !Number.isFinite(row.value) || row.contributors.some(({ value }) => !Number.isFinite(value))) {
        throw new QuantityPackageError("The estimator handoff only accepts supported native measurement fields and their expected units.");
      }
      const group = strong(canonicalJson({ snapshot: identity.snapshotSha256, group: row.group, size: row.size, stage: row.stageId, type: row.typeId }));
      return { line: i + 1, measure: measure[0], unit: measure[1], value: row.value, group,
        contributors: row.contributors.map(({ elementId, value }) => ({ elementRef: strong(canonicalJson({ snapshot: identity.snapshotSha256, elementId })), value })) };
    }),
  };
  const data = projection.lines.map(({ line, measure, unit, value }) => [line, measure, unit, value] as const);
  const text = (value: string, x: number, y: number, size = 3, bold = false): SheetScene["primitives"][number] =>
    ({ kind: "text", at: { x, y }, text: value, size, anchor: "start", bold });
  const columns = ["Line", "Native measure", "Unit", "Value"];
  const x = [15, 41, 101, 135];
  const primitives = [text("Quantity-only estimator handoff", 15, 19, 5, true), text(`Saved revision ${identity.revision}. Not an issued drawing.`, 15, 27),
    ...columns.map((name, i) => text(name, x[i]!, 38, 3, true)),
    ...data.flatMap((row, i) => row.map((value, j) => text(String(value), x[j]!, 46 + i * 6.7))),
  ];
  const pdf = (await renderSheetPdfWith({ paper: { x: 210, y: 297 }, revision: identity.revision, primitives,
    tags: [], dimensions: [], details: [], schedule: [] }, { title: "Quantity-only estimator handoff", modelRevision: identity.revision,
    snapshotSha256: identity.snapshotSha256, renderer: "mutiny estimator quantity handoff" }, null)).bytes;
  const xlsx = staticWorkbook([
    { name: "Quantities", cells: [columns, ...data] },
    { name: "Contributors", cells: [["Line", "Native element reference", "Unit", "Value"], ...projection.lines.flatMap((row) =>
      row.contributors.map(({ elementRef, value }) => [row.line, elementRef, row.unit, value]))] },
  ]);
  const files = { "quantities.pdf": pdf, "quantities.xlsx": xlsx, "report.json": asJson(projection) };
  const receipt = { schema: "mutiny.estimator-quantity-receipt/1", revision: identity.revision, snapshotSha256: identity.snapshotSha256,
    projection: "native_quantities_only", lines: data.length,
    scopeDigest: strong(canonicalJson({ sheetId: scope.sheetId, viewId: scope.viewId, viewportId: scope.viewportId, snapshot: identity.snapshotSha256 })),
    outputs: Object.entries(files).map(([name, bytes]) => ({ name, length: bytes.byteLength, digest: strong(bytes) })) };
  const bytes = artifactZip({ ...files, "receipt.json": asJson(receipt) });
  return { bytes, receipt, digest: strong(bytes) };
}

/** Reproduce an authorized package from its saved revision. Never decompress externally supplied bytes. */
export async function verifyEstimatorQuantityHandoff(model: ModelState, options: QuantityPackageOptions, received: Uint8Array, retained: string) {
  const parsed = parseDigest(retained);
  if (!parsed || !CONTENT_DIGEST_RE.test(retained)) throw new QuantityPackageError("Supply the exact retained package digest.");
  if (!received.byteLength || received.byteLength > 16 * 1024 * 1024) throw new QuantityPackageError("Choose an estimator package under 16 MiB.");
  const receivedHex = createHash(parsed.alg).update(received).digest("hex");
  if (receivedHex !== parsed.hex) throw new QuantityPackageError("These estimator files do not match the retained package digest.");
  const expected = await makeEstimatorQuantityHandoff(model, options);
  if (createHash(parsed.alg).update(expected.bytes).digest("hex") !== receivedHex) {
    throw new QuantityPackageError("The estimator files cannot be reproduced from the exact selected saved scope.");
  }
  return { digest: retained, receipt: expected.receipt };
}
