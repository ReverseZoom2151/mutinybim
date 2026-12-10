/** @jest-environment node */
// Backlog H32: one pinned cadastral parcel reviewed through the saved site frame, in the kit.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, contentDigestOf, DEFAULT_SETTINGS, executeCommand, payloadDigest, withUpgradePolicy, ZONE_BOUNDS_FEATURE, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { civil, defineScript, reviewCadastralFootprint, runScript, sliceModel } from "../src";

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

it("refuses a changed file, a missing or different CRS, and rings it can't read", async () => {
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
  const cross = [PARCEL[0]!, PARCEL[2]!, PARCEL[1]!, PARCEL[3]!, PARCEL[0]!];
  await expect(review(geojson(cross))).rejects.toThrow(/crosses itself/);
  const duplicate = [PARCEL[0]!, ...PARCEL];
  await expect(review(geojson(duplicate))).rejects.toThrow(/repeats a vertex/);
  await expect(review(encode("POLYGON ((0x1 2, 3 2, 3 4, 0x1 2))"), { fileName: "p.wkt" })).rejects.toThrow(/finite decimal/);
  await expect(review(encode("POLYGON ((1 2 3, 3 2 3, 3 4 3, 1 2 3))"), { fileName: "p.wkt" })).rejects.toThrow(/two finite decimal/);
  await expect(review(encode(JSON.stringify({ type: "FeatureCollection", crs: { type: "name", properties: { name: "EPSG:2283" } }, features: [null] })))).rejects.toThrow(/one Polygon/);
  await expect(review(geojson(PARCEL.slice(0, -1)))).rejects.toThrow(/isn't closed/);
  const holed = encode(JSON.stringify({ type: "Polygon", crs: { type: "name", properties: { name: "EPSG:2283" } }, coordinates: [PARCEL, PARCEL] }));
  await expect(review(holed)).rejects.toThrow(/no holes/);
  await expect(review(encode("MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)))"), { fileName: "p.wkt" })).rejects.toThrow(/one WKT POLYGON/);
  await expect(review(bytes, { fileName: "parcel.kml" })).rejects.toThrow(/\.geojson, \.json or \.wkt/);
  await expect(review(bytes, { compareZoneId: "nope" })).rejects.toThrow(/isn't an outlined zone/);
});


it("inverts a non-unit saved grid scale about the projected internal origin, keeping the raw grid positions", async () => {
  const scale = 0.99996;
  const model = build([], { gridScaleFactor: scale });
  const bytes = wkt();
  const review = await reviewCadastralFootprint(model, bytes, { digest: payloadDigest(bytes), crsCode: "EPSG:2283", fileName: "p.wkt" });
  expect(review.source.gridScaleFactor).toBe(scale);
  expect(review.shared[0]!.eastWest).toBeCloseTo(PARCEL[0]![0] * FTUS, 2);
  for (const [i, point] of PARCEL.slice(0, -1).entries()) {
    const expected = toModel(point);
    expect(review.model[i]!.x).toBeCloseTo(expected.x / scale, 2);
    expect(review.model[i]!.y).toBeCloseTo(expected.y / scale, 2);
  }
  expect(review.areaM2).toBeCloseTo(100 * 60 * (FTUS / 1000 / scale) ** 2, 2);
  expect(review.perimeterM).toBeCloseTo(320 * FTUS / 1000 / scale, 2);
});

it("civil.reviewCadastralParcel reviews the pinned text in a script and proposes the zone only as an ordinary edit", async () => {
  const model = build([zoneAt("close", 4)]);
  const text = new TextDecoder().decode(wkt());
  const digest = await contentDigestOf(text);
  const features = [...Object.values(PROTOCOL_FEATURES), ZONE_BOUNDS_FEATURE];
  const script = (keepOnLevel?: string) => defineScript({
    kind: "layout",
    reads: { all: true },
    parameters: {},
    async run(ctx) {
      const review = await civil.reviewCadastralParcel(ctx, { text, fileName: "SYN-0001.wkt", digest, crsCode: "EPSG:2283", compareZoneId: "close", tolerance: 5, ...(keepOnLevel ? { keepOnLevel } : {}) });
      ctx.report("Parcel", review);
    },
  });
  const run = (s: ReturnType<typeof script>) => runScript(s, { slice: { ...sliceModel(model, s.manifest.reads), features }, values: {}, scriptHash: "sha256:cadastral" });

  const reviewOnly = await run(script());
  expect(reviewOnly.kind).toBe("edits");
  if (reviewOnly.kind !== "edits") return;
  expect(reviewOnly.steps).toBe(0);
  const reported = reviewOnly.report?.[0]?.value as { comparison: { class: string; toleranceMm: number }; promotion: { command: unknown } };
  expect(reported.comparison).toMatchObject({ class: "within_tolerance", toleranceMm: 5 });
  expect(reported.promotion.command).toBeNull();

  const kept = await run(script("site-level"));
  if (kept.kind !== "edits") throw new Error("expected an edit preview");
  const zones = kept.batches.flatMap((b) => b.commands).filter((c) => c.type === "create_zone");
  expect(zones).toHaveLength(1);
  expect(zones[0]).toMatchObject({ purpose: "civil.parcel", outline: { levelId: "site-level" } });
  expect((kept.report?.[0]?.value as { promotion: { note: string } }).promotion.note).toContain("Nothing is saved until the person applies it");

  const changed = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, async run(ctx) {
    await civil.reviewCadastralParcel(ctx, { text: `${text} `, fileName: "SYN-0001.wkt", digest, crsCode: "EPSG:2283" });
  } });
  await expect(run(changed)).rejects.toThrow(/don't match the sha512 digest/);
});
