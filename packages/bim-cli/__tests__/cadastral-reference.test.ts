/** @jest-environment node */
// The review itself is the kit's (packages/bim-script/__tests__/cadastral-reference.test.ts); this covers the thin command.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, contentDigestOf, DEFAULT_SETTINGS, executeCommand, payloadDigest, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
/** The project base point's site coordinates, US survey feet, and true north 30° clockwise of plan north. */
const BASE_E = 1_500_000;
const BASE_N = 2_000_000;
const NORTH_DEG = 30;
/** A synthetic 100 ft by 60 ft parcel, in the site CRS. */
const PARCEL: readonly (readonly [number, number])[] = [
  [BASE_E + 10, BASE_N + 20], [BASE_E + 110, BASE_N + 20], [BASE_E + 110, BASE_N + 80], [BASE_E + 10, BASE_N + 80], [BASE_E + 10, BASE_N + 20],
];

function build(extra: readonly Command[] = [], crs: Partial<Extract<Command, { type: "set_site_crs" }>> = {}): ModelState {
  installFirstPartyAddOns();
  const commands: Command[] = [
    { type: "create_level", levelId: "site-level", name: "Site", elevationMm: 0 },
    { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: BASE_E * FTUS, northSouth: BASE_N * FTUS, elevation: 0 } },
    { type: "set_true_north", angleDeg: NORTH_DEG },
    { type: "set_site_crs", crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS", ...crs },
    ...extra,
  ];
  return commands.reduce<ModelState>((current, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(current, command));
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: asRevision(current.revision + 1) };
  }, { modelId: "cadastral-sample", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

const encode = (text: string) => new TextEncoder().encode(text);
const geojson = (ring = PARCEL, crs: string | null = "urn:ogc:def:crs:EPSG::2283") => encode(JSON.stringify({
  type: "FeatureCollection",
  ...(crs ? { crs: { type: "name", properties: { name: crs } } } : {}),
  features: [{ type: "Feature", properties: { parcel: "SYN-0001" }, geometry: { type: "Polygon", coordinates: [ring] } }],
}));
it("runs as mutiny review cadastral on a model file and leaves it unchanged", async () => {
  const model = build();
  const parcel = geojson();
  const disk = new Map([["model.json", encode(modelFileText(model))], ["parcel.geojson", parcel]]);
  async function run(argv: readonly string[]) {
    let stdout = "", stderr = "";
    const io: MutinyIo = {
      repoRoot: "not-used", readFile: async () => { throw new Error("unscoped read"); },
      readFileIfExists: async (name) => disk.get(name) ?? null,
      writeFile: async () => { throw new Error("a cadastral review must not write"); },
      stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; },
    };
    return { code: await runMutiny(argv, io), stdout, stderr };
  }
  const ok = await run(["review", "cadastral", "model.json", "parcel.geojson", "--digest", await contentDigestOf(parcel), "--crs", "EPSG:2283"]);
  expect(ok).toMatchObject({ code: 0, stderr: "" });
  expect(ok.stdout).toContain("one parcel of 4 vertices");
  expect(ok.stdout).toContain("Nothing was added to the model.");
  const json = await run(["review", "cadastral", "model.json", "parcel.geojson", "--digest", payloadDigest(parcel), "--crs", "EPSG:2283", "--level", "site-level", "--json"]);
  expect(JSON.parse(json.stdout)).toMatchObject({ promotion: { applied: false, command: { type: "create_zone" } } });
  expect(await run(["review", "cadastral", "model.json", "parcel.geojson", "--digest", payloadDigest(geojson(PARCEL, "EPSG:2284")), "--crs", "EPSG:2283"]))
    .toMatchObject({ code: 1, stderr: expect.stringContaining("sha256 digest") });
  expect(await run(["review", "cadastral", "model.json", "parcel.geojson"])).toMatchObject({ code: 2 });
  expect([...disk.keys()]).toEqual(["model.json", "parcel.geojson"]);
});
