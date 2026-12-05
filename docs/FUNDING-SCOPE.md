# Review funding scope on a saved model

The estimate, funding map and model revision are different inputs. Use exact
saved versions of all three. Store the funding map digest alongside that
input, and keep the original authority documents independently. A cited row
or content hash is not a signature, adjudication or award.

Map each exact estimate row to a work breakdown and funding scope. Record a
declared eligible, declared ineligible or unreviewed status explicitly.
Leave incomplete rows unclassified. For a native row use its exact takeoff
key, contributor IDs and versions. Quantity is taken from those contributors
only, in the existing takeoff unit. For a procurement-only row use a stable
item key and no model references.

An optional reviewed axis line flags a cost or quantity that spans it.
Available model bounds can show a crossing or unavailable coverage. This
doesn't establish the boundary's legal status or split any amount, measure,
or physical element. Represent an assessed split by supplying separately
audited rows.

Use the read-only `cost.reviewFunding` helper. Declare the native records,
their type records and levels to read, and run before proposing changes. The starter example
`npm run example -- funding-scope` shows the exact receipt and two outcomes.
Showcase G-902 displays a synthetic spatial split, procurement-only work and
an unclassified line without putting amounts in the model.
