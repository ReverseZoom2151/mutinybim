/** @jest-environment node */
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { asElementId } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runExample, runScriptThroughCoreTools } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const target = "civil.utility_ground_profile_svg";
const surface = "gs-existing-profile";
const pipe = "profile-pipe-s1";
const script = (withEdit = false, surfaceId = surface) => `
  import { building, civil, defineScript, units } from "@permitzip/bim-script";
  export default defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["run_segment", "civil.grading_surface"] },
    parameters: {},
    run(ctx) {
      ${withEdit ? 'building.level(ctx, { name: "Unsaved plot control", elevation: units.m(10) });' : ""}
      civil.plotUtilityGroundProfile(ctx, { surfaceId: ${JSON.stringify(surfaceId)}, segmentId: "${pipe}", fileName: "utility-plot" });
    },
  });
`;
const fixture = () => runExample(KIT_EXAMPLE_SOURCES["utility-ground-profile"] ?? "", { repoRoot: REPO_ROOT, modelId: "civil-svg-profile-test" });
const core = (model: Awaited<ReturnType<typeof fixture>>["model"], source: string) => runScriptThroughCoreTools(model, source,
  { repoRoot: REPO_ROOT, apply: false, acceptReports: true });

it("exports real SVG bytes for the saved revision without adding any model records", async () => {
  const { model } = await fixture();
  const result = await core(model, script());
  expect(result.preview).toMatchObject({ status: "reported", nothing_changed: true,
    exported_files: [{ target, file_name: "utility-plot.svg", mime: "image/svg+xml", revision: model.revision,
      metadata: { counts: { stations: 11, groundKnown: 8, groundMissing: 3 } } }],
  });
  expect(result.model).toEqual(model);
  expect(result.applied).toBeNull();
  const files = result.preview?.exported_files as { file_path: string }[];
  const path = files[0]?.file_path;
  if (!path) throw new Error("Missing actual SVG download");
  try {
    const svg = await readFile(path, "utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain(`Saved model revision ${model.revision}`);
    expect(svg).toContain("Ground known at 8/11 stations");
    expect(svg).toContain("Vertical uncertainty not supplied");
    expect(svg.match(/<circle\b/g)).toHaveLength(8);
    // The native plot maps x=20..212 to 0..10 m. Its solid medium lines are
    // the ground; none may cross the centre of the gap at paper x=116.
    const ground = [...svg.matchAll(/<line x1="([0-9.]+)" y1="[0-9.]+" x2="([0-9.]+)" y2="[0-9.]+" stroke="#000" stroke-width="0\.35"/g)];
    expect(ground).toHaveLength(6);
    expect(ground.every((line) => Number(line[2]) < 116 || Number(line[1]) > 116)).toBe(true);
    expect(svg).not.toContain("gs-proposed-gap-fill");
  } finally {
    await rm(path, { force: true });
  }
}, 120_000);

it("does not export a speculative plot or substitute an unselected surface", async () => {
  const { model } = await fixture();
  const proposed = await core(model, script(true));
  expect(proposed.preview).toMatchObject({ status: "previewed", export_note: expect.stringContaining("needs a saved model revision") });
  expect(proposed.preview?.exported_files).toBeUndefined();
  expect(proposed.model).toEqual(model);
  const missing = await core(model, script(false, "unknown-surface"));
  expect(missing.preview?.export_note).toEqual(expect.stringContaining("not a native terrain surface"));
  expect(missing.preview?.exported_files).toBeUndefined();
}, 120_000);

it("draws supplied uncertainty around known samples only and writes deterministic native format bytes", async () => {
  const { model } = await fixture();
  const input = {
    model, project: { id: "synthetic-plot", name: "Synthetic plot" }, timeStamp: "2026-01-01T00:00:00Z",
    scope: { kind: "elements" as const, ids: [asElementId(surface), asElementId(pipe)] },
    options: { sampleSpacingMm: 1000, verticalUncertaintyMm: 25 },
  };
  const artifact = exportTo(target, input);
  expect(exportTo(target, { ...input, timeStamp: "2026-01-02T00:00:00Z" }).bytes).toEqual(artifact.bytes);
  const svg = new TextDecoder().decode(artifact.bytes);
  expect(svg).toContain("Vertical uncertainty ±25 mm");
  expect(svg).toContain("Station and elevation in m");
  const feet = exportTo(target, { ...input, options: { ...input.options, unit: "ft" } });
  expect(new TextDecoder().decode(feet.bytes)).toContain("Station and elevation in ft");
  const whiskers = [...svg.matchAll(/<line [^>]+ stroke="#808080" stroke-width="0\.18" stroke-linecap="round"\/>/g)];
  expect(whiskers).toHaveLength(8 * 3);
  expect(() => exportTo(target, { ...input, options: { sampleSpacingMm: 50 } })).toThrow("at most 65 plot stations");
}, 120_000);
