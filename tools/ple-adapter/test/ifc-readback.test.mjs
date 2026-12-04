// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { inspectWorkspace } from "../workspace.mjs";

const exec = promisify(execFile);
const wall = "2LtIoe8VT1APs8sBzb7S78";
const storey = "02cnNXQeT7PQtX$y0RTVjJ";
const makeIfc = `
from hashlib import sha256
from itertools import count
import ifcopenshell.guid
import numpy
from ifcopenshell.api import run
serial = count()
ifcopenshell.guid.new = lambda: ifcopenshell.guid.compress(sha256(str(next(serial)).encode()).hexdigest()[:32])
m = run('project.create_file', version='IFC4')
m.header.file_name.time_stamp = '2026-01-01T00:00:00'
project = run('root.create_entity', m, ifc_class='IfcProject', name='Verification witness')
context = run('context.add_context', m, context_type='Model')
body = run('context.add_context', m, context_type='Model', context_identifier='Body', target_view='MODEL_VIEW', parent=context)
unit = run('unit.add_si_unit', m, unit_type='LENGTHUNIT', prefix='MILLI')
run('unit.assign_unit', m, units=[unit])
site = run('root.create_entity', m, ifc_class='IfcSite', name='Synthetic site')
building = run('root.create_entity', m, ifc_class='IfcBuilding', name='Synthetic building')
storey = run('root.create_entity', m, ifc_class='IfcBuildingStorey', name='Synthetic storey')
storey.GlobalId = "${storey}"
for parent, child in [(project, site), (site, building), (building, storey)]:
    run('aggregate.assign_object', m, products=[child], relating_object=parent)
w = run('root.create_entity', m, ifc_class='IfcWall', name='Service bay witness wall')
w.GlobalId = "${wall}"
scope = run('spatial.assign_container', m, products=[w], relating_structure=storey)
box = run('geometry.add_wall_representation', m, context=body, length=1.1, height=2.7, thickness=.15)
run('geometry.assign_representation', m, product=w, representation=box)
t = numpy.eye(4)
t[:3, 3] = [.1, .2, .4]
run('geometry.edit_object_placement', m, product=w, matrix=t)
m.write('deliverable.ifc')
`;
const writeControl = "m.remove(scope)\nm.write('unconnected.ifc')\n";
const bounds = [[100, 200, 400], [1200, 350, 3100]];
const expected = {
  unitMetres: 0.001, validateSchema: true,
  objects: [{ entity: "IfcWall", globalId: wall, originMm: [100, 200, 400], boundsMm: bounds }],
  relations: [{ entity: "IfcRelContainedInSpatialStructure", from: storey, to: wall }],
};

test("exact IFC checks distinguish structural headers, missing readers, wrong placement and dropped membership", {
  skip: process.platform === "win32", timeout: 100_000,
}, async () => {
  const tmp = await mkdtemp(join(tmpdir(), "ple-ifc-readback-"));
  const task = { request: async ({ type, command }) => {
    assert.equal(type, "exec");
    try { return { exit_code: 0, output: (await exec("bash", ["-c", command], { cwd: tmp })).stdout }; }
    catch (err) { return { exit_code: err.code, output: err.stdout }; }
  } };
  try {
    let haveReader = true;
    try { await exec("python3", ["-c", "import ifcopenshell, ifcopenshell.geom"]); }
    catch { haveReader = false; }
    if (haveReader) await exec("python3", ["-c", makeIfc + writeControl], { cwd: tmp });
    else {
      await writeFile(join(tmp, "deliverable.ifc"), "ISO-10303-21;\nFILE_SCHEMA(('IFC4'));\nEND-ISO-10303-21;");
      if (process.env.PLE_TEST_REQUIRE_IFC_READER) assert.fail("This proof requires a real independent IFC reader.");
    }
    const bytes = await readFile(join(tmp, "deliverable.ifc"));
    const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
    const verify = (extra = {}) => inspectWorkspace(task, "task_verify_artifact",
      { path: "deliverable.ifc", format: "ifc", schema: "IFC4", expectedSha256: digest, ...extra });
    assert.equal((await verify()).ok, true);
    assert.equal((await verify({ expectedSha256: "sha256:" + "0".repeat(64) })).ok, false);
    assert.equal((await verify({ schema: "IFC4X3_ADD2" })).ok, false);
    const measured = await verify({ ifcExpect: expected });
    if (!haveReader) {
      assert.equal(measured.ok, false);
      assert.equal(measured.ifc.available, false);
      return;
    }
    assert.equal(measured.ok, true, JSON.stringify(measured));
    assert.equal(measured.ifc.reader, "IfcOpenShell");
    assert(measured.ifc.checks.some((check) => check.check === "mesh_bounds_mm" && check.ok));
    const mismatch = await verify({ ifcExpect: { ...expected, objects: [{ ...expected.objects[0], originMm: [0, 0, 0] }] } });
    assert.equal(mismatch.ok, false);
    assert(mismatch.ifc.checks.some((check) => check.check === "local_placement_mm" && !check.ok));
    const noRelation = await verify({ path: "unconnected.ifc", expectedSha256: undefined, ifcExpect: { ...expected, validateSchema: false } });
    assert.equal(noRelation.ok, false);
    assert(noRelation.ifc.checks.some((check) => check.check === "relationship" && !check.ok));
    await writeFile(join(tmp, "generator.py"), makeIfc);
    const replay = await inspectWorkspace(task, "task_replay_generator", {
      root: ".", script: "generator.py", inputs: [], output: "deliverable.ifc",
      format: "ifc", schema: "IFC4", expectedSha256: digest, ifcExpect: expected,
    });
    assert.equal(replay.ok, true, JSON.stringify(replay));
    assert.equal(replay.replayed, true);
    assert.equal(replay.sha256, digest);
  } finally { await rm(tmp, { recursive: true, force: true }); }
});

test("the actual treatment transfer reopens as the intended native IFC4 wall", {
  skip: process.platform === "win32" || !process.env.PLE_TEST_TRANSFER_PROOF, timeout: 100_000,
}, async () => {
  const cwd = process.env.PLE_TEST_TRANSFER_PROOF;
  const receipt = JSON.parse(await readFile(join(cwd, "service-bay.json"), "utf8"));
  const ids = receipt.export.data.report.globalIds;
  const task = { request: async ({ type, command }) => {
    assert.equal(type, "exec");
    try { return { exit_code: 0, output: (await exec("bash", ["-c", command], { cwd })).stdout }; }
    catch (err) { return { exit_code: err.code, output: err.stdout }; }
  } };
  const actual = await inspectWorkspace(task, "task_verify_artifact", {
    path: "service-bay.ifc", format: "ifc", schema: "IFC4", expectedSha256: receipt.transfer.sha256,
    ifcExpect: {
      unitMetres: 0.001, expressRules: true,
      objects: [
        { entity: "IfcWall", count: 1 },
        { entity: "IfcWall", globalId: ids["service-bay-wall"], originMm: [100, 200, 0],
          boundsMm: [[100, 125, 0], [1200, 275, 2700]] },
      ],
      relations: [{ entity: "IfcRelContainedInSpatialStructure", from: ids["level-1"], to: ids["service-bay-wall"] }],
    },
  });
  assert.equal(actual.ok, true, JSON.stringify(actual));
  assert(actual.ifc.checks.some((check) => check.check === "ifc_express_validation" && check.issues === 0));
  assert.equal(actual.sha256, receipt.check.sha256);
  if (process.env.PLE_TEST_TRANSFER_PROOF_WRITE === "1") {
    await writeFile(join(cwd, "service-bay-independent.json"), JSON.stringify(actual, null, 2) + "\n", { flag: "wx" });
  }
});
