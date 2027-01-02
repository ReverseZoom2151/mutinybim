import * as THREE from "three";
import { SCAN_LIMITS } from "@permitzip/bim-kernel";
import { kernelToScene } from "./coords";

/** One local sample. Keep the same immutable XYZ array when only the display changes. */
export interface ScanOverlay {
  readonly pointsMm: readonly number[];
  /** Optional sRGB bytes, one red, green, blue triple per point in sample order. */
  readonly colorsRgb?: readonly number[];
  readonly sizePx: number;
  readonly opacity: number;
  readonly xray: boolean;
}

function positions(sample: readonly number[]): THREE.BufferAttribute {
  if (sample.length % 3 || sample.length > 3 * SCAN_LIMITS.samplePoints) {
    throw new RangeError(`Supply at most ${SCAN_LIMITS.samplePoints} scan points in XYZ triples.`);
  }
  const buffer = new Float32Array(sample.length);
  for (let i = 0; i < sample.length; i += 3) {
    const x = sample[i], y = sample[i + 1], z = sample[i + 2];
    if (x === undefined || y === undefined || z === undefined || !(Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= SCAN_LIMITS.extentMm)) {
      throw new RangeError("Check the scan coordinates and move the sample closer to the model origin.");
    }
    buffer.set(kernelToScene(x, y, z), i);
  }
  return new THREE.BufferAttribute(buffer, 3);
}

/** THREE expects linear vertex colors. Decode once, leaving the stored sRGB triples unchanged. */
function colors(rgb: readonly number[], channels: number): THREE.BufferAttribute {
  if (rgb.length !== channels) throw new RangeError("Supply one RGB triple per point.");
  const buffer = new Float32Array(channels);
  const color = new THREE.Color();
  for (let i = 0; i < channels; i += 3) {
    const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
    if (r === undefined || g === undefined || b === undefined ||
        !Number.isInteger(r) || !Number.isInteger(g) || !Number.isInteger(b) ||
        Math.min(r, g, b) < 0 || Math.max(r, g, b) > 255) {
      throw new RangeError("Use whole RGB values from 0 to 255.");
    }
    color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace).toArray(buffer, i);
  }
  return new THREE.BufferAttribute(buffer, 3);
}

/** A single draw, outside the model's spatial indexes, extents and selection roots. */
export class ScanDisplay {
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;

  private constructor(private readonly sample: readonly number[], private readonly rgb?: readonly number[]) {
    const position = positions(sample);
    const geometry = new THREE.BufferGeometry().setAttribute("position", position);
    if (rgb) geometry.setAttribute("color", colors(rgb, sample.length));
    const material = new THREE.PointsMaterial({
      vertexColors: !!rgb,
      sizeAttenuation: false, transparent: true, depthWrite: false, toneMapped: false, fog: false,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.name = "Scan sample";
    this.points.raycast = () => {};
    this.points.renderOrder = 10;
  }

  static update(previous: ScanDisplay | null, next: ScanOverlay | null): ScanDisplay | null {
    if (!next?.pointsMm.length) {
      previous?.dispose();
      return null;
    }
    if (!Number.isFinite(next.sizePx) || next.sizePx <= 0 || !(next.opacity >= 0 && next.opacity <= 1)) {
      throw new RangeError("Use a positive point size and opacity between zero and one.");
    }
    const display = previous?.sample === next.pointsMm && previous.rgb === next.colorsRgb
      ? previous : new ScanDisplay(next.pointsMm, next.colorsRgb);
    if (previous !== display) previous?.dispose();
    const { material } = display.points;
    material.size = next.sizePx;
    material.opacity = next.opacity;
    material.depthTest = !next.xray;
    return display;
  }

  /** Share the model's depth and global clipping planes only for this interactive draw. */
  draw(scene: THREE.Scene, color: THREE.Color, draw: () => void): void {
    if (!this.rgb) this.points.material.color.copy(color);
    scene.add(this.points);
    try {
      draw();
    } finally {
      this.points.removeFromParent();
    }
  }

  dispose(): void {
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
