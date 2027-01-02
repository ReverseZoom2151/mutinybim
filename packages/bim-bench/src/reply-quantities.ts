import { z } from "zod";
import { parseToSI } from "@permitzip/bim-units";

// Extract a complete measurement from prose. All conversions, fractions and
// architectural lengths belong to the same parser used for model inputs.
const measurement = /(?<![\w.,+-])[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s+\d+\/\d+)?\s*(?:(?:ft|feet|')\s*-?\s*\d+(?:\.\d+|\s+\d+\/\d+)?\s*(?:inches|inch|in|")|(?:sq|cu)\.?\s*(?:ft|m)|(?:square|cubic)\s+(?:metres?|meters?|feet|foot)|(?:mm|cm|m|ft)(?:\^?[23]|²|³)?|feet|inches|inch|in|sf|["'])(?![\w²³^])/gi;

function inSI(text: string, kind: "length" | "area" | "volume"): number | undefined {
  const input = text.toLowerCase().replace(/(sq|cu)\./, "$1")
    .replace(/(square|cubic)\s+(metres?|meters?|feet|foot)/, (_: string, power: string, unit: string) =>
      (unit.startsWith("m") ? "m" : "ft") + (power === "square" ? "2" : "3"));
  try { return parseToSI(input, kind); } catch { return undefined; }
}

const requirements = z.array(z.strictObject({
  kind: z.enum(["length", "area", "volume"]),
  si: z.number().finite(),
  tolerance: z.number().nonnegative().finite(),
  after: z.array(z.string().trim().min(1)).nonempty().optional(),
})).nonempty();

/** Optional named subjects own the first measurement of the requested kind
 * following their name, up to the next subject. Unlabelled facts can occur
 * anywhere, e.g. a net area alongside its gross area and deductions. */
export function missingQuantities(spec: unknown, reply: string): string[] | null {
  const parsed = requirements.safeParse(spec);
  if (!parsed.success) return null;
  const subjects = new Map<string, number>();
  for (const [index, item] of parsed.data.entries()) {
    if (!item.after) continue;
    for (const name of item.after) {
      if (subjects.has(name.toLowerCase())) return null;
      subjects.set(name.toLowerCase(), index);
    }
  }
  const text = reply.replace(/[*_]/g, "").replace(/[′’]/g, "'").replace(/[″”]/g, '"');
  const escaped = [...subjects.keys()].sort((a, b) => b.length - a.length).map(s => s.replace(/[.*+?^$()|[\]\\]/g, "\\$&"));
  const markers = escaped.length ? [...text.matchAll(new RegExp("\\b(?:" + escaped.join("|") + ")\\b", "gi"))] : [];
  const missing: string[] = [];
  for (const [index, item] of parsed.data.entries()) {
    const parts = item.after === undefined ? [text] : markers.flatMap((m, i) =>
      subjects.get(m[0].toLowerCase()) === index ? [text.slice(m.index + m[0].length, markers[i + 1]?.index)] : []);
    const found = parts.some(part => {
      for (const m of part.matchAll(measurement)) {
        const value = inSI(m[0], item.kind);
        if (value === undefined) continue;
        if (Math.abs(value - item.si) <= item.tolerance + 1e-9) return true;
        if (item.after) return false;
      }
      return false;
    });
    if (!found) missing.push("missing " + (item.after?.[0] ?? item.kind) + " measurement in compatible units");
  }
  return missing;
}
