import { createHash } from "node:crypto";
import {
  acceptedCoordinationOpenings, asElementId, canonicalJson, commandSchema, coordinationElementInput, coordinationStanding,
  decideCoordinationItem, drawingBytesMatch, drawingReceiptMatches, planAcceptedDrawingReplacement, planAlignedDrawingUnderlay,
  planCommit, reopenCoordinationItem, restoreDrawingCoordinates, reviewAlignedDrawingRevisions, trackCoordinationItem, withUpgradePolicy,
  type AlignedDrawingReviewInput, type CoordinationInput, type CoordinationItemDraft, type CoordinationRegisterItem, type DrawingImpactEnvelope,
  type DrawingImpactTarget, type DrawingIntakeReceipt, type DrawingReplacementState, type DrawingRevisionPin, type DrawingRevisionReview, type ModelState,
} from "@permitzip/bim-kernel";
import { calibrateTwoPoints } from "@permitzip/bim-kernel/spaces";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import type { MutinyIo } from "./cli";
import { modelFileText, parseModelFile } from "./model-file";

export const CAD_COORDINATION_USAGE = `mutiny cad coord <action> <project.cad.json> [--json]

  init --model <file> --receipt <file> --coordinates <file> --bytes <drawing> --underlay <id>
  review --receipt <file> --coordinates <file> --bytes <drawing> --grid-mm <number> [--targets <file>]
  replace --accept <review-id> --by <name> --note <reason> --underlay <new-id>
  refresh --model <newer-model-file>             use the same local model's newer head
  track --item <draft.json>                       save a finding or opening proposal
  decide --id <id> --basis <id> --version <n> --decision <accepted|rejected> --by <name> --note <reason>
  reopen --id <id> --basis <id> --version <n> --item <draft.json> --by <name> --note <reason>
  status                                        detailed register and pending review
  schedule [--out <file.json>]                   only current accepted openings
  model --out <file.model.json>                  export the project's saved model head

  A review saves evidence, not edits. Replace applies the exact reviewed revision to the local project.
  The original model and drawing files are never overwritten.`;

type Io = Pick<MutinyIo, "readFileIfExists" | "writeFile" | "stdout" | "stderr" | "now">;
type Json = Record<string, unknown>;
type TargetSpec = { readonly elementId: string; readonly role: DrawingImpactTarget["role"]; readonly envelope?: DrawingImpactEnvelope; readonly drawingFeatureIds?: readonly string[] };

interface PendingReview {
  readonly next: AlignedDrawingReviewInput;
  readonly modelDigest: string;
  readonly targets: readonly TargetSpec[];
  readonly review: DrawingRevisionReview;
  readonly coverage: ReturnType<typeof reviewAlignedDrawingRevisions>["coverage"];
}

interface CoordinationProject {
  readonly format: "mutiny-cad-coordination";
  readonly version: 1;
  readonly model: ModelState;
  readonly active: AlignedDrawingReviewInput;
  readonly underlayId: string;
  readonly drawing: DrawingReplacementState;
  readonly register: readonly CoordinationRegisterItem[];
  readonly prior: readonly AlignedDrawingReviewInput[];
  readonly pending?: PendingReview;
}

const flags = {
  init: ["model", "receipt", "coordinates", "bytes", "underlay"],
  review: ["receipt", "coordinates", "bytes", "grid-mm", "targets"],
  replace: ["accept", "by", "note", "underlay"],
  refresh: ["model"], track: ["item"],
  decide: ["id", "basis", "version", "decision", "by", "note"],
  reopen: ["id", "basis", "version", "item", "by", "note"],
  status: [], schedule: ["out"], model: ["out"],
} as const;
type Action = keyof typeof flags;

const decode = (value: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(value);
const encode = (value: string) => new TextEncoder().encode(value);
const jsonText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const named = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const features = new Set<string>(SERVER_FEATURES);

function parseArgs(args: readonly string[]) {
  const [action, file, ...rest] = args;
  if (!action || !Object.hasOwn(flags, action) || !file || file.startsWith("--")) throw new Error(CAD_COORDINATION_USAGE);
  const allowed: readonly string[] = flags[action as Action];
  const options = new Map<string, string>();
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const option = rest[i] ?? "";
    if (option === "--json" && !json) { json = true; continue; }
    const key = option.slice(2);
    if (!option.startsWith("--") || !allowed.includes(key) || options.has(key)) throw new Error(`Unknown or repeated option ${option} for coord ${action}.`);
    const value = rest[++i];
    if (!named(value) || value.startsWith("--")) throw new Error(`Give ${option} a value.`);
    options.set(key, value);
  }
  function get(key: string): string {
    const value = options.get(key);
    if (!value) throw new Error(`coord ${action} needs --${key}.`);
    return value;
  }
  return { action: action as Action, file, get, optional: (key: string) => options.get(key), json };
}

async function readText(io: Io, path: string): Promise<string> {
  const bytes = await io.readFileIfExists(path);
  if (bytes === null) throw new Error(`No file ${path}.`);
  return decode(bytes);
}

async function readJson(io: Io, path: string): Promise<unknown> {
  try { return JSON.parse(await readText(io, path)); }
  catch (error) { throw new Error(`Cannot read ${path} as JSON. ${error instanceof Error ? error.message : String(error)}`); }
}

function checkedReceipt(value: unknown): DrawingIntakeReceipt {
  if (!isRecord(value) || !isRecord(value.source) || !Array.isArray(value.features) || !Array.isArray(value.warnings) || !Array.isArray(value.references)
    || !drawingReceiptMatches(value as unknown as DrawingIntakeReceipt)) throw new Error("This is not a valid pinned drawing receipt.");
  return value as unknown as DrawingIntakeReceipt;
}

function pinOf(input: AlignedDrawingReviewInput): DrawingRevisionPin {
  const { key, revision, digest } = input.receipt.source;
  return { source: { key, revision, digest }, receiptId: input.receipt.id, coordinateSetupId: input.coordinates.id, frame: input.coordinates.setup.frame };
}

function assertActiveUnderlay(project: Pick<CoordinationProject, "model" | "active" | "underlayId" | "drawing">): void {
  const { model, active, underlayId, drawing } = project;
  const pin = pinOf(active);
  const found = model.elements[underlayId];
  if (canonicalJson(pin) !== canonicalJson(drawing.current) || model.modelId !== pin.frame.modelId || model.elements[pin.frame.levelId]?.kind !== "level"
    || found?.kind !== "drawing_underlay" || found.levelId !== pin.frame.levelId || found.source.provider !== "pinned-drawing"
    || found.source.ref !== `${pin.receiptId}/${pin.coordinateSetupId}` || !found.calibration) throw new Error("The model doesn't have the exact active drawing on its reviewed level.");
  const [, planned] = planAlignedDrawingUnderlay(model, active.receipt, active.coordinates, underlayId);
  if (planned.calibration.method !== "two_points") throw new Error("The active drawing has no supported reviewed two-point calibration.");
  const { a, b, distanceMm } = planned.calibration;
  const calibration = calibrateTwoPoints(a, b, distanceMm, { modelAt: planned.modelAt, rotationDeg: planned.rotationDeg });
  if (typeof calibration === "string" || canonicalJson(found.calibration) !== canonicalJson(calibration)) throw new Error("The active underlay's calibration changed. Use the reviewed calibration before continuing.");
}

async function readAligned(io: Io, get: (name: string) => string): Promise<AlignedDrawingReviewInput> {
  const receipt = checkedReceipt(await readJson(io, get("receipt")));
  const bytes = await io.readFileIfExists(get("bytes"));
  if (!bytes || !drawingBytesMatch(receipt, bytes)) throw new Error("The original drawing bytes do not match the pinned receipt.");
  const coordinates = restoreDrawingCoordinates(receipt, await readJson(io, get("coordinates")));
  return { receipt, coordinates };
}

function parseProject(text: string, file: string): CoordinationProject {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || value.format !== "mutiny-cad-coordination" || value.version !== 1 || !named(value.underlayId) || !isRecord(value.active)
    || !isRecord(value.drawing) || !Array.isArray(value.drawing.history) || !Array.isArray(value.register) || !Array.isArray(value.prior)) throw new Error(`${file} is not a local coordination project. Start with coord init.`);
  const project = value as unknown as CoordinationProject;
  const receipt = checkedReceipt(project.active.receipt);
  const active = { receipt, coordinates: restoreDrawingCoordinates(receipt, project.active.coordinates) };
  const complete = { ...project, active, model: parseModelFile(JSON.stringify(value.model), file) };
  assertActiveUnderlay(complete);
  return complete;
}

function commit(model: ModelState, commands: readonly unknown[], actor: string, at: string): ModelState {
  const command = commandSchema.parse({ type: "batch_edits", commands });
  const result = withUpgradePolicy((feature) => features.has(feature), () => planCommit(model, [], {
    idempotencyKey: `cad-${digest([model.modelId, model.revision, command])}`, actor: { id: actor, name: actor, kind: "human" }, baseRevision: model.revision, command,
  }, () => at));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function checkedTargets(value: unknown): TargetSpec[] {
  if (!Array.isArray(value)) throw new Error("Impact targets must be an array of model element IDs, roles and optional envelopes or drawing feature IDs.");
  return value.map((row: unknown) => {
    if (!isRecord(row) || !named(row.elementId) || (row.role !== "structural" && row.role !== "installation")
      || (row.drawingFeatureIds !== undefined && (!Array.isArray(row.drawingFeatureIds) || !row.drawingFeatureIds.every(named)))) throw new Error("Each impact target needs an element ID and a structural or installation role.");
    if (row.envelope !== undefined) {
      if (!isRecord(row.envelope) || ![row.envelope.min, row.envelope.max].every((point) => isRecord(point) && [point.x, point.y, point.z].every(Number.isFinite))) throw new Error("Impact envelopes need finite min/max x, y and z in model millimetres.");
    }
    return row as unknown as TargetSpec;
  });
}

function reviewTargets(project: CoordinationProject, specs: readonly TargetSpec[]): DrawingImpactTarget[] {
  const frame = project.active.coordinates.setup.frame;
  return specs.map((spec) => {
    const ref = coordinationElementInput(project.model, "main", asElementId(spec.elementId));
    if (!ref) throw new Error(`Impact target ${spec.elementId} is no longer in the local model.`);
    const element = project.model.elements[ref.elementId]!;
    const level = "levelId" in element && typeof element.levelId === "string" ? element.levelId : element.partition?.level;
    const floors = Object.values(project.model.elements).filter((row) => row.kind === "level" && (row.id === level || row.name === level));
    const levelId = floors.length === 1 ? floors[0]?.id : undefined;
    if (spec.envelope && !levelId) throw new Error(`The level of impact target ${spec.elementId} is not unambiguous. Supply only its pinned feature dependencies.`);
    const drawingInputs = (spec.drawingFeatureIds ?? []).map((id) => {
      const feature = project.active.receipt.features.find((f) => f.id === id);
      if (!feature) throw new Error(`There is no feature ${id} on the pinned current drawing.`);
      return { receiptId: project.active.receipt.id, featureId: feature.id, localKey: feature.localKey };
    });
    return { frame: { ...frame, levelId: levelId ?? frame.levelId }, elementId: ref.elementId, elementVersion: ref.elementVersion, role: spec.role, ...(spec.envelope ? { envelope: spec.envelope } : {}), drawingInputs };
  });
}

function currentEvidence(project: CoordinationProject, items = project.register): CoordinationInput[] {
  const found = new Map<string, CoordinationInput>();
  const pin = project.drawing.current;
  const add = (input: CoordinationInput) => found.set(canonicalJson(input), input);
  for (const { basis } of items) for (const input of basis.inputs) {
    if (input.kind === "element") {
      if (input.modelId !== project.model.modelId || input.lineageId !== "main") continue;
      const ref = coordinationElementInput(project.model, "main", input.elementId);
      if (ref) add(ref);
    } else if (input.pin.source.key === pin.source.key && canonicalJson(input.pin.frame) === canonicalJson(pin.frame)) {
      const ref = input.feature;
      if (!ref) add({ kind: "drawing", pin });
      else for (const f of project.active.receipt.features) {
        if (ref.handle ? f.handle?.toUpperCase() !== ref.handle.toUpperCase() : ref.receiptId !== pin.receiptId || ref.featureId !== f.id) continue;
        add({ kind: "drawing", pin, feature: { receiptId: pin.receiptId, featureId: f.id, localKey: f.localKey, ...(f.handle ? { handle: f.handle } : {}) } });
      }
    }
  }
  return [...found.values()];
}

function checkedDraft(value: unknown): CoordinationItemDraft {
  if (!isRecord(value) || (value.kind !== "finding" && value.kind !== "opening") || !isRecord(value.location) || !Array.isArray(value.inputs)) throw new Error("An item file must contain one finding or opening with a model location and pinned inputs.");
  return value as unknown as CoordinationItemDraft;
}

/** Local, single-writer project workflow. The bin supplies atomic file replacement. */
export async function runCadCoordinationCommand(args: readonly string[], io: Io): Promise<number> {
  if (args.length === 1 && ["-h", "--help", "help"].includes(args[0] ?? "")) { io.stdout(CAD_COORDINATION_USAGE); return 0; }
  try {
    const { action, file, get, optional, json } = parseArgs(args);
    const out = (data: unknown, words: string): number => { io.stdout(json ? JSON.stringify(data) : words); return 0; };
    const now = () => io.now?.() ?? new Date().toISOString();
    if (action === "init") {
      if (await io.readFileIfExists(file)) throw new Error(`${file} already exists. Name a new coordination project.`);
      const modelFile = get("model");
      let model = parseModelFile(await readText(io, modelFile), modelFile);
      const active = await readAligned(io, get);
      const underlayId = get("underlay");
      if (!model.elements[underlayId]) model = commit(model, planAlignedDrawingUnderlay(model, active.receipt, active.coordinates, underlayId), active.coordinates.acceptedBy, now());
      const project: CoordinationProject = { format: "mutiny-cad-coordination", version: 1, model, active, underlayId, drawing: { current: pinOf(active), history: [] }, register: [], prior: [] };
      assertActiveUnderlay(project);
      await io.writeFile(file, encode(jsonText(project)));
      return out({ project: file, modelId: model.modelId, revision: model.revision, pin: project.drawing.current }, `Created ${file} with drawing ${project.drawing.current.source.revision}. The source model is unchanged.`);
    }

    const stored = await readText(io, file);
    const project = parseProject(stored, file);
    async function write(next: CoordinationProject): Promise<void> {
      if (await readText(io, file) !== stored) throw new Error("The coordination project changed while working. Reopen it and try again.");
      await io.writeFile(file, encode(jsonText(next)));
    }
    async function exportFile(path: string, text: string): Promise<void> {
      if (await io.readFileIfExists(path)) throw new Error(`${path} already exists. Write to a new export file.`);
      await io.writeFile(path, encode(text));
    }

    switch (action) {
      case "review": {
        const next = await readAligned(io, get);
        const targetFile = optional("targets");
        const targets = targetFile ? checkedTargets(await readJson(io, targetFile)) : [];
        const result = reviewAlignedDrawingRevisions(project.active, next, { gridMm: Number(get("grid-mm")), targets: reviewTargets(project, targets) });
        await write({ ...project, pending: { next, modelDigest: digest(project.model), targets, ...result } });
        const { review, coverage } = result;
        const changes = review.changes.flatMap((row) => [
          `  ${row.kind}: ${[...row.before, ...row.after].map((feature) => feature.handle ?? feature.localKey).join(", ")} (${row.evidence})`,
          ...row.impacts.map(({ ref, reasons }) => `    ${ref.elementId} (${ref.role}) — ${reasons.join(", ")}`),
        ]);
        const notes = ([coverage.before, coverage.after]).flatMap((side) => [...side.warnings, ...side.referencesNotCompared.map((ref) => `Referenced ${ref.name} (${ref.state}) was not compared.`)]);
        return out({ ...result, modelRevision: project.model.revision, applied: false }, [`Review ${review.id}`, ...changes, ...notes.map((note) => `  Note: ${note}`), "Nothing in the model changed. Use replace --accept with this exact review ID to apply it."].join("\n"));
      }
      case "replace": {
        const { pending } = project;
        if (!pending || get("accept") !== pending.review.id) throw new Error("Accept the exact review ID most recently shown by coord review.");
        if (digest(project.model) !== pending.modelDigest) throw new Error("The model changed after this review. Review the replacement again.");
        const recomputed = reviewAlignedDrawingRevisions(project.active, pending.next, { gridMm: pending.review.gridMm, targets: reviewTargets(project, pending.targets) });
        if (recomputed.review.id !== pending.review.id) throw new Error("The reviewed evidence changed. Run coord review again before accepting.");
        const underlayId = get("underlay");
        const decidedBy = get("by");
        const decidedAt = now();
        const planned = planAcceptedDrawingReplacement(project.model, project.drawing, recomputed.review, { reviewId: get("accept"), decidedBy, decidedAt, note: get("note") }, pending.next, { previousId: project.underlayId, replacementId: underlayId });
        const model = commit(project.model, planned.commands, decidedBy, decidedAt);
        const { pending: _done, ...previous } = project;
        const next = { ...previous, model, active: pending.next, underlayId, drawing: planned.stateAfterApply, prior: [...project.prior, project.active] };
        assertActiveUnderlay(next);
        await write(next);
        return out({ applied: true, reviewId: recomputed.review.id, revision: model.revision, previousUnderlay: project.underlayId, underlayId, pin: next.drawing.current }, `Replaced the visible underlay at revision ${model.revision}. The previous underlay and decision history were retained.`);
      }
      case "refresh": {
        const modelFile = get("model");
        const model = parseModelFile(await readText(io, modelFile), modelFile);
        if (model.revision <= project.model.revision) throw new Error("Import a strictly newer revision of this local project's model.");
        const next = { ...project, model };
        assertActiveUnderlay(next);
        await write(next);
        return out({ modelId: model.modelId, revision: model.revision }, `Read model revision ${model.revision}. Review dependencies are checked against this head.`);
      }
      case "track": {
        const draft = checkedDraft(await readJson(io, get("item")));
        const item = trackCoordinationItem(draft);
        if (item.basis.location.modelId !== project.model.modelId || project.model.elements[item.basis.location.levelId]?.kind !== "level") throw new Error("Locate the item on a level of this local project.");
        if (project.register.some((entry) => entry.basis.id === item.basis.id)) throw new Error(`Coordination item ${item.basis.id} already exists.`);
        await write({ ...project, register: [...project.register, item] });
        return out(item, `Tracked ${item.basis.id} for ${item.basis.ownerId} (${item.basis.discipline}), basis ${item.basisId}, version ${item.version}.`);
      }
      case "decide":
      case "reopen": {
        const id = get("id");
        const item = project.register.find((row) => row.basis.id === id);
        if (!item) throw new Error(`No coordination item ${id}.`);
        const version = Number(get("version"));
        if (!Number.isSafeInteger(version) || version < 0) throw new Error("Use the whole item version shown by coord status.");
        const decision = { expectedBasisId: get("basis"), expectedVersion: version, decidedBy: get("by"), decidedAt: now(), note: get("note") };
        let next: CoordinationRegisterItem;
        if (action === "decide") {
          const kind = get("decision");
          if (kind !== "accepted" && kind !== "rejected") throw new Error("Choose accepted or rejected for the coordination decision.");
          next = decideCoordinationItem(item, { ...decision, kind }, currentEvidence(project));
        } else {
          const draft = checkedDraft(await readJson(io, get("item")));
          const proposed = trackCoordinationItem(draft);
          if (proposed.basis.location.modelId !== project.model.modelId || project.model.elements[proposed.basis.location.levelId]?.kind !== "level") throw new Error("Locate the reopened item on a level of this local project.");
          next = reopenCoordinationItem(item, draft, decision, currentEvidence(project, [proposed]));
        }
        await write({ ...project, register: project.register.map((row) => row.basis.id === id ? next : row) });
        return out(next, `${id} ${next.decisions.at(-1)?.kind}. Basis ${next.basisId}, version ${next.version}.`);
      }
      case "status": {
        const evidence = currentEvidence(project);
        const items = project.register.map((item) => ({ ...item, standing: coordinationStanding(item, evidence) }));
        const pending = project.pending?.review ?? null;
        const pendingStale = project.pending !== undefined && project.pending.modelDigest !== digest(project.model);
        return out({ revision: project.model.revision, underlayId: project.underlayId, drawing: project.drawing, pending, pendingStale, items },
          [`Drawing ${project.drawing.current.source.revision}, model revision ${project.model.revision}.`,
            ...(pending ? [`  Pending review ${pending.id}${pendingStale ? " is stale. Review the replacement again." : " awaits acceptance."}`] : []),
            ...items.map(({ basis, standing, basisId, version }) => `  ${basis.id}: ${standing.status} · ${basis.ownerId} (${basis.discipline}) · ${basisId} · version ${version}`)].join("\n"));
      }
      case "schedule": {
        const rows = acceptedCoordinationOpenings(project.register, currentEvidence(project));
        const content = { modelId: project.model.modelId, revision: project.model.revision, drawing: project.drawing.current, rows };
        const target = optional("out");
        if (target) await exportFile(target, jsonText(content));
        return out(content, [`${rows.length} current accepted openings.`, ...rows.map(({ mark, location, ownerId, profile }) => `  ${mark} · ${location.levelId} · ${profile.kind === "circle" ? `Ø${profile.diameterMm}` : `${profile.widthMm} × ${profile.heightMm}`} mm · ${ownerId}`)].join("\n"));
      }
      case "model": {
        const target = get("out");
        await exportFile(target, modelFileText(project.model));
        return out({ file: target, revision: project.model.revision }, `Exported the saved model head to ${target}.`);
      }
    }
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
