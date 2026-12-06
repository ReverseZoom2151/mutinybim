// SPDX-License-Identifier: Apache-2.0
/** Deterministic work accounting rather than a wall-clock timeout or partial success. */
export class CivilSiteWorkLimit extends Error {
  constructor(operation: string, count: string, limit: number) {
    super(`${operation} exceeds its ${limit.toLocaleString("en-US")} ${count} limit. Split the site into smaller areas and run it again. No partial result was reported.`);
    this.name = "CivilSiteWorkLimit";
  }
}

export function siteWorkCounter(operation: string, count: string, limit: number): (units: number) => void {
  let used = 0;
  return (units) => {
    used += units;
    if (!Number.isSafeInteger(used) || used > limit) throw new CivilSiteWorkLimit(operation, count, limit);
  };
}

export function terrainOverlayBudget(operation: string) {
  return {
    grid: siteWorkCounter(operation, "triangle grid entries", 1_000_000),
    scan: siteWorkCounter(operation, "triangle grid visits", 2_000_000),
  };
}
