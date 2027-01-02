/**
 * @jest-environment node
 *
 * The command catalog (#5283 slice 5): a verb class and a target for every
 * kernel command, as data. Fails when a kernel command has no row, when a row
 * names a command the kernel doesn't have, or when a row uses a verb or
 * target outside the closed lists. Fails on main: the catalog did not exist.
 */
import { z } from "zod";
import { COMMAND_CATALOG, COMMAND_TARGETS, COMMAND_VERBS, commandCatalogEntry, commandSchemaOptions, type CommandVerb } from "../src";

const kernelTypes = commandSchemaOptions.map((schema) => {
  const type = schema.shape.type;
  if (!(type instanceof z.ZodLiteral) || typeof type.value !== "string") throw new Error("a kernel command schema without a literal type");
  return type.value;
});

describe("command catalog", () => {
  it("has exactly one row for every kernel command, and none for anything else", () => {
    const listed = COMMAND_CATALOG.map((row) => row.type);
    expect(new Set(listed).size).toBe(listed.length);
    const missing = kernelTypes.filter((type) => !listed.includes(type as (typeof listed)[number]));
    const unknown = listed.filter((type) => !kernelTypes.includes(type));
    expect({ missing, unknown }).toEqual({ missing: [], unknown: [] });
    expect(listed.length).toBe(kernelTypes.length);
  });

  it("uses only the listed verbs and targets, and every one of them", () => {
    const verbs = Object.keys(COMMAND_VERBS);
    const targets: readonly string[] = COMMAND_TARGETS;
    expect(COMMAND_CATALOG.filter((row) => !verbs.includes(row.verb) || !targets.includes(row.target))).toEqual([]);
    expect(verbs.filter((verb) => !COMMAND_CATALOG.some((row) => row.verb === verb))).toEqual([]);
    expect(targets.filter((target) => !COMMAND_CATALOG.some((row) => row.target === target))).toEqual([]);
    expect(new Set(targets).size).toBe(targets.length);
    expect([...targets].sort()).toEqual(targets);
    for (const words of Object.values(COMMAND_VERBS)) expect(words).toMatch(/^[A-Z].*\.$/);
  });

  it("reads a command's row by type, and null for a type the kernel doesn't have", () => {
    const row = (type: string) => {
      const found = commandCatalogEntry(type);
      return found && { verb: found.verb, target: found.target };
    };
    expect(row("move_wall")).toEqual({ verb: "move", target: "wall" });
    expect(row("add_question")).toEqual({ verb: "create", target: "question" });
    expect(row("set_view_crop")).toEqual({ verb: "view-state", target: "view" });
    expect(row("create_text_note")).toEqual({ verb: "annotate", target: "text-note" });
    expect(row("place_underlay")).toEqual({ verb: "import", target: "underlay" });
    expect(row("undo")).toEqual({ verb: "undo", target: "revision" });
    expect(row("batch_edits")).toEqual({ verb: "batch", target: "model" });
    expect(row("merge_branch_part")).toEqual({ verb: "merge", target: "branch" });
    expect(row("run_insulation")).toBeNull();
    expect(row("move_wal")).toBeNull();
    expect(row("")).toBeNull();
  });

  it("keeps move to changing where something is: no move row deletes, creates or copies", () => {
    const byVerb = (verb: CommandVerb) => COMMAND_CATALOG.filter((r) => r.verb === verb).map((r) => r.type);
    expect(byVerb("move").filter((type) => /^(delete|create|copy|add)_/.test(type))).toEqual([]);
    expect(byVerb("delete").every((type) => /^(delete|remove|clear)_/.test(type))).toBe(true);
  });
});
