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

## Review input revisions during either run

1. Use `task_inventory` to list known project sources. A revision in a name is a clue, not a decision.
2. Use `task_source_evidence` to pin each candidate and its citations. Select an exact UTF-8 line range, CSV or XLSX cell, top-level DOCX paragraph, EML header or plain-text body range, DXF text handle, or PDF page. Specify a narrow PDF line range for a large text page. The task environment must provide `pdftotext` for PDF extraction. An opaque, unsupported or empty selection stays explicit. A formula's cached XLSX value and text on a CAD layer are not a reviewed engineering result.
3. Use `task_review_revisions` for one decision scope. Name every candidate and provide explicit dispositions, exact target hashes, and a checked excerpt from the cited source. A superseded candidate must point through an unbroken chain to one current candidate. A stale digest, missing citation, forked decision or cycle leaves the whole comparison unclear. Independent subjects can be reviewed separately.

The review verifies selected bytes and excerpt location, not authenticity,
semantic authority, or approval. These tools run in the ordinary task context
and appear identically in both arms. No host paths, evaluation material or
permanent inventory artifacts are added to the entry.

## Check the exact requested IFC delivery

Use the exact task output path and schema in `task_verify_artifact`.
Pass an `expectedSha256` from the prepared transfer if exact bytes are known.
An `ifcExpect` declaration independently reopens the artifact with IfcOpenShell
in the task environment. It can check class/count, exact GlobalIds or names,
declared length units, named placements and bounds in project millimetres,
and specified relationships. Explicitly request schema and EXPRESS checks
where needed. If the task lacks IfcOpenShell, the independent check is
unavailable, not a pass. A STEP header check alone makes no geometry claim.

Use `independent: true` to require document readback for PDF, DOCX and XLSX.
It checks page-tree access with Poppler, opens the main Word body with
python-docx, and opens and samples each worksheet with OpenPyXL. The current
task image must already provide the corresponding reader. It does not claim
PDF appearance, Word pagination or recalculated spreadsheet formulas.

`task_replay_generator` accepts the same checks for the new output, including
an expected digest for a deterministic generator. It uses only explicitly
copied inputs in a fresh working directory, not a separate filesystem sandbox.

`mutiny_export` checks the pinned CLI's capability before requesting IFC4.
The default pin only writes IFC4.3. To exercise the bounded native IFC4
writer, generate both entries with an exact IFC4-capable public Mutiny commit,
such as `07b863dd0276cdff7df2aa057c11bcfcf25cd0ec` from the IFC4 services
and surveyed-site draft. Both arms still use the same runtime pin and
deliverable checks. Only the treatment can generate content with Mutiny.
Neither runtime changes a STEP header to imitate a different IFC schema.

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

Before configuring a model or accessing the gated dataset, the organizer's
`kit validate` and `kit build` work independently. They check the manifest and
build the exact serve images without invoking a model. From the organizer
checkout:

```bash
uv run python -m kit validate ../ple-baseline
uv run python -m kit build ../ple-baseline --rebuild
uv run python -m kit validate ../ple-with-mutiny
uv run python -m kit build ../ple-with-mutiny --rebuild
```

To check the generated executable in either built image, set `image` to the
printed serve image tag, `mode` to the entry's `baseline` or `mutiny`, and
`test_dir` to the absolute `tools/ple-adapter/test` directory in this repo.
Use the exact `MUTINY_REVISION` from the generated manifest:

```bash
docker run --rm --network none --read-only --user 1000:1000 \
  --cpus 2 --memory 4g --pids-limit 512 \
  --tmpfs '/tmp:rw,mode=1777,size=1g' \
  --tmpfs '/home/runner:rw,uid=1000,gid=1000,mode=0700,size=1g' \
  -e HOME=/home/runner -e MUTINY_MODE="$mode" \
  -e PLE_TEST_MUTINY_REPO=/opt/harness/mutiny \
  -e PLE_TEST_INSTALLED_REVISION="$revision" \
  --mount "type=bind,source=$test_dir,target=/opt/harness/src/test,readonly" \
  --workdir /opt/harness/src --entrypoint node "$image" --test test/entrypoint.test.mjs
```

This boots `serve.mjs` exactly as generated, drives it using only an in-container
simulated evaluator and model, and checks that the two modes advertise the
intended tools. Both read pinned source text through real evaluator frames.
The treatment also previews and applies a native wall, exports it as IFC4.3,
transfers it through the evaluator protocol, and checks the task-side exact
file digest. Neither image can reach an external provider in this test.
It is not a pass from `kit check` or a scored development task.

Match dataset revision, judge, model, expected outputs and budget across the two runs. Keep `local.env` outside entries and checkout. After the same first task runs successfully in both arms, add `data-hall-mep-routing-offset`, `data-center-site-model` and `eor-review-corrections`. These are evaluator selectors, not branches in the agent. Only official `eval/run.py` may create competition artifacts. Follow the [submission kit](https://github.com/google-research/ple/tree/main/kit) and use the actual pinned entry if preparing a submission.

## Plan and run the paired comparison

The organizer and two standalone entry repositories must each be clean and
committed. The planning command reads the published task index and verifies that
the entry trees are identical except for their names and modes. It does not run
any tasks. Put the plan, evaluator settings and runs outside all three source
trees.

```bash
node tools/ple-adapter/eval-pair.mjs plan "$private/pilot.json" "$organizer" "$baseline" "$mutiny" pilot claude-opus-5-5
node tools/ple-adapter/eval-pair.mjs run "$private/pilot.json" "$organizer" "$baseline" "$mutiny" "$private/local.env" "$private/pilot-run"
```

Use `smoke` for one civil task and one attempt per arm, `pilot` for the
four-case comparison, or `full` for the separate 29-task plan. A smoke
result cannot replace either cohort or be packaged as a full result.

The organizer's live CLI follows the dataset's current revision. If it has
advanced beyond the published index, an optional final full commit SHA in
the `plan` command records the intended served revision separately from
the published revision. The index and its published task hashes still govern
verification. A change to any selected task is a stop, not an instruction to
update the hashes or silently drop that case.

Unlike `plan`, `run` invokes the official evaluator and uses the configured
model and judge. Before each arm it checks that the hub serves the planned
revision and uses the organizer's own download and hashing code to check every
selected cached task against the published digest. Official results must report
the planned served revision, including if the hub moved during a run. Afterwards
it checks that the organizer's staged
`environment/` and `instruction.md` match their verified source bytes, and
compares the staged agent and environment settings across arms. This inspects
the local development runner's package, not the live in-container filesystem
or the provider's random seed. The `paired.json` report records only checksums,
not any contents from this check. The runner rejects mismatched official
results rather than averaging them. The report also includes
recorded outcomes and the exact input summary hashes. The organizer's exit 1
can mean unmeasured tasks or an artifact capture issue. The paired runner
retains the results only if both exact receipts validate, records that exit
separately, and returns exit 2 for it or incomplete measured coverage.
The runner never copies artifacts
into an entry or submits an entry. It records the exact organizer capture
manifest hash when one is present.

An optional final `usd-rates.json` argument pins a rate card for `run` and
adds its digest to the report. This estimates reported model token charges
only, excluding judge, infrastructure, and any unreported calls.

To ask for genuine repetitions, use a separate plan that states how many new
organizer invocations it will make. The organizer's `--trials` flag controls
task concurrency, not repetitions.

```bash
node tools/ple-adapter/repeat-pairs.mjs plan "$private/study.json" "$private/pilot.json" 3
node tools/ple-adapter/repeat-pairs.mjs run "$private/study.json" "$private/pilot.json" "$organizer" "$baseline" "$mutiny" "$private/local.env" "$private/study-run"
```

Rounds alternate arm order, retain separate official receipts, and keep an
unmeasured result as unknown. The entry records digests of the starting
messages, common tool definitions, task workspace location and supplied limits.
The repeated report distinguishes exact matches from drift or missing data
and only labels an overall matched mean when every task was measured under
matching observed settings. The dataset pin is separate. Neither the organizer
nor the sponsor interface exposes a shared seed in these receipts, so the
study cannot claim equal model randomness.

For later review, record the SHA-256 of `repeated.json` in a separate trusted
handoff. Reopen the private completed study offline with that exact digest:

```bash
node tools/ple-adapter/repeat-pairs.mjs verify "$private/pilot.json" "$private/study-run" "sha256:<saved-digest>"
```

Verification checks every round summary against the study, both arms' exact
organizer result and export receipt files, and recomputes the score and
coverage summary. It never writes to the run or starts the organizer, model,
or judge. It does not regrade, authenticate the source of the saved digest,
reopen artifact bytes, or verify historical execution. Starting context and
input coverage remain what the pinned round receipts observed.

## Package an already completed development round

Only package after both authorized runs measured all 29 development tasks and
the organizer exited successfully with matching starting-input receipts.
Point to one paired round, not a pooled
report or a mix of tasks from different runs. Pick the arm explicitly.

```bash
node tools/ple-adapter/package-entry.mjs "$private/full.json" "$organizer" "$baseline" "$mutiny" "$private/full-run" mutiny "$private/package"
```

Use the pinned organizer on Linux or WSL with its dependencies already installed.
The organizer's artifact CLI does not start on native Windows. This
command needs Git identity for a signed-off local commit. It does not need
a model or judge credential and invokes the organizer kit offline. It
checks the exact run receipts and capture manifest, then calls the official
`kit artifacts --from` on a fresh local clone of the producing entry.
The original entries and paired run stay unchanged.

The package is ready for manual review only when it has a
`package-receipt.json`. The receipt names the local commit, the original
run inputs and captures by digest, and the producing harness. Organizer review
must find usable, unedited captures for all 29 tasks before and after the
commit. Files stay byte-identical through Git. A failed check can leave an
incomplete package directory with no receipt. Keep the directory private and
follow the organizer's review and submission rules. This command never pushes,
submits or grades the package.

To run the offline starting-input control from the pinned organizer checkout
with its Python environment active, set its root on the import path:

```bash
PYTHONPATH=. python /path/to/mutinybim/tools/ple-adapter/test/starting-inputs.test.py
```

The control uses a synthetic cohort and the organizer's actual staging code.
It does not resolve a real task, build a container, or call a provider.

Read safe paired metadata without copying large or gated artifacts:

```bash
node tools/ple-adapter/compare-runs.mjs /path/to/private/baseline-one/results.json /path/to/private/mutiny-one/results.json
```

An optional third argument is a JSON rate card with `model`, `currency` (`USD`), `rateDate` (`YYYY-MM-DD`), `inputPerMillion`, `outputPerMillion`, and `cacheReadPerMillion` if cached usage is priced. The report separates unmeasured tasks from measured scores, leaves unreported usage and hard checks unknown, and does not infer a result from a missing file. The result digest is evidence of the input summary file, not of a re-run.

Both entry modes send a bounded numeric-only diagnostic via the official
protocol before termination. The local reporter only reads its marker in the
fixed run-local Harbor agent console identified by `results.json`. It does
not copy logs, paths, prompts, responses or arguments. Missing, malformed,
conflicting or escaped observations never fill in measurements.

The report keeps the organizer's task outcome and score separate from
observed model exits, tool errors and unavailable artifact readers. It
reports adapter artifact self-check attempts separately from official hard
gates. The pinned organizer summary does not contain a per-gate verdict.
An explicit zero cached-token count can fill a field the organizer omits,
but a provider that didn't report cache use leaves the cost unknown.

## Evidence boundaries

- The workspace inventory only reads ordinary file metadata, suggests revision clues, and makes no authority decision. Verification reopens headers, text and package members as applicable. It does not validate IFC EXPRESS, geometry, PDF page appearance, compatibility or professional engineering compliance.
- The default Mutiny pin refuses IFC4; only a pinned IFC4-capable CLI can write requested IFC4. The independent IFC checks cover declared facts, not model equivalence, all geometry, or professional compliance.
- The local Mutiny operation accepts native commands as data, then uses the existing preview/apply path on a fresh isolated session. It does not run model-authored arbitrary source on the relay host. Transfers verify bytes on the task side and use a separate stage, leaving an already existing file alone unless replacement was requested.
- Generator replay copies explicitly named inputs into a fresh working directory inside the evaluator task container. It checks that a new artifact was created. It is not a second filesystem sandbox and does not prove that the generator never read an absolute path elsewhere in the task environment.
- The harness does not write private traces, prompts, model requests or hidden task files to disk. Use only the evaluator's permitted output collection and summary. Development artifact handling and scoring stay under the official runner.
