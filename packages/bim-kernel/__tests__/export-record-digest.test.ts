import { createHash } from "node:crypto";
import { exportRecordDigest, exportRecordDigestProblem, readExportRecordDigest } from "../src/export/record-digest";

// #3581: export records move from sha256 to sha384, with one release that reads and writes both.
const bytes = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nENDSEC;\nEND-ISO-10303-21;\n");
const hex = (alg: "sha256" | "sha384", b: Uint8Array) => createHash(alg).update(b).digest("hex");

describe("export record digest", () => {
  it("writes sha384 of the exact bytes, by either hashing path", () => {
    expect(exportRecordDigest(bytes)).toBe(`sha384:${hex("sha384", bytes)}`);
    // Past 64 KiB Node hashes natively; the answer is the same digest.
    const large = new Uint8Array(70_000).map((_, i) => i % 251);
    expect(exportRecordDigest(large)).toBe(`sha384:${hex("sha384", large)}`);
  });

  it("reads a new record, and checks its bytes", () => {
    const record = { fileName: "model.ifc", digest: exportRecordDigest(bytes) };
    expect(readExportRecordDigest(record)).toEqual({ ok: true, digest: record.digest, algorithm: "sha384", legacy: false });
    expect(exportRecordDigestProblem(record, bytes)).toBeNull();
  });

  it("reads a transition record with both fields, and checks both against the bytes", () => {
    const record = { digest: exportRecordDigest(bytes), sha256: hex("sha256", bytes) };
    expect(readExportRecordDigest(record)).toMatchObject({ ok: true, algorithm: "sha384", alsoSha256: `sha256:${hex("sha256", bytes)}` });
    expect(exportRecordDigestProblem(record, bytes)).toBeNull();
    const other = new TextEncoder().encode("another file");
    expect(exportRecordDigestProblem({ ...record, sha256: hex("sha256", other) }, bytes)).toMatch(/sha256 digest differs/);
  });

  it("keeps reading old records: a kernel row's sha256 digest and a host receipt's bare sha256", () => {
    const row = { digest: `sha256:${hex("sha256", bytes)}` };
    const receipt = { file_name: "model.ifc", sha256: hex("sha256", bytes), revision: 4 };
    expect(readExportRecordDigest(row)).toEqual({ ok: true, digest: row.digest, algorithm: "sha256", legacy: true });
    expect(readExportRecordDigest(receipt)).toEqual({ ok: true, digest: row.digest, algorithm: "sha256", legacy: true });
    expect(exportRecordDigestProblem(row, bytes)).toBeNull();
    expect(exportRecordDigestProblem(receipt, bytes)).toBeNull();
  });

  it("refuses a digest that does not match the bytes, new or old", () => {
    const other = new TextEncoder().encode("another file");
    expect(exportRecordDigestProblem({ digest: exportRecordDigest(other) }, bytes)).toBe("This export record does not match the file: its sha384 digest differs.");
    expect(exportRecordDigestProblem({ sha256: hex("sha256", other) }, bytes, 'Export record "model.ifc"'))
      .toBe('Export record "model.ifc" does not match the file: its sha256 digest differs.');
    expect(readExportRecordDigest({ digest: `sha256:${hex("sha256", bytes)}`, sha256: hex("sha256", other) }))
      .toEqual({ ok: false, problem: "This export record names two sha256 digests that disagree." });
  });

  it("refuses an unknown or forbidden algorithm, never accepting it silently", () => {
    for (const digest of [`md5:${hex("sha256", bytes).slice(0, 32)}`, `sha1:${hex("sha256", bytes).slice(0, 40)}`, `blake3:${hex("sha256", bytes)}`]) {
      const read = readExportRecordDigest({ digest });
      expect(read).toEqual({ ok: false, problem: expect.stringMatching(/names a (md5|sha1|blake3) digest\. Export records use sha384, or sha256 for older records\./) });
      expect(exportRecordDigestProblem({ digest }, bytes)).toMatch(/names a/);
    }
    // sha512 is allowed for other pins, but no export record has been written with it.
    const sha512 = `sha512:${createHash("sha512").update(bytes).digest("hex")}`;
    expect(readExportRecordDigest({ digest: sha512 })).toMatchObject({ ok: false, problem: expect.stringMatching(/names a sha512 digest/) });
  });

  it("refuses a damaged record instead of reading it as one with no digest", () => {
    expect(readExportRecordDigest({ digest: 42 })).toEqual({ ok: false, problem: "This export record has a damaged digest field." });
    expect(readExportRecordDigest({ sha256: null })).toEqual({ ok: false, problem: "This export record has a damaged sha256 field." });
    expect(readExportRecordDigest({ digest: "sha384:abc" })).toMatchObject({ ok: false, problem: expect.stringMatching(/damaged digest/) });
    expect(readExportRecordDigest({ digest: `sha384:${hex("sha384", bytes).toUpperCase()}` })).toMatchObject({ ok: false, problem: expect.stringMatching(/damaged digest/) });
    expect(readExportRecordDigest({ sha256: `sha256:${hex("sha256", bytes)}` })).toMatchObject({ ok: false, problem: expect.stringMatching(/damaged sha256 field/) });
    expect(readExportRecordDigest({ digest: exportRecordDigest(bytes), sha256: "nope" })).toMatchObject({ ok: false, problem: expect.stringMatching(/damaged sha256 field/) });
    expect(readExportRecordDigest({ fileName: "model.ifc" })).toEqual({ ok: false, problem: "This export record has no digest." });
    expect(readExportRecordDigest(null)).toEqual({ ok: false, problem: "This export record is not an object." });
    expect(readExportRecordDigest("sha384:...")).toEqual({ ok: false, problem: "This export record is not an object." });
  });
});
