# Review area evidence across PDFs

The Quantity Handoff dialog can combine accepted reference areas from two to twelve pinned PDF pages. It keeps each file digest, page, calibration, outline and deduction. It does not change model quantities, edit the original PDFs, or claim that two disjoint drawings describe separate physical work.

Choose **Add areas from separate physical scopes** only when the reviewed scopes are distinct. This adds the component areas without a spatial overlap check. Two revisions of the same logical file and multiple placements of the same file bytes and page are refused.

Choose **Check registered overlap across PDF files** when the pages have verified placements on one model level. Enter two well-separated model control points and the matching points from each page, plus the acceptable residual in model millimetres. This checks the existing placement, not a proposed fit. It does not move the page to make it agree. After the controls agree, the result counts overlapping filled regions once. A deduction covered by a filled region on another page is not deducted twice. The receipt includes the worst control residual and the area removed as overlap.

1. Select the first accepted measurement on its pinned page.
2. Select another page and measurement, then add it to the combination. Repeat for the other pages.
3. Review the separately measured components and the proposed result. Record it for review, then accept it only after the host verifies every source again.
4. In a quantity handoff, select the combined reference or its original measurements, not both. The handoff flags shared evidence rather than treating it as reconciled.

Changed file bytes, page size, calibration, registration or component review make a saved composite stale. An unread page leaves it unverified. Older servers reject writes of the new record instead of interpreting them as the two-page feature.

The script recipe `pdf-cross-source-area` uses constructed evidence to show 7.5 m² of net registered area instead of the additive 10 m². Try `npm run example -- pdf-cross-source-area` or read the same recipe in the local Showcase with `bim_script_reference`. In a real project, the observations must be obtained from the authorized host's current PDF reads. The aligned calculation is bounded to 256 outline and deduction edges and does not infer a missing common datum or non-planar geometry.
