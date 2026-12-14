// SPDX-License-Identifier: Apache-2.0
// Place a door's card reader, strike, contact and request-to-exit device from its handing and secure side, at the
// mounting the project gives (made-up distances here). Reads only: it reports where each device goes.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "wall", "element_type"] },
  parameters: {},
  run(ctx) {
    const mounting = { reader: { alongMm: 150, heightMm: 1000 }, strike: { heightMm: 1000 }, contact: { alongMm: 100 }, rex: { alongMm: 150, heightMm: 2200 } };
    ctx.report("Devices for op-door-1", ctx.read("openings.door_devices", { elementId: "op-door-1", mounting }));
  },
});
