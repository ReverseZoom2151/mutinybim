// SPDX-License-Identifier: Apache-2.0
import { takeoffScheduleDefinition } from "@permitzip/bim-kernel";
export const WALL_DEVICE_TRIAL_GROUP = "group-g058-trial";
export const EXCLUDE_WALL_DEVICE_TRIAL = { path: "group_id", op: "not_equals", value: WALL_DEVICE_TRIAL_GROUP } as const;

/** Keep isolated examples out of both the campus and handoff quantities. */
const EXCLUDE_SHOWCASE_STUDIES = [EXCLUDE_WALL_DEVICE_TRIAL];

export function showcaseTakeoffSchedule(name?: string) {
  const schedule = takeoffScheduleDefinition(name);
  return { ...schedule, filters: [...schedule.filters, ...EXCLUDE_SHOWCASE_STUDIES] };
}
