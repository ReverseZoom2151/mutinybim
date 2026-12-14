# Reviewing native design options

Use the model's existing branch and saved-version workflow. Save a version of
the base model. Start at least two native branches from that exact revision,
edit them normally, and save a named version on each. Reopening an option
means opening its branch and saved version. An edit on a branch after named
save does not change the option previously reviewed.

The script kit's `documents.measureDesignOption(ctx, brief)` reads one
authorized slice. The worked `design-option-brief` example uses Showcase
G-905 and names the exact slab and space IDs in its reads. The same brief can
be run on each option in a session. The helper does not save versions or edit
the model.

For version-pinned reviews, the host can use
`readSavedDesignOptions(base, readers, spec)` from `@permitzip/bim-sync`.
Pass an already-authorized reader for the base and each selected branch. The
reader checks registered version IDs, verifies that each branch starts at the
named base, and reads only the selected site, slab and program-space records
at those revisions. There is no new wire message, grant or merge behavior.
Example input, using the branch and version IDs that the host returned:

```ts
const report = await readSavedDesignOptions(baseReader, readersByModelId, {
  baseModelId,
  frozenBase: { versionId: baseVersion.versionId, revision: baseVersion.revision },
  brief: {
    title: "Office fit-out",
    sources: ["Reviewed program, revision A"],
    envelopeId: "floor-slab",
    levelIds: ["level-one"],
    program: [
      { id: "services-space", label: "Services", minimumArea: measure("area", 4, "m2"),
        priority: "required", retainOutline: true },
      { id: "studio-space", label: "Studio", minimumArea: measure("area", 350, "ft2"),
        priority: "preferred" },
    ],
  },
  options: [
    { branchId: east.branchId, title: "East", saved: eastVersion },
    { branchId: west.branchId, title: "West", saved: westVersion },
  ],
});
```

The review compares the selected slab perimeter and level ID, the site frame,
explicitly retained space outlines, and typed plan-area changes. Ring start
and winding are immaterial. A moved locked outline blocks even if its area is
the same. An unmet required minimum blocks, while a preferred minimum stays
visible without blocking. Missing reads or unsupported geometry do not prove
retention. Name exact level IDs in the brief and script reads to include the
selected level elevations in the lock. A missing named level leaves the lock
unreviewed. The receipt includes a canonical brief digest that changes when
its selected requirements or source references change.

The saved review returns bounded outline evidence. Pass its base and two
authorized option projections to `documents.drawDesignOptionPair` to stage a
comparison sheet through normal preview and approval. The panels use the same
plan bounds, scale, and orientation. If any selected outline is unreadable,
the native frames differ, or the selection includes different levels within
an option, the helper reports why it did not draw. Showcase G-905 demonstrates
a moved flexible room beside a blocked move of a retained room.

This pilot is evidence for **selected plan outlines**. It does not certify
whole-model vertical datum changes, openings and holes, dependent hosts, overlap,
circulation, egress, engineering, or the unchanged state of everything
outside the selection. It does not generate geometry, persist the review
brief as a model record, merge the chosen option, or offer a dedicated
side-by-side viewport. The native saved versions and project permissions
remain authoritative.

## Editing a program before comparing plans

Run the design-option-brief example with the phase, saved base revision,
preferred studio area and points you want to test. The default revision
zero represents a synthetic intake. The current-slice measurement cannot
authenticate an earlier version. The saved reader checks that pin.

Use documents.prepareDesignProgram to supply a new, sketch, revise,
existing_drawing or add_level entry. Each takes explicitly selected native
IDs and cited rows. Drawing extraction is a separate step. Input areas use
m2 or ft2. The receipt keeps the entry and unit outside the brief and
normalizes areas to 14 significant digits in square metres. Reprepare the
input after a change. The digest binds the phase, revision, ordered rows,
sources, weights and relations. Measure both options again if it changes.

A required system checks the presence of the selected system record only.
A keep_apart pair must be disjoint, including their boundaries, on the same
level. A shared_edge preference requires a positive shared boundary with
opposite interiors. A corner earns no points. This does not check access
through doors. Preferences earn one point by default, or 1 to 100 whole
points each. Missing evidence earns no points and remains visible.
Use the separate status to decide eligibility before comparing points.
Different native levels leave the pair unreviewed, even when both share
an elevation. The comparison only evaluates a common plan.

The receipt's `sourceUse` groups explicitly selected spaces, systems and
pairs by the cited source. An empty group indicates a listed reference
that no row uses. Check the original document before trusting the selection.
The starter name records the chosen entry path. It does not infer a citation
or prove that a saved drawing was read.

## Start again from a floor

Review the cited program on Showcase G-905. Run `shape-only-alternative`
on the same model and compare the reported slab outline, voids, top offset
and datum with G-908. Capture leaves the source unchanged. Review this
geometry before copying the reported seed into the example in a separate
empty model. Choose a new thickness and preview the level and slab. Apply
only after reviewing and approving that preview.

The geometry seed carries no room or system assignments, access grants,
points or approvals. Keep the original program with its source. Prepare
a new program with the alternative's own IDs, citations and saved revision
once the rooms and systems exist. Reusing the old references on a fresh
floor cannot establish that the alternative meets the requirements.
