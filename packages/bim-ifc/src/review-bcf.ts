import { zipSync } from "fflate";
import { canonicalJson, payloadDigest } from "@permitzip/bim-kernel";
import { to, type Quantity } from "@permitzip/bim-units";
import { exportIfc, type IfcExportOptions } from "./export";
import { projectNamespace, uuidV5 } from "./guid";
import { readStep, rootedEntities } from "./read";

export const MAX_REVIEW_IFC_BYTES = 16 * 1024 * 1024;
const MAX_COMPONENTS = 20;
const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const XML_VALUE: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const escape = (text: string) => text.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "\uFFFD")
  .replace(/[&<>"']/g, (char) => XML_VALUE[char] ?? char);

/** One existing native finding, not a second issue database. */
export interface ReviewFinding {
  readonly id: string;
  readonly rule: string;
  readonly ruleVersion?: string;
  readonly message: string;
  readonly elementIds: readonly string[];
  readonly linked?: readonly unknown[];
}

type Triple = readonly [number, number, number];

/** A captured camera already expressed in the exact companion IFC's world axes, not viewer-local axes. */
export interface ReviewOrthogonalCamera {
  readonly ifcDigest: string;
  readonly point: readonly [Quantity<"length">, Quantity<"length">, Quantity<"length">];
  readonly direction: Triple;
  readonly up: Triple;
  readonly viewToWorldScale: Quantity<"length">;
}

function unitDirection([x, y, z]: Triple): Triple {
  const size = Math.hypot(x, y, z);
  if (!Number.isFinite(size) || size === 0) throw new Error("The BCF camera needs finite, non-zero direction and up vectors.");
  return [x / size, y / size, z / size];
}

function checkedCamera(camera: ReviewOrthogonalCamera, digest: string) {
  if (camera.ifcDigest !== digest) throw new Error("The camera was not captured for this exact companion IFC.");
  const point: Triple = [to(camera.point[0], "m"), to(camera.point[1], "m"), to(camera.point[2], "m")];
  const scale = to(camera.viewToWorldScale, "m");
  if (point.some((value) => !Number.isFinite(value)) || !Number.isFinite(scale) || scale <= 0)
    throw new Error("The BCF camera needs a finite position and a positive view-to-world scale.");
  const direction = unitDirection(camera.direction);
  const up = unitDirection(camera.up);
  const alignment = direction[0] * up[0] + direction[1] * up[1] + direction[2] * up[2];
  if (Math.abs(alignment) > 1e-8) throw new Error("Use a captured BCF camera with perpendicular direction and up vectors.");
  return { point, direction, up, scale };
}

function cameraPointXml(name: string, [x, y, z]: Triple): string {
  return `<${name}><X>${x}</X><Y>${y}</Y><Z>${z}</Z></${name}>`;
}

/**
 * Replay the native writer against the original snapshot and compare every byte
 * with the supplied IFC. Neither artifact is written by this read. The caller
 * is responsible for using a saved snapshot, not an unsaved editor preview.
 */
export function pairReviewIfc(input: IfcExportOptions, suppliedIfc: Uint8Array, companionName: string) {
  if (!/^[^\\/:\u0000-\u001F]{1,250}\.ifc$/iu.test(companionName)) throw new Error("Name the companion .ifc file without a directory.");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(input.timeStamp) || !Number.isFinite(Date.parse(input.timeStamp))) throw new Error("Give the original IFC export's UTC timestamp.");
  if (suppliedIfc.length > MAX_REVIEW_IFC_BYTES) throw new Error("The paired IFC is larger than 16 MiB.");
  const replay = exportIfc(input);
  if (replay.bytes.length !== suppliedIfc.length || !replay.bytes.every((byte, i) => byte === suppliedIfc[i])) {
    throw new Error("The IFC doesn't match this snapshot and export recipe byte for byte. Check its revision, writer, project, date, and export options.");
  }
  // Count matches from the actual IFC, not a predicted namespace or a model ID.
  const roots = rootedEntities(readStep(new TextDecoder().decode(suppliedIfc)));
  const rootCounts = new Map<string, number>();
  for (const root of roots) rootCounts.set(root.globalId, (rootCounts.get(root.globalId) ?? 0) + 1);
  const projects = roots.filter((root) => root.type === "IFCPROJECT");
  if (projects.length !== 1 || !projects[0] || rootCounts.get(projects[0].globalId) !== 1) throw new Error("The paired IFC must contain one unique IfcProject.");
  const projectGuid = projects[0].globalId;
  const digest = payloadDigest(suppliedIfc);
  const snapshotDigest = payloadDigest(new TextEncoder().encode(canonicalJson(input.model)));

  function components(finding: ReviewFinding): readonly { readonly id: string; readonly globalId: string }[] {
    if (finding.linked?.length) throw new Error("That finding includes linked objects, which this one-file review cannot identify.");
    const ids = [...new Set(finding.elementIds)].sort();
    if (!ids.length || ids.length > MAX_COMPONENTS) throw new Error("Choose a finding with 1 to 20 native IFC components.");
    return ids.map((id) => {
      const globalId = Object.hasOwn(replay.report.globalIds, id) ? replay.report.globalIds[id] : undefined;
      if (!globalId || rootCounts.get(globalId) !== 1) throw new Error("A finding target does not have one matching object in the paired IFC.");
      return { id, globalId };
    });
  }

  function reviewZip(finding: ReviewFinding, camera?: ReturnType<typeof checkedCamera>) {
    const selected = components(finding);
    const topicId = uuidV5(projectNamespace(input.project.id), canonicalJson(["lint", input.model.modelId, finding.rule, finding.ruleVersion ?? "1", finding.id]));
    const viewId = uuidV5(topicId, camera ? canonicalJson(["orthogonal-camera", camera]) : "component-selection");
    const description = [
      finding.message,
      `Finding ${finding.id} (rule ${finding.rule}).`,
      `MutinyBIM model ${input.model.modelId}, revision ${input.model.revision}.`,
      `Saved snapshot digest ${snapshotDigest}. Paired IFC digest ${digest}.`,
      `IFC GlobalIds: ${selected.map((item) => item.globalId).join(", ")}.`,
      camera ? "Includes a captured orthogonal camera in the paired IFC's world axes. No clipping or image is included."
        : "Component selection only. No camera, clipping, or image is included.",
    ].join("\n");
    const markup = `${XML}
<Markup>
  <Header><File IfcProject="${projectGuid}" isExternal="true"><Filename>${escape(companionName)}</Filename><Date>${escape(input.timeStamp)}</Date></File></Header>
  <Topic Guid="${topicId}" TopicType="Issue">
    <Title>${escape(finding.message)}</Title>
    <CreationDate>${escape(input.timeStamp)}</CreationDate><CreationAuthor>MutinyBIM</CreationAuthor>
    <Description>${escape(description)}</Description>
  </Topic>
  <Viewpoints Guid="${viewId}"><Viewpoint>viewpoint.bcfv</Viewpoint></Viewpoints>
</Markup>`;
    const selection = selected.map(({ globalId, id }) =>
      `<Component IfcGuid="${globalId}"><OriginatingSystem>MutinyBIM</OriginatingSystem><AuthoringToolId>${escape(id)}</AuthoringToolId></Component>`).join("");
    const orthogonal = camera ? `
<OrthogonalCamera>
  ${cameraPointXml("CameraViewPoint", camera.point)}
  ${cameraPointXml("CameraDirection", camera.direction)}
  ${cameraPointXml("CameraUpVector", camera.up)}
  <ViewToWorldScale>${camera.scale}</ViewToWorldScale>
</OrthogonalCamera>` : "";
    const viewpoint = `${XML}
<VisualizationInfo Guid="${viewId}"><Components>
  <Selection>${selection}</Selection><Visibility DefaultVisibility="true"/>
</Components>${orthogonal}</VisualizationInfo>`;
    const encode = (s: string) => new TextEncoder().encode(s);
    // Let viewers use the existing scene. With no trustworthy scene, never make up a camera or image.
    const bytes = zipSync({
      "bcf.version": encode(`${XML}\n<Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>`),
      [topicId]: { "markup.bcf": encode(markup), "viewpoint.bcfv": encode(viewpoint) },
    }, { level: 0, mtime: new Date(1980, 0, 1) });
    return { bytes, topicId, digest, revision: input.model.revision, componentGlobalIds: selected.map((c) => c.globalId) };
  }
  return {
    components,
    selectionOnlyZip: (finding: ReviewFinding) => reviewZip(finding),
    orthogonalViewZip: (finding: ReviewFinding, camera: ReviewOrthogonalCamera) => reviewZip(finding, checkedCamera(camera, digest)),
  };
}
