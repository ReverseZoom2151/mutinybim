import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const name = "MutinyGeometry.strictClipCrossing";
const allowed = new Set(["propext", "Classical.choice", "Quot.sound"]);

// Match the externally described contract by type checking it, not by
// matching source text. Also pin the two definitions used in its statement.
const contract = `
example (a b : Rat) : MutinyGeometry.crossingParameter a b = a / (a - b) := rfl
example (a b t : Rat) : MutinyGeometry.signedAt a b t = a - t * (a - b) := rfl
example (a b : Rat) (ha : 0 < a) (hb : b < 0) :
    0 < MutinyGeometry.crossingParameter a b ∧ MutinyGeometry.crossingParameter a b < 1 ∧
      MutinyGeometry.signedAt a b (MutinyGeometry.crossingParameter a b) = 0 :=
  MutinyGeometry.strictClipCrossing a b ha hb
#print axioms MutinyGeometry.strictClipCrossing
`;

export function auditClippingProof(source) {
  // This fresh directory is owned by this invocation and never reused.
  const temporary = mkdtempSync(join(tmpdir(), "mutiny-clip-proof-"));
  try {
    const file = join(temporary, "ClippingContract.lean");
    writeFileSync(file, source + "\n" + contract, { flag: "wx" });
    const ran = spawnSync("lean", [file], { cwd: here, encoding: "utf8", timeout: 30_000, windowsHide: true });
    if (ran.error) throw ran.error;
    const log = ran.stdout + ran.stderr;
    const axiomLines = log.split(/\r?\n/).filter((line) => line.startsWith(`'${name}' `));
    const axiomLine = axiomLines.at(-1);
    const match = /^(?:.* depends on axioms: \[(.*)\]|.* does not depend on any axioms)$/.exec(axiomLine ?? "");
    const axioms = (match?.[1] ?? "").split(/,\s*/).filter(Boolean);
    if (ran.status !== 0 || !match || axioms.some((axiom) => !allowed.has(axiom)) || /warning:|error:/i.test(log)) {
      throw new Error("Lean did not establish the pinned clipping contract using only standard axioms.\n" + log);
    }
    return { axioms, log };
  } finally {
    // Both paths are created above. Delete the file and then the empty directory.
    rmSync(join(temporary, "ClippingContract.lean"), { force: true });
    rmdirSync(temporary);
  }
}
