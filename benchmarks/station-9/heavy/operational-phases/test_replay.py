# SPDX-License-Identifier: Apache-2.0
"""Fixture and planted negatives. This is intentionally outside the fast CI tier."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from replay import ARTIFACTS, ProofError, digest, json_bytes, record_synthetic, replay


class ProofTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup((temp := tempfile.TemporaryDirectory()).cleanup)
        self.root = Path(temp.name) / "one"
        self.original = record_synthetic(self.root)["manifest_pin"]

    def store(self, name, data):
        (self.root / name).write_bytes(data if isinstance(data, bytes) else json_bytes(data))

    def get(self, name):
        return json.loads((self.root / name).read_bytes())

    def repin(self, name):
        """Retain a new pin deliberately, testing semantics beyond byte mismatch."""
        manifest = self.get("manifest.json")
        manifest["files"][name] = digest((self.root / name).read_bytes())
        self.store("manifest.json", manifest)
        return digest((self.root / "manifest.json").read_bytes())

    def intervals(self, change):
        name = "assumption-a-option.csv"
        data = (self.root / name).read_text()
        updated = change(data)
        self.assertNotEqual(data, updated)
        self.store(name, updated.encode())
        self.repin(name)
        run = self.get("assumption-a-option.run.json")
        run["intervals_pin"] = digest(updated.encode())
        self.store("assumption-a-option.run.json", run)
        return self.repin("assumption-a-option.run.json")

    def test_exact_three_phase_units_and_two_distinct_assumptions(self):
        report = replay(self.root, self.original)
        self.assertIs(report["solver_ran"], False)
        self.assertIs(report["airflow_models_executed"], False)
        self.assertEqual(report["unit"], "J")
        self.assertEqual([r["id"] for r in report["phases"]], ["departure", "return", "recovery"])
        self.assertEqual([
            [(p["baseline"], p["option"], p["option_minus_baseline"]) for p in row["phases"]]
            for row in report["comparisons"]], [
                [("300", "100", "-200"), ("700", "640", "-60"), ("1200", "1100", "-100")],
                [("10800", "3600", "-7200"), ("25200", "21600", "-3600"), ("43200", "36000", "-7200")],
            ])

    def test_record_twice_and_verify_in_a_fresh_process(self):
        other = self.root.with_name("two")
        second = record_synthetic(other)
        self.assertEqual(second["manifest_pin"], self.original)
        for name in (*ARTIFACTS, "manifest.json"):
            self.assertEqual((self.root / name).read_bytes(), (other / name).read_bytes())
        stdout = subprocess.check_output([sys.executable, "-B", str(Path(__file__).with_name("replay.py")),
                                          "verify", str(other), self.original])
        self.assertEqual(json.loads(stdout), replay(self.root, self.original))

    def test_legacy_and_stronger_external_manifest_pins_reopen_exact_bytes(self):
        buf = (self.root / "manifest.json").read_bytes()
        for algo in ("sha256", "sha384", "sha512"):
            pin = digest(buf, algo)
            self.assertEqual(replay(self.root, pin)["manifest_pin"], pin)

    def test_edited_same_length_artifact_is_not_admitted(self):
        data = (self.root / "assumption-a-option.csv").read_bytes()
        self.store("assumption-a-option.csv", data.replace(b",40,J", b",41,J"))
        with self.assertRaisesRegex(ProofError, "retained bytes do not match pin"):
            replay(self.root, self.original)

    def test_mislabeled_provenance_and_swapped_assumptions_refuse(self):
        name = "assumption-a-option.run.json"
        run = self.get(name)
        for value in (True, 0):
            self.store(name, {**run, "solver_ran": value})
            with self.assertRaisesRegex(ProofError, "does not bind"):
                replay(self.root, self.repin(name))
        self.store(name, self.get("assumption-b-option.run.json"))
        with self.assertRaisesRegex(ProofError, "does not bind"):
            replay(self.root, self.repin(name))

    def test_invalid_units_and_malformed_coverage_refuse_even_with_new_pins(self):
        variants = [
            (lambda raw: raw.replace(",60,40,J", ",60,40,W"), "explicit interval energy unit"),
            (lambda raw: raw.replace("60,120,60,J", "61,120,60,J"), "gap"),
            (lambda raw: raw.replace("60,120,60,J", "59,120,60,J"), "overlap"),
            (lambda raw: raw.replace("60,120,60,J", "60,121,60,J"), "straddles"),
            (lambda raw: raw.replace("300,360,650,J\n", ""), "Incomplete phase coverage"),
        ]
        original = (self.root / "assumption-a-option.csv").read_bytes()
        for edit, message in variants:
            with self.subTest(message=message):
                self.store("assumption-a-option.csv", original)
                pin = self.intervals(edit)
                with self.assertRaisesRegex(ProofError, message):
                    replay(self.root, pin)

    def test_a_real_provenance_claim_is_not_supported(self):
        manifest = self.get("manifest.json")
        self.store("manifest.json", {**manifest, "format": "retained-actual-energyplus-run"})
        with self.assertRaisesRegex(ProofError, "Only manufactured fixture evidence"):
            replay(self.root, digest((self.root / "manifest.json").read_bytes()))

    def test_return_cannot_be_retagged_as_a_departure_change(self):
        name = "motion-option.json"
        plan = self.get(name)
        plan["phase_tags"]["return"] = "modified-return"
        self.store(name, plan)
        with self.assertRaisesRegex(ProofError, "return and recovery inputs must stay fixed"):
            replay(self.root, self.repin(name))


if __name__ == "__main__":
    unittest.main()
