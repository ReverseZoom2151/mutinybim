import { open, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { z } from "zod";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { loadManifoldEngine, MeshCache } from "@permitzip/bim-geometry";
import { BIM_IFC_VERSION } from "@permitzip/bim-ifc";
import { MAX_REVIEW_IFC_BYTES, pairReviewIfc } from "@permitzip/bim-ifc/review";
import { setPartMeshProvider, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";

const USAGE = "node --import tsx scripts/bim/export-review-bcf.mts <snapshot.json> <recipe.json> <paired.ifc> (--list | --finding <id> --out <new.bcfzip>)";
const LIMIT_BYTES = 16 * 1024 * 1024;
const LIMIT_RECORDS = 5000;
const TIMEOUT_MS = 30_000;
const config = z.object({
  writer: z.string(),
  modelId: z.string().min(1).max(200),
  revision: z.number().int().nonnegative(),
  project: z.object({ id: z.string().min(1).max(200), name: z.string().max(255), number: z.string().max(255).optional(), description: z.string().max(1000).optional() }).strict(),
  timeStamp: z.iso.datetime(),
  fileName: z.string().max(255).optional(),
  author: z.string().max(255).optional(),
  organization: z.string().max(255).optional(),
}).strict();
const modelHeader = z.object({
  modelId: z.string().min(1).max(200), revision: z.number().int().nonnegative(),
  elements: z.record(z.string(), z.object({ id: z.string(), kind: z.string() }).passthrough()),
  connections: z.array(z.unknown()).max(4 * LIMIT_RECORDS), settings: z.object({}).passthrough(),
}).passthrough();

interface Work {
  readonly snapshot: string;
  readonly recipe: string;
  readonly ifc: string;
  readonly finding?: string;
}
type Reply =
  | { readonly error: string }
  | { readonly listing: string }
  | { readonly bytes: Uint8Array; readonly revision: number; readonly topicId: string; readonly componentGlobalIds: readonly string[] };

async function boundedFile(path: string, label: string, maxBytes: number): Promise<Uint8Array> {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error(`${label} must be a regular file no larger than ${maxBytes / 1024} KiB.`);
    const bytes = new Uint8Array(stat.size + 1);
    let end = 0;
    while (end < bytes.length) {
      const { bytesRead } = await file.read(bytes, end, bytes.length - end, end);
      if (bytesRead === 0) break;
      end += bytesRead;
    }
    if (end !== stat.size) throw new Error(`${label} changed while it was read.`);
    return bytes.subarray(0, end);
  } finally { await file.close(); }
}

async function compute(work: Work): Promise<Reply> {
  const [snapshot, recipe, ifc] = await Promise.all([
    boundedFile(work.snapshot, "The model snapshot", LIMIT_BYTES),
    boundedFile(work.recipe, "The export recipe", 16 * 1024),
    boundedFile(work.ifc, "The paired IFC", MAX_REVIEW_IFC_BYTES),
  ]);
  const json = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const received = json(snapshot);
  const modelCheck = modelHeader.safeParse(received);
  if (!modelCheck.success) throw new Error("Give the saved kernel model JSON, not a script slice or an editor preview.");
  const entries = Object.entries(modelCheck.data.elements);
  if (entries.length > LIMIT_RECORDS || entries.some(([id, value]) => value.id !== id)) throw new Error("The snapshot must have at most 5,000 elements stored by their own IDs.");
  const recipeCheck = config.safeParse(json(recipe));
  if (!recipeCheck.success) throw new Error("The export recipe doesn't match the documented fields.");
  const { writer, modelId, revision, ...options } = recipeCheck.data;
  if (writer !== BIM_IFC_VERSION) throw new Error(`The recipe needs bim-ifc ${writer}; this writer is ${BIM_IFC_VERSION}.`);
  if (modelId !== modelCheck.data.modelId || revision !== modelCheck.data.revision) throw new Error("The recipe doesn't identify this model and saved revision.");
  // Use the unmodified snapshot after checking its envelope, so export does not depend on a schema coercion.
  const model = received as ModelState;
  installFirstPartyAddOns();
  if (entries.some(([, element]) => element.kind === "part_type")) setPartMeshProvider(new MeshCache(await loadManifoldEngine()));
  const paired = pairReviewIfc({ ...options, model }, ifc, basename(work.ifc));
  const findings = withModelStatePacks(model, () => {
    const lint = new LintEngine();
    lint.build(model);
    return lint.check({ config: { ...DEFAULT_LINT_CONFIG, include_linked: false }, deadline: performance.now() + 10_000 });
  });
  if (work.finding !== undefined) {
    const finding = findings.find((item) => item.id === work.finding);
    if (!finding) throw new Error("That finding isn't present at the paired revision. Use --list to check.");
    return paired.selectionOnlyZip(finding);
  }
  let count = 0;
  const lines: string[] = [];
  for (const finding of findings) {
    try { paired.components(finding); } catch { continue; }
    count++;
    if (lines.length < 50) lines.push(`${finding.id}\t${finding.message}`);
  }
  return { listing: `Rev ${model.revision}: ${count} findings with verified native targets${count > lines.length ? ` (showing the first ${lines.length})` : ""}\n${lines.join("\n")}` };
}

function inWorker(work: Work): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: work, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const timer = setTimeout(() => {
      reject(new Error("The review export exceeded 30 seconds. No BCF was written."));
      void worker.terminate();
    }, TIMEOUT_MS);
    worker.once("message", (reply: Reply) => { clearTimeout(timer); resolve(reply); });
    worker.once("error", (err) => { clearTimeout(timer); reject(err); });
    worker.once("exit", () => { clearTimeout(timer); reject(new Error("The review worker ended without returning a result.")); });
  });
}

if (isMainThread) {
  try {
    const { values, positionals } = parseArgs({ options: { list: { type: "boolean" }, finding: { type: "string" }, out: { type: "string" } }, allowPositionals: true });
    const [snapshot, recipe, ifc] = positionals;
    if (!snapshot || !recipe || !ifc || positionals.length !== 3 ||
        (values.list ? values.finding || values.out : !values.finding || !values.out || !/\.bcfzip$/i.test(values.out))) throw new Error(USAGE);
    const done = await inWorker({ snapshot, recipe, ifc, ...(values.finding ? { finding: values.finding } : {}) });
    if ("error" in done) throw new Error(done.error);
    if ("listing" in done) console.log(done.listing);
    else {
      if (!values.out) throw new Error(USAGE);
      await writeFile(values.out, done.bytes, { flag: "wx" });
      console.log(`Wrote one BCF 2.1 topic ${done.topicId} at Rev ${done.revision} with ${done.componentGlobalIds.length} verified IFC components. Selection only.`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
} else {
  try { parentPort?.postMessage(await compute(workerData as Work)); }
  catch (error) { parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
}
