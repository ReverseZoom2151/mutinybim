# Review the basis of a native route

Use `routes.reviewBasis(ctx, input)` before staging any edits. Give the
exact saved model ID and revision, the system ID, the native members you want
to review and their intentional open ends. The report keeps the native graph
result separate from the dimensional records it can actually read.

On Showcase sheet **M-152**, use the `data-hall-route-review` reference
example with `review_basis_only: true`, the current model revision and the
saved route prefix and system ID. For example, `show-hall-supply` is both the
prefix and system ID for the synthetic cooling supply. Omit review-only mode
only when seeding the synthetic route fixture through the ordinary preview
and approval path.

The cooling supply’s named size resolves to the registered material,
schedule, nominal size, outside and inside diameters, wall thickness and
listed end types. The record carries the exact supplier pack/version when
known, the registry row ID and a fingerprint of the reported data. A material
default is labelled separately. The review does not use a model’s fallback
material, nearest nominal or drawing size as evidence for a missing exact row.

For the cable tray and busway coordination routes, the native service and
fitting family can be identified, but there is no corresponding stock product
in these registries. A drawn path and connected graph do not establish stock
lengths, part numbers, load/fault ratings, working pressure, availability or
installation readiness. A dimensional standard is not a vendor nameplate or
a procurement specification.

Use the optional `expectedBasis` to recheck the same report. A changed model
revision, selected route or fingerprint is reported without treating the new
record as the earlier one. This is a local read, not an engineering calculation,
manufacturer approval, clearance check or fabrication release.
