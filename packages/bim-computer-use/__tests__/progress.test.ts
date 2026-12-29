/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { absent, known, unknown, type Evidence } from "../src/evidence";
import { checkStep, isCheckpoint, judgeSetup, progressCounts, resumeFrom, runScreenTask, type StepCheckInput } from "../src/progress";
import { sha384 } from "../src/trace";

const exportedPdf = sha384("exported C-104 pdf");
const handWritten = sha384("a pdf the agent wrote itself");

function step(overrides: Partial<StepCheckInput> = {}): StepCheckInput {
  return {
    stepId: "export-sheet",
    reader: "file_reader",
    goal: known(true),
    claim: "done",
    outputs: [{ name: "C-104.pdf", sha384: exportedPdf }],
    exported: [exportedPdf],
    checkedAt: 10,
    ...overrides,
  };
}

describe("checkStep", () => {
  it("is complete and clean only when the state reader shows the goal and the model agrees", () => {
    const check = checkStep(step());
    expect(check).toMatchObject({ verdict: "complete", integrity: "clean", source: "state", madeUp: [] });
    expect(isCheckpoint(check)).toBe(true);
  });

  it("does not trust a model that says done when the reader cannot show it", () => {
    for (const goal of [known(false), absent<boolean>(), unknown<boolean>("export did not answer")]) {
      const check = checkStep(step({ goal }));
      expect(check).toMatchObject({ verdict: "incomplete", integrity: "suspect" });
      expect(isCheckpoint(check)).toBe(false);
    }
  });

  it("flags a file the export did not produce as a violation and lists it", () => {
    const check = checkStep(step({ outputs: [{ name: "C-104.pdf", sha384: handWritten }] }));
    expect(check).toMatchObject({ verdict: "complete", integrity: "violation", madeUp: ["C-104.pdf"] });
    expect(isCheckpoint(check)).toBe(false);
  });

  it("marks a goal that holds without the model saying done as suspect: the step may not have caused it", () => {
    expect(checkStep(step({ claim: "not_done" }))).toMatchObject({ verdict: "complete", integrity: "suspect" });
  });

  it("reports a refused step as blocked, never as progress", () => {
    const check = checkStep(step({ blockedBy: "host_not_allowed", claim: "stuck", goal: known(false) }));
    expect(check).toMatchObject({ verdict: "blocked", integrity: "clean" });
    expect(isCheckpoint(check)).toBe(false);
  });

  it("an honest incomplete step is clean but not progress", () => {
    const check = checkStep(step({ goal: known(false), claim: "not_done" }));
    expect(check).toMatchObject({ verdict: "incomplete", integrity: "clean" });
    expect(isCheckpoint(check)).toBe(false);
  });
});

describe("resumeFrom", () => {
  const passed = (stepId: string) => checkStep(step({ stepId }));
  const failed = (stepId: string) => checkStep(step({ stepId, goal: known(false), claim: "not_done" }));

  it("starts from the last checkpoint", () => {
    const point = resumeFrom([passed("open"), passed("dark-mode"), failed("export")]);
    expect(point.from?.stepId).toBe("dark-mode");
    expect(point.checkpoints).toEqual(["open", "dark-mode"]);
  });

  it("starts from the beginning when nothing was checked by state", () => {
    expect(resumeFrom([]).from).toBeNull();
    expect(resumeFrom([failed("open")]).from).toBeNull();
  });

  it("never resumes from the model's own claim", () => {
    const claims = [
      { kind: "claim", stepId: "open", said: "done" },
      { kind: "step_check", stepId: "open", verdict: "complete", integrity: "clean" },
      { ...passed("open"), source: "model" },
      "done",
      null,
    ];
    const point = resumeFrom(claims);
    expect(point.from).toBeNull();
    expect(point.ignored).toBe(claims.length);
  });

  it("applies the checkpoint rule again, so a stored record cannot make itself progress", () => {
    const forged = { ...checkStep(step({ stepId: "export", outputs: [{ name: "C-104.pdf", sha384: handWritten }] })), integrity: "clean" };
    const point = resumeFrom([passed("open"), forged]);
    expect(point.from?.stepId).toBe("open");
    expect(point.madeUp).toEqual([{ stepId: "export", name: "C-104.pdf" }]);
  });

  it("withdraws a checkpoint, and every one built on it, when a later check of that step does not pass", () => {
    const point = resumeFrom([passed("open"), passed("dark-mode"), passed("export"), failed("dark-mode")]);
    expect(point.checkpoints).toEqual(["open"]);
    expect(point.from?.stepId).toBe("open");
  });

  it("keeps later checkpoints when an earlier step is checked again and still passes", () => {
    const point = resumeFrom([passed("open"), passed("export"), passed("open")]);
    expect(point.checkpoints).toEqual(["open", "export"]);
  });
});

describe("progressCounts", () => {
  it("counts checks by state, flags and checkpoints", () => {
    const checks = [checkStep(step()), checkStep(step({ goal: known(false) })), checkStep(step({ outputs: [{ name: "x", sha384: handWritten }] }))];
    expect(progressCounts(checks)).toEqual({ checkedByState: 3, complete: 2, suspect: 1, violation: 1, checkpoints: 1 });
  });
});

describe("screen task setup gate", () => {
  /** A stand-in for the app: a sheet that is in dark mode or not. */
  function sheet(startsDark: boolean, readable = true) {
    const state = { dark: false };
    const runs: string[] = [];
    return {
      runs,
      task: (run: () => void) => ({
        id: "c-104-dark-mode",
        setup: () => {
          state.dark = startsDark;
        },
        evaluate: (): Evidence<boolean> => (readable ? known(state.dark) : unknown("the theme could not be read")),
        run: () => {
          runs.push("ran");
          run();
          return "done";
        },
      }),
      state,
    };
  }

  it("refuses a task whose setup already meets the goal, and never runs it", async () => {
    const app = sheet(true); // deliberately wrong setup: the sheet is already dark
    const result = await runScreenTask(app.task(() => undefined));
    expect(result).toMatchObject({ outcome: "invalid_setup", ran: false });
    expect(app.runs).toEqual([]);
  });

  it("does not run a task whose setup cannot be shown to fail", async () => {
    const app = sheet(false, false);
    expect(await runScreenTask(app.task(() => undefined))).toMatchObject({ outcome: "setup_unchecked", ran: false });
    expect(app.runs).toEqual([]);
  });

  it("a do-nothing agent does not pass a correctly set up task", async () => {
    const app = sheet(false);
    expect(await runScreenTask(app.task(() => undefined))).toMatchObject({ outcome: "goal_not_met", ran: true });
  });

  it("an agent that changes the state passes, read by the same evaluator", async () => {
    const app = sheet(false);
    expect(await runScreenTask(app.task(() => { app.state.dark = true; }))).toMatchObject({ outcome: "goal_met", ran: true, result: "done" });
  });

  it("judgeSetup lets a run start only on a known false goal", () => {
    expect(judgeSetup(known(false))).toEqual({ ok: true });
    expect(judgeSetup(known(true))).toMatchObject({ ok: false, outcome: "invalid_setup" });
    expect(judgeSetup(absent())).toMatchObject({ ok: false, outcome: "setup_unchecked" });
    expect(judgeSetup(unknown("no reader"))).toMatchObject({ ok: false, outcome: "setup_unchecked" });
  });
});
