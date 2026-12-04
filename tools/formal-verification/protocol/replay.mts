import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { Actor } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { DurableLog, GroupCommitMemoryStore, KEY_REUSED_MESSAGE, PipelineBrokenError, Sequencer, StaleLeaseError, type CommitOutcome, type DecidedCommit } from "@permitzip/bim-sync";
import { z } from "zod";

const clientId = z.enum(["a", "b"]);
const keyValue = z.enum(["k0", "k1"]);
const payloadValue = z.enum(["p0", "p1"]);
const dash = z.literal("-");
const revision = z.number().int().min(0).max(3);
const idleStep = z.tuple([z.enum(["init", "takeover", "write", "old-write"]), dash, dash, dash, dash, z.literal(0), revision]);
const submitStep = z.tuple([z.literal("submit"), clientId, keyValue, payloadValue, dash, z.literal(0), revision]);
const replyStep = z.tuple([z.literal("reply"), clientId, keyValue, payloadValue, z.enum(["saved", "refused"]), revision, revision]);
const trace = z.array(z.union([idleStep, submitStep, replyStep])).min(2).max(40);

type Client = z.infer<typeof clientId>;
export type Schedule = z.infer<typeof trace>;
export type ReplaySummary = { steps: number; finalRevision: number; writes: number };
type Result = { outcome: CommitOutcome } | { error: unknown };
type Pending = { key: string; payload: string; settled: Promise<Result> };
type Batch = {
  readonly keys: readonly string[];
  readonly release: () => void;
  readonly done: Promise<{ error?: unknown }>;
};

/** Pause I/O before the real store executes its fence and atomic append. */
class PausedWrites extends GroupCommitMemoryStore {
  readonly batches: Batch[] = [];

  override async flush(generation: number, commits: readonly DecidedCommit[]): Promise<void> {
    const gate = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<{ error?: unknown }>();
    this.batches.push({ keys: commits.map(c => c.idempotencyKey), release: gate.resolve, done: finished.promise });
    await gate.promise;
    try {
      await super.flush(generation, commits);
      finished.resolve({});
    } catch (error) {
      finished.resolve({ error });
      throw error;
    }
  }
}

/** An observation of implementation behavior, as distinct from an unusable schedule. */
export class ReplayMismatch extends Error {
  constructor(readonly index: number, readonly assertion: string, label: string, cause: unknown) {
    super(label + ": " + (cause instanceof Error ? cause.message : String(cause)), { cause });
  }
}

export function parseSchedule(input: unknown): Schedule {
  const steps = trace.parse(input);
  assert.equal(steps[0]?.[0], "init", "start from the initial state");
  assert.equal(steps[0]?.[6], 0, "start with no durable changes");
  assert.equal(steps.at(-1)?.[0], "reply", "end with an observed reply");
  return steps;
}

export async function replayWitness(input: unknown): Promise<ReplaySummary> {
  const steps = parseSchedule(input);
  installFirstPartyAddOns();
  const demo = createDemoModel();
  const log = new DurableLog(demo);
  const base = demo.revision;
  let previous: PausedWrites | undefined;
  let current = new PausedWrites(log);
  let sequencer = await Sequencer.start(current);
  const outcomes = new Map<Client, Pending>();
  const detached: Array<Promise<Result>> = [];
  const actors: Record<Client, Actor> = {
    a: { kind: "human", id: "formal-editor-a", name: "Test Editor A" },
    b: { kind: "human", id: "formal-editor-b", name: "Test Editor B" },
  };

  // Submission, writes and takeovers are driven by the witness, not wall-clock delays.
  // Advancing the microtask queue lets the real sequencer publish/queue the decision.
  for (const [offset, step] of steps.slice(1).entries()) {
    const [kind, client, key, payload, answer, rev, count] = step;
    const label = "step " + String(offset + 2) + " " + kind;
    const observed = (assertion: string, check: () => void) => {
      try {
        check();
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        throw new ReplayMismatch(offset + 1, assertion, label, error);
      }
    };
    if (kind === "submit") {
      assert(!outcomes.has(client), label + ": one open request per client");
      const saveKey = "formal-save-" + key;
      const settled = sequencer.submit({
        idempotencyKey: saveKey,
        baseRevision: base,
        actor: actors[client],
        clientSessionId: "formal-session-" + client,
        command: {
          type: "create_level",
          levelId: "formal-level-" + key,
          name: "Test level " + key + " " + payload,
          elevationMm: 10_000 + (key === "k1" ? 4_000 : 0) + (payload === "p1" ? 1_000 : 0),
        },
      }).then<Result, Result>(
        (outcome) => {
          if (outcome.status === "committed") {
            observed("ack-before-durability", () => assert(log.model.revision >= outcome.revision, "reported saved before durability"));
            observed("ack-without-durable-answer", () => assert.equal(log.outcomes.get(saveKey)?.status, "committed", "no durable answer"));
          }
          return { outcome };
        },
        (error: unknown) => ({ error }),
      ).catch<Result>((error: unknown) => ({ error }));
      outcomes.set(client, { key, payload, settled });
    } else if (kind === "takeover") {
      assert(!previous, label + ": only one takeover is modeled");
      previous = current;
      current = new PausedWrites(log);
      sequencer = await Sequencer.start(current);
      const head = await sequencer.head();
      observed("takeover-head", () => assert.equal(head.revision, log.model.revision, "reopened an undurable head"));
      // Clients lose their connection to the dead process, including any pending replies.
      // Keep observing old promises so a false acknowledgement is still detected below.
      for (const pending of outcomes.values()) detached.push(pending.settled);
      outcomes.clear();
    } else if (kind === "write" || kind === "old-write") {
      const holder = kind === "write" ? current : previous;
      const batch = holder?.batches.shift();
      assert(batch, label + ": expected an in-flight batch");
      const before = log.changesets.length;
      batch.release();
      const completion = await batch.done;
      if (kind === "old-write") {
        const error = completion.error;
        observed("fence-old-write", () => assert(error instanceof PipelineBrokenError, "old write not fenced"));
        observed("fence-reason", () => assert(error instanceof PipelineBrokenError && error.reason instanceof StaleLeaseError, "old write failed for the wrong reason"));
        observed("old-write-advanced-log", () => assert.equal(log.changesets.length, before, "old write advanced the log"));
      } else {
        observed("current-write-failed", () => assert.equal(completion.error, undefined, "current write failed"));
        observed("partial-batch", () => assert.equal(log.changesets.length, before + batch.keys.length, "batch did not fully land"));
      }
    } else if (kind === "reply") {
      const pending = outcomes.get(client);
      assert(pending, label + ": no request waiting for this answer");
      assert.equal(pending.key, key, label + ": reply is for a different key");
      assert.equal(pending.payload, payload, label + ": reply is for a different payload");
      const result = await pending.settled;
      if ("error" in result) {
        if (result.error instanceof ReplayMismatch) throw result.error;
        throw new Error(label + ": save request failed", { cause: result.error });
      }
      const outcome = result.outcome;
      if (answer === "saved") {
        observed("reply-not-committed", () => assert(outcome.status === "committed", "did not replay the accepted save"));
        observed("committed-revision", () => assert(outcome.status === "committed" && outcome.revision === base + rev, "different committed revision"));
        const level = log.model.elements["formal-level-" + key];
        observed("committed-level-missing", () => assert(level?.kind === "level", "saved level is missing"));
        observed("committed-payload", () => {
          assert(level?.kind === "level", "saved level is missing");
          assert.equal(level.name, "Test level " + key + " " + payload, "different saved payload");
        });
      } else {
        observed("conflicting-payload-accepted", () => assert(outcome.status === "rejected", "wrong payload was accepted"));
        observed("conflict-reason", () => assert(outcome.status === "rejected" && outcome.error.message === KEY_REUSED_MESSAGE, "wrong refusal reason"));
      }
      outcomes.delete(client);
    } else {
      throw new Error(label + ": unexpected second initial state");
    }
    await setImmediate();
    observed("durable-revision-count", () => assert.equal(log.changesets.length, count, "durable revision count differs from model"));
    observed("durable-head", () => assert.equal(log.model.revision, base + count, "durable head differs from model"));
    observed("durable-answer-count", () => assert.equal(log.outcomes.size, count, "one durable answer per committed command"));
    observed("duplicate-durable-key", () => assert.equal(new Set(log.changesets.map(c => c.idempotencyKey)).size, count, "duplicate durable key"));
  }

  // A trace may leave another client waiting. Break its connection like teardown
  // would, completing any controlled writes at the now-obsolete lease.
  const finalRevision = log.model.revision;
  const writes = log.writes;
  if (current.batches.length > 0) {
    await Sequencer.start(new PausedWrites(log));
    for (const batch of current.batches) {
      batch.release();
      await batch.done;
    }
  }
  for (const batch of previous?.batches ?? []) {
    batch.release();
    await batch.done;
  }
  for (const pending of [...detached, ...[...outcomes.values()].map(item => item.settled)]) {
    const result = await pending;
    if ("error" in result && !(result.error instanceof PipelineBrokenError)) {
      if (result.error instanceof ReplayMismatch) throw result.error;
      throw new Error("detached or unobserved request violated the replay contract", { cause: result.error });
    }
  }
  assert.equal(log.model.revision, finalRevision, "teardown added an actual revision");
  return { steps: steps.length, finalRevision: finalRevision - base, writes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, option] = process.argv.slice(2);
  if (!file || (option && option !== "--diagnostic") || process.argv.length > 4) {
    throw new Error("usage: node --import tsx replay.mts <witness.json> [--diagnostic]");
  }
  try {
    const result = await replayWitness(JSON.parse(await readFile(file, "utf8")));
    process.stdout.write(JSON.stringify(result) + "\n");
  } catch (error) {
    if (option && error instanceof ReplayMismatch) {
      console.error("MUTINY_TRACE_DIAGNOSTIC " + JSON.stringify({ index: error.index, assertion: error.assertion, message: error.message }));
    } else {
      console.error(error);
    }
    process.exitCode = 1;
  }
}
