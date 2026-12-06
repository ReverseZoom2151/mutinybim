# Synthetic fire-door record discrepancy witness

This on-demand fixture depends on the saved-source receipt in FIRE-02. Run it
from the repository root with installed dependencies.

```sh
node --import tsx benchmarks/fire-door-synthetic/verify-discrepancy-provenance.mts
```

The fixture saves and reopens exact native model records before reading them.
It deliberately includes two doors with the same mark, but only the chosen
native ID can appear in the report. The output shows that door's version,
itemized schedule row, saved source rule, model and design records, and exact
closure-table row. An in-memory four-page synthetic reference PDF is reopened
and its digest and page locators verified. No licensed rule text is included.

Three independent planted changes test different evidence paths.

- A native door downgrade leaves the model-reference record, design record,
  selected rule and closure entry unchanged. Only the model comparison differs.
- A different saved rule pointer selects a real frozen fixture rule from the
  wrong synthetic edition, while values agree. Only the pointer comparison
  differs. FIRE-02 also leaves the source not checked for that edition.
- A changed authored design value disagrees with the separate saved model
  baseline, while the actual door still matches that baseline. Only the
  design-record comparison differs.

The controls keep the held closure status visible even when the compared
records agree, and an OCR draft yields not checked. None of these comparisons
claims equivalence, root cause, approval, a required rating, life-safety or
field compliance. This does not classify the Station 9 tender rows. They are
reviewed separately through the optional ST9-02 shadow check. Nothing is
written or issued by the witness.
