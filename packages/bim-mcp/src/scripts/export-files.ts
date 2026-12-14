import { createHash } from "node:crypto";
import { asElementId, canonicalJson, payloadDigest, projectModelForAudience, type ModelState } from "@permitzip/bim-kernel";
import {
  exportTo,
  type ExportedArtifact,
  type ExportScope,
} from "@permitzip/bim-kernel/formats";
import { savedOrthogonalCamera, type ScriptExportRequest } from "@permitzip/bim-script";
import type { ScriptExportedFile } from "../host";

export interface ExportArtifactToPersist {
  readonly request: ScriptExportRequest;
  readonly artifact: ExportedArtifact;
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mime: string;
  readonly sha256: string;
  readonly revision: number;
}

export interface PersistedExportLocation {
  readonly downloadUrl?: string;
  readonly filePath?: string;
}

export interface ExportScriptRequestsOptions {
  /** Called for each exported file so the host can save it and return a download URL or file path. */
  readonly persist?: (artifact: ExportArtifactToPersist) => Promise<PersistedExportLocation | void>;
  /** Project metadata passed to `EXPORT_TARGET_POINT` writers. */
  readonly project?: { readonly id: string; readonly name: string; readonly number?: string };
  /** ISO 8601 timestamp passed to deterministic export writers (defaults to current time). */
  readonly timeStamp?: string;
}

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "model/gltf-binary": ".glb",
  "model/obj": ".obj",
  "model/stl": ".stl",
  "application/x-step": ".ifc",
  "model/ifc": ".ifc",
  "image/vnd.dwg": ".dwg",
  "image/vnd.dxf": ".dxf",
};

function sanitizeFileName(raw: string, fallbackStem: string, mime: string): string {
  const ext = MIME_EXTENSIONS[mime] ?? "";
  const source = typeof raw === "string" ? raw : "";
  const cleaned = source
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._ -]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/^[.-]+/, "")
    .slice(0, 100);
  const base = cleaned || fallbackStem;
  if (ext && !base.toLowerCase().endsWith(ext)) return `${base}${ext}`;
  return base;
}

function defaultFileStem(model: ModelState, req: ScriptExportRequest): string {
  const modelPart = (typeof model.modelId === "string" && model.modelId ? model.modelId : "model").replace(/[^A-Za-z0-9._-]/g, "-");
  if (req.scope.kind === "elements") {
    if (req.scope.ids.length === 1) {
      const id = req.scope.ids[0]!;
      const el = model.elements[id];
      if (el && el.kind === "part" && el.mark.trim()) return el.mark.trim();
      if (el && el.kind === "part_type" && el.definition.typeName.trim()) return el.definition.typeName.trim();
      return id;
    }
    return `${modelPart}-${req.scope.ids.length}-elements`;
  }
  if (req.scope.kind === "level") {
    const lv = model.elements[req.scope.levelId];
    const name = lv && lv.kind === "level" ? lv.name : req.scope.levelId;
    return `${modelPart}-${name}`;
  }
  if (req.scope.kind === "view") {
    const v = model.elements[req.scope.viewId];
    const name = v && v.kind === "view" ? v.name : req.scope.viewId;
    return `${modelPart}-${name}`;
  }
  if (req.scope.kind === "sheet") {
    const s = model.elements[req.scope.sheetId];
    const name = s && s.kind === "sheet" ? s.number : req.scope.sheetId;
    return `${modelPart}-${name}`;
  }
  return modelPart;
}

function toKernelScope(scope: ScriptExportRequest["scope"]): ExportScope {
  if (scope.kind === "model") return { kind: "model" };
  if (scope.kind === "level") return { kind: "level", levelId: asElementId(scope.levelId) };
  if (scope.kind === "view") return { kind: "view", viewId: asElementId(scope.viewId) };
  if (scope.kind === "sheet") return { kind: "sheet", sheetId: asElementId(scope.sheetId) };
  return { kind: "elements", ids: scope.ids.map((id) => asElementId(id)) };
}

async function ensureTargetLoaded(target: string): Promise<void> {
  // bim-ifc registers both the IFC writer and the BCF writer that pairs with it.
  if (target === "ifc" || target.endsWith(".ifc") || target === "bcf") {
    try {
      // Optional built-in IFC target registration when @permitzip/bim-ifc is installed.
      const modName = "@permitzip/bim-ifc";
      await import(modName);
    } catch {
      // Non-fatal: exportTo will report a clear unknown-target error if IFC is unavailable.
    }
  }
  if (target === "dwg" || target === "dxf" || target.endsWith(".dwg") || target.endsWith(".dxf")) {
    try {
      // Built-in DWG/DXF target registration when @permitzip/bim-cad is installed.
      const modName = "@permitzip/bim-cad";
      await import(modName);
    } catch {
      // Non-fatal: exportTo will report a clear unknown-target error if CAD export is unavailable.
    }
  }
}

/**
 * Default host-side exporter for `bim_run_script` (`ctx.export` / `documents.exportModel`).
 * Runs each queued export through `EXPORT_TARGET_POINT` (`glb`, `obj`, `stl`, `ifc`,
 * or any registered add-on export target), hashes the output, and invokes `opts.persist`
 * when supplied so the host can return a download link or local file path.
 *
 * Every request is built before any is persisted, so a request the target refuses
 * (an unknown target, a scope it can't write) stops the batch with no file written,
 * and the refusal's "Nothing was written" stays true (#800).
 */
export async function exportScriptRequests(
  model: ModelState,
  requests: readonly ScriptExportRequest[],
  opts: ExportScriptRequestsOptions = {},
): Promise<readonly ScriptExportedFile[]> {
  if (requests.length === 0) return [];
  const timeStamp = opts.timeStamp ?? new Date().toISOString();
  const project = opts.project ?? { id: model.modelId || "model", name: model.modelId || "Building Model" };
  const out: ScriptExportedFile[] = [];
  // Exported files leave the model's audience: export the outside-reader projection (no private notes).
  const shared = projectModelForAudience(model);
  const write = async (req: ScriptExportRequest, bcfIssuedIfc?: Uint8Array): Promise<ExportedArtifact> => {
    await ensureTargetLoaded(req.target);
    return exportTo(req.target, {
      model: shared,
      project,
      timeStamp,
      scope: toKernelScope(req.scope),
      ...(req.fileName !== undefined ? { fileName: req.fileName } : {}),
      options: {
        ...(req.detail !== undefined ? { detail: req.detail } : {}),
        ...(req.centerAtOrigin !== undefined ? { centerAtOrigin: req.centerAtOrigin } : {}),
        ...(req.unit !== undefined ? { unit: req.unit } : {}),
        ...(req.upAxis !== undefined ? { upAxis: req.upAxis } : {}),
        ...(req.version !== undefined ? { version: req.version } : {}),
        ...(req.mode !== undefined ? { mode: req.mode } : {}),
        ...(req.bcf !== undefined ? { bcf: req.bcf, bcfIssuedIfc } : {}),
      },
    });
  };
  // Resolve and validate both writers before persisting either file. Use the actual IFC bytes,
  // not a digest inferred from a file name or supplied by the script.
  const receipts = new Map<ScriptExportRequest, object>();
  const paired = new Map<ScriptExportRequest, ExportedArtifact>();
  for (const req of requests) {
    if (req.target !== "bcf") continue;
    const companions = req.bcf && requests.filter((candidate) =>
      candidate.target === "ifc" && candidate.fileName === req.bcf?.ifcFileName && candidate.scope.kind === "model");
    if (!companions || companions.length !== 1) {
      throw new Error("A BCF export needs exactly one matching model IFC in the same run. Queue the pair with documents.exportBcf.");
    }
    const companion = companions[0]!;
    if (!req.fileName || !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,92}\.bcfzip$/.test(req.fileName)
      || !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,92}\.ifc$/.test(req.bcf!.ifcFileName)) {
      throw new Error("Use plain .ifc and .bcfzip names for a BCF pair. Queue it with documents.exportBcf.");
    }
    for (const file of [req, companion]) {
      if (requests.some((other) => other !== file && other.fileName &&
        sanitizeFileName(other.fileName, "", other.target === "ifc" ? "application/x-step" : "").toLowerCase() === file.fileName!.toLowerCase())) {
        throw new Error("Use a different file name for each export in a run containing a BCF pair.");
      }
    }
    const camera = req.bcf!.camera;
    if (camera && canonicalJson(savedOrthogonalCamera(shared, camera.viewId)) !== canonicalJson(camera)) {
      throw new Error("The BCF camera changed before the final saved revision. Queue the export after editing the view.");
    }
    const ifc = paired.get(companion) ?? await write(companion);
    paired.set(companion, ifc);
    paired.set(req, await write(req, ifc.bytes));
    receipts.set(req, {
      modelId: shared.modelId, revision: shared.revision, project, timeStamp,
      fileName: companion.fileName, ifcDigest: payloadDigest(ifc.bytes),
      snapshotDigest: payloadDigest(new TextEncoder().encode(canonicalJson(shared))),
      findingId: req.bcf!.finding.id,
    });
  }
  const built: { readonly req: ScriptExportRequest; readonly artifact: ExportedArtifact }[] = [];
  for (const req of requests) {
    const artifact = paired.get(req) ?? await write(req);
    built.push({ req, artifact });
  }
  for (const { req, artifact } of built) {
    const bytes = artifact.bytes;
    const mime = artifact.row.mediaType;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const fallbackStem = defaultFileStem(model, req);
    const fileName = sanitizeFileName(req.fileName ?? artifact.row.fileName ?? fallbackStem, fallbackStem, mime);
    const persisted = opts.persist
      ? await opts.persist({
          request: req,
          artifact,
          bytes,
          fileName,
          mime,
          sha256,
          revision: model.revision,
        })
      : undefined;
    const downloadUrl = persisted && typeof persisted === "object" ? persisted.downloadUrl : undefined;
    const filePath = persisted && typeof persisted === "object" ? persisted.filePath : undefined;
    out.push({
      label: req.label,
      target: req.target,
      fileName,
      mime,
      sizeBytes: bytes.byteLength,
      sha256,
      revision: model.revision,
      scope: req.scope,
      ...(downloadUrl ? { downloadUrl } : {}),
      ...(filePath ? { filePath } : {}),
      metadata: {
        summary: artifact.row.summary,
        ...(receipts.has(req) ? { bcf_receipt: receipts.get(req) } : {}),
        counts: artifact.row.counts,
        ...(artifact.row.meshManifest ? { mesh_manifest: artifact.row.meshManifest } : {}),
        ...(artifact.row.warnings.length > 0 ? { warnings: artifact.row.warnings } : {}),
      },
    });
  }
  return out;
}
