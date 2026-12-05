// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { asElementId, type ModelState } from "../types";
import { componentCatalogDigest, type PinnedComponentCatalog } from "./component-catalog";

const label = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const source = z.strictObject({ id: label, revision: label, digest });
const pin = z.strictObject({ elementId: label, elementVersion: z.number().int().nonnegative(), typeId: label, typeVersion: z.number().int().nonnegative() });
const page = z.strictObject({ id: label, role: z.enum(["cover", "bill_of_materials", "datasheet", "certification", "other"]),
  source, page: z.number().int().min(1).max(100_000), pageDigest: digest });
const quoted = z.strictObject({ itemKey: label, variantId: label, quantity: z.number().int().positive().max(10_000), slot: label, row: label });
const selected = z.strictObject({ itemKey: label, variantId: label, elements: z.array(pin).min(1).max(250) });
const submittal = z.strictObject({
  format: z.literal("mutiny-submittal/v1"), id: label, revision: label, catalogDigest: digest,
  model: z.strictObject({ id: label, revision: z.number().int().nonnegative() }),
  validity: z.strictObject({ from: z.iso.date(), through: z.iso.date() }).nullable(),
  slots: z.array(page).min(1).max(200), cover: z.array(quoted).max(80), bill: z.array(quoted).max(80), selected: z.array(selected).max(80),
  datasheets: z.array(z.strictObject({ slot: label, variantId: label, datasheetRevision: label })).max(80),
  claimedCertifications: z.array(z.strictObject({ slot: label, variantId: label, scheme: label, reference: label })).max(80),
});
const observation = z.strictObject({ slot: label, source, page: z.number().int().positive(), pageDigest: digest });
export type SupplierSubmittal = z.input<typeof submittal>;
export type PinnedSupplierSubmittal = { readonly submittal: SupplierSubmittal; readonly digest: string };
export type SubmittalPageObservation = z.input<typeof observation>;
const hash = (value: object) => payloadDigest(canonicalBytes(value));
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
type SourceDocument = z.output<typeof source>;
const pageFacts = ({ source, page, pageDigest }: { source: SourceDocument; page: number; pageDigest: string }) => ({ source, page, pageDigest });
export const supplierSubmittalDigest = (input: SupplierSubmittal): string => hash(submittal.parse(input));

type SubmittalIssue = "missing_cover" | "missing_bill" | "missing_selection" | "cover_unverified" | "bill_unverified"
  | "variant_unknown" | "variant_mismatch" | "quantity_mismatch" | "selected_model_mismatch" | "datasheet_unverified";

/** Pin explicitly selected existing parts and their types without inferring an equipment variant. */
export function submittalSelectionBasis(model: Pick<ModelState, "modelId" | "revision" | "elements">, ids: readonly string[]) {
  const parsed = z.array(label).max(250).parse(ids);
  if (new Set(parsed).size !== parsed.length) throw new Error("Give each selected model part once.");
  const elements = parsed.map((elementId) => {
    const element = model.elements[asElementId(elementId)];
    const type = element?.kind === "part" ? model.elements[element.typeId] : undefined;
    if (element?.kind !== "part" || type?.kind !== "part_type") throw new Error("Give selected parts and read their saved types.");
    return { elementId, elementVersion: element.version, typeId: element.typeId, typeVersion: type.version };
  });
  return { model: { id: model.modelId, revision: model.revision }, elements };
}
export type SubmittalSelectionBasis = ReturnType<typeof submittalSelectionBasis>;

/** Re-open scoped package evidence and compare it with exact saved model selections. Never pick a replacement or certify a claim. */
export function reviewSupplierSubmittal(model: Pick<ModelState, "modelId" | "revision" | "elements">,
  pinned: PinnedSupplierSubmittal, catalog: PinnedComponentCatalog, observed: readonly SubmittalPageObservation[], date: string) {
  const input = submittal.parse(pinned.submittal), asOf = z.iso.date().parse(date);
  if (hash(input) !== pinned.digest || input.catalogDigest !== catalog.digest || componentCatalogDigest(catalog.catalog) !== catalog.digest) {
    throw new Error("Use the exact retained submittal and rating catalog revisions.");
  }
  if (model.modelId !== input.model.id || model.revision !== input.model.revision) throw new Error("Open the exact saved revision named by this submittal.");
  if (input.validity && input.validity.from > input.validity.through) throw new Error("The declared validity period ends before it starts.");
  const validity = !input.validity ? "unstated" : asOf < input.validity.from ? "not_yet_valid" : asOf > input.validity.through ? "expired" : "within_period";
  const observedBySlot = new Map<string, SubmittalPageObservation>();
  const slots = new Map(input.slots.map((slot) => [slot.id, slot]));
  if (slots.size !== input.slots.length) throw new Error("Give each package page slot a separate identity.");
  for (const artifact of z.array(observation).max(200).parse(observed)) {
    if (!slots.has(artifact.slot) || observedBySlot.has(artifact.slot)) throw new Error("Give at most one observation for each named package slot.");
    observedBySlot.set(artifact.slot, artifact);
  }
  const matched = new Set<string>(), grouped = new Map<string, string[]>();
  const slotEvidence = input.slots.map((slot) => {
    const observed = observedBySlot.get(slot.id) ?? null;
    const status = !observed ? "missing" : hash(pageFacts(slot)) === hash(pageFacts(observed)) ? "matched" : "changed";
    if (status === "matched") {
      matched.add(slot.id);
      const members = grouped.get(slot.pageDigest) ?? [];
      members.push(slot.id);
      grouped.set(slot.pageDigest, members);
    }
    return { ...slot, status, observed };
  });
  const requiresRole = (id: string, role: z.output<typeof page>["role"]) => {
    if (slots.get(id)?.role !== role) throw new Error("Cite an existing slot with the expected package role.");
    return matched.has(id);
  };
  const views = [...grouped].map(([pageDigest, slotIds]) => ({ pageDigest, representative: slotIds[0]!, slotIds }));
  const indexed = <T extends { itemKey: string }>(rows: T[]) => {
    const byKey = new Map(rows.map((row) => [row.itemKey, row]));
    if (byKey.size !== rows.length) throw new Error("Give each equipment item a distinct key within each source.");
    return byKey;
  };
  const cover = indexed(input.cover), bill = indexed(input.bill), selection = indexed(input.selected);
  const variantIds = new Set(catalog.catalog.variants.map((variant) => variant.id));
  const selectedIds = new Set<string>();
  const datasheets = input.datasheets.map((record) => ({ ...record, pageMatched: requiresRole(record.slot, "datasheet"), variantKnown: variantIds.has(record.variantId) }));
  const datasheetVariants = new Set(datasheets.filter((row) => row.pageMatched && row.variantKnown).map((row) => row.variantId));
  const claims = input.claimedCertifications.map((record) => ({ ...record, pageMatched: requiresRole(record.slot, "certification"),
    variantKnown: variantIds.has(record.variantId), certificationVerified: false as const }));
  const equipment = [...new Set([...cover.keys(), ...bill.keys(), ...selection.keys()])].sort(order).map((itemKey) => {
    const fromCover = cover.get(itemKey) ?? null, fromBill = bill.get(itemKey) ?? null, fromSelection = selection.get(itemKey) ?? null;
    const issues: SubmittalIssue[] = [];
    if (!fromCover) issues.push("missing_cover");
    else if (!requiresRole(fromCover.slot, "cover")) issues.push("cover_unverified");
    if (!fromBill) issues.push("missing_bill");
    else if (!requiresRole(fromBill.slot, "bill_of_materials")) issues.push("bill_unverified");
    if (!fromSelection) issues.push("missing_selection");
    const variants = [fromCover?.variantId, fromBill?.variantId, fromSelection?.variantId].filter((v): v is string => v !== undefined);
    if (variants.some((variant) => !variantIds.has(variant))) issues.push("variant_unknown");
    if (new Set(variants).size > 1) issues.push("variant_mismatch");
    const quantities = [fromCover?.quantity, fromBill?.quantity, fromSelection?.elements.length].filter((n): n is number => n !== undefined);
    if (new Set(quantities).size > 1) issues.push("quantity_mismatch");
    if (variants.some((variant) => !datasheetVariants.has(variant))) issues.push("datasheet_unverified");
    const selectedModel = fromSelection?.elements.map((row) => {
      if (selectedIds.has(row.elementId) || selectedIds.size >= 250) throw new Error("Give distinct selected model parts, up to 250 in one review.");
      selectedIds.add(row.elementId);
      const element = model.elements[asElementId(row.elementId)];
      const type = element?.kind === "part" ? model.elements[element.typeId] : undefined;
      const matches = element?.kind === "part" && element.version === row.elementVersion
        && element.typeId === row.typeId && type?.kind === "part_type" && type.version === row.typeVersion;
      return { ...row, matches };
    }) ?? [];
    if (selectedModel.some((row) => !row.matches)) issues.push("selected_model_mismatch");
    return { itemKey, cover: fromCover, bill: fromBill, authoredVariant: fromSelection?.variantId ?? null, selectedModel, issues, chosenVariant: null };
  });
  const body = { format: "mutiny-submittal-review/v1" as const, private: true as const, model: input.model,
    submittal: { id: input.id, revision: input.revision, digest: pinned.digest }, catalogDigest: catalog.digest, asOf,
    validity: { period: input.validity, status: validity }, slots: slotEvidence, views, datasheets, claimedCertifications: claims, equipment,
    limits: ["The variant-to-model association is authored. The review only verifies the selected model records and compares the stated sources.",
      "A page matches its supplied byte observation. Certification, design suitability and purchase decisions remain unverified."],
  };
  return { ...body, receiptId: hash(body) };
}
export type SupplierSubmittalReview = ReturnType<typeof reviewSupplierSubmittal>;
