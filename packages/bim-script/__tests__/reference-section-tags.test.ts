/** @jest-environment node */
import { referenceTopic, searchReference } from "../src/reference";

it.each([
  ["section tag", "documents.tag"],
  ["pipe size tag in section", "documents.tag"],
  ["equipment mark in section", "documents.tag"],
  ["section note leader", "drafting.note"],
  ["section cut", "documents.sectionView"],
])("finds %s in the first three results", (query, name) => {
  expect(searchReference(query, 3).map(entry => entry.name)).toContain(name);
});

it("distinguishes a note with an attached tip from text read from the tagged element", () => {
  const note = referenceTopic("drafting.note");
  const tag = referenceTopic("documents.tag");
  expect(note?.summary).toContain("drafting.follow");
  expect(note?.summary).toContain("documents.tag");
  expect(referenceTopic("documents.sectionView")?.summary).toContain("documents.tag");
  expect(tag?.example).toContain("documents.sectionView(");
  expect(tag?.example).toContain("pipe.segment(1)");
  expect(tag?.example).toContain('fields: ["pipe.size", "pipe.system_code", "pipe.material"]');
  expect(tag?.example).toContain('template: "mark"');
});
