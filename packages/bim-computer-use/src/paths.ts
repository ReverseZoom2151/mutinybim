// SPDX-License-Identifier: Apache-2.0

import { existsSync, realpathSync } from "node:fs";
import path from "node:path";

/** True when `dir` is inside a git work tree. Traces and screenshots never go there. */
export function insideSourceTree(dir: string): boolean {
  let resolved: string;
  try { resolved = realpathSync(dir); } catch { return true; }
  for (let current = resolved; ; current = path.dirname(current)) {
    if (existsSync(path.join(current, ".git"))) return true;
    if (path.dirname(current) === current) return false;
  }
}
