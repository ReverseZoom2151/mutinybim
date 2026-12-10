// SPDX-License-Identifier: Apache-2.0
import { cameraFrame, viewCamera3d, type ModelState } from "@permitzip/bim-kernel";

/** The view can't give a BCF camera: the message says what to do. */
export class SavedCameraRefusal extends Error {}

type Triple = readonly [number, number, number];

/** A BCF orthogonal camera in the IFC's own axes: metres, x east, y north, z up. */
export interface SavedBcfCamera {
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
 * Nothing is captured or guessed: a perspective or unsaved camera is refused.
 */
export function savedOrthogonalCamera(model: ModelState, viewId: string): SavedBcfCamera {
  const view = model.elements[viewId];
  if (view?.kind !== "view" || view.viewType !== "three_d") throw new SavedCameraRefusal(`${viewId} isn't a saved 3D view in this model.`);
  if (view.props?.projection !== "orthographic") {
    throw new SavedCameraRefusal(`${view.name} is a perspective view. Switch it to orthographic, save the view, and export the BCF again.`);
  }
  const camera = viewCamera3d(model, view);
  if (!camera) throw new SavedCameraRefusal(`${view.name} has no saved camera.`);
  const values = [camera.eye.x, camera.eye.y, camera.eye.z, camera.target.x, camera.target.y, camera.target.z, camera.orthoHeightMm];
  const length = Math.hypot(camera.target.x - camera.eye.x, camera.target.y - camera.eye.y, camera.target.z - camera.eye.z);
  if (values.some((value) => !Number.isFinite(value)) || !(camera.orthoHeightMm > 0) || !(length > 0)) {
    throw new SavedCameraRefusal(`${view.name}'s saved camera has no usable direction or height. Look at the model again and save the view.`);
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
