/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { pdfUploads } from "../src/pdf-upload-script";

const target = { model_id: "room", branch: "main", script: { key: "host.cad-upload", version: "1" } };
const dxf = Buffer.from("  0\r\nSECTION\r\n  2\r\nENTITIES\r\n  0\r\nENDSEC\r\n  0\r\nEOF\r\n");
const dwg = Buffer.concat([Buffer.from("AC1032"), Buffer.alloc(96)]);
const session = { user: "owner", runId: "one", grantId: "grant", projectId: "local" };
const values = (name: string, bytes: Buffer) => ({
  name, audience: "editors", expectedDigest: "sha384:" + createHash("sha384").update(bytes).digest("hex"),
  totalBytes: String(bytes.length), part0: bytes.toString("base64"),
});

test("CAD originals require a fresh approval even when PDFs have standing permission", async () => {
  const saved: Buffer[] = [];
  const assetRef = "27b6f902-b872-4107-8352-148f69a22424";
  let approved = false, prompts = 0, revision = 3;
  const host = pdfUploads({
    allow: () => true,
    standing: () => "pdf",
    async save() { throw new Error("CAD reached the PDF writer"); },
    async saveCad(_user, _model, _name, bytes, authorized, audience) {
      expect(await authorized()).toBe(true);
      expect(audience).toBe("editors");
      saved.push(Buffer.from(bytes));
      return { id: assetRef };
    },
  });
  const invoke = async (tool: string, args: unknown, identity = session, role: "owner" | "view" = "owner") => {
    const response = await host({
      ...identity, access: async () => role, revision: async () => revision,
      approvals: { mode: "elicitation", async decide() {
        prompts++;
        return approved ? { approved: true, by: "person" } : { approved: false, declined: true, message: "No" };
      } },
    })(tool, args, {});
    return JSON.parse(response?.content[0]?.text ?? "{}");
  };
  for (const search of ["upload DWG", "cad-upload", "attach DXF"])
    expect(await invoke("bim_script_reference", { search })).toMatchObject({ script: target.script });
  const preview = (v: object) => invoke("bim_run_script", { ...target, values: v });
  const apply = (args: object) => invoke("bim_apply_output", args);
  const data = values("floor.dxf", dxf);
  for (const invalid of [
    { ...data, expectedDigest: undefined }, { ...data, audience: "unknown" }, { ...data, name: "a.pdf" },
    { ...data, name: "../a.dxf" }, { ...data, name: "a.dwg" }, values("a.dwg", Buffer.from("%PDF-1.4\n%%EOF")),
    values("a.dxf", Buffer.from("0\nSECTION\n")), { ...data, expectedDigest: values("a.dwg", dwg).expectedDigest },
  ]) expect(await preview(invalid)).toMatchObject({ status: "refused" });
  expect(await invoke("bim_run_script", { ...target, values: data }, session, "view")).toMatchObject({ status: "refused" });
  const review = await preview(data);
  expect(review.status).toBe("preview");
  expect(review.standingApproval).toBeUndefined();
  expect(JSON.stringify(review)).not.toContain(data.part0);
  const args = review.apply_with.args;
  expect(await apply({ ...args, values: { ...args.values, audience: "all" } })).toMatchObject({ status: "refused" });
  expect(await apply({ ...args, script: { ...target.script, key: "host.pdf-upload" } })).toMatchObject({ status: "refused" });
  expect(await invoke("bim_apply_output", args, { ...session, grantId: "different" })).toMatchObject({ status: "refused" });
  revision++;
  expect(await apply(args)).toMatchObject({ status: "refused" });
  expect(prompts).toBe(0);
  const declined = (await preview(data)).apply_with.args;
  expect(await apply(declined)).toMatchObject({ status: "refused" });
  approved = true;
  expect(await apply(declined)).toMatchObject({ status: "refused" });
  expect(saved).toEqual([]);
  const transfer = values("drawing.DWG", dwg);
  const first = await preview({ ...transfer, part0: dwg.subarray(0, 8).toString("base64") });
  expect(first).toMatchObject({ status: "receiving", offset: "8" });
  const last = { ...transfer, part0: dwg.subarray(8).toString("base64"), upload: first.upload, offset: first.offset };
  expect(await preview({ ...last, audience: "all" })).toMatchObject({ status: "refused" });
  const completed = await invoke("bim_run_script", { ...target, values: last }, { ...session, runId: "two" });
  expect(await apply(completed.apply_with.args)).toMatchObject({ status: "saved", assetRef, digest: transfer.expectedDigest, audience: "editors" });
  expect(await apply(completed.apply_with.args)).toMatchObject({ status: "refused" });
  expect(prompts).toBe(2);
  expect(saved).toEqual([dwg]);
});
