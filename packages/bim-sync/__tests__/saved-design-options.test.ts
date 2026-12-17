/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, designOptionBriefProblem, designOptionSelectedIds, layoutDesignOptionPair, type Command, type ModelState, type SavedVersion } from "@permitzip/bim-kernel";
import { measure } from "@permitzip/bim-units";
import { InMemoryBranchHost, readSavedDesignOptions, type SavedDesignOptionsSpec, type SyncClient } from "../src";
import { attach, avery, expectAnswer, jordan, settle, type Attached } from "./support/b8-branch-host";

const rect = (w: number, d: number, x = 0, y = 0) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d },
];
const pin = ({ versionId, revision }: SavedVersion) => ({ versionId, revision });
const save = async (client: SyncClient, name: string) => expectAnswer(await client.request({ type: "version_save", name }), "version_saved").version;
const post = async (attached: Attached, command: Command) => {
  const sent = attached.client.submit(command);
  if (!sent.ok) throw new Error(JSON.stringify(sent.error));
  await settle();
  if (attached.outcomes.at(-1)?.status !== "committed") throw new Error(JSON.stringify(attached.outcomes.at(-1)));
};

test("native record IDs follow the history protocol limit and invalid briefs request no records", () => {
  const brief: SavedDesignOptionsSpec["brief"] = {
    title: "Native plan", sources: [], envelopeId: "e".repeat(200), levelIds: ["l".repeat(200)],
    program: [{ id: "s".repeat(200), label: "Space", minimumArea: measure("area", 1, "m2"), priority: "required" }],
  };
  expect(designOptionBriefProblem(brief)).toBeNull();
  expect(designOptionSelectedIds(brief)).toHaveLength(4);
  for (const invalid of [
    { ...brief, envelopeId: "e".repeat(201) },
    { ...brief, title: "t".repeat(161) },
    { ...brief, program: Array.from({ length: 25 }, (_, i) => ({ ...brief.program[0]!, id: "space-" + i })) },
  ]) {
    expect(designOptionBriefProblem(invalid)).not.toBeNull();
    expect(designOptionSelectedIds(invalid)).toEqual([]);
  }
});

test.each([
  { modelId: "office-fitout", upperId: "L2", lockedArea: 4, plannedWidth: 3500, optionalLabel: "Studio" },
  { modelId: "long-id", upperId: "L".repeat(200), lockedArea: 4, plannedWidth: 3500, optionalLabel: "Studio" },
  { modelId: "service-depot", upperId: "l-02", lockedArea: 6, plannedWidth: 4000, optionalLabel: "Receiving bay" },
])("compares genuine saved native options and detects a moved locked outline on $modelId", async ({ modelId, upperId, lockedArea, plannedWidth, optionalLabel }) => {
  const initial: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const host = await InMemoryBranchHost.start(initial);
  const author = attach(host.main.hub, avery, "main-author", { modelId });
  const clients = [author.client];
  try {
    await settle();
    // The upper ID collides with the lower name in two cases. The third uses the full native ID length.
    await post(author, { type: "create_level", levelId: "L1", name: "L2", elevationMm: 0 });
    await post(author, { type: "create_level", levelId: upperId, name: "Upper", elevationMm: 3000 });
    await post(author, { type: "create_element", elementId: "shell", kind: "slab", levelId: "L1",
      placement: { kind: "area", outline: rect(10000, 8000) }, size: { thicknessMm: 200 } });
    await post(author, { type: "create_space", spaces: [
      { spaceId: "held", levelId: "L1", number: "01", name: "Hidden native record name", origin: { kind: "drawn" }, outline: rect(lockedArea * 500, 2000) },
      { spaceId: "flex", levelId: "L1", number: "02", name: optionalLabel, origin: { kind: "drawn" }, outline: rect(2500, 4000, 4000) },
    ] });
    const frozenBase = await save(author.client, "Frozen base");
    const seed = async (name: string, from?: string) => {
      const { branch } = expectAnswer(await author.client.request({ type: "branch_create", name, ...(from ? { from } : {}), fromRevision: frozenBase.revision }), "branch_saved");
      const served = await host.open(branch.modelId);
      if (!served) throw new Error("Missing option branch");
      const editor = attach(served.hub, avery, name + "-author", { modelId: branch.modelId });
      const reader = attach(served.hub, jordan, name + "-reader", { modelId: branch.modelId, canWrite: false });
      clients.push(editor.client, reader.client);
      await settle();
      return { branch, editor, reader };
    };
    const a = await seed("Flexible change"), b = await seed("Locked change");
    // Revision numbers can coincide on Main and another branch (#1339).
    const nested = await seed("Child option", a.branch.branchId);
    const nestedVersion = await save(nested.editor.client, "Saved child option");
    expect(nested.branch).toMatchObject({ baseRevision: frozenBase.revision, parentBranchId: a.branch.branchId });
    await post(a.editor, { type: "edit_space", spaceId: "flex", outline: rect(plannedWidth, 4000, 4000) });
    const aVersion = await save(a.editor.client, "First proposal");
    await post(a.editor, { type: "update_level", levelId: "L1", elevationMm: 150 });
    const raisedVersion = await save(a.editor.client, "Raised version");
    await post(b.editor, { type: "edit_space", spaceId: "held", levelId: upperId });
    const upstairs = await save(b.editor.client, "Same outline upstairs");
    await post(b.editor, { type: "edit_space", spaceId: "held", levelId: "L1", outline: rect(lockedArea * 500, 2000, 150) });
    const bVersion = await save(b.editor.client, "Second proposal");
    // The branch head no longer matches A's saved version.
    await post(a.editor, { type: "edit_space", spaceId: "held", outline: rect(lockedArea * 500, 2000, 250) });
    const readers = new Map([[a.branch.modelId, a.reader.client], [b.branch.modelId, b.reader.client]]);
    const spec: SavedDesignOptionsSpec = { baseModelId: modelId, frozenBase: pin(frozenBase),
      brief: { title: "Native plan brief", sources: ["Synthetic brief rev A"], envelopeId: "shell", levelIds: ["L1"], program: [
        { id: "held", label: "Held outline", minimumArea: measure("area", lockedArea, "m2"), priority: "required", retainOutline: true },
        { id: "flex", label: optionalLabel, minimumArea: measure("area", 14, "m2"), priority: "preferred" },
      ] }, options: [
        { branchId: a.branch.branchId, title: "Flexible change", saved: pin(aVersion) },
        { branchId: b.branch.branchId, title: "Locked change", saved: pin(bVersion) },
      ] };
    const withNested = new Map(readers).set(nested.branch.modelId, nested.reader.client);
    const childReport = await readSavedDesignOptions(author.client, withNested, { ...spec, options: [
      spec.options[0]!, { branchId: nested.branch.branchId, title: "Nested", saved: pin(nestedVersion) },
    ] });
    expect(childReport).toMatchObject({ options: [
      { state: "reviewed" }, { state: "not_reviewed", reason: "This option does not branch from the frozen baseline." },
    ] });
    const mainBefore = await host.main.store.head();
    const report = await readSavedDesignOptions(author.client, readers, spec);
    expect(report).toMatchObject({ state: "review", base: pin(frozenBase), briefDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/), options: [
      { state: "reviewed", saved: pin(aVersion), comparison: { status: "compared", envelope: "retained", frame: "retained",
        program: [{ id: "held", status: "met", retained: "retained" }, { id: "flex", status: "met", deltaArea: { kind: "area", value: (plannedWidth - 2500) * 0.004 } }] } },
      { state: "reviewed", saved: pin(bVersion), comparison: { status: "blocked", envelope: "retained",
        program: [{ id: "held", retained: "changed" }, { id: "flex", status: "below_target" }] } },
    ] });
    expect(JSON.stringify(report)).not.toContain("Hidden native record name");
    if (report.state !== "review" || report.options[0]?.state !== "reviewed" || report.options[1]?.state !== "reviewed") {
      throw new Error("Missing verified outline evidence");
    }
    const pair = layoutDesignOptionPair(spec.brief, report.outlineEvidence, report.options[0].outlineEvidence, report.options[1].outlineEvidence);
    expect(pair).toMatchObject({ status: "laid_out", frames: [{ decision: "compared" }, { decision: "blocked" }] });
    if (pair.status !== "laid_out") throw new Error(pair.reason);
    pair.frames[0]!.outlines[0]!.points.forEach((point, i) => {
      expect(pair.frames[1]!.outlines[0]!.points[i]!.x - point.x).toBeCloseTo(275, 9);
      expect(pair.frames[1]!.outlines[0]!.points[i]!.y).toEqual(point.y);
    });
    // A separate editor commits after version_list and before state_at. The review must
    // read the requested revision through the read-only connection, never the new head.
    let advanced = false;
    const interleaved: Pick<SyncClient, "confirmedModel" | "request"> = {
      confirmedModel: () => a.reader.client.confirmedModel(),
      async request(msg, timeoutMs) {
        if (msg.type === "state_at" && !advanced) {
          await post(a.editor, { type: "edit_space", spaceId: "held", outline: rect(lockedArea * 500, 2000, 500) });
          advanced = true;
        }
        return a.reader.client.request(msg, timeoutMs);
      },
    };
    const duringEdit = new Map<string, Pick<SyncClient, "confirmedModel" | "request">>(readers);
    duringEdit.set(a.branch.modelId, interleaved);
    expect(await readSavedDesignOptions(author.client, duringEdit, spec)).toEqual(report);
    expect(advanced).toBe(true);
    const moved = { ...spec, options: [spec.options[0]!, { ...spec.options[1]!, saved: pin(upstairs) }] };
    const missingLevel = await readSavedDesignOptions(author.client, readers, moved);
    expect(missingLevel).toMatchObject({ options: [
      { comparison: { status: "compared" } },
      { state: "reviewed", saved: pin(upstairs), comparison: { status: "unreviewed",
        program: [{ id: "held", retained: "unreviewed", status: "unsupported", area: null }, { id: "flex" }] } },
    ] });
    const bothLevels = await readSavedDesignOptions(author.client, readers, { ...moved,
      brief: { ...moved.brief, levelIds: ["L1", upperId] } });
    expect(bothLevels).toMatchObject({ options: [
      { comparison: { status: "compared", envelope: "retained" } },
      { state: "reviewed", comparison: { status: "blocked", envelope: "retained",
        program: [{ id: "held", retained: "changed", status: "met" }, { id: "flex" }] },
        outlineEvidence: { program: [
          { id: "held", shape: { level: upperId, levelElevation: { kind: "length", value: 3 } } },
          { id: "flex", shape: { level: "L1", levelElevation: { kind: "length", value: 0 } } },
        ] } },
    ] });
    const raised = await readSavedDesignOptions(author.client, readers, { ...spec,
      options: [{ ...spec.options[0]!, saved: pin(raisedVersion) }, spec.options[1]!],
    });
    expect(raised).toMatchObject({ options: [{ state: "reviewed", comparison: { status: "blocked", envelope: "changed",
      program: [{ id: "held", retained: "changed" }, { id: "flex" }] } }, { state: "reviewed" }] });
    const changedBrief = await readSavedDesignOptions(author.client, readers, { ...spec, brief: { ...spec.brief, sources: ["Synthetic brief rev B"] } });
    expect(changedBrief).toMatchObject({ state: "review" });
    expect("briefDigest" in changedBrief && changedBrief.briefDigest).not.toEqual("briefDigest" in report && report.briefDigest);
    expect(await host.main.store.head()).toEqual(mainBefore);
    const unauthorized = await readSavedDesignOptions(author.client, new Map([[a.branch.modelId, b.reader.client]]), spec);
    expect(unauthorized).toMatchObject({ options: [{ state: "not_reviewed" }, { state: "not_reviewed" }] });
    const stale = await readSavedDesignOptions(author.client, readers, { ...spec, frozenBase: { ...pin(frozenBase), revision: 0 } });
    expect(stale).toMatchObject({ state: "not_reviewed" });
  } finally {
    clients.forEach((client) => client.dispose());
  }
});
