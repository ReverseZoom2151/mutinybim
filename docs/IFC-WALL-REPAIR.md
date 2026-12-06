# Confirm one reviewed IFC wall-base repair

An import can offer a repair when it independently read a misplaced base from the linked IFC and the native placement command can move exactly one plain wall. The preview shows its original and proposed elevation. The linked IFC is not editable from this review.

Open the completed import report, inspect the converted object, and choose **Preview restoring the wall base**. In hosts that support the action, **Apply reviewed repair to this branch** asks the model authority to save that one native edit. Main and the linked IFC stay unchanged. A moved branch, a closed proposal, changed access, or a wall with hosted objects requires a new review. The previous report remains historical.

## Host integration

The optional `EditorIfcImportPort.repairWallBase` is invoked only from a completed import report. A host should resolve the exact project, linked reference, import run and job from its own records, use the same signed-in person's short-lived authority credential as the import, and forward the following identity fields to `POST /models/{mainModelId}/import/{runId}/repair`. Do not expose the authority credential to the page.

```json
{
  "referenceId": "reference-id",
  "branchModelId": "main-model~proposal-id",
  "elementId": "imported-wall-id",
  "revision": 12
}
```

The route accepts no offsets or editable model records. It reads the finished, stored import, rechecks permission and the existing native placement command, and refuses a different head inside the sequencer. On success it returns `status: saved`, the bound branch and element IDs, the new revision, and the original source version and SHA-256. A reopened old preview cannot write a second edit. For a lost response, reopen the proposal to check its saved wall.

Hosts without the optional port keep the read-only preview and the existing open-branch workflow. This adds no default tools and does not change import or merge approvals.

## Optional slab-top repair

A finished receipt can alternatively show **Preview restoring the slab top**
for one plain imported horizontal slab. The relevant IFC body must be one
uncut, strictly vertical extrusion in explicitly declared metric units. Its
outline and thickness must already agree with the landed copy, and its
GlobalId must be unique in the original file. Locked, hosted, already placed,
or surface-dependent slabs are not offered. The top correction is limited to
a nonzero whole-millimetre offset within 1,000 mm of the exact landing level.
The receipt still checks at most one placement candidate, and preview is
read-only.

A host enabling this action implements the separate optional
`EditorIfcImportPort.repairSlabTop` method and forwards the same identity-only
payload as above, to the same authority route. Wall-only hosts do not enable
the slab button. The authority rechecks the exact run and branch permissions,
source digest, unchanged head and native placement command before saving.
No offset or geometry is read from the host request. A fresh confirmation does
not change Main, the linked file, the slab outline, or thickness.
