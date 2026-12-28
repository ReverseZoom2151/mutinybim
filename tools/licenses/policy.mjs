/**
 * The license allow lists, shared by the dependency check and the copied-code
 * check so both pass and fail the same licenses.
 */

/** Licenses a runtime dependency may carry. */
export const RUNTIME_ALLOWED = new Set(["Apache-2.0", "MIT", "MIT-0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "CC0-1.0", "Unlicense", "MPL-2.0", "Zlib"]);
/** Further permissive licenses allowed for development tooling only. */
export const TOOLING_ALSO_ALLOWED = new Set(["BlueOak-1.0.0", "Python-2.0", "CC-BY-4.0", "CC-BY-3.0", "BSD-3-Clause-Clear", "WTFPL"]);
/** Copyleft and source-available families that never pass. */
export const COPYLEFT = /\b(A?GPL|LGPL|SSPL|BUSL|EUPL|CPAL|OSL|RPL|Commons-Clause|Elastic)/i;
/** File-level copyleft: allowed as an unmodified dependency, never as copied code. */
export const FILE_LEVEL_COPYLEFT = new Set(["MPL-2.0", "EPL-1.0", "EPL-2.0", "CDDL-1.0", "CDDL-1.1"]);
/** Noncommercial and source-available licenses, named so the failure says why. */
export const NOT_OPEN = /(\bNC\b|-NC-|NonCommercial|PolyForm|Prosperity|SSPL|BUSL|Commons-Clause|Elastic)/i;

/** Licenses code copied into this repository may carry: the runtime list without file-level copyleft. */
export const COPIED_ALLOWED = new Set([...RUNTIME_ALLOWED].filter((id) => !FILE_LEVEL_COPYLEFT.has(id)));

/** Whether an SPDX expression is satisfied by `allowed` (OR: any branch; AND: every term). */
export function satisfies(expr, allowed) {
  const clean = expr.replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
  return clean.split(/ OR /i).some((branch) => branch.split(/ AND /i).every((term) => allowed.has(term.replace(/\+$/, "").replace(/ WITH .*/i, "").trim())));
}
