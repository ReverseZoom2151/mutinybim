/**
 * The "imported-ifc" bench model: a small two-storey office that MutinyBIM
 * seeds, writes to IFC with its own exporter, and reads back with its own
 * importer. The question bank `requests/imported-ifc.v1.jsonl` asks about the
 * model as it came back from that file, so it tests an agent on imported data
 * (kept property sets, storeys read from the file, layer sets read from the
 * file) and not on anything MutinyBIM drew itself.
 *
 * The file is committed (`fixtures/imported-ifc/bench-office.ifc`) so a run
 * reads exactly the bytes its answers were worked out on. It holds nothing
 * from outside: every line is this exporter's output for the seed below.
 * Regenerate it with `node --import tsx packages/bim-bench/scripts/write-imported-ifc.ts`
 * (add `--check` to only compare). The seed, the project id and the time
 * stamp are fixed, so the same code writes the same bytes.
 */

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc, importIfc } from "@permitzip/bim-ifc";
import { DEFAULT_SETTINGS, asRevision, commandSchema, landImport, planCommit, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { readFileSync } from "node:fs";
import path from "node:path";

/** The model name a request line gives to start from this file. */
export const IMPORTED_IFC_MODEL = "imported-ifc";

/** Where the committed file sits, relative to the bim-bench package folder. */
export const IMPORTED_IFC_FIXTURE = path.join("fixtures", "imported-ifc", "bench-office.ifc");

/** Fixed, so the export writes the same GlobalIds and header every time. */
const PROJECT = { id: "6f1d2c3b-4a59-4e68-9b7a-0c1d2e3f4a5b", name: "Bench office" } as const;
const TIME_STAMP = "2027-01-02T00:00:00";
const NOW = () => "2027-01-02T00:00:00.000Z";

type RawCommand = { readonly type: string } & Readonly<Record<string, unknown>>;

const EXTERIOR = 398; // the brick cavity layer set: 92 + 100 + 190 + 16 mm
const INTERIOR = 124; // the gypsum partition layer set: 16 + 92 + 16 mm
const HEIGHT = 3200;

/**
 * The seed: two storeys, 12 m by 8 m outside wall centre lines. The ground
 * floor has a partition at x = 7 m making Office 101 and Meeting 102; the
 * first floor is one open Studio 201. Two wall types carry built-in layer
 * sets and wall functions. Doors and windows carry marks.
 */
function seedCommands(): RawCommand[] {
  const exterior = (level: string, prefix: string) => [
    { wallId: `${prefix}-s`, start: { x: 0, y: 0 }, end: { x: 12000, y: 0 }, thicknessMm: EXTERIOR, heightMm: HEIGHT },
    { wallId: `${prefix}-e`, start: { x: 12000, y: 0 }, end: { x: 12000, y: 8000 }, thicknessMm: EXTERIOR, heightMm: HEIGHT },
    { wallId: `${prefix}-n`, start: { x: 12000, y: 8000 }, end: { x: 0, y: 8000 }, thicknessMm: EXTERIOR, heightMm: HEIGHT },
    { wallId: `${prefix}-w`, start: { x: 0, y: 8000 }, end: { x: 0, y: 0 }, thicknessMm: EXTERIOR, heightMm: HEIGHT },
  ].map((w) => ({ ...w, level }));
  const inside = (x0: number, x1: number) => [{ x: x0, y: EXTERIOR / 2 }, { x: x1, y: EXTERIOR / 2 }, { x: x1, y: 8000 - EXTERIOR / 2 }, { x: x0, y: 8000 - EXTERIOR / 2 }];
  const ground = exterior("L1", "g");
  const first = exterior("L2", "f");
  const strip = (walls: readonly { level: string }[]) => walls.map(({ level: _level, ...w }) => w);
  return [
    { type: "create_level", levelId: "L1", name: "Ground Floor", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "First Floor", elevationMm: 3500 },
    {
      type: "create_element_type", typeId: "type-ext", name: "Exterior brick cavity 398", forKinds: ["wall"],
      // The walls run anticlockwise round the plan, so the outside is on each one's right.
      values: { "material.layer_set": "architecture.ext_wall_brick_cavity", "material.exterior_side": "right", "architecture.wall_function": "EXTERIOR" },
    },
    {
      type: "create_element_type", typeId: "type-int", name: "Interior gypsum partition 124", forKinds: ["wall"],
      values: { "material.layer_set": "architecture.int_partition_gypsum", "material.exterior_side": "left", "architecture.wall_function": "INTERIOR" },
    },
    {
      type: "add_architecture", levelId: "L1",
      walls: [...strip(ground), { wallId: "g-p", start: { x: 7000, y: 0 }, end: { x: 7000, y: 8000 }, thicknessMm: INTERIOR, heightMm: HEIGHT }],
      openings: [
        { openingId: "d-01", wallId: "g-s", kind: "door", offsetMm: 3000, widthMm: 1000, heightMm: 2100, mark: "D01" },
        { openingId: "d-02", wallId: "g-p", kind: "door", offsetMm: 4000, widthMm: 900, heightMm: 2100, mark: "D02" },
        { openingId: "w-01", wallId: "g-n", kind: "window", offsetMm: 3000, widthMm: 1500, heightMm: 1200, mark: "W01" },
        { openingId: "w-02", wallId: "g-n", kind: "window", offsetMm: 8000, widthMm: 1500, heightMm: 1200, mark: "W02" },
        { openingId: "w-03", wallId: "g-e", kind: "window", offsetMm: 4000, widthMm: 1200, heightMm: 1200, mark: "W03" },
      ],
      rooms: [
        { roomId: "r-101", number: "101", name: "Office", outline: inside(EXTERIOR / 2, 7000 - INTERIOR / 2) },
        { roomId: "r-102", number: "102", name: "Meeting", outline: inside(7000 + INTERIOR / 2, 12000 - EXTERIOR / 2) },
      ],
    },
    {
      type: "add_architecture", levelId: "L2",
      walls: strip(first),
      openings: [
        { openingId: "w-04", wallId: "f-s", kind: "window", offsetMm: 3000, widthMm: 1500, heightMm: 1200, mark: "W04" },
        { openingId: "w-05", wallId: "f-s", kind: "window", offsetMm: 9000, widthMm: 1500, heightMm: 1200, mark: "W05" },
        { openingId: "w-06", wallId: "f-n", kind: "window", offsetMm: 6000, widthMm: 1500, heightMm: 1200, mark: "W06" },
      ],
      rooms: [{ roomId: "r-201", number: "201", name: "Studio", outline: inside(EXTERIOR / 2, 12000 - EXTERIOR / 2) }],
    },
    { type: "set_element_type", elementIds: [...ground, ...first].map((w) => w.wallId), typeId: "type-ext" },
    { type: "set_element_type", elementIds: ["g-p"], typeId: "type-int" },
  ];
}

function emptyModel(modelId: string): ModelState {
  return { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

/** The seeded model, committed through `planCommit` as every host does. Throws on a refused command. */
export function seedImportedIfcSource(): ModelState {
  installFirstPartyAddOns();
  let head = emptyModel("imported-ifc-seed");
  seedCommands().forEach((raw, i) => {
    const command = commandSchema.parse(raw);
    const request = { idempotencyKey: `imported-ifc-seed-${i}`, baseRevision: head.revision, actor: { id: "agent:mutinybench", name: "MutinyBench", kind: "agent" as const }, command };
    const decided = withUpgradePolicy(() => true, () => planCommit(head, [], request, NOW, []));
    if (!decided.ok) throw new Error(`The imported-ifc seed's ${raw.type} (command ${i + 1}) was refused: ${decided.error.message}`);
    head = decided.model;
  });
  return head;
}

/** The IFC text MutinyBIM writes for the seed: the committed fixture's exact contents. */
export function writeImportedIfcFixture(): string {
  return exportIfc({ model: seedImportedIfcSource(), project: PROJECT, timeStamp: TIME_STAMP }).text;
}

/** The model a run starts from: `text` read by MutinyBIM's IFC importer into an empty model, everything landed. */
export function importIfcBenchModel(text: string, modelId: string = IMPORTED_IFC_MODEL): ModelState {
  installFirstPartyAddOns();
  const empty = emptyModel(modelId);
  const plan = importIfc(text, { model: empty, referenceId: "bench-office", sourceKey: "bench", sourceId: "bench-office", label: "Bench office (IFC)", disciplines: ["architecture"] });
  const landed = withUpgradePolicy(() => true, () => landImport(empty, plan.records));
  const aside = [...landed.dropped, ...landed.dependents];
  if (aside.length > 0) throw new Error(`The imported-ifc fixture set ${aside.length} object(s) aside on import: ${aside.map((d) => `${d.id} (${d.reason})`).join("; ").slice(0, 600)}`);
  return landed.model;
}

/** The bim-bench package folder: fixtures/ sits beside src/. */
const PACKAGE_DIR = path.resolve(__dirname, "..");

/**
 * The committed fixture, line endings as the exporter writes them (LF). The folder's .gitattributes keeps it LF on
 * every checkout; this also reads a copy a Windows checkout turned to CRLF the same.
 */
export function readImportedIfcFixture(packageDir: string = PACKAGE_DIR): string {
  return readFileSync(path.join(packageDir, IMPORTED_IFC_FIXTURE), "utf8").replace(/\r\n/g, "\n");
}
