/** @jest-environment node */
import { DEFAULT_SETTINGS, builtinPartType, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState } from "../src";
import { Log } from "./a13a-fixtures";
import { fittingBody } from "../src/routing/fittings/geometry";

const system = { id: "sa", name: "Supply", kind: "supply_air" as const };
const base = { type: "route_run", domain: "duct", levelId: "l1", system, elevationMm: 3000 } as const;
const mount = {
  ...base, idPrefix: "mount", faceTerminal: true, points: [{ x: 2000, y: 0 }],
  size: { shape: "round", diameter: 203.2 },
  from: { kind: "run_branch", segmentId: "main-s1", face: "bottom" },
  to: { kind: "part", partId: "grille", connectorId: "neck" },
} as const;

function run(m: ModelState, command: Command) {
  const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}
function fixture(offsetMm = 2650) {
  const seed: ModelState = { modelId: "face", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = run(seed, { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 });
  const trunk = run(level, { ...base, idPrefix: "main", size: { shape: "rect", width: 600, height: 400 }, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] });
  const diffuser = builtinPartType("builtin:supply-diffuser-24@1")!;
  return run(trunk, { type: "place_part", partId: "grille", typeId: diffuser.id, partType: diffuser.definition, levelId: "l1", position: { x: 2000, y: 0 }, offsetMm });
}

it("mounts the neck on the duct itself, with no straight piece or projecting takeoff", () => {
  const m = run(fixture(), { ...mount, points: [...mount.points] });
  expect(validateModel(m)).toEqual([]);
  expect(m.elements["main-s1"]).toMatchObject({ branches: ["mount-f1"], flow: 150 });
  expect(m.elements.grille).toMatchObject({ links: { neck: { elementId: "mount-f1", port: "branch" } } });
  expect(m.elements["mount-s1"]).toBeUndefined();
  const tap = m.elements["mount-f1"];
  if (tap?.kind !== "run_fitting") throw new Error("Missing host");
  expect(tap.ports[0]?.link).toEqual({ elementId: "grille", port: "neck" });
  expect(fittingBody(m.elements, tap).takeoffs.branch).toBe(0);
});

it("refuses older servers and a connector away from the face", () => {
  for (const [model, supported, reason] of [[fixture(), false, /server/], [fixture(2300), true, /flush/]] as const) {
    const result = withUpgradePolicy(f => supported || f !== "routing:face_terminal", () => executeCommand(model, { ...mount, points: [...mount.points] }));
    expect(result.ok ? "unexpected success" : result.error.message).toMatch(reason);
    expect(model.elements["main-s1"]).toMatchObject({ branches: [] });
  }
});

it("replays and undoes the host, connector and airflow together", () => {
  const m = new Log(fixture());
  const edit = m.ok(mount);
  expect(m.head.elements["main-s1"]).toMatchObject({ flow: 150 });
  m.ok({ type: "undo", revision: edit.revision });
  expect(m.head.elements["mount-f1"]).toBeUndefined();
  expect(m.head.elements["main-s1"]).toMatchObject({ branches: [], flow: 0 });
  expect(validateModel(m.head)).toEqual([]);
});

it.each(["grille", "main-s1"])("cleans up the mount when deleting %s", id => {
  const m = new Log(fixture());
  m.ok(mount);
  if (id === "main-s1") expect(m.refused({ type: "delete_elements", ids: [id], policy: "disconnect" })).toMatch(/depend/);
  m.ok({ type: "delete_elements", ids: [id], policy: id === "main-s1" ? "cascade" : "disconnect" });
  expect(m.head.elements["mount-f1"]).toBeUndefined();
  expect(validateModel(m.head)).toEqual([]);
});

it("refuses a second use of the same neck and a mismatched neck size", () => {
  const m = new Log(fixture());
  expect(m.refused({ ...mount, size: { shape: "round", diameter: 100 } })).toMatch(/neck size/);
  m.ok(mount);
  expect(m.refused({ ...mount, idPrefix: "second" })).toMatch(/already connected/);
  expect(m.head.elements["second-f1"]).toBeUndefined();
});

it("does not treat a riser direction as a level terminal mount", () => {
  const model = run(fixture(), { ...mount, points: [...mount.points] });
  const tap = model.elements["mount-f1"];
  if (tap?.kind !== "run_fitting" || !tap.host) throw new Error("Missing mounted terminal");
  const invalid = { ...tap, host: { ...tap.host, dir: { x: 1, y: 0 } } };
  const issues = validateModel({ ...model, elements: { ...model.elements, [tap.id]: invalid } });
  expect(issues).toContainEqual(expect.objectContaining({ code: "disconnected", message: expect.stringMatching(/terminal neck flush/) }));
});
