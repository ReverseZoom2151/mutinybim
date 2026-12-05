# SPDX-License-Identifier: Apache-2.0
"""Offline control using the pinned organizer's own hashing and stage_tasks."""

import contextlib
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

HELPER = runpy.run_path(str(Path(__file__).resolve().parents[1] / "starting-inputs.py"))


class StartingInputs(unittest.TestCase):
    def test_published_source_and_staged_environment_receipts(self):
        run = HELPER["run"]
        revision = "a" * 40
        repo = "google/physical-engineerings-last-exam"
        ids = [f"synthetic-{i}" for i in range(29)]
        selected = ids[:4]
        with TemporaryDirectory(prefix="ple-starting-inputs-") as directory:
            root = Path(directory)
            cache = root / run.TASKS_CACHE / revision
            found = {task: cache / "tasks" / task for task in selected}
            for task, folder in found.items():
                environment = folder / "environment"
                environment.mkdir(parents=True)
                (environment / "design.txt").write_text(f"synthetic design for {task}\n")
                (folder / "task.toml").write_text('[metadata]\ngrading = "checks"\n[agent]\ntimeout_sec = 2\n[environment]\nbuild_timeout_sec = 1\n')
                (folder / "instruction.md").write_text("Synthetic offline control. No actual project.\n")
            spec = root / "synthetic-index.yaml"
            spec.write_text(f"tasks_repo: {repo}\ntasks_revision: {revision}\ntasks:\n" + "".join(
                f"- id: {task}\n  sha256: {run.tree_sha256(found[task]) if task in found else '1' * 64}\n"
                for task in ids))
            plan = {"dataset": {"repo": repo, "revision": revision}, "judge": "synthetic-judge",
                    "taskIds": selected, "devSpec": "sha256:" + sha256(spec.read_bytes()).hexdigest()}
            phases = root / "run", root / "repeat"
            for arm in phases:
                run.stage_tasks(found, arm / "tasks", None)
            settings = {"MODEL_PROXY_URL": "local-control", "MODEL_PROXY_KEY": "not-a-credential", "JUDGE_MODEL": plan["judge"]}
            with patch.object(HELPER["artifacts"], "DEV_SET_FILE", spec), patch.object(HELPER["stack"], "cache_root", return_value=root):
                def invoke(phase, path):
                    output = io.StringIO()
                    with contextlib.redirect_stdout(output):
                        code = HELPER["main"]([phase, json.dumps(plan), str(path)])
                    return code, output.getvalue()
                with patch.dict(os.environ, {}, clear=True), patch.object(HELPER["check"], "read_env_file", return_value={}):
                    self.assertEqual(invoke("before", root / "private.env"), (2, ""))
                with patch.object(HELPER["check"], "read_env_file", return_value=settings), \
                        patch.object(run, "latest_revision", return_value=revision), \
                        patch.object(run, "resolve_tasks", return_value=found) as resolved:
                    before, source = invoke("before", root / "private.env")
                    self.assertEqual(before, 0)
                    resolved.assert_called_once()
                    self.assertEqual(resolved.call_args.kwargs["pin"], (repo, revision))
                left, a = invoke("after", phases[0])
                right, b = invoke("after", phases[1])
                self.assertEqual((left, right, a), (0, 0, b))
                receipt = json.loads(a)
                self.assertEqual(receipt["publishedTrees"], json.loads(source)["publishedTrees"])
                self.assertRegex(receipt["stagedInputs"], "^sha256:[a-f0-9]{64}$")
                self.assertNotIn(str(root), a)
                self.assertNotIn("Synthetic offline control", a)

                cfg = phases[1] / "tasks" / selected[0] / "task.toml"
                before_cfg = cfg.read_text()
                cfg.write_text(before_cfg + '\n[unrelated_section]\nnote = "leave outside the agent configuration hash"\n')
                self.assertEqual(invoke("after", phases[1]), (0, a))
                cfg.write_text(before_cfg.replace("[agent]", "[agent]\nsynthetic_drift = 1", 1))
                changed, independent = invoke("after", phases[1])
                self.assertEqual(changed, 0)
                self.assertNotEqual(json.loads(independent)["stagedInputs"], receipt["stagedInputs"])

                (phases[1] / "tasks" / selected[0] / "environment" / "design.txt").write_text("different initial design\n")
                self.assertEqual(invoke("after", phases[1]), (8, ""))
                (found[selected[0]] / "instruction.md").write_text("cached folder changed\n")
                self.assertEqual(invoke("after", phases[0]), (7, ""))


if __name__ == "__main__":
    unittest.main()
