# SPDX-License-Identifier: Apache-2.0
"""Opt-in synthetic check of a retained interval-energy evidence bundle; no solver."""
import argparse
import csv
import hashlib
import io
import json
import re
import sys
from decimal import Decimal
from pathlib import Path


PHASES = ("departure", "return", "recovery")
ASSUMPTIONS = ("assumption-a", "assumption-b")
SCHEDULES = ("baseline", "option")
CASES = tuple((a, s, f"{a}-{s}") for a in ASSUMPTIONS for s in SCHEDULES)
MANIFEST_FORMAT = "synthetic-operations-phase-artifacts-v1"
MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 20_000
METRIC = "manufactured-interval-energy"
ARTIFACTS = ("clock.json", *(f"motion-{s}.json" for s in SCHEDULES),
             *(f"{a}.json" for a in ASSUMPTIONS),
             *(f"{c}{ext}" for _, _, c in CASES for ext in (".run.json", ".csv")))
PIN = re.compile(r"(?:sha256:[a-f0-9]{64}|sha384:[a-f0-9]{96}|sha512:[a-f0-9]{128})\Z")
INT = re.compile(r"(?:0|[1-9][0-9]{0,4})\Z")
AMOUNT = re.compile(r"[0-9]{1,12}(?:\.[0-9]{1,6})?\Z")


class ProofError(ValueError):
    """Missing or inconsistent retained evidence, not a result of a simulation."""


def must(condition, text):
    if not condition:
        raise ProofError(text)


def json_bytes(value):
    return (json.dumps(value, sort_keys=True, indent=2, allow_nan=False) + "\n").encode()


def json_object(data):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            must(key not in result, f"Duplicate JSON field {key}")
            result[key] = value
        return result
    result = json.loads(data, object_pairs_hook=unique)
    must(isinstance(result, dict), "Expected an object, not another JSON value")
    return result


def digest(data, algorithm="sha512"):
    return f"{algorithm}:{hashlib.new(algorithm, data).hexdigest()}"


def verify_pin(data, pin, name):
    must(isinstance(pin, str) and PIN.fullmatch(pin), f"{name}: unsupported digest")
    must(digest(data, pin.partition(":")[0]) == pin, f"{name}: retained bytes do not match pin")


def read_bounded(path):
    with path.open("rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    must(0 < len(data) <= MAX_BYTES, f"{path.name}: empty or over byte limit")
    return data


def read_clock(raw):
    clock = json_object(raw)
    must(set(clock) == {"format", "clock", "phases"} and clock["format"] == "synthetic-phase-clock-v1"
         and clock["clock"] == "elapsed_seconds", "Unsupported phase clock")
    phases = clock["phases"]
    must(isinstance(phases, list) and len(phases) == len(PHASES), "Expected three explicit phases")
    previous = 0
    for row, name in zip(phases, PHASES):
        must(isinstance(row, dict) and set(row) == {"id", "from_s", "to_s"} and row["id"] == name, "Wrong phase order or fields")
        start, end = row["from_s"], row["to_s"]
        must(type(start) is int and type(end) is int and start == previous and start < end <= 86_400, "Clock has a gap, overlap or invalid bound")
        previous = end
    return phases


def seconds(cell):
    must(cell is not None and INT.fullmatch(cell), "Expected elapsed integer seconds")
    return int(cell)


def phase_energy(raw, phases, source_unit):
    reader = csv.reader(io.StringIO(raw.decode("utf-8"), newline=""), strict=True)
    must(next(reader, None) == ["from_s", "to_s", "quantity", "unit"], "Unexpected interval CSV columns")
    must(source_unit in ("J", "Wh"), "Expected interval energy in J or Wh, not power")
    sums = {p["id"]: Decimal(0) for p in phases}
    expected_start = 0
    phase_index = 0
    for index, row in enumerate(reader):
        must(index < MAX_ROWS and len(row) == 4 and phase_index < len(phases), "Too many rows or data outside the declared clock")
        start, end = seconds(row[0]), seconds(row[1])
        phase = phases[phase_index]
        must(start == expected_start and end > start, "Interval coverage has a gap, overlap, duplicate or reversed row")
        must(end <= phase["to_s"], "An interval straddles a phase edge; use aligned export intervals")
        must(row[3] == source_unit and AMOUNT.fullmatch(row[2]), "Invalid numeric amount or explicit interval energy unit")
        sums[phase["id"]] += Decimal(row[2]) * (3600 if source_unit == "Wh" else 1)
        expected_start = end
        if end == phase["to_s"]:
            phase_index += 1
    must(phase_index == len(phases), "Incomplete phase coverage")
    return sums


def motion_plan(raw, expected):
    motion = json_object(raw)
    must(set(motion) == {"format", "id", "phase_tags"} and motion["format"] == "synthetic-motion-tags-v1"
         and motion["id"] == expected, "Wrong motion input provenance or schedule")
    tags = motion["phase_tags"]
    must(isinstance(tags, dict) and set(tags) == set(PHASES)
         and all(isinstance(value, str) and 0 < len(value) <= 64 for value in tags.values()), "Missing synthetic motion phase tag")
    return tags


def decimal_text(value):
    return format(value.normalize(), "f") if value else "0"


def replay(directory, expected_manifest):
    root = Path(directory)
    manifest_raw = read_bounded(root / "manifest.json")
    verify_pin(manifest_raw, expected_manifest, "manifest.json")
    manifest = json_object(manifest_raw)
    must(set(manifest) == {"format", "files"} and manifest["format"] == MANIFEST_FORMAT, "Only manufactured fixture evidence is supported")
    pins = manifest["files"]
    must(isinstance(pins, dict) and set(pins) == set(ARTIFACTS), "The two assumptions and both schedules need all exact artifacts")
    artifacts = {}
    for name in ARTIFACTS:
        artifacts[name] = read_bounded(root / name)
        verify_pin(artifacts[name], pins[name], name)
    phases = read_clock(artifacts["clock.json"])
    baseline, option = [motion_plan(artifacts[f"motion-{s}.json"], s) for s in SCHEDULES]
    must(baseline["departure"] != option["departure"] and all(baseline[p] == option[p] for p in PHASES[1:]),
         "Fixture changes departure only; return and recovery inputs must stay fixed")
    sums = {}
    for assumption, schedule, case in CASES:
        a = json_object(artifacts[f"{assumption}.json"])
        must(a.get("executed") is False and a == {"format": "synthetic-airflow-label-v1", "id": assumption, "executed": False},
             "Wrong manufactured assumption")
        run = json_object(artifacts[f"{case}.run.json"])
        unit = run.get("source_unit")
        must(run.get("solver_ran") is False and run == {"format": "manufactured-run-receipt-v1", "assumption": assumption, "schedule": schedule,
                     "solver_ran": False, "metric": METRIC, "source_unit": unit,
                     "clock_pin": pins["clock.json"], "motion_pin": pins[f"motion-{schedule}.json"],
                     "airflow_label_pin": pins[f"{assumption}.json"], "intervals_pin": pins[f"{case}.csv"]},
             f"{case}: receipt does not bind the exact assumptions, inputs and intervals")
        sums[assumption, schedule] = phase_energy(artifacts[f"{case}.csv"], phases, unit)
    return {"format": "synthetic-operations-phase-proof-v1", "manifest_pin": expected_manifest,
            "provenance": "manufactured_interval_energy_only", "solver_ran": False, "airflow_models_executed": False,
            "unit": "J", "clock": "elapsed_seconds", "phases": phases,
            "comparisons": [{"assumption": a, "phases": [
                {"id": p, "baseline": decimal_text(sums[a, "baseline"][p]), "option": decimal_text(sums[a, "option"][p]),
                 "option_minus_baseline": decimal_text(sums[a, "option"][p] - sums[a, "baseline"][p])} for p in PHASES]}
                for a in ASSUMPTIONS]}


def record_synthetic(directory):
    root = Path(directory)
    root.mkdir()
    artifacts = {"clock.json": json_bytes({"format": "synthetic-phase-clock-v1", "clock": "elapsed_seconds",
        "phases": [{"id": name, "from_s": i * 120, "to_s": (i + 1) * 120} for i, name in enumerate(PHASES)]})}
    observations = {
        "assumption-a-baseline": ("J", (100, 200, 300, 400, 500, 700)),
        "assumption-a-option": ("J", (40, 60, 280, 360, 450, 650)),
        "assumption-b-baseline": ("Wh", (1, 2, 3, 4, 5, 7)),
        "assumption-b-option": ("Wh", ("0.5", "0.5", 2, 4, 4, 6)),
    }
    for s in SCHEDULES:
        artifacts[f"motion-{s}.json"] = json_bytes({"format": "synthetic-motion-tags-v1", "id": s,
            "phase_tags": {"departure": f"manufactured-departure-{s}", "return": "fixed-return", "recovery": "fixed-recovery"}})
    for a in ASSUMPTIONS:
        artifacts[f"{a}.json"] = json_bytes({"format": "synthetic-airflow-label-v1", "id": a, "executed": False})
    for a, s, case in CASES:
        unit, values = observations[case]
        intervals = ("from_s,to_s,quantity,unit\n" + "".join(f"{i * 60},{(i + 1) * 60},{value},{unit}\n" for i, value in enumerate(values))).encode()
        artifacts[f"{case}.csv"] = intervals
        artifacts[f"{case}.run.json"] = json_bytes({"format": "manufactured-run-receipt-v1", "assumption": a, "schedule": s,
            "solver_ran": False, "metric": METRIC, "source_unit": unit, "clock_pin": digest(artifacts["clock.json"]),
            "motion_pin": digest(artifacts[f"motion-{s}.json"]), "airflow_label_pin": digest(artifacts[f"{a}.json"]),
            "intervals_pin": digest(intervals)})
    for name, data in artifacts.items():
        (root / name).write_bytes(data)
    manifest = json_bytes({"format": MANIFEST_FORMAT, "files": {name: digest(raw) for name, raw in artifacts.items()}})
    (root / "manifest.json").write_bytes(manifest)
    return {"manifest_pin": digest(manifest), "manufactured_only": True, "files": len(artifacts)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("record-synthetic").add_argument("new_directory")
    verify = actions.add_parser("verify")
    verify.add_argument("directory")
    verify.add_argument("independently_retained_manifest_pin")
    args = parser.parse_args(argv)
    try:
        result = record_synthetic(args.new_directory) if args.action == "record-synthetic" else replay(
            args.directory, args.independently_retained_manifest_pin)
    except (OSError, ValueError, csv.Error) as error:
        print(f"PHASE PROOF REFUSED: {error}", file=sys.stderr)
        return 2
    print(json_bytes(result).decode(), end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
