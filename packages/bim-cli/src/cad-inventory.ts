// SPDX-License-Identifier: Apache-2.0
import { inventoryDxfAnnotations, MAX_DRAWING_BYTES, type DrawingIntakeReceipt } from "@permitzip/bim-kernel";
import type { MutinyIo } from "./cli";

export const CAD_INVENTORY_USAGE = "mutiny cad inventory <original.dxf> --receipt <receipt.json> [--json]\n  mutiny cad inventory --stored-drawing <drawing-*.json> [--json]";
type Io = Pick<MutinyIo, "readFile" | "stdout" | "stderr">;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readReceipt(value: unknown): DrawingIntakeReceipt {
  if (!isRecord(value) || !isRecord(value.source) || !Array.isArray(value.features)) throw new Error("Select an intact pinned drawing receipt.");
  return value as unknown as DrawingIntakeReceipt;
}

export async function runCadInventory(args: readonly string[], io: Io): Promise<number> {
  if (args.length === 0 || (args.length === 1 && ["--help", "-h", "help"].includes(args[0] ?? ""))) {
    io.stdout(CAD_INVENTORY_USAGE);
    return 0;
  }
  const json = args.includes("--json");
  const tokens = args.filter((arg) => arg !== "--json");
  if (args.length - tokens.length > 1 || !(tokens.length === 2 && tokens[0] === "--stored-drawing" && !tokens[1]?.startsWith("--")
    || tokens.length === 3 && !tokens[0]?.startsWith("--") && tokens[1] === "--receipt" && !tokens[2]?.startsWith("--"))) {
    io.stderr(CAD_INVENTORY_USAGE);
    return 2;
  }
  try {
    const readJson = async (path: string): Promise<unknown> => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await io.readFile(path))) as unknown;
    let receipt: DrawingIntakeReceipt, bytes: Uint8Array;
    if (tokens[0] === "--stored-drawing") {
      const file = await readJson(tokens[1]!);
      if (!isRecord(file) || typeof file.bytes !== "string" || file.bytes.length > Math.ceil(MAX_DRAWING_BYTES / 3) * 4) {
        throw new Error("This is not a supported stored drawing.");
      }
      receipt = readReceipt(file.receipt);
      bytes = Buffer.from(file.bytes, "base64");
    } else {
      receipt = readReceipt(await readJson(tokens[2]!));
      bytes = await io.readFile(tokens[0]!);
    }
    const report = inventoryDxfAnnotations(receipt, bytes);
    const manual = report.entries.filter((entry) => entry.disposition === "manual-review");
    io.stdout(json ? JSON.stringify(report, null, 2) : [
      `Drawing ${report.source.key}, revision ${report.source.revision} (${report.source.digest})`,
      ...Object.entries(report.counts).map(([family, count]) => `  ${family}: ${count}`),
      ...(manual.length ? ["Manual review in the authoring application:", ...manual.map((entry) =>
        `  ${entry.dxfKind} in ${entry.layout ?? entry.block ?? entry.space}, DXF line ${entry.line}${entry.handle ? ` (handle ${entry.handle})` : ""}`)] : []),
      ...report.coverage.warnings,
    ].join("\n"));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
