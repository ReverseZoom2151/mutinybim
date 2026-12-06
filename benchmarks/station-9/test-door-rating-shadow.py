#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Mutation controls for the optional Station 9 shadow receipt."""
import gzip
import json
import unittest

from door_rating_shadow import MODEL, NATIVE_KEY, PREFIX, REVIEW, SCHEDULE_KEY, review_rows, shadow_review


class DoorShadow(unittest.TestCase):
    def setUp(self):
        self.model = json.loads(gzip.decompress(MODEL.read_bytes()))
        self.rows = review_rows(REVIEW.read_bytes())

    def door(self, mark):
        return next(d for d in self.model["elements"].values() if d.get("kind") == "opening"
                    and d.get("openingType") == "door" and d.get("mark") == mark)

    def finding(self, mark):
        return next(row for row in shadow_review(self.model, self.rows)["doors"] if row["mark"] == mark)

    def test_public_model_baseline_keeps_held_and_unreviewed_separate(self):
        receipt = shadow_review(self.model, self.rows)
        self.assertEqual(receipt["scope"], {"live_door_count": 68, "reviewed_input_rows": 28, "outside_review_not_checked": 40})
        self.assertEqual(receipt["totals"], {"records_match": 25, "held": 3, "discrepancy": 0, "not_checked": 0})
        self.assertEqual({row["mark"] for row in receipt["doors"] if row["status"] == "held"}, {"D117", "D124", "D125"})

    def test_downgrade_of_native_label_with_unchanged_copied_schedule_is_a_discrepancy(self):
        self.door("D109")["values"][NATIVE_KEY] = "20 min"
        row = self.finding("D109")
        self.assertEqual(row["status"], "discrepancy")
        self.assertEqual(row["differing_fields"], [NATIVE_KEY])
        self.assertEqual(row["expected"][SCHEDULE_KEY], row["observed"][SCHEDULE_KEY])
        self.assertEqual(row["expected"][PREFIX + "status"], "settled")

    def test_held_status_does_not_hide_changed_schedule_label(self):
        self.door("D124")["values"][SCHEDULE_KEY] = "20 min"
        row = self.finding("D124")
        self.assertEqual(row["status"], "discrepancy")
        self.assertEqual(row["differing_fields"], [SCHEDULE_KEY])
        self.assertEqual(row["expected"][PREFIX + "status"], "held")

    def test_missing_source_and_native_label_are_not_checks_that_pass(self):
        values = self.door("D109")["values"]
        del values[NATIVE_KEY]
        del values[PREFIX + "schedule_read"]
        row = self.finding("D109")
        self.assertEqual(row["status"], "not_checked")
        self.assertEqual(set(row["unchecked_fields"]), {NATIVE_KEY, PREFIX + "schedule_read"})

    def test_duplicate_mark_cannot_retarget_an_exact_reviewed_door(self):
        d = self.door("D109")
        self.model["elements"]["duplicate"] = {**d, "id": "duplicate"}
        self.assertEqual(self.finding("D109")["unchecked_fields"], ["exact_door_identity"])

    def test_review_status_edit_and_model_host_loss_stay_distinct(self):
        d = self.door("D117")
        d["values"][PREFIX + "status"] = "settled"
        del self.model["elements"][d["hostId"]]
        row = self.finding("D117")
        self.assertEqual(row["status"], "discrepancy")
        self.assertEqual(row["differing_fields"], [PREFIX + "status"])
        self.assertEqual(row["unchecked_fields"], ["native_host_missing_or_unreadable"])

    def test_missing_review_literal_stops_instead_of_grading_zero_doors(self):
        with self.assertRaisesRegex(ValueError, "expected row format"):
            review_rows(b"export default {}")


if __name__ == "__main__":
    unittest.main()
