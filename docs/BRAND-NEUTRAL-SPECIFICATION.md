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
