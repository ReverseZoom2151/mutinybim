import { linkAdapterId, linkDesign, serviceLinkName, type ElectricalLinkDesign, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-kernel/packs";
import { linkLoad } from "./circuiting/link-load";
import { electricalConnections, isCircuitableLoad } from "./connections/panel";
import { distributionOf, electricalName } from "./connections/systems";

/**
 * What the electrical add-on says about a planned row in the Not placed yet
 * list (a pack read the tool server merges into the row, see
 * `notPlacedYet` in @permitzip/bim-mcp): its circuit as the list's Circuit
 * button reads it, its name or "none yet", and nothing for a part with no
 * electrical load. A row with no circuit yet is counted as waiting.
 */
export const ELECTRICAL_PLANNED_ROW_FACTS: PackReadDef = {
  id: "electrical.planned_row_facts",
  label: "A planned part's circuit",
  run(model: ModelState, input: unknown) {
    const elementId = typeof input === "object" && input !== null && "elementId" in input ? (input as { elementId: unknown }).elementId : null;
    if (typeof elementId !== "string") return null;
    const part = model.elements[elementId];
    if (part?.kind !== "part" || !isCircuitableLoad(model.elements, part)) return null;
    const circuit = electricalConnections(model.elements, elementId).find((c) => c.circuit)?.circuit?.name ?? "none yet";
    return { facts: { circuit }, ...(circuit === "none yet" ? { waiting: "waiting_for_a_circuit" } : {}) };
  },
};

const SOURCE_WORDS: Readonly<Record<string, string>> = { panelboard: "panel", transfer_switch: "transfer switch", tap_box: "tap box" };

function elementIdOf(input: unknown): string | null {
  const id = typeof input === "object" && input !== null && "elementId" in input ? (input as { elementId: unknown }).elementId : null;
  return typeof id === "string" ? id : null;
}

/** "panel LP-1" and "slots 1, 3": a circuit's source and positions in the words a panel schedule uses. */
function sourceWords(model: ModelState, link: ServiceLink): { source: string; positions?: string } {
  const part = model.elements[link.source.elementId];
  const info = part?.kind === "part" ? distributionOf(model.elements, part) : null;
  const source = part?.kind === "part" ? `${info ? `${SOURCE_WORDS[info.kind] ?? info.kind} ` : ""}${electricalName(model.elements, part)}` : link.source.elementId;
  const slots = [...link.source.positions].sort((a, b) => a - b);
  return { source, ...(slots.length > 0 ? { positions: `${slots.length === 1 ? "slot" : "slots"} ${slots.join(", ")}` } : {}) };
}

/**
 * What the electrical add-on says about a row of the agent's element read (a
 * pack read the tool server merges over the row, see `withDesignFacts` and
 * the summary's served-from list in @permitzip/bim-mcp). A circuit or feeder:
 * what it is, its panel and slots, its breaker and its connected load (the
 * panel view's engine, 100% of connected). A device that can go on a circuit:
 * the circuit it is on with its panel and slot, or "none yet".
 */
export const ELECTRICAL_ELEMENT_ROW_FACTS: PackReadDef = {
  id: "electrical.element_row_facts",
  label: "A circuit's panel, slots and load; the circuit a device is on",
  run(model: ModelState, input: unknown) {
    const elementId = elementIdOf(input);
    const el = elementId ? model.elements[elementId] : undefined;
    if (el?.kind === "service_link") {
      if (linkAdapterId(el) !== "electrical") return null;
      const load = linkLoad(model, el.id);
      const design = linkDesign(el, "electrical") as ElectricalLinkDesign | undefined;
      return {
        facts: {
          role: el.role === "branch" ? "branch circuit" : el.role,
          ...sourceWords(model, el),
          ...(typeof design?.ratingA === "number" ? { breaker_a: design.ratingA } : {}),
          ...(load ? { connected_load_va: Math.round(load.inventory.va) } : {}),
        },
      };
    }
    if (el?.kind !== "part" || !isCircuitableLoad(model.elements, el)) return null;
    const on = electricalConnections(model.elements, el.id).find((c) => c.circuit)?.circuit;
    const link = on ? model.elements[on.linkId] : undefined;
    if (link?.kind !== "service_link") return { facts: { circuit: "none yet" } };
    const where = sourceWords(model, link);
    return { facts: { circuit: `${serviceLinkName(model.elements, link)}: ${where.source}${where.positions ? `, ${where.positions}` : ""}` } };
  },
};
