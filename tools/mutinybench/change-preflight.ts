import { createHash } from "node:crypto";
import { MAY_CHANGE_FORMS, unreadableMayChange } from "./check";
import type { BenchRequest } from "./plan";

// Frozen, published probes predate the grammar. Never grandfather a new
// rule by file name or request id. Only normalize checkout line endings.
const historicalBanks = new Set([
  "e4def214102f717dea9337bff20eeb20bb4df910cb00d921b6e713a0939096a6", // pilot
  "3e71eafb05261e9080aa742281330cb556be44c9f70c7b670fc6dd59a2a57d86", // v2
  "37d83a7923684128c2665f4e2d4f58828326c07a1fbd018ff38e96fe8c73bbb2", // v3
  "e0489af56e2aaa3a88beaf07dcf5894e662a7e4f50028c7abd82d3ecd46cacf5", // v3 as reworded in #1551
]);

/** Call after parsing the same text. Do not copy private prompt or rule text into run logs. */
export function checkChangeRules(text: string, requests: readonly BenchRequest[], log: (message: string) => void): boolean {
  const problems = unreadableMayChange(requests);
  if (!problems.length) return true;
  const lines: number[] = [];
  text.split(/\r?\n/).forEach((line, i) => { if (line.trim()) lines.push(i + 1); });
  const byId = new Map(requests.map((r, i) => [r.id, lines[i]]));
  const historical = historicalBanks.has(createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex"));
  log(historical ? "Historical probes with unchecked may_change rules:" : "Cannot start. Unreadable may_change rules:");
  for (const id of new Set(problems.map((p) => p.id))) log("Line " + byId.get(id) + " (" + id + "): check may_change.");
  for (const form of MAY_CHANGE_FORMS) log("  " + form);
  log("Use mutinybench lint --requests <file> locally to inspect the rule text.");
  return historical;
}
