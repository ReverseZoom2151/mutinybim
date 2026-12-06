# Trace an open vector path from a pinned PDF

In **Quantity handoff → PDF measurements**, choose a saved and calibrated PDF page. Open **Local PDF vector trace** and choose the exact original PDF. The original is read in the browser. The preview, PDF digest, page, and dimensions must all match before a path can be staged.

The preview can suggest one plain, open, black stroke with up to 16 straight vertices. It keeps every vertex in order and reports the positions in PDF points from the lower left. It does not join separate strokes or choose between them. Multiple otherwise usable strokes are marked ambiguous. Closed paths, curved or crossing paths, transformed content, text, rasters, and unsupported pages do not yield a suggestion.

Choose **Use endpoints in length draft** or **Use trace points in length draft** to stage points on the existing page. This does not save anything. **Record for review** creates a pending measurement. A separate **Accept** action with a reason verifies the current page again. A new source digest or page clears the staged trace. Reference measurements never add to model totals.

The local Showcase demo serves a synthetic two-page source at `/demo/quantity-vector/source.pdf`. Page 1 contains a four-vertex open path and page 2 contains two separate strokes.

## Check repeated drawing marks

In **Repeated PDF vector marks**, open the exact original for the current page and choose a bent stroke as an exemplar. No exemplar is selected by default. The check compares the ordered vertices relative to each stroke’s lower-left bounds and the stroke width. It accepts a reverse draw order, but does not rotate, mirror or resize shapes. The verification applies only to the pinned page. Text, fills, curves, transforms, glyphs and scans give no automatic result.

Another stroke with the same bounds size and vertex count but different offsets or weight is ambiguous. Touching or overlapping match bounds are also ambiguous. Otherwise, view the proposed marks on the page before staging one point on each. **Use marks in count draft** does not write the model. Record and accept separately after confirming what the marks actually represent. This is not symbol classification or a count of physical objects.

The Showcase sample at `/demo/quantity-marks/source.pdf` has two translated copies plus an unrelated line on page 1. Page 2 adds an equally sized bent stroke whose shape differs, so it is ambiguous.

An optional right-angle check also recognizes exact proper 90-, 180-, and 270-degree rotations of the selected open stroke. The default still checks translations only. Each matching orientation is reported. Scaled, noncongruent mirrored, arbitrary-angle, or raster marks are not counted. A shape indistinguishable by exact geometry is not evidence that a physical symbol has the same meaning.
