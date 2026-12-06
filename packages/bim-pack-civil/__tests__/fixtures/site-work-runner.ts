// SPDX-License-Identifier: Apache-2.0
import { to } from "@permitzip/bim-units";
import { cutFillBetween } from "../../src/tin-volume";
import { analyzeSiteUtilitiesBounded } from "../../src/utility-checks";
import { campusUtilities, terrainGrid } from "./site-work";

// Keep Jest/Babel compilation outside the measured process.
const small = process.argv[2] === "XS";
const side = small ? 24 : 60;
const runs = small ? 300 : 900;
const existing = terrainGrid(side, "existing");
const proposed = terrainGrid(side, "proposed", 0.25);
const campus = campusUtilities(runs, proposed);
const started = performance.now();
const earth = cutFillBetween(existing, proposed);
const overlayMs = performance.now() - started;
const utilityStarted = performance.now();
const utilities = analyzeSiteUtilitiesBounded(campus);
const utilityMs = performance.now() - utilityStarted;
process.stdout.write(`${JSON.stringify({
  suite: "civ7", facesPerSurface: proposed.faces.length, utilityRuns: utilities.pipes.length,
  crossings: utilities.crossings.length, sourceRole: utilities.surfaceRole, fillM3: to(earth.fill, "m3"), cutM3: to(earth.cut, "m3"),
  overlayMs, utilityMs, peakProcessRssMiB: process.resourceUsage().maxRSS / 1024,
})}\n`);
