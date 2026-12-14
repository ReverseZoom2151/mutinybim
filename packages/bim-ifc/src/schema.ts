import * as x3 from "./schema-ifc4x3";
import { IFC4_ABSTRACT, IFC4_NO_OWN_ATTRIBUTES, IFC4_OTHER_PREDEFINED, IFC4_OWN_ATTRIBUTES, IFC4_PREDEFINED, IFC4_PREDEFINED_ONLY, IFC4_STATED_ENUMS } from "./schema-ifc4";

/**
 * The two IFC schemas the writer can target, as one set of questions the
 * exporter asks: is this an entity of the schema, what attributes follow the
 * shared prefix, which PredefinedType members does it take. IFC 4.3 ADD2 is
 * the default; IFC4 ADD2 TC1 is for deliverables and checkers that still
 * require it (`exportIfc({ schema: "IFC4" })`).
 */

export type IfcSchemaId = "IFC4X3" | "IFC4";

/** The schemas `exportIfc` writes, the default first. */
export const IFC_SCHEMA_IDS: readonly IfcSchemaId[] = ["IFC4X3", "IFC4"];

export function isIfcSchemaId(v: unknown): v is IfcSchemaId {
  return v === "IFC4X3" || v === "IFC4";
}

export interface IfcSchemaFacts {
  readonly id: IfcSchemaId;
  /** What the file's FILE_SCHEMA names. */
  readonly fileSchema: "IFC4X3_ADD2" | "IFC4";
  /** The schema in words, for messages. */
  readonly label: string;
  /** The entity's name as the schema spells it, or null when it is not an element, element type or spatial zone entity of this schema. */
  ifcEntityName(entity: string): string | null;
  /** An element, element type or spatial zone entity of this schema that may be instantiated. */
  isInstantiableEntity(entity: string): boolean;
  /** The attributes the entity adds after the shared prefix, in schema order. */
  ownAttributes(entity: string): readonly string[];
  /** The PredefinedType members the entity accepts in this schema; empty when it has none. */
  predefinedTypes(entity: string): ReadonlySet<string>;
  /** The members a door's `OperationType` or a window's `PartitioningType` accepts. */
  statedEnumMembers(attribute: x3.StatedEnumAttribute): ReadonlySet<string>;
}

const IFC4X3_FACTS: IfcSchemaFacts = {
  id: "IFC4X3",
  fileSchema: "IFC4X3_ADD2",
  label: "IFC4X3_ADD2",
  ifcEntityName: x3.ifcEntityName,
  isInstantiableEntity: x3.isInstantiableEntity,
  ownAttributes: x3.ownAttributes,
  predefinedTypes: x3.predefinedTypes,
  statedEnumMembers: x3.statedEnumMembers,
};

const words = (s: string): ReadonlySet<string> => new Set(s.split(" ").filter(Boolean).map((w) => w.toUpperCase()));

function ifc4Facts(): IfcSchemaFacts {
  const noOwn = words(IFC4_NO_OWN_ATTRIBUTES);
  const onlyPredefined = words(IFC4_PREDEFINED_ONLY);
  const abstract = words(IFC4_ABSTRACT);
  const own = new Map(Object.entries(IFC4_OWN_ATTRIBUTES).map(([k, v]) => [k.toUpperCase(), v]));
  const predefined = new Map(Object.entries({ ...IFC4_PREDEFINED, ...IFC4_OTHER_PREDEFINED }).map(([k, v]) => [k.toUpperCase(), words(v)]));
  const canonical = new Map([...IFC4_NO_OWN_ATTRIBUTES.split(" "), ...IFC4_PREDEFINED_ONLY.split(" "), ...Object.keys(IFC4_OWN_ATTRIBUTES)].filter(Boolean).map((n) => [n.toUpperCase(), n]));
  const stated = { OperationType: words(IFC4_STATED_ENUMS.OperationType), PartitioningType: words(IFC4_STATED_ENUMS.PartitioningType) };
  return {
    id: "IFC4",
    fileSchema: "IFC4",
    label: "IFC4",
    ifcEntityName: (entity) => canonical.get(entity.toUpperCase()) ?? null,
    isInstantiableEntity: (entity) => {
      const upper = entity.toUpperCase();
      return canonical.has(upper) && !abstract.has(upper);
    },
    ownAttributes: (entity) => {
      const upper = entity.toUpperCase();
      if (noOwn.has(upper)) return [];
      if (onlyPredefined.has(upper)) return ["PredefinedType"];
      const found = own.get(upper);
      if (found) return found;
      throw new Error(`${entity} is not an IFC4 element, element type or spatial zone entity`);
    },
    predefinedTypes: (entity) => predefined.get(entity.toUpperCase()) ?? new Set(),
    statedEnumMembers: (attribute) => stated[attribute],
  };
}

let ifc4: IfcSchemaFacts | null = null;

/** The facts for one target schema. */
export function schemaFacts(id: IfcSchemaId = "IFC4X3"): IfcSchemaFacts {
  if (id === "IFC4X3") return IFC4X3_FACTS;
  ifc4 ??= ifc4Facts();
  return ifc4;
}
