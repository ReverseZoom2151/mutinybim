# Writing and running a private holdout

This guide is for the maintainers who write MutinyBench's private holdout
cases. The plan agreed on #220: a gate scores 30 cases and runs each one 5
times; Kenny and Mike each write five private holdout cases that nobody else
sees. The public set in `requests/` stays the development set. We read its
traces and tune against it, so its score can rise even when agents don't get
better. The holdout tells us whether they did.

The kit here has three parts:

- `holdout/holdout.template.jsonl`: an empty request file with a comment for
  every field.
- `selftest --holdout`: checks that your file can be run and scored. It never
  prints what the file says.
- The runner's sealed-set mode, already on main (#518): `--requests` with a
  file outside the checkout.

## 1. Write your five cases privately

1. Copy `holdout/holdout.template.jsonl` to a private folder outside every
   checkout of this repository, for example `~/mutinybench-holdout/kenny.jsonl`.
   Don't commit your copy, and don't put it in an issue, a PR, a gist or a
   shared drive.
2. Write five cases, one JSON object per line, below the comments. Take them
   from real work: a request you or a client would actually make, on a model
   the runner can build (`empty`, `showcase` or an example in
   `packages/bim-script/examples`). A `setup_script` can seed the model with
   what the case needs.
3. Write them yourself. If a model helps you draft, use one from another
   family than the agents we score (not Claude), and read every line before
   you keep it. Don't paste the cases into a session with the agent under test,
   and don't show them to the contributors who tune the public set.
4. Give each case checks the kernel can score: `final_model` assertions, the
   `trace`, the `reply`, a `tool_result`, and `nothing_else_changed`. The
   template lists every field. `README.md` ("Check the runs") lists the forms.
   A check written as a plain sentence is never scored.
5. Keep any `setup_script` and `reference_script` next to your file. Their
   paths are relative to it, so they stay private with the cases.

## 2. Check the shape

```
npm run mutinybench -- selftest --holdout ~/mutinybench-holdout/kenny.jsonl
```

It prints each problem as a line number and a field name, then the file's
SHA-256 and how many cases it holds. It never prints a case's id, text or
values, so you can paste its output into a thread if you need help. It exits
1 if any case can't run or can never pass: a missing field, a model the
runner can't build, a script that isn't there, a check with a field the
checker doesn't read, a case with no scorable check, the wrong number of
cases (`--cases N` changes the default of 5), or a file inside the checkout.
A `note:` line means the case runs but scores less than it could, for
example because it has no reference script.

It checks the shape, not the meaning. To check that the checks pass a right
answer and fail a wrong one, run the built-in agents on your file (step 3)
and read the results yourself:

- `--agent reference` replays each `reference_script`; every such case
  should pass.
- `--agent noop` does nothing; every case with `do_nothing_passes: false`
  should fail.

## 3. Run it

Runs hold every case's text, so they go in a private folder too. The runner
refuses to write a run of a file outside the checkout into a folder inside
it.

```
npm run mutinybench -- --agent my-agent --agent-command '...' --reps 5 \
  --requests ~/mutinybench-holdout/kenny.jsonl --requests-label "holdout kenny" \
  --out ~/mutinybench-holdout/runs --run-id gate-2026-12-15
npm run mutinybench -- check gate-2026-12-15 --out ~/mutinybench-holdout/runs
```

The agent runs with your permissions and could read your private folder.
For a run that matters, run the agent where it can reach only the MCP URL
(another machine or a container). See "A private holdout" in `README.md`.

## 4. Report only the hash and the scores

Post this, and nothing else:

```
Holdout: <label>, sha256 <hash>, 5 cases, MutinyBIM commit <commit>
Agent: <agent name and model>
Repetitions: k = 5. <passes>/25 runs passed; pass^k (every run of a request passed) on <n> of 5 requests.
Not counted: <runs that ended in a harness or environment fault>, incomplete: <runs passed with a required check unchecked>
```

The hash and the commit are in the run's `manifest.json` (`request_set.sha256`,
`repo_commit`); `selftest --holdout` prints the same hash. The `Repetitions:`
line is the last line `check` prints. Don't post case ids, per-case lines,
family lines, traces, `checks.json`, `pass_k.json` or the reader page: each
one shows what the cases are.

## 5. Keep the set fixed

The hash says which cases a score is on. If you change a case, the hash
changes: post the new hash with the next score and say why it changed.
Don't change a case because of what an agent did on it. That tunes the
holdout the way we tune the public set, and it then stops telling us
anything.
