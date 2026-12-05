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
