# Electrical load basis handoff

Run `electrical.loadBasis(ctx, spec)` on a saved model without proposing edits in that script. Give the relevant part and connector IDs rather than relying on an automatic census. Declare those IDs, the part types needed for their nameplates, and any source underlays in the script's reads. Pass the last reviewed model ID and revision as `expected` when repeating an existing handoff.

The report keeps real power in W, apparent power and declared demand in VA, frequency in Hz, coincidence as a ratio, and inrush in A. Authored single-phase, three-phase or DC evidence is separate from the connector's voltage and pole count. A multi-connector part's common nameplate doesn't automatically apply to every connector.

The two connected subtotals show precisely how many non-excluded rows informed them, and each row says what it contributed. Missing values and disagreements stay visible and are not filled with zero. A subtotal with no contributing rows is unavailable. A declared consuming load can reference a saved source page and digest. A replaced, unavailable or preview-only source is not evidence for the subtotal. Resolving a pin checks that the saved record still names the expected content, not whether the file is available, correct or accepted by an authority.

The handoff keeps declared project demand, utility capacity and on-site sources separate. It does not derive demand or utility approval, calculate a design power factor, or subtract a battery, generator or photovoltaic array from the connected load. No model or source changes when it runs.

Run `npm run example -- electrical-load-basis --showcase` for a native Showcase receptacle and an intentionally missing schedule pin.
