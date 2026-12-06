// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { asElementId, type ModelState } from "../types";
import { COMPONENT_METRICS, componentCatalogDigest, componentConditionsSchema, reviewComponentRatings, type ComponentMetric, type PinnedComponentCatalog } from "./component-catalog";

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

const unitPosition = z.number().finite().min(0).max(1);
const region = z.strictObject({ x: unitPosition, y: unitPosition, width: unitPosition.positive(), height: unitPosition.positive() })
  .refine(({ x, y, width, height }) => x + width <= 1 && y + height <= 1);
const conditionScope = z.strictObject({
  format: z.literal("mutiny-submittal-applicability/v1"),
  previousDigest: digest, currentDigest: digest,
  checks: z.array(z.strictObject({
    itemKey: label, metric: z.enum(Object.keys(COMPONENT_METRICS) as ComponentMetric[]), conditions: componentConditionsSchema,
    requiredBounds: z.array(z.enum(["minimum", "typical", "maximum"])).min(1).max(3),
    anchor: observation.extend({ region, sourceLine: label }),
  })).min(1).max(80),
});
export type SubmittalApplicabilityScope = z.input<typeof conditionScope>;
export type PinnedSubmittalApplicabilityScope = { readonly scope: SubmittalApplicabilityScope; readonly digest: string };
export type SubmittalRevisionInput = {
  readonly pin: PinnedSupplierSubmittal; readonly catalog: PinnedComponentCatalog; readonly observed: readonly SubmittalPageObservation[];
};
export const submittalApplicabilityScopeDigest = (input: SubmittalApplicabilityScope): string => hash(conditionScope.parse(input));

/** Compare supplier packages against one exact saved native selection and retained review conditions. */
export function compareSupplierSubmittalRevisions(model: Pick<ModelState, "modelId" | "revision" | "elements">,
  previous: SubmittalRevisionInput, current: SubmittalRevisionInput, input: PinnedSubmittalApplicabilityScope, date: string) {
  const request = conditionScope.parse(input.scope);
  if (hash(request) !== input.digest || request.previousDigest !== previous.pin.digest || request.currentDigest !== current.pin.digest) {
    throw new Error("Open the exact supplier revisions named by the retained applicability scope.");
  }
  const old = reviewSupplierSubmittal(model, previous.pin, previous.catalog, previous.observed, date);
  const next = reviewSupplierSubmittal(model, current.pin, current.catalog, current.observed, date);
  if (old.submittal.id !== next.submittal.id || old.submittal.revision === next.submittal.revision) {
    throw new Error("Compare two distinct revisions of the same supplier package.");
  }
  const before = new Map(old.slots.map((slot) => [slot.id, slot]));
  const after = new Map(next.slots.map((slot) => [slot.id, slot]));
  const pageChanges = [...new Set([...before.keys(), ...after.keys()])].sort(order).map((id) => {
    const earlier = before.get(id), later = after.get(id);
    const status = !earlier ? "added" as const : !later ? "removed" as const
      : earlier.status !== "matched" || later.status !== "matched" ? "unresolved" as const
      : earlier.pageDigest !== later.pageDigest || earlier.role !== later.role ? "changed" as const
      : hash(pageFacts(earlier)) === hash(pageFacts(later)) ? "unchanged" as const : "same_page_bytes_new_source" as const;
    return { id, status, previous: earlier ?? null, current: later ?? null };
  });
  const byItem = new Map(next.equipment.map((item) => [item.itemKey, item]));
  const previousItems = new Map(old.equipment.map((item) => [item.itemKey, item]));
  const equipmentChanges = [...new Set([...previousItems.keys(), ...byItem.keys()])].sort(order).map((itemKey) => {
    const earlier = previousItems.get(itemKey) ?? null, later = byItem.get(itemKey) ?? null;
    const issues = new Set(later?.issues ?? []);
    const earlierIssues = new Set(earlier?.issues ?? []);
    return { itemKey, previous: earlier, current: later,
      clearedIssues: [...earlierIssues].filter((issue) => !issues.has(issue)),
      newIssues: [...issues].filter((issue) => !earlierIssues.has(issue)) };
  });
  const seen = new Set<string>();
  const applicability = request.checks.map((check) => {
    const item = byItem.get(check.itemKey), slot = after.get(check.anchor.slot);
    const common = { itemKey: check.itemKey, metric: check.metric, conditions: check.conditions, anchor: check.anchor };
    const fail = (status: "period_unconfirmed" | "selection_unresolved" | "visual_evidence_unresolved" | "rating_unresolved") => ({
      ...common, status, native: item?.selectedModel ?? [], evidence: null,
    });
    const checkKey = hash({ itemKey: check.itemKey, metric: check.metric, conditions: check.conditions });
    if (seen.has(checkKey) || new Set(check.requiredBounds).size !== check.requiredBounds.length) {
      throw new Error("Review each condition and required bound only once.");
    }
    seen.add(checkKey);
    if (next.validity.status !== "within_period") return fail("period_unconfirmed");
    if (!item || item.issues.length || !item.authoredVariant || !item.selectedModel.length) return fail("selection_unresolved");
    if (!slot || slot.role !== "datasheet" || slot.status !== "matched" || hash(pageFacts(slot)) !== hash(pageFacts(check.anchor))
      || !next.datasheets.some((sheet) => sheet.slot === slot.id && sheet.variantId === item.authoredVariant && sheet.pageMatched)) {
      return fail("visual_evidence_unresolved");
    }
    const reviewed = reviewComponentRatings(current.catalog, {
      variantId: item.authoredVariant, metrics: [check.metric], conditions: check.conditions, purpose: "design_comparison",
    });
    const field = reviewed.fields[0];
    const proof = field?.evidence.find((e) => e.basis !== "nameplate" && e.source.sourceLine === check.anchor.sourceLine
      && e.source.id === slot.source.id && e.source.revision === slot.source.revision && e.source.digest === slot.source.digest);
    if (field?.status !== "comparable" || !field.range || !proof || check.requiredBounds.some((key) => field.range?.[key] === null)) {
      return fail("rating_unresolved");
    }
    return { ...common, status: "reported_conditions_match" as const, native: item.selectedModel,
      evidence: { range: field.range, basis: proof.basis, receiptId: reviewed.receiptId } };
  });
  const body = {
    format: "mutiny-submittal-revision-comparison/v1" as const, private: true as const,
    model: next.model, previous: old.submittal, current: next.submittal, scopeDigest: input.digest, asOf: next.asOf,
    previousValidity: old.validity, currentValidity: next.validity, pageChanges, equipmentChanges, applicability,
    limits: ["The page region names where to look for evidence. It does not interpret or authenticate the pixels.",
      "A condition match compares reported measurements only. It does not certify the item, approve selection, or choose a replacement."],
  };
  return { ...body, receiptId: hash(body) };
}
export type SubmittalRevisionComparison = ReturnType<typeof compareSupplierSubmittalRevisions>;
