// SPDX-License-Identifier: Apache-2.0
import type { MutinyIo } from "./cli";
import { inspectSurveyLas } from "./survey-las";
import { inspectDelimitedSurvey, inspectSurveyPly } from "./survey-points";

export async function runSurveyInspect(args: readonly string[], io: MutinyIo): Promise<number> {
  try {
    const [file, ...flags] = args;
    if (!file) throw new Error("Use mutiny survey inspect <file.las | .ply | .csv | .xyz>.");
    if (/\.(?:laz|e57)$/iu.test(file)) throw new Error("LAZ and E57 are not read here. Keep the original and provide an uncompressed LAS copy with source conversion provenance.");
    const ext = /\.(las|ply|csv|xyz)$/iu.exec(file)?.[1]?.toLowerCase();
    if (!ext || !io.streamFile) throw new Error("This command needs a supported local survey file and a streaming file reader.");
    let columns: [number, number, number] | undefined;
    const seen = new Set<string>();
    for (let i = 0; i < flags.length; i++) {
      const flag = flags[i]!;
      if (seen.has(flag) || !["--json", "--header", "--columns"].includes(flag)) throw new Error(`Unknown or repeated survey option ${flag}.`);
      seen.add(flag);
      if (flag === "--columns") {
        const mapping = flags[++i];
        if (!mapping || !/^\d{1,2},\d{1,2},\d{1,2}$/u.test(mapping)) throw new Error("Give --columns with the explicit 1-based x,y,z column numbers.");
        columns = mapping.split(",").map(Number) as [number, number, number];
      }
    }
    const delimited = ext === "csv" || ext === "xyz";
    if (delimited && !columns) throw new Error("CSV and XYZ files need --columns with the explicit 1-based x,y,z column numbers.");
    if (!delimited && (columns || seen.has("--header"))) throw new Error("--columns and --header apply only to CSV or XYZ files.");
    const read = io.streamFile(file);
    const review = delimited ? await inspectDelimitedSurvey(read, ext, columns!, seen.has("--header"))
      : ext === "las" ? await inspectSurveyLas(read) : await inspectSurveyPly(read);
    io.stdout(JSON.stringify(review, null, 2));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
