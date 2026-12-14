# Check expanded drawing-set copy in Chromium

Start the local synthetic Showcase with `npm run demo`. Then run

    node tools/ui/check-drawing-set-pseudo-locale.mjs /path/to/chromium http://127.0.0.1:3095

The check opens the real editor, launches **Print set** from the Sheets
ribbon, selects only G-025, and expands the live quality gate. At 360 × 500 CSS
pixels it expands the rendered text with accented, longer copy in light and
dark. This exercises layout. It does not install a translation pack.

The test uses Tab to reach the enabled Print set button. It verifies
that the button, label, and their pointer hit fit the visible dialog, without
horizontal overflow in the dialog, findings, or sheet picker. Enter must
return a real one-page print receipt and a PDF from the local service. The
checker reopens the PDF to verify that its page count matches the receipt.
The receipt must identify G-025. The reopened title block must retain French
labels, including accents, plus the original sheet title, project number
and contract number. The model revision and snapshot digest must remain unchanged.
Run the read-only `print-set-review` script on Showcase to compare the sheet number, title, label language and findings before printing.

Append `--keep-profile` to retain the isolated browser profiles in the temporary directory for local inspection.

Use the local demo only. A successful test prints two synthetic PDFs into
the demo's drawing-set store and does not issue a drawing set. Where an
isolated test environment requires Chromium's no-sandbox switch, set
`BIM_UI_NO_SANDBOX=1` for the checker.
