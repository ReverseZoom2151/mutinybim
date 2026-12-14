// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildDeliverableMatrix, buildPhaseReadiness, parseDigest, type DeliverableEvidence, type DeliverableTemplate,
  type ModelState, type PhaseReadinessEvidence, type PhaseReadinessPlan, issueVariantSnapshotPin, type IssueVariantSelection } from "@permitzip/bim-kernel";
import { prepareIssueVariants } from "@permitzip/bim-sheets";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";

export const ISSUE_VARIANTS_USAGE = `mutiny variants pin <model.json>
mutiny variants prepare <model.json> --spec <variants.json> --snapshot <digest> --out <new-directory>
  [--phase-review <review.json> [--phase-input <receipt-ref> <file>]...]
  Prepare two review PDFs and exact receipts locally. No issue or signature is made.
`;

interface PhaseReview {
  readonly template: DeliverableTemplate;
  readonly plan: PhaseReadinessPlan;
  readonly deliveries?: DeliverableEvidence;
  readonly readiness?: PhaseReadinessEvidence;
  readonly phaseId: string;
  readonly basisDigest: string;
}

// Only the operator's explicit command-line arguments can select files to read.
// The supplied JSON cannot resolve a signature or substitute a stored ready flag.
async function checkPhase(model: ModelState, review: PhaseReview, inputs: ReadonlyMap<string, string>, io: Pick<MutinyIo, "readFile">) {
  const matrix = buildDeliverableMatrix(model, review.template, review.deliveries);
  const report = buildPhaseReadiness(matrix, review.plan, { ...review.readiness, asOf: new Date().toISOString() });
  const selected = report.rows.find(row => row.id === review.phaseId);
  if (!selected) throw new Error("Choose a phase declared by the reviewed plan.");
  const included = new Set([selected.id]);
  for (const id of included) {
    const phase = review.plan.phases.find(row => row.id === id)!;
    for (const dependency of phase.prerequisites ?? []) included.add(dependency.phaseId);
  }
  if (selected.state !== "ready") {
    const reasons = report.rows.filter(row => included.has(row.id) && row.blockers.length)
      .map(row => ({ phaseId: row.id, blockers: row.blockers }));
    throw new Error("Phase preparation blocked. " + JSON.stringify(reasons));
  }
  if (!selected.basisDigest || selected.basisDigest !== review.basisDigest) throw new Error("Phase basis changed. Review the current inputs again.");
  const refs = new Set<string>();
  for (const phase of review.plan.phases) {
    if (!included.has(phase.id)) continue;
    for (const scope of phase.deliverables) {
      const row = matrix.rows.find(r => r.phase === scope.phase && r.discipline === scope.discipline && r.deliverable === scope.deliverable);
      const receipt = row?.receipt;
      if (!receipt) continue; // An allowed waiver may cover an absent file.
      const path = inputs.get(receipt.receiptRef);
      if (!path) throw new Error("Provide --phase-input for the receipt " + receipt.receiptRef);
      refs.add(receipt.receiptRef);
      const pin = parseDigest(receipt.artifact.digest);
      if (!pin || createHash(pin.alg).update(await io.readFile(path)).digest("hex") !== pin.hex) {
        throw new Error("Changed phase input. Renew the review for " + receipt.receiptRef);
      }
    }
  }
  if (refs.size !== inputs.size) throw new Error("Supply only current inputs for the selected phase and prerequisites.");
  return { phaseId: selected.id, basisDigest: selected.basisDigest };
}

const decode = new TextDecoder("utf-8", { fatal: true });

export async function runIssueVariantsCommand(args: readonly string[], io: Pick<MutinyIo, "readFile" | "stdout" | "stderr">): Promise<number> {
  const [action, sourcePath, ...flags] = args;
  if (action === "--help" || action === "help") { io.stdout(ISSUE_VARIANTS_USAGE); return 0; }
  if (!sourcePath || sourcePath.startsWith("--") || (action !== "pin" && action !== "prepare")) throw new Error(ISSUE_VARIANTS_USAGE);
  const inputs = new Map<string, string>();
  const values = new Map<string, string>();
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i] ?? "";
    const value = flags[i + 1];
    if (action === "prepare" && flag === "--phase-input") {
      const path = flags[i + 2];
      if (!value || value.startsWith("--") || inputs.has(value) || !path || path.startsWith("--")) throw new Error(ISSUE_VARIANTS_USAGE);
      inputs.set(value, path);
      i++;
      continue;
    }
    if (action !== "prepare" || !["--snapshot", "--spec", "--out", "--phase-review"].includes(flag) || values.has(flag) || !value || value.startsWith("--")) throw new Error(ISSUE_VARIANTS_USAGE);
    values.set(flag, value);
  }
  const model = parseModelFile(decode.decode(await io.readFile(sourcePath)), sourcePath);
  const pin = issueVariantSnapshotPin(model);
  if (action === "pin") {
    io.stdout(JSON.stringify({ revision: model.revision, snapshot: pin }, null, 2) + "\n");
    return 0;
  }
  const expected = values.get("--snapshot");
  const spec = values.get("--spec");
  const output = values.get("--out");
  if (!expected || !spec || !output) throw new Error(ISSUE_VARIANTS_USAGE);
  if (pin !== expected) throw new Error("The saved model no longer matches the retained snapshot. Review both variants again.");
  const selections: unknown = JSON.parse(decode.decode(await io.readFile(spec)));
  if (!Array.isArray(selections) || selections.length !== 2) throw new Error("Give two variant selection objects in one JSON array.");
  const reviewPath = values.get("--phase-review");
  if (inputs.size && !reviewPath) throw new Error(ISSUE_VARIANTS_USAGE);
  const reviewText = reviewPath ? decode.decode(await io.readFile(reviewPath)) : undefined;
  const review = reviewText ? JSON.parse(reviewText) as PhaseReview : undefined;
  if (reviewPath && !review) throw new Error("Supply a phase review with a pinned basis.");
  if (review) await checkPhase(model, review, inputs, io);
  const prepared = await prepareIssueVariants(model, expected, selections as readonly IssueVariantSelection[]);
  // No output directory if the files, model or waiver window changed during rendering.
  if (reviewPath && decode.decode(await io.readFile(reviewPath)) !== reviewText) {
    throw new Error("Phase review changed during preparation. Check the current evidence again.");
  }
  const phase = review ? await checkPhase(model, review, inputs, io) : undefined;
  if (phase && issueVariantSnapshotPin(parseModelFile(decode.decode(await io.readFile(sourcePath)), sourcePath)) !== expected) {
    throw new Error("The model changed during preparation. Review the current snapshot again.");
  }
  await mkdir(output, { mode: 0o700 });
  for (const artifact of prepared) {
    const destination = join(output, artifact.receipt.id);
    await mkdir(destination, { mode: 0o700 });
    await writeFile(join(destination, artifact.receipt.pdf.file), artifact.pdf, { flag: "wx", mode: 0o600 });
    await writeFile(join(destination, "receipt.json"), artifact.receiptBytes, { flag: "wx", mode: 0o600 });
  }
  io.stdout(JSON.stringify({ status: "prepared_not_issued", snapshot: pin, ...(phase ? { phase } : {}),
    variants: prepared.map((artifact) => ({ id: artifact.receipt.id, receipt: artifact.receiptDigest, pages: artifact.receipt.pages.length })) }, null, 2) + "\n");
  return 0;
}
