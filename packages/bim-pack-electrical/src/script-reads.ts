import { z } from "zod";
import { NEC_EDITIONS, PERMITZIP_DESIGN_CRITERIA, resolveNecEdition, type NecEdition } from "@permitzip/bim-calc";
import { CONDUIT_TYPES, QUANTITIES, QUANTITY_KEYS, bagSummary, connectionTypeSummary, connectionTypes, type ModelState } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { circuitTemplateOf, circuitTemplates } from "./catalog/circuit-templates";
import { feederTypeText, feederTypes } from "./catalog/feeder-types";
import { necElectricalRules } from "./calc/aggregation-rules";
import { proposeFeederType } from "./calc/feeder-type";
import { electricalCheck } from "./connections/check";
import { ElectricalLoadEngine, vaPerAmp, type ElectricalNodeReport } from "./connections/engine";
import { distributionEquipment } from "./connections/panel";
import { planRebalance } from "./connections/rebalance";
import { CONNECTED_LOAD_ONLY } from "./connections/rules";
import { distributionOf, type VoltageSystem } from "./connections/systems";
import { planCircuitTemplate } from "./connections/templates";
import { exportRadianceScene } from "./photometrics/radiance-export";
import { ELECTRICAL_TOOL_ARGS, type ElectricalPackRead } from "./agent-tools";
import { CONDUIT_MAX_BENDS_DEG, CONDUIT_PRODUCTS, CONDUIT_TRADE_SIZES, conduitBendRadiusMm, conduitOutsideDiameterMm } from "./conduit/products";

/**
 * The Electrical add-on's whole-panel answers as pack reads, so a script
 * reaches them with `ctx.read(id, input)` on its working copy, the same
 * numbers the Electrical tab and the electrical tools show: a panel's loads
 * and phase totals, the design check, the catalogue, a phase rebalance plan,
 * a room template's circuits, a feeder size. Reads never edit: a plan's
 * `command` is the edit, sent with `ctx.edit` when the script decides to.
 */

type Elements = ModelState["elements"];

/** A panel, switchboard or transformer by id or name (any case); null when there is none. */
export function findPanelId(elements: Elements, key: string): string | null {
  const k = key.trim().toLowerCase();
  return distributionEquipment(elements).find((d) => d.id === key || d.name.toLowerCase() === k)?.id ?? null;
}

/** A room by id or number (any case); null when there is none. */
export function findRoomId(elements: Elements, key: string): string | null {
  const direct = elements[key];
  if (direct?.kind === "room") return direct.id;
  const k = key.trim().toLowerCase();
  for (const el of Object.values(elements)) if (el.kind === "room" && el.number.trim().toLowerCase() === k) return el.id;
  return null;
}

const noPanel = (elements: Elements, key: string) => ({ refused: `No panel "${key}". Distribution equipment here: ${distributionEquipment(elements).map((d) => d.name).join(", ") || "none yet"}.` });

const edition = z.enum(NEC_EDITIONS).optional().describe("NEC edition for demand factors; absent: connected load only.");

function rulesFor(nec: (typeof NEC_EDITIONS)[number] | undefined) {
  if (!nec) return { rules: CONNECTED_LOAD_ONLY, edition: null };
  const resolved = resolveNecEdition({ necEdition: nec });
  if (!resolved.ok) return { refused: resolved.reason };
  return { rules: necElectricalRules(resolved.edition), edition: resolved.edition };
}

const SCENARIO = z.object({
  name: z.string().trim().min(1).max(120),
  circuits: z.array(z.string().min(1).max(200)).min(1).max(84).describe("Circuits running at the same time, by id or name (\"H1-13\")."),
  coincidence: z.number().min(0).max(1).describe("The declared share of their connected load that runs at once, 0 to 1."),
  inrush_va: z.number().min(0).max(1e8).optional().describe("Declared extra starting load added on top, VA; absent: none declared."),
  basis: z.string().trim().min(1).max(500).describe("Where the assumptions come from (a reviewed schedule, an engineer's note)."),
}).strict();
const LOADS_INPUT = z.object({
  panel: z.string().min(1).max(200),
  nec_edition: edition,
  scenarios: z.array(SCENARIO).min(1).max(6).optional().describe("Declared simultaneous-load scenarios to total on this panel's circuits."),
});
const CHECK_INPUT = z.object({ nec_edition: edition });
const CATALOG_INPUT = z.object({ kind: z.enum(["all", "connection_types", "feeder_types", "templates"]).optional() });
const REBALANCE_INPUT = z.object({ panel: z.string().min(1).max(200), keep_circuits: z.array(z.string().min(1)).max(200).optional(), max_moves: z.number().int().min(1).max(84).optional() });
const TEMPLATE_INPUT = z.object({
  template: z.string().min(1).max(200),
  units: z.array(z.object({ panel: z.string().min(1).max(200), rooms: z.array(z.string().min(1)).min(1).max(100), label: z.string().max(120).optional() })).min(1).max(200),
});
const FEEDER_INPUT = z.object({
  panel: z.string().min(1).max(200),
  nec_edition: z.enum(NEC_EDITIONS),
  length_ft: ELECTRICAL_TOOL_ARGS.bim_electrical_catalog.length_ft,
  material: ELECTRICAL_TOOL_ARGS.bim_electrical_catalog.material,
  conduit: ELECTRICAL_TOOL_ARGS.bim_electrical_catalog.conduit,
});

const issuesIn = (error: z.ZodError) => ({ refused: `Those inputs don't fit: ${error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}` });

/** The connection types, feeder types and room templates the model holds. */
export function electricalCatalog(model: ModelState, kind: "all" | "connection_types" | "feeder_types" | "templates" = "all") {
  return {
    ...(kind === "all" || kind === "connection_types" ? { connection_types: connectionTypes(model).map((r) => ({ ...r.entry, summary: connectionTypeSummary(r.entry), ...(r.entry.quantities ? { loads: bagSummary(r.entry.quantities) } : {}) })), quantity_units: Object.fromEntries(QUANTITY_KEYS.map((k) => [k, QUANTITIES[k].unit])) } : {}),
    ...(kind === "all" || kind === "feeder_types" ? { feeder_types: feederTypes(model).map((r) => ({ ...r.entry, schedule: feederTypeText(r.entry) })) } : {}),
    ...(kind === "all" || kind === "templates" ? { room_templates: circuitTemplates(model).map((r) => r.entry) } : {}),
  };
}

export interface FeederProposalOptions {
  readonly lengthFt?: number;
  readonly material?: z.infer<typeof FEEDER_INPUT>["material"];
  readonly conduit?: z.infer<typeof FEEDER_INPUT>["conduit"];
}

/** The feeder type a panel's demand load needs (its record ready to save), or why not. */
export function feederProposal(model: ModelState, nec: NecEdition, panelId: string, options: FeederProposalOptions = {}) {
  const part = model.elements[panelId];
  const info = part?.kind === "part" ? distributionOf(model.elements, part) : null;
  if (!info) return { refused: `${panelId} is not a panel, switchboard or transformer.` };
  const report = new ElectricalLoadEngine(necElectricalRules(nec)).report(model, panelId);
  if (!report) return { refused: `${info.name} has no load report.` };
  const per = vaPerAmp(info.supply);
  const continuousA = report.demand.continuousVa / per;
  const noncontinuousA = Math.max(0, report.demand.demandVa - report.demand.continuousVa) / per;
  const sized = proposeFeederType(nec, PERMITZIP_DESIGN_CRITERIA, { system: info.supply, continuousA, noncontinuousA, ...(options.lengthFt ? { lengthFt: options.lengthFt } : {}), ...(options.material ? { material: options.material } : {}), ...(options.conduit ? { conduit: options.conduit } : {}) });
  return sized.entry
    ? { for: info.name, entry: sized.entry, schedule: feederTypeText(sized.entry), steps: sized.run.steps.map((st) => `${st.label}: ${st.detail}`), issues: sized.run.issues.map((i) => i.message) }
    : { for: info.name, refused: sized.refusal };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Each declared scenario on its own: the connected load of the circuits named,
 * times the declared coincidence, plus any declared starting load. The
 * assumptions are the caller's; nothing is looked up, no rating is chosen and
 * no on-site source is subtracted. A circuit that is missing, or that serves
 * something with no load to count, leaves its scenario unresolved.
 */
export function loadScenarios(report: ElectricalNodeReport, system: VoltageSystem, scenarios: readonly z.infer<typeof SCENARIO>[]) {
  const per = vaPerAmp(system);
  const rows = scenarios.map((s) => {
    const circuits: { linkId: string; name: string; connectedVa: number }[] = [];
    const unresolved: string[] = [];
    for (const key of s.circuits) {
      const k = key.trim().toLowerCase();
      const direct = report.links.find((l) => l.linkId === key.trim());
      const matches = direct ? [direct] : report.links.filter((l) => l.name.trim().toLowerCase() === k);
      if (matches.length > 1) {
        unresolved.push(`More than one circuit is named "${key}". Use the exact circuit IDs.`);
        continue;
      }
      const link = matches[0];
      if (!link) unresolved.push(`No circuit "${key}" on ${report.name}.`);
      else if (circuits.some((c) => c.linkId === link.linkId)) unresolved.push(`${link.name} is listed twice.`);
      else {
        if (link.inventory.unloaded > 0) unresolved.push(`${link.name} serves ${link.inventory.unloaded} item(s) with no load to count.`);
        if (link.refusals.length > 0) unresolved.push(`${link.name} has members this panel can't serve.`);
        if (!Number.isFinite(link.inventory.va) || link.inventory.va < 0) unresolved.push(`${link.name} has an unreadable connected load.`);
        else circuits.push({ linkId: link.linkId, name: link.name, connectedVa: link.inventory.va });
      }
    }
    const knownConnectedVa = circuits.reduce((sum, c) => sum + c.connectedVa, 0);
    const inrushVa = s.inrush_va ?? null;
    const exactVa = knownConnectedVa * s.coincidence + (inrushVa ?? 0);
    if (!Number.isFinite(exactVa) || !Number.isFinite(per) || per <= 0) unresolved.push("A valid panel voltage and finite load are required.");
    const simultaneousVa = unresolved.length ? null : round1(exactVa);
    return { name: s.name, basis: s.basis, circuits, knownConnectedVa: round1(knownConnectedVa),
      connectedVa: unresolved.length ? null : round1(knownConnectedVa), coincidence: s.coincidence, inrushVa, simultaneousVa,
      simultaneousA: simultaneousVa === null ? null : round1(exactVa / per), unresolved };
  });
  const resolved = rows.every((r) => r.simultaneousVa !== null);
  const peak = resolved && rows.length ? Math.max(...rows.map((r) => r.simultaneousVa ?? 0)) : null;
  const largestCandidates = peak === null ? [] : rows.filter((r) => r.simultaneousVa === peak).map((r) => r.name);
  const largest = largestCandidates.length === 1 ? largestCandidates[0] : null;
  return { purpose: "declared_assumptions" as const, panel: report.name, panelId: report.nodeId, system: report.system, rows, largest, largestCandidates,
    notes: ["Totals of declared assumptions, not a code demand calculation: review them before relying on them.",
      "The amp figure is an equivalent line current, not a phase current or a rating.",
      "The snapshot revision identifies the script input. If the script made edits before reading, the report also sees those pending edits.",
      "No service, feeder or breaker rating is chosen, and on-site sources are not subtracted from any total."] };
}

function loadsRead(model: ModelState, input: unknown, scope?: PackReadScope) {
  const parsed = LOADS_INPUT.safeParse(input);
  if (!parsed.success) return issuesIn(parsed.error);
  if (parsed.data.scenarios && scope &&
      !["part", "part_type", "service_link", "service_catalog"].every((kind) => scope.holdsAll(kind))) {
    return { refused: 'For a scenario, read all "part", "part_type", "service_link" and "service_catalog" records. These loads cannot be totaled from a partial inventory.' };
  }
  const key = parsed.data.panel.trim();
  if (parsed.data.scenarios) {
    const equipment = distributionEquipment(model.elements);
    if (!equipment.some((d) => d.id === key) && equipment.filter((d) => d.name.trim().toLowerCase() === key.toLowerCase()).length > 1) {
      return { refused: `More than one distribution item is named "${key}". Give its exact ID for the scenario.` };
    }
  }
  const panelId = parsed.data.scenarios
    ? distributionEquipment(model.elements).find((d) => d.id === key)?.id ?? findPanelId(model.elements, key)
    : findPanelId(model.elements, parsed.data.panel);
  if (!panelId) return noPanel(model.elements, parsed.data.panel);
  const r = rulesFor(parsed.data.nec_edition);
  if ("refused" in r) return r;
  const report = new ElectricalLoadEngine(r.rules).report(model, panelId);
  if (!report) return { refused: `${parsed.data.panel} has no load report.` };
  const scenarios = parsed.data.scenarios;
  if (!scenarios) return report;
  const names = scenarios.map((s) => s.name.toLowerCase());
  if (new Set(names).size !== names.length) return { refused: "Give each scenario its own name." };
  const part = model.elements[panelId];
  const info = part?.kind === "part" ? distributionOf(model.elements, part) : null;
  if (!info) return { refused: `${report.name} has no voltage system to total scenarios in.` };
  return { ...report, scenarios: { ...loadScenarios(report, info.system, scenarios), reviewedModel: { id: model.modelId, revision: model.revision } } };
}

function checkRead(model: ModelState, input: unknown) {
  const parsed = CHECK_INPUT.safeParse(input ?? {});
  if (!parsed.success) return issuesIn(parsed.error);
  const r = rulesFor(parsed.data.nec_edition);
  if ("refused" in r) return r;
  return { items: electricalCheck(new ElectricalLoadEngine(r.rules), model).map((i) => ({ severity: i.severity, says: i.message, elementIds: i.elementIds })) };
}

function catalogRead(model: ModelState, input: unknown) {
  const parsed = CATALOG_INPUT.safeParse(input ?? {});
  return parsed.success ? electricalCatalog(model, parsed.data.kind) : issuesIn(parsed.error);
}

function rebalanceRead(model: ModelState, input: unknown) {
  const parsed = REBALANCE_INPUT.safeParse(input);
  if (!parsed.success) return issuesIn(parsed.error);
  const panelId = findPanelId(model.elements, parsed.data.panel);
  if (!panelId) return noPanel(model.elements, parsed.data.panel);
  const plan = planRebalance(model.elements, panelId, { ...(parsed.data.keep_circuits ? { keep: parsed.data.keep_circuits } : {}), ...(parsed.data.max_moves ? { maxMoves: parsed.data.max_moves } : {}) });
  return plan ?? { refused: `${parsed.data.panel} has no slots to rebalance.` };
}

function templateRead(model: ModelState, input: unknown) {
  const parsed = TEMPLATE_INPUT.safeParse(input);
  if (!parsed.success) return issuesIn(parsed.error);
  const template = circuitTemplateOf(model.elements, parsed.data.template);
  if (!template) return { refused: `No room template "${parsed.data.template}". Templates here: ${circuitTemplates(model).map((t) => t.entry.name).join(", ") || "none yet"}.` };
  const units = [];
  for (const u of parsed.data.units) {
    const panelId = findPanelId(model.elements, u.panel);
    if (!panelId) return noPanel(model.elements, u.panel);
    const roomIds: string[] = [];
    for (const r of u.rooms) {
      const id = findRoomId(model.elements, r);
      if (!id) return { refused: `No room "${r}".` };
      roomIds.push(id);
    }
    units.push({ panelId, roomIds, ...(u.label ? { label: u.label } : {}) });
  }
  return planCircuitTemplate(model, template, units);
}

function feederRead(model: ModelState, input: unknown) {
  const parsed = FEEDER_INPUT.safeParse(input);
  if (!parsed.success) return issuesIn(parsed.error);
  const panelId = findPanelId(model.elements, parsed.data.panel);
  if (!panelId) return noPanel(model.elements, parsed.data.panel);
  const resolved = resolveNecEdition({ necEdition: parsed.data.nec_edition });
  if (!resolved.ok) return { refused: resolved.reason };
  const { length_ft, material, conduit } = parsed.data;
  return feederProposal(model, resolved.edition, panelId, { ...(length_ft ? { lengthFt: length_ft } : {}), ...(material ? { material } : {}), ...(conduit ? { conduit } : {}) });
}

const RADIANCE_EXPORT_INPUT = z
  .object({
    skyModel: z.enum(["cie_overcast", "cie_clear", "cie_intermediate"]).optional(),
    sunAzimuthDeg: z.number().finite().min(0).max(360).optional(),
    sunElevationDeg: z.number().finite().min(1).max(89).optional(),
    includeLuminaires: z.boolean().optional(),
    gridSpacingFt: z.number().finite().min(0.5).max(20).optional(),
    workplaneHeightIn: z.number().finite().min(0).max(120).optional(),
  })
  .strict();

function radianceExportRead(model: ModelState, input: unknown) {
  const parsed = RADIANCE_EXPORT_INPUT.safeParse(input ?? {});
  if (!parsed.success) return issuesIn(parsed.error);
  const d = parsed.data;
  return exportRadianceScene(model, {
    ...(d.skyModel !== undefined ? { skyModel: d.skyModel } : {}),
    ...(d.sunAzimuthDeg !== undefined ? { sunAzimuthDeg: d.sunAzimuthDeg } : {}),
    ...(d.sunElevationDeg !== undefined ? { sunElevationDeg: d.sunElevationDeg } : {}),
    ...(d.includeLuminaires !== undefined ? { includeLuminaires: d.includeLuminaires } : {}),
    ...(d.gridSpacingFt !== undefined ? { gridSpacingFt: d.gridSpacingFt } : {}),
    ...(d.workplaneHeightIn !== undefined ? { workplaneHeightIn: d.workplaneHeightIn } : {}),
  });
}

const round3 = (v: number | null): number | null => (v === null ? null : Math.round(v * 1000) / 1000);
const CONDUIT_INPUT = z.object({ type: z.enum(CONDUIT_TYPES).optional() }).strict();

/** Conduit types, their listed trade sizes, outside diameters and bend radii, as the routing bends use them (needs licensed review). */
function conduitProductsRead(_model: ModelState, input: unknown) {
  const parsed = CONDUIT_INPUT.safeParse(input ?? {});
  if (!parsed.success) return issuesIn(parsed.error);
  const products = CONDUIT_PRODUCTS.filter((p) => !parsed.data.type || p.type === parsed.data.type);
  return {
    maxBendsDeg: CONDUIT_MAX_BENDS_DEG,
    products: products.map((p) => ({
      type: p.type,
      name: p.name,
      article: p.article,
      ductBank: p.ductBank,
      sizes: CONDUIT_TRADE_SIZES.filter((t) => t.inches >= p.minInches && t.inches <= p.maxInches).map((t) => {
        const size = { shape: "conduit" as const, tradeSizeMm: t.inches * 25.4, conduitType: p.type };
        return { trade: t.label, inches: t.inches, metric: t.metric, tradeSizeMm: size.tradeSizeMm, outsideDiameterMm: conduitOutsideDiameterMm(size), bendRadiusMm: { oneShot: round3(conduitBendRadiusMm(size.tradeSizeMm, "one_shot")), other: round3(conduitBendRadiusMm(size.tradeSizeMm, "other")) } };
      }),
    })),
    source: "NEC 2023 raceway articles (.20 sizes, .24 bends, .26 360° between pull points) and Chapter 9 Table 2; built-in values that need checking for permit work",
  };
}

export const ELECTRICAL_SCRIPT_READS: readonly ElectricalPackRead[] = [
  { id: "electrical.conduit_products", label: "Conduit types, trade sizes, outside diameters and bend radii", run: conduitProductsRead },
  { id: "electrical.loads", label: "A panel's connected and demand loads, per phase", run: loadsRead },
  { id: "electrical.check", label: "The electrical design check", run: checkRead },
  { id: "electrical.catalog", label: "Connection types, feeder types and room templates", run: catalogRead },
  { id: "electrical.rebalance_plan", label: "Phase moves that balance a panel", run: rebalanceRead },
  { id: "electrical.circuit_template_plan", label: "A room template's circuits for the units given", run: templateRead },
  { id: "electrical.feeder_proposal", label: "The feeder a panel's demand load needs", run: feederRead },
  { id: "electrical.export_radiance", label: "Export LBNL Radiance .rad, .ies, and .pts scene files from the model", run: radianceExportRead },
];
