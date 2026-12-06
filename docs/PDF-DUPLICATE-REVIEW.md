# Review possible duplicate PDF evidence across sources

The script kit can compare an explicit pair of accepted measurements on
different saved PDF placements. It checks full-file digests and page
extents from authorized sources you reopened, then verifies two authored
shared controls against the saved placements on one model level. It does
not move pages to make them agree.

The pair can include different files or separately retained revisions of
the same file. Each retains its identity in the receipt. An identical
count pick or overlap between occupied area outlines is only a possible
duplicate. A positive shared collinear span can also flag two length traces,
including reversed or differently segmented traces. A point crossing,
endpoint touch, or nearby parallel trace is not a shared length. Holes,
touching boundaries and merely nearby picks are not filled overlap or
coincident picks. Wrong bindings, unsupported geometry
and failed registration are not checked.

This report never adds, subtracts or combines quantities. It does not
choose a revision, edit acceptance, change exported totals or record a
new measurement. Continue to make scope decisions separately.

Use the pdf-duplicate-review example with two saved accepted rows and
your independently reopened file observations. The script cannot open
source files itself.

## Save and reopen a scope decision

Use the same selected two accepted rows, independently reopened PDF page
observations and shared model controls. State both item scope IDs, a reason,
and whether the scopes are the same, distinct or unresolved. Similar labels
and coincident coordinates never select a disposition. A same-scope decision
requires matching IDs and supported common geometry. Different quantity kinds
can be reviewed separately, but are never compared geometrically.

Save the returned decision object as local JSON. In the editor, use **Quantity
handoff → PDF measurements → Reopen a PDF duplicate decision**. It uses the
current acknowledged saved model and reopens exactly the two authorized PDF
pages. Scripts can instead pass the retained receipt and fresh observations to
the reopen helper. A changed source, page extent, retained measurement or
level withholds the decision. Unrelated saved edits do not rewrite it.

This is an advisory integrity receipt, not a signature, approval, issue or
model edit. All amounts and takeoff outputs stay separate and unchanged.
