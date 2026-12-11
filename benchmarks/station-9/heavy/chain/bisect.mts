/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * Heavy tier: find the first upstream commit that moves the Station 9 chain's counts. Takes a good commit and a later
 * bad one, rebuilds the chain on commits between them (a binary search along main's first-parent line), and prints
 * the first commit whose element count or unexplained count differs from the good commit's.
 *
 *   node node_modules/tsx/dist/cli.mjs benchmarks/station-9/heavy/chain/bisect.mts <good> <bad> [--work <dir>]
 *
 * The chain is pinned: every probe runs this checkout's steps, STEPS.txt, expected.json, run-chain.mts and public
 * export, copied into a scratch worktree checked out at the probed commit, so only the engine changes between
 * probes. The scratch worktree (default: <tmp>/station9-bisect) is kept for the next run; `npm ci` reruns in it only
 * when package-lock.json changes. Each probe takes a full rebuild (about 25 s on a laptop) plus any npm ci.
 * Exit codes: 0 a first commit was found, or the counts don't move; 3 setup error or a commit the chain can't run on.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { bisectChain, countChanges, type ChainCounts } from "./bisect-core.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const workFlag = args.indexOf("--work");
const work = workFlag >= 0 ? args[workFlag + 1] : join(tmpdir(), "station9-bisect");
const [goodRef, badRef] = args.filter((_, i) => workFlag < 0 || (i !== workFlag && i !== workFlag + 1));
if (!goodRef || !badRef || !work) {
  console.error("usage: bisect.mts <good> <bad> [--work <dir>]");
  process.exit(3);
}

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
const fail = (why: string): never => {
  console.error(`SETUP ERROR: ${why}`);
  process.exit(3);
};
const repo = git(HERE, "rev-parse", "--show-toplevel");
const good = git(repo, "rev-parse", "--verify", `${goodRef}^{commit}`);
const bad = git(repo, "rev-parse", "--verify", `${badRef}^{commit}`);
if (spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", good, bad]).status !== 0) fail(`${goodRef} is not an ancestor of ${badRef}`);
const between = git(repo, "rev-list", "--first-parent", "--reverse", `${good}..${bad}`).split("\n").filter(Boolean);
if (!between.length) fail(`no commits from ${goodRef} to ${badRef}`);
const commits = [good, ...between];
const subject = (c: string) => git(repo, "log", "-1", "--format=%h %s", c);

// The pinned chain: this checkout's chain folder and the public export it compares with.
const CHAIN = relative(repo, HERE);
const EXPORT = relative(repo, join(HERE, "..", "..", "model", "station9-c44-public.json.gz"));
const pinned = [CHAIN, EXPORT].map((p) => ({ from: join(repo, p), to: p }));

if (!existsSync(join(work, ".git"))) {
  mkdirSync(dirname(work), { recursive: true });
  git(repo, "worktree", "add", "--detach", work, good);
}
const lockHash = () => createHash("sha256").update(readFileSync(join(work, "package-lock.json"))).digest("hex");
const STAMP = join(work, "node_modules", ".station9-bisect-lock");

async function probe(commit: string): Promise<ChainCounts> {
  git(work, "checkout", "--detach", "--force", commit);
  git(work, "clean", "-fdq", "--", "benchmarks");
  for (const p of pinned) cpSync(p.from, join(work, p.to), { recursive: true });
  const lock = lockHash();
  if (!existsSync(STAMP) || readFileSync(STAMP, "utf8") !== lock) {
    console.log(`  ${commit.slice(0, 10)}: npm ci (package-lock.json changed)`);
    if (spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: work, stdio: "ignore", shell: process.platform === "win32" }).status !== 0) fail(`npm ci failed on ${subject(commit)}`);
    writeFileSync(STAMP, lock);
  }
  const out = join(work, ".station9-bisect-out", commit.slice(0, 12));
  const run = spawnSync(process.execPath, ["--no-warnings", join("node_modules", "tsx", "dist", "cli.mjs"), join(CHAIN, "run-chain.mts"), out], { cwd: work, encoding: "utf8" });
  if (run.status !== 0 && run.status !== 1) fail(`the chain doesn't run on ${subject(commit)} (exit ${run.status}): ${(run.stderr || run.stdout).trim().split("\n").slice(-3).join(" | ")}`);
  const s = JSON.parse(readFileSync(join(out, "chain-summary.json"), "utf8"));
  const counts = { elements: s.elements, unexplained: s.unexplained };
  console.log(`  ${subject(commit)}: ${counts.elements} elements, ${counts.unexplained} unexplained`);
  return counts;
}

console.log(`Station 9 chain bisect: ${commits.length - 1} commits after ${subject(good)}, up to ${subject(bad)}\n`);
const r = await bisectChain(commits, probe);
console.log("");
if (!r.first) {
  console.log(`The counts don't move: ${r.good.elements} elements and ${r.good.unexplained} unexplained on both commits.`);
  console.log(`(${r.probed.length} commits rebuilt.) A change that keeps both counts can still move the model's sha256: run run-chain.mts on ${badRef} for that.`);
} else {
  console.log(`First commit whose counts change: ${subject(r.first)}`);
  for (const line of countChanges(r.good, r.firstCounts!)) console.log(`  ${line}`);
  console.log(`  last commit with the good counts: ${subject(r.before!)}`);
  if (countChanges(r.firstCounts!, r.bad).length) console.log(`  the counts move again later, up to ${badRef}: bisect from ${r.first.slice(0, 10)} to ${badRef} for the next change`);
  console.log(`(${r.probed.length} commits rebuilt.)`);
  console.log(`\nRead that commit: if it meant to change what the steps build, re-pin expected.json and list its elements under engineChanges; if not, it is a regression.`);
}
process.exit(0);
