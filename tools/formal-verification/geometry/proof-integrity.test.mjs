import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { auditClippingProof } from "./proof-integrity.mjs";

const source = readFileSync(new URL("./ClipCrossing.lean", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const proofStart = source.indexOf(":= by\n");
const proofEnd = source.indexOf("\n#print axioms");
assert(proofStart >= 0 && proofEnd > proofStart);

test("the actual clipping theorem meets the independently typed contract", () => {
  assert.match(auditClippingProof(source).log, /MutinyGeometry\.strictClipCrossing/);
});

test("Lean accepting a placeholder is not proof evidence", () => {
  const fake = source.slice(0, proofStart) + ":= by\n  sorry\n" + source.slice(proofEnd);
  assert.throws(() => auditClippingProof(fake), /sorryAx|declaration uses 'sorry'/);
});

test("a solved weaker statement does not satisfy the published contract", () => {
  const declaration = source.indexOf("theorem strictClipCrossing");
  assert(declaration >= 0);
  const fake = source.slice(0, declaration) + "theorem strictClipCrossing : True := True.intro\n" + source.slice(proofEnd);
  assert.throws(() => auditClippingProof(fake), /Function expected|function expected|application type mismatch/);
});

test("a proof relying on an extra axiom is rejected even when the statement is untouched", () => {
  const declaration = source.indexOf("theorem strictClipCrossing");
  const admit = "axiom extraClaim (inside outside : Rat) (hi : 0 < inside) (ho : outside < 0) :\n" +
    source.slice(source.indexOf("    0 < crossingParameter", declaration), proofStart) + "\n";
  const fake = source.slice(0, declaration) + admit + source.slice(declaration, proofStart) +
    ":= extraClaim inside outside hi ho\n" + source.slice(proofEnd);
  assert.throws(() => auditClippingProof(fake), /depends on axioms: \[[^\]]*MutinyGeometry\.extraClaim/);
});
