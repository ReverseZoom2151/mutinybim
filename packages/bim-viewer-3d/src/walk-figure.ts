import * as THREE from "three";
import type { WalkInteraction } from "@permitzip/bim-sync";
import { DRIVER_EYE_MM, type GroundTouch, type StanceStep } from "@permitzip/bim-kernel";
import type { Held } from "./walk-grip";
import { placeOf } from "./walk-climb";
import type { Spread } from "./walk-foot-shadows";

/**
 * Where a hand holds something, in the scene: a rung, a wheel, a box. The hand
 * stays with it while its point moves, and goes over to another one.
 */
export interface FigureHold {
  readonly at: THREE.Vector3;
  /** Out of its face, toward whoever holds it: one metre long. */
  readonly out: THREE.Vector3;
}

/** The pose of the bicycle as drawn, in radians. Phase advances one turn per roll parameter range. */
export interface CyclePose {
  readonly yaw: number;
  readonly pitch: number;
  readonly phase: number;
}

/** Stay on the saddle when looking aside or lifting the front wheel. */
export function sitOnCycle(root: THREE.Object3D, eyes: THREE.Vector3, height: number, cycle: CyclePose): void {
  root.rotation.set(cycle.pitch, cycle.yaw, 0, "YXZ");
  root.position.set(0, -height, 0).applyQuaternion(root.quaternion).add(eyes);
}

/** Standard cycle geometry in the saddle frame (mm). The ankle sits 100 behind and 90 above the pedal. */
export function onPedals(cycle: CyclePose | undefined, eyeHeightM: number, stature = 1): StanceStep["seatedAt"] {
  if (!cycle) return undefined;
  const saddle = eyeHeightM * 1000 - DRIVER_EYE_MM;
  const angle = 42 * Math.PI / 180 - cycle.phase;
  const ankle = (side: number) => [140 - 100 + side * 150 * Math.cos(angle), -side * 120, (saddle - 560 + 90 + side * 150 * Math.sin(angle)) / stature] as const;
  return { hips: (saddle + 80) / stature, left: ankle(-1), right: ankle(1) };
}

/** Keep both hands on a driver's moving controls. */
export function driverHolds(hands: Held, driven: [FigureHold | null, FigureHold | null]): void {
  for (const side of [0, 1] as const) {
    const hold = hands[side];
    if (!hold) driven[side] = null;
    else {
      const to = (driven[side] ??= { at: new THREE.Vector3(), out: new THREE.Vector3() });
      to.at.copy(placeOf(hold));
      to.out.copy(hold.grip.out).transformDirection(hold.frame.matrixWorld);
    }
  }
}

/** Someone climbing by what their hands hold. */
export interface FigureClimb {
  /** Height gained this frame, metres; less than zero on the way down. */
  readonly risenM: number;
}

/** What a walker did in one frame, as whatever draws them reads it. */
export interface FigureStep {
  readonly seconds: number;
  /** Ground covered, metres. */
  readonly movedM: number;
  /** Which way that was from where `root` looks, to the left positive, radians. Absent: straight ahead. */
  readonly headed?: number | undefined;
  /** Radians, up is positive. */
  readonly pitch: number;
  /** Which way they look, radians round the upright, so a body can turn after its head. `root` already stands turned this way. Absent: they turn as one. */
  readonly yaw?: number;
  readonly eyeHeightM: number;
  readonly crouched: boolean;
  readonly airborne: boolean;
  /** At the wheel of something: their eyes are where a seated person's are. */
  readonly seated: boolean;
  readonly cycle?: CyclePose | undefined;
  /** What the left and the right hand hold. Absent: nothing. */
  readonly holds?: readonly [left: FigureHold | null, right: FigureHold | null] | undefined;
  /** Their body stays turned the way they look, whichever way they go: they carry something in front of them, say. */
  readonly faces?: boolean;
  /** Absent: they climb nothing. */
  readonly climb?: FigureClimb | undefined;
  /** 0 at rest, 1 with a hand out to what they are using. */
  readonly reach: number;
  /** How far off whoever sees them is. Absent: near. */
  readonly awayM?: number;
}

/** A walker's body. `root` stands at its feet and looks along -Z, as the walk camera does. */
export interface Figure {
  readonly root: THREE.Object3D;
  /** Its top while standing, metres. */
  readonly topM: number;
  /** The ground it covers. */
  readonly spread: Spread;
  /** Where it touches the ground now, metres along x and z in the frame `root` is put in. */
  readonly touches: readonly GroundTouch[];
  step(step: FigureStep): void;
  dispose(): void;
}

/** A hand going out to what someone uses, and back. */
export class Reach {
  private elapsed = Infinity;
  private hold = 0;

  begin(kind: WalkInteraction["kind"]): void {
    this.elapsed = 0;
    this.hold = kind === "door" ? 0.6 : 0.32;
  }

  /** How far out it is now: 0 at rest, 1 at what they use. */
  step(seconds: number): number {
    this.elapsed += seconds;
    const { elapsed, hold } = this;
    return elapsed >= hold + 0.33 ? 0 : THREE.MathUtils.smoothstep(elapsed, 0, 0.26) * (1 - THREE.MathUtils.smoothstep(elapsed, hold, hold + 0.33));
  }
}
