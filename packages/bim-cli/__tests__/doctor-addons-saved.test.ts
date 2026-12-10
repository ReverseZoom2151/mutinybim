/** @jest-environment node */
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { runMutiny, type MutinyIo } from "../src/cli";

const root = __dirname;
const model = (revision: number) => ({ modelId: "synthetic", revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const addOn = (id: string, firstParty = false) => ({ addOnPack: { manifest: { id, version: "1.0.0", firstParty }, contributions: [] } });

function harness(overrides: Partial<MutinyIo> = {}) {
  const stdout = jest.fn();
  const writeFile = jest.fn();
  const writeNewFile = jest.fn();
  const readFileIfExists = jest.fn<Promise<Uint8Array | null>, [string]>();
  const io: MutinyIo = {
    repoRoot: root, readFile: jest.fn(), readFileIfExists, writeFile, writeNewFile,
    stdout, stderr: jest.fn(), env: {}, ...overrides,
  };
  const checks = (): { id: string; status: string; message: string; package?: string; cause?: string }[] =>
    JSON.parse(stdout.mock.lastCall?.[0] ?? "{}").checks;
  return { io, readFileIfExists, writeFile, writeNewFile, checks };
}

describe("mutiny doctor: opt-in add-ons", () => {
  it("tells a refused opt-in add-on apart from one that is not installed or broke while loading", async () => {
    const importModule = jest.fn(async (name: string) => {
      if (name === "@synthetic/not-installed") throw Object.assign(new Error(`Cannot find package '${name}' imported from somewhere-private`), { code: "ERR_MODULE_NOT_FOUND" });
      if (name === "@synthetic/needs-missing-peer") throw Object.assign(new Error("Cannot find package 'some-peer' imported from somewhere-private"), { code: "ERR_MODULE_NOT_FOUND" });
      if (name === "@synthetic/throws") throw new Error("private-detail");
      if (name === "@synthetic/claims-first-party") return addOn("synthetic.claims", true);
      if (name === "@synthetic/same-id") return addOn("synthetic.good");
      return addOn("synthetic.good");
    });
    const list = ["@synthetic/not-installed", "@synthetic/needs-missing-peer", "@synthetic/throws", "@synthetic/claims-first-party", "@synthetic/good", "@synthetic/same-id"];
    const h = harness({ env: { MUTINYBIM_OPT_IN_ADDONS: list.join(",") }, importModule });
    expect(await runMutiny(["doctor", "--json"], h.io)).toBe(1);
    const rows = h.checks().filter((c) => c.id === "opt-in-addons");
    expect(rows.map((c) => [c.package, c.status, c.cause])).toEqual([
      ["@synthetic/not-installed", "failed", "missing"],
      ["@synthetic/needs-missing-peer", "failed", "load_error"],
      ["@synthetic/throws", "failed", "load_error"],
      ["@synthetic/claims-first-party", "failed", "denied"],
      ["@synthetic/good", "ok", undefined],
      ["@synthetic/same-id", "failed", "denied"],
    ]);
    expect(rows[0]?.message).toMatch(/not installed/);
    expect(rows[3]?.message).toMatch(/refuse it: .*first-party/);
    expect(rows[5]?.message).toMatch(/as @synthetic\/good does/);
    expect(JSON.stringify(h.checks())).not.toMatch(/somewhere-private|private-detail/);
    expect(h.writeFile).not.toHaveBeenCalled();
    expect(h.writeNewFile).not.toHaveBeenCalled();
  });

  it("passes with a good list, skips an empty one, and refuses a list that is not package names", async () => {
    const good = harness({ env: { MUTINYBIM_OPT_IN_ADDONS: "@synthetic/good" }, importModule: async () => addOn("synthetic.good") });
    expect(await runMutiny(["doctor", "--json"], good.io)).toBe(0);
    expect(good.checks().find((c) => c.id === "opt-in-addons")).toMatchObject({ status: "ok", package: "@synthetic/good" });

    const empty = harness({ importModule: jest.fn() });
    expect(await runMutiny(["doctor", "--json"], empty.io)).toBe(0);
    expect(empty.checks().find((c) => c.id === "opt-in-addons")).toMatchObject({ status: "skipped" });
    expect(empty.io.importModule).not.toHaveBeenCalled();

    const bad = harness({ env: { MUTINYBIM_OPT_IN_ADDONS: "Not A Package" }, importModule: jest.fn() });
    expect(await runMutiny(["doctor", "--json"], bad.io)).toBe(1);
    expect(bad.checks().find((c) => c.id === "opt-in-addons")).toMatchObject({ status: "failed", message: expect.stringMatching(/Correct MUTINYBIM_OPT_IN_ADDONS/) });
    expect(bad.io.importModule).not.toHaveBeenCalled();
  });
});

describe("mutiny doctor: saved model servers and the file's folder", () => {
  const history = [{ revision: 2 }, { revision: 3 }];
  const host = { main: { head: model(3), history }, registry: {}, copies: { "synthetic~copy-a": [] } };

  it("reads a saved model server and a hosted app's saved model, without starting or changing anything", async () => {
    for (const [saved, kind] of [[host, /a saved model server/], [{ format: "mutinybim-web/model@2", host }, /a hosted app's saved model/]] as const) {
      const h = harness();
      h.readFileIfExists.mockResolvedValueOnce(encode(saved));
      expect(await runMutiny(["doctor", "non-reportable-path", "--json"], h.io)).toBe(0);
      const row = h.checks().find((c) => c.id === "model");
      expect(row).toMatchObject({ status: "ok" });
      expect(row?.message).toMatch(kind);
      expect(row?.message).toMatch(/revision 3 with 0 elements, 2 saved changes and 1 copy/);
      expect(row?.message).toMatch(/export Main's head/);
      expect(JSON.stringify(h.checks())).not.toMatch(/non-reportable-path/);
      expect(h.writeFile).not.toHaveBeenCalled();
      expect(h.writeNewFile).not.toHaveBeenCalled();
    }
  });

  it("fails a saved server whose Main is not a model", async () => {
    const h = harness();
    h.readFileIfExists.mockResolvedValueOnce(encode({ format: "mutinybim-web/model@2", host: { main: { head: { modelId: "x" } }, registry: {}, copies: {} } }));
    expect(await runMutiny(["doctor", "f", "--json"], h.io)).toBe(1);
    expect(h.checks().find((c) => c.id === "model")).toMatchObject({ status: "failed", message: expect.stringMatching(/hosted app's saved model, but its Main is not a readable model/) });
  });

  it("warns when the file's folder is read-only, says nothing about a folder it did not open a model from", async () => {
    const readOnly = harness({ folderWritable: jest.fn(async () => false) });
    readOnly.readFileIfExists.mockResolvedValueOnce(encode(model(1)));
    expect(await runMutiny(["doctor", "f", "--json"], readOnly.io)).toBe(0);
    expect(readOnly.checks().find((c) => c.id === "folder")).toMatchObject({ status: "warning", message: expect.stringMatching(/read-only/) });

    const writable = harness({ folderWritable: jest.fn(async () => true) });
    writable.readFileIfExists.mockResolvedValueOnce(encode(model(1)));
    expect(await runMutiny(["doctor", "f", "--json"], writable.io)).toBe(0);
    expect(writable.checks().find((c) => c.id === "folder")).toMatchObject({ status: "ok" });

    const missing = harness({ folderWritable: jest.fn(async () => true) });
    missing.readFileIfExists.mockResolvedValueOnce(null);
    expect(await runMutiny(["doctor", "f", "--json"], missing.io)).toBe(1);
    expect(missing.checks().some((c) => c.id === "folder")).toBe(false);
    expect(missing.io.folderWritable).not.toHaveBeenCalled();
  });
});
