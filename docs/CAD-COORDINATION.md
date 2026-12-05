# Review a local drawing revision

The local coordination workflow keeps the signed or otherwise authoritative
source files with their authors. A DXF and its matching PDF are a linked pair,
not an editable BIM conversion. Export DWG to DXF with a separately approved
converter. This workflow does not write DWG or resolve references by opening
an arbitrary path in a drawing.

## Intake and the shared frame

Run the standalone editor with `BIM_DEV_PINNED_DRAWINGS_DIR` set to a private
local folder. The option is available only in the in-process loopback demo.
Open a level plan, choose **Spaces → Add drawing**, and put in the matching
DXF, PDF page, shared document ID and revision. Optional referenced drawing
bytes must be selected by the operator. Supply declared paths in file order
if the references live in different folders under the same name.

Give corresponding control points in both drawing formats and the shared
frame, a tolerance, and a vertical datum. Inspect the residuals, linked layers
and reference-coverage notices. Failed residuals are not accepted. DXF
geometry comes from supported model-space vectors. A reference can be pinned
without having its geometry compared. PDF preview shows supported vectors
from the selected page, not a reconstruction of every printed object.

Use **Approve and place both** for the current drawing pair. Use **Save for
revision review** for the proposed next pair. Saving is explicit and writes
the accepted coordinate sidecars, not a model change. Existing pinned
calibration cannot be silently edited in place.

## Review and replace, without editing the author files

Use a saved native model file and the drawing artifacts from the local
store. The UI lists the long receipt and coordinate IDs after saving. A
`drawing:<digest>` receipt is stored as `drawing-<digest>.json`, with its
original bytes. A `drawing-setup:<digest>` setup is stored as
`setup-<digest>.json`. Keep both pairs and their source files.

```text
mutiny cad coord init review.cad.json --model original.model.json --stored-drawing R01-DXF.json --coordinates R01-DXF-setup.json --pdf-drawing R01-PDF.json --pdf-coordinates R01-PDF-setup.json --underlay cad-v1 --pdf-underlay pdf-v1
mutiny cad coord review review.cad.json --stored-drawing R02-DXF.json --coordinates R02-DXF-setup.json --pdf-drawing R02-PDF.json --pdf-coordinates R02-PDF-setup.json --grid-mm 0.1 --targets targets.json --json
mutiny cad coord replace review.cad.json --accept <approvalId> --by <reviewer> --note <reason> --underlay cad-v2 --pdf-underlay pdf-v2
mutiny cad coord status review.cad.json --json
mutiny cad coord schedule review.cad.json --out openings.json
mutiny cad coord model review.cad.json --out accepted.model.json
```

In the example, `R01-DXF.json` and the other short names stand for the exact
files from the local store. The optional target file is an array of native
element IDs and roles (`structural` or `installation`). A target can name
reviewed drawing feature IDs and a `min`/`max` envelope in model millimetres.
Intersections are candidate impacts, not a clash certification.

The preview names affected findings and accepted opening rows that would
leave the schedule. It does not change current standings or schedule rows.
Use the `approvalId`, not the component drawing's diff ID, after the
reviewer sees the suggested changes. A register edit after this review
requires a new review. Both original files and their
accepted coordinate evidence are checked again. One native revision places
the new pair and hides the old one. The local project retains both prior
underlays and the decision history. It never writes the original model input.

Use `track`, `decide`, and `reopen` to keep a location, owner, discipline
and exact inputs for each issue or opening. The schedule omits open,
rejected and stale issues, including when a drawing or native contributor
is superseded. `cad coord help` shows the exact arguments.

## Exchange one issue and attach the reply

Start with `cad coord status --json` on your local project. Find the item and
its `basis.inputs`. In a selection file, choose only the evidence indices
you intend to disclose, numbered from zero in that list. Type the shareable
title and note separately. The packet names the original item and basis,
standing when prepared, owner, discipline, model and level. It does not copy
the working title, decision notes, opening schedule, full model or source
files.

```json
{
  "publicTitle": "EX-17 | sleeve position review",
  "publicNote": "Please review the indicated position against the host revision.",
  "preparedBy": "Coordination reviewer",
  "preparedAt": "2026-01-01T10:00:00Z",
  "evidenceIndices": [0],
  "view": {
    "kind": "camera",
    "eyeMm": { "x": 2800, "y": 800, "z": 1800 },
    "targetMm": { "x": 900, "y": 1200, "z": 1500 },
    "up": { "x": 0, "y": 0, "z": 1 }
  }
}
```

Coordinates are in the issue model's reviewed frame. Alternatively use
`{"kind":"page","evidenceIndex":0,"page":2,"u":0.3,"v":0.4}`.
Here `evidenceIndex` is the index in the **selected** list. The pin must be a
PDF in that frame. Page numbers start at one, and `u` and `v` are normalized
positions from the left and top of the selected page. The CLI requires the
exact page on a current or prior matching PDF receipt. It does not reopen the
PDF to check the location you picked. Check it in the cited original.

```text
mutiny cad coord issue-packet review.cad.json --id sleeve-exchange --spec selection.json --out ex17.packet.json
mutiny cad coord issue-response ex17.packet.json --spec reply.json --out ex17.response.json
mutiny cad coord issue-receive review.cad.json --response ex17.response.json
mutiny cad coord status review.cad.json --json
```

Inspect the packet before sharing it. These commands write private local files
and do not send anything. Only the packet is needed to prepare the response.
The reply specification has `responseId`, `assertedResponder`, `respondedAt` in
UTC, `publicMessage`, and `disposition` set to `acknowledged`, `needs_changes`,
or `proposed_resolution`. Use a new response ID for a different reply.

The origin project will attach a reply only to a packet it prepared and the
packet's original item. Importing the same response again does not add a
duplicate or rewrite the project. Changed or superseded inputs keep the
response visible as prior or stale evidence. The envelope digest detects
content changes, but does not authenticate the named people. **Only a
separate local register decision can add a current opening to the schedule.**

## Next steps

- Choose sheets and exact revised sources in a [local discipline handoff](COORDINATION-HANDOFF.md).
- Open the current and prior saved frames in [coordination playback](COORDINATION-PLAYBACK.md).
- See sheet **Q-208** in Showcase. Ask `bim_script_reference` for `coordination-issue-exchange`, `coordination-review`,
  `documents.reviewDrawingBasis`, or `documents.reviewDrawingChange` to try
  the script side. Those helpers report on supplied evidence. They do not
  substitute for the host's approval, file access or publication controls.
