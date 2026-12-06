// SPDX-License-Identifier: Apache-2.0
/** Synthetic mixed utilities on a small campus. Run with npm run example -- site-utility-campus. */
import { building, civil, defineScript, routes, units } from "@permitzip/bim-script";

function ground(name: string, raise: number): string {
  const points: string[] = [];
  const faces: string[] = [];
  const n = 12;
  const id = (x: number, y: number) => y * (n + 1) + x + 1;
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) {
    points.push(`<P id="${id(x, y)}">${y * 5} ${x * 5} ${(10 + raise + x * 0.02).toFixed(2)}</P>`);
    if (x < n && y < n) {
      faces.push(`<F>${id(x, y)} ${id(x + 1, y)} ${id(x + 1, y + 1)}</F>`);
      faces.push(`<F>${id(x, y)} ${id(x + 1, y + 1)} ${id(x, y + 1)}</F>`);
    }
  }
  return `<Surface name="${name}"><Definition surfType="TIN"><Pnts>${points.join("")}</Pnts><Faces>${faces.join("")}</Faces></Definition></Surface>`;
}

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "run_segment", "mep_system", "civil.grading_surface"], calc: ["civil.surface_cut_fill"] },
  parameters: {},
  run(ctx) {
    ctx.label("Synthetic campus grading and site utilities");
    const level = building.level(ctx, { name: "Campus datum", elevation: units.m(0) });
    const surfaces = ground("Existing Campus", 0) + ground("Proposed Campus", 0.25);
    civil.importLandXml(ctx, { level, landXml: `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>${surfaces}</Surfaces></LandXML>` });
    const pt = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
    routes.along(ctx, { id: "campus-water", level, domain: "pipe", size: routes.pipe(units.in(4), "pvc"),
      system: { id: "campus-potable", kind: "civil.water", name: "Campus potable water" }, height: units.m(8),
      points: [pt(5, 20), pt(55, 20)] });
    routes.along(ctx, { id: "campus-sanitary", level, domain: "pipe", size: routes.pipe(units.in(6), "pvc"),
      system: { id: "campus-gravity", kind: "civil.sanitary", name: "Campus sanitary" }, height: units.m(6),
      points: [pt(20, 5), pt(20, 55)] });
    routes.along(ctx, { id: "campus-storm", level, domain: "pipe", size: routes.pipe(units.in(10), "pvc"),
      system: { id: "campus-runoff", kind: "civil.storm", name: "Campus storm drainage" }, height: units.m(7),
      points: [pt(40, 5), pt(40, 55)] });
    ctx.report("Proposed utility coordination", civil.siteUtilities(ctx));
    ctx.report("Existing-to-proposed earthwork", ctx.calc({ calc: "civil.surface_cut_fill", inputs: { existingId: "gs-existing-campus", proposedId: "gs-proposed-campus" } }));
  },
});
