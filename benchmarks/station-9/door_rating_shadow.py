#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Read-only Station 9 shadow check of recorded door-rating evidence, not compliance."""
import argparse
import gzip
import json
import re
from collections import Counter
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODEL = HERE / "model/station9-c44-public.json.gz"
REVIEW = HERE / "heavy/chain/steps/26-door-ratings-review-b.ts"
SCHEDULE_KEY = "station9.door_fire_label"
NATIVE_KEY = "arch.fire_rating"
PREFIX = "station9.fr_"
REVIEW_FIELDS = {PREFIX + k for k in ("host_read", "schedule_read", "ruling", "status")}
BASIS_KEY = PREFIX + "basis"


def review_rows(data):
    # Reuse the public Step 26 JSON literal without executing its model edits,
    # editing its generated file, or maintaining a second ratings table.
    marker = re.search(r"^const ROWS = (\[[\s\S]*?\]) as const;[ \t]*\r?$", data.decode("utf-8"), flags=re.M)
    if not marker:
        raise ValueError("the public review source no longer carries its expected row format")
    rows = json.loads(marker[1])
    ids, marks = set(), set()
    for row in rows:
        ident, mark, printed, values = (row[k] for k in ("id", "mark", "expectedLabel", "values"))
        if any(not isinstance(s, str) or not s.strip() for s in (ident, mark, printed)):
            raise ValueError("blank reviewed door identity or schedule label")
        if ident in ids or mark in marks:
            raise ValueError("duplicate exact reviewed door identity or mark")
        if not isinstance(values, dict) or not REVIEW_FIELDS.issubset(values) or set(values) - REVIEW_FIELDS - {BASIS_KEY}:
            raise ValueError("review row does not carry the separate allowed source fields")
        if any(not isinstance(v, str) or not v.strip() for v in values.values()) or values[PREFIX + "status"] not in ("settled", "held"):
            raise ValueError("invalid recorded door review source or status")
        ids.add(ident)
        marks.add(mark)
    if not rows:
        raise ValueError("no reviewed doors")
    return rows


def shadow_review(model, rows):
    elements = model["elements"]
    if not isinstance(elements, dict):
        raise ValueError("model elements must be keyed by native identity")
    doors = {ident: el for ident, el in elements.items() if isinstance(el, dict)
             and el.get("kind") == "opening" and el.get("openingType") == "door" and el.get("deleted") is not True}
    live_marks = Counter(el["mark"] for el in doors.values() if isinstance(el.get("mark"), str))
    outside_scope = len(doors.keys() - {row["id"] for row in rows})
    findings = []
    for row in rows:
        ident, mark, printed = row["id"], row["mark"], row["expectedLabel"]
        review = row["values"]
        expected = {SCHEDULE_KEY: printed, NATIVE_KEY: None if printed == "none printed" else printed, **review}
        door = doors.get(ident) or {}
        values = door.get("values")
        observed = {key: values.get(key) if isinstance(values, dict) else None for key in expected}
        host_id = door.get("hostId")
        host = elements.get(host_id) if isinstance(host_id, str) else None
        differences, unchecked = [], []
        if door.get("id") != ident or door.get("mark") != mark or live_marks[mark] != 1:
            unchecked.append("exact_door_identity")
        else:
            if not isinstance(host, dict) or host.get("id") != host_id or host.get("kind") != "wall" or host.get("deleted") is True:
                unchecked.append("native_host_missing_or_unreadable")
            for key, wanted in expected.items():
                got = observed[key]
                if got is None and wanted is not None:
                    unchecked.append(key)
                elif got != wanted:
                    differences.append(key)
        status = (
            "discrepancy" if differences else "not_checked" if unchecked else
            "held" if review[PREFIX + "status"] == "held" else "records_match"
        )
        findings.append({
            "door_id": ident, "mark": mark, "observed_wall_id": host_id, "status": status,
            "expected": expected, "observed": observed, "differing_fields": differences,
            "unchecked_fields": unchecked,
        })
    return {
        "mode": "shadow_record_agreement_only",
        "scope": {"live_door_count": len(doors), "reviewed_input_rows": len(rows), "outside_review_not_checked": outside_scope},
        "totals": {key: sum(row["status"] == key for row in findings)
                   for key in ("records_match", "held", "discrepancy", "not_checked")},
        "not_evaluated": ["tender_reread", "correctness_of_wall_association", "effective_or_required_rating", "field_or_code_compliance"],
        "doors": findings,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", default=MODEL, type=Path, help="saved model snapshot, plain JSON or gzip JSON")
    args = parser.parse_args()
    try:
        model_bytes = args.model.read_bytes()
        review_bytes = REVIEW.read_bytes()
        model = json.loads(gzip.decompress(model_bytes) if model_bytes[:2] == b"\x1f\x8b" else model_bytes)
        receipt = shadow_review(model, review_rows(review_bytes))
        receipt["inputs"] = {"saved_model_sha256": sha256(model_bytes).hexdigest(),
                             "review_source_sha256": sha256(review_bytes).hexdigest(),
                             "saved_model_revision": model.get("revision")}
        print(json.dumps(receipt, indent=2))
    except (OSError, EOFError, ValueError, KeyError, TypeError) as err:
        parser.exit(2, f"Door rating shadow setup error: {err}\n")
    return int(bool(receipt["totals"]["discrepancy"] or receipt["totals"]["not_checked"]))


if __name__ == "__main__":
    raise SystemExit(main())
