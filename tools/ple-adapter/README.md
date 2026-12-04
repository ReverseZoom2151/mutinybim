# MutinyBIM adapter for Physical-Engineering's Last Exam

This is a local development adapter for [Google's PLE evaluator](https://github.com/google-research/ple), not a Kaggle submission or a replacement for MutinyBench. Two standalone entries use the same agent loop, prompt, task tools and model. The treatment exposes an additional local Mutiny tool group. Nothing opens the hosted Mutiny app or adds a default Mutiny MCP tool.

## Verify the adapter locally

From a MutinyBIM Linux checkout with its locked dependencies installed:

```bash
npm ci
npm --prefix tools/ple-adapter ci
PLE_TEST_MUTINY_REPO="$PWD" npm --prefix tools/ple-adapter test
```

The tests synthesize the evaluator and model, exercise actual loopback WebSocket frames, and use the native Mutiny CLI to preview, apply and inspect a wall, write a real IFC export, and verify transfer bytes in a separate temporary workspace. This does not run the organizer's smoke or a PLE task. Set `PLE_TEST_MUTINY_REPO` for the native proof and run it under Linux with Bash. The other tests require no key, application server or Docker.

## Prepare a pair for the official checker

```bash
node tools/ple-adapter/prepare-entry.mjs ../ple-baseline baseline
node tools/ple-adapter/prepare-entry.mjs ../ple-with-mutiny mutiny
```

The generated directory is new and contains only source, package lock, license and `submission.yaml`. The optional fourth and fifth positional inputs to the command are the same sponsored model ID and full public Mutiny commit for both arms. Both runs fetch that commit at image build time, then run offline apart from the evaluator's allowed model endpoint. Keep each entry in its own Git repository as required by the kit. Do not copy client drawings, reference answers, raw evaluator outputs or secrets into either repository.

From the PLE repository, after configuring Docker, the authorized development dataset and your model proxy as described in the [organizer guide](https://ple-bench.com/competition/guide):

```bash
uv run python -m kit check ../ple-baseline
uv run python -m kit check ../ple-with-mutiny
uv run python eval/run.py ../ple-baseline --env-file local.env --tasks data-hall-mep-routing --no-export --out /path/to/private/baseline-one
uv run python eval/run.py ../ple-with-mutiny --env-file local.env --tasks data-hall-mep-routing --no-export --out /path/to/private/mutiny-one
```

Match dataset revision, judge, model, expected outputs and budget across the two runs. Keep `local.env` outside entries and checkout. After the same first task runs successfully in both arms, add `data-hall-mep-routing-offset`, `data-center-site-model` and `eor-review-corrections`. These are evaluator selectors, not branches in the agent. Only official `eval/run.py` may create competition artifacts. Follow the [submission kit](https://github.com/google-research/ple/tree/main/kit) and use the actual pinned entry if preparing a submission.

Read safe paired metadata without copying large or gated artifacts:

```bash
node tools/ple-adapter/compare-runs.mjs /path/to/private/baseline-one/results.json /path/to/private/mutiny-one/results.json
```

An optional third argument is a JSON rate card with `model`, `currency` (`USD`), `rateDate` (`YYYY-MM-DD`), `inputPerMillion`, `outputPerMillion`, and `cacheReadPerMillion` if cached usage is priced. The report separates unmeasured tasks from measured scores, leaves unreported usage and hard checks unknown, and does not infer a result from a missing file. The result digest is evidence of the input summary file, not of a re-run.

## Evidence boundaries

- The workspace inventory only reads ordinary file metadata, suggests revision clues, and makes no authority decision. Verification reopens headers, text and package members as applicable. It does not validate IFC EXPRESS, geometry, PDF page appearance, compatibility or professional engineering compliance.
- Mutiny's existing CLI writes IFC4X3_ADD2. This pinned build refuses IFC4 instead of changing the header. Check a target schema and expected topology with an independent reader before claiming a task is complete.
- The local Mutiny operation accepts native commands as data, then uses the existing preview/apply path on a fresh isolated session. It does not run model-authored arbitrary source on the relay host. Transfers verify bytes on the task side and use a separate stage, leaving an already existing file alone unless replacement was requested.
- Generator replay copies explicitly named inputs into a fresh working directory inside the evaluator task container. It checks that a new artifact was created. It is not a second filesystem sandbox and does not prove that the generator never read an absolute path elsewhere in the task environment.
- The harness does not write private traces, prompts, model requests or hidden task files to disk. Use only the evaluator's permitted output collection and summary. Development artifact handling and scoring stay under the official runner.
