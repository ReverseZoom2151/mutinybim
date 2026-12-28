// SPDX-License-Identifier: Apache-2.0
//
// The QC report (#3447): what was checked, what failed, and in its own section what could not be read (#3498).
// Written by this package; the schema is for readers (a later kit function that shows finished reports).

import { z } from "zod";

export const QC_REPORT_VERSION = 1;

const status = z.enum(["pass", "fail", "unknown"]);
const finding = z.looseObject({ testid: z.string().nullable(), what: z.string() });

export const qcReport = z.looseObject({
  version: z.number().int(),
  tool: z.literal("bim-computer-use qc"),
  mode: z.literal("read-only"),
  startedAt: z.string(),
  finishedAt: z.string(),
  target: z.looseObject({ page: z.string(), sheet: z.string() }),
  browser: z.string(),
  policyDigest: z.string().regex(/^[0-9a-f]{96}$/),
  outcome: z.enum(["pass", "fail", "unknown", "error"]),
  captures: z.array(z.looseObject({
    captureId: z.string(),
    scheme: z.enum(["light", "dark"]),
    width: z.number(),
    toolbarId: z.literal("ribbon-commands").optional(),
    part: z.enum(["viewport", "toolbar", "paper"]),
    file: z.string().nullable(),
    sha384: z.string().regex(/^[0-9a-f]{96}$/),
    bytes: z.number(),
  })),
  checks: z.array(z.looseObject({
    id: z.string(),
    scheme: z.enum(["light", "dark"]),
    width: z.number(),
    status,
    summary: z.string(),
    findings: z.array(finding),
    notRead: z.string().optional(),
  })),
  /** What could not be read or checked at all, in plain words. */
  notChecked: z.array(z.looseObject({ what: z.string(), why: z.string() })),
  pageErrors: z.array(z.looseObject({ source: z.string(), text: z.string() })),
  refusals: z.array(z.looseObject({ code: z.string(), detail: z.string() })),
});
export type QcReport = z.infer<typeof qcReport>;

/** The worst status wins; an unknown is never folded into a pass. */
export function overallOutcome(statuses: readonly ("pass" | "fail" | "unknown")[]): "pass" | "fail" | "unknown" {
  if (statuses.includes("fail")) return "fail";
  if (statuses.length === 0 || statuses.includes("unknown")) return "unknown";
  return "pass";
}
