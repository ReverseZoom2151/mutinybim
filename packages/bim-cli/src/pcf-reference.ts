// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, MAX_PCF_BYTES, pcfReferenceObj, preparePcfReference } from "@permitzip/bim-kernel";
import type { MutinyIo } from "./cli";

type Io = Pick<MutinyIo, "readFile" | "writeNewFile" | "stdout" | "stderr">;
const usage = `mutiny source pcf inspect <original.pcf> --key <source-key> --revision <revision>
  mutiny source pcf pin <original.pcf> --key <source-key> --revision <revision> --accept <receipt-id> --out <new-packet.json>
  mutiny source pcf lines <pinned-packet.json> --out <new-linework.obj>
Pins only local reference evidence. Exports centreline geometry in source coordinates, not a native model.`;
const encode = (text: string) => new TextEncoder().encode(text);
const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export async function runPcfReference(args: readonly string[], io: Io): Promise<number> {
  const [action, file, ...params] = args;
  if (!action || ["help", "-h", "--help"].includes(action)) { io.stdout(usage); return 0; }
  const allowed = action === "inspect" ? ["key", "revision"] : action === "pin" ? ["key", "revision", "accept", "out"] : action === "lines" ? ["out"] : [];
  if (!allowed.length || !file || file.startsWith("--")) { io.stderr(usage); return 2; }
  const options = new Map<string, string>();
  const get = (key: string) => { const val = options.get(key); if (!val) throw new Error(`The PCF reference needs --${key}.`); return val; };
  try {
    for (let i = 0; i < params.length; i += 2) {
      const flag = params[i] ?? "", key = flag.slice(2), value = params[i + 1];
      if (!flag.startsWith("--") || !allowed.includes(key) || options.has(key) || !value || value.startsWith("--")) throw new Error(`Unknown or missing PCF option ${flag}.`);
      options.set(key, value);
    }
    if (action === "lines") {
      const bytes = await io.readFile(file);
      if (bytes.length > 3 * MAX_PCF_BYTES) throw new Error("The PCF reference packet is too large.");
      const packet: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!record(packet) || packet.schema !== "mutiny-pinned-pcf/v1" || !record(packet.receipt) || !record(packet.receipt.source)
        || typeof packet.original !== "string" || packet.original.length > Math.ceil(MAX_PCF_BYTES / 3) * 4) throw new Error("Choose an intact pinned PCF reference packet.");
      const receipt = preparePcfReference(Buffer.from(packet.original, "base64"), { key: packet.receipt.source.key, revision: packet.receipt.source.revision });
      if (canonicalJson(packet.receipt) !== canonicalJson(receipt)) throw new Error("The original PCF or the pinned reference receipt was changed.");
      if (!receipt.segments.length) throw new Error("There are no supported lines to display. Check source coverage.");
      if (!io.writeNewFile) throw new Error("Use a local host that can save to a new file without overwriting.");
      await io.writeNewFile(get("out"), encode(pcfReferenceObj(receipt)));
      io.stdout(json({ status: "reference-only", lines: receipt.segments.length, reference: receipt.id, frame: receipt.frame }));
      return 0;
    }
    const bytes = await io.readFile(file);
    const receipt = preparePcfReference(bytes, { key: get("key"), revision: get("revision") });
    if (action === "pin") {
      if (get("accept") !== receipt.id) throw new Error("The PCF bytes or revision changed. Review the exact reference first.");
      if (!io.writeNewFile) throw new Error("Use a local host that can save to a new file without overwriting.");
      await io.writeNewFile(get("out"), encode(json({ schema: "mutiny-pinned-pcf/v1", receipt, original: Buffer.from(bytes).toString("base64") })));
    }
    io.stdout(json(receipt));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
