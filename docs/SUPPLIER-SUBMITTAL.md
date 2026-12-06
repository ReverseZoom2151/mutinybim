# Supplier submittal review

The documents kit can compare an authored cover summary, bill of materials
and equipment association against one exact saved model revision. It verifies
the selected part and type records, and retains the author’s association to
one exact rated component variant. It does not derive that association from
geometry or trust a part name as a manufacturer's model number.

Retain a separately pinned package map. Name each cover, bill, datasheet and
certification slot with its document revision, page number and page digest.
Supply observations made from the retained document and page bytes. The kit
compares those observations and groups only matching, byte-identical pages in
one view. Every original slot remains available, including missing or changed
ones. This feature does not extract claims from drawings or PDF text.

The review shows the declared validity period at the supplied review date,
datasheet revisions and claimed certificates. It never authenticates a
certificate, selects equipment or approves procurement. A mismatch is
reported with all of its competing rows and no winner. Keep the report
private with the source package.

Run the `supplier-submittal` example on the synthetic Showcase model to see
the duplicate views, differing cover and bill and exact selected part and
type. The review does not modify the model.

## Comparing supplier revisions

Use the same saved native selection for both packages so the comparison shows supplier changes, not unrelated model changes. Retain the package and catalogue pins and reopen the observed pages for both revisions. The comparison keeps each slot visible and distinguishes changed page bytes from the same bytes in a new source or page position. The equipment panel data identifies discrepancies that cleared and discrepancies that appeared.

For each required measurement, retain the exact datasheet page, observed page digest, normalized page rectangle, source row and rating conditions in a `mutiny-submittal-applicability/v1` scope. The rectangle tells the reviewer where to look. It does not interpret or authenticate the pixels. The catalogue claim must identify that same source row on the retained revision.

An expired or unstated package, an unresolved model/BOM selection, an unobserved datasheet or an incompatible test condition cannot produce a reported condition match. The result remains private and does not choose a product or verify a certification. See the worked `supplier-submittal` example and its core-tool tests.
