# Trace an open vector path from a pinned PDF

In **Quantity handoff → PDF measurements**, choose a saved and calibrated PDF page. Open **Local PDF vector trace** and choose the exact original PDF. The original is read in the browser. The preview, PDF digest, page, and dimensions must all match before a path can be staged.

The preview can suggest one plain, open, black stroke with up to 16 straight vertices. It keeps every vertex in order and reports the positions in PDF points from the lower left. It does not join separate strokes or choose between them. Multiple otherwise usable strokes are marked ambiguous. Closed paths, curved or crossing paths, transformed content, text, rasters, and unsupported pages do not yield a suggestion.

Choose **Use endpoints in length draft** or **Use trace points in length draft** to stage points on the existing page. This does not save anything. **Record for review** creates a pending measurement. A separate **Accept** action with a reason verifies the current page again. A new source digest or page clears the staged trace. Reference measurements never add to model totals.

The local Showcase demo serves a synthetic two-page source at `/demo/quantity-vector/source.pdf`. Page 1 contains a four-vertex open path and page 2 contains two separate strokes. This is a conservative vector preview. It does not perform OCR, infer symbols, or count objects.
