// SPDX-License-Identifier: Apache-2.0
import { withReferenceTopic } from "@permitzip/bim-mcp";
import { z } from "zod";

const query = z.strictObject({ search: z.string().optional(), topic: z.string().optional(), example: z.string().optional() });
const answer = z.looseObject({
  isError: z.literal(false).optional(),
  content: z.tuple([z.looseObject({ type: z.literal("text"), text: z.string() })]),
});
const reference = z.looseObject({
  hits: z.array(z.unknown()).optional(), read_more: z.string().optional(),
  examples: z.looseObject({ list: z.string().optional() }).optional(),
});
const recipe = {
  kind: "recipe", name: "host.pdf-upload",
  summary: 'Upload a shared PDF to Main (up to 32 MiB). Use bim_script_reference({topic:"pdf-upload"}) for the steps. Use the saved assetRef and digest for PDF markup.',
};

const cadRecipe = {
  kind: "recipe", name: "host.cad-upload",
  summary: 'Share an original DWG or DXF in Files with approval or Project YOLO. See bim_script_reference({topic:"cad-upload"}) for the steps.',
};

/** Only a hosted session offering PDF uploads calls this. Keep ordinary file hits and the markup example intact. */
export function withPdfUploadHint(args: unknown, result: unknown, cadEnabled = false): unknown {
  const lookup = query.safeParse(args);
  if (!lookup.success || Object.keys(lookup.data).length > 1) return result;
  const { search, topic, example } = lookup.data;
  const index = search === undefined && topic === undefined && example === undefined;
  const words = (search ?? topic ?? example ?? "").trim().toLowerCase();
  const markup = /^pdf[- ]markup$/.test(words);
  const files = /^(?:(?:project )?files?|pdf attachments?|file[- ]upload|(?:upload|attach) (?:a |the )?(?:files?|drawings?|documents?))$/.test(words);
  if (!index && !markup && (example !== undefined || !files)) return result;

  const reply = answer.safeParse(result);
  if (!reply.success) return result;
  const [first] = reply.data.content;
  try {
    const data = reference.safeParse(JSON.parse(first.text));
    if (!data.success || data.data.script !== undefined) return result;
    const body = data.data;
    const includeCad = cadEnabled && files && !words.startsWith("pdf");
    if (index) {
      const pdf = withReferenceTopic(body, "pdf-upload");
      const guide = cadEnabled ? withReferenceTopic(pdf, "cad-upload") : pdf;
      if (guide === body) return result;
      return { ...reply.data, content: [{ ...first, text: JSON.stringify(guide) }] };
    }
    if (body.hits) {
      const hits = body.hits;
      const additions = (includeCad ? [recipe, cadRecipe] : [recipe]).filter(item =>
        !hits.some(hit => typeof hit === "object" && hit !== null && "name" in hit && hit.name === item.name));
      if (!additions.length) return result;
      // A markup lookup still leads with the markup example.
      hits.splice(markup || additions[0] === cadRecipe ? 1 : 0, 0, ...additions);
    } else {
      body.pdfUpload = recipe;
      if (includeCad) body.cadUpload = cadRecipe;
    }
    const text = JSON.stringify(body);
    return { ...reply.data, content: [{ ...first, text }] };
  } catch {
    return result;
  }
}
