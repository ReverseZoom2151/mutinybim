// SPDX-License-Identifier: Apache-2.0
/** Run with npm run example -- utility-ground-profile. All geometry is synthetic. */
import { building, civil, defineScript, routes, units } from "@permitzip/bim-script";

const LANDXML = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
  <Surface name="Existing Profile"><Definition surfType="TIN"><Pnts>
    <P id="1">0 0 5</P><P id="2">0 3 5.3</P><P id="3">2 3 5.3</P><P id="4">2 0 5</P>
    <P id="5">0 7 6</P><P id="6">0 10 7.5</P><P id="7">2 10 7.5</P><P id="8">2 7 6</P>
  </Pnts><Faces><F>1 2 3</F><F>1 3 4</F><F>5 6 7</F><F>5 7 8</F></Faces></Definition></Surface>
  <Surface name="Proposed Gap Fill"><Definition surfType="TIN"><Pnts>
    <P id="1">0 0 8</P><P id="2">0 10 8</P><P id="3">2 10 8</P><P id="4">2 0 8</P>
  </Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface>
</Surfaces></LandXML>`;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "civil.grading_surface"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Profile datum", elevation: units.m(3) });
    civil.importLandXml(ctx, { landXml: LANDXML, level });
    const pipe = routes.along(ctx, {
      id: "profile-pipe",
      level,
      domain: "pipe",
      size: routes.pipe(units.in(2), "copper"),
      system: { id: "profile-water", kind: "domestic_cold_water", name: "Synthetic water" },
      height: units.m(1),
      points: [{ x: units.m(0), y: units.m(1) }, { x: units.m(10), y: units.m(1) }],
    });
    // The other surface covers the gap. It must not be used for these stations.
    ctx.report("Sampled utility cover", civil.utilityGroundProfile(ctx, {
      surfaceId: "gs-existing-profile",
      segmentIds: [pipe.segment(1)],
      spacing: units.m(1),
      verticalUncertainty: units.mm(25),
    }));
  },
});
