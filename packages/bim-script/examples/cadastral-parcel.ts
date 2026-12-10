// SPDX-License-Identifier: Apache-2.0
/**
 * Review one pinned cadastral parcel through the saved site frame. The script
 * sets a synthetic project base point and projected CRS (NAD83 State Plane,
 * US survey feet) when the model has none, then reads a 100 ft by 60 ft parcel given as WKT in that
 * CRS. The text is checked against its recorded SHA-512 first; nothing is
 * reprojected or fetched. The review reports area, perimeter and the parcel's
 * plan vertices, and proposes keeping it as one civil.parcel zone: an ordinary
 * edit that lands only when the person applies the run.
 * npm run example -- cadastral-parcel
 */
import { building, civil, defineScript, units } from "@permitzip/bim-script";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
const PARCEL = "POLYGON ((1500010 2000020, 1500110 2000020, 1500110 2000080, 1500010 2000080, 1500010 2000020))";
/** Recorded when the parcel file was received; a changed file is refused. */
const PARCEL_DIGEST = "sha512:ff7c01540dbc4c68afd0d5dde967fe29f00e9b91d5ab32246cc073fe26306eebf8f252958ba8672b62d0c9f48c03f1f1f2054aea66c86419fc80e6a5e42cf2ab";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // A model that already has its base point or CRS keeps them; the parcel must be in the site's CRS.
    const site = ctx.model.ofKind("site")[0] as { basePointShared?: { eastWest: number; northSouth: number }; crs?: { crsCode?: string } } | undefined;
    if (!site?.basePointShared || (site.basePointShared.eastWest === 0 && site.basePointShared.northSouth === 0)) {
      ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 1_500_000 * FTUS, northSouth: 2_000_000 * FTUS, elevation: 0 } });
    }
    if (!site?.crs?.crsCode) building.setSiteCrs(ctx, { crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS" });
    const review = await civil.reviewCadastralParcel(ctx, {
      text: PARCEL, fileName: "SYN-0001.wkt", digest: PARCEL_DIGEST, crsCode: "EPSG:2283", keepOnLevel: level,
    });
    ctx.report("Cadastral parcel", {
      vertices: review.vertices, areaM2: review.areaM2, perimeterM: review.perimeterM,
      planVerticesMm: review.model, proposedZone: review.promotion.command?.zoneId ?? null, note: review.promotion.note,
    });
    ctx.label(`Parcel SYN-0001: ${review.areaM2} m², proposed as a parcel zone`);
  },
});
