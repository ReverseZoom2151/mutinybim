/**
 * @jest-environment node
 *
 * The three marketplace files at the repository root let people install this
 * package as a plugin: `.claude-plugin/marketplace.json` (Claude Code),
 * `.agents/plugins/marketplace.json` (Codex) and
 * `.cursor-plugin/marketplace.json` (Cursor). They are written by hand, so
 * these tests hold them to the package they point at.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CORE_PACK_ID, bimPack, renderMcpJson } from "../src";

const REPO = join(__dirname, "../../..");
const json = (path: string) => JSON.parse(readFileSync(join(REPO, path), "utf8"));

const pluginName: string = json("packages/bim-plugin/plugin.json").name;
const coreSkill = bimPack(CORE_PACK_ID)?.skill;
const coreServerUrl = renderMcpJson().mcpServers.mutinybim?.url;

describe("marketplace files", () => {
  it("each lists this plugin once, under the package's own name", () => {
    const listed: Record<string, string[]> = {
      ".claude-plugin/marketplace.json": [pluginName],
      ".agents/plugins/marketplace.json": [pluginName],
      ".cursor-plugin/marketplace.json": [pluginName, "mutinybim-review"],
    };
    for (const [path, plugins] of Object.entries(listed)) {
      const file = json(path) as { name: string; plugins: { name: string }[] };
      expect({ path, name: file.name, plugins: file.plugins.map((p) => p.name) }).toEqual({ path, name: "mutinybim", plugins });
    }
  });

  it("Codex finds this package through its manifest", () => {
    const codex: string = json(".agents/plugins/marketplace.json").plugins[0].source.path;
    expect(json(join(codex, "plugin.json")).name).toBe(pluginName);
    expect(json(join(codex, "mcp.json"))).toEqual(renderMcpJson());
  });

  it("Cursor installs the core skill alone and connects to the core server", () => {
    const cursor: string = json(".cursor-plugin/marketplace.json").plugins[0].source;
    const manifest = json(join(cursor, ".cursor-plugin/plugin.json"));
    expect(manifest.name).toBe(pluginName);
    // No portable manifest beside it and no override, so the folder's own skills/ is what loads.
    expect(existsSync(join(REPO, cursor, "plugin.json"))).toBe(false);
    expect(manifest).not.toHaveProperty("skills");
    expect(manifest).not.toHaveProperty("mcpServers");
    expect(readdirSync(join(REPO, cursor, "skills"))).toEqual([coreSkill]);
    const skill = `skills/${coreSkill}/SKILL.md`;
    expect(readFileSync(join(REPO, cursor, skill), "utf8")).toBe(readFileSync(join(REPO, "packages/bim-plugin", skill), "utf8"));
    expect(json(join(cursor, "mcp.json"))).toEqual({ mcpServers: { mutinybim: { type: "http", url: coreServerUrl } } });
  });

  it("Cursor lists the review plugin with the same details as its portable manifest", () => {
    const entry = json(".cursor-plugin/marketplace.json").plugins[1];
    const portable = json(join(entry.source, "plugin.json"));
    const cursor = json(join(entry.source, ".cursor-plugin/plugin.json"));
    for (const key of ["name", "version", "description", "author", "repository", "license"]) expect({ key, value: cursor[key] }).toEqual({ key, value: portable[key] });
    expect(entry.name).toBe(portable.name);
    expect(entry.description).toBe(portable.description);
    expect(existsSync(join(REPO, entry.source, cursor.logo))).toBe(true);
  });

  it("Claude Code installs the core skill alone and connects to the core server", () => {
    // Claude Code does not read the package's root mcp.json, so the entry names the server itself.
    const [entry] = json(".claude-plugin/marketplace.json").plugins;
    // The source has no plugin manifest or skills/ folder. Claude must use
    // the entry itself as its manifest and read SKILL.md at the plugin root.
    expect(entry).not.toHaveProperty("displayName");
    expect(entry).toMatchObject({ strict: false, skills: ["./"] });
    expect(entry.source).toBe(`./packages/bim-plugin/skills/${coreSkill}`);
    expect(existsSync(join(REPO, entry.source, "SKILL.md"))).toBe(true);
    expect(entry.mcpServers).toEqual({ mutinybim: { type: "http", url: coreServerUrl } });
  });
});
