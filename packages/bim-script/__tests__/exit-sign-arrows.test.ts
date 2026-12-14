/**
 * @jest-environment node
 *
 * Idea #41, first step: an exit sign's arrow checked against the egress path
 * at a corridor turn. Station 0 style corridor: it runs east, then turns north
 * to the exit. Synthetic geometry only.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, electrical, equipment, runScript, sliceModel, units, type ExitSignArrowCheck } from "@permitzip/bim-script";

installFirstPartyAddOns();

const { ft } = units;

function levelModel(): ModelState {
  const base: ModelState = { modelId: "exit-sign-arrows", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => {
    const res = executeCommand(base, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    if (!res.ok) throw new Error(res.error.message);
    return res.model;
  });
}

const CORRIDOR = [{ id: "c100", name: "Corridor 100", level: "Level 1", polyline: [{ x: ft(2), y: ft(4) }, { x: ft(30), y: ft(4) }, { x: ft(30), y: ft(38) }] }];

type Sign = { readonly mark: string; readonly at: { x: number; y: number }; readonly rotationDeg: number; readonly arrow?: "none" | "left" | "right" | "both" };

async function check(signs: readonly Sign[], visibility = false, wall = false): Promise<ExitSignArrowCheck> {
  const base = levelModel();
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      for (const s of signs) {
        const sign = equipment.place(ctx, { level: "L1", type: "builtin:exit-sign-led@1", at: { x: ft(s.at.x), y: ft(s.at.y) }, height: ft(8), rotationDeg: s.rotationDeg, mark: s.mark });
        if (s.arrow !== undefined) electrical.setExitSignArrow(ctx, sign, s.arrow);
      }
      if (wall) building.wall(ctx, { level: "L1", from: { x: ft(32), y: ft(0) }, to: { x: ft(32), y: ft(8) }, thickness: ft(0.5), height: ft(10) });
      ctx.report("check", electrical.checkExitSignArrows(ctx, {
        paths: CORRIDOR,
        ...(visibility ? { reach: ft(8), visibility: { eyeHeight: ft(5), maxFacingDeg: 45, minTransmission: 0.8 } } : {}),
      }));
    },
  });
  const out = await runScript(script, { slice: sliceModel(base, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:exit-sign-arrows" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return out.report?.find((r) => r.label === "check")?.value as ExitSignArrowCheck;
}

describe("electrical.checkExitSignArrows (idea #41)", () => {
  it("reports missing, blocked and visible wrong-way signs independently", async () => {
    const sign: Sign = { mark: "EX-1", at: { x: 34, y: 4 }, rotationDeg: 90, arrow: "right" };
    expect((await check([], true)).decisions[0]?.status).toBe("no_visible_sign");
    const blocked = await check([sign], true, true);
    expect(blocked.decisions[0]?.status).toBe("no_visible_sign");
    expect(blocked.signs[0]?.reason).toBe("blocked");
    const behind = await check([{ ...sign, at: { x: 27, y: 4 } }], true);
    expect(behind.signs[0]?.reason).toBe("faces_away_from_path");
    expect(behind.decisions[0]?.status).toBe("no_visible_sign");
    const visible = await check([sign], true);
    expect(visible.decisions[0]?.status).toBe("visible");
    expect(visible.wrongWay).toBe(1);
  });

  it("finds a sign at the corridor turn whose arrow points the wrong way", async () => {
    // EX-1 on the east end wall faces west (rotation 90). Facing it, north is to the left.
    const res = await check([{ mark: "EX-1", at: { x: 34, y: 4 }, rotationDeg: 90, arrow: "right" }]);
    expect(res.wrongWay).toBe(1);
    expect(res.signs).toEqual([
      expect.objectContaining({ mark: "EX-1", status: "fail", arrow: "right", expected: "left", pathId: "c100" }),
    ]);
    expect(res.signs[0]!.says).toBe("EX-1 at the turn in Corridor 100 has an arrow to the right, but the path to the exit goes on to the left as read facing the sign. Set its arrow to left.");
  });

  it("passes the same sign once its arrow points along the path", async () => {
    const res = await check([{ mark: "EX-1", at: { x: 34, y: 4 }, rotationDeg: 90, arrow: "left" }]);
    expect(res.signs[0]).toEqual(expect.objectContaining({ status: "pass", arrow: "left", expected: "left" }));
    expect(res.wrongWay).toBe(0);
  });

  it("never passes a sign it can't judge, and says why", async () => {
    const res = await check([
      { mark: "EX-2", at: { x: 33, y: 3 }, rotationDeg: 90 },
      { mark: "EX-3", at: { x: 10, y: 4 }, rotationDeg: 90, arrow: "left" },
      { mark: "EX-4", at: { x: 27, y: 5 }, rotationDeg: 270, arrow: "left" },
      { mark: "EX-5", at: { x: 33, y: 5 }, rotationDeg: 90, arrow: "both" },
    ]);
    const by = Object.fromEntries(res.signs.map((s) => [s.mark, s]));
    expect(by["EX-2"]).toEqual(expect.objectContaining({ status: "not_checked", reason: "no_arrow_recorded", expected: "left", arrow: null }));
    expect(by["EX-3"]).toEqual(expect.objectContaining({ status: "not_checked", reason: "not_at_a_turn" }));
    expect(by["EX-4"]).toEqual(expect.objectContaining({ status: "not_checked", reason: "faces_away_from_path" }));
    expect(by["EX-5"]).toEqual(expect.objectContaining({ status: "not_checked", reason: "points_both_ways", arrow: "both" }));
    expect(res.checked).toBe(0);
    expect(res.notChecked).toBe(4);
  });
});
