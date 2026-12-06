import { asElementId, asRevision, buildCommissioningHandover, DEFAULT_SETTINGS, type BimElement,
  type CommissioningEvidence, type CommissioningPlan, type ModelState, type RunSegment } from "../src";

const base = { version: 1, authoredRev: {} } as const;
const id = asElementId;
const scope = "site-system", discipline = "equipment";
const route = (key: string, systemId = "s1", links: RunSegment["links"] = {}): RunSegment => ({ ...base, id: id(key), kind: "run_segment", domain: "duct", systemId: id(systemId),
  levelId: id("ground"), start: { x: 0, y: 0, z: 0 }, end: { x: 1_000, y: 0, z: 0 }, size: { shape: "round", diameter: 250 }, links, branches: [], flow: 0 });
const items = [
  { ...base, id: id("ground"), kind: "level", name: "Level 1", elevationMm: 0 },
  { ...base, id: id("s1"), kind: "mep_system", name: "Supply 1", systemKind: "supply_air", domain: "duct" },
  route("first", "s1", { end: { elementId: id("second"), port: "start" } }),
  route("second", "s1", { start: { elementId: id("first"), port: "end" }, end: { elementId: id("other-system"), port: "start" } }),
  route("other-system", "s2", { start: { elementId: id("second"), port: "end" } }), route("unjoined"),
] satisfies BimElement[];
const model: ModelState = { modelId: "fixture", revision: asRevision(14), elements: Object.fromEntries(items.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
const plan: CommissioningPlan = { id: "package-1", modelId: "fixture", modelRevision: 14, systems: [{ id: scope, label: "Supply handover",
  target: { kind: "routed-system", systemId: "s1", anchorRunIds: ["first"] }, components: [{ elementId: "first", discipline }, { elementId: "second", discipline }],
  tests: [{ id: "first-test", label: "First component test", componentIds: ["first"], discipline },
    { id: "both-test", label: "Connected system test", componentIds: ["first", "second"], discipline }],
  manuals: [{ id: "manual-a", label: "Operating manual", componentId: "first", purpose: "operate", discipline: "maintenance" }],
}] };
const source = { sourceId: "record", version: "1", sha256: "a".repeat(64), recordedBy: "witness", date: "2026-03-01" } as const;
const receipt = { system: scope, modelRevision: 14 } as const;
const installed = { ...receipt, id: "start-install", componentId: "first", assetTag: "TAG-1", inspectionRef: "onsite-check", source: { ...source, kind: "installation-record" } } as const;
const warranty = { ...installed, id: "second-warranty", componentId: "second", source: { ...source, kind: "warranty" } } as const;
const test = { ...receipt, id: "first-result", testId: "first-test", outcome: "pass", methodRef: "specified-method", installations: [installed.id],
  source: { ...source, kind: "test-report", date: "2026-03-02" } } satisfies NonNullable<CommissioningEvidence["tests"]>[number];

it("keeps recorded installation, measured test report and missing coverage separate from a warranty", () => {
  const before = JSON.stringify(model);
  const report = buildCommissioningHandover(model, plan, { installations: [installed, warranty], tests: [test, { ...test, id: "both-result", testId: "both-test" }],
    manuals: [{ ...receipt, id: "manual-warranty", manualId: "manual-a", installationId: installed.id, source: { ...source, kind: "warranty" } }] });
  expect(report.systems[0]).toMatchObject({ scopeStatus: "declared-connected-routes",
    components: [{ state: "recorded", current: installed }, { state: "wrong-document", current: null, prior: [warranty] }],
    tests: [{ state: "recorded-pass", current: test }, { state: "blocked", current: null }],
    manuals: [{ state: "wrong-document", current: null }], coverage: [
      { discipline: "equipment", installations: { declared: 2, recorded: 1 }, tests: { declared: 2, passing: 1 },
        outstanding: ["Installation: second", "Test: Connected system test"] },
      { discipline: "maintenance", manuals: { declared: 1, recorded: 0 }, outstanding: ["Manual: Operating manual"] },
    ] });
  expect(JSON.stringify(model)).toBe(before);
});

it("invalidates evidence for a new saved revision or obsolete installation id", () => {
  const after = { ...model, revision: asRevision(15) };
  expect(() => buildCommissioningHandover(after, plan)).toThrow(/different saved model or revision/);
  const current = { ...installed, id: "replacement-install", modelRevision: 15 };
  const updated = buildCommissioningHandover(after, { ...plan, modelRevision: 15 }, { installations: [installed, current], tests: [
    { ...test, modelRevision: 15 },
  ] });
  expect(updated.systems[0]).toMatchObject({ components: [{ current, prior: [installed] }, { state: "missing" }],
    tests: [{ state: "blocked", current: null }, { state: "missing" }] });
  expect(buildCommissioningHandover(after, { ...plan, modelRevision: 15 }, { installations: [installed] }).systems[0]?.components[0]?.state).toBe("stale");
});

it("does not walk across wrong systems, detached elements or unread parts of a slice", () => {
  const current = plan.systems[0]!;
  const chosen = { ...plan, systems: [{ ...current, components: [...current.components,
    { elementId: "other-system", discipline }, { elementId: "unjoined", discipline }, { elementId: "unread", discipline }] }] };
  const report = buildCommissioningHandover(model, chosen);
  expect(report.systems[0]?.components.map(({ basis }) => basis)).toEqual([
    "in-declared-scope", "in-declared-scope", "outside-declared-scope", "outside-declared-scope", "model-record-unavailable",
  ]);
  expect(buildCommissioningHandover(model, chosen, {}, { completeModel: false }).systems[0]?.components[2]?.basis).toBe("unverified-scope");
  const oneSided = { ...model, elements: { ...model.elements, second: route("second", "s1") } };
  expect(buildCommissioningHandover(oneSided, plan).systems[0]?.components[1]?.basis).toBe("outside-declared-scope");
});

it("keeps explicit service links as their own scope and names an unread endpoint", () => {
  const link: BimElement = { ...base, id: id("service"), kind: "service_link", trade: "electrical", role: "branch", description: "Fixture link",
    source: { elementId: id("first"), port: "terminal", positions: [] }, members: [{ elementId: id("second"), connector: "in" },
      { elementId: id("unread"), connector: "in" }] };
  const selected: CommissioningPlan = { ...plan, systems: [{ ...plan.systems[0]!, target: { kind: "service-link", systemId: link.id } }] };
  expect(buildCommissioningHandover({ ...model, elements: { ...model.elements, service: link } }, selected).systems[0]).toMatchObject({
    scopeStatus: "declared-service-link", unreadAnchors: ["unread"], components: [{ basis: "in-declared-scope" }, { basis: "in-declared-scope" }],
  });
});

it("accepts a current manual on a known installed member but preserves a failed test and duplicate conflicts", () => {
  const manual = { ...receipt, id: "actual-manual", manualId: "manual-a", installationId: installed.id, source: { ...source, kind: "operating-manual" } } as const;
  const inputs = { installations: [installed], tests: [{ ...test, outcome: "fail" as const }], manuals: [manual] };
  expect(buildCommissioningHandover(model, plan, inputs).systems[0]).toMatchObject({ tests: [{ state: "recorded-fail" }, { state: "missing" }], manuals: [{ state: "recorded", current: manual }] });
  expect(buildCommissioningHandover(model, plan, { installations: [installed, { ...installed, id: "duplicate", assetTag: "OTHER" }], manuals: [manual] }).systems[0])
    .toMatchObject({ components: [{ state: "conflicting" }, { state: "missing" }], manuals: [{ state: "blocked", current: null }] });
  expect(() => buildCommissioningHandover(model, plan, { installations: [{ ...installed, system: "wrong" }] })).toThrow(/declared requirement/);
});

it("keeps unchanged installation and dependencies while a changed member invalidates its own declarations", () => {
  const [first, second] = buildCommissioningHandover(model, plan).systems[0]!.components;
  expect(first?.componentPin).toMatch(/^sha256:/);
  expect(second?.componentPin).not.toBe(first?.componentPin);
  const installations = [
    { ...installed, componentPin: first!.componentPin! },
    { ...installed, id: "second-install", componentId: "second", componentPin: second!.componentPin!,
      source: { ...installed.source, sha256: undefined, digest: "sha512:" + "ab".repeat(64) } },
  ];
  const scoped = buildCommissioningHandover(model, plan, { installations }).systems[0]!.components;
  const firstPin = { id: installed.id, digest: scoped[0]!.currentInstallationPin! };
  const secondPin = { id: "second-install", digest: scoped[1]!.currentInstallationPin! };
  const bundle = {
    installations, tests: [
      { ...test, installationPins: [firstPin] },
      { ...test, id: "both-result", testId: "both-test", installations: [firstPin.id, secondPin.id], installationPins: [firstPin, secondPin] },
    ],
    manuals: [{ ...receipt, id: "current-manual", manualId: "manual-a", installationId: installed.id, installationPin: firstPin.digest,
      source: { ...source, kind: "operating-manual" as const } }],
  };
  const nextPlan = { ...plan, modelRevision: 15 };
  const unchanged = { ...model, revision: asRevision(15) };
  const retained = buildCommissioningHandover(unchanged, nextPlan, bundle);
  expect(retained.sourceChecks).toBe("declared_pins_only");
  expect(retained.systems[0]).toMatchObject({
    components: [{ state: "recorded" }, { state: "recorded" }], tests: [{ state: "recorded-pass" }, { state: "recorded-pass" }],
    manuals: [{ state: "recorded" }],
  });
  const priorSecond = items.find((item): item is RunSegment => item.kind === "run_segment" && item.id === "second")!;
  const edited = { ...unchanged, elements: { ...model.elements, second: { ...priorSecond, version: 2, size: { shape: "round" as const, diameter: 300 } } } };
  expect(buildCommissioningHandover(edited, nextPlan, bundle).systems[0]).toMatchObject({
    components: [{ state: "recorded" }, { state: "stale", current: null }],
    tests: [{ state: "recorded-pass" }, { state: "stale", current: null }], manuals: [{ state: "recorded" }],
  });
  // Reusing an installation ID with altered source and tag does not carry its old tests or manuals.
  const replaced = { ...bundle, installations: [{ ...installations[0]!, assetTag: "SUBSTITUTED" }, installations[1]!] };
  expect(buildCommissioningHandover(unchanged, nextPlan, replaced).systems[0]).toMatchObject({
    components: [{ state: "recorded" }, { state: "recorded" }],
    tests: [{ state: "stale" }, { state: "stale" }], manuals: [{ state: "stale" }],
  });
  const unread = { ...model, elements: Object.fromEntries(items.filter((item) => item.id !== "ground").map((item) => [item.id, item])) };
  expect(buildCommissioningHandover(unread, plan, bundle, { completeModel: false }).systems[0]?.components).toMatchObject([
    { state: "blocked", componentPin: null }, { state: "blocked", componentPin: null },
  ]);
});

it("does not mistake a future receipt, a re-labeled receipt id or a weak digest for retained review", () => {
  const componentPin = buildCommissioningHandover(model, plan).systems[0]!.components[0]!.componentPin!;
  expect(buildCommissioningHandover(model, plan, { installations: [{ ...installed, componentPin, modelRevision: 15 }] }).systems[0]?.components[0]?.state).toBe("stale");
  expect(() => buildCommissioningHandover(model, plan, { installations: [{ ...installed, source: {
    ...installed.source, sha256: undefined, digest: "sha1:" + "0".repeat(40),
  } }] })).toThrow();
  expect(() => buildCommissioningHandover(model, plan, { tests: [{ ...test,
    installationPins: [{ id: "different-installation", digest: componentPin }] }] })).toThrow("must match a named installation");
});
