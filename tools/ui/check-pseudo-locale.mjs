import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildEditorDemo } from "../../packages/bim-editor/demo/build.ts";

const browser = process.argv[2];
if (!browser) throw new Error("Run npm run test:ui-local -- <path-to-chrome-or-chromium>.");
const temp = await realpath(tmpdir());
const dir = await mkdtemp(path.join(temp, "mutiny-pseudo-layout-"));
const out = path.join(dir, "bundle");
const contentType = { ".js": "text/javascript", ".css": "text/css" };
const server = createServer(async (req, res) => {
  const name = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  if (name === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>');
  }
  if (!/^\/(app\.js|styles\.css|chunks\/[a-zA-Z0-9._-]+\.js)$/.test(name)) {
    res.writeHead(404);
    return res.end();
  }
  try {
    const content = await readFile(path.join(out, name.slice(1)));
    res.writeHead(200, { "content-type": contentType[path.extname(name)] });
    return res.end(content);
  } catch {
    res.writeHead(404);
    return res.end();
  }
});

try {
  await buildEditorDemo({ outDir: out, entry: fileURLToPath(new URL("./coordination-pseudo-locale.tsx", import.meta.url)) });
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ok);
  });
  for (const theme of ["light", "dark"]) {
    const url = `http://127.0.0.1:${server.address().port}/?theme=${theme}`;
    const { stdout } = await promisify(execFile)(browser, [
      "--headless", "--disable-gpu", "--no-first-run", "--dump-dom", "--virtual-time-budget=5000",
      "--window-size=420,720", `--user-data-dir=${path.join(dir, theme)}`, url,
    ], { timeout: 45_000, windowsHide: true });
    if (!stdout.includes(`data-layout-proof="pass-${theme}"`)) {
      const observed = /data-layout-proof="([^"]+)"/.exec(stdout)?.[1] ?? "fixture did not finish";
      throw new Error(`The ${theme} coordination panel did not fit: ${observed}.`);
    }
    console.log(`Coordination passed the ${theme} expanded-copy layout at 240 px.`);
  }
} finally {
  if (server.listening) await new Promise((ok) => server.close(ok));
  if (path.dirname(dir) === temp && path.basename(dir).startsWith("mutiny-pseudo-layout-")) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
