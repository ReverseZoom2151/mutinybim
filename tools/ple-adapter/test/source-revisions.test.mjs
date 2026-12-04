// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { inspectWorkspace } from "../workspace.mjs";

const exec = promisify(execFile);
const correspondence = "For sheet 101, issue B replaces issue A for coordination.";
const specNote = "The B issue is current for coordination only.";
const scope = "Sheet 101, coordination issue only";

function literalPdf(text) {
  const stream = `BT /F1 14 Tf 50 700 Td (${text}) Tj ET\n`;
  const items = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let doc = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [i, body] of items.entries()) {
    offsets.push(`${String(doc.length).padStart(10, "0")} 00000 n \n`);
    doc += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = doc.length;
  return `${doc}xref\n0 6\n${offsets.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

const writeContainers = `
from pathlib import Path
from zipfile import ZipFile
from xml.sax.saxutils import escape
sheet='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
link='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
package='http://schemas.openxmlformats.org/package/2006/relationships'
word='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
with ZipFile('project/Issue index.xlsx','w') as archive:
    archive.writestr('xl/workbook.xml',f'<workbook xmlns="{sheet}" xmlns:r="{link}"><sheets><sheet name="Issued" sheetId="1" r:id="rSheet"/></sheets></workbook>')
    archive.writestr('xl/_rels/workbook.xml.rels',f'<Relationships xmlns="{package}"><Relationship Id="rSheet" Type="{link}/worksheet" Target="worksheets/actual.xml"/></Relationships>')
    archive.writestr('xl/worksheets/actual.xml',f'<worksheet xmlns="{sheet}"><sheetData><row r="7"><c r="F7" t="s"><v>0</v></c><c r="G7"><f>1+1</f><v>2</v></c></row></sheetData></worksheet>')
    archive.writestr('xl/sharedStrings.xml', f'<sst xmlns="{sheet}"><si><r><t>Issue B</t></r><r><t> for coordination</t></r></si></sst>')
with ZipFile('project/Spec.dot.docx','w') as archive:
    archive.writestr('word/document.xml', f'<w:document xmlns:w="{word}"><w:body><w:p><w:r><w:t>{escape("${specNote}")}</w:t></w:r></w:p></w:body></w:document>')
Path('project/plan-rev-A.dxf').write_text('0\\nSECTION\\n2\\nENTITIES\\n0\\nTEXT\\n5\\nAF\\n8\\nREV\\n1\\nA issue for coordination\\n0\\nENDSEC\\n0\\nEOF\\n', encoding='utf8')
`;

test("exact source locations and revision graph distinguish checked, stale, contradictory and unreadable", {
  skip: process.platform === "win32", timeout: 45_000,
}, async () => {
  const tmp = await mkdtemp(join(tmpdir(), "ple-source-revisions-"));
  const root = "project";
  const task = { request: async ({ type, command }) => {
    assert.equal(type, "exec");
    try { return { exit_code: 0, output: (await exec("bash", ["-c", command], { cwd: tmp })).stdout }; }
    catch (err) { return { exit_code: err.code, output: err.stdout }; }
  } };
  const tool = (name, args) => inspectWorkspace(task, name, { root, ...args });
  const evidence = (path, locator) => tool("task_source_evidence", { path, locator });
  const loc = { kind: "email", section: "body", first: 1 };
  const aFile = "plan-rev-A.dxf";
  const bFile = "plan-rev-B.pdf";
  const email = "Owner's issued note.eml";
  try {
    await mkdir(join(tmp, root, "grading"), { recursive: true });
    await writeFile(join(tmp, root, "grading", "secret.txt"), "not an input");
    await writeFile(join(tmp, root, bFile), literalPdf("Plan issue B for coordination"));
    await writeFile(join(tmp, root, email), `From: source@example.invalid\nSubject: Scoped coordination issue\nContent-Type: text/plain; charset=UTF-8\n\n${correspondence}\n`);
    await writeFile(join(tmp, root, "A-older filename Z.dwg"), "binary reader not available");
    await writeFile(join(tmp, root, "quantities.csv"), 'issue,note\nB,"coordination only"\n');
    await symlink(join(tmp, root, email), join(tmp, root, "shortcut.eml"));
    await exec("python3", ["-c", writeContainers], { cwd: tmp });

    const inventory = await tool("task_inventory", {});
    assert(inventory.rows.every((row) => row.authority === "unreviewed"));
    assert(!inventory.rows.some((row) => row.path.startsWith("grading/")));
    const a = await evidence(aFile, { kind: "dxf_text", handle: "AF" });
    assert.equal(a.read.text, "A issue for coordination");
    const b = await evidence(bFile, { kind: "pdf_page", page: 1 });
    let pdfAvailable = true;
    try { await exec("bash", ["-c", "command -v pdftotext"], { cwd: tmp }); } catch { pdfAvailable = false; }
    if (pdfAvailable) assert.equal(b.read.text, "Plan issue B for coordination");
    else {
      assert.equal(b.read.status, "unreadable");
      assert.match(b.read.reason, /no pdftotext/u);
    }
    const owner = await evidence(email, loc);
    assert.equal(owner.read.text, correspondence);
    assert.equal((await evidence("Spec.dot.docx", { kind: "docx_paragraph", paragraph: 1 })).read.text, specNote);
    assert.equal((await evidence("Issue index.xlsx", { kind: "xlsx_cell", sheet: "Issued", cell: "F7" })).read.text, "Issue B for coordination");
    assert.equal((await evidence("Issue index.xlsx", { kind: "xlsx_cell", sheet: "Issued", cell: "G7" })).read.status, "unreadable");
    assert.equal((await evidence("quantities.csv", { kind: "csv_cell", row: 2, column: 2 })).read.text, "coordination only");
    assert.equal((await evidence("A-older filename Z.dwg")).read.status, "unsupported");
    assert.equal((await evidence("shortcut.eml", loc)).ok, false);
    assert.equal((await evidence("grading/secret.txt")).ok, false);
    assert.equal((await evidence("../project/" + email, loc)).ok, false);

    const cite = { path: email, sha256: owner.sha256, locator: loc, quote: correspondence };
    const old = { target: aFile, targetSha256: a.sha256, disposition: "superseded", replacedBy: bFile, cite };
    const current = { target: bFile, targetSha256: b.sha256, disposition: "current", cite };
    const review = (decisions, candidates = [bFile, aFile]) => tool("task_review_revisions", { scope, candidates, decisions });
    const checked = await review([old, current]);
    assert.equal(checked.resolved, true, JSON.stringify(checked));
    assert.equal(checked.current, bFile);
    assert.deepEqual(checked.rows.map((row) => row.disposition), ["current", "superseded"]);
    assert.equal(checked.rows[1].citations[0].citation.excerpt, correspondence);
    const contradictory = await review([old, current, { ...current, target: aFile, targetSha256: a.sha256 }]);
    assert(contradictory.reasons.some((reason) => reason.code === "contradictory_dispositions"));
    const cycle = await review([old, { ...current, disposition: "superseded", replacedBy: aFile }]);
    assert.equal(cycle.current, null);
    assert(cycle.reasons.some((reason) => reason.code === "no_unique_current"));
    const unpinned = await review([old, current], [aFile, bFile, "A-older filename Z.dwg"]);
    assert.equal(unpinned.current, null);
    assert(unpinned.rows.every((row) => row.disposition === "unclear"));
    const unsupported = await review([old, { ...current, cite: { path: bFile, sha256: b.sha256, locator: { kind: "pdf_page", page: 2 }, quote: "Not on the second page" } }]);
    assert.equal(unsupported.current, null);
    const stale = await review([old, { ...current, targetSha256: a.sha256 }]);
    assert(stale.reasons.some((reason) => reason.code === "stale_or_unreadable_citation"));
    assert.equal(stale.current, null);
    await writeFile(join(tmp, root, email), `Subject: Same quote, changed bytes\n\n${correspondence}\n`);
    assert.equal((await review([old, current])).current, null);
  } finally { await rm(tmp, { recursive: true, force: true }); }
});

test("the strict document option uses format readers, not extension or header alone", {
  skip: process.platform === "win32", timeout: 60_000,
}, async () => {
  const tmp = await mkdtemp(join(tmpdir(), "ple-document-readback-"));
  const task = { request: async ({ type, command }) => {
    assert.equal(type, "exec");
    try { return { exit_code: 0, output: (await exec("bash", ["-c", command], { cwd: tmp })).stdout }; }
    catch (err) { return { exit_code: err.code, output: err.stdout }; }
  } };
  const verify = (path, format, independent = true) => inspectWorkspace(task, "task_verify_artifact", { path, format, independent });
  try {
    await writeFile(join(tmp, "actual.pdf"), literalPdf("Original synthetic verification sheet"));
    await writeFile(join(tmp, "pretend.pdf"), "%PDF-1.4\nstartxref\n0\n%%EOF\n");
    await writeFile(join(tmp, "not-json.json"), '{"qty": NaN}');
    assert.equal((await verify("not-json.json", "json")).ok, false);
    assert.equal((await verify("pretend.pdf", "pdf", false)).ok, true);
    assert.equal((await verify("pretend.pdf", "pdf")).ok, false);
    let pdfReader = true;
    try { await exec("bash", ["-c", "command -v pdfinfo"]); } catch { pdfReader = false; }
    const pdf = await verify("actual.pdf", "pdf");
    assert.equal(pdf.ok, pdfReader, JSON.stringify(pdf));
    if (pdfReader) assert.equal(pdf.readback.pages, 1);
    else assert.equal(pdf.readback.available, false);
    const cases = [
      ["docx", "docx", "from docx import Document\nd=Document()\nd.add_paragraph('Synthetic memo')\nd.save('actual.docx')", "paragraphs"],
      ["xlsx", "openpyxl", "from openpyxl import Workbook\nw=Workbook()\nw.active['A1']=12.3\nw.save('actual.xlsx')", "worksheets"],
    ];
    for (const [format, dependency, generator, count] of cases) {
      let have = true;
      try { await exec("python3", ["-c", "import " + dependency]); } catch { have = false; }
      if (have) await exec("python3", ["-c", generator], { cwd: tmp });
      else {
        assert(!process.env.PLE_TEST_REQUIRE_DOC_READERS, `Missing ${dependency}`);
        await exec("python3", ["-c",
          "from zipfile import ZipFile\nimport sys\nwith ZipFile('actual.'+sys.argv[1],'w') as archive:\n archive.writestr('[Content_Types].xml','<Types/>')\n archive.writestr(sys.argv[2],'<root/>')",
          format, format === "docx" ? "word/document.xml" : "xl/workbook.xml",
        ], { cwd: tmp });
      }
      const readback = await verify(`actual.${format}`, format);
      assert.equal(readback.ok, have, JSON.stringify(readback));
      if (have) assert.equal(readback.readback[count], 1);
      else assert.equal(readback.readback.available, false);
    }
  } finally { await rm(tmp, { recursive: true, force: true }); }
});
