import { strToU8, zipSync } from "fflate";
import { exportIfc, projectNamespace, readStep, rootedEntities, uuidV5, type IfcExportOptions } from "@permitzip/bim-ifc";
import { cameraFrame, canonicalJson, payloadDigest, viewCamera3d, type ModelState } from "@permitzip/bim-kernel";
import type { Finding } from "@permitzip/bim-lint";

/**
 * One coordination finding as a BCF 2.1 topic tied to the exact IFC it was
 * reviewed against. The IFC is not trusted by name: the IFC writer is run
 * again on the saved model with the issue's recipe and every byte must match.
 * The viewpoint is a camera already saved on an orthographic 3D view in the
 * editor. Nothing is captured, guessed or published here.
 */

export const MAX_REVIEW_IFC_BYTES = 16 * 1024 * 1024;
const MAX_COMPONENTS = 20;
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

/** BCF numbers: rounded to 1e-9 so a camera written twice reads the same. */
const num = (value: number) => {
  const rounded = Math.round(value * 1e9) / 1e9;
  return Object.is(rounded, -0) ? 0 : rounded;
};

/**
 * The camera saved on an orthographic 3D view, in the IFC's world axes. The
 * IFC writer places geometry in model coordinates with the internal origin at
 * the file origin, so the only change is millimetres to the metres BCF uses.
 */
export function savedOrthogonalCamera(model: ModelState, viewId: string): BcfOrthogonalCamera {
  const view = model.elements[viewId];
  if (view?.kind !== "view" || view.viewType !== "three_d") throw new ReviewBcfRefusal(`${viewId} isn't a saved 3D view in this model.`);
  if (view.props?.projection !== "orthographic") {
    throw new ReviewBcfRefusal(`${view.name} is a perspective view. Switch it to orthographic, save the view, and export the BCF again.`);
  }
  const camera = viewCamera3d(model, view);
  if (!camera) throw new ReviewBcfRefusal(`${view.name} has no saved camera.`);
  const values = [camera.eye.x, camera.eye.y, camera.eye.z, camera.target.x, camera.target.y, camera.target.z, camera.orthoHeightMm];
  const length = Math.hypot(camera.target.x - camera.eye.x, camera.target.y - camera.eye.y, camera.target.z - camera.eye.z);
  if (values.some((value) => !Number.isFinite(value)) || !(camera.orthoHeightMm > 0) || !(length > 0)) {
    throw new ReviewBcfRefusal(`${view.name}'s saved camera has no usable direction or height. Look at the model again and save the view.`);
  }
  const frame = cameraFrame(camera);
  const look = frame.toViewer;
  return {
    viewId,
    point: [num(camera.eye.x / 1000), num(camera.eye.y / 1000), num(camera.eye.z / 1000)],
    direction: [num(-look.x), num(-look.y), num(-look.z)],
    up: [num(frame.upward.x), num(frame.upward.y), num(frame.upward.z)],
    viewToWorldScale: num(camera.orthoHeightMm / 1000),
  };
}

export interface PairedIfc {
  readonly ifcSha256: string;
  readonly snapshotSha256: string;
  readonly projectGuid: string;
  readonly companionName: string;
  readonly timeStamp: string;
  readonly globalIdOf: (elementId: string) => string | undefined;
}

/** Run the IFC writer again with the issue's recipe and refuse anything that is not the same file, byte for byte. */
export function pairIssuedIfc(options: IfcExportOptions, issued: Uint8Array, companionName: string): PairedIfc {
  if (!/^[^\\/:\u0000-\u001F]{1,250}\.ifc$/iu.test(companionName)) throw new ReviewBcfRefusal("Name the issued .ifc file without a folder.");
  if (issued.length > MAX_REVIEW_IFC_BYTES) throw new ReviewBcfRefusal("The issued IFC is larger than 16 MiB.");
  const replay = exportIfc(options);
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

export interface ReviewBcf {
  readonly bytes: Uint8Array;
  readonly topicId: string;
  readonly viewpointId: string;
  readonly componentGlobalIds: readonly string[];
  readonly camera: BcfOrthogonalCamera | null;
}

const point = (name: string, [x, y, z]: Triple) => `<${name}><X>${x}</X><Y>${y}</Y><Z>${z}</Z></${name}>`;

/** One BCF 2.1 ZIP: one topic, the finding's IFC components, and the saved camera when one is given. */
export function reviewBcf(model: ModelState, paired: PairedIfc, finding: Finding, camera: BcfOrthogonalCamera | null): ReviewBcf {
  if (finding.linked?.length) throw new ReviewBcfRefusal("That finding involves a linked model, which a one-file review can't point to.");
  const ids = [...new Set(finding.elementIds)].sort();
  if (ids.length === 0 || ids.length > MAX_COMPONENTS) throw new ReviewBcfRefusal("Choose a finding with 1 to 20 elements of this model.");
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
