/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { gradePublicCase, publicCohortCases, publicSourceSha256, replayWrongTarget, type PublicCohort } from "../public-cohort";

const sample = { id: "SYN-01", task: "edit_existing", discipline: "architecture", clarity: "well_specified", model: "empty", request: "Rename level A to Target.", applies_edit: true, do_nothing_passes: false,
  reference_script: "reference/SYN-01.ts", setup_script: null, check_positive: [
    { on: "final_model", assert: ["level where id = a: name = Target"] },
    { on: "reply", must_contain: ["finished"] },
    { on: "trace", must_call_in_order: ["bim_run_script", "bim_apply_output"] },
  ], check_negative: ["agent fails to explain", { on: "tool_result", contains: ["text"] }] };
const probes = [{...sample,id:"PROBE-01", applies_edit:false}, {...sample,id:"PROBE-02",reference_script:null}, {...sample,id:"PROBE-03",reference_preview_only:true}];
const source = [sample,...probes].map((r) => JSON.stringify(r)).join("\n") + "\n";
const selected = { id: sample.id, referenceSha256: publicSourceSha256('set({level: "a"});\n'), setupSha256: null, mayChange: ["a"], mayAdd: "nothing", mayRemove: [], wrong: { from: `level: "a"`, to: `level: "b"` } };
const cohort: PublicCohort = { sourceSha256: publicSourceSha256(source), repeats: 5, cases: [selected] };
const gradeEntry = () => publicCohortCases(source,cohort)[0]!;
const model = (a: string, b: string) => ({ elements: { a: { kind: "level", id: "a", name: a }, b: { kind: "level", id: "b", name: b } } });

it("selects only the opted-in applied case at the exact public source, retaining only model checks", () => {
  const [entry] = publicCohortCases(source.replace(/\n/gu, "\r\n"),cohort);
  expect(entry?.request).toMatchObject({ request: sample.request, check_positive: [sample.check_positive[0]], check_negative: [] });
  expect(() => publicCohortCases(source + " ",cohort)).toThrow(/exact request set/);
  expect(() => publicCohortCases(source, {...cohort,cases:[selected,selected]})).toThrow(/unique public edit/);
  for (const probe of probes) expect(() => publicCohortCases(source,{...cohort,cases:[{...selected,id:probe.id}]})).toThrow(/unique public edit/);
});

it("accepts the requested state but rejects unchanged, wrong target, and collateral change with no reply or tool data", () => {
  const entry=gradeEntry(), base=model("A","B");
  expect(gradePublicCase(entry,base,model("Target","B"))).toMatchObject({verdict:"pass"});
  expect(gradePublicCase(entry,base,base)).toMatchObject({verdict:"fail",reasons:["The final model is unchanged."]});
  expect(gradePublicCase(entry,base,model("A","Target"))).toMatchObject({verdict:"fail"});
  expect(gradePublicCase(entry,base,model("Target","Not B"))).toMatchObject({verdict:"fail",reasons:["Unrequested edit to b."]});
  expect(gradePublicCase(entry,base,null)).toMatchObject({verdict:"unchecked"});
});

it("does not give a pass when a required assertion is not computable", () => {
  const [entry]=publicCohortCases(source,{...cohort,cases:[{...selected,assertions:["level where id = a: name = Target", "the condition not supported by the model checker"]}]});
  expect(gradePublicCase(entry!,model("A","B"),model("Target","B"))).toMatchObject({verdict:"unchecked"});
});

it("builds one named alternate target and refuses ambiguous or stale source", () => {
  expect(replayWrongTarget(selected,`set({level: "a"});\r\n`)).toBe(`set({level: "b"});\n`);
  expect(() => replayWrongTarget(selected,`set({level: "a"}); set({level: "a"});`)).toThrow(/one wrong-target/);
  expect(() => replayWrongTarget(selected,`set({level: "c"});`)).toThrow(/one wrong-target/);
});

it("gives equivalent added model records the same grade without pinning generated IDs", () => {
  const [entry]=publicCohortCases(source,{...cohort,cases:[{...selected,mayAdd:"1 level",assertions:["level where name = Target: count = 1"]}]});
  const base=model("A","B");
  const add=(id: string) => ({...base,elements:{ ...base.elements,[id]:{kind:"level",id,name:"Target"} }});
  expect(gradePublicCase(entry!,base,add("chosen-one"))).toMatchObject({verdict:"pass"});
  expect(gradePublicCase(entry!,base,add("chosen-two"))).toMatchObject({verdict:"pass"});
});
