/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { withPdfUploadHint } from "../src/pdf-upload-reference";

const reply = (body: object) => ({ content: [{ type: "text", text: JSON.stringify(body) }] });
function body(result: unknown): unknown {
  const { content: [first] } = z.object({ content: z.tuple([z.object({ text: z.string() })]) }).parse(result);
  return JSON.parse(first.text);
}
const upload = { name: "host.pdf-upload", kind: "recipe" };

it.each(["files", "project files", "PDF attachments", "upload files", "attach files", "file upload", "upload a file", " File Upload ", "attach a drawing"])(
  "finds the hosted PDF recipe first for %s without dropping general results", search => {
    const hit = { name: "IFC import (app step)", kind: "recipe" };
    const answer = reply({ search, hits: [hit], more_types: 1 });
    const result = withPdfUploadHint({ search }, answer);
    expect(result).toMatchObject({ content: [{ text: expect.stringContaining("host.pdf-upload") }] });
    expect(withPdfUploadHint({ search }, result)).toBe(result);
    expect(answer).toEqual(reply({ search, hits: [hit], more_types: 1 }));
    expect(body(result)).toEqual({ search, hits: [expect.objectContaining(upload), hit], more_types: 1 });
  });

it("keeps PDF markup first and shows how to get its source PDF", () => {
  const example = { name: "pdf-markup", kind: "example" };
  expect(body(withPdfUploadHint({ search: "pdf-markup" }, reply({ hits: [example] }))))
    .toEqual({ hits: [example, expect.objectContaining(upload)] });
  for (const args of [{ topic: "files" }, { topic: "pdf-markup" }, { example: "pdf-markup" }]) {
    const result = withPdfUploadHint(args, reply({ ...args, source: "original" }));
    expect(body(result)).toEqual({ ...args, source: "original", pdfUpload: expect.objectContaining(upload) });
  }
});

it("leaves other queries and failed or unexpected replies alone", () => {
  const answer = reply({ hits: [] });
  const direct = reply({ script: { key: "host.pdf-upload" } });
  expect(withPdfUploadHint({ search: "upload drawings" }, direct)).toBe(direct);
  for (const args of [{}, { search: "upload IFC" }, { search: "files", namespace: "documents" }, { script_id: "files" }])
    expect(withPdfUploadHint(args, answer)).toBe(answer);
  for (const result of [{ ...answer, isError: true }, { content: [{ type: "text", text: "not JSON" }] }, reply({ hits: "invalid" })])
    expect(withPdfUploadHint({ search: "files" }, result)).toBe(result);
});

it("fits a link in the default index and respects the index limit", () => {
  const read_more = "stage|namespace(+search)|search|topic|command";
  expect(body(withPdfUploadHint({}, reply({ read_more })))).toEqual({ read_more: read_more + "|pdf-upload" });
  const examples = { list: '{examples:"list"} returns names. Repeat with offset set to next_offset until null.', count: 1000 };
  const tasks = "a".repeat(6999 - JSON.stringify({ read_more, examples, tasks: "" }).length);
  const tight = body(withPdfUploadHint({}, reply({ read_more, examples, tasks })));
  expect(tight).toMatchObject({ read_more: read_more + "|pdf-upload", examples: { list: expect.stringContaining("offset=next_offset until null"), count: 1000 }, tasks });
  expect(JSON.stringify(tight).length).toBeLessThan(7000);
  const both = body(withPdfUploadHint({}, reply({ read_more, examples, tasks }), true));
  expect(both).toMatchObject({ read_more: read_more + "|pdf-upload|cad-upload", examples: { list: expect.stringContaining("offset=next_offset until null"), count: 1000 }, tasks });
  expect(JSON.stringify(both).length).toBeLessThan(7000);
  const full = reply({ read_more, tasks: "a".repeat(6920) });
  expect(withPdfUploadHint({}, full)).toBe(full);
});

it("does not repeat the topic or rewrite another host's pagination instructions", () => {
  const already = reply({ read_more: "topic|pdf-upload|search" });
  expect(withPdfUploadHint({}, already)).toBe(already);
  const examples = { list: 'Custom guide returns names. Repeat with offset set to any identifier.' };
  const shape = { read_more: "topic", examples, tasks: "" };
  const full = reply({ ...shape, tasks: "a".repeat(6999 - JSON.stringify(shape).length) });
  expect(withPdfUploadHint({}, full)).toBe(full);
});

it("adds each available hosted file recipe once when PDF help is already present", () => {
  const pdf = withPdfUploadHint({ search: "files" }, reply({ hits: [] }));
  const both = withPdfUploadHint({ search: "files" }, pdf, true);
  expect(body(both)).toEqual({ hits: [expect.objectContaining(upload), expect.objectContaining({ name: "host.cad-upload" })] });
  expect(withPdfUploadHint({ search: "files" }, both, true)).toBe(both);
});
