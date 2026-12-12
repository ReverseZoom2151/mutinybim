import { FormulaError, formulaNames, parameterOfParamDef, parseFormula, partTypeIssues, type ParamDef, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { contentHashOf, partTypeItemSchema } from "@permitzip/bim-library";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorking } from "./working";

/**
 * B05: add parameter definitions from one portable part-type library item to
 * the existing project part type with the same key, as one edit. Narrow on
 * purpose: only definitions the type does not have yet, only the names asked
 * for, and nothing else of the type changes (geometry, connectors, existing
 * definitions, type values, tag fields). Placed parts keep their stored
 * values exactly. Anything outside that refuses the whole edit, in words.
 */

const MAX_SOURCE_CHARS = 256 * 1024;
const MAX_NAMES = 24;

export interface ParameterDefinitionsApplySpec {
  /** The existing project part type, exactly as the library item keys it. */
  readonly typeId: string;
  /** The JSON body of one parts/<id>.json library item, not an archive or a script. */
  readonly sourceJson: string;
  /** The parameter names to add (native lower_snake_case names, up to 24). Every one must be new to the type. */
  readonly names: readonly string[];
}

export interface ParameterDefinitionAdded {
  readonly name: string;
  /** The field key the kernel reads it by (`param.<name>`). */
  readonly fieldKey: string;
  readonly binding: "type" | "instance";
  readonly label: string;
  readonly kind: ParamDef["kind"];
  /** The unit as the library item wrote it, if any. */
  readonly unit: string | null;
  /** A type parameter's value carried from the library item with its definition, if it had one. */
  readonly typeValueCarried: boolean;
}

export interface ParameterDefinitionsApplied {
  readonly typeId: string;
  readonly source: { readonly itemId: string; readonly key: string; readonly revision: number; readonly contentHash: string; readonly itemHash: "matches" | "not_declared" };
  readonly added: readonly ParameterDefinitionAdded[];
  /** What the type keeps unchanged: its existing definitions (by count) and every placed part's stored values. */
  readonly kept: { readonly typeParams: number; readonly instanceParams: number; readonly placedPartValues: "unchanged" };
}

type Binding = "type" | "instance";

function declared(def: Pick<PartTypeDefinition, "typeParams" | "instanceParams">): Map<string, { readonly def: ParamDef; readonly binding: Binding }[]> {
  const out = new Map<string, { def: ParamDef; binding: Binding }[]>();
  const add = (p: ParamDef, binding: Binding): void => { out.set(p.name, [...(out.get(p.name) ?? []), { def: p, binding }]); };
  for (const p of def.typeParams) add(p, "type");
  for (const p of def.instanceParams) add(p, "instance");
  return out;
}

function refuse(message: string): never {
  throw new ScriptRunError(`Nothing added: ${message}`);
}

/** Adds the named new parameter definitions from one portable library item to the project part type with the same key, as one save_part_types edit. */
export function applyParameterDefinitions(ctx: ScriptContext, spec: ParameterDefinitionsApplySpec): ParameterDefinitionsApplied {
  const planned = onWorking(ctx, "parts.applyParameterDefinitions", (model) => {
    const target = model.elements[spec.typeId];
    if (target?.kind !== "part_type") refuse(`there is no project part type ${spec.typeId} in the script's reads. Read part_type and give its exact id.`);
    const names = [...new Set(spec.names ?? [])];
    if (names.length === 0) refuse("name the parameter definitions to add (names).");
    if (names.length > MAX_NAMES) refuse(`add at most ${MAX_NAMES} definitions in one edit.`);
    if (typeof spec.sourceJson !== "string" || spec.sourceJson.length > MAX_SOURCE_CHARS) refuse(`give one part-type library item as JSON, at most ${MAX_SOURCE_CHARS} text characters.`);
    let input: unknown;
    try {
      input = JSON.parse(spec.sourceJson);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      refuse("this is not valid part-type library JSON.");
    }
    const parsed = partTypeItemSchema.safeParse(input);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path.join(".");
      refuse(`this is not a native part-type library item${field ? ` (${field})` : ""}.`);
    }
    const body = parsed.data;
    if (body.key !== target.id) refuse(`the library item is for type ${body.key}, not ${target.id}. Use the item made for this type.`);
    const contentHash = contentHashOf({ type: "part_type", body });
    if (body.contentHash !== undefined && body.contentHash !== contentHash) refuse("the library item's content does not match its stated hash. Get the item again from its source.");

    const incoming = declared(body.definition);
    const existing = declared(target.definition);
    const usedLabels = new Map([...target.definition.typeParams, ...target.definition.instanceParams].map((p) => [p.label.trim().toLowerCase(), p.name]));
    const added: ParameterDefinitionAdded[] = [];
    const typeParams = [...target.definition.typeParams];
    const instanceParams = [...target.definition.instanceParams];
    const typeValues: Record<string, PartTypeDefinition["typeValues"][string]> = { ...target.definition.typeValues };
    for (const name of names) {
      const rows = incoming.get(name) ?? [];
      if (rows.length === 0) refuse(`${name} is not declared in the library item.`);
      if (rows.length > 1) refuse(`${name} is declared more than once in the library item; fix the item first.`);
      if (existing.has(name)) refuse(`${name} is already on ${target.id}. This adds new definitions only; it never changes one the type has.`);
      const row = rows[0]!;
      const labelKey = row.def.label.trim().toLowerCase();
      const sameLabel = usedLabels.get(labelKey);
      if (sameLabel) refuse(`${name} would print the same label "${row.def.label}" as ${sameLabel} on the type. Rename one of them in the library item.`);
      usedLabels.set(labelKey, name);
      const carried = row.binding === "type" && Object.hasOwn(body.definition.typeValues, name);
      if (row.binding === "type") {
        typeParams.push(row.def);
        if (carried) typeValues[name] = body.definition.typeValues[name]!;
      } else instanceParams.push(row.def);
      added.push({ name, fieldKey: parameterOfParamDef(row.def, row.binding).key, binding: row.binding, label: row.def.label, kind: row.def.kind, unit: row.def.unit ?? null, typeValueCarried: carried });
    }
    // A computed field may only read fields the type will have after this edit.
    const known = new Set([...typeParams, ...instanceParams].map((p) => p.name));
    for (const a of added) {
      const formula = incoming.get(a.name)?.[0]?.def.formula;
      if (!formula) continue;
      let reads: Set<string>;
      try {
        reads = formulaNames(parseFormula(formula));
      } catch (error) {
        if (!(error instanceof FormulaError)) throw error;
        refuse(`${a.name}'s formula does not read: ${error.message}`);
      }
      const missing = [...reads].filter((r) => !known.has(r)).sort();
      if (missing.length) refuse(`${a.name} is computed from ${missing.join(", ")}, which ${target.id} does not have. Add ${missing.length === 1 ? "it" : "them"} in the same edit.`);
    }
    const definition: PartTypeDefinition = { ...target.definition, typeParams, instanceParams, typeValues };
    const issue = partTypeIssues(definition)[0];
    if (issue) refuse(`with these definitions the type would not be valid (${issue.field}: ${issue.message}). Add the definitions it depends on in the same edit.`);
    const receipt: ParameterDefinitionsApplied = {
      typeId: target.id,
      source: { itemId: body.id, key: body.key, revision: body.revision, contentHash, itemHash: body.contentHash === undefined ? "not_declared" : "matches" },
      added,
      kept: { typeParams: target.definition.typeParams.length, instanceParams: target.definition.instanceParams.length, placedPartValues: "unchanged" },
    };
    return { receipt, definition, typeName: target.definition.typeName };
  });
  const n = planned.receipt.added.length;
  ctx.edit({
    type: "save_part_types",
    label: `Add ${n} parameter definition${n === 1 ? "" : "s"} to ${planned.typeName} from ${planned.receipt.source.itemId} r${planned.receipt.source.revision}`.slice(0, 160),
    types: [{ typeId: planned.receipt.typeId, definition: planned.definition }],
  });
  return planned.receipt;
}
