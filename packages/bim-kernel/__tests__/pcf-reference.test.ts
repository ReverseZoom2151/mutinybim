/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { preparePcfReference, pcfReferenceObj } from "../src/coordination/pcf-reference";

const source = { key: "P/REF-2", revision: "01" };
const encode = (text: string) => new TextEncoder().encode(text);
const pcf = (body: string, units = "UNITS-CO-ORDS MM-HUNDREDTHS\nUNITS-BORE INCH-SIXTEENTH") => encode(
  "ISOGEN-FILES unused-local-list.fls\n" + units + "\nPIPELINE-REFERENCE STUDY-01\n" + body + "\n");

test("keeps coordinates, nominal bore and unread records separate on exact source lines", () => {
  const body = "PIPE\n    END-POINT 24000 -10000 20000 32\n    END-POINT 14000 -10000 30000 32 extra-fact\n    ITEM-CODE A\nVALVE\n    END-POINT 0 0 0 32\nPIPE\n    END-POINT 1 1 5 32\n    END-POINT 2 2 5 48\nMATERIALS\nITEM-CODE A\n    ITEM-DESCRIPTION External description";
  const bytes = pcf(body), found = preparePcfReference(bytes, source);
  expect(found).toMatchObject({
    source: { ...source, byteLength: bytes.length }, frame: "unregistered-source", pipelines: ["STUDY-01"],
    units: { coordinates: "MM-HUNDREDTHS", nominalBore: "INCH-SIXTEENTH" },
    segments: [{ pipeline: "STUDY-01", line: 5, ends: [
      { source: { x: 24000, y: -10000, z: 20000 }, pointMm: { x: 240, y: -100, z: 200 }, nominalBore: 32, nominalBoreMm: 50.8 },
      { pointMm: { x: 140, y: -100, z: 300 }, nominalBore: 32, nominalBoreMm: 50.8 },
    ] }],
    coverage: { supported: 1, unsupported: 2, unread: [
      { kind: "VALVE", line: 9, reason: "unsupported-component" },
      { kind: "PIPE", line: 11, reason: "invalid-endpoints" },
    ] },
  });
  expect(pcfReferenceObj(found).split("\n")).toEqual(expect.arrayContaining(["v 240 -100 200", "v 140 -100 300", "l 1 2"]));
  expect(pcfReferenceObj(found)).not.toContain("VALVE");
  expect(preparePcfReference(bytes, source)).toEqual(found);
  expect(preparePcfReference(pcf(body + "\n"), source).id).not.toBe(found.id);
  expect(preparePcfReference(bytes, { ...source, revision: "02" }).id).not.toBe(found.id);
});

test("does not interpret missing, mixed, noninteger or unknown lengths as an assumed unit", () => {
  const body = "PIPE\n    END-POINT 0 0 0 50\n    END-POINT 2.5 0 1 50\n";
  expect(preparePcfReference(pcf(body, "UNITS-CO-ORDS INCH\nUNITS-BORE MM"), source).segments[0]?.ends[1]).toMatchObject({ pointMm: { x: 63.5, y: 0, z: 25.4 }, nominalBoreMm: 50 });
  expect(preparePcfReference(pcf(body), source)).toMatchObject({ segments: [], coverage: { unsupported: 1 } });
  expect(() => preparePcfReference(pcf(body, "UNITS-CO-ORDS FEET\nUNITS-BORE MM"), source)).toThrow("coordinate units");
  expect(() => preparePcfReference(pcf(body, "UNITS-CO-ORDS MM"), source)).toThrow("nominal bore units");
  expect(() => preparePcfReference(pcf(body, "UNITS-CO-ORDS MM\nUNITS-BORE MM\nUNITS-BORE INCH"), source)).toThrow("nominal bore units");
  expect(() => preparePcfReference(pcf(body + "\u0000"), source)).toThrow("control character");
});
