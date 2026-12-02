/**
 * @jest-environment node
 *
 * An imported system keeps the system kind and class it was exported as
 * (#286, part B). A site storm network and a building's storm drainage are
 * both an IFC STORMWATER distribution system, and the file said nothing more,
 * so the import took the first kind registered: a civil storm system came
 * back as a plumbing storm system, with no class and without its design
 * intensity and minimum slope, and the civil storm calc no longer found it.
 * The export now names the system's kind and class in its MutinyBIM_System
 * property set and writes its values; the import takes the kind the file
 * names over the STORMWATER tie, and gives the system the class and values.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, elementClass, landImport, planIfcImport, withUpgradePolicy, type BimElement, type ImportSource, type MepSystem, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "../../bim-kernel/src/packs/scope";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportIfc, importIfc, readIfcSource } from "../src";

const PROJECT = { id: "9d2c4b1a-7e6f-4a5b-9c8d-1e2f3a4b5c6d", name: "Synthetic systems" };
const READ = { sourceId: "rt", label: "Round trip", disciplines: ["architecture", "structure", "mechanical", "plumbing", "electrical", "civil", "fire"] } as const;
const emptyModel = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const STORM_VALUES = { "civil.design_intensity": 4, "civil.min_slope": 0.5 };

/** A civil storm system with its class and values, and a plumbing storm system, each with one pipe. */
function synthetic(): ModelState {
  const m = twoLevels("import-system-kind");
  withUpgradePolicy(
    () => true,
    () => {
      m.ok({ type: "route_run", idPrefix: "st", levelId: "L1", domain: "pipe", elevationMm: -1500, size: { shape: "pipe", nominalMm: 381, material: "pe" }, system: { id: "sys-site", kind: "civil.storm", name: "Site Storm" }, points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], slopeInPerFt: 0.125 });
      m.ok({ type: "route_run", idPrefix: "rd", levelId: "L1", domain: "pipe", elevationMm: 2500, size: { shape: "pipe", nominalMm: 101.6, material: "cast_iron" }, system: { id: "sys-roof", kind: "storm", name: "Roof Storm" }, points: [{ x: 0, y: 3000 }, { x: 6000, y: 3000 }], slopeInPerFt: 0.125 });
      m.ok({ type: "set_element_class", elementIds: ["sys-site"], classId: "civil.storm_system" });
      m.ok({ type: "set_element_values", elementIds: ["sys-site"], values: STORM_VALUES });
    },
  );
  return m.head;
}

/** The systems a plan makes from the model's file (its groups changed by `edit`), by the original system's id. */
function planned(model: ModelState, edit: (source: ImportSource) => ImportSource = (s) => s) {
  const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-02T00:00:00" });
  const plan = planIfcImport(edit(readIfcSource(out.text, READ)), { model: emptyModel(), referenceId: "ref", sourceKey: "rt" });
  const of = (id: string) => plan.records.find((r): r is MepSystem => r.kind === "mep_system" && r.provenance?.ifcGlobalId === out.report.globalIds[id]);
  return { text: out.text, of };
}

const kindOf = (s: MepSystem | undefined) => (s ? { systemKind: s.systemKind, classId: s.classId ?? null, values: s.values ?? {} } : null);
const restate = (stated: { systemKind: string | null; classId: string | null } | undefined) => (s: ImportSource): ImportSource => ({ ...s, groups: s.groups.map(({ stated: _drop, ...g }) => (stated ? { ...g, stated } : g)) });

describe("an imported system keeps its system kind and class (#286 part B)", () => {
  const model = synthetic();

  it("writes each system's kind and class in its MutinyBIM_System set, and its values in their homes", () => {
    const { text } = planned(model);
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('Kind',$,IFCLABEL('civil.storm'),$)");
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('Class',$,IFCLABEL('civil.storm_system'),$)");
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('Kind',$,IFCLABEL('storm'),$)");
    expect(text).toMatch(/IFCPROPERTYSINGLEVALUE\('DesignIntensity',\$,IFCREAL\(4\.\),\$\)/);
    expect(text).toMatch(/IFCPROPERTYSINGLEVALUE\('MinimumSlope',\$,IFCREAL\(0\.5\),\$\)/);
  });

  it("plans the civil storm system as its kind, with its class and values, and the plumbing one as plumbing storm", () => {
    const { of } = planned(model);
    expect(kindOf(of("sys-site"))).toEqual({ systemKind: "civil.storm", classId: "civil.storm_system", values: STORM_VALUES });
    expect(kindOf(of("sys-roof"))).toEqual({ systemKind: "storm", classId: null, values: {} });
  });

  it("takes the kind the file names over the IFC system type both kinds share, and falls back to that type when the file names none", () => {
    // The plumbing kind is registered first, so the shared type alone picks it.
    expect(kindOf(planned(model, restate(undefined)).of("sys-site"))).toEqual({ systemKind: "storm", classId: null, values: {} });
    expect(kindOf(planned(model, restate({ systemKind: "civil.storm", classId: null })).of("sys-roof"))?.systemKind).toBe("civil.storm");
  });

  it("gives no class the model can't put on a system, and reads the type when it has no kind the file names", () => {
    const { of } = planned(model, restate({ systemKind: "zz.no_such_kind", classId: "zz.no_such_class" }));
    expect(kindOf(of("sys-site"))).toEqual({ systemKind: "storm", classId: null, values: {} });
    // A class of another kind of element isn't put on a system.
    expect(kindOf(planned(model, restate({ systemKind: "civil.storm", classId: "civil.storm_pipe" })).of("sys-site"))).toEqual({ systemKind: "civil.storm", classId: null, values: {} });
  });

  it("lands the showcase's site storm system as a civil storm system with its design intensity and minimum slope, and its pipes in it", () => {
    const source = createShowcaseDemoModel("import-system-kind-showcase");
    const out = exportIfc({ model: source, project: PROJECT, timeStamp: "2026-12-02T00:00:00" });
    const back = importIfc(out.text, { model: emptyModel(), referenceId: "ref", sourceKey: "rt", ...READ });
    const after = withUpgradePolicy(() => true, () => landImport(emptyModel(), back.records)).model;
    const byGuid = new Map<string, BimElement>();
    for (const r of Object.values(after.elements)) if ("provenance" in r && r.provenance?.ifcGlobalId) byGuid.set(r.provenance.ifcGlobalId, r);
    const of = (id: string) => byGuid.get(out.report.globalIds[id] ?? "");
    const classOf = (m: ModelState, el: BimElement) => withModelStatePacks(m, () => elementClass(m.elements, el));

    const site = of("sys-storm");
    expect(site?.kind === "mep_system" ? kindOf(site) : null).toEqual({ systemKind: "civil.storm", classId: "civil.storm_system", values: STORM_VALUES });
    // Every system keeps its kind and class: the building's storm drainage stays plumbing storm.
    for (const sys of Object.values(source.elements)) {
      if (sys.kind !== "mep_system") continue;
      const got = of(sys.id);
      if (!got) continue;
      expect([sys.id, got.kind === "mep_system" ? got.systemKind : null, classOf(after, got)]).toEqual([sys.id, sys.systemKind, classOf(source, sys)]);
    }
    const pipes = Object.values(source.elements).filter((el) => el.kind === "run_segment" && el.systemId === "sys-storm");
    expect(pipes.length).toBeGreaterThan(0);
    // Each pipe is in the landed site storm system, as the class its original is: it names no class of its own, so
    // it isn't given one, and what it is follows its system.
    for (const pipe of pipes) {
      const got = of(pipe.id);
      expect([pipe.id, got?.kind === "run_segment" ? got.systemId : null, got ? classOf(after, got) : null]).toEqual([pipe.id, site?.id, classOf(source, pipe)]);
    }
  }, 180_000);
});
