// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    use_showcase: { type: "boolean", label: "Use the G-442 Showcase fixture", default: false },
    stage_digest: { type: "text", label: "Digest of reviewed upper program", default: "" },
  },
  run(ctx, values) {
    ctx.label("Review a partial program on the saved upper floor");
    const target = values.use_showcase ? {
      lowerLevelId: "L2", upperLevelId: "ROOF", upperSlabId: "p606-upper-slab",
      lowerProtectedIds: ["p606-lower-slab"], coreSpaceIds: ["p606-core"],
      verticalRuns: [{ segmentId: "p606-riser-s1", shaftSpaceId: "p606-core" }],
      spaces: [{ spaceId: "p606-upper-workspace", number: "G442-P", name: "Proposed upper workspace", min: point(24000, 11800), max: point(27000, 14300) }],
    } : {
      lowerLevelId: "lower", upperLevelId: "upper", upperSlabId: "upper-slab", lowerProtectedIds: ["lower-slab"], coreSpaceIds: ["core"],
      verticalRuns: [{ segmentId: "riser-s1", shaftSpaceId: "core" }],
      spaces: [{ spaceId: "upper-workspace", number: "201", name: "Upper workspace", min: point(4000, 1000), max: point(7000, 3500) }],
    };
    const result = building.upperFloorProgram(ctx, { ...target,
      ...(values.stage_digest ? { stageDigest: values.stage_digest } : {}),
    });
    if (result.state === "staged") ctx.note({ publicNote: "Add only the reviewed upper workspace while preserving each existing record." });
    ctx.report("Upper floor program", result);
  },
});
