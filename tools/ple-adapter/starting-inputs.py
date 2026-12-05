# SPDX-License-Identifier: Apache-2.0
"""Verify the organizer's local development inputs. Emit digests, not task data."""

import contextlib
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sys
import tomllib

import yaml

from eval import run
from kit import artifacts, check, stack

HEX = re.compile(r"[0-9a-f]{64}")
COMMIT = re.compile(r"[0-9a-f]{40}")
TASK = re.compile(r"[a-z0-9][a-z0-9_-]*")
SMOKE = "data-center-site-model"
MODES = {"smoke": 1, "pilot": 4, "full": 29}


def digest(value):
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()
    return "sha256:" + sha256(encoded).hexdigest()


def published(plan):
    raw = artifacts.DEV_SET_FILE.read_bytes()
    index = yaml.safe_load(raw)
    tasks = index["tasks"]
    pins = {item["id"]: item["sha256"] for item in tasks}
    ids = plan["taskIds"]
    dataset = plan["dataset"]
    served = dataset["revision"]
    revision = dataset.get("publishedRevision", served)
    if not (
        "sha256:" + sha256(raw).hexdigest() == plan["devSpec"]
        and index["tasks_repo"] == dataset["repo"]
        and COMMIT.fullmatch(served) and COMMIT.fullmatch(revision)
        and index["tasks_revision"] == revision
        and len(pins) == len(tasks) == 29
        and len(ids) == MODES[plan["mode"]] and len(ids) == len(set(ids))
        and (plan["mode"] != "smoke" or ids == [SMOKE])
        and all(TASK.fullmatch(task) and HEX.fullmatch(pins.get(task, "")) for task in ids)
    ):
        raise ValueError("the organizer index does not match the plan")
    return {task: pins[task] for task in ids}


def ordinary_dir(path):
    return path.is_dir() and not path.is_symlink() and not run.has_link(path)


def sources(pins, found):
    if set(pins) != set(found):
        raise ValueError("the pinned task set is incomplete")
    for task, path in found.items():
        if not ordinary_dir(path) or run.tree_sha256(path) != pins[task]:
            raise ValueError("a downloaded task no longer matches its published tree digest")


def task_inputs(path):
    environment = path / "environment"
    instruction = path / "instruction.md"
    config = path / "task.toml"
    if not (
        path.is_dir() and not path.is_symlink() and ordinary_dir(environment)
        and artifacts.is_regular(instruction) and artifacts.is_regular(config)
    ):
        raise ValueError("the standard task inputs are incomplete or linked")
    settings = tomllib.loads(config.read_text(encoding="utf-8"))
    return (
        run.tree_sha256(environment),
        sha256(instruction.read_bytes()).hexdigest(),
        {"agent": settings.get("agent", {}), "environment": settings.get("environment", {})},
    )


def staged(pins, found, out):
    result = {}
    task_root = out / "tasks"
    if not task_root.is_dir() or task_root.is_symlink():
        raise ValueError("the organizer did not stage its task inputs")
    for task in pins:
        original = task_inputs(found[task])
        actual = task_inputs(task_root / task)
        # The organizer explicitly rewrites agent/build time limits. It must not
        # change the instruction or environment bytes when it stages a task.
        if original[:2] != actual[:2]:
            raise ValueError("the organizer's staged instruction or environment changed")
        result[task] = actual
    return result


def main(argv):
    phase, plan_json, path = argv
    plan = json.loads(plan_json)
    try:
        pins = published(plan)
    except (OSError, KeyError, ValueError, TypeError):
        return 5
    repo, revision = (plan["dataset"][key] for key in ("repo", "revision"))
    if phase == "before":
        settings = {**os.environ, **check.read_env_file(path)}
        if not settings.get("MODEL_PROXY_URL") or not settings.get("MODEL_PROXY_KEY"):
            return 2
        if settings.get("JUDGE_MODEL", "claude-opus-5-5") != plan["judge"]:
            return 3
        token = settings.get("HF_TOKEN") or settings.get("HUGGING_FACE_HUB_TOKEN")
        try:
            with open(os.devnull, "w", encoding="utf-8") as quiet:
                with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                    if run.latest_revision(repo, token) != revision:
                        return 4
                    found = run.resolve_tasks(list(pins), None, settings, pin=(repo, revision))
        except (run.TasksError, OSError):
            return 6
    elif phase == "after":
        cache = stack.cache_root() / run.TASKS_CACHE / revision
        found = {task: cache / "tasks" / task for task in pins}
    else:
        return 1
    try:
        sources(pins, found)
    except (OSError, ValueError):
        return 7
    observed = None
    if phase == "after":
        try:
            observed = digest(staged(pins, found, Path(path)))
        except (OSError, ValueError):
            return 8
    print(json.dumps({"taskCount": len(pins), "publishedTrees": digest(pins), "stagedInputs": observed}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
