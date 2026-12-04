import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditClippingProof } from "./proof-integrity.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const args = process.argv.slice(2);
const destination = args.shift();
if (!destination) throw new Error("Usage: node verify.mjs <packet-dir> [--numerical] [--rectangle <checkout>] [--diagonal <checkout>]");
const numericalIndex = args.indexOf("--numerical");
const numerical = numericalIndex >= 0;
if (numerical) args.splice(numericalIndex, 1);
const optional = new Map();
while (args.length) {
  const [flag, checkout] = args.splice(0, 2);
  if (!["--rectangle", "--diagonal"].includes(flag) || !checkout || optional.has(flag)) throw new Error("Invalid comparison options.");
  optional.set(flag, resolve(checkout));
}

const packetDir = resolve(destination);
const run = (binary, parameters, cwd) => execFileSync(binary, parameters, { cwd, encoding: "utf8",
  timeout: 90000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
const git = (...args) => run("git", args, root).trim();
const takeHash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const node = process.execPath;
const store = (file, content) => {
  writeFileSync(join(packetDir, file), content, { flag: "wx" });
  return { path: file, sha256: takeHash(content) };
};
const sourceRevision = git("rev-parse", "HEAD");
const sources = ["Polygon.lean", "lean-toolchain", "rational.mjs", "room-coverage.mjs", "room-coverage.test.mjs",
  "fixtures.mjs", "compare.mjs", "verify.mjs", "ClipCrossing.lean", "proof-integrity.mjs", "proof-integrity.test.mjs",
  ...(numerical ? ["numerical-partitions.test.mjs"] : [])];
// An evidence packet's source revision must actually contain the reported code.
if (git("status", "--porcelain", "--", relative(root, here))) {
  throw new Error("Commit the geometry sources before recording a verification packet.");
}
mkdirSync(packetDir, { recursive: true });

const checks = [];
const evidence = (item, id, method, scope, assumptions, tool, outputName, result) => {
  checks.push({ item, id, method, outcome: "pass", scope, assumptions, tool, artifacts: [store(outputName, result)] });
};
const nodeTool = { name: "Node.js", version: process.version };
const leanTool = { name: "Lean", version: run("lean", ["--version"], here).trim() };
function verifiedTap(tap) {
  if (!/^# tests [1-9][0-9]*$/m.test(tap) || !/^# fail 0$/m.test(tap) || /^(# skipped|# cancelled|# todo) [1-9]/m.test(tap)) {
    throw new Error("The oracle tests did not complete successfully with no skips.");
  }
  return tap;
}
const tests = verifiedTap(run(node, ["--test", "--test-reporter=tap", "room-coverage.test.mjs"], here));
evidence(5, "geometry-oracle-fixtures", "fixture-validated",
  "Exact areas on named flat-plan fixtures and 30 deterministic integral-grid controls.",
  ["Synthetic points in mm. No statement about physical accuracy, room detection, or general correctness of the oracle."],
  nodeTool, "oracle-tests.tap", tests);

const primitiveCheck = run(node, [join(here, "compare.mjs"), "primitives", root], root);
evidence(5, "geometry-kernel-primitives", "implementation-tested",
  "MutinyBIM signed-area and convex/concave clipping primitives on five synthetic controls, without holes in the clipping comparison.",
  ["Only the cases in primitives.json. Main does not yet have the complete floor coverage command."],
  nodeTool, "primitives.json", primitiveCheck);

const leanOut = run("lean", ["Polygon.lean"], here);
const axiomLine = /'MutinyGeometry\.signedDoubleArea_advanceN' (?:depends on axioms: \[(.*?)\]|does not depend on any axioms)/.exec(leanOut);
const axioms = (axiomLine?.[1] ?? "").split(/,\s*/).filter(Boolean);
const allowed = new Set(["propext", "Classical.choice", "Quot.sound"]);
if (!axiomLine || axioms.some((axiom) => !allowed.has(axiom)) || /sorry|warning:|error:/i.test(leanOut)) {
  throw new Error("Lean did not establish the theorem using only the allowed standard axioms.");
}
evidence(6, "geometry-signed-area-rotation", "proved",
  "Lean theorem MutinyGeometry.signedDoubleArea_advanceN for rational vertex lists and any number of cyclic start shifts.",
  ["Only the Lean shoelace sum. Does not prove the JS code, cell partition, overlap classifier, or floating-point kernel.",
    "Transitive axioms: " + (axioms.join(", ") || "none")],
  leanTool, "lean.log", leanOut);

const crossing = auditClippingProof(readFileSync(join(here, "ClipCrossing.lean"), "utf8"));
evidence(54, "geometry-strict-clip-crossing", "proved",
  "For strict opposite signs, Lean proves the line intersection parameter is strictly between zero and one and the interpolated signed value is zero.",
  ["Exact rational affine signed values. The proof does not cover the full polygon algorithm, boundary tolerance, or IEEE-754 operations."],
  leanTool, "clip-crossing.log", crossing.log);
evidence(101, "geometry-proof-integrity-controls", "implementation-tested",
  "Lean checks the external clipping theorem contract and rejects a placeholder, a weaker statement and a proof using an extra axiom.",
  ["This audit targets the one pinned clipping theorem, not arbitrary future proof files."],
  leanTool, "proof-integrity.tap", verifiedTap(run(node, ["--test", "--test-reporter=tap", "proof-integrity.test.mjs"], here)));

if (numerical) {
  const tap = verifiedTap(run(node, ["--import", "tsx", "--test", "--test-reporter=tap", join(here, "numerical-partitions.test.mjs")], root));
  const artifact = store("numerical-partitions.tap", tap);
  const definitions = [
    [53, "orientation-integer-roundoff", "2,048 integer orientation observations and three exact cancellation cases against an integer bound.", "Scope requires integer coordinates within 2^51 mm so coordinate subtraction is exact."],
    [54, "geometry-clipping-controls", "Shipping convex clipper agrees with fractional intersections, on-line vertices, tangent and disjoint controls in both windings.", "One vertical clipping line in a box; examples are not a proof of the floating implementation."],
    [55, "perforated-floor-partition", "All eight subsets of three rooms agree across exact partition, independent grid count and shipping clipping primitives.", "Flat synthetic footprint with a single convex hole; inclusion-exclusion combines primitive results outside production."],
    [56, "local-coordinate-stability", "One moved and rotated partition agrees at 10 km and after explicit recentering at an extreme origin.", "Does not establish stability in raw world coordinates; the extreme-origin raw shoelace result is only diagnostic."],
  ];
  for (const [item, id, scope, assumption] of definitions) {
    checks.push({ item, id, method: "implementation-tested", outcome: "pass", scope,
      assumptions: [assumption], tool: nodeTool, artifacts: [artifact] });
  }
}

for (const [option, checkout] of optional) {
  const mode = option.slice(2);
  const result = run(node, ["--import", "tsx", join(here, "compare.mjs"), mode, checkout], checkout);
  const parsed = JSON.parse(result);
  evidence(5, "geometry-floor-" + mode + "-comparison", "implementation-tested",
    "Floor coverage totals on " + parsed.assertions + " synthetic cases at " + parsed.sourceRevision + " (" + mode + " review branch).",
    ["This is a review-branch comparison, not a claim about a released floor coverage feature.",
      "Only supplied, flat, valid same-level outlines and the numeric tolerance in the attached result."],
    nodeTool, "floor-" + mode + ".json", result);
}
const sourceFiles = sources.map((file) => ({ path: file, sha256: takeHash(readFileSync(join(here, file))) }));
const packet = (selected) => ({ format: "mutinybim-verification/v1", sourceRevision, checks: selected, sourceFiles });
// The current aggregate reporter knows the original eleven claims only.
// Keep its input compatible, and emit the subsequent claims separately.
const original = ({ item }) => item === 5 || item === 6;
const manifest = packet(checks.filter(original));
console.log(JSON.stringify(manifest, null, 2));
store("geometry-evidence.json", JSON.stringify(manifest, null, 2) + "\n");
store("geometry-extension-evidence.json", JSON.stringify(packet(checks.filter((entry) => !original(entry))), null, 2) + "\n");
