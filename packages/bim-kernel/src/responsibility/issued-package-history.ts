// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { revisionIssueArchiveBindingSchema } from "./revision-issue-index";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const line = (limit: number) => z.string().trim().min(1).max(limit).refine((value) => !/\p{Cc}/u.test(value));
const slot = z.string().regex(/^\d{4}$/).refine((value) => Number(value) > 0);
const predecessorSchema = z.object({ slot, receipt: digest }).strict();
export const issuedPackageScopeSchema = z.object({
  series: id, issueName: line(120), issuer: id,
  distribution: z.object({ purpose: line(160), recipientGroups: z.array(line(100)).min(1).max(16).readonly() }).strict(),
  supersedes: predecessorSchema.optional(),
}).strict();
export type IssuedPackageScope = z.infer<typeof issuedPackageScopeSchema>;
export type IssuedPackagePredecessor = z.infer<typeof predecessorSchema>;

/** Review scope shared by script and local archive. It cannot grant access, send, or certify an issue. */
export function issuedPackageScopePlan(input: IssuedPackageScope) {
  const parsed = issuedPackageScopeSchema.parse(input);
  const groupKeys = parsed.distribution.recipientGroups.map((label) => label.toLowerCase());
  if (new Set(groupKeys).size !== groupKeys.length) throw new Error("Name each distribution group once.");
  if (parsed.supersedes?.slot === "9999") throw new Error("This history has no additional issue slots.");
  const next = parsed.supersedes ? Number(parsed.supersedes.slot) + 1 : 1;
  return {
    scope: parsed, slot: String(next).padStart(4, "0"), standing: "scope_only_not_issued" as const,
  };
}

const file = z.object({
  path: z.string().regex(/^(?:handoff\/(?:manifest\.json|approval\.json|revision-index\.json|handoff\.pdf|page-[1-9]\d{0,2}\.pdf)|verification\/(?:packet\/original\.(?:bin|json)|review\/report\.(?:bin|json)|(?:author|verifier)\.json))$/),
  bytes: z.number().int().positive(), digest,
}).strict();
export const issuedPackageIndexSchema = z.object({
  schema: z.literal("issued-package-index/v1"), slot, scope: issuedPackageScopeSchema,
  projectId: id, modelId: id, modelRevision: z.number().int().nonnegative(), discipline: id,
  packageReceipt: digest, originalReceipt: digest, reportReceipt: digest,
  original: z.object({ digest, bytes: z.number().int().positive(), revision: id }).strict(),
  sources: z.array(z.object({
    key: line(200), revision: line(200), digest, page: z.number().int().positive().optional(),
    mark: line(200).optional(), discipline: line(200), name: line(200),
  }).strict()).min(1).max(256).readonly(),
  sheets: z.array(z.object({
    id: line(200), number: line(200), title: line(200), page: z.number().int().positive(),
  }).strict()).min(1).max(256).readonly(),
  approvals: z.object({
    handoffReviewer: id, originalAuthor: id, independentVerifier: id, originalScope: line(250),
  }).strict(),
  files: z.array(file).min(10).max(266).readonly(),
  revisionIssue: revisionIssueArchiveBindingSchema.optional(),
}).strict();
export type IssuedPackageIndex = z.infer<typeof issuedPackageIndexSchema>;

/** The issuer's signature binds all exact paths/bytes, review scope and the predecessor. */
export function issuedPackageIndexBytes(input: IssuedPackageIndex): Uint8Array {
  const index = issuedPackageIndexSchema.parse(input);
  if (issuedPackageScopePlan(index.scope).slot !== index.slot) throw new Error("The issue slot does not follow its declared predecessor.");
  if (index.approvals.originalAuthor === index.approvals.independentVerifier) throw new Error("The independent verifier must differ from the original author.");
  if (new Set(index.files.map(({ path }) => path)).size !== index.files.length) throw new Error("An issue cannot repeat a file path.");
  if (Boolean(index.revisionIssue) !== index.files.some(({ path }) => path === "handoff/revision-index.json")) {
    throw new Error("The changed drawing index is missing its exact issue history binding.");
  }
  return canonicalBytes(index);
}

export function identifyIssuedPackage(input: IssuedPackageIndex) {
  const bytes = issuedPackageIndexBytes(input);
  return { bytes, receipt: payloadDigest(bytes) };
}
