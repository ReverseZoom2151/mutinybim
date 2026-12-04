import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { replayWitness } from "../../replay.mts";

test("committed before reply", async () => {
  const schedule = JSON.parse(await readFile(new URL("./committed-before-reply.json", import.meta.url), "utf8"));
  assert.equal(createHash("sha256").update(JSON.stringify(schedule)).digest("hex"),
    "34a50308c36c8fb20baed7cba4a87f82b94bdc18899a95cfe3415f7b7af5c727", "replay fixture changed");
  const result = await replayWitness(schedule);
  assert.equal(result.steps, schedule.length);
  assert.equal(result.finalRevision, schedule.at(-1)[6]);
});
