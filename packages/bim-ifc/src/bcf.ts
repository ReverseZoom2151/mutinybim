// SPDX-License-Identifier: Apache-2.0
import { strToU8, zipSync } from "fflate";
import { canonicalJson, payloadDigest, type ModelState } from "@permitzip/bim-kernel";
import type { ExportTargetDef, ExportTargetOutput } from "@permitzip/bim-kernel/formats";
import { exportIfc, type IfcExportOptions, type IfcExportResult } from "./export";
import { projectNamespace, uuidV5 } from "./guid";
import { readStep, rootedEntities } from "./read";

/**
 * One coordination finding as a BCF 2.1 topic tied to the exact IFC it was
 * reviewed against. The IFC is not trusted by name: the IFC writer is run on
 * the saved model with the issue's recipe and every byte must match. The
 * viewpoint is a camera already saved on an orthographic 3D view (read by the
 * script kit's `documents.exportBcf`, which queues this writer as the `bcf`
 * export target beside the `ifc` file it pairs with). Nothing is captured,
 * guessed or published here.
 */

export const MAX_REVIEW_IFC_BYTES = 16 * 1024 * 1024;
export const MAX_BCF_COMPONENTS = 20;
const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const XML_ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const escape = (text: string) => text
  .replace(/[^\u0009\u000A\u000D -퟿-�\u{10000}-\u{10FFFF}]/gu, "�")
  .replace(/[&<>"']/g, (char) => XML_ESCAPES[char] ?? char);

export class ReviewBcfRefusal extends Error {}

type Triple = readonly [number, number, number];

/** A BCF orthogonal camera in the paired IFC's own axes: metres, x east, y north, z up. */
export interface BcfOrthogonalCamera {
  readonly viewId: string;
  readonly point: Triple;
  readonly direction: Triple;
  readonly up: Triple;
  readonly viewToWorldScale: number;
}

/** The parts of one coordination finding a BCF topic carries. */
export interface BcfFinding {
  readonly id: string;
  readonly rule: string;
  readonly ruleVersion?: string;
  readonly message: string;
  readonly elementIds: readonly string[];
  readonly linked?: readonly unknown[];
}

export interface PairedIfc {
  readonly ifcSha256: string;
  readonly snapshotSha256: string;
  readonly projectGuid: string;
  readonly companionName: string;
  readonly timeStamp: string;
  readonly globalIdOf: (elementId: string) => string | undefined;
}

const IFC_NAME = /^[^\\/:\u0000-\u001F]{1,250}\.ifc$/iu;

function pairReplayed(options: IfcExportOptions, replay: IfcExportResult, issued: Uint8Array, companionName: string): PairedIfc {
  if (replay.bytes.length !== issued.length || !replay.bytes.every((byte, i) => byte === issued[i])) {
    throw new ReviewBcfRefusal("The IFC isn't the one this model writes with that time and project name. Check the model revision, --time and --name it was exported with.");
  }
  const roots = rootedEntities(readStep(new TextDecoder().decode(issued)));
  const counts = new Map<string, number>();
  for (const root of roots) counts.set(root.globalId, (counts.get(root.globalId) ?? 0) + 1);
  const projects = roots.filter((root) => root.type === "IFCPROJECT");
  if (projects.length !== 1 || counts.get(projects[0]!.globalId) !== 1) throw new ReviewBcfRefusal("The issued IFC must hold one IfcProject.");
  const globalIds = replay.report.globalIds;
  return {
    ifcSha256: payloadDigest(issued),
    snapshotSha256: payloadDigest(strToU8(canonicalJson(options.model))),
    projectGuid: projects[0]!.globalId,
    companionName,
    timeStamp: options.timeStamp,
    // Only an element the writer mapped whose GlobalId occurs exactly once in the actual file.
    globalIdOf: (id) => {
      const globalId = Object.hasOwn(globalIds, id) ? globalIds[id] : undefined;
      return globalId && counts.get(globalId) === 1 ? globalId : undefined;
    },
  };
}

/** Run the IFC writer again with the issue's recipe and refuse anything that is not the same file, byte for byte. */
export function pairIssuedIfc(options: IfcExportOptions, issued: Uint8Array, companionName: string): PairedIfc {
  if (!IFC_NAME.test(companionName)) throw new ReviewBcfRefusal("Name the issued .ifc file without a folder.");
  if (issued.length > MAX_REVIEW_IFC_BYTES) throw new ReviewBcfRefusal("The issued IFC is larger than 16 MiB.");
  return pairReplayed(options, exportIfc(options), issued, companionName);
}

/** The findings a one-file BCF can point to: none in a linked model, 1 to 20 elements, each one object in the paired IFC. */
export function bcfReady(finding: BcfFinding, paired?: PairedIfc): boolean {
  if (finding.linked?.length) return false;
  const ids = new Set(finding.elementIds);
  if (ids.size === 0 || ids.size > MAX_BCF_COMPONENTS) return false;
  return !paired || [...ids].every((id) => paired.globalIdOf(id) !== undefined);
}

export interface ReviewBcf {
  readonly bytes: Uint8Array;
  readonly topicId: string;
  readonly viewpointId: string;
  readonly componentGlobalIds: readonly string[];
  readonly camera: BcfOrthogonalCamera | null;
}

const point = (name: string, [x, y, z]: Triple) => `<${name}><X>${x}</X><Y>${y}</Y><Z>${z}</Z></${name}>`;

/** One BCF 2.1 ZIP: one topic, the finding's IFC components, and the saved camera when one is given. */
export function reviewBcf(model: ModelState, paired: PairedIfc, finding: BcfFinding, camera: BcfOrthogonalCamera | null): ReviewBcf {
  if (finding.linked?.length) throw new ReviewBcfRefusal("That finding involves a linked model, which a one-file review can't point to.");
  const ids = [...new Set(finding.elementIds)].sort();
  if (ids.length === 0 || ids.length > MAX_BCF_COMPONENTS) throw new ReviewBcfRefusal("Choose a finding with 1 to 20 elements of this model.");
  const components = ids.map((id) => {
    const globalId = paired.globalIdOf(id);
    if (!globalId) throw new ReviewBcfRefusal(`${id} has no single matching object in the issued IFC.`);
    return { id, globalId };
  });
  const topicId = uuidV5(projectNamespace(model.modelId), canonicalJson(["finding", finding.rule, finding.ruleVersion ?? "1", finding.id]));
  const viewpointId = uuidV5(topicId, canonicalJson(camera ? ["orthogonal-camera", camera] : ["selection"]));
  const description = [
    finding.message,
    `Finding ${finding.id} (rule ${finding.rule}).`,
    `MutinyBIM model ${model.modelId}, revision ${model.revision}.`,
    `Saved model digest ${paired.snapshotSha256}. Issued IFC digest ${paired.ifcSha256}.`,
    camera ? `Camera from the saved orthographic 3D view ${camera.viewId}, in the IFC's axes. No clipping or picture.` : "Selection only. No camera, clipping or picture.",
  ].join("\n");
  const markup = `${XML}
<Markup>
  <Header><File IfcProject="${paired.projectGuid}" isExternal="true"><Filename>${escape(paired.companionName)}</Filename><Date>${escape(paired.timeStamp)}</Date></File></Header>
  <Topic Guid="${topicId}" TopicType="Issue">
    <Title>${escape(finding.message)}</Title>
    <CreationDate>${escape(paired.timeStamp)}</CreationDate><CreationAuthor>MutinyBIM</CreationAuthor>
    <Description>${escape(description)}</Description>
  </Topic>
  <Viewpoints Guid="${viewpointId}"><Viewpoint>viewpoint.bcfv</Viewpoint></Viewpoints>
</Markup>`;
  const selection = components.map(({ id, globalId }) =>
    `<Component IfcGuid="${globalId}"><OriginatingSystem>MutinyBIM</OriginatingSystem><AuthoringToolId>${escape(id)}</AuthoringToolId></Component>`).join("");
  const orthogonal = camera ? `
<OrthogonalCamera>
  ${point("CameraViewPoint", camera.point)}
  ${point("CameraDirection", camera.direction)}
  ${point("CameraUpVector", camera.up)}
  <ViewToWorldScale>${camera.viewToWorldScale}</ViewToWorldScale>
</OrthogonalCamera>` : "";
  const viewpoint = `${XML}
<VisualizationInfo Guid="${viewpointId}"><Components>
  <Selection>${selection}</Selection><Visibility DefaultVisibility="true"/>
</Components>${orthogonal}</VisualizationInfo>`;
  const bytes = zipSync({
    "bcf.version": strToU8(`${XML}\n<Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>`),
    [topicId]: { "markup.bcf": strToU8(markup), "viewpoint.bcfv": strToU8(viewpoint) },
  }, { level: 0, mtime: new Date(1980, 0, 1) });
  return { bytes, topicId, viewpointId, componentGlobalIds: components.map((c) => c.globalId), camera };
}

/** What a script's `documents.exportBcf` puts on its `bcf` export request. */
export interface BcfExportRequest {
  readonly finding: BcfFinding;
  readonly camera: BcfOrthogonalCamera | null;
  /** The `ifc` file queued in the same run: its name is in the IFC header, so it is part of the recipe. */
  readonly ifcFileName: string;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const triple = (value: unknown): value is Triple => Array.isArray(value) && value.length === 3 && value.every(finite);

function bcfRequestOf(options: Readonly<Record<string, unknown>> | undefined): BcfExportRequest {
  const bcf = options?.bcf as Partial<BcfExportRequest> | undefined;
  const finding = bcf?.finding;
  const camera = bcf?.camera;
  if (!bcf || typeof bcf.ifcFileName !== "string" || !IFC_NAME.test(bcf.ifcFileName)
    || !finding || typeof finding.id !== "string" || typeof finding.rule !== "string" || typeof finding.message !== "string"
    || !Array.isArray(finding.elementIds) || !finding.elementIds.every((id) => typeof id === "string")
    || (camera !== null && (typeof camera !== "object" || camera === undefined || typeof camera.viewId !== "string"
      || !triple(camera.point) || !triple(camera.direction) || !triple(camera.up) || !finite(camera.viewToWorldScale) || !(camera.viewToWorldScale > 0)))) {
    throw new ReviewBcfRefusal("A BCF export needs the finding, the saved camera (or none) and the paired IFC's file name. Queue it with documents.exportBcf.");
  }
  return { finding, camera: camera ?? null, ifcFileName: bcf.ifcFileName };
}

export interface BcfTargetOutput extends ExportTargetOutput {
  readonly review: ReviewBcf;
  readonly ifcSha256: string;
}

/**
 * The `bcf` export target. It runs the IFC writer with the same model,
 * project, time and file name as the `ifc` file exported beside it, so the
 * topic's GlobalIds and digest are that file's, then writes the BCF.
 */
export const BCF_EXPORT_TARGET: ExportTargetDef<BcfTargetOutput> = {
  id: "bcf",
  label: "BCF 2.1",
  extension: ".bcfzip",
  mediaType: "application/zip",
  scopes: ["model"],
  write: (input) => {
    const request = bcfRequestOf(input.options);
    const options: IfcExportOptions = { model: input.model, project: input.project, timeStamp: input.timeStamp, fileName: request.ifcFileName };
    const issued = input.options?.bcfIssuedIfc;
    if (!(issued instanceof Uint8Array)) throw new ReviewBcfRefusal("A BCF export needs the exact companion IFC from the same export run. Queue the pair with documents.exportBcf.");
    const paired = pairIssuedIfc(options, issued, request.ifcFileName);
    const review = reviewBcf(input.model, paired, request.finding, request.camera);
    const objects = review.componentGlobalIds.length;
    return {
      bytes: review.bytes,
      fileName: input.fileName ?? request.ifcFileName.replace(/\.ifc$/i, ".bcfzip"),
      summary: `One BCF 2.1 topic for ${request.finding.rule} with ${objects} IFC object${objects === 1 ? "" : "s"}${request.camera ? `, seen from the saved view ${request.camera.viewId}` : ", selection only"}, on ${request.ifcFileName} (${paired.ifcSha256}). Send it with that IFC.`,
      warnings: [],
      counts: { topics: 1, components: objects },
      review,
      ifcSha256: paired.ifcSha256,
    };
  },
};
