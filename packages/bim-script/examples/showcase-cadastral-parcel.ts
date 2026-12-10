// SPDX-License-Identifier: Apache-2.0
/** Read-only review of the synthetic site boundary shown on Showcase sheet C-100. */
import { civil, defineScript, units } from "@permitzip/bim-script";

// Synthetic projected coordinates from the C-100 parcel, pinned independently
// of the model. The site uses EPSG:2283 and a 0.99995 combined grid factor.
// npm run example -- showcase-cadastral-parcel --showcase
const TEXT = "POLYGON ((-43.997055871 -35.998784137, 255.987344159 -35.998784137, 255.987344159 103.993935877, -43.997055871 103.993935877, -43.997055871 -35.998784137))";
const DIGEST = "sha512:3f7419aad74cf564d1fdcbe06b9a4f04f7f1a52ec532319129b971cfb41ee9366d2a256e9c8516bf48616ae1c54a34f7c3269b3d00eb31085ae2cd878c465c8e";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const review = await civil.reviewCadastralParcel(ctx, {
      text: TEXT, fileName: "showcase-parcel-b1.wkt", digest: DIGEST,
      crsCode: "EPSG:2283", compareZoneId: "civil-parcel-1", tolerance: units.mm(10),
    });
    ctx.report("C-100 parcel review", review);
  },
});
