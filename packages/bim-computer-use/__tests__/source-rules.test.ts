/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
// SPDX-License-Identifier: Apache-2.0
//
// The package's source checks prove they can fail before they are trusted (#3514): each self-tests against its own
// must-catch and must-pass lines with the same function the real scan uses, finding nothing to scan is a failure,
// and every finding names the file and line.

import path from "node:path";
import {
  NO_PRESS_BY_LABEL, packageSources, readSource, runRule, scan, selfTest, SOURCE_RULES, type SourceRule,
} from "../testing/source-rules";

const FIXTURE = path.join(__dirname, "fixtures/press-by-label.bad.txt");

describe("the self-test runner", () => {
  const rule: SourceRule = { id: "no-foo", why: "test", flags: (line) => /foo/.test(line), mustCatch: ["foo()"], mustPass: ["bar()"] };

  it("passes a rule that catches its must-catch lines and leaves its must-pass lines", () => {
    expect(selfTest(rule)).toEqual([]);
  });

  it("fails a rule that stopped matching, matches everything, or has no fixtures", () => {
    expect(selfTest({ ...rule, flags: () => false })).toEqual(["[no-foo] missed a must-catch line: foo()"]);
    expect(selfTest({ ...rule, flags: () => true })).toEqual(["[no-foo] flagged a must-pass line: bar()"]);
    expect(selfTest({ ...rule, mustCatch: [], mustPass: [] })).toHaveLength(2);
  });

  it("does not scan with a broken rule, and treats nothing to scan as a failure", () => {
    const files = [{ path: "a.ts", text: "foo()\n" }];
    expect(runRule({ ...rule, flags: () => false }, files)).toEqual({ problems: ["[no-foo] missed a must-catch line: foo()"], findings: [] });
    expect(runRule(rule, [])).toEqual({ problems: ["[no-foo] found nothing to scan"], findings: [] });
    expect(runRule(rule, [{ path: "empty.ts", text: "  \n" }])).toEqual({ problems: ["[no-foo] found nothing to scan"], findings: [] });
  });

  it("names the file and line of every finding", () => {
    expect(runRule(rule, [{ path: "src/a.ts", text: "bar()\r\n  foo(1)\nbar()\nfoo(2)" }])).toEqual({
      problems: [],
      findings: ["src/a.ts:2: [no-foo] foo(1)", "src/a.ts:4: [no-foo] foo(2)"],
    });
  });
});

describe("bim-computer-use source rules", () => {
  const sources = packageSources();

  it("reads the package's runtime sources and nothing else", () => {
    expect(sources.length).toBeGreaterThan(8);
    expect(sources.every((file) => file.path.startsWith("packages/bim-computer-use/src/") && /\.tsx?$/.test(file.path))).toBe(true);
  });

  it.each(SOURCE_RULES.map((rule) => [rule.id, rule] as const))("%s self-tests, then finds nothing in src", (_id, rule) => {
    expect(runRule(rule, sources)).toEqual({ problems: [], findings: [] });
  });

  it("flags the deliberately bad helper at the lines marked BAD, file and line named", () => {
    const fixture = readSource(FIXTURE);
    const bad = fixture.text.split(/\r?\n/).flatMap((line, index) => (line.includes("// BAD") ? [index + 1] : []));
    expect(bad.length).toBe(2);
    const findings = scan(NO_PRESS_BY_LABEL, [fixture]);
    expect(findings.map((finding) => Number(/:(\d+): /.exec(finding)?.[1]))).toEqual(bad);
    expect(findings[0]).toMatch(/^packages\/bim-computer-use\/__tests__\/fixtures\/press-by-label\.bad\.txt:\d+: \[no-press-by-label\] /);
  });

  it("keeps the bad helper out of the build: not a .ts file, so tsc, eslint and jest never load it", () => {
    expect(path.extname(FIXTURE)).toBe(".txt");
    expect(sources.some((file) => file.path.includes("__tests__"))).toBe(false);
  });
});
