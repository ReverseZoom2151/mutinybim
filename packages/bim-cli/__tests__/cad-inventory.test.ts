/** @jest-environment node */
import { intakeDrawing } from "@permitzip/bim-kernel";
import { runMutiny, type MutinyIo } from "../src/cli";

test("local CAD inventory locates an unread table with either exact pin form and never writes", async () => {
  const text = [
    0, "SECTION", 2, "ENTITIES", 0, "TEXT", 1, "Private instructions in drawing", 0, "ACAD_TABLE", 5, "AE", 410, "Sheet 2", 67, 1,
    0, "ENDSEC", 0, "EOF", "",
  ].join("\n");
  const bytes = Buffer.from(text);
  const source = { key: "P/A02", name: "Synthetic", revision: "1", status: "current", discipline: "architecture", format: "dxf" } as const;
  const receipt = await intakeDrawing({ source, bytes }, { async savePinnedDrawing() {} });
  const files = new Map([
    ["source.dxf", bytes], ["changed.dxf", Buffer.from(text.replace("AE", "FE"))], ["receipt.json", Buffer.from(JSON.stringify(receipt))],
    ["stored.json", Buffer.from(JSON.stringify({ receipt, bytes: bytes.toString("base64"), references: [] }))],
  ]);
  const writeFile = jest.fn(), writeNewFile = jest.fn();
  const run = async (...argv: string[]) => {
    const out: string[] = [], err: string[] = [];
    const io: MutinyIo = {
      repoRoot: ".", async readFile(path) { if (!files.has(path)) throw new Error("Missing file"); return files.get(path)!; },
      async readFileIfExists(path) { return files.get(path) ?? null; },
      writeFile, writeNewFile, stdout: (value) => out.push(value), stderr: (value) => err.push(value),
    };
    return { code: await runMutiny(["cad", "inventory", ...argv], io), out: out.join("\n"), err: err.join("\n") };
  };
  const report = await run("source.dxf", "--receipt", "receipt.json");
  expect(report).toMatchObject({ code: 0, out: expect.stringContaining("ACAD_TABLE in Sheet 2, DXF line 9 (handle AE)") });
  expect(report.out).not.toContain("Private instructions");
  const json = await run("--stored-drawing", "stored.json", "--json");
  expect(json.code).toBe(0);
  expect(JSON.parse(json.out)).toMatchObject({ counts: { table: 1, text: 1 }, source: { ref: receipt.id } });
  expect(await run("changed.dxf", "--receipt", "receipt.json")).toMatchObject({ code: 1, err: expect.stringContaining("exact original DXF") });
  expect(await run("source.dxf", "--json", "--json", "--receipt", "receipt.json")).toMatchObject({ code: 2, out: "" });
  expect(writeFile).not.toHaveBeenCalled();
  expect(writeNewFile).not.toHaveBeenCalled();
});
