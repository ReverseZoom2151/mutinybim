// SPDX-License-Identifier: Apache-2.0
/** Two small, original drawings. Raw bytes use LF on every host and have explicit millimetre units. */
export function recoveryDrawing(release: "R01" | "R02"): string {
  const width = release === "R01" ? 2800 : 3400;
  return [0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
    0, "LWPOLYLINE", 5, "17", 8, `STUDIO-${release}`, 90, 4, 70, 1, 10, 200, 20, 200,
    10, width, 20, 200, 10, width, 20, 2600, 10, 200, 20, 2600, 0, "ENDSEC", 0, "EOF", ""].join("\n");
}
