# Brand-neutral component specification draft

An offer may include both a technical statement and private commercial data.
The documents kit only puts confirmed, typed performance ranges into the
draft. It cannot infer a required field, accept a nameplate rating as
design performance, or make a claim at a different operating point.

- Retain the private offer and the exact catalog variant with the originally
  cited source rows. Supporting documents must appear in the pinned offer.
- Have a reviewer map each required field to a catalog claim at the exact
  condition, name the required bounds, and cite the review. Pin this mapping
  to the retained offer revision. The kit checks the mapping, not the
  authority or signature behind the cited review.
- Call `documents.brandNeutralSpecification` for the public draft. It
  contains only generic field names, normalized measurements and a digest
  of that public payload. It excludes vendor, manufacturer, product ids,
  internal notes, commercial figures, private citations and their hashes.
- If an internal reviewer needs the source rows, call
  `documents.reviewNeutralSpecMapping` separately. Keep its receipt and the
  original script and offers private. This helper is not an access-control,
  release, de-identification or procurement approval workflow.

The `brand-neutral-spec` example reports a public draft without editing the
open model or issuing a specification.

## Checking a supplier substitution

Retain the public spec from the reviewed baseline offer before opening a proposed substitute. In this example the baseline has a tested range of 8 to 10 kW at 7 °C. An independent candidate with 8,000 to 10,000 W produces exactly the same public spec, even though its vendor, catalogue and citations are different. A verified 11 kW upper bound differs. An unconfirmed required upper bound stays unresolved.

1. Supply the original pins for both private offers, their catalogues, and the reviewed field mappings.
2. On the exact saved revision, retain the native part type version and IDs and versions of **all** its placed instances. Exclude planned placements. The script must declare reads of all model kinds so the result cannot be based on an incomplete count.
3. Build a `mutiny-supplier-substitution/v1` scope with these pins, the baseline public spec digest, and the declared project-internal audience. Retain the scope digest separately.
4. Run `documents.reviewSupplierSubstitution(ctx, baseline, candidate, retainedScope)` before any model edits. Read the resulting per-field statuses and exact placed count. It will refuse a different saved revision, a different type version, a partial count, or a changed scope that does not match the retained digest.
5. Keep the comparison receipt internal. The audience at this stage is a declaration recorded in the unchanged receipt, not a permission from the model server. If something must be shared, share the separately produced brand-neutral specification only.

Matching the cited component ratings does not establish installation fit, whole-system performance, contractual equivalence, or a decision authorizing substitution. The actual scripts and controls for this example are in `packages/bim-mcp/__tests__/brand-neutral-spec-example.test.ts`.
