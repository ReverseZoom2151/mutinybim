/** @jest-environment node */
import {
  DEFAULT_SETTINGS, buildSheetSceneFor, builtinFormTemplate, builtinPartType, executeCommand, sceneToSvg, withUpgradePolicy,
  type Command, type ModelState, type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, electrical, runScript, sliceModel, units, type NormalPhotometricSheetSpec } from "../src";

installFirstPartyAddOns();

function savedModel(scheduleX = 510, cropped = false): ModelState {
  const troffer = builtinPartType("builtin:troffer-2x4-led-em@1");
  if (!troffer) throw new Error("Missing built-in synthetic fixture type.");
  const pts = [{ x: 0, y: 0 }, { x: 4800, y: 0 }, { x: 4800, y: 3200 }, { x: 0, y: 3200 }];
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "save_part_types", types: [{ typeId: troffer.id, definition: troffer.definition }] },
    { type: "add_architecture", levelId: "L1", walls: pts.map((start, i) => ({ wallId: "wall-" + i, start,
      end: pts[(i + 1) % pts.length]!, thicknessMm: 150, heightMm: 3000 })),
      rooms: [{ roomId: "room-review", number: "100", name: "Synthetic review room", outline: pts }], openings: [], casework: [] },
    { type: "place_part", partId: "light-1", typeId: troffer.id, levelId: "L1", position: { x: 2400, y: 1600 }, offsetMm: 2700, mark: "LT-1" },
    { type: "set_element_values", elementIds: ["light-1"], values: { "electrical.photometric_profile": "troffer_2x4_led" } },
    { type: "create_view", viewId: "review-plan", name: "Lighting Review", viewType: "floor_plan",
      crop: cropped ? { min: { x: 15000, y: 15000 }, max: { x: 15600, y: 15600 } } :
        { min: { x: -300, y: -300 }, max: { x: 5100, y: 3500 } },
      props: { level: "Level 1", scale: 48, discipline: "electrical",
        photometrics: { photometricsMode: "normal", gridSpacingFt: 2, workplaneHeightIn: 31 } } },
    { type: "create_view", viewId: "review-form", name: "Normal Lighting Summary", viewType: "schedule",
      props: { discipline: "electrical", formSchedule: { kind: "photometric_summary", template: builtinFormTemplate("photometric_summary") } } },
    { type: "create_sheet", sheetId: "review-sheet", number: "E-801", name: "Synthetic normal lighting review" },
    { type: "place_viewport", viewportId: "plan-on-sheet", sheetId: "review-sheet", viewId: "review-plan", center: { x: 150, y: 150 } },
    { type: "place_viewport", viewportId: "form-on-sheet", sheetId: "review-sheet", viewId: "review-form", center: { x: scheduleX, y: 150 } },
  ];
  const initial: ModelState = { modelId: "synthetic-lighting-review", revision: 31 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const saved = withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(command.type + ": " + result.error.message);
    return result.model;
  }, initial));
  return JSON.parse(JSON.stringify(saved)) as ModelState;
}

function read(model: ModelState, spec: Partial<NormalPhotometricSheetSpec> = {}, change: "before" | "after" | "none" = "none", complete = true) {
  const modelKinds = [...new Set(Object.values(model.elements).map((el) => el.kind))];
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: complete ? modelKinds : ["view"] }, parameters: {},
    run(ctx) {
      const edit = () => building.level(ctx, { id: "working-level", name: "Working level", elevation: units.ft(50) });
      if (change === "before") edit();
      ctx.report("Lighting receipt", electrical.reviewNormalPhotometricSheet(ctx, {
        modelId: model.modelId, revision: model.revision, sheetId: "review-sheet", planViewId: "review-plan", scheduleViewId: "review-form", preview: true, ...spec,
      }));
      if (change === "after") edit();
    },
  });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), scriptHash: "normal-lighting-sheet", values: {} });
}

it("witnesses the live printed scene and schedule at one saved revision, and queues only a bounded PNG preview", async () => {
  const m = savedModel();
  const result = await read(m);
  expect(result.kind).toBe("edits");
  if (result.kind !== "edits") throw new Error("Unexpected result");
  expect(result.batches).toEqual([]);
  expect(result.exports).toBeUndefined();
  expect(result.renders).toMatchObject([{ kind: "sheet", targetId: "review-sheet", maxPx: 1600, includeMarkups: false }]);
  expect(result.report?.[0]?.value).toMatchObject({
    status: "reviewed", modelId: m.modelId, revision: m.revision,
    sheet: { id: "review-sheet", sceneDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) },
    plan: { id: "review-plan", viewportId: "plan-on-sheet", gridSpacingFt: 2, workplaneHeightIn: 31, level: "Level 1",
      controlSceneDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) },
    schedule: { id: "review-form", viewportId: "form-on-sheet", rowCount: 1, rowModelIds: [["room-review"]], illuminanceUnit: "fc" },
    artifact: { status: "preview_requested", targetId: "review-sheet", kind: "sheet_png_preview", maxPx: 1600 },
    notEvaluated: expect.arrayContaining(["electrical_compliance", "raster_or_print_file_hash"]),
  });
  const scene = buildSheetSceneFor(m, "review-sheet", { projectName: m.modelId, includeMarkups: false });
  const svg = sceneToSvg(scene);
  expect(svg).toContain("PHOTOMETRICS (NORMAL)");
  expect(svg).toContain("PHOTOMETRIC SUMMARY SCHEDULE");
});

it("refuses stale, partial, alias and edit-mixed inputs without an artifact", async () => {
  const m = savedModel();
  for (const result of await Promise.all([
    read(m, { revision: m.revision - 1 }), read(m, { modelId: "other-copy" }), read(m, { sheetId: "E-801" }),
    read(m, { scheduleViewId: "Normal Lighting Summary" }), read(m, {}, "before"), read(m, {}, "none", false),
  ])) {
    expect(result.report?.[0]?.value).toMatchObject({ status: "unavailable" });
    expect(result.renders).toBeUndefined();
  }
  await expect(read(m, {}, "after")).rejects.toThrow("A saved-state review must run separately");
});

it("reports actual paper conflicts and an empty lights crop instead of generating a preview", async () => {
  const overlap = await read(savedModel(150));
  expect(overlap.report?.[0]?.value).toMatchObject({ status: "review_needed", issues: expect.arrayContaining(["The lighting plan and schedule viewports overlap."]) });
  expect(overlap.renders).toBeUndefined();
  const cropped = await read(savedModel(510, true));
  expect(cropped.report?.[0]?.value).toMatchObject({ status: "review_needed", issues: expect.arrayContaining(["No visible sheet change was found for the plan overlay."]) });
  expect(cropped.renders).toBeUndefined();
});
