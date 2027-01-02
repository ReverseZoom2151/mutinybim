import type { DriveInput } from "./drive";

/** Transient, per rider. A hop must end and the key be released before another. */
export interface CycleMotion {
  readonly elapsed: number;
  readonly held: boolean;
  readonly wheelie: number;
}

export const CYCLE_GROUNDED: CycleMotion = { elapsed: 0, held: false, wheelie: 0 };
const FLIGHT = 0.52;

/** Time in seconds, speed in millimetres per second. A brake lowers the nose. */
export function stepCycle(previous: CycleMotion, input: DriveInput, speed: number, seconds: number): CycleMotion {
  const dt = Math.max(0, Math.min(0.1, seconds));
  const held = !!input.hop;
  const launch = held && !previous.held && !input.brake;
  const t = previous.elapsed || launch ? previous.elapsed + dt : 0;
  const up = input.wheelie && !input.brake && speed > 600;
  return {
    elapsed: t >= FLIGHT ? 0 : t,
    held,
    wheelie: up ? Math.min(1, previous.wheelie + dt * 3) : Math.max(0, previous.wheelie - dt * 4),
  };
}

/** Bicycle height and pitch over the road. Both tires clear the ground on
 * a hop. The front lifts first and settles as the rear wheel comes up. */
export function cycleLift({ elapsed, wheelie }: CycleMotion): { riseM: number; pitch: number } {
  const t = elapsed / FLIGHT;
  return {
    riseM: 4.905 * elapsed * (FLIGHT - elapsed),
    pitch: 0.46 * wheelie * wheelie * (3 - 2 * wheelie) + 0.115 * Math.sin(2 * Math.PI * t),
  };
}
