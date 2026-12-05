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
