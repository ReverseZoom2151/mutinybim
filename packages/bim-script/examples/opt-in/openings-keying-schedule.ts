// SPDX-License-Identifier: Apache-2.0
// Model with the optional Openings add-on and synthetic hardware-set labels.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "service_catalog"] },
  parameters: {},
  run(ctx) {
    const result = ctx.read("openings.keying_schedule", {});
    ctx.report("Door and hardware-set coordination labels", result);
  },
});
