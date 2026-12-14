import * as THREE from "three";
import { activeClassRegistry, classSolidsOf, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import type { ViewerColors } from "./viewer-colors";

/** Isolate the same class prisms used by the native view. Work relative to the
 * hinge before converting to GPU floats, including on survey-coordinate models.
 * An unfamiliar body must never become a guessed moving assembly. */
export function hingedBody(model: ModelState, id: string, right: boolean, outward: boolean) {
  const door = model.elements[id];
  if (!door || door.kind !== "opening" || door.openingType !== "door") return null;
  const parts = withModelStatePacks(model, () => classSolidsOf(door, { elements: model.elements, floorMm: 0 }, activeClassRegistry()));
  if (!parts || !(parts.length === 4 || (parts.length === 8 && parts[7]?.look === "glazing"))) return null;
  const blocks = parts.flatMap(({ shape, look }) => shape.form === "prism" && shape.outline.length === 4
    && shape.z1 > shape.z0 ? [{ ...shape, glass: look === "glazing" }] : []);
  if (blocks.length !== parts.length) return null;
  // The head spans the two inner jamb edges, with its first edge on -normal.
  const head = blocks[2]!;
  const [a, b, c, d] = head.outline;
  if (!a || !b || !c || !d) return null;
  const width = Math.hypot(b.x - a.x, b.y - a.y);
  const height = head.z1 - blocks[0]!.z0;
  if (!(width > 0 && height > 0)) return null;
  const hinge = outward ? (right ? b : a) : (right ? c : d);
  const u = { x: (b.x - a.x) / width, y: (b.y - a.y) / width };
  const solids = blocks.map(({ outline, z0, z1, glass }, i) => ({
    moving: i >= 3, glass, base: z0 - head.z1 + height / 2, depth: z1 - z0,
    points: outline.map(p => ({
      x: (p.x - hinge.x) * u.x + (p.y - hinge.y) * u.y,
      y: (p.y - hinge.y) * u.x - (p.x - hinge.x) * u.y,
    })),
  }));
  const edges = solids.slice(3).flatMap(s => s.points);
  if (!edges.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))
    || Math.abs(Math.min(...edges.map(p => p.x)) + (right ? width : 0)) > 0.01
    || Math.abs(Math.max(...edges.map(p => p.x)) - (right ? 0 : width)) > 0.01
    || Math.abs(outward ? Math.min(...edges.map(p => p.y)) : Math.max(...edges.map(p => p.y))) > 0.01) return null;
  return { solids, width, height, angle: (right === outward ? 1 : -1) * Math.PI / 2 };
}

/** A private camera and scene. Never touch the live scene, selection or model. */
export function createHingedPreview(canvas: HTMLCanvasElement, model: ModelState, id: string,
  right: boolean, outward: boolean, colors: ViewerColors) {
  const body = hingedBody(model, id, right, outward);
  if (!body) return null;
  const scene = new THREE.Scene();
  const leaf = new THREE.Group();
  scene.add(leaf);
  const camera = new THREE.OrthographicCamera();
  const objects: Array<THREE.Mesh | THREE.LineSegments> = [];
  for (const block of body.solids) {
    const shape = new THREE.Shape(block.points.map(p => new THREE.Vector2(p.x, p.y)));
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: block.depth, bevelEnabled: false });
    geometry.translate(0, 0, block.base);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      color: block.moving ? colors.selection : colors.provisional, transparent: block.glass, opacity: block.glass ? 0.25 : 1,
    }));
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({ color: colors.edges }));
    objects.push(mesh, edges);
    (block.moving ? leaf : scene).add(mesh, edges);
  }
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setClearColor(colors.background);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  let azimuth = right ? 0.58 : -0.58;
  let disposed = false;
  function draw() {
    if (disposed || !body || !canvas.clientHeight || !canvas.clientWidth) return;
    const { clientWidth: w, clientHeight: h } = canvas;
    const span = Math.max(body.height * 1.45, (2 * body.width + 300) * h / w);
    const target = new THREE.Vector3(body.width * (right ? -0.35 : 0.35), body.width * (outward ? -0.25 : 0.25), 0);
    camera.up.set(0, 0, 1);
    camera.position.set(Math.sin(azimuth), (outward ? -1 : 1) * Math.cos(azimuth), 0.43).multiplyScalar(span * 3).add(target);
    camera.lookAt(target);
    camera.top = span / 2;
    camera.bottom = -camera.top;
    camera.right = camera.top * w / h;
    camera.left = -camera.right;
    camera.far = span * 6;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    renderer.render(scene, camera);
  }
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  return {
    show(open: boolean) {
      leaf.rotation.z = open ? body.angle : 0;
      draw();
    },
    orbit(radians: number) { azimuth += radians; draw(); },
    dispose() {
      disposed = true;
      observer.disconnect();
      for (const object of objects) {
        object.geometry.dispose();
        for (const material of [object.material].flat()) material.dispose();
      }
      renderer.dispose();
    },
  };
}
