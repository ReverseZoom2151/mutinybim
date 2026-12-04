# Issue a reviewed drawing revision locally

Use this workflow when a coordination drawing was replaced and only certain native sheets should be reissued. It builds on the accepted [CAD coordination review](CAD-COORDINATION.md), the [local handoff](COORDINATION-HANDOFF.md), and [signed issue history](ISSUED-PACKAGE-HISTORY.md). It does not publish or deliver anything.

1. Review and accept the drawing replacement with `mutiny cad coord review` and `mutiny cad coord replace`. Retain the prior and current original bytes. If your coordination project has a paired PDF, retain both its original revisions too. Export the exact current model with `mutiny cad coord model project.cad.json --out issue.model.json`.
2. Take the accepted `review.id` and each `review.changes[].id` from the saved review or current project. Use the complete `sha256:` review id, not the `drawing-replacement-review:` approval label. Check the linked sheets and current element versions. The script kit offers `documents.reviewRevisionIssue(ctx, review)` for inspecting explicitly authored native links from those changes. See `bim_script_reference({ example: "revision-issue-review" })` and Showcase G-053 for a synthetic readback.
3. Add a `revisionIssue` section to your usual handoff request. Cite the current original DXF in the ordinary `references` and `sources` entries. The exact union of `reissue` sheet IDs must be the same as the top-level sheet selection. The example uses stand-in digests and element IDs.

```json
{
  "name": "Mechanical changed drawings R02",
  "discipline": "mechanical",
  "model": "issue.model.json",
  "sheets": ["M-211"],
  "sources": [
    { "key": "coordinated-studio", "revision": "R02", "name": "Studio source", "discipline": "mechanical", "classification": "coordination", "file": "studio-R02.dxf" }
  ],
  "references": [
    { "key": "coordinated-studio", "revision": "R02", "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  ],
  "revisionIssue": {
    "project": "project.cad.json",
    "reviewId": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "primary": { "before": "studio-R01.dxf", "after": "studio-R02.dxf" },
    "companion": { "before": "studio-R01.pdf", "after": "studio-R02.pdf" },
    "dispositions": [
      {
        "changeId": "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        "state": "reissue",
        "reason": "The reviewed equipment alignment affects the mechanical plan.",
        "sheetIds": ["changed-sheet"]
      },
      {
        "changeId": "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        "state": "no_sheet_change",
        "reason": "This context change is outside the issued drawings.",
        "sheetIds": []
      }
    ]
  }
}
```

Omit `companion` only if the coordination project does not have a paired PDF. Supply one disposition per source change. Deferred or ambiguous changes are not issuable in the same scope. A no-sheet disposition cannot exclude a sheet with an authored link to the affected element. If a reviewed native element changed, verify it in the current model and add its precise version to that disposition as `"confirmedImpacts": [{ "elementId": "wall-123", "version": 4 }]`. A disappeared native element requires revisiting the source review.

```text
mutiny handoff prepare revision-issue.json --out review-R02
mutiny handoff inspect review-R02
mutiny handoff approve review-R02 --receipt <receipt> --trust roster.json --signer reviewer --key reviewer.pem --out approval-R02.json
mutiny handoff release revision-issue.json --review review-R02 --receipt <receipt> --trust roster.json --approval approval-R02.json --out package-R02
```

Read `revision-index.json` with the exact native PDFs before signing. It contains old/current source pins, change IDs and public reasons, actual sheet and view links, native element versions and the frozen model digest. It does not copy unissued originals, whole models or private working notes. The public reason is printed in the **JSON index**, not injected into sheet artwork. The index covers authored view links and explicit review only. It does not prove which changes all geometrically visible sheets ought to show. Add manually affected sheets to the reissue dispositions. The normal handoff's sheet approvals, printable settings and missing-link checks still apply.

Release rereads both original revisions, the accepted project and the exact model and dispositions. Any stale input or changed index invalidates a prior signature. Apply [independent verification](ORIGINAL-VERIFICATION.md) to the released native PDF, then record with `mutiny handoff history` as usual. The archive retains the exact signed index and PDFs alongside their independent proof. For a successor to a revision issue, the prior source and paired-PDF pins must continue the predecessor's current pins. Reopen either slot using its separate retained receipt even after its originals and live model are gone. This is local evidence, not delivery, access, or proof of visibility exhaustiveness.
