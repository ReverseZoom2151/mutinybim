# Supplied CSV drawing marks

Open a takeoff schedule, then **Quantity handoff** and **Preflight and export**. Choose a local UTF-8 CSV. The file is not sent to the model server, and its values never add to model or measured PDF quantities.

The simple formats still accept `label,kind,quantity,unit`, with `markup_note` as an optional final column. To include a drawn mark, use this complete header.

```csv
label,kind,quantity,unit,markup_note,drawing_id,page,drawing_sha256,markup_shape,markup_points
```

Open **CSV drawing mark format and saved drawing pins** to see the drawing ID, page and full SHA-256 for each pinned PDF. Copy those three values as shown. A row can leave all five drawing-mark fields blank and retain its supplied quantity and text note.

- `point` uses one coordinate pair, such as `40 40`.
- `polyline` uses two or more pairs separated by `|`, such as `20 20 | 120 20`.
- `polygon` uses a simple outline, such as `20 20 | 120 20 | 120 80 | 20 80`. The outline closes itself. Do not repeat the first point.
- Coordinates are PDF points from the lower left of that page. They are not model millimetres and do not depend on the underlay's drawing scale.

A **Location checked** badge means the named pinned page and its current original digest matched, and the mark lies on the observed page. **Show line … on PDF** reopens the pinned page for visual review. It does not verify the value typed in the quantity column. A missing, unreadable, changed or invalid mark remains separate evidence. A preview image by itself cannot verify the original PDF digest.

Select **Include CSV evidence in snapshot** to keep the CSV digest, row numbers, supplied units and mark results in the working JSON. Download rechecks the exact drawings. If those results change between review and download, review the new status before trying again. The snapshot is not an issued record and does not add a model element, mark up a native sheet or change an original file.

Append an `item_id` column to any of the documented headers to import IDs alongside their exact source line and supplied unit. Every duplicate ID is withheld rather than treating the first instance as authoritative. A blank quantity is also withheld. Enter `0` for a stated zero.

Use **Choose individual CSV lines** to include just the reviewed rows. A marked line is selectable only after its location checks. Rechecking a changed, unavailable, or invalid marked line withholds its supplied quantity from the selected snapshot. The receipt still identifies the source CSV and distinguishes unselected lines from excluded lines.

Limits are 256 KiB, 200 data rows, up to 20 named PDF underlays and 64 points per mark. The preview paginates larger lists without omitting rows.
