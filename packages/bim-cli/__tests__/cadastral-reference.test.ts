/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, contentDigestOf, DEFAULT_SETTINGS, executeCommand, payloadDigest, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { reviewCadastralFootprint } from "../src/cadastral-reference";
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

/** Site to model by hand: subtract the base point, turn back by true north. */
function toModel([e, n]: readonly [number, number]) {
  const dx = (e - BASE_E) * FTUS;
  const dy = (n - BASE_N) * FTUS;
  const a = (-NORTH_DEG * Math.PI) / 180;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}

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
const wkt = (ring = PARCEL) => encode(`POLYGON ((${ring.map(([e, n]) => `${e} ${n}`).join(", ")}))`);
const zoneAt = (id: string, shiftMm: number): Command => ({
  type: "create_zone", zoneId: id, name: id, purpose: "civil.parcel",
  outline: { levelId: "site-level", outline: PARCEL.slice(0, -1).map((p) => { const m = toModel(p); return { x: m.x + shiftMm, y: m.y }; }) },
});

it("places one pinned parcel through the saved site frame and measures it against a native zone without adding anything", async () => {
  const model = build([zoneAt("close", 4), zoneAt("off", 60)]);
  const bytes = geojson();
  const before = JSON.stringify(model);
  const digest = await contentDigestOf(bytes);
  expect(digest).toMatch(/^sha512:/);
  const review = await reviewCadastralFootprint(model, bytes, { digest, crsCode: "EPSG:2283", fileName: "parcel.geojson", compareZoneId: "close", levelId: "site-level" });
  expect(review).toMatchObject({
    status: "reviewed", source: { digest, format: "geojson", crsCode: "EPSG:2283", linearUnit: "ftUS" },
    modelId: "cadastral-sample", revision: model.revision, vertices: 4,
    comparison: { zoneId: "close", toleranceMm: 10, class: "within_tolerance" },
    promotion: { applied: false, command: { type: "create_zone", purpose: "civil.parcel", outline: { levelId: "site-level" } } },
  });
  PARCEL.slice(0, -1).forEach((p, i) => {
    const expected = toModel(p);
    expect(review.model[i]!.x).toBeCloseTo(expected.x, 2);
    expect(review.model[i]!.y).toBeCloseTo(expected.y, 2);
  });
  expect(review.areaM2).toBeCloseTo(100 * 60 * (FTUS / 1000) ** 2, 2);
  expect(review.perimeterM).toBeCloseTo(320 * FTUS / 1000, 2);
  expect(review.comparison!.maxDistanceMm).toBeCloseTo(4, 1);
  expect(review.promotion.command!.outline.outline).toEqual(review.model);
  expect((await reviewCadastralFootprint(model, bytes, { digest, crsCode: "EPSG:2283", fileName: "parcel.geojson", compareZoneId: "off" })).comparison)
    .toMatchObject({ class: "outside_tolerance" });
  expect(JSON.stringify(model)).toBe(before);

  // The same ring as WKT, which carries no CRS: the caller names it.
  const text = wkt();
  // An older sha256 pin still reads.
  const fromWkt = await reviewCadastralFootprint(model, text, { digest: payloadDigest(text), crsCode: "EPSG:2283", fileName: "parcel.wkt" });
  expect(fromWkt).toMatchObject({ source: { format: "wkt" }, promotion: { command: null } });
  expect(fromWkt.model).toEqual(review.model);
});

it("refuses a changed file, a missing or different CRS, scaled grids and rings it can't read", async () => {
  const model = build();
  const bytes = geojson();
  const review = (data: Uint8Array, options: Partial<Parameters<typeof reviewCadastralFootprint>[2]> = {}) =>
    reviewCadastralFootprint(model, data, { digest: payloadDigest(data), crsCode: "EPSG:2283", fileName: "parcel.geojson", ...options });
  await expect(reviewCadastralFootprint(model, bytes, { digest: await contentDigestOf(geojson(PARCEL, "EPSG:2284")), crsCode: "EPSG:2283", fileName: "parcel.geojson" })).rejects.toThrow(/don't match the sha512 digest/);
  await expect(review(bytes, { digest: "md5:0123456789abcdef0123456789abcdef" })).rejects.toThrow(/sha512:, sha384: or sha256:/);
  await expect(review(geojson(PARCEL, null))).rejects.toThrow(/WGS84 longitude and latitude/);
  await expect(review(geojson(PARCEL, "EPSG:2284"))).rejects.toThrow(/names EPSG:2284, not EPSG:2283/);
  await expect(review(bytes, { crsCode: "EPSG:2284" })).rejects.toThrow(/doesn't reproject/);
  await expect(review(bytes, { crsCode: "the site one" })).rejects.toThrow(/EPSG code/);
  await expect(reviewCadastralFootprint(build([], { gridScaleFactor: 0.99996 }), bytes, { digest: payloadDigest(bytes), crsCode: "EPSG:2283", fileName: "p.geojson" })).rejects.toThrow(/Grid-scale/);
  await expect(review(geojson(PARCEL.slice(0, -1)))).rejects.toThrow(/isn't closed/);
  const holed = encode(JSON.stringify({ type: "Polygon", crs: { type: "name", properties: { name: "EPSG:2283" } }, coordinates: [PARCEL, PARCEL] }));
  await expect(review(holed)).rejects.toThrow(/no holes/);
  await expect(review(encode("MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)))"), { fileName: "p.wkt" })).rejects.toThrow(/one WKT POLYGON/);
  await expect(review(bytes, { fileName: "parcel.kml" })).rejects.toThrow(/\.geojson, \.json or \.wkt/);
  await expect(review(bytes, { compareZoneId: "nope" })).rejects.toThrow(/isn't an outlined zone/);
});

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
