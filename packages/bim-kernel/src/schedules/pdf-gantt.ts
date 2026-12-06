import { z } from "zod";
import { documentEvidenceSchema } from "../graph/document-evidence";

const pageLocator = documentEvidenceSchema.shape.locator.options[0].required({ region: true });
const meaningful = (max: number) => z.string().min(1).max(max).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const endpoint = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("pending"), locator: pageLocator }),
  z.strictObject({ state: z.literal("confirmed"), locator: pageLocator, date: z.iso.date(), reviewRef: meaningful(240) }),
]);
const source = documentEvidenceSchema.pick({ assetRef: true, digest: true });
const layoutSchema = z.strictObject({
  format: z.literal("mutiny-pdf-gantt-layout-v1"),
  source,
  rows: z.array(z.strictObject({
    id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u),
    label: meaningful(240),
    start: endpoint,
    endExclusive: endpoint,
  })).min(1).max(1_000),
});

export type PdfGanttReview = ReturnType<typeof reviewPdfGantt>;

/** Interpret explicit manual anchors as planned evidence. Does not read the PDF or verify a reviewer. */
export function reviewPdfGantt(raw: unknown) {
  const parsed = layoutSchema.safeParse(raw);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.join(".") || "layout";
    throw new Error(`Invalid PDF Gantt layout at ${path}. Each endpoint needs a page and region, and a confirmed endpoint needs an ISO date and review reference.`);
  }
  const layout = parsed.data;
  const seen = new Set<string>();
  const rows = layout.rows.map(({ id, label, start, endExclusive }) => {
    if (seen.has(id)) throw new Error(`PDF Gantt row ${id} is repeated.`);
    seen.add(id);
    const state = start.state === "pending" || endExclusive.state === "pending" ? "pending_endpoint" as const
      : start.date >= endExclusive.date ? "conflicting_dates" as const : "confirmed_interval" as const;
    return { id, label, start, endExclusive, state,
      planned: state === "confirmed_interval" && start.state === "confirmed" && endExclusive.state === "confirmed"
        ? { start: start.date, endExclusive: endExclusive.date } : null,
    };
  });
  return { format: "mutiny-pdf-gantt-review-v1" as const, plannedOnly: true as const, source: layout.source, rows };
}
