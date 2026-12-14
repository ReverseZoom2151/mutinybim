// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Mesh, Vector3 } from "three";
import { asElementId, buildViewScene, sceneToSvg, type ModelState, type RunPoint } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { drain, sha } from "./study.mts";

export interface Axis {
  id: string;
  startMm: RunPoint;
  endMm: RunPoint;
}

function render(svg: string | Buffer) {
  return new Resvg(svg, { fitTo: { mode: "width", value: 1600 } }).render();
}

export function diagram(folder: string, model: ModelState, id: string) {
  const { scene } = buildViewScene(model, id);
  assert.equal(scene.revision, model.revision);
  assert.ok(scene.primitives.length > 0);
  const name = join(folder, id + ".svg");
  writeFileSync(name, sceneToSvg(scene), { flag: "wx" });
  const svg = readFileSync(name);
  const image = render(svg);
  assert.ok(image.pixels.some((value, i) => i % 4 === 0 && value < 128));
  writeFileSync(join(folder, id + ".png"), image.asPng(), { flag: "wx" });
  return { id, primitives: scene.primitives.length, svg: sha(svg) };
}

// The plan SVG does not carry native ids. Verify visible pixels near the expected
// projection by comparing with a counterfactual render in the identical frame.
export function plan(folder: string, model: ModelState, view: string, axis: Axis) {
  const { id, startMm: a, endMm: b } = axis;
  const ownerIds = [id];
  const elements = { ...model.elements };
  if (id === drain) {
    // drawRunSegment delegates this vertical symbol to its elbow. Verify both
    // directions of the exact native link before testing their combined ink.
    const pipe = elements[id], elbow = elements["san-lav3-f3"];
    assert.ok(pipe?.kind === "run_segment" && elbow?.kind === "run_fitting");
    assert.equal(pipe.links.end?.elementId, elbow.id);
    assert.ok(elbow.ports.some(port => port.link?.elementId === id && port.link.port === "end"));
    assert.deepEqual(elbow.position, pipe.end);
    ownerIds.push(elbow.id);
  }
  for (const owner of ownerIds) delete elements[owner];
  const full = buildViewScene(model, view);
  const control = buildViewScene({ ...model, elements }, view);
  assert.deepEqual(control.frame, full.frame);
  const file = join(folder, view + ".svg");
  const source = sceneToSvg(full.scene);
  assert.equal(full.scene.revision, model.revision);
  const first = !existsSync(file);
  if (first) writeFileSync(file, source, { flag: "wx" });
  const bytes = readFileSync(file);
  assert.equal(sha(bytes), sha(source));
  const image = render(bytes);
  const negative = render(sceneToSvg(control.scene));
  if (first) writeFileSync(join(folder, view + ".png"), image.asPng(), { flag: "wx" });
  const frame = full.frame;
  const scale = image.width / (frame.center.x * 2);
  const x = (frame.center.x + ((a.x + b.x) / 2 - frame.modelCenter.x) / frame.scale) * scale;
  const y = (frame.center.y - ((a.y + b.y) / 2 - frame.modelCenter.y) / frame.scale) * scale;
  const ink = image.pixels, blank = negative.pixels;
  const radius = Math.ceil(3 * scale);
  let darkened = 0;
  for (let j = Math.max(0, Math.floor(y) - radius); j < Math.min(image.height, y + radius); j++) {
    for (let i = Math.max(0, Math.floor(x) - radius); i < Math.min(image.width, x + radius); i++) {
      const k = 4 * (j * image.width + i);
      if (ink[k]! + 8 < blank[k]!) darkened++;
    }
  }
  assert.ok(darkened > 0, "No rendered plan contribution for " + id);
  return { view, ownerIds, darkened, svg: sha(bytes) };
}

// Reopen real GLB triangles with a second implementation. Render each separately
// in its own orthographic frame so even short, fitting-trimmed pieces are visible.
export async function bodies(folder: string, model: ModelState, axes: Axis[]) {
  const ids = axes.map(a => a.id);
  const file = join(folder, "selection.glb");
  const output = exportTo("glb", { model, project: { id: model.modelId, name: "Study" }, timeStamp: "2026-12-06T00:00:00Z",
    scope: { kind: "elements", ids: ids.map(asElementId) } });
  writeFileSync(file, output.bytes, { flag: "wx" });
  const bytes = readFileSync(file);
  const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, "");
  const meshes = gltf.scene.children;
  assert.deepEqual(meshes.map(mesh => mesh.userData.mutinybimId).sort(), [...ids].sort());
  assert.equal(sha(output.bytes), sha(bytes));
  return axes.map(({ id, startMm, endMm }) => {
    const mesh = meshes.find(node => node.userData.mutinybimId === id);
    assert.ok(mesh instanceof Mesh);
    const geometry = mesh.geometry;
    const points = geometry.getAttribute("position");
    const from = new Vector3(startMm.x, startMm.z, -startMm.y);
    const direction = new Vector3(endMm.x, endMm.z, -endMm.y).sub(from);
    const length = direction.length();
    direction.normalize();
    const vertices = Array.from({ length: points.count }, (_, i) =>
      new Vector3().fromBufferAttribute(points, i).applyMatrix4(mesh.matrixWorld).multiplyScalar(1000));
    const stations = vertices.map(p => p.clone().sub(from).dot(direction));
    const low = Math.min(...stations), high = Math.max(...stations);
    assert.ok(low > -0.1 && high < length + 0.1 && high > low, id + " outside its axis span");
    const center = vertices.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(vertices.length);
    assert.ok(center.clone().sub(from).cross(direction).length() < 1, id + " off the saved axis");
    const projected = vertices.map(p => [p.x - p.z, 0.5 * (p.x + p.z) - p.y] as const);
    const xs = projected.map(p => p[0]), ys = projected.map(p => p[1]);
    const box = [Math.min(...xs) - 5, Math.min(...ys) - 5, Math.max(...xs) - Math.min(...xs) + 10, Math.max(...ys) - Math.min(...ys) + 10];
    const index = geometry.getIndex();
    assert.ok(index && index.count > 0 && index.count % 3 === 0);
    // Each selected segment is a convex tube. Cull rear faces, then light
    // front triangles by their face normals in the isometric view.
    const eye = new Vector3(1, 1, 1).normalize();
    const light = new Vector3(-0.2, 1, 0.6).normalize();
    const triangles = [];
    for (let i = 0; i < index.count; i += 3) {
      const indices = [i, i + 1, i + 2].map(j => index.getX(j));
      const origin = vertices[indices[0]!]!;
      const normal = vertices[indices[1]!]!.clone().sub(origin).cross(vertices[indices[2]!]!.clone().sub(origin)).normalize();
      if (normal.dot(eye) <= 0) continue;
      const grey = Math.round(68 + 140 * Math.max(0, normal.dot(light)));
      const shade = "rgb(" + [grey, grey, grey].join(",") + ")";
      const ring = indices.map(j => projected[j]!.join(","));
      triangles.push('<polygon fill="' + shade + '" points="' + ring.join(" ") + '"/>');
    }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + box.join(" ") + '">' + triangles.join("") + '</svg>';
    const image = new Resvg(svg, { fitTo: { mode: "zoom", value: 500 / Math.max(box[2]!, box[3]!) } }).render();
    assert.ok(image.pixels.some((v, i) => i % 4 === 3 && v > 0));
    writeFileSync(join(folder, id + ".png"), image.asPng(), { flag: "wx" });
    return { id, visibleTriangles: triangles.length, axisMm: length, meshSpanMm: high - low, vertexDigest: sha(JSON.stringify(vertices)) };
  });
}
