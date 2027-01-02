/**
 * Writes the imported-ifc bench fixture (fixtures/imported-ifc/bench-office.ifc): MutinyBIM's own IFC export of the
 * seed in src/imported-ifc.ts. Run it after an exporter change alters the file, then check the answers in
 * requests/imported-ifc.v1.jsonl still hold (`npx jest packages/bim-bench/__tests__/imported-ifc-questions.test.ts`).
 *   node --import tsx packages/bim-bench/scripts/write-imported-ifc.ts            write the file
 *   node --import tsx packages/bim-bench/scripts/write-imported-ifc.ts --check    exit 1 when the file is stale
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { IMPORTED_IFC_FIXTURE, readImportedIfcFixture, writeImportedIfcFixture } from "../src/imported-ifc";

const packageDir = path.resolve(__dirname, "..");
const target = path.join(packageDir, IMPORTED_IFC_FIXTURE);
const text = writeImportedIfcFixture();
const current = (() => { try { return readImportedIfcFixture(packageDir); } catch { return undefined; } })();
if (process.argv.includes("--check")) {
  if (current !== text) {
    process.stderr.write("The imported-ifc bench fixture is stale. Run `node --import tsx packages/bim-bench/scripts/write-imported-ifc.ts` and commit the result.\n");
    process.exit(1);
  }
  process.stdout.write("The imported-ifc bench fixture is current.\n");
} else if (current === text) {
  process.stdout.write("The imported-ifc bench fixture is unchanged.\n");
} else {
  writeFileSync(target, text);
  process.stdout.write(`wrote ${path.relative(process.cwd(), target)} (${text.length} bytes)\n`);
}
