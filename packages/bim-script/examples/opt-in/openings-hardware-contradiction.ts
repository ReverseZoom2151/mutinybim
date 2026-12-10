/** Run only on a Showcase model that has the Openings add-on pinned. */
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["op-wall"], kinds: ["opening", "service_catalog"] },
  parameters: { contradictory: { type: "boolean", label: "Try the contradictory form", default: false } },
  run(ctx, { contradictory }) {
    const door = ctx.model.ofKind("opening").find((record) => record.id === "op-door-1");
    if (!door) throw new Error("Open the OP-101 Showcase with the Openings add-on pinned first.");
    const id = "op-hw-push-demo";
    ctx.note({ publicNote: "Demonstrate the hardware-set authoring guard on an opt-in Showcase door." });
    ctx.edit({
      type: "save_catalog_entry",
      entry: { type: "openings.hardware_set", id, name: "Synthetic stair push-to-exit set",
        closingDevice: "closer", latching: "panic_hardware", holdOpen: "none", pairHardware: "none",
        handed: "non_handed", mechanicalLock: contradictory ? "key_tool_or_knowledge" : "one_operation" },
    });
    ctx.edit({ type: "set_element_values", elementIds: [door.id], values: { "openings.hardware_set": id } });
  },
});
