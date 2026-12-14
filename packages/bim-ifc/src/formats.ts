import { typicalOfGroup, type BimElement } from "@permitzip/bim-kernel";
import { ExportTargetError, type ExportTargetInput, registerBuiltinExportTarget, registerBuiltinImportSource, type ExportTargetDef, type ExportTargetOutput, type ImportSourceDef } from "@permitzip/bim-kernel/formats";
import { writeIfc, type IfcExportReport } from "./export";
import { readIfcSource } from "./import";

/**
 * IFC on the kernel's format points (round 11 C11): the first reader on
 * `IMPORT_SOURCE_POINT` and the first writer on `EXPORT_TARGET_POINT`. Full-model files remain byte-identical to `exportIfc`.
 */

const STEP_HEADER = /^\uFEFF?\s*ISO-10303-21\s*;/;

export const IFC_IMPORT_SOURCE: ImportSourceDef = {
  id: "ifc",
  label: "IFC",
  extensions: [".ifc"],
  landsIn: ["proposal", "external_author"],
  detect: (head: string) => STEP_HEADER.test(head) && /FILE_SCHEMA\s*\(\s*\(\s*'IFC/i.test(head),
  read: readIfcSource,
};

export interface IfcTargetOutput extends ExportTargetOutput {
  readonly report: IfcExportReport;
}

/** Resolve before writing. A level can contain unrelated buildings and may
 * supply the placement frame, but never expands the selected product list. */
function selectedRecords({ model, scope }: ExportTargetInput): BimElement[] | undefined {
  if (scope.kind === "model") return undefined;
  if (scope.kind !== "elements" || !scope.ids.length) throw new ExportTargetError("Select one or more slab or run segment ids for IFC. Nothing was written.");
  const records = new Map<string, BimElement>();
  for (const id of scope.ids) {
    const el = model.elements[id];
    if (!el || el.id !== id || (el.kind !== "slab" && el.kind !== "run_segment")) {
      throw new ExportTargetError(`IFC selection needs native slab or run segment ids. Check "${id}". Nothing was written.`);
    }
    if (typicalOfGroup(model.elements, el.groupId)) {
      throw new ExportTargetError(`IFC selection cannot expand repeated group copies for "${id}". Nothing was written.`);
    }
    const levelId = el.kind === "slab" ? el.placement?.levelId : el.levelId;
    const level = levelId ? model.elements[levelId] : undefined;
    if (level?.kind !== "level" || !Number.isFinite(level.elevationMm)) {
      throw new ExportTargetError(`IFC selection needs a valid level for "${id}". Nothing was written.`);
    }
    records.set(level.id, level);
    records.set(id, el);
  }
  return [...records.values()];
}

export const IFC_EXPORT_TARGET: ExportTargetDef<IfcTargetOutput> = {
  id: "ifc",
  label: "IFC",
  extension: ".ifc",
  mediaType: "application/x-step",
  scopes: ["model", "elements"],
  write: (input) => {
    const records = selectedRecords(input);
    const result = writeIfc({
      model: input.model,
      project: input.project,
      timeStamp: input.timeStamp,
      ...(input.fileName !== undefined ? { fileName: input.fileName } : {}),
      ...(input.author !== undefined ? { author: input.author } : {}),
      ...(input.organization !== undefined ? { organization: input.organization } : {}),
    }, records);
    const c = result.report.counts;
    if (records && records.some(el => !Object.hasOwn(result.report.globalIds, el.id))) {
      throw new ExportTargetError("IFC could not write every selected product and storey. Nothing was written.");
    }
    const selected = records ? records.length - c.storeys : 0;
    const coverings = c.elements - selected;
    const summary = records
      ? `${selected} selected product${selected === 1 ? "" : "s"}, ${coverings} additional IFC covering${coverings === 1 ? "" : "s"}, ${c.storeys} storey${c.storeys === 1 ? "" : "s"} and site context`
      : `${c.elements} elements on ${c.storeys} storeys, ${c.spaces} spaces, ${c.zones} zones and ${c.systems} systems`;
    return {
      bytes: result.bytes,
      fileName: input.fileName ?? `${input.project.number ?? input.project.name}.ifc`,
      summary: `${summary}${result.report.warnings.length > 0 ? `; ${result.report.warnings.length} things to look at` : ""}`,
      warnings: result.report.warnings,
      counts: { ...c },
      report: result.report,
    };
  },
};

registerBuiltinImportSource(IFC_IMPORT_SOURCE);
registerBuiltinExportTarget(IFC_EXPORT_TARGET);
