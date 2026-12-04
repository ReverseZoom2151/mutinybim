/** @jest-environment node */
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const repo = resolve(__dirname, "../../..");
const bin = "packages/bim-cli/bin/mutiny.mjs";
const rootDxf = [0,"SECTION",2,"BLOCKS",0,"BLOCK",2,"FRAME",70,4,1,"../refs/framing.dxf",0,"ENDBLK",0,"ENDSEC",0,"EOF",""].join("\n");
const referenceDxf = [0,"SECTION",2,"BLOCKS",0,"BLOCK",2,"JOISTS",70,4,1,"../details/joists.dxf",0,"ENDBLK",0,"ENDSEC",0,"EOF",""].join("\n");
const write = async (path: string, value: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
};

it("reopens a pinned drawing package on separate actual CLI invocations and reports the required nested logical slot", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "mutiny-drawing-bundle-"));
  const dir = join(tmp, "store");
  const modelA = join(tmp, "architect"), modelB = join(tmp, "engineer");
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [bin,"cad","bundle",...args,"--store",dir,"--json"], {
    cwd: repo, encoding: "utf8", timeout: 45_000,
  }));
  const setup = async (folder: string, name: string) => {
    const manifest = join(folder, "input.json");
    await Promise.all([
      write(join(folder, "plans", "coordination.dxf"), rootDxf),
      write(join(folder, "refs", "framing.dxf"), referenceDxf),
      write(join(folder, "plots", "fallback.pdf"), "%PDF-1.4 synthetic supplied fallback"),
    ]);
    await write(manifest, JSON.stringify({
      bundleId: name, revision: "01", files: [
        { path: "plans/coordination.dxf", role: "drawing" }, { path: "refs/framing.dxf", role: "asset" }, { path: "plots/fallback.pdf", role: "pdf-fallback" },
      ],
    }));
    return manifest;
  };
  try {
    const first = run("pin", await setup(modelA, "Architecture"));
    const second = run("pin", await setup(modelB, "Structure"));
    expect(await readdir(join(dir, "blobs"))).toHaveLength(3);
    expect(first.digest).not.toEqual(second.digest);
    const reopened = run("inspect", second.digest);
    expect(reopened).toMatchObject({
      cadCoverage: "incomplete",
      dependencies: [
        { from: "refs/framing.dxf", expectedSlot: "details/joists.dxf", state: "missing" },
        { from: "plans/coordination.dxf", expectedSlot: "refs/framing.dxf", state: "pinned" },
      ],
      fallbackPdfs: [{ path: "plots/fallback.pdf" }],
    });
    expect(await readFile(join(modelA, "plans", "coordination.dxf"), "utf8")).toEqual(rootDxf);
    expect(await readFile(join(modelB, "refs", "framing.dxf"), "utf8")).toEqual(referenceDxf);
  } finally {
    if (/^mutiny-drawing-bundle-[a-zA-Z0-9]+$/.test(relative(tmpdir(), tmp))) await rm(tmp, { recursive: true, force: true });
  }
}, 125_000);
