# Controlled design variant review

`readDesignVariantReview` builds a bounded review packet from already authorized native model readers. Choose a named saved base revision, named saved variant revisions, the exact model records and coordination interfaces to review. Each variant must have been branched directly from that frozen base. A branch made from another revision is not comparable through this packet.

The packet shows changed fields by category and whether supplied interface groups contain differences, without copying private notes or raw element property values. It includes the request's related requirements, unresolved assumptions and requested reviewers. A reviewer role is a label, not a permission grant or approval. An unread, missing-both, unsupported or ambiguous record leaves the interface unresolved. The packet does not infer a conflict-free design or check an interface outside the supplied set.

The call requests only named versions, the branch registry and exact native historical slices. It does not create, merge or publish branches or apply a selection to another discipline. Each branch requires its own authorized reader.

```ts
import { readDesignVariantReview } from "@permitzip/bim-sync";

const review = await readDesignVariantReview(baseReader, new Map([
  ["model-1~west-layout", authorizedVariantReader],
]), {
  baseModelId: "model-1",
  frozenBase: { versionId: "design-base-version", revision: 14 },
  elementIds: ["room-11", "wall-7", "equipment-2"],
  interfaces: [{ id: "route", label: "Receiving circulation", elementIds: ["room-11", "wall-7", "equipment-2"] }],
  variants: [{
    branchId: "west-layout",
    saved: { versionId: "west-review-version", revision: 20 },
    title: "West service layout",
    requirements: [{ id: "R-1", statement: "Preserve the receiving route", reference: "Approved design brief, layout note 4" }],
    openAssumptions: [{ id: "A-1", statement: "Door and equipment clearances need review" }],
    reviewRoles: [{ id: "R-ARCH", role: "Architecture reviewer", forInterfaceIds: ["route"] }],
  }],
});
```
